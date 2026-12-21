import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { cleanMuseReply, classifyMuseSystemMessage as classifyMuseSystemMessageRaw } from './museReply';

export const MAIN_THREAD_ID = 'main';
export const SYSTEM_THREAD_ID = 'system';
export const DEFAULT_PROJECT_GROUP_ID = 'ogrp-proj-default';
export const DEFAULT_PROJECT_ID = 'proj-default';
export const MAX_MESSAGES_PER_THREAD = 120;
export const MAX_SYSTEM_LOGS = 200;
export const WAITING_REPLY_TTL_MS = 5 * 60_000;
export const ROUND_ROBIN_POLL_INTERVAL_MS = 8_000;

export type MuseThreadKind = 'main' | 'project' | 'system';
export type MuseThreadStatus = 'bound' | 'pending' | 'creating' | 'unbound';

export interface MuseThreadBinding {
  id: string;
  kind: MuseThreadKind;
  groupId?: string;
  projectId?: string;
  title: string;
  url?: string;
  sessionId?: string;
  resolvedMainUrl?: string;
  status: MuseThreadStatus;
  lastError?: string;
  lastSyncedEndpointSig?: string;
  lastBriefHash?: string;
  briefRevision?: number;
  kickoffSent?: boolean;
  unreadCount?: number;
  lastMessageAt?: string;
  lastMessagePreview?: string;
  createdAt: string;
  updatedAt: string;
}

export type MuseSystemLogCategory =
  | 'protocol'
  | 'benchmark'
  | 'supervision'
  | 'cloud_job'
  | 'role'
  | 'permission'
  | 'thread'
  | 'workflow'
  | 'quota'
  | 'system';

export interface MuseSystemLogEntry {
  id: string;
  at: string;
  category: MuseSystemLogCategory;
  threadId: string;
  groupId?: string;
  projectName?: string;
  status: 'ok' | 'pending' | 'warn' | 'error';
  title: string;
  summary: string;
  detail?: string;
  reply?: string;
  read?: boolean;
}

export interface MuseThreadMessage {
  role: 'user' | 'muse';
  text: string;
  time?: string;
  images?: Array<{ src: string; alt?: string }>;
  videos?: Array<{ src: string; poster?: string }>;
  audios?: Array<{ src: string }>;
  links?: Array<{ href: string; label: string }>;
  actions?: Array<{
    id: string;
    label: string;
    thumb?: string;
    kind: 'option' | 'approve' | 'danger' | 'action' | 'checkbox' | 'radio';
    checked?: boolean;
    disabled?: boolean;
  }>;
  hasInteractiveCard?: boolean;
  spaceCard?: { id: string; title: string };
  mdCard?: { id: string; title: string };
  podcastCard?: {
    id: string;
    title: string;
    subtitle?: string;
    durationText?: string;
    coverUrl?: string;
    audioUrl?: string;
    podcastId?: string;
  };
  forwardedTo?: { groupId: string; groupName: string; at: string };
}

export interface MuseUrlDriftInfo {
  expectedThreadId: string;
  actualUrl: string;
  matchedThreadId: string | null;
}

export interface MuseThreadRuntimeStatus {
  focusedThreadId: string;
  activeWebViewThreadId: string;
  observedUrl: string;
  isWebViewVisible: boolean;
  urlDrift: MuseUrlDriftInfo | null;
  queuedCount: number;
  pendingSwitchCount: number;
  pendingSwitchLabels: string[];
  waitingThreadIds: string[];
  transportChannel?: 'protocol' | 'webview_fallback' | 'webview_only' | 'connecting';
  transportReason?: string;
  pendingApprovals?: Array<{
    id: string;
    title: string;
    summary: string;
    toolName?: string;
    risk?: 'low' | 'medium' | 'high';
    expectedRevision?: number;
    allowAlwaysScope?: string;
    options: Array<{ decision: string; label: string; scope?: string }>;
  }>;
}

export function projectThreadId(groupId: string): string {
  const clean = (groupId || '').trim();
  if (!clean || clean === DEFAULT_PROJECT_GROUP_ID) return MAIN_THREAD_ID;
  return `proj:${clean}`;
}

export function parseProjectGroupId(threadId: string): string | undefined {
  if (threadId && threadId.startsWith('proj:')) {
    const gid = threadId.slice('proj:'.length).trim();
    return gid || undefined;
  }
  return undefined;
}

export function isValidThreadId(threadId: string): boolean {
  if (!threadId || typeof threadId !== 'string') return false;
  if (threadId === MAIN_THREAD_ID || threadId === SYSTEM_THREAD_ID) return true;
  return /^proj:[a-zA-Z0-9._-]{1,120}$/.test(threadId);
}

const ALLOWED_MUSE_HOSTS = new Set(['muse.ai', 'www.muse.ai', 'muse.meta.ai']);

export function normalizeMuseThreadUrl(
  raw: string,
  opts?: { requireSubPath?: boolean; allowLocalhost?: boolean }
): { ok: true; url: string; key: string; isRoot: boolean } | { ok: false; error: string } {
  const trimmed = (raw || '').trim();
  if (!trimmed) return { ok: false, error: '请输入有效的 muse.ai 对话链接' };
  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return { ok: false, error: '链接格式无效，请粘贴完整的 muse.ai 对话链接' };
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === '127.0.0.1' || host === 'localhost';
  if (isLocal) {
    if (!opts?.allowLocalhost) {
      return { ok: false, error: '仅支持绑定 muse.ai / muse.meta.ai 对话链接' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: '不支持的协议' };
    }
  } else {
    if (parsed.protocol !== 'https:') {
      return { ok: false, error: '请使用 https:// 开头的 muse.ai 链接' };
    }
    if (!ALLOWED_MUSE_HOSTS.has(host)) {
      return { ok: false, error: '仅支持绑定 muse.ai / muse.meta.ai 对话链接' };
    }
  }
  const cleanPath = (parsed.pathname || '/').replace(/\/+$/, '') || '/';
  const isRoot = cleanPath === '/' || cleanPath === '/chat' || cleanPath === '/home';
  if (opts?.requireSubPath && (isRoot || cleanPath === '/new' || cleanPath === '/thread/new')) {
    return {
      ok: false,
      error: '这是主对话或新建页地址，请先在 muse.ai 进入具体的支线对话（如 /thread/...）后再绑定'
    };
  }
  const canonicalHost = isLocal ? `${host}${parsed.port ? `:${parsed.port}` : ''}` : host.replace(/^www\./, '');
  const canonicalUrl = `${parsed.protocol}//${canonicalHost}${cleanPath === '/' ? '' : cleanPath}${parsed.search}`;
  const key = `${canonicalHost}${cleanPath.toLowerCase()}`;
  return { ok: true, url: canonicalUrl, key, isRoot };
}

export function extractMuseUrlKey(raw?: string, allowLocalhost = false): string {
  if (!raw) return '';
  const res = normalizeMuseThreadUrl(raw, { requireSubPath: false, allowLocalhost });
  return res.ok ? res.key : '';
}

