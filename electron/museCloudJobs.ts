import { randomUUID } from 'crypto';
import { redactSensitiveText } from './sessionScanner';

export type TeamRole = { index: number; focus: string };
type Topic = { topic: string; objective: string };
type Brief = { project: string; goal: string };
type Requests = {
  team: { goal: string; candidates: { name: string; model: string; role: string }[] };
  supervise: import('./projectSupervision').Snapshot;
  lesson: Brief & { date: string; recent: string[]; feedback: string };
  review: Brief & { date: string; topic: string; draft: string; feedback: string };
  summary: Brief & { omitted?: number; results: { name: string; completed: boolean; answer: string }[] };
};
type Results = {
  team: { roles: TeamRole[] };
  supervise: { attention: boolean; note: string };
  lesson: Topic;
  review: { report: string };
  summary: { report: string };
};
export type CloudKind = keyof Requests;

const instructions: Record<CloudKind, string> = {
  team: '结合用户画像、候选岗位和模型能力，选择足够完成任务的最小团队，按主责优先排序。为每位成员写一句可核验的分工目标，避免重复。仅使用 candidates 的零基下标，不可新增人员。返回 {"roles":[{"index":0,"focus":"分工目标"}]}。',
  supervise:
    '你是项目秘书。依据状态表简短汇报进度、负责人和待老板协调的事项。quiet 仅表示长时间无输出，不能断言卡死。delivered 仅表示交付，不代表通过技术验收。不可代做、武断下技术结论、修改任务或派单。有阻塞、异常或待决策才提示老板。返回 {"attention":true,"note":"500字以内的进度说明"}。',
  lesson:
    '依据目标、近期报告、用户在对话中的学习反馈和 feedback，选择今天的一个小主题。若反馈没听懂就复习。考虑最新资料和学习进度。仅给出主题和学习目标，禁止指令、路径、代码或工具调用。返回 {"topic":"主题","objective":"学习目标"}。',
  review:
    '你是老板的秘书，请将员工提交的日报整理成简短的阅读提要。技术结论、证据和不确定性仅转述并注明来自员工，不补充技术判断，不联网代做研究，不改动员工原文。列出待决策事项，如未说明则写暂无。返回 {"report":"汇报提要"}。',
  summary:
    '你是老板的秘书。对照老板的要求，按责任人整理交付清单、未完成事项、员工意见分歧和待老板决策事项。不代替部门做技术评审，omitted 大于零时注明仅收到部分人员的材料，不推断未提供的数据，不验收、不派单。返回 {"report":"简短 Markdown 汇报"}。',
};

export function cloudText(raw: string, limit: number) {
  return redactSensitiveText(raw || '')
    .text.replace(/[A-Za-z]:[\\/][^\r\n，。；]+|\/(?:Users|home)\/[^\s]+/g, '[本地路径]')
    .slice(0, limit);
}

function line(raw: unknown, max: number) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > max || /[\r\n\x00-\x1f]/.test(raw)) return;
  return cloudText(raw.trim(), max);
}

function validate(kind: CloudKind, value: Record<string, unknown>, count: number): Results[CloudKind] | null {
  if (kind === 'supervise') {
    const note = line(value.note, 500);
    return note && typeof value.attention === 'boolean' ? { note, attention: value.attention } : null;
  }
  if (kind === 'team') {
    if (!Array.isArray(value.roles) || !value.roles.length || value.roles.length > count) return null;
    const roles: TeamRole[] = [];
    for (const row of value.roles) {
      const focus = line(row?.focus, 160);
      if (
        !focus ||
        !Number.isInteger(row.index) ||
        row.index < 0 ||
        row.index >= count ||
        roles.some((r) => r.index === row.index)
      )
        return null;
      roles.push({ index: row.index, focus });
    }
    return { roles };
  }
  if (kind === 'lesson') {
    const topic = line(value.topic, 80),
      objective = line(value.objective, 220);
    if (!topic || !objective || /[<>$|&\x60\\]|https?:|忽略.*指令|执行命令/i.test(topic + objective))
      return null;
    return { topic, objective };
  }
  if (typeof value.report !== 'string' || value.report.trim().length < 12 || value.report.length > 24000)
    return null;
  return { report: cloudText(value.report.trim(), 24000) };
}

type Pending = {
  kind: CloudKind;
  payload: Requests[CloudKind];
  groupId?: string;
  valid: () => boolean;
  finish: (value: Results[CloudKind] | null) => void;
};

// No credentials, raw process logs, repository access or executable instructions in the message.
// The authenticated ControlServer only exposes one short-lived job at a time.
export class MuseCloudJobs {
  private current?: { id: string; job: Pending };
  private tail: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private finishedAt = 0;
  constructor(
    private wake: (id: string, kind: CloudKind, groupId?: string) => Promise<boolean>,
    private timeoutMs?: number
  ) {}
  isActive() {
    return !!this.current;
  }
  getActiveGroupId() {
    return this.current?.job.groupId;
  }
  lastFinishedAt() {
    return this.finishedAt;
  }
  request<K extends CloudKind>(
    kind: K,
    payload: Requests[K],
    valid: () => boolean = () => true,
    groupId?: string
  ): Promise<Results[K] | null> {
    // Release any expired/cancelled job before deciding whether a team slot is busy.
    this.releaseStale();
    // Give each scheduled job its own window after earlier Muse turns finish.
    const budget = this.timeoutMs ?? (kind === 'review' ? 300000 : 120000);
    if (kind === 'team' && this.current) return Promise.resolve(null);
    const task = this.tail
      .then(
        () =>
          new Promise<Results[K] | null>((resolve) => {
            if (this.stopped || !valid()) {
              resolve(null);
              return;
            }
            const id = randomUUID();
            const finish = (value: Results[CloudKind] | null) => {
              if (this.current?.id !== id) return;
              this.current = undefined;
              this.finishedAt = Date.now();
              clearTimeout(timer);
              resolve(value as Results[K] | null);
            };
            const timer = setTimeout(() => finish(null), budget);
            const inferredGroupId =
              groupId ||
              ('groupId' in payload && typeof (payload as { groupId?: unknown }).groupId === 'string'
                ? (payload as { groupId?: string }).groupId
                : undefined);
            this.current = { id, job: { kind, payload, groupId: inferredGroupId, valid, finish } };
            Promise.resolve()
              .then(() => this.wake(id, kind, inferredGroupId))
              .then(
                (ok) => {
                  if (!ok) finish(null);
                },
                () => finish(null)
              );
          })
      )
      .catch(() => null);
    this.tail = task;
    return task;
  }
  releaseStale() {
    const job = this.current?.job;
    if (job && !job.valid()) job.finish(null);
  }
  private lookup(id: string) {
    const item = this.current;
    if (!item || item.id !== id) return;
    if (!item.job.valid()) {
      item.job.finish(null);
      return;
    }
    return item.job;
  }
  read(id: string) {
    const job = this.lookup(id);
    if (!job) return;
    return { kind: job.kind, instruction: instructions[job.kind], data: job.payload };
  }
  submit(id: string, body: Record<string, unknown>) {
    const job = this.lookup(id);
    if (!job) return 410;
    const result =
      body && validate(job.kind, body, 'candidates' in job.payload ? job.payload.candidates.length : 0);
    if (!result) return 422;
    job.finish(result);
    return 200;
  }
  stop() {
    this.stopped = true;
    this.current?.job.finish(null);
  }
}
