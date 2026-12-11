import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { app } from 'electron';
import QRCode from 'qrcode';
import { URL } from 'url';
import { MdDocManager, PodcastManager, PublishedPodcast, PublishedSpace, SpaceManager } from './spaceManager';
import { FmcState, FmcStore, MobilePairedDevice, PermissionLevel } from './store';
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
  captureSpaceFromMuse: () => Promise<{ ok: boolean; space?: unknown; message: string }>;
  capturePodcastFromMuse?: (opts?: {
    domId?: string;
    title?: string;
    coverUrl?: string;
    durationText?: string;
  }) => Promise<{ ok: boolean; podcast?: unknown; message: string }>;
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

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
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
  private store: FmcStore;
  private workflow: WorkflowManager;
  private spaces?: SpaceManager;
  private mdDocs?: MdDocManager;
  private podcasts?: PodcastManager;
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
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies['musedeck_mobile'] || '';
    const queryToken = parsed.searchParams.get('mtoken') || '';
    const token = bearer || cookieToken || queryToken;
    if (!token) return { ok: false, deviceId: '', deviceName: '' };

    if (token === st.controlApi.token) {
      return { ok: true, deviceId: 'master', deviceName: 'Master Token' };
    }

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
    return `musedeck_mobile=${encodeURIComponent(token)}; Path=/; Max-Age=31536000; SameSite=Lax${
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
        description: '直连你的本地 MuseDeck 桌面总控台 · 免 VPN 聊天、交互空间、MD 文档与 CLI 监控',
        start_url: '/m/',
        scope: '/m/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#ffffff',
        theme_color: '#18181b',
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

    // 1. Public pairing exchange endpoint (validates one-time QR code, 6-digit temporary PIN, OR user's custom fixed passcode)
    if (req.method === 'POST' && pathname === '/api/mobile/pair') {
      const st = this.store.getState();
      if (st.mobile?.enabled === false) {
        this.sendMobileJson(req, res, 403, { ok: false, error: '电脑端已关闭手机直连开关' });
        return true;
      }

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
      const st = this.store.getState();
      const matched =
        token &&
        (token === st.controlApi.token ||
          (st.mobile?.pairedDevices || []).some((d) => d.token === token));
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

    // 2. Real-time SSE Push Stream
    if (req.method === 'GET' && pathname === '/api/mobile/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*'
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
      const result = this.hooks
        ? await this.hooks.sendChatMessage(text)
        : { ok: false, message: '桌面端发送桥接未就绪' };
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

    // 10. Remotely Capture Latest Space from Muse WebView
    if (req.method === 'POST' && pathname === '/api/mobile/spaces/capture') {
      const result = this.hooks
        ? await this.hooks.captureSpaceFromMuse()
        : { ok: false, message: '桌面端空间捕获未就绪' };
      this.sendMobileJson(req, res, 200, {
        ...result,
        spaces: this.serializeSpacesForMobile()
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
            durationText: typeof body.durationText === 'string' ? body.durationText : undefined
          })
        : { ok: false, message: '桌面端播客捕获未就绪' };
      this.sendMobileJson(req, res, 200, {
        ...result,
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

    this.sendMobileJson(req, res, 404, { ok: false, error: `Unknown mobile endpoint: ${pathname}` });
    return true;
  }
}
