import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { app } from 'electron';
import QRCode from 'qrcode';
import { URL } from 'url';
import { checkMobileAppUpdate, fetchTrustedMobileApk } from './appUpdater';
import { CheckpointManager } from './checkpointManager';
import { CLI_REGISTRY } from './cliScanner';
import { GroupOrgManager } from './groupOrgManager';
import { GuestShareManager } from './guestShareManager';
import { SystemHealthStatus } from './keepAwake';
import { QuotaManager } from './quotaManager';
import { MdDocManager, PodcastManager, PublishedPodcast, PublishedSpace, SpaceManager } from './spaceManager';
import {
  FmcState,
  FmcStore,
  MobilePairedDevice,
  OrgDecisionMode,
  OrgDepartmentLeadMode,
  OrgProposedMember,
  PermissionLevel,
  ReasoningEffort
} from './store';
import { WorkflowManager } from './workflowManager';

export interface MobileBridgeHooks {
  getChatMessages: (forceRead?: boolean) => Promise<{
    messages: unknown[];
    hasPendingPermission: boolean;
  }>;
  sendChatMessage: (text: string) => Promise<{ ok: boolean; message: string }>;
  getMuseLiveState: () => {
    isBusy: boolean;
    statusText: string;
    hasPendingPermission: boolean;
  };
  getMuseActivity?: () => unknown;
  captureSpaceFromMuse: (opts?: {
    domId?: string;
    title?: string;
    pinToSidebar?: boolean;
  }) => Promise<{ ok: boolean; space?: unknown; message: string }>;
  captureMdFromMuse?: (opts?: {
    domId?: string;
    title?: string;
    pinToSidebar?: boolean;
  }) => Promise<{ ok: boolean; doc?: unknown; content?: string; message: string }>;
  capturePodcastFromMuse?: (opts?: {
    domId?: string;
    title?: string;
    coverUrl?: string;
    durationText?: string;
    pinToSidebar?: boolean;
  }) => Promise<{ ok: boolean; podcast?: unknown; message: string }>;
  setArtifactPinned?: (kind: 'space' | 'md' | 'podcast', id: string, pinned: boolean) => boolean;
  clickMuseAction?: (actionId: string) => Promise<{ ok: boolean; message: string }>;
  approveProject: (forceDefault?: boolean) => Promise<unknown>;
  approvePlan: (choice?: 'A' | 'B' | 'C') => Promise<unknown>;
  approveWorkflow: () => Promise<unknown>;
  sendWorkflowFeedback: (text: string) => Promise<unknown>;
  resetWorkflow: () => Promise<unknown>;
  retryWorkflowQuota: () => Promise<unknown>;
  addWorkflowBudget: (extraTokens?: number) => Promise<unknown>;
  cancelTask: (taskId: string) => boolean;
  setPermissionLevel: (level: PermissionLevel) => FmcState;
  setAutonomousThinking?: (enabled: boolean) => Promise<{ ok: boolean; enabled: boolean }>;
  getSystemHealth?: () => SystemHealthStatus | null;
  mutateOpenQuestion: (payload: Record<string, unknown>) => Promise<FmcState>;
  getTunnelUrl: () => string;
  onStateChanged: () => void;
  onMobileClientsChanged?: (count: number) => void;
}

interface PairingTicket {
  code: string;
  pin: string;
  expiresAt: number;
}

interface SseClient {
  id: string;
  deviceId: string;
  res: http.ServerResponse;
}

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff'
};

export function sendCompressed(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  contentType: string,
  payload: string | Buffer,
  extraHeaders: Record<string, string> = {}
): void {
  const buf = typeof payload === 'string' ? Buffer.from(payload, 'utf-8') : payload;
  const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
  const compressible =
    buf.byteLength >= 512 &&
    /\bgzip\b/.test(acceptEnc) &&
    /(?:text\/|json|javascript|xml|svg|manifest)/i.test(contentType);

  const headers: Record<string, string> = {
    'Content-Type': contentType,
    ...extraHeaders
  };

  if (compressible) {
    try {
      const zipped = zlib.gzipSync(buf, { level: 6 });
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
      headers['Content-Length'] = String(zipped.byteLength);
      res.writeHead(status, headers);
      res.end(zipped);
      return;
    } catch {
      // fallback to raw buffer
    }
  }

  headers['Content-Length'] = String(buf.byteLength);
  res.writeHead(status, headers);
  res.end(buf);
}

export function sanitizeMediaUrlForMobile(rawUrl: string): string {
  const s = (rawUrl || '').trim();
  if (!s) return s;
  if (s.startsWith('data:') || s.startsWith('blob:')) return s;
  const localAssetMatch = s.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+(\/(?:p|s)\/.+)$/i);
  if (localAssetMatch) return localAssetMatch[1];
  const localMediaMatch = s.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/api\/v1\/muse-media\?(.*)$/i);
  if (localMediaMatch) {
    try {
      const sp = new URLSearchParams(localMediaMatch[1]);
      const target = sp.get('url');
      return target ? `/api/v1/muse-media?url=${encodeURIComponent(target)}` : '';
    } catch {
      return '';
    }
  }
  if (s.startsWith('/api/v1/muse-media?')) {
    try {
      const sp = new URLSearchParams(s.slice('/api/v1/muse-media?'.length));
      const target = sp.get('url');
      return target ? `/api/v1/muse-media?url=${encodeURIComponent(target)}` : s;
    } catch {
      return s;
    }
  }
  if (s.startsWith('/p/') || s.startsWith('/s/') || s.startsWith('/m/')) return s;
  if (/^https?:\/\//i.test(s)) {
    return `/api/v1/muse-media?url=${encodeURIComponent(s)}`;
  }
  return s;
}

