import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  session,
  shell,
  Tray,
  WebContentsView
} from 'electron';
import {
  checkAppUpdate,
  downloadAndInstallUpdate,
  resolveWhatsNewForVersion
} from './appUpdater';
import { BenchmarkManager, buildMuseBenchmarkFetchPrompt } from './benchmarkManager';
import {
  detectMuseChromeExtension,
  launchMuseExtensionHost,
  LocalBrowserController,
  runFeishuLocalAutoPilot
} from './browserAutoPilot';
import { CliRunner, DispatchRequest, RunningTaskInfo } from './cliRunner';
import {
  checkCliUpdates,
  DetectedCli,
  runCliPackageCommand,
  scanCliModels,
  scanLocalClis,
  testCliEndpoint
} from './cliScanner';
import { buildMuseBrief, ControlServer, isWithinQuietHours } from './controlServer';
import { FeishuBridge, FeishuIncomingContext } from './feishuBridge';
import { FeishuSpotlightController } from './feishuSpotlightGuide';
import { QuotaManager } from './quotaManager';
import {
  buildMuseRoleRecommendationPrompt,
  buildSingleCliMuseRolePrompt,
  computeSingleCliModelRecommendation,
  computeSmartRoleRecommendations
} from './roleRecommender';
import { readLocalCliSessionMessages, scanLocalCliSessions } from './sessionScanner';
import { MdDocManager, PublishedMdDoc, PublishedSpace, SpaceManager } from './spaceManager';
import {
  AppSettings,
  CliId,
  CliPresetCliSnapshot,
  CliPresetGroup,
  CliUserConfig,
  FmcStore,
  UserProfileConfig,
  WorkflowConfig
} from './store';
import { TunnelManager } from './tunnelManager';
import { WorkflowManager } from './workflowManager';

// Disable Chromium window occlusion & background throttling so hidden Muse SPA hydrates and loads chat history immediately on startup
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let store: FmcStore;
let runner: CliRunner;
let feishu: FeishuBridge;
let controlServer: ControlServer;
let tunnel: TunnelManager;
let workflow: WorkflowManager;
let benchmarks: BenchmarkManager;
let quotas: QuotaManager;
let spaces: SpaceManager;
let mdDocs: MdDocManager;
let localBrowser: LocalBrowserController;
let feishuSpotlight: FeishuSpotlightController | null = null;
let feishuPopupWin: BrowserWindow | null = null;
let cachedClis: DetectedCli[] | null = null;

const embeddedViews: Record<'feishu' | 'muse', WebContentsView | null> = {
  feishu: null,
  muse: null
};
interface MuseRichAction {
  id: string;
  label: string;
  thumb?: string;
  kind: 'option' | 'approve' | 'danger' | 'action';
}

interface MuseRichMessage {
  role: 'user' | 'muse';
  text: string;
  time?: string;
  images?: Array<{ src: string; alt?: string }>;
  videos?: Array<{ src: string; poster?: string }>;
  audios?: Array<{ src: string }>;
  links?: Array<{ href: string; label: string }>;
  actions?: MuseRichAction[];
  hasInteractiveCard?: boolean;
  spaceCard?: { id: string; title: string };
  mdCard?: { id: string; title: string };
}

let activeEmbedded: 'feishu' | 'muse' | null = null;
let museHistoryCache: MuseRichMessage[] = [];
const localMirroredMessages: Array<MuseRichMessage & { _at?: number }> = [];
let museInitialHydrated = false;
let museHistorySaveTimer: NodeJS.Timeout | null = null;
let lastSavedMuseHistorySig = '';

function getMuseHistoryFilePath(): string {
  return path.join(app.getPath('userData'), 'muse-chat-history.json');
}

function sanitizeMessagesForDisk(list: MuseRichMessage[]): MuseRichMessage[] {
  return list.slice(-120).map((m) => ({
    role: m.role,
    text: m.text || '',
    time: m.time,
    images: m.images?.filter((im) => im.src && (!im.src.startsWith('data:') || im.src.length < 220_000)),
    links: m.links,
    hasInteractiveCard: m.hasInteractiveCard,
    spaceCard: m.spaceCard
  }));
}

function loadPersistedMuseHistory(): void {
  try {
    const file = getMuseHistoryFilePath();
    if (!fs.existsSync(file)) return;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(parsed)) {
      museHistoryCache = parsed
        .filter((m) => m && (m.role === 'user' || m.role === 'muse') && (typeof m.text === 'string' || m.images?.length))
        .slice(-120);
      lastSavedMuseHistorySig = JSON.stringify(museHistoryCache);
      // Restore proactive baseline from the last persisted Muse message so autonomous thoughts
      // generated while MuseDeck was closed/asleep are IMMEDIATELY detected and pushed to Feishu!
      const lastPersistedMuse = [...museHistoryCache]
        .reverse()
        .find((m) => m.role === 'muse' && (m.text || '').trim().length > 4)?.text;
      if (lastPersistedMuse) {
        lastObservedMuseReply = lastPersistedMuse.trim();
        proactiveBaselineReady = true;
      }
    }
  } catch {
    // ignore corrupted history file
  }
}

function scheduleSaveMuseHistory(list: MuseRichMessage[], immediate = false): void {
  const sanitized = sanitizeMessagesForDisk(list);
  if (sanitized.length === 0) return;
  const serialized = JSON.stringify(sanitized);
  if (serialized === lastSavedMuseHistorySig) return;

  const writeNow = () => {
    try {
      const file = getMuseHistoryFilePath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, serialized, 'utf8');
      lastSavedMuseHistorySig = serialized;
    } catch {
      // ignore disk write errors
    }
  };

  if (immediate) {
    if (museHistorySaveTimer) {
      clearTimeout(museHistorySaveTimer);
      museHistorySaveTimer = null;
    }
    writeNow();
    return;
  }

  if (museHistorySaveTimer) clearTimeout(museHistorySaveTimer);
  museHistorySaveTimer = setTimeout(() => {
    museHistorySaveTimer = null;
    writeNow();
  }, 700);
}

function recordMirroredNativeMessage(role: 'user' | 'muse', rawText: string): void {
  const text = (rawText || '').trim();
  if (!text) return;
  const nowMs = Date.now();
  const last = localMirroredMessages[localMirroredMessages.length - 1];
  if (last && last.role === role && last.text === text && nowMs - (last._at || 0) < 4000) return;
  const nowTime = new Date().toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit'
  });
  localMirroredMessages.push({ role, text, time: nowTime, _at: nowMs });
  if (localMirroredMessages.length > 20) {
    localMirroredMessages.splice(0, localMirroredMessages.length - 20);
  }
  const cleanMirrored = localMirroredMessages.map(({ _at, ...rest }) => rest);
  const merged = [...museHistoryCache, ...cleanMirrored];
  scheduleSaveMuseHistory(merged);
  if (controlServer?.mobileHub && controlServer.mobileHub.getOnlineClientCount() > 0) {
    controlServer.mobileHub.pushEvent('chat', {
      messages: sanitizeMessagesForMobile(merged.slice(-80))
    });
  }
}
let pendingMuseActions: MuseRichAction[] = [];
let lastPushedActionsSig = '';
let pendingFeishuTurn: {
  startedAt: number;
  sawBusy: boolean;
  baselineMuseText: string;
} | null = null;
let lastDirectFeishuPushAt = 0;

function syncUserApprovalFromChatOrButton(rawText: string): void {
  const t = (rawText || '').trim();
  if (!t || !workflow) return;
  const st = workflow.getStatus();
  if (st.phase === 'awaiting_project_approval') {
    if (
      /^(?:[Aa1]|选\s*[Aa1]|方案\s*[Aa1]|批准|同意|通过|开始|可以|好的?|没问题|行|ok|okay|yes|go|lgtm|approve|确认|放这里|新建|用当前)[！!。.~～\s]*$/i.test(t)
    ) {
      workflow.markApprovedSilently('project', () => broadcast('state:changed', store.getState()));
    } else if (/^(?:[Bb2]|选\s*[Bb2]|方案\s*[Bb2]|默认总控台|放入默认总控台)[！!。.~～\s]*$/i.test(t)) {
      void workflow.approveProject(() => broadcast('state:changed', store.getState()), true);
    }
  } else if (st.phase === 'awaiting_plan_approval') {
    if (/^(?:[Bb2]|选\s*[Bb2]|方案\s*[Bb2]|预设推荐|自定义分组)/i.test(t)) {
      void workflow.approvePlan('B', () => broadcast('state:changed', store.getState()));
    } else if (/^(?:[Cc3]|选\s*[Cc3]|方案\s*[Cc3]|当前预设|保持当前)/i.test(t)) {
      void workflow.approvePlan('C', () => broadcast('state:changed', store.getState()));
    } else if (
      /^(?:[Aa1]|选\s*[Aa1]|方案\s*[Aa1]|批准|同意|通过|开始|开工|启动|可以|好的?|没问题|行|ok|okay|yes|go|lgtm|approve|确认)$|(?:Muse\s*推荐|推荐配置|默认配置|推荐方案|默认方案|第一套|第二套)/i.test(
        t
      )
    ) {
      workflow.markApprovedSilently('plan', () => broadcast('state:changed', store.getState()));
    }
  } else if (st.phase === 'awaiting_user') {
    if (/^(?:[Aa1]|选\s*[Aa1]|满意|通过|结项|完成)[！!。.~～\s]*$/i.test(t)) {
      workflow.approveByUser();
    }
  }
}
let museLivePoller: NodeJS.Timeout | null = null;
let lastLiveMuseState = { isBusy: false, statusText: '', hasPendingPermission: false };
let lastPushedMobileLiveSig = '';
let mobileStatePushTimer: NodeJS.Timeout | null = null;

interface MuseActivityStepInternal {
  id: string;
  kind:
    | 'receive'
    | 'muse_think'
    | 'api_read'
    | 'proposal'
    | 'dispatch'
    | 'cli_wait'
    | 'cli_done'
    | 'review'
    | 'artifact'
    | 'reply';
  label: string;
  detail?: string;
  status: 'running' | 'done' | 'warn';
  startedAt: string;
  endedAt?: string;
}

interface MuseActivityTraceInternal {
  runId: string;
  active: boolean;
  headline: string;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  steps: MuseActivityStepInternal[];
}

let currentMuseActivity: MuseActivityTraceInternal | null = null;

function emitMuseActivity(): void {
  if (!currentMuseActivity) return;
  broadcast('muse:activity', {
    ...currentMuseActivity,
    steps: currentMuseActivity.steps.map((s) => ({ ...s }))
  });
}

function startMuseActivityRun(userPrompt: string): void {
  const now = new Date().toISOString();
  const shortDetail = (userPrompt || '').replace(/\s+/g, ' ').trim().slice(0, 72);
  currentMuseActivity = {
    runId: `act-${Date.now().toString(36)}`,
    active: true,
    headline: 'Muse 正在接收并理解你的任务...',
    startedAt: now,
    updatedAt: now,
    steps: [
      {
        id: 'receive',
        kind: 'receive',
        label: 'Muse 正在接收并理解你的任务...',
        detail: shortDetail || undefined,
        status: 'running',
        startedAt: now
      }
    ]
  };
  emitMuseActivity();
}

function pushMuseActivityStep(input: {
  key?: string;
  kind: MuseActivityStepInternal['kind'];
  label: string;
  detail?: string;
  status?: 'running' | 'done' | 'warn';
}): void {
  const now = new Date().toISOString();
  const status = input.status || 'done';
  if (!currentMuseActivity || !currentMuseActivity.active) {
    currentMuseActivity = {
      runId: `act-${Date.now().toString(36)}`,
      active: true,
      headline: input.label,
      startedAt: now,
      updatedAt: now,
      steps: []
    };
  }

  for (const s of currentMuseActivity.steps) {
    if (s.status !== 'running') continue;
    if (input.kind !== 'receive' && s.kind === 'receive') {
      s.status = 'done';
      s.endedAt = now;
    } else if (
      (input.kind === 'proposal' || input.kind === 'dispatch' || input.kind === 'reply') &&
      (s.kind === 'muse_think' || s.kind === 'review')
    ) {
      s.status = 'done';
      s.endedAt = now;
    } else if (input.kind === 'dispatch' && s.kind === 'proposal') {
      s.status = 'done';
      s.endedAt = now;
    }
  }

  const stepId = input.key || `${input.kind}-${Date.now().toString(36)}`;
  const existing = currentMuseActivity.steps.find((s) => s.id === stepId);
  if (existing) {
    existing.label = input.label;
    if (input.detail !== undefined) existing.detail = input.detail;
    existing.status = status;
    if (status !== 'running' && !existing.endedAt) existing.endedAt = now;
  } else {
    currentMuseActivity.steps.push({
      id: stepId,
      kind: input.kind,
      label: input.label,
      detail: input.detail,
      status,
      startedAt: now,
      endedAt: status === 'running' ? undefined : now
    });
    if (currentMuseActivity.steps.length > 24) {
      currentMuseActivity.steps = currentMuseActivity.steps.slice(-24);
    }
  }

  currentMuseActivity.headline = input.label;
  currentMuseActivity.updatedAt = now;
  emitMuseActivity();
}

function finishMuseActivityRun(headline?: string): void {
  if (!currentMuseActivity || !currentMuseActivity.active) return;
  const hasActiveCli = currentMuseActivity.steps.some(
    (s) => s.kind === 'cli_wait' && s.status === 'running'
  );
  const wfPhase = workflow?.getStatus().phase;
  if (
    hasActiveCli ||
    wfPhase === 'awaiting_project_approval' ||
    wfPhase === 'awaiting_plan_approval'
  ) {
    return;
  }
  const now = new Date().toISOString();
  for (const s of currentMuseActivity.steps) {
    if (s.status === 'running') {
      s.status = 'done';
      s.endedAt = now;
    }
  }
  currentMuseActivity.active = false;
  currentMuseActivity.endedAt = now;
  currentMuseActivity.updatedAt = now;
  currentMuseActivity.headline = headline || '思考与调度已完成';
  emitMuseActivity();
}
let readMuseMessagesBridge:
  | (() => Promise<{ messages: MuseRichMessage[]; hasPendingPermission: boolean }>)
  | null = null;
let sendMuseChatBridge: ((text: string) => Promise<{ ok: boolean; message: string }>) | null = null;
let captureMuseSpaceBridge:
  | ((sendToFeishu: boolean) => Promise<{ ok: boolean; space?: unknown; publicUrl?: string; message: string }>)
  | null = null;
let mutateOpenQuestionBridge:
  | ((payload: Record<string, unknown>) => Promise<import('./store').FmcState>)
  | null = null;

function sanitizeMediaUrlForMobile(rawUrl: string): string {
  const s = (rawUrl || '').trim();
  if (!s) return s;
  const m = s.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/api\/v1\/muse-media\?(.*)$/i);
  if (!m) return s;
  try {
    const sp = new URLSearchParams(m[1]);
    const target = sp.get('url');
    return target ? `/api/v1/muse-media?url=${encodeURIComponent(target)}` : s;
  } catch {
    return s;
  }
}

function dedupeChatMessages(list: MuseRichMessage[]): MuseRichMessage[] {
  const out: MuseRichMessage[] = [];
  const seen = new Set<string>();
  for (const m of list) {
    const key = `${m.role}::${(m.text || '').replace(/\s+/g, '').slice(0, 64)}`;
    if (key.length > 6 && seen.has(key)) continue;
    if (key.length > 6) seen.add(key);
    out.push(m);
  }
  return out;
}

function sanitizeMessagesForMobile(messages: MuseRichMessage[]): MuseRichMessage[] {
  return dedupeChatMessages(messages).map((msg) => ({
    ...msg,
    images: msg.images?.map((im) => ({ ...im, src: sanitizeMediaUrlForMobile(im.src) })),
    videos: msg.videos?.map((v) => ({
      ...v,
      src: sanitizeMediaUrlForMobile(v.src),
      poster: v.poster ? sanitizeMediaUrlForMobile(v.poster) : undefined
    })),
    audios: msg.audios?.map((a) => ({ ...a, src: sanitizeMediaUrlForMobile(a.src) }))
  }));
}

function pushSanitizedMobileStateSoon(): void {
  if (!controlServer?.mobileHub || controlServer.mobileHub.getOnlineClientCount() === 0) return;
  if (mobileStatePushTimer) return;
  mobileStatePushTimer = setTimeout(() => {
    mobileStatePushTimer = null;
    if (!controlServer?.mobileHub || controlServer.mobileHub.getOnlineClientCount() === 0) return;
    const st = store.getState();
    const recentCliMessages = (st.messages || [])
      .filter((m) => m.source === 'cli' || m.role === 'directive' || m.status === 'running')
      .slice(-30)
      .reverse();
    controlServer.mobileHub.pushEvent('state', {
      permissionLevel: st.permissionLevel,
      openQuestions: st.openQuestions || [],
      projects: (st.projects || []).map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        repoPath: p.repoPath,
        updatedAt: p.updatedAt
      })),
      recentCliMessages,
      feishuConnected: feishu?.getStatus().state === 'connected'
    });
  }, 350);
}

function broadcast(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
  const hub = controlServer?.mobileHub;
  if (!hub || hub.getOnlineClientCount() === 0) return;

  if (channel === 'muse:liveState' && payload && typeof payload === 'object') {
    const p = payload as { isBusy?: boolean; statusText?: string; hasPendingPermission?: boolean };
    const compact = {
      isBusy: Boolean(p.isBusy),
      statusText: p.statusText || '',
      hasPendingPermission: Boolean(p.hasPendingPermission)
    };
    const sig = JSON.stringify(compact);
    if (sig !== lastPushedMobileLiveSig) {
      lastPushedMobileLiveSig = sig;
      hub.pushEvent('liveState', compact);
    }
  } else if (channel === 'workflow:status') {
    hub.pushEvent('workflow', payload);
  } else if (channel === 'spaces:updated') {
    const list = spaces
      ? spaces.listSpaces().map((sp) => ({
          id: sp.id,
          key: sp.key,
          title: sp.title,
          summary: sp.summary || '',
          projectId: sp.projectId || '',
          createdAt: sp.createdAt,
          relativeUrl: `/s/${encodeURIComponent(sp.id)}?k=${encodeURIComponent(sp.key)}`,
          previewUrl: sp.previewPngPath
            ? `/s/${encodeURIComponent(sp.id)}/preview.png?k=${encodeURIComponent(sp.key)}`
            : ''
        }))
      : [];
    hub.pushEvent('spaces', list);
  } else if (channel === 'mddocs:updated') {
    hub.pushEvent('mddocs', payload);
  } else if (channel === 'muse:proactiveThought') {
    hub.pushEvent('proactive', payload);
  } else if (channel === 'muse:activity') {
    hub.pushEvent('activity', payload);
  } else if (channel === 'state:changed') {
    pushSanitizedMobileStateSoon();
  }
}

function attachOffscreenMuse(view: WebContentsView): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.contentView.addChildView(view);
  } catch {
    // already attached
  }
  // Keep 1px overlap at the extreme bottom-right corner with a full 1024x768 desktop viewport:
  // completely invisible to the user, yet Chromium treats visibilityState === 'visible' so Muse SPA
  // immediately connects WebSocket, loads chat history, and renders its composer on app startup!
  const [cw, ch] = mainWindow.getContentSize();
  view.setBounds({
    x: Math.max(0, cw - 1),
    y: Math.max(0, ch - 1),
    width: 1024,
    height: 768
  });
}

let museDownloadHooked = false;
let autoSendNextDownloadedSpace = false;

function enrichSpaceItem(sp: PublishedSpace) {
  const st = store.getState();
  const port = st.controlApi.port || 18787;
  const tunnelUrl = tunnel?.getStatus().url || st.controlApi.tunnelUrl || '';
  return {
    ...sp,
    localUrl: spaces.buildLocalUrl(sp, port),
    publicUrl: spaces.buildPublicUrl(sp, tunnelUrl),
    previewUrl: sp.previewPngPath
      ? `http://127.0.0.1:${port}/s/${encodeURIComponent(sp.id)}/preview.png?k=${encodeURIComponent(sp.key)}`
      : ''
  };
}

function enrichSpacesList() {
  if (!spaces) return [];
  return spaces.listSpaces().map((sp) => enrichSpaceItem(sp));
}

async function deliverSpaceToFeishu(
  sp: PublishedSpace,
  mode: 'link' | 'pdf'
): Promise<{ ok: boolean; message: string }> {
  const chatId = store.getState().feishu.lastChatId || '';
  if (!chatId || feishu?.getStatus().state !== 'connected') {
    return { ok: false, message: '飞书尚未连接或未验收对话，请先在「飞书 & Muse 桥接」完成连接' };
  }
  const item = enrichSpaceItem(sp);
  if (mode === 'pdf') {
    const pdfPath = await spaces.exportPdf(sp.id);
    if (!pdfPath || !fs.existsSync(pdfPath)) {
      return { ok: false, message: 'PDF 渲染导出失败，请重试' };
    }
    await feishu.sendText(
      chatId,
      `📄 【Muse 空间离线存档 · 静态 PDF】《${sp.title}》\n（说明：PDF 适合离线阅读、打印与点击 DOI 链接；如需操作原网页中的切换/筛选互动按钮，请点在线交互链接）`
    );
    const sent = await feishu.sendFile(chatId, pdfPath);
    if (sent) {
      lastDirectFeishuPushAt = Date.now();
      return { ok: true, message: '已将静态 PDF 存档推送到飞书' };
    }
    return { ok: false, message: '飞书文件发送失败，请检查机器人文件上传权限' };
  }

  if (!item.publicUrl) {
    return { ok: false, message: '当前未开启公网隧道，无法生成手机在线交互链接（可先开启 Tailscale/自建公网，或改发静态 PDF）' };
  }
  const lines = [
    `✨ 【Muse 交互空间】《${sp.title}》`,
    sp.summary || '',
    `\n🌐 手机点开直接交互浏览（完整保留切换 / 筛选 / 按钮功能）：\n${item.publicUrl}`,
    '（保持电脑 MuseDeck 在线即可随时打开互动）'
  ].filter(Boolean);
  const ok = await feishu.sendText(chatId, lines.join('\n'));
  if (sp.previewPngPath && fs.existsSync(sp.previewPngPath)) {
    await feishu.sendImage(chatId, sp.previewPngPath);
  }
  if (ok) {
    lastDirectFeishuPushAt = Date.now();
    return { ok: true, message: '已将在线交互链接与预览图推送到飞书！' };
  }
  return { ok: false, message: '飞书消息推送失败' };
}

async function deliverMdDocToFeishu(
  doc: PublishedMdDoc,
  mode: 'file' | 'text' = 'file'
): Promise<{ ok: boolean; message: string }> {
  const chatId = store.getState().feishu.lastChatId || '';
  if (!chatId || feishu?.getStatus().state !== 'connected') {
    return { ok: false, message: '飞书尚未连接或未验收对话，请先在「飞书 & Muse 桥接」完成连接' };
  }
  if (mode === 'text') {
    const read = mdDocs?.readDocContent(doc.id);
    const bodyText = (read?.content || doc.excerpt || '').slice(0, 2800);
    const ok = await feishu.sendText(chatId, `📝 【Markdown 文档】《${doc.title}》\n\n${bodyText}`);
    if (ok) {
      lastDirectFeishuPushAt = Date.now();
      return { ok: true, message: '已将文档正文摘要推送到飞书' };
    }
    return { ok: false, message: '飞书消息推送失败' };
  }
  await feishu.sendText(
    chatId,
    `📝 【Markdown 文档】《${doc.title}》\n${doc.summary || doc.excerpt}\n（完整 .md 文件见下方附件）`
  );
  const sent = fs.existsSync(doc.mdPath) ? await feishu.sendFile(chatId, doc.mdPath) : false;
  if (sent) {
    lastDirectFeishuPushAt = Date.now();
    return { ok: true, message: '已将 .md 原文件推送到飞书！' };
  }
  return { ok: false, message: '飞书文件发送失败，请检查机器人文件上传权限' };
}

