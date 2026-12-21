// Electron main-process manager for the Workflow Template Marketplace, User Library,
// and Structured WorkflowDrafts (planOnly approval gate).
// Enforces strict SSRF protection, streaming UTF-8 byte limits, full-lifecycle timeouts,
// and atomic disk persistence.

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import dns from 'node:dns';
import https from 'node:https';
import crypto from 'node:crypto';
import {
  getBuiltinWorkflowTemplates,
  MAX_WORKFLOW_YAML_BYTES,
  parseAndValidateWorkflowYaml,
  type WorkflowDraft,
  type WorkflowMarketItem,
  type WorkflowValidationIssue
} from './workflowYaml';

interface StoredLibraryEntry {
  id: string;
  source: 'library' | 'imported';
  sourceUrl?: string;
  builtinId?: string;
  category: string;
  tags: string[];
  yaml: string;
  installedAt: string;
  updatedAt: string;
}

interface LibraryFileSchema {
  version: 1;
  entries: StoredLibraryEntry[];
  drafts?: WorkflowDraft[];
}

export interface WorkflowMarketListResult {
  builtin: WorkflowMarketItem[];
  library: WorkflowMarketItem[];
  drafts: WorkflowDraft[];
}

export interface WorkflowMarketSaveResult {
  ok: boolean;
  item?: WorkflowMarketItem;
  issues: WorkflowValidationIssue[];
  error?: string;
}

export interface WorkflowDraftResult {
  ok: boolean;
  draft?: WorkflowDraft;
  issues: WorkflowValidationIssue[];
  error?: string;
}

const MAX_REDIRECT_HOPS = 3;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_URL_LENGTH = 2048;

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().toLowerCase();
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice('::ffff:'.length);
    if (net.isIPv4(tail)) return isPrivateOrReservedIp(tail);
    // Handle URL-normalized hex form like ::ffff:7f00:1 or ::ffff:c0a8:0101
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIp(v4);
    }
    return true;
  }
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA fc00::/7
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // fe80::/10
    if (ip.startsWith('ff')) return true; // multicast
    return false;
  }
  return true;
}

export async function validateSafePublicHttpsUrl(
  rawUrl: string,
  lookupFn: (host: string) => Promise<Array<{ address: string; family?: number }>> = (h) =>
    dns.promises.lookup(h, { all: true }),
  timeoutMs = 5000
): Promise<{ ok: true; url: string; resolvedAddress?: string; resolvedFamily?: number } | { ok: false; error: string }> {
  if (typeof rawUrl !== 'string') return { ok: false, error: 'URL 参数无效' };
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, error: '请输入有效的 HTTPS YAML 链接（长度不超过 2048 字符）' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL 格式无效' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: '安全限制：远端导入仅允许 HTTPS 链接，禁止明文 HTTP 或本地协议' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '安全限制：链接中不允许包含内嵌凭据' };
  }

  // Convert standard GitHub blob URLs to raw.githubusercontent.com
  if (parsed.hostname === 'github.com') {
    const m = /^\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(parsed.pathname);
    if (m) {
      parsed = new URL(`https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`);
    }
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { ok: false, error: '安全限制：禁止访问本机或内网域名' };
  }

  const unbracketed = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (net.isIP(unbracketed)) {
    if (isPrivateOrReservedIp(unbracketed)) {
      return { ok: false, error: '安全限制：禁止访问私有或回环 IP 地址' };
    }
    return {
      ok: true,
      url: parsed.toString(),
      resolvedAddress: unbracketed,
      resolvedFamily: net.isIPv6(unbracketed) ? 6 : 4
    };
  }

  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const records = await Promise.race([
      lookupFn(unbracketed),
      new Promise<never>((_, reject) => {
        dnsTimer = setTimeout(() => reject(new Error('DNS_TIMEOUT')), timeoutMs);
      })
    ]);
    if (!records || records.length === 0) {
      return { ok: false, error: '域名解析失败' };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return { ok: false, error: `安全限制：目标域名解析到内网或保留地址 (${rec.address})` };
      }
    }
    const first = records[0];
    return {
      ok: true,
      url: parsed.toString(),
      resolvedAddress: first.address,
      resolvedFamily: first.family || (net.isIPv6(first.address) ? 6 : 4)
    };
  } catch (err) {
    if (err instanceof Error && err.message === 'DNS_TIMEOUT') {
      return { ok: false, error: '域名 DNS 解析超时' };
    }
    return { ok: false, error: '域名 DNS 解析失败' };
  } finally {
    if (dnsTimer) clearTimeout(dnsTimer);
  }
}

