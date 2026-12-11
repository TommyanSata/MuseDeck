import React, { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { FmcState, TunnelStatusEvent } from '../types';
import { MobilePairCard } from './MobilePairCard';
import { PublicAccessPanel } from './PublicAccessPanel';

interface BridgeViewProps {
  state: FmcState;
}

export const BridgeView: React.FC<BridgeViewProps> = ({ state }) => {
  const [tunnelUrl, setTunnelUrl] = useState(state.controlApi.tunnelUrl);
  const [tunnelStatus, setTunnelStatus] = useState<TunnelStatusEvent>({ state: 'stopped' });
  const [briefText, setBriefText] = useState('');
  const [copied, setCopied] = useState('');

  useEffect(() => {
    void window.fmc.getTunnelStatus().then((st) => {
      setTunnelStatus(st);
      if (st.url) setTunnelUrl(st.url);
    });
    const off = window.fmc.onEvent('tunnel:status', (payload) => {
      const st = payload as TunnelStatusEvent;
      setTunnelStatus(st);
      if (st.url) setTunnelUrl(st.url);
    });
    return () => {
      off();
    };
  }, []);

  const refreshBrief = async () => {
    const text = await window.fmc.getMuseBrief();
    setBriefText(text);
  };

  useEffect(() => {
    void refreshBrief();
  }, [state.controlApi.token, state.controlApi.tunnelUrl, state.cliConfigs]);

  const copy = async (key: string, val: string) => {
    await navigator.clipboard.writeText(val);
    setCopied(key);
    setTimeout(() => setCopied(''), 2000);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-white">
      {/* Slim Top Header */}
      <header className="flex h-11 shrink-0 items-center justify-between border-b border-[#eaecef] bg-white px-5">
        <h2 className="text-[13.5px] font-semibold text-[#111827]">手机直连 (/m) & 公网桥接</h2>
        <div className="flex items-center gap-2 text-[11.5px]">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-[#f4f4f5] px-2 py-0.5 font-medium text-[#52525b]">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                (state.mobile?.pairedDevices?.length || 0) > 0 ? 'bg-emerald-500' : 'bg-[#a1a1aa]'
              }`}
            />
            手机 /m {(state.mobile?.pairedDevices?.length || 0) > 0 ? `已绑 ${state.mobile?.pairedDevices?.length} 台` : '待扫码'}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-md bg-[#f4f4f5] px-2 py-0.5 font-medium text-[#52525b]">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                tunnelStatus.state === 'running' || state.controlApi.preferredTunnelMode === 'custom'
                  ? 'bg-emerald-500'
                  : tunnelStatus.state === 'starting'
                    ? 'animate-pulse bg-amber-400'
                    : 'bg-[#a1a1aa]'
              }`}
            />
            {state.controlApi.preferredTunnelMode === 'custom'
              ? '自定义公网已配置'
              : tunnelStatus.mode === 'ssh' && tunnelStatus.state === 'running'
                ? '自有服务器 SSH 在线'
                : tunnelStatus.state === 'running'
                  ? '内置公网在线'
                  : '公网未开启'}
          </span>
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto grid max-w-[1120px] grid-cols-12 gap-5">
          {/* Left Column: Mobile Direct (/m) + Control API & Public Access */}
          <div className="col-span-12 space-y-5 lg:col-span-5">
            <MobilePairCard state={state} compact />

            <section className="rounded-2xl border border-[#eaecef] bg-white p-5">
              <h3 className="mb-3.5 text-[13.5px] font-semibold text-[#111827]">
                公网接入方式与本地控制 API（内置隧道 / 自有服务器 SSH / 自建反代）
              </h3>
              <PublicAccessPanel
                state={state}
                tunnelStatus={tunnelStatus}
                onTunnelStatusChange={setTunnelStatus}
                tunnelUrl={tunnelUrl}
                onTunnelUrlChange={setTunnelUrl}
                showTokenRow
              />
            </section>
          </div>

          {/* Right Column: MUSE_BRIEF.md */}
          <section className="col-span-12 flex flex-col rounded-2xl border border-[#eaecef] bg-white p-5 lg:col-span-7">
            <div className="mb-3.5 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-[13.5px] font-semibold text-[#111827]">
                  Muse 监督接入协议（MUSE_BRIEF.md）
                </h3>
                <p className="mt-0.5 text-[11.5px] text-[#71717a]">
                  复制发给 Muse 总管，即可让 Muse 读取项目组、按需建组并监督所有已启用 CLI。
                </p>
              </div>
              <button
                onClick={() => void copy('brief', briefText)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#18181b] px-3.5 py-2 text-[12px] font-medium text-white transition-colors hover:bg-[#27272a]"
              >
                {copied === 'brief' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied === 'brief' ? '已复制' : '复制全文'}
              </button>
            </div>

            <pre className="min-h-[420px] flex-1 overflow-auto whitespace-pre-wrap rounded-xl border border-[#f1f1f3] bg-[#fafafa] p-4 font-mono text-[11.5px] leading-relaxed text-[#27272a]">
              {briefText || '正在生成协议...'}
            </pre>
          </section>
        </div>
      </div>
    </div>
  );
};
