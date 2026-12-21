import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  MuseChunkAssembler,
  NoiseTransport,
  NoiseXXInitiator,
  SERVICE_DAEMON,
  SERVICE_SENTINEL,
  encodeMuseRequestFrames,
  type MuseStreamEvent
} from './museNoiseProto';
import type { MuseThreadMessage } from './museThreads';

const MUSE_ORIGIN = 'https://muse.ai';
const DEFAULT_MUSE_NOISE_WS = 'wss://hatch.metaaivm.com/v1/noise';
const CREDS_CACHE_TTL_MS = 240_000;
const MUSE_FS_CHUNK_BYTES = 262_144; // 256 KB
const MUSE_INLINE_SINGLE_IMAGE_MAX = 2 * 1024 * 1024;
const MUSE_INLINE_TOTAL_IMAGE_MAX = 3 * 1024 * 1024;
const MUSE_SINGLE_WRITE_FALLBACK_MAX = 8 * 1024 * 1024;
const MUSE_MAX_LOCAL_FILE_BYTES = 200 * 1024 * 1024;
const MEDIA_CACHE_MAX_FILES = 400;
const MEDIA_CACHE_MAX_BYTES = 300 * 1024 * 1024;

export interface MuseGatewayCreds {
  vmId: string;
  vmName: string;
  gatewayUrl: string;
  authToken: string;
  notaryToken?: string;
}

export interface MuseSessionInfo {
  sessionId: string;
  title: string;
  updatedAt?: string;
  archived?: boolean;
}

export interface MuseApprovalOption {
  decision: string;
  label: string;
  scope?: string;
}

export interface MusePendingApproval {
  id: string;
  title: string;
  summary: string;
  toolName?: string;
  risk?: 'low' | 'medium' | 'high';
  expectedRevision?: number;
  allowAlwaysScope?: string;
  options: MuseApprovalOption[];
}

export type MuseProtocolOutcome<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'needs_auth'; reason: string }
  | { kind: 'fallback_webview'; reason: string };

export interface MuseProtocolStreamResult {
  text: string;
  images: Array<{ src: string; alt?: string }>;
  videos: Array<{ src: string }>;
  audios: Array<{ src: string }>;
  actions: NonNullable<MuseThreadMessage['actions']>;
  pendingApprovals: MusePendingApproval[];
}

export interface MuseProtocolClientHost {
  userDataDir: string;
  getCookieHeader: () => Promise<string>;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  userAgent?: string;
  resolveLocalMediaUrl?: (cacheKey: string) => string;
}

function defaultHeaders(cookie: string, userAgent?: string, extra?: Record<string, string>): Record<string, string> {
  return {
    Origin: MUSE_ORIGIN,
    Referer: `${MUSE_ORIGIN}/`,
    'User-Agent':
      userAgent ||
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Cookie: cookie,
    ...(extra || {})
  };
}

function looksLikeWafHtml(bodyText: string): boolean {
  const trimmed = (bodyText || '').trim();
  const low = trimmed.toLowerCase();
  return (
    trimmed.startsWith('<') ||
    low.includes('cloudflare') ||
    low.includes('captcha') ||
    low.includes('access denied') ||
    low.includes('just a moment')
  );
}

export function resolveMuseNoiseWsUrl(gatewayUrl: string): string {
  const trimmed = (gatewayUrl || '').trim();
  if (trimmed) {
    let normalized = trimmed;
    if (normalized.startsWith('https://')) normalized = `wss://${normalized.slice(8)}`;
    else if (normalized.startsWith('http://')) normalized = `ws://${normalized.slice(7)}`;
    else if (!normalized.startsWith('wss://') && !normalized.startsWith('ws://') && normalized.includes('.')) {
      normalized = `wss://${normalized}`;
    }
    try {
      const parsed = new URL(normalized);
      const host = parsed.hostname.toLowerCase();
      const allowed =
        host === 'hatch.metaaivm.com' ||
        host.endsWith('.metaaivm.com') ||
        host.endsWith('.muse.ai') ||
        host.endsWith('.meta.ai');
      if (allowed) {
        const cleanPath = parsed.pathname.replace(/\/+$/, '');
        if (!cleanPath || !cleanPath.endsWith('/v1/noise')) {
          parsed.pathname = '/v1/noise';
        }
        return parsed.toString();
      }
    } catch {
      // fallback to default
    }
  }
  return DEFAULT_MUSE_NOISE_WS;
}

export function extractSessionIdFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\/(?:thread|chat|session|s)\/([a-zA-Z0-9_-]{6,120})/i);
    if (m?.[1] && !/^(new|home|main)$/i.test(m[1])) {
      return m[1];
    }
    const qp = u.searchParams.get('session_id') || u.searchParams.get('thread_id');
    if (qp && qp.trim().length >= 6) return qp.trim();
  } catch {
    // ignore
  }
  return undefined;
}

function detectMimeFromMagic(buf: Buffer, filenameHint?: string): string {
  if (buf.length >= 4) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
    if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
      return 'image/webp';
    }
    if (buf.subarray(0, 4).toString('ascii') === '%PDF') return 'application/pdf';
    if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
    if (buf.subarray(0, 3).toString('ascii') === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) {
      return 'audio/mpeg';
    }
  }
  const ext = (filenameHint || '').toLowerCase().split('.').pop() || '';
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    ogg: 'audio/ogg',
    pdf: 'application/pdf',
    md: 'text/markdown',
    txt: 'text/plain',
    json: 'application/json',
    csv: 'text/csv',
    html: 'text/html',
    zip: 'application/zip'
  };
  return map[ext] || 'application/octet-stream';
}

function isIdleActivity(code: string): boolean {
  return [
    '',
    'idle',
    'ready',
    'done',
    'completed',
    'finished',
    'stopped',
    'error',
    'failed',
    'available',
    'standby',
    'online',
    'sleeping',
    'waiting_for_user',
    'waiting_input'
  ].includes((code || '').trim().toLowerCase());
}

// ---------- Local Disk LRU Media Cache ----------

export class MuseMediaDiskCache {
  private readonly dir: string;

  constructor(userDataDir: string) {
    this.dir = path.join(userDataDir, 'muse-media-cache');
  }

  private ensureDir(): void {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  computeKey(relPath: string): string {
    return crypto.createHash('sha256').update(relPath.trim()).digest('hex').slice(0, 32);
  }

  put(relPath: string, data: Buffer, mime: string, filename?: string): string {
    this.ensureDir();
    const key = this.computeKey(relPath);
    const binFile = path.join(this.dir, `${key}.bin`);
    const metaFile = path.join(this.dir, `${key}.json`);
    fs.writeFileSync(binFile, data);
    fs.writeFileSync(
      metaFile,
      JSON.stringify({ key, relPath, mime, filename: filename || path.basename(relPath), size: data.length, at: Date.now() }),
      'utf8'
    );
    this.pruneIfNeeded();
    return key;
  }

  get(key: string): { filePath: string; mime: string; filename: string } | null {
    if (!/^[a-f0-9]{16,64}$/i.test(key)) return null;
    const binFile = path.join(this.dir, `${key}.bin`);
    const metaFile = path.join(this.dir, `${key}.json`);
    if (!fs.existsSync(binFile) || !fs.existsSync(metaFile)) return null;
    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { mime?: string; filename?: string };
      // Touch mtime for LRU
      const now = new Date();
      try {
        fs.utimesSync(binFile, now, now);
      } catch {
        // ignore
      }
      return {
        filePath: binFile,
        mime: meta.mime || 'application/octet-stream',
        filename: meta.filename || `${key}.bin`
      };
    } catch {
      return null;
    }
  }