export function detectLanIps(): string[] {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ ip: string; score: number }> = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    const lowerName = name.toLowerCase();
    const isVirtual =
      /(?:vethernet|wsl|hyper-v|vmware|virtualbox|docker|tailscale|utun|tun\d|tap\d|loopback|vbox|zerotier|meta|clash|sing-box|mihomo)/i.test(
        lowerName
      );
    for (const addr of list) {
      if (!addr || addr.internal || addr.family !== 'IPv4') continue;
      const ip = addr.address;
      if (ip.startsWith('169.254.') || ip.startsWith('127.')) continue;
      let score = 10;
      if (isVirtual) score -= 50;
      if (ip.startsWith('192.168.')) score += 30;
      else if (ip.startsWith('10.')) score += 20;
      else if (/^172\.(?:1[6-9]|2\d|3[0-1])\./.test(ip)) score += 15;
      else if (/^100\.(?:6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(ip)) score -= 25; // CGNAT / Tailscale
      if (/(?:wi-fi|wifi|wlan|en0|eth0|ethernet|以太网|无线)/i.test(lowerName)) score += 20;
      candidates.push({ ip, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return Array.from(new Set(candidates.map((c) => c.ip)));
}

function describeUserAgent(uaRaw: string | undefined, customName?: string): string {
  const cleanCustom = (customName || '').trim().slice(0, 40);
  if (cleanCustom) return cleanCustom;
  const ua = String(uaRaw || '');
  const osName = /iPhone/i.test(ua)
    ? 'iPhone'
    : /iPad/i.test(ua)
      ? 'iPad'
      : /HarmonyOS/i.test(ua)
        ? '鸿蒙手机'
        : /Android/i.test(ua)
          ? 'Android'
          : /Macintosh|Mac OS/i.test(ua)
            ? 'Mac'
            : /Windows/i.test(ua)
              ? 'Windows'
              : '移动设备';
  const browserName = /MicroMessenger/i.test(ua)
    ? '微信'
    : /Lark|Feishu/i.test(ua)
      ? '飞书'
      : /EdgA|EdgiOS|Edg\//i.test(ua)
        ? 'Edge'
        : /CriOS|Chrome\//i.test(ua)
          ? 'Chrome'
          : /Safari\//i.test(ua)
            ? 'Safari'
            : '浏览器';
  return `${osName} · ${browserName}`;
}

export class MobileHub {
  private readonly chatRequests = new Map<string, Promise<{ ok: boolean; message: string }>>();

  private sendChatOnce(deviceId: string, requestId: string, text: string) {
    const send = () => this.hooks
      ? this.hooks.sendChatMessage(text)
      : Promise.resolve({ ok: false, message: '桌面端发送桥接未就绪' });
    if (!/^[a-f0-9]{32}$/.test(requestId)) return send();
    const key = deviceId + ':' + requestId;
    const existing = this.chatRequests.get(key);
    if (existing) return existing;
    if (this.chatRequests.size >= 2048) return Promise.resolve({ ok: false, message: '消息繁忙，请稍后重试' });
    const result = send();
    this.chatRequests.set(key, result);
    setTimeout(() => this.chatRequests.delete(key), 10 * 60_000).unref();
    return result;
  }

  private store: FmcStore;
  private workflow: WorkflowManager;
  private spaces?: SpaceManager;
  private mdDocs?: MdDocManager;
  private podcasts?: PodcastManager;
  public actions?: import('./museActions').MuseActions;
  private groupOrg?: GroupOrgManager;
  private quotas?: QuotaManager;
  private checkpoints?: CheckpointManager;
  private guestShare?: GuestShareManager;
  private hooks?: MobileBridgeHooks;
  private tickets: PairingTicket[] = [];
  private sseClients = new Map<string, SseClient>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private lastTouchByDevice = new Map<string, number>();
  private pairFailures = new Map<string, { count: number; resetAt: number }>();

  constructor(
    store: FmcStore,
    workflow: WorkflowManager,
    spaces?: SpaceManager,
    mdDocs?: MdDocManager,
    podcasts?: PodcastManager
  ) {
    this.store = store;
    this.workflow = workflow;
    this.spaces = spaces;
    this.mdDocs = mdDocs;
    this.podcasts = podcasts;

    this.heartbeatTimer = setInterval(() => {
      if (this.sseClients.size === 0) return;
      for (const [cid, client] of this.sseClients.entries()) {
        try {
          client.res.write(': ping\n\n');
        } catch {
          this.removeClient(cid);
        }
      }
    }, 20000);
  }

  setHooks(hooks: MobileBridgeHooks): void {
    this.hooks = hooks;
  }

  setGroupOrg(org: GroupOrgManager): void {
    this.groupOrg = org;
  }

  setQuotaManager(q: QuotaManager): void {
    this.quotas = q;
  }

  setCheckpoints(cp: CheckpointManager): void {
    this.checkpoints = cp;
  }

  setGuestShare(gs: GuestShareManager): void {
    this.guestShare = gs;
  }

  private buildOrgPayload(st: FmcState): Record<string, unknown> {
    const customClis = (st.customAcpAgents || []).map((a) => ({
      id: a.id,
      name: `${a.name} (ACP)`,
      defaultModel: st.cliConfigs?.[a.id]?.defaultModel || 'acp-default',
      models: ['acp-default'],
      enabled: Boolean(st.cliConfigs?.[a.id]?.enabled)
    }));
    const builtinClis = CLI_REGISTRY.map((c) => {
      const cfg = st.cliConfigs?.[c.id];
      const mergedModels = Array.from(
        new Set(cfg?.allowedModels?.length ? cfg.allowedModels : [cfg?.defaultModel || '', ...(cfg?.scannedModels?.length ? cfg.scannedModels : cfg?.authMode==='api_key'?[]:c.models)].filter(Boolean))
      );
      return {
        id: c.id,
        name: c.name,
        defaultModel: cfg?.defaultModel || c.models[0] || '',
        models: mergedModels,
        enabled: Boolean(cfg?.enabled)
      };
    });
    return {
      orgGroups: st.orgGroups || [],
      orgMembers: st.orgMembers || [],
      orgDepartments: st.orgDepartments || [],
      orgMessages: (st.orgMessages || []).slice(-180),
      orgSharedFiles: (st.orgSharedFiles || []).slice(0, 80),
      orgPendingQuotaResumes: (st.orgPendingQuotaResumes || []).slice(0, 30),
      cliQuotas: this.quotas?.getCachedQuotas() || {},
      pendingMuseProposal: st.pendingMuseProposal || null,
      orgDecisionMode: st.orgDecisionMode || 'smart',
      autonomousThinkingEnabled: st.workflow?.autonomousThinkingEnabled !== false,
      availableClis: [...builtinClis, ...customClis],
      museAvatarUrl: sanitizeMediaUrlForMobile(st.muse?.avatarUrl || ''),
      museAvatarKind: st.muse?.avatarKind || 'image',
      museWebOrigin: (() => {
        try {
          const url = new URL(st.muse?.webUrl || 'https://muse.ai');
          if (['https:', 'http:'].includes(url.protocol)) return url.origin;
        } catch { /* Invalid custom URL. Use the default site. */ }
        return 'https://muse.ai';
      })(),
      systemHealth: this.hooks?.getSystemHealth?.() || null
    };
  }

  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of this.sseClients.values()) {
      try {
        client.res.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
  }

  getOnlineClientCount(): number {
    return this.sseClients.size;
  }

  private removeClient(cid: string): void {
    const existing = this.sseClients.get(cid);
    if (!existing) return;
    this.sseClients.delete(cid);
    try {
      existing.res.end();
    } catch {
      // ignore
    }
    this.hooks?.onMobileClientsChanged?.(this.sseClients.size);
  }

  refreshAccess(): void {
    const mobile = this.store.getState().mobile;
    if (!mobile?.enabled) this.tickets = [];
    const allowed = new Set(mobile?.enabled ? mobile.pairedDevices.map(d => d.id) : []);
    for (const [cid, client] of this.sseClients) {
      if (!allowed.has(client.deviceId)) this.removeClient(cid);
    }
  }

  allowsMobileToken(token: string): boolean {
    const mobile = this.store.getState().mobile;
    return !!token && !!mobile?.enabled && mobile.pairedDevices.some(d => d.token === token);
  }

  disconnectDevice(deviceId: string): void {
    for (const [cid, client] of Array.from(this.sseClients.entries())) {
      if (client.deviceId === deviceId) {
        this.removeClient(cid);
      }
    }
  }

  pushEvent(event: string, data: unknown): void {
    if (this.sseClients.size === 0) return;
    let serialized = '';
    try {
      serialized = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    } catch {
      return;
    }
    for (const [cid, client] of this.sseClients.entries()) {
      try {
        client.res.write(serialized);
      } catch {
        this.removeClient(cid);
      }
    }
  }

  private pruneTickets(): void {
    const now = Date.now();
    this.tickets = this.tickets.filter((t) => t.expiresAt > now);
  }

  private getOrCreateTicket(regenerate = false): PairingTicket {
    this.pruneTickets();
    if (regenerate) {
      this.tickets = [];
    }
    const existing = this.tickets[this.tickets.length - 1];
    if (existing && existing.expiresAt - Date.now() > 3 * 60 * 1000) {
      return existing;
    }
    const code = crypto.randomBytes(16).toString('hex');
    const pin = String(crypto.randomInt(100000, 1000000));
    const ticket: PairingTicket = {
      code,
      pin,
      expiresAt: Date.now() + 15 * 60 * 1000
    };
    this.tickets.push(ticket);
    if (this.tickets.length > 5) {
      this.tickets = this.tickets.slice(-5);
    }
    return ticket;
  }

  async getPairingInfo(options?: { regenerate?: boolean }): Promise<{
    ok: boolean;
    code: string;
    pin: string;
    customPasscode: string;
    hasCustomPasscode: boolean;
    expiresAt: string;
    publicUrl: string;
    lanUrl: string;
    lanIps: string[];
    allowLanAccess: boolean;
    primaryPairUrl: string;
    lanPairUrl: string;
    qrSvgDataUrl: string;
    lanQrSvgDataUrl: string;
    onlineClients: number;
    pairedDevices: Array<{
      id: string;
      name: string;
      createdAt: string;
      lastSeenAt: string;
    }>;
  }> {
    const st = this.store.getState();
    const port = st.controlApi.port || 18787;
    const allowLanAccess = Boolean(st.controlApi.allowLanAccess);
    const liveTunnel = (this.hooks?.getTunnelUrl() || st.controlApi.tunnelUrl || '')
      .trim()
      .replace(/\/+$/, '');
    const publicUrl = /^https?:\/\//i.test(liveTunnel) ? liveTunnel : '';
    const lanIps = detectLanIps();
    const lanUrl = lanIps.length > 0 ? `http://${lanIps[0]}:${port}` : '';

    const ticket = this.getOrCreateTicket(Boolean(options?.regenerate));

    const buildHash = (includePub: boolean, includeLan: boolean) => {
      const parts = [`pair=${encodeURIComponent(ticket.code)}`];
      if (includePub && publicUrl) parts.push(`pub=${encodeURIComponent(publicUrl)}`);
      if (includeLan && lanUrl && allowLanAccess) parts.push(`lan=${encodeURIComponent(lanUrl)}`);
      return `#${parts.join('&')}`;
    };

    const primaryPairUrl = publicUrl
      ? `${publicUrl}/m/${buildHash(true, true)}`
      : lanUrl
        ? `${lanUrl}/m/${buildHash(false, true)}`
        : `http://127.0.0.1:${port}/m/${buildHash(false, false)}`;

    const lanPairUrl = lanUrl ? `${lanUrl}/m/${buildHash(Boolean(publicUrl), true)}` : '';

    const renderQr = async (target: string): Promise<string> => {
      if (!target) return '';
      try {
        const svg = await QRCode.toString(target, {
          type: 'svg',
          margin: 1,
          width: 224,
          errorCorrectionLevel: 'M',
          color: { dark: '#111827', light: '#ffffff' }
        });
        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      } catch {
        return '';
      }
    };

    const [qrSvgDataUrl, lanQrSvgDataUrl] = await Promise.all([
      renderQr(primaryPairUrl),
      lanPairUrl ? renderQr(lanPairUrl) : Promise.resolve('')
    ]);

    const pairedDevices = (st.mobile?.pairedDevices || []).map((d) => ({
      id: d.id,
      name: d.name,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt
    }));

    const customPasscode = (st.mobile?.customPasscode || '').trim();
    return {
      ok: true,
      code: ticket.code,
      pin: ticket.pin,
      customPasscode,
      hasCustomPasscode: customPasscode.length >= 4,
      expiresAt: new Date(ticket.expiresAt).toISOString(),
      publicUrl,
      lanUrl,
      lanIps,
      allowLanAccess,
      primaryPairUrl,
      lanPairUrl,
      qrSvgDataUrl,
      lanQrSvgDataUrl,
      onlineClients: this.sseClients.size,
      pairedDevices
    };
  }

  private resolveDistDir(): string {
    const candidates = [
      path.join(app.getAppPath(), 'dist'),
      path.resolve(__dirname, '..', 'dist'),
      path.join(process.cwd(), 'dist')
    ];
    for (const dir of candidates) {
      if (fs.existsSync(path.join(dir, 'mobile.html'))) {
        return dir;
      }
    }
    return candidates[0];
  }

  private resolveIconPath(): string {
    const candidates = [
      path.join(process.resourcesPath || '', 'build', 'icon.png'),
      path.join(app.getAppPath(), 'build', 'icon.png'),
      path.resolve(__dirname, '..', 'build', 'icon.png')
    ];
    for (const p of candidates) {
      if (p && fs.existsSync(p)) return p;
    }
    return '';
  }

  private verifyAuth(
    req: http.IncomingMessage,
    parsed: URL
  ): { ok: boolean; deviceId: string; deviceName: string } {
    const st = this.store.getState();
    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const allowsQueryToken =
      req.method === 'GET' &&
      (parsed.pathname === '/api/mobile/stream' || parsed.pathname === '/api/mobile/app-update/download');
    const queryToken = allowsQueryToken ? parsed.searchParams.get('mtoken') || '' : '';
    const cookieHeader = String(req.headers.cookie || '');
    const cookieMatch =
      parsed.pathname === '/api/mobile/app-update/download'
        ? cookieHeader.match(/(?:^|;\s*)musedeck_mobile=([^;]+)/)
        : null;
    const cookieToken = cookieMatch ? decodeURIComponent(cookieMatch[1]) : '';
    const token = bearer || queryToken || cookieToken;
    if (!this.allowsMobileToken(token)) return { ok: false, deviceId: '', deviceName: '' };

    const devices = st.mobile?.pairedDevices || [];
    const matched = devices.find((d) => d.token === token);
    if (!matched) return { ok: false, deviceId: '', deviceName: '' };

    const now = Date.now();
    const lastTouch = this.lastTouchByDevice.get(matched.id) || 0;
    if (now - lastTouch > 60000) {
      this.lastTouchByDevice.set(matched.id, now);
      this.store.update((s) => {
        const target = (s.mobile?.pairedDevices || []).find((d) => d.id === matched.id);
        if (target) target.lastSeenAt = new Date(now).toISOString();
      });
    }

    return { ok: true, deviceId: matched.id, deviceName: matched.name };
  }

  private buildSetCookieHeader(req: http.IncomingMessage, token: string): string {
    const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
    const isHttps = proto === 'https' || Boolean((req.socket as { encrypted?: boolean }).encrypted);
    return `musedeck_mobile=${encodeURIComponent(token)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${
      isHttps ? '; Secure' : ''
    }`;
  }

  private readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (c: Buffer) => {
        total += c.byteLength;
        if (total <= 2 * 1024 * 1024) chunks.push(c);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf-8');
          resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
        } catch {
          resolve({});
        }
      });
    });
  }

  private sendMobileJson(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    status: number,
    body: unknown,
    extraHeaders: Record<string, string> = {}
  ): void {
    sendCompressed(req, res, status, 'application/json; charset=utf-8', JSON.stringify(body), {
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Private-Network': 'true',
      ...extraHeaders
    });
  }

  private serializeSpacesForMobile(): Array<Record<string, unknown>> {
    if (!this.spaces) return [];
    return this.spaces.listSpaces().map((sp: PublishedSpace) => ({
      id: sp.id,
      key: sp.key,
      title: sp.title,
      summary: sp.summary || '',
      projectId: sp.projectId || '',
      pinnedToSidebar: sp.pinnedToSidebar,
      createdAt: sp.createdAt,
      relativeUrl: `/s/${encodeURIComponent(sp.id)}?k=${encodeURIComponent(sp.key)}`,
      previewUrl: sp.previewPngPath
        ? `/s/${encodeURIComponent(sp.id)}/preview.png?k=${encodeURIComponent(sp.key)}`
        : ''
    }));
  }

  private serializePodcastsForMobile(): Array<Record<string, unknown>> {
    if (!this.podcasts) return [];
    return this.podcasts.listPodcasts().map((pod: PublishedPodcast) => ({
      id: pod.id,
      key: pod.key,
      title: pod.title,
      subtitle: pod.subtitle || '播客',
      summary: pod.summary || '',
      durationText: pod.durationText || '',
      durationSec: pod.durationSec,
      mimeType: pod.mimeType,
      projectId: pod.projectId || '',
      pinnedToSidebar: pod.pinnedToSidebar,
      createdAt: pod.createdAt,
      relativeUrl: `/p/${encodeURIComponent(pod.id)}?k=${encodeURIComponent(pod.key)}`,
      coverUrl: pod.coverPath
        ? `/p/${encodeURIComponent(pod.id)}/cover?k=${encodeURIComponent(pod.key)}`
        : ''
    }));
  }

  async handleStaticRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsed: URL
  ): Promise<boolean> {
    const pathname = parsed.pathname;
    if (pathname !== '/m' && !pathname.startsWith('/m/')) {
      return false;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end('Method Not Allowed');
      return true;
    }

    if (pathname === '/m') {
      const qs = parsed.search || '';
      res.writeHead(302, { Location: `/m/${qs}` });
      res.end();
      return true;
    }

    if (pathname === '/m/manifest.webmanifest') {
      const manifest = {
        name: 'MuseDeck 随身工作台',
        short_name: 'MuseDeck',
        description: '直连你的本地 MuseDeck 桌面总控台 · 群聊组织协作、交互空间、播客、代码 Diff 与 CLI 监控',
        start_url: '/m/',
        scope: '/m/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#f8f9fb',
        theme_color: '#0f172a',
        icons: [
          { src: '/m/icon.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
          { src: '/m/icon.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
        ]
      };
      sendCompressed(
        req,
        res,
        200,
        'application/manifest+json; charset=utf-8',
        JSON.stringify(manifest, null, 2),
        { 'Cache-Control': 'public, max-age=3600' }
      );
      return true;
    }

    if (pathname === '/m/sw.js') {
      const cacheVer = `musedeck-m-${app.getVersion()}-1`;
      const swScript = `
const CACHE_NAME = ${JSON.stringify(cacheVer)};
const SHELL_ASSETS = ['/m/', '/m/manifest.webmanifest', '/m/icon.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('musedeck-m-') && k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/s/')) return;

  if (url.pathname.startsWith('/m/assets/') || url.pathname === '/m/icon.png') {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => {});
          }
          return resp;
        });
      })
    );
    return;
  }

  if (url.pathname === '/m/' || url.pathname === '/m/index.html') {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.status === 200) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put('/m/', clone)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match('/m/'))
    );
  }
});
`.trim();
      sendCompressed(req, res, 200, 'application/javascript; charset=utf-8', swScript, {
        'Cache-Control': 'no-cache',
        'Service-Worker-Allowed': '/m/'
      });
      return true;
    }

    if (pathname === '/m/icon.png') {
      const iconPath = this.resolveIconPath();
      if (!iconPath) {
        res.writeHead(404);
        res.end('Icon not found');
        return true;
      }
      const data = fs.readFileSync(iconPath);
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=86400',
        'Content-Length': String(data.byteLength)
      });
      res.end(data);
      return true;
    }

    const distDir = this.resolveDistDir();

    if (pathname === '/m/' || pathname === '/m/index.html') {
      const htmlPath = path.join(distDir, 'mobile.html');
      if (!fs.existsSync(htmlPath)) {
        sendCompressed(
          req,
          res,
          503,
          'text/html; charset=utf-8',
          `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MuseDeck Mobile</title></head><body style="font-family:sans-serif;padding:24px;color:#111"><h2>MuseDeck 手机工作台尚未构建</h2><p>请先在电脑端运行 <code>npm run build</code> 构建前端产物后再刷新本页面。</p></body></html>`
        );
        return true;
      }
      const html = fs.readFileSync(htmlPath, 'utf-8');
      sendCompressed(req, res, 200, 'text/html; charset=utf-8', html, {
        'Cache-Control': 'no-cache'
      });
      return true;
    }

    // Serve Vite hashed static assets under /m/assets/*
    if (pathname.startsWith('/m/assets/')) {
      const rel = pathname.slice('/m/'.length);
      const safePath = path.resolve(distDir, rel);
      const assetsRoot = path.resolve(distDir, 'assets');
      if (!safePath.startsWith(assetsRoot) || !fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
        res.writeHead(404);
        res.end('Asset not found');
        return true;
      }
      const ext = path.extname(safePath).toLowerCase();
      const mime = MIME_MAP[ext] || 'application/octet-stream';
      const content = fs.readFileSync(safePath);
      sendCompressed(req, res, 200, mime, content, {
        'Cache-Control': 'public, max-age=31536000, immutable'
      });
      return true;
    }

    res.writeHead(404);
    res.end('Not Found');
    return true;
  }

  async handleApiRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsed: URL
  ): Promise<boolean> {
    const pathname = parsed.pathname;
    if (!pathname.startsWith('/api/mobile/')) {
      return false;
    }

    if (req.method === 'OPTIONS') {
      this.sendMobileJson(req, res, 200, { ok: true });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/mobile/logout') {
      this.sendMobileJson(req, res, 200, { ok: true }, {
        'Set-Cookie': 'musedeck_mobile=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax'
      });
      return true;
    }

    if (!this.store.getState().mobile?.enabled) {
      this.sendMobileJson(req, res, 403, { ok: false, error: '电脑端已关闭手机直连' });
      return true;
    }

    // 1. Public pairing exchange endpoint (validates one-time QR code, 6-digit temporary PIN, OR user's custom fixed passcode)
    if (req.method === 'POST' && pathname === '/api/mobile/pair') {
      const st = this.store.getState();
      const clientIp =
        String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
        req.socket.remoteAddress ||
        'unknown';
      const nowMs = Date.now();
      const failRec = this.pairFailures.get(clientIp);
      if (failRec && failRec.resetAt > nowMs && failRec.count >= 12) {
        this.sendMobileJson(req, res, 429, {
          ok: false,
          error: '尝试次数过多，请 5 分钟后再试或直接扫描电脑端二维码'
        });
        return true;
      }

      this.pruneTickets();
      const body = await this.readJsonBody(req);
      if (!this.store.getState().mobile?.enabled) {
        this.sendMobileJson(req, res, 403, { ok: false, error: '手机直连已关闭' });
        return true;
      }
      const code = String(body.code || '').trim();
      const pin = String(body.pin || '').trim();
      const pinCompact = pin.replace(/\s+/g, '');
      const customName = String(body.deviceName || '').trim();

      const matchedTicket = this.tickets.find(
        (t) => (code && t.code === code) || (pinCompact && t.pin === pinCompact)
      );

      const configuredFixed = (st.mobile?.customPasscode || '').trim();
      const safeEqual = (a: string, b: string): boolean => {
        if (!a || !b) return false;
        const ba = Buffer.from(a, 'utf8');
        const bb = Buffer.from(b, 'utf8');
        if (ba.length !== bb.length) return false;
        return crypto.timingSafeEqual(ba, bb);
      };
      const matchedFixed =
        configuredFixed.length >= 4 &&
        (safeEqual(pin, configuredFixed) || safeEqual(code, configuredFixed));

      if (!matchedTicket && !matchedFixed) {
        const nextCount = failRec && failRec.resetAt > nowMs ? failRec.count + 1 : 1;
        this.pairFailures.set(clientIp, {
          count: nextCount,
          resetAt: nowMs + 5 * 60 * 1000
        });
        this.sendMobileJson(req, res, 401, {
          ok: false,
          error: '配对码无效或已过期，请核对 6 位临时码、自定义固定配对码或重新扫码'
        });
        return true;
      }
      this.pairFailures.delete(clientIp);

      const nowIso = new Date().toISOString();
      const device: MobilePairedDevice = {
        id: `mob-${crypto.randomBytes(4).toString('hex')}`,
        name: describeUserAgent(req.headers['user-agent'], customName),
        token: crypto.randomBytes(24).toString('hex'),
        createdAt: nowIso,
        lastSeenAt: nowIso
      };

      this.store.update((s) => {
        if (!s.mobile) {
          s.mobile = { preferredMode: 'mobile_web', enabled: true, pairedDevices: [] };
        }
        s.mobile.pairedDevices = [device, ...(s.mobile.pairedDevices || [])].slice(0, 12);
      });
      this.refreshAccess();
      this.hooks?.onStateChanged();

      const port = st.controlApi.port || 18787;
      const lanIps = detectLanIps();
      const lanUrl = st.controlApi.allowLanAccess && lanIps.length > 0 ? `http://${lanIps[0]}:${port}` : '';
      const publicUrl = (this.hooks?.getTunnelUrl() || st.controlApi.tunnelUrl || '')
        .trim()
        .replace(/\/+$/, '');

      this.sendMobileJson(
        req,
        res,
        200,
        {
          ok: true,
          deviceId: device.id,
          deviceName: device.name,
          token: device.token,
          lanUrl,
          publicUrl
        },
        {
          'Set-Cookie': this.buildSetCookieHeader(req, device.token)
        }
      );
      return true;
    }

    // Resume / cookie refresh endpoint (used when switching between Public URL and LAN URL)
    if (req.method === 'POST' && pathname === '/api/mobile/session') {
      const body = await this.readJsonBody(req);
      const token = String(body.token || '').trim();
      const matched = this.allowsMobileToken(token);
      if (!matched) {
        this.sendMobileJson(req, res, 401, { ok: false, error: '设备凭证已失效，请重新扫码配对' });
        return true;
      }
      this.sendMobileJson(
        req,
        res,
        200,
        { ok: true },
        { 'Set-Cookie': this.buildSetCookieHeader(req, token) }
      );
      return true;
    }

    // All remaining /api/mobile/* endpoints require valid paired device token
    const auth = this.verifyAuth(req, parsed);
    if (!auth.ok) {
      this.sendMobileJson(req, res, 401, {
        ok: false,
        unauthorized: true,
        error: '尚未配对或登录态已失效，请扫描电脑端二维码或输入 6 位配对码'
      });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/mobile/actions') {
      if (!this.actions) {
        this.sendMobileJson(req,res,503,{ok:false,error:'管理服务尚未就绪'});
        return true;
      }
      const body=await this.readJsonBody(req);
      const result=await this.actions.request('mobile:'+auth.deviceId,body as unknown as import('./actionCatalog').Request);
      this.sendMobileJson(req,res,200,{ok:!result.error,...result});
      return true;
    }

    // 2. Real-time SSE Push Stream
    if (req.method === 'GET' && pathname === '/api/mobile/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true'
      });
      const cid = `sse-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      this.sseClients.set(cid, { id: cid, deviceId: auth.deviceId, res });
      this.hooks?.onMobileClientsChanged?.(this.sseClients.size);

      try {
        res.write(
          `event: connected\ndata: ${JSON.stringify({
            clientId: cid,
            deviceName: auth.deviceName,
            serverTime: new Date().toISOString()
          })}\n\n`
        );
      } catch {
        this.removeClient(cid);
        return true;
      }

      req.on('close', () => {
        this.removeClient(cid);
      });
      req.on('error', () => {
        this.removeClient(cid);
      });
      return true;
    }

    // 3. Full Mobile Bootstrap Snapshot (gzipped single round-trip)
    if (req.method === 'GET' && pathname === '/api/mobile/bootstrap') {
      const st = this.store.getState();
      const forceRead = parsed.searchParams.get('fresh') === '1';
      const chatRes = this.hooks
        ? await this.hooks.getChatMessages(forceRead)
        : { messages: [], hasPendingPermission: false };
      const museLive = this.hooks
        ? this.hooks.getMuseLiveState()
        : { isBusy: false, statusText: '', hasPendingPermission: false };

      const port = st.controlApi.port || 18787;
      const lanIps = detectLanIps();
      const lanUrl = st.controlApi.allowLanAccess && lanIps.length > 0 ? `http://${lanIps[0]}:${port}` : '';
      const publicUrl = (this.hooks?.getTunnelUrl() || st.controlApi.tunnelUrl || '')
        .trim()
        .replace(/\/+$/, '');

      const enabledClis = Object.entries(st.cliConfigs || {})
        .filter(([, cfg]) => cfg.enabled)
        .map(([id, cfg]) => ({
          id,
          defaultModel: cfg.defaultModel || 'default',
          reasoningEffort: cfg.reasoningEffort || 'default'
        }));

      const activePreset = (st.cliPresets || []).find(
        (p) => p.id === (st.activePresetId || 'preset-smart-default')
      );

      const recentCliMessages = (st.messages || [])
        .filter((m) => m.source === 'cli' || m.role === 'directive' || m.status === 'running')
        .slice(-30)
        .reverse();

      this.sendMobileJson(req, res, 200, {
        ok: true,
        deviceName: auth.deviceName,
        desktopVersion: (() => {
          try {
            return app?.getVersion?.() || '';
          } catch {
            return '';
          }
        })(),
        serverTime: new Date().toISOString(),
        messages: (chatRes.messages || []).slice(-80),
        hasPendingPermission: chatRes.hasPendingPermission || museLive.hasPendingPermission,
        museLive,
        activity: this.hooks?.getMuseActivity?.() || null,
        workflow: this.workflow.getStatus(),
        permissionLevel: st.permissionLevel,
        spaces: this.serializeSpacesForMobile(),
        mdDocs: this.mdDocs ? this.mdDocs.listDocs() : [],
        podcasts: this.serializePodcastsForMobile(),
        projects: (st.projects || []).map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          repoPath: p.repoPath,
          updatedAt: p.updatedAt
        })),
        openQuestions: st.openQuestions || [],
        recentCliMessages,
        enabledClis,
        activePresetName: activePreset?.name || 'Muse 智能决策组',
        ...this.buildOrgPayload(st),
        endpoints: {
          lanUrl,
          publicUrl,
          desktopHost: os.hostname()
        }
      });
      return true;
    }

    // 4. Send Chat Message to Muse
    if (req.method === 'POST' && pathname === '/api/mobile/chat/send') {
      const body = await this.readJsonBody(req);
      const text = String(body.text || '').trim();
      if (!text) {
        this.sendMobileJson(req, res, 400, { ok: false, error: '消息不能为空' });
        return true;
      }
      const result = await this.sendChatOnce(auth.deviceId, String(body.requestId || ''), text);
      this.sendMobileJson(req, res, 200, result);
      return true;
    }

    // 5. Force Refresh Chat Messages
    if (req.method === 'POST' && pathname === '/api/mobile/chat/refresh') {
      const chatRes = this.hooks
        ? await this.hooks.getChatMessages(true)
        : { messages: [], hasPendingPermission: false };
      this.sendMobileJson(req, res, 200, {
        ok: true,
        messages: (chatRes.messages || []).slice(-80),
        hasPendingPermission: chatRes.hasPendingPermission
      });
      return true;
    }

    // 6. Workflow Approvals & Controls
    if (req.method === 'POST' && pathname === '/api/mobile/workflow/approve-project') {
      const body = await this.readJsonBody(req);
      const wf = await this.hooks?.approveProject(Boolean(body.forceDefault));
      this.sendMobileJson(req, res, 200, { ok: true, workflow: wf || this.workflow.getStatus() });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/mobile/workflow/approve-plan') {
      const body = await this.readJsonBody(req);
      const raw = String(body.choice || 'A').toUpperCase();
      const choice: 'A' | 'B' | 'C' = raw === 'B' ? 'B' : raw === 'C' ? 'C' : 'A';
      const wf = await this.hooks?.approvePlan(choice);
      this.sendMobileJson(req, res, 200, { ok: true, workflow: wf || this.workflow.getStatus() });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/mobile/workflow/approve') {
      const wf = await this.hooks?.approveWorkflow();
      this.sendMobileJson(req, res, 200, { ok: true, workflow: wf || this.workflow.getStatus() });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/mobile/workflow/feedback') {
      const body = await this.readJsonBody(req);
      const text = String(body.text || '').trim();
      const wf = text ? await this.hooks?.sendWorkflowFeedback(text) : this.workflow.getStatus();
      this.sendMobileJson(req, res, 200, { ok: true, workflow: wf });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/mobile/workflow/reset') {
      const wf = await this.hooks?.resetWorkflow();
      this.sendMobileJson(req, res, 200, { ok: true, workflow: wf || this.workflow.getStatus() });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/mobile/workflow/retry-quota') {
      const wf = await this.hooks?.retryWorkflowQuota();
      this.sendMobileJson(req, res, 200, { ok: true, workflow: wf || this.workflow.getStatus() });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/mobile/workflow/add-budget') {
      const body = await this.readJsonBody(req);
      const extra = typeof body.extraTokens === 'number' ? body.extraTokens : 100000;
      const wf = await this.hooks?.addWorkflowBudget(extra);
      this.sendMobileJson(req, res, 200, { ok: true, workflow: wf || this.workflow.getStatus() });
      return true;
    }

    // 7. Cancel Running CLI Task
    if (req.method === 'POST' && pathname === '/api/mobile/tasks/cancel') {
      const body = await this.readJsonBody(req);
      const taskId = String(body.taskId || '').trim();
      const ok = taskId ? Boolean(this.hooks?.cancelTask(taskId)) : false;
      this.sendMobileJson(req, res, 200, { ok });
      return true;
    }

    // 8. Permission Level Switcher
    if (req.method === 'POST' && pathname === '/api/mobile/permission') {
      const body = await this.readJsonBody(req);
      const lvl = String(body.level || '') as PermissionLevel;
      if (!['ask_review', 'default', 'auto', 'turbo'].includes(lvl)) {
        this.sendMobileJson(req, res, 400, { ok: false, error: '无效的权限等级' });
        return true;
      }
      const levels: PermissionLevel[] = ['ask_review', 'default', 'auto', 'turbo'];
      if (levels.indexOf(lvl) > levels.indexOf(this.store.getState().permissionLevel)) {
        this.sendMobileJson(req, res, 403, { ok: false, error: '请在电脑端提高执行权限' });
        return true;
      }
      this.hooks?.setPermissionLevel(lvl);
      this.sendMobileJson(req, res, 200, { ok: true, permissionLevel: lvl });
      return true;
    }

    // 9. Read Full Markdown Doc on Demand
    if (req.method === 'GET' && pathname.startsWith('/api/mobile/mddocs/')) {
      const docId = decodeURIComponent(pathname.slice('/api/mobile/mddocs/'.length));
      if (!this.mdDocs || !docId) {
        this.sendMobileJson(req, res, 404, { ok: false, error: '文档不存在' });
        return true;
      }
      const found = this.mdDocs.readDocContent(docId);
      if (!found) {
        this.sendMobileJson(req, res, 404, { ok: false, error: '文档不存在或已被移动' });
        return true;
      }
      this.sendMobileJson(req, res, 200, {
        ok: true,
        doc: found.doc,
        content: found.content
      });
      return true;
    }

    // 9.5 Remotely Capture Markdown Doc from Muse WebView (on-demand instant reading on Mobile!)
    if (req.method === 'POST' && pathname === '/api/mobile/mddocs/capture') {
      const body = await this.readJsonBody(req);
      const result = this.hooks?.captureMdFromMuse
        ? await this.hooks.captureMdFromMuse({
            domId: typeof body.domId === 'string' ? body.domId : undefined,
            title: typeof body.title === 'string' ? body.title : undefined,
            pinToSidebar: typeof body.pinToSidebar === 'boolean' ? body.pinToSidebar : undefined
          })
        : { ok: false, message: '桌面端 MD 捕获未就绪' };
      this.sendMobileJson(req, res, 200, {
        ...result,
        mdDocs: this.mdDocs ? this.mdDocs.listDocs() : []
      });
      return true;
    }

    // 10. Remotely Capture Specific or Latest Space from Muse WebView
    if (req.method === 'POST' && pathname === '/api/mobile/spaces/capture') {
      const body = await this.readJsonBody(req);
      const result = this.hooks
        ? await this.hooks.captureSpaceFromMuse({
            domId: typeof body.domId === 'string' ? body.domId : undefined,
            title: typeof body.title === 'string' ? body.title : undefined,
            pinToSidebar: typeof body.pinToSidebar === 'boolean' ? body.pinToSidebar : undefined
          })
        : { ok: false, message: '桌面端空间捕获未就绪' };
      const allSpaces = this.serializeSpacesForMobile();
      const capturedId =
        result.space && typeof result.space === 'object'
          ? String((result.space as { id?: string }).id || '')
          : '';
      const matchedMobileSpace = capturedId ? allSpaces.find((s) => s.id === capturedId) : allSpaces[0];
      this.sendMobileJson(req, res, 200, {
        ...result,
        mobileSpace: matchedMobileSpace || null,
        spaces: allSpaces
      });
      return true;
    }

    // 10.5 Remotely Capture Podcast Audio from Muse WebView
    if (req.method === 'POST' && pathname === '/api/mobile/podcasts/capture') {
      const body = await this.readJsonBody(req);
      const result = this.hooks?.capturePodcastFromMuse
        ? await this.hooks.capturePodcastFromMuse({
            domId: typeof body.domId === 'string' ? body.domId : undefined,
            title: typeof body.title === 'string' ? body.title : undefined,
            coverUrl: typeof body.coverUrl === 'string' ? body.coverUrl : undefined,
            durationText: typeof body.durationText === 'string' ? body.durationText : undefined,
            pinToSidebar: typeof body.pinToSidebar === 'boolean' ? body.pinToSidebar : undefined
          })
        : { ok: false, message: '桌面端播客捕获未就绪' };
      this.sendMobileJson(req, res, 200, {
        ...result,
        podcasts: this.serializePodcastsForMobile()
      });
      return true;
    }

    // 10.55 Pin / Unpin an Artifact on Desktop Right Sidebar
    if (req.method === 'POST' && pathname === '/api/mobile/artifacts/pin') {
      const body = await this.readJsonBody(req);
      const kind = body.kind === 'space' || body.kind === 'md' || body.kind === 'podcast' ? body.kind : '';
      const id = String(body.id || '').trim();
      const pinned = Boolean(body.pinned);
      const ok = kind && id && this.hooks?.setArtifactPinned ? this.hooks.setArtifactPinned(kind, id, pinned) : false;
      this.sendMobileJson(req, res, 200, {
        ok,
        spaces: this.serializeSpacesForMobile(),
        mdDocs: this.mdDocs ? this.mdDocs.listDocs() : [],
        podcasts: this.serializePodcastsForMobile()
      });
      return true;
    }

    // 10.6 Remotely Click a Muse Interactive Action Button
    if (req.method === 'POST' && pathname === '/api/mobile/chat/action') {
      const body = await this.readJsonBody(req);
      const actionId = String(body.actionId || '').trim();
      const result =
        actionId && this.hooks?.clickMuseAction
          ? await this.hooks.clickMuseAction(actionId)
          : { ok: false, message: '桌面端动作触发未就绪' };
      this.sendMobileJson(req, res, 200, result);
      return true;
    }

    // 11. Open Questions Mutation
    if (req.method === 'POST' && pathname === '/api/mobile/questions') {
      const body = await this.readJsonBody(req);
      const next = await this.hooks?.mutateOpenQuestion(body);
      this.sendMobileJson(req, res, 200, {
        ok: true,
        openQuestions: (next || this.store.getState()).openQuestions || []
      });
      return true;
    }

    // 12. Muse Autonomous Thinking Switch
    if (req.method === 'POST' && pathname === '/api/mobile/muse/autonomous') {
      const body = await this.readJsonBody(req);
      const enabled = Boolean(body.enabled);
      const resToggle = this.hooks?.setAutonomousThinking
        ? await this.hooks.setAutonomousThinking(enabled)
        : (() => {
            this.store.update((s) => {
              if (s.workflow) s.workflow.autonomousThinkingEnabled = enabled;
            });
            this.hooks?.onStateChanged();
            return { ok: true, enabled };
          })();
      this.sendMobileJson(req, res, 200, resToggle);
      return true;
    }

    // ================= 13. v1.1 ORG GROUPS / DEPARTMENTS / MEMBERS / DIFF / GUEST SHARE =================
    if (pathname.startsWith('/api/mobile/org/')) {
      if (!this.groupOrg) {
        this.sendMobileJson(req, res, 503, { ok: false, error: '组织群聊服务尚未就绪' });
        return true;
      }
      try {
        // Propose team (Steps 1 & 2)
        if (req.method === 'POST' && pathname === '/api/mobile/org/propose') {
          const body = await this.readJsonBody(req);
          const taskPrompt = String(body.taskPrompt || '').trim();
          if (!taskPrompt) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '请输入任务内容' });
            return true;
          }
          const result = await this.groupOrg.proposeTeam({
            taskPrompt,
            sourceGroupId: typeof body.sourceGroupId === 'string' ? body.sourceGroupId : undefined,
            groupAction:
              body.groupAction === 'create_new' || body.groupAction === 'use_existing'
                ? body.groupAction
                : undefined,
            targetGroupName: typeof body.targetGroupName === 'string' ? body.targetGroupName : undefined,
            targetGroupId: typeof body.targetGroupId === 'string' ? body.targetGroupId : undefined
          });
          this.sendMobileJson(req, res, 200, {
            ok: true,
            proposal: result.proposal,
            groupMessage: result.groupMessage,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        // Confirm Step 1 & 2 Roster Proposal
        if (req.method === 'POST' && pathname === '/api/mobile/org/confirm-roster') {
          const body = await this.readJsonBody(req);
          const members = Array.isArray(body.members) ? (body.members as OrgProposedMember[]) : [];
          if (members.length === 0) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '请至少保留一名团队成员' });
            return true;
          }
          const result = await this.groupOrg.confirmRoster({
            proposalId: String(body.proposalId || `oprop-${Date.now()}`),
            sourceGroupId: typeof body.sourceGroupId === 'string' ? body.sourceGroupId : undefined,
            messageId: typeof body.messageId === 'string' ? body.messageId : undefined,
            groupAction:
              body.groupAction === 'use_existing' ? 'use_existing' : 'create_new',
            targetGroupName: String(body.targetGroupName || '新项目群').trim(),
            targetGroupId: typeof body.targetGroupId === 'string' ? body.targetGroupId : undefined,
            repoPath: typeof body.repoPath === 'string' ? body.repoPath : undefined,
            members
          });
          this.sendMobileJson(req, res, 200, {
            ok: true,
            group: result.group,
            members: result.members,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/cancel-proposal') {
          this.groupOrg.cancelPendingMuseProposal();
          this.sendMobileJson(req, res, 200, {
            ok: true,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/groups/create') {
          const body = await this.readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '请输入项目群名称' });
            return true;
          }
          const group = this.groupOrg.createProjectGroup({
            name,
            description: typeof body.description === 'string' ? body.description : '',
            repoPath: typeof body.repoPath === 'string' ? body.repoPath : undefined,
            memberIds: Array.isArray(body.memberIds) ? (body.memberIds as string[]) : undefined
          });
          this.sendMobileJson(req, res, 200, {
            ok: true,
            group,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/groups/update') {
          const body = await this.readJsonBody(req);
          const groupId = String(body.groupId || '').trim();
          if (!groupId) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '缺少 groupId' });
            return true;
          }
          const group = this.groupOrg.updateGroup(groupId, {
            name: typeof body.name === 'string' ? body.name : undefined,
            description: typeof body.description === 'string' ? body.description : undefined,
            repoPath: typeof body.repoPath === 'string' ? body.repoPath : undefined
          });
          this.sendMobileJson(req, res, group ? 200 : 404, {
            ok: Boolean(group),
            group,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/groups/delete') {
          const body = await this.readJsonBody(req);
          const groupId = String(body.groupId || '').trim();
          if (!groupId) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '缺少 groupId' });
            return true;
          }
          this.groupOrg.deleteGroup(groupId);
          this.sendMobileJson(req, res, 200, {
            ok: true,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/groups/message') {
          const body = await this.readJsonBody(req);
          const groupId = String(body.groupId || '').trim();
          const content = String(body.content || '').trim();
          if (!groupId || !content) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '群聊 ID 和消息内容不能为空' });
            return true;
          }
          const result = await this.groupOrg.sendGroupMessage({
            groupId,
            content,
            replyToMessageId: typeof body.replyToMessageId === 'string' ? body.replyToMessageId : undefined,
            sharedFileIds: Array.isArray(body.sharedFileIds) ? (body.sharedFileIds as string[]) : undefined
          });
          this.sendMobileJson(req, res, 200, {
            ok: true,
            message: result.message,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/groups/add-member') {
          const body = await this.readJsonBody(req);
          const groupId = String(body.groupId || '').trim();
          if (!groupId) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '缺少 groupId' });
            return true;
          }
          const result = this.groupOrg.addMemberToGroup(groupId, {
            memberId: typeof body.memberId === 'string' ? body.memberId : undefined,
            cliId: typeof body.cliId === 'string' ? body.cliId : undefined,
            nickname: typeof body.nickname === 'string' ? body.nickname : undefined,
            model: typeof body.model === 'string' ? body.model : undefined,
            reasoningEffort: typeof body.reasoningEffort === 'string' ? (body.reasoningEffort as ReasoningEffort) : undefined,
            persona: typeof body.persona === 'string' ? body.persona : undefined,
            makeDepartmentLead: Boolean(body.makeDepartmentLead)
          });
          this.sendMobileJson(req, res, 200, {
            ok: true,
            group: result.group,
            member: result.member,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/groups/remove-member') {
          const body = await this.readJsonBody(req);
          const groupId = String(body.groupId || '').trim();
          const memberId = String(body.memberId || '').trim();
          if (!groupId || !memberId) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '缺少 groupId 或 memberId' });
            return true;
          }
          const group = this.groupOrg.removeMemberFromGroup(groupId, memberId);
          this.sendMobileJson(req, res, 200, {
            ok: true,
            group,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/members/process-message') {
          const body = await this.readJsonBody(req);
          const memberId = String(body.memberId || '').trim();
          const content = String(body.content || '').trim();
          if (!memberId || !content) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '成员与消息不能为空' });
            return true;
          }
          const result = await this.groupOrg.sendMemberProcessMessage({
            memberId,
            projectId: typeof body.projectId === 'string' ? body.projectId : undefined,
            groupId: typeof body.groupId === 'string' ? body.groupId : undefined,
            content
          });
          this.sendMobileJson(req, res, 200, {
            ok: true,
            task: result.task,
            dmGroup: result.dmGroup,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/members/update') {
          const body = await this.readJsonBody(req);
          const memberId = String(body.memberId || '').trim();
          if (!memberId) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '缺少 memberId' });
            return true;
          }
          const updated = this.groupOrg.updateMember(memberId, {
            nickname: typeof body.nickname === 'string' ? body.nickname : undefined,
            cliId: typeof body.cliId === 'string' ? body.cliId : undefined,
            model: typeof body.model === 'string' ? body.model : undefined,
            reasoningEffort:
              typeof body.reasoningEffort === 'string'
                ? (body.reasoningEffort as ReasoningEffort)
                : undefined,
            persona: typeof body.persona === 'string' ? body.persona : undefined
          });
          this.sendMobileJson(req, res, 200, {
            ok: Boolean(updated),
            member: updated,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/members/open-dm') {
          const body = await this.readJsonBody(req);
          const memberId = String(body.memberId || '').trim();
          if (!memberId) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '缺少 memberId' });
            return true;
          }
          const group = this.groupOrg.openMemberDm(memberId);
          this.sendMobileJson(req, res, 200, {
            ok: true,
            group,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'GET' && pathname.startsWith('/api/mobile/org/files/')) {
          const fileId = decodeURIComponent(pathname.slice('/api/mobile/org/files/'.length));
          const result = this.groupOrg.readSharedFile(fileId);
          this.sendMobileJson(req, res, result.ok ? 200 : 404, result);
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/departments/create') {
          const body = await this.readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) {
            this.sendMobileJson(req, res, 400, { ok: false, error: '请输入部门名称' });
            return true;
          }
          const leadMode: OrgDepartmentLeadMode =
            body.leadMode === 'muse_direct' ? 'muse_direct' : 'cli_lead';
          const employees = Array.isArray(body.employees)
            ? (body.employees as Array<{
                nickname: string;
                cliId: string;
                model: string;
                persona: string;
                reasoningEffort?: ReasoningEffort;
              }>)
            : [];
          const result = this.groupOrg.createDepartment({
            name,
            description: typeof body.description === 'string' ? body.description : '',
            leadMode,
            leadCliId: typeof body.leadCliId === 'string' ? body.leadCliId : undefined,
            leadModel: typeof body.leadModel === 'string' ? body.leadModel : undefined,
            leadNickname: typeof body.leadNickname === 'string' ? body.leadNickname : undefined,
            employees
          });
          this.sendMobileJson(req, res, 200, {
            ok: true,
            department: result.department,
            group: result.group,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/departments/delete') {
          const body = await this.readJsonBody(req);
          const deptId = String(body.deptId || '').trim();
          if (deptId) this.groupOrg.deleteDepartment(deptId);
          this.sendMobileJson(req, res, 200, {
            ok: true,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/decision-mode') {
          const body = await this.readJsonBody(req);
          const raw = String(body.mode || 'smart');
          const mode: OrgDecisionMode =
            raw === 'habit' ? 'habit' : raw === 'custom' ? 'custom' : 'smart';
          this.groupOrg.setDecisionMode(mode);
          this.sendMobileJson(req, res, 200, {
            ok: true,
            orgDecisionMode: mode,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/quota-resumes/run-now') {
          const body = await this.readJsonBody(req);
          const id = String(body.id || body.resumeId || '').trim();
          const result = await this.groupOrg.executePendingQuotaResume(id, true);
          this.sendMobileJson(req, res, result.ok ? 200 : 400, {
            ...result,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/quota-resumes/cancel') {
          const body = await this.readJsonBody(req);
          const id = String(body.id || body.resumeId || '').trim();
          const result = this.groupOrg.cancelQuotaResume(id);
          this.sendMobileJson(req, res, result.ok ? 200 : 400, {
            ...result,
            ...this.buildOrgPayload(this.store.getState())
          });
          return true;
        }

        if (req.method === 'POST' && pathname === '/api/mobile/org/guest-share') {
          if (!this.guestShare) {
            this.sendMobileJson(req, res, 503, { ok: false, error: '只读访客分享未就绪' });
            return true;
          }
          const body = await this.readJsonBody(req);
          const groupId = String(body.groupId || '').trim();
          const rec = this.guestShare.createLink(this.store, groupId);
          const st = this.store.getState();
          const base = (this.hooks?.getTunnelUrl() || st.controlApi.tunnelUrl || '')
            .trim()
            .replace(/\/+$/, '');
          const shareUrl = base ? `${base}/g/${rec.token}` : `/g/${rec.token}`;
          this.sendMobileJson(req, res, 200, {
            ok: true,
            ...rec,
            url: shareUrl
          });
          return true;
        }
      } catch (err) {
        this.sendMobileJson(req, res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
        return true;
      }
    }

    // 13b. Live CLI 5h & Weekly Quota refresh for Mobile Console
    if (pathname === '/api/mobile/quotas/refresh' && (req.method === 'POST' || req.method === 'GET')) {
      if (!this.quotas) {
        this.sendMobileJson(req, res, 200, { ok: true, cliQuotas: {} });
        return true;
      }
      const st = this.store.getState();
      const ids = Array.from(
        new Set([
          'antigravity',
          'codex',
          ...Object.entries(st.cliConfigs || {})
            .filter(([, cfg]) => Boolean(cfg?.enabled))
            .map(([id]) => id)
        ])
      );
      const cliQuotas = await this.quotas.getAllQuotas(ids, true);
      this.sendMobileJson(req, res, 200, {
        ok: true,
        cliQuotas,
        orgPendingQuotaResumes: (st.orgPendingQuotaResumes || []).slice(0, 30)
      });
      return true;
    }

    // 14. Git Turn Checkpoints & Diff Review for Mobile Member Sheet
    if (pathname === '/api/mobile/checkpoints' && req.method === 'GET') {
      const projectId = parsed.searchParams.get('projectId') || undefined;
      const agentId = parsed.searchParams.get('agentId') || undefined;
      const list = this.checkpoints ? this.checkpoints.listCheckpoints({ projectId, agentId }) : [];
      this.sendMobileJson(req, res, 200, { ok: true, checkpoints: list });
      return true;
    }

    if (pathname === '/api/mobile/checkpoints/diff' && req.method === 'GET') {
      if (!this.checkpoints) {
        this.sendMobileJson(req, res, 200, { ok: false, files: [], summary: '', error: '快照服务未就绪' });
        return true;
      }
      const rawMode = parsed.searchParams.get('mode') || 'uncommitted';
      const mode: 'turn' | 'uncommitted' | 'branch' =
        rawMode === 'turn' ? 'turn' : rawMode === 'branch' ? 'branch' : 'uncommitted';
      const cwd = parsed.searchParams.get('cwd') || undefined;
      const taskId = parsed.searchParams.get('taskId') || undefined;
      const state = this.store.getState();
      const known = [...state.projects, ...(state.orgGroups || [])].some(p => p.repoPath && p.repoPath === cwd);
      if (mode !== 'turn' && !known) {
        this.sendMobileJson(req, res, 403, { ok: false, error: '请先在电脑端关联项目目录' });
        return true;
      }
      const diff = await this.checkpoints.getDiff({ cwd: known ? cwd : undefined, mode, taskId });
      this.sendMobileJson(req, res, 200, diff);
      return true;
    }

    if (pathname === '/api/mobile/checkpoints/revert' && req.method === 'POST') {
      if (!this.checkpoints) {
        this.sendMobileJson(req, res, 503, { ok: false, message: '快照服务未就绪' });
        return true;
      }
      const body = await this.readJsonBody(req);
      const taskId = String(body.taskId || '').trim();
      if (this.store.getState().permissionLevel === 'ask_review') {
        this.sendMobileJson(req, res, 403, { ok: false, message: '只读规划模式不允许回退文件' });
        return true;
      }
      const resRev = await this.checkpoints.revertCheckpoint(taskId);
      this.sendMobileJson(req, res, 200, resRev);
      return true;
    }

    // 15. Mobile App Version Update Check & Desktop-Proxied APK Download (zero phone VPN required!)
    if (pathname === '/api/mobile/app-update' && req.method === 'GET') {
      const rawPlatform = (parsed.searchParams.get('platform') || 'web').toLowerCase();
      const platform: 'android' | 'ios' | 'web' =
        rawPlatform === 'android' ? 'android' : rawPlatform === 'ios' ? 'ios' : 'web';
      const desktopVersion = (() => {
        try {
          return app?.getVersion?.() || '0.0.0';
        } catch {
          return '0.0.0';
        }
      })();
      const clientVersion = (parsed.searchParams.get('version') || desktopVersion).trim();
      const force = parsed.searchParams.get('force') === '1';
      const result = await checkMobileAppUpdate({
        clientVersion,
        platform,
        desktopVersion,
        force
      });
      this.sendMobileJson(req, res, 200, {
        ...result,
        proxyApkPath: `/api/mobile/app-update/download?version=${encodeURIComponent(result.latestVersion)}`
      });
      return true;
    }

    if (pathname === '/api/mobile/app-update/download' && (req.method === 'GET' || req.method === 'HEAD')) {
      const version = (parsed.searchParams.get('version') || '').trim();
      const fetched = await fetchTrustedMobileApk(version);
      if (!fetched.ok || !fetched.response) {
        this.sendMobileJson(req, res, 502, {
          ok: false,
          error: fetched.error || '无法从 GitHub 拉取安装包'
        });
        return true;
      }
      const upstream = fetched.response;
      const contentLen = upstream.headers.get('content-length');
      const headers: Record<string, string> = {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': `attachment; filename="${fetched.fileName || `MuseDeck-${version}-Android.apk`}"`,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*'
      };
      if (contentLen && /^\d+$/.test(contentLen)) {
        headers['Content-Length'] = contentLen;
      }
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return true;
      }
      if (upstream.body) {
        const reader = upstream.body.getReader();
        let aborted = false;
        req.on('close', () => {
          aborted = true;
          void reader.cancel().catch(() => {});
        });
        try {
          while (!aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              const okWrite = res.write(Buffer.from(value));
              if (!okWrite) {
                await new Promise<void>((resolve) => res.once('drain', resolve));
              }
            }
          }
        } catch {
          // stream interrupted by client or upstream
        } finally {
          if (!res.writableEnded) res.end();
        }
      } else {
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.end(buf);
      }
      return true;
    }

    // 16. Project Brain (Full Knowledge Base, External Delta Sync, Governance & Review)
    if (pathname === '/api/mobile/brain' && req.method === 'GET') {
      const brain = this.groupOrg?.getProjectBrain();
      const projectId = (parsed.searchParams.get('projectId') || '').trim();
      if (!brain || !projectId) {
        this.sendMobileJson(req, res, 404, { ok: false, error: '项目知识库未就绪' });
        return true;
      }
      const st = this.store.getState();
      const proj = (st.projects || []).find((p) => p.id === projectId);
      const grp = (st.orgGroups || []).find((g) => g.projectId === projectId || g.id === projectId);
      const target = proj || (grp ? { id: grp.projectId || projectId, name: grp.name, repoPath: grp.repoPath } : null);
      if (!target) {
        this.sendMobileJson(req, res, 404, { ok: false, error: '未找到对应项目' });
        return true;
      }
      const snap = brain.getSnapshot(target);
      this.sendMobileJson(req, res, 200, { ok: true, brain: snap });
      return true;
    }

    if (pathname === '/api/mobile/brain/delta' && req.method === 'GET') {
      const brain = this.groupOrg?.getProjectBrain();
      const projectId = (parsed.searchParams.get('projectId') || '').trim();
      if (!brain || !projectId) {
        this.sendMobileJson(req, res, 404, { ok: false, error: '项目知识库未就绪' });
        return true;
      }
      const st = this.store.getState();
      const proj = (st.projects || []).find((p) => p.id === projectId);
      const grp = (st.orgGroups || []).find((g) => g.projectId === projectId || g.id === projectId);
      const target = proj || (grp ? { id: grp.projectId || projectId, name: grp.name, repoPath: grp.repoPath } : null);
      if (!target) {
        this.sendMobileJson(req, res, 404, { ok: false, error: '未找到对应项目' });
        return true;
      }
      const delta = brain.detectExternalDelta(target);
      this.sendMobileJson(req, res, 200, { ok: true, delta });
      return true;
    }

    if (pathname === '/api/mobile/brain/sync' && req.method === 'POST') {
      const brain = this.groupOrg?.getProjectBrain();
      const body = await this.readJsonBody(req);
      const projectId = String(body.projectId || '').trim();
      if (!brain || !projectId) {
        this.sendMobileJson(req, res, 400, { ok: false, error: '缺少 projectId 或知识库未就绪' });
        return true;
      }
      const st = this.store.getState();
      const proj = (st.projects || []).find((p) => p.id === projectId);
      const grp = (st.orgGroups || []).find((g) => g.projectId === projectId || g.id === projectId);
      const target = proj || (grp ? { id: grp.projectId || projectId, name: grp.name, repoPath: grp.repoPath } : null);
      if (!target) {
        this.sendMobileJson(req, res, 404, { ok: false, error: '未找到对应项目' });
        return true;
      }
      const result = brain.syncExternalDelta(target, { includeNewSessions: body.includeNewSessions !== false });
      this.sendMobileJson(req, res, 200, { ok: true, ...result });
      return true;
    }

    if (pathname === '/api/mobile/brain/doc' && req.method === 'POST') {
      const brain = this.groupOrg?.getProjectBrain();
      const body = await this.readJsonBody(req);
      const projectId = String(body.projectId || '').trim();
      const key = String(body.key || '').trim() as import('./projectBrain').ProjectBrainDocKey;
      const content = String(body.content ?? '');
      if (!brain || !projectId || !key) {
        this.sendMobileJson(req, res, 400, { ok: false, error: '参数不完整' });
        return true;
      }
      const st = this.store.getState();
      const proj = (st.projects || []).find((p) => p.id === projectId) || { id: projectId, name: '项目', repoPath: '' };
      const snap = brain.updateDoc(proj, key, content);
      this.sendMobileJson(req, res, 200, { ok: true, brain: snap });
      return true;
    }

    if (pathname === '/api/mobile/brain/review' && req.method === 'POST') {
      const brain = this.groupOrg?.getProjectBrain();
      const body = await this.readJsonBody(req);
      const projectId = String(body.projectId || '').trim();
      const reviewId = String(body.reviewId || '').trim();
      if(body.decision!=='accepted' && body.decision!=='rejected'){
        this.sendMobileJson(req,res,400,{ok:false,error:'请选择通过或驳回'});return true;
      }
      const decision = body.decision;
      const note = typeof body.note === 'string' ? body.note : undefined;
      if (!brain || !projectId || !reviewId) {
        this.sendMobileJson(req, res, 400, { ok: false, error: '参数不完整' });
        return true;
      }
      const st = this.store.getState();
      const proj = (st.projects || []).find((p) => p.id === projectId) || { id: projectId, name: '项目', repoPath: '' };
      try {
        const snap = brain.reviewTaskRecord(proj, reviewId, decision, '老板（手机端）', note);
        this.sendMobileJson(req, res, 200, { ok: true, brain: snap });
      } catch {
        this.sendMobileJson(req,res,409,{ok:false,error:'本轮已结束或保存失败，请刷新核对'});
      }
      return true;
    }

    this.sendMobileJson(req, res, 404, { ok: false, error: `Unknown mobile endpoint: ${pathname}` });
    return true;
  }
}
