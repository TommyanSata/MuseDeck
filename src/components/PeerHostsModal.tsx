import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Laptop,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  Server,
  Trash2,
  Wifi,
  WifiOff,
  X
} from 'lucide-react';
import type { PeerHostPublicView, PeerInvitePayload } from '../../electron/peerHostManager';

interface PeerHostsModalProps {
  open: boolean;
  peers: PeerHostPublicView[];
  initialTab?: 'list' | 'add' | 'share' | 'dispatch';
  initialDispatchHostId?: string;
  initialDispatchGroupId?: string;
  onClose: () => void;
  onPeersChange: (next: PeerHostPublicView[]) => void;
}

export const PeerHostsModal: React.FC<PeerHostsModalProps> = ({
  open,
  peers,
  initialTab = 'list',
  initialDispatchHostId,
  initialDispatchGroupId,
  onClose,
  onPeersChange
}) => {
  const [tab, setTab] = useState<'list' | 'add' | 'share' | 'dispatch'>(initialTab);
  const [refreshing, setRefreshing] = useState(false);

  // Local invite state
  const [localInvite, setLocalInvite] = useState<{ inviteCode: string; payload: PeerInvitePayload } | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Add peer state
  const [inviteCode, setInviteCode] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [manualToken, setManualToken] = useState('');
  const [adding, setAdding] = useState(false);
  const [addMsg, setAddMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Remote dispatch state
  const [dispatchHostId, setDispatchHostId] = useState(initialDispatchHostId || '');
  const [dispatchAgentId, setDispatchAgentId] = useState('codex');
  const [dispatchGroupId, setDispatchGroupId] = useState(initialDispatchGroupId || '');
  const [dispatchPrompt, setDispatchPrompt] = useState('');
  const [dispatching, setDispatching] = useState(false);
  const [dispatchMsg, setDispatchMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    if (initialDispatchHostId) setDispatchHostId(initialDispatchHostId);
    if (initialDispatchGroupId) setDispatchGroupId(initialDispatchGroupId);
    setAddMsg(null);
    setDispatchMsg(null);
    void window.fmc.peersGetLocalInvite().then(setLocalInvite).catch(() => {});
  }, [open, initialTab, initialDispatchHostId, initialDispatchGroupId]);

  useEffect(() => {
    if (!open) return;
    if (!dispatchHostId && peers.length > 0) {
      const onlineFirst = peers.find((p) => p.online) || peers[0];
      setDispatchHostId(onlineFirst.id);
    }
  }, [open, peers, dispatchHostId]);

  const selectedDispatchPeer = peers.find((p) => p.id === dispatchHostId);
  useEffect(() => {
    const clis = selectedDispatchPeer?.summary?.clis || [];
    if (clis.length > 0 && !clis.some((c) => c.id === dispatchAgentId)) {
      setDispatchAgentId(clis[0].id);
    }
  }, [selectedDispatchPeer, dispatchAgentId]);

  if (!open) return null;

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const next = await window.fmc.peersRefresh();
      onPeersChange(next);
    } finally {
      setRefreshing(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!localInvite?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(localInvite.inviteCode);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleAddPeer = async () => {
    setAdding(true);
    setAddMsg(null);
    try {
      const res = await window.fmc.peersAdd(
        inviteCode.trim()
          ? { inviteCode: inviteCode.trim(), name: manualName.trim() || undefined }
          : {
              name: manualName.trim() || undefined,
              publicUrl: manualUrl.trim().startsWith('https://') ? manualUrl.trim() : undefined,
              lanUrl: manualUrl.trim().startsWith('http://') ? manualUrl.trim() : undefined,
              token: manualToken.trim()
            }
      );
      if (res.ok) {
        const next = await window.fmc.peersList();
        onPeersChange(next);
        setInviteCode('');
        setManualName('');
        setManualUrl('');
        setManualToken('');
        setAddMsg({ ok: true, text: `已成功配对并连通「${res.host?.name || '远程电脑'}」` });
        setTab('list');
      } else {
        setAddMsg({ ok: false, text: res.error || '配对失败' });
      }
    } finally {
      setAdding(false);
    }
  };

  const handleRemove = async (hostId: string) => {
    await window.fmc.peersRemove(hostId);
    const next = await window.fmc.peersList();
    onPeersChange(next);
  };

  const handleDispatch = async () => {
    if (!dispatchHostId || !dispatchAgentId || !dispatchPrompt.trim()) return;
    setDispatching(true);
    setDispatchMsg(null);
    try {
      const targetGroup = selectedDispatchPeer?.summary?.groups.find((g) => g.id === dispatchGroupId);
      const res = await window.fmc.peersDispatch({
        hostId: dispatchHostId,
        agentId: dispatchAgentId,
        prompt: dispatchPrompt.trim(),
        groupId: targetGroup?.id,
        projectId: targetGroup?.projectId
      });
      if (res.ok) {
        setDispatchPrompt('');
        setDispatchMsg({
          ok: true,
          text: `已派发至「${res.hostName || selectedDispatchPeer?.name}」(${res.agentId}) · Task ${res.taskId || ''}`
        });
      } else {
        setDispatchMsg({ ok: false, text: res.error || '跨机派发失败' });
      }
    } finally {
      setDispatching(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-floating)] shadow-popover"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--tint)] text-[var(--accent)]">
              <Server className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">多电脑互联（Peer Hosts）</h3>
              <p className="text-[11.5px] text-[var(--text-muted)]">
                复用局域网 / Tailscale HTTPS 直连，零中继服务器跨机调度多台电脑的 CLI
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              className="rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              title="立即探测所有远程电脑状态"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-desk)] px-5 py-2 text-[12.5px]">
          {([
            ['list', `已配对电脑 (${peers.length})`],
            ['add', '+ 配对新电脑'],
            ['share', '分享本机配对码'],
            ['dispatch', '跨机派单']
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded-xl px-3 py-1.5 transition-colors ${
                tab === key
                  ? 'bg-[var(--bg-floating)] font-semibold text-[var(--accent)] shadow-2xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {tab === 'list' && (
            <div className="space-y-3">
              {addMsg && (
                <div
                  className={`rounded-xl border px-3 py-2 text-[12px] ${
                    addMsg.ok
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400'
                  }`}
                >
                  {addMsg.text}
                </div>
              )}

              {peers.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border-default)] p-8 text-center">
                  <Laptop className="mx-auto h-8 w-8 text-[var(--text-muted)]" />
                  <div className="mt-2.5 text-[14px] font-semibold text-[var(--text-primary)]">
                    暂未配对其他电脑
                  </div>
                  <p className="mt-1 text-[12px] text-[var(--text-muted)]">
                    在另一台电脑打开 MuseDeck → 复制它的配对码 → 点下方按钮粘贴即可一键互联。
                  </p>
                  <div className="mt-4 flex justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setTab('add')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-[12.5px] font-semibold text-white"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      配对新电脑
                    </button>
                    <button
                      type="button"
                      onClick={() => setTab('share')}
                      className="rounded-xl border border-[var(--border-default)] px-4 py-2 text-[12.5px] font-medium text-[var(--text-secondary)]"
                    >
                      查看本机配对码
                    </button>
                  </div>
                </div>
              ) : (
                peers.map((p) => (
                  <div
                    key={p.id}
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-desk)] p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                              p.online
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                            }`}
                          >
                            {p.online ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                            {p.online ? `在线${p.latencyMs ? ` · ${p.latencyMs}ms` : ''}` : '离线'}
                          </span>
                          <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                            {p.name}
                          </span>
                        </div>
                        <div className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                          {p.activeEndpoint || p.publicUrl || p.lanUrl}
                          {p.lastError && !p.online ? ` · ${p.lastError}` : ''}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!p.online}
                          onClick={() => {
                            setDispatchHostId(p.id);
                            setTab('dispatch');
                          }}
                          className="inline-flex items-center gap-1 rounded-xl bg-[var(--tint)] px-3 py-1.5 text-[12px] font-semibold text-[var(--accent)] disabled:opacity-40"
                        >
                          <Send className="h-3 w-3" />
                          远程派单
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemove(p.id)}
                          className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-red-500/10 hover:text-red-500"
                          title="移除该电脑"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {p.summary && (
                      <div className="mt-3 flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
                        <span className="rounded-lg bg-[var(--bg-floating)] px-2 py-1">
                          CLI：{p.summary.clis.map((c) => c.id).join(', ') || '无'}
                        </span>
                        <span className="rounded-lg bg-[var(--bg-floating)] px-2 py-1">
                          项目群：{p.summary.groups.length}
                        </span>
                        <span className="rounded-lg bg-[var(--bg-floating)] px-2 py-1">
                          运行中：{p.summary.runningTasks}
                        </span>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {tab === 'add' && (
            <div className="space-y-4">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-semibold text-[var(--text-primary)]">
                  方式一：粘贴对方电脑的配对码（推荐）
                </label>
                <textarea
                  rows={3}
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  placeholder="粘贴以 musedeck-peer://v1/... 开头的配对码"
                  className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-desk)] p-3 font-mono text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div className="border-t border-[var(--border-subtle)] pt-3">
                <div className="mb-2 text-[12px] font-semibold text-[var(--text-secondary)]">
                  方式二：或手动填写地址与 Token
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <input
                    type="text"
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="备注名称（如：实验室 GPU 机）"
                    className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-desk)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    type="text"
                    value={manualUrl}
                    onChange={(e) => setManualUrl(e.target.value)}
                    placeholder="https://xxx.ts.net 或 http://192.168.x.x:38472"
                    className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-desk)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
                <input
                  type="password"
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                  placeholder="对方电脑的控制面 Bearer Token"
                  className="mt-2.5 w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-desk)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>

              {addMsg && (
                <div
                  className={`rounded-xl border px-3 py-2 text-[12px] ${
                    addMsg.ok
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400'
                  }`}
                >
                  {addMsg.text}
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={adding || (!inviteCode.trim() && (!manualUrl.trim() || !manualToken.trim()))}
                  onClick={() => void handleAddPeer()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-45"
                >
                  {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  测试连通并配对
                </button>
              </div>
            </div>
          )}

          {tab === 'share' && (
            <div className="space-y-3.5">
              <p className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                复制下方配对码并在另一台电脑的「多电脑互联 → 配对新电脑」中粘贴，即可建立加密直连。
              </p>
              {localInvite && (
                <>
                  <div className="space-y-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-desk)] p-3.5 text-[12px] text-[var(--text-secondary)]">
                    <div>
                      主机名：<strong className="text-[var(--text-primary)]">{localInvite.payload.name}</strong>
                    </div>
                    {localInvite.payload.lanUrl && <div>局域网直连：{localInvite.payload.lanUrl}</div>}
                    {localInvite.payload.publicUrl && (
                      <div>Tailscale 公网域名：{localInvite.payload.publicUrl}</div>
                    )}
                  </div>
                  <div className="relative">
                    <textarea
                      readOnly
                      rows={3}
                      value={localInvite.inviteCode}
                      className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-desk)] p-3 pr-24 font-mono text-[11.5px] text-[var(--text-secondary)] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCopyInvite()}
                      className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-semibold text-white"
                    >
                      {copiedInvite ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedInvite ? '已复制' : '复制'}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'dispatch' && (
            <div className="space-y-3.5">
              {peers.length === 0 ? (
                <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
                  请先配对至少一台远程电脑。
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-muted)]">
                        目标电脑
                      </label>
                      <select
                        value={dispatchHostId}
                        onChange={(e) => setDispatchHostId(e.target.value)}
                        className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-desk)] px-2.5 py-2 text-[12.5px] text-[var(--text-primary)] outline-none"
                      >
                        {peers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.online ? '🟢 ' : '⚪ '}
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-muted)]">
                        远程 CLI
                      </label>
                      <select
                        value={dispatchAgentId}
                        onChange={(e) => setDispatchAgentId(e.target.value)}
                        className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-desk)] px-2.5 py-2 text-[12.5px] text-[var(--text-primary)] outline-none"
                      >
                        {(selectedDispatchPeer?.summary?.clis || [{ id: 'codex', name: 'codex' }]).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.id}
                            {c.defaultModel ? ` (${c.defaultModel})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-muted)]">
                        目标项目群（可选）
                      </label>
                      <select
                        value={dispatchGroupId}
                        onChange={(e) => setDispatchGroupId(e.target.value)}
                        className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-desk)] px-2.5 py-2 text-[12.5px] text-[var(--text-primary)] outline-none"
                      >
                        <option value="">默认工作目录</option>
                        {(selectedDispatchPeer?.summary?.groups || []).map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-muted)]">
                      派发任务指令
                    </label>
                    <textarea
                      rows={4}
                      value={dispatchPrompt}
                      onChange={(e) => setDispatchPrompt(e.target.value)}
                      placeholder="描述希望远程电脑 CLI 执行的任务（将严格遵守目标电脑的权限上限）..."
                      className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-desk)] p-3 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>

                  {dispatchMsg && (
                    <div
                      className={`rounded-xl border px-3 py-2 text-[12px] ${
                        dispatchMsg.ok
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400'
                      }`}
                    >
                      {dispatchMsg.text}
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={dispatching || !selectedDispatchPeer?.online || !dispatchPrompt.trim()}
                      onClick={() => void handleDispatch()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-[13px] font-semibold text-white disabled:opacity-45"
                    >
                      {dispatching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                      立即跨机派发
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