export function findDuplicateBinding(
  rawUrl: string,
  excludeThreadId: string,
  allThreads: Record<string, MuseThreadBinding>,
  allowLocalhost = false
): MuseThreadBinding | null {
  const norm = normalizeMuseThreadUrl(rawUrl, { requireSubPath: false, allowLocalhost });
  if (!norm.ok) return null;
  for (const binding of Object.values(allThreads)) {
    if (!binding || binding.id === excludeThreadId) continue;
    if (binding.kind === 'main') continue;
    if (binding.status === 'bound' && binding.url) {
      const otherKey = extractMuseUrlKey(binding.url, allowLocalhost);
      if (otherKey && otherKey === norm.key) return binding;
    }
  }
  return null;
}

export function resolveThreadIdForCurrentUrl(
  currentUrl: string,
  allThreads: Record<string, MuseThreadBinding>,
  mainBaseUrl: string,
  allowLocalhost = false
): string | null {
  const curNorm = normalizeMuseThreadUrl(currentUrl, { requireSubPath: false, allowLocalhost });
  if (!curNorm.ok) return null;
  for (const binding of Object.values(allThreads)) {
    if (!binding || binding.kind === 'main') continue;
    if (binding.status === 'bound' && binding.url) {
      const bKey = extractMuseUrlKey(binding.url, allowLocalhost);
      if (bKey && bKey === curNorm.key) return binding.id;
    }
  }
  const main = allThreads[MAIN_THREAD_ID];
  const mainResolvedKey = extractMuseUrlKey(main?.resolvedMainUrl, allowLocalhost);
  const mainBaseKey = extractMuseUrlKey(mainBaseUrl || 'https://muse.ai', allowLocalhost);
  if (curNorm.isRoot) return MAIN_THREAD_ID;
  if (mainResolvedKey && curNorm.key === mainResolvedKey) return MAIN_THREAD_ID;
  if (mainBaseKey && curNorm.key === mainBaseKey) return MAIN_THREAD_ID;
  return null;
}

export function matchesMuseThreadUrl(
  currentUrl: string,
  threadId: string,
  allThreads: Record<string, MuseThreadBinding>,
  mainBaseUrl: string,
  allowLocalhost = false
): boolean {
  const resolved = resolveThreadIdForCurrentUrl(currentUrl, allThreads, mainBaseUrl, allowLocalhost);
  if (resolved === threadId) return true;
  const thread = allThreads[threadId];
  if (threadId === MAIN_THREAD_ID && thread && !thread.resolvedMainUrl) {
    // Before main's redirect URL has been learned, treat any unbound muse.ai URL as main only during initial load.
    const curNorm = normalizeMuseThreadUrl(currentUrl, { requireSubPath: false, allowLocalhost });
    if (curNorm.ok && resolved === null && curNorm.isRoot) return true;
  }
  return false;
}

export function classifyMuseSystemMessage(m: {
  role: string;
  text?: string;
  hasMediaOrActions?: boolean;
}): { isSystem: boolean; category: MuseSystemLogCategory; label: string } | null {
  const hit = classifyMuseSystemMessageRaw(m);
  if (!hit) return null;
  return { isSystem: true, category: hit.category as MuseSystemLogCategory, label: hit.label };
}

export function buildMergedHandshakeMessage(opts: {
  threadKind: MuseThreadKind;
  briefRevision: number;
  briefBody: string;
  groupName?: string;
  groupId?: string;
  description?: string;
  brainSummary?: string;
  includeKickoff?: boolean;
}): string {
  if (opts.threadKind === 'project' && opts.groupName && opts.groupId) {
    const introParts: string[] = [
      `【项目：${opts.groupName}】`,
      `【项目交接】本支线对话专属项目《${opts.groupName}》（groupId: \`${opts.groupId}\`）。`,
      `- 在本对话中讨论或调用 \`POST /api/v1/org/propose\` 时，请默认将 \`groupAction\` 设为 \`"use_existing"\` 且 \`targetGroupId\` 设为 \`"${opts.groupId}"\`，切勿误改其他项目群。`
    ];
    if (opts.includeKickoff !== false) {
      if (opts.description?.trim()) {
        introParts.push(`- 项目简介与目标：${opts.description.trim().slice(0, 600)}`);
      }
      if (opts.brainSummary?.trim()) {
        introParts.push(`- 项目知识库摘要：\n${opts.brainSummary.trim().slice(0, 1800)}`);
      }
    }
    introParts.push(
      '',
      `【MuseDeck 调度协议握手 · Rev #${opts.briefRevision}（请静默记住接口凭证与本项目归属，简短回复一句「Rev #${opts.briefRevision} 已就绪」即可）】`,
      opts.briefBody
    );
    return introParts.join('\n');
  }
  if (opts.threadKind === 'system') {
    return [
      '【MuseDeck 系统运维频道】本支线对话专用于全局自动化后台任务（每日大模型榜单刷新、全局 CLI 角色推荐、部门规划与连通性预检）。请简短确认并严格按各任务要求写回接口，无需展开闲聊。',
      '',
      `【MuseDeck 调度协议握手 · Rev #${opts.briefRevision}（请静默记住接口凭证，简短回复一句「Rev #${opts.briefRevision} 已就绪」即可）】`,
      opts.briefBody
    ].join('\n');
  }
  return `【MuseDeck 调度协议握手 · Rev #${opts.briefRevision}（请静默记住接口凭证，简短回复一句已就绪即可）】\n${opts.briefBody}`;
}

export function messageFingerprint(m: { role: string; text?: string; images?: Array<{ src: string }> }): string {
  const normText = (m.text || '')
    .replace(/\s+/g, '')
    .slice(0, 96);
  const imgHead = (m.images?.[0]?.src || '').slice(0, 64);
  return `${m.role}::${normText}::${imgHead}`;
}

function sanitizeThreadFileName(threadId: string): string {
  const safe = (threadId || MAIN_THREAD_ID).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128);
  return `${safe || MAIN_THREAD_ID}.json`;
}

export function sanitizeThreadMessagesForDisk(list: MuseThreadMessage[]): MuseThreadMessage[] {
  return list.slice(-MAX_MESSAGES_PER_THREAD).map((m) => ({
    role: m.role,
    text: m.text || '',
    time: m.time,
    images: m.images?.filter((im) => im.src && (!im.src.startsWith('data:') || im.src.length < 220_000)),
    actions: m.actions?.some((a) => a.checked !== undefined)
      ? m.actions.map((a) => ({ ...a, disabled: true, thumb: undefined }))
      : undefined,
    links: m.links,
    hasInteractiveCard: m.hasInteractiveCard,
    spaceCard: m.spaceCard,
    mdCard: m.mdCard,
    podcastCard: m.podcastCard
      ? {
          ...m.podcastCard,
          coverUrl:
            m.podcastCard.coverUrl &&
            (!m.podcastCard.coverUrl.startsWith('data:') || m.podcastCard.coverUrl.length < 180_000)
              ? m.podcastCard.coverUrl
              : undefined
        }
      : undefined,
    forwardedTo: m.forwardedTo
  }));
}

/**
 * Isolated DOM automation scripts for Meta Muse Side Chat creation.
 * If muse.ai updates its sidebar markup, only these helpers need adjustment;
 * manual URL binding and "bind current webpage thread" always remain available.
 */
