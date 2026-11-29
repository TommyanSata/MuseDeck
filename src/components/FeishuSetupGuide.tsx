import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  ExternalLink,
  HelpCircle,
  Loader2,
  MessageSquarePlus,
  Radio,
  Wand2
} from 'lucide-react';
import { FeishuLiveGuideState } from '../types';

export const FEISHU_PERMISSION_JSON = JSON.stringify(
  {
    scopes: {
      tenant: [
        'im:message',
        'im:message:send_as_bot',
        'im:message.p2p_msg:readonly',
        'im:message.group_at_msg:readonly',
        'im:message.reactions:write_only',
        'im:chat:readonly',
        'im:resource'
      ],
      user: []
    }
  },
  null,
  2
);

const SCOPE_DETAILS = [
  { key: 'im:message', desc: '获取与发送单聊、群组消息（基础总权限）' },
  { key: 'im:message:send_as_bot', desc: '以机器人身份向你推送汇报与验收消息' },
  { key: 'im:message.p2p_msg:readonly', desc: '读取你私聊发给机器人的指令' },
  { key: 'im:message.group_at_msg:readonly', desc: '读取群聊中 @机器人的指令' },
  { key: 'im:message.reactions:write_only', desc: '收到指令后 0.2 秒贴 👀「已收到」表情确认' },
  { key: 'im:chat:readonly', desc: '读取会话基础信息' },
  { key: 'im:resource', desc: '双向收发图片、报错截图与本地文档附件' }
];

interface FeishuSetupGuideProps {
  feishuConnected?: boolean;
  feishuVerified?: boolean;
  appId?: string;
  appSecret?: string;
  onAppIdChange?: (val: string) => void;
  onAppSecretChange?: (val: string) => void;
  onPasteCredential?: () => Promise<void> | void;
  onConnectFeishu?: () => Promise<void> | void;
  connectingFeishu?: boolean;
  feishuStatusMessage?: string;
  lastPingMessage?: string;
  onResetFeishuVerification?: () => Promise<void> | void;
  botName?: string;
  onBotNameChange?: (name: string) => void;
  liveGuide?: FeishuLiveGuideState | null;
  onNavigateFeishuUrl?: (url: string) => void;
  onHelperMessage?: (msg: string) => void;
  compact?: boolean;
}

