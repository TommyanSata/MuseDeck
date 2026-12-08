import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  Smartphone,
  Trash2,
  Wifi
} from 'lucide-react';
import { FmcState, MobilePairingInfo } from '../types';

interface MobilePairCardProps {
  state: FmcState;
  compact?: boolean;
  onSwitchToFeishu?: () => void;
}

export const MobilePairCard: React.FC<MobilePairCardProps> = ({
  state,
  compact = false,
  onSwitchToFeishu
}) => {
  const [info, setInfo] = useState<MobilePairingInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [qrMode, setQrMode] = useState<'public' | 'lan'>('public');
  const [copiedKey, setCopiedKey] = useState('');
  const [togglingLan, setTogglingLan] = useState(false);
  const [onlineClients, setOnlineClients] = useState(0);
  const [fixedDraft, setFixedDraft] = useState(state.mobile?.customPasscode || '');
  const [showFixed, setShowFixed] = useState(false);
  const [savingFixed, setSavingFixed] = useState(false);
  const [fixedTip, setFixedTip] = useState('');

  useEffect(() => {
    setFixedDraft(state.mobile?.customPasscode || '');
  }, [state.mobile?.customPasscode]);

  const loadInfo = useCallback(async (regenerate = false) => {
    setLoading(true);
    try {
      const res = await window.fmc.getMobilePairingInfo({ regenerate });
      setInfo(res);
      setOnlineClients(res.onlineClients || 0);
      if (!res.publicUrl && res.lanUrl) {
        setQrMode('lan');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInfo(false);
  }, [
    loadInfo,
    state.controlApi.tunnelUrl,
    state.controlApi.allowLanAccess,
    state.mobile?.pairedDevices?.length
  ]);

  useEffect(() => {
    const off = window.fmc.onEvent('mobile:clients', (payload) => {
      const p = payload as { onlineClients?: number };
      if (typeof p?.onlineClients === 'number') {
        setOnlineClients(p.onlineClients);
      }
    });
    return () => off();
  }, []);

  const copyText = async (key: string, val: string) => {
    if (!val) return;
    await navigator.clipboard.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 1800);
  };

  const handleToggleLan = async () => {
    if (togglingLan) return;
    setTogglingLan(true);
    try {
      await window.fmc.updateControlApi({ allowLanAccess: !state.controlApi.allowLanAccess });
      await loadInfo(false);
    } finally {
      setTogglingLan(false);
    }
  };

  const handleRevoke = async (deviceId: string) => {
    await window.fmc.revokeMobileDevice(deviceId);
    await loadInfo(false);
  };

  const handleSaveFixedPasscode = async () => {
    const clean = fixedDraft.trim();
    if (clean && clean.length < 4) {
      setFixedTip('固定配对码至少需要 4 位（建议 6 位以上字母+数字）');
      return;
    }
    setSavingFixed(true);
    setFixedTip('');
    try {
      await window.fmc.updateMobileConfig({ customPasscode: clean });
      await loadInfo(false);
      setFixedTip(clean ? '已保存自定义固定配对码（与临时 6 位码共通生效）' : '已清除固定配对码');
      setTimeout(() => setFixedTip(''), 3200);
    } finally {
      setSavingFixed(false);
    }
  };

  const hasPublic = Boolean(info?.publicUrl);
  const hasLan = Boolean(info?.lanUrl && info?.allowLanAccess);
  const effectiveMode: 'public' | 'lan' =
    qrMode === 'lan' && hasLan ? 'lan' : hasPublic ? 'public' : 'lan';
  const activeQr = effectiveMode === 'lan' ? info?.lanQrSvgDataUrl || info?.qrSvgDataUrl : info?.qrSvgDataUrl;
  const activeUrl =
    effectiveMode === 'lan' ? info?.lanPairUrl || info?.primaryPairUrl : info?.primaryPairUrl;
  const pairedDevices = info?.pairedDevices || state.mobile?.pairedDevices || [];
  const isPaired = pairedDevices.length > 0;

  return (
    <div className={compact ? 'space-y-3' : 'grid grid-cols-1 gap-5 lg:grid-cols-12'}>
      {/* Left / Main QR Pairing Column */}
      <div
        className={`${
          compact ? '' : 'lg:col-span-6'
        } rounded-2xl border border-[#eaecef] bg-white p-4`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#18181b] text-white">
              <QrCode className="h-4 w-4" />
            </div>
            <div>
              <div className="text-[13px] font-semibold text-[#111827]">
                手机扫码秒连（/m 随身工作台）
              </div>
              <div className="text-[11px] text-[#71717a]">
                {hasPublic
                  ? '免 VPN 直连电脑 · 已走公网 HTTPS 通道'
                  : hasLan
                    ? '当前走局域网 Wi-Fi 直连（开启公网隧道后出门也能连）'
                    : '建议先开启公网隧道或打开下方局域网直连'}
              </div>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
              onlineClients > 0
                ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                : isPaired
                  ? 'bg-blue-50 text-blue-700 ring-1 ring-blue-200'
                  : 'bg-[#f4f4f5] text-[#71717a]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                onlineClients > 0
                  ? 'bg-emerald-500'
                  : isPaired
                    ? 'bg-blue-500'
                    : 'bg-[#a1a1aa]'
              }`}
            />
            {onlineClients > 0
              ? `在线 ${onlineClients} 台设备`
              : isPaired
                ? `已绑定 ${pairedDevices.length} 台`
                : '等待扫码配对'}
          </span>
        </div>

        {/* Public vs LAN QR Switcher */}
        <div className="mt-3 flex items-center justify-between gap-2">
          <div className="inline-flex rounded-lg bg-[#f4f4f5] p-0.5 text-[11px]">
            <button
              type="button"
              disabled={!hasPublic}
              onClick={() => setQrMode('public')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                effectiveMode === 'public'
                  ? 'bg-white text-[#111827] shadow-2xs'
                  : 'text-[#71717a] disabled:opacity-40'
              }`}
            >
              <Globe className="h-3 w-3" />
              公网通用码
            </button>
            <button
              type="button"
              disabled={!hasLan}
              onClick={() => setQrMode('lan')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                effectiveMode === 'lan'
                  ? 'bg-white text-[#111827] shadow-2xs'
                  : 'text-[#71717a] disabled:opacity-40'
              }`}
            >
              <Wifi className="h-3 w-3" />
              在家局域网 5ms
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadInfo(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2 py-1 text-[11px] font-medium text-[#52525b] hover:bg-[#f4f4f5] hover:text-[#111827]"
            title="刷新配对二维码与 6 位配对码（旧码立即作废）"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            刷新配对码
          </button>
        </div>

        {/* QR Code + 6-Digit PIN */}
        <div className="mt-3 flex flex-col items-center gap-3 rounded-2xl border border-[#f1f1f3] bg-[#fafafa] p-4 sm:flex-row">
          <div className="flex h-[168px] w-[168px] shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-[#e4e4e7] bg-white p-2 shadow-2xs">
            {loading || !activeQr ? (
              <Loader2 className="h-6 w-6 animate-spin text-[#71717a]" />
            ) : (
              <img
                src={activeQr}
                alt="MuseDeck 手机配对二维码"
                className="h-full w-full object-contain"
              />
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-2.5 text-[12px]">
            <div>
              <div className="text-[11px] text-[#71717a]">手动 6 位配对码（15 分钟有效）</div>
              <div className="mt-0.5 flex items-center gap-2">
                <span className="font-mono text-[22px] font-bold tracking-[0.22em] text-[#111827]">
                  {info?.pin || '------'}
                </span>
                {info?.pin && (
                  <button
                    type="button"
                    onClick={() => void copyText('pin', info.pin)}
                    className="rounded-md border border-[#e4e4e7] bg-white px-1.5 py-0.5 text-[10.5px] text-[#52525b] hover:text-[#111827]"
                  >
                    {copiedKey === 'pin' ? '已复制' : '复制'}
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={!activeUrl}
                onClick={() => void copyText('url', activeUrl || '')}
                className="inline-flex items-center gap-1 rounded-lg bg-[#18181b] px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-[#27272a] disabled:opacity-40"
              >
                {copiedKey === 'url' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copiedKey === 'url' ? '已复制直连链接' : '复制配对链接'}
              </button>
              {activeUrl && (
                <button
                  type="button"
                  onClick={() => void window.fmc.openExternal(activeUrl)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#3f3f46] hover:bg-[#f4f4f5]"
                >
                  <ExternalLink className="h-3 w-3" />
                  本机预览 /m
                </button>
              )}
            </div>

            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#eaecef] bg-white px-2.5 py-1.5 text-[11px]">
              <span className="text-[#3f3f46]">
                <strong>局域网 5ms 直连</strong>
                {info?.lanUrl ? ` (${info.lanUrl.replace(/^http:\/\//, '')})` : ''}
              </span>
              <input
                type="checkbox"
                checked={Boolean(state.controlApi.allowLanAccess)}
                disabled={togglingLan}
                onChange={() => void handleToggleLan()}
                className="h-3.5 w-3.5 accent-[#18181b]"
              />
            </label>
          </div>
        </div>

        {/* Custom Fixed Passcode (works alongside 15-min temporary PIN / QR!) */}
        <div className="mt-3 rounded-xl border border-[#eaecef] bg-white p-3 text-[11.5px]">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#111827]">
              <KeyRound className="h-3.5 w-3.5 text-[#52525b]" />
              自定义固定配对码（与上方临时码共通）
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                state.mobile?.customPasscode
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-[#f4f4f5] text-[#8a8f98]'
              }`}
            >
              {state.mobile?.customPasscode ? '已开启' : '未设置'}
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-snug text-[#71717a]">
            设置后手机打开 <code className="rounded bg-[#f4f4f5] px-1">/m</code> 可直接输入固定码配对（免反复回电脑看临时码），同时支持公网防爆破限频保护。
          </p>
          <div className="mt-2 flex items-center gap-1.5">
            <div className="relative flex-1">
              <input
                type={showFixed ? 'text' : 'password'}
                value={fixedDraft}
                onChange={(e) => setFixedDraft(e.target.value.slice(0, 32))}
                placeholder="输入 4~32 位数字/字母（如 886699）"
                className="w-full rounded-lg border border-[#e4e4e7] bg-[#fafafa] py-1.5 pr-8 pl-2.5 font-mono text-[12px] text-[#111827] outline-none focus:border-[#18181b] focus:bg-white"
              />
              <button
                type="button"
                onClick={() => setShowFixed((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8a8f98] hover:text-[#111827]"
                title={showFixed ? '隐藏' : '显示'}
              >
                {showFixed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
            <button
              type="button"
              disabled={savingFixed}
              onClick={() => void handleSaveFixedPasscode()}
              className="shrink-0 rounded-lg bg-[#18181b] px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-[#27272a] disabled:opacity-50"
            >
              {savingFixed ? '保存中...' : '保存固定码'}
            </button>
            {state.mobile?.customPasscode && (
              <button
                type="button"
                disabled={savingFixed}
                onClick={async () => {
                  setFixedDraft('');
                  setSavingFixed(true);
                  try {
                    await window.fmc.updateMobileConfig({ customPasscode: '' });
                    await loadInfo(false);
                    setFixedTip('已清除固定配对码');
                    setTimeout(() => setFixedTip(''), 2500);
                  } finally {
                    setSavingFixed(false);
                  }
                }}
                className="shrink-0 rounded-lg border border-[#e4e4e7] bg-white px-2 py-1.5 text-[11px] font-medium text-[#71717a] hover:bg-[#f4f4f5] hover:text-red-600"
              >
                清除
              </button>
            )}
          </div>
          {fixedTip && (
            <div className="mt-1.5 text-[11px] font-medium text-emerald-700">{fixedTip}</div>
          )}
        </div>

        {/* Paired Devices List */}
        {pairedDevices.length > 0 && (
          <div className="mt-3 space-y-1.5 border-t border-[#f1f1f3] pt-3">
            <div className="flex items-center justify-between text-[11.5px] font-medium text-emerald-700">
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5" />
                已配对手机设备（下次打开免扫码）
              </span>
            </div>
            {pairedDevices.map((d) => (
              <div
                key={d.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-[#eaecef] bg-[#fafafa] px-3 py-1.5 text-[11.5px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Smartphone className="h-3.5 w-3.5 shrink-0 text-[#52525b]" />
                  <span className="truncate font-medium text-[#111827]">{d.name}</span>
                  <span className="shrink-0 text-[10.5px] text-[#a1a1aa]">
                    最近活跃 {new Date(d.lastSeenAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleRevoke(d.id)}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] text-red-600 hover:bg-red-50"
                  title="吊销该设备登录态"
                >
                  <Trash2 className="h-3 w-3" />
                  移除
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Right Column (Full Onboarding Mode): 3-Step PWA Guide & Tips */}
      {!compact && (
        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-[#eaecef] bg-white p-5 lg:col-span-6">
          <div className="space-y-4">
            <div>
              <div className="text-[13.5px] font-semibold text-[#111827]">
                30 秒变身独立手机 App（零飞书配置 · iOS 零自签 · 免 VPN）
              </div>
              <p className="mt-1 text-[12px] leading-relaxed text-[#71717a]">
                你的电脑负责代理连接海外 Meta Muse，手机直接连回你自己的电脑，因此在国内 5G / Wi-Fi 下无需给手机挂 VPN 即可顺畅指挥！
              </p>
            </div>

            <ol className="space-y-3 text-[12.5px] leading-relaxed text-[#3f3f46]">
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#18181b] text-[11px] font-bold text-white">
                  1
                </span>
                <div>
                  <strong className="text-[#111827]">手机相机 / Safari / Chrome 扫左侧二维码</strong>
                  <div className="text-[11.5px] text-[#71717a]">
                    扫码即自动完成加密设备绑定，无需手输域名或 Token；以后每次打开自动秒连。
                  </div>
                </div>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#18181b] text-[11px] font-bold text-white">
                  2
                </span>
                <div>
                  <strong className="text-[#111827]">添加到手机主屏幕（PWA 全屏缓存秒开）</strong>
                  <div className="text-[11.5px] text-[#71717a]">
                    iPhone 点底部分享 → <strong>「添加到主屏幕」</strong>（免 App Store / 免 7 天掉签）；Android 点浏览器菜单 → <strong>「安装应用」</strong>，界面缓存在手机本地 0ms 秒开。
                  </div>
                </div>
              </li>
              <li className="flex items-start gap-2.5">
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#18181b] text-[11px] font-bold text-white">
                  3
                </span>
                <div>
                  <strong className="text-[#111827]">满血体验：全屏交互空间 + MD 库 + CLI 监控</strong>
                  <div className="text-[11.5px] text-[#71717a]">
                    手机端直接渲染 Markdown 对话、A/B/C 一键审批卡片、全屏可点击的 Muse HTML 空间，以及实时中止/监控电脑本地 CLI 任务。
                  </div>
                </div>
              </li>
            </ol>
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-[11.5px] leading-relaxed text-amber-950">
            <div className="font-semibold">💡 什么时候建议一并开启「飞书机器人」？</div>
            <div className="mt-0.5 text-amber-900">
              如果你希望 Muse 半夜自主思考或长任务完工时，在手机锁屏状态收到<strong>国内厂商级必达强提醒</strong>，可以点击上方切换到「飞书机器人」作为辅助推送通道（两者完全兼容，可同时使用）。
            </div>
            {onSwitchToFeishu && (
              <button
                type="button"
                onClick={onSwitchToFeishu}
                className="mt-2 inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-950 hover:bg-amber-100"
              >
                去配置飞书作为备选 / 强提醒通道 →
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
