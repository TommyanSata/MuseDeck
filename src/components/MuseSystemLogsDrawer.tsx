import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Globe,
  Link2,
  Loader2,
  RefreshCw,
  ScrollText,
  Sparkles,
  Trash2,
  Unlink,
  X
} from 'lucide-react';
import { FmcState, MuseSystemLogEntry } from '../types';
import { SYSTEM_MUSE_THREAD_ID } from '../../electron/museReply';

interface MuseSystemLogsDrawerProps {
  open: boolean;
  state: FmcState;
  onClose: () => void;
  onOpenSystemWeb?: () => void;
  onStateChange?: (next: FmcState) => void;
}

type FilterKey = 'all' | 'protocol' | 'benchmark' | 'supervision' | 'cloud_job' | 'failed';

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'protocol', label: '协议与线程' },
  { key: 'benchmark', label: '榜单与岗位' },
  { key: 'supervision', label: '巡检与权限' },
  { key: 'cloud_job', label: '协作与工作流' },
  { key: 'failed', label: '告警 / 失败' }
];

const CATEGORY_LABEL: Record<string, string> = {
  protocol: '协议',
  benchmark: '榜单',
  supervision: '巡检',
  cloud_job: '协作',
  role: '岗位',
  permission: '权限',
  thread: '线程',
  workflow: '工作流',
  quota: '额度',
  system: '系统'
};

function matchesFilter(entry: MuseSystemLogEntry, filter: FilterKey): boolean {
  if (filter === 'all') return true;
  if (filter === 'failed') return entry.status === 'warn' || entry.status === 'error';
  if (filter === 'protocol') return entry.category === 'protocol' || entry.category === 'thread';
  if (filter === 'benchmark') return entry.category === 'benchmark' || entry.category === 'role';
  if (filter === 'supervision') return entry.category === 'supervision' || entry.category === 'permission' || entry.category === 'quota';
  if (filter === 'cloud_job') return entry.category === 'cloud_job' || entry.category === 'workflow';
  return true;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return iso;
  }
}

