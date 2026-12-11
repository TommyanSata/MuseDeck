import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  HelpCircle,
  KeyRound,
  Loader2,
  RefreshCw,
  Server,
  ShieldCheck,
  Wifi,
  XCircle
} from 'lucide-react';
import {
  FmcState,
  PublicAccessMode,
  PublicTunnelVerifyResult,
  SshTunnelConfig,
  TunnelStatusEvent
} from '../types';

interface PublicAccessPanelProps {
  state: FmcState;
  tunnelStatus: TunnelStatusEvent;
  onTunnelStatusChange?: (st: TunnelStatusEvent) => void;
  tunnelUrl: string;
  onTunnelUrlChange: (url: string) => void;
  showTokenRow?: boolean;
}

type UiAccessTab = 'builtin' | 'ssh' | 'custom';

function inferInitialTab(state: FmcState): UiAccessTab {
  const pref = state.controlApi.preferredTunnelMode;
  if (pref === 'ssh') return 'ssh';
  if (pref === 'custom') return 'custom';
  const u = (state.controlApi.tunnelUrl || '').trim();
  if (
    u &&
    !u.includes('.ts.net') &&
    !u.includes('serveo') &&
    !u.includes('trycloudflare.com')
  ) {
    return state.controlApi.sshTunnel?.host ? 'ssh' : 'custom';
  }
  return 'builtin';
}

