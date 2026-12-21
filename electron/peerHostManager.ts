// Multi-Host Peer Manager (Kettu-style "全部电脑 / 本机 / 远程主机" interconnection)
// Reuses MuseDeck's existing LAN + Tailscale HTTPS Control API with Bearer token auth.
// Zero central relay server required; persists paired hosts atomically to peer-hosts.json.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

export interface PeerRemoteCliSummary {
  id: string;
  name: string;
  defaultModel?: string;
}

export interface PeerRemoteGroupSummary {
  id: string;
  name: string;
  projectId?: string;
  description?: string;
  memberCount: number;
  lastMessagePreview?: string;
  lastMessageAt?: string;
}

export interface PeerHostSummary {
  hostName: string;
  platform: string;
  version?: string;
  runningTasks: number;
  pendingDecisions: number;
  clis: PeerRemoteCliSummary[];
  groups: PeerRemoteGroupSummary[];
}

export interface StoredPeerHost {
  id: string;
  name: string;
  lanUrl?: string;
  publicUrl?: string;
  token: string;
  addedAt: string;
  lastSeenAt?: string;
}

export interface PeerHostPublicView {
  id: string;
  name: string;
  lanUrl?: string;
  publicUrl?: string;
  activeEndpoint?: string;
  online: boolean;
  latencyMs?: number;
  lastSeenAt?: string;
  lastError?: string;
  summary?: PeerHostSummary;
}

export interface PeerInvitePayload {
  v: 1;
  name: string;
  platform: string;
  lanUrl?: string;
  publicUrl?: string;
  token: string;
}

export interface PeerRemoteDispatchInput {
  hostId: string;
  agentId: string;
  prompt: string;
  projectId?: string;
  groupId?: string;
  model?: string;
  permissionLevel?: 'ask_review' | 'default' | 'auto' | 'turbo';
  fromHostName?: string;
}

export interface PeerRemoteDispatchResult {
  ok: boolean;
  taskId?: string;
  hostName?: string;
  agentId?: string;
  error?: string;
}

const PEER_INVITE_PREFIX = 'musedeck-peer://v1/';
const MAX_RESPONSE_BYTES = 512 * 1024;

function normalizeBaseUrl(raw?: string): string | undefined {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return undefined;
  }
}