export const MUSE_SIDE_CHAT_SCRIPTS = {
  openSidebarMenu: `(() => {
    const visible = (el) => {
      if (!(el instanceof HTMLElement)) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 16 || r.height < 16) return false;
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
    };
    const labelOf = (el) =>
      ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.innerText || ''))
        .trim()
        .replace(/\\s+/g, ' ');
    const btns = Array.from(document.querySelectorAll('button, [role="button"]')).filter((el) => {
      if (!visible(el) || el.closest('[role="dialog"]')) return false;
      const r = el.getBoundingClientRect();
      return r.left < 180 && r.top < 260;
    });
    const hit = btns.find((el) =>
      /(聊天|菜单|侧边栏|展开侧栏|导航|对话列表|聊天列表|Menu|Sidebar|Toggle sidebar|Navigation|Open menu|Chats)/i.test(
        labelOf(el)
      )
    );
    if (hit && hit instanceof HTMLElement) {
      hit.click();
      return { clicked: true, label: labelOf(hit) };
    }
    return { clicked: false, label: '' };
  })()`,

  clickNewSideChat: `(() => {
    const visible = (el) => {
      if (!(el instanceof HTMLElement)) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 16 || r.height < 16) return false;
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
    };
    const labelOf = (el) =>
      ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.innerText || ''))
        .trim()
        .replace(/\\s+/g, ' ');
    const candidates = Array.from(document.querySelectorAll('a[href], button, [role="button"]')).filter((el) =>
      visible(el)
    );
    const directLink = candidates.find(
      (el) => el instanceof HTMLAnchorElement && /\\/(?:thread\\/)?new(?:[?#]|$)/i.test(el.href || '')
    );
    if (directLink && directLink instanceof HTMLElement) {
      directLink.click();
      return { clicked: true, label: labelOf(directLink) || directLink.getAttribute('href') || '' };
    }
    const textHit = candidates.find((el) => {
      const lbl = labelOf(el);
      if (!lbl || lbl.length > 48) return false;
      if (/(发送|Send|设置|Settings|删除|Delete|搜索|Search|空间|Space|菜单|Menu|关闭|Close)/i.test(lbl)) return false;
      return /(新旁聊|发起旁聊|新建旁聊|新建(?:支线)?对话|新建(?:支线)?聊天|发起(?:新)?对话|新支线对话|开启新对话|开始新对话|新对话|新聊天|New side chat|Side chat|New chat|New thread|Start (?:a )?new (?:chat|thread)|Compose)/i.test(
        lbl
      );
    });
    if (textHit && textHit instanceof HTMLElement) {
      textHit.click();
      return { clicked: true, label: labelOf(textHit) };
    }
    // Meta Muse sidebar when side chats already exist: "旁聊" / "Side chats" section header with a sibling "+" button
    const headings = Array.from(document.querySelectorAll('div, span, p, h2, h3, h4, section')).filter((el) => {
      if (!visible(el) || el.childElementCount > 3) return false;
      const t = (el.innerText || el.textContent || '').trim();
      return /^(?:旁聊|支线对话|Side\s*chats?)$/i.test(t);
    });
    for (const h of headings) {
      let row = h.parentElement;
      for (let depth = 0; row && depth < 3; depth++, row = row.parentElement) {
        const plusBtn = Array.from(row.querySelectorAll('button, [role="button"], a[href]')).find((b) => {
          if (!visible(b) || b === h) return false;
          const lbl = labelOf(b);
          const r = b.getBoundingClientRect();
          return (
            r.width <= 44 &&
            r.height <= 44 &&
            (!lbl || /^(\\+|新建|新旁聊|添加|New|Add|Create)/i.test(lbl))
          );
        });
        if (plusBtn && plusBtn instanceof HTMLElement) {
          plusBtn.click();
          return { clicked: true, label: labelOf(plusBtn) || '旁聊 +' };
        }
      }
    }
    return { clicked: false, label: '' };
  })()`,

  inspectComposerAndThreadState: `(() => {
    const inp =
      document.querySelector('textarea') ||
      document.querySelector('[contenteditable="true"][role="textbox"]') ||
      document.querySelector('[contenteditable="true"]');
    const hasComposer = Boolean(inp);
    const articles = document.querySelectorAll('article, [role="article"], [data-message-id]').length;
    const bubbleCount = Array.from(document.querySelectorAll('main p, [role="main"] p, [class*="message"], [class*="bubble"]'))
      .filter((el) => {
        if (!(el instanceof HTMLElement) || el.closest('nav, aside, header, form, [role="dialog"]')) return false;
        const r = el.getBoundingClientRect();
        return r.width > 24 && r.height > 14 && (el.innerText || '').trim().length > 0;
      }).length;
    const stopBtn = Boolean(document.querySelector('button[aria-label="停止生成"], button[aria-label="Stop generating"]'));
    const draft = inp ? ((inp.value || inp.textContent || '').trim()) : '';
    return { hasComposer, articles, bubbleCount, stopBtn, hasDraft: draft.length > 0 };
  })()`
};

export interface MuseThreadManagerHost {
  userDataDir: string;
  allowLocalhost?: boolean;
  getMuseConfig: () => {
    webUrl: string;
    autoBriefSynced?: boolean;
    lastSyncedEndpointSig?: string;
    lastBriefHash?: string;
    briefRevision?: number;
    threads?: Record<string, MuseThreadBinding>;
    unreadSystemAlertCount?: number;
  };
  updateMuseConfig: (
    mutator: (muse: {
      webUrl: string;
      autoBriefSynced?: boolean;
      lastSyncedEndpointSig?: string;
      lastBriefHash?: string;
      briefRevision?: number;
      threads?: Record<string, MuseThreadBinding>;
      unreadSystemAlertCount?: number;
    }) => void
  ) => void;
  onGroupThreadChanged?: (groupId: string, threadId: string | undefined, wanted?: boolean) => void;
  onLogsChanged?: (logs: MuseSystemLogEntry[], unreadAlertCount: number) => void;
  onRuntimeStatusChanged?: (status: MuseThreadRuntimeStatus) => void;
  onMessagesChanged?: (threadId: string, messages: MuseThreadMessage[]) => void;
}

export class MuseThreadManager {
  private readonly threadsDir: string;
  private readonly legacyHistoryFile: string;
  private readonly logsFile: string;
  private readonly forwardedFile: string;
  private readonly allowLocalhost: boolean;

  private readonly histories = new Map<string, MuseThreadMessage[]>();
  private readonly mirrored = new Map<string, Array<MuseThreadMessage & { _at: number }>>();
  private readonly hydrated = new Set<string>();
  private readonly lastObservedReply = new Map<string, string>();
  private readonly saveTimers = new Map<string, NodeJS.Timeout>();
  private readonly lastSavedSig = new Map<string, string>();
  private readonly forwarded = new Map<string, { groupId: string; groupName: string; at: string }>();

  private logs: MuseSystemLogEntry[] = [];
  private logSaveTimer: NodeJS.Timeout | null = null;
  private forwardedSaveTimer: NodeJS.Timeout | null = null;

  private mutexTail: Promise<unknown> = Promise.resolve();
  private queuedCount = 0;