  private pruneIfNeeded(): void {
    try {
      const entries = fs
        .readdirSync(this.dir)
        .filter((f) => f.endsWith('.bin'))
        .map((f) => {
          const full = path.join(this.dir, f);
          const st = fs.statSync(full);
          return { name: f, full, key: f.slice(0, -4), size: st.size, mtime: st.mtimeMs };
        })
        .sort((a, b) => a.mtime - b.mtime);

      let totalBytes = entries.reduce((acc, e) => acc + e.size, 0);
      let count = entries.length;
      for (const e of entries) {
        if (count <= MEDIA_CACHE_MAX_FILES && totalBytes <= MEDIA_CACHE_MAX_BYTES) break;
        try {
          fs.unlinkSync(e.full);
          const meta = path.join(this.dir, `${e.key}.json`);
          if (fs.existsSync(meta)) fs.unlinkSync(meta);
        } catch {
          // ignore
        }
        totalBytes -= e.size;
        count -= 1;
      }
    } catch {
      // ignore
    }
  }
}

// ---------- Noise WebSocket Multiplexed Connection ----------

class MuseNoiseConnection {
  private ws: WebSocket;
  private transport: NoiseTransport;
  private readonly assembler = new MuseChunkAssembler();
  private nextStreamId = 2;
  private closed = false;
  private closeReason = '';
  private readonly eventQueue: MuseStreamEvent[] = [];
  private readonly eventWaiters: Array<{
    resolve: (ev: MuseStreamEvent | null) => void;
    timer: NodeJS.Timeout;
  }> = [];

  private constructor(ws: WebSocket, transport: NoiseTransport) {
    this.ws = ws;
    this.transport = transport;
    this.ws.addEventListener('message', (ev) => {
      void this.handleIncomingBinary(ev.data);
    });
    this.ws.addEventListener('close', () => {
      this.markClosed('Muse Noise 连接已关闭');
    });
    this.ws.addEventListener('error', () => {
      this.markClosed('Muse Noise 连接出错');
    });
  }