export function encodePeerInvite(payload: PeerInvitePayload): string {
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${PEER_INVITE_PREFIX}${b64}`;
}

export function decodePeerInvite(raw: string): PeerInvitePayload | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    let jsonStr = trimmed;
    if (trimmed.startsWith(PEER_INVITE_PREFIX)) {
      jsonStr = Buffer.from(trimmed.slice(PEER_INVITE_PREFIX.length), 'base64url').toString('utf8');
    }
    const parsed = JSON.parse(jsonStr) as Partial<PeerInvitePayload>;
    if (!parsed || typeof parsed !== 'object') return null;
    const token = String(parsed.token || '').trim();
    const lanUrl = normalizeBaseUrl(parsed.lanUrl);
    const publicUrl = normalizeBaseUrl(parsed.publicUrl);
    if (!token || (!lanUrl && !publicUrl)) return null;
    return {
      v: 1,
      name: String(parsed.name || '远程电脑').trim().slice(0, 48) || '远程电脑',
      platform: String(parsed.platform || 'unknown'),
      lanUrl,
      publicUrl,
      token
    };
  } catch {
    return null;
  }
}

function httpJsonRequest(
  fullUrl: string,
  opts: {
    method: 'GET' | 'POST';
    token: string;
    body?: Record<string, unknown>;
    timeoutMs?: number;
  }
): Promise<{ status: number; data: Record<string, unknown> | null; latencyMs: number }> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(fullUrl);
    } catch {
      reject(new Error('Invalid peer URL'));
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const bodyBuf = opts.body ? Buffer.from(JSON.stringify(opts.body), 'utf8') : undefined;
    const started = Date.now();
    const req = (isHttps ? https : http).request(
      {
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: opts.method,
        headers: {
          Authorization: `Bearer ${opts.token}`,
          Accept: 'application/json',
          ...(bodyBuf
            ? {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Length': String(bodyBuf.byteLength)
              }
            : {})
        },
        timeout: opts.timeoutMs ?? 6000
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > MAX_RESPONSE_BYTES) {
            res.destroy(new Error('Response exceeds size limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data: Record<string, unknown> | null = null;
          try {
            data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
          } catch {
            data = null;
          }
          resolve({ status: res.statusCode || 0, data, latencyMs: Date.now() - started });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Peer request timed out'));
    });
    req.on('error', (err) => reject(err));
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

export class PeerHostManager {
  private readonly filePath: string;
  private hosts: StoredPeerHost[] = [];
  private runtime = new Map<
    string,
    {
      online: boolean;
      activeEndpoint?: string;
      latencyMs?: number;
      lastError?: string;
      summary?: PeerHostSummary;
    }
  >();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private onUpdated?: (peers: PeerHostPublicView[]) => void;

  constructor(userDataDir: string, onUpdated?: (peers: PeerHostPublicView[]) => void) {
    this.filePath = path.join(userDataDir, 'peer-hosts.json');
    this.onUpdated = onUpdated;
    this.load();
  }

  private load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as { hosts?: StoredPeerHost[] };
      if (Array.isArray(parsed.hosts)) {
        this.hosts = parsed.hosts.filter((h) => h && h.id && h.token && (h.lanUrl || h.publicUrl));
      }
    } catch {
      this.hosts = [];
    }
  }

  private save() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, hosts: this.hosts }, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  list(): PeerHostPublicView[] {
    return this.hosts.map((h) => {
      const rt = this.runtime.get(h.id);
      return {
        id: h.id,
        name: h.name,
        lanUrl: h.lanUrl,
        publicUrl: h.publicUrl,
        activeEndpoint: rt?.activeEndpoint,
        online: Boolean(rt?.online),
        latencyMs: rt?.latencyMs,
        lastSeenAt: h.lastSeenAt,
        lastError: rt?.lastError,
        summary: rt?.summary
      };
    });
  }

  createLocalInvite(input: {
    name?: string;
    lanUrl?: string;
    publicUrl?: string;
    token: string;
  }): { inviteCode: string; payload: PeerInvitePayload } {
    const payload: PeerInvitePayload = {
      v: 1,
      name: (input.name || os.hostname() || '本机').trim().slice(0, 48),
      platform: process.platform,
      lanUrl: normalizeBaseUrl(input.lanUrl),
      publicUrl: normalizeBaseUrl(input.publicUrl),
      token: input.token.trim()
    };
    return { inviteCode: encodePeerInvite(payload), payload };
  }

  async addHost(input: {
    inviteCode?: string;
    name?: string;
    lanUrl?: string;
    publicUrl?: string;
    token?: string;
  }): Promise<{ ok: boolean; host?: PeerHostPublicView; error?: string }> {
    let name = (input.name || '').trim();
    let lanUrl = normalizeBaseUrl(input.lanUrl);
    let publicUrl = normalizeBaseUrl(input.publicUrl);
    let token = (input.token || '').trim();

    if (input.inviteCode && input.inviteCode.trim()) {
      const decoded = decodePeerInvite(input.inviteCode);
      if (!decoded) {
        return { ok: false, error: '配对码格式无效，请重新从目标电脑复制' };
      }
      name = name || decoded.name;
      lanUrl = lanUrl || decoded.lanUrl;
      publicUrl = publicUrl || decoded.publicUrl;
      token = token || decoded.token;
    }

    if (!token) return { ok: false, error: '缺少访问 Token' };
    if (!lanUrl && !publicUrl) return { ok: false, error: '请至少提供一个有效的局域网或 Tailscale 公网地址' };

    const existingIdx = this.hosts.findIndex(
      (h) =>
        (publicUrl && h.publicUrl === publicUrl) ||
        (lanUrl && h.lanUrl === lanUrl)
    );

    const record: StoredPeerHost =
      existingIdx >= 0
        ? {
            ...this.hosts[existingIdx],
            name: name || this.hosts[existingIdx].name,
            lanUrl: lanUrl || this.hosts[existingIdx].lanUrl,
            publicUrl: publicUrl || this.hosts[existingIdx].publicUrl,
            token
          }
        : {
            id: `peer-${crypto.randomBytes(6).toString('hex')}`,
            name: name || '远程电脑',
            lanUrl,
            publicUrl,
            token,
            addedAt: new Date().toISOString()
          };

    const probe = await this.probeHostRecord(record);
    if (!probe.ok) {
      return { ok: false, error: probe.error || '无法连接到目标电脑，请确认对方已开启 MuseDeck 且网络互通' };
    }

    if (probe.summary?.hostName && (!name || name === '远程电脑')) {
      record.name = probe.summary.hostName;
    }
    record.lastSeenAt = new Date().toISOString();

    if (existingIdx >= 0) {
      this.hosts[existingIdx] = record;
    } else {
      this.hosts.push(record);
    }
    this.save();
    this.runtime.set(record.id, {
      online: true,
      activeEndpoint: probe.activeEndpoint,
      latencyMs: probe.latencyMs,
      summary: probe.summary
    });
    const list = this.list();
    this.onUpdated?.(list);
    return { ok: true, host: list.find((h) => h.id === record.id) };
  }

  removeHost(hostId: string): { ok: boolean } {
    const before = this.hosts.length;
    this.hosts = this.hosts.filter((h) => h.id !== hostId);
    this.runtime.delete(hostId);
    if (this.hosts.length !== before) {
      this.save();
      this.onUpdated?.(this.list());
    }
    return { ok: true };
  }

  private getCandidateEndpoints(host: StoredPeerHost): string[] {
    const cached = this.runtime.get(host.id)?.activeEndpoint;
    const list = [cached, host.lanUrl, host.publicUrl].filter((x): x is string => Boolean(x));
    return Array.from(new Set(list));
  }

  private async probeHostRecord(host: StoredPeerHost): Promise<{
    ok: boolean;
    activeEndpoint?: string;
    latencyMs?: number;
    summary?: PeerHostSummary;
    error?: string;
  }> {
    const endpoints = this.getCandidateEndpoints(host);
    let lastError = '连接超时';
    for (const base of endpoints) {
      try {
        const res = await httpJsonRequest(`${base}/api/v1/peer/summary`, {
          method: 'GET',
          token: host.token,
          timeoutMs: 4500
        });
        if (res.status === 401 || res.status === 403) {
          return { ok: false, error: '鉴权失败：Token 不匹配或已被目标电脑重置' };
        }
        if (res.status === 200 && res.data && res.data.ok) {
          return {
            ok: true,
            activeEndpoint: base,
            latencyMs: res.latencyMs,
            summary: res.data.summary as PeerHostSummary
          };
        }
        lastError = `HTTP ${res.status}`;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    return { ok: false, error: lastError };
  }

  async refreshAll(): Promise<PeerHostPublicView[]> {
    let dirty = false;
    await Promise.all(
      this.hosts.map(async (host) => {
        const res = await this.probeHostRecord(host);
        if (res.ok) {
          host.lastSeenAt = new Date().toISOString();
          dirty = true;
          this.runtime.set(host.id, {
            online: true,
            activeEndpoint: res.activeEndpoint,
            latencyMs: res.latencyMs,
            summary: res.summary
          });
        } else {
          const prev = this.runtime.get(host.id);
          this.runtime.set(host.id, {
            online: false,
            activeEndpoint: prev?.activeEndpoint,
            summary: prev?.summary,
            lastError: res.error
          });
        }
      })
    );
    if (dirty) {
      try {
        this.save();
      } catch {
        // ignore background persistence glitch
      }
    }
    const list = this.list();
    this.onUpdated?.(list);
    return list;
  }

  async dispatchRemote(input: PeerRemoteDispatchInput): Promise<PeerRemoteDispatchResult> {
    const host = this.hosts.find((h) => h.id === input.hostId);
    if (!host) return { ok: false, error: '未找到目标远程电脑' };
    const endpoints = this.getCandidateEndpoints(host);
    let lastError = '无法连接到目标电脑';
    for (const base of endpoints) {
      try {
        const res = await httpJsonRequest(`${base}/api/v1/peer/dispatch`, {
          method: 'POST',
          token: host.token,
          timeoutMs: 12000,
          body: {
            agentId: input.agentId,
            prompt: input.prompt,
            projectId: input.projectId,
            groupId: input.groupId,
            model: input.model,
            permissionLevel: input.permissionLevel,
            fromHostName: input.fromHostName || os.hostname()
          }
        });
        if (res.status === 401 || res.status === 403) {
          return { ok: false, error: '目标电脑鉴权失败（Token 已失效）' };
        }
        if (res.status >= 200 && res.status < 300 && res.data?.ok) {
          return {
            ok: true,
            taskId: typeof res.data.taskId === 'string' ? res.data.taskId : undefined,
            hostName: typeof res.data.hostName === 'string' ? res.data.hostName : host.name,
            agentId: typeof res.data.agentId === 'string' ? res.data.agentId : input.agentId
          };
        }
        lastError = (res.data?.error as string) || `HTTP ${res.status}`;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    return { ok: false, error: lastError };
  }

  startPolling(intervalMs = 25000) {
    if (this.pollTimer) return;
    if (this.hosts.length > 0) void this.refreshAll();
    this.pollTimer = setInterval(() => {
      if (this.hosts.length > 0) void this.refreshAll();
    }, intervalMs);
    this.pollTimer.unref?.();
  }

  stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