  private focusedThreadId = MAIN_THREAD_ID;
  private activeWebViewThreadId = MAIN_THREAD_ID;
  private observedUrl = '';
  private isWebViewVisible = false;
  private urlDrift: MuseUrlDriftInfo | null = null;
  private programmaticNavDepth = 0;
  private transportChannel: 'protocol' | 'webview_fallback' | 'webview_only' | 'connecting' = 'connecting';
  private transportReason = '';
  private pendingApprovals: NonNullable<MuseThreadRuntimeStatus['pendingApprovals']> = [];
  private readonly waitingReply = new Map<string, { since: number; lastCheckedAt: number }>();
  private readonly webViewSwitchWaiters: Array<{
    id: string;
    label: string;
    threadId: string;
    resolve: () => void;
  }> = [];

  constructor(private readonly host: MuseThreadManagerHost) {
    this.threadsDir = path.join(host.userDataDir, 'muse-threads');
    this.legacyHistoryFile = path.join(host.userDataDir, 'muse-chat-history.json');
    this.logsFile = path.join(host.userDataDir, 'muse-system-logs.json');
    this.forwardedFile = path.join(this.threadsDir, 'forwarded.json');
    this.allowLocalhost = Boolean(host.allowLocalhost);
  }

  init(): void {
    fs.mkdirSync(this.threadsDir, { recursive: true });
    this.ensureMainBinding();
    this.loadForwarded();
    this.loadLogs();
    this.loadAllHistories();
    this.observedUrl = this.getMainBaseUrl();
  }

  getMainBaseUrl(): string {
    return (this.host.getMuseConfig()?.webUrl || 'https://muse.ai').trim() || 'https://muse.ai';
  }

  ensureMainBinding(): MuseThreadBinding {
    const cfg = this.host.getMuseConfig();
    const existing = cfg.threads?.[MAIN_THREAD_ID];
    if (existing) {
      // Backfill legacy sync signature if missing on main binding
      if (!existing.lastSyncedEndpointSig && cfg.autoBriefSynced && cfg.lastSyncedEndpointSig) {
        this.host.updateMuseConfig((m) => {
          m.threads = m.threads || {};
          const cur = m.threads[MAIN_THREAD_ID];
          if (cur) {
            cur.lastSyncedEndpointSig = cfg.lastSyncedEndpointSig;
            cur.lastBriefHash = cfg.lastBriefHash;
            cur.briefRevision = cfg.briefRevision;
          }
        });
      }
      return this.host.getMuseConfig().threads![MAIN_THREAD_ID];
    }
    const now = new Date().toISOString();
    const main: MuseThreadBinding = {
      id: MAIN_THREAD_ID,
      kind: 'main',
      title: 'Muse 总管',
      status: 'bound',
      lastSyncedEndpointSig: cfg.autoBriefSynced ? cfg.lastSyncedEndpointSig : undefined,
      lastBriefHash: cfg.autoBriefSynced ? cfg.lastBriefHash : undefined,
      briefRevision: cfg.briefRevision,
      unreadCount: 0,
      createdAt: now,
      updatedAt: now
    };
    this.host.updateMuseConfig((m) => {
      m.threads = { ...(m.threads || {}), [MAIN_THREAD_ID]: main };
    });
    return main;
  }

  getThreadsMap(): Record<string, MuseThreadBinding> {
    this.ensureMainBinding();
    return { ...(this.host.getMuseConfig().threads || {}) };
  }

  getBinding(threadId: string): MuseThreadBinding | undefined {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    return this.getThreadsMap()[tid];
  }

  getBindingForGroup(groupId: string): MuseThreadBinding | undefined {
    return this.getBinding(projectThreadId(groupId));
  }

  getNavigationUrl(threadId: string): string | null {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    if (tid === MAIN_THREAD_ID) {
      const main = this.getBinding(MAIN_THREAD_ID);
      return main?.resolvedMainUrl || this.getMainBaseUrl();
    }
    const binding = this.getBinding(tid);
    if (binding?.status === 'bound' && binding.url) return binding.url;
    return null;
  }

  resolveTargetThreadForGroup(groupId?: string | null): {
    threadId: string;
    isBound: boolean;
    fallbackToMain: boolean;
  } {
    const clean = (groupId || '').trim();
    if (!clean || clean === DEFAULT_PROJECT_GROUP_ID) {
      return { threadId: MAIN_THREAD_ID, isBound: true, fallbackToMain: false };
    }
    const tid = projectThreadId(clean);
    const binding = this.getBinding(tid);
    if (binding?.status === 'bound' && binding.url) {
      return { threadId: tid, isBound: true, fallbackToMain: false };
    }
    return { threadId: MAIN_THREAD_ID, isBound: false, fallbackToMain: true };
  }

  bindThread(
    threadId: string,
    rawUrl: string,
    meta: { kind: 'project' | 'system'; groupId?: string; projectId?: string; title: string; sessionId?: string }
  ): { ok: true; binding: MuseThreadBinding } | { ok: false; error: string } {
    if (!isValidThreadId(threadId) || threadId === MAIN_THREAD_ID) {
      return { ok: false, error: '无效的支线对话标识' };
    }
    const norm = normalizeMuseThreadUrl(rawUrl, {
      requireSubPath: true,
      allowLocalhost: this.allowLocalhost
    });
    if (!norm.ok) return norm;
    const all = this.getThreadsMap();
    const mainResolvedKey = extractMuseUrlKey(all[MAIN_THREAD_ID]?.resolvedMainUrl, this.allowLocalhost);
    if (mainResolvedKey && norm.key === mainResolvedKey) {
      return { ok: false, error: '该链接是总台主对话，请在 muse.ai 新建或选择一条支线对话后再绑定' };
    }
    const dup = findDuplicateBinding(norm.url, threadId, all, this.allowLocalhost);
    if (dup) {
      return { ok: false, error: `该支线对话已绑定到「${dup.title}」，请先解绑或更换另一条支线对话` };
    }
    const now = new Date().toISOString();
    const prev = all[threadId];
    const extractedSid =
      meta.sessionId?.trim() ||
      (() => {
        try {
          const u = new URL(norm.url);
          const m = u.pathname.match(/\/(?:thread|chat|session|s)\/([a-zA-Z0-9_-]{6,120})/i);
          if (m?.[1] && !/^(new|home|main)$/i.test(m[1])) return m[1];
          const qp = u.searchParams.get('session_id') || u.searchParams.get('thread_id');
          if (qp && qp.trim().length >= 6) return qp.trim();
        } catch {
          // ignore
        }
        return undefined;
      })();
    const binding: MuseThreadBinding = {
      id: threadId,
      kind: meta.kind,
      groupId: meta.groupId,
      projectId: meta.projectId,
      title: meta.title.trim() || prev?.title || threadId,
      url: norm.url,
      sessionId: extractedSid || (prev?.url === norm.url ? prev.sessionId : undefined),
      status: 'bound',
      lastError: undefined,
      lastSyncedEndpointSig: prev?.url === norm.url ? prev.lastSyncedEndpointSig : undefined,
      lastBriefHash: prev?.url === norm.url ? prev.lastBriefHash : undefined,
      briefRevision: prev?.url === norm.url ? prev.briefRevision : undefined,
      kickoffSent: prev?.url === norm.url ? prev.kickoffSent : false,
      unreadCount: prev?.unreadCount || 0,
      lastMessageAt: prev?.lastMessageAt,
      lastMessagePreview: prev?.lastMessagePreview,
      createdAt: prev?.createdAt || now,
      updatedAt: now
    };
    this.host.updateMuseConfig((m) => {
      m.threads = { ...(m.threads || {}), [threadId]: binding };
    });
    if (meta.kind === 'project' && meta.groupId) {
      this.host.onGroupThreadChanged?.(meta.groupId, threadId, true);
    }
    if (this.activeWebViewThreadId === threadId) {
      this.recomputeUrlDrift();
    }
    this.emitRuntimeStatus();
    return { ok: true, binding };
  }