  static async connect(wsUrl: string, timeoutMs = 15_000): Promise<MuseProtocolOutcome<MuseNoiseConnection>> {
    const WS = globalThis.WebSocket;
    if (!WS) {
      return { kind: 'fallback_webview', reason: '当前运行环境不支持 WebSocket' };
    }
    const ws = new WS(wsUrl);
    ws.binaryType = 'arraybuffer';

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Muse Noise WS 连接超时')), timeoutMs);
        ws.addEventListener(
          'open',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
        ws.addEventListener(
          'error',
          () => {
            clearTimeout(timer);
            reject(new Error('Muse Noise WS 连接失败'));
          },
          { once: true }
        );
        ws.addEventListener(
          'close',
          (ev) => {
            clearTimeout(timer);
            reject(new Error(`Muse Noise WS 握手前关闭 (${ev.code})`));
          },
          { once: true }
        );
      });
    } catch (err) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      return {
        kind: 'fallback_webview',
        reason: err instanceof Error ? err.message : String(err)
      };
    }

    // 3-message Noise_XX_25519_AESGCM_SHA256 handshake
    try {
      const initiator = new NoiseXXInitiator();
      const msg1 = initiator.writeMessage1();
      ws.send(msg1);

      const msg2Buf = await new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Muse Noise Msg2 读取超时')), timeoutMs);
        const onMsg = async (ev: MessageEvent) => {
          clearTimeout(timer);
          ws.removeEventListener('close', onClose);
          ws.removeEventListener('error', onErr);
          const raw = await toBuffer(ev.data);
          resolve(raw);
        };
        const onClose = () => {
          clearTimeout(timer);
          ws.removeEventListener('message', onMsg);
          ws.removeEventListener('error', onErr);
          reject(new Error('Muse Noise Msg2 前连接关闭'));
        };
        const onErr = () => {
          clearTimeout(timer);
          ws.removeEventListener('message', onMsg);
          ws.removeEventListener('close', onClose);
          reject(new Error('Muse Noise Msg2 网络错误'));
        };
        ws.addEventListener('message', onMsg, { once: true });
        ws.addEventListener('close', onClose, { once: true });
        ws.addEventListener('error', onErr, { once: true });
      });

      const payload2 = initiator.readMessage2(msg2Buf);
      if (payload2.includes(Buffer.from('confidential', 'utf8'))) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        return { kind: 'fallback_webview', reason: 'Muse CVM 机密实例需走网页端证明' };
      }

      const { message: msg3, transport } = initiator.writeMessage3();
      ws.send(msg3);

      return { kind: 'ok', data: new MuseNoiseConnection(ws, transport) };
    } catch (err) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      return {
        kind: 'fallback_webview',
        reason: err instanceof Error ? err.message : String(err)
      };
    }
  }

  private async handleIncomingBinary(data: unknown): Promise<void> {
    if (this.closed) return;
    try {
      const raw = await toBuffer(data);
      if (!raw.length) return;
      const plain = this.transport.decryptMessage(raw);
      const ev = this.assembler.feedPlainFrame(plain);
      if (!ev) return;
      const waiter = this.eventWaiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(ev);
      } else {
        this.eventQueue.push(ev);
      }
    } catch (err) {
      this.markClosed(`Muse Noise 解密失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private markClosed(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.closeReason = reason;
    while (this.eventWaiters.length > 0) {
      const w = this.eventWaiters.shift();
      if (w) {
        clearTimeout(w.timer);
        w.resolve(null);
      }
    }
  }

  isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN;
  }

  close(): void {
    this.markClosed('closed');
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }

  allocStreamId(): number {
    const id = this.nextStreamId;
    this.nextStreamId += 1;
    return id;
  }

  sendRequest(streamId: number, service: number, verb: string, reqPath: string, body: Uint8Array = Buffer.alloc(0)): void {
    if (!this.isOpen()) throw new Error(this.closeReason || 'Muse Noise 连接已断开');
    const frames = encodeMuseRequestFrames(this.transport, streamId, service, verb, reqPath, body);
    for (const f of frames) {
      this.ws.send(f);
    }
  }

  nextEvent(timeoutMs: number): Promise<MuseStreamEvent | null> {
    if (this.eventQueue.length > 0) {
      return Promise.resolve(this.eventQueue.shift()!);
    }
    if (this.closed) return Promise.resolve(null);
    return new Promise<MuseStreamEvent | null>((resolve) => {
      const timer = setTimeout(() => {
        const idx = this.eventWaiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) this.eventWaiters.splice(idx, 1);
        resolve(null);
      }, timeoutMs);
      this.eventWaiters.push({ resolve, timer });
    });
  }

  async unaryRaw(
    service: number,
    verb: string,
    reqPath: string,
    body: Uint8Array = Buffer.alloc(0),
    timeoutMs = 20_000,
    onOtherStreamEvent?: (ev: MuseStreamEvent) => void
  ): Promise<{ status: number; body: Buffer }> {
    const sid = this.allocStreamId();
    this.sendRequest(sid, service, verb, reqPath, body);
    const deadline = Date.now() + timeoutMs;
    let status = 200;
    const chunks: Buffer[] = [];
    while (Date.now() < deadline) {
      const rem = Math.max(50, deadline - Date.now());
      const ev = await this.nextEvent(rem);
      if (!ev) {
        if (this.closed) throw new Error(this.closeReason || 'Muse Noise 连接中断');
        throw new Error(`Muse RPC 超时 (${verb} ${reqPath})`);
      }
      if (ev.streamId !== sid) {
        onOtherStreamEvent?.(ev);
        continue;
      }
      if (ev.kind === 'response') {
        status = ev.status;
        if (ev.body.length > 0) chunks.push(ev.body);
        if (ev.endBody) return { status, body: Buffer.concat(chunks) };
      } else if (ev.kind === 'body_chunk') {
        if (ev.data.length > 0) chunks.push(ev.data);
        if (ev.endBody) return { status, body: Buffer.concat(chunks) };
      } else if (ev.kind === 'reset') {
        throw new Error(`Muse RPC 被重置 (${ev.code}): ${ev.reason || reqPath}`);
      }
    }
    throw new Error(`Muse RPC 超时 (${verb} ${reqPath})`);
  }

  async unaryJson(
    service: number,
    verb: string,
    reqPath: string,
    bodyObj?: unknown,
    timeoutMs = 20_000,
    onOtherStreamEvent?: (ev: MuseStreamEvent) => void
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const bodyBuf =
      bodyObj === undefined
        ? Buffer.alloc(0)
        : Buffer.from(typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj), 'utf8');
    const res = await this.unaryRaw(service, verb, reqPath, bodyBuf, timeoutMs, onOtherStreamEvent);
    let parsed: Record<string, unknown> = {};
    if (res.body.length > 0) {
      try {
        const raw = JSON.parse(res.body.toString('utf8'));
        parsed = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : { value: raw };
      } catch {
        parsed = { rawText: res.body.toString('utf8').slice(0, 600) };
      }
    }
    return { status: res.status, data: parsed };
  }
}

async function toBuffer(data: unknown): Promise<Buffer> {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return Buffer.from(await data.arrayBuffer());
  }
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  return Buffer.alloc(0);
}

// ---------- High-Level Muse Protocol Client ----------

export class MuseProtocolClient {
  private credsCache: { cookieHash: string; creds: MuseGatewayCreds; expiresAt: number } | null = null;
  private readonly mediaCache: MuseMediaDiskCache;
  private lastChannelState: {
    channel: 'protocol' | 'webview_fallback' | 'connecting';
    reason?: string;
    updatedAt: number;
  } = { channel: 'connecting', updatedAt: 0 };

  constructor(private readonly host: MuseProtocolClientHost) {
    this.mediaCache = new MuseMediaDiskCache(host.userDataDir);
  }

  getMediaCache(): MuseMediaDiskCache {
    return this.mediaCache;
  }

  getChannelState(): { channel: 'protocol' | 'webview_fallback' | 'connecting'; reason?: string; updatedAt: number } {
    return { ...this.lastChannelState };
  }

  invalidateCaches(): void {
    this.credsCache = null;
  }

  private setChannelState(channel: 'protocol' | 'webview_fallback' | 'connecting', reason?: string): void {
    this.lastChannelState = { channel, reason, updatedAt: Date.now() };
  }

  private async doFetch(url: string, init?: RequestInit): Promise<Response> {
    const fn = this.host.fetchFn || globalThis.fetch;
    return fn(url, init);
  }

  private async postJson(url: string, cookie: string, body: unknown, timeoutMs = 15_000): Promise<Response> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      return await this.doFetch(url, {
        method: 'POST',
        headers: defaultHeaders(cookie, this.host.userAgent, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
        signal: ac.signal
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async checkAuth(): Promise<MuseProtocolOutcome<boolean>> {
    const cookie = (await this.host.getCookieHeader()).trim();
    if (!cookie) {
      return { kind: 'needs_auth', reason: '尚未登录 Meta Muse，请在网页视图登录' };
    }
    try {
      const resp = await this.postJson(`${MUSE_ORIGIN}/api/auth/check`, cookie, {}, 10_000);
      if (resp.status === 401) {
        return { kind: 'needs_auth', reason: 'Muse 登录态已过期' };
      }
      if (resp.status === 403) {
        const text = await resp.text().catch(() => '');
        if (looksLikeWafHtml(text)) {
          this.setChannelState('webview_fallback', '触发站点风控 (HTTP 403)');
          return { kind: 'fallback_webview', reason: 'Muse 触发站点风控 (HTTP 403)' };
        }
        return { kind: 'needs_auth', reason: 'Muse 登录态无效 (HTTP 403)' };
      }
      if (resp.ok) return { kind: 'ok', data: true };
      return { kind: 'fallback_webview', reason: `Muse 鉴权检查返回 HTTP ${resp.status}` };
    } catch (err) {
      return {
        kind: 'fallback_webview',
        reason: `Muse 鉴权检查网络异常: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  async fetchGatewayCreds(forceRefresh = false): Promise<MuseProtocolOutcome<{ creds: MuseGatewayCreds; cookie: string }>> {
    const cookie = (await this.host.getCookieHeader()).trim();
    if (!cookie) {
      return { kind: 'needs_auth', reason: '尚未登录 Meta Muse，请先在网页视图登录' };
    }
    const cookieHash = crypto.createHash('sha256').update(cookie).digest('hex');
    if (!forceRefresh && this.credsCache && this.credsCache.cookieHash === cookieHash && Date.now() < this.credsCache.expiresAt) {
      return { kind: 'ok', data: { creds: this.credsCache.creds, cookie } };
    }

    const deadline = Date.now() + 45_000;
    let leased: { vmId: string; vmName: string; gatewayUrl: string } | null = null;
    let lastErr = '';

    for (let round = 0; round < 10 && Date.now() < deadline; round += 1) {
      if (round % 3 === 0) {
        await this.postJson(`${MUSE_ORIGIN}/api/hatch/vm/wake`, cookie, { retry_count: round }, 4_000).catch(() => undefined);
      }
      for (const vmType of ['standard', 'hatch_vm']) {
        if (Date.now() >= deadline) break;
        try {
          const resp = await this.postJson(`${MUSE_ORIGIN}/api/hatch/lease-vm`, cookie, { vmType }, 12_000);
          if (resp.status === 401) {
            return { kind: 'needs_auth', reason: 'Muse 登录已过期' };
          }
          if (resp.status === 403) {
            const text = await resp.text().catch(() => '');
            if (looksLikeWafHtml(text)) {
              this.setChannelState('webview_fallback', 'lease-vm 触发站点风控 (403)');
              return { kind: 'fallback_webview', reason: 'Muse lease-vm 触发站点风控 (403)' };
            }
            return { kind: 'needs_auth', reason: 'Muse 登录已过期 (403)' };
          }
          if (!resp.ok) continue;
          const v = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
          const status = String(v.status || '');
          const gw = String(v.gatewayUrl || '');
          const vmName = String(v.vmName || '');
          const vmId = String(v.vmId || vmName || '');
          if (status === 'assigned' && gw && vmId) {
            leased = { vmId, vmName: vmName || vmId, gatewayUrl: gw };
            break;
          }
          const stLow = status.trim().toLowerCase();
          if (['error', 'failed', 'disconnected', 'suspended', 'banned', 'denied', 'disabled'].includes(stLow)) {
            this.setChannelState('webview_fallback', `VM 状态异常 (${status})`);
            return { kind: 'fallback_webview', reason: `Muse VM 状态异常 (${status})` };
          }
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      if (leased) break;
      await new Promise((r) => setTimeout(r, 1500));
    }

    if (!leased) {
      const reason = lastErr ? `Muse lease-vm 失败: ${lastErr}` : 'Muse 云端 VM 暂未分配，回退网页视图';
      this.setChannelState('webview_fallback', reason);
      return { kind: 'fallback_webview', reason };
    }

    let tokResp: Response;
    try {
      tokResp = await this.postJson(
        `${MUSE_ORIGIN}/api/hatch/token`,
        cookie,
        { vmAddress: leased.gatewayUrl, vmName: leased.vmName },
        20_000
      );
    } catch (err) {
      const reason = `Muse 获取 gateway token 失败: ${err instanceof Error ? err.message : String(err)}`;
      this.setChannelState('webview_fallback', reason);
      return { kind: 'fallback_webview', reason };
    }

    if (tokResp.status === 401) return { kind: 'needs_auth', reason: 'Muse 登录已过期' };
    if (tokResp.status === 403) {
      const text = await tokResp.text().catch(() => '');
      if (looksLikeWafHtml(text)) {
        this.setChannelState('webview_fallback', '获取 token 触发风控 (403)');
        return { kind: 'fallback_webview', reason: 'Muse 获取 token 触发站点风控 (403)' };
      }
      return { kind: 'needs_auth', reason: 'Muse 登录已过期' };
    }
    if (!tokResp.ok) {
      const reason = `Muse 获取 token 失败: HTTP ${tokResp.status}`;
      this.setChannelState('webview_fallback', reason);
      return { kind: 'fallback_webview', reason };
    }

    const tokJson = (await tokResp.json().catch(() => ({}))) as Record<string, unknown>;
    const authToken = String(tokJson.token || '').trim();
    if (!authToken) {
      const reason = 'Muse 响应缺少 gateway auth_token';
      this.setChannelState('webview_fallback', reason);
      return { kind: 'fallback_webview', reason };
    }

    let notaryToken = typeof tokJson.notary_token === 'string' && tokJson.notary_token ? tokJson.notary_token : undefined;
    if (!notaryToken) {
      try {
        const nr = await this.postJson(`${MUSE_ORIGIN}/api/hatch/noise-notary-token`, cookie, { vmName: leased.vmName }, 12_000);
        if (nr.ok) {
          const nv = (await nr.json().catch(() => ({}))) as Record<string, unknown>;
          const cand = String(nv.notaryToken || nv.notary_token || '').trim();
          if (cand) notaryToken = cand;
        }
      } catch {
        // optional
      }
    }

    if (notaryToken?.startsWith('delegation.')) {
      const reason = '机密 VM (CVM) 需网页端证明，自动回退网页视图';
      this.setChannelState('webview_fallback', reason);
      return { kind: 'fallback_webview', reason };
    }

    const creds: MuseGatewayCreds = {
      vmId: leased.vmId,
      vmName: leased.vmName,
      gatewayUrl: leased.gatewayUrl,
      authToken,
      notaryToken
    };
    this.credsCache = { cookieHash, creds, expiresAt: Date.now() + CREDS_CACHE_TTL_MS };
    return { kind: 'ok', data: { creds, cookie } };
  }

  private async openConnection(forceRefresh = false): Promise<MuseProtocolOutcome<MuseNoiseConnection>> {
    let lastReason = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const credsRes = await this.fetchGatewayCreds(forceRefresh || attempt > 0);
      if (credsRes.kind !== 'ok') return credsRes;
      const { creds } = credsRes.data;
      const baseWs = attempt === 0 ? resolveMuseNoiseWsUrl(creds.gatewayUrl) : DEFAULT_MUSE_NOISE_WS;
      const url = new URL(baseWs);
      url.searchParams.set('vm_id', creds.vmId);
      url.searchParams.set('auth_token', creds.authToken);
      if (creds.notaryToken) url.searchParams.set('notary_token', creds.notaryToken);
      url.searchParams.set('app_id', 'hatch-web');
      url.searchParams.set('request_id', crypto.randomUUID());

      const connRes = await MuseNoiseConnection.connect(url.toString(), 12_000);
      if (connRes.kind === 'ok') {
        this.setChannelState('protocol');
        return connRes;
      }
      lastReason = connRes.reason;
      if (lastReason.includes('CVM') || lastReason.includes('机密')) {
        this.setChannelState('webview_fallback', lastReason);
        return connRes;
      }
      this.invalidateCaches();
    }
    this.setChannelState('webview_fallback', lastReason || 'Noise 连接失败');
    return { kind: 'fallback_webview', reason: lastReason || 'Muse Noise 连接失败' };
  }

  async listSessions(): Promise<MuseProtocolOutcome<MuseSessionInfo[]>> {
    const connRes = await this.openConnection();
    if (connRes.kind !== 'ok') return connRes;
    const conn = connRes.data;
    try {
      const { status, data } = await conn.unaryJson(SERVICE_DAEMON, 'GET', '/api/session/list', undefined, 12_000);
      if (status < 200 || status >= 300) {
        return { kind: 'fallback_webview', reason: `GET /api/session/list HTTP ${status}` };
      }
      const root = (data.result && typeof data.result === 'object' ? data.result : data) as Record<string, unknown>;
      const rawRows =
        (Array.isArray(root.sessions) ? root.sessions : null) ||
        (root.data && typeof root.data === 'object' && Array.isArray((root.data as Record<string, unknown>).sessions)
          ? ((root.data as Record<string, unknown>).sessions as unknown[])
          : null) ||
        (Array.isArray(data.result) ? data.result : []);
      const sessions: MuseSessionInfo[] = [];
      for (const row of rawRows) {
        if (!row || typeof row !== 'object') continue;
        const r = row as Record<string, unknown>;
        if (r.deleted === true) continue;
        const sid = String(r.session_id || r.id || '').trim();
        if (!sid) continue;
        sessions.push({
          sessionId: sid,
          title: String(r.title || '').trim(),
          updatedAt: typeof r.updated_at === 'string' ? r.updated_at : undefined,
          archived: r.archived === true
        });
      }
      return { kind: 'ok', data: sessions };
    } catch (err) {
      return { kind: 'fallback_webview', reason: err instanceof Error ? err.message : String(err) };
    } finally {
      conn.close();
    }
  }

  async createSession(title: string): Promise<MuseProtocolOutcome<{ sessionId: string; url: string }>> {
    const connRes = await this.openConnection();
    if (connRes.kind !== 'ok') return connRes;
    const conn = connRes.data;
    try {
      const { status, data } = await conn.unaryJson(
        SERVICE_DAEMON,
        'POST',
        '/session/start',
        {
          method: '/api/session/start',
          params: { origin: 'fresh', lifecycle: 'persistent' }
        },
        15_000
      );
      if (status < 200 || status >= 300 || data.ok === false) {
        return { kind: 'fallback_webview', reason: `POST /session/start 失败 (HTTP ${status})` };
      }
      const sid = extractSessionIdFromValue(data);
      if (!sid) {
        return { kind: 'fallback_webview', reason: 'POST /session/start 未返回 session_id' };
      }
      const cleanTitle = (title || '').trim();
      if (cleanTitle) {
        await conn
          .unaryJson(SERVICE_DAEMON, 'POST', '/session/rename', { session_id: sid, title: cleanTitle }, 8_000)
          .catch(() => undefined);
      }
      return {
        kind: 'ok',
        data: {
          sessionId: sid,
          url: `${MUSE_ORIGIN}/thread/${encodeURIComponent(sid)}`
        }
      };
    } catch (err) {
      return { kind: 'fallback_webview', reason: err instanceof Error ? err.message : String(err) };
    } finally {
      conn.close();
    }
  }

  async readHistory(sessionId?: string, limit = 60): Promise<MuseProtocolOutcome<MuseThreadMessage[]>> {
    const connRes = await this.openConnection();
    if (connRes.kind !== 'ok') return connRes;
    const conn = connRes.data;
    try {
      const qs = new URLSearchParams({ limit: String(Math.max(1, limit)) });
      if (sessionId?.trim()) qs.set('session_id', sessionId.trim());
      const { status, data } = await conn.unaryJson(SERVICE_DAEMON, 'GET', `/chat/history?${qs.toString()}`, undefined, 15_000);
      if (status < 200 || status >= 300) {
        return { kind: 'fallback_webview', reason: `GET /chat/history HTTP ${status}` };
      }
      const messages = parseHistoryResponseToMessages(data, (rel) => this.resolveOrPlaceholderMedia(rel));
      return { kind: 'ok', data: messages };
    } catch (err) {
      return { kind: 'fallback_webview', reason: err instanceof Error ? err.message : String(err) };
    } finally {
      conn.close();
    }
  }

  async fetchPendingApprovals(): Promise<MuseProtocolOutcome<MusePendingApproval[]>> {
    const connRes = await this.openConnection();
    if (connRes.kind !== 'ok') return connRes;
    const conn = connRes.data;
    try {
      const { status, data } = await conn.unaryJson(SERVICE_SENTINEL, 'GET', '/approvals', undefined, 8_000);
      if (status < 200 || status >= 300) {
        return { kind: 'ok', data: [] };
      }
      return { kind: 'ok', data: parseApprovalsValue(data) };
    } catch (err) {
      return { kind: 'fallback_webview', reason: err instanceof Error ? err.message : String(err) };
    } finally {
      conn.close();
    }
  }

  async decideApproval(
    approvalId: string,
    rawDecision: string,
    expectedRevision?: number,
    allowAlwaysScope?: string
  ): Promise<MuseProtocolOutcome<{ ok: boolean; status: number }>> {
    const cleanAid = (approvalId || '').trim();
    if (!cleanAid || /[/?#\\]|\.\./.test(cleanAid)) {
      return { kind: 'fallback_webview', reason: '审批 ID 格式无效' };
    }
    const connRes = await this.openConnection();
    if (connRes.kind !== 'ok') return connRes;
    const conn = connRes.data;
    try {
      const norm = rawDecision.trim().toLowerCase();
      const wireDecision =
        norm === 'allow' || norm === 'approve' || norm === 'approve_once'
          ? 'allow_once'
          : norm === 'allow_always_scoped'
            ? 'allow_always'
            : norm;
      const payload: Record<string, unknown> = {
        approval_id: cleanAid,
        decision: wireDecision,
        notification_channel: 'ui'
      };
      if (wireDecision === 'allow_always' || wireDecision === 'deny_always') {
        const scope = (allowAlwaysScope || '').trim() || 'destination_domain';
        payload.always_scope = scope;
        if (wireDecision === 'allow_always') payload.allow_always_scope = scope;
      }
      if (typeof expectedRevision === 'number') {
        payload.expected_message_revision = expectedRevision;
      }
      const { status } = await conn.unaryJson(
        SERVICE_SENTINEL,
        'POST',
        `/approvals/${cleanAid}/decide`,
        payload,
        12_000
      );
      return { kind: 'ok', data: { ok: status >= 200 && status < 300, status } };
    } catch (err) {
      return { kind: 'fallback_webview', reason: err instanceof Error ? err.message : String(err) };
    } finally {
      conn.close();
    }
  }

  async sendAndStream(opts: {
    prompt: string;
    sessionId?: string;
    images?: string[];
    filePaths?: string[];
    autoApproveLowRisk?: boolean;
    onDelta?: (delta: { text: string; statusText?: string; done?: boolean }) => void;
    onApprovals?: (approvals: MusePendingApproval[]) => void;
  }): Promise<MuseProtocolOutcome<MuseProtocolStreamResult>> {
    const connRes = await this.openConnection();
    if (connRes.kind !== 'ok') return connRes;
    const conn = connRes.data;

    try {
      const cleanSid = opts.sessionId?.trim() || undefined;
      const subBody: Record<string, unknown> = { delta_stream: true };
      if (cleanSid) subBody.session_id = cleanSid;

      // 1. Subscribe on stream_id = 1
      conn.sendRequest(1, SERVICE_DAEMON, 'POST', '/chat/subscribe', Buffer.from(JSON.stringify(subBody), 'utf8'));
      const subAck = await conn.nextEvent(1500);
      if (subAck?.kind === 'reset') {
        return { kind: 'fallback_webview', reason: `Muse /chat/subscribe 被重置: ${subAck.reason}` };
      }

      // 2. Upload local files (256KB chunked /fs/write up to 200MB) and inline small images
      const items = await this.buildUploadItems(conn, opts.images || [], opts.filePaths || []);
      const effectivePrompt =
        !opts.prompt.trim() && items.length > 0 ? '请查看并处理我上传的附件。' : opts.prompt;
      if (effectivePrompt.trim() || items.length === 0) {
        items.push({ type: 'text', text: effectivePrompt });
      }

      // 3. Send POST /chat/stream
      const nodeId = crypto.randomUUID();
      const chatBody: Record<string, unknown> = {
        items,
        node_id: nodeId,
        capabilities: ['delta_stream']
      };
      if (cleanSid) chatBody.session_id = cleanSid;
      const streamSid = conn.allocStreamId();
      conn.sendRequest(streamSid, SERVICE_DAEMON, 'POST', '/chat/stream', Buffer.from(JSON.stringify(chatBody), 'utf8'));

      // 4. Consume streaming events with 40ms throttle, 2.5s settle window, and approval probing
      let accumulatedText = '';
      let lastPushedAt = 0;
      let lastPushedLen = 0;
      let statusText = '思考中…';
      let matchedExecId = '';
      let messageDone = false;
      let idleSeen = false;
      let settleDeadline = 0;
      let lastApprovalCheck = 0;
      let pendingApprovals: MusePendingApproval[] = [];
      const collectedActions: NonNullable<MuseThreadMessage['actions']> = [];
      const mediaRelPaths = new Set<string>();
      const lineBufByStream = new Map<number, string>();

      const pushProgress = (force = false, done = false) => {
        const now = Date.now();
        if (!force && now - lastPushedAt < 40 && accumulatedText.length - lastPushedLen < 8) return;
        lastPushedAt = now;
        lastPushedLen = accumulatedText.length;
        opts.onDelta?.({ text: accumulatedText, statusText, done });
      };

      const handleJsonLine = (rawLine: string) => {
        let trimmed = rawLine.trim();
        if (!trimmed) return;
        if (trimmed.startsWith('data:')) trimmed = trimmed.slice(5).trim();
        if (!trimmed || trimmed === '[DONE]' || !trimmed.startsWith('{')) return;
        let obj: Record<string, unknown>;
        try {
          obj = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }
        const evType = String(obj.type || obj.event || '').trim();
        const originNode = String(obj.origin_node_id || obj.node_id || obj.parent_node_id || '').trim();
        const execId = String(obj.execution_id || obj.turn_id || '').trim();
        if (originNode && originNode === nodeId && execId && !matchedExecId) {
          matchedExecId = execId;
        }
        if (matchedExecId && execId && execId !== matchedExecId) return;
        if (obj.is_subagent === true || obj.subagent === true) return;

        if (evType === 'delta.text_append' || evType === 'text_delta' || evType === 'delta') {
          const chunk = String(obj.text ?? obj.delta ?? obj.content ?? '');
          if (chunk) {
            accumulatedText += chunk;
            statusText = '正在回复…';
            pushProgress(false, false);
          }
        } else if (evType === 'delta.presentation' || evType === 'presentation') {
          const optsExtracted = extractWidgetOptions(obj);
          for (const a of optsExtracted) {
            if (!collectedActions.some((x) => x.label === a.label)) collectedActions.push(a);
          }
          for (const p of extractMediaPathsFromValue(obj)) mediaRelPaths.add(p);
        } else if (evType === 'delta.message_done' || evType === 'message_done' || evType === 'turn.completed') {
          const full = extractTextFromEventPayload(obj);
          if (full && full.length > accumulatedText.length) {
            accumulatedText = full;
          }
          for (const p of extractMediaPathsFromValue(obj)) mediaRelPaths.add(p);
          messageDone = true;
          settleDeadline = Math.max(settleDeadline, Date.now() + 2500);
          pushProgress(true, false);
        } else if (evType === 'agent.status' || evType === 'status') {
          const st = String(obj.status || obj.activity || obj.state || '').trim();
          if (st) {
            statusText = st;
            if (isIdleActivity(st)) {
              idleSeen = true;
              if (messageDone || accumulatedText.trim()) {
                settleDeadline = Math.max(settleDeadline, Date.now() + 2500);
              }
            }
            pushProgress(true, false);
          }
        }
      };

      const feedBytes = (sid: number, data: Buffer) => {
        if (!data.length) return;
        const prev = (lineBufByStream.get(sid) || '') + data.toString('utf8');
        const parts = prev.split('\n');
        const tail = parts.pop() || '';
        for (const line of parts) handleJsonLine(line);
        if (tail.trim().startsWith('{') && tail.trim().endsWith('}')) {
          handleJsonLine(tail);
          lineBufByStream.set(sid, '');
        } else {
          lineBufByStream.set(sid, tail);
        }
      };

      const hardDeadline = Date.now() + 180_000;
      while (Date.now() < hardDeadline) {
        if (settleDeadline > 0 && Date.now() >= settleDeadline) break;
        const waitMs = settleDeadline > 0 ? Math.min(400, Math.max(50, settleDeadline - Date.now())) : 1500;
        const ev = await conn.nextEvent(waitMs);
        if (ev) {
          if (ev.kind === 'response') {
            feedBytes(ev.streamId, ev.body);
          } else if (ev.kind === 'body_chunk') {
            feedBytes(ev.streamId, ev.data);
          } else if (ev.kind === 'reset' && ev.streamId === streamSid) {
            break;
          }
        } else if (!conn.isOpen()) {
          break;
        }

        // Periodically check Sentinel /approvals every 2.5s while running
        if (Date.now() - lastApprovalCheck >= 2500 && conn.isOpen()) {
          lastApprovalCheck = Date.now();
          try {
            const appRes = await conn.unaryJson(SERVICE_SENTINEL, 'GET', '/approvals', undefined, 3000, (other) => {
              if (other.kind === 'response') feedBytes(other.streamId, other.body);
              else if (other.kind === 'body_chunk') feedBytes(other.streamId, other.data);
            });
            if (appRes.status >= 200 && appRes.status < 300) {
              const found = parseApprovalsValue(appRes.data);
              if (found.length > 0) {
                const remaining: MusePendingApproval[] = [];
                for (const ap of found) {
                  if (opts.autoApproveLowRisk && ap.risk === 'low') {
                    await conn
                      .unaryJson(
                        SERVICE_SENTINEL,
                        'POST',
                        `/approvals/${ap.id}/decide`,
                        { approval_id: ap.id, decision: 'allow_once', notification_channel: 'ui' },
                        5000
                      )
                      .catch(() => undefined);
                  } else {
                    remaining.push(ap);
                  }
                }
                pendingApprovals = remaining;
                opts.onApprovals?.(remaining);
                if (remaining.length > 0 && !accumulatedText.trim()) {
                  // Approval is blocking completion; return promptly so user sees inline approval card.
                  break;
                }
              }
            }
          } catch {
            // ignore transient approval probe errors
          }
        }

        if (messageDone && idleSeen && settleDeadline === 0) {
          settleDeadline = Date.now() + 2500;
        }
      }

      // 5. Fallback recovery from /chat/history if stream produced no text
      if (!accumulatedText.trim() && pendingApprovals.length === 0 && conn.isOpen()) {
        try {
          const qs = new URLSearchParams({ limit: '10' });
          if (cleanSid) qs.set('session_id', cleanSid);
          const hist = await conn.unaryJson(SERVICE_DAEMON, 'GET', `/chat/history?${qs.toString()}`, undefined, 10_000);
          if (hist.status >= 200 && hist.status < 300) {
            const parsed = parseHistoryResponseToMessages(hist.data, (rel) => this.resolveOrPlaceholderMedia(rel));
            const lastMuse = [...parsed].reverse().find((m) => m.role === 'muse' && m.text.trim());
            if (lastMuse) accumulatedText = lastMuse.text;
          }
        } catch {
          // ignore
        }
      }

      // 6. Download any referenced sandbox media into local disk LRU cache
      const images: Array<{ src: string; alt?: string }> = [];
      const videos: Array<{ src: string }> = [];
      const audios: Array<{ src: string }> = [];
      for (const rel of mediaRelPaths) {
        if (!conn.isOpen()) break;
        const fetched = await this.fetchAndCacheSandboxMedia(conn, rel);
        if (!fetched) continue;
        if (fetched.mime.startsWith('image/')) images.push({ src: fetched.url, alt: path.basename(rel) });
        else if (fetched.mime.startsWith('video/')) videos.push({ src: fetched.url });
        else if (fetched.mime.startsWith('audio/')) audios.push({ src: fetched.url });
      }

      pushProgress(true, true);
      return {
        kind: 'ok',
        data: {
          text: accumulatedText,
          images,
          videos,
          audios,
          actions: collectedActions,
          pendingApprovals
        }
      };
    } catch (err) {
      return {
        kind: 'fallback_webview',
        reason: err instanceof Error ? err.message : String(err)
      };
    } finally {
      conn.close();
    }
  }

  private resolveOrPlaceholderMedia(relPath: string): string {
    const key = this.mediaCache.computeKey(relPath);
    if (this.mediaCache.get(key) && this.host.resolveLocalMediaUrl) {
      return this.host.resolveLocalMediaUrl(key);
    }
    return '';
  }

  private async fetchAndCacheSandboxMedia(
    conn: MuseNoiseConnection,
    rawRelPath: string
  ): Promise<{ url: string; mime: string } | null> {
    const cleanRel = rawRelPath.replace(/^\/+/, '').replace(/\\/g, '/').trim();
    if (!cleanRel || cleanRel.includes('..')) return null;
    const key = this.mediaCache.computeKey(cleanRel);
    const existing = this.mediaCache.get(key);
    if (existing && this.host.resolveLocalMediaUrl) {
      return { url: this.host.resolveLocalMediaUrl(key), mime: existing.mime };
    }

    const encoded = cleanRel
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const tryExtract = (buf: Buffer): { data: Buffer; mime: string } | null => {
      if (!buf.length) return null;
      if (buf[0] === 0x7b) {
        try {
          const obj = JSON.parse(buf.toString('utf8')) as Record<string, unknown>;
          const b64 = String(obj.data_base64 || obj.content_base64 || obj.content || obj.data || '').trim();
          if (b64) {
            const pure = b64.includes(',') && b64.startsWith('data:') ? b64.split(',')[1] : b64;
            const decoded = Buffer.from(pure, 'base64');
            if (decoded.length > 0) {
              return { data: decoded, mime: detectMimeFromMagic(decoded, cleanRel) };
            }
          }
        } catch {
          // treat as raw binary
        }
      }
      return { data: buf, mime: detectMimeFromMagic(buf, cleanRel) };
    };

    const attempts: Array<() => Promise<{ status: number; body: Buffer }>> = [
      () => conn.unaryRaw(SERVICE_DAEMON, 'GET', `/fs/raw/${encoded}`, Buffer.alloc(0), 25_000),
      () => conn.unaryRaw(SERVICE_DAEMON, 'POST', '/fs/read', Buffer.from(JSON.stringify({ path: `/${cleanRel}` }), 'utf8'), 25_000),
      () => conn.unaryRaw(SERVICE_DAEMON, 'GET', `/fs/thumbnail/${encoded}`, Buffer.alloc(0), 15_000)
    ];
    for (const run of attempts) {
      try {
        const res = await run();
        if (res.status >= 200 && res.status < 300) {
          const extracted = tryExtract(res.body);
          if (extracted) {
            const savedKey = this.mediaCache.put(cleanRel, extracted.data, extracted.mime, path.basename(cleanRel));
            const url = this.host.resolveLocalMediaUrl
              ? this.host.resolveLocalMediaUrl(savedKey)
              : `data:${extracted.mime};base64,${extracted.data.toString('base64')}`;
            return { url, mime: extracted.mime };
          }
        }
      } catch {
        // try next fallback
      }
    }
    return null;
  }

  private async buildUploadItems(
    conn: MuseNoiseConnection,
    dataUrlImages: string[],
    filePaths: string[]
  ): Promise<Array<Record<string, unknown>>> {
    const items: Array<Record<string, unknown>> = [];
    let inlineTotal = 0;

    // 1. Inline clipboard data-URL images
    for (let i = 0; i < dataUrlImages.length; i += 1) {
      const m = dataUrlImages[i].match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!m) continue;
      const mime = m[1];
      const b64 = m[2];
      const approxBytes = Math.floor((b64.length * 3) / 4);
      if (approxBytes <= MUSE_INLINE_SINGLE_IMAGE_MAX && inlineTotal + approxBytes <= MUSE_INLINE_TOTAL_IMAGE_MAX) {
        inlineTotal += approxBytes;
        items.push({ type: 'image', mime_type: mime, data_base64: b64, filename: `screenshot_${i + 1}.png` });
      } else {
        const buf = Buffer.from(b64, 'base64');
        const rel = await this.uploadBufferChunked(conn, buf, `screenshot_${i + 1}.png`, i);
        items.push({ type: 'file_ref', mime_type: mime, path: rel, filename: `screenshot_${i + 1}.png` });
      }
    }

    // 2. Local disk files (up to 200 MB streamed in 256 KB chunks)
    for (let i = 0; i < filePaths.length; i += 1) {
      const fp = path.resolve(filePaths[i]);
      if (!fs.existsSync(fp)) continue;
      const st = fs.statSync(fp);
      if (!st.isFile()) continue;
      if (st.size > MUSE_MAX_LOCAL_FILE_BYTES) {
        throw new Error(`文件「${path.basename(fp)}」超过 200 MB 上限`);
      }
      const name = path.basename(fp);
      const ext = path.extname(name).toLowerCase();
      const isImg = /\.(png|jpe?g|webp|gif)$/i.test(ext);
      if (isImg && st.size <= MUSE_INLINE_SINGLE_IMAGE_MAX && inlineTotal + st.size <= MUSE_INLINE_TOTAL_IMAGE_MAX) {
        const buf = fs.readFileSync(fp);
        inlineTotal += buf.length;
        items.push({
          type: 'image',
          mime_type: detectMimeFromMagic(buf, name),
          data_base64: buf.toString('base64'),
          filename: name
        });
      } else {
        const rel = await this.uploadLocalFileChunked(conn, fp, name, i);
        const head = Buffer.alloc(Math.min(64, st.size));
        const fd = fs.openSync(fp, 'r');
        try {
          fs.readSync(fd, head, 0, head.length, 0);
        } finally {
          fs.closeSync(fd);
        }
        items.push({
          type: 'file_ref',
          mime_type: detectMimeFromMagic(head, name),
          path: rel,
          filename: name
        });
      }
    }

    return items;
  }

  private async uploadBufferChunked(conn: MuseNoiseConnection, buf: Buffer, name: string, idx: number): Promise<string> {
    const relPath = buildSafeSandboxPath(name, idx);
    let targetPath = relPath;
    for (let offset = 0, part = 0; offset < buf.length || part === 0; offset += MUSE_FS_CHUNK_BYTES, part += 1) {
      const slice = buf.subarray(offset, Math.min(offset + MUSE_FS_CHUNK_BYTES, buf.length));
      const res = await conn.unaryJson(
        SERVICE_DAEMON,
        'POST',
        '/fs/write',
        {
          path: targetPath,
          data_base64: slice.toString('base64'),
          overwrite: part === 0,
          append: part > 0,
          create_parent: part === 0
        },
        20_000
      );
      if (res.status === 400 && part === 0 && !targetPath.startsWith('/')) {
        targetPath = `/${relPath}`;
        const retry = await conn.unaryJson(
          SERVICE_DAEMON,
          'POST',
          '/fs/write',
          {
            path: targetPath,
            data_base64: slice.toString('base64'),
            overwrite: true,
            append: false,
            create_parent: true
          },
          20_000
        );
        if (retry.status < 200 || retry.status >= 300) {
          throw new Error(`Muse /fs/write 上传「${name}」失败 (HTTP ${retry.status})`);
        }
      } else if (res.status < 200 || res.status >= 300) {
        if (part > 0 && buf.length <= MUSE_SINGLE_WRITE_FALLBACK_MAX) {
          const single = await conn.unaryJson(
            SERVICE_DAEMON,
            'POST',
            '/fs/write',
            {
              path: targetPath,
              data_base64: buf.toString('base64'),
              overwrite: true,
              append: false,
              create_parent: true
            },
            30_000
          );
          if (single.status >= 200 && single.status < 300) return relPath;
        }
        throw new Error(`Muse /fs/write 上传「${name}」失败 (HTTP ${res.status})`);
      }
      if (offset + MUSE_FS_CHUNK_BYTES >= buf.length) break;
    }
    return relPath;
  }

  private async uploadLocalFileChunked(conn: MuseNoiseConnection, filePath: string, name: string, idx: number): Promise<string> {
    const relPath = buildSafeSandboxPath(name, idx);
    let targetPath = relPath;
    const st = fs.statSync(filePath);
    const fd = fs.openSync(filePath, 'r');
    const chunkBuf = Buffer.alloc(MUSE_FS_CHUNK_BYTES);
    try {
      let offset = 0;
      let part = 0;
      while (offset < st.size || part === 0) {
        const bytesRead = st.size > 0 ? fs.readSync(fd, chunkBuf, 0, MUSE_FS_CHUNK_BYTES, offset) : 0;
        const slice = chunkBuf.subarray(0, bytesRead);
        const res = await conn.unaryJson(
          SERVICE_DAEMON,
          'POST',
          '/fs/write',
          {
            path: targetPath,
            data_base64: slice.toString('base64'),
            overwrite: part === 0,
            append: part > 0,
            create_parent: part === 0
          },
          25_000
        );
        if (res.status === 400 && part === 0 && !targetPath.startsWith('/')) {
          targetPath = `/${relPath}`;
          const retry = await conn.unaryJson(
            SERVICE_DAEMON,
            'POST',
            '/fs/write',
            {
              path: targetPath,
              data_base64: slice.toString('base64'),
              overwrite: true,
              append: false,
              create_parent: true
            },
            25_000
          );
          if (retry.status < 200 || retry.status >= 300) {
            throw new Error(`Muse /fs/write 上传「${name}」失败 (HTTP ${retry.status})`);
          }
        } else if (res.status < 200 || res.status >= 300) {
          throw new Error(`Muse /fs/write 上传「${name}」失败 (HTTP ${res.status})`);
        }
        offset += bytesRead;
        part += 1;
        if (bytesRead === 0) break;
      }
    } finally {
      fs.closeSync(fd);
    }
    return relPath;
  }
}

// ---------- Parsers for Muse Daemon & Sentinel JSON Payloads ----------

function buildSafeSandboxPath(filename: string, idx: number): string {
  const ext = path.extname(filename).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
  const stem = path
    .basename(filename, path.extname(filename))
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 36) || 'file';
  const tag = crypto.randomBytes(3).toString('hex');
  return `workspace/user/files/${stem}_${idx}_${tag}${ext}`;
}

function extractSessionIdFromValue(val: Record<string, unknown>): string | undefined {
  const candidates: unknown[] = [
    val,
    val.result,
    val.data,
    val.session,
    val.result && typeof val.result === 'object' ? (val.result as Record<string, unknown>).session : undefined,
    val.result && typeof val.result === 'object' ? (val.result as Record<string, unknown>).data : undefined
  ];
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    const obj = c as Record<string, unknown>;
    const sid = String(obj.session_id || obj.id || '').trim();
    if (sid) return sid;
  }
  return undefined;
}

