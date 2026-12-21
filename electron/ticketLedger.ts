import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Database } from 'node-sqlite3-wasm';
import type { EngineFailureCategory } from './engineErrors';
import type {
  TeamworkEdge,
  TeamworkEdgeRunState,
  TeamworkKvRecord,
  TeamworkLayoutPreset,
  TeamworkMetricDirection,
  TeamworkMetricPoint,
  TeamworkNode,
  TeamworkNodeRunState,
  TeamworkQuestionPolicy,
  TeamworkRunRecord,
  TeamworkRunStatus,
  TeamworkWorkflowConfig,
  TeamworkWorkflowRecord
} from './teamworkEngine';
import type {
  DiscussionOutcome,
  DiscussionParticipant,
  DiscussionProposal,
  DiscussionRunRecord,
  DiscussionRunStatus,
  DiscussionTurnRecord,
  DiscussionTurnResult,
  DiscussionUserNote,
  GroupDiscussionMode,
  GroupDiscussionSettings,
  GroupStance,
  GroupTopicRecord
} from './groupDiscussion';

export type TicketStatus =
  | 'queued'
  | 'working'
  | 'needs_answer'
  | 'needs_review'
  | 'blocked'
  | 'done'
  | 'cancelled';

export const OPEN_TICKET_STATUSES: ReadonlySet<TicketStatus> = new Set([
  'queued',
  'working',
  'needs_answer',
  'needs_review',
  'blocked'
]);

export interface TicketAttemptRecord {
  attemptId: string;
  taskId: string;
  memberId: string;
  memberName: string;
  cliId: string;
  model: string;
  effort: string;
  status: 'working' | 'done' | 'failed' | 'cancelled' | 'interrupted' | 'reassigned';
  startedAt: number;
  finishedAt?: number;
  failureCategory?: EngineFailureCategory;
  failureReason?: string;
  handoffFromCliId?: string;
  resultExcerpt?: string;
}

export interface DispatchTicketRecord {
  id: string;
  groupId: string;
  requestId: string;
  title: string;
  request: string;
  status: TicketStatus;
  paused: boolean;
  assignedMemberId?: string;
  assignedMemberName?: string;
  assignedCliId?: string;
  assignedModel?: string;
  assignedEffort?: string;
  upstreamMemberId?: string;
  workspacePath?: string;
  attempts: TicketAttemptRecord[];
  resultExcerpt?: string;
  note?: string;
  source: 'user' | 'muse' | 'schedule' | 'auto_fallback';
  activeTaskId?: string;
  createdAt: number;
  updatedAt: number;
}

export type EngineHealthState = 'healthy' | 'cooldown' | 'login_required';

export interface EngineHealthRecord {
  cliId: string;
  state: EngineHealthState;
  untilMs?: number;
  category?: EngineFailureCategory;
  reason?: string;
  updatedAt: number;
}

export type ScheduleKind = 'once' | 'daily' | 'weekly' | 'interval';
export type ScheduleDeliveryMode = 'notify' | 'ticket' | 'muse_report';

export interface ScheduledJobRecord {
  id: string;
  groupId: string;
  title: string;
  prompt: string;
  scheduleKind: ScheduleKind;
  scheduleExpr: string;
  deliveryMode: ScheduleDeliveryMode;
  memberId?: string;
  enabled: boolean;
  nextRunAt?: number;
  lastRunAt?: number;
  lastStatus?: 'ok' | 'failed' | 'skipped';
  lastSummary?: string;
  createdBy: 'user' | 'muse';
  createdAt: number;
  updatedAt: number;
}

const MAX_ATTEMPTS = 32;
const RESULT_EXCERPT_LIMIT = 4000;
const DAY_NAME_MAP: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  '周日': 0,
  '周天': 0,
  '周一': 1,
  '周二': 2,
  '周三': 3,
  '周四': 4,
  '周五': 5,
  '周六': 6
};

export function parseIntervalMs(expr: string, minMs = 5 * 60_000): number | undefined {
  const m = String(expr || '').trim().toLowerCase().match(/^(\d+)\s*(s|sec|m|min|h|hr|d)$/);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const unit = m[2];
  const ms =
    unit === 's' || unit === 'sec'
      ? n * 1000
      : unit === 'm' || unit === 'min'
        ? n * 60_000
        : unit === 'h' || unit === 'hr'
          ? n * 3_600_000
          : n * 86_400_000;
  if (ms < minMs || ms > 30 * 86_400_000) return undefined;
  return ms;
}

export function computeNextRunAt(
  kind: ScheduleKind,
  expr: string,
  fromMs = Date.now(),
  opts?: { minIntervalMs?: number }
): number | undefined {
  const raw = String(expr || '').trim();
  if (!raw) return undefined;

  if (kind === 'once') {
    if (raw.toLowerCase().startsWith('in:')) {
      const ms = parseIntervalMs(raw.slice(3), opts?.minIntervalMs ?? 60_000);
      return ms ? fromMs + ms : undefined;
    }
    const ts = Date.parse(raw);
    if (!Number.isFinite(ts)) return undefined;
    return ts;
  }

  if (kind === 'interval') {
    const ms = parseIntervalMs(raw, opts?.minIntervalMs ?? 5 * 60_000);
    return ms ? fromMs + ms : undefined;
  }

  if (kind === 'daily') {
    const m = raw.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!m) return undefined;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    const d = new Date(fromMs);
    d.setSeconds(0, 0);
    d.setHours(hh, mm, 0, 0);
    if (d.getTime() <= fromMs) {
      d.setDate(d.getDate() + 1);
    }
    return d.getTime();
  }

  if (kind === 'weekly') {
    const parts = raw.split('@');
    if (parts.length !== 2) return undefined;
    const timeM = parts[1].trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!timeM) return undefined;
    const hh = Number(timeM[1]);
    const mm = Number(timeM[2]);
    const days = new Set<number>();
    for (const token of parts[0].split(/[,，\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)) {
      if (/^[0-6]$/.test(token)) {
        days.add(Number(token));
      } else if (token === '7') {
        days.add(0);
      } else if (token in DAY_NAME_MAP) {
        days.add(DAY_NAME_MAP[token]);
      }
    }
    if (days.size === 0) return undefined;
    for (let offset = 0; offset <= 7; offset += 1) {
      const candidate = new Date(fromMs);
      candidate.setDate(candidate.getDate() + offset);
      candidate.setHours(hh, mm, 0, 0);
      if (days.has(candidate.getDay()) && candidate.getTime() > fromMs) {
        return candidate.getTime();
      }
    }
  }
  return undefined;
}