  markCreating(
    threadId: string,
    meta: { kind: 'project' | 'system'; groupId?: string; projectId?: string; title: string }
  ): void {
    if (!isValidThreadId(threadId) || threadId === MAIN_THREAD_ID) return;
    const now = new Date().toISOString();
    const prev = this.getBinding(threadId);
    const next: MuseThreadBinding = {
      id: threadId,
      kind: meta.kind,
      groupId: meta.groupId,
      projectId: meta.projectId,
      title: meta.title.trim() || prev?.title || threadId,
      url: prev?.url,
      status: 'creating',
      lastError: undefined,
      unreadCount: prev?.unreadCount || 0,
      createdAt: prev?.createdAt || now,
      updatedAt: now
    };
    this.host.updateMuseConfig((m) => {
      m.threads = { ...(m.threads || {}), [threadId]: next };
    });
    if (meta.kind === 'project' && meta.groupId) {
      this.host.onGroupThreadChanged?.(meta.groupId, threadId, true);
    }
  }

  markPending(
    threadId: string,
    error: string,
    meta: { kind: 'project' | 'system'; groupId?: string; projectId?: string; title: string }
  ): void {
    if (!isValidThreadId(threadId) || threadId === MAIN_THREAD_ID) return;
    const now = new Date().toISOString();
    const prev = this.getBinding(threadId);
    const next: MuseThreadBinding = {
      id: threadId,
      kind: meta.kind,
      groupId: meta.groupId,
      projectId: meta.projectId,
      title: meta.title.trim() || prev?.title || threadId,
      url: undefined,
      status: 'pending',
      lastError: error.slice(0, 300),
      unreadCount: prev?.unreadCount || 0,
      createdAt: prev?.createdAt || now,
      updatedAt: now
    };
    this.host.updateMuseConfig((m) => {
      m.threads = { ...(m.threads || {}), [threadId]: next };
    });
    if (meta.kind === 'project' && meta.groupId) {
      this.host.onGroupThreadChanged?.(meta.groupId, threadId, true);
    }
  }

  unbindThread(threadId: string): boolean {
    if (!isValidThreadId(threadId) || threadId === MAIN_THREAD_ID) return false;
    const existing = this.getBinding(threadId);
    if (!existing) return false;
    this.host.updateMuseConfig((m) => {
      if (!m.threads) return;
      const copy = { ...m.threads };
      delete copy[threadId];
      m.threads = copy;
    });
    this.waitingReply.delete(threadId);
    if (existing.kind === 'project' && existing.groupId) {
      this.host.onGroupThreadChanged?.(existing.groupId, undefined, false);
    }
    if (this.focusedThreadId === threadId) {
      this.focusedThreadId = MAIN_THREAD_ID;
    }
    this.recomputeUrlDrift();
    this.emitRuntimeStatus();
    return true;
  }

  unbindGroup(groupId: string): boolean {
    if (!groupId || groupId === DEFAULT_PROJECT_GROUP_ID) return false;
    return this.unbindThread(projectThreadId(groupId));
  }

  updateBindingTitle(groupId: string, title: string): void {
    const tid = projectThreadId(groupId);
    if (tid === MAIN_THREAD_ID) return;
    const existing = this.getBinding(tid);
    if (!existing || existing.title === title.trim()) return;
    this.host.updateMuseConfig((m) => {
      if (m.threads?.[tid]) {
        m.threads[tid].title = title.trim();
        m.threads[tid].updatedAt = new Date().toISOString();
      }
    });
  }

  recordMainResolvedUrl(rawUrl: string): void {
    const norm = normalizeMuseThreadUrl(rawUrl, { requireSubPath: false, allowLocalhost: this.allowLocalhost });
    if (!norm.ok) return;
    const all = this.getThreadsMap();
    const dup = findDuplicateBinding(norm.url, MAIN_THREAD_ID, all, this.allowLocalhost);
    if (dup) return;
    const main = all[MAIN_THREAD_ID];
    if (main?.resolvedMainUrl === norm.url) return;
    this.host.updateMuseConfig((m) => {
      m.threads = m.threads || {};
      const cur = m.threads[MAIN_THREAD_ID];
      if (cur) {
        cur.resolvedMainUrl = norm.url;
        cur.updatedAt = new Date().toISOString();
      }
    });
    this.recomputeUrlDrift();
  }

  needsSync(threadId: string, endpointSig: string): boolean {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    const cfg = this.host.getMuseConfig();
    const binding = this.getBinding(tid);
    if (!binding) return true;
    const sig =
      binding.lastSyncedEndpointSig ||
      (tid === MAIN_THREAD_ID && cfg.autoBriefSynced ? cfg.lastSyncedEndpointSig : undefined);
    return !sig || sig !== endpointSig;
  }

  markSynced(
    threadId: string,
    endpointSig: string,
    briefHash: string,
    revision: number,
    kickoffSent?: boolean
  ): void {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    this.ensureMainBinding();
    this.host.updateMuseConfig((m) => {
      m.threads = m.threads || {};
      const cur = m.threads[tid];
      if (cur) {
        cur.lastSyncedEndpointSig = endpointSig;
        cur.lastBriefHash = briefHash;
        cur.briefRevision = revision;
        if (kickoffSent !== undefined) cur.kickoffSent = kickoffSent;
        cur.updatedAt = new Date().toISOString();
      }
      if (tid === MAIN_THREAD_ID) {
        m.autoBriefSynced = true;
        m.lastSyncedEndpointSig = endpointSig;
        m.lastBriefHash = briefHash;
      }
      m.briefRevision = Math.max(m.briefRevision || 0, revision);
    });
  }

  incrementUnread(threadId: string, preview?: string): void {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    if (tid === SYSTEM_THREAD_ID) return; // System channel is silent by default (Q6=A)
    const now = new Date().toISOString();
    this.host.updateMuseConfig((m) => {
      const cur = m.threads?.[tid];
      if (!cur) return;
      cur.unreadCount = (cur.unreadCount || 0) + 1;
      cur.lastMessageAt = now;
      if (preview) cur.lastMessagePreview = preview.replace(/\s+/g, ' ').trim().slice(0, 120);
      cur.updatedAt = now;
    });
  }

  clearUnread(threadId: string): void {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    const cur = this.getBinding(tid);
    if (!cur || !cur.unreadCount) return;
    this.host.updateMuseConfig((m) => {
      if (m.threads?.[tid]) {
        m.threads[tid].unreadCount = 0;
        m.threads[tid].updatedAt = new Date().toISOString();
      }
    });
  }

  // ---------- Exclusive Mutex & Web-View Protection (Q7=A, Q17=A) ----------