function extractTextFromEventPayload(obj: Record<string, unknown>): string {
  if (typeof obj.text === 'string' && obj.text.trim()) return obj.text;
  if (typeof obj.content === 'string' && obj.content.trim()) return obj.content;
  const msg = obj.message && typeof obj.message === 'object' ? (obj.message as Record<string, unknown>) : null;
  if (msg) {
    if (typeof msg.text === 'string' && msg.text.trim()) return msg.text;
    if (typeof msg.content === 'string' && msg.content.trim()) return msg.content;
  }
  const transcript = Array.isArray(obj.transcript) ? obj.transcript : Array.isArray(obj.items) ? obj.items : [];
  const pieces: string[] = [];
  for (const it of transcript) {
    if (!it || typeof it !== 'object') continue;
    const rec = it as Record<string, unknown>;
    if (typeof rec.text === 'string' && rec.text.trim()) pieces.push(rec.text);
  }
  return pieces.join('\n').trim();
}

function extractMediaPathsFromValue(obj: Record<string, unknown>): string[] {
  const out: string[] = [];
  const visit = (node: unknown, depth: number) => {
    if (!node || depth > 5) return;
    if (typeof node === 'string') {
      const m = node.match(/\[(?:image|video|audio|file):\s*[^\]]*?\s+((?:\/?workspace\/|\/?user\/)[^\]\s]+)\]/gi);
      if (m) {
        for (const hit of m) {
          const pm = hit.match(/((?:\/?workspace\/|\/?user\/)[^\]\s]+)/i);
          if (pm?.[1]) out.push(pm[1]);
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>;
      if (typeof rec.path === 'string' && /\.(png|jpe?g|webp|gif|mp4|webm|mp3|wav|m4a|ogg)$/i.test(rec.path)) {
        out.push(rec.path);
      }
      if (typeof rec.file_path === 'string' && /\.(png|jpe?g|webp|gif|mp4|webm|mp3|wav|m4a|ogg)$/i.test(rec.file_path)) {
        out.push(rec.file_path);
      }
      for (const v of Object.values(rec)) visit(v, depth + 1);
    }
  };
  visit(obj, 0);
  return out;
}