function ensureEmbeddedView(target: 'feishu' | 'muse', initialUrl?: string): WebContentsView {
  let view = embeddedViews[target];
  if (!view) {
    const partition = target === 'muse' ? 'persist:fmc-muse' : 'persist:fmc-feishu';
    const ses = session.fromPartition(partition);
    if (target === 'muse' && !museDownloadHooked) {
      museDownloadHooked = true;
      ses.on('will-download', (_ev, item) => {
        const fname = item.getFilename() || '';
        const isHtml = /\.html?$/i.test(fname);
        const isMd = /\.(?:md|markdown)$/i.test(fname);
        if (!isHtml && !isMd) return;
        const subFolder = isHtml ? 'spaces' : 'md-docs';
        const dlDir = path.join(app.getPath('userData'), subFolder, '_downloads');
        fs.mkdirSync(dlDir, { recursive: true });
        const savePath = path.join(dlDir, `${Date.now()}-${fname.replace(/[\\/:*?"<>|]+/g, '_')}`);
        item.setSavePath(savePath);
        item.once('done', (_e, state) => {
          if (state !== 'completed' || !fs.existsSync(savePath)) return;
          if (isHtml && spaces) {
            const shouldPushFeishu = autoSendNextDownloadedSpace;
            autoSendNextDownloadedSpace = false;
            void (async () => {
              try {
                const published = await spaces.publishFromFile(savePath);
                broadcast('spaces:updated', enrichSpacesList());
                if (shouldPushFeishu) {
                  await deliverSpaceToFeishu(published, 'link');
                }
              } catch {
                // ignore
              }
            })();
          } else if (isMd && mdDocs) {
            try {
              mdDocs.publishFromFile(savePath, { source: 'muse_download' });
              broadcast('mddocs:updated', mdDocs.listDocs());
            } catch {
              // ignore
            }
          }
        });
      });
    }
    view = new WebContentsView({
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    });
    view.webContents.setBackgroundThrottling(false);
    // Grant microphone/media permissions for Meta Muse native voice input!
    if (target === 'muse') {
      const museSes = view.webContents.session;
      museSes.setPermissionRequestHandler((_wc, permission, callback) => {
        const p = String(permission);
        if (
          p === 'media' ||
          p === 'audioCapture' ||
          p === 'clipboard-read' ||
          p === 'clipboard-sanitized-write'
        ) {
          callback(true);
          return;
        }
        callback(false);
      });
      museSes.setPermissionCheckHandler((_wc, permission) => {
        const p = String(permission);
        if (p === 'media' || p === 'audioCapture') return true;
        return false;
      });
    }
    // Use standard Chrome User-Agent so Feishu & Meta Muse web portals work smoothly
    const chromeUa = view.webContents.getUserAgent().replace(/Electron\/[\d.]+ /, '');
    view.webContents.setUserAgent(chromeUa);

    // Keep app console routes inside the same view; block doc/external popups from hijacking or spawning windows
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (target === 'feishu') {
        if (
          /^https:\/\/open\.feishu\.cn\/app(\/|$|\?)/i.test(url) ||
          /^https:\/\/(accounts|passport)\.feishu\.cn\//i.test(url)
        ) {
          void view?.webContents.loadURL(url);
        }
        return { action: 'deny' };
      }
      void view?.webContents.loadURL(url);
      return { action: 'deny' };
    });

    const defaultUrl =
      initialUrl ||
      (target === 'muse'
        ? store.getState().muse.webUrl || 'https://muse.ai'
        : 'https://open.feishu.cn/app');
    void view.webContents.loadURL(defaultUrl);
    embeddedViews[target] = view;

    // Attach Muse off-screen immediately so Chromium hydrates its React DOM without needing Web View first
    if (target === 'muse' && activeEmbedded !== 'muse') {
      attachOffscreenMuse(view);
    }
  } else if (initialUrl && view.webContents.getURL() !== initialUrl) {
    void view.webContents.loadURL(initialUrl);
  }
  return view;
}

function syncDetectedFeishuAppId(detectedAppId: string): void {
  const prev = store.getState().feishu;
  if (prev.appId === detectedAppId) return;
  feishu.disconnect();
  const next = store.update((s) => {
    s.feishu.appId = detectedAppId;
    s.feishu.appSecret = '';
    s.feishu.verified = false;
    s.feishu.verifiedAppId = undefined;
    s.feishu.verifiedAt = undefined;
    s.feishu.lastChatId = undefined;
    s.feishu.lastSenderOpenId = undefined;
    s.feishu.lastPingMessage = undefined;
  });
  broadcast('state:changed', next);
}

function hideAllEmbeddedViews(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  feishuSpotlight?.detach();
  const feishuView = embeddedViews.feishu;
  if (feishuView) {
    try {
      mainWindow.contentView.removeChildView(feishuView);
    } catch {
      // not attached
    }
  }
  // Keep Muse attached off-screen (non-throttled) so sync/send/live-status work immediately without opening Web View
  const museView = embeddedViews.muse;
  if (museView) {
    attachOffscreenMuse(museView);
  }
  activeEmbedded = null;
}

function getCustomIconPaths(): { pngPath: string; icoPath: string } {
  const dir = path.join(app.getPath('userData'), 'fmc-data');
  fs.mkdirSync(dir, { recursive: true });
  return {
    pngPath: path.join(dir, 'custom-muse-icon.png'),
    icoPath: path.join(dir, 'custom-muse-icon.ico')
  };
}

function resolveDefaultAppIconPath(): string {
  const candidates = [
    path.join(process.resourcesPath, 'build', 'icon.ico'),
    path.join(process.resourcesPath, 'build', 'icon.png'),
    path.join(app.getAppPath(), 'build', 'icon.ico'),
    path.join(app.getAppPath(), 'build', 'icon.png')
  ];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

function resolveAppIconPath(): string {
  try {
    const { icoPath, pngPath } = getCustomIconPaths();
    if (fs.existsSync(icoPath)) return icoPath;
    if (fs.existsSync(pngPath)) return pngPath;
  } catch {
    // ignore before app ready
  }
  return resolveDefaultAppIconPath();
}

function wrapPngAsIco(pngBuf: Buffer): Buffer {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt8(0, 6); // 256px
  header.writeUInt8(0, 7); // 256px
  header.writeUInt8(0, 8);
  header.writeUInt8(0, 9);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(pngBuf.length, 14);
  header.writeUInt32LE(22, 18);
  return Buffer.concat([header, pngBuf]);
}

function clipImageFileToSquirclePng(srcPath: string, pngOutPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const ps = `
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($env:FMC_ICON_SRC)
$size = 256
$bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.Clear([System.Drawing.Color]::Transparent)
$r = 56
$p = New-Object System.Drawing.Drawing2D.GraphicsPath
$p.AddArc(0, 0, $r, $r, 180, 90)
$p.AddArc($size - $r, 0, $r, $r, 270, 90)
$p.AddArc($size - $r, $size - $r, $r, $r, 0, 90)
$p.AddArc(0, $size - $r, $r, $r, 90, 90)
$p.CloseFigure()
$g.SetClip($p)
$g.FillRectangle([System.Drawing.Brushes]::WhiteSmoke, 0, 0, $size, $size)
$minSide = [int]([Math]::Min($img.Width, $img.Height) / 1.06)
$sx = [int](($img.Width - $minSide) / 2)
$sy = [int](($img.Height - $minSide) / 2)
$srcRect = New-Object System.Drawing.Rectangle($sx, $sy, $minSide, $minSide)
$dstRect = New-Object System.Drawing.Rectangle(0, 0, $size, $size)
$g.DrawImage($img, $dstRect, $srcRect, [System.Drawing.GraphicsUnit]::Pixel)
$g.Dispose()
$img.Dispose()
$bmp.Save($env:FMC_ICON_DST, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      {
        windowsHide: true,
        timeout: 15000,
        env: { ...process.env, FMC_ICON_SRC: srcPath, FMC_ICON_DST: pngOutPath }
      },
      (err) => resolve(!err && fs.existsSync(pngOutPath))
    );
  });
}

function updateWindowsShortcutsIcon(icoPath: string): Promise<number> {
  if (process.platform !== 'win32') return Promise.resolve(0);
  return new Promise((resolve) => {
    const ps = `
$ico = $env:FMC_ICO_PATH
$ws = New-Object -ComObject WScript.Shell
$dirs = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('CommonDesktopDirectory'),
  (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs')
)
$names = @('MuseDeck.lnk', 'Feishu Muse Commander.lnk')
$updated = 0
foreach ($d in $dirs) {
  if (-not $d -or -not (Test-Path $d)) { continue }
  foreach ($n in $names) {
    $lnk = Join-Path $d $n
    if (Test-Path $lnk) {
      try {
        $sc = $ws.CreateShortcut($lnk)
        $sc.IconLocation = "$ico,0"
        $sc.Save()
        $updated++
      } catch {}
    }
  }
}
try {
  Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class ShNotify { [DllImport("shell32.dll")] public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2); }'
  [ShNotify]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
} catch {}
Write-Output $updated
`;
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      {
        windowsHide: true,
        timeout: 15000,
        env: { ...process.env, FMC_ICO_PATH: icoPath }
      },
      (_err, stdout) => {
        const count = Number.parseInt(String(stdout || '').trim(), 10);
        resolve(Number.isFinite(count) ? count : 0);
      }
    );
  });
}

function applyLiveAppIcon(iconPath: string): void {
  if (!iconPath || !fs.existsSync(iconPath)) return;
  const img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setIcon(img);
  }
  if (tray && !tray.isDestroyed()) {
    tray.setImage(img.resize({ width: 16, height: 16 }));
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function ensureTray(): void {
  if (tray && !tray.isDestroyed()) return;
  const iconPath = resolveAppIconPath();
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(icon);
  tray.setToolTip('MuseDeck');
  const menu = Menu.buildFromTemplate([
    {
      label: '打开主窗口',
      click: () => showMainWindow()
    },
    { type: 'separator' },
    {
      label: '完全退出',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
}

function createMainWindow(): void {
  const iconPath = resolveAppIconPath();
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 1080,
    minHeight: 700,
    show: true,
    title: 'MuseDeck',
    icon: iconPath || undefined,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  const devUrl = process.env.FMC_DEV_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    const behavior = store?.getState().settings?.closeBehavior || 'ask';
    if (behavior === 'quit') {
      isQuitting = true;
      return;
    }
    e.preventDefault();
    hideAllEmbeddedViews();
    if (behavior === 'tray') {
      ensureTray();
      mainWindow?.hide();
    } else {
      broadcast('window:closeRequested', {});
    }
  });

  mainWindow.on('resize', () => {
    if (activeEmbedded !== 'muse' && embeddedViews.muse) {
      attachOffscreenMuse(embeddedViews.muse);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function sendTextToMuseChat(
  msgText: string,
  imagePaths?: string[],
  isRetryAfterReload = false
): Promise<{ ok: boolean; message: string }> {
  const view = ensureEmbeddedView('muse');

  // Wait for page load to settle if still navigating (max 5s, exits immediately once ready)
  const loadDeadline = Date.now() + 5000;
  while (view.webContents.isLoading() && Date.now() < loadDeadline) {
    await new Promise((r) => setTimeout(r, 150));
  }

  // Wake up offscreen WebContentsView & click any visible Reconnect button before sending
  try {
    await view.webContents.executeJavaScript(
      `(() => {
        const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
        for (const b of btns) {
          const t = (b.innerText || '').trim();
          if (/^(重新连接|重连|Reconnect|Retry)$/i.test(t) && b instanceof HTMLElement) {
            b.click();
          }
        }
      })()`,
      true
    );
  } catch {
    // ignore
  }

  try {
    // Optional: natively paste user-sent Feishu screenshots into Muse's composer before text!
    if (imagePaths && imagePaths.length > 0) {
      const focusedInput = (await view.webContents.executeJavaScript(
        `(() => {
          const inp =
            document.querySelector('textarea') ||
            document.querySelector('[contenteditable="true"][role="textbox"]') ||
            document.querySelector('[contenteditable="true"]');
          if (inp && inp instanceof HTMLElement) {
            inp.focus({ preventScroll: true });
            return true;
          }
          return false;
        })()`,
        true
      )) as boolean;

      if (focusedInput) {
        const prevText = clipboard.readText();
        const prevImg = clipboard.readImage();
        try {
          for (const imgPath of imagePaths.slice(0, 4)) {
            if (!fs.existsSync(imgPath)) continue;
            const nImg = nativeImage.createFromPath(imgPath);
            if (nImg.isEmpty()) continue;
            clipboard.writeImage(nImg);
            view.webContents.focus();
            view.webContents.paste();
            await new Promise((r) => setTimeout(r, 600));
          }
        } finally {
          if (!prevImg.isEmpty()) {
            clipboard.writeImage(prevImg);
          } else {
            clipboard.writeText(prevText);
          }
        }
      }
    }

    const js = `
      (async () => {
        const text = ${JSON.stringify(msgText)};
        const findInput = () =>
          document.querySelector('textarea') ||
          document.querySelector('[contenteditable="true"][role="textbox"]') ||
          document.querySelector('[contenteditable="true"]');

        let input = findInput();
        for (let i = 0; !input && i < 20; i++) {
          await new Promise(r => setTimeout(r, 150));
          input = findInput();
        }
        if (!input) return { ok: false, reason: 'no_input' };

        input.focus();
        if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set
            || Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
          if (setter) setter.call(input, text);
          else input.value = text;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(input);
          sel?.removeAllRanges();
          sel?.addRange(range);
          const inserted = document.execCommand('insertText', false, text);
          if (!inserted) {
            input.textContent = text;
          }
          input.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
        }

        await new Promise(r => setTimeout(r, 150));

        // Prefer clicking the visible enabled Send button near the composer
        const form = input.closest('form') || input.parentElement?.parentElement || document;
        const sendBtn =
          form.querySelector('button[type="submit"]:not([disabled])') ||
          document.querySelector('button[aria-label*="发送"]:not([disabled])') ||
          document.querySelector('button[aria-label*="Send" i]:not([disabled])');

        if (sendBtn && sendBtn instanceof HTMLElement) {
          sendBtn.click();
          await new Promise(r => setTimeout(r, 380));
        }

        // Fallback: if input still has text, dispatch Enter key sequence
        const remaining = (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT')
          ? (input.value || '').trim()
          : (input.textContent || '').trim();
        if (remaining.length > 0) {
          input.focus();
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
          input.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
          input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        }
        return { ok: true };
      })();
    `;
    const res = (await view.webContents.executeJavaScript(js, true)) as {
      ok?: boolean;
      reason?: string;
    };
    if (res?.ok) {
      markMuseInteraction();

      // Watchdog: detect if Meta Muse's offscreen WebSocket stalled ("仍在发送中" / "发送失败")
      // and automatically click Retry or reload & resend once so messages never silently hang!
      if (!isRetryAfterReload) {
        const snippet = msgText.replace(/\s+/g, ' ').trim().slice(0, 36);
        setTimeout(() => {
          void (async () => {
            if (!embeddedViews.muse || embeddedViews.muse.webContents.isDestroyed()) return;
            try {
              const stuck = (await embeddedViews.muse.webContents.executeJavaScript(
                `(() => {
                  const body = document.body?.innerText || '';
                  const hasStuck = body.includes('仍在发送中') || body.includes('发送失败') || body.includes('Still sending');
                  if (!hasStuck) return { stuck: false };
                  const retryBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) =>
                    /^(重试|重新发送|Retry|Resend)$/i.test((b.innerText || '').trim())
                  );
                  if (retryBtn && retryBtn instanceof HTMLElement) {
                    retryBtn.click();
                    return { stuck: true, clickedRetry: true };
                  }
                  return { stuck: true, clickedRetry: false };
                })()`,
                true
              )) as { stuck?: boolean; clickedRetry?: boolean };

              if (!stuck?.stuck) return;

              await new Promise((r) => setTimeout(r, 6000));
              if (!embeddedViews.muse || embeddedViews.muse.webContents.isDestroyed()) return;
              const stillStuck = (await embeddedViews.muse.webContents.executeJavaScript(
                `(() => {
                  const body = document.body?.innerText || '';
                  return body.includes('仍在发送中') || body.includes('发送失败') || body.includes('Still sending');
                })()`,
                true
              )) as boolean;

              if (stillStuck) {
                console.log(`[MuseWatchdog] Message stalled ("仍在发送中") for "${snippet}...", reloading Muse WebView and resending once.`);
                embeddedViews.muse.webContents.reload();
                await new Promise((r) => setTimeout(r, 3200));
                await sendTextToMuseChat(msgText, imagePaths, true);
              }
            } catch {
              // ignore watchdog errors
            }
          })();
        }, 7000);
      }

      return { ok: true, message: '已自动发送给 Muse' };
    }
    return {
      ok: false,
      message: '未检测到 Muse 聊天输入框（请先点右上角「网页视图」确认已登录）'
    };
  } catch (err) {
    return {
      ok: false,
      message: `自动发送失败：${err instanceof Error ? err.message : String(err)}`
    };
  }
}

let lastPushedTunnelUrl = '';
let briefSyncTimer: NodeJS.Timeout | null = null;
let lastMuseInteractionAt = 0;
let proactiveBaselineReady = false;
let lastObservedMuseReply = '';

function markMuseInteraction(): void {
  lastMuseInteractionAt = Date.now();
}

function deliverProactiveMuseThought(
  rawText: string,
  actions?: Array<{ id: string; label: string }>,
  images?: string[]
): void {
  const cleaned = rawText.trim();
  if (!cleaned || cleaned.length < 4) return;
  // Skip automatic protocol revision acks
  if (/^Rev\s*#\d+/i.test(cleaned)) return;

  const st = store.getState();
  if (st.muse.lastProactiveText && cleaned === st.muse.lastProactiveText) {
    return;
  }

  // Always mirror proactive Muse thoughts into desktop native chat too!
  recordMirroredNativeMessage('muse', cleaned);

  const nowIso = new Date().toISOString();
  const nextState = store.update((s) => {
    s.muse.unreadProactiveCount = (s.muse.unreadProactiveCount || 0) + 1;
    s.muse.lastProactiveText = cleaned.slice(0, 800);
    s.muse.lastProactiveAt = nowIso;
  });
  broadcast('state:changed', nextState);
  broadcast('muse:proactiveThought', {
    text: cleaned,
    at: nowIso,
    quietHours: isWithinQuietHours(nextState.workflow)
  });

  const wf = nextState.workflow;
  if (wf?.autonomousThinkingEnabled === false || wf?.proactivePushEnabled === false) {
    return;
  }
  // Respect Night Do-Not-Disturb window (default 23:00-08:00): keep quiet desktop badge only
  if (isWithinQuietHours(wf)) {
    return;
  }

  // 1. Native Windows Desktop Notification (useful when minimized to tray or coding in IDE)
  try {
    if (Notification.isSupported()) {
      const notif = new Notification({
        title: '💡 Muse 主动思考追问',
        body: cleaned.replace(/\s+/g, ' ').slice(0, 140)
      });
      notif.on('click', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      });
      notif.show();
    }
  } catch {
    // ignore notification errors
  }

  // 2. Push to Feishu so user can reply to Muse's proactive question right from their phone!
  const chatId = nextState.feishu.lastChatId || '';
  if (chatId && feishu?.getStatus().state === 'connected') {
    lastDirectFeishuPushAt = Date.now();
    const sendProactiveImages = async () => {
      if (!images || images.length === 0) return;
      for (const img of images.slice(0, 4)) {
        await feishu.sendImage(chatId, img);
      }
    };
    if (actions && actions.length >= 1) {
      pendingMuseActions = actions.slice(0, 8).map((a) => ({
        id: a.id,
        label: a.label,
        kind: 'option'
      }));
      const opts = pendingMuseActions
        .map((a, i) => `${String.fromCharCode(65 + i)}. ${a.label}`)
        .join('\n');
      const letterHint = pendingMuseActions
        .map((_, i) => String.fromCharCode(65 + i))
        .join(' / ');
      void (async () => {
        await feishu.sendText(
          chatId,
          `💡 【Muse 主动思考追问】\n${cleaned.slice(0, 1300)}\n\n${opts}\n👉 请直接回复字母 ${letterHint} 选择（也可直接回复补充说明）！`
        );
        await sendProactiveImages();
      })();
    } else {
      void (async () => {
        await feishu.sendText(
          chatId,
          `💡 【Muse 主动思考追问】\n${cleaned.slice(0, 1400)}\n\n👉 直接在此回复文字或图片即可回传给电脑端 Muse 继续探讨！`
        );
        await sendProactiveImages();
      })();
    }
  }
}

async function getFastClis(st: ReturnType<FmcStore['getState']>): Promise<DetectedCli[]> {
  if (cachedClis) {
    return cachedClis.map((c) => ({
      ...c,
      config: st.cliConfigs[c.id] ? { ...c.config, ...st.cliConfigs[c.id] } : c.config
    }));
  }
  cachedClis = await scanLocalClis(st);
  return cachedClis;
}

async function syncLatestBriefToMuse(force = false): Promise<{ ok: boolean; message: string }> {
  const st = store.getState();
  if (!force && st.controlApi.autoSyncToMuse === false) {
    return { ok: false, message: '已关闭自动同步' };
  }
  const baseUrl = st.controlApi.tunnelUrl.trim() || `http://127.0.0.1:${st.controlApi.port}`;
  const endpointSig = `${baseUrl}|${st.controlApi.token}`;

  // ZERO CHAT POLLUTION RULE:
  // Once initial onboarding handshake succeeded and neither tunnelUrl nor token changed,
  // NEVER inject Rev #N brief updates into the user's chat! All config/weight/CLI/question changes
  // are already delivered silently in real time via HTTP _livePolicy on every /api/v1/* call!
  if (!force && st.muse.autoBriefSynced && st.muse.lastSyncedEndpointSig === endpointSig) {
    return { ok: true, message: '最新策略已通过 HTTP 通道静默生效（无需向聊天框发送协议）' };
  }

  const clis = await getFastClis(st);
  const brief = buildMuseBrief(st, clis, benchmarks?.getCache().digest);
  const hash = crypto.createHash('sha256').update(brief).digest('hex').slice(0, 16);

  if (!force && st.muse.lastBriefHash === hash) {
    return { ok: true, message: '协议无变化，无需重复发送' };
  }

  const nextRev = (st.muse.briefRevision || 0) + 1;
  const payload = `【MuseDeck 调度协议握手 · Rev #${nextRev}（请静默记住接口凭证，简短回复一句已就绪即可）】
${brief}`;

  const res = await sendTextToMuseChat(payload);
  if (res.ok) {
    const updated = store.update((s) => {
      s.muse.lastBriefHash = hash;
      s.muse.lastSyncedEndpointSig = endpointSig;
      s.muse.briefRevision = nextRev;
      s.muse.autoBriefSynced = true;
    });
    broadcast('state:changed', updated);
    return { ok: true, message: `已同步最新协议 (Rev #${nextRev})` };
  }
  return res;
}

function scheduleBriefAutoSync(delayMs = 2500): void {
  const st = store?.getState();
  if (!st || !st.onboardingCompleted || st.controlApi.autoSyncToMuse === false) return;
  if (briefSyncTimer) clearTimeout(briefSyncTimer);
  briefSyncTimer = setTimeout(() => {
    briefSyncTimer = null;
    void syncLatestBriefToMuse(false);
  }, delayMs);
}

let lastLiveAvatarRaw = '';