export const FeishuSetupGuide: React.FC<FeishuSetupGuideProps> = ({
  feishuConnected = false,
  feishuVerified = false,
  appId = '',
  appSecret = '',
  onAppIdChange,
  onAppSecretChange,
  onPasteCredential,
  onConnectFeishu,
  connectingFeishu = false,
  feishuStatusMessage = '',
  lastPingMessage = '',
  onResetFeishuVerification,
  botName = 'MuseDeck',
  onBotNameChange,
  liveGuide = null,
  onNavigateFeishuUrl,
  onHelperMessage,
  compact = false
}) => {
  const [manualChecked, setManualChecked] = useState<Record<number, boolean>>({});
  const [disabledGuideSteps, setDisabledGuideSteps] = useState<Record<number, boolean>>({});
  const [copiedKey, setCopiedKey] = useState('');
  const [showScopeList, setShowScopeList] = useState(false);
  const [showNotFoundHelp, setShowNotFoundHelp] = useState(false);
  const [spotlightOn, setSpotlightOn] = useState(true);
  const [localTip, setLocalTip] = useState('');
  const [nameInput, setNameInput] = useState(botName || 'MuseDeck');

  useEffect(() => {
    if (botName) setNameInput(botName);
  }, [botName]);

  const trimmedAppId = (appId || liveGuide?.detectedAppId || '').trim();
  const validCliAppId = /^cli_[a-zA-Z0-9]+$/.test(trimmedAppId) ? trimmedAppId : '';
  const botAppLink = validCliAppId
    ? `https://applink.feishu.cn/client/bot/open?appId=${encodeURIComponent(validCliAppId)}`
    : '';

  useEffect(() => {
    setManualChecked({});
  }, [trimmedAppId]);

  useEffect(() => {
    if (liveGuide && typeof liveGuide.spotlightEnabled === 'boolean') {
      setSpotlightOn(liveGuide.spotlightEnabled);
    }
  }, [liveGuide?.spotlightEnabled]);

  const notifyTip = (msg: string) => {
    setLocalTip(msg);
    onHelperMessage?.(msg);
  };

  const copy = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(''), 2000);
  };

  const handleToggleSpotlight = async () => {
    const next = !spotlightOn;
    setSpotlightOn(next);
    await window.fmc.setFeishuSpotlightEnabled(next);
  };

  const handleLocateStep = async (stepNum: number) => {
    if (stepNum === 1 && onNavigateFeishuUrl && !validCliAppId) {
      onNavigateFeishuUrl('https://open.feishu.cn/app');
    }
    const res = await window.fmc.jumpFeishuGuideStep(stepNum, validCliAppId || undefined);
    if (res.message) notifyTip(res.message);
  };

  const handleQuickFill = async (kind: 'app_info' | 'permission_json' | 'version_draft') => {
    const effectiveName = (nameInput || botName || 'MuseDeck').trim() || 'MuseDeck';
    const res = await window.fmc.quickFillFeishuStep(kind, { botName: effectiveName });
    if (kind === 'permission_json') {
      setCopiedKey('json');
      setTimeout(() => setCopiedKey(''), 2200);
    }
    if (res.message) notifyTip(res.message);
  };

  const hasCompleteCreds = Boolean(validCliAppId && appSecret.trim());
  const stepAutoHint: Record<number, boolean> = {
    1: Boolean(validCliAppId),
    2: Boolean(liveGuide?.hasBotCapability),
    3: Boolean(liveGuide?.permissionsImported),
    4: Boolean(hasCompleteCreds && feishuConnected),
    5: Boolean((liveGuide?.longConnectionSaved && liveGuide?.receiveEventAdded) || (hasCompleteCreds && feishuVerified)),
    6: Boolean(liveGuide?.versionPublished || (hasCompleteCreds && feishuVerified))
  };

  // Every step advances ONLY when the user manually confirms completion (no premature auto-skip!)
  const stepDone: Record<number, boolean> = {
    1: Boolean(manualChecked[1]),
    2: Boolean(manualChecked[2]),
    3: Boolean(manualChecked[3]),
    4: Boolean(manualChecked[4]),
    5: Boolean(manualChecked[5]),
    6: Boolean(manualChecked[6])
  };

  const completedCount = [1, 2, 3, 4, 5, 6].filter((n) => stepDone[n]).length;
  const activeStep = [1, 2, 3, 4, 5, 6].find((n) => !stepDone[n]) || 0;

  // Keep left-hand FeishuSpotlightController strictly synced with user's current activeStep & per-step guide toggles!
  useEffect(() => {
    const disabledList = [1, 2, 3, 4, 5, 6].filter((n) => disabledGuideSteps[n]);
    void window.fmc.syncFeishuGuideControl({
      activeStep,
      disabledSteps: disabledList
    });
  }, [activeStep, disabledGuideSteps]);

  const toggleManual = (n: number) => {
    setManualChecked((prev) => ({ ...prev, [n]: !prev[n] }));
  };

  const toggleStepGuide = (n: number) => {
    setDisabledGuideSteps((prev) => ({ ...prev, [n]: !prev[n] }));
  };

  const renderCheckbox = (num: number) => {
    const done = stepDone[num];
    const isCurrent = activeStep === num;
    return (
      <button
        type="button"
        onClick={() => toggleManual(num)}
        className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full transition-all"
        title={done ? '已完成（点击可切换手动标记）' : '完成此步后可点此打勾确认'}
      >
        {done ? (
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
        ) : isCurrent ? (
          <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-red-600 text-[10px] font-semibold text-white shadow-2xs">
            {num}
          </span>
        ) : (
          <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-[#d4d4d8] bg-white text-[10px] font-medium text-[#71717a]">
            {num}
          </span>
        )}
      </button>
    );
  };

  const stepCardClass = (num: number) => {
    const done = stepDone[num];
    const isCurrent = activeStep === num;
    if (isCurrent) {
      return 'rounded-xl border-2 border-[#18181b] bg-white p-3.5 shadow-2xs transition-all';
    }
    if (done) {
      return 'rounded-xl border border-emerald-200/80 bg-emerald-50/25 p-3.5 transition-all';
    }
    return 'rounded-xl border border-[#eaecef] bg-white p-3.5 transition-all';
  };

  const renderStepFooter = (num: number, extraBtn?: React.ReactNode) => {
    const done = stepDone[num];
    const isCurrent = activeStep === num;
    const detectedReady = stepAutoHint[num];
    const stepGuideOn = !disabledGuideSteps[num];
    return (
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => toggleManual(num)}
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
            done
              ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200/70'
              : isCurrent
                ? 'bg-[#18181b] text-white hover:bg-[#27272a]'
                : 'border border-[#e4e4e7] bg-[#fafafa] text-[#3f3f46] hover:border-[#18181b] hover:text-[#111827]'
          }`}
        >
          <Check className="h-3 w-3" />
          {done
            ? '已确认完成（点击可取消）'
            : detectedReady
              ? '✓ 检测到已就绪 · 确认完成此步'
              : '确认完成此步 → 下一步'}
        </button>

        <button
          type="button"
          onClick={() => toggleStepGuide(num)}
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
            stepGuideOn
              ? 'border-red-200 bg-red-50/70 text-red-700 hover:bg-red-100'
              : 'border-[#e4e4e7] bg-[#fafafa] text-[#71717a] hover:bg-[#f4f4f5]'
          }`}
          title={
            stepGuideOn
              ? `点击关闭第 ${num} 步左侧指引框（默认开启）`
              : `点击重新开启第 ${num} 步左侧指引框`
          }
        >
          {stepGuideOn ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
          {stepGuideOn ? '本步指引：开' : '本步指引：关'}
        </button>

        <button
          type="button"
          onClick={() => void handleLocateStep(num)}
          className="inline-flex items-center gap-1 rounded-md border border-[#e4e4e7] bg-white px-2 py-1 text-[11px] font-medium text-[#3f3f46] transition-colors hover:bg-[#f4f4f5] hover:text-[#111827]"
          title="在左侧飞书后台跳转至本步对应页面"
        >
          <Crosshair className="h-3 w-3 text-red-600" />
          定位此步页面
        </button>
        {extraBtn}
      </div>
    );
  };

  return (
    <div className="space-y-2.5 text-[12px] text-[#3f3f46]">
      {/* Slim Header: Progress + Global Spotlight Toggle (all quick actions now live directly inside their steps!) */}
      <div className="rounded-2xl border border-[#eaecef] bg-white px-3.5 py-2.5 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h4 className="text-[13px] font-semibold text-[#111827]">
              🎯 飞书 6 步顺序配置指引
            </h4>
            <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10.5px] font-semibold text-red-700 ring-1 ring-red-200">
              {completedCount}/6
            </span>
          </div>

          <button
            type="button"
            onClick={() => void handleToggleSpotlight()}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              spotlightOn
                ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                : 'border-[#e4e4e7] bg-[#fafafa] text-[#52525b] hover:bg-[#f4f4f5]'
            }`}
          >
            {spotlightOn ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            {spotlightOn ? '实景指引：开' : '实景指引：关'}
          </button>
        </div>

        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#f1f1f3]">
          <div
            className="h-full rounded-full bg-emerald-500 transition-all duration-300 ease-out"
            style={{ width: `${Math.round((completedCount / 6) * 100)}%` }}
          />
        </div>

        {localTip && (
          <div className="mt-2 rounded-lg border border-[#eaecef] bg-[#fafafa] px-2.5 py-1 text-[11px] font-medium text-[#111827]">
            {localTip}
          </div>
        )}
      </div>

      <div className="space-y-2">
        {/* Step 1 */}
        <div className={stepCardClass(1)}>
          <div className="flex items-start gap-2.5">
            {renderCheckbox(1)}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[#111827]">
                  第 1 步：扫码登录并创建「企业自建应用」
                </span>
                <div className="flex items-center gap-1.5">
                  {validCliAppId && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-800">
                      {validCliAppId}
                    </span>
                  )}
                  {stepDone[1] && (
                    <button
                      type="button"
                      onClick={() => toggleManual(1)}
                      className="text-[11px] text-[#71717a] hover:text-[#111827]"
                    >
                      展开
                    </button>
                  )}
                </div>
              </div>
              {!stepDone[1] && (
                <>
                  <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11.5px] leading-relaxed text-[#52525b]">
                    <li>
                      用手机飞书扫码登录左侧页面，确认右上角<strong>企业组织与手机飞书一致</strong>。
                    </li>
                    <li>
                      点击左侧「<strong>创建企业自建应用</strong>」打开弹窗，点下方一键代填名称，再点「<strong>创建</strong>」。
                    </li>
                  </ol>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-[#eaecef] bg-[#fafafa] px-2.5 py-1.5">
                    <span className="text-[11px] text-[#52525b]">机器人名称：</span>
                    <input
                      value={nameInput}
                      onChange={(e) => {
                        setNameInput(e.target.value);
                        onBotNameChange?.(e.target.value);
                      }}
                      placeholder="MuseDeck"
                      className="w-28 rounded-md border border-[#e4e4e7] bg-white px-2 py-0.5 text-[11.5px] text-[#111827] outline-none focus:border-[#18181b]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleQuickFill('app_info')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        liveGuide?.openModalKind === 'create_app'
                          ? 'bg-[#18181b] text-white ring-2 ring-amber-400'
                          : 'bg-[#18181b] text-white hover:bg-[#27272a]'
                      }`}
                    >
                      <Wand2 className="h-3 w-3 text-amber-400" />
                      一键代填名称描述
                    </button>
                  </div>
                  {renderStepFooter(1)}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Step 2 */}
        <div className={stepCardClass(2)}>
          <div className="flex items-start gap-2.5">
            {renderCheckbox(2)}
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#111827]">第 2 步：开启「机器人」能力</span>
                <div className="flex items-center gap-1.5">
                  {liveGuide?.hasBotCapability && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                      已开启
                    </span>
                  )}
                  {stepDone[2] && (
                    <button
                      type="button"
                      onClick={() => toggleManual(2)}
                      className="text-[11px] text-[#71717a] hover:text-[#111827]"
                    >
                      展开
                    </button>
                  )}
                </div>
              </div>
              {!stepDone[2] && (
                <>
                  <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11.5px] leading-relaxed text-[#52525b]">
                    <li>在左侧菜单点击「<strong>添加应用能力</strong>」→ 在「<strong>机器人</strong>」卡片点「<strong>+ 添加</strong>」。</li>
                  </ol>
                  {renderStepFooter(2)}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Step 3 */}
        <div className={stepCardClass(3)}>
          <div className="flex items-start gap-2.5">
            {renderCheckbox(3)}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[#111827]">
                  第 3 步：批量导入 7 项消息与图片文件权限
                </span>
                <div className="flex items-center gap-1.5">
                  {liveGuide?.permissionsImported && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                      已导入
                    </span>
                  )}
                  {stepDone[3] && (
                    <button
                      type="button"
                      onClick={() => toggleManual(3)}
                      className="text-[11px] text-[#71717a] hover:text-[#111827]"
                    >
                      展开
                    </button>
                  )}
                </div>
              </div>
              {!stepDone[3] && (
                <>
                  <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11.5px] leading-relaxed text-[#52525b]">
                    <li>左侧点「<strong>权限管理</strong>」→「<strong>批量导入/导出权限</strong>」→ 切到「<strong>导入权限</strong>」。</li>
                    <li>点下方按钮一键填入 7 项权限 JSON（若未自动写入，清空后 <code className="rounded bg-[#f4f4f5] px-1">Ctrl+V</code>），再点「<strong>下一步</strong>」→「<strong>申请开通</strong>」。</li>
                  </ol>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleQuickFill('permission_json')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium text-white transition-colors ${
                        liveGuide?.openModalKind === 'import_json'
                          ? 'bg-[#18181b] ring-2 ring-amber-400'
                          : 'bg-[#18181b] hover:bg-[#27272a]'
                      }`}
                    >
                      {copiedKey === 'json' ? (
                        <Check className="h-3 w-3 text-emerald-400" />
                      ) : (
                        <Wand2 className="h-3 w-3 text-amber-400" />
                      )}
                      {copiedKey === 'json' ? '已填入/复制 JSON' : '⚡ 一键复制并填入 7 项权限 JSON'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowScopeList((v) => !v)}
                      className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#52525b] hover:text-[#111827]"
                    >
                      {showScopeList ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      权限明细
                    </button>
                  </div>
                  {showScopeList && (
                    <div className="mt-2 space-y-1 rounded-lg bg-[#fafafa] p-2 ring-1 ring-[#f1f1f3]">
                      {SCOPE_DETAILS.map((s) => (
                        <div key={s.key} className="flex flex-col text-[10.5px]">
                          <code className="font-mono font-medium text-[#111827]">{s.key}</code>
                          <span className="text-[#71717a]">{s.desc}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {renderStepFooter(3)}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Step 4: Embedded App ID + App Secret + Connect WebSocket directly in order! */}
        <div className={stepCardClass(4)}>
          <div className="flex items-start gap-2.5">
            {renderCheckbox(4)}
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#111827]">
                  第 4 步：填入 App ID / Secret 并连接飞书长连接
                </span>
                <div className="flex items-center gap-1.5">
                  {feishuConnected ? (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                      长连接在线
                    </span>
                  ) : !appSecret.trim() ? (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                      待粘贴密钥
                    </span>
                  ) : null}
                  {stepDone[4] && (
                    <button
                      type="button"
                      onClick={() => toggleManual(4)}
                      className="text-[11px] text-[#71717a] hover:text-[#111827]"
                    >
                      展开
                    </button>
                  )}
                </div>
              </div>
              {!stepDone[4] && (
                <>
                  <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11.5px] leading-relaxed text-[#52525b]">
                    <li>
                      左侧点「<strong>凭证与基础信息</strong>」：App ID 会自动识别，请点左侧 <strong>App Secret 复制图标</strong>（此处会自动捕获，或点下方「粘贴密钥」）。
                    </li>
                    <li>
                      点击下方「<strong>连接飞书长连接</strong>」直到状态变绿在线（<strong>第 5 步保存前必点！</strong>）。
                    </li>
                  </ol>

                  {onAppIdChange && onAppSecretChange && onConnectFeishu && (
                    <div className="mt-2 space-y-2 rounded-xl border border-[#e4e4e7] bg-[#fafafa] p-2.5">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div>
                          <label className="mb-0.5 block text-[11px] font-medium text-[#52525b]">
                            App ID（自动填入）
                          </label>
                          <input
                            value={appId}
                            onChange={(e) => onAppIdChange(e.target.value)}
                            placeholder="cli_a1b2c3..."
                            className="w-full rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1 font-mono text-[11.5px] text-[#111827] outline-none focus:border-[#18181b]"
                          />
                        </div>
                        <div>
                          <div className="mb-0.5 flex items-center justify-between">
                            <label className="text-[11px] font-medium text-[#52525b]">App Secret</label>
                            {onPasteCredential && (
                              <button
                                type="button"
                                onClick={() => void onPasteCredential()}
                                className="inline-flex items-center gap-0.5 rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-[#111827] ring-1 ring-[#e4e4e7] hover:bg-[#f4f4f5]"
                              >
                                <ClipboardPaste className="h-2.5 w-2.5" />
                                粘贴密钥
                              </button>
                            )}
                          </div>
                          <input
                            type="password"
                            value={appSecret}
                            onChange={(e) => onAppSecretChange(e.target.value)}
                            placeholder="复制或粘贴密钥"
                            className={`w-full rounded-lg border bg-white px-2.5 py-1 text-[11.5px] text-[#111827] outline-none focus:border-[#18181b] ${
                              validCliAppId && !appSecret.trim()
                                ? 'border-amber-400 ring-1 ring-amber-300'
                                : 'border-[#e4e4e7]'
                            }`}
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void onConnectFeishu()}
                          disabled={!appId.trim() || !appSecret.trim() || connectingFeishu}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#18181b] px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#27272a] disabled:opacity-40"
                        >
                          {connectingFeishu ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Radio className="h-3.5 w-3.5" />
                          )}
                          {feishuConnected ? '重新连接飞书长连接（已在线）' : '连接飞书长连接'}
                        </button>
                      </div>

                      {(feishuConnected || feishuStatusMessage) && (
                        <div
                          className={`rounded-lg px-2.5 py-1.5 text-[11px] ${
                            feishuConnected
                              ? 'bg-emerald-50 font-medium text-emerald-800'
                              : 'bg-white text-[#52525b]'
                          }`}
                        >
                          {feishuConnected
                            ? `✅ 当前机器人（${validCliAppId}）本地长连接已在线！可确认完成并进入第 5 步。`
                            : feishuStatusMessage}
                        </div>
                      )}
                    </div>
                  )}

                  {renderStepFooter(4)}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Step 5 */}
        <div className={stepCardClass(5)}>
          <div className="flex items-start gap-2.5">
            {renderCheckbox(5)}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-[#111827]">
                  第 5 步：两步开启长连接 + 添加「接收消息」事件
                </span>
                <div className="flex items-center gap-1.5">
                  {liveGuide?.longConnectionSaved && liveGuide?.receiveEventAdded && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                      已配好
                    </span>
                  )}
                  {stepDone[5] && (
                    <button
                      type="button"
                      onClick={() => toggleManual(5)}
                      className="text-[11px] text-[#71717a] hover:text-[#111827]"
                    >
                      展开
                    </button>
                  )}
                </div>
              </div>

              {!stepDone[5] && (
                <>
                  <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10.5px]">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium ${
                        liveGuide?.longConnectionSaved
                          ? 'bg-emerald-100 text-emerald-800'
                          : liveGuide?.subscriptionEditExpanded
                            ? 'bg-blue-50 text-blue-800 ring-1 ring-blue-200'
                            : 'bg-[#f4f4f5] text-[#52525b]'
                      }`}
                    >
                      {liveGuide?.longConnectionSaved
                        ? '✅ 1. 长连接订阅：已保存'
                        : liveGuide?.subscriptionEditExpanded
                          ? '👉 1. 请点蓝色「保存」'
                          : '⏳ 1. 长连接订阅：待开启（点✏️→保存）'}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium ${
                        liveGuide?.receiveEventAdded
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-[#f4f4f5] text-[#52525b]'
                      }`}
                    >
                      {liveGuide?.receiveEventAdded
                        ? '✅ 2. 接收消息事件：已添加'
                        : '⏳ 2. 接收消息事件：待添加'}
                    </span>
                  </div>

                  <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11.5px] leading-relaxed text-[#52525b]">
                    <li>左侧点「<strong>事件与回调</strong>」→ 点「订阅方式」旁<strong>铅笔 ✏️</strong> → 选「使用长连接接收事件」→ 点「<strong>保存</strong>」。</li>
                    <li>
                      点「<strong>+ 添加事件</strong>」，搜索勾选 <code className="rounded bg-[#f4f4f5] px-1">im.message.receive_v1</code>（接收消息 v2.0）→「<strong>确认添加</strong>」。
                    </li>
                  </ol>
                  <div className="mt-1.5">
                    <button
                      type="button"
                      onClick={() => void copy('event', 'im.message.receive_v1')}
                      className="inline-flex items-center gap-1 rounded-md border border-[#e4e4e7] bg-[#fafafa] px-2 py-0.5 text-[11px] font-medium text-[#3f3f46] hover:bg-[#f1f1f3]"
                    >
                      {copiedKey === 'event' ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedKey === 'event' ? '已复制事件名' : '复制 im.message.receive_v1'}
                    </button>
                  </div>
                  {renderStepFooter(5)}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Step 6 */}
        <div className={stepCardClass(6)}>
          <div className="flex items-start gap-2.5">
            {renderCheckbox(6)}
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#111827]">
                  第 6 步：发布线上版本 → 发「你好」完成验收
                </span>
                <div className="flex items-center gap-1.5">
                  {(feishuVerified || liveGuide?.versionPublished) && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                      {feishuVerified ? '双向已验通' : '已发布'}
                    </span>
                  )}
                  {stepDone[6] && (
                    <button
                      type="button"
                      onClick={() => toggleManual(6)}
                      className="text-[11px] text-[#71717a] hover:text-[#111827]"
                    >
                      展开
                    </button>
                  )}
                </div>
              </div>
              {!stepDone[6] && (
                <>
                  <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-[11.5px] leading-relaxed text-[#52525b]">
                    <li>左侧点「<strong>版本管理与发布</strong>」→「<strong>创建版本</strong>」→ 点下方一键代填 1.0.0 版本信息。</li>
                    <li>先点底部「<strong>保存</strong>」，再点右上角「<strong>申请线上发布 / 确认发布</strong>」至绿色「<strong>已发布</strong>」。</li>
                    <li>点下方黑色按钮打开机器人聊天窗，发一句「<strong>你好</strong>」收到回执即完成！</li>
                  </ol>

                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleQuickFill('version_draft')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium text-white ${
                        liveGuide?.openModalKind === 'create_version'
                          ? 'bg-[#18181b] ring-2 ring-amber-400'
                          : 'bg-[#18181b] hover:bg-[#27272a]'
                      }`}
                    >
                      <Wand2 className="h-3 w-3 text-amber-400" />
                      ⚡ 一键代填 1.0.0 版本信息
                    </button>
                    {botAppLink && (
                      <button
                        type="button"
                        onClick={() => void window.fmc.openExternal(botAppLink)}
                        className="inline-flex items-center gap-1 rounded-md border border-[#18181b] bg-white px-2.5 py-1 text-[11px] font-medium text-[#111827] hover:bg-[#f4f4f5]"
                      >
                        <MessageSquarePlus className="h-3 w-3" />
                        打开机器人聊天窗发「你好」
                      </button>
                    )}
                  </div>

                  {feishuVerified && (
                    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-900">
                      <span>🎉 已双向验通！收到消息：「{lastPingMessage || '你好'}」</span>
                      {onResetFeishuVerification && (
                        <button
                          type="button"
                          onClick={() => void onResetFeishuVerification()}
                          className="rounded border border-emerald-300 bg-white px-1.5 py-0.5 text-[10.5px] text-emerald-800 hover:bg-emerald-100"
                        >
                          重测
                        </button>
                      )}
                    </div>
                  )}

                  <div className="mt-2 text-[11px] text-[#71717a]">
                    <button
                      type="button"
                      onClick={() => setShowNotFoundHelp((v) => !v)}
                      className="inline-flex items-center gap-1 font-medium text-amber-800 hover:underline"
                    >
                      <HelpCircle className="h-3 w-3" />
                      搜不到机器人？点此排查
                    </button>
                    {showNotFoundHelp && (
                      <ul className="mt-1 list-disc space-y-0.5 rounded-lg bg-amber-50/70 p-2 pl-5 text-[10.5px] text-amber-950">
                        <li>确认手机飞书左上角企业组织与开放平台右上角一致；</li>
                        <li>确认不仅点了「保存」，还点了「申请线上发布」且状态为绿色「已发布」；</li>
                        <li>直接点上方「打开机器人聊天窗」可免搜索直达私聊。</li>
                      </ul>
                    )}
                  </div>

                  {renderStepFooter(6)}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
