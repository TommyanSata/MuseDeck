import { createHash, randomUUID } from 'crypto';
import type { FmcStore, OrgChatGroup } from './store';
import type { CliRunner, RunningTaskInfo } from './cliRunner';
import { MuseCloudJobs, cloudText } from './museCloudJobs';
import type { TicketLedger } from './ticketLedger';

export type Stage = 'running' | 'quiet' | 'failed' | 'delivered' | 'cancelled' | 'interrupted';
type Entry = { id: string; memberId: string; member: string; stage: Stage; at: string };
export type Watch = {
  id: string;
  minutes: number;
  shareMaterials?: boolean;
  entries: Entry[];
  since: string;
  lastVersion?: string;
  lastChecked?: string;
  lastAttempt?: number;
  lastAttemptVersion?: string;
  note?: string;
  attention?: boolean;
  source?: 'local' | 'cloud';
  lastAlert?: string;
};
export type Snapshot = {
  groupId: string;
  project: string;
  version: string;
  observedAt: string;
  quietMinutes: number;
  members: { member: string; stage: Stage; lastActivity: string }[];
  waitingApproval: boolean;
  quotaResumes: string[];
  openTickets?: { id: string; title: string; status: string; cli?: string; member?: string }[];
  degradedEngines?: { cliId: string; state: string; category?: string; untilAt?: string }[];
  reason: string;
};
type Advice = { attention: boolean; note: string };
const reminders: Record<string, string> = {
  failed: '有 CLI 执行失败，请查看任务记录。',
  interrupted: '上次任务已中断，请核对交付情况。',
  blocked: '有工单处于阻塞或待你回答状态，请核对处理。',
  quiet: '有 CLI 长时间没有新输出，请确认进度。',
  approval: '组队方案正在等你确认。',
  quota: '有员工在等额度恢复。',
  cancelled: '有任务已取消，请核对是否需要重新安排。',
};