function pinnedHttpsGet(
  urlStr: string,
  pinnedAddress: string,
  pinnedFamily: number,
  signal: AbortSignal
): Promise<{ status: number; location?: string; contentLength: number; bodyText?: string; error?: string }> {
  return new Promise((resolve) => {
    const parsed = new URL(urlStr);
    const req = https.request(
      {
        protocol: 'https:',
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        servername: net.isIP(parsed.hostname) ? undefined : parsed.hostname,
        headers: {
          Host: parsed.host,
          Accept: 'text/plain, application/x-yaml, text/yaml, */*'
        },
        lookup: (_host, _opts, cb) => {
          cb(null, pinnedAddress, pinnedFamily);
        }
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = typeof res.headers.location === 'string' ? res.headers.location : undefined;
        const contentLength = Number(res.headers['content-length'] || '0');
        if (status >= 300 && status < 400) {
          res.resume();
          resolve({ status, location, contentLength });
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          resolve({ status, contentLength });
          return;
        }
        if (Number.isFinite(contentLength) && contentLength > MAX_WORKFLOW_YAML_BYTES) {
          res.destroy();
          resolve({ status, contentLength, error: '远端 YAML 超过 256 KB 上限' });
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > MAX_WORKFLOW_YAML_BYTES) {
            res.destroy();
            resolve({ status, contentLength, error: '远端 YAML 超过 256 KB 上限，已中止读取' });
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({ status, contentLength, bodyText: Buffer.concat(chunks).toString('utf-8') });
        });
        res.on('error', (err) => {
          resolve({ status, contentLength, error: `读取远端内容失败：${err.message}` });
        });
      }
    );
    const onAbort = () => {
      req.destroy(new Error('ABORTED'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      resolve({
        status: 0,
        contentLength: 0,
        error: err.message === 'ABORTED' ? '远端拉取超时（15 秒）' : `网络拉取异常：${err.message}`
      });
    });
    req.on('close', () => signal.removeEventListener('abort', onAbort));
    req.end();
  });
}

export class WorkflowMarketManager {
  private readonly filePath: string;
  private entries: StoredLibraryEntry[] = [];
  private drafts: WorkflowDraft[] = [];

  constructor(
    dataDir: string,
    private readonly customFetchImpl?: typeof fetch,
    private readonly lookupImpl?: (host: string) => Promise<Array<{ address: string; family?: number }>>
  ) {
    this.filePath = path.join(dataDir, 'workflow-market-library.json');
    this.load();
  }