function extractWidgetOptions(obj: Record<string, unknown>): NonNullable<MuseThreadMessage['actions']> {
  const out: NonNullable<MuseThreadMessage['actions']> = [];
  const rawOpts =
    (Array.isArray(obj.options) ? obj.options : null) ||
    (obj.widget && typeof obj.widget === 'object' && Array.isArray((obj.widget as Record<string, unknown>).options)
      ? ((obj.widget as Record<string, unknown>).options as unknown[])
      : null) ||
    [];
  for (let i = 0; i < rawOpts.length; i += 1) {
    const item = rawOpts[i];
    if (typeof item === 'string' && item.trim()) {
      out.push({ id: `proto-opt-${i}`, label: item.trim(), kind: 'option' });
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const label = String(rec.label || rec.title || rec.text || rec.value || '').trim();
      if (label) {
        out.push({ id: `proto-opt-${i}`, label, kind: 'option' });
      }
    }
  }
  return out;
}

export function parseApprovalsValue(val: Record<string, unknown>): MusePendingApproval[] {
  const root = (val.result && typeof val.result === 'object' ? val.result : val) as Record<string, unknown>;
  const rows =
    (Array.isArray(root.approvals) ? root.approvals : null) ||
    (Array.isArray(root.pending) ? root.pending : null) ||
    (Array.isArray(root.items) ? root.items : null) ||
    (Array.isArray(val.approvals) ? val.approvals : []);
  const out: MusePendingApproval[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const status = String(r.status || 'pending').toLowerCase();
    if (status && status !== 'pending' && status !== 'waiting') continue;
    const id = String(r.approval_id || r.id || '').trim();
    if (!id) continue;
    const toolName = String(r.tool_name || r.tool || r.action || '').trim() || undefined;
    const title = String(r.title || toolName || 'Muse 请求执行授权').trim();
    const summary = String(r.summary || r.description || r.reason || r.command || r.url || '').trim() || title;
    const riskRaw = String(r.risk || r.severity || '').toLowerCase();
    const risk: 'low' | 'medium' | 'high' =
      riskRaw === 'high' || riskRaw === 'critical' || /delete|rm\s|drop|format|reset/i.test(summary)
        ? 'high'
        : riskRaw === 'low'
          ? 'low'
          : 'medium';
    const expectedRevision = typeof r.message_revision === 'number' ? r.message_revision : undefined;
    const allowAlwaysScope = typeof r.allow_always_scope === 'string' ? r.allow_always_scope : undefined;
    out.push({
      id,
      title,
      summary: summary.slice(0, 400),
      toolName,
      risk,
      expectedRevision,
      allowAlwaysScope,
      options: [
        { decision: 'allow_once', label: '本次允许' },
        { decision: 'allow_always', label: '始终允许', scope: allowAlwaysScope || 'destination_domain' },
        { decision: 'deny', label: '拒绝' }
      ]
    });
  }
  return out;
}