export const MuseSystemLogsDrawer: React.FC<MuseSystemLogsDrawerProps> = ({
  open,
  state,
  onClose,
  onOpenSystemWeb,
  onStateChange
}) => {
  const [logs, setLogs] = useState<MuseSystemLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [bindUrl, setBindUrl] = useState('');
  const [showBindInput, setShowBindInput] = useState(false);
  const [busyAction, setBusyAction] = useState('');
  const [tip, setTip] = useState('');

  const systemBinding = state.muse.threads?.[SYSTEM_MUSE_THREAD_ID];
  const alertCount = state.muse.unreadSystemAlertCount || 0;

  const loadLogs = async () => {
    if (!window.fmc?.listMuseSystemLogs) return;
    setLoading(true);
    try {
      const items = await window.fmc.listMuseSystemLogs({ limit: 200 });
      setLogs(Array.isArray(items) ? items : []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void window.fmc?.hideEmbeddedViews?.();
    void loadLogs();
    const off = window.fmc?.onEvent?.('muse:systemLogs', () => {
      void loadLogs();
    });
    const timer = window.setInterval(() => void loadLogs(), 5000);
    return () => {
      off?.();
      window.clearInterval(timer);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const filtered = useMemo(() => logs.filter((item) => matchesFilter(item, filter)), [logs, filter]);
  const failedCount = useMemo(
    () => logs.filter((l) => l.status === 'warn' || l.status === 'error').length,
    [logs]
  );

  if (!open) return null;

  const refreshState = async () => {
    if (window.fmc?.getState) {
      const st = await window.fmc.getState();
      onStateChange?.(st);
    }
    await loadLogs();
  };

  const runAction = async (key: string, fn: () => Promise<{ ok?: boolean; message?: string }>) => {
    setBusyAction(key);
    setTip('');
    try {
      const res = await fn();
      if (res?.message) setTip(res.message);
      await refreshState();
      return res;
    } catch (e) {
      setTip(String(e));
      return { ok: false };
    } finally {
      setBusyAction('');
    }
  };

  const statusBadge = (() => {
    if (!systemBinding || systemBinding.status === 'unbound') {
      return <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-600">未创建（首次后台运维时自动建）</span>;
    }
    if (systemBinding.status === 'creating') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10.5px] font-medium text-indigo-700">
          <Loader2 className="h-3 w-3 animate-spin" /> 创建中
        </span>
      );
    }
    if (systemBinding.status === 'pending') {
      return <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 ring-1 ring-amber-200">待手动绑定</span>;
    }
    return <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 ring-1 ring-emerald-200">已绑定独立支线</span>;
  })();

  return (
    <div
      className="fixed inset-0 z-[110] flex justify-end bg-slate-950/30 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="系统运维日志"
    >
      <div
        className="flex h-full w-full max-w-2xl flex-col border-l border-[#e4e7ee] bg-[#f8f9fb] text-[#0f172a] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[#e4e7ee] bg-white px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white">
              <ScrollText className="h-4 w-4" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[14.5px] font-bold tracking-tight">系统运维日志</h2>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[10.5px] text-slate-600">
                  {logs.length}
                </span>
                {alertCount > 0 && (
                  <span className="rounded-full bg-red-500 px-2 py-0.5 text-[10.5px] font-semibold text-white">
                    {alertCount} 未读告警
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#64748b]">
                汇总协议同步、每日榜单、岗位推荐、站点权限预检与支线调度；仅告警/失败才亮红点。
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void loadLogs()}
              className="rounded-lg p-1.5 text-[#64748b] hover:bg-[#f1f5f9] hover:text-[#0f172a]"
              title="刷新"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#64748b] hover:bg-[#f1f5f9] hover:text-[#0f172a]"
              title="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Dedicated System Side Chat binding card */}
        <section className="mx-4 mt-3.5 shrink-0 space-y-2 rounded-2xl border border-[#e4e7ee] bg-white p-3.5 text-[12px] shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
              <span className="font-semibold">Muse「系统运维」支线</span>
              {statusBadge}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {systemBinding?.status === 'bound' && systemBinding.url && (
                <>
                  {onOpenSystemWeb && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenSystemWeb();
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[11px] font-medium text-[#334155] hover:bg-[#f8fafc]"
                    >
                      <Globe className="h-3 w-3" /> 网页查看
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void window.fmc.openExternal(systemBinding.url!)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[11px] font-medium text-[#334155] hover:bg-[#f8fafc]"
                    title={systemBinding.url}
                  >
                    <ExternalLink className="h-3 w-3" /> 外部打开
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() =>
                  void runAction('create', () =>
                    window.fmc.createMuseThread({ kind: 'system', includeKickoff: false })
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg bg-[#0f172a] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#1e293b] disabled:opacity-50"
              >
                {busyAction === 'create' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                {systemBinding?.status === 'bound' ? '重新握手' : '自动创建'}
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => setShowBindInput((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[11px] font-medium text-[#334155] hover:bg-[#f8fafc] disabled:opacity-50"
              >
                <Link2 className="h-3 w-3" /> 粘贴链接
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() =>
                  void runAction('bindCur', () => window.fmc.bindCurrentMuseWebThread({ kind: 'system' }))
                }
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                title="将内置网页视图当前停留的 Meta Muse 支线绑定为系统运维线程"
              >
                绑定当前网页对话
              </button>
              {systemBinding && systemBinding.status !== 'unbound' && (
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => {
                    if (!confirm('仅解除本地绑定，不会删除 Meta Muse 云端对话。确认解绑？')) return;
                    void runAction('unbind', () => window.fmc.unbindMuseThread({ kind: 'system' }));
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                >
                  <Unlink className="h-3 w-3" /> 解绑
                </button>
              )}
            </div>
          </div>
          {systemBinding?.url && (
            <div className="truncate font-mono text-[10.5px] text-[#64748b]" title={systemBinding.url}>
              {systemBinding.url}
              {systemBinding.briefRevision ? ` · Rev #${systemBinding.briefRevision}` : ''}
            </div>
          )}
          {systemBinding?.lastError && systemBinding.status !== 'bound' && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
              上次失败：{systemBinding.lastError}（系统运维任务不会静默回落到主对话，请重试或手动绑定）
            </div>
          )}
          {showBindInput && (
            <form
              className="flex items-center gap-2 pt-1"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!bindUrl.trim()) return;
                const res = await runAction('bind', () =>
                  window.fmc.bindMuseThread({ kind: 'system', url: bindUrl.trim() })
                );
                if (res?.ok) {
                  setBindUrl('');
                  setShowBindInput(false);
                }
              }}
            >
              <input
                value={bindUrl}
                onChange={(e) => setBindUrl(e.target.value)}
                placeholder="粘贴 https://muse.ai/thread/... 支线链接"
                className="min-w-0 flex-1 rounded-lg border border-[#d4d4d8] px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-[#0f172a]"
              />
              <button
                type="submit"
                disabled={Boolean(busyAction) || !bindUrl.trim()}
                className="rounded-lg bg-[#0f172a] px-3 py-1.5 text-[11px] font-medium text-white hover:bg-[#1e293b] disabled:opacity-50"
              >
                确认绑定
              </button>
            </form>
          )}
          {tip && (
            <div className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-[11px] text-slate-700">{tip}</div>
          )}
        </section>

        {/* Filter bar & bulk actions */}
        <div className="mx-4 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  filter === f.key
                    ? 'bg-[#0f172a] text-white'
                    : 'border border-[#e2e5ec] bg-white text-[#475569] hover:bg-[#f1f5f9]'
                }`}
              >
                {f.label}
                {f.key === 'failed' && failedCount > 0 ? ` (${failedCount})` : ''}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[11px] text-[#475569]">
              <input
                type="checkbox"
                checked={Boolean(state.muse.showSystemMessagesInChat)}
                onChange={async (e) => {
                  const next = await window.fmc.updateMuseConfig({
                    showSystemMessagesInChat: e.target.checked
                  });
                  onStateChange?.(next);
                }}
              />
              在对话中显示系统胶囊
            </label>
            {alertCount > 0 && (
              <button
                type="button"
                onClick={() => void runAction('read', () => window.fmc.markMuseSystemLogsRead())}
                className="inline-flex items-center gap-1 rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[11px] font-medium text-[#334155] hover:bg-[#f1f5f9]"
              >
                <CheckCheck className="h-3 w-3" /> 标为已读
              </button>
            )}
            {logs.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (!confirm('确认清空全部系统运维日志？')) return;
                  void runAction('clear', () => window.fmc.clearMuseSystemLogs());
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[11px] font-medium text-[#64748b] hover:border-red-200 hover:bg-red-50 hover:text-red-600"
              >
                <Trash2 className="h-3 w-3" /> 清空
              </button>
            )}
          </div>
        </div>

        {/* Timeline list */}
        <div className="mt-3 flex-1 overflow-y-auto px-4 pb-5">
          {filtered.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#d8dde8] bg-white/70 px-6 py-12 text-center text-[12px] text-[#8a8f98]">
              当前筛选下暂无系统运维记录。
            </div>
          ) : (
            <div className="space-y-1.5">
              {filtered.map((entry) => {
                const isOpen = Boolean(expanded[entry.id]);
                const hasBody = Boolean(entry.detail || entry.reply);
                const statusIcon =
                  entry.status === 'error' ? (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />
                  ) : entry.status === 'warn' ? (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                  ) : entry.status === 'pending' ? (
                    <Clock className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  );
                const scopeLabel =
                  entry.projectName ||
                  (entry.threadId === SYSTEM_MUSE_THREAD_ID
                    ? '系统运维'
                    : entry.threadId === 'main'
                      ? '主对话'
                      : entry.threadId.replace(/^proj:/, ''));

                return (
                  <div
                    key={entry.id}
                    className={`overflow-hidden rounded-xl border bg-white text-[12px] transition-colors ${
                      entry.status === 'error' && !entry.read
                        ? 'border-red-200 bg-red-50/20'
                        : entry.status === 'warn' && !entry.read
                          ? 'border-amber-200 bg-amber-50/20'
                          : 'border-[#e5e7ee]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => hasBody && setExpanded((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))}
                      className={`flex w-full items-start gap-2 px-3 py-2.5 text-left ${
                        hasBody ? 'cursor-pointer hover:bg-[#fafafa]' : 'cursor-default'
                      }`}
                    >
                      <span className="mt-0.5">{statusIcon}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                            {CATEGORY_LABEL[entry.category] || entry.category}
                          </span>
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                            {scopeLabel}
                          </span>
                          <span className="font-medium text-[#0f172a]">{entry.title}</span>
                          <span className="ml-auto font-mono text-[10px] text-[#94a3b8]">
                            {formatTime(entry.at)}
                          </span>
                        </div>
                        {entry.summary && (
                          <div className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-[#475569]">
                            {entry.summary}
                          </div>
                        )}
                      </div>
                      {hasBody && (
                        <span className="mt-0.5 text-[#94a3b8]">
                          {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                        </span>
                      )}
                    </button>
                    {isOpen && hasBody && (
                      <div className="space-y-2 border-t border-[#f1f3f7] bg-[#fafafa] px-3.5 py-2.5 text-[11px]">
                        {entry.detail && (
                          <div>
                            <div className="mb-1 font-semibold text-[#64748b]">发送内容 / 详情</div>
                            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[#e5e7ee] bg-white p-2 font-mono text-[10.5px] text-[#334155]">
                              {entry.detail}
                            </pre>
                          </div>
                        )}
                        {entry.reply && (
                          <div>
                            <div className="mb-1 font-semibold text-[#64748b]">Muse 回执</div>
                            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[#e5e7ee] bg-white p-2 font-mono text-[10.5px] text-[#334155]">
                              {entry.reply}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