  async runExclusive<T>(_label: string, fn: () => Promise<T>): Promise<T> {
    this.queuedCount += 1;
    this.emitRuntimeStatus();
    const run = async (): Promise<T> => {
      try {
        return await fn();
      } finally {
        this.queuedCount = Math.max(0, this.queuedCount - 1);
        this.emitRuntimeStatus();
      }
    };
    const next = this.mutexTail.then(run, run);
    this.mutexTail = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  setFocusedThread(threadId: string): void {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    if (this.focusedThreadId !== tid) {
      this.focusedThreadId = tid;
      this.emitRuntimeStatus();
    }
    this.clearUnread(tid);
  }

  getFocusedThreadId(): string {
    return this.focusedThreadId;
  }

  setActiveWebViewThread(threadId: string): void {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    this.activeWebViewThreadId = tid;
    this.recomputeUrlDrift();
    this.emitRuntimeStatus();
  }

  /**
   * Suppress transient urlDrift emissions while MuseDeck itself is programmatically
   * navigating the shared WebContentsView to a target thread.
   */
  beginProgrammaticNavigation(targetThreadId: string): void {
    const tid = isValidThreadId(targetThreadId) ? targetThreadId : MAIN_THREAD_ID;
    this.programmaticNavDepth += 1;
    this.activeWebViewThreadId = tid;
    this.urlDrift = null;
    this.emitRuntimeStatus();
  }

  endProgrammaticNavigation(settledUrl?: string): void {
    this.programmaticNavDepth = Math.max(0, this.programmaticNavDepth - 1);
    const clean = (settledUrl || '').trim();
    if (clean) {
      this.observedUrl = clean;
      if (this.activeWebViewThreadId === MAIN_THREAD_ID) {
        this.recordMainResolvedUrl(clean);
      }
    }
    this.recomputeUrlDrift();
    this.emitRuntimeStatus();
  }

  getActiveWebViewThreadId(): string {
    return this.activeWebViewThreadId;
  }

  setObservedUrl(url: string): void {
    this.observedUrl = (url || '').trim();
    if (this.programmaticNavDepth > 0) {
      this.urlDrift = null;
      return;
    }
    if (this.activeWebViewThreadId === MAIN_THREAD_ID && this.observedUrl) {
      const main = this.getBinding(MAIN_THREAD_ID);
      if (main && !main.resolvedMainUrl) {
        this.recordMainResolvedUrl(this.observedUrl);
      }
    }
    this.recomputeUrlDrift();
    this.emitRuntimeStatus();
  }

  getObservedUrl(): string {
    return this.observedUrl;
  }

  setWebViewVisible(visible: boolean): void {
    const changed = this.isWebViewVisible !== visible;
    this.isWebViewVisible = visible;
    if (!visible && this.webViewSwitchWaiters.length > 0) {
      this.flushWebViewSwitchWaiters();
    }
    if (changed) this.emitRuntimeStatus();
  }

  getWebViewVisible(): boolean {
    return this.isWebViewVisible;
  }

  flushWebViewSwitchWaiters(): void {
    while (this.webViewSwitchWaiters.length > 0) {
      const w = this.webViewSwitchWaiters.shift();
      w?.resolve();
    }
    this.emitRuntimeStatus();
  }

  /**
   * When desktop WebView is visible to the user, pause background switches to other threads
   * so we never yank the page away from under the user's cursor (Q17=A).
   */
  async waitIfWebViewProtected(targetThreadId: string, label: string, force = false): Promise<void> {
    if (force || !this.isWebViewVisible) return;
    if (this.activeWebViewThreadId === targetThreadId && !this.urlDrift) return;
    await new Promise<void>((resolve) => {
      this.webViewSwitchWaiters.push({
        id: crypto.randomUUID(),
        label,
        threadId: targetThreadId,
        resolve
      });
      this.emitRuntimeStatus();
    });
  }

  private recomputeUrlDrift(): void {
    if (!this.observedUrl || this.programmaticNavDepth > 0) {
      this.urlDrift = null;
      return;
    }
    const all = this.getThreadsMap();
    const ok = matchesMuseThreadUrl(
      this.observedUrl,
      this.activeWebViewThreadId,
      all,
      this.getMainBaseUrl(),
      this.allowLocalhost
    );
    if (ok) {
      this.urlDrift = null;
      return;
    }
    const matched = resolveThreadIdForCurrentUrl(
      this.observedUrl,
      all,
      this.getMainBaseUrl(),
      this.allowLocalhost
    );
    this.urlDrift = {
      expectedThreadId: this.activeWebViewThreadId,
      actualUrl: this.observedUrl,
      matchedThreadId: matched
    };
  }

  getUrlDrift(): MuseUrlDriftInfo | null {
    return this.urlDrift ? { ...this.urlDrift } : null;
  }

  markWaitingReply(threadId: string, nowMs = Date.now()): void {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    this.waitingReply.set(tid, { since: nowMs, lastCheckedAt: nowMs });
    this.emitRuntimeStatus();
  }

  clearWaitingReply(threadId: string): void {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    if (this.waitingReply.delete(tid)) {
      this.emitRuntimeStatus();
    }
  }

  isWaitingReply(threadId: string): boolean {
    return this.waitingReply.has(threadId);
  }

  pickNextRoundRobinThread(nowMs = Date.now(), intervalMs = ROUND_ROBIN_POLL_INTERVAL_MS): string | null {
    if (this.isWebViewVisible) return null;
    let bestId: string | null = null;
    let oldestCheck = Infinity;
    for (const [tid, info] of Array.from(this.waitingReply.entries())) {
      if (nowMs - info.since > WAITING_REPLY_TTL_MS) {
        this.waitingReply.delete(tid);
        continue;
      }
      if (tid === this.focusedThreadId) continue;
      if (nowMs - info.lastCheckedAt < intervalMs) continue;
      if (info.lastCheckedAt < oldestCheck) {
        oldestCheck = info.lastCheckedAt;
        bestId = tid;
      }
    }
    if (bestId) {
      const info = this.waitingReply.get(bestId);
      if (info) info.lastCheckedAt = nowMs;
    }
    return bestId;
  }

  setBindingSessionId(threadId: string, sessionId: string): void {
    const clean = (sessionId || '').trim();
    if (!clean || !isValidThreadId(threadId)) return;
    const existing = this.getBinding(threadId);
    if (!existing || existing.sessionId === clean) return;
    this.host.updateMuseConfig((m) => {
      if (m.threads?.[threadId]) {
        m.threads[threadId].sessionId = clean;
        m.threads[threadId].updatedAt = new Date().toISOString();
      }
    });
  }

  setTransportChannel(
    channel: 'protocol' | 'webview_fallback' | 'webview_only' | 'connecting',
    reason = ''
  ): void {
    if (this.transportChannel === channel && this.transportReason === reason) return;
    this.transportChannel = channel;
    this.transportReason = reason;
    this.emitRuntimeStatus();
  }

  setPendingApprovals(list: NonNullable<MuseThreadRuntimeStatus['pendingApprovals']>): void {
    this.pendingApprovals = list;
    this.emitRuntimeStatus();
  }

  getRuntimeStatus(): MuseThreadRuntimeStatus {
    return {
      focusedThreadId: this.focusedThreadId,
      activeWebViewThreadId: this.activeWebViewThreadId,
      observedUrl: this.observedUrl,
      isWebViewVisible: this.isWebViewVisible,
      urlDrift: this.getUrlDrift(),
      queuedCount: this.queuedCount,
      pendingSwitchCount: this.webViewSwitchWaiters.length,
      pendingSwitchLabels: this.webViewSwitchWaiters.map((w) => w.label).slice(0, 6),
      waitingThreadIds: Array.from(this.waitingReply.keys()),
      transportChannel: this.transportChannel,
      transportReason: this.transportReason || undefined,
      pendingApprovals: this.pendingApprovals
    };
  }

  private emitRuntimeStatus(): void {
    this.host.onRuntimeStatusChanged?.(this.getRuntimeStatus());
  }

  // ---------- Per-Thread History & Forwarded Markers ----------

  private loadAllHistories(): void {
    try {
      const files = fs.existsSync(this.threadsDir) ? fs.readdirSync(this.threadsDir) : [];
      const hasMainFile = files.includes('main.json');
      if (!hasMainFile && fs.existsSync(this.legacyHistoryFile)) {
        const legacy = this.readHistoryFile(this.legacyHistoryFile);
        if (legacy.length > 0) {
          this.histories.set(MAIN_THREAD_ID, legacy);
          this.saveHistory(MAIN_THREAD_ID, legacy, true);
          this.seedObservedReply(MAIN_THREAD_ID, legacy);
        }
      }
      for (const f of files) {
        if (!f.endsWith('.json') || f === 'forwarded.json') continue;
        const base = f.slice(0, -'.json'.length);
        const tid = base === MAIN_THREAD_ID ? MAIN_THREAD_ID : base === SYSTEM_THREAD_ID ? SYSTEM_THREAD_ID : base.startsWith('proj_') ? `proj:${base.slice(5)}` : base;
        const items = this.readHistoryFile(path.join(this.threadsDir, f));
        if (items.length > 0) {
          this.histories.set(tid, items);
          this.lastSavedSig.set(tid, JSON.stringify(sanitizeThreadMessagesForDisk(items)));
          this.seedObservedReply(tid, items);
        }
      }
    } catch {
      // ignore corrupted history files
    }
  }

  private readHistoryFile(filePath: string): MuseThreadMessage[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(
          (m) =>
            m &&
            (m.role === 'user' || m.role === 'muse') &&
            (typeof m.text === 'string' || m.images?.length || m.podcastCard || m.spaceCard || m.mdCard)
        )
        .slice(-MAX_MESSAGES_PER_THREAD)
        .map((m) => this.applyForwardedMarker(cleanMuseReply(m)));
    } catch {
      return [];
    }
  }