export function normalizeScheduleExpr(
  kind: ScheduleKind,
  expr: string
): { ok: true; normalized: string } | { ok: false; error: string } {
  const raw = String(expr || '').trim();
  if (!raw) return { ok: false, error: '请填写执行时间规则' };
  if (kind === 'daily') {
    const m = raw.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (!m) return { ok: false, error: '每日时间格式应为 HH:mm（例如 08:30）' };
    return { ok: true, normalized: `${String(Number(m[1])).padStart(2, '0')}:${m[2]}` };
  }
  if (kind === 'weekly') {
    const next = computeNextRunAt('weekly', raw, Date.now());
    if (!next) return { ok: false, error: '每周规则格式应为 mon,fri@09:00 或 1,3,5@09:00' };
    return { ok: true, normalized: raw };
  }
  if (kind === 'interval') {
    if (!parseIntervalMs(raw, 5 * 60_000)) {
      return { ok: false, error: '间隔格式应为 15m / 2h / 1d（最小 5 分钟）' };
    }
    return { ok: true, normalized: raw.toLowerCase() };
  }
  if (kind === 'once') {
    const next = computeNextRunAt('once', raw, Date.now(), { minIntervalMs: 60_000 });
    if (!next) return { ok: false, error: '一次性时间格式应为 ISO 时间或 in:30m' };
    return { ok: true, normalized: new Date(next).toISOString() };
  }
  return { ok: false, error: '不支持的定时类型' };
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class TicketLedger {
  private db: Database;
  readonly dbPath: string;

  constructor(dirOrMemory: string) {
    if (dirOrMemory === ':memory:') {
      this.dbPath = ':memory:';
      this.db = new Database(':memory:');
    } else {
      fs.mkdirSync(dirOrMemory, { recursive: true });
      this.dbPath = path.join(dirOrMemory, 'ledger.sqlite');
      this.db = new Database(this.dbPath);
    }
    this.initSchema();
  }

  private initSchema(): void {
    try {
      const version = Number(this.db.get('PRAGMA user_version')?.user_version || 0);
      if (version === 0) {
        this.db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS tickets (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            request_id TEXT NOT NULL,
            title TEXT NOT NULL,
            request TEXT NOT NULL,
            status TEXT NOT NULL,
            paused INTEGER NOT NULL DEFAULT 0,
            assigned_member_id TEXT,
            assigned_member_name TEXT,
            assigned_cli_id TEXT,
            assigned_model TEXT,
            assigned_effort TEXT,
            upstream_member_id TEXT,
            workspace_path TEXT,
            attempts_json TEXT NOT NULL DEFAULT '[]',
            result_excerpt TEXT,
            note TEXT,
            source TEXT NOT NULL DEFAULT 'user',
            active_task_id TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(group_id, request_id)
          );
          CREATE INDEX IF NOT EXISTS tickets_group_status ON tickets(group_id, status, updated_at DESC);
          CREATE INDEX IF NOT EXISTS tickets_active_task ON tickets(active_task_id);

          CREATE TABLE IF NOT EXISTS engine_health (
            cli_id TEXT PRIMARY KEY,
            state TEXT NOT NULL,
            until_ms INTEGER,
            category TEXT,
            reason TEXT,
            updated_at INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS scheduled_jobs (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            title TEXT NOT NULL,
            prompt TEXT NOT NULL,
            schedule_kind TEXT NOT NULL,
            schedule_expr TEXT NOT NULL,
            delivery_mode TEXT NOT NULL,
            member_id TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            next_run_at INTEGER,
            last_run_at INTEGER,
            last_status TEXT,
            last_summary TEXT,
            created_by TEXT NOT NULL DEFAULT 'user',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS scheduled_jobs_due ON scheduled_jobs(enabled, next_run_at);

          CREATE TABLE IF NOT EXISTS scheduled_job_runs (
            id TEXT PRIMARY KEY,
            job_id TEXT NOT NULL,
            fire_key TEXT NOT NULL,
            ticket_id TEXT,
            status TEXT NOT NULL,
            summary TEXT,
            created_at INTEGER NOT NULL,
            UNIQUE(job_id, fire_key)
          );
          PRAGMA user_version = 1;
          COMMIT;`);
      }
      const afterV1 = Number(this.db.get('PRAGMA user_version')?.user_version || 0);
      if (afterV1 === 1) {
        this.db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS group_topics (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            title TEXT NOT NULL,
            archived INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS group_topics_group ON group_topics(group_id, archived, updated_at DESC);

          CREATE TABLE IF NOT EXISTS group_discussion_settings (
            group_id TEXT PRIMARY KEY,
            mode TEXT NOT NULL,
            order_json TEXT NOT NULL DEFAULT '[]',
            max_rounds INTEGER NOT NULL DEFAULT 3,
            updated_at INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS group_discussions (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            topic_id TEXT,
            mode TEXT NOT NULL,
            topic TEXT NOT NULL,
            participants_json TEXT NOT NULL,
            max_rounds INTEGER NOT NULL,
            stage TEXT NOT NULL,
            round INTEGER NOT NULL,
            status TEXT NOT NULL,
            pause_reason TEXT,
            outcome TEXT,
            proposal_json TEXT,
            proposal_seq INTEGER NOT NULL DEFAULT 0,
            notes_json TEXT NOT NULL DEFAULT '[]',
            summary TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            finished_at INTEGER
          );
          CREATE INDEX IF NOT EXISTS group_discussions_group ON group_discussions(group_id, status, updated_at DESC);

          CREATE TABLE IF NOT EXISTS group_discussion_turns (
            id TEXT PRIMARY KEY,
            discussion_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            round INTEGER NOT NULL,
            position INTEGER NOT NULL,
            attempt INTEGER NOT NULL,
            member_id TEXT NOT NULL,
            member_name TEXT NOT NULL,
            cli_id TEXT NOT NULL,
            blind INTEGER NOT NULL DEFAULT 0,
            seen_proposal_id TEXT,
            task_id TEXT,
            state TEXT NOT NULL,
            result TEXT,
            reply_text TEXT,
            stance_json TEXT,
            acknowledged INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            settled_at INTEGER
          );
          CREATE INDEX IF NOT EXISTS group_discussion_turns_run ON group_discussion_turns(discussion_id, seq ASC);
          CREATE INDEX IF NOT EXISTS group_discussion_turns_task ON group_discussion_turns(task_id);
          PRAGMA user_version = 2;
          COMMIT;`);
      }
      const afterV2 = Number(this.db.get('PRAGMA user_version')?.user_version || 0);
      if (afterV2 === 2) {
        this.db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS teamwork_workflows (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            question_policy TEXT NOT NULL DEFAULT 'auto_resolve',
            layout_preset TEXT NOT NULL DEFAULT 'horizontal',
            nodes_json TEXT NOT NULL DEFAULT '[]',
            edges_json TEXT NOT NULL DEFAULT '[]',
            draft_goal TEXT,
            meta_json TEXT NOT NULL DEFAULT '{}',
            created_by TEXT NOT NULL DEFAULT 'user',
            revision INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS teamwork_workflows_group ON teamwork_workflows(group_id, updated_at DESC);

          CREATE TABLE IF NOT EXISTS teamwork_runs (
            id TEXT PRIMARY KEY,
            workflow_id TEXT NOT NULL,
            group_id TEXT NOT NULL,
            goal TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL,
            started_at INTEGER NOT NULL,
            finished_at INTEGER,
            error TEXT,
            node_states_json TEXT NOT NULL DEFAULT '{}',
            edge_states_json TEXT NOT NULL DEFAULT '{}',
            summary TEXT,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS teamwork_runs_workflow ON teamwork_runs(workflow_id, started_at DESC);
          CREATE INDEX IF NOT EXISTS teamwork_runs_group ON teamwork_runs(group_id, status, started_at DESC);
          PRAGMA user_version = 4;
          COMMIT;`);
      } else if (afterV2 === 3) {
        this.db.exec(`BEGIN IMMEDIATE;
          ALTER TABLE teamwork_workflows ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}';
          PRAGMA user_version = 4;
          COMMIT;`);
      } else if (afterV2 !== 4 && afterV2 !== 5) {
        throw new Error(`工单账本数据库版本不受支持 (v${afterV2})，未自动重建`);
      }
      const afterV4 = Number(this.db.get('PRAGMA user_version')?.user_version ?? 0);
      if (afterV4 === 4) {
        this.db.exec(`BEGIN IMMEDIATE;
          ALTER TABLE teamwork_runs ADD COLUMN checkpoint_json TEXT;
          CREATE TABLE IF NOT EXISTS teamwork_kv (
            id TEXT PRIMARY KEY,
            group_id TEXT NOT NULL,
            workflow_scope TEXT NOT NULL DEFAULT '',
            kv_key TEXT NOT NULL,
            value_json TEXT NOT NULL,
            numeric_value REAL,
            best_value REAL,
            direction TEXT,
            run_id TEXT,
            history_json TEXT NOT NULL DEFAULT '[]',
            updated_at INTEGER NOT NULL,
            UNIQUE(group_id, workflow_scope, kv_key)
          );
          CREATE INDEX IF NOT EXISTS teamwork_kv_group ON teamwork_kv(group_id, workflow_scope, updated_at DESC);
          PRAGMA user_version = 5;
          COMMIT;`);
      } else if (afterV4 !== 5) {
        throw new Error(`工单账本数据库版本不受支持 (v${afterV4})，未自动重建`);
      }
      if (this.db.get('PRAGMA quick_check')?.quick_check !== 'ok') {
        throw new Error('工单账本数据库完整性校验失败');
      }
    } catch (err) {
      if (this.db.inTransaction) this.db.exec('ROLLBACK');
      this.db.close();
      throw err;
    }
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  private mapTicket(row: Record<string, unknown>): DispatchTicketRecord {
    return {
      id: String(row.id),
      groupId: String(row.group_id),
      requestId: String(row.request_id),
      title: String(row.title),
      request: String(row.request),
      status: String(row.status) as TicketStatus,
      paused: Boolean(row.paused),
      assignedMemberId: row.assigned_member_id ? String(row.assigned_member_id) : undefined,
      assignedMemberName: row.assigned_member_name ? String(row.assigned_member_name) : undefined,
      assignedCliId: row.assigned_cli_id ? String(row.assigned_cli_id) : undefined,
      assignedModel: row.assigned_model ? String(row.assigned_model) : undefined,
      assignedEffort: row.assigned_effort ? String(row.assigned_effort) : undefined,
      upstreamMemberId: row.upstream_member_id ? String(row.upstream_member_id) : undefined,
      workspacePath: row.workspace_path ? String(row.workspace_path) : undefined,
      attempts: safeJsonParse<TicketAttemptRecord[]>(row.attempts_json, []),
      resultExcerpt: row.result_excerpt ? String(row.result_excerpt) : undefined,
      note: row.note ? String(row.note) : undefined,
      source: (row.source ? String(row.source) : 'user') as DispatchTicketRecord['source'],
      activeTaskId: row.active_task_id ? String(row.active_task_id) : undefined,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }

  private mapHealth(row: Record<string, unknown>): EngineHealthRecord {
    return {
      cliId: String(row.cli_id),
      state: String(row.state) as EngineHealthState,
      untilMs: row.until_ms != null ? Number(row.until_ms) : undefined,
      category: row.category ? (String(row.category) as EngineFailureCategory) : undefined,
      reason: row.reason ? String(row.reason) : undefined,
      updatedAt: Number(row.updated_at)
    };
  }

  private mapSchedule(row: Record<string, unknown>): ScheduledJobRecord {
    return {
      id: String(row.id),
      groupId: String(row.group_id),
      title: String(row.title),
      prompt: String(row.prompt),
      scheduleKind: String(row.schedule_kind) as ScheduleKind,
      scheduleExpr: String(row.schedule_expr),
      deliveryMode: String(row.delivery_mode) as ScheduleDeliveryMode,
      memberId: row.member_id ? String(row.member_id) : undefined,
      enabled: Boolean(row.enabled),
      nextRunAt: row.next_run_at != null ? Number(row.next_run_at) : undefined,
      lastRunAt: row.last_run_at != null ? Number(row.last_run_at) : undefined,
      lastStatus: row.last_status ? (String(row.last_status) as ScheduledJobRecord['lastStatus']) : undefined,
      lastSummary: row.last_summary ? String(row.last_summary) : undefined,
      createdBy: (row.created_by ? String(row.created_by) : 'user') as 'user' | 'muse',
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }

  // ---- Tickets ----

  createTicket(input: {
    groupId: string;
    requestId?: string;
    title?: string;
    request: string;
    assignedMemberId?: string;
    assignedMemberName?: string;
    assignedCliId?: string;
    assignedModel?: string;
    assignedEffort?: string;
    upstreamMemberId?: string;
    workspacePath?: string;
    source?: DispatchTicketRecord['source'];
    status?: TicketStatus;
  }): { ticket: DispatchTicketRecord; duplicate: boolean } {
    const requestId = (input.requestId || `req_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`).slice(0, 128);
    const existing = this.db.get(
      'SELECT * FROM tickets WHERE group_id = ? AND request_id = ?',
      [input.groupId, requestId]
    );
    if (existing) {
      return { ticket: this.mapTicket(existing as Record<string, unknown>), duplicate: true };
    }
    const now = Date.now();
    const id = `tkt-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const cleanRequest = String(input.request || '').trim().slice(0, 24000);
    const title = (input.title || cleanRequest.split(/\r?\n/)[0] || '未命名工单').trim().slice(0, 100);
    this.db.run(
      `INSERT INTO tickets (
        id, group_id, request_id, title, request, status, paused,
        assigned_member_id, assigned_member_name, assigned_cli_id, assigned_model, assigned_effort,
        upstream_member_id, workspace_path, attempts_json, result_excerpt, note, source, active_task_id,
        created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        input.groupId,
        requestId,
        title,
        cleanRequest,
        input.status || 'queued',
        0,
        input.assignedMemberId || null,
        input.assignedMemberName || null,
        input.assignedCliId || null,
        input.assignedModel || null,
        input.assignedEffort || null,
        input.upstreamMemberId || null,
        input.workspacePath || null,
        '[]',
        null,
        null,
        input.source || 'user',
        null,
        now,
        now
      ]
    );
    return { ticket: this.getTicket(id)!, duplicate: false };
  }

  getTicket(ticketId: string): DispatchTicketRecord | undefined {
    const row = this.db.get('SELECT * FROM tickets WHERE id = ?', [ticketId]);
    return row ? this.mapTicket(row as Record<string, unknown>) : undefined;
  }

  findTicketByTaskId(taskId: string): DispatchTicketRecord | undefined {
    const row = this.db.get('SELECT * FROM tickets WHERE active_task_id = ?', [taskId]);
    return row ? this.mapTicket(row as Record<string, unknown>) : undefined;
  }

  listTickets(filter?: { groupId?: string; openOnly?: boolean; offset?: number; limit?: number }): DispatchTicketRecord[] {
    const limit = Math.min(200, Math.max(1, filter?.limit || 80));
    const where: string[] = [];
    const args: Array<string | number> = [];
    if (filter?.groupId) {
      where.push('group_id = ?');
      args.push(filter.groupId);
    }
    if (filter?.openOnly) {
      where.push("status IN ('queued','working','needs_answer','needs_review','blocked')");
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    // Keep open tickets ahead of completed/cancelled history so newer done tickets don't hide pending work
    const rows = this.db.all(
      `SELECT * FROM tickets ${whereSql}
       ORDER BY CASE WHEN status IN ('queued','working','needs_answer','needs_review','blocked') THEN 0 ELSE 1 END ASC,
                updated_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [...args, limit, Math.max(0, Math.floor(filter?.offset || 0))]
    );
    return rows.map((r) => this.mapTicket(r as Record<string, unknown>));
  }

  recordAttemptStart(
    ticketId: string,
    attempt: {
      taskId: string;
      memberId: string;
      memberName: string;
      cliId: string;
      model: string;
      effort: string;
      workspacePath?: string;
      handoffFromCliId?: string;
      startedAt?: number;
    }
  ): DispatchTicketRecord | undefined {
    const t = this.getTicket(ticketId);
    if (!t) return undefined;
    const now = attempt.startedAt ?? Date.now();
    const rec: TicketAttemptRecord = {
      attemptId: `att-${now.toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
      taskId: attempt.taskId,
      memberId: attempt.memberId,
      memberName: attempt.memberName,
      cliId: attempt.cliId,
      model: attempt.model,
      effort: attempt.effort,
      status: 'working',
      startedAt: now,
      handoffFromCliId: attempt.handoffFromCliId
    };
    const nextAttempts = [...t.attempts, rec].slice(-MAX_ATTEMPTS);
    this.db.run(
      `UPDATE tickets SET
        status = 'working',
        paused = 0,
        assigned_member_id = ?,
        assigned_member_name = ?,
        assigned_cli_id = ?,
        assigned_model = ?,
        assigned_effort = ?,
        workspace_path = COALESCE(?, workspace_path),
        attempts_json = ?,
        active_task_id = ?,
        updated_at = ?
      WHERE id = ?`,
      [
        attempt.memberId,
        attempt.memberName,
        attempt.cliId,
        attempt.model,
        attempt.effort,
        attempt.workspacePath || null,
        JSON.stringify(nextAttempts),
        attempt.taskId,
        now,
        ticketId
      ]
    );
    return this.getTicket(ticketId);
  }

  recordAttemptFinish(
    ticketId: string,
    params: {
      taskId: string;
      attemptStatus: TicketAttemptRecord['status'];
      nextTicketStatus: TicketStatus;
      resultExcerpt?: string;
      failureCategory?: EngineFailureCategory;
      failureReason?: string;
      note?: string;
      finishedAt?: number;
    }
  ): DispatchTicketRecord | undefined {
    const t = this.getTicket(ticketId);
    if (!t) return undefined;
    const now = params.finishedAt ?? Date.now();
    const excerpt = params.resultExcerpt ? params.resultExcerpt.slice(0, RESULT_EXCERPT_LIMIT) : undefined;
    const attempts = t.attempts.map((a) =>
      a.taskId === params.taskId
        ? {
            ...a,
            status: params.attemptStatus,
            finishedAt: now,
            failureCategory: params.failureCategory,
            failureReason: params.failureReason?.slice(0, 300),
            resultExcerpt: excerpt?.slice(0, 1200)
          }
        : a
    );
    const keepActive = params.nextTicketStatus === 'working' ? t.activeTaskId || null : null;
    this.db.run(
      `UPDATE tickets SET
        status = ?,
        attempts_json = ?,
        result_excerpt = COALESCE(?, result_excerpt),
        note = COALESCE(?, note),
        active_task_id = ?,
        updated_at = ?
      WHERE id = ?`,
      [
        params.nextTicketStatus,
        JSON.stringify(attempts),
        excerpt || null,
        params.note ?? null,
        keepActive,
        now,
        ticketId
      ]
    );
    return this.getTicket(ticketId);
  }

  updateTicketStatus(
    ticketId: string,
    patch: { status?: TicketStatus; paused?: boolean; note?: string; clearActiveTask?: boolean }
  ): DispatchTicketRecord | undefined {
    const t = this.getTicket(ticketId);
    if (!t) return undefined;
    const now = Date.now();
    this.db.run(
      `UPDATE tickets SET
        status = ?,
        paused = ?,
        note = ?,
        active_task_id = ?,
        updated_at = ?
      WHERE id = ?`,
      [
        patch.status ?? t.status,
        patch.paused !== undefined ? (patch.paused ? 1 : 0) : t.paused ? 1 : 0,
        patch.note !== undefined ? patch.note : t.note ?? null,
        patch.clearActiveTask ? null : t.activeTaskId ?? null,
        now,
        ticketId
      ]
    );
    return this.getTicket(ticketId);
  }

  deleteTicket(ticketId: string): boolean {
    const res = this.db.run('DELETE FROM tickets WHERE id = ?', [ticketId]);
    return Number(res?.changes || 0) > 0;
  }

  /**
   * Startup reconciliation: any 'working' ticket whose active_task_id is not alive in the current process
   * is honestly settled to 'blocked' without silently replaying side effects.
   */
  reconcileInterruptedOnStartup(aliveTaskIds: ReadonlySet<string> = new Set()): DispatchTicketRecord[] {
    const rows = this.db.all("SELECT * FROM tickets WHERE status = 'working'");
    const reconciled: DispatchTicketRecord[] = [];
    const now = Date.now();
    for (const raw of rows) {
      const t = this.mapTicket(raw as Record<string, unknown>);
      if (t.activeTaskId && aliveTaskIds.has(t.activeTaskId)) continue;
      const attempts = t.attempts.map((a) =>
        a.status === 'working'
          ? {
              ...a,
              status: 'interrupted' as const,
              finishedAt: now,
              failureCategory: 'engine-incomplete' as const,
              failureReason: '应用重启或进程退出导致执行中断'
            }
          : a
      );
      const note = '上次程序重启或意外退出导致执行中断，系统已保留工作区现场，未自动重跑有副作用的任务。请核对工作区改动后点击「恢复继续」或「取消」。';
      this.db.run(
        `UPDATE tickets SET status = 'blocked', attempts_json = ?, note = ?, active_task_id = NULL, updated_at = ? WHERE id = ?`,
        [JSON.stringify(attempts), note, now, t.id]
      );
      const updated = this.getTicket(t.id);
      if (updated) reconciled.push(updated);
    }
    return reconciled;
  }

  // ---- Engine Health ----

  recordEngineFailure(
    cliId: string,
    params: {
      state: 'cooldown' | 'login_required';
      category: EngineFailureCategory;
      reason: string;
      untilMs?: number;
      now?: number;
    }
  ): EngineHealthRecord {
    const now = params.now ?? Date.now();
    this.db.run(
      `INSERT INTO engine_health (cli_id, state, until_ms, category, reason, updated_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(cli_id) DO UPDATE SET
         state = excluded.state,
         until_ms = excluded.until_ms,
         category = excluded.category,
         reason = excluded.reason,
         updated_at = excluded.updated_at`,
      [
        cliId,
        params.state,
        params.state === 'cooldown' ? params.untilMs ?? now + 2 * 60_000 : null,
        params.category,
        String(params.reason || '').slice(0, 260),
        now
      ]
    );
    return this.getEngineHealth(cliId, now);
  }

  /**
   * Strict monotonicity rule (from TaroBird): a success clears an existing cooldown/login_required
   * ONLY if the attempt started strictly AFTER the failure was recorded.
   */
  recordEngineSuccess(cliId: string, attemptStartedAtMs: number, now = Date.now()): EngineHealthRecord {
    const row = this.db.get('SELECT * FROM engine_health WHERE cli_id = ?', [cliId]);
    if (!row) {
      return { cliId, state: 'healthy', updatedAt: now };
    }
    const existing = this.mapHealth(row as Record<string, unknown>);
    if (existing.state !== 'healthy' && attemptStartedAtMs <= existing.updatedAt) {
      return existing;
    }
    this.db.run(
      `INSERT INTO engine_health (cli_id, state, until_ms, category, reason, updated_at)
       VALUES (?, 'healthy', NULL, NULL, NULL, ?)
       ON CONFLICT(cli_id) DO UPDATE SET
         state = 'healthy', until_ms = NULL, category = NULL, reason = NULL, updated_at = excluded.updated_at`,
      [cliId, now]
    );
    return { cliId, state: 'healthy', updatedAt: now };
  }

  resetEngineHealth(cliId: string, now = Date.now()): EngineHealthRecord {
    this.db.run(
      `INSERT INTO engine_health (cli_id, state, until_ms, category, reason, updated_at)
       VALUES (?, 'healthy', NULL, NULL, NULL, ?)
       ON CONFLICT(cli_id) DO UPDATE SET
         state = 'healthy', until_ms = NULL, category = NULL, reason = NULL, updated_at = excluded.updated_at`,
      [cliId, now]
    );
    return { cliId, state: 'healthy', updatedAt: now };
  }

  getEngineHealth(cliId: string, now = Date.now()): EngineHealthRecord {
    const row = this.db.get('SELECT * FROM engine_health WHERE cli_id = ?', [cliId]);
    if (!row) return { cliId, state: 'healthy', updatedAt: 0 };
    const h = this.mapHealth(row as Record<string, unknown>);
    if (h.state === 'cooldown' && h.untilMs != null && h.untilMs <= now) {
      this.resetEngineHealth(cliId, now);
      return { cliId, state: 'healthy', updatedAt: now };
    }
    return h;
  }

  listEngineHealth(now = Date.now()): EngineHealthRecord[] {
    const rows = this.db.all('SELECT * FROM engine_health ORDER BY cli_id ASC');
    const out: EngineHealthRecord[] = [];
    for (const raw of rows) {
      const h = this.mapHealth(raw as Record<string, unknown>);
      if (h.state === 'cooldown' && h.untilMs != null && h.untilMs <= now) {
        this.resetEngineHealth(h.cliId, now);
        out.push({ cliId: h.cliId, state: 'healthy', updatedAt: now });
      } else {
        out.push(h);
      }
    }
    return out;
  }

  isEngineHealthy(cliId: string, now = Date.now()): boolean {
    return this.getEngineHealth(cliId, now).state === 'healthy';
  }

  // ---- Scheduled Jobs ----

  createSchedule(
    input: {
      groupId: string;
      title: string;
      prompt: string;
      scheduleKind: ScheduleKind;
      scheduleExpr: string;
      deliveryMode?: ScheduleDeliveryMode;
      memberId?: string;
      enabled?: boolean;
      createdBy?: 'user' | 'muse';
    },
    opts?: { now?: number; minIntervalMs?: number }
  ): ScheduledJobRecord {
    const now = opts?.now ?? Date.now();
    const nextRunAt = computeNextRunAt(input.scheduleKind, input.scheduleExpr, now, {
      minIntervalMs: opts?.minIntervalMs
    });
    if (!nextRunAt) {
      throw new Error('定时规则格式无效，请检查时间表达（如每日 08:30、每周 mon,fri@09:00、间隔 60m）');
    }
    const id = `sched-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const enabled = input.enabled !== false;
    this.db.run(
      `INSERT INTO scheduled_jobs (
        id, group_id, title, prompt, schedule_kind, schedule_expr, delivery_mode, member_id,
        enabled, next_run_at, last_run_at, last_status, last_summary, created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        id,
        input.groupId,
        String(input.title || input.prompt).trim().slice(0, 100),
        String(input.prompt || '').trim().slice(0, 8000),
        input.scheduleKind,
        String(input.scheduleExpr).trim(),
        input.deliveryMode || 'ticket',
        input.memberId || null,
        enabled ? 1 : 0,
        enabled ? nextRunAt : null,
        null,
        null,
        null,
        input.createdBy || 'user',
        now,
        now
      ]
    );
    return this.getSchedule(id)!;
  }

  getSchedule(jobId: string): ScheduledJobRecord | undefined {
    const row = this.db.get('SELECT * FROM scheduled_jobs WHERE id = ?', [jobId]);
    return row ? this.mapSchedule(row as Record<string, unknown>) : undefined;
  }

  listSchedules(groupId?: string): ScheduledJobRecord[] {
    const rows = groupId
      ? this.db.all('SELECT * FROM scheduled_jobs WHERE group_id = ? ORDER BY enabled DESC, updated_at DESC', [groupId])
      : this.db.all('SELECT * FROM scheduled_jobs ORDER BY enabled DESC, updated_at DESC');
    return rows.map((r) => this.mapSchedule(r as Record<string, unknown>));
  }

  toggleSchedule(jobId: string, enabled: boolean, now = Date.now()): ScheduledJobRecord | undefined {
    const job = this.getSchedule(jobId);
    if (!job) return undefined;
    const nextRunAt = enabled ? computeNextRunAt(job.scheduleKind, job.scheduleExpr, now) ?? null : null;
    this.db.run(
      'UPDATE scheduled_jobs SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?',
      [enabled ? 1 : 0, nextRunAt, now, jobId]
    );
    return this.getSchedule(jobId);
  }

  deleteSchedule(jobId: string): boolean {
    this.db.run('DELETE FROM scheduled_job_runs WHERE job_id = ?', [jobId]);
    const res = this.db.run('DELETE FROM scheduled_jobs WHERE id = ?', [jobId]);
    return Number(res?.changes || 0) > 0;
  }

  /**
   * Atomically claims all due scheduled jobs for the current timestamp using an idempotent fire_key
   * so process restarts or overlapping timer ticks never double-fire the same schedule slot.
   */
  claimDueSchedules(now = Date.now(), opts?: { minIntervalMs?: number }): Array<{ job: ScheduledJobRecord; fireKey: string }> {
    const rows = this.db.all(
      'SELECT * FROM scheduled_jobs WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT 20',
      [now]
    );
    const claimed: Array<{ job: ScheduledJobRecord; fireKey: string }> = [];
    for (const raw of rows) {
      const job = this.mapSchedule(raw as Record<string, unknown>);
      const slotMs = job.nextRunAt ?? now;
      const fireKey = `${job.id}:${Math.floor(slotMs / 60_000)}`;
      const already = this.db.get(
        'SELECT id FROM scheduled_job_runs WHERE job_id = ? AND fire_key = ?',
        [job.id, fireKey]
      );
      const nextEnabled = job.scheduleKind === 'once' ? 0 : 1;
      const nextRunAt =
        nextEnabled
          ? computeNextRunAt(job.scheduleKind, job.scheduleExpr, Math.max(now, slotMs + 1000), {
              minIntervalMs: opts?.minIntervalMs
            }) ?? null
          : null;
      if (already) {
        this.db.run(
          'UPDATE scheduled_jobs SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?',
          [nextEnabled, nextRunAt, now, job.id]
        );
        continue;
      }
      this.db.run(
        'INSERT INTO scheduled_job_runs (id, job_id, fire_key, ticket_id, status, summary, created_at) VALUES (?,?,?,?,?,?,?)',
        [`srun-${now.toString(36)}-${crypto.randomBytes(2).toString('hex')}`, job.id, fireKey, null, 'claimed', null, now]
      );
      this.db.run(
        'UPDATE scheduled_jobs SET enabled = ?, next_run_at = ?, last_run_at = ?, updated_at = ? WHERE id = ?',
        [nextEnabled, nextRunAt, now, now, job.id]
      );
      claimed.push({ job: this.getSchedule(job.id)!, fireKey });
    }
    return claimed;
  }

  recordScheduleRunOutcome(
    jobId: string,
    fireKey: string,
    outcome: { status: 'ok' | 'failed' | 'skipped'; summary: string; ticketId?: string }
  ): void {
    const now = Date.now();
    this.db.run(
      'UPDATE scheduled_job_runs SET status = ?, summary = ?, ticket_id = COALESCE(?, ticket_id) WHERE job_id = ? AND fire_key = ?',
      [outcome.status, outcome.summary.slice(0, 600), outcome.ticketId || null, jobId, fireKey]
    );
    this.db.run(
      'UPDATE scheduled_jobs SET last_status = ?, last_summary = ?, updated_at = ? WHERE id = ?',
      [outcome.status, outcome.summary.slice(0, 600), now, jobId]
    );
  }

  // ---- Per-Group Topics (v2) ----

  private mapTopic(row: Record<string, unknown>): GroupTopicRecord {
    return {
      id: String(row.id),
      groupId: String(row.group_id),
      title: String(row.title),
      archived: Boolean(row.archived),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at)
    };
  }

  createTopic(groupId: string, title: string): GroupTopicRecord {
    const clean = String(title || '').trim().slice(0, 80);
    if (!clean) throw new Error('子话题名称不能为空');
    const now = Date.now();
    const id = `top-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    this.db.run(
      'INSERT INTO group_topics (id, group_id, title, archived, created_at, updated_at) VALUES (?,?,?,0,?,?)',
      [id, groupId, clean, now, now]
    );
    return this.getTopic(id)!;
  }

  getTopic(topicId: string): GroupTopicRecord | undefined {
    const row = this.db.get('SELECT * FROM group_topics WHERE id = ?', [topicId]);
    return row ? this.mapTopic(row as Record<string, unknown>) : undefined;
  }

  listTopics(groupId: string, includeArchived = false): GroupTopicRecord[] {
    const rows = includeArchived
      ? this.db.all('SELECT * FROM group_topics WHERE group_id = ? ORDER BY archived ASC, updated_at DESC', [groupId])
      : this.db.all('SELECT * FROM group_topics WHERE group_id = ? AND archived = 0 ORDER BY updated_at DESC', [groupId]);
    return rows.map((r) => this.mapTopic(r as Record<string, unknown>));
  }

  archiveTopic(topicId: string, archived = true): GroupTopicRecord | undefined {
    const now = Date.now();
    this.db.run('UPDATE group_topics SET archived = ?, updated_at = ? WHERE id = ?', [archived ? 1 : 0, now, topicId]);
    return this.getTopic(topicId);
  }

  // ---- Group Discussion Settings & Runs (v2) ----

  getDiscussionSettings(groupId: string): GroupDiscussionSettings {
    const row = this.db.get('SELECT * FROM group_discussion_settings WHERE group_id = ?', [groupId]);
    if (!row) {
      return { groupId, mode: 'mentions', memberOrder: [], maxRounds: 3, updatedAt: 0 };
    }
    const r = row as Record<string, unknown>;
    return {
      groupId: String(r.group_id),
      mode: String(r.mode) as GroupDiscussionMode,
      memberOrder: safeJsonParse<string[]>(r.order_json, []),
      maxRounds: Math.min(5, Math.max(1, Number(r.max_rounds || 3))),
      updatedAt: Number(r.updated_at)
    };
  }

  saveDiscussionSettings(
    groupId: string,
    patch: { mode?: GroupDiscussionMode; memberOrder?: string[]; maxRounds?: number }
  ): GroupDiscussionSettings {
    const cur = this.getDiscussionSettings(groupId);
    const mode = patch.mode && ['mentions', 'parallel', 'sequential', 'independent'].includes(patch.mode) ? patch.mode : cur.mode;
    const memberOrder = Array.isArray(patch.memberOrder) ? patch.memberOrder.filter(Boolean).slice(0, 16) : cur.memberOrder;
    const maxRounds = patch.maxRounds !== undefined ? Math.min(5, Math.max(1, Math.round(patch.maxRounds))) : cur.maxRounds;
    const now = Date.now();
    this.db.run(
      `INSERT INTO group_discussion_settings (group_id, mode, order_json, max_rounds, updated_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT(group_id) DO UPDATE SET
         mode = excluded.mode,
         order_json = excluded.order_json,
         max_rounds = excluded.max_rounds,
         updated_at = excluded.updated_at`,
      [groupId, mode, JSON.stringify(memberOrder), maxRounds, now]
    );
    return this.getDiscussionSettings(groupId);
  }

  private mapTurn(row: Record<string, unknown>): DiscussionTurnRecord {
    return {
      id: String(row.id),
      discussionId: String(row.discussion_id),
      seq: Number(row.seq),
      round: Number(row.round),
      position: Number(row.position),
      attempt: Number(row.attempt),
      memberId: String(row.member_id),
      memberName: String(row.member_name),
      cliId: String(row.cli_id),
      blind: Boolean(row.blind),
      seenProposalId: row.seen_proposal_id ? String(row.seen_proposal_id) : undefined,
      taskId: row.task_id ? String(row.task_id) : undefined,
      state: String(row.state) as 'active' | 'settled',
      result: row.result ? (String(row.result) as DiscussionTurnResult) : undefined,
      replyText: row.reply_text ? String(row.reply_text) : undefined,
      stance: safeJsonParse<GroupStance | undefined>(row.stance_json, undefined),
      acknowledged: Boolean(row.acknowledged),
      createdAt: Number(row.created_at),
      settledAt: row.settled_at != null ? Number(row.settled_at) : undefined
    };
  }

  private mapDiscussion(row: Record<string, unknown>, includeTurns = false): DiscussionRunRecord {
    const id = String(row.id);
    return {
      id,
      groupId: String(row.group_id),
      topicId: row.topic_id ? String(row.topic_id) : undefined,
      mode: String(row.mode) as 'sequential' | 'independent',
      topic: String(row.topic),
      participants: safeJsonParse<DiscussionParticipant[]>(row.participants_json, []),
      maxRounds: Number(row.max_rounds),
      stage: String(row.stage) as 'blind' | 'discussion',
      round: Number(row.round),
      status: String(row.status) as DiscussionRunStatus,
      pauseReason: row.pause_reason ? String(row.pause_reason) : undefined,
      outcome: row.outcome ? (String(row.outcome) as DiscussionOutcome) : undefined,
      proposal: safeJsonParse<DiscussionProposal | undefined>(row.proposal_json, undefined),
      proposalSeq: Number(row.proposal_seq || 0),
      notes: safeJsonParse<DiscussionUserNote[]>(row.notes_json, []),
      summary: row.summary ? String(row.summary) : undefined,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      finishedAt: row.finished_at != null ? Number(row.finished_at) : undefined,
      ...(includeTurns ? { turns: this.getDiscussionTurns(id) } : {})
    };
  }

  createDiscussion(input: {
    groupId: string;
    topicId?: string;
    mode: 'sequential' | 'independent';
    topic: string;
    participants: DiscussionParticipant[];
    maxRounds: number;
  }): DiscussionRunRecord {
    const now = Date.now();
    const id = `disc-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const stage = input.mode === 'independent' ? 'blind' : 'discussion';
    this.db.run(
      `INSERT INTO group_discussions (
        id, group_id, topic_id, mode, topic, participants_json, max_rounds, stage, round, status,
        pause_reason, outcome, proposal_json, proposal_seq, notes_json, summary, created_at, updated_at, finished_at
      ) VALUES (?,?,?,?,?,?,?,?,1,'running',NULL,NULL,NULL,0,'[]',NULL,?,?,NULL)`,
      [
        id,
        input.groupId,
        input.topicId || null,
        input.mode,
        String(input.topic || '').trim().slice(0, 24000),
        JSON.stringify(input.participants),
        Math.min(5, Math.max(1, input.maxRounds)),
        stage,
        now,
        now
      ]
    );
    return this.getDiscussion(id, true)!;
  }

  getDiscussion(discussionId: string, includeTurns = true): DiscussionRunRecord | undefined {
    const row = this.db.get('SELECT * FROM group_discussions WHERE id = ?', [discussionId]);
    return row ? this.mapDiscussion(row as Record<string, unknown>, includeTurns) : undefined;
  }

  getActiveDiscussion(groupId: string): DiscussionRunRecord | undefined {
    const row = this.db.get(
      "SELECT * FROM group_discussions WHERE group_id = ? AND status IN ('running','pausing','paused','ending') ORDER BY created_at DESC LIMIT 1",
      [groupId]
    );
    return row ? this.mapDiscussion(row as Record<string, unknown>, true) : undefined;
  }

  listDiscussions(groupId: string, limit = 12): DiscussionRunRecord[] {
    const rows = this.db.all(
      'SELECT * FROM group_discussions WHERE group_id = ? ORDER BY created_at DESC LIMIT ?',
      [groupId, Math.min(50, Math.max(1, limit))]
    );
    return rows.map((r) => this.mapDiscussion(r as Record<string, unknown>, true));
  }

  updateDiscussion(
    discussionId: string,
    patch: Partial<{
      stage: 'blind' | 'discussion';
      round: number;
      status: DiscussionRunStatus;
      pauseReason: string | null;
      outcome: DiscussionOutcome | null;
      proposal: DiscussionProposal | null;
      proposalSeq: number;
      summary: string | null;
      finishedAt: number | null;
    }>
  ): DiscussionRunRecord | undefined {
    const cur = this.getDiscussion(discussionId, false);
    if (!cur) return undefined;
    const now = Date.now();
    this.db.run(
      `UPDATE group_discussions SET
        stage = ?,
        round = ?,
        status = ?,
        pause_reason = ?,
        outcome = ?,
        proposal_json = ?,
        proposal_seq = ?,
        summary = ?,
        finished_at = ?,
        updated_at = ?
      WHERE id = ?`,
      [
        patch.stage ?? cur.stage,
        patch.round ?? cur.round,
        patch.status ?? cur.status,
        patch.pauseReason !== undefined ? patch.pauseReason : cur.pauseReason ?? null,
        patch.outcome !== undefined ? patch.outcome : cur.outcome ?? null,
        patch.proposal !== undefined ? (patch.proposal ? JSON.stringify(patch.proposal) : null) : cur.proposal ? JSON.stringify(cur.proposal) : null,
        patch.proposalSeq ?? cur.proposalSeq,
        patch.summary !== undefined ? patch.summary : cur.summary ?? null,
        patch.finishedAt !== undefined ? patch.finishedAt : cur.finishedAt ?? null,
        now,
        discussionId
      ]
    );
    return this.getDiscussion(discussionId, true);
  }

  appendDiscussionNote(discussionId: string, text: string): DiscussionRunRecord | undefined {
    const cur = this.getDiscussion(discussionId, false);
    if (!cur) return undefined;
    const clean = String(text || '').trim().slice(0, 2000);
    if (!clean) return this.getDiscussion(discussionId, true);
    const now = Date.now();
    const notes: DiscussionUserNote[] = [
      ...cur.notes,
      { id: `dnote-${now.toString(36)}-${crypto.randomBytes(2).toString('hex')}`, text: clean, createdAt: now }
    ].slice(-10);
    this.db.run('UPDATE group_discussions SET notes_json = ?, updated_at = ? WHERE id = ?', [
      JSON.stringify(notes),
      now,
      discussionId
    ]);
    return this.getDiscussion(discussionId, true);
  }

  createDiscussionTurn(input: {
    discussionId: string;
    round: number;
    position: number;
    attempt: number;
    memberId: string;
    memberName: string;
    cliId: string;
    blind: boolean;
    seenProposalId?: string;
    taskId?: string;
  }): DiscussionTurnRecord {
    const now = Date.now();
    const maxSeqRow = this.db.get('SELECT COALESCE(MAX(seq), 0) AS m FROM group_discussion_turns WHERE discussion_id = ?', [
      input.discussionId
    ]);
    const seq = Number(maxSeqRow?.m || 0) + 1;
    const id = `dturn-${now.toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    this.db.run(
      `INSERT INTO group_discussion_turns (
        id, discussion_id, seq, round, position, attempt, member_id, member_name, cli_id,
        blind, seen_proposal_id, task_id, state, result, reply_text, stance_json, acknowledged, created_at, settled_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'active',NULL,NULL,NULL,0,?,NULL)`,
      [
        id,
        input.discussionId,
        seq,
        input.round,
        input.position,
        input.attempt,
        input.memberId,
        input.memberName,
        input.cliId,
        input.blind ? 1 : 0,
        input.seenProposalId || null,
        input.taskId || null,
        now
      ]
    );
    return this.getDiscussionTurns(input.discussionId).find((t) => t.id === id)!;
  }

  attachTaskToDiscussionTurn(turnId: string, taskId: string): void {
    this.db.run('UPDATE group_discussion_turns SET task_id = ? WHERE id = ?', [taskId, turnId]);
  }

  getDiscussionTurns(discussionId: string): DiscussionTurnRecord[] {
    const rows = this.db.all('SELECT * FROM group_discussion_turns WHERE discussion_id = ? ORDER BY seq ASC', [
      discussionId
    ]);
    return rows.map((r) => this.mapTurn(r as Record<string, unknown>));
  }

  findDiscussionTurnByTaskId(taskId: string): DiscussionTurnRecord | undefined {
    const row = this.db.get('SELECT * FROM group_discussion_turns WHERE task_id = ?', [taskId]);
    return row ? this.mapTurn(row as Record<string, unknown>) : undefined;
  }

  settleDiscussionTurn(
    turnId: string,
    params: { result: DiscussionTurnResult; replyText?: string; stance?: GroupStance; acknowledged?: boolean }
  ): DiscussionTurnRecord | undefined {
    const now = Date.now();
    this.db.run(
      `UPDATE group_discussion_turns SET
        state = 'settled',
        result = ?,
        reply_text = ?,
        stance_json = ?,
        acknowledged = COALESCE(?, acknowledged),
        settled_at = ?
      WHERE id = ? AND state = 'active'`,
      [
        params.result,
        params.replyText ? params.replyText.slice(0, 24000) : null,
        params.stance ? JSON.stringify(params.stance) : null,
        params.acknowledged !== undefined ? (params.acknowledged ? 1 : 0) : null,
        now,
        turnId
      ]
    );
    const row = this.db.get('SELECT * FROM group_discussion_turns WHERE id = ?', [turnId]);
    return row ? this.mapTurn(row as Record<string, unknown>) : undefined;
  }

  acknowledgeFailedDiscussionTurns(discussionId: string): void {
    this.db.run(
      "UPDATE group_discussion_turns SET acknowledged = 1 WHERE discussion_id = ? AND state = 'settled' AND result != 'answered'",
      [discussionId]
    );
  }

  reconcileInterruptedDiscussionsOnStartup(aliveTaskIds: ReadonlySet<string> = new Set()): DiscussionRunRecord[] {
    const activeRuns = this.db.all(
      "SELECT * FROM group_discussions WHERE status IN ('running','pausing','ending')"
    );
    const reconciled: DiscussionRunRecord[] = [];
    const now = Date.now();
    for (const raw of activeRuns) {
      const run = this.mapDiscussion(raw as Record<string, unknown>, true);
      const turns = run.turns || [];
      let hadInterrupted = false;
      for (const t of turns) {
        if (t.state === 'active' && (!t.taskId || !aliveTaskIds.has(t.taskId))) {
          this.settleDiscussionTurn(t.id, { result: 'interrupted' });
          hadInterrupted = true;
        }
      }
      if (hadInterrupted || run.status === 'running' || run.status === 'pausing') {
        const nextStatus: DiscussionRunStatus = run.status === 'ending' ? 'ended' : 'paused';
        const updated = this.updateDiscussion(run.id, {
          status: nextStatus,
          pauseReason: nextStatus === 'paused' ? 'restarted' : null,
          outcome: nextStatus === 'ended' ? 'stopped' : null,
          finishedAt: nextStatus === 'ended' ? now : null
        });
        if (updated) reconciled.push(updated);
      }
    }
    return reconciled;
  }

  // ============================================================================
  // Phase 4: Teamwork DAG Workflows & Runs (SQLite v3)
  // ============================================================================

  private mapTeamworkRun(row: Record<string, unknown>): TeamworkRunRecord {
    return {
      id: String(row.id),
      workflowId: String(row.workflow_id),
      groupId: String(row.group_id),
      goal: String(row.goal || ''),
      status: String(row.status) as TeamworkRunStatus,
      startedAt: Number(row.started_at),
      finishedAt: row.finished_at != null ? Number(row.finished_at) : undefined,
      error: row.error ? String(row.error) : undefined,
      nodeStates: safeJsonParse<Record<string, TeamworkNodeRunState>>(row.node_states_json, {}),
      edgeStates: safeJsonParse<Record<string, TeamworkEdgeRunState>>(row.edge_states_json, {}),
      summary: row.summary ? String(row.summary) : undefined,
      updatedAt: Number(row.updated_at)
    };
  }

  private mapTeamworkWorkflow(row: Record<string, unknown>, includeLatestRun = true): TeamworkWorkflowRecord {
    const id = String(row.id);
    const latestRun = includeLatestRun ? this.listTeamworkRuns(id, 1)[0] : undefined;
    const meta = safeJsonParse<{
      wikiDir?: string;
      kickoffTemplate?: string;
      stopCondition?: string;
      continuousMode?: boolean;
    }>(row.meta_json, {});
    return {
      id,
      groupId: String(row.group_id),
      name: String(row.name),
      description: String(row.description || ''),
      questionPolicy: (String(row.question_policy || 'auto_resolve') as TeamworkQuestionPolicy),
      layoutPreset: (String(row.layout_preset || 'horizontal') as TeamworkLayoutPreset),
      nodes: safeJsonParse<TeamworkNode[]>(row.nodes_json, []),
      edges: safeJsonParse<TeamworkEdge[]>(row.edges_json, []),
      draftGoal: row.draft_goal ? String(row.draft_goal) : undefined,
      ...(meta.wikiDir ? { wikiDir: meta.wikiDir } : {}),
      ...(meta.kickoffTemplate ? { kickoffTemplate: meta.kickoffTemplate } : {}),
      ...(meta.stopCondition ? { stopCondition: meta.stopCondition } : {}),
      ...(meta.continuousMode ? { continuousMode: true } : {}),
      createdBy: (row.created_by === 'muse' ? 'muse' : 'user'),
      revision: Number(row.revision || 1),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      latestRun
    };
  }

  listTeamworkWorkflows(groupId?: string): TeamworkWorkflowRecord[] {
    const rows = groupId
      ? this.db.all('SELECT * FROM teamwork_workflows WHERE group_id = ? ORDER BY updated_at DESC', [groupId])
      : this.db.all('SELECT * FROM teamwork_workflows ORDER BY updated_at DESC');
    return rows.map((r) => this.mapTeamworkWorkflow(r as Record<string, unknown>, true));
  }

  getTeamworkWorkflow(workflowId: string): TeamworkWorkflowRecord | undefined {
    const row = this.db.get('SELECT * FROM teamwork_workflows WHERE id = ?', [workflowId]);
    return row ? this.mapTeamworkWorkflow(row as Record<string, unknown>, true) : undefined;
  }

  saveTeamworkWorkflow(input: {
    id?: string;
    groupId: string;
    config: TeamworkWorkflowConfig;
    createdBy?: 'user' | 'muse';
  }): TeamworkWorkflowRecord {
    const now = Date.now();
    const metaJson = JSON.stringify({
      ...(input.config.wikiDir?.trim() ? { wikiDir: input.config.wikiDir.trim().slice(0, 200) } : {}),
      ...(input.config.kickoffTemplate?.trim()
        ? { kickoffTemplate: input.config.kickoffTemplate.trim().slice(0, 12000) }
        : {}),
      ...(input.config.stopCondition?.trim()
        ? { stopCondition: input.config.stopCondition.trim().slice(0, 1000) }
        : {}),
      ...(input.config.continuousMode ? { continuousMode: true } : {})
    });
    const existing = input.id ? this.getTeamworkWorkflow(input.id) : undefined;
    if (existing) {
      const nextRev = existing.revision + 1;
      this.db.run(
        `UPDATE teamwork_workflows SET
          name = ?, description = ?, question_policy = ?, layout_preset = ?,
          nodes_json = ?, edges_json = ?, draft_goal = ?, meta_json = ?, revision = ?, updated_at = ?
        WHERE id = ?`,
        [
          input.config.name.trim().slice(0, 80),
          (input.config.description || '').trim().slice(0, 500),
          input.config.questionPolicy || 'auto_resolve',
          input.config.layoutPreset || 'horizontal',
          JSON.stringify(input.config.nodes || []),
          JSON.stringify(input.config.edges || []),
          input.config.draftGoal ? input.config.draftGoal.slice(0, 12000) : null,
          metaJson,
          nextRev,
          now,
          existing.id
        ]
      );
      return this.getTeamworkWorkflow(existing.id)!;
    }
    const id = input.id?.trim() || `twf-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    this.db.run(
      `INSERT INTO teamwork_workflows (
        id, group_id, name, description, question_policy, layout_preset,
        nodes_json, edges_json, draft_goal, meta_json, created_by, revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        id,
        input.groupId,
        input.config.name.trim().slice(0, 80),
        (input.config.description || '').trim().slice(0, 500),
        input.config.questionPolicy || 'auto_resolve',
        input.config.layoutPreset || 'horizontal',
        JSON.stringify(input.config.nodes || []),
        JSON.stringify(input.config.edges || []),
        input.config.draftGoal ? input.config.draftGoal.slice(0, 12000) : null,
        metaJson,
        input.createdBy || 'user',
        now,
        now
      ]
    );
    return this.getTeamworkWorkflow(id)!;
  }

  deleteTeamworkWorkflow(workflowId: string): boolean {
    const existing = this.getTeamworkWorkflow(workflowId);
    if (!existing) return false;
    this.db.run('DELETE FROM teamwork_runs WHERE workflow_id = ?', [workflowId]);
    this.db.run('DELETE FROM teamwork_workflows WHERE id = ?', [workflowId]);
    return true;
  }

  createTeamworkRun(input: {
    workflow: TeamworkWorkflowRecord;
    goal: string;
  }): TeamworkRunRecord {
    const id = `twr-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const now = Date.now();
    const nodeStates: Record<string, TeamworkNodeRunState> = {};
    for (const n of input.workflow.nodes) {
      nodeStates[n.id] = { status: 'idle', roundsCompleted: 0 };
    }
    const edgeStates: Record<string, TeamworkEdgeRunState> = {};
    for (const e of input.workflow.edges) {
      edgeStates[e.id] = { status: 'idle', transfers: 0 };
    }
    this.db.run(
      `INSERT INTO teamwork_runs (
        id, workflow_id, group_id, goal, status, started_at, node_states_json, edge_states_json, updated_at
      ) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
      [
        id,
        input.workflow.id,
        input.workflow.groupId,
        input.goal.slice(0, 24000),
        now,
        JSON.stringify(nodeStates),
        JSON.stringify(edgeStates),
        now
      ]
    );
    return this.getTeamworkRun(id)!;
  }

  saveTeamworkRun(run: TeamworkRunRecord): TeamworkRunRecord {
    const now = Date.now();
    run.updatedAt = now;
    this.db.run(
      `UPDATE teamwork_runs SET
        status = ?, finished_at = ?, error = ?, node_states_json = ?, edge_states_json = ?, summary = ?, updated_at = ?
      WHERE id = ?`,
      [
        run.status,
        run.finishedAt ?? null,
        run.error ?? null,
        JSON.stringify(run.nodeStates),
        JSON.stringify(run.edgeStates),
        run.summary ?? null,
        now,
        run.id
      ]
    );
    return this.getTeamworkRun(run.id) || run;
  }

  getTeamworkRun(runId: string): TeamworkRunRecord | undefined {
    const row = this.db.get('SELECT * FROM teamwork_runs WHERE id = ?', [runId]);
    return row ? this.mapTeamworkRun(row as Record<string, unknown>) : undefined;
  }

  listTeamworkRuns(workflowId: string, limit = 15): TeamworkRunRecord[] {
    const rows = this.db.all(
      'SELECT * FROM teamwork_runs WHERE workflow_id = ? ORDER BY started_at DESC LIMIT ?',
      [workflowId, Math.max(1, Math.min(50, limit))]
    );
    return rows.map((r) => this.mapTeamworkRun(r as Record<string, unknown>));
  }

  listGroupTeamworkRuns(groupId: string, limit = 10): TeamworkRunRecord[] {
    const rows = this.db.all(
      'SELECT * FROM teamwork_runs WHERE group_id = ? ORDER BY started_at DESC LIMIT ?',
      [groupId, Math.max(1, Math.min(50, limit))]
    );
    return rows.map((r) => this.mapTeamworkRun(r as Record<string, unknown>));
  }

  reconcileInterruptedTeamworkRunsOnStartup(): TeamworkRunRecord[] {
    const active = this.db.all("SELECT * FROM teamwork_runs WHERE status = 'running'");
    const now = Date.now();
    const out: TeamworkRunRecord[] = [];
    for (const raw of active) {
      const run = this.mapTeamworkRun(raw as Record<string, unknown>);
      for (const [nid, st] of Object.entries(run.nodeStates)) {
        if (st.status === 'running' || st.status === 'queued' || st.status === 'blocked') {
          run.nodeStates[nid] = { ...st, status: 'idle', finishedAt: now, error: 'app_restarted' };
        }
      }
      for (const [eid, est] of Object.entries(run.edgeStates)) {
        if (est.status === 'running') {
          run.edgeStates[eid] = { ...est, status: 'idle', error: 'app_restarted' };
        }
      }
      run.status = 'stopped';
      run.finishedAt = now;
      run.error = 'app_restarted';
      out.push(this.saveTeamworkRun(run));
    }
    return out;
  }

  saveTeamworkRunCheckpoint(runId: string, checkpoint: Record<string, unknown> | null): void {
    this.db.run('UPDATE teamwork_runs SET checkpoint_json = ?, updated_at = ? WHERE id = ?', [
      checkpoint ? JSON.stringify(checkpoint) : null,
      Date.now(),
      runId
    ]);
  }

  getTeamworkRunCheckpoint<T = Record<string, unknown>>(runId: string): T | null {
    const row = this.db.get('SELECT checkpoint_json FROM teamwork_runs WHERE id = ?', [runId]) as
      | { checkpoint_json?: string | null }
      | undefined;
    if (!row?.checkpoint_json) return null;
    try {
      return JSON.parse(String(row.checkpoint_json)) as T;
    } catch {
      return null;
    }
  }

  private mapTeamworkKv(row: Record<string, unknown>): TeamworkKvRecord {
    const scope = String(row.workflow_scope || '');
    return {
      id: String(row.id),
      groupId: String(row.group_id),
      workflowId: scope || undefined,
      key: String(row.kv_key),
      value: safeJsonParse<unknown>(row.value_json, null),
      numericValue: row.numeric_value != null ? Number(row.numeric_value) : undefined,
      bestValue: row.best_value != null ? Number(row.best_value) : undefined,
      direction:
        row.direction === 'lower_is_better' || row.direction === 'higher_is_better'
          ? (row.direction as TeamworkMetricDirection)
          : undefined,
      runId: row.run_id ? String(row.run_id) : undefined,
      history: safeJsonParse<TeamworkMetricPoint[]>(row.history_json, []),
      updatedAt: Number(row.updated_at)
    };
  }

  listTeamworkKv(groupId: string, workflowId?: string): TeamworkKvRecord[] {
    const rows =
      workflowId !== undefined
        ? this.db.all(
            "SELECT * FROM teamwork_kv WHERE group_id = ? AND (workflow_scope = ? OR workflow_scope = '') ORDER BY updated_at DESC",
            [groupId, workflowId]
          )
        : this.db.all('SELECT * FROM teamwork_kv WHERE group_id = ? ORDER BY updated_at DESC', [groupId]);
    return rows.map((r) => this.mapTeamworkKv(r as Record<string, unknown>));
  }

  getTeamworkKv(groupId: string, key: string, workflowId?: string): TeamworkKvRecord | undefined {
    const cleanKey = key.trim().slice(0, 120);
    if (!cleanKey) return undefined;
    if (workflowId) {
      const scoped = this.db.get(
        'SELECT * FROM teamwork_kv WHERE group_id = ? AND workflow_scope = ? AND kv_key = ?',
        [groupId, workflowId, cleanKey]
      );
      if (scoped) return this.mapTeamworkKv(scoped as Record<string, unknown>);
    }
    const shared = this.db.get(
      "SELECT * FROM teamwork_kv WHERE group_id = ? AND workflow_scope = '' AND kv_key = ?",
      [groupId, cleanKey]
    );
    return shared ? this.mapTeamworkKv(shared as Record<string, unknown>) : undefined;
  }

  setTeamworkKv(input: {
    groupId: string;
    workflowId?: string;
    key: string;
    value: unknown;
    direction?: TeamworkMetricDirection;
    runId?: string;
  }): TeamworkKvRecord {
    const cleanKey = input.key.trim().slice(0, 120);
    if (!cleanKey) throw new Error('KV 键名不能为空');
    const scope = (input.workflowId || '').trim();
    const now = Date.now();
    const existing = this.db.get(
      'SELECT * FROM teamwork_kv WHERE group_id = ? AND workflow_scope = ? AND kv_key = ?',
      [input.groupId, scope, cleanKey]
    ) as Record<string, unknown> | undefined;
    const num = typeof input.value === 'number' && Number.isFinite(input.value) ? input.value : null;
    const dir = input.direction || (existing?.direction as TeamworkMetricDirection | undefined) || 'higher_is_better';
    const prevBest = existing?.best_value != null ? Number(existing.best_value) : null;
    const nextBest =
      num === null
        ? prevBest
        : prevBest === null
          ? num
          : dir === 'lower_is_better'
            ? Math.min(prevBest, num)
            : Math.max(prevBest, num);
    const id = existing ? String(existing.id) : `tkv-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const historyJson = existing ? String(existing.history_json || '[]') : '[]';
    if (existing) {
      this.db.run(
        `UPDATE teamwork_kv SET value_json = ?, numeric_value = ?, best_value = ?, direction = ?, run_id = ?, updated_at = ?
         WHERE id = ?`,
        [JSON.stringify(input.value ?? null), num, nextBest, dir, input.runId ?? null, now, id]
      );
    } else {
      this.db.run(
        `INSERT INTO teamwork_kv (id, group_id, workflow_scope, kv_key, value_json, numeric_value, best_value, direction, run_id, history_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, input.groupId, scope, cleanKey, JSON.stringify(input.value ?? null), num, nextBest, dir, input.runId ?? null, historyJson, now]
      );
    }
    return this.getTeamworkKv(input.groupId, cleanKey, scope || undefined)!;
  }

  recordTeamworkMetric(input: {
    groupId: string;
    workflowId?: string;
    key: string;
    value: number;
    direction?: TeamworkMetricDirection;
    round: number;
    runId: string;
  }): { record: TeamworkKvRecord; improved: boolean; previousBest?: number } {
    const cleanKey = input.key.trim().slice(0, 120);
    const scope = (input.workflowId || '').trim();
    const now = Date.now();
    const existingRow = this.db.get(
      'SELECT * FROM teamwork_kv WHERE group_id = ? AND workflow_scope = ? AND kv_key = ?',
      [input.groupId, scope, cleanKey]
    ) as Record<string, unknown> | undefined;
    const existing = existingRow ? this.mapTeamworkKv(existingRow) : undefined;
    const dir = input.direction || existing?.direction || 'higher_is_better';
    const previousBest = existing?.bestValue;
    const improved =
      previousBest === undefined
        ? true
        : dir === 'lower_is_better'
          ? input.value < previousBest
          : input.value > previousBest;
    const bestValue = improved ? input.value : previousBest!;
    const history: TeamworkMetricPoint[] = [
      ...(existing?.history || []).slice(-29),
      { round: input.round, runId: input.runId, value: input.value, at: now, improved }
    ];
    const id = existing?.id || `tkv-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    if (existing) {
      this.db.run(
        `UPDATE teamwork_kv SET value_json = ?, numeric_value = ?, best_value = ?, direction = ?, run_id = ?, history_json = ?, updated_at = ?
         WHERE id = ?`,
        [JSON.stringify(input.value), input.value, bestValue, dir, input.runId, JSON.stringify(history), now, id]
      );
    } else {
      this.db.run(
        `INSERT INTO teamwork_kv (id, group_id, workflow_scope, kv_key, value_json, numeric_value, best_value, direction, run_id, history_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, input.groupId, scope, cleanKey, JSON.stringify(input.value), input.value, bestValue, dir, input.runId, JSON.stringify(history), now]
      );
    }
    const record = this.getTeamworkKv(input.groupId, cleanKey, scope || undefined)!;
    return { record, improved, previousBest };
  }

  deleteTeamworkKv(groupId: string, key: string, workflowId?: string): boolean {
    const scope = (workflowId || '').trim();
    const res = this.db.run('DELETE FROM teamwork_kv WHERE group_id = ? AND workflow_scope = ? AND kv_key = ?', [
      groupId,
      scope,
      key.trim()
    ]);
    return Number((res as { changes?: number })?.changes ?? 0) > 0;
  }
}