async function pollMuseLiveState(): Promise<void> {
  const view = embeddedViews.muse;
  if (!view || view.webContents.isDestroyed() || view.webContents.isLoading()) return;
  try {
    const js = `
      (async () => {
        const bodyText = document.body?.innerText || '';
        const hasPendingPermission =
          bodyText.includes('总是允许此站点') || bodyText.includes('允许Muse访问');

        let statusText = '';
        let isBusy = false;

        const stopBtn =
          document.querySelector('button[aria-label*="停止"]') ||
          document.querySelector('button[aria-label*="Stop" i]');
        if (stopBtn) isBusy = true;

        const statusCandidates = Array.from(document.querySelectorAll('div, span, p')).filter((el) => {
          if (el.children.length > 2) return false;
          const r = el.getBoundingClientRect();
          if (r.top < 0 || r.top > 180 || r.width < 20 || r.height < 10 || r.height > 44) return false;
          const t = (el.innerText || '').trim();
          if (!t || t.length > 48) return false;
          return /(思考|正在|执行|分析|读取|运行|搜索|需要批准|等待|处理|生成|Thinking|Working|Running|Searching|Pending|Generating)/i.test(t);
        });
        if (statusCandidates.length > 0) {
          statusText = (statusCandidates[0].innerText || '').trim();
          isBusy = true;
        } else if (hasPendingPermission) {
          statusText = '等待批准访问';
          isBusy = true;
        } else if (isBusy) {
          statusText = '工作中...';
        }

        window.__fmcBlobCache = window.__fmcBlobCache || {};
        const resolveMediaSrc = async (src) => {
          if (!src) return '';
          if (src.startsWith('blob:')) {
            if (window.__fmcBlobCache[src]) return window.__fmcBlobCache[src];
            try {
              const resp = await fetch(src);
              const blob = await resp.blob();
              if (blob.size > 4 * 1024 * 1024) return '';
              const dataUrl = await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
                reader.onerror = () => resolve('');
                reader.readAsDataURL(blob);
              });
              if (dataUrl) window.__fmcBlobCache[src] = dataUrl;
              return dataUrl;
            } catch {
              return '';
            }
          }
          return src;
        };

        let avatarUrl = '';
        let avatarKind = '';
        const topVideos = Array.from(document.querySelectorAll('video')).filter((v) => {
          const r = v.getBoundingClientRect();
          return r.top >= 0 && r.top < 200 && r.width >= 28 && r.width <= 260;
        });
        if (topVideos.length > 0) {
          const rawSrc = topVideos[0].currentSrc || topVideos[0].src || '';
          const resolved = await resolveMediaSrc(rawSrc);
          if (resolved && (/^https?:\\/\\//i.test(resolved) || resolved.startsWith('data:'))) {
            avatarUrl = resolved;
            avatarKind = 'video';
          }
        }
        if (!avatarUrl) {
          const topImgs = Array.from(document.querySelectorAll('img')).filter((img) => {
            const r = img.getBoundingClientRect();
            const src = img.currentSrc || img.src || '';
            return (
              r.top >= 0 &&
              r.top < 200 &&
              r.width >= 28 &&
              r.width <= 220 &&
              (/^https?:\\/\\//i.test(src) || src.startsWith('blob:') || src.startsWith('data:image/'))
            );
          });
          // Prefer the centered Muse avatar (closest to horizontal center of viewport)
          if (topImgs.length > 0) {
            const midX = window.innerWidth / 2;
            topImgs.sort((a, b) => {
              const ar = a.getBoundingClientRect();
              const br = b.getBoundingClientRect();
              return Math.abs(ar.left + ar.width / 2 - midX) - Math.abs(br.left + br.width / 2 - midX);
            });
            const rawSrc = topImgs[0].currentSrc || topImgs[0].src || '';
            const resolved = await resolveMediaSrc(rawSrc);
            if (resolved) {
              avatarUrl = resolved;
              avatarKind = 'image';
            }
          }
        }

        // Also extract latest Muse reply (all consecutive Muse bubbles after last user bubble), images & option buttons
        // Works even on Meta StyleX hashed-class DOMs without <main> or class*="message"!
        let latestMuseReply = '';
        const bgActions = [];
        const bgImages = [];

        const chatScrollersBg = Array.from(document.querySelectorAll('main, [role="main"], [role="log"], div'))
          .filter((el) => {
            if (el.clientHeight < 180 || el.clientWidth < 300 || el.scrollHeight <= el.clientHeight + 20) return false;
            const cs = window.getComputedStyle(el);
            const ov = cs.overflowY || '';
            return ov === 'auto' || ov === 'scroll' || ov === 'overlay';
          })
          .sort((a, b) => b.clientWidth * b.scrollHeight - a.clientWidth * a.scrollHeight);
        const bgRoot = chatScrollersBg[0] || document.body;

        // When Muse view is hidden in background, keep it anchored to bottom & click "查看更多" so proactive thoughts mount!
        if (${activeEmbedded !== 'muse'}) {
          const jumpBtnBg = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
            const t = (b.innerText || '').trim();
            const r = b.getBoundingClientRect();
            return r.top > window.innerHeight * 0.45 && /^(查看更多|滚动到底部|新消息|有新消息|Scroll to bottom|New messages)/i.test(t);
          });
          if (jumpBtnBg && jumpBtnBg instanceof HTMLElement) {
            jumpBtnBg.click();
          }
          for (const sc of chatScrollersBg.slice(0, 2)) {
            const cs = window.getComputedStyle(sc);
            if (cs.flexDirection === 'column-reverse') sc.scrollTop = 0;
            else sc.scrollTop = sc.scrollHeight;
          }
        }

        const bgRootRect = bgRoot.getBoundingClientRect();
        const bgColLeft = bgRootRect.width > 300 ? bgRootRect.left : 80;
        const bgColRight = bgRootRect.width > 300 ? bgRootRect.right : window.innerWidth;

        const isVisibleBgColor = (bg) =>
          Boolean(bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)' && !bg.endsWith(', 0)'));

        const rawBgNodes = Array.from(
          bgRoot.querySelectorAll('[class*="message"], [class*="bubble"], [role="article"], [role="row"], div')
        );
        const bgCandidates = [];
        for (const el of rawBgNodes) {
          if (el.closest('header, nav, aside, form, button, [role="dialog"]')) continue;
          if (el.querySelector('textarea, [contenteditable="true"]')) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 24 || r.height < 16 || r.width > bgRootRect.width * 0.9) continue;
          if (r.left < 60) continue;
          if (el.children.length > 36) continue;
          const cs = window.getComputedStyle(el);
          const rad = parseFloat(cs.borderTopLeftRadius || '0') || 0;
          const hasBubbleStyle = rad >= 8 && isVisibleBgColor(cs.backgroundColor || '');
          const isSemantic = el.matches('[class*="message"], [class*="bubble"], [role="article"]');
          if (!hasBubbleStyle && !isSemantic) continue;
          const txt = (el.innerText || '').trim();
          if (txt.length < 1 || txt.length > 8000) continue;
          if (/^(聊天|邀请|消息|查看更多|显示更多|加载更多|滚动到底部|Muse)$/.test(txt)) continue;
          const distLeft = r.left - bgColLeft;
          const distRight = bgColRight - r.right;
          const isUserBubble =
            distRight + 28 < distLeft ||
            /^【来自手机飞书的|^【(?:MuseDeck|FMC)\\s*调度协议/.test(txt);
          bgCandidates.push({ el, top: r.top, text: txt, isUser: isUserBubble });
        }

        // Deduplicate nested containers keeping outermost bubble per text
        const bgBubbles = bgCandidates
          .filter((item, idx) =>
            !bgCandidates.some(
              (other, j) =>
                j !== idx &&
                other.el.contains(item.el) &&
                other.text.includes(item.text)
            )
          )
          .sort((a, b) => a.top - b.top);

        if (bgBubbles.length > 0) {
          // Collect all consecutive trailing Muse bubbles after the last User bubble
          let lastUserIdx = -1;
          for (let i = bgBubbles.length - 1; i >= 0; i--) {
            if (bgBubbles[i].isUser) {
              lastUserIdx = i;
              break;
            }
          }
          const trailingMuse = bgBubbles
            .slice(lastUserIdx + 1)
            .filter((b) => !b.isUser)
            .slice(-6);
          if (trailingMuse.length > 0) {
            latestMuseReply = trailingMuse.map((b) => b.text).join('\\n\\n');
            window.__fmcActCounter = window.__fmcActCounter || 1;
            for (const bItem of trailingMuse) {
              const lastEl = bItem.el;
              for (const b of Array.from(lastEl.querySelectorAll('button, [role="button"]'))) {
                const lbl = (b.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 48);
                if (
                  !lbl ||
                  /^(复制|复制回复|复制代码|点赞|点踩|好回复|差回复|回复|更多|分享|查看更多|Copy|Like|Dislike)$/i.test(lbl)
                )
                  continue;
                let aid = b.getAttribute('data-fmc-action-id');
                if (!aid) {
                  aid = 'fmc-act-' + (window.__fmcActCounter++);
                  b.setAttribute('data-fmc-action-id', aid);
                }
                if (!bgActions.some((x) => x.label === lbl)) {
                  bgActions.push({ id: aid, label: lbl });
                }
              }
              for (const im of Array.from(lastEl.querySelectorAll('img'))) {
                const ir = im.getBoundingClientRect();
                if (ir.width < 48 || ir.height < 48) continue;
                const rawImSrc = im.currentSrc || im.src || '';
                const resolvedIm = await resolveMediaSrc(rawImSrc);
                if (resolvedIm && (/^https?:\\/\\//i.test(resolvedIm) || resolvedIm.startsWith('data:image/'))) {
                  if (!bgImages.includes(resolvedIm)) bgImages.push(resolvedIm);
                }
              }
            }
          }
        }

        return { isBusy, statusText, hasPendingPermission, avatarUrl, avatarKind, latestMuseReply, bgActions, bgImages };
      })();
    `;
    const res = (await view.webContents.executeJavaScript(js, true)) as {
      isBusy?: boolean;
      statusText?: string;
      hasPendingPermission?: boolean;
      avatarUrl?: string;
      avatarKind?: 'image' | 'video';
      latestMuseReply?: string;
      bgActions?: Array<{ id: string; label: string }>;
      bgImages?: string[];
    };

    const st = store.getState();
    const port = st.controlApi.port || 18787;
    const token = encodeURIComponent(st.controlApi.token || '');
    const rawAvatar = res?.avatarUrl || '';
    const proxiedAvatar =
      rawAvatar && /^https?:\/\//i.test(rawAvatar) && !rawAvatar.startsWith(`http://127.0.0.1:${port}/api/v1/muse-media`)
        ? `http://127.0.0.1:${port}/api/v1/muse-media?token=${token}&url=${encodeURIComponent(rawAvatar)}`
        : rawAvatar;

    // Immediately persist & broadcast whenever Muse's top avatar changes (e.g. outfit change or live animation)
    if (proxiedAvatar && rawAvatar !== lastLiveAvatarRaw) {
      lastLiveAvatarRaw = rawAvatar;
      const nextState = store.update((s) => {
        s.muse.avatarUrl = proxiedAvatar;
        s.muse.avatarKind = res?.avatarKind || 'image';
      });
      broadcast('state:changed', nextState);
    }

    const prevBusy = lastLiveMuseState.isBusy;
    lastLiveMuseState = {
      isBusy: Boolean(res?.isBusy),
      statusText: res?.statusText || '',
      hasPendingPermission: Boolean(res?.hasPendingPermission)
    };
    broadcast('muse:liveState', {
      isBusy: lastLiveMuseState.isBusy,
      statusText: lastLiveMuseState.statusText,
      hasPendingPermission: lastLiveMuseState.hasPendingPermission,
      avatarUrl: proxiedAvatar || undefined,
      avatarKind: res?.avatarKind || undefined
    });

    // Drive live Thinking / Activity Timeline from Meta Muse cloud status
    const latestReplyNow = (res?.latestMuseReply || '').trim();
    if (lastLiveMuseState.isBusy) {
      const cleanSt = (lastLiveMuseState.statusText || '').trim();
      pushMuseActivityStep({
        key: 'muse_think',
        kind: 'muse_think',
        label: cleanSt ? `Muse 云端工作中：${cleanSt}` : 'Muse 正在深度思考与整理回复...',
        status: 'running'
      });
    } else if (
      currentMuseActivity?.active &&
      (prevBusy ||
        (latestReplyNow && latestReplyNow !== lastObservedMuseReply) ||
        Date.now() - new Date(currentMuseActivity.startedAt).getTime() > 90000)
    ) {
      finishMuseActivityRun('Muse 已回复');
    }

    // When /m mobile clients are connected and Muse finishes a turn or produces a new reply,
    // immediately push the latest rich message list over SSE!
    const mobileOnline = (controlServer?.mobileHub?.getOnlineClientCount() || 0) > 0;
    if (
      mobileOnline &&
      readMuseMessagesBridge &&
      ((prevBusy && !lastLiveMuseState.isBusy) ||
        (latestReplyNow &&
          latestReplyNow !== lastObservedMuseReply &&
          !lastLiveMuseState.isBusy))
    ) {
      void readMuseMessagesBridge().then((fresh) => {
        controlServer?.mobileHub.pushEvent('chat', {
          messages: sanitizeMessagesForMobile(fresh.messages.slice(-80)),
          hasPendingPermission: fresh.hasPendingPermission
        });
      });
    }

    const proxiedBgImages = (res?.bgImages || []).slice(0, 4).map((u) =>
      /^https?:\/\//i.test(u) && !u.startsWith(`http://127.0.0.1:${port}/api/v1/muse-media`)
        ? `http://127.0.0.1:${port}/api/v1/muse-media?token=${token}&url=${encodeURIComponent(u)}`
        : u
    );

    // Background Feishu auto-forward fallback:
    // If a Feishu message was sent to Muse, and Muse finished replying in chat WITHOUT calling Feishu API
    // (or popped up site-permission / config-choice buttons), push it to Feishu automatically!
    if (res?.hasPendingPermission) {
      const permSig = '__site_perm__';
      if (lastPushedActionsSig !== permSig) {
        lastPushedActionsSig = permSig;
        const chatId = store.getState().feishu.lastChatId || '';
        if (chatId && feishu?.getStatus().state === 'connected') {
          void feishu.sendText(
            chatId,
            '🔐 【Muse 站点访问权限确认】\nMuse 正在请求访问你的本地穿透接口：\nA. 总是允许此站点（推荐）\n👉 请直接回复字母 A 或「总是允许」，电脑端将自动为你点击确认！'
          );
        }
      }
    }

    if (pendingFeishuTurn) {
      if (res?.isBusy) {
        pendingFeishuTurn.sawBusy = true;
      }
      const elapsed = Date.now() - pendingFeishuTurn.startedAt;
      const latestText = (res?.latestMuseReply || '').trim();
      const hasNewReply = Boolean(latestText && latestText !== pendingFeishuTurn.baselineMuseText);
      const apiAlreadyPushed =
        Math.max(controlServer?.lastFeishuPushAt || 0, lastDirectFeishuPushAt) >=
        pendingFeishuTurn.startedAt;

      if (apiAlreadyPushed || elapsed > 240000) {
        pendingFeishuTurn = null;
      } else if (!res?.isBusy && hasNewReply && (pendingFeishuTurn.sawBusy || elapsed > 6500)) {
        const turnCopy = pendingFeishuTurn;
        pendingFeishuTurn = null;
        if (turnCopy) {
          const chatId = store.getState().feishu.lastChatId || '';
          if (chatId && feishu?.getStatus().state === 'connected') {
            if (res?.bgActions && res.bgActions.length >= 2) {
              pendingMuseActions = res.bgActions.slice(0, 8).map((a) => ({
                id: a.id,
                label: a.label,
                kind: 'option'
              }));
              const opts = pendingMuseActions
                .map((a, i) => `${String.fromCharCode(65 + i)}. ${a.label}`)
                .join('\n');
              const letterHint = pendingMuseActions
                .map((_, i) => String.fromCharCode(65 + i))
                .join(' / ');
              lastDirectFeishuPushAt = Date.now();
              void (async () => {
                await feishu.sendText(
                  chatId,
                  `💬 【Muse 回复 · 请选择】\n${latestText.slice(0, 1200)}\n\n${opts}\n👉 请直接回复字母 ${letterHint} 选择！`
                );
                for (const im of proxiedBgImages) {
                  await feishu.sendImage(chatId, im);
                }
              })();
            } else {
              lastDirectFeishuPushAt = Date.now();
              void (async () => {
                await feishu.sendText(chatId, `💬 【Muse 回复】\n${latestText.slice(0, 1500)}`);
                for (const im of proxiedBgImages) {
                  await feishu.sendImage(chatId, im);
                }
              })();
            }
          }
        }
      }
    } else {
      // Passive Proactive Muse Thought Detector:
      // Baseline is pre-hydrated from disk history (muse-chat-history.json), so autonomous thoughts
      // sent by Muse overnight / while minimized / after restart are immediately captured & pushed!
      const latestText = (res?.latestMuseReply || '').trim();
      if (!res?.isBusy && latestText) {
        const normCompare = (s: string) => s.replace(/\s+/g, '').slice(-120);
        if (!proactiveBaselineReady) {
          lastObservedMuseReply = latestText;
          proactiveBaselineReady = true;
        } else if (normCompare(latestText) !== normCompare(lastObservedMuseReply)) {
          // Also check it's not merely a shorter subset of what we already pushed
          const alreadyKnown =
            lastObservedMuseReply.includes(latestText) ||
            museHistoryCache.some((m) => m.role === 'muse' && m.text.includes(latestText.slice(0, 60)));
          lastObservedMuseReply = latestText;
          const idleMs = Date.now() - lastMuseInteractionAt;
          const apiRecentlyPushed =
            Math.max(controlServer?.lastFeishuPushAt || 0, lastDirectFeishuPushAt) >
            Date.now() - 15000;
          if (!alreadyKnown && idleMs > 30_000 && !apiRecentlyPushed) {
            deliverProactiveMuseThought(latestText, res?.bgActions, proxiedBgImages);
          } else if (!alreadyKnown) {
            recordMirroredNativeMessage('muse', latestText);
          }
        }
      }
    }
  } catch {
    // ignore transient page reload errors
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('state:get', () => store.getState());

  ipcMain.handle('onboarding:complete', () => {
    const st = store.update((s) => {
      s.onboardingCompleted = true;
      s.lastSeenAppVersion = app.getVersion();
    });
    hideAllEmbeddedViews();
    broadcast('state:changed', st);
    return st;
  });

  ipcMain.handle('onboarding:reset', () => {
    const st = store.update((s) => {
      s.onboardingCompleted = false;
      s.muse.tunnelVerified = false;
    });
    hideAllEmbeddedViews();
    broadcast('state:changed', st);
    return st;
  });

  ipcMain.handle('muse:updateConfig', (_ev, patch: { webUrl?: string; autoBriefSynced?: boolean }) => {
    const st = store.update((s) => {
      if (patch.webUrl !== undefined) s.muse.webUrl = patch.webUrl;
      if (patch.autoBriefSynced !== undefined) s.muse.autoBriefSynced = patch.autoBriefSynced;
    });
    broadcast('state:changed', st);
    return st;
  });

  ipcMain.handle(
    'controlApi:update',
    async (
      _ev,
      patch: {
        tunnelUrl?: string;
        preferredTunnelMode?: import('./store').PublicAccessMode;
        allowLanAccess?: boolean;
        regenerateToken?: boolean;
        autoStartTunnel?: boolean;
        autoSyncToMuse?: boolean;
        sshTunnel?: Partial<import('./store').SshTunnelConfig>;
      }
    ) => {
      const prevLan = Boolean(store.getState().controlApi.allowLanAccess);
      const st = store.update((s) => {
        if (patch.tunnelUrl !== undefined) {
          s.controlApi.tunnelUrl = patch.tunnelUrl.trim().replace(/\/+$/, '');
        }
        if (patch.preferredTunnelMode !== undefined) {
          s.controlApi.preferredTunnelMode = patch.preferredTunnelMode;
        }
        if (patch.allowLanAccess !== undefined) {
          s.controlApi.allowLanAccess = patch.allowLanAccess;
        }
        if (patch.sshTunnel) {
          s.controlApi.sshTunnel = {
            host: '',
            sshPort: 22,
            user: 'root',
            keyPath: '',
            remotePort: 18787,
            bindMode: 'local_proxy',
            publicUrl: '',
            ...(s.controlApi.sshTunnel || {}),
            ...patch.sshTunnel
          };
        }
        if (patch.autoStartTunnel !== undefined) s.controlApi.autoStartTunnel = patch.autoStartTunnel;
        if (patch.autoSyncToMuse !== undefined) s.controlApi.autoSyncToMuse = patch.autoSyncToMuse;
        if (patch.regenerateToken) s.controlApi.token = crypto.randomBytes(16).toString('hex');
      });
      if (patch.allowLanAccess !== undefined && Boolean(patch.allowLanAccess) !== prevLan) {
        await controlServer?.restart();
      }
      if (patch.preferredTunnelMode === 'custom' && tunnel?.getStatus().state !== 'stopped') {
        tunnel?.stop();
      }
      broadcast('state:changed', st);
      if (patch.tunnelUrl !== undefined || patch.regenerateToken) {
        scheduleBriefAutoSync(1800);
      }
      return st;
    }
  );

  ipcMain.handle('permission:set', (_ev, level: import('./store').PermissionLevel) => {
    const st = store.update((s) => {
      s.permissionLevel = level;
    });
    broadcast('state:changed', st);
    return st;
  });

async function sendMuseChatInternal(text: string): Promise<{ ok: boolean; message: string }> {
  syncUserApprovalFromChatOrButton(text);
  recordMirroredNativeMessage('user', text);
  startMuseActivityRun(text);
  // Also arm background Feishu sync when Feishu is connected so desktop/mobile-initiated research/replies sync to Feishu too
  const chatId = store.getState().feishu.lastChatId || '';
  if (chatId && feishu?.getStatus().state === 'connected') {
    const lastMuseMsg = [...museHistoryCache].reverse().find((m) => m.role === 'muse')?.text || '';
    pendingFeishuTurn = {
      startedAt: Date.now(),
      sawBusy: false,
      baselineMuseText: lastMuseMsg
    };
  }
  return sendTextToMuseChat(text);
}

async function readMuseMessagesInternal(): Promise<{
  messages: MuseRichMessage[];
  hasPendingPermission: boolean;
}> {
  const view = ensureEmbeddedView('muse');
  if (!view || view.webContents.isDestroyed()) {
    return { messages: museHistoryCache, hasPendingPermission: false };
  }
  try {
    const keepBottom = activeEmbedded !== 'muse';
      const js = `
        (async () => {
          const bodyText = document.body?.innerText || '';
          const hasPendingPermission = bodyText.includes('总是允许此站点') || bodyText.includes('允许Muse访问');

          // When hidden in native mode, click any floating "查看更多 / 滚动到底部" button and anchor scrollers to bottom
          const chatScrollers = Array.from(document.querySelectorAll('main, [role="main"], [role="log"], [class*="scroll"], [class*="chat"], div'))
            .filter((el) => {
              if (el.clientHeight < 180 || el.clientWidth < 300 || el.scrollHeight <= el.clientHeight + 20) return false;
              const cs = window.getComputedStyle(el);
              const ov = cs.overflowY || '';
              return ov === 'auto' || ov === 'scroll' || ov === 'overlay';
            })
            .sort((a, b) => b.clientWidth * b.scrollHeight - a.clientWidth * a.scrollHeight);

          if (${keepBottom}) {
            // Click floating "查看更多" / "滚动到底部" / "新消息" jump pill if visible
            const jumpBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
              const t = (b.innerText || '').trim();
              const r = b.getBoundingClientRect();
              return r.top > window.innerHeight * 0.5 && /^(查看更多|滚动到底部|新消息|有新消息|Scroll to bottom|New messages)/i.test(t);
            });
            if (jumpBtn && jumpBtn instanceof HTMLElement) {
              jumpBtn.click();
            }
            for (const sc of chatScrollers.slice(0, 2)) {
              const cs = window.getComputedStyle(sc);
              if (cs.flexDirection === 'column-reverse') {
                sc.scrollTop = 0;
              } else {
                sc.scrollTop = sc.scrollHeight;
              }
            }
          }

          window.__fmcBlobCache = window.__fmcBlobCache || {};
          const blobToDataUrl = async (blobUrl) => {
            if (!blobUrl || !blobUrl.startsWith('blob:')) return blobUrl;
            if (window.__fmcBlobCache[blobUrl]) return window.__fmcBlobCache[blobUrl];
            try {
              const resp = await fetch(blobUrl);
              const blob = await resp.blob();
              if (blob.size > 6 * 1024 * 1024) return '';
              const dataUrl = await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
                reader.onerror = () => resolve('');
                reader.readAsDataURL(blob);
              });
              if (dataUrl) window.__fmcBlobCache[blobUrl] = dataUrl;
              return dataUrl;
            } catch {
              return '';
            }
          };

          const UI_NOISE = new Set([
            '聊天', '邀请', '消息', '打开预览', '允许', '拒绝', '总是允许此站点',
            '显示更多', '加载更多', '查看更多', '展开', '收起', '滚动到底部', '新消息',
            'Show more', 'Load more', 'Allow', 'Deny', 'Always allow', 'Muse'
          ]);

          // Collect floating time divider labels (e.g. "23:06", "今天 19:53", "昨天 21:20") with their Y coordinate
          const timeDividers = [];
          for (const td of Array.from(document.querySelectorAll('time, div, span, p'))) {
            if (td.children.length > 1 || td.closest('header, nav, aside, form')) continue;
            const txt = (td.textContent || '').trim();
            if (/^(?:今天|昨天|前天|\\d{1,2}月\\d{1,2}日|\\d{4}[/-]\\d{1,2}[/-]\\d{1,2})?\\s*\\d{1,2}:\\d{2}(?::\\d{2})?$/.test(txt)) {
              const tr = td.getBoundingClientRect();
              if (tr.height > 0 && tr.height < 40) {
                timeDividers.push({ top: tr.top, text: txt });
              }
            }
          }
          timeDividers.sort((a, b) => a.top - b.top);

          const chatRoot = chatScrollers[0] || document.body;
          const chatRootRect = chatRoot.getBoundingClientRect();
          const chatColLeft = chatRootRect.width > 300 ? chatRootRect.left : 80;
          const chatColRight = chatRootRect.width > 300 ? chatRootRect.right : window.innerWidth;

          const isVisibleBg = (bg) =>
            Boolean(bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)' && !bg.endsWith(', 0)'));

          // Collect semantic message nodes + Meta StyleX rounded bubble divs inside the chat container
          const semanticCandidates = Array.from(
            chatRoot.querySelectorAll('[class*="message"], [class*="bubble"], [role="article"], [role="row"], main p, main div')
          );
          const stylexBubbleCandidates = Array.from(chatRoot.querySelectorAll('div')).filter((el) => {
            if (el.closest('header, nav, aside, form, button, [role="dialog"]')) return false;
            if (el.querySelector('textarea, [contenteditable="true"]')) return false;
            const r = el.getBoundingClientRect();
            if (r.width < 24 || r.height < 16 || r.width > chatRootRect.width * 0.9) return false;
            if (r.left < 60) return false;
            const cs = window.getComputedStyle(el);
            const rad = parseFloat(cs.borderTopLeftRadius || '0') || 0;
            return rad >= 8 && isVisibleBg(cs.backgroundColor || '');
          });
          const candidates = Array.from(new Set([...semanticCandidates, ...stylexBubbleCandidates]));
          const seenKeys = new Set();
          const extracted = [];

          for (const el of candidates) {
            if (el.closest('header, nav, aside, form, button, [role="dialog"]')) continue;
            if (el.querySelectorAll('[class*="message"], [role="article"]').length >= 2) continue;
            const hasQuickMedia = el.querySelector('img, video, audio, canvas, iframe') !== null;
            if (el.children.length > (hasQuickMedia ? 48 : 36)) continue;

            const rect = el.getBoundingClientRect();
            if (rect.width < 24 || rect.height < 14) continue;

            // Collect rich media inside this message candidate
            const imgs = [];
            const seenImgSrc = new Set();
            for (const img of Array.from(el.querySelectorAll('img'))) {
              if (img.closest('header, nav, aside, button')) continue;
              const ir = img.getBoundingClientRect();
              const nw = img.naturalWidth || ir.width || 0;
              const nh = img.naturalHeight || ir.height || 0;
              // Filter out tiny icons and circular chat avatars (< 64px)
              if (Math.max(ir.width, nw) < 64 || Math.max(ir.height, nh) < 64) continue;
              const altLower = (img.alt || '').toLowerCase();
              const clsLower = (typeof img.className === 'string' ? img.className : '').toLowerCase();
              if ((altLower.includes('avatar') || clsLower.includes('avatar')) && ir.width <= 72) continue;
              let src = img.currentSrc || img.src || '';
              if (!src) continue;
              if (src.startsWith('blob:')) {
                src = await blobToDataUrl(src);
              }
              if (!src || seenImgSrc.has(src)) continue;
              seenImgSrc.add(src);
              imgs.push({ src, alt: img.alt || '' });
            }

            // Also capture large CSS background-image cards (common in Muse share/preview cards)
            for (const bgEl of Array.from(el.querySelectorAll('div, span, figure'))) {
              const br = bgEl.getBoundingClientRect();
              if (br.width < 90 || br.height < 90) continue;
              const bgImg = window.getComputedStyle(bgEl).backgroundImage || '';
              const m = bgImg.match(/url\\(["']?([^"')]+)["']?\\)/i);
              if (!m || !m[1]) continue;
              let src = m[1];
              if (src.startsWith('blob:')) src = await blobToDataUrl(src);
              if (!src || seenImgSrc.has(src)) continue;
              seenImgSrc.add(src);
              imgs.push({ src, alt: 'Muse card image' });
            }

            // Capture large rendered canvases (e.g. charts/diagrams)
            for (const cv of Array.from(el.querySelectorAll('canvas'))) {
              const cr = cv.getBoundingClientRect();
              if (cr.width < 110 || cr.height < 80) continue;
              try {
                const dataUrl = cv.toDataURL('image/png');
                if (dataUrl && dataUrl.length > 200 && !seenImgSrc.has(dataUrl)) {
                  seenImgSrc.add(dataUrl);
                  imgs.push({ src: dataUrl, alt: 'Canvas' });
                }
              } catch {}
            }

            const videos = [];
            const seenVid = new Set();
            for (const v of Array.from(el.querySelectorAll('video'))) {
              if (v.closest('header, nav, aside')) continue;
              const vr = v.getBoundingClientRect();
              if (vr.width < 80 || vr.height < 60) continue;
              const src = v.currentSrc || v.src || '';
              if (!src || seenVid.has(src)) continue;
              seenVid.add(src);
              videos.push({ src, poster: v.poster || '' });
            }

            const audios = [];
            const seenAud = new Set();
            for (const a of Array.from(el.querySelectorAll('audio'))) {
              const src = a.currentSrc || a.src || '';
              if (!src || seenAud.has(src)) continue;
              seenAud.add(src);
              audios.push({ src });
            }

            const links = [];
            const seenHref = new Set();
            for (const a of Array.from(el.querySelectorAll('a[href]'))) {
              if (a.closest('header, nav, aside')) continue;
              const href = a.href || '';
              if (!/^https?:\\/\\//i.test(href) || seenHref.has(href)) continue;
              seenHref.add(href);
              const label = (a.innerText || a.getAttribute('title') || href).trim().slice(0, 80);
              links.push({ href, label: label || href });
            }

            const hasIframe = el.querySelector('iframe') !== null;

            // Extract interactive action/option buttons (e.g. avatar picker options, permission approve/deny, card CTA buttons)
            const actions = [];
            const seenActionLabels = new Set();
            const BTN_IGNORE =
              /^(复制|复制回复|复制代码|已复制|点赞|点踩|好回复|差回复|回复|更多|分享|重新生成|重新回答|停止|停止生成|朗读|播放|收起|展开|编辑|删除|重试|重新发送|Copy(\\s+response|\\s+code)?|Copied|Like|Dislike|Good\\s+response|Bad\\s+response|Reply|More|Share|Regenerate|Stop|Read\\s+aloud|Edit|Retry|Resend)$/i;
            window.__fmcActCounter = window.__fmcActCounter || 1;
            for (const btn of Array.from(el.querySelectorAll('button, [role="button"]'))) {
              if (btn.closest('header, nav, aside, form')) continue;
              const br = btn.getBoundingClientRect();
              if (br.width < 26 || br.height < 18) continue;
              const label = (btn.innerText || btn.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 48);
              if (!label || BTN_IGNORE.test(label) || seenActionLabels.has(label)) continue;
              seenActionLabels.add(label);

              let actId = btn.getAttribute('data-fmc-action-id');
              if (!actId) {
                actId = 'fmc-act-' + (window.__fmcActCounter++);
                btn.setAttribute('data-fmc-action-id', actId);
              }
              let thumb = '';
              const bImg = btn.querySelector('img');
              if (bImg) {
                let s = bImg.currentSrc || bImg.src || '';
                if (s.startsWith('blob:')) s = await blobToDataUrl(s);
                if (s) thumb = s;
              }
              const kind =
                /(总是允许|允许|批准|确认|同意|Allow|Approve|Confirm)/i.test(label)
                  ? 'approve'
                  : /(拒绝|取消|删除|Deny|Reject|Cancel)/i.test(label)
                    ? 'danger'
                    : /(选项|候选|方案|Option|Choice)/i.test(label) || Boolean(thumb)
                      ? 'option'
                      : 'action';
              actions.push({ id: actId, label, thumb: thumb || undefined, kind });
            }

            const rawText = (el.innerText || '').trim();
            const isNoiseText =
              !rawText ||
              rawText.length < 1 ||
              rawText.length > 12000 ||
              UI_NOISE.has(rawText) ||
              /^\\d{1,2}:\\d{2}$/.test(rawText) ||
              /^(今天|昨天)\\s*\\d{1,2}:\\d{2}$/.test(rawText) ||
              /^(显示更多|加载更多|有新消息|滚动到底部)/.test(rawText);

            const hasMedia = imgs.length > 0 || videos.length > 0 || audios.length > 0 || hasIframe || actions.length > 0;
            if (isNoiseText && !hasMedia) continue;

            const cleanText = isNoiseText
              ? ''
              : rawText.replace(/\\n+(?:复制回复|复制|已复制|好回复|差回复|Copy response|Copied)\\s*$/i, '').trim();
            const hasInteractiveCard =
              hasIframe ||
              Boolean(
                Array.from(el.querySelectorAll('button')).find((b) =>
                  /(打开预览|预览|Preview|运行|查看详情)/i.test((b.innerText || '').trim())
                )
              );

            const style = window.getComputedStyle(el);
            const bg = style.backgroundColor || '';
            const looksLikeUserText =
              /^你[:：]\\s*\\n/.test(cleanText) ||
              /^【来自手机飞书的(?:新需求|消息|选项确认)】/.test(cleanText) ||
              /^【(?:MuseDeck|FMC)\\s*调度协议/i.test(cleanText) ||
              /^【(?:用户已|FMC\\s*工作流|工作流自动回执|⚡\\s*CLI\\s*额度|额度恢复|额度冷却)/.test(cleanText) ||
              cleanText.includes('仍在发送中');
            const distFromColLeft = rect.left - chatColLeft;
            const distFromColRight = chatColRight - rect.right;
            const isRightAligned = distFromColRight + 28 < distFromColLeft;
            const isUser =
              looksLikeUserText ||
              isRightAligned ||
              bg.includes('180, 213') ||
              bg.includes('173, 216') ||
              bg.includes('59, 130') ||
              rect.left > window.innerWidth * 0.42;
            const normalizedText = isUser
              ? cleanText
                  .replace(/^你[:：]\\s*\\n+/, '')
                  .replace(/\\n+仍在发送中\\s*$/, '\\n（⏳ 正在发送中...）')
              : cleanText;

            const topBucket = Math.round(rect.top / 20);
            const dedupeKey =
              (isUser ? 'u' : 'm') +
              '::' +
              topBucket +
              '::' +
              cleanText +
              '::' +
              imgs.map((i) => i.src.slice(0, 96)).join(',') +
              '::' +
              videos.map((v) => v.src.slice(0, 96)).join(',') +
              '::' +
              actions.map((a) => a.label).join('|');

            if (seenKeys.has(dedupeKey)) continue;
            seenKeys.add(dedupeKey);

            let msgTime = '';
            const timeEl =
              el.querySelector('time') ||
              el.parentElement?.querySelector('time') ||
              el.nextElementSibling?.querySelector?.('time');
            if (timeEl) {
              msgTime = (timeEl.textContent || timeEl.getAttribute('datetime') || '').trim().slice(0, 24);
            }
            if (!msgTime && el.parentElement) {
              const sibText = Array.from(el.parentElement.children)
                .map((c) => (c.textContent || '').trim())
                .find((t) => /^(?:今天|昨天)?\\s*\\d{1,2}:\\d{2}(?::\\d{2})?$/.test(t));
              if (sibText) msgTime = sibText;
            }

            if (!msgTime && timeDividers.length > 0) {
              // Find the closest time divider positioned above this message
              let nearest = '';
              for (const td of timeDividers) {
                if (td.top <= rect.top + 8) nearest = td.text;
                else break;
              }
              if (nearest) msgTime = nearest;
            }

            const isSpaceCard =
              !isUser &&
              cleanText.length >= 4 &&
              cleanText.length <= 220 &&
              /(?:^|\\n)(?:空间|Space)\\s*$/i.test(cleanText);
            let spaceCard = undefined;
            if (isSpaceCard) {
              window.__fmcSpaceCounter = window.__fmcSpaceCounter || 1;
              let sid = el.getAttribute('data-fmc-space-id');
              if (!sid) {
                sid = 'fmc-space-' + (window.__fmcSpaceCounter++);
                el.setAttribute('data-fmc-space-id', sid);
              }
              const spTitle = cleanText.replace(/\\n+(?:空间|Space)\\s*$/i, '').trim() || 'Muse 交互空间';
              spaceCard = { id: sid, title: spTitle };
            }

            const isMdCard =
              !isUser &&
              !spaceCard &&
              cleanText.length >= 4 &&
              cleanText.length <= 1600 &&
              /(?:^|\\n)(?:MD|Markdown)\\s*$/i.test(cleanText);
            let mdCard = undefined;
            if (isMdCard) {
              window.__fmcMdCounter = window.__fmcMdCounter || 1;
              let mid = el.getAttribute('data-fmc-md-id');
              if (!mid) {
                mid = 'fmc-md-' + (window.__fmcMdCounter++);
                el.setAttribute('data-fmc-md-id', mid);
              }
              const linesArr = cleanText
                .replace(/\\n+(?:MD|Markdown)\\s*$/i, '')
                .split('\\n')
                .map((l) => l.trim())
                .filter(Boolean);
              const mdTitle = (linesArr[linesArr.length - 1] || linesArr[0] || 'Muse Markdown 文档').slice(0, 80);
              mdCard = { id: mid, title: mdTitle };
            }

            extracted.push({
              role: isUser ? 'user' : 'muse',
              text: normalizedText,
              time: msgTime || undefined,
              _top: Math.round(rect.top),
              _el: el,
              images: imgs.length > 0 ? imgs : undefined,
              videos: videos.length > 0 ? videos : undefined,
              audios: audios.length > 0 ? audios : undefined,
              links: links.length > 0 ? links.slice(0, 6) : undefined,
              actions: !isUser && actions.length > 0 ? actions.slice(0, 8) : undefined,
              hasInteractiveCard: hasInteractiveCard || Boolean(spaceCard) || Boolean(mdCard) || undefined,
              spaceCard,
              mdCard
            });
          }

          // Deduplicate nested DOM wrappers ONLY (never drop a separate chronological message whose text happens to be a substring of another message!)
          const filtered = extracted.filter((item, idx) => {
            return !extracted.some((other, j) => {
              if (j === idx) return false;
              const isDomAncestor = Boolean(other._el && item._el && other._el !== item._el && other._el.contains(item._el));
              const isSameSpotSameRole =
                other.role === item.role && Math.abs((other._top ?? 0) - (item._top ?? 0)) <= 16;
              if (!isDomAncestor && !isSameSpotSameRole) return false;
              const otherTextLen = other.text.length;
              const itemTextLen = item.text.length;
              const otherMediaCount = (other.images?.length || 0) + (other.videos?.length || 0) + (other.audios?.length || 0);
              const itemMediaCount = (item.images?.length || 0) + (item.videos?.length || 0) + (item.audios?.length || 0);
              const strictlyRicher =
                otherTextLen > itemTextLen ||
                (otherTextLen === itemTextLen && otherMediaCount > itemMediaCount) ||
                (isDomAncestor && otherTextLen === itemTextLen && otherMediaCount === itemMediaCount);
              if (!strictlyRicher) return false;
              const textCovered = !item.text || other.text.includes(item.text);
              const imgsCovered =
                !item.images ||
                item.images.every((im) => other.images?.some((om) => om.src === im.src));
              const vidsCovered =
                !item.videos ||
                item.videos.every((vi) => other.videos?.some((ov) => ov.src === vi.src));
              return textCovered && imgsCovered && vidsCovered;
            });
          });
          // Sort strictly top-to-bottom by visual Y coordinate so chronological order is always preserved
          filtered.sort((a, b) => (a._top ?? 0) - (b._top ?? 0));
          return {
            messages: filtered.slice(-80).map(({ _top, _el, ...rest }) => rest),
            hasPendingPermission
          };
        })();
      `;
      const res = (await view.webContents.executeJavaScript(js, true)) as {
        messages: MuseRichMessage[];
        hasPendingPermission: boolean;
      };

      const st = store.getState();
      const port = st.controlApi.port || 18787;
      const token = encodeURIComponent(st.controlApi.token || '');
      const proxyMediaUrl = (u: string) => {
        if (!u || !/^https?:\/\//i.test(u)) return u;
        if (u.startsWith(`http://127.0.0.1:${port}/api/v1/muse-media`)) return u;
        return `http://127.0.0.1:${port}/api/v1/muse-media?token=${token}&url=${encodeURIComponent(u)}`;
      };

      const proxiedMessages: MuseRichMessage[] = (res.messages || []).map((m) => ({
        ...m,
        images: m.images?.map((im) => ({ ...im, src: proxyMediaUrl(im.src) })),
        videos: m.videos?.map((vi) => ({
          src: proxyMediaUrl(vi.src),
          poster: vi.poster ? proxyMediaUrl(vi.poster) : undefined
        })),
        audios: m.audios?.map((au) => ({ src: proxyMediaUrl(au.src) })),
        actions: m.actions?.map((a) => ({
          ...a,
          thumb: a.thumb ? proxyMediaUrl(a.thumb) : undefined
        }))
      }));

      // Auto-detect latest Muse interactive choice/approval widget & forward to Feishu for remote clicking
      const lastWithActions = [...proxiedMessages]
        .reverse()
        .find((m) => m.role === 'muse' && m.actions && m.actions.length >= 2);
      if (lastWithActions?.actions && lastWithActions.actions.length >= 2) {
        const sig = lastWithActions.actions.map((a) => a.label).join('|');
        pendingMuseActions = lastWithActions.actions;
        if (sig !== lastPushedActionsSig) {
          lastPushedActionsSig = sig;
          const chatId = store.getState().feishu.lastChatId || '';
          if (chatId && feishu?.getStatus().state === 'connected') {
            const capped = lastWithActions.actions.slice(0, 8);
            pendingMuseActions = capped;
            const lines = capped.map((a, idx) => `${String.fromCharCode(65 + idx)}. ${a.label}`);
            const letterHint = capped.map((_, idx) => String.fromCharCode(65 + idx)).join(' / ');
            const promptText = `🤔 【Muse 等待你做出选择】\n${lastWithActions.text ? `${lastWithActions.text.slice(0, 260)}\n\n` : ''}${lines.join('\n')}\n\n👉 请直接回复字母 ${letterHint}（或按钮名称），电脑端会自动为你确认对应选项。`;
            void (async () => {
              await feishu.sendText(chatId, promptText);
              const thumbs = lastWithActions.actions!
                .map((a) => a.thumb)
                .filter((t): t is string => Boolean(t))
                .slice(0, 4);
              for (const t of thumbs) {
                await feishu.sendImage(chatId, t);
              }
            })();
          }
        }
      }

      if (proxiedMessages.length > 0) {
        const sigOf = (m: MuseRichMessage) =>
          `${m.role}::${(m.text || '').trim().slice(0, 120)}::${(m.images || []).length}::${(m.videos || []).length}`;
        const nowTimeLabel = new Date().toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit'
        });
        const isFirstHydrate = !museInitialHydrated;
        museInitialHydrated = true;

        if (museHistoryCache.length === 0) {
          museHistoryCache = proxiedMessages.map((item) => ({
            ...item,
            time: item.time || undefined
          }));
        } else {
          // Suffix-overlap live-DOM splice:
          // `proxiedMessages` is the ground-truth chronological live tail from Meta Muse DOM
          // (never drop repeated greetings like "你好" / "你好呀。" inside live DOM!).
          // Only preserve older unmounted messages from `museHistoryCache` strictly BEFORE where `live[0]` aligns.
          const old = museHistoryCache;
          const live = proxiedMessages;
          let alignIdx = -1;

          // 1. Prefer matching consecutive pair (live[0], live[1]) scanning backwards in old
          if (live.length >= 2) {
            const s0 = sigOf(live[0]);
            const s1 = sigOf(live[1]);
            for (let i = old.length - 2; i >= 0; i--) {
              if (sigOf(old[i]) === s0 && sigOf(old[i + 1]) === s1) {
                alignIdx = i;
                break;
              }
            }
          }

          // 2. Fallback: match live[0] if it is reasonably distinctive (>= 6 chars or has media)
          if (alignIdx === -1 && ((live[0].text || '').trim().length >= 6 || (live[0].images?.length || 0) > 0)) {
            const s0 = sigOf(live[0]);
            for (let i = old.length - 1; i >= 0; i--) {
              if (sigOf(old[i]) === s0) {
                alignIdx = i;
                break;
              }
            }
          }

          if (alignIdx !== -1) {
            const prefix = old.slice(0, alignIdx);
            const oldTail = old.slice(alignIdx);
            const stampedLive = live.map((item, idx) => {
              const prevSame =
                oldTail[idx] && sigOf(oldTail[idx]) === sigOf(item) ? oldTail[idx] : undefined;
              const isBrandNewTail = idx >= oldTail.length;
              return {
                ...item,
                time: prevSame?.time || item.time || (isBrandNewTail && !isFirstHydrate ? nowTimeLabel : undefined)
              };
            });
            museHistoryCache = [...prefix, ...stampedLive];
          } else {
            // Check if old's recent items are already a subset of live (e.g. recovering from an earlier partial cache)
            const liveSigSet = new Set(live.map(sigOf));
            const oldRecent = old.slice(-Math.min(old.length, 6));
            const overlapCount = oldRecent.filter((m) => liveSigSet.has(sigOf(m))).length;
            if (overlapCount >= Math.max(1, Math.ceil(oldRecent.length * 0.5)) || !isFirstHydrate) {
              // Live DOM already covers the current thread (or includes items before old[0]); trust live DOM cleanly
              const oldTimeMap = new Map<string, string>();
              for (const om of old) {
                if (om.time && !oldTimeMap.has(sigOf(om))) oldTimeMap.set(sigOf(om), om.time);
              }
              museHistoryCache = live.map((item, idx) => ({
                ...item,
                time:
                  item.time ||
                  oldTimeMap.get(sigOf(item)) ||
                  (!isFirstHydrate && idx === live.length - 1 ? nowTimeLabel : undefined)
              }));
            } else {
              // First startup hydrate with truly older disk history scrolled above live DOM: keep older + append live
              museHistoryCache = [
                ...old,
                ...live.map((item) => ({ ...item, time: item.time || undefined }))
              ];
            }
          }
        }

        // Only merge strictly ADJACENT streaming partial-prefix snapshots of the same long turn (never drop short greetings!)
        const compactHistory: MuseRichMessage[] = [];
        for (let i = 0; i < museHistoryCache.length; i++) {
          const cur = museHistoryCache[i];
          const next = museHistoryCache[i + 1];
          if (
            next &&
            next.role === cur.role &&
            cur.text.length >= 16 &&
            next.text.length > cur.text.length + 4 &&
            next.text.startsWith(cur.text)
          ) {
            continue;
          }
          compactHistory.push(cur);
        }
        museHistoryCache = compactHistory.slice(-120);
      }

      const baseMessages = museHistoryCache.length > 0 ? [...museHistoryCache] : [...proxiedMessages];
      const stripUserEnvelope = (s: string) =>
        (s || '')
          .replace(/^你[:：]\s*\n+/, '')
          .replace(/^【来自手机飞书的(?:新需求|消息)】(?:（飞书话题串\s*#[^）]+）)?/, '')
          .replace(/\n【附带飞书截图已同步粘贴[\s\S]*$/, '')
          .replace(/\n（(?:飞书沟通规范|请先调用|若这是联网查资料)[\s\S]*$/, '')
          .replace(/\n+(?:仍在发送中|（⏳ 正在发送中\.\.\.）)\s*$/, '')
          .trim();
      const normSnippet = (s: string) => stripUserEnvelope(s).replace(/\s+/g, '').slice(0, 48);

      // Only append very recent local mirrored echoes (< 35s old) that have NOT yet appeared in the last 4 DOM messages!
      const nowMs = Date.now();
      const recentDomTail = baseMessages.slice(-4);
      for (let i = localMirroredMessages.length - 1; i >= 0; i--) {
        if (nowMs - (localMirroredMessages[i]._at || 0) > 35_000) {
          localMirroredMessages.splice(i, 1);
        }
      }
      for (const mirrored of localMirroredMessages) {
        const mNorm = normSnippet(mirrored.text);
        const alreadyInTail =
          mNorm.length >= 1 &&
          recentDomTail.some((m) => m.role === mirrored.role && normSnippet(m.text) === mNorm);
        if (alreadyInTail) continue;
        const { _at, ...cleanMsg } = mirrored;
        baseMessages.push(cleanMsg);
      }

      if (baseMessages.length > 0) {
        scheduleSaveMuseHistory(baseMessages);
      }

      return {
        messages: baseMessages,
        hasPendingPermission: res.hasPendingPermission
      };
    } catch {
      return {
        messages: [...museHistoryCache, ...localMirroredMessages.map(({ _at, ...rest }) => rest)],
        hasPendingPermission: false
      };
    }
  }

  sendMuseChatBridge = sendMuseChatInternal;
  readMuseMessagesBridge = readMuseMessagesInternal;

  ipcMain.handle('muse:sendChat', (_ev, text: string) => sendMuseChatInternal(text));
  ipcMain.handle('muse:readMessages', () => readMuseMessagesInternal());
  ipcMain.handle('muse:getActivity', () => currentMuseActivity);

  // Voice recording bridge: directly drives Meta Muse's built-in microphone button in persist:muse
  ipcMain.handle('muse:voiceStart', async () => {
    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 视图尚未就绪，请稍候重试' };
    }
    try {
      const res = (await view.webContents.executeJavaScript(
        `(() => {
          const allBtns = Array.from(document.querySelectorAll('button, [role="button"]')).filter((b) => {
            if (b.closest('nav, aside, header, [role="dialog"]')) return false;
            const r = b.getBoundingClientRect();
            return r.width >= 20 && r.height >= 20 && r.width <= 72 && r.top > window.innerHeight * 0.65;
          });
          let target = allBtns.find((b) => {
            const label = (
              (b.getAttribute('aria-label') || '') +
              ' ' +
              (b.getAttribute('title') || '') +
              ' ' +
              (b.innerText || '')
            ).trim();
            return /(语音|麦克风|录音|说话|Voice|Mic|Microphone|Audio|Dictate|Record)/i.test(label);
          });
          if (!target) {
            const svgBtns = allBtns
              .filter((b) => Boolean(b.querySelector('svg')) && !(b.innerText || '').trim())
              .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
            target = svgBtns[0];
          }
          if (!target || !(target instanceof HTMLElement)) {
            return { ok: false, message: '未在 Muse 网页底部找到语音按钮，请先确认已登录 Meta Muse' };
          }
          target.click();
          return { ok: true, message: '已启动 Muse 原生语音录音，请直接对着电脑麦克风说话...' };
        })()`,
        true
      )) as { ok: boolean; message: string };
      return res || { ok: false, message: '未能启动语音录音' };
    } catch (err) {
      return { ok: false, message: `启动语音失败：${err instanceof Error ? err.message : String(err)}` };
    }
  });

  ipcMain.handle('muse:voiceStop', async (_ev, cancel = false) => {
    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 视图尚未就绪' };
    }
    try {
      const res = (await view.webContents.executeJavaScript(
        `(async () => {
          const bottomBtns = Array.from(document.querySelectorAll('button, [role="button"]')).filter((b) => {
            if (b.closest('nav, aside, header, [role="dialog"]')) return false;
            const r = b.getBoundingClientRect();
            return r.width >= 20 && r.height >= 20 && r.top > window.innerHeight * 0.62;
          });

          if (${Boolean(cancel)}) {
            const cancelBtn = bottomBtns.find((b) => {
              const lbl = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.innerText || '')).trim();
              return /(取消|删除|放弃|关闭|Cancel|Discard|Delete|Close)/i.test(lbl);
            });
            if (cancelBtn && cancelBtn instanceof HTMLElement) {
              cancelBtn.click();
            } else {
              const svgLeft = bottomBtns
                .filter((b) => Boolean(b.querySelector('svg')))
                .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
              if (svgLeft[0] && svgLeft[0] instanceof HTMLElement) svgLeft[0].click();
            }
            return { ok: true, autoSent: false, message: '已取消语音录制' };
          }

          let stopBtn = bottomBtns.find((b) => {
            const lbl = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.innerText || '')).trim();
            return /(发送|完成|停止|确认|Send|Submit|Stop|Done|Confirm)/i.test(lbl);
          });
          if (!stopBtn) {
            const rightMost = bottomBtns
              .filter((b) => Boolean(b.querySelector('svg')))
              .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
            stopBtn = rightMost[0];
          }
          if (stopBtn && stopBtn instanceof HTMLElement) {
            stopBtn.click();
          }

          await new Promise((r) => setTimeout(r, 550));

          const inputEl = document.querySelector('textarea, [contenteditable="true"], input[type="text"]');
          let transcript = '';
          if (inputEl) {
            transcript = (
              inputEl instanceof HTMLTextAreaElement || inputEl instanceof HTMLInputElement
                ? inputEl.value
                : inputEl.innerText || ''
            ).trim();
          }

          let autoSent = !transcript;
          if (transcript) {
            const sendBtn = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => {
              const r = b.getBoundingClientRect();
              if (r.top < window.innerHeight * 0.62 || b.hasAttribute('disabled')) return false;
              const lbl = ((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '')).trim();
              return /(发送|Send|Submit)/i.test(lbl);
            });
            if (sendBtn && sendBtn instanceof HTMLElement) {
              sendBtn.click();
              autoSent = true;
            }
          }

          return {
            ok: true,
            transcript,
            autoSent,
            message: autoSent ? '语音已发送给 Muse' : '已识别语音文字，已填入输入框'
          };
        })()`,
        true
      )) as { ok: boolean; transcript?: string; autoSent?: boolean; message: string };

      if (!cancel && res?.ok && res.autoSent) {
        startMuseActivityRun(res.transcript || '🎙️ 语音消息');
        setTimeout(() => {
          void readMuseMessagesBridge?.().then((fresh) => {
            if (controlServer?.mobileHub.getOnlineClientCount()) {
              controlServer.mobileHub.pushEvent('chat', {
                messages: sanitizeMessagesForMobile(fresh.messages.slice(-80)),
                hasPendingPermission: fresh.hasPendingPermission
              });
            }
          });
        }, 900);
      }
      return res || { ok: false, message: '停止语音失败' };
    } catch (err) {
      return { ok: false, message: `停止语音失败：${err instanceof Error ? err.message : String(err)}` };
    }
  });

  ipcMain.handle('spaces:list', () => enrichSpacesList());

  ipcMain.handle('spaces:openCardInMuse', async (_ev, domId: string) => {
    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 视图未就绪' };
    }
    try {
      const ok = (await view.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector('[data-fmc-space-id=${JSON.stringify(domId)}]');
          if (!el || !(el instanceof HTMLElement)) return false;
          el.scrollIntoView({ behavior: 'auto', block: 'center' });
          el.click();
          const clickable = el.querySelector('a, button, [role="button"]');
          if (clickable && clickable instanceof HTMLElement) clickable.click();
          return true;
        })()`,
        true
      )) as boolean;
      return ok ? { ok: true, message: '已在网页视图中打开该空间' } : { ok: false, message: '未找到该空间卡片，已切换至网页视图' };
    } catch {
      return { ok: false, message: '已切换至网页视图' };
    }
  });

  const captureMuseSpaceInternal = async (sendToFeishu = true) => {
    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 网页视图未就绪' };
    }

    const extractFromSubtreeOrInline = async (): Promise<{ html: string; title: string } | null> => {
      // 1. Electron Main Process privileged cross-origin child frame inspection (bypasses CORS / sandbox cleanly!)
      try {
        const mainFrame = view.webContents.mainFrame;
        const childFrames = (mainFrame.framesInSubtree || []).filter((f) => f !== mainFrame);
        let best: { html: string; title: string; score: number } | null = null;
        for (const frame of childFrames) {
          try {
            const info = (await frame.executeJavaScript(
              `(() => {
                const html = document.documentElement?.outerHTML || '';
                const textLen = (document.body?.innerText || '').trim().length;
                const title = (document.title || document.querySelector('h1')?.innerText || '').trim();
                return { html, textLen, title };
              })()`,
              true
            )) as { html?: string; textLen?: number; title?: string };
            if (info?.html && info.html.length > 500 && (info.textLen || 0) > 20) {
              const score = info.html.length + (info.textLen || 0) * 4;
              if (!best || score > best.score) {
                best = {
                  html: /^<!doctype/i.test(info.html) ? info.html : `<!doctype html>\n${info.html}`,
                  title: info.title || '',
                  score
                };
              }
            }
          } catch {
            // frame may be navigating or detached
          }
        }
        if (best) return { html: best.html, title: best.title };
      } catch {
        // ignore
      }

      // 2. Fallback: inline <iframe srcdoc> or blob: iframe inside mainFrame
      try {
        const inline = (await view.webContents.executeJavaScript(
          `(async () => {
            const iframes = Array.from(document.querySelectorAll('iframe'));
            for (const fr of iframes) {
              const srcdoc = fr.getAttribute('srcdoc');
              if (srcdoc && srcdoc.length > 300) {
                return { html: srcdoc, title: fr.getAttribute('title') || '' };
              }
              const src = fr.src || '';
              if (src.startsWith('blob:')) {
                try {
                  const resp = await fetch(src);
                  const text = await resp.text();
                  if (text && text.length > 300) {
                    return { html: text, title: fr.getAttribute('title') || '' };
                  }
                } catch {}
              }
            }
            return null;
          })()`,
          true
        )) as { html: string; title: string } | null;
        if (inline?.html) return inline;
      } catch {
        // ignore
      }
      return null;
    };

    try {
      let extracted = await extractFromSubtreeOrInline();

      // If no Space iframe is open yet (user clicked Capture directly from the chat screen),
      // auto-click the latest visible "空间 / Space" card in chat and wait briefly for its iframe to mount!
      let autoOpenedTitle = '';
      if (!extracted) {
        const openRes = (await view.webContents.executeJavaScript(
          `(() => {
            // Dismiss any accidental "下载应用" modal if open
            const closeBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
              (b) => (b.getBoundingClientRect().width <= 44 && b.getBoundingClientRect().height <= 44)
            );
            if (closeBtn && (document.body?.innerText || '').includes('下载应用')) {
              closeBtn.click();
            }
            const tagged = Array.from(document.querySelectorAll('[data-fmc-space-id]'));
            let target = tagged[tagged.length - 1] || null;
            if (!target) {
              const divs = Array.from(document.querySelectorAll('div')).filter((el) => {
                if (el.closest('nav, aside, header, form, [role="dialog"]')) return false;
                const r = el.getBoundingClientRect();
                if (r.left < 100 || r.width < 120 || r.height < 60 || r.width > 560) return false;
                const t = (el.innerText || '').trim();
                return t.length >= 4 && t.length <= 160 && /(?:^|\\n)(?:空间|Space)\\s*$/i.test(t);
              });
              // Pick the bottom-most (latest) innermost Space card
              divs.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
              target = divs[0] || null;
            }
            if (!target || !(target instanceof HTMLElement)) return { clicked: false, title: '' };
            const title = (target.innerText || '').replace(/\\n+(?:空间|Space)\\s*$/i, '').trim();
            target.scrollIntoView({ behavior: 'auto', block: 'center' });
            target.click();
            const inner = target.querySelector('a, button, [role="button"]');
            if (inner && inner instanceof HTMLElement) inner.click();
            return { clicked: true, title };
          })()`,
          true
        )) as { clicked?: boolean; title?: string };

        if (openRes?.clicked) {
          autoOpenedTitle = openRes.title || '';
          for (let attempt = 0; attempt < 8; attempt++) {
            await new Promise((r) => setTimeout(r, 450));
            extracted = await extractFromSubtreeOrInline();
            if (extracted) break;
          }
        }
      }

      if (extracted?.html) {
        const sp = await spaces.publishHtml({
          title: extracted.title || autoOpenedTitle || '',
          html: extracted.html
        });
        const enriched = enrichSpaceItem(sp);
        broadcast('spaces:updated', enrichSpacesList());
        if (sendToFeishu) {
          const sent = await deliverSpaceToFeishu(sp, 'link');
          return {
            ok: true,
            space: enriched,
            publicUrl: enriched.publicUrl,
            message: sent.ok
              ? `已捕获《${sp.title}》并发送手机交互链接到飞书！`
              : `已捕获《${sp.title}》（${sent.message}）`
          };
        }
        return {
          ok: true,
          space: enriched,
          publicUrl: enriched.publicUrl,
          message: `已捕获交互空间《${sp.title}》`
        };
      }

      // Final safe fallback: only click a download/export button inside the TOP-RIGHT Space toolbar
      // (strictly excluding the left sidebar rail r.left < 160 and any "下载应用 / App" button!)
      const clickedSafeDl = (await view.webContents.executeJavaScript(
        `(() => {
          const dlBtn = Array.from(document.querySelectorAll('button, a, [role="button"]')).find((b) => {
            if (b.closest('nav, aside, [role="dialog"]')) return false;
            const r = b.getBoundingClientRect();
            if (r.left < 160 || r.top > 140 || r.width < 14 || r.height < 14) return false;
            const txt = (b.innerText || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
            if (!txt || /(应用|App|客户端|二维码|扫码|Install|iOS|Android)/i.test(txt)) return false;
            return /(下载|导出|Download|Export)/i.test(txt);
          });
          if (dlBtn && dlBtn instanceof HTMLElement) {
            dlBtn.click();
            return true;
          }
          return false;
        })()`,
        true
      )) as boolean;

      if (clickedSafeDl) {
        autoSendNextDownloadedSpace = Boolean(sendToFeishu);
        return {
          ok: true,
          message: '已触发空间 HTML 下载，下载完成后将自动入库并推送手机交互链接到飞书！'
        };
      }

      return {
        ok: false,
        message:
          '请先点进具体「空间」详情页再点捕获，或直接点空间内的导出/下载 HTML（MuseDeck 会自动接管并托管成手机交互链接）！'
      };
    } catch (err) {
      return { ok: false, message: `捕获失败：${err instanceof Error ? err.message : String(err)}` };
    }
  };
  captureMuseSpaceBridge = captureMuseSpaceInternal;
  ipcMain.handle('spaces:captureFromMuse', (_ev, sendToFeishu = true) =>
    captureMuseSpaceInternal(sendToFeishu)
  );

  ipcMain.handle('spaces:importHtml', async (_ev, sendToFeishu = false) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, message: '窗口未就绪' };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Muse 空间 HTML 文件导入',
      properties: ['openFile'],
      filters: [{ name: 'HTML 交互页面', extensions: ['html', 'htm'] }]
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, message: '已取消选择' };
    }
    const sp = await spaces.publishFromFile(picked.filePaths[0]);
    const enriched = enrichSpaceItem(sp);
    broadcast('spaces:updated', enrichSpacesList());
    if (sendToFeishu) {
      const sent = await deliverSpaceToFeishu(sp, 'link');
      return {
        ok: true,
        space: enriched,
        publicUrl: enriched.publicUrl,
        message: sent.ok ? `已导入《${sp.title}》并推送交互链接到飞书` : `已导入《${sp.title}》（${sent.message}）`
      };
    }
    return { ok: true, space: enriched, publicUrl: enriched.publicUrl, message: `已导入交互空间《${sp.title}》` };
  });

  ipcMain.handle('spaces:sendToFeishu', async (_ev, spaceId: string, mode: 'link' | 'pdf') => {
    const sp = spaces?.getSpace(spaceId);
    if (!sp) return { ok: false, message: '未找到该交互空间' };
    return deliverSpaceToFeishu(sp, mode);
  });

  ipcMain.handle('spaces:delete', (_ev, spaceId: string) => {
    spaces?.deleteSpace(spaceId);
    const list = enrichSpacesList();
    broadcast('spaces:updated', list);
    return list;
  });

  ipcMain.handle('mddocs:list', () => mdDocs?.listDocs() || []);

  ipcMain.handle('mddocs:read', (_ev, docId: string) => {
    const found = mdDocs?.readDocContent(docId);
    if (!found) return { ok: false };
    return { ok: true, doc: found.doc, content: found.content };
  });

  ipcMain.handle('mddocs:openCardInMuse', async (_ev, domId: string) => {
    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 视图未就绪' };
    }
    try {
      const ok = (await view.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector('[data-fmc-md-id=${JSON.stringify(domId)}]');
          if (!el || !(el instanceof HTMLElement)) return false;
          el.scrollIntoView({ behavior: 'auto', block: 'center' });
          el.click();
          const clickable = el.querySelector('a, button, [role="button"]');
          if (clickable && clickable instanceof HTMLElement) clickable.click();
          return true;
        })()`,
        true
      )) as boolean;
      return ok ? { ok: true, message: '已在网页视图中打开该 MD 文档' } : { ok: false, message: '已切换至网页视图' };
    } catch {
      return { ok: false, message: '已切换至网页视图' };
    }
  });

  ipcMain.handle('mddocs:import', async (_ev, sendToFeishu = false) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, message: '窗口未就绪' };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Markdown (.md) 文档导入',
      properties: ['openFile'],
      filters: [{ name: 'Markdown 文档', extensions: ['md', 'markdown', 'txt'] }]
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, message: '已取消选择' };
    }
    const doc = mdDocs.publishFromFile(picked.filePaths[0], { source: 'import' });
    broadcast('mddocs:updated', mdDocs.listDocs());
    if (sendToFeishu) {
      const sent = await deliverMdDocToFeishu(doc, 'file');
      return {
        ok: true,
        doc,
        message: sent.ok ? `已导入《${doc.title}》并发送至飞书` : `已导入《${doc.title}》（${sent.message}）`
      };
    }
    return { ok: true, doc, message: `已收录 Markdown 文档《${doc.title}》` };
  });

  ipcMain.handle('mddocs:sendToFeishu', async (_ev, docId: string, mode: 'file' | 'text' = 'file') => {
    const doc = mdDocs?.getDoc(docId);
    if (!doc) return { ok: false, message: '未找到该 Markdown 文档' };
    return deliverMdDocToFeishu(doc, mode);
  });

  ipcMain.handle('mddocs:delete', (_ev, docId: string) => {
    mdDocs?.deleteDoc(docId);
    const list = mdDocs?.listDocs() || [];
    broadcast('mddocs:updated', list);
    return list;
  });

  ipcMain.handle('muse:clickAction', async (_ev, actionId: string) => {
    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 视图未就绪' };
    }
    try {
      const res = (await view.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector('[data-fmc-action-id=${JSON.stringify(actionId)}]');
          if (!el || !(el instanceof HTMLElement)) return { ok: false, label: '' };
          const label = (el.innerText || el.getAttribute('aria-label') || '').trim();
          el.scrollIntoView({ block: 'center' });
          el.click();
          return { ok: true, label };
        })()`,
        true
      )) as { ok: boolean; label: string };
      if (res?.ok) {
        markMuseInteraction();
        syncUserApprovalFromChatOrButton(res.label);
        pendingMuseActions = [];
      }
      return res?.ok
        ? { ok: true, message: `已触发「${res.label || '对应选项'}」` }
        : { ok: false, message: '该选项已过期或不存在，可切至网页视图查看' };
    } catch (err) {
      return {
        ok: false,
        message: `点击失败：${err instanceof Error ? err.message : String(err)}`
      };
    }
  });

  ipcMain.handle(
    'muse:saveMediaFile',
    async (_ev, url: string, suggestedName?: string) => {
      try {
        if (!url) return { ok: false, message: '无效的媒体地址' };
        let buf: Buffer;
        let ext = '.png';

        if (url.startsWith('data:')) {
          const match = url.match(/^data:([^;]+);base64,(.+)$/);
          if (!match) return { ok: false, message: '不支持的数据格式' };
          const mime = match[1].toLowerCase();
          if (mime.includes('jpeg') || mime.includes('jpg')) ext = '.jpg';
          else if (mime.includes('webp')) ext = '.webp';
          else if (mime.includes('gif')) ext = '.gif';
          else if (mime.includes('mp4')) ext = '.mp4';
          buf = Buffer.from(match[2], 'base64');
        } else if (/^https?:\/\//i.test(url)) {
          // If it's our local proxy URL, unwrap original URL and fetch with persist:muse session
          let targetUrl = url;
          try {
            const u = new URL(url);
            if (u.pathname === '/api/v1/muse-media' && u.searchParams.get('url')) {
              targetUrl = u.searchParams.get('url')!;
            }
          } catch {
            // ignore
          }
          const resp = await session.fromPartition('persist:muse').fetch(targetUrl);
          if (!resp.ok) return { ok: false, message: `下载失败 (HTTP ${resp.status})` };
          const ct = (resp.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('jpeg') || ct.includes('jpg')) ext = '.jpg';
          else if (ct.includes('webp')) ext = '.webp';
          else if (ct.includes('gif')) ext = '.gif';
          else if (ct.includes('mp4')) ext = '.mp4';
          buf = Buffer.from(await resp.arrayBuffer());
        } else {
          return { ok: false, message: '不支持的地址类型' };
        }

        const defaultName = (suggestedName || `muse-media-${Date.now()}`).replace(/[\\/:*?"<>|]/g, '_');
        const finalName = path.extname(defaultName) ? defaultName : `${defaultName}${ext}`;
        const picked = await dialog.showSaveDialog({
          title: '保存 Muse 媒体文件',
          defaultPath: path.join(app.getPath('downloads'), finalName)
        });
        if (picked.canceled || !picked.filePath) {
          return { ok: false, message: '已取消保存' };
        }
        fs.writeFileSync(picked.filePath, buf);
        return { ok: true, savedPath: picked.filePath, message: '已保存到本地' };
      } catch (err) {
        return {
          ok: false,
          message: `保存失败：${err instanceof Error ? err.message : String(err)}`
        };
      }
    }
  );

  ipcMain.handle('muse:syncTunnel', async () => {
    return syncLatestBriefToMuse(true);
  });

  ipcMain.handle('muse:testSitePermission', async () => {
    // Auto-start configured built-in tunnel if not running yet (never hijack 'custom' external servers!)
    let curTun = tunnel?.getStatus();
    const apiCfg = store.getState().controlApi;
    const savedUrl = (apiCfg.tunnelUrl || '').trim();
    const prefMode = apiCfg.preferredTunnelMode;
    if (curTun?.state !== 'running' && tunnel && prefMode !== 'custom') {
      if (prefMode === 'ssh' && apiCfg.sshTunnel?.host) {
        curTun = await tunnel.startSsh();
      } else if ((!savedUrl || savedUrl.includes('.ts.net')) && prefMode !== 'serveo') {
        const tsStateDir = path.join(app.getPath('userData'), 'fmc-data', 'tsnet-state');
        if (fs.existsSync(tsStateDir)) {
          curTun = await tunnel.startTailscale();
        }
      }
    }

    const st = store.getState();
    const tunnelUrl = (curTun?.url || st.controlApi.tunnelUrl || '').trim().replace(/\/+$/, '');
    if (!tunnelUrl) {
      return { ok: false, message: '请先在上一步点击启动公网 443 隧道并拿到域名' };
    }
    if (tunnel && tunnelUrl.startsWith('https://')) {
      await tunnel.warmupPublicTunnelUrl(tunnelUrl, 16000);
    }
    store.update((s) => {
      s.muse.tunnelVerified = false;
    });
    broadcast('state:changed', store.getState());
    // Ensure latest protocol is synced first, then ask Muse to hit /api/v1/clis immediately
    await syncLatestBriefToMuse(true);
    const probeMsg = `【MuseDeck 初始站点权限与连通性预检】请立即发起一次 GET ${tunnelUrl}/api/v1/clis 请求（携带 Header: Authorization: Bearer ${st.controlApi.token}，超时请设为 20 秒），不要执行其他任务，拿到 200 后简短回复「握手成功」即可。`;
    const sent = await sendTextToMuseChat(probeMsg);
    return sent.ok
      ? {
          ok: true,
          message: '已预热公网 HTTPS 证书并向 Muse 发起权限预检！留意左侧网页，若弹出外部站点提示请点击「总是允许此站点」'
        }
      : sent;
  });

  ipcMain.handle('muse:autoClickAlwaysAllow', async () => {
    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 网页未就绪' };
    }
    try {
      const res = (await view.webContents.executeJavaScript(
        `(() => {
          const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
          const target =
            btns.find((b) => /总是允许此站点|Always allow/i.test((b.innerText || '').trim())) ||
            btns.find((b) => /^允许$|^Allow$/i.test((b.innerText || '').trim()));
          if (target && target instanceof HTMLElement) {
            target.click();
            return { ok: true, label: (target.innerText || '').trim() };
          }
          return { ok: false, label: '' };
        })()`,
        true
      )) as { ok: boolean; label: string };
      return res?.ok
        ? { ok: true, message: `已自动点击「${res.label}」，等待握手完成...` }
        : { ok: false, message: '当前页面未检测到权限确认弹窗（若已点过或下面已显示绿勾则无需再点）' };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('muse:fetchAvatar', async () => {
    try {
      const view = ensureEmbeddedView('muse');
      if (view.webContents.isLoading()) {
        await new Promise((r) => setTimeout(r, 2500));
      }
      const js = `
        (async () => {
          const toDataUrl = async (url) => {
            try {
              const resp = await fetch(url);
              const blob = await resp.blob();
              if (blob.size > 4 * 1024 * 1024) return '';
              return await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
                reader.onerror = () => resolve('');
                reader.readAsDataURL(blob);
              });
            } catch {
              return '';
            }
          };

          // 1. Look for animated <video> avatar (Muse often uses looping mp4/webm)
          const videos = Array.from(document.querySelectorAll('video'));
          for (const v of videos) {
            const rect = v.getBoundingClientRect();
            const src = v.currentSrc || v.src || v.querySelector('source')?.src || '';
            if (!src) continue;
            if (rect.width >= 32 && rect.width <= 360 && rect.height >= 32 && rect.height <= 360) {
              if (src.startsWith('blob:')) {
                const data = await toDataUrl(src);
                if (data) return { ok: true, kind: 'video', url: data };
              } else {
                return { ok: true, kind: 'video', url: src };
              }
            }
          }

          // 2. Look for avatar <img> (preferring square/circular images near header or with avatar/muse hints)
          const imgs = Array.from(document.querySelectorAll('img')).filter((img) => {
            const src = img.currentSrc || img.src || '';
            if (!src || src.startsWith('data:image/svg')) return false;
            const rect = img.getBoundingClientRect();
            const w = rect.width || img.naturalWidth;
            const h = rect.height || img.naturalHeight;
            if (w < 28 || h < 28 || w > 420 || h > 420) return false;
            const ratio = w / h;
            return ratio >= 0.65 && ratio <= 1.5;
          });

          const scoreImg = (img) => {
            let score = 0;
            const meta = (
              (img.alt || '') + ' ' + (img.className || '') + ' ' + (img.src || '')
            ).toLowerCase();
            if (/muse|avatar|mascot|character|bot|agent|profile/.test(meta)) score += 50;
            const rect = img.getBoundingClientRect();
            if (rect.top >= 0 && rect.top < 260) score += 25;
            if (rect.width >= 40 && rect.width <= 180) score += 15;
            const br = window.getComputedStyle(img).borderRadius || '';
            if (br.includes('50%') || br.includes('999')) score += 20;
            return score;
          };

          imgs.sort((a, b) => scoreImg(b) - scoreImg(a));
          if (imgs.length > 0) {
            const best = imgs[0];
            const src = best.currentSrc || best.src;
            if (src.startsWith('blob:')) {
              const data = await toDataUrl(src);
              if (data) return { ok: true, kind: 'image', url: data };
            } else {
              // Convert authenticated image to dataURL so it renders reliably in renderer without cookies
              const data = await toDataUrl(src);
              return { ok: true, kind: 'image', url: data || src };
            }
          }

          // 3. Fallback: WebGL / 2D <canvas> avatar snapshot
          const canvases = Array.from(document.querySelectorAll('canvas'));
          for (const c of canvases) {
            const rect = c.getBoundingClientRect();
            if (rect.width >= 36 && rect.width <= 320 && rect.height >= 36 && rect.height <= 320) {
              try {
                const data = c.toDataURL('image/png');
                if (data && data.length > 200) return { ok: true, kind: 'image', url: data };
              } catch {}
            }
          }

          return { ok: false, message: '未在当前 Muse 页面检测到形象，请先在「网页视图」登录 Muse 账号' };
        })();
      `;
      const res = (await view.webContents.executeJavaScript(js, true)) as {
        ok?: boolean;
        kind?: 'image' | 'video';
        url?: string;
        message?: string;
      };
      if (res?.ok && res.url) {
        const st = store.update((s) => {
          s.muse.avatarUrl = res.url;
          s.muse.avatarKind = res.kind || 'image';
        });
        broadcast('state:changed', st);
        return { ok: true, kind: res.kind || 'image', url: res.url };
      }
      return { ok: false, message: res?.message || '未检测到 Muse 形象' };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : '读取 Muse 形象失败'
      };
    }
  });

  ipcMain.handle('cli:scan', async () => {
    cachedClis = await scanLocalClis(store.getState());
    return cachedClis;
  });

  ipcMain.handle('cli:checkUpdates', async () => {
    const st = store.getState();
    const clis = await scanLocalClis(st);
    const localUpdates = await checkCliUpdates(clis);
    const cloudCache = st.cliUpdatesCache || {};
    for (const c of clis) {
      const existing = localUpdates[c.id];
      const cached = cloudCache[c.id];
      if (cached?.latestVersion && (!existing || existing.error || !existing.latestVersion)) {
        const cur = (c.version || '').replace(/^v/i, '').trim();
        localUpdates[c.id] = {
          currentVersion: c.version || '',
          latestVersion: cached.latestVersion,
          hasUpdate: Boolean(cur && cur !== cached.latestVersion),
          checkedAt: cached.checkedAt
        };
      }
    }
    return localUpdates;
  });

  ipcMain.handle('cli:install', async (_ev, cliId: string) => {
    const res = await runCliPackageCommand(cliId, 'install', (text) => {
      broadcast('cli:pkgLog', { cliId, action: 'install', text });
    });
    const clis = await scanLocalClis(store.getState());
    return { ...res, clis };
  });

  ipcMain.handle('cli:update', async (_ev, cliId: string) => {
    const res = await runCliPackageCommand(cliId, 'update', (text) => {
      broadcast('cli:pkgLog', { cliId, action: 'update', text });
    });
    const clis = await scanLocalClis(store.getState());
    return { ...res, clis };
  });

  ipcMain.handle('cli:uninstall', async (_ev, cliId: string) => {
    const res = await runCliPackageCommand(cliId, 'uninstall', (text) => {
      broadcast('cli:pkgLog', { cliId, action: 'uninstall', text });
    });
    const clis = await scanLocalClis(store.getState());
    return { ...res, clis };
  });

  ipcMain.handle('cli:testEndpoint', async (_ev, cliId: string, draft: Partial<CliUserConfig>) => {
    return testCliEndpoint(cliId, draft);
  });

  ipcMain.handle('cli:getQuota', async (_ev, cliId: string, force = false) => {
    return quotas.getQuota(cliId, force);
  });

  ipcMain.handle('cli:scanModels', async (_ev, cliId: string, draft?: Partial<CliUserConfig>) => {
    return scanCliModels(cliId, draft);
  });

  ipcMain.handle('cli:saveConfig', (_ev, cliId: string, cfg: CliUserConfig) => {
    const st = store.update((s) => {
      s.cliConfigs[cliId] = cfg;
      const activeId = s.activePresetId || 'preset-smart-default';
      const targetPreset = (s.cliPresets || []).find((p) => p.id === activeId);
      if (targetPreset && targetPreset.kind === 'custom') {
        targetPreset.cliSnapshots = {
          ...(targetPreset.cliSnapshots || {}),
          [cliId]: {
            enabled: Boolean(cfg.enabled),
            defaultModel: cfg.defaultModel || '',
            reasoningEffort: cfg.reasoningEffort,
            roleWeights: cfg.roleWeights ? { ...cfg.roleWeights } : undefined,
            roles: cfg.roles ? [...cfg.roles] : undefined
          }
        };
        targetPreset.updatedAt = new Date().toISOString();
      }
    });
    broadcast('state:changed', st);
    scheduleBriefAutoSync(2500);
    return st;
  });

  ipcMain.handle(
    'app:applyMuseDesktopIcon',
    async (_ev, payload?: { pngDataUrl?: string; avatarUrl?: string }) => {
      try {
        const { pngPath, icoPath } = getCustomIconPaths();
        let pngBuf: Buffer | null = null;

        if (payload?.pngDataUrl && payload.pngDataUrl.startsWith('data:image/png;base64,')) {
          const b64 = payload.pngDataUrl.slice('data:image/png;base64,'.length);
          pngBuf = Buffer.from(b64, 'base64');
          fs.writeFileSync(pngPath, pngBuf);
        } else {
          const rawUrl = (payload?.avatarUrl || store.getState().muse.avatarUrl || '').trim();
          if (!rawUrl) {
            return { ok: false, message: '当前没有可用的 Muse 形象，请先同步账号形象' };
          }
          const tmpSrc = path.join(path.dirname(pngPath), 'custom-muse-icon-src.bin');
          if (rawUrl.startsWith('data:image/')) {
            const commaIdx = rawUrl.indexOf(',');
            if (commaIdx === -1) return { ok: false, message: '无效的图片数据' };
            fs.writeFileSync(tmpSrc, Buffer.from(rawUrl.slice(commaIdx + 1), 'base64'));
          } else if (/^https?:\/\//i.test(rawUrl)) {
            const resp = await fetch(rawUrl);
            if (!resp.ok) return { ok: false, message: `下载 Muse 形象失败 (HTTP ${resp.status})` };
            const arr = Buffer.from(await resp.arrayBuffer());
            fs.writeFileSync(tmpSrc, arr);
          } else {
            return { ok: false, message: '暂不支持当前 Muse 形象地址格式' };
          }
          const clipped = await clipImageFileToSquirclePng(tmpSrc, pngPath);
          try {
            fs.unlinkSync(tmpSrc);
          } catch {
            // ignore
          }
          if (!clipped) {
            return { ok: false, message: '裁剪 Muse 形象为图标失败（视频格式请稍后再试）' };
          }
          pngBuf = fs.readFileSync(pngPath);
        }

        const icoBuf = wrapPngAsIco(pngBuf);
        fs.writeFileSync(icoPath, icoBuf);
        applyLiveAppIcon(pngPath);
        const updatedShortcuts = await updateWindowsShortcutsIcon(icoPath);
        return {
          ok: true,
          message:
            updatedShortcuts > 0
              ? `已将当前 Muse 形象设为应用图标，并同步更新了 ${updatedShortcuts} 个桌面/开始菜单快捷方式`
              : '已将当前 Muse 形象设为窗口与托盘图标（未找到桌面快捷方式，重新安装或创建快捷方式后即可生效）'
        };
      } catch (err) {
        return {
          ok: false,
          message: `生成桌面图标失败：${err instanceof Error ? err.message : String(err)}`
        };
      }
    }
  );

  ipcMain.handle('app:resetDesktopIcon', async () => {
    try {
      const { pngPath, icoPath } = getCustomIconPaths();
      if (fs.existsSync(pngPath)) fs.unlinkSync(pngPath);
      if (fs.existsSync(icoPath)) fs.unlinkSync(icoPath);
      const defaultIcon = resolveDefaultAppIconPath();
      if (defaultIcon) {
        applyLiveAppIcon(defaultIcon);
        await updateWindowsShortcutsIcon(defaultIcon);
      }
      return { ok: true, message: '已恢复 MuseDeck 默认图标' };
    } catch (err) {
      return {
        ok: false,
        message: `恢复默认图标失败：${err instanceof Error ? err.message : String(err)}`
      };
    }
  });

  ipcMain.handle(
    'project:create',
    (
      _ev,
      input: { name: string; description?: string; repoPath?: string; createdBy?: 'user' | 'muse' }
    ) => {
      const proj = store.addProject({
        name: input.name,
        description: input.description,
        repoPath: input.repoPath,
        createdBy: input.createdBy || 'user'
      });
      broadcast('state:changed', store.getState());
      return proj;
    }
  );

  ipcMain.handle(
    'project:update',
    (
      _ev,
      id: string,
      patch: { name?: string; description?: string; repoPath?: string; allowedClis?: string[] | null }
    ) => {
      store.updateProject(id, patch);
      const st = store.getState();
      broadcast('state:changed', st);
      return st;
    }
  );

  ipcMain.handle('project:delete', (_ev, id: string) => {
    store.deleteProject(id);
    const st = store.getState();
    broadcast('state:changed', st);
    return st;
  });

  ipcMain.handle('sessions:scanLocal', (_ev, repoPath?: string) => {
    return scanLocalCliSessions(repoPath);
  });

  ipcMain.handle(
    'sessions:importLocal',
    (
      _ev,
      items: Array<{
        cliId: CliId;
        externalSessionId: string;
        filePath: string;
        cwd: string;
        title: string;
      }>,
      targetProjectId?: string
    ) => {
      let importedCount = 0;
      for (const item of items || []) {
        const parsed = readLocalCliSessionMessages(item.cliId, item.filePath);
        if (!parsed.meta || parsed.messages.length === 0) continue;

        let projId = targetProjectId;
        if (!projId) {
          const existingByPath = item.cwd
            ? store
                .getState()
                .projects.find(
                  (p) =>
                    p.repoPath.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() ===
                    item.cwd.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
                )
            : undefined;
          if (existingByPath) {
            projId = existingByPath.id;
          } else if (item.cwd) {
            const created = store.addProject({
              name: path.basename(item.cwd) || parsed.meta.projectGuessName,
              description: `从本地 ${item.cliId} 历史会话自动归类导入`,
              repoPath: item.cwd,
              createdBy: 'user'
            });
            projId = created.id;
          } else {
            projId = store.getState().projects[0]?.id || 'proj-default';
          }
        }

        const already = (store.getState().sessions || []).find(
          (s) => s.projectId === projId && s.externalSessionId === item.externalSessionId
        );
        if (already) continue;

        const now = new Date().toISOString();
        const sessionId = `sess-${crypto.randomBytes(4).toString('hex')}`;
        store.update((s) => {
          if (!Array.isArray(s.sessions)) s.sessions = [];
          s.sessions.unshift({
            id: sessionId,
            projectId: projId!,
            cliId: item.cliId,
            title: item.title || parsed.meta!.title,
            externalSessionId: item.externalSessionId,
            source: 'imported',
            createdAt: parsed.messages[0]?.timestamp || now,
            updatedAt: parsed.meta!.updatedAt || now
          });
        });

        for (const msg of parsed.messages.slice(-40)) {
          store.addMessage({
            projectId: projId!,
            sessionId,
            source: msg.role === 'user' ? 'user' : 'cli',
            agentId: item.cliId,
            role: msg.role === 'user' ? 'directive' : 'output',
            title: msg.role === 'user' ? '本地历史提问（已导入）' : `${item.cliId} 历史回复`,
            content: msg.content,
            status: 'done'
          });
        }
        importedCount += 1;
      }
      const st = store.getState();
      broadcast('state:changed', st);
      return { state: st, importedCount };
    }
  );

  ipcMain.handle('sessions:create', (_ev, projectId: string, cliId: CliId, title?: string) => {
    const now = new Date().toISOString();
    const session = {
      id: `sess-${crypto.randomBytes(4).toString('hex')}`,
      projectId,
      cliId,
      title: (title || '').trim() || `新对话 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`,
      source: 'local' as const,
      createdAt: now,
      updatedAt: now
    };
    const st = store.update((s) => {
      if (!Array.isArray(s.sessions)) s.sessions = [];
      s.sessions.unshift(session);
    });
    broadcast('state:changed', st);
    return { state: st, session };
  });

  ipcMain.handle('benchmarks:get', () => benchmarks.getCache());
  ipcMain.handle('benchmarks:refresh', async () => {
    const st = store.getState();
    const baseUrl = (tunnel?.getStatus().url || st.controlApi.tunnelUrl || '')
      .trim()
      .replace(/\/+$/, '');
    if (baseUrl) {
      const prompt = buildMuseBenchmarkFetchPrompt(baseUrl, st.controlApi.token);
      const sent = await sendTextToMuseChat(prompt);
      if (sent.ok) {
        return {
          ...benchmarks.getCache(),
          cloudSyncRequested: true,
          cloudMessage:
            '✨ 已委托海外云端 Muse 联网抓取最新 LMArena / Artificial Analysis / SWE-bench 榜单，约 5~15 秒后此处将自动刷新！'
        };
      }
    }
    const data = await benchmarks.refresh(true);
    scheduleBriefAutoSync(1800);
    return data;
  });

  ipcMain.handle('shell:openPath', async (_ev, targetPath: string) => {
    if (!targetPath || !fs.existsSync(targetPath)) return false;
    await shell.openPath(targetPath);
    return true;
  });

  ipcMain.handle('dialog:pickDirectory', async () => {
    if (!mainWindow) return '';
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory']
    });
    return res.canceled ? '' : res.filePaths[0] || '';
  });

  ipcMain.handle('dialog:pickFile', async (_ev, options?: { title?: string }) => {
    if (!mainWindow) return '';
    const res = await dialog.showOpenDialog(mainWindow, {
      title: options?.title || '选择文件',
      properties: ['openFile', 'showHiddenFiles']
    });
    return res.canceled ? '' : res.filePaths[0] || '';
  });

  ipcMain.handle('task:dispatch', async (_ev, req: DispatchRequest) => {
    return runner.dispatch(req);
  });

  ipcMain.handle('task:cancel', (_ev, taskId: string) => {
    return runner.cancel(taskId);
  });

  ipcMain.handle('muse:getBrief', async () => {
    const clis = await scanLocalClis(store.getState());
    return buildMuseBrief(store.getState(), clis, benchmarks?.getCache().digest);
  });

  ipcMain.handle('feishu:status', () => feishu.getStatus());

  ipcMain.handle('feishu:checkSetup', async (_ev, rawAppId?: string, rawAppSecret?: string) => {
    const st = store.getState();
    const appId = (rawAppId ?? st.feishu.appId ?? '').trim();
    const appSecret = (rawAppSecret ?? st.feishu.appSecret ?? '').trim();
    const wsStatus = feishu.getStatus();
    const isSameConnectedApp = Boolean(
      appId && appId === st.feishu.appId && (!wsStatus.connectedAppId || wsStatus.connectedAppId === appId)
    );
    const wsConnected = isSameConnectedApp && wsStatus.state === 'connected';
    const messageVerified = Boolean(
      isSameConnectedApp && st.feishu.verified && st.feishu.verifiedAppId === appId
    );

    if (!appId || !appSecret) {
      return {
        hasCredentials: false,
        credentialsValid: false,
        botEnabled: false,
        wsConnected,
        messageVerified
      };
    }

    try {
      const tokenResp = await fetch(
        'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
          signal: AbortSignal.timeout(7000)
        }
      );
      const tokenJson = (await tokenResp.json()) as {
        code?: number;
        msg?: string;
        tenant_access_token?: string;
      };
      if (tokenJson.code !== 0 || !tokenJson.tenant_access_token) {
        return {
          hasCredentials: true,
          credentialsValid: false,
          botEnabled: false,
          wsConnected,
          messageVerified,
          error: tokenJson.msg || `凭证校验失败 (code=${tokenJson.code})`
        };
      }

      // Probe Bot Info API to verify "机器人" capability is added and app is published
      let botEnabled = false;
      let botName: string | undefined;
      try {
        const botResp = await fetch('https://open.feishu.cn/open-apis/bot/v3/info', {
          headers: { Authorization: `Bearer ${tokenJson.tenant_access_token}` },
          signal: AbortSignal.timeout(7000)
        });
        const botJson = (await botResp.json()) as {
          code?: number;
          bot?: { app_name?: string; open_id?: string };
        };
        if (botJson.code === 0 && botJson.bot?.open_id) {
          botEnabled = true;
          botName = botJson.bot.app_name;
        }
      } catch {
        // bot info probe optional
      }

      return {
        hasCredentials: true,
        credentialsValid: true,
        botEnabled,
        botName,
        wsConnected,
        messageVerified
      };
    } catch (err) {
      return {
        hasCredentials: true,
        credentialsValid: false,
        botEnabled: false,
        wsConnected,
        messageVerified,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  });

  ipcMain.handle('feishu:connect', async (_ev, appId: string, appSecret: string) => {
    return feishu.connect(appId, appSecret);
  });

  ipcMain.handle('feishu:disconnect', () => {
    feishu.disconnect();
    return feishu.getStatus();
  });

  ipcMain.handle('feishu:resetVerification', () => {
    return feishu.resetVerification();
  });

  ipcMain.handle('muse:clearProactiveUnread', () => {
    const st = store.update((s) => {
      s.muse.unreadProactiveCount = 0;
    });
    broadcast('state:changed', st);
    return st;
  });

  const mutateOpenQuestionInternal = async (payload: {
    action: 'add' | 'resolve' | 'reopen' | 'delete' | 'ask_muse';
    id?: string;
    question?: string;
    context?: string;
    projectId?: string;
    projectName?: string;
    resolution?: string;
  }) => {
      const nowIso = new Date().toISOString();
      if (payload.action === 'ask_muse' && payload.id) {
        const q = (store.getState().openQuestions || []).find((item) => item.id === payload.id);
        if (q) {
          store.update((s) => {
            const target = (s.openQuestions || []).find((item) => item.id === payload.id);
            if (target) target.lastAskedAt = nowIso;
          });
          broadcast('state:changed', store.getState());
          const prompt = `【探讨未决议题 ${q.id}】我们之前留有一个待定问题：「${q.question}」${
            q.context ? `\n背景说明：${q.context}` : ''
          }\n请发挥你的云端联网搜索与深度思考能力，帮我检索最新实践或对比利弊，给出你的倾向建议帮我拍板（若得出明确参考资料也可调用 /api/v1/research/save 落盘）。`;
          await sendTextToMuseChat(prompt);
        }
        return store.getState();
      }

      const next = store.update((s) => {
        const list = Array.isArray(s.openQuestions) ? [...s.openQuestions] : [];
        if (payload.action === 'delete' && payload.id) {
          s.openQuestions = list.filter((item) => item.id !== payload.id);
        } else if ((payload.action === 'resolve' || payload.action === 'reopen') && payload.id) {
          const target = list.find((item) => item.id === payload.id);
          if (target) {
            target.status = payload.action === 'resolve' ? 'resolved' : 'open';
            if (payload.resolution !== undefined) target.resolution = payload.resolution;
            target.updatedAt = nowIso;
          }
          s.openQuestions = list;
        } else if (payload.action === 'add' && payload.question?.trim()) {
          const proj = payload.projectId
            ? s.projects.find((p) => p.id === payload.projectId)
            : undefined;
          list.unshift({
            id: `q-${Date.now().toString(36).slice(-5)}`,
            projectId: proj?.id || payload.projectId,
            projectName: proj?.name || payload.projectName,
            question: payload.question.trim(),
            context: payload.context?.trim() || undefined,
            status: 'open',
            source: 'user',
            createdAt: nowIso,
            updatedAt: nowIso
          });
          s.openQuestions = list.slice(0, 100);
        }
      });
      broadcast('state:changed', next);
      return next;
    };
  mutateOpenQuestionBridge = (raw) =>
    mutateOpenQuestionInternal(
      raw as {
        action: 'add' | 'resolve' | 'reopen' | 'delete' | 'ask_muse';
        id?: string;
        question?: string;
        context?: string;
        projectId?: string;
        projectName?: string;
        resolution?: string;
      }
    );
  ipcMain.handle('questions:mutate', (_ev, payload) => mutateOpenQuestionInternal(payload));

  // Mobile Direct Workbench (/m PWA) pairing & device management IPCs
  ipcMain.handle('mobile:getPairingInfo', async (_ev, options?: { regenerate?: boolean }) => {
    if (!controlServer?.mobileHub) {
      return {
        ok: false,
        code: '',
        pin: '',
        expiresAt: '',
        publicUrl: '',
        lanUrl: '',
        lanIps: [],
        allowLanAccess: false,
        primaryPairUrl: '',
        lanPairUrl: '',
        qrSvgDataUrl: '',
        lanQrSvgDataUrl: '',
        onlineClients: 0,
        pairedDevices: []
      };
    }
    return controlServer.mobileHub.getPairingInfo(options);
  });

  ipcMain.handle(
    'mobile:updateConfig',
    (
      _ev,
      patch: {
        preferredMode?: import('./store').MobileAccessMode;
        enabled?: boolean;
        customPasscode?: string;
      }
    ) => {
      const st = store.update((s) => {
        if (!s.mobile) {
          s.mobile = { preferredMode: 'mobile_web', enabled: true, pairedDevices: [] };
        }
        if (patch.preferredMode) s.mobile.preferredMode = patch.preferredMode;
        if (patch.enabled !== undefined) s.mobile.enabled = Boolean(patch.enabled);
        if (patch.customPasscode !== undefined) {
          s.mobile.customPasscode = String(patch.customPasscode || '').trim().slice(0, 32);
        }
      });
      broadcast('state:changed', st);
      return st;
    }
  );

  ipcMain.handle(
    'artifacts:sendToCli',
    async (
      _ev,
      payload: {
        kind: 'space' | 'md';
        id: string;
        projectId?: string;
        agentId: string;
        instruction?: string;
      }
    ) => {
      const st = store.getState();
      const cliCfg = st.cliConfigs[payload.agentId];
      if (!cliCfg || !cliCfg.enabled) {
        return { ok: false, message: `CLI「${payload.agentId}」未启用，请先在 CLI 雷达里开启` };
      }

      const proj =
        st.projects.find((p) => p.id === payload.projectId) ||
        st.projects.find((p) => p.id === 'proj-default') ||
        st.projects[0];
      if (!proj) {
        return { ok: false, message: '未找到可用项目组' };
      }

      let srcPath = '';
      let title = '';
      let ext = '.md';
      let kindLabel = 'Markdown 文档';
      if (payload.kind === 'space') {
        const sp = spaces?.getSpace(payload.id);
        if (!sp || !fs.existsSync(sp.htmlPath)) {
          return { ok: false, message: '未找到该交互空间 HTML 文件' };
        }
        srcPath = sp.htmlPath;
        title = sp.title;
        ext = '.html';
        kindLabel = '交互式 HTML 空间';
      } else {
        const doc = mdDocs?.getDoc(payload.id);
        if (!doc || !fs.existsSync(doc.mdPath)) {
          return { ok: false, message: '未找到该 Markdown 文档文件' };
        }
        srcPath = doc.mdPath;
        title = doc.title;
        ext = '.md';
        kindLabel = 'Markdown 文档';
      }

      const safeSlug = (title || payload.id)
        .replace(/[\\/:*?"<>|\r\n]+/g, '_')
        .replace(/\s+/g, '-')
        .slice(0, 60);
      const ctxDir = path.join(proj.repoPath || process.cwd(), '.musedeck', 'context');
      let stagedPath = srcPath;
      try {
        fs.mkdirSync(ctxDir, { recursive: true });
        stagedPath = path.join(ctxDir, `${safeSlug || payload.id}${ext}`);
        fs.copyFileSync(srcPath, stagedPath);
      } catch {
        stagedPath = srcPath;
      }

      const userInstruction =
        (payload.instruction || '').trim() ||
        (payload.kind === 'space'
          ? '请先完整阅读这份 Muse 生成的交互式 HTML 空间文件，理解其中的结构、逻辑与要点，并按需要帮我整合、改造或继续开发。'
          : '请先完整阅读这份 Muse 生成的 Markdown 文档，理解核心方案与结论，并基于此在当前项目中落实执行。');

      const fullPrompt = `【来自 Muse 的${kindLabel}上下文（已同步至项目目录）】\n- 文件标题：《${title}》\n- 本地路径：${stagedPath}\n\n${userInstruction}`;

      const task = await runner.dispatch({
        projectId: proj.id,
        agentId: payload.agentId,
        prompt: fullPrompt,
        source: 'user',
        repoPath: proj.repoPath
      });
      workflow.onTaskDispatched(task, fullPrompt, 'user');
      pushMuseActivityStep({
        key: `dispatch:${task.taskId}`,
        kind: 'dispatch',
        label: `已将《${title.slice(0, 28)}》传给 ${payload.agentId}`,
        detail: `已同步至 ${stagedPath}`,
        status: 'done'
      });
      pushMuseActivityStep({
        key: `cli:${task.taskId}`,
        kind: 'cli_wait',
        label: `正在等待 ${payload.agentId} 读取文件并返回报告...`,
        detail: `项目《${proj.name}》`,
        status: 'running'
      });

      return {
        ok: true,
        stagedPath,
        taskId: task.taskId,
        message: `已把《${title}》同步到项目 .musedeck/context/ 并派发给 ${payload.agentId}！`
      };
    }
  );

  ipcMain.handle('mobile:revokeDevice', (_ev, deviceId: string) => {
    controlServer?.mobileHub.disconnectDevice(deviceId);
    const st = store.update((s) => {
      if (!s.mobile) return;
      s.mobile.pairedDevices = (s.mobile.pairedDevices || []).filter((d) => d.id !== deviceId);
    });
    broadcast('state:changed', st);
    return st;
  });

  ipcMain.handle('research:delete', (_ev, id: string) => {
    const next = store.update((s) => {
      s.researchNotes = (s.researchNotes || []).filter((n) => n.id !== id);
    });
    broadcast('state:changed', next);
    return next;
  });

  ipcMain.handle('browser:getExtensionStatus', () => {
    return detectMuseChromeExtension();
  });

  ipcMain.handle('browser:launchExtensionHost', async (_ev, openStore = false) => {
    return launchMuseExtensionHost(Boolean(openStore));
  });

  ipcMain.handle('browser:openLocalControlled', (_ev, url?: string) => {
    return localBrowser.showWindow(url);
  });

  ipcMain.handle('app:getWhatsNew', () => {
    const cur = app.getVersion();
    const st = store.getState();
    const shouldShow = Boolean(st.onboardingCompleted && st.lastSeenAppVersion !== cur);
    const info = resolveWhatsNewForVersion(cur);
    return {
      currentVersion: cur,
      shouldShow,
      title: info.title,
      highlights: info.highlights
    };
  });

  ipcMain.handle('app:ackWhatsNew', () => {
    const st = store.update((s) => {
      s.lastSeenAppVersion = app.getVersion();
    });
    broadcast('state:changed', st);
    return st;
  });

  ipcMain.handle('app:checkUpdate', async () => {
    return checkAppUpdate(app.getVersion());
  });

  ipcMain.handle(
    'app:downloadUpdate',
    async (_ev, payload: { downloadUrl: string; version: string; highlights?: string[] }) => {
      return downloadAndInstallUpdate({
        downloadUrl: payload.downloadUrl,
        version: payload.version,
        highlights: payload.highlights,
        onProgress: (prog) => {
          broadcast('app:updateProgress', prog);
        },
        onBeforeQuitAndInstall: () => {
          isQuitting = true;
          app.quit();
        }
      });
    }
  );

  const ensureFeishuConsoleWc = async (): Promise<Electron.WebContents> => {
    if (
      activeEmbedded === 'feishu' &&
      embeddedViews.feishu &&
      !embeddedViews.feishu.webContents.isDestroyed()
    ) {
      return embeddedViews.feishu.webContents;
    }
    if (!feishuPopupWin || feishuPopupWin.isDestroyed()) {
      const feishuSes = session.fromPartition('persist:fmc-feishu');
      feishuPopupWin = new BrowserWindow({
        width: 1080,
        height: 760,
        title: 'MuseDeck · 飞书开放平台受控窗口（本地隐私脱敏护盾已开启 · 密钥零外泄）',
        autoHideMenuBar: true,
        webPreferences: {
          session: feishuSes,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true
        }
      });
      const chromeUa = feishuPopupWin.webContents.getUserAgent().replace(/Electron\/[\d.]+ /, '');
      feishuPopupWin.webContents.setUserAgent(chromeUa);
      feishuPopupWin.webContents.setWindowOpenHandler(({ url }) => {
        if (
          /^https:\/\/open\.feishu\.cn\/app(\/|$|\?)/i.test(url) ||
          /^https:\/\/(accounts|passport)\.feishu\.cn\//i.test(url)
        ) {
          void feishuPopupWin?.webContents.loadURL(url);
        }
        return { action: 'deny' };
      });
      feishuPopupWin.on('closed', () => {
        feishuSpotlight?.detach();
        feishuPopupWin = null;
      });
      await feishuPopupWin.loadURL('https://open.feishu.cn/app');
    } else {
      feishuPopupWin.show();
      feishuPopupWin.focus();
    }
    return feishuPopupWin.webContents;
  };

  ipcMain.handle(
    'autopilot:feishu',
    async (
      _ev,
      params?: { botName?: string; botDesc?: string; existingAppId?: string }
    ) => {
      const targetWc = await ensureFeishuConsoleWc();
      const urlAppId = targetWc.getURL().match(/\/app\/(cli_[a-zA-Z0-9]+)/)?.[1] || '';
      if (urlAppId !== store.getState().feishu.appId) {
        syncDetectedFeishuAppId(urlAppId);
      }
      return runFeishuLocalAutoPilot({
        wc: targetWc,
        botName: params?.botName,
        botDesc: params?.botDesc,
        existingAppId: urlAppId || undefined,
        onProgress: (msg) => {
          broadcast('autopilot:feishuProgress', { message: msg });
        },
        onCredentialsReady: async (extractedAppId, extractedSecret) => {
          const status = await feishu.connect(extractedAppId, extractedSecret);
          return status.state === 'connected';
        }
      });
    }
  );

  ipcMain.handle(
    'autopilot:museFeishu',
    async (_ev, params?: { botName?: string; botDesc?: string }) => {
      const st = store.getState();
      const baseUrl = (tunnel?.getStatus().url || st.controlApi.tunnelUrl || '')
        .trim()
        .replace(/\/+$/, '');
      if (!baseUrl) {
        return {
          ok: false,
          needTunnel: true,
          message: '请先开启公网 443 隧道（Tailscale / Serveo）并完成 Muse 站点授权，随后即可让 Muse 智能接管配置！'
        };
      }

      const targetWc = await ensureFeishuConsoleWc();
      if (!targetWc.getURL().includes('open.feishu.cn')) {
        await targetWc.loadURL('https://open.feishu.cn/app');
        await new Promise((r) => setTimeout(r, 1500));
      }

      const loginState = (await targetWc
        .executeJavaScript(
          `(() => {
            const href = location.href;
            const txt = document.body?.innerText || '';
            const onPassport = href.includes('accounts.feishu.cn') || href.includes('passport.feishu.cn');
            const loggedIn = !onPassport && (txt.includes('企业自建应用') || txt.includes('凭证与基础信息') || txt.includes('添加应用能力') || /\\/app\\/cli_[a-zA-Z0-9]+/.test(href));
            return { loggedIn };
          })()`,
          true
        )
        .catch(() => ({ loggedIn: false }))) as { loggedIn: boolean };

      if (!loginState.loggedIn) {
        return {
          ok: false,
          needLogin: true,
          message:
            '已在窗口中打开飞书开放平台，请先用手机飞书扫码登录（确认右上角企业与手机一致），进入后台后再点一次「🤖 让 Muse 智能接管配置」！'
        };
      }

      // Immediately clear old bot credentials & disconnect old WS if creating a new app or viewing a different app!
      const urlAppId = targetWc.getURL().match(/\/app\/(cli_[a-zA-Z0-9]+)/)?.[1] || '';
      if (urlAppId !== store.getState().feishu.appId) {
        syncDetectedFeishuAppId(urlAppId);
      }

      localBrowser.bindFeishuWebContents(
        targetWc,
        async (extractedAppId, extractedSecret) => {
          const status = await feishu.connect(extractedAppId, extractedSecret);
          return status.state === 'connected';
        },
        (msg) => {
          broadcast('autopilot:feishuProgress', { message: msg });
        },
        (newAppId) => {
          syncDetectedFeishuAppId(newAppId);
        }
      );

      await syncLatestBriefToMuse(false);
      const botName = (params?.botName || 'MuseDeck').trim() || 'MuseDeck';
      const botDesc = (params?.botDesc || 'MuseDeck 本地多智能体调度助手').trim();

      const coPilotPrompt = `【飞书后台可视化导航代配任务（本地隐私护盾已开启）】