export function parseHistoryResponseToMessages(
  data: Record<string, unknown>,
  resolveMedia: (relPath: string) => string
): MuseThreadMessage[] {
  const root = (data.result && typeof data.result === 'object' ? data.result : data) as Record<string, unknown>;
  const rows =
    (Array.isArray(root.messages) ? root.messages : null) ||
    (Array.isArray(root.history) ? root.history : null) ||
    (Array.isArray(root.items) ? root.items : null) ||
    (Array.isArray(data.messages) ? data.messages : []);

  const out: MuseThreadMessage[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const roleRaw = String(r.role || r.sender || r.author || '').toLowerCase();
    const role: 'user' | 'muse' = roleRaw === 'user' || roleRaw === 'human' ? 'user' : 'muse';
    let text = '';
    if (typeof r.text === 'string') text = r.text;
    else if (typeof r.content === 'string') text = r.content;
    else if (Array.isArray(r.items)) {
      text = r.items
        .map((it) => (it && typeof it === 'object' && typeof (it as Record<string, unknown>).text === 'string' ? String((it as Record<string, unknown>).text) : ''))
        .filter(Boolean)
        .join('\n');
    } else if (Array.isArray(r.content)) {
      text = r.content
        .map((it) => (it && typeof it === 'object' && typeof (it as Record<string, unknown>).text === 'string' ? String((it as Record<string, unknown>).text) : ''))
        .filter(Boolean)
        .join('\n');
    }
    const images: Array<{ src: string; alt?: string }> = [];
    for (const rel of extractMediaPathsFromValue(r)) {
      const resolved = resolveMedia(rel);
      if (resolved && /\.(png|jpe?g|webp|gif)$/i.test(rel)) {
        images.push({ src: resolved, alt: path.basename(rel) });
      }
    }
    const actions = extractWidgetOptions(r);
    if (!text.trim() && images.length === 0 && actions.length === 0) continue;
    const timeRaw = typeof r.created_at === 'string' ? r.created_at : typeof r.timestamp === 'string' ? r.timestamp : undefined;
    let time: string | undefined;
    if (timeRaw) {
      const d = new Date(timeRaw);
      if (!Number.isNaN(d.getTime())) {
        time = d.toTimeString().slice(0, 5);
      }
    }
    out.push({
      role,
      text: text.trim(),
      time,
      images: images.length > 0 ? images : undefined,
      actions: actions.length > 0 ? actions : undefined
    });
  }
  return out;
}
