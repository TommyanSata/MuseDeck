import React, { useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  XCircle
} from 'lucide-react';
import type {
  DispatchTicketRecord,
  EngineHealthItem,
  OrgMember,
  ScheduleDeliveryMode,
  ScheduleKind,
  ScheduledJobRecord,
  TicketStatus
} from '../types';

const STATUS_META: Record<TicketStatus, { label: string; cls: string }> = {
  queued: { label: '排队中', cls: 'bg-slate-100 text-slate-700' },
  working: { label: '进行中', cls: 'bg-indigo-50 text-indigo-700' },
  needs_answer: { label: '待回答', cls: 'bg-amber-50 text-amber-700' },
  needs_review: { label: '待验收', cls: 'bg-emerald-50 text-emerald-700' },
  blocked: { label: '阻塞', cls: 'bg-rose-50 text-rose-700' },
  done: { label: '已完成', cls: 'bg-zinc-100 text-zinc-600' },
  cancelled: { label: '已取消', cls: 'bg-zinc-100 text-zinc-500' }
};

function fmtTime(ms?: number): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  const now = new Date();
  const hm = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

export interface TicketLedgerPanelProps {
  groupId: string;
  members: OrgMember[];
  tickets: DispatchTicketRecord[];
  engineHealth: EngineHealthItem[];
  schedules: ScheduledJobRecord[];
  onRefresh?: () => Promise<void> | void;
  onTicketAction: (
    ticketId: string,
    action: 'pause' | 'resume' | 'cancel' | 'accept' | 'reassign',
    opts?: { memberId?: string; note?: string }
  ) => Promise<void>;
  onResetEngine: (cliId: string) => Promise<void>;
  onCreateSchedule: (input: {
    groupId: string;
    title: string;
    prompt: string;
    scheduleKind: ScheduleKind;
    scheduleExpr: string;
    deliveryMode: ScheduleDeliveryMode;
    memberId?: string;
  }) => Promise<void>;
  onToggleSchedule: (jobId: string, enabled: boolean) => Promise<void>;
  onRunScheduleNow: (jobId: string) => Promise<void>;
  onDeleteSchedule: (jobId: string) => Promise<void>;
}