  private seedObservedReply(threadId: string, items: MuseThreadMessage[]): void {
    const lastMuse = [...items]
      .reverse()
      .find((m) => m.role === 'muse' && (m.text || '').trim().length > 4)?.text;
    if (lastMuse) {
      this.lastObservedReply.set(threadId, lastMuse.trim());
    }
  }

  getHistory(threadId: string): MuseThreadMessage[] {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    return [...(this.histories.get(tid) || [])];
  }

  setHistory(threadId: string, list: MuseThreadMessage[], immediate = false): void {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    const decorated = list.slice(-MAX_MESSAGES_PER_THREAD).map((m) => this.applyForwardedMarker(m));
    this.histories.set(tid, decorated);
    this.hydrated.add(tid);
    if (decorated.length > 0) {
      this.saveHistory(tid, decorated, immediate);
    }
  }

  isHydrated(threadId: string): boolean {
    return this.hydrated.has(threadId);
  }

  markHydrated(threadId: string): void {
    this.hydrated.add(threadId);
  }

  getLastObservedReply(threadId: string): string | undefined {
    return this.lastObservedReply.get(threadId);
  }

  setLastObservedReply(threadId: string, text: string): void {
    this.lastObservedReply.set(threadId, text);
  }

  getMirrored(threadId: string): Array<MuseThreadMessage & { _at: number }> {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    let list = this.mirrored.get(tid);
    if (!list) {
      list = [];
      this.mirrored.set(tid, list);
    }
    return list;
  }

  recordMirrored(threadId: string, role: 'user' | 'muse', rawText: string): MuseThreadMessage[] {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    const text = (rawText || '').trim();
    const list = this.getMirrored(tid);
    if (!text) return this.getMergedMessages(tid);
    const nowMs = Date.now();
    const last = list[list.length - 1];
    if (last && last.role === role && last.text === text && nowMs - (last._at || 0) < 4000) {
      return this.getMergedMessages(tid);
    }
    const nowTime = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    list.push({ role, text, time: nowTime, _at: nowMs });
    if (list.length > 20) list.splice(0, list.length - 20);
    const merged = this.getMergedMessages(tid);
    this.saveHistory(tid, merged, false);
    this.host.onMessagesChanged?.(tid, merged);
    return merged;
  }

  getMergedMessages(threadId: string): MuseThreadMessage[] {
    const tid = isValidThreadId(threadId) ? threadId : MAIN_THREAD_ID;
    const base = this.getHistory(tid);
    const list = this.getMirrored(tid);
    const nowMs = Date.now();
    for (let i = list.length - 1; i >= 0; i--) {
      if (nowMs - (list[i]._at || 0) > 35_000) list.splice(i, 1);
    }
    const normSnippet = (s: string) =>
      (s || '')
        .replace(/^你[:：]\s*\n+/, '')
        .replace(/\n+(?:仍在发送中|（⏳ 正在发送中\.\.\.）)\s*$/, '')
        .replace(/\s+/g, '')
        .slice(0, 48);
    const tail = base.slice(-4);
    for (const m of list) {
      const mNorm = normSnippet(m.text);
      if (mNorm && tail.some((x) => x.role === m.role && normSnippet(x.text) === mNorm)) continue;
      const { _at, ...clean } = m;
      base.push(this.applyForwardedMarker(clean));
    }
    return base;
  }

  saveHistory(threadId: string, list: MuseThreadMessage[], immediate = false): void {
    const sanitized = sanitizeThreadMessagesForDisk(list);
    if (sanitized.length === 0) return;
    const serialized = JSON.stringify(sanitized);
    if (serialized === this.lastSavedSig.get(threadId)) return;
    const writeNow = () => {
      try {
        fs.mkdirSync(this.threadsDir, { recursive: true });
        fs.writeFileSync(path.join(this.threadsDir, sanitizeThreadFileName(threadId)), serialized, 'utf8');
        this.lastSavedSig.set(threadId, serialized);
      } catch {
        // ignore disk write errors
      }
    };
    const prevTimer = this.saveTimers.get(threadId);
    if (immediate) {
      if (prevTimer) {
        clearTimeout(prevTimer);
        this.saveTimers.delete(threadId);
      }
      writeNow();
      return;
    }
    if (prevTimer) clearTimeout(prevTimer);
    const timer = setTimeout(() => {
      this.saveTimers.delete(threadId);
      writeNow();
    }, 700);
    timer.unref?.();
    this.saveTimers.set(threadId, timer);
  }