用户已在 MuseDeck 本地受控飞书窗口（target: "feishu"）完成扫码登录。请你通过本地接口完成飞书机器人后台的配置并校验每一步返回的快照。
🔒 隐私安全说明：所有应用密钥与敏感字段已由 MuseDeck 本地隐私护盾脱敏为 [REDACTED]，且本地长连接绑定由内核自己在后台完成，**你全程不需要、也严禁读取任何密钥、密码或敏感凭证**！

请携带 \`Authorization: Bearer ${st.controlApi.token}\` 优先按顺序调用以下组合动作（每一步都会返回脱敏后的实时页面 \`snapshot\`；若某一步因企业特殊弹窗返回 \`ok: false\`，你再对照 \`snapshot.elements\` 调用 \`POST ${baseUrl}/api/v1/browser/act\` 点击/填写对应按钮处理即可）：
1. \`POST ${baseUrl}/api/v1/browser/feishu-assist\` Body \`{"op": "create_or_enter_app", "botName": ${JSON.stringify(botName)}, "botDesc": ${JSON.stringify(botDesc)}}\` —— 自动创建或进入自建应用后台；
2. \`POST ${baseUrl}/api/v1/browser/feishu-assist\` Body \`{"op": "add_bot_capability"}\` —— 为该应用开启「机器人」能力；
3. \`POST ${baseUrl}/api/v1/browser/feishu-assist\` Body \`{"op": "fill_permission_json"}\` —— 自动批量写入并提交开通 7 项消息与表情权限；
4. \`POST ${baseUrl}/api/v1/browser/feishu-assist\` Body \`{"op": "sync_local_bridge"}\` —— 触发 MuseDeck 本机内核自己在后台绑定凭证并建立飞书长连接（不向你返回任何密钥）；
5. \`POST ${baseUrl}/api/v1/browser/feishu-assist\` Body \`{"op": "configure_events"}\` —— 开启「使用长连接接收事件」并订阅 \`im.message.receive_v1\`；
6. \`POST ${baseUrl}/api/v1/browser/feishu-assist\` Body \`{"op": "prepare_version"}\` —— 进入版本页填好 \`1.0.0\` 草稿，完成后简短通知用户在飞书窗口点击「保存 → 申请线上发布」即可！`;

      broadcast('autopilot:feishuProgress', {
        message: '🤖 已将飞书界面导航任务交由 Muse 智能接管（本地隐私脱敏护盾已开启，Muse 零接触密钥）...'
      });
      const sent = await sendTextToMuseChat(coPilotPrompt);
      return sent.ok
        ? {
            ok: true,
            message:
              '🤖 Muse 已开始智能接管飞书后台配置！你可直接观察飞书窗口中的实时绿框操作（所有密钥均由本机底层自动脱敏托管，Muse 零接触任何隐私凭证）。'
          }
        : sent;
    }
  );

  ipcMain.handle('feishu:sendTest', async (_ev, text: string) => {
    const chatId = store.getState().feishu.lastChatId || '';
    if (!chatId) return false;
    return feishu.sendText(chatId, text);
  });

  // Built-in Embedded Tailscale, Serveo 443, Cloudflare & Custom VPS SSH Reverse Tunnel controls
  ipcMain.handle('tunnel:status', () => tunnel.getStatus());
  ipcMain.handle('tunnel:startTailscale', async () => tunnel.startTailscale());
  ipcMain.handle('tunnel:startServeo', async () => tunnel.startServeo());
  ipcMain.handle('tunnel:start', async () => tunnel.start());
  ipcMain.handle('tunnel:startSsh', async (_ev, cfg?: Record<string, unknown>) =>
    tunnel.startSsh(cfg as Partial<import('./store').SshTunnelConfig>)
  );
  ipcMain.handle('tunnel:verifyPublicUrl', async (_ev, targetUrl?: string) =>
    tunnel.verifyPublicEndpoint(targetUrl)
  );
  ipcMain.handle('tunnel:stop', () => tunnel.stop());
  ipcMain.handle('shell:openExternal', async (_ev, url: string) => {
    if (url && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
      return true;
    }
    return false;
  });

  // Embedded Chromium WebContentsView controls
  ipcMain.handle(
    'browser:show',
    (
      _ev,
      target: 'feishu' | 'muse',
      bounds: { x: number; y: number; width: number; height: number },
      url?: string
    ) => {
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      if (activeEmbedded && activeEmbedded !== target) {
        hideAllEmbeddedViews();
      }
      const view = ensureEmbeddedView(target, url);
      if (activeEmbedded !== target) {
        mainWindow.contentView.addChildView(view);
        activeEmbedded = target;
      }
      view.setBounds({
        x: Math.max(0, Math.round(bounds.x)),
        y: Math.max(0, Math.round(bounds.y)),
        width: Math.max(100, Math.round(bounds.width)),
        height: Math.max(100, Math.round(bounds.height))
      });
      if (target === 'feishu') {
        feishuSpotlight?.attach(view.webContents);
      }
      return true;
    }
  );

  ipcMain.handle('browser:hideAll', () => {
    hideAllEmbeddedViews();
    return true;
  });

  ipcMain.handle('browser:navigate', (_ev, target: 'feishu' | 'muse', url: string) => {
    const v = embeddedViews[target];
    if (v && url.trim()) {
      const normalized = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
      void v.webContents.loadURL(normalized);
      return true;
    }
    return false;
  });

  ipcMain.handle('browser:reload', (_ev, target: 'feishu' | 'muse') => {
    embeddedViews[target]?.webContents.reload();
    return true;
  });

  ipcMain.handle('browser:goBack', (_ev, target: 'feishu' | 'muse') => {
    const v = embeddedViews[target];
    if (v && v.webContents.navigationHistory.canGoBack()) {
      v.webContents.navigationHistory.goBack();
      return true;
    }
    return false;
  });

  ipcMain.handle('profile:update', (_ev, patch: Partial<UserProfileConfig>) => {
    const st = store.update((s) => {
      s.userProfile = {
        profession: '',
        purposes: [],
        ...(s.userProfile || {}),
        ...patch
      };
    });
    broadcast('state:changed', st);
    scheduleBriefAutoSync(2500);
    return st;
  });

  ipcMain.handle(
    'cli:recommendRoles',
    async (_ev, mode: 'muse' | 'preset', profilePatch?: Partial<UserProfileConfig>) => {
      if (profilePatch) {
        store.update((s) => {
          s.userProfile = {
            profession: '',
            purposes: [],
            ...(s.userProfile || {}),
            ...profilePatch
          };
        });
      }
      const curState = store.getState();
      const profile: UserProfileConfig = curState.userProfile || { profession: '', purposes: [] };
      const clis = await getFastClis(curState);

      if (mode === 'preset') {
        const plan = computeSmartRoleRecommendations(profile, clis);
        const nextSt = store.update((s) => {
          const reasonsMap: Record<string, string> = { ...(s.userProfile?.cliReasons || {}) };
          for (const rec of plan.recommendations) {
            const prev = s.cliConfigs[rec.cliId] || {
              enabled: true,
              authMode: 'oauth' as const,
              apiKey: '',
              baseUrl: '',
              defaultModel: '',
              extraArgs: ''
            };
            const activeRoles = Object.entries(rec.roleWeights)
              .filter(([, w]) => w > 0)
              .map(([r]) => r);
            s.cliConfigs[rec.cliId] = {
              ...prev,
              enabled: true,
              defaultModel: rec.defaultModel || prev.defaultModel,
              reasoningEffort: rec.reasoningEffort || prev.reasoningEffort || 'medium',
              roleWeights: rec.roleWeights,
              roles: activeRoles
            };
            reasonsMap[rec.cliId] = rec.reason;
          }
          s.workflow.decisionWeights = plan.decisionWeights;
          s.userProfile = {
            ...profile,
            recommendedAt: new Date().toISOString(),
            lastRecommendationSource: 'preset',
            lastRecommendationSummary: plan.summary,
            cliReasons: reasonsMap
          };
          // Save into active fixed group, or auto-create a dedicated fixed group (keep Smart Group pure!)
          const presets = Array.isArray(s.cliPresets) ? s.cliPresets : [];
          const activeId = s.activePresetId || 'preset-smart-default';
          const snaps: Record<string, CliPresetCliSnapshot> = {};
          for (const [cid, c] of Object.entries(s.cliConfigs)) {
            snaps[cid] = {
              enabled: Boolean(c.enabled),
              defaultModel: c.defaultModel || '',
              reasoningEffort: c.reasoningEffort,
              roleWeights: c.roleWeights ? { ...c.roleWeights } : undefined,
              roles: c.roles ? [...c.roles] : undefined
            };
          }
          const activeObj = presets.find((p) => p.id === activeId);
          if (activeObj && activeObj.kind === 'custom') {
            activeObj.cliSnapshots = snaps;
            activeObj.dispatchPolicy = 'strict_custom';
            activeObj.decisionWeights = { ...plan.decisionWeights };
            activeObj.updatedAt = new Date().toISOString();
          } else {
            const fixedName = `${(profile.profession || '智能推荐').slice(0, 10)}固定组`;
            let fixedGrp = presets.find((p) => p.kind === 'custom' && p.name === fixedName);
            if (!fixedGrp) {
              fixedGrp = {
                id: `preset-${crypto.randomBytes(4).toString('hex')}`,
                name: fixedName,
                kind: 'custom',
                dispatchPolicy: 'strict_custom',
                description: plan.summary,
                decisionWeights: { ...plan.decisionWeights },
                cliSnapshots: snaps,
                updatedAt: new Date().toISOString()
              };
              presets.push(fixedGrp);
            } else {
              fixedGrp.cliSnapshots = snaps;
              fixedGrp.dispatchPolicy = 'strict_custom';
              fixedGrp.decisionWeights = { ...plan.decisionWeights };
              fixedGrp.updatedAt = new Date().toISOString();
            }
            s.cliPresets = presets;
          }
        });
        broadcast('state:changed', nextSt);
        return {
          ok: true,
          mode: 'preset' as const,
          message: plan.summary,
          state: nextSt
        };
      }

      // mode === 'muse': Ask live Muse over HTTP tunnel to tailor & POST /api/v1/clis/apply-recommendations
      const baseUrl = (tunnel?.getStatus().url || curState.controlApi.tunnelUrl || '')
        .trim()
        .replace(/\/+$/, '');
      if (!baseUrl) {
        return {
          ok: false,
          mode: 'muse' as const,
          message:
            '当前尚未开启公网隧道连通 Muse。你可以先去上一步连通 Muse，或直接点击右侧「⚡ 快速套用场景预设推荐」秒级完成配置！'
        };
      }
      await syncLatestBriefToMuse(false);
      const prompt = buildMuseRoleRecommendationPrompt(
        baseUrl,
        curState.controlApi.token,
        profile,
        clis
      );
      const sent = await sendTextToMuseChat(prompt);
      if (!sent.ok) {
        return {
          ok: false,
          mode: 'muse' as const,
          message: `${sent.message}（也可先点击「⚡ 快速套用场景预设推荐」立即生效）`
        };
      }
      return {
        ok: true,
        mode: 'muse' as const,
        message:
          '✨ 已将你的职业与用途发给 Muse！Muse 正在结合各家模型能力为你写入定制职能与权重（约 5~15 秒内下方卡片将自动实时刷新，后续也随时可改）...'
      };
    }
  );

  ipcMain.handle(
    'cli:recommendSingleModelRoles',
    async (_ev, cliId: string, cliName: string, modelId: string, mode: 'muse' | 'preset') => {
      const curState = store.getState();
      const profile = curState.userProfile || { profession: '', purposes: [] };

      if (mode === 'preset') {
        const rec = computeSingleCliModelRecommendation(cliId, cliName, modelId, profile);
        return {
          ok: true,
          mode: 'preset' as const,
          message: `⚡ ${rec.reason}`,
          recommendation: rec
        };
      }

      const baseUrl = (tunnel?.getStatus().url || curState.controlApi.tunnelUrl || '')
        .trim()
        .replace(/\/+$/, '');
      if (!baseUrl) {
        return {
          ok: false,
          mode: 'muse' as const,
          message: '尚未开启公网隧道连通 Muse，可先点击左侧「⚡ 按此模型秒级推荐」立即生成推荐职能！'
        };
      }
      await syncLatestBriefToMuse(false);
      const prompt = buildSingleCliMuseRolePrompt(
        baseUrl,
        curState.controlApi.token,
        cliId,
        cliName,
        modelId,
        profile
      );
      const sent = await sendTextToMuseChat(prompt);
      if (!sent.ok) {
        return {
          ok: false,
          mode: 'muse' as const,
          message: `${sent.message}（可先点击「⚡ 按此模型秒级推荐」立即生成）`
        };
      }
      return {
        ok: true,
        mode: 'muse' as const,
        message: `✨ 已请 Muse 针对新模型「${modelId}」评估专属职能权重（约 5~12 秒内自动回填，你仍可自由微调）...`
      };
    }
  );

  ipcMain.handle(
    'cli:mutatePreset',
    async (
      _ev,
      payload: {
        action: 'activate' | 'save_new' | 'update_current' | 'delete';
        presetId?: string;
        name?: string;
        dispatchPolicy?: 'muse_decide' | 'strict_custom';
        description?: string;
        autoPopulateByGroupName?: boolean;
      }
    ) => {
      const detectedClis =
        payload.action === 'save_new' && payload.autoPopulateByGroupName
          ? await getFastClis(store.getState())
          : [];

      const captureAllSnapshots = (
        configs: Record<string, CliUserConfig>
      ): Record<string, CliPresetCliSnapshot> => {
        const out: Record<string, CliPresetCliSnapshot> = {};
        for (const [cid, cfg] of Object.entries(configs || {})) {
          out[cid] = {
            enabled: Boolean(cfg.enabled),
            defaultModel: cfg.defaultModel || '',
            reasoningEffort: cfg.reasoningEffort,
            roleWeights: cfg.roleWeights ? { ...cfg.roleWeights } : undefined,
            roles: cfg.roles ? [...cfg.roles] : undefined
          };
        }
        return out;
      };

      const applyPresetToState = (s: ReturnType<FmcStore['getState']>, preset: CliPresetGroup) => {
        if (preset.kind === 'smart') {
          // Pure Muse Smart Group:全权由 Muse 决策，不锁定用户默认模型
          if (s.workflow.modelRoutingMode === 'user_default') {
            s.workflow.modelRoutingMode = 'muse_ask';
          }
          return;
        }
        for (const [cid, snap] of Object.entries(preset.cliSnapshots || {})) {
          const prev = s.cliConfigs[cid] || {
            enabled: snap.enabled,
            authMode: 'oauth' as const,
            apiKey: '',
            baseUrl: '',
            defaultModel: '',
            extraArgs: ''
          };
          s.cliConfigs[cid] = {
            ...prev,
            enabled: snap.enabled,
            defaultModel: snap.defaultModel || prev.defaultModel,
            reasoningEffort: snap.reasoningEffort || prev.reasoningEffort,
            roleWeights: snap.roleWeights ? { ...snap.roleWeights } : prev.roleWeights,
            roles: snap.roles ? [...snap.roles] : prev.roles
          };
        }
        if (preset.decisionWeights) {
          s.workflow.decisionWeights = { ...preset.decisionWeights };
        }
        s.workflow.modelRoutingMode = 'user_default';
      };

      const nextSt = store.update((s) => {
        if (!Array.isArray(s.cliPresets) || s.cliPresets.length === 0) {
          s.cliPresets = [
            {
              id: 'preset-smart-default',
              name: 'Muse 智能决策组',
              kind: 'smart',
              dispatchPolicy: 'muse_decide',
              description: '全权交由 Muse 动态挑选 CLI、模型与思考等级（无固定分工限制）',
              cliSnapshots: {},
              updatedAt: new Date().toISOString()
            }
          ];
        }
        const curActiveId = s.activePresetId || 'preset-smart-default';
        const nowIso = new Date().toISOString();

        if (payload.action === 'activate' && payload.presetId) {
          // 1. Save outgoing custom fixed preset's latest CLI states first
          const outgoing = s.cliPresets.find((p) => p.id === curActiveId);
          if (outgoing && outgoing.kind === 'custom') {
            outgoing.cliSnapshots = captureAllSnapshots(s.cliConfigs);
            outgoing.dispatchPolicy = 'strict_custom';
            outgoing.decisionWeights = s.workflow.decisionWeights
              ? { ...s.workflow.decisionWeights }
              : undefined;
            outgoing.updatedAt = nowIso;
          }
          // 2. Activate target preset
          const target = s.cliPresets.find((p) => p.id === payload.presetId);
          if (target) {
            s.activePresetId = target.id;
            applyPresetToState(s, target);
          }
        } else if (payload.action === 'save_new') {
          // Save outgoing custom preset first if currently editing one
          const outgoing = s.cliPresets.find((p) => p.id === curActiveId);
          if (outgoing && outgoing.kind === 'custom') {
            outgoing.cliSnapshots = captureAllSnapshots(s.cliConfigs);
            outgoing.updatedAt = nowIso;
          }

          const cleanName = (payload.name || '').trim() || `固定分组 ${s.cliPresets.length}`;
          let initSnapshots = captureAllSnapshots(s.cliConfigs);

          // Optionally populate tailored fixed models & roles based on the new group's name!
          if (payload.autoPopulateByGroupName && detectedClis.length > 0) {
            const synthPlan = computeSmartRoleRecommendations(
              {
                profession: s.userProfile?.profession || cleanName,
                purposes: s.userProfile?.purposes || [cleanName],
                customNote: `${cleanName} ${payload.description || ''} ${s.userProfile?.customNote || ''}`.trim()
              },
              detectedClis
            );
            for (const rec of synthPlan.recommendations) {
              const activeRoles = Object.entries(rec.roleWeights)
                .filter(([, w]) => w > 0)
                .map(([r]) => r);
              initSnapshots[rec.cliId] = {
                enabled: true,
                defaultModel: rec.defaultModel || initSnapshots[rec.cliId]?.defaultModel || '',
                reasoningEffort: rec.reasoningEffort || 'medium',
                roleWeights: rec.roleWeights,
                roles: activeRoles
              };
            }
          }

          const newPreset: CliPresetGroup = {
            id: `preset-${crypto.randomBytes(4).toString('hex')}`,
            name: cleanName,
            kind: 'custom',
            dispatchPolicy: 'strict_custom',
            description:
              payload.description?.trim() || '固定按此分组设定的各 CLI 模型与职能权重进行拆单分工',
            decisionWeights: s.workflow.decisionWeights
              ? { ...s.workflow.decisionWeights }
              : undefined,
            cliSnapshots: initSnapshots,
            updatedAt: nowIso
          };
          s.cliPresets.push(newPreset);
          s.activePresetId = newPreset.id;
          applyPresetToState(s, newPreset);
        } else if (payload.action === 'update_current') {
          const targetId = payload.presetId || curActiveId;
          const target = s.cliPresets.find((p) => p.id === targetId);
          if (target && target.kind === 'custom') {
            if (payload.name && payload.name.trim()) {
              target.name = payload.name.trim();
            }
            target.dispatchPolicy = 'strict_custom';
            if (payload.description !== undefined) {
              target.description = payload.description.trim();
            }
            target.cliSnapshots = captureAllSnapshots(s.cliConfigs);
            target.decisionWeights = s.workflow.decisionWeights
              ? { ...s.workflow.decisionWeights }
              : undefined;
            target.updatedAt = nowIso;
            if (s.activePresetId === target.id) {
              applyPresetToState(s, target);
            }
          }
        } else if (payload.action === 'delete' && payload.presetId) {
          if (payload.presetId !== 'preset-smart-default') {
            s.cliPresets = s.cliPresets.filter((p) => p.id !== payload.presetId);
            if (s.activePresetId === payload.presetId) {
              const fallback = s.cliPresets[0];
              if (fallback) {
                s.activePresetId = fallback.id;
                applyPresetToState(s, fallback);
              }
            }
          }
        }
      });

      broadcast('state:changed', nextSt);
      scheduleBriefAutoSync(2500);
      return nextSt;
    }
  );

  ipcMain.handle('feishuGuide:setSpotlight', (_ev, enabled: boolean) => {
    feishuSpotlight?.setSpotlightEnabled(Boolean(enabled));
    return true;
  });

  ipcMain.handle(
    'feishuGuide:syncUserControl',
    (_ev, payload: { activeStep?: number | null; disabledSteps?: number[] }) => {
      feishuSpotlight?.setUserControl(payload || {});
      return true;
    }
  );

  ipcMain.handle('feishuGuide:jumpStep', async (_ev, step: number, appIdHint?: string) => {
    if (!feishuSpotlight) return { ok: false, message: '引导助手未就绪' };
    if (activeEmbedded === 'feishu' && embeddedViews.feishu) {
      feishuSpotlight.attach(embeddedViews.feishu.webContents);
    } else {
      const wc = await ensureFeishuConsoleWc();
      feishuSpotlight.attach(wc);
    }
    return feishuSpotlight.jumpToStep(step, appIdHint);
  });

  ipcMain.handle(
    'feishuGuide:quickFill',
    async (
      _ev,
      kind: 'app_info' | 'permission_json' | 'version_draft',
      params?: { botName?: string; botDesc?: string }
    ) => {
      if (!feishuSpotlight) return { ok: false, message: '引导助手未就绪' };
      if (activeEmbedded === 'feishu' && embeddedViews.feishu) {
        feishuSpotlight.attach(embeddedViews.feishu.webContents);
      }
      return feishuSpotlight.quickFill(kind, params);
    }
  );

  ipcMain.handle('feishuGuide:readClipboard', () => {
    const raw = clipboard.readText().trim();
    if (/^cli_[a-zA-Z0-9]+$/.test(raw)) {
      return { raw, appId: raw };
    }
    if (/^[A-Za-z0-9_-]{20,56}$/.test(raw) && !raw.startsWith('cli_')) {
      return { raw, appSecret: raw };
    }
    return { raw };
  });

  ipcMain.handle('settings:update', (_ev, patch: Partial<AppSettings>) => {
    const st = store.update((s) => {
      s.settings = {
        ...s.settings,
        ...patch
      };
    });
    if (typeof patch.launchAtLogin === 'boolean') {
      try {
        app.setLoginItemSettings({ openAtLogin: patch.launchAtLogin });
      } catch {
        // ignore if unsupported in dev environment
      }
    }
    broadcast('state:changed', st);
    return st;
  });

  ipcMain.handle('window:closeAction', (_ev, action: 'tray' | 'quit', remember: boolean) => {
    if (remember) {
      const st = store.update((s) => {
        s.settings = { ...s.settings, closeBehavior: action };
      });
      broadcast('state:changed', st);
    }
    if (action === 'tray') {
      ensureTray();
      hideAllEmbeddedViews();
      mainWindow?.hide();
    } else {
      isQuitting = true;
      app.quit();
    }
    return true;
  });

  ipcMain.handle('shell:openDataDir', async () => {
    const dir = path.join(app.getPath('userData'), 'fmc-data');
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
    return true;
  });

  ipcMain.handle('workflow:updateConfig', (_ev, patch: Partial<WorkflowConfig>) => {
    const st = store.update((s) => {
      s.workflow = { ...s.workflow, ...patch };
    });
    broadcast('state:changed', st);
    broadcast('workflow:status', workflow.getStatus());
    scheduleBriefAutoSync(2500);
    return st;
  });

  ipcMain.handle('workflow:status', () => workflow.getStatus());
  ipcMain.handle('workflow:approveProject', (_ev, forceDefault?: boolean) => {
    pushMuseActivityStep({
      key: 'proposal_project',
      kind: 'proposal',
      label: forceDefault ? '已确认放入《默认总控台》' : '已确认项目归属',
      status: 'done'
    });
    pushMuseActivityStep({
      key: 'muse_think',
      kind: 'muse_think',
      label: 'Muse 正在制定执行方案与模型分工...',
      status: 'running'
    });
    return workflow.approveProject(() => broadcast('state:changed', store.getState()), Boolean(forceDefault));
  });
  ipcMain.handle('workflow:approvePlan', (_ev, choice?: 'A' | 'B' | 'C') => {
    const ch = choice === 'B' || choice === 'C' ? choice : 'A';
    pushMuseActivityStep({
      key: 'proposal_plan',
      kind: 'proposal',
      label: `已批准方案 ${ch}，正在通知 Muse 派发任务`,
      status: 'done'
    });
    pushMuseActivityStep({
      key: 'muse_think',
      kind: 'muse_think',
      label: 'Muse 正在拆解指令并派发给本地 CLI...',
      status: 'running'
    });
    return workflow.approvePlan(ch, () => broadcast('state:changed', store.getState()));
  });
  ipcMain.handle('workflow:approve', () => workflow.approveByUser());
  ipcMain.handle('workflow:addBudget', (_ev, extraTokens?: number) =>
    workflow.addBudgetAndResume(extraTokens || 100000)
  );
  ipcMain.handle('workflow:retryQuota', () => workflow.retryQuotaNow());
  ipcMain.handle('workflow:feedback', (_ev, text: string) => workflow.sendUserFeedback(text));
  ipcMain.handle('workflow:reset', () => workflow.reset());
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });
}