export const TicketLedgerPanel: React.FC<TicketLedgerPanelProps> = ({
  groupId,
  members,
  tickets,
  engineHealth,
  schedules,
  onRefresh,
  onTicketAction,
  onResetEngine,
  onCreateSchedule,
  onToggleSchedule,
  onRunScheduleNow,
  onDeleteSchedule
}) => {
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [showAllTickets, setShowAllTickets] = useState(false);
  const [showAddSched, setShowAddSched] = useState(false);
  const [schedTitle, setSchedTitle] = useState('');
  const [schedKind, setSchedKind] = useState<ScheduleKind>('daily');
  const [schedExpr, setSchedExpr] = useState('08:30');
  const [schedMode, setSchedMode] = useState<ScheduleDeliveryMode>('muse_report');
  const [schedMemberId, setSchedMemberId] = useState('');
  const [schedPrompt, setSchedPrompt] = useState('');

  const cliMembers = members.filter((m) => m.kind === 'cli');
  const groupTickets = tickets.filter((t) => t.groupId === groupId);
  const openTickets = groupTickets.filter((t) =>
    ['queued', 'working', 'needs_answer', 'needs_review', 'blocked'].includes(t.status)
  );
  const visibleTickets = showAllTickets ? groupTickets.slice(0, 20) : openTickets.slice(0, 10);
  const degradedEngines = engineHealth.filter((h) => h.state !== 'healthy');
  const groupSchedules = schedules.filter((s) => s.groupId === groupId);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusyId(key);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusyId('');
    }
  };

  const handleSubmitSchedule = async () => {
    if (!schedPrompt.trim()) {
      setError('请填写定时任务的执行指令或提醒内容');
      return;
    }
    await runAction('create-sched', async () => {
      await onCreateSchedule({
        groupId,
        title: schedTitle.trim() || schedPrompt.trim().slice(0, 28),
        prompt: schedPrompt.trim(),
        scheduleKind: schedKind,
        scheduleExpr: schedExpr.trim(),
        deliveryMode: schedMode,
        memberId: schedMemberId || undefined
      });
      setSchedTitle('');
      setSchedPrompt('');
      setShowAddSched(false);
    });
  };

  return (
    <div className="space-y-3 text-[11.5px]">
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">
          {error}
        </div>
      )}

      {/* 1. Engine Health Table (only expands prominently when degraded, compact summary when all healthy) */}
      <section className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)]">
        <div className="flex items-center justify-between border-b border-[var(--line)] px-3.5 py-2.5">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-[var(--ink)]">
            <ShieldAlert className={`h-3.5 w-3.5 ${degradedEngines.length ? 'text-amber-600' : 'text-emerald-600'}`} />
            引擎健康表
          </span>
          <div className="flex items-center gap-2">
            <span className="text-[10.5px] text-[var(--muted)]">
              {degradedEngines.length === 0 ? '全部可用' : `${degradedEngines.length} 项冷却/待登录`}
            </span>
            {onRefresh && (
              <button
                type="button"
                onClick={() => void onRefresh()}
                className="rounded-md p-1 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                title="刷新账本状态"
              >
                <RefreshCw className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
        {degradedEngines.length > 0 ? (
          <div className="divide-y divide-[var(--line)]">
            {degradedEngines.map((h) => (
              <div key={h.cliId} className="flex items-start justify-between gap-2 px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="font-semibold text-[var(--ink)]">{h.name}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                        h.state === 'login_required' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'
                      }`}
                    >
                      {h.state === 'login_required' ? '需重新登录' : `冷却至 ${fmtTime(h.untilMs)}`}
                    </span>
                  </div>
                  {h.reason && <div className="mt-0.5 truncate text-[10.5px] text-[var(--muted)]">{h.reason}</div>}
                </div>
                <button
                  type="button"
                  disabled={busyId === `reset:${h.cliId}`}
                  onClick={() => void runAction(`reset:${h.cliId}`, () => onResetEngine(h.cliId))}
                  className="shrink-0 rounded-lg border border-[var(--line)] px-2 py-1 text-[10.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)] disabled:opacity-40"
                >
                  重置
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="px-3.5 py-2 text-[11px] text-[var(--muted)]">
            所有已启用 CLI 状态正常；运行中如遇额度耗尽或异常将自动冷却并改派同群健康 CLI。
          </div>
        )}
      </section>

      {/* 2. Durable Ticket Ledger */}
      <section className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)]">
        <div className="flex items-center justify-between border-b border-[var(--line)] px-3.5 py-2.5">
          <span className="text-[12px] font-bold text-[var(--ink)]">
            幕僚长工单账本 ({openTickets.length})
          </span>
          {groupTickets.length > openTickets.length && (
            <button
              type="button"
              onClick={() => setShowAllTickets((v) => !v)}
              className="text-[10.5px] font-medium text-indigo-600 hover:underline"
            >
              {showAllTickets ? '仅看待处理' : `全部 (${groupTickets.length})`}
            </button>
          )}
        </div>
        {visibleTickets.length === 0 ? (
          <div className="px-3.5 py-5 text-center text-[11px] text-[var(--muted)]">
            暂无未结工单。在群聊派单或由 Muse 下发任务时会自动登记到 SQLite 持久账本。
          </div>
        ) : (
          <div className="divide-y divide-[var(--line)]">
            {visibleTickets.map((t) => {
              const meta = STATUS_META[t.status] || STATUS_META.queued;
              const handoffs = t.attempts.filter((a) => a.handoffFromCliId);
              const isOpen = ['queued', 'working', 'needs_answer', 'needs_review', 'blocked'].includes(t.status);
              return (
                <div key={t.id} className="space-y-1.5 px-3.5 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] font-semibold text-[var(--ink)]">{t.title}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--muted)]">
                        <span className={`rounded-full px-1.5 py-0.5 font-semibold ${meta.cls}`}>{meta.label}</span>
                        <span>{t.assignedMemberName || t.assignedCliId || '待分配'}</span>
                        <span>· {t.attempts.length} 次尝试</span>
                        {handoffs.length > 0 && (
                          <span className="rounded bg-amber-50 px-1 py-0.5 text-amber-700">
                            ⚡ 已自动改派 {handoffs.length} 次
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  {t.note && <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[10.5px] leading-4 text-[var(--text-secondary)]">{t.note}</div>}
                  {isOpen && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {t.status === 'needs_review' && (
                        <button
                          type="button"
                          disabled={busyId === `${t.id}:accept`}
                          onClick={() => void runAction(`${t.id}:accept`, () => onTicketAction(t.id, 'accept'))}
                          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                        >
                          <CheckCircle2 className="h-3 w-3" /> 验收完成
                        </button>
                      )}
                      {t.status === 'working' ? (
                        <button
                          type="button"
                          disabled={busyId === `${t.id}:pause`}
                          onClick={() => void runAction(`${t.id}:pause`, () => onTicketAction(t.id, 'pause'))}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] px-2 py-1 text-[10.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)] disabled:opacity-40"
                        >
                          <Pause className="h-3 w-3" /> 暂停
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyId === `${t.id}:resume`}
                          onClick={() => void runAction(`${t.id}:resume`, () => onTicketAction(t.id, 'resume'))}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] px-2 py-1 text-[10.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)] disabled:opacity-40"
                        >
                          <Play className="h-3 w-3" /> 恢复继续
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyId === `${t.id}:reassign`}
                        onClick={() => void runAction(`${t.id}:reassign`, () => onTicketAction(t.id, 'reassign'))}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] px-2 py-1 text-[10.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)] disabled:opacity-40"
                      >
                        <RotateCcw className="h-3 w-3" /> 改派其他CLI
                      </button>
                      <button
                        type="button"
                        disabled={busyId === `${t.id}:cancel`}
                        onClick={() => void runAction(`${t.id}:cancel`, () => onTicketAction(t.id, 'cancel'))}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2 py-1 text-[10.5px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40"
                      >
                        <XCircle className="h-3 w-3" /> 取消
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. General Scheduled Tasks */}
      <section className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)]">
        <div className="flex items-center justify-between border-b border-[var(--line)] px-3.5 py-2.5">
          <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-[var(--ink)]">
            <Clock className="h-3.5 w-3.5 text-indigo-600" />
            通用定时任务 ({groupSchedules.length})
          </span>
          <button
            type="button"
            onClick={() => setShowAddSched((v) => !v)}
            className="inline-flex items-center gap-0.5 rounded-lg bg-[#0f172a] px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-[#1e293b]"
          >
            <Plus className="h-3 w-3" /> {showAddSched ? '收起' : '新增定时'}
          </button>
        </div>

        {showAddSched && (
          <div className="space-y-2 border-b border-[var(--line)] bg-[var(--bg-subtle)] p-3">
            <input
              value={schedTitle}
              onChange={(e) => setSchedTitle(e.target.value)}
              placeholder="标题（如：每日代码巡检晨报）"
              className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[11.5px]"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={schedKind}
                onChange={(e) => {
                  const next = e.target.value as ScheduleKind;
                  setSchedKind(next);
                  setSchedExpr(next === 'daily' ? '08:30' : next === 'weekly' ? 'mon,fri@09:00' : next === 'interval' ? '60m' : 'in:30m');
                }}
                className="rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-1.5 text-[11px]"
              >
                <option value="daily">每天定时</option>
                <option value="weekly">每周定时</option>
                <option value="interval">固定间隔</option>
                <option value="once">一次性</option>
              </select>
              <input
                value={schedExpr}
                onChange={(e) => setSchedExpr(e.target.value)}
                placeholder="08:30 / mon,fri@09:00 / 60m"
                className="rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 font-mono text-[11px]"
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={schedMode}
                onChange={(e) => setSchedMode(e.target.value as ScheduleDeliveryMode)}
                className="rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-1.5 text-[11px]"
              >
                <option value="muse_report">CLI 执行 + Muse 汇报</option>
                <option value="ticket">仅 CLI 自动派单</option>
                <option value="notify">纯提醒 (0 CLI 消耗)</option>
              </select>
              <select
                value={schedMemberId}
                onChange={(e) => setSchedMemberId(e.target.value)}
                className="rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-1.5 text-[11px]"
              >
                <option value="">自动选健康 CLI</option>
                {cliMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nickname}
                  </option>
                ))}
              </select>
            </div>
            <textarea
              rows={2}
              value={schedPrompt}
              onChange={(e) => setSchedPrompt(e.target.value)}
              placeholder="到期后要执行的具体任务或提醒内容..."
              className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[11.5px]"
            />
            <button
              type="button"
              disabled={busyId === 'create-sched'}
              onClick={() => void handleSubmitSchedule()}
              className="w-full rounded-lg bg-[#0f172a] py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#1e293b] disabled:opacity-40"
            >
              {busyId === 'create-sched' ? '保存中...' : '保存定时任务'}
            </button>
          </div>
        )}

        {groupSchedules.length === 0 ? (
          <div className="px-3.5 py-4 text-center text-[11px] text-[var(--muted)]">
            暂无定时任务。也可直接在 Muse 聊天说「每天早上 8:30 帮我巡检进度并出简报」一键创建。
          </div>
        ) : (
          <div className="divide-y divide-[var(--line)]">
            {groupSchedules.map((s) => (
              <div key={s.id} className="space-y-1 px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] font-semibold text-[var(--ink)]">{s.title}</div>
                    <div className="text-[10px] text-[var(--muted)]">
                      {s.scheduleKind} · {s.scheduleExpr} ·{' '}
                      {s.deliveryMode === 'notify' ? '纯提醒' : s.deliveryMode === 'muse_report' ? 'CLI+Muse汇报' : '自动派单'}
                      {s.enabled && s.nextRunAt ? ` · 下次 ${fmtTime(s.nextRunAt)}` : ' · 已暂停'}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      disabled={busyId === `run:${s.id}`}
                      onClick={() => void runAction(`run:${s.id}`, () => onRunScheduleNow(s.id))}
                      className="rounded-md border border-[var(--line)] px-1.5 py-0.5 text-[10px] text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                      title="立即试跑一次"
                    >
                      试跑
                    </button>
                    <button
                      type="button"
                      disabled={busyId === `tog:${s.id}`}
                      onClick={() => void runAction(`tog:${s.id}`, () => onToggleSchedule(s.id, !s.enabled))}
                      className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                        s.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-zinc-100 text-zinc-600'
                      }`}
                    >
                      {s.enabled ? '开' : '关'}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === `del:${s.id}`}
                      onClick={() => void runAction(`del:${s.id}`, () => onDeleteSchedule(s.id))}
                      className="rounded-md p-1 text-[var(--muted)] hover:bg-rose-50 hover:text-rose-600"
                      title="删除定时任务"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
                {s.lastSummary && (
                  <div className="truncate text-[10px] text-[var(--muted)]">上次：{s.lastSummary}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