export class ProjectSupervision {
  private inFlight = new Set<string>();
  constructor(
    private store: FmcStore,
    private runner: CliRunner,
    private cloud: MuseCloudJobs | undefined,
    private changed: () => void,
    private notify?: (text: string, groupId?: string) => void,
    private ledger?: TicketLedger
  ) {}
  configure(groupId: string, minutes: number, shareMaterials = false) {
    const group = this.group(groupId);
    if (!group || group.kind !== 'project' || ![0, 15, 30, 60, 120].includes(minutes))
      throw Error('请核对项目和监督间隔');
    const old = group.supervision;
    this.store.update(() => {
      group.supervision = minutes
        ? {
            id: randomUUID(),
            minutes,
            shareMaterials,
            entries: old?.entries || [],
            since: old?.since || new Date().toISOString(),
          }
        : undefined;
    });
    this.changed();
  }
  private group(id: string) {
    return this.store.getState().orgGroups?.find((g) => g.id === id);
  }
  track(groupId: string, member: string, task: RunningTaskInfo, memberId: string) {
    const g = this.group(groupId);
    const w = g?.supervision;
    if (!w || g?.kind !== 'project') return;
    const stage: Stage =
      task.status === 'running'
        ? 'running'
        : task.status === 'done'
          ? 'delivered'
          : task.status === 'cancelled'
            ? 'cancelled'
            : 'failed';
    const entry: Entry = {
      id: task.taskId,
      memberId,
      member: cloudText(member, 60),
      stage,
      at: task.finishedAt || task.startedAt,
    };
    this.store.update(() => {
      // Keep the latest task per employee, including a failure from a different employee.
      w.note = undefined;
      w.attention = false;
      w.lastVersion = undefined;
      w.entries = [
        entry,
        ...w.entries.filter((e) => e.id !== entry.id && !(e.memberId === memberId && e.stage !== 'running')),
      ].slice(0, 50);
    });
    this.changed();
  }
  snapshot(g: OrgChatGroup, now = Date.now()): Snapshot | undefined {
    const s = this.store.getState(),
      w = g.supervision;
    if (!w || g.kind !== 'project' || s.workflow?.autonomousThinkingEnabled === false) return;
    const entries = w.entries.map((e) => {
      const task = e.stage === 'running' ? this.runner.getTask?.(e.id) : undefined;
      const at = task?.lastOutputAt || e.at;
      const stage: Stage =
        e.stage !== 'running'
          ? e.stage
          : !task
            ? 'interrupted'
            : now - Date.parse(at) >= w.minutes * 60000
              ? 'quiet'
              : 'running';
      return { ...e, stage, at };
    });
    const approvals =
      g.status === 'pending_confirm'
        ? (s.orgMessages || [])
            .filter((m) => m.groupId === g.id && m.rosterProposal?.status === 'pending')
            .map((m) => m.rosterProposal?.proposalId)
        : [];
    const waitingApproval = approvals.length > 0;
    const quotaResumes = (s.orgPendingQuotaResumes || [])
      .filter((q) => q.groupId === g.id && q.status === 'waiting')
      .map((q) => q.resumeAt);
    const openTicketRows = this.ledger
      ? this.ledger.listTickets({ groupId: g.id, openOnly: true, limit: 8 })
      : [];
    const openTickets = openTicketRows.map((t) => ({
      id: t.id,
      title: cloudText(t.title, 80),
      status: t.status,
      cli: t.assignedCliId,
      member: t.assignedMemberName ? cloudText(t.assignedMemberName, 60) : undefined
    }));
    const degradedEngines = this.ledger
      ? this.ledger
          .listEngineHealth(now)
          .filter((h) => h.state !== 'healthy')
          .map((h) => ({
            cliId: h.cliId,
            state: h.state,
            category: h.category,
            untilAt: h.untilMs ? new Date(h.untilMs).toISOString() : undefined
          }))
      : [];
    const hasBlockedTicket = openTicketRows.some((t) => t.status === 'blocked' || t.status === 'needs_answer');
    const reason = waitingApproval
      ? 'approval'
      : quotaResumes.length
        ? 'quota'
        : ['failed', 'interrupted', 'quiet'].find((k) => entries.some((e) => e.stage === k)) ||
          (hasBlockedTicket
            ? 'blocked'
            : ['running', 'cancelled', 'delivered'].find((k) => entries.some((e) => e.stage === k)) || 'idle');
    const version = createHash('sha256')
      .update(
        JSON.stringify([
          w.id,
          entries.map((e) => [e.id, e.stage, e.stage === 'quiet' ? e.at : null]),
          approvals,
          quotaResumes,
          openTickets.filter((t) => t.status === 'blocked' || t.status === 'needs_answer').map((t) => [t.id, t.status]),
          degradedEngines.map((h) => [h.cliId, h.state])
        ])
      )
      .digest('hex')
      .slice(0, 24);
    return {
      groupId: g.id,
      project: cloudText(g.name, 100),
      version,
      observedAt: new Date(now).toISOString(),
      quietMinutes: w.minutes,
      members: entries.map((e) => ({ member: e.member, stage: e.stage, lastActivity: e.at })),
      waitingApproval,
      quotaResumes,
      ...(openTickets.length ? { openTickets } : {}),
      ...(degradedEngines.length ? { degradedEngines } : {}),
      reason,
    };
  }
  list() {
    return (this.store.getState().orgGroups || []).flatMap((g) => {
      const item = this.snapshot(g);
      return item ? [{ ...item, needsReview: g.supervision?.lastVersion !== item.version }] : [];
    });
  }
  accept(id: string, version: string, result: Advice) {
    const group = this.group(id),
      w = group?.supervision;
    const current = group && this.snapshot(group);
    if (!group || !w || !current || version !== current.version || version === w.lastVersion) return false;
    if (
      typeof result?.attention !== 'boolean' ||
      typeof result.note !== 'string' ||
      !result.note.trim() ||
      result.note.length > 500
    )
      return false;
    const note = cloudText(result.note, 500);
    this.record(group, w, current, note, 'cloud', result.attention);
    return true;
  }
  private record(
    group: OrgChatGroup,
    w: Watch,
    s: Snapshot,
    note: string,
    source: 'cloud' | 'local',
    attention: boolean
  ) {
    const alert = attention && !!reminders[s.reason] && w.lastAlert !== s.version;
    this.store.update(() => {
      w.note = note;
      w.source = source;
      w.attention = attention && !!reminders[s.reason];
      if (source === 'cloud') {
        w.lastVersion = s.version;
        w.lastChecked = new Date().toISOString();
      }
      if (alert) w.lastAlert = s.version;
    });
    this.changed();
    if (alert)
      this.notify?.(
        '【' + (source === 'cloud' ? 'Muse 项目督办' : '本地状态提醒') + ' · ' + group.name + '】' + note,
        group.id
      );
  }
  tick() {
    this.cloud?.releaseStale?.();
    for (const g of this.store.getState().orgGroups || []) {
      const w = g.supervision;
      if (!w || this.inFlight.has(g.id)) continue;
      const snapshot = this.snapshot(g);
      if (!snapshot || snapshot.reason === 'idle') {
        if (w.attention) {
          this.store.update(() => {
            w.attention = false;
            w.note = undefined;
            w.lastVersion = undefined;
          });
          this.changed();
        }
        continue;
      }
      if (snapshot.version === w.lastVersion) continue;
      if (w.attention && !reminders[snapshot.reason]) {
        this.store.update(() => {
          w.attention = false;
          w.note = undefined;
        });
        this.changed();
      }
      const { version, reason } = snapshot;
      if (
        w.lastAttemptVersion === version &&
        Date.now() - (w.lastAttempt || 0) < Math.max(15, w.minutes) * 60000
      )
        continue;
      const valid = () =>
        this.group(g.id) === g && this.snapshot(g)?.version === version && w.lastVersion !== version;
      this.store.update(() => {
        w.lastAttempt = Date.now();
        w.lastAttemptVersion = version;
      });
      this.inFlight.add(g.id);
      const finish = (advice: Advice | null) => {
        if (!valid()) return;
        if (advice) this.accept(g.id, version, advice);
        else
          this.record(
            g,
            w,
            snapshot,
            reminders[reason] || '暂未收到云端状态确认。',
            'local',
            !!reminders[reason]
          );
      };
      void Promise.resolve(this.cloud?.request('supervise', snapshot, valid, g.id) ?? null)
        .then(finish)
        .catch((e) => console.error('项目督办未完成', e))
        .finally(() => this.inFlight.delete(g.id));
    }
  }
}