app.whenReady().then(async () => {
  store = new FmcStore();
  runner = new CliRunner(store, (event, payload) => {
    broadcast(event, payload);
    broadcast('state:changed', store.getState());
    if (event === 'task:finished') {
      const doneTask = payload as RunningTaskInfo;
      pushMuseActivityStep({
        key: `cli:${doneTask.taskId}`,
        kind: 'cli_done',
        label: `已收到 ${doneTask.agentId}${doneTask.model ? ` (${doneTask.model})` : ''} 执行报告`,
        detail: doneTask.diffStat || (doneTask.status === 'done' ? '执行完成，已回传 Muse 审阅' : `状态：${doneTask.status}`),
        status: doneTask.status === 'error' ? 'warn' : 'done'
      });
      pushMuseActivityStep({
        key: 'muse_review',
        kind: 'review',
        label: `Muse 正在审阅 ${doneTask.agentId} 的报告与代码变更...`,
        status: 'running'
      });
      if (workflow) {
        workflow.onTaskFinished(doneTask);
      }
    }
  });
  feishu = new FeishuBridge(
    store,
    runner,
    (status) => broadcast('feishu:status', status),
    () => broadcast('state:changed', store.getState()),
    async (ctx: FeishuIncomingContext) => {
      const trimmed = ctx.text.trim();
      const hasImages = Boolean(ctx.imagePaths && ctx.imagePaths.length > 0);
      const letterMatch = !hasImages
        ? trimmed.match(/^(?:选|选择|方案|选项|回复|点|点击)?\s*([A-Ha-h])(?:[。.！!、:：~～\s]*)?$/)
        : null;
      const pickedLetter = letterMatch ? letterMatch[1].toUpperCase() : '';

      // Stage -1: Remote approve Muse site-access permission prompt directly from Feishu!
      if (
        !hasImages &&
        (/^(总是允许此站点|总是允许|允许访问)$/i.test(trimmed) ||
          (lastPushedActionsSig === '__site_perm__' && (pickedLetter === 'A' || trimmed === '1')))
      ) {
        const view = ensureEmbeddedView('muse');
        const clickedPerm = await view.webContents
          .executeJavaScript(
            `(() => {
              const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
              const target =
                btns.find((b) => /总是允许此站点|Always allow/i.test((b.innerText || '').trim())) ||
                btns.find((b) => /^允许$|^Allow$/i.test((b.innerText || '').trim()));
              if (target && target instanceof HTMLElement) {
                target.click();
                return true;
              }
              return false;
            })()`,
            true
          )
          .catch(() => false);
        if (clickedPerm) {
          lastPushedActionsSig = '';
          const chatId = store.getState().feishu.lastChatId;
          if (chatId) {
            void feishu.sendText(chatId, '✅ 已为你点击「总是允许此站点」，后续不会再重复弹窗！');
          }
          return { ok: true, message: '已远程批准站点访问权限' };
        }
      }

      const wfStatus = workflow?.getStatus();
      if (!hasImages && wfStatus?.phase === 'paused_quota' && /^(继续|重试|续跑|retry|continue)[！!。.\s]*$/i.test(trimmed)) {
        await workflow.retryQuotaNow();
        const chatId = store.getState().feishu.lastChatId;
        if (chatId) {
          lastDirectFeishuPushAt = Date.now();
          void feishu.sendText(chatId, '⚡ 已立即触发续跑，正在检查原工作区并继续执行！');
        }
        return { ok: true, message: '已触发额度恢复立即续跑' };
      }

      // Stage 1: Project routing A/B choice from Feishu when awaiting project approval
      if (!hasImages && wfStatus?.phase === 'awaiting_project_approval') {
        if (
          pickedLetter === 'A' ||
          /^(1|批准|同意|通过|开始|可以|好的?|没问题|行|ok|okay|yes|go|lgtm|approve|确认)[！!。.~～\s]*$/i.test(trimmed)
        ) {
          pendingMuseActions = [];
          const nextWf = await workflow.approveProject(
            () => broadcast('state:changed', store.getState()),
            false
          );
          const chatId = store.getState().feishu.lastChatId;
          if (chatId) {
            lastDirectFeishuPushAt = Date.now();
            void feishu.sendText(
              chatId,
              `✅ 已选择【A】确认项目归属：《${nextWf.approvedProjectName || '默认总控台'}》，Muse 正在匹配你的自定义预设分组并生成 A/B/C 模型推荐方案...`
            );
          }
          return { ok: true, message: '项目归属已批准 (A)' };
        }
        if (
          pickedLetter === 'B' ||
          /^(2|默认总控台|放入默认总控台|改放默认)[！!。.~～\s]*$/i.test(trimmed)
        ) {
          pendingMuseActions = [];
          const nextWf = await workflow.approveProject(
            () => broadcast('state:changed', store.getState()),
            true
          );
          const chatId = store.getState().feishu.lastChatId;
          if (chatId) {
            lastDirectFeishuPushAt = Date.now();
            void feishu.sendText(
              chatId,
              `✅ 已选择【B】改为放入《${nextWf.approvedProjectName || '默认总控台'}》，Muse 正在匹配你的自定义预设分组并生成 A/B/C 模型推荐方案...`
            );
          }
          return { ok: true, message: '已改为放入默认总控台 (B)' };
        }
        await workflow.reviseProjectFeedback(trimmed);
        return { ok: true, message: '已将项目归属修改意见发给 Muse 调整' };
      }

      // Stage 2: Three-way A/B/C model & preset selection when awaiting plan approval
      if (!hasImages && wfStatus?.phase === 'awaiting_plan_approval') {
        let chosenPlanOpt: 'A' | 'B' | 'C' | null = null;
        if (
          pickedLetter === 'A' ||
          /^(1|批准|同意|通过|开始|开工|启动|可以|好的?|没问题|行|ok|okay|yes|go|lgtm|approve)[！!。.~～\s]*$/i.test(
            trimmed
          ) ||
          /(muse\s*推荐|amuse\s*推荐|智能推荐|方案\s*a|选\s*a)/i.test(trimmed)
        ) {
          chosenPlanOpt = 'A';
        } else if (
          pickedLetter === 'B' ||
          trimmed === '2' ||
          /(预设推荐|用户预设推荐|自定义分组|匹配分组|方案\s*b|选\s*b)/i.test(trimmed)
        ) {
          chosenPlanOpt = 'B';
        } else if (
          pickedLetter === 'C' ||
          trimmed === '3' ||
          /(当前预设|用户当前预设|保持当前|默认预设|方案\s*c|选\s*c)/i.test(trimmed)
        ) {
          chosenPlanOpt = 'C';
        }

        if (chosenPlanOpt) {
          pendingMuseActions = [];
          const nextWf = await workflow.approvePlan(chosenPlanOpt, () =>
            broadcast('state:changed', store.getState())
          );
          const planOpts = nextWf.pendingPlanOptions;
          const choiceTitle =
            chosenPlanOpt === 'A'
              ? 'A · Muse 推荐'
              : chosenPlanOpt === 'B'
                ? `B · 用户预设推荐${planOpts?.matchedPresetName ? `《${planOpts.matchedPresetName}》` : ''}`
                : `C · 用户当前预设${planOpts?.activePresetName ? `《${planOpts.activePresetName}》` : ''}`;
          const chatId = store.getState().feishu.lastChatId;
          if (chatId) {
            lastDirectFeishuPushAt = Date.now();
            void feishu.sendText(chatId, `✅ 已选择【${choiceTitle}】，Muse 正在按该配置派单开工！`);
          }
          return { ok: true, message: `执行方案已批准 (${choiceTitle})` };
        }
        await workflow.revisePlanFeedback(trimmed);
        return { ok: true, message: '已将方案修改意见发给 Muse 调整' };
      }

      // Stage 3: Acceptance A/B choice when awaiting user verification
      if (!hasImages && wfStatus?.phase === 'awaiting_user') {
        if (
          pickedLetter === 'A' ||
          /^(1|满意|通过|可以|ok|没问题|结项|完成|好|好的)[！!。.~～\s]*$/i.test(trimmed)
        ) {
          pendingMuseActions = [];
          workflow.approveByUser();
          const chatId = store.getState().feishu.lastChatId;
          if (chatId) {
            lastDirectFeishuPushAt = Date.now();
            void feishu.sendText(chatId, '✅ 已选择【A · 满意结项】，本次工作流已完成！有新需求随时发我。');
          }
          return { ok: true, message: '工作流已验收结项' };
        }
        if (
          pickedLetter === 'B' ||
          /^(2|继续修改|修改|重做|调整)[！!。.~～\s]*$/i.test(trimmed)
        ) {
          const chatId = store.getState().feishu.lastChatId;
          if (chatId) {
            lastDirectFeishuPushAt = Date.now();
            void feishu.sendText(
              chatId,
              '✍️ 已收到【B · 继续修改】，请直接发送你的具体修改要求（支持发文字或报错截图），我会立即转交 Muse 返工！'
            );
          }
          return { ok: true, message: '等待用户发送具体修改要求' };
        }
      }

      if (wfStatus?.phase === 'awaiting_user' || wfStatus?.phase === 'paused_budget') {
        if (hasImages) {
          const imgNote = `\n【附带飞书验收反馈截图：${(ctx.imagePaths || []).join(' , ')}】`;
          await workflow.sendUserFeedback(`${trimmed || '请看截图修复问题'}${imgNote}`);
          return sendTextToMuseChat(
            `【用户验收修改意见（含截图）】${trimmed || '请根据截图继续修改完善'}${imgNote}`,
            ctx.imagePaths
          );
        }
        await workflow.sendUserFeedback(trimmed);
        return { ok: true, message: '已将修改意见发给 Muse 继续迭代' };
      }

      // Stage 0: ABCD / 1-N choice on pending Muse interactive options (API-pushed options or DOM buttons)
      if (!hasImages && pendingMuseActions.length > 0) {
        const numMatch = trimmed.match(/^(?:选|选择|点|点击|第)?\s*(\d+)\s*$/);
        let matchedIdx = -1;
        if (pickedLetter) {
          const idx = pickedLetter.charCodeAt(0) - 65;
          if (idx >= 0 && idx < pendingMuseActions.length) matchedIdx = idx;
        } else if (numMatch) {
          const idx = Number.parseInt(numMatch[1], 10) - 1;
          if (idx >= 0 && idx < pendingMuseActions.length) matchedIdx = idx;
        } else {
          matchedIdx = pendingMuseActions.findIndex(
            (a) => a.label.toLowerCase() === trimmed.toLowerCase()
          );
        }
        if (matchedIdx >= 0) {
          const matchedAction = pendingMuseActions[matchedIdx];
          const optLetter = String.fromCharCode(65 + matchedIdx);
          pendingMuseActions = [];
          if (matchedAction.id.startsWith('fmc-act-')) {
            const view = ensureEmbeddedView('muse');
            const clicked = await view.webContents
              .executeJavaScript(
                `(() => {
                  const el = document.querySelector('[data-fmc-action-id=${JSON.stringify(matchedAction.id)}]');
                  if (!el || !(el instanceof HTMLElement)) return false;
                  el.click();
                  return true;
                })()`,
                true
              )
              .catch(() => false);
            if (clicked) {
              syncUserApprovalFromChatOrButton(matchedAction.label);
              const chatId = store.getState().feishu.lastChatId;
              if (chatId) {
                void feishu.sendText(chatId, `✅ 已为你确认选项【${optLetter}. ${matchedAction.label}】！`);
              }
              return { ok: true, message: `已远程确认「${optLetter}. ${matchedAction.label}」` };
            }
          }
          // API-pushed option (from /api/v1/feishu/send or /api/v1/proactive/push) or unmounted button: forward choice to Muse without starting a fake "A" goal!
          const lastMuseMsg = [...museHistoryCache].reverse().find((m) => m.role === 'muse')?.text || '';
          pendingFeishuTurn = {
            startedAt: Date.now(),
            sawBusy: false,
            baselineMuseText: lastMuseMsg
          };
          const chatId = store.getState().feishu.lastChatId;
          if (chatId) {
            lastDirectFeishuPushAt = Date.now();
            void feishu.sendText(chatId, `✅ 已选择【${optLetter}. ${matchedAction.label}】，已转交 Muse 继续处理！`);
          }
          return sendTextToMuseChat(
            `【来自手机飞书的选项确认】我选择 ${optLetter}：${matchedAction.label}。请按此决定继续推进，若需进一步发飞书请保持「精炼文字 + 直观图片 + ABCD 选项」规范。`
          );
        }
      }

      // Guard: if user replied with a standalone letter A~F in response to inline ABCD text from Muse, forward as option reply WITHOUT overwriting workflow goal!
      if (!hasImages && pickedLetter && /^[A-F]$/.test(pickedLetter)) {
        const lastMuseMsg = [...museHistoryCache].reverse().find((m) => m.role === 'muse')?.text || '';
        pendingFeishuTurn = {
          startedAt: Date.now(),
          sawBusy: false,
          baselineMuseText: lastMuseMsg
        };
        return sendTextToMuseChat(
          `【来自手机飞书的选项确认】我选择：${pickedLetter}（原回复：${trimmed}）。请结合你上一条发给飞书的 ABCD 选项继续执行；若进入执行方案确认请调 propose-plan（含 A/B/C 三选一），若直接回复飞书请调 POST /api/v1/feishu/send（精炼文字 + 图片 + ABCD 选项）。`
        );
      }

      workflow?.startNewGoal(trimmed);
      const lastMuseMsg = [...museHistoryCache].reverse().find((m) => m.role === 'muse')?.text || '';
      pendingFeishuTurn = {
        startedAt: Date.now(),
        sawBusy: false,
        baselineMuseText: lastMuseMsg
      };
      const threadTag = ctx.threadKey ? `（飞书话题串 #${ctx.threadKey.slice(-6)}）` : '';
      const imgSuffix =
        ctx.imagePaths && ctx.imagePaths.length > 0
          ? `\n【附带飞书截图已同步粘贴并保存至本地：${ctx.imagePaths.join(' , ')} —— 你可直接查看图片，若需派发给本地 CLI 看图修 Bug，请将该本地图片路径写进 dispatch 的 prompt！】`
          : '';
      const prompt = `【来自手机飞书的消息】${threadTag}${trimmed}${imgSuffix}\n（飞书沟通规范：发往飞书请尽量用「精炼文字 + 直观图片 images」，凡需用户做选择必须整理为 A / B / C / D 选项问用户选哪个！若这是新开发任务，请先查 GET /api/v1/projects 与 GET /api/v1/clis?goal=任务摘要 按自定义分组名称匹配，依次调用 propose-project 和含 A.Muse推荐 / B.用户预设推荐 / C.用户当前预设 的 propose-plan；若是联网解答或日常探讨，处理后请调 POST /api/v1/feishu/send 回复飞书。）`;
      recordMirroredNativeMessage('user', `【来自手机飞书的消息】${threadTag}${trimmed}`);
      return sendTextToMuseChat(prompt, ctx.imagePaths);
    }
  );
  workflow = new WorkflowManager(
    store,
    (st) => broadcast('workflow:status', st),
    (msg) => sendTextToMuseChat(msg),
    async (msg) => {
      recordMirroredNativeMessage('muse', msg);
      const chatId = store.getState().feishu.lastChatId || '';
      if (!chatId) return false;
      return feishu.sendText(chatId, msg);
    }
  );
  benchmarks = new BenchmarkManager();
  benchmarks.startDailyScheduler(store.getState().workflow?.autoFetchBenchmarks !== false);
  quotas = new QuotaManager(store);
  spaces = new SpaceManager();
  mdDocs = new MdDocManager();
  workflow.attachQuotaServices(quotas, (req: DispatchRequest) => runner.dispatch(req));
  localBrowser = new LocalBrowserController();
  feishuSpotlight = new FeishuSpotlightController({
    getBridgeContext: () => {
      const fsCfg = store.getState().feishu;
      const fsSt = feishu.getStatus();
      const connected =
        Boolean(fsCfg.appId && fsCfg.appSecret) &&
        fsSt.state === 'connected' &&
        (!fsSt.connectedAppId || fsSt.connectedAppId === fsCfg.appId);
      return {
        hasAppSecret: Boolean((fsCfg.appSecret || '').trim()),
        feishuConnected: connected,
        feishuVerified: Boolean(fsCfg.verified && fsCfg.verifiedAppId === fsCfg.appId)
      };
    },
    onGuideState: (guideState) => {
      broadcast('feishuGuide:state', guideState);
    },
    onCredentialCaptured: (cred) => {
      if (cred.appId && cred.appId !== store.getState().feishu.appId) {
        syncDetectedFeishuAppId(cred.appId);
        broadcast('feishuGuide:credentialCaptured', { appId: cred.appId });
      }
      if (cred.appSecret && cred.appSecret !== store.getState().feishu.appSecret) {
        const st = store.update((s) => {
          s.feishu.appSecret = cred.appSecret!;
        });
        broadcast('state:changed', st);
        broadcast('feishuGuide:credentialCaptured', { appSecret: cred.appSecret });
      }
    }
  });
  controlServer = new ControlServer(
    store,
    runner,
    feishu,
    workflow,
    benchmarks,
    quotas,
    () => broadcast('state:changed', store.getState()),
    (proactivePayload) => {
      const syntheticActions = (proactivePayload.options || []).map((opt, idx) => ({
        id: `api-opt-${idx + 1}`,
        label: opt
      }));
      deliverProactiveMuseThought(proactivePayload.text, syntheticActions, proactivePayload.images);
    },
    localBrowser,
    (feishuOptions) => {
      pendingMuseActions = feishuOptions.slice(0, 8).map((opt, idx) => ({
        id: `api-opt-${idx + 1}`,
        label: opt,
        kind: 'option'
      }));
    },
    spaces,
    () => {
      broadcast('spaces:updated', enrichSpacesList());
    },
    mdDocs,
    () => {
      broadcast('mddocs:updated', mdDocs.listDocs());
    }
  );
  controlServer.setMobileHooks({
    getChatMessages: async (forceRead) => {
      if (forceRead && readMuseMessagesBridge) {
        const fresh = await readMuseMessagesBridge();
        return {
          messages: sanitizeMessagesForMobile(fresh.messages),
          hasPendingPermission: fresh.hasPendingPermission
        };
      }
      const cached = [...museHistoryCache, ...localMirroredMessages];
      if (cached.length === 0 && readMuseMessagesBridge) {
        const fresh = await readMuseMessagesBridge();
        return {
          messages: sanitizeMessagesForMobile(fresh.messages),
          hasPendingPermission: fresh.hasPendingPermission
        };
      }
      return {
        messages: sanitizeMessagesForMobile(cached),
        hasPendingPermission: lastLiveMuseState.hasPendingPermission
      };
    },
    sendChatMessage: async (text) => {
      if (sendMuseChatBridge) return sendMuseChatBridge(text);
      return sendTextToMuseChat(text);
    },
    getMuseLiveState: () => ({ ...lastLiveMuseState }),
    getMuseActivity: () => currentMuseActivity,
    captureSpaceFromMuse: async () => {
      if (captureMuseSpaceBridge) return captureMuseSpaceBridge(false);
      return { ok: false, message: '捕获服务尚未就绪' };
    },
    approveProject: (forceDefault) =>
      workflow.approveProject(() => broadcast('state:changed', store.getState()), Boolean(forceDefault)),
    approvePlan: (choice) =>
      workflow.approvePlan(choice || 'A', () => broadcast('state:changed', store.getState())),
    approveWorkflow: async () => workflow.approveByUser(),
    sendWorkflowFeedback: async (text) => workflow.sendUserFeedback(text),
    resetWorkflow: async () => workflow.reset(),
    retryWorkflowQuota: async () => workflow.retryQuotaNow(),
    addWorkflowBudget: async (extraTokens) => workflow.addBudgetAndResume(extraTokens || 100000),
    cancelTask: (taskId) => runner.cancel(taskId),
    setPermissionLevel: (level) => {
      const st = store.update((s) => {
        s.permissionLevel = level;
      });
      broadcast('state:changed', st);
      return st;
    },
    mutateOpenQuestion: async (payload) => {
      if (mutateOpenQuestionBridge) return mutateOpenQuestionBridge(payload);
      return store.getState();
    },
    getTunnelUrl: () => tunnel?.getStatus().url || store.getState().controlApi.tunnelUrl || '',
    onStateChanged: () => broadcast('state:changed', store.getState()),
    onMobileClientsChanged: (count) => {
      broadcast('mobile:clients', { onlineClients: count });
    }
  });
  controlServer.setActivityHook((ev) => {
    pushMuseActivityStep({
      key: ev.key,
      kind: ev.kind as MuseActivityStepInternal['kind'],
      label: ev.label,
      detail: ev.detail,
      status: ev.status
    });
  });
  tunnel = new TunnelManager(
    store,
    (status) => {
      broadcast('tunnel:status', status);
      if (status.state === 'running') {
        localBrowser?.closeTailscaleWindowSoon();
        if (status.url && status.url !== lastPushedTunnelUrl) {
          lastPushedTunnelUrl = status.url;
          scheduleBriefAutoSync(2000);
        }
      }
    },
    () => broadcast('state:changed', store.getState()),
    (authUrl) => {
      localBrowser?.openTailscaleAutoAuthWindow(authUrl, (msg) => {
        broadcast('tunnel:status', {
          ...tunnel.getStatus(),
          message: msg
        });
      });
    }
  );

  loadPersistedMuseHistory();
  await controlServer.start();
  registerIpcHandlers();
  createMainWindow();

  // Auto-reconnect Feishu if credentials already saved
  const savedState = store.getState();
  if (savedState.feishu.appId && savedState.feishu.appSecret) {
    void feishu.connect(savedState.feishu.appId, savedState.feishu.appSecret);
  }

  // Auto-start preferred tunnel on app launch if onboarding completed (never overwrite 'custom' own-server URLs!)
  if (savedState.onboardingCompleted && savedState.controlApi.autoStartTunnel !== false) {
    const pref = savedState.controlApi.preferredTunnelMode;
    if (pref === 'custom') {
      // User provides their own public reverse proxy / frp / DDNS — keep their saved tunnelUrl untouched!
    } else if (pref === 'ssh' && savedState.controlApi.sshTunnel?.host) {
      void tunnel.startSsh();
    } else if (pref === 'serveo') {
      void tunnel.startServeo();
    } else {
      void tunnel.startTailscale();
    }
  }
  // Pre-warm hidden Muse web session in background so first click on Sync / Send is instant
  if (savedState.onboardingCompleted) {
    ensureEmbeddedView('muse');
    if (museLivePoller) clearInterval(museLivePoller);
    museLivePoller = setInterval(() => {
      void pollMuseLiveState();
    }, 2500);
  }
  // Check if protocol changed since last launch (e.g. after app upgrade) and auto-sync to Muse
  if (savedState.onboardingCompleted && savedState.controlApi.autoSyncToMuse !== false) {
    scheduleBriefAutoSync(6000);
  }
  // Auto-check for new MuseDeck release once on startup if enabled in Settings
  if (savedState.onboardingCompleted && savedState.settings?.checkUpdateOnStartup !== false) {
    setTimeout(async () => {
      try {
        const res = await checkAppUpdate(app.getVersion());
        if (res.ok && res.hasUpdate) {
          broadcast('app:updateAvailable', res);
        }
      } catch {
        // ignore startup check network failure silently
      }
    }, 4500);
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  if (museLivePoller) {
    clearInterval(museLivePoller);
    museLivePoller = null;
  }
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }
  if (feishuPopupWin && !feishuPopupWin.isDestroyed()) {
    feishuPopupWin.destroy();
    feishuPopupWin = null;
  }
  feishuSpotlight?.detach();
  localBrowser?.destroyAll();
  tunnel?.stop();
  feishu?.disconnect();
  controlServer?.stop();
});

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') {
    app.quit();
  }
});
