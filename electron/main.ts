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
  LocalBrowserController
} from './browserAutoPilot';
import { CheckpointManager } from './checkpointManager';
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
import { GroupOrgManager } from './groupOrgManager';
import { KeepAwakeManager } from './keepAwake';
import { QuotaManager } from './quotaManager';
import {
  buildMuseRoleRecommendationPrompt,
  buildSingleCliMuseRolePrompt,
  computeSingleCliModelRecommendation,
  computeSmartRoleRecommendations
} from './roleRecommender';
import { readLocalCliSessionMessages, scanLocalCliSessions } from './sessionScanner';
import { MdDocManager, PodcastManager, PublishedMdDoc, PublishedPodcast, PublishedSpace, SpaceManager } from './spaceManager';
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
const popoutWindows = new Map<string, BrowserWindow>();
let tray: Tray | null = null;
let isQuitting = false;
let store: FmcStore;
let runner: CliRunner;
let controlServer: ControlServer;
let tunnel: TunnelManager;
let workflow: WorkflowManager;
let benchmarks: BenchmarkManager;
let quotas: QuotaManager;
let spaces: SpaceManager;
let mdDocs: MdDocManager;
let podcasts: PodcastManager;
let groupOrg: GroupOrgManager;
let checkpoints: CheckpointManager;
let keepAwake: KeepAwakeManager;
let localBrowser: LocalBrowserController;
let cachedClis: DetectedCli[] | null = null;

const embeddedViews: Record<'muse', WebContentsView | null> = {
  muse: null
};
interface MuseRichAction {
  id: string;
  label: string;
  thumb?: string;
  kind: 'option' | 'approve' | 'danger' | 'action';
}

interface MuseRichPodcastCard {
  id: string;
  title: string;
  subtitle?: string;
  durationText?: string;
  coverUrl?: string;
  audioUrl?: string;
  podcastId?: string;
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
  podcastCard?: MuseRichPodcastCard;
}

let activeEmbedded: 'muse' | null = null;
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
    spaceCard: m.spaceCard,
    mdCard: m.mdCard,
    podcastCard: m.podcastCard
      ? {
          ...m.podcastCard,
          coverUrl:
            m.podcastCard.coverUrl && (!m.podcastCard.coverUrl.startsWith('data:') || m.podcastCard.coverUrl.length < 180_000)
              ? m.podcastCard.coverUrl
              : undefined
        }
      : undefined
  }));
}

function loadPersistedMuseHistory(): void {
  try {
    const file = getMuseHistoryFilePath();
    if (!fs.existsSync(file)) return;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(parsed)) {
      museHistoryCache = parsed
        .filter(
          (m) =>
            m &&
            (m.role === 'user' || m.role === 'muse') &&
            (typeof m.text === 'string' || m.images?.length || m.podcastCard || m.spaceCard || m.mdCard)
        )
        .slice(-120);
      lastSavedMuseHistorySig = JSON.stringify(museHistoryCache);
      // Restore proactive baseline from the last persisted Muse message so autonomous thoughts
      // generated while MuseDeck was closed/asleep are IMMEDIATELY detected and surfaced!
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
  | ((opts?: { domId?: string; title?: string; pinToSidebar?: boolean }) => Promise<{ ok: boolean; space?: unknown; publicUrl?: string; message: string }>)
  | null = null;
let captureMuseMdBridge:
  | ((opts?: { domId?: string; title?: string; pinToSidebar?: boolean }) => Promise<{ ok: boolean; doc?: unknown; content?: string; message: string }>)
  | null = null;
let captureMusePodcastBridge:
  | ((opts?: {
      domId?: string;
      title?: string;
      coverUrl?: string;
      durationText?: string;
      pinToSidebar?: boolean;
    }) => Promise<{ ok: boolean; podcast?: unknown; message: string }>)
  | null = null;
const pendingMdDownloadWaiters: Array<(doc: import('./spaceManager').PublishedMdDoc) => void> = [];
const pendingSpaceDownloadWaiters: Array<(sp: import('./spaceManager').PublishedSpace) => void> = [];
let clickMuseActionBridge:
  | ((actionId: string) => Promise<{ ok: boolean; message: string }>)
  | null = null;
let mutateOpenQuestionBridge:
  | ((payload: Record<string, unknown>) => Promise<import('./store').FmcState>)
  | null = null;

function sanitizeMediaUrlForMobile(rawUrl: string): string {
  const s = (rawUrl || '').trim();
  if (!s) return s;
  const podMatch = s.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+(\/p\/.+)$/i);
  if (podMatch) return podMatch[1];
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
    const mediaTag = m.podcastCard?.title || m.spaceCard?.title || m.mdCard?.title || '';
    const key = `${m.role}::${(m.text || '').replace(/\s+/g, '').slice(0, 64)}::${mediaTag}`;
    if (key.length > 8 && seen.has(key)) continue;
    if (key.length > 8) seen.add(key);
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
    audios: msg.audios?.map((a) => ({ ...a, src: sanitizeMediaUrlForMobile(a.src) })),
    podcastCard: msg.podcastCard
      ? {
          ...msg.podcastCard,
          coverUrl: msg.podcastCard.coverUrl ? sanitizeMediaUrlForMobile(msg.podcastCard.coverUrl) : undefined,
          audioUrl: msg.podcastCard.audioUrl ? sanitizeMediaUrlForMobile(msg.podcastCard.audioUrl) : undefined
        }
      : undefined
  }));
}

const mobilePendingChunks = new Map<string, { messageId: string; taskId?: string; delta: string }>();
let mobileChunkFlushTimer: NodeJS.Timeout | null = null;

function queueMobileCliChunk(payload: { messageId?: string; taskId?: string; delta?: string }): void {
  if (!controlServer?.mobileHub || controlServer.mobileHub.getOnlineClientCount() === 0) return;
  if (!payload?.messageId || !payload?.delta) return;
  const existing = mobilePendingChunks.get(payload.messageId);
  if (existing) {
    existing.delta += payload.delta;
  } else {
    mobilePendingChunks.set(payload.messageId, {
      messageId: payload.messageId,
      taskId: payload.taskId,
      delta: payload.delta
    });
  }
  if (!mobileChunkFlushTimer) {
    mobileChunkFlushTimer = setTimeout(() => {
      mobileChunkFlushTimer = null;
      const hub = controlServer?.mobileHub;
      if (!hub || hub.getOnlineClientCount() === 0) {
        mobilePendingChunks.clear();
        return;
      }
      for (const item of mobilePendingChunks.values()) {
        hub.pushEvent('cliChunk', item);
      }
      mobilePendingChunks.clear();
    }, 150);
  }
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
      orgGroups: st.orgGroups || [],
      orgMembers: st.orgMembers || [],
      orgDepartments: st.orgDepartments || [],
      orgMessages: (st.orgMessages || []).slice(-180),
      orgSharedFiles: (st.orgSharedFiles || []).slice(0, 80),
      orgPendingQuotaResumes: (st.orgPendingQuotaResumes || []).slice(0, 30),
      cliQuotas: quotas?.getCachedQuotas() || {},
      pendingMuseProposal: st.pendingMuseProposal || null,
      orgDecisionMode: st.orgDecisionMode || 'smart',
      autonomousThinkingEnabled: st.workflow?.autonomousThinkingEnabled !== false,
      systemHealth: keepAwake?.pollHealth() || null
    });
  }, 350);
}

