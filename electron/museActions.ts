import { projectRoot, dailyTime } from './projectLaunch';
import { randomUUID, createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  catalog,
  type Kind,
  type Request,
  type Reply,
  type Form,
  type Field,
  type Choice,
  type Ticket,
  type Input,
} from './actionCatalog';
import type { FmcStore, FmcState, WorkflowConfig, AppSettings, ReasoningEffort } from './store';
import type { GroupOrgManager } from './groupOrgManager';
import type { DetectedCli } from './cliScanner';
import type { BenchmarkCache } from './benchmarkManager';
import {
  scanLocalCliSessions,
  redactSensitiveText,
  normalizeFsPath,
  readLocalCliSessionMessages,
} from './sessionScanner';
import { suggestPosts, modelsFor } from './staffing';

type Result = { message: string; groupId?: string };
type Run = () => Result | Promise<Result>;
type Draft = { actor: string; expires: number; form: Form; submit: (v: Input) => Promise<Reply> | Reply };
type Pending = { ticket: Ticket; run?: Run; version: string };
const localDirectory = (p: string) =>
  !!p && path.isAbsolute(p) && !/^[/\\]{2}/.test(p) && fs.statSync(p, { throwIfNoEntry: false })?.isDirectory();
const ttl = 10 * 60 * 1000;
const opt = (id: string, label: string = id, hint?: string): Choice => ({ id, label, hint });
const field = (key: string, label: string, value = '', type: Field['type'] = 'text', optional = false): Field => ({
  key,
  label,
  type,
  value,
  optional,
});
const bool = (key: string, label: string, v?: boolean) => field(key, label, v ? '1' : '0', 'bool');
const select = (key: string, label: string, options: Choice[], value?: string): Field => ({
  ...field(key, label, value ?? options[0]?.id ?? '', 'select'),
  options,
});
const many = (key: string, label: string, options: Choice[], value: string[] = [], optional = true): Field => ({
  key,
  label,
  type: 'many',
  options,
  value,
  optional,
});
const choices = (x: Record<string, string>) => Object.entries(x).map(([k, v]) => opt(k, v));
const get = (v: Input, k: string) => String(v[k] || '').trim();
const list = (v: Input, k: string) => (Array.isArray(v[k]) ? (v[k] as string[]) : []);
const yes = (v: Input, k: string) => get(v, k) === '1';
function limit(v: Input, k: string, min: number, max: number) {
  const n = Number(get(v, k));
  if (!Number.isSafeInteger(n) || n < min || n > max) throw Error('请输入 ' + min + ' 至 ' + max + ' 的整数');
  return n;
}
function valid(fields: Field[], values: Input) {
  const out: Input = {};
  for (const f of fields) {
    const raw = values?.[f.key] ?? f.value;
    if (f.type === 'many') {
      if (!Array.isArray(raw) || raw.some((x) => !f.options?.some((o) => o.id === x))) throw Error('选项已失效');
      out[f.key] = [...new Set(raw)];
      if (!f.optional && !raw.length) throw Error('请选择' + f.label);
      continue;
    }
    if (typeof raw !== 'string' || raw.length > (f.type === 'long' ? 4000 : 600))
      throw Error(f.label + ' 内容过长或格式无效');
    const x = raw.trim();
    if (!x && !f.optional) throw Error('请填写或选择' + f.label);
    if (f.options && !f.options.some((o) => o.id === x)) throw Error(f.label + ' 选项已失效');
    if (f.type === 'bool' && !['1', '0'].includes(x)) throw Error('无效开关');
    if (f.type === 'time' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(x)) throw Error('时间格式为 HH:mm');
    out[f.key] = x;
  }
  return out;
}
function version(s: FmcState) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        s.userProfile,
        s.workflow,
        s.settings,
        s.cliConfigs,
        s.orgDecisionMode,
        s.activePresetId,
        s.projects.map((p) => [p.id, p.name, p.repoPath]),
        s.orgDepartments,
        s.orgGroups?.map((g) => [g.id, g.name, g.memberIds, g.repoPath]),
        s.orgMembers?.map((m) => [
          m.id,
          m.nickname,
          m.model,
          m.cliId,
          m.teamName,
          m.departmentId,
          m.persona,
          m.isDepartmentLead,
          m.isTeamLead,
        ]),
      ])
    )
    .digest('hex');
}
function findName(text: string, type: 'team' | 'department' | 'project') {
  const quote = text.match(/[“「《"]([^”」》"]{1,50})[”」》"]/);
  if (quote && (type !== 'team' || quote[1].endsWith('组'))) return quote[1];
  const plain = text
    .replace(/[，。！？!？]/g, '')
    .replace(/.*(?:创建|新建|建立|成立|建|设立|添加|新增)(?:一个|个|一间)?(?:叫做|名为|叫)?/, '');
  if (type === 'team' && /^(小组|组)$/.test(plain)) return '';
  if (type === 'team') return plain.match(/([^部的\s]{2,16}组)$/)?.[1]?.replace(/^.*(?:下|里)/, '') || '';
  if (type === 'project') return plain.replace(/项目群$/, '').trim();
  return plain.replace(/部门$/, '部').replace(/^(部|一个部)$/, '');
}
export class MuseActions {
  private drafts = new Map<string, Draft>();
  private plans = new Map<string, Pending>();
  private suggestion?: Reply['suggestion'];
  private busy = false;
  private suggestionUntil = 0;
  constructor(
    private store: FmcStore,
    private org: GroupOrgManager,
    private clis: () => Promise<DetectedCli[]>,
    private benchmark: () => BenchmarkCache,
    private changed: (kind: Kind) => void,
    private scan = scanLocalCliSessions
  ) {}
  suggest(kind: Kind, text: string) {
    if (!Object.hasOwn(catalog, kind)) throw Error('未知功能');
    this.suggestionUntil = Date.now() + ttl;
    this.suggestion = { id: randomUUID(), kind, text: redactSensitiveText(String(text || '')).text.slice(0, 200) };
    return this.suggestion.id;
  }
  private prune() {
    const now = Date.now();
    if (this.suggestionUntil < now) this.suggestion = undefined;
    for (const [id, d] of this.drafts) if (d.expires < now) this.drafts.delete(id);
    for (const [id, p] of this.plans)
      if (p.ticket.expires < now && p.ticket.status !== 'running') this.plans.delete(id);
  }
  async request(actor: string, r: Request): Promise<Reply> {
    try {
      this.prune();
      if (r.op === 'poll')
        return { queue: [...this.plans.values()].map((p) => p.ticket).reverse(), suggestion: this.suggestion };
      if (r.op === 'open' && r.kind && Object.hasOwn(catalog, r.kind)) {
        if (r.id && this.suggestion?.id === r.id) this.suggestion = undefined;
        return await this.open(actor, r.kind, String(r.text || '').slice(0, 260));
      }
      if (r.op === 'submit') {
        const draft = this.drafts.get(r.id || '');
        if (!draft || draft.actor !== actor) throw Error('表单已失效，请重新打开');
        const values = valid(draft.form.fields, r.values || {});
        this.drafts.delete(draft.form.id);
        try {
          return await draft.submit(values);
        } catch (e) {
          this.drafts.set(draft.form.id, draft);
          throw e;
        }
      }
      if (r.op !== 'cancel' && r.op !== 'confirm') throw Error('无法识别操作');
      const p = this.plans.get(r.id || '');
      if (!p) throw Error('确认卡已过期或主机已重启，请重新发起');
      if (p.ticket.status !== 'pending' || !p.run) return { ticket: p.ticket };
      if (r.op === 'cancel') {
        p.ticket.status = 'cancelled';
        p.ticket.message = '已取消，未执行';
        p.run = undefined;
        return { ticket: p.ticket };
      }
      if (this.busy) throw Error('另一项操作正在执行，稍后请重试');
      const run = p.run;
      p.run = undefined;
      p.ticket.status = 'running';
      this.busy = true;
      try {
        if (p.version !== version(this.store.getState())) throw Error('项目、岗位或配置已变化，请重新核对后提交');
        const result = await run();
        Object.assign(p.ticket, result, { status: 'done' });
      } catch (e) {
        p.ticket.status = 'failed';
        p.ticket.message = (e instanceof Error ? e.message : '执行中断') + '。请先核对实际状态，不会自动重试。';
      } finally {
        this.busy = false;
        try {
          this.changed(p.ticket.kind);
        } catch {
          /* application state remains authoritative */
        }
      }
      return { ticket: p.ticket };
    } catch (e) {
      return { error: e instanceof Error ? e.message : '请求失败' };
    }
  }
  private async open(actor: string, kind: Kind, text: string): Promise<Reply> {
    const s = this.store.getState(),
      stamp = version(s);
    const form = (
      detail: string,
      fields: Field[] = [],
      next = '',
      submit?: Draft['submit'],
      links?: Kind[]
    ): Reply => {
      const f: Form = { id: randomUUID(), kind, title: catalog[kind][0], detail, fields, next, links };
      if (submit) {
        if (this.drafts.size >= 80) this.drafts.delete(this.drafts.keys().next().value!);
        this.drafts.set(f.id, {
          form: f,
          actor,
          expires: Date.now() + ttl,
          submit: (v) => {
            if (version(this.store.getState()) !== stamp) throw Error('状态变化，请重新打开');
            return submit(v);
          },
        });
      }
      return { form: f };
    };
    const plan = (summary: string, run: Run): Reply => {
      if (this.plans.size >= 50) throw Error('操作较多，请稍后再试');
      const ticket: Ticket = {
        id: randomUUID(),
        kind,
        title: catalog[kind][0],
        summary,
        expires: Date.now() + ttl,
        status: 'pending',
      };
      this.plans.set(ticket.id, { ticket, version: stamp, run });
      return { ticket };
    };
    const review = '预览并核对';
    const staff = (s.orgMembers || []).filter((m) => m.kind === 'cli');
    const people = staff.map((m) =>
      opt(m.id, m.nickname, [m.teamName, m.cliId, m.model].filter(Boolean).join(' · '))
    );
    const names = (ids: string[]) =>
      people
        .filter((p) => ids.includes(p.id))
        .map((p) => p.label)
        .join('、') || '无';
    const depts = s.orgDepartments || [];
    const departments = depts.map((d) => opt(d.id, d.name, d.memberIds.length + ' 名员工'));
    const projects = (s.orgGroups || []).filter(
      (g) => g.kind === 'project' && g.projectId && g.projectId !== 'proj-default'
    );
    const pick = (opts: Choice[]) =>
      [...opts].sort((a, b) => b.label.length - a.label.length).find((o) => text.includes(o.label))?.id;
    const ask = (key: string, label: string, opts: Choice[]) => select(key, label, opts, pick(opts));
    const tools = async () => (await this.clis()).filter((c) => c.installed);
    const write = (mutate: (s: FmcState) => void, message = '已更新电脑端配置，已配对设备共享此设置。') => {
      this.store.update(mutate);
      return { message };
    };
    const help = (detail: string, links: Kind[]) => form(detail, [], '', undefined, links);
    const settings: Kind[] = ['profile', 'cli', 'workflow', 'reminders', 'display'];
    if (kind === 'help' && /手机|配对|关机/.test(text))
      return help(
        '手机可以直接管理电脑上的项目、岗位、模型与协作设置。先在电脑开启手机直连，再用手机扫码或输入配对码。打开「我的」可以直接修改，聊天里也可以发起操作。\n\n需要电脑在线。手机无法在电脑关机时运行本机 CLI。只给信任的设备配对，丢失设备时请在电脑取消配对。',
        ['overview', 'cli', 'profile', 'workflow', 'reminders', 'display', 'help']
      );
    if (kind === 'help' && /密钥|安装|凭据/.test(text))
      return help(
        '操作卡暂不支持安装程序或修改密钥。请在电脑安装并登录对应 CLI，进入 CLI 管理检测并保存配置。之后可以用手机切换模型。请勿将密钥发进聊天。',
        ['cli', 'overview', 'help']
      );
    if (kind === 'help' && /支持|有没有|能否/.test(text) && !/哪些|什么|功能/.test(text))
      return help(
        '我还不能确定这项需求能否直接办理。下面是当前可执行的操作。未列出的功能可能需要在软件其他页面完成。可以用 // 开头发送具体需求，请 Muse 分析可行的替代步骤。',
        Object.keys(catalog).filter((k) => k !== 'help') as Kind[]
      );
    if (kind !== 'help' && kind !== 'overview' && /如何|怎么|支持|可不可以|可以.+吗|能否|有没有/.test(text)) {
      const guide: Partial<Record<Kind, string>> = {
        import:
          '选择电脑上的工具并允许扫描 → 选择一个项目目录 → 勾选历史会话 → 预览并确认。建议先用只读模式整理项目。新记录可在同步项目进度里补入。',
        plan: '先完善用户画像并启用 CLI。建议从一个主责岗位开始，需要协作时再补小组。评测仅用于协助选择，岗位职责和验收标准会实际加入任务指令。',
        department: '填写部门名称和职责 → 确认建立 → 按需添加组或员工。初期一个部门也可以直接工作。',
        team: '先选所属部门，再填写小组名称。保存后可在调整员工中调入组员，任命组长。',
        cli: '选择已安装的 CLI → 调整启用状态、默认模型与模型池 → 核对并确认。密钥请在电脑端设置。',
        task: '选择项目和一个在群内的员工，填写任务后核对。想让多人协作，可以进入项目群 @ 对应负责人。',
      };
      return help(
        '可以。' +
          (guide[kind] || catalog[kind][1]) +
          '\n\n需要我帮你办理吗？点击下方操作开始，确认前不会写入变更。',
        [kind, 'help']
      );
    }
    if (kind === 'help')
      return help(
        '第一次使用，先检查 CLI 与模型，再填写画像。导入项目后，可让我规划岗位。日常找 Muse，项目协作进群 @ 员工，人员调整去部门。\n\n告诉我「导入 Codex 项目」「建一个科研写作部」或「修改默认模型」。也可选下面的功能查看步骤。消息开头加 // 可以跳过本地识别，直接发给聊天模型。\n\n配置在运行 MuseDeck 的电脑上生效。安装软件、录入密钥和主机配对请在电脑上完成。主机关机后无法继续本地开发。',
        Object.keys(catalog).filter((k) => k !== 'help') as Kind[]
      );
    if (kind === 'tickets') {
      const openTickets = this.org.listTickets({ openOnly: true, limit: 15 });
      const health = this.org.listEngineHealth();
      const degraded = health.filter((h) => h.state !== 'healthy');
      const statusZh: Record<string, string> = {
        queued: '排队中',
        working: '执行中',
        needs_answer: '待回答',
        needs_review: '待验收',
        blocked: '阻塞',
        done: '已完成',
        cancelled: '已取消'
      };
      const lines = [
        `当前未结工单 ${openTickets.length} 张 · 引擎状态 ${health.length - degraded.length}/${health.length} 健康`,
        ...(openTickets.length
          ? openTickets.slice(0, 8).map((t) => {
              const gName = (s.orgGroups || []).find((g) => g.id === t.groupId)?.name || '项目群';
              return `• [${statusZh[t.status] || t.status}] ${gName} · ${t.title}（${t.assignedMemberName || t.assignedCliId || '待分配'}）${t.note ? ` — ${t.note.slice(0, 60)}` : ''}`;
            })
          : ['暂无进行中或待处理的工单。']),
        ...(degraded.length
          ? [
              '',
              '异常 / 冷却中引擎：',
              ...degraded.map(
                (h) =>
                  `• ${h.name} (${h.cliId})：${h.state === 'login_required' ? '需要重新登录' : '冷却中'}${h.reason ? ` — ${h.reason}` : ''}`
              )
            ]
          : []),
        '',
        '你可以在对应项目群右侧「工单与定时」面板中一键暂停、恢复、改派、验收或重置引擎冷却。'
      ];
      return help(lines.join('\n'), ['schedule', 'task', 'overview', 'help']);
    }
    if (kind === 'schedule') {
      const allProjects = (s.orgGroups || []).filter((g) => g.kind === 'project');
      const groupChoices = allProjects.map((g) => opt(g.id, g.name));
      const existingSchedules = this.org.listSchedules();
      const parsedDaily = dailyTime(text);
      const isWeekly = /每周|周[一二三四五六日天]/.test(text);
      const intervalMatch = text.match(/每隔?\s*(\d+)\s*(分钟|小时|分|h|m)/i);
      const defaultKind = intervalMatch ? 'interval' : isWeekly ? 'weekly' : 'daily';
      const defaultExpr = intervalMatch
        ? `${intervalMatch[1]}${/小时|h/i.test(intervalMatch[2]) ? 'h' : 'm'}`
        : isWeekly
          ? `mon,fri@${parsedDaily || '09:00'}`
          : parsedDaily || '08:30';
      const defaultDelivery = /纯提醒|只提醒|提醒我/.test(text)
        ? 'notify'
        : /汇报|简报|报告|总结|整理/.test(text)
          ? 'muse_report'
          : 'ticket';
      const summaryHeader = existingSchedules.length
        ? `当前已有 ${existingSchedules.length} 条定时任务（启用 ${existingSchedules.filter((x) => x.enabled).length} 条）。确认后将新增一条持久化 SQLite 定时任务：`
        : '配置完成后，到期将自动触发并写入持久化定时账本（支持纯提醒、自动开单给 CLI 执行，或由 Muse 整理汇报）：';
      return form(
        summaryHeader,
        [
          ask('group', '所属项目群', groupChoices),
          field('title', '任务标题', text.replace(/^(?:请|帮我|麻烦)?(?:设置|创建|新建|加个)?(?:定时任务|定时提醒)?[：:\s]*/, '').slice(0, 40) || '定时巡检'),
          select(
            'scheduleKind',
            '触发周期',
            choices({ daily: '每天定时', weekly: '每周定时', interval: '固定间隔', once: '一次性' }),
            defaultKind
          ),
          field('scheduleExpr', '时间规则（如 08:30 / mon,fri@09:00 / 60m）', defaultExpr),
          select(
            'deliveryMode',
            '到期执行方式',
            choices({
              ticket: '自动开具工单给群内健康 CLI 执行',
              muse_report: 'CLI 执行并由云端 Muse 整理汇报',
              notify: '仅发送定时提醒（0 本地 CLI 消耗）'
            }),
            defaultDelivery
          ),
          field('prompt', '到期指令或提醒内容', text || '', 'long')
        ],
        review,
        (v) => {
          const g = allProjects.find((x) => x.id === get(v, 'group'))!;
          const sk = get(v, 'scheduleKind') as 'once' | 'daily' | 'weekly' | 'interval';
          const expr = get(v, 'scheduleExpr');
          const dm = get(v, 'deliveryMode') as 'notify' | 'ticket' | 'muse_report';
          const title = get(v, 'title');
          const prompt = get(v, 'prompt');
          return plan(
            [
              `新增定时任务 · ${g.name}`,
              `标题：${title}`,
              `周期：${sk} · 规则：${expr}`,
              `方式：${dm === 'notify' ? '纯提醒' : dm === 'muse_report' ? 'CLI执行 + Muse整理汇报' : '自动开单派发 CLI'}`,
              `内容：${prompt.slice(0, 120)}`
            ].join('\n'),
            () => {
              const created = this.org.createSchedule({
                groupId: g.id,
                title,
                prompt,
                scheduleKind: sk,
                scheduleExpr: expr,
                deliveryMode: dm,
                createdBy: 'user'
              });
              return { message: `已创建定时任务「${created.title}」（${created.scheduleExpr}）`, groupId: g.id };
            }
          );
        }
      );
    }
    if (kind === 'discussion') {
      const allProjects = (s.orgGroups || []).filter((g) => g.kind === 'project');
      const groupChoices = allProjects.map((g) => opt(g.id, g.name));
      const defaultMode = /盲审|独立/.test(text)
        ? 'independent'
        : /圆桌|轮流/.test(text)
          ? 'sequential'
          : /并行/.test(text)
            ? 'parallel'
            : 'independent';
      return form(
        '选择项目群与讨论模式。若填写议题并选择圆桌/独立盲审，将立即开启一轮结构化讨论（独立盲审首轮成员互不可见，交齐后统一揭晓并由 Muse 汇总分歧）。',
        [
          ask('group', '目标项目群', groupChoices),
          select(
            'mode',
            '群聊讨论模式',
            choices({
              independent: '独立盲审评议（第 1 轮严格互不可见，揭晓后公开交锋）',
              sequential: '圆桌接力讨论（按序轮流发言并收敛提案共识）',
              parallel: '并行各自回答（无需 @，全体成员并发回复）',
              mentions: '普通 @ 群聊（恢复默认）'
            }),
            defaultMode
          ),
          field('maxRounds', '最多讨论轮数（1–5）', '3', 'number'),
          field('topic', '立即发起的讨论议题（留空则仅保存群讨论模式）', '', 'long', true)
        ],
        review,
        (v) => {
          const g = allProjects.find((x) => x.id === get(v, 'group'))!;
          const mode = get(v, 'mode') as 'mentions' | 'parallel' | 'sequential' | 'independent';
          const maxRounds = limit(v, 'maxRounds', 1, 5);
          const topic = get(v, 'topic');
          return plan(
            [
              `配置群讨论模式 · ${g.name}`,
              `模式：${mode} · 最多 ${maxRounds} 轮`,
              topic ? `并立即开启议题：${topic.slice(0, 120)}` : '仅保存为该群默认讨论模式，暂不发消息'
            ].join('\n'),
            async () => {
              this.org.saveGroupDiscussionSettings(g.id, { mode, maxRounds });
              if (topic && (mode === 'sequential' || mode === 'independent')) {
                const run = await this.org.startGroupDiscussion({
                  groupId: g.id,
                  topic,
                  mode,
                  maxRounds
                });
                return { message: `已切换至 ${mode} 并启动讨论（${run.id}）`, groupId: g.id };
              }
              return { message: `已将「${g.name}」讨论模式保存为 ${mode}`, groupId: g.id };
            }
          );
        }
      );
    }
    if (kind === 'teamwork') {
      const allProjects = (s.orgGroups || []).filter((g) => g.kind === 'project');
      const groupChoices = allProjects.map((g) => opt(g.id, g.name));
      return form(
        '一句话描述多成员协作流程，Muse 将自动按群内可用 CLI 生成合法的 DAG 编排草图（支持顺序交接、并行广播、汇聚与评审回环）。保存后可在群聊顶部打开「编排画布」拖拽微调或立即后台运行。',
        [
          ask('group', '目标项目群', groupChoices),
          select(
            'template',
            '编排结构倾向',
            choices({
              auto: '由 Muse 按描述自动识别结构',
              autoresearch_sota_loop: '科研 AutoResearch（Wiki → 并行探索 → 实验 → 双盲审 → SOTA 闭环）',
              engineering_wiki_dual_review: '工程高质量（仓库 Wiki → 编码测试 → 双盲审门禁闭环）',
              dev_review_loop: '方案 → 编码 → 评审闭环（未通过自动打回）',
              parallel_research_merge: '并行调研 → 全部汇聚落地',
              three_stage_pipeline: '三段式接力流水线（规划→开发→验收）',
              dual_audit_finalize: '初稿 → 安全/性能双审 → 汇总定稿'
            }),
            'auto'
          ),
          field('prompt', '一句话描述你的工作流与目标', text || '先并行调研再编码实现，最后评审打回最多 2 轮', 'long'),
          select(
            'launch',
            '保存后是否立即运行',
            choices({
              draft_only: '仅保存草图，去「编排画布」微调后再跑（推荐）',
              run_now: '保存并立即在后台启动运行'
            }),
            'draft_only'
          )
        ],
        review,
        (v) => {
          const g = allProjects.find((x) => x.id === get(v, 'group'))!;
          const tpl = get(v, 'template');
          const promptText = get(v, 'prompt') || '研发评审闭环工作流';
          const launch = get(v, 'launch');
          return plan(
            [
              `起草团队编排工作流 · ${g.name}`,
              `要求：${promptText.slice(0, 120)}`,
              launch === 'run_now' ? '保存后立即在后台启动运行' : '保存草图后可在群聊「编排画布」中可视化微调'
            ].join('\n'),
            async () => {
              const drafted = this.org.draftTeamworkWorkflow({
                groupId: g.id,
                prompt: promptText,
                templateId: tpl && tpl !== 'auto' ? (tpl as import('./teamworkEngine').TeamworkTemplateId) : undefined,
                save: true,
                createdBy: 'muse'
              });
              if (!drafted.ok || !drafted.workflow) {
                throw new Error(drafted.ok ? '保存草图失败' : drafted.error);
              }
              if (launch === 'run_now') {
                const started = this.org.startTeamworkRun({ workflowId: drafted.workflow.id, goal: promptText });
                if (!started.ok) throw new Error(started.error);
                return {
                  message: `已生成工作流「${drafted.workflow.name}」（${drafted.workflow.nodes.length} 节点）并启动后台运行（${started.run.id}）`,
                  groupId: g.id
                };
              }
              return {
                message: `已生成工作流草图「${drafted.workflow.name}」（${drafted.workflow.nodes.length} 节点 / ${drafted.workflow.edges.length} 连线），可打开项目群「编排画布」微调并启动`,
                groupId: g.id
              };
            }
          );
        }
      );
    }
    if (kind === 'repair_models') {
      const detected = await this.clis();
      const audit = this.org.auditMembersAvailability(detected);
      const fixable = audit.issues.filter((i) => i.availability.state === 'unavailable');
      if (fixable.length === 0) {
        const msg =
          audit.degradedCount > 0
            ? `所有 ${audit.total} 位员工的模型配置均有效（其中 ${audit.degradedCount} 位目前处于限流冷却或额度恢复等待期，恢复后会自动可用）。`
            : `体检通过：当前全部 ${audit.total} 位员工绑定的 CLI 与模型均健康可用。`;
        return help(msg, ['overview', 'cli', 'edit', 'help']);
      }
      const repairableWithSuggestion = fixable.filter(
        (i) => i.availability.suggestedCliId && i.availability.suggestedModel
      );
      if (repairableWithSuggestion.length === 0) {
        return help(
          [
            `检测到 ${fixable.length} 位员工模型不可用，但当前没有已启用且健康的可替代开放模型：`,
            ...fixable.map((i) => `• ${i.nickname}（${i.cliId}/${i.currentModel || '未设'}）：${i.availability.reason}`),
            '',
            '请先进入「CLI 与模型」启用至少一个已安装 CLI 并勾选可用模型池。'
          ].join('\n'),
          ['cli', 'edit', 'help']
        );
      }
      return form(
        [
          `检测到 ${fixable.length} 位员工当前模型不可用。确认后将把以下勾选的员工批量更换为当前开放模型池中的推荐健康模型：`,
          ...fixable.map(
            (i) =>
              `• ${i.nickname}：${i.availability.reason}${
                i.availability.suggestedModel
                  ? ` → 建议改用 ${i.availability.suggestedCliId} / ${i.availability.suggestedModel}`
                  : '（暂无推荐模型，请手动调整）'
              }`
          )
        ].join('\n'),
        [
          many(
            'members',
            '选择要一键换模的员工',
            repairableWithSuggestion.map((i) =>
              opt(
                i.memberId,
                `${i.nickname} → ${i.availability.suggestedCliId}/${i.availability.suggestedModel}`,
                i.availability.reason
              )
            ),
            repairableWithSuggestion.map((i) => i.memberId),
            false
          )
        ],
        review,
        (v) => {
          const selectedIds = list(v, 'members');
          const picked = repairableWithSuggestion.filter((i) => selectedIds.includes(i.memberId));
          return plan(
            [
              `批量更换 ${picked.length} 位不可用员工的模型：`,
              ...picked.map(
                (i) =>
                  `• ${i.nickname}：${i.cliId}/${i.currentModel || '未设'} → ${i.availability.suggestedCliId}/${i.availability.suggestedModel}`
              )
            ].join('\n'),
            () => {
              const res = this.org.applyMemberModelReplacements(
                picked.map((i) => ({
                  memberId: i.memberId,
                  cliId: i.availability.suggestedCliId,
                  model: i.availability.suggestedModel!
                })),
                detected
              );
              return {
                message: res.ok
                  ? `已为 ${res.updated} 位员工成功更换为健康可用模型`
                  : `已更换 ${res.updated} 位员工，另有提示：${res.errors.join('；')}`
              };
            }
          );
        }
      );
    }
    if (kind === 'overview') {
      const c = await tools();
      return help(
        [
          '项目群 ' + projects.length + ' · 部门 ' + depts.length + ' · 员工 ' + staff.length,
          projects.map((g) => g.name).join('、'),
          ...depts.map((d) => d.name + ' · ' + d.memberIds.length + ' 人'),
          '本机已安装的 CLI',
          ...c.map((x) => x.name + ' · ' + (x.config.enabled ? modelsFor(x).join('、') || '默认' : '已停用')),
        ].join('\n'),
        ['import', 'plan', 'task', ...settings]
      );
    }
    if (kind === 'department')
      return form(
        '先建立空部门，由 Muse 协调。可随后建立小组或安排员工。',
        [field('name', '部门名称', findName(text, 'department')), field('desc', '部门职责', '', 'long', true)],
        review,
        (v) => {
          const name = get(v, 'name'),
            description = get(v, 'desc');
          if (depts.some((d) => d.name === name)) throw Error('已有同名部门，请选择新建岗位或小组');
          return plan('建立「' + name + '」 · Muse 直管\n' + description, () => {
            this.org.createDepartment({ name, description, employees: [], leadMode: 'muse_direct' });
            return { message: '部门已创建，可继续添加小组或岗位。' };
          });
        }
      );
    if (kind === 'team') {
      if (!departments.length) return help('请先建立部门，再为部门添加小组。', ['department', 'plan']);
      return form(
        '建立小组后，在员工设置中选择该组。',
        [ask('dept', '所属部门', departments), field('name', '小组名称', findName(text, 'team'))],
        review,
        (v) => {
          const d = depts.find((x) => x.id === get(v, 'dept'))!,
            name = get(v, 'name');
          if (d.teams?.includes(name) || staff.some((m) => m.departmentId === d.id && m.teamName === name))
            throw Error('该部门已有同名小组');
          return plan(d.name + ' / ' + name, () =>
            write((st) => {
              const target = st.orgDepartments!.find((x) => x.id === d.id)!;
              target.teams = [...(target.teams || []), name];
            }, '小组已建立，可安排员工。')
          );
        }
      );
    }
    if (kind === 'archive') {
      const opts = [
        ...staff.filter((m) => !m.id.startsWith('omem-cli-')).map((m) => opt(m.id, '归档 · ' + m.nickname)),
        ...(s.archivedEmployees || []).map((m) => opt(m.id, '恢复 · ' + m.nickname)),
      ];
      if (!opts.length)
        return help('没有可归档或可恢复的自建员工。默认员工可在 CLI 管理中停用。', ['hire', 'cli']);
      return form(
        '归档会从项目群移除该员工并保留历史。恢复后需重新加入项目。',
        [ask('id', '员工', opts)],
        review,
        (v) => {
          const id = get(v, 'id'),
            restore = !!s.archivedEmployees?.some((m) => m.id === id);
          return plan(
            opts.find((o) => o.id === id)!.label +
              ' · ' +
              (restore ? '恢复为独立员工' : '移出所有项目群，保留历史'),
            () => {
              this.org.archiveEmployee(id, restore);
              return { message: restore ? '已恢复' : '已归档' };
            }
          );
        }
      );
    }
    if (kind === 'import') {
      const providers = [
        opt('all', '全部支持的工具'),
        opt('codex', 'Codex'),
        opt('claude', 'Claude Code'),
        opt('antigravity', 'Antigravity'),
      ];
      return form(
        '在电脑本地扫描最近的会话日志。仅向当前设备展示目录、脱敏标题和轮次，不将日志发给云端。只选择你有权访问的项目。',
        [
          select(
            'provider',
            '扫描范围',
            providers,
            providers.slice(1).find((p) => text.toLowerCase().includes(p.id))?.id || 'all'
          ),
        ],
        '允许本次扫描',
        (v) => {
          const provider = get(v, 'provider');
          const sessions = this.scan(undefined, {
            limit: 250,
            providers: provider === 'all' ? undefined : [provider],
          }).filter((x) => localDirectory(x.cwd) && (provider === 'all' || x.cliId === provider));
          if (!sessions.length)
            return help(
              '没有找到带有效工作目录的会话。请确认电脑上的工具已保存本地日志，或直接按已有目录创建项目。',
              ['project', 'import']
            );
          const repos = [...new Set(sessions.map((x) => x.cwd))];
          return form(
            '找到 ' + sessions.length + ' 条会话。请选择一个本机项目目录。',
            [
              select(
                'repo',
                '项目目录',
                repos.map((p, i) => opt(String(i), path.basename(p), p))
              ),
            ],
            '选择会话',
            (w) => {
              const repoPath = repos[Number(get(w, 'repo'))];
              const rows = sessions.filter((x) => x.cwd === repoPath);
              const label = (i: number) =>
                rows[i].providerLabel + ' · ' + redactSensitiveText(rows[i].title || '未命名').text.slice(0, 80);
              const old = s.projects.find(
                (p) => p.repoPath && normalizeFsPath(p.repoPath) === normalizeFsPath(repoPath)
              );
              return form(
                '选中后方可预览末尾片段。入驻会生成本地知识库、绑定来源员工、在项目群共享接管简报。不会自动启动 CLI。',
                [
                  many(
                    'sessions',
                    '选择要接管的会话',
                    rows.map((x, i) =>
                      opt(String(i), label(i), x.messageCount + ' 条 · ' + x.updatedAt.slice(0, 10))
                    ),
                    [],
                    false
                  ),
                  ...(old ? [] : [field('name', '项目名称', path.basename(repoPath))]),
                  select(
                    'mode',
                    '接管策略',
                    choices({ readonly: '只读入驻', original_resume: '原员工续写', multi_cli: '多员工协作' })
                  ),
                  many('members', '额外邀请', people),
                ],
                '读取选中会话并预览',
                (u) => {
                  const selected = list(u, 'sessions').map(Number);
                  const items = selected.map((i) => rows[i]);
                  const marks = () =>
                    items
                      .map((x) => {
                        const st = fs.statSync(x.filePath);
                        return [st.size, st.mtimeMs].join(':');
                      })
                      .join(',');
                  const before = marks();
                  const projectName = old?.name || get(u, 'name');
                  if (!old && s.projects.some((p) => p.name.toLowerCase() === projectName.toLowerCase()))
                    throw Error('同名项目绑定了不同目录，请更名');
                  const preview = items.map((item, i) => {
                    const info = readLocalCliSessionMessages(item.cliId, item.filePath, { redact: true });
                    if (
                      !info.meta ||
                      info.meta.externalSessionId !== item.externalSessionId ||
                      normalizeFsPath(info.meta.cwd) !== normalizeFsPath(repoPath)
                    )
                      throw Error('会话来源已变化，请重新扫描');
                    return (
                      label(selected[i]) +
                      '\n' +
                      info.messages
                        .slice(-2)
                        .map((m) => m.content.slice(0, 140))
                        .join('\n')
                    );
                  });
                  const takeoverMode = get(u, 'mode') as 'readonly' | 'original_resume' | 'multi_cli';
                  const extraMemberIds = list(u, 'members');
                  return {
                    preview: preview.join('\n\n'),
                    ...plan(
                      [
                        projectName + ' · ' + repoPath,
                        old ? '追加到已有项目，保留原档案和已有权限限制' : '新建项目群',
                        '策略：' +
                          { readonly: '只读', original_resume: '原员工续写', multi_cli: '多员工协作' }[
                            takeoverMode
                          ],
                        ...items.map(
                          (x) =>
                            x.providerLabel +
                            ' · ' +
                            x.updatedAt.slice(0, 16).replace('T', ' ') +
                            ' · ' +
                            x.messageCount +
                            ' 条消息'
                        ),
                        '会话 ' + items.length + ' 条 · 额外邀请 ' + names(extraMemberIds),
                        '确认后群成员可见简报。后续原生续聊可接触原始上下文。',
                      ].join('\n'),
                      async () => {
                        if (before !== marks()) throw Error('日志已更新，请重新选择');
                        const result = await this.org.onboardExternalProject({
                          projectName,
                          repoPath,
                          takeoverMode,
                          sessions: items.map((x) => ({ ...x, title: redactSensitiveText(x.title).text })),
                          extraMemberIds,
                          redactSecrets: true,
                          notifyMuse: false,
                        });
                        return {
                          message: '已接管 ' + projectName + '，处理 ' + result.importedSessions + ' 条会话。',
                          groupId: result.groupId,
                        };
                      }
                    ),
                  };
                }
              );
            }
          );
        }
      );
    }
    if (kind === 'project') {
      return form(
        '只建群不派单。目录留空时将在 '+projectRoot(s)+' 下按群名创建文件夹。需要组队派单时，直接在 Muse 对话输入建群和任务要求。',
        [
          field('name', '群名称', findName(text, 'project')),
          field('repo', '已有目录（选填）','','text',true),
          many('members', '邀请成员', people),
        ],
        review,
        (v) => {
          const name = get(v, 'name'),
            repoPath = get(v, 'repo'),
            memberIds = list(v, 'members');
          if (repoPath && !localDirectory(repoPath)) throw Error('请输入本机存在的项目目录');
          if (
            s.projects.some(
              (p) =>
                p.name.toLowerCase() === name.toLowerCase() ||
                (p.repoPath && normalizeFsPath(p.repoPath) === normalizeFsPath(repoPath))
            )
          )
            throw Error('名称或目录已被使用，请直接向已有项目邀请员工');
          return plan(name + '\n' + (repoPath||path.join(projectRoot(s),name)) + '\n邀请：' + names(memberIds), () => ({
            groupId: this.org.createProjectGroup({ name, repoPath, memberIds }).id,
            message: '项目群已建立',
          }));
        }
      );
    }
    if (['invite', 'sync', 'task', 'review'].includes(kind)) {
      if (!projects.length) return help('暂时没有独立项目群，可导入已有记录或创建新群。', ['import', 'project']);
      return form(
        '请选择要操作的项目群。',
        [
          ask(
            'id',
            '项目群',
            projects.map((g) => opt(g.id, g.name, g.repoPath))
          ),
        ],
        '继续',
        (v) => {
          const g = projects.find((x) => x.id === get(v, 'id'))!;
          const project = s.projects.find((p) => p.id === g.projectId)!;
          if (kind === 'invite') {
            const candidates = people.filter((p) => !g.memberIds.includes(p.id));
            if (!candidates.length) return help('所有现有员工都已入群。', ['hire']);
            return form(g.name, [many('members', '选择加入项目的员工', candidates, [], false)], review, (u) => {
              const ids = list(u, 'members');
              return plan('邀请 ' + names(ids) + ' 加入 ' + g.name, () => {
                for (const memberId of ids) this.org.addMemberToGroup(g.id, { memberId });
                return { message: '已邀请 ' + ids.length + ' 人', groupId: g.id };
              });
            });
          }
          if (kind === 'task') {
            const opts = people.filter((p) => {
              const member = staff.find((m) => m.id === p.id);
              const cfg = member?.cliId && s.cliConfigs[member.cliId];
              return (
                g.memberIds.includes(p.id) &&
                !!cfg &&
                cfg.enabled &&
                (!cfg.allowedModels?.length || cfg.allowedModels.includes(member?.model || ''))
              );
            });
            if (!opts.length)
              return help('请检查群内员工的 CLI 是否已启用、模型是否在允许范围内。', [
                'cli',
                'edit',
                'invite',
                'hire',
              ]);
            return form(
              g.name + ' · 指令和执行结果将在群里公开。',
              [ask('member', '执行员工', opts), field('prompt', '任务内容', text, 'long')],
              review,
              (u) => {
                const id = get(u, 'member'),
                  prompt = get(u, 'prompt');
                return plan(
                  g.name +
                    ' → ' +
                    names([id]) +
                    '\n' +
                    prompt +
                    '\n仅派给选中员工。可能修改项目文件、使用模型额度。',
                  async () => {
                    await this.org.dispatchToMember({
                      groupId: g.id,
                      memberId: id,
                      upstreamMemberId: 'org-muse',
                      prompt,
                      directOnly: true,
                    });
                    return { message: '已提交派单请求，请在项目群核对执行结果。', groupId: g.id };
                  }
                );
              }
            );
          }
          const brain = this.org.getProjectBrain();
          if (!brain || !project) return help('该项目知识库暂不可用。', ['overview']);
          if (!brain.hasBrain(project.id))
            return help('该项目尚未建档，请先在项目群打开项目知识库。', ['overview']);
          const snap = brain.getSnapshot(project);
          if (kind === 'review') {
            const pending = snap.meta.governance.reviews.filter((x) => x.status === 'pending_review');
            if (!pending.length) return help('该项目暂无待验收任务。', ['task', 'review']);
            return form(
              g.name,
              [
                select(
                  'review',
                  '选择交付',
                  pending.map((x) => opt(x.id, x.memberName + ' · ' + x.summary.slice(0, 80)))
                ),
                select('decision', '验收结果', choices({ accepted: '通过', rejected: '驳回' })),
                field('note', '反馈', '', 'long', true),
              ],
              review,
              (u) => {
                const r = pending.find((x) => x.id === get(u, 'review'))!,
                  decision = get(u, 'decision') as 'accepted' | 'rejected',
                  note = get(u, 'note');
                return plan(
                  [
                    g.name,
                    r.memberName,
                    r.summary,
                    decision === 'accepted' ? '验收通过，写入进度' : '驳回',
                    note,
                  ].join('\n'),
                  () => {
                    if (
                      !brain
                        .getSnapshot(project)
                        .meta.governance.reviews.some((a) => a.id === r.id && a.status === 'pending_review')
                    )
                      throw Error('该任务已处理');
                    brain.reviewTaskRecord(
                      project,
                      r.id,
                      decision,
                      actor === 'desktop' ? '老板（电脑）' : '老板（手机）',
                      note
                    );
                    return { message: '验收决定已保存', groupId: g.id };
                  }
                );
              }
            );
          }
          const gov = snap.meta.governance;
          return form(
            g.name + ' · 自动同步仅在电脑项目群前台工作。',
            [
              bool('once', '立即同步已绑定会话与 Git', true),
              bool('auto', '开启自动同步', gov.autoSyncExternal),
              bool('isolate', '并行开发强制工作树隔离', gov.requireWorktreeForParallel),
            ],
            review,
            (u) => {
              const autoSyncExternal = yes(u, 'auto'),
                requireWorktreeForParallel = yes(u, 'isolate');
              return plan(
                g.name +
                  '\n' +
                  (yes(u, 'once') ? '同步已绑定会话和 Git，不新增会话\n' : '') +
                  '自动同步 ' +
                  (autoSyncExternal ? '开' : '关') +
                  ' · 并行隔离 ' +
                  (requireWorktreeForParallel ? '开' : '关'),
                () => {
                  if (brain.getSnapshot(project).meta.updatedAt !== snap.meta.updatedAt)
                    throw Error('知识库已变化');
                  brain.updateGovernance(project, { autoSyncExternal, requireWorktreeForParallel });
                  return {
                    message: yes(u, 'once')
                      ? brain.syncExternalDelta(project, { includeNewSessions: false }).summary
                      : '项目配置已更新',
                    groupId: g.id,
                  };
                }
              );
            }
          );
        }
      );
    }
    if (kind === 'plan' || kind === 'hire' || kind === 'edit' || kind === 'cli') {
      const installed = await tools();
      const enabled = installed.filter((c) => c.config.enabled);
      if (!installed.length) return help('电脑未检测到已安装的 CLI，请先在电脑的 CLI 管理里完成安装。', ['help']);
      if (kind === 'cli') {
        return form(
          '管理电脑上的执行器。仅展示模型和授权状态，不传输密钥。更换接口或凭据需在电脑完成。',
          [
            select(
              'cli',
              'CLI',
              installed.map((c) => opt(c.id, c.name + (c.config.enabled ? ' · 已启用' : ' · 未启用'))),
              installed.find((c) => text.toLowerCase().includes(c.id.toLowerCase()))?.id
            ),
          ],
          '加载配置',
          (v) => {
            const c = installed.find((x) => x.id === get(v, 'cli'))!,
              cfg = c.config;
            const pool = [
              ...new Set(
                [
                  cfg.defaultModel,
                  ...(cfg.allowedModels || []),
                  ...(cfg.scannedModels?.length ? cfg.scannedModels : cfg.authMode === 'api_key' ? [] : c.models),
                ].filter(Boolean)
              ),
            ];
            if (!pool.length) return help('尚未保存可用模型，请在电脑 CLI 管理中扫描并保存。', ['cli']);
            return form(
              c.name + ' · 模型池留空表示允许所有已检测模型。收紧范围会影响旧岗位。',
              [
                bool(
                  'enabled',
                  '启用 CLI',
                  /停用|禁用|关闭/.test(text) ? false : /启用|开启/.test(text) ? true : cfg.enabled
                ),
                select(
                  'model',
                  '默认模型',
                  pool.map((m) => opt(m)),
                  cfg.defaultModel || pool[0]
                ),
                many(
                  'pool',
                  '岗位模型池',
                  pool.map((m) => opt(m)),
                  cfg.allowedModels || []
                ),
                select(
                  'effort',
                  '推理强度',
                  choices({ default: '默认', low: '低', medium: '中', high: '高', xhigh: '超高' }),
                  cfg.reasoningEffort || 'default'
                ),
              ],
              review,
              (u) => {
                const defaultModel = get(u, 'model'),
                  allowedModels = list(u, 'pool'),
                  reasoningEffort = get(u, 'effort') as ReasoningEffort,
                  enabled = yes(u, 'enabled');
                if (allowedModels.length && !allowedModels.includes(defaultModel))
                  throw Error('模型池应包含默认模型');
                return plan(
                  [
                    c.name,
                    enabled ? '启用' : '停用',
                    '默认模型 ' + defaultModel,
                    '模型池 ' + (allowedModels.join('、') || '全部'),
                    '推理强度 ' + reasoningEffort,
                  ].join('\n'),
                  () => {
                    const next = { enabled, defaultModel, allowedModels, reasoningEffort };
                    const result = write((st) => {
                      st.cliConfigs[c.id] = { ...(st.cliConfigs[c.id] || cfg), ...next };
                      const preset = st.cliPresets?.find((p) => p.id === st.activePresetId && p.kind === 'custom');
                      if (preset) {
                        preset.cliSnapshots = {
                          ...preset.cliSnapshots,
                          [c.id]: { ...preset.cliSnapshots?.[c.id], ...next },
                        };
                        preset.updatedAt = new Date().toISOString();
                      }
                    });
                    this.org.syncProjectsAndMembers(true);
                    return result;
                  }
                );
              }
            );
          }
        );
      }
      if (!enabled.length) return help('请先启用至少一个已安装的 CLI。', ['cli']);
      if (kind === 'plan') {
        const cache = this.benchmark();
        const posts = suggestPosts(
          {
            ...s,
            userProfile: {
              profession: s.userProfile?.profession || '',
              purposes: s.userProfile?.purposes || [],
              customNote: [s.userProfile?.customNote, text].join(' '),
            },
          },
          enabled,
          cache
        );
        const add = posts.filter(
          (p) =>
            !staff.some(
              (m) =>
                m.nickname === p.nickname ||
                (depts.find((d) => d.id === m.departmentId)?.name === p.department && m.teamName === p.team)
            )
        );
        if (!add.length)
          return help(posts.length ? '推荐岗位已有人选，可以直接邀请入群。' : '请先配置模型池。', [
            'invite',
            'hire',
            'cli',
          ]);
        return form(
          '按画像、当前项目和本机保存的能力资料匹配。' +
            (cache.updatedAt ? '评测更新于 ' + cache.updatedAt.slice(0, 10) : '暂无评测，建议人工复核。') +
            ' 已排除重复岗位。',
          [
            many(
              'rows',
              '建议先建主责岗位',
              add.map((p, i) =>
                opt(String(i), p.department + ' / ' + p.nickname, p.cliId + ' · ' + p.model + ' · ' + p.reason)
              ),
              add.flatMap((p, i) => (p.primary ? [String(i)] : [])),
              false
            ),
          ],
          review,
          (v) => {
            const chosen = list(v, 'rows').map((i) => add[Number(i)]);
            return plan(
              chosen
                .map(
                  (p) =>
                    p.department +
                    ' / ' +
                    p.team +
                    ' / ' +
                    p.nickname +
                    '\n' +
                    p.cliId +
                    ' · ' +
                    p.model +
                    '\n' +
                    p.persona
                )
                .join('\n\n') + '\n缺少的部门会自动创建，暂由 Muse 协调，不发起开发任务。',
              () => {
                const map = new Map(depts.map((d) => [d.name, d]));
                for (const p of chosen) {
                  let d = map.get(p.department);
                  if (!d) {
                    d = this.org.createDepartment({
                      name: p.department,
                      description: '按岗位职责协同',
                      leadMode: 'muse_direct',
                      employees: [],
                    }).department;
                    map.set(d.name, d);
                  }
                  const { member } = this.org.addMemberToGroup(d.groupId, p);
                  this.org.updateMember(member.id, { teamName: p.team });
                }
                return { message: '已创建 ' + chosen.length + ' 个岗位，可以邀请入群。' };
              }
            );
          }
        );
      }
      if (!depts.length) return help('请先规划或创建部门。', ['department', 'plan']);
      if (kind === 'edit' && !people.length) return help('目前没有可调整的员工。', ['hire']);
      const first = staff.find((m) => m.id === pick(people)) || staff[0];
      return form(
        '指定归属和已启用的 CLI。调整岗位对该员工加入的所有项目生效。',
        [
          ...(kind === 'edit' ? [ask('id', '员工', people)] : []),
          select(
            'dept',
            '目标部门',
            departments,
            pick(departments) || (kind === 'edit' ? first?.departmentId : undefined)
          ),
          select(
            'cli',
            '目标 CLI',
            enabled.map((x) => opt(x.id, x.name)),
            enabled.find((x) => text.toLowerCase().includes(x.id.toLowerCase()))?.id ||
              (kind === 'edit' ? enabled.find((c) => c.id === first?.cliId)?.id : undefined)
          ),
        ],
        '设置岗位',
        (v) => {
          const m = staff.find((p) => p.id === get(v, 'id'));
          const d = depts.find((p) => p.id === get(v, 'dept'))!;
          const cli = enabled.find((c) => c.id === get(v, 'cli'))!;
          const models = modelsFor(cli);
          if (!models.length) return help('该 CLI 没有可用模型。', ['cli']);
          const teams = [
            ...new Set([
              ...(d.teams || []),
              ...staff.filter((p) => p.departmentId === d.id && p.teamName).map((p) => p.teamName!),
            ]),
          ];
          const team = teams.find((t) => text.includes(t)) || (m?.departmentId === d.id ? m.teamName : '');
          return form(
            d.name + ' · ' + cli.name,
            [
              field('name', '岗位昵称', m?.nickname),
              select('team', '小组', [opt('-', '部门直属'), ...teams.map((t) => opt(t))], team || '-'),
              select(
                'rank',
                '职级',
                choices({ staff: '员工', lead: '组长', head: '部长' }),
                m?.isDepartmentLead ? 'head' : m?.isTeamLead ? 'lead' : 'staff'
              ),
              select(
                'model',
                '模型',
                models.map((x) => opt(x)),
                models.find((x) => x === m?.model)
              ),
              field(
                'persona',
                '职责、方法与验收标准',
                m?.persona || '按任务要求交付结果，说明依据、限制与待确认事项。',
                'long'
              ),
            ],
            review,
            (u) => {
              const nickname = get(u, 'name'),
                model = get(u, 'model'),
                persona = get(u, 'persona'),
                isTeamLead = get(u, 'rank') === 'lead',
                isDepartmentLead = get(u, 'rank') === 'head';
              const teamName = get(u, 'team') === '-' ? '' : get(u, 'team');
              if (isTeamLead && !teamName) throw Error('请先选择或建立小组');
              if (isDepartmentLead && teamName) throw Error('部长请选择部门直属');
              if (staff.some((x) => x.nickname === nickname && x.id !== m?.id)) throw Error('请使用独立昵称');
              if (m?.status === 'busy') throw Error('员工正在工作，请稍后调整');
              const prev = staff.find(
                (x) =>
                  x.id !== m?.id &&
                  x.departmentId === d.id &&
                  (isDepartmentLead ? x.isDepartmentLead : isTeamLead && x.isTeamLead && x.teamName === teamName)
              );
              const patch = {
                nickname,
                cliId: cli.id,
                model,
                persona,
                departmentId: d.id,
                teamName,
                isDepartmentLead,
                isTeamLead,
              };
              return plan(
                [
                  m ? '调整 ' + m.nickname + '（所有项目）' : '新增岗位',
                  d.name +
                    ' / ' +
                    (teamName || '直属') +
                    ' / ' +
                    nickname +
                    ' · ' +
                    (isDepartmentLead ? '部长' : isTeamLead ? '组长' : '员工'),
                  cli.name + ' · ' + model,
                  persona,
                  prev ? '将替换现任负责人 ' + prev.nickname : '',
                ].join('\n'),
                () => {
                  if (m?.status === 'busy') throw Error('员工正在工作');
                  const id =
                    m?.id ||
                    this.org.addMemberToGroup(d.groupId, { nickname, model, persona, cliId: cli.id }).member.id;
                  this.org.updateMember(id, patch);
                  return { message: '已保存岗位 ' + nickname };
                }
              );
            }
          );
        }
      );
    }
    const w = s.workflow,
      a = s.settings,
      profile = s.userProfile;
    if(kind==='workflow' && /采用秘书建议|开启秘书模式|推荐全局协作策略/.test(text)){
      return plan('建议全局采用按需审批、自动匹配模型、CLI 员工负责技术核验、Muse 核对并整理交付。新建项目群默认开启进度督办并向云端 Muse 提交本轮目标和员工答复节选用于整理汇报（高重要性项目可随时在群设置中独立收紧审批或提高预算）。原有预算、CLI 权限和已有项目保持不变。',()=>write(st=>{
        Object.assign(st.workflow,{planApprovalMode:'adaptive',modelRoutingMode:'muse_auto',reviewMode:'muse_review',projectSecretary:'materials'});
      },'已采用秘书建议。你可以随时说「调整全局协作策略」或在单个项目群里独立覆盖策略。'));
    }
    let fields: Field[] = [];
    if (kind === 'profile')
      fields = [
        field('profession', '职业', profile?.profession, 'text', true),
        field('purposes', '用途（逗号分隔）', profile?.purposes?.join('、'), 'long', true),
        field('note', '补充偏好', profile?.customNote, 'long', true),
      ];
    if (kind === 'workflow')
      fields = [
        select(
          'decision',
          '组队策略',
          choices({ smart: '智能推荐', habit: '按历史习惯', custom: '自选' }),
          s.orgDecisionMode || 'smart'
        ),
        select(
          'review',
          '审阅方式',
          choices({ muse_review: 'Muse 复核', direct_user: '用户复核', auto_sprint: '自动推进' }),
          w.reviewMode
        ),
        select(
          'plan',
          '方案审批',
          choices({ always: '始终询问', adaptive: '按需询问', never: '无需询问' }),
          w.planApprovalMode
        ),
        select(
          'routing',
          '模型路由',
          choices({ user_default: '用户默认', muse_auto: '自动选择', muse_ask: '选择前询问' }),
          w.modelRoutingMode
        ),
        select('secretary','新项目群秘书（督办共享项目名、员工和状态，整理另共享目标与答复节选）',
          choices({off:'建群时决定',status:'默认督办进度',materials:'督办并整理交付'}),w.projectSecretary||'off'),
        field('rounds', '最大自动轮次（1–100）', String(w.maxAutoRounds), 'number'),
        field('budget', 'Token 预算（0 为不限，最多 100000000）', String(w.tokenBudget), 'number'),
        field('stall', '停滞上限（1–100）', String(w.stallLimit), 'number'),
      ];
    if (kind === 'reminders')
      fields = [
        bool('quiet', '免打扰', w.quietHoursEnabled),
        field('start', '开始时间', w.quietHoursStart || '23:00', 'time'),
        field('end', '结束时间', w.quietHoursEnd || '08:00', 'time'),
        bool('push', '主动通知', w.proactivePushEnabled),
        bool('wake', '自动唤醒 Muse', w.autoWakeMuse),
        bool('bench', '每日更新模型评测', w.autoFetchBenchmarks),
        bool('cloud', 'Muse 辅助收集公开资料线索', w.cloudResearchFirst),
      ];
    if (kind === 'display')
      fields = [
        select(
          'size',
          '桌面字号',
          choices({ small: '小', normal: '标准', large: '大', xlarge: '特大' }),
          a.fontSize
        ),
        select(
          'family',
          '桌面字体',
          choices({ system: '系统字体', yahei: '微软雅黑', inter: 'Inter', mono: '等宽字体' }),
          a.fontFamily
        ),
        select(
          'mono',
          '代码字体',
          choices({ system: '系统默认', cascadia: 'Cascadia', jetbrains: 'JetBrains', consolas: 'Consolas' }),
          a.monoFont
        ),
        bool('startup', '启动检查更新', a.checkUpdateOnStartup),
      ];
    return form('修改将同步到电脑，确认前请核对影响范围。', fields, review, (v) => {
      const changed = fields.filter((f) => f.value !== get(v, f.key));
      if (!changed.length) throw Error('尚未修改设置');
      const fmt = (f: Field, x: string) =>
        f.type === 'bool' ? (x === '1' ? '开启' : '关闭') : f.options?.find((o) => o.id === x)?.label || x || '空';
      const summary = changed
        .map((f) => f.label + '：' + fmt(f, String(f.value)) + ' → ' + fmt(f, get(v, f.key)))
        .join('\n');
      if (kind === 'profile')
        return plan(summary, () =>
          write((st) => {
            st.userProfile = {
              ...st.userProfile,
              profession: get(v, 'profession'),
              purposes: get(v, 'purposes')
                .split(/[，,、\n]/)
                .map((x) => x.trim())
                .filter(Boolean),
              customNote: get(v, 'note'),
            };
          })
        );
      if (kind === 'display')
        return plan(summary, () =>
          write((st) => {
            Object.assign(st.settings, {
              fontSize: get(v, 'size'),
              fontFamily: get(v, 'family'),
              monoFont: get(v, 'mono'),
              checkUpdateOnStartup: yes(v, 'startup'),
            } as Partial<AppSettings>);
          })
        );
      const patch: Partial<WorkflowConfig> =
        kind === 'workflow'
          ? {
              projectSecretary:get(v,'secretary') as WorkflowConfig['projectSecretary'],
              reviewMode: get(v, 'review') as WorkflowConfig['reviewMode'],
              planApprovalMode: get(v, 'plan') as WorkflowConfig['planApprovalMode'],
              modelRoutingMode: get(v, 'routing') as WorkflowConfig['modelRoutingMode'],
              maxAutoRounds: limit(v, 'rounds', 1, 100),
              tokenBudget: limit(v, 'budget', 0, 100000000),
              stallLimit: limit(v, 'stall', 1, 100),
            }
          : {
              quietHoursEnabled: yes(v, 'quiet'),
              quietHoursStart: get(v, 'start'),
              quietHoursEnd: get(v, 'end'),
              proactivePushEnabled: yes(v, 'push'),
              autoWakeMuse: yes(v, 'wake'),
              autoFetchBenchmarks: yes(v, 'bench'),
              cloudResearchFirst: yes(v, 'cloud'),
            };
      return plan(summary + (kind === 'workflow' ? '\n自动推进或跳过方案审批可能增加模型消耗。' : ''), () =>
        write((st) => {
          Object.assign(st.workflow, patch);
          if (kind === 'workflow') st.orgDecisionMode = get(v, 'decision') as FmcState['orgDecisionMode'];
        })
      );
    });
  }
}