export const PublicAccessPanel: React.FC<PublicAccessPanelProps> = ({
  state,
  tunnelStatus,
  onTunnelStatusChange,
  tunnelUrl,
  onTunnelUrlChange,
  showTokenRow = false
}) => {
  const [tab, setTab] = useState<UiAccessTab>(() => inferInitialTab(state));
  const [sshDraft, setSshDraft] = useState<SshTunnelConfig>(() => ({
    host: state.controlApi.sshTunnel?.host || '',
    sshPort: state.controlApi.sshTunnel?.sshPort || 22,
    user: state.controlApi.sshTunnel?.user || 'root',
    keyPath: state.controlApi.sshTunnel?.keyPath || '',
    remotePort: state.controlApi.sshTunnel?.remotePort || state.controlApi.port || 18787,
    bindMode: state.controlApi.sshTunnel?.bindMode || 'local_proxy',
    publicUrl: state.controlApi.sshTunnel?.publicUrl || ''
  }));
  const [customUrlDraft, setCustomUrlDraft] = useState(() => {
    const u = (state.controlApi.tunnelUrl || '').trim();
    if (u && !u.includes('.ts.net') && !u.includes('serveo')) return u;
    return '';
  });
  const [showSshTemplates, setShowSshTemplates] = useState(false);
  const [showCustomTemplates, setShowCustomTemplates] = useState(false);
  const [copiedKey, setCopiedKey] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyRes, setVerifyRes] = useState<PublicTunnelVerifyResult | null>(null);
  const [customSavedTip, setCustomSavedTip] = useState('');
  const [showTsTooltip, setShowTsTooltip] = useState(false);

  useEffect(() => {
    if (tunnelStatus.url) {
      onTunnelUrlChange(tunnelStatus.url);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tunnelStatus.url]);

  const localPort = state.controlApi.port || 18787;
  const allowLan = Boolean(state.controlApi.allowLanAccess);

  const copySnippet = async (key: string, val: string) => {
    await navigator.clipboard.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 2000);
  };

  const handleToggleTailscale = async () => {
    setVerifyRes(null);
    if (
      (tunnelStatus.state === 'running' || tunnelStatus.state === 'starting') &&
      tunnelStatus.mode === 'tailscale'
    ) {
      const st = await window.fmc.stopTunnel();
      onTunnelStatusChange?.(st);
    } else {
      const starting: TunnelStatusEvent = {
        state: 'starting',
        mode: 'tailscale',
        message: '正在启动内嵌 Tailscale 永久 443 域名...'
      };
      onTunnelStatusChange?.(starting);
      const st = await window.fmc.startTailscaleTunnel();
      onTunnelStatusChange?.(st);
      if (st.url) onTunnelUrlChange(st.url);
    }
  };

  const handleStartServeo = async () => {
    setVerifyRes(null);
    onTunnelStatusChange?.({
      state: 'starting',
      mode: 'serveo',
      message: '正在连接免注册 Serveo 443 HTTPS 隧道...'
    });
    const st = await window.fmc.startServeoTunnel();
    onTunnelStatusChange?.(st);
    if (st.url) onTunnelUrlChange(st.url);
  };

  const handleStartOrStopSsh = async () => {
    setVerifyRes(null);
    if (
      (tunnelStatus.state === 'running' || tunnelStatus.state === 'starting') &&
      tunnelStatus.mode === 'ssh'
    ) {
      const st = await window.fmc.stopTunnel();
      onTunnelStatusChange?.(st);
      return;
    }
    onTunnelStatusChange?.({
      state: 'starting',
      mode: 'ssh',
      message: `正在通过 SSH 反向隧道连接服务器 ${sshDraft.host || ''}...`
    });
    const st = await window.fmc.startSshTunnel(sshDraft);
    onTunnelStatusChange?.(st);
    if (st.url) onTunnelUrlChange(st.url);
  };

  const handlePickKeyFile = async () => {
    const picked = await window.fmc.pickFile({ title: '选择 SSH 私钥文件（如 id_ed25519 / id_rsa）' });
    if (picked) {
      setSshDraft((prev) => ({ ...prev, keyPath: picked }));
    }
  };

  const handleSaveCustomEndpoint = async () => {
    const cleaned = customUrlDraft.trim().replace(/\/+$/, '');
    if (!cleaned) return;
    const normalized = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    setCustomUrlDraft(normalized);
    onTunnelUrlChange(normalized);
    await window.fmc.updateControlApi({
      tunnelUrl: normalized,
      preferredTunnelMode: 'custom' as PublicAccessMode
    });
    setCustomSavedTip('✅ 已保存为自定义公网入口（启动软件时不会再自动覆盖为 Tailscale 域名）');
    setTimeout(() => setCustomSavedTip(''), 4500);
  };

  const handleVerifyPublic = async (urlOverride?: string) => {
    const target = (urlOverride ?? tunnelUrl).trim();
    if (!target) return;
    setVerifying(true);
    setVerifyRes(null);
    try {
      await window.fmc.updateControlApi({ tunnelUrl: target });
      const res = await window.fmc.verifyPublicTunnel(target);
      setVerifyRes(res);
    } finally {
      setVerifying(false);
    }
  };

  const caddySnippet = `${
    sshDraft.publicUrl
      ? sshDraft.publicUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
      : 'muse.你的域名.com'
  } {\n    reverse_proxy 127.0.0.1:${sshDraft.remotePort || 18787}\n}`;

  const nginxSnippet = `location / {\n    proxy_pass http://127.0.0.1:${sshDraft.remotePort || 18787};\n    proxy_http_version 1.1;\n    proxy_set_header Host $host;\n    proxy_set_header Authorization $http_authorization;\n    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n    proxy_read_timeout 300s;\n}`;

  const frpSnippet = `[[proxies]]\nname = "musedeck-local"\ntype = "http"\nlocalIP = "127.0.0.1"\nlocalPort = ${localPort}\ncustomDomains = ["muse.你的域名.com"]`;

  return (
    <div className="space-y-4 text-[12.5px]">
      {/* Mode Switcher Tabs: Built-in Free vs Own Server SSH vs Custom Domain / frp / DDNS */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {(
          [
            {
              id: 'builtin' as const,
              icon: Cloud,
              title: '内置免费永久域名',
              desc: '无服务器首选 · Tailscale / Serveo'
            },
            {
              id: 'ssh' as const,
              icon: Server,
              title: '自有云服务器 SSH 穿透',
              desc: '有 VPS 推荐 · 免装 frps 一键反代'
            },
            {
              id: 'custom' as const,
              icon: Globe,
              title: '已有公网域名 / 自建穿透',
              desc: 'frp / Cloudflare / 公网 IP 端口映射'
            }
          ]
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                setVerifyRes(null);
              }}
              className={`flex flex-col items-start rounded-2xl border p-3 text-left transition-all ${
                active
                  ? 'border-[#18181b] bg-[#18181b] text-white shadow-2xs'
                  : 'border-[#e4e4e7] bg-white text-[#3f3f46] hover:border-[#a1a1aa] hover:text-[#111827]'
              }`}
            >
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{item.title}</span>
              </div>
              <span
                className={`mt-0.5 text-[11px] ${
                  active ? 'text-white/80' : 'text-[#71717a]'
                }`}
              >
                {item.desc}
              </span>
            </button>
          );
        })}
      </div>

      {/* Optional Token & Local Listen Row (used in BridgeView) */}
      {showTokenRow && (
        <div className="rounded-2xl border border-[#eaecef] bg-white p-4 space-y-2.5">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="font-medium text-[#3f3f46]">
              本机控制监听：<code className="font-mono">{allowLan ? '0.0.0.0' : '127.0.0.1'}:{localPort}</code>
            </span>
            <button
              type="button"
              onClick={() => void copySnippet('api_url', tunnelUrl || `http://127.0.0.1:${localPort}`)}
              className="font-medium text-[#111827] hover:underline"
            >
              {copiedKey === 'api_url' ? '已复制当前地址' : '复制当前 API 地址'}
            </button>
          </div>
          <div className="flex items-center gap-2 rounded-xl border border-[#f1f1f3] bg-[#fafafa] px-3 py-1.5 font-mono text-[11.5px] text-[#3f3f46]">
            <KeyRound className="h-3.5 w-3.5 shrink-0 text-[#8a8f98]" />
            <span className="flex-1 truncate">{state.controlApi.token}</span>
            <button
              type="button"
              onClick={() => void copySnippet('token', state.controlApi.token)}
              className="font-sans text-[11.5px] font-medium text-[#111827] hover:underline"
            >
              {copiedKey === 'token' ? '已复制' : '复制 Token'}
            </button>
            <button
              type="button"
              onClick={() => void window.fmc.updateControlApi({ regenerateToken: true })}
              className="text-[#8a8f98] transition-colors hover:text-[#111827]"
              title="重新生成随机鉴权 Token"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* ================= TAB 1: BUILT-IN FREE PERMANENT TUNNEL ================= */}
      {tab === 'builtin' && (
        <section className="rounded-2xl border border-[#eaecef] bg-white p-4 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[#111827]">
                <span>内置 Tailscale Funnel 永久 443 隧道（免云服务器 · 免装客户端）</span>
                <div
                  className="relative inline-flex items-center"
                  onMouseEnter={() => setShowTsTooltip(true)}
                  onMouseLeave={() => setShowTsTooltip(false)}
                >
                  <button
                    type="button"
                    onClick={() => setShowTsTooltip((v) => !v)}
                    className="rounded-full p-0.5 text-[#71717a] transition-colors hover:bg-[#f4f4f5] hover:text-[#111827]"
                    title="查看 Tailscale 443 新手配置教程"
                  >
                    <HelpCircle className="h-4 w-4" />
                  </button>
                  {showTsTooltip && (
                    <div className="absolute left-0 top-full z-40 mt-2 w-80 rounded-2xl border border-[#27272a] bg-[#18181b] p-4 text-[11.5px] font-normal leading-relaxed text-zinc-200 shadow-2xl">
                      <div className="mb-2 text-[12px] font-bold text-white">
                        Tailscale 443 零配置新手教程（免费永久域名）
                      </div>
                      <ol className="list-decimal space-y-1.5 pl-4">
                        <li>
                          无需安装官方 Tailscale 客户端，直接点击下方 <b>「一键启动 Tailscale 永久 443 域名」</b>；
                        </li>
                        <li>
                          软件会自动弹出授权页，用 Google / GitHub / Apple / Microsoft 账号登录并点 <b>Connect</b>；
                        </li>
                        <li>
                          若提示需开启 HTTPS 或 Funnel，在 Tailscale 后台点一下 <b>Enable HTTPS</b> 与 <b>Enable Funnel</b>（仅首次需要，之后永久自动生效）；
                        </li>
                        <li>
                          上线后会获得固定的 <code className="text-emerald-300">https://fmc-hub.xxx.ts.net</code> 域名，点击下方 <b>「测试连通性」</b> 看到绿色 200 即大功告成！
                        </li>
                      </ol>
                    </div>
                  )}
                </div>
              </div>
              <div className="mt-0.5 text-[11.5px] text-[#71717a]">
                一次免费网页授权即可获得永久不变的 <code className="font-mono">https://...ts.net</code> 公网域名
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                tunnelStatus.state === 'running' &&
                (tunnelStatus.mode === 'tailscale' || tunnelStatus.mode === 'serveo')
                  ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                  : tunnelStatus.state === 'starting'
                    ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
                    : 'bg-[#f4f4f5] text-[#52525b]'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  tunnelStatus.state === 'running' &&
                  (tunnelStatus.mode === 'tailscale' || tunnelStatus.mode === 'serveo')
                    ? 'bg-emerald-500'
                    : tunnelStatus.state === 'starting'
                      ? 'animate-pulse bg-amber-500'
                      : 'bg-[#a1a1aa]'
                }`}
              />
              {tunnelStatus.state === 'running' && tunnelStatus.mode === 'tailscale'
                ? 'Tailscale 443 在线'
                : tunnelStatus.state === 'running' && tunnelStatus.mode === 'serveo'
                  ? 'Serveo 443 在线'
                  : tunnelStatus.state === 'starting'
                    ? '正在建立连接...'
                    : '未启动'}
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleToggleTailscale()}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-[12.5px] font-medium transition-colors ${
                (tunnelStatus.state === 'running' || tunnelStatus.state === 'starting') &&
                tunnelStatus.mode === 'tailscale'
                  ? 'border border-[#e4e4e7] bg-[#f4f4f5] text-[#111827] hover:bg-[#e4e4e7]'
                  : 'bg-[#18181b] text-white hover:bg-[#27272a]'
              }`}
            >
              {tunnelStatus.state === 'starting' && tunnelStatus.mode === 'tailscale' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Cloud className="h-4 w-4" />
              )}
              {tunnelStatus.state === 'running' && tunnelStatus.mode === 'tailscale'
                ? '停止内嵌 Tailscale 隧道'
                : tunnelStatus.state === 'starting' && tunnelStatus.mode === 'tailscale'
                  ? '等待网页授权中（点击取消）'
                  : '一键启动 Tailscale 永久 443 域名（推荐）'}
            </button>

            <button
              type="button"
              onClick={() => void handleStartServeo()}
              className="rounded-xl border border-[#e4e4e7] bg-white px-3 py-2.5 text-[12px] font-medium text-[#52525b] hover:bg-[#f4f4f5] hover:text-[#111827]"
              title="无需注册账号的临时备用 443 HTTPS 隧道"
            >
              备用：免注册临时隧道 (Serveo)
            </button>
          </div>

          {tunnelStatus.authUrl && tunnelStatus.state !== 'running' && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-[11.5px] text-amber-950">
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span>已弹出 Tailscale 自动授权小窗（登录账号后自动点 Connect / Enable Funnel）：</span>
                <button
                  type="button"
                  onClick={() => void window.fmc.openExternal(tunnelStatus.authUrl!)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#18181b] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#27272a]"
                >
                  <ExternalLink className="h-3 w-3" />
                  打开授权页
                </button>
              </div>
              <div className="mt-1 break-all font-mono text-[11px] text-amber-800">
                {tunnelStatus.authUrl}
              </div>
            </div>
          )}

          <div className="rounded-xl bg-[#fafafa] px-3 py-2 text-[11.5px] leading-relaxed text-[#52525b] ring-1 ring-[#f1f1f3]">
            💡 <strong>说明：</strong>首次点击启动后用 Google / GitHub / Microsoft 登录一次即可（若提示需开 HTTPS，在{' '}
            <button
              type="button"
              onClick={() => void window.fmc.openExternal('https://login.tailscale.com/admin/dns')}
              className="font-medium text-[#111827] underline"
            >
              Tailscale DNS 页
            </button>{' '}
            开启 MagicDNS 与 Enable HTTPS）。如果你自己有云服务器或域名，也可直接切到上方另外两个标签！
          </div>
        </section>
      )}

      {/* ================= TAB 2: OWN CLOUD SERVER / VPS SSH REVERSE TUNNEL ================= */}
      {tab === 'ssh' && (
        <section className="rounded-2xl border border-[#eaecef] bg-white p-4 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[13.5px] font-semibold text-[#111827]">
                自有云服务器 SSH 一键反向穿透（阿里云 / 腾讯云 / AWS / Azure / 任意 VPS）
              </div>
              <div className="mt-0.5 text-[11.5px] text-[#71717a]">
                无需在服务器安装 frps！直接通过系统原生 SSH 将本机 <code className="font-mono">127.0.0.1:{localPort}</code> 安全映射到你的服务器，断线自动重连
              </div>
            </div>
            {tunnelStatus.mode === 'ssh' && tunnelStatus.state === 'running' && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-800 ring-1 ring-emerald-200">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                SSH 隧道已连通
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
            <div className="sm:col-span-6">
              <label className="mb-1 block text-[11.5px] font-medium text-[#3f3f46]">
                服务器公网 IP 或域名 *
              </label>
              <input
                value={sshDraft.host}
                onChange={(e) => setSshDraft({ ...sshDraft, host: e.target.value })}
                placeholder="如 47.98.xx.xx 或 vps.example.com（支持 IPv6）"
                className="w-full rounded-xl border border-[#e4e4e7] px-3 py-1.5 font-mono text-[12px] text-[#111827] outline-none focus:border-[#18181b]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11.5px] font-medium text-[#3f3f46]">SSH 端口</label>
              <input
                type="number"
                value={sshDraft.sshPort || 22}
                onChange={(e) =>
                  setSshDraft({ ...sshDraft, sshPort: Number(e.target.value) || 22 })
                }
                className="w-full rounded-xl border border-[#e4e4e7] px-2.5 py-1.5 font-mono text-[12px] text-[#111827] outline-none focus:border-[#18181b]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11.5px] font-medium text-[#3f3f46]">SSH 用户名</label>
              <input
                value={sshDraft.user}
                onChange={(e) => setSshDraft({ ...sshDraft, user: e.target.value })}
                placeholder="root"
                className="w-full rounded-xl border border-[#e4e4e7] px-2.5 py-1.5 font-mono text-[12px] text-[#111827] outline-none focus:border-[#18181b]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11.5px] font-medium text-[#3f3f46]">远端映射端口</label>
              <input
                type="number"
                value={sshDraft.remotePort || 18787}
                onChange={(e) =>
                  setSshDraft({ ...sshDraft, remotePort: Number(e.target.value) || 18787 })
                }
                className="w-full rounded-xl border border-[#e4e4e7] px-2.5 py-1.5 font-mono text-[12px] text-[#111827] outline-none focus:border-[#18181b]"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[#3f3f46]">
              SSH 私钥文件路径（需配置免密登录；留空自动使用本机默认 <code className="font-mono">~/.ssh/id_ed25519</code> 或 <code className="font-mono">id_rsa</code>）
            </label>
            <div className="flex gap-2">
              <input
                value={sshDraft.keyPath}
                onChange={(e) => setSshDraft({ ...sshDraft, keyPath: e.target.value })}
                placeholder="C:\Users\你的用户名\.ssh\id_ed25519（留空走系统默认密钥）"
                className="min-w-0 flex-1 rounded-xl border border-[#e4e4e7] px-3 py-1.5 font-mono text-[11.5px] text-[#111827] outline-none focus:border-[#18181b]"
              />
              <button
                type="button"
                onClick={() => void handlePickKeyFile()}
                className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-1.5 text-[11.5px] font-medium text-[#3f3f46] hover:bg-[#f4f4f5] hover:text-[#111827]"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                选择私钥
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setSshDraft({ ...sshDraft, bindMode: 'local_proxy' })}
              className={`rounded-xl border p-2.5 text-left transition-colors ${
                (sshDraft.bindMode || 'local_proxy') === 'local_proxy'
                  ? 'border-[#18181b] bg-[#fafafa]'
                  : 'border-[#eaecef] hover:bg-[#fafafa]'
              }`}
            >
              <div className="text-[12px] font-semibold text-[#111827]">
                🔒 127.0.0.1 反代模式（推荐 · 免改 sshd_config）
              </div>
              <div className="mt-0.5 text-[11px] text-[#71717a]">
                映射到服务器本机端口，由服务器 Caddy / Nginx / 宝塔包装为标准 443 HTTPS 域名（最稳妥）
              </div>
            </button>
            <button
              type="button"
              onClick={() => setSshDraft({ ...sshDraft, bindMode: 'public_port' })}
              className={`rounded-xl border p-2.5 text-left transition-colors ${
                sshDraft.bindMode === 'public_port'
                  ? 'border-[#18181b] bg-[#fafafa]'
                  : 'border-[#eaecef] hover:bg-[#fafafa]'
              }`}
            >
              <div className="text-[12px] font-semibold text-[#111827]">
                🌍 0.0.0.0 公网端口直连模式
              </div>
              <div className="mt-0.5 text-[11px] text-[#71717a]">
                直接暴露服务器端口（需服务器 sshd_config 开启 GatewayPorts yes 且放行安全组）
              </div>
            </button>
          </div>

          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[#3f3f46]">
              服务器对外公网 HTTPS 地址（填你在服务器配好的反代域名，如 <code className="font-mono">https://muse.yourdomain.com</code>）
            </label>
            <input
              value={sshDraft.publicUrl || ''}
              onChange={(e) => {
                const v = e.target.value;
                setSshDraft({ ...sshDraft, publicUrl: v });
                if (v.trim()) onTunnelUrlChange(v.trim());
              }}
              placeholder="https://muse.你的域名.com（若留空则默认使用 http://服务器IP:映射端口）"
              className="w-full rounded-xl border border-[#e4e4e7] px-3 py-1.5 font-mono text-[12px] text-[#111827] outline-none focus:border-[#18181b]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleStartOrStopSsh()}
              className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-[12.5px] font-medium text-white transition-colors ${
                tunnelStatus.mode === 'ssh' && tunnelStatus.state === 'running'
                  ? 'bg-red-600 hover:bg-red-700'
                  : 'bg-[#18181b] hover:bg-[#27272a]'
              }`}
            >
              {tunnelStatus.mode === 'ssh' && tunnelStatus.state === 'starting' ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : tunnelStatus.mode === 'ssh' && tunnelStatus.state === 'running' ? (
                <XCircle className="h-4 w-4" />
              ) : (
                <Server className="h-4 w-4" />
              )}
              {tunnelStatus.mode === 'ssh' && tunnelStatus.state === 'running'
                ? '断开自有服务器 SSH 隧道'
                : '启动自有服务器 SSH 反向隧道'}
            </button>

            <button
              type="button"
              onClick={() => setShowSshTemplates((v) => !v)}
              className="inline-flex items-center gap-1 rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-2 text-[11.5px] font-medium text-[#3f3f46] hover:bg-[#f4f4f5] hover:text-[#111827]"
            >
              {showSshTemplates ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              查看服务器 Caddy / Nginx 反代模板
            </button>
          </div>

          {showSshTemplates && (
            <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[#eaecef] bg-[#fafafa] p-3 text-[11px] sm:grid-cols-2">
              <div>
                <div className="mb-1 flex items-center justify-between font-semibold text-[#111827]">
                  <span>Caddyfile（2 行自动签发 HTTPS 证书）</span>
                  <button
                    type="button"
                    onClick={() => void copySnippet('caddy', caddySnippet)}
                    className="inline-flex items-center gap-1 text-[#111827] hover:underline"
                  >
                    {copiedKey === 'caddy' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedKey === 'caddy' ? '已复制' : '复制'}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg bg-[#18181b] p-2.5 font-mono text-[10.5px] text-[#e4e4e7]">
                  {caddySnippet}
                </pre>
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between font-semibold text-[#111827]">
                  <span>Nginx / 宝塔 / 1Panel 站点反代配置</span>
                  <button
                    type="button"
                    onClick={() => void copySnippet('nginx', nginxSnippet)}
                    className="inline-flex items-center gap-1 text-[#111827] hover:underline"
                  >
                    {copiedKey === 'nginx' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    {copiedKey === 'nginx' ? '已复制' : '复制'}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-lg bg-[#18181b] p-2.5 font-mono text-[10.5px] text-[#e4e4e7]">
                  {nginxSnippet}
                </pre>
              </div>
            </div>
          )}
        </section>
      )}

      {/* ================= TAB 3: EXISTING PUBLIC DOMAIN / FRP / CLOUDFLARE / ROUTER DDNS ================= */}
      {tab === 'custom' && (
        <section className="rounded-2xl border border-[#eaecef] bg-white p-4 space-y-3.5">
          <div>
            <div className="text-[13.5px] font-semibold text-[#111827]">
              使用你已有的公网手段（自建 frp / Cloudflare 固定隧道 / 宽带公网 IP + 路由端口映射 / 软路由反代）
            </div>
            <div className="mt-0.5 text-[11.5px] text-[#71717a]">
              只需将你的外部公网流量转发到本机端口 <code className="font-mono">{localPort}</code>，在下方填入你的公网访问地址并保存即可（软件重启不会再拉起内置隧道覆盖它）
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[#3f3f46]">
              你的公网 HTTPS / HTTP 访问地址
            </label>
            <div className="flex gap-2">
              <input
                value={customUrlDraft}
                onChange={(e) => {
                  setCustomUrlDraft(e.target.value);
                  onTunnelUrlChange(e.target.value);
                }}
                placeholder="例如：https://musedeck.yourdomain.com"
                className="min-w-0 flex-1 rounded-xl border border-[#e4e4e7] px-3 py-2 font-mono text-[12px] text-[#111827] outline-none focus:border-[#18181b]"
              />
              <button
                type="button"
                onClick={() => void handleSaveCustomEndpoint()}
                className="shrink-0 rounded-xl bg-[#18181b] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#27272a]"
              >
                保存并采用此公网地址
              </button>
            </div>
            {customSavedTip && (
              <p className="mt-1.5 text-[11.5px] font-medium text-emerald-700">{customSavedTip}</p>
            )}
          </div>

          {/* Local Listen Host Toggle for Router Port-Forwarding / LAN NAS Reverse Proxy */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#eaecef] bg-[#fafafa] px-3.5 py-2.5">
            <div>
              <div className="text-[12px] font-medium text-[#111827]">
                允许局域网 / 路由器端口映射访问本机端口（监听 <code className="font-mono">0.0.0.0:{localPort}</code>）
              </div>
              <div className="mt-0.5 text-[11px] text-[#71717a]">
                若你在<strong>本机</strong>运行 frpc / cloudflared 保持关闭即可；若通过<strong>路由器公网端口转发</strong>或<strong>局域网 NAS / 软路由反代</strong>连入本机，请打开此开关（全程受随机 Bearer Token 鉴权保护）
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                void window.fmc.updateControlApi({ allowLanAccess: !allowLan })
              }
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                allowLan ? 'bg-[#18181b]' : 'bg-[#e4e4e7]'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-2xs transition-transform ${
                  allowLan ? 'translate-x-[18px]' : 'translate-x-[3px]'
                }`}
              />
            </button>
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowCustomTemplates((v) => !v)}
              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#3f3f46] hover:text-[#111827]"
            >
              {showCustomTemplates ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              查看 frpc.toml / cloudflared 转发配置示例
            </button>
            {showCustomTemplates && (
              <div className="mt-2 grid grid-cols-1 gap-2.5 rounded-xl border border-[#eaecef] bg-[#fafafa] p-3 text-[11px] sm:grid-cols-2">
                <div>
                  <div className="mb-1 flex items-center justify-between font-semibold text-[#111827]">
                    <span>frpc.toml 配置示例</span>
                    <button
                      type="button"
                      onClick={() => void copySnippet('frp', frpSnippet)}
                      className="inline-flex items-center gap-1 hover:underline"
                    >
                      {copiedKey === 'frp' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedKey === 'frp' ? '已复制' : '复制'}
                    </button>
                  </div>
                  <pre className="overflow-x-auto rounded-lg bg-[#18181b] p-2.5 font-mono text-[10.5px] text-[#e4e4e7]">
                    {frpSnippet}
                  </pre>
                </div>
                <div>
                  <div className="mb-1 font-semibold text-[#111827]">
                    Cloudflare Tunnel（自有域名）指向目标
                  </div>
                  <pre className="overflow-x-auto rounded-lg bg-[#18181b] p-2.5 font-mono text-[10.5px] text-[#e4e4e7]">
                    {`Service Type: HTTP\nURL: 127.0.0.1:${localPort}\n# 或命令行直接绑定：\ncloudflared tunnel route dns <隧道名> muse.你的域名.com`}
                  </pre>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* ================= UNIFIED ACTIVE PUBLIC URL & ONE-CLICK CONNECTIVITY VERIFIER ================= */}
      <section className="rounded-2xl border border-[#eaecef] bg-white p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-[12px] font-semibold text-[#111827]">
            当前生效的公网访问入口（发给云端 Muse 的 Base URL）
          </label>
          {state.controlApi.preferredTunnelMode === 'custom' && (
            <span className="rounded-md bg-[#f4f4f5] px-2 py-0.5 text-[10.5px] font-medium text-[#3f3f46]">
              自定义公网模式
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <input
            value={tunnelUrl}
            onChange={(e) => onTunnelUrlChange(e.target.value)}
            placeholder="https://fmc-hub.tailxxxx.ts.net 或 https://muse.你的域名.com"
            className="min-w-[220px] flex-1 rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-2 font-mono text-[12px] text-[#111827] outline-none focus:border-[#18181b] focus:bg-white"
          />
          <button
            type="button"
            onClick={() => void window.fmc.updateControlApi({ tunnelUrl })}
            className="rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[12px] font-medium text-[#3f3f46] hover:bg-[#f4f4f5]"
          >
            保存地址
          </button>
          <button
            type="button"
            disabled={verifying || !tunnelUrl.trim()}
            onClick={() => void handleVerifyPublic()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181b] px-3.5 py-2 text-[12px] font-medium text-white transition-colors hover:bg-[#27272a] disabled:opacity-50"
            title="从公网域名真实发起带 Bearer Token 的探测请求，验证证书、反代与鉴权是否全部打通"
          >
            {verifying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wifi className="h-3.5 w-3.5" />
            )}
            {verifying ? '正在探测公网...' : '一键测试公网连通性'}
          </button>
        </div>

        {tunnelStatus.message && (
          <p
            className={`text-[11.5px] ${
              tunnelStatus.state === 'error'
                ? 'text-red-600'
                : tunnelStatus.state === 'running'
                  ? 'font-medium text-emerald-700'
                  : 'text-[#71717a]'
            }`}
          >
            {tunnelStatus.message}
          </p>
        )}

        {verifyRes && (
          <div
            className={`rounded-xl border p-3 text-[11.5px] leading-relaxed ${
              verifyRes.ok
                ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                : 'border-red-200 bg-red-50/70 text-red-950'
            }`}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              {verifyRes.ok ? (
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <XCircle className="h-4 w-4 shrink-0 text-red-600" />
              )}
              <span>{verifyRes.message}</span>
            </div>
            {verifyRes.hint && <p className="mt-1 text-[11px] opacity-90">{verifyRes.hint}</p>}
          </div>
        )}

        <div className="pt-1 text-[11.5px] text-[#52525b]">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={state.controlApi.autoStartTunnel !== false}
              onChange={(e) =>
                void window.fmc.updateControlApi({ autoStartTunnel: e.target.checked })
              }
              className="accent-[#18181b]"
            />
            <span>
              启动 MuseDeck 时自动恢复上次选择的内置隧道 / 服务器 SSH 隧道（若选「已有公网域名/自建穿透」则自动保持静态地址不覆盖）
            </span>
          </label>
        </div>
      </section>
    </div>
  );
};