  private load() {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.entries = [];
        this.drafts = [];
        return;
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<LibraryFileSchema>;
      if (Array.isArray(raw.entries)) {
        this.entries = raw.entries.filter(
          (e): e is StoredLibraryEntry =>
            Boolean(e && typeof e.id === 'string' && typeof e.yaml === 'string')
        );
      }
      if (Array.isArray(raw.drafts)) {
        this.drafts = raw.drafts.filter(
          (d): d is WorkflowDraft =>
            Boolean(d && typeof d.id === 'string' && typeof d.yaml === 'string' && d.spec)
        );
      }
    } catch {
      // Preserve corrupted file as backup instead of silently wiping it on next save
      try {
        if (fs.existsSync(this.filePath)) {
          fs.copyFileSync(this.filePath, `${this.filePath}.corrupt.${Date.now()}`);
        }
      } catch {
        // ignore backup error
      }
      this.entries = [];
      this.drafts = [];
    }
  }

  private persistAtomic(nextEntries: StoredLibraryEntry[], nextDrafts: WorkflowDraft[]): { ok: true } | { ok: false; error: string } {
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const payload: LibraryFileSchema = { version: 1, entries: nextEntries, drafts: nextDrafts };
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
      this.entries = nextEntries;
      this.drafts = nextDrafts;
      return { ok: true };
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore tmp cleanup
      }
      return {
        ok: false,
        error: `模板库写入磁盘失败：${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  private hydrateEntry(entry: StoredLibraryEntry): WorkflowMarketItem | null {
    const parsed = parseAndValidateWorkflowYaml(entry.yaml);
    if (!parsed.ok || !parsed.spec) return null;
    return {
      id: entry.id,
      source: entry.source,
      sourceUrl: entry.sourceUrl,
      name: parsed.spec.name,
      shortName: parsed.spec.short_name,
      description: parsed.spec.description,
      when: parsed.spec.when,
      category: entry.category || parsed.spec.category || '自定义',
      tags: entry.tags || [],
      yaml: entry.yaml,
      spec: parsed.spec,
      installed: true,
      installedAt: entry.installedAt,
      updatedAt: entry.updatedAt
    };
  }

  list(): WorkflowMarketListResult {
    const installedBuiltinIds = new Set(
      this.entries.map((e) => e.builtinId).filter((v): v is string => Boolean(v))
    );
    const builtin = getBuiltinWorkflowTemplates().map((item) => ({
      ...item,
      installed: installedBuiltinIds.has(item.id)
    }));
    const library = this.entries
      .map((entry) => this.hydrateEntry(entry))
      .filter((item): item is WorkflowMarketItem => Boolean(item));
    return { builtin, library, drafts: [...this.drafts] };
  }

  installBuiltin(builtinId: string): WorkflowMarketSaveResult {
    const target = getBuiltinWorkflowTemplates().find((item) => item.id === builtinId);
    if (!target) {
      return { ok: false, issues: [], error: `未找到内置工作流模板：${builtinId}` };
    }
    const now = new Date().toISOString();
    const nextEntries = this.entries.map((e) => ({ ...e }));
    const existing = nextEntries.find((e) => e.builtinId === builtinId);
    let targetEntry: StoredLibraryEntry;
    if (existing) {
      existing.yaml = target.yaml;
      existing.category = target.category;
      existing.tags = target.tags;
      existing.updatedAt = now;
      targetEntry = existing;
    } else {
      targetEntry = {
        id: `wf-${crypto.randomBytes(6).toString('hex')}`,
        source: 'library',
        builtinId,
        category: target.category,
        tags: target.tags,
        yaml: target.yaml,
        installedAt: now,
        updatedAt: now
      };
      nextEntries.unshift(targetEntry);
    }
    const saved = this.persistAtomic(nextEntries, this.drafts);
    if (!saved.ok) return { ok: false, issues: [], error: saved.error };
    const hydrated = this.hydrateEntry(targetEntry);
    return { ok: Boolean(hydrated), item: hydrated || undefined, issues: [] };
  }

  saveYaml(input: {
    id?: string;
    yaml: string;
    category?: string;
    tags?: string[];
    source?: 'library' | 'imported';
    sourceUrl?: string;
  }): WorkflowMarketSaveResult {
    const parsed = parseAndValidateWorkflowYaml(input.yaml);
    if (!parsed.ok || !parsed.spec) {
      return {
        ok: false,
        issues: parsed.issues,
        error: parsed.issues.find((i) => i.severity === 'error')?.message || '工作流 YAML 校验失败'
      };
    }
    const now = new Date().toISOString();
    const nextEntries = this.entries.map((e) => ({ ...e }));
    const existing = input.id ? nextEntries.find((e) => e.id === input.id) : undefined;
    let targetEntry: StoredLibraryEntry;
    if (existing) {
      existing.yaml = input.yaml;
      if (input.category) existing.category = input.category;
      if (input.tags) existing.tags = input.tags;
      if (input.sourceUrl !== undefined) existing.sourceUrl = input.sourceUrl;
      existing.updatedAt = now;
      targetEntry = existing;
    } else {
      targetEntry = {
        id: `wf-${crypto.randomBytes(6).toString('hex')}`,
        source: input.source || 'library',
        sourceUrl: input.sourceUrl,
        category: input.category || parsed.spec.category || '自定义',
        tags: input.tags || ['自定义'],
        yaml: input.yaml,
        installedAt: now,
        updatedAt: now
      };
      nextEntries.unshift(targetEntry);
    }
    const saved = this.persistAtomic(nextEntries, this.drafts);
    if (!saved.ok) return { ok: false, issues: parsed.issues, error: saved.error };
    const hydrated = this.hydrateEntry(targetEntry);
    return { ok: Boolean(hydrated), item: hydrated || undefined, issues: parsed.issues };
  }

  delete(id: string): { ok: boolean; error?: string } {
    const nextEntries = this.entries.filter((e) => e.id !== id);
    if (nextEntries.length === this.entries.length) return { ok: false, error: '未找到该模板' };
    const saved = this.persistAtomic(nextEntries, this.drafts);
    return saved.ok ? { ok: true } : { ok: false, error: saved.error };
  }

  /** Create a structured WorkflowDraft strictly in awaiting_approval state (planOnly — never auto-dispatches). */
  createDraft(input: {
    goal: string;
    yaml: string;
    templateId?: string;
    projectGroupId?: string;
    requestedPermission?: string;
  }): WorkflowDraftResult {
    const parsed = parseAndValidateWorkflowYaml(input.yaml);
    if (!parsed.ok || !parsed.spec) {
      return {
        ok: false,
        issues: parsed.issues,
        error: parsed.issues.find((i) => i.severity === 'error')?.message || '工作流草案校验失败'
      };
    }
    const now = new Date().toISOString();
    const draft: WorkflowDraft = {
      id: `wfd-${crypto.randomBytes(6).toString('hex')}`,
      templateId: input.templateId,
      revision: 1,
      goal: (input.goal || '').trim().slice(0, 8000),
      projectGroupId: input.projectGroupId,
      requestedPermission: input.requestedPermission || 'default',
      spec: parsed.spec,
      yaml: input.yaml,
      status: 'awaiting_approval',
      createdAt: now,
      updatedAt: now
    };
    const nextDrafts = [draft, ...this.drafts].slice(0, 40);
    const saved = this.persistAtomic(this.entries, nextDrafts);
    if (!saved.ok) return { ok: false, issues: parsed.issues, error: saved.error };
    return { ok: true, draft, issues: parsed.issues };
  }

  deleteDraft(draftId: string): { ok: boolean; error?: string } {
    const nextDrafts = this.drafts.filter((d) => d.id !== draftId);
    if (nextDrafts.length === this.drafts.length) return { ok: false };
    const saved = this.persistAtomic(this.entries, nextDrafts);
    return saved.ok ? { ok: true } : { ok: false, error: saved.error };
  }

  async importFromUrl(
    rawUrl: string,
    saveToLibrary = true
  ): Promise<WorkflowMarketSaveResult & { yaml?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      let currentUrl = rawUrl;
      let yaml = '';

      for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
        const checked = await validateSafePublicHttpsUrl(currentUrl, this.lookupImpl, 5000);
        if (!checked.ok) {
          return { ok: false, issues: [], error: checked.error };
        }
        currentUrl = checked.url;

        if (!this.customFetchImpl && checked.resolvedAddress) {
          const r = await pinnedHttpsGet(
            currentUrl,
            checked.resolvedAddress,
            checked.resolvedFamily || 4,
            controller.signal
          );
          if (r.error) return { ok: false, issues: [], error: r.error };
          if (r.status >= 300 && r.status < 400) {
            if (!r.location || hop === MAX_REDIRECT_HOPS) {
              return { ok: false, issues: [], error: '远端重定向次数过多或缺少跳转地址' };
            }
            currentUrl = new URL(r.location, currentUrl).toString();
            continue;
          }
          if (r.status < 200 || r.status >= 300) {
            return { ok: false, issues: [], error: `拉取失败（HTTP ${r.status}）` };
          }
          yaml = r.bodyText || '';
          break;
        }

        const res = await this.customFetchImpl!(currentUrl, {
          signal: controller.signal,
          redirect: 'manual',
          headers: { Accept: 'text/plain, application/x-yaml, text/yaml, */*' }
        });

        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          try {
            await res.body?.cancel();
          } catch {
            // ignore
          }
          if (!loc || hop === MAX_REDIRECT_HOPS) {
            return { ok: false, issues: [], error: '远端重定向次数过多或缺少跳转地址' };
          }
          currentUrl = new URL(loc, currentUrl).toString();
          continue;
        }

        if (!res.ok) {
          try {
            await res.body?.cancel();
          } catch {
            // ignore
          }
          return { ok: false, issues: [], error: `拉取失败（HTTP ${res.status}）` };
        }

        const contentLen = Number(res.headers.get('content-length') || '0');
        if (Number.isFinite(contentLen) && contentLen > MAX_WORKFLOW_YAML_BYTES) {
          try {
            await res.body?.cancel();
          } catch {
            // ignore
          }
          return { ok: false, issues: [], error: '远端 YAML 超过 256 KB 上限' };
        }

        if (!res.body || typeof res.body.getReader !== 'function') {
          return { ok: false, issues: [], error: '远端响应不支持安全流式读取' };
        }
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalBytes += value.byteLength;
            if (totalBytes > MAX_WORKFLOW_YAML_BYTES) {
              try {
                await reader.cancel();
              } catch {
                // ignore
              }
              return { ok: false, issues: [], error: '远端 YAML 超过 256 KB 上限，已中止读取' };
            }
            chunks.push(value);
          }
        }
        const merged = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        yaml = new TextDecoder('utf-8').decode(merged);
        break;
      }

      const parsed = parseAndValidateWorkflowYaml(yaml);
      if (!parsed.ok || !parsed.spec) {
        return {
          ok: false,
          yaml,
          issues: parsed.issues,
          error: parsed.issues.find((i) => i.severity === 'error')?.message || 'YAML 校验未通过'
        };
      }
      if (!saveToLibrary) {
        return {
          ok: true,
          yaml,
          issues: parsed.issues,
          item: {
            id: 'preview',
            source: 'imported',
            sourceUrl: currentUrl,
            name: parsed.spec.name,
            shortName: parsed.spec.short_name,
            description: parsed.spec.description,
            when: parsed.spec.when,
            category: parsed.spec.category || '外部导入',
            tags: ['GitHub/URL'],
            yaml,
            spec: parsed.spec
          }
        };
      }
      const saved = this.saveYaml({
        yaml,
        category: parsed.spec.category || '外部导入',
        tags: ['GitHub/URL'],
        source: 'imported',
        sourceUrl: currentUrl
      });
      return { ...saved, yaml };
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? '远端拉取超时（15 秒）'
          : `网络拉取异常：${err instanceof Error ? err.message : String(err)}`;
      return { ok: false, issues: [], error: msg };
    } finally {
      clearTimeout(timer);
    }
  }
}