  private loadForwarded(): void {
    try {
      if (!fs.existsSync(this.forwardedFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.forwardedFile, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (v && typeof v === 'object' && 'groupId' in v && 'groupName' in v) {
            const val = v as { groupId: string; groupName: string; at?: string };
            this.forwarded.set(k, {
              groupId: String(val.groupId),
              groupName: String(val.groupName),
              at: String(val.at || new Date().toISOString())
            });
          }
        }
      }
    } catch {
      // ignore
    }
  }

  markMessageForwarded(
    msg: { role: string; text?: string; images?: Array<{ src: string }> },
    targetGroupId: string,
    targetGroupName: string
  ): void {
    const fp = messageFingerprint(msg);
    const marker = { groupId: targetGroupId, groupName: targetGroupName, at: new Date().toISOString() };
    this.forwarded.set(fp, marker);
    // Keep map bounded
    if (this.forwarded.size > 400) {
      const oldest = this.forwarded.keys().next().value;
      if (oldest) this.forwarded.delete(oldest);
    }
    const main = this.histories.get(MAIN_THREAD_ID);
    if (main) {
      let changed = false;
      for (const item of main) {
        if (messageFingerprint(item) === fp) {
          item.forwardedTo = marker;
          changed = true;
        }
      }
      if (changed) this.saveHistory(MAIN_THREAD_ID, main, false);
    }
    if (this.forwardedSaveTimer) clearTimeout(this.forwardedSaveTimer);
    this.forwardedSaveTimer = setTimeout(() => {
      this.forwardedSaveTimer = null;
      try {
        fs.mkdirSync(this.threadsDir, { recursive: true });
        fs.writeFileSync(this.forwardedFile, JSON.stringify(Object.fromEntries(this.forwarded.entries())), 'utf8');
      } catch {
        // ignore
      }
    }, 300);
    this.forwardedSaveTimer.unref?.();
  }

  applyForwardedMarker(m: MuseThreadMessage): MuseThreadMessage {
    if (m.forwardedTo) return m;
    const hit = this.forwarded.get(messageFingerprint(m));
    return hit ? { ...m, forwardedTo: hit } : m;
  }

  // ---------- System Ops Logs (Q6=A) ----------

  private loadLogs(): void {
    try {
      if (!fs.existsSync(this.logsFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.logsFile, 'utf8'));
      if (Array.isArray(parsed)) {
        this.logs = parsed.slice(0, MAX_SYSTEM_LOGS);
      }
    } catch {
      this.logs = [];
    }
  }

  private scheduleSaveLogs(immediate = false): void {
    const writeNow = () => {
      try {
        fs.mkdirSync(path.dirname(this.logsFile), { recursive: true });
        fs.writeFileSync(this.logsFile, JSON.stringify(this.logs.slice(0, MAX_SYSTEM_LOGS)), 'utf8');
      } catch {
        // ignore
      }
    };
    if (immediate) {
      if (this.logSaveTimer) {
        clearTimeout(this.logSaveTimer);
        this.logSaveTimer = null;
      }
      writeNow();
      return;
    }
    if (this.logSaveTimer) clearTimeout(this.logSaveTimer);
    this.logSaveTimer = setTimeout(() => {
      this.logSaveTimer = null;
      writeNow();
    }, 500);
    this.logSaveTimer.unref?.();
  }

  getUnreadAlertCount(): number {
    return this.logs.filter((l) => (l.status === 'warn' || l.status === 'error') && !l.read).length;
  }

  appendLog(input: Omit<MuseSystemLogEntry, 'id' | 'at' | 'read'> & { read?: boolean }): MuseSystemLogEntry {
    const entry: MuseSystemLogEntry = {
      id: `slog-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
      at: new Date().toISOString(),
      category: input.category,
      threadId: input.threadId || SYSTEM_THREAD_ID,
      groupId: input.groupId,
      projectName: input.projectName,
      status: input.status,
      title: input.title.slice(0, 120),
      summary: input.summary.slice(0, 300),
      detail: input.detail ? input.detail.slice(0, 8000) : undefined,
      reply: input.reply ? input.reply.slice(0, 2000) : undefined,
      read: input.read ?? (input.status !== 'warn' && input.status !== 'error')
    };
    this.logs = [entry, ...this.logs].slice(0, MAX_SYSTEM_LOGS);
    this.scheduleSaveLogs(false);
    const unread = this.getUnreadAlertCount();
    this.host.updateMuseConfig((m) => {
      m.unreadSystemAlertCount = unread;
    });
    this.host.onLogsChanged?.(this.listLogs(), unread);
    return entry;
  }

  updateLog(
    id: string,
    patch: Partial<Pick<MuseSystemLogEntry, 'status' | 'summary' | 'reply' | 'detail' | 'read'>>
  ): MuseSystemLogEntry | null {
    const target = this.logs.find((l) => l.id === id);
    if (!target) return null;
    Object.assign(target, patch);
    if ((patch.status === 'warn' || patch.status === 'error') && patch.read === undefined) {
      target.read = false;
    }
    this.scheduleSaveLogs(false);
    const unread = this.getUnreadAlertCount();
    this.host.updateMuseConfig((m) => {
      m.unreadSystemAlertCount = unread;
    });
    this.host.onLogsChanged?.(this.listLogs(), unread);
    return { ...target };
  }

  listLogs(filter?: {
    category?: string;
    threadId?: string;
    status?: string;
    limit?: number;
  }): MuseSystemLogEntry[] {
    let items = this.logs;
    if (filter?.category && filter.category !== 'all') {
      if (filter.category === 'failed') {
        items = items.filter((l) => l.status === 'error' || l.status === 'warn');
      } else {
        items = items.filter((l) => l.category === filter.category);
      }
    }
    if (filter?.threadId) {
      items = items.filter((l) => l.threadId === filter.threadId);
    }
    if (filter?.status) {
      items = items.filter((l) => l.status === filter.status);
    }
    return items.slice(0, filter?.limit || 120).map((l) => ({ ...l }));
  }

  markAllLogsRead(): number {
    let changed = false;
    for (const l of this.logs) {
      if (!l.read) {
        l.read = true;
        changed = true;
      }
    }
    if (changed) {
      this.scheduleSaveLogs(true);
      this.host.updateMuseConfig((m) => {
        m.unreadSystemAlertCount = 0;
      });
      this.host.onLogsChanged?.(this.listLogs(), 0);
    }
    return 0;
  }

  clearLogs(): void {
    this.logs = [];
    this.scheduleSaveLogs(true);
    this.host.updateMuseConfig((m) => {
      m.unreadSystemAlertCount = 0;
    });
    this.host.onLogsChanged?.([], 0);
  }

  dispose(): void {
    for (const timer of this.saveTimers.values()) clearTimeout(timer);
    this.saveTimers.clear();
    if (this.logSaveTimer) {
      clearTimeout(this.logSaveTimer);
      this.logSaveTimer = null;
      this.scheduleSaveLogs(true);
    }
    if (this.forwardedSaveTimer) {
      clearTimeout(this.forwardedSaveTimer);
      this.forwardedSaveTimer = null;
      try {
        fs.mkdirSync(this.threadsDir, { recursive: true });
        fs.writeFileSync(this.forwardedFile, JSON.stringify(Object.fromEntries(this.forwarded.entries())), 'utf8');
      } catch {
        // ignore
      }
    }
    this.flushWebViewSwitchWaiters();
  }
}