function broadcast(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
  if (channel !== 'window:closeRequested') {
    for (const win of popoutWindows.values()) {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    }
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
  } else if (channel === 'podcasts:updated') {
    const list = podcasts
      ? podcasts.listPodcasts().map((pod) => ({
          id: pod.id,
          key: pod.key,
          title: pod.title,
          subtitle: pod.subtitle || '播客',
          summary: pod.summary || '',
          durationText: pod.durationText || '',
          durationSec: pod.durationSec,
          mimeType: pod.mimeType,
          projectId: pod.projectId || '',
          createdAt: pod.createdAt,
          relativeUrl: `/p/${encodeURIComponent(pod.id)}?k=${encodeURIComponent(pod.key)}`,
          coverUrl: pod.coverPath
            ? `/p/${encodeURIComponent(pod.id)}/cover?k=${encodeURIComponent(pod.key)}`
            : ''
        }))
      : [];
    hub.pushEvent('podcasts', list);
  } else if (channel === 'muse:proactiveThought') {
    hub.pushEvent('proactive', payload);
  } else if (channel === 'muse:activity') {
    hub.pushEvent('activity', payload);
  } else if (channel === 'cli:chunk' && payload && typeof payload === 'object') {
    queueMobileCliChunk(payload as { messageId?: string; taskId?: string; delta?: string });
  } else if (channel === 'system:health') {
    hub.pushEvent('health', payload);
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
const sniffedMuseAudios: Array<{ url: string; contentType: string; contentLength: number; seenAt: number }> = [];
const archivingPodcastUrls = new Set<string>();

function recordSniffedMuseAudio(url: string, contentType: string, contentLength: number): void {
  const clean = (url || '').trim();
  if (!clean) return;
  const idx = sniffedMuseAudios.findIndex((x) => x.url === clean);
  const entry = { url: clean, contentType, contentLength, seenAt: Date.now() };
  if (idx >= 0) sniffedMuseAudios.splice(idx, 1);
  sniffedMuseAudios.unshift(entry);
  if (sniffedMuseAudios.length > 24) sniffedMuseAudios.length = 24;
}

function enrichPodcastItem(pod: PublishedPodcast) {
  const st = store.getState();
  const port = st.controlApi.port || 18787;
  const tunnelUrl = tunnel?.getStatus().url || st.controlApi.tunnelUrl || '';
  return {
    ...pod,
    localUrl: podcasts.buildLocalUrl(pod, port),
    publicUrl: podcasts.buildPublicUrl(pod, tunnelUrl),
    coverUrl: podcasts.buildCoverLocalUrl(pod, port)
  };
}

function enrichPodcastsList() {
  if (!podcasts) return [];
  return podcasts.listPodcasts().map((pod) => enrichPodcastItem(pod));
}

async function fetchCoverBufferBestEffort(rawCoverUrl?: string): Promise<{ buf?: Buffer; ct?: string }> {
  const u = (rawCoverUrl || '').trim();
  if (!u) return {};
  try {
    if (u.startsWith('data:image/')) {
      const m = u.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (m) return { buf: Buffer.from(m[2], 'base64'), ct: m[1] };
      return {};
    }
    let fetchTarget = u;
    const proxied = u.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/api\/v1\/muse-media\?(.*)$/i);
    if (proxied) {
      const sp = new URLSearchParams(proxied[1]);
      fetchTarget = sp.get('url') || '';
    }
    if (!/^https?:\/\//i.test(fetchTarget)) return {};
    const ses = session.fromPartition('persist:fmc-muse');
    const resp = await ses.fetch(fetchTarget);
    if (!resp.ok) return {};
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength < 100 || buf.byteLength > 5 * 1024 * 1024) return {};
    return { buf, ct: resp.headers.get('content-type') || 'image/png' };
  } catch {
    return {};
  }
}

async function archiveMusePodcastFromUrl(params: {
  audioUrl: string;
  title?: string;
  subtitle?: string;
  durationText?: string;
  coverUrl?: string;
  mimeType?: string;
  pinnedToSidebar?: boolean;
}): Promise<PublishedPodcast | null> {
  if (!podcasts) return null;
  const rawUrl = (params.audioUrl || '').trim();
  if (!/^https?:\/\//i.test(rawUrl)) return null;
  const existing = podcasts.findBySourceUrl(rawUrl);
  if (existing) return existing;
  if (archivingPodcastUrls.has(rawUrl)) return null;
  archivingPodcastUrls.add(rawUrl);
  try {
    const ses = session.fromPartition('persist:fmc-muse');
    const resp = await ses.fetch(rawUrl);
    if (!resp.ok) return null;
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength < 4096) return null;
    const cover = await fetchCoverBufferBestEffort(params.coverUrl);
    const pod = podcasts.publishFromBuffer({
      title: params.title || 'Muse 音频播客',
      subtitle: params.subtitle || '播客',
      durationText: params.durationText,
      buffer: buf,
      mimeType: params.mimeType || resp.headers.get('content-type') || undefined,
      coverBuffer: cover.buf,
      coverMimeType: cover.ct,
      sourceUrl: rawUrl,
      source: 'muse_capture',
      pinnedToSidebar: params.pinnedToSidebar
    });
    broadcast('podcasts:updated', enrichPodcastsList());
    return pod;
  } catch {
    return null;
  } finally {
    archivingPodcastUrls.delete(rawUrl);
  }
}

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

function ensureEmbeddedView(target: 'muse', initialUrl?: string): WebContentsView {
  let view = embeddedViews[target];
  if (!view) {
    const ses = session.fromPartition('persist:fmc-muse');
    if (target === 'muse' && !museDownloadHooked) {
      museDownloadHooked = true;
      // Pure observer: sniff real audio CDN URLs played/fetched by Meta Muse (including JS `new Audio(...)` invisible to DOM)
      ses.webRequest.onResponseStarted((details) => {
        try {
          const url = details.url || '';
          if (
            !/^https?:\/\//i.test(url) ||
            url.startsWith('http://127.0.0.1:') ||
            url.startsWith('http://localhost:') ||
            details.statusCode >= 400
          ) {
            return;
          }
          const headers = details.responseHeaders || {};
          let ct = '';
          let cl = 0;
          for (const [k, vals] of Object.entries(headers)) {
            const lk = k.toLowerCase();
            if (lk === 'content-type' && vals && vals[0]) ct = String(vals[0]).toLowerCase();
            if (lk === 'content-length' && vals && vals[0]) cl = Number.parseInt(String(vals[0]), 10) || 0;
          }
          const isAudioCt = ct.startsWith('audio/') || ct.includes('application/ogg');
          const isAudioUrl =
            /\.(?:mp3|m4a|wav|ogg|aac|opus)(?:[?#]|$)/i.test(url) ||
            /(?:podcast|audio_overview|tts_audio|speech_audio)/i.test(url);
          if ((isAudioCt || isAudioUrl) && (cl === 0 || cl >= 12000)) {
            recordSniffedMuseAudio(url, ct || 'audio/mpeg', cl);
          }
        } catch {
          // observer only, never throw
        }
      });

      ses.on('will-download', (_ev, item) => {
        const fname = item.getFilename() || '';
        const isHtml = /\.html?$/i.test(fname);
        const isMd = /\.(?:md|markdown)$/i.test(fname);
        const isAudio = /\.(?:mp3|m4a|wav|ogg|oga|aac|opus|webm)$/i.test(fname);
        if (!isHtml && !isMd && !isAudio) return;
        const subFolder = isHtml ? 'spaces' : isMd ? 'md-docs' : 'podcasts';
        const dlDir = path.join(app.getPath('userData'), subFolder, '_downloads');
        fs.mkdirSync(dlDir, { recursive: true });
        const savePath = path.join(dlDir, `${Date.now()}-${fname.replace(/[\\/:*?"<>|]+/g, '_')}`);
        item.setSavePath(savePath);
        item.once('done', (_e, state) => {
          if (state !== 'completed' || !fs.existsSync(savePath)) return;
          if (isHtml && spaces) {
            void (async () => {
              try {
                const sp = await spaces.publishFromFile(savePath);
                broadcast('spaces:updated', enrichSpacesList());
                while (pendingSpaceDownloadWaiters.length > 0) {
                  const fn = pendingSpaceDownloadWaiters.shift();
                  fn?.(sp);
                }
              } catch {
                // ignore
              }
            })();
          } else if (isMd && mdDocs) {
            try {
              const doc = mdDocs.publishFromFile(savePath, { source: 'muse_download' });
              broadcast('mddocs:updated', mdDocs.listDocs());
              while (pendingMdDownloadWaiters.length > 0) {
                const fn = pendingMdDownloadWaiters.shift();
                fn?.(doc);
              }
            } catch {
              // ignore
            }
          } else if (isAudio && podcasts) {
            try {
              podcasts.publishFromFile(savePath, { source: 'muse_download' });
              broadcast('podcasts:updated', enrichPodcastsList());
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
    // Use standard Chrome User-Agent so Meta Muse web portal works smoothly
    const chromeUa = view.webContents.getUserAgent().replace(/Electron\/[\d.]+ /, '');
    view.webContents.setUserAgent(chromeUa);

    view.webContents.setWindowOpenHandler(({ url }) => {
      void view?.webContents.loadURL(url);
      return { action: 'deny' };
    });

    const defaultUrl = initialUrl || store.getState().muse.webUrl || 'https://muse.ai';
    void view.webContents.loadURL(defaultUrl);
    embeddedViews[target] = view;

    // Attach Muse off-screen immediately so Chromium hydrates its React DOM without needing Web View first
    if (activeEmbedded !== 'muse') {
      attachOffscreenMuse(view);
    }
  } else if (initialUrl && view.webContents.getURL() !== initialUrl) {
    void view.webContents.loadURL(initialUrl);
  }
  return view;
}

function hideAllEmbeddedViews(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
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
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.resourcesPath, 'build', 'icon.ico'),
          path.join(process.resourcesPath, 'build', 'icon.png'),
          path.join(app.getAppPath(), 'build', 'icon.ico'),
          path.join(app.getAppPath(), 'build', 'icon.png')
        ]
      : [
          path.join(process.resourcesPath, 'build', 'icon.png'),
          path.join(app.getAppPath(), 'build', 'icon.png'),
          path.join(process.resourcesPath, 'build', 'icon.ico'),
          path.join(app.getAppPath(), 'build', 'icon.ico')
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

function openPopoutWindow(req: {
  kind: 'group' | 'member' | 'muse';
  groupId?: string;
  memberId?: string;
  projectId?: string;
  title?: string;
}): { ok: boolean; windowKey: string } {
  const key =
    req.kind === 'group'
      ? `group:${req.groupId || ''}`
      : req.kind === 'member'
        ? `member:${req.memberId || ''}:${req.projectId || ''}`
        : 'muse';

  const existing = popoutWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return { ok: true, windowKey: key };
  }

  const iconPath = resolveAppIconPath();
  const dims =
    req.kind === 'member'
      ? { width: 760, height: 780, minWidth: 520, minHeight: 500 }
      : req.kind === 'muse'
        ? { width: 960, height: 740, minWidth: 600, minHeight: 500 }
        : { width: 1020, height: 740, minWidth: 660, minHeight: 520 };

  let x: number | undefined;
  let y: number | undefined;
  if (mainWindow && !mainWindow.isDestroyed()) {
    const b = mainWindow.getBounds();
    const step = (popoutWindows.size % 6) * 32;
    x = b.x + 48 + step;
    y = b.y + 40 + step;
  }

  let winTitle = (req.title || '').trim();
  if (!winTitle && store) {
    const st = store.getState();
    if (req.kind === 'group') {
      const grp = (st.orgGroups || []).find((g) => g.id === req.groupId);
      const kindLabel =
        grp?.kind === 'department' ? '部门群' : grp?.kind === 'member_dm' ? '私聊' : '项目群';
      winTitle = grp ? `${grp.name} · ${kindLabel} — MuseDeck` : '群聊窗口 — MuseDeck';
    } else if (req.kind === 'member') {
      const mem = (st.orgMembers || []).find((m) => m.id === req.memberId);
      const proj = (st.projects || []).find((p) => p.id === req.projectId);
      winTitle = mem
        ? `${mem.nickname}${proj ? ` · ${proj.name}` : ''} — 分析过程`
        : '成员分析过程 — MuseDeck';
    } else {
      winTitle = 'Muse 总管 — MuseDeck';
    }
  }

  const win = new BrowserWindow({
    width: dims.width,
    height: dims.height,
    minWidth: dims.minWidth,
    minHeight: dims.minHeight,
    x,
    y,
    show: true,
    title: winTitle || 'MuseDeck',
    icon: iconPath || undefined,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  win.setMenuBarVisibility(false);
  popoutWindows.set(key, win);

  const query: Record<string, string> = { popout: req.kind };
  if (req.groupId) query.groupId = req.groupId;
  if (req.memberId) query.memberId = req.memberId;
  if (req.projectId) query.projectId = req.projectId;

  const devUrl = process.env.FMC_DEV_URL;
  if (devUrl) {
    try {
      const urlObj = new URL(devUrl);
      for (const [k, v] of Object.entries(query)) {
        urlObj.searchParams.set(k, v);
      }
      void win.loadURL(urlObj.toString());
    } catch {
      const qs = new URLSearchParams(query).toString();
      void win.loadURL(`${devUrl}${devUrl.includes('?') ? '&' : '?'}${qs}`);
    }
  } else {
    void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query });
  }

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show();
      win.focus();
    }
  });

  win.on('closed', () => {
    popoutWindows.delete(key);
  });

  return { ok: true, windowKey: key };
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

async function triggerMuseBenchmarkRefresh(
  force = false
): Promise<{ ok: boolean; message: string }> {
  const st = store?.getState();
  if (!st) return { ok: false, message: '系统尚未初始化' };
  if (!force && (!st.onboardingCompleted || st.workflow?.autoFetchBenchmarks === false)) {
    return { ok: false, message: '未开启每日自动拉取' };
  }
  if (!force && !benchmarks?.needsCloudRefresh()) {
    return { ok: true, message: '当前榜单缓存仍在有效期内' };
  }
  const baseUrl = (tunnel?.getStatus().url || st.controlApi.tunnelUrl || '')
    .trim()
    .replace(/\/+$/, '');
  if (!baseUrl) {
    return {
      ok: false,
      message: '公网地址尚未就绪，暂无法委托云端 Muse 回调写回榜单缓存（请先在「手机直连 & 公网」启动 Tailscale 443）'
    };
  }
  const prompt = buildMuseBenchmarkFetchPrompt(baseUrl, st.controlApi.token);
  const sent = await sendTextToMuseChat(prompt);
  if (sent.ok) {
    return {
      ok: true,
      message:
        '✨ 已委托云端 Muse 自主全网检索当下最具公信力的大模型评测榜单（不限定固定网址），约 5~20 秒后此处将自动刷新！'
    };
  }
  return {
    ok: false,
    message: sent.message || '未能发送给云端 Muse，请先确认 Muse 网页视图已登录'
  };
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

    // Passive Proactive Muse Thought Detector:
    // Baseline is pre-hydrated from disk history (muse-chat-history.json), so autonomous thoughts
    // sent by Muse overnight / while minimized / after restart are immediately captured & surfaced!
    const latestText = (res?.latestMuseReply || '').trim();
    if (!res?.isBusy && latestText) {
      const normCompare = (s: string) => s.replace(/\s+/g, '').slice(-120);
      if (!proactiveBaselineReady) {
        lastObservedMuseReply = latestText;
        proactiveBaselineReady = true;
      } else if (normCompare(latestText) !== normCompare(lastObservedMuseReply)) {
        const alreadyKnown =
          lastObservedMuseReply.includes(latestText) ||
          museHistoryCache.some((m) => m.role === 'muse' && m.text.includes(latestText.slice(0, 60)));
        lastObservedMuseReply = latestText;
        const idleMs = Date.now() - lastMuseInteractionAt;
        if (!alreadyKnown && idleMs > 30_000) {
          deliverProactiveMuseThought(latestText, res?.bgActions, proxiedBgImages);
        } else if (!alreadyKnown) {
          recordMirroredNativeMessage('muse', latestText);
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
              const sourceEl = a.querySelector('source');
              const src = a.currentSrc || a.src || (sourceEl && sourceEl.src) || '';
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
              /^(复制|复制回复|复制代码|已复制|点赞|点踩|好回复|差回复|回复|更多|分享|重新生成|重新回答|停止|停止生成|朗读|播放|暂停|静音|取消静音|快进|快退|倍速|收起|展开|编辑|删除|重试|重新发送|Copy(\\s+response|\\s+code)?|Copied|Like|Dislike|Good\\s+response|Bad\\s+response|Reply|More|Share|Regenerate|Stop|Read\\s+aloud|Play|Pause|Mute|Unmute|Forward|Rewind|Edit|Retry|Resend|[+-]?(?:10|15|30)|(?:0\\.5|0\\.75|1|1\\.25|1\\.5|1\\.75|2)(?:\\.0)?x)$/i;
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

            const hasPodcastLabel = /(?:^|\\n)\\s*(?:播客|Podcast|Audio\\s*Overview|音频简报)\\s*(?:\\n|$)/i.test(cleanText);
            const timeMatches = cleanText.match(/\\b\\d{1,2}:\\d{2}\\b/g) || [];
            const hasPodcastControls =
              Boolean(el.querySelector('audio, input[type="range"], [role="slider"]')) ||
              /(?:^|\\n)\\s*(?:0\\.5|0\\.75|1|1\\.25|1\\.5|1\\.75|2)(?:\\.0)?x\\s*(?:\\n|$)/i.test(cleanText) ||
              timeMatches.length >= 2;
            const isPodcastCard =
              !isUser &&
              cleanText.length <= 600 &&
              ((hasPodcastLabel && (hasPodcastControls || timeMatches.length >= 1 || el.querySelectorAll('button, [role="button"]').length >= 2)) ||
                (audios.length > 0 && cleanText.length <= 260));

            let podcastCard = undefined;
            if (isPodcastCard) {
              window.__fmcPodcastCounter = window.__fmcPodcastCounter || 1;
              let pid = el.getAttribute('data-fmc-podcast-id');
              if (!pid) {
                pid = 'fmc-pod-' + (window.__fmcPodcastCounter++);
                el.setAttribute('data-fmc-podcast-id', pid);
              }

              const podLines = cleanText
                .split('\\n')
                .map((l) => l.trim())
                .filter(
                  (l) =>
                    Boolean(l) &&
                    !/^(?:播客|Podcast|Audio\\s*Overview)$/i.test(l) &&
                    !/^\\d{1,2}:\\d{2}(?:\\s*\\/\\s*\\d{1,2}:\\d{2})?$/.test(l) &&
                    !/^(?:0\\.5|0\\.75|1|1\\.25|1\\.5|1\\.75|2)(?:\\.0)?x$/i.test(l) &&
                    !/^[+-]?(?:10|15|30)$/.test(l)
                );
              const podTitle = (podLines[0] || 'Muse 音频播客').slice(0, 100);
              const nonZeroTimes = timeMatches.filter((t) => !/^0+:00$/.test(t));
              const durationText =
                nonZeroTimes.length > 0
                  ? nonZeroTimes[nonZeroTimes.length - 1]
                  : timeMatches.length > 0
                    ? timeMatches[timeMatches.length - 1]
                    : undefined;

              let coverUrl = '';
              for (const imEl of Array.from(el.querySelectorAll('img'))) {
                const ir = imEl.getBoundingClientRect();
                if (Math.max(ir.width, imEl.naturalWidth || 0) >= 24 && Math.max(ir.height, imEl.naturalHeight || 0) >= 24) {
                  let cs = imEl.currentSrc || imEl.src || '';
                  if (cs.startsWith('blob:')) cs = await blobToDataUrl(cs);
                  if (cs) {
                    coverUrl = cs;
                    break;
                  }
                }
              }

              let podAudioUrl = audios.length > 0 ? audios[0].src : '';
              if (!podAudioUrl) {
                const audioLink = links.find((lk) => /\\.(?:mp3|m4a|wav|ogg|aac|opus)(?:[?#]|$)/i.test(lk.href));
                if (audioLink) podAudioUrl = audioLink.href;
              }
              if (!podAudioUrl) {
                // Inspect React Fiber props on card & nearby ancestors for audioUrl / mediaUrl / src
                const findAudioInObj = (obj, depth) => {
                  if (!obj || typeof obj !== 'object' || depth > 4) return '';
                  for (const k of Object.keys(obj)) {
                    const v = obj[k];
                    if (typeof v === 'string') {
                      if (
                        /^https?:\\/\\//i.test(v) &&
                        (/audio|podcast|speech|tts|voice/i.test(k) ||
                          /\\.(?:mp3|m4a|wav|ogg|aac|opus)(?:[?#]|$)/i.test(v) ||
                          /(?:podcast|audio_overview|tts|speech)/i.test(v))
                      ) {
                        return v;
                      }
                    } else if (v && typeof v === 'object' && !Array.isArray(v) && depth < 3) {
                      if (k === 'children' || k === 'ref' || k === '_owner' || k === 'stateNode') continue;
                      const nested = findAudioInObj(v, depth + 1);
                      if (nested) return nested;
                    }
                  }
                  return '';
                };
                try {
                  const fk = Object.keys(el).find(
                    (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactProps$')
                  );
                  let cur = fk ? el[fk] : null;
                  for (let step = 0; cur && step < 12 && !podAudioUrl; step++) {
                    podAudioUrl =
                      findAudioInObj(cur.memoizedProps || cur, 0) ||
                      findAudioInObj(cur.pendingProps, 0);
                    cur = cur.return || null;
                  }
                } catch {}
              }

              podcastCard = {
                id: pid,
                title: podTitle,
                subtitle: /Podcast/i.test(cleanText) && !cleanText.includes('播客') ? 'Podcast' : '播客',
                durationText,
                coverUrl: coverUrl || undefined,
                audioUrl: podAudioUrl || undefined
              };
            }

            const isSpaceCard =
              !isUser &&
              !podcastCard &&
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
              !podcastCard &&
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
              text: podcastCard ? '' : normalizedText,
              time: msgTime || undefined,
              _top: Math.round(rect.top),
              _el: el,
              images: !podcastCard && imgs.length > 0 ? imgs : undefined,
              videos: videos.length > 0 ? videos : undefined,
              audios: !podcastCard && audios.length > 0 ? audios : undefined,
              links: links.length > 0 ? links.slice(0, 6) : undefined,
              actions: !isUser && !podcastCard && actions.length > 0 ? actions.slice(0, 8) : undefined,
              hasInteractiveCard: hasInteractiveCard || Boolean(spaceCard) || Boolean(mdCard) || undefined,
              spaceCard,
              mdCard,
              podcastCard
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
              const otherMediaCount =
                (other.images?.length || 0) +
                (other.videos?.length || 0) +
                (other.audios?.length || 0) +
                (other.podcastCard ? 3 : 0);
              const itemMediaCount =
                (item.images?.length || 0) +
                (item.videos?.length || 0) +
                (item.audios?.length || 0) +
                (item.podcastCard ? 3 : 0);
              const strictlyRicher =
                otherTextLen > itemTextLen ||
                (otherTextLen === itemTextLen && otherMediaCount > itemMediaCount) ||
                (isDomAncestor && otherTextLen === itemTextLen && otherMediaCount === itemMediaCount);
              if (!strictlyRicher) return false;
              const textCovered = !item.text || other.text.includes(item.text);
              const podcastCovered = !item.podcastCard || Boolean(other.podcastCard);
              const spaceCovered = !item.spaceCard || Boolean(other.spaceCard);
              const mdCovered = !item.mdCard || Boolean(other.mdCard);
              const imgsCovered =
                !item.images ||
                item.images.every((im) => other.images?.some((om) => om.src === im.src));
              const vidsCovered =
                !item.videos ||
                item.videos.every((vi) => other.videos?.some((ov) => ov.src === vi.src));
              return textCovered && podcastCovered && spaceCovered && mdCovered && imgsCovered && vidsCovered;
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

      const proxiedMessages: MuseRichMessage[] = (res.messages || []).map((m) => {
        let nextPodcast = m.podcastCard ? { ...m.podcastCard } : undefined;
        if (nextPodcast) {
          const rawAud = (nextPodcast.audioUrl || '').trim();
          const rawCov = (nextPodcast.coverUrl || '').trim();
          const archived =
            (rawAud && podcasts?.findBySourceUrl(rawAud)) ||
            (nextPodcast.title ? podcasts?.findByTitle(nextPodcast.title) : undefined);

          if (archived && podcasts) {
            nextPodcast.podcastId = archived.id;
            nextPodcast.audioUrl = podcasts.buildLocalUrl(archived, port);
            nextPodcast.coverUrl =
              podcasts.buildCoverLocalUrl(archived, port) || (rawCov ? proxyMediaUrl(rawCov) : undefined);
            if (!nextPodcast.durationText && archived.durationText) {
              nextPodcast.durationText = archived.durationText;
            }
          } else {
            if (rawAud && /^https?:\/\//i.test(rawAud)) {
              void archiveMusePodcastFromUrl({
                audioUrl: rawAud,
                title: nextPodcast.title,
                subtitle: nextPodcast.subtitle,
                durationText: nextPodcast.durationText,
                coverUrl: rawCov
              });
              nextPodcast.audioUrl = proxyMediaUrl(rawAud);
            } else if (!rawAud && sniffedMuseAudios.length === 1) {
              const onlySniff = sniffedMuseAudios[0];
              if (onlySniff && Date.now() - onlySniff.seenAt < 30 * 60_000) {
                void archiveMusePodcastFromUrl({
                  audioUrl: onlySniff.url,
                  title: nextPodcast.title,
                  subtitle: nextPodcast.subtitle,
                  durationText: nextPodcast.durationText,
                  coverUrl: rawCov,
                  mimeType: onlySniff.contentType
                });
                nextPodcast.audioUrl = proxyMediaUrl(onlySniff.url);
              }
            }
            if (rawCov) nextPodcast.coverUrl = proxyMediaUrl(rawCov);
          }
        }
        return {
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
          })),
          podcastCard: nextPodcast
        };
      });

      if (proxiedMessages.length > 0) {
        const sigOf = (m: MuseRichMessage) =>
          `${m.role}::${(m.text || '').trim().slice(0, 120)}::${(m.images || []).length}::${(m.videos || []).length}::${m.podcastCard?.title || ''}`;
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

  const captureMuseSpaceInternal = async (opts?: { domId?: string; title?: string; pinToSidebar?: boolean }) => {
    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 网页视图未就绪' };
    }

    const reqDomId = (opts?.domId || '').trim();
    const reqTitle = (opts?.title || '').trim();
    const beforeUrl = view.webContents.getURL();
    let clickedCardInBg = false;
    if (reqTitle && spaces) {
      const norm = reqTitle.toLowerCase();
      const existing = spaces.listSpaces().find((s) => {
        const st = (s.title || '').trim().toLowerCase();
        return st === norm || (norm.length >= 6 && (st.includes(norm.slice(0, 10)) || norm.includes(st.slice(0, 10))));
      });
      if (existing) {
        const enriched = enrichSpaceItem(existing);
        return {
          ok: true,
          space: enriched,
          publicUrl: enriched.publicUrl,
          message: `已加载交互空间《${existing.title}》`
        };
      }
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

      // If a specific Space card was requested OR no Space iframe is open yet,
      // auto-click the target (or latest visible) "空间 / Space" card in chat and wait for its iframe to mount!
      let autoOpenedTitle = reqTitle;
      if (!extracted || reqDomId || reqTitle) {
        const openRes = (await view.webContents.executeJavaScript(
          `(() => {
            const reqDomId = ${JSON.stringify(reqDomId)};
            const reqTitle = ${JSON.stringify(reqTitle)};
            // Dismiss any accidental "下载应用" modal if open
            const closeBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
              (b) => (b.getBoundingClientRect().width <= 44 && b.getBoundingClientRect().height <= 44)
            );
            if (closeBtn && (document.body?.innerText || '').includes('下载应用')) {
              closeBtn.click();
            }
            let target = reqDomId ? document.querySelector('[data-fmc-space-id=' + JSON.stringify(reqDomId) + ']') : null;
            if (!target && reqTitle) {
              const tagged = Array.from(document.querySelectorAll('[data-fmc-space-id]'));
              const needle = reqTitle.toLowerCase().slice(0, 12);
              target = tagged.find((el) => (el.innerText || '').toLowerCase().includes(needle)) || null;
            }
            if (!target) {
              const tagged = Array.from(document.querySelectorAll('[data-fmc-space-id]'));
              target = tagged[tagged.length - 1] || null;
            }
            if (!target) {
              const divs = Array.from(document.querySelectorAll('div')).filter((el) => {
                if (el.closest('nav, aside, header, form, [role="dialog"]')) return false;
                const r = el.getBoundingClientRect();
                if (r.left < 100 || r.width < 120 || r.height < 60 || r.width > 560) return false;
                const t = (el.innerText || '').trim();
                return t.length >= 4 && t.length <= 160 && /(?:^|\\n)(?:空间|Space)\\s*$/i.test(t);
              });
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
          clickedCardInBg = true;
          autoOpenedTitle = reqTitle || openRes.title || '';
          extracted = null;
          for (let attempt = 0; attempt < 9; attempt++) {
            await new Promise((r) => setTimeout(r, 450));
            extracted = await extractFromSubtreeOrInline();
            if (extracted) break;
          }
        }
      }

      if (extracted?.html) {
        const sp = await spaces.publishHtml({
          title: extracted.title || autoOpenedTitle || '',
          html: extracted.html,
          pinnedToSidebar: opts?.pinToSidebar
        });
        const enriched = enrichSpaceItem(sp);
        broadcast('spaces:updated', enrichSpacesList());
        return {
          ok: true,
          space: enriched,
          publicUrl: enriched.publicUrl,
          message: `已打开交互空间《${sp.title}》`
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
        const dlSpace = await new Promise<import('./spaceManager').PublishedSpace | null>((resolve) => {
          const timer = setTimeout(() => resolve(null), 4500);
          pendingSpaceDownloadWaiters.push((sp) => {
            clearTimeout(timer);
            resolve(sp);
          });
        });
        if (dlSpace) {
          if (opts?.pinToSidebar === false) {
            spaces.setPinned(dlSpace.id, false);
            broadcast('spaces:updated', enrichSpacesList());
          }
          const enriched = enrichSpaceItem(dlSpace);
          return {
            ok: true,
            space: enriched,
            publicUrl: enriched.publicUrl,
            message: `已打开交互空间《${dlSpace.title}》`
          };
        }
        return {
          ok: false,
          message: '后台静默捕获超时，请稍后再试一次'
        };
      }

      return {
        ok: false,
        message: '暂未在后台获取到该空间 HTML，请稍后再试一次'
      };
    } catch (err) {
      return { ok: false, message: `捕获失败：${err instanceof Error ? err.message : String(err)}` };
    } finally {
      // Silently restore hidden background Muse view so subsequent captures stay clean
      if (clickedCardInBg && activeEmbedded !== 'muse' && !view.webContents.isDestroyed()) {
        try {
          if (view.webContents.getURL() !== beforeUrl && view.webContents.navigationHistory.canGoBack()) {
            view.webContents.navigationHistory.goBack();
          } else {
            await view.webContents.executeJavaScript(
              `(() => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
                const closeBtn = document.querySelector('[role="dialog"] button[aria-label*="关闭"], [role="dialog"] button[aria-label*="Close" i]');
                if (closeBtn instanceof HTMLElement) closeBtn.click();
              })()`,
              true
            );
          }
        } catch {
          // ignore silent cleanup errors
        }
      }
    }
  };
  captureMuseSpaceBridge = captureMuseSpaceInternal;
  ipcMain.handle('spaces:captureFromMuse', (_ev, opts?: { domId?: string; title?: string; pinToSidebar?: boolean }) =>
    captureMuseSpaceInternal(opts)
  );
  ipcMain.handle('spaces:setPinned', (_ev, spaceId: string, pinned: boolean) => {
    spaces?.setPinned(spaceId, Boolean(pinned));
    const list = enrichSpacesList();
    broadcast('spaces:updated', list);
    return list;
  });

  ipcMain.handle('spaces:importHtml', async () => {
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
    return { ok: true, space: enriched, publicUrl: enriched.publicUrl, message: `已导入交互空间《${sp.title}》` };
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

  const captureMuseMdInternal = async (opts?: { domId?: string; title?: string; pinToSidebar?: boolean }) => {
    if (!mdDocs) return { ok: false, message: 'Markdown 文档管理器未就绪' };
    const reqDomId = (opts?.domId || '').trim();
    const reqTitle = (opts?.title || '').trim();

    if (reqTitle) {
      const norm = reqTitle.toLowerCase();
      const existing = mdDocs.listDocs().find((d) => {
        const dt = (d.title || '').trim().toLowerCase();
        return dt === norm || (norm.length >= 6 && (dt.includes(norm.slice(0, 10)) || norm.includes(dt.slice(0, 10))));
      });
      if (existing) {
        const read = mdDocs.readDocContent(existing.id);
        if (read) {
          return { ok: true, doc: read.doc, content: read.content, message: `已打开文档《${read.doc.title}》` };
        }
      }
    }

    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 网页视图未就绪' };
    }

    const beforeUrl = view.webContents.getURL();
    const beforePerfCount = (await view.webContents
      .executeJavaScript('performance.getEntriesByType("resource").length', true)
      .catch(() => 0)) as number;
    let clickedCardInBg = false;

    let downloadedDoc: import('./spaceManager').PublishedMdDoc | null = null;
    const onDl = (doc: import('./spaceManager').PublishedMdDoc) => {
      downloadedDoc = doc;
    };
    pendingMdDownloadWaiters.push(onDl);

    const cleanupWaiter = () => {
      const idx = pendingMdDownloadWaiters.indexOf(onDl);
      if (idx >= 0) pendingMdDownloadWaiters.splice(idx, 1);
    };

    try {
      // Layer 1: Locate & click the target MD card (also check direct blob/.md href first!)
      const clickRes = (await view.webContents.executeJavaScript(
        `(async () => {
          const reqDomId = ${JSON.stringify(reqDomId)};
          const reqTitle = ${JSON.stringify(reqTitle)};
          let target = reqDomId ? document.querySelector('[data-fmc-md-id=' + JSON.stringify(reqDomId) + ']') : null;
          if (!target && reqTitle) {
            const tagged = Array.from(document.querySelectorAll('[data-fmc-md-id]'));
            const needle = reqTitle.toLowerCase().slice(0, 12);
            target = tagged.find((el) => (el.innerText || '').toLowerCase().includes(needle)) || null;
          }
          if (!target) {
            const tagged = Array.from(document.querySelectorAll('[data-fmc-md-id]'));
            target = tagged[tagged.length - 1] || null;
          }
          if (!target) {
            const allDivs = Array.from(document.querySelectorAll('div, article, button, a')).filter((el) => {
              if (el.closest('nav, aside, header, form, [role="dialog"]')) return false;
              const r = el.getBoundingClientRect();
              if (r.left < 100 || r.width < 100 || r.height < 40 || r.width > 640) return false;
              const t = (el.innerText || '').trim();
              if (reqTitle && t.toLowerCase().includes(reqTitle.toLowerCase().slice(0, 10))) return true;
              return t.length >= 4 && t.length <= 260 && /(?:^|\\n)(?:MD|Markdown)\\s*$/i.test(t);
            });
            allDivs.sort((a, b) => (a.getBoundingClientRect().width * a.getBoundingClientRect().height) - (b.getBoundingClientRect().width * b.getBoundingClientRect().height));
            target = allDivs[0] || null;
          }
          if (!target || !(target instanceof HTMLElement)) {
            return { clicked: false, title: reqTitle, directText: '' };
          }
          const lines = (target.innerText || '').replace(/\\n+(?:MD|Markdown)\\s*$/i, '').split('\\n').map((s) => s.trim()).filter(Boolean);
          const cardTitle = reqTitle || lines[lines.length - 1] || lines[0] || 'Muse Markdown 文档';

          // Check direct blob: or .md anchor on the card first
          const link = target.closest('a') || target.querySelector('a[href]');
          if (link && link instanceof HTMLAnchorElement) {
            const href = link.href || '';
            if (href.startsWith('blob:') || /\\.md(?:\\?|$)/i.test(href)) {
              try {
                const resp = await fetch(href, { credentials: 'include' });
                const text = await resp.text();
                if (text && text.trim().length > 20) {
                  return { clicked: true, title: cardTitle, directText: text };
                }
              } catch {}
            }
          }

          target.scrollIntoView({ behavior: 'auto', block: 'center' });
          target.click();
          const clickable = target.querySelector('a, button, [role="button"]');
          if (clickable && clickable instanceof HTMLElement) clickable.click();
          return { clicked: true, title: cardTitle, directText: '' };
        })()`,
        true
      )) as { clicked?: boolean; title?: string; directText?: string };

      if (clickRes?.clicked) clickedCardInBg = true;
      const effectiveTitle = (reqTitle || clickRes?.title || 'Muse Markdown 文档').trim();

      if (clickRes?.directText && clickRes.directText.trim().length > 20) {
        const doc = mdDocs.publishMarkdown({
          title: effectiveTitle,
          content: clickRes.directText,
          source: 'muse_capture',
          pinnedToSidebar: opts?.pinToSidebar
        });
        broadcast('mddocs:updated', mdDocs.listDocs());
        return { ok: true, doc, content: clickRes.directText, message: `已打开文档《${doc.title}》` };
      }

      // Layer 2.5: Check newly fetched .md / text/markdown resource URLs via Performance API (100% lossless!)
      const fetchNewlyLoadedMarkdownResource = async (): Promise<string> => {
        try {
          const text = (await view.webContents.executeJavaScript(
            `(async () => {
              const entries = performance.getEntriesByType('resource').slice(${Math.max(0, beforePerfCount)});
              const candidates = entries
                .map((e) => e.name || '')
                .filter((u) => /^https?:\\/\\//i.test(u) && !/\\.(?:js|mjs|css|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|mp3|m4a|mp4|webm)(?:\\?|$)/i.test(u))
                .filter((u) => /\\.md(?:\\?|$)|markdown|artifact|document|file|download|content|raw/i.test(u))
                .reverse()
                .slice(0, 8);
              for (const u of candidates) {
                try {
                  const r = await fetch(u, { credentials: 'include' });
                  if (!r.ok) continue;
                  const ct = (r.headers.get('content-type') || '').toLowerCase();
                  if (ct.includes('image/') || ct.includes('audio/') || ct.includes('video/') || ct.includes('javascript') || ct.includes('css') || ct.includes('html')) continue;
                  const body = await r.text();
                  const trimmed = (body || '').trim();
                  if (trimmed.length < 40 || trimmed.length > 500000) continue;
                  if (ct.includes('markdown') || ct.includes('text/plain') || /\\.md(?:\\?|$)/i.test(u)) {
                    if (!trimmed.startsWith('{') && !trimmed.startsWith('<!doctype') && !trimmed.startsWith('<html')) {
                      return trimmed;
                    }
                  }
                  if (trimmed.startsWith('{')) {
                    try {
                      const obj = JSON.parse(trimmed);
                      const found = obj?.content || obj?.markdown || obj?.data?.content || obj?.data?.markdown || obj?.text;
                      if (typeof found === 'string' && found.trim().length > 60 && /^#|\\n##|\\n-\\s|\\|.+\\|/m.test(found)) {
                        return found.trim();
                      }
                    } catch {}
                  }
                } catch {}
              }
              return '';
            })()`,
            true
          )) as string;
          return (text || '').trim();
        } catch {
          return '';
        }
      };

      // Layer 2 & 3: Poll for will-download, resource fetch, OR newly opened document preview pane / dialog / iframe!
      const extractStructuredMarkdownFromDom = async (): Promise<string> => {
        // 2a. Check child frames first (in case Muse renders MD inside a sandboxed preview frame)
        try {
          const mainFrame = view.webContents.mainFrame;
          const childFrames = (mainFrame.framesInSubtree || []).filter((f) => f !== mainFrame);
          for (const fr of childFrames) {
            try {
              const txt = (await fr.executeJavaScript(
                `(() => {
                  const raw = (document.querySelector('pre, textarea')?.textContent || document.body?.innerText || '').trim();
                  return raw.length > 40 ? raw : '';
                })()`,
                true
              )) as string;
              if (txt && txt.length > 40) return txt;
            } catch {
              // ignore detached frame
            }
          }
        } catch {
          // ignore
        }

        // 2b. Inspect opened right-hand document drawer / modal / dialog / markdown prose container in mainFrame
        const res = (await view.webContents.executeJavaScript(
          `(async () => {
            const titleHint = ${JSON.stringify(effectiveTitle.slice(0, 14).toLowerCase())};
            const hasChatComposer = (el) =>
              Boolean(
                el.querySelector(
                  'form textarea, textarea[placeholder*="发送"], textarea[placeholder*="输入"], textarea[placeholder*="消息"], textarea[placeholder*="Ask" i], textarea[placeholder*="Message" i], [contenteditable="true"][data-placeholder], [contenteditable="true"][aria-placeholder]'
                )
              );
            const toMd = (root) => {
              if (!root) return '';
              const rawPre = root.querySelector('textarea, pre > code.language-markdown');
              if (rawPre && (rawPre.value || rawPre.textContent || '').trim().length > 40) {
                return (rawPre.value || rawPre.textContent || '').trim();
              }
              const walk = (node) => {
                if (!node) return '';
                if (node.nodeType === 3) return node.nodeValue || '';
                if (node.nodeType !== 1) return '';
                const el = node;
                const tag = el.tagName.toLowerCase();
                if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'noscript' || tag === 'button') return '';
                const style = window.getComputedStyle(el);
                if (style && (style.display === 'none' || style.visibility === 'hidden')) return '';
                const inner = () => Array.from(el.childNodes).map(walk).join('');
                if (/^h[1-6]$/.test(tag)) {
                  const lvl = Number(tag[1]);
                  const txt = inner().trim();
                  return txt ? '\\n\\n' + '#'.repeat(lvl) + ' ' + txt + '\\n\\n' : '';
                }
                if (tag === 'pre') {
                  const code = (el.innerText || el.textContent || '').replace(/\\n$/, '');
                  return code ? '\\n\\n\`\`\`\\n' + code + '\\n\`\`\`\\n\\n' : '';
                }
                if (tag === 'code') {
                  const txt = (el.textContent || '').trim();
                  return txt ? '\`' + txt + '\`' : '';
                }
                if (tag === 'strong' || tag === 'b') {
                  const txt = inner().trim();
                  return txt ? '**' + txt + '**' : '';
                }
                if (tag === 'blockquote') {
                  const txt = inner().trim();
                  return txt ? '\\n\\n' + txt.split('\\n').map((l) => '> ' + l).join('\\n') + '\\n\\n' : '';
                }
                if (tag === 'li') {
                  const txt = inner().trim();
                  return txt ? '\\n- ' + txt : '';
                }
                if (tag === 'ul' || tag === 'ol') {
                  return '\\n' + inner() + '\\n\\n';
                }
                if (tag === 'table') {
                  const rows = Array.from(el.querySelectorAll('tr')).map((tr) =>
                    Array.from(tr.querySelectorAll('th, td')).map((c) => (c.innerText || '').replace(/\\s+/g, ' ').trim())
                  ).filter((r) => r.length > 0);
                  if (rows.length === 0) return '';
                  const head = '| ' + rows[0].join(' | ') + ' |';
                  const sep = '| ' + rows[0].map(() => '---').join(' | ') + ' |';
                  const body = rows.slice(1).map((r) => '| ' + r.join(' | ') + ' |');
                  return '\\n\\n' + [head, sep, ...body].join('\\n') + '\\n\\n';
                }
                if (tag === 'hr') return '\\n\\n---\\n\\n';
                if (tag === 'br') return '\\n';
                if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article') {
                  const txt = inner().trim();
                  return txt ? '\\n' + txt + '\\n' : '';
                }
                return inner();
              };
              return walk(root).replace(/\\n{3,}/g, '\\n\\n').trim();
            };

            // Check any blob/.md download links now mounted in dialogs or right-side drawers
            const dlLinks = Array.from(document.querySelectorAll('a[href^="blob:"], a[download], a[href*=".md"]')).filter((a) => {
              const r = a.getBoundingClientRect();
              return r.left > 140 && r.width > 0;
            });
            for (const a of dlLinks) {
              try {
                const resp = await fetch(a.href, { credentials: 'include' });
                const text = await resp.text();
                if (text && text.trim().length > 30) return { md: text.trim(), hasDlBtn: false };
              } catch {}
            }

            // Look for newly opened modal / dialog / right-half document pane (r.left >= window.innerWidth * 0.35 or [role="dialog"])
            const vw = window.innerWidth || 1200;
            const vh = window.innerHeight || 800;
            const candidates = [];
            const sel = '[role="dialog"], [aria-modal="true"], aside, section, main, article, div';
            for (const el of Array.from(document.querySelectorAll(sel))) {
              if (el.closest('nav')) continue;
              const r = el.getBoundingClientRect();
              if (r.width < 260 || r.height < 220) continue;
              const isDialog = el.matches('[role="dialog"], [aria-modal="true"]');
              const isRightDrawer = r.left >= vw * 0.36 && r.width >= 300 && r.height >= vh * 0.45;
              const isFullViewer = r.left >= 60 && r.width >= vw * 0.55 && r.height >= vh * 0.65 && (el.querySelector('h1, h2, table, pre') !== null) && !hasChatComposer(el);
              if (!isDialog && !isRightDrawer && !isFullViewer) continue;
              const txt = (el.innerText || '').trim();
              if (txt.length < 60) continue;
              if (txt.includes('下载应用') && txt.length < 300) continue;
              if (hasChatComposer(el)) continue;
              const hasHeading = Boolean(el.querySelector('h1, h2, h3, table, ul, ol, pre'));
              const titleMatch = titleHint && txt.toLowerCase().includes(titleHint) ? 2000 : 0;
              const score = titleMatch + (isDialog ? 1500 : 0) + (isRightDrawer ? 1200 : 0) + (hasHeading ? 600 : 0) + Math.min(2000, txt.length) - (r.width * r.height) / 20000;
              candidates.push({ el, score, txtLen: txt.length });
            }
            candidates.sort((a, b) => b.score - a.score);
            const best = candidates[0];
            if (best) {
              const dlBtn = Array.from(best.el.querySelectorAll('button, a, [role="button"]')).find((b) => {
                const br = b.getBoundingClientRect();
                if (br.width < 14 || br.height < 14 || br.top > 200) return false;
                const t = (b.innerText || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
                if (!t || /(应用|App|客户端|二维码|扫码|Install|iOS|Android)/i.test(t)) return false;
                return /(下载|导出|Download|Export)/i.test(t);
              });
              const md = toMd(best.el);
              if (dlBtn && dlBtn instanceof HTMLElement) {
                return { md, hasDlBtn: true };
              }
              return { md, hasDlBtn: false };
            }
            return { md: '', hasDlBtn: false };
          })()`,
          true
        )) as { md?: string; hasDlBtn?: boolean };

        return res?.md || '';
      };

      let extractedMd = '';
      let triedDlClick = false;
      for (let attempt = 0; attempt < 9; attempt++) {
        await new Promise((r) => setTimeout(r, 450));
        if (downloadedDoc) break;

        if (attempt === 1 || attempt === 3) {
          const fromRes = await fetchNewlyLoadedMarkdownResource();
          if (fromRes && fromRes.length >= 40) {
            extractedMd = fromRes;
            break;
          }
        }

        if (!triedDlClick && attempt >= 1) {
          // Safely check if an opened document viewer has a Download button for lossless raw .md
          const clickedDl = (await view.webContents.executeJavaScript(
            `(() => {
              const dlBtn = Array.from(document.querySelectorAll('[role="dialog"] button, [role="dialog"] a, header button, button, a')).find((b) => {
                if (b.closest('nav')) return false;
                const r = b.getBoundingClientRect();
                if (r.left < 220 || r.top > 180 || r.width < 14 || r.height < 14) return false;
                const t = (b.innerText || b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
                if (!t || /(应用|App|客户端|二维码|扫码|Install|iOS|Android)/i.test(t)) return false;
                return /(下载|导出|Download|Export)/i.test(t);
              });
              if (dlBtn && dlBtn instanceof HTMLElement) {
                dlBtn.click();
                return true;
              }
              return false;
            })()`,
            true
          )) as boolean;
          if (clickedDl) {
            triedDlClick = true;
            await new Promise((r) => setTimeout(r, 1200));
            if (downloadedDoc) break;
          }
        }

        const candidate = await extractStructuredMarkdownFromDom();
        if (candidate && candidate.length >= 60) {
          extractedMd = candidate;
          if (attempt >= 2) break;
        }
      }

      const resolvedDl = downloadedDoc as import('./spaceManager').PublishedMdDoc | null;
      if (resolvedDl) {
        if (opts?.pinToSidebar === false) {
          mdDocs.setPinned(resolvedDl.id, false);
          broadcast('mddocs:updated', mdDocs.listDocs());
        }
        const read = mdDocs.readDocContent(resolvedDl.id);
        return {
          ok: true,
          doc: read?.doc || resolvedDl,
          content: read?.content || '',
          message: `已打开文档《${resolvedDl.title}》`
        };
      }

      if (extractedMd && extractedMd.length >= 40) {
        const doc = mdDocs.publishMarkdown({
          title: effectiveTitle,
          content: extractedMd,
          source: 'muse_capture',
          pinnedToSidebar: opts?.pinToSidebar
        });
        broadcast('mddocs:updated', mdDocs.listDocs());
        return {
          ok: true,
          doc,
          content: extractedMd,
          message: `已打开文档《${doc.title}》`
        };
      }

      return {
        ok: false,
        message: '后台静默读取该 MD 文档暂未获取到正文，请稍后再试一次'
      };
    } catch (err) {
      return { ok: false, message: `捕获 MD 失败：${err instanceof Error ? err.message : String(err)}` };
    } finally {
      cleanupWaiter();
      if (clickedCardInBg && activeEmbedded !== 'muse' && !view.webContents.isDestroyed()) {
        try {
          if (view.webContents.getURL() !== beforeUrl && view.webContents.navigationHistory.canGoBack()) {
            view.webContents.navigationHistory.goBack();
          } else {
            await view.webContents.executeJavaScript(
              `(() => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
                const closeBtn = document.querySelector('[role="dialog"] button[aria-label*="关闭"], [role="dialog"] button[aria-label*="Close" i]');
                if (closeBtn instanceof HTMLElement) closeBtn.click();
              })()`,
              true
            );
          }
        } catch {
          // ignore silent cleanup errors
        }
      }
    }
  };
  captureMuseMdBridge = captureMuseMdInternal;
  ipcMain.handle('mddocs:captureFromMuse', (_ev, opts?: { domId?: string; title?: string; pinToSidebar?: boolean }) =>
    captureMuseMdInternal(opts)
  );
  ipcMain.handle('mddocs:setPinned', (_ev, docId: string, pinned: boolean) => {
    mdDocs?.setPinned(docId, Boolean(pinned));
    const list = mdDocs?.listDocs() || [];
    broadcast('mddocs:updated', list);
    return list;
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

  ipcMain.handle('mddocs:import', async () => {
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
    return { ok: true, doc, message: `已收录 Markdown 文档《${doc.title}》` };
  });

  ipcMain.handle('mddocs:delete', (_ev, docId: string) => {
    mdDocs?.deleteDoc(docId);
    const list = mdDocs?.listDocs() || [];
    broadcast('mddocs:updated', list);
    return list;
  });

  // ==================== PODCASTS / AUDIO BRIEFINGS ====================
  ipcMain.handle('podcasts:list', () => enrichPodcastsList());

  const captureMusePodcastInternal = async (opts?: {
    domId?: string;
    title?: string;
    coverUrl?: string;
    durationText?: string;
    pinToSidebar?: boolean;
  }) => {
    if (!podcasts) return { ok: false, message: '播客管理器未就绪' };
    if (opts?.title) {
      const existing = podcasts.findByTitle(opts.title);
      if (existing) {
        return {
          ok: true,
          podcast: enrichPodcastItem(existing),
          message: `已从本地缓存加载《${existing.title}》`
        };
      }
    }

    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 视图未就绪' };
    }

    const domId = (opts?.domId || '').trim();
    const readDirectAudioFromDom = async () =>
      (await view.webContents.executeJavaScript(
        `(async () => {
          const domId = ${JSON.stringify(domId)};
          let card = domId ? document.querySelector('[data-fmc-podcast-id=' + JSON.stringify(domId) + ']') : null;
          if (!card) {
            const all = Array.from(document.querySelectorAll('[data-fmc-podcast-id]'));
            card = all[all.length - 1] || null;
          }
          const root = card || document;
          const aud = root.querySelector('audio') || document.querySelector('audio');
          const src = aud ? (aud.currentSrc || aud.src || (aud.querySelector('source') && aud.querySelector('source').src) || '') : '';
          let title = '';
          let durationText = '';
          let coverUrl = '';
          if (card instanceof HTMLElement) {
            const raw = (card.innerText || '').trim();
            const times = raw.match(/\\b\\d{1,2}:\\d{2}\\b/g) || [];
            const nonZero = times.filter((t) => !/^0+:00$/.test(t));
            durationText = nonZero[nonZero.length - 1] || times[times.length - 1] || '';
            const lines = raw
              .split('\\n')
              .map((l) => l.trim())
              .filter((l) => l && !/^(?:播客|Podcast|Audio\\s*Overview)$/i.test(l) && !/^\\d{1,2}:\\d{2}/.test(l) && !/^(?:0\\.5|0\\.75|1|1\\.25|1\\.5|1\\.75|2)(?:\\.0)?x$/i.test(l) && !/^[+-]?(?:10|15|30)$/.test(l));
            title = (lines[0] || '').slice(0, 100);
            const img = card.querySelector('img');
            if (img) coverUrl = img.currentSrc || img.src || '';
          }
          if (src && src.startsWith('blob:')) {
            try {
              const resp = await fetch(src);
              const ab = await resp.arrayBuffer();
              const bytes = new Uint8Array(ab);
              let bin = '';
              const chunk = 0x8000;
              for (let i = 0; i < bytes.length; i += chunk) {
                bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
              }
              return { src, blobBase64: btoa(bin), mimeType: resp.headers.get('content-type') || 'audio/mpeg', title, durationText, coverUrl };
            } catch {}
          }
          return { src, title, durationText, coverUrl };
        })()`,
        true
      )) as {
        src?: string;
        blobBase64?: string;
        mimeType?: string;
        title?: string;
        durationText?: string;
        coverUrl?: string;
      };

    try {
      let info = await readDirectAudioFromDom();
      const effectiveTitle = (opts?.title || info?.title || 'Muse 音频播客').trim();
      const effectiveDuration = (opts?.durationText || info?.durationText || '').trim() || undefined;
      const effectiveCover = (opts?.coverUrl || info?.coverUrl || '').trim() || undefined;

      // Case 1: Blob audio already in DOM
      if (info?.blobBase64) {
        const buf = Buffer.from(info.blobBase64, 'base64');
        const cover = await fetchCoverBufferBestEffort(effectiveCover);
        const pod = podcasts.publishFromBuffer({
          title: effectiveTitle,
          durationText: effectiveDuration,
          buffer: buf,
          mimeType: info.mimeType || 'audio/mpeg',
          coverBuffer: cover.buf,
          coverMimeType: cover.ct,
          source: 'muse_capture',
          pinnedToSidebar: opts?.pinToSidebar
        });
        broadcast('podcasts:updated', enrichPodcastsList());
        return { ok: true, podcast: enrichPodcastItem(pod), message: `已捕获播客《${pod.title}》` };
      }

      // Case 2: Direct HTTPS audio URL already in DOM
      if (info?.src && /^https?:\/\//i.test(info.src)) {
        const pod = await archiveMusePodcastFromUrl({
          audioUrl: info.src,
          title: effectiveTitle,
          durationText: effectiveDuration,
          coverUrl: effectiveCover,
          pinnedToSidebar: opts?.pinToSidebar
        });
        if (pod) {
          return { ok: true, podcast: enrichPodcastItem(pod), message: `已捕获播客《${pod.title}》` };
        }
      }

      // Case 3: Lazy-loaded audio -> silently mute hidden Muse view, click card's center Play button to trigger fetch, sniff URL, then pause & unmute!
      const beforeAt = Date.now();
      const prevMuted = view.webContents.isAudioMuted();
      view.webContents.setAudioMuted(true);
      let clickedPlay = false;
      try {
        clickedPlay = (await view.webContents.executeJavaScript(
          `(() => {
            const domId = ${JSON.stringify(domId)};
            let card = domId ? document.querySelector('[data-fmc-podcast-id=' + JSON.stringify(domId) + ']') : null;
            if (!card) {
              const all = Array.from(document.querySelectorAll('[data-fmc-podcast-id]'));
              card = all[all.length - 1] || null;
            }
            if (!card || !(card instanceof HTMLElement)) return false;
            const btns = Array.from(card.querySelectorAll('button, [role="button"]')).filter((b) => {
              const r = b.getBoundingClientRect();
              return r.width >= 16 && r.height >= 16;
            });
            if (btns.length === 0) return false;
            const byLabel = btns.find((b) =>
              /^(?:播放|Play|暂停|Pause)$/i.test((b.getAttribute('aria-label') || b.getAttribute('title') || b.innerText || '').trim())
            );
            const target = byLabel || btns[Math.floor(btns.length / 2)];
            if (target instanceof HTMLElement) {
              target.scrollIntoView({ block: 'center' });
              target.click();
              return true;
            }
            return false;
          })()`,
          true
        )) as boolean;

        if (clickedPlay) {
          let capturedSniff: { url: string; contentType: string } | null = null;
          for (let attempt = 0; attempt < 14; attempt++) {
            await new Promise((r) => setTimeout(r, 350));
            const fresh = sniffedMuseAudios.find((x) => x.seenAt >= beforeAt - 1200);
            if (fresh) {
              capturedSniff = fresh;
              break;
            }
            info = await readDirectAudioFromDom();
            if (info?.blobBase64 || (info?.src && /^https?:\/\//i.test(info.src))) {
              break;
            }
          }

          // Pause Muse playback immediately so hidden view never overlaps our native player
          await view.webContents
            .executeJavaScript(
              `(() => {
                for (const a of Array.from(document.querySelectorAll('audio'))) {
                  try { a.pause(); } catch {}
                }
                const domId = ${JSON.stringify(domId)};
                let card = domId ? document.querySelector('[data-fmc-podcast-id=' + JSON.stringify(domId) + ']') : null;
                if (!card) {
                  const all = Array.from(document.querySelectorAll('[data-fmc-podcast-id]'));
                  card = all[all.length - 1] || null;
                }
                if (card instanceof HTMLElement) {
                  const btns = Array.from(card.querySelectorAll('button, [role="button"]'));
                  const pauseBtn =
                    btns.find((b) => /暂停|Pause/i.test((b.getAttribute('aria-label') || b.getAttribute('title') || b.innerText || '').trim())) ||
                    btns[Math.floor(btns.length / 2)];
                  if (pauseBtn instanceof HTMLElement) pauseBtn.click();
                }
              })()`,
              true
            )
            .catch(() => {});

          if (capturedSniff) {
            const pod = await archiveMusePodcastFromUrl({
              audioUrl: capturedSniff.url,
              title: effectiveTitle,
              durationText: effectiveDuration,
              coverUrl: effectiveCover,
              mimeType: capturedSniff.contentType,
              pinnedToSidebar: opts?.pinToSidebar
            });
            if (pod) {
              return { ok: true, podcast: enrichPodcastItem(pod), message: `已捕获播客《${pod.title}》` };
            }
          }
          if (info?.blobBase64) {
            const buf = Buffer.from(info.blobBase64, 'base64');
            const cover = await fetchCoverBufferBestEffort(effectiveCover);
            const pod = podcasts.publishFromBuffer({
              title: effectiveTitle,
              durationText: effectiveDuration,
              buffer: buf,
              mimeType: info.mimeType || 'audio/mpeg',
              coverBuffer: cover.buf,
              coverMimeType: cover.ct,
              source: 'muse_capture',
              pinnedToSidebar: opts?.pinToSidebar
            });
            broadcast('podcasts:updated', enrichPodcastsList());
            return { ok: true, podcast: enrichPodcastItem(pod), message: `已捕获播客《${pod.title}》` };
          }
          if (info?.src && /^https?:\/\//i.test(info.src)) {
            const pod = await archiveMusePodcastFromUrl({
              audioUrl: info.src,
              title: effectiveTitle,
              durationText: effectiveDuration,
              coverUrl: effectiveCover,
              pinnedToSidebar: opts?.pinToSidebar
            });
            if (pod) {
              return { ok: true, podcast: enrichPodcastItem(pod), message: `已捕获播客《${pod.title}》` };
            }
          }
        }
      } finally {
        view.webContents.setAudioMuted(prevMuted);
      }

      // Final fallback: latest sniffed audio if available
      if (sniffedMuseAudios.length > 0) {
        const latest = sniffedMuseAudios[0];
        const pod = await archiveMusePodcastFromUrl({
          audioUrl: latest.url,
          title: effectiveTitle,
          durationText: effectiveDuration,
          coverUrl: effectiveCover,
          mimeType: latest.contentType,
          pinnedToSidebar: opts?.pinToSidebar
        });
        if (pod) {
          return { ok: true, podcast: enrichPodcastItem(pod), message: `已捕获播客《${pod.title}》` };
        }
      }

      return {
        ok: false,
        message: '后台静默捕获暂未拦截到播客音频流，请稍后再试一次'
      };
    } catch (err) {
      return { ok: false, message: `播客捕获失败：${err instanceof Error ? err.message : String(err)}` };
    }
  };
  captureMusePodcastBridge = captureMusePodcastInternal;

  ipcMain.handle(
    'podcasts:captureFromMuse',
    (_ev, opts?: { domId?: string; title?: string; coverUrl?: string; durationText?: string; pinToSidebar?: boolean }) =>
      captureMusePodcastInternal(opts)
  );
  ipcMain.handle('podcasts:setPinned', (_ev, podcastId: string, pinned: boolean) => {
    podcasts?.setPinned(podcastId, Boolean(pinned));
    const list = enrichPodcastsList();
    broadcast('podcasts:updated', list);
    return list;
  });

  ipcMain.handle('podcasts:importAudio', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, message: '窗口未就绪' };
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择音频 / 播客文件导入',
      properties: ['openFile'],
      filters: [{ name: '音频播客文件', extensions: ['mp3', 'm4a', 'wav', 'ogg', 'aac', 'opus', 'webm'] }]
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return { ok: false, message: '已取消选择' };
    }
    const pod = podcasts.publishFromFile(picked.filePaths[0], { source: 'import' });
    const enriched = enrichPodcastItem(pod);
    broadcast('podcasts:updated', enrichPodcastsList());
    return { ok: true, podcast: enriched, message: `已收录音频播客《${pod.title}》` };
  });

  ipcMain.handle('podcasts:delete', (_ev, podcastId: string) => {
    podcasts?.deletePodcast(podcastId);
    const list = enrichPodcastsList();
    broadcast('podcasts:updated', list);
    return list;
  });

  ipcMain.handle('podcasts:openCardInMuse', async (_ev, domId: string) => {
    const view = ensureEmbeddedView('muse');
    if (!view || view.webContents.isDestroyed()) {
      return { ok: false, message: 'Muse 视图未就绪' };
    }
    try {
      const ok = (await view.webContents.executeJavaScript(
        `(() => {
          const el = document.querySelector('[data-fmc-podcast-id=${JSON.stringify(domId)}]');
          if (!el || !(el instanceof HTMLElement)) return false;
          el.scrollIntoView({ behavior: 'auto', block: 'center' });
          return true;
        })()`,
        true
      )) as boolean;
      return ok ? { ok: true, message: '已定位到播客卡片' } : { ok: false, message: '已切换至网页视图' };
    } catch {
      return { ok: false, message: '已切换至网页视图' };
    }
  });

  ipcMain.handle('podcasts:saveToDisk', async (_ev, podcastId: string) => {
    const pod = podcasts?.getPodcast(podcastId);
    if (!pod || !fs.existsSync(pod.audioPath)) {
      return { ok: false, message: '未找到该播客音频文件' };
    }
    if (!mainWindow || mainWindow.isDestroyed()) {
      return { ok: false, message: '窗口未就绪' };
    }
    const ext = path.extname(pod.audioPath) || '.mp3';
    const safeName = `${pod.title.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60)}${ext}`;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '另存播客音频文件',
      defaultPath: path.join(app.getPath('downloads'), safeName),
      filters: [{ name: '音频文件', extensions: [ext.replace(/^\./, '')] }]
    });
    if (res.canceled || !res.filePath) return { ok: false, message: '已取消保存' };
    fs.copyFileSync(pod.audioPath, res.filePath);
    return { ok: true, path: res.filePath, message: '播客音频已保存' };
  });

  const clickMuseActionInternal = async (actionId: string) => {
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
  };
  clickMuseActionBridge = clickMuseActionInternal;
  ipcMain.handle('muse:clickAction', async (_ev, actionId: string) =>
    clickMuseActionInternal(actionId)
  );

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
    const snap = await quotas.getQuota(cliId, force);
    pushSanitizedMobileStateSoon();
    return snap;
  });

  ipcMain.handle('cli:getAllQuotas', async (_ev, force = false, cliIds?: string[]) => {
    const st = store.getState();
    const ids =
      Array.isArray(cliIds) && cliIds.length > 0
        ? cliIds
        : Array.from(
            new Set([
              'antigravity',
              'codex',
              ...Object.entries(st.cliConfigs || {})
                .filter(([, cfg]) => Boolean(cfg?.enabled))
                .map(([id]) => id)
            ])
          );
    const result = await quotas.getAllQuotas(ids, force);
    pushSanitizedMobileStateSoon();
    return result;
  });

  ipcMain.handle('cli:scanModels', async (_ev, cliId: string, draft?: Partial<CliUserConfig>) => {
    return scanCliModels(cliId, draft);
  });

  ipcMain.handle('cli:saveConfig', (_ev, cliId: string, cfg: CliUserConfig) => {
    store.update((s) => {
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
    groupOrg?.syncProjectsAndMembers(true);
    const syncedSt = store.getState();
    broadcast('state:changed', syncedSt);
    scheduleBriefAutoSync(2500);
    return syncedSt;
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
      groupOrg?.syncProjectsAndMembers(true);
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
      groupOrg?.syncProjectsAndMembers(true);
      const st = store.getState();
      broadcast('state:changed', st);
      return st;
    }
  );

  ipcMain.handle('project:delete', (_ev, id: string) => {
    store.deleteProject(id);
    groupOrg?.syncProjectsAndMembers(true);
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
      groupOrg?.syncProjectsAndMembers(true);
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
    const res = await triggerMuseBenchmarkRefresh(true);
    return {
      ...benchmarks.getCache(),
      cloudSyncRequested: res.ok,
      cloudMessage: res.message
    };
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
    const res = await runner.dispatch(req);
    groupOrg?.syncProjectsAndMembers();
    return res;
  });

  ipcMain.handle('task:cancel', (_ev, taskId: string) => {
    return runner.cancel(taskId);
  });

  ipcMain.handle('muse:getBrief', async () => {
    const clis = await scanLocalClis(store.getState());
    return buildMuseBrief(store.getState(), clis, benchmarks?.getCache().digest);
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

  ipcMain.handle('research:read', (_ev, id: string) => {
    const note = (store.getState().researchNotes || []).find((n) => n.id === id);
    if (!note) return { ok: false, message: '未找到该调研笔记' };
    let content = '';
    if (note.savedFilePath && fs.existsSync(note.savedFilePath)) {
      try {
        content = fs.readFileSync(note.savedFilePath, 'utf-8');
      } catch {
        content = '';
      }
    }
    if (!content.trim()) {
      const parts = [
        `# ${note.title}`,
        '',
        note.projectName ? `- **所属项目**：${note.projectName}` : '',
        `- **收录时间**：${new Date(note.createdAt).toLocaleString('zh-CN')}`,
        note.sources && note.sources.length > 0
          ? `- **参考来源**：\n${note.sources.map((u) => `  - ${u}`).join('\n')}`
          : '',
        '',
        '## 核心摘要',
        note.summary || '（暂无更多正文内容）'
      ].filter((line) => line !== '');
      content = parts.join('\n');
    }
    return { ok: true, note, content };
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
      target: 'muse',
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
      return true;
    }
  );

  ipcMain.handle('browser:hideAll', () => {
    hideAllEmbeddedViews();
    return true;
  });

  ipcMain.handle('browser:navigate', (_ev, target: 'muse', url: string) => {
    const v = embeddedViews[target];
    if (v && url.trim()) {
      const normalized = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
      void v.webContents.loadURL(normalized);
      return true;
    }
    return false;
  });

  ipcMain.handle('browser:reload', (_ev, target: 'muse') => {
    embeddedViews[target]?.webContents.reload();
    return true;
  });

  ipcMain.handle('browser:goBack', (_ev, target: 'muse') => {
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
    if (typeof patch.keepAwakeOnTunnel === 'boolean') {
      keepAwake?.setKeepAwakeOnTunnel(patch.keepAwakeOnTunnel);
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
    if (patch.autoFetchBenchmarks !== undefined && benchmarks) {
      benchmarks.startDailyScheduler(
        st.workflow.autoFetchBenchmarks !== false,
        async () => (await triggerMuseBenchmarkRefresh(false)).ok
      );
    }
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

  // ---- Project Group Chat & Department Organization IPCs ----
  ipcMain.handle('org:proposeTeam', async (_ev, params: Parameters<GroupOrgManager['proposeTeam']>[0]) => {
    const res = await groupOrg.proposeTeam(params);
    return { ...res, state: store.getState() };
  });
  ipcMain.handle('org:confirmRoster', async (_ev, input: Parameters<GroupOrgManager['confirmRoster']>[0]) => {
    const res = await groupOrg.confirmRoster(input);
    return { ...res, state: store.getState() };
  });
  ipcMain.handle('org:cancelPendingProposal', () => {
    groupOrg.cancelPendingMuseProposal();
    return store.getState();
  });
  ipcMain.handle('org:sendGroupMessage', async (_ev, params: Parameters<GroupOrgManager['sendGroupMessage']>[0]) => {
    const res = await groupOrg.sendGroupMessage(params);
    return { ...res, state: store.getState() };
  });
  ipcMain.handle('org:createProjectGroup', (_ev, input: Parameters<GroupOrgManager['createProjectGroup']>[0]) => {
    const group = groupOrg.createProjectGroup(input);
    return { group, state: store.getState() };
  });
  ipcMain.handle('org:deleteGroup', (_ev, groupId: string) => {
    groupOrg.deleteGroup(groupId);
    return store.getState();
  });
  ipcMain.handle('org:createDepartment', (_ev, input: Parameters<GroupOrgManager['createDepartment']>[0]) => {
    const res = groupOrg.createDepartment(input);
    return { ...res, state: store.getState() };
  });
  ipcMain.handle('org:deleteDepartment', (_ev, deptId: string) => {
    groupOrg.deleteDepartment(deptId);
    return store.getState();
  });
  ipcMain.handle('org:updateMember', (_ev, memberId: string, patch: Parameters<GroupOrgManager['updateMember']>[1]) => {
    const member = groupOrg.updateMember(memberId, patch);
    return { member, state: store.getState() };
  });
  ipcMain.handle(
    'org:addMemberToGroup',
    (_ev, groupId: string, params: Parameters<GroupOrgManager['addMemberToGroup']>[1]) => {
      const res = groupOrg.addMemberToGroup(groupId, params);
      return { ...res, state: store.getState() };
    }
  );
  ipcMain.handle('org:removeMemberFromGroup', (_ev, groupId: string, memberId: string) => {
    const group = groupOrg.removeMemberFromGroup(groupId, memberId);
    return { group, state: store.getState() };
  });
  ipcMain.handle(
    'org:sendMemberProcessMessage',
    async (_ev, params: Parameters<GroupOrgManager['sendMemberProcessMessage']>[0]) => {
      const res = await groupOrg.sendMemberProcessMessage(params);
      return { ...res, state: store.getState() };
    }
  );
  ipcMain.handle('org:openMemberDm', (_ev, memberId: string) => {
    const group = groupOrg.openMemberDm(memberId);
    return { group, state: store.getState() };
  });
  ipcMain.handle('org:setDecisionMode', (_ev, mode: 'smart' | 'habit' | 'custom') => {
    groupOrg.setDecisionMode(mode);
    return store.getState();
  });
  ipcMain.handle('org:shareFileToGroup', (_ev, params: Parameters<GroupOrgManager['shareFileToGroup']>[0]) => {
    const file = groupOrg.shareFileToGroup(params);
    return { file, state: store.getState() };
  });
  ipcMain.handle('org:readSharedFile', (_ev, fileId: string) => groupOrg.readSharedFile(fileId));
  ipcMain.handle('org:getMemberTasks', (_ev, memberId: string) => groupOrg.getMemberTasks(memberId));
  ipcMain.handle('org:runQuotaResumeNow', async (_ev, resumeId: string) => {
    const res = await groupOrg.executePendingQuotaResume(resumeId, true);
    return { ...res, state: store.getState() };
  });
  ipcMain.handle('org:cancelQuotaResume', (_ev, resumeId: string) => {
    const res = groupOrg.cancelQuotaResume(resumeId);
    return { ...res, state: store.getState() };
  });
  ipcMain.handle(
    'window:openPopout',
    (
      _ev,
      req: {
        kind: 'group' | 'member' | 'muse';
        groupId?: string;
        memberId?: string;
        projectId?: string;
        title?: string;
      }
    ) => openPopoutWindow(req)
  );

  // ---- T3 Code Inspired Control Plane IPCs: KeepAwake/Health, Git Checkpoints, Custom ACP, Guest Links, AI Self-Triage ----
  ipcMain.handle('system:getHealth', () => keepAwake?.pollHealth() || null);

  ipcMain.handle('system:runTriage', async (_ev, opts?: { agentId?: string; symptom?: string }) => {
    const st = store.getState();
    const clis = await scanLocalClis(st);
    const chosenCli =
      (opts?.agentId ? clis.find((c) => c.id === opts.agentId && c.installed) : undefined) ||
      clis.find((c) => c.installed && c.config.enabled) ||
      clis.find((c) => c.installed);
    if (!chosenCli) {
      return { ok: false, message: '本机尚未安装可用的 CLI（Codex / Claude / Antigravity），请先在「应用 / CLI 雷达」安装。' };
    }

    const health = keepAwake?.pollHealth();
    const tStatus = tunnel?.getStatus();
    const recentErrors = (st.messages || [])
      .filter((m) => m.status === 'error' || m.role === 'error')
      .slice(-5)
      .map((m) => `- [${m.agentId || m.source} @ ${m.createdAt}] ${(m.content || '').replace(/\s+/g, ' ').slice(0, 220)}`);
    const cliSummary = clis
      .filter((c) => c.installed || c.config.enabled)
      .map((c) => `- ${c.name} (${c.id}): installed=${c.installed}, enabled=${c.config.enabled}, ver=${c.version || 'n/a'}, model=${c.config.defaultModel || 'default'}`);

    const triagePrompt = [
      '【MuseDeck 一键 AI 排障自检 (Triage)】',
      '请作为诊断工程师，先分析以下脱敏运行快照并定位潜在根因，给用户清晰的分步排查与修复建议（在用户明确确认前，不要直接修改代码或重启服务）：',
      opts?.symptom ? `\n用户反馈现象：${opts.symptom}` : '',
      `\n1. 运行环境：MuseDeck v${app.getVersion()} · ${process.platform}/${process.arch} · Node ${process.versions.node}`,
      `2. 主机健康：可用内存 ${health?.freeMemMb ?? '?'} MB / ${health?.totalMemMb ?? '?'} MB，剩余磁盘 ${health?.freeDiskGb ?? '?'} GB，防休眠=${health?.keepAwakeActive ? health.keepAwakeReason : '未激活'}`,
      `3. 隧道与手机直连：state=${tStatus?.state || 'stopped'}，mode=${tStatus?.mode || st.controlApi.preferredTunnelMode || 'tailscale'}，已配对手机=${st.mobile?.pairedDevices?.length || 0} 台`,
      `4. 本地 CLI 引擎状态：\n${cliSummary.join('\n') || '- 无'}`,
      `5. 最近报错记录：\n${recentErrors.join('\n') || '- 无近期报错'}`
    ]
      .filter(Boolean)
      .join('\n');

    groupOrg?.syncProjectsAndMembers(true);
    const updatedSt = store.getState();
    const targetMember =
      (updatedSt.orgMembers || []).find((m) => m.kind === 'cli' && m.cliId === chosenCli.id) ||
      (updatedSt.orgMembers || []).find((m) => m.kind === 'cli');
    if (!targetMember) {
      return { ok: false, message: '未找到可用的 CLI 成员节点' };
    }

    const res = await groupOrg.sendMemberProcessMessage({
      memberId: targetMember.id,
      projectId: 'proj-default',
      groupId: 'ogrp-proj-default',
      content: triagePrompt,
      useWorktree: false
    });
    openPopoutWindow({
      kind: 'member',
      memberId: targetMember.id,
      projectId: 'proj-default',
      groupId: 'ogrp-proj-default',
      title: `AI 排障自检 · ${chosenCli.name}`
    });
    return { ok: true, memberId: targetMember.id, taskId: res.task.taskId, state: store.getState() };
  });

  ipcMain.handle('checkpoint:list', (_ev, filter?: { projectId?: string; agentId?: string }) =>
    checkpoints ? checkpoints.listCheckpoints(filter) : []
  );
  ipcMain.handle(
    'checkpoint:diff',
    async (_ev, params: { cwd?: string; mode: 'turn' | 'uncommitted' | 'branch'; taskId?: string }) =>
      checkpoints
        ? checkpoints.getDiff(params)
        : { ok: false, files: [], summary: '', error: 'Checkpoint manager not initialized' }
  );
  ipcMain.handle('checkpoint:revert', async (_ev, taskId: string) =>
    checkpoints ? checkpoints.revertCheckpoint(taskId) : { ok: false, message: 'Checkpoint manager not initialized' }
  );

  ipcMain.handle(
    'acp:saveAgent',
    (
      _ev,
      input: {
        id?: string;
        name: string;
        command: string;
        args: string[];
        env?: Record<string, string>;
        badgeColor?: string;
      }
    ) => {
      const now = new Date().toISOString();
      const id =
        (input.id || '').trim() ||
        `acp-${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 18) || 'custom'}-${crypto.randomBytes(2).toString('hex')}`;
      store.update((s) => {
        const list = [...(s.customAcpAgents || [])];
        const nextItem = {
          id,
          name: input.name.trim(),
          command: input.command.trim(),
          args: (input.args || []).map((x) => x.trim()).filter(Boolean),
          env: input.env,
          badgeColor: input.badgeColor || '#0ea5e9',
          createdAt: now
        };
        const idx = list.findIndex((a) => a.id === id);
        if (idx >= 0) list[idx] = nextItem;
        else list.push(nextItem);
        s.customAcpAgents = list;
        if (!s.cliConfigs[id]) {
          s.cliConfigs[id] = {
            enabled: true,
            authMode: 'oauth',
            apiKey: '',
            baseUrl: '',
            defaultModel: 'acp-default',
            extraArgs: ''
          };
        }
      });
      cachedClis = null;
      groupOrg?.syncProjectsAndMembers(true);
      const st = store.getState();
      broadcast('state:changed', st);
      return { id, state: st };
    }
  );

  ipcMain.handle('acp:deleteAgent', (_ev, id: string) => {
    store.update((s) => {
      s.customAcpAgents = (s.customAcpAgents || []).filter((a) => a.id !== id);
      delete s.cliConfigs[id];
    });
    cachedClis = null;
    const st = store.getState();
    broadcast('state:changed', st);
    return st;
  });

  const formatGuestInfo = (rec: { token: string; groupId: string; groupName: string; createdAt: string; expiresAt: string }) => {
    const st = store.getState();
    const port = st.controlApi.port || 18787;
    const base = (tunnel?.getStatus().url || st.controlApi.tunnelUrl || '').trim().replace(/\/+$/, '');
    const localUrl = `http://127.0.0.1:${port}/g/${encodeURIComponent(rec.token)}`;
    const url = base ? `${base}/g/${encodeURIComponent(rec.token)}` : localUrl;
    return { ...rec, url, localUrl };
  };

  ipcMain.handle('guest:createLink', (_ev, groupId: string) => {
    const rec = controlServer.guestShare.createLink(store, groupId);
    return formatGuestInfo(rec);
  });
  ipcMain.handle('guest:getLink', (_ev, groupId: string) => {
    const rec = controlServer.guestShare.getForGroup(groupId);
    return rec ? formatGuestInfo(rec) : null;
  });
  ipcMain.handle('guest:revokeLink', (_ev, groupId: string) => {
    return controlServer.guestShare.revokeForGroup(groupId) > 0;
  });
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
  checkpoints = new CheckpointManager();
  keepAwake = new KeepAwakeManager({
    keepAwakeOnTunnel: store.getState().settings?.keepAwakeOnTunnel !== false,
    onChange: (health) => broadcast('system:health', health)
  });
  keepAwake.start();

  runner = new CliRunner(store, (event, payload) => {
    broadcast(event, payload);
    // Delta streaming fast-path: NEVER serialize & broadcast entire state.json on every cli:chunk!
    if (event === 'cli:chunk') {
      return;
    }
    keepAwake?.setActiveTaskCount(runner.getActiveTaskCount());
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
      if (groupOrg) {
        groupOrg.handleTaskFinished(doneTask);
      }
    }
  });
  workflow = new WorkflowManager(
    store,
    (st) => broadcast('workflow:status', st),
    (msg) => sendTextToMuseChat(msg),
    async (msg) => {
      recordMirroredNativeMessage('muse', msg);
      try {
        if (Notification.isSupported()) {
          const notif = new Notification({
            title: 'MuseDeck 工作流提醒',
            body: msg.replace(/\s+/g, ' ').slice(0, 140)
          });
          notif.on('click', () => showMainWindow());
          notif.show();
        }
      } catch {
        // ignore notification errors
      }
      return true;
    }
  );
  benchmarks = new BenchmarkManager();
  benchmarks.startDailyScheduler(
    store.getState().workflow?.autoFetchBenchmarks !== false,
    async () => (await triggerMuseBenchmarkRefresh(false)).ok
  );
  quotas = new QuotaManager(store);
  spaces = new SpaceManager();
  mdDocs = new MdDocManager();
  podcasts = new PodcastManager();
  groupOrg = new GroupOrgManager({
    store,
    runner,
    spaceManager: spaces,
    mdDocManager: mdDocs,
    quotaManager: quotas,
    onStateChanged: () => broadcast('state:changed', store.getState()),
    onWakeMuse: async (text) => {
      await sendTextToMuseChat(text);
    }
  });
  workflow.attachQuotaServices(quotas, (req: DispatchRequest) => runner.dispatch(req));
  localBrowser = new LocalBrowserController();
  controlServer = new ControlServer(
    store,
    runner,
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
    spaces,
    () => {
      broadcast('spaces:updated', enrichSpacesList());
    },
    mdDocs,
    () => {
      broadcast('mddocs:updated', mdDocs.listDocs());
    },
    podcasts,
    () => {
      broadcast('podcasts:updated', enrichPodcastsList());
    }
  );
  runner.setCheckpointManager(checkpoints);
  controlServer.setGroupOrg(groupOrg);
  controlServer.setCheckpoints(checkpoints);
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
    captureSpaceFromMuse: async (opts) => {
      if (captureMuseSpaceBridge) return captureMuseSpaceBridge(opts);
      return { ok: false, message: '捕获服务尚未就绪' };
    },
    captureMdFromMuse: async (opts) => {
      if (captureMuseMdBridge) return captureMuseMdBridge(opts);
      return { ok: false, message: 'MD 捕获服务尚未就绪' };
    },
    capturePodcastFromMuse: async (opts) => {
      if (captureMusePodcastBridge) return captureMusePodcastBridge(opts);
      return { ok: false, message: '播客捕获服务尚未就绪' };
    },
    setArtifactPinned: (kind, id, pinned) => {
      if (kind === 'space' && spaces) {
        const ok = Boolean(spaces.setPinned(id, pinned));
        broadcast('spaces:updated', enrichSpacesList());
        return ok;
      }
      if (kind === 'md' && mdDocs) {
        const ok = Boolean(mdDocs.setPinned(id, pinned));
        broadcast('mddocs:updated', mdDocs.listDocs());
        return ok;
      }
      if (kind === 'podcast' && podcasts) {
        const ok = Boolean(podcasts.setPinned(id, pinned));
        broadcast('podcasts:updated', enrichPodcastsList());
        return ok;
      }
      return false;
    },
    clickMuseAction: async (actionId) => {
      if (clickMuseActionBridge) return clickMuseActionBridge(actionId);
      return { ok: false, message: '交互按钮服务尚未就绪' };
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
    setAutonomousThinking: async (enabled) => {
      const st = store.update((s) => {
        if (!s.workflow) return;
        s.workflow.autonomousThinkingEnabled = enabled;
      });
      broadcast('state:changed', st);
      return { ok: true, enabled };
    },
    getSystemHealth: () => keepAwake?.pollHealth() || null,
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
      keepAwake?.setTunnelRunning(status.state === 'running');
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

  const savedState = store.getState();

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
  // Pre-warm live Antigravity (agy usage) & Codex (app-server) 5h/weekly quota cache shortly after launch
  setTimeout(() => {
    void quotas
      ?.getAllQuotas(['antigravity', 'codex'], false)
      .then(() => pushSanitizedMobileStateSoon())
      .catch(() => undefined);
  }, 3200);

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
  for (const win of popoutWindows.values()) {
    if (!win.isDestroyed()) win.destroy();
  }
  popoutWindows.clear();
  benchmarks?.stop();
  groupOrg?.stop();
  keepAwake?.stop();
  localBrowser?.destroyAll();
  tunnel?.stop();
  controlServer?.stop();
});

app.on('activate', () => {
  showMainWindow();
});

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') {
    app.quit();
  }
});
