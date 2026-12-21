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
  resolveStepPermissionCeiling,
  WORKFLOW_PERMISSION_CAPS,
  WORKFLOW_PERMISSION_RANK,
  type WorkflowDraft,
  type WorkflowMarketItem,
  type WorkflowRun,
  type WorkflowStepBinding,
  type WorkflowStepPermissionCap,
  type WorkflowStepRun,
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
  runs?: WorkflowRun[];
}

export interface WorkflowMarketListResult {
  builtin: WorkflowMarketItem[];
  library: WorkflowMarketItem[];
  drafts: WorkflowDraft[];
  runs: WorkflowRun[];
}

export interface WorkflowRunResult {
  ok: boolean;
  run?: WorkflowRun;
  cancelledTaskIds?: string[];
  error?: string;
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
  if (signal.aborted) {
    return Promise.resolve({ status: 0, contentLength: 0, error: '远端拉取超时（15 秒）' });
  }
  return new Promise((resolve) => {
    const parsed = new URL(urlStr);
    const req = https.request(
      {
        protocol: 'https:',
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        family: pinnedFamily,
        servername: net.isIP(parsed.hostname) ? undefined : parsed.hostname,
        headers: {
          Host: parsed.host,
          Accept: 'text/plain, application/x-yaml, text/yaml, */*'
        },
        lookup: (_host, opts, cb) => {
          const allRequested = typeof opts === 'object' && opts !== null && Boolean(opts.all);
          if (allRequested) {
            (cb as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(null, [
              { address: pinnedAddress, family: pinnedFamily }
            ]);
          } else {
            (cb as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(
              null,
              pinnedAddress,
              pinnedFamily
            );
          }
        }
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = typeof res.headers.location === 'string' ? res.headers.location : undefined;
        const contentLength = Number(res.headers['content-length'] || '0');
        if (status >= 300 && status < 400) {
          res.destroy();
          resolve({ status, location, contentLength });
          return;
        }
        if (status < 200 || status >= 300) {
          res.destroy();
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
  private runs: WorkflowRun[] = [];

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
        this.drafts = raw.drafts
          .filter(
            (d): d is WorkflowDraft =>
              Boolean(d && typeof d.id === 'string' && typeof d.yaml === 'string' && d.spec)
          )
          .map((d) => ({ ...d, stepBindings: d.stepBindings || {} }));
      }
      if (Array.isArray(raw.runs)) {
        this.runs = raw.runs.filter(
          (r): r is WorkflowRun =>
            Boolean(r && typeof r.id === 'string' && typeof r.projectGroupId === 'string' && r.spec)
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
      this.runs = [];
    }
  }

  private persistAtomic(
    nextEntries: StoredLibraryEntry[],
    nextDrafts: WorkflowDraft[],
    nextRuns: WorkflowRun[] = this.runs
  ): { ok: true } | { ok: false; error: string } {
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const payload: LibraryFileSchema = {
        version: 1,
        entries: nextEntries,
        drafts: nextDrafts,
        runs: nextRuns
      };
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
      this.entries = nextEntries;
      this.drafts = nextDrafts;
      this.runs = nextRuns;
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
    return { builtin, library, drafts: [...this.drafts], runs: [...this.runs] };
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
    planSource?: 'template' | 'ai_matched' | 'ai_generated';
    projectGroupId?: string;
    requestedPermission?: string;
    stepBindings?: Record<string, WorkflowStepBinding>;
  }): WorkflowDraftResult {
    const parsed = parseAndValidateWorkflowYaml(input.yaml);
    if (!parsed.ok || !parsed.spec) {
      return {
        ok: false,
        issues: parsed.issues,
        error: parsed.issues.find((i) => i.severity === 'error')?.message || '工作流草案校验失败'
      };
    }
    const sanitizedBindings: Record<string, WorkflowStepBinding> = {};
    if (input.stepBindings && typeof input.stepBindings === 'object') {
      for (const step of parsed.spec.steps) {
        const b = input.stepBindings[step.id];
        if (!b) continue;
        if (b.permission && !WORKFLOW_PERMISSION_CAPS.includes(b.permission)) {
          return {
            ok: false,
            issues: [],
            error: `步骤 ${step.id} 的权限上限无效（仅允许 read-only / ask / accept-edits / auto）`
          };
        }
        sanitizedBindings[step.id] = {
          memberId: typeof b.memberId === 'string' ? b.memberId : undefined,
          memberName: typeof b.memberName === 'string' ? b.memberName : undefined,
          cliId: typeof b.cliId === 'string' ? b.cliId : undefined,
          model: typeof b.model === 'string' ? b.model : undefined,
          permission: b.permission,
          promptOverride: typeof b.promptOverride === 'string' ? b.promptOverride.slice(0, 8000) : undefined
        };
      }
    }
    const now = new Date().toISOString();
    const draft: WorkflowDraft = {
      id: `wfd-${crypto.randomBytes(6).toString('hex')}`,
      templateId: input.templateId,
      planSource: input.planSource || (input.templateId ? 'template' : 'ai_matched'),
      revision: 1,
      goal: (input.goal || '').trim().slice(0, 8000),
      projectGroupId: input.projectGroupId,
      requestedPermission: input.requestedPermission || 'default',
      spec: parsed.spec,
      yaml: input.yaml,
      stepBindings: sanitizedBindings,
      status: 'awaiting_approval',
      createdAt: now,
      updatedAt: now
    };
    const nextDrafts = [draft, ...this.drafts].slice(0, 40);
    const saved = this.persistAtomic(this.entries, nextDrafts, this.runs);
    if (!saved.ok) return { ok: false, issues: parsed.issues, error: saved.error };
    return { ok: true, draft, issues: parsed.issues };
  }

  /** Update per-step member binding, permission cap (narrow-only), or prompt override before approval. */
  updateDraft(
    draftId: string,
    patch: {
      goal?: string;
      projectGroupId?: string;
      stepBindings?: Record<string, WorkflowStepBinding>;
    }
  ): WorkflowDraftResult {
    const idx = this.drafts.findIndex((d) => d.id === draftId);
    if (idx < 0) return { ok: false, issues: [], error: '未找到待审批草案' };
    const current = this.drafts[idx];
    if (current.status !== 'awaiting_approval' && current.status !== 'draft') {
      return { ok: false, issues: [], error: '该草案已进入终态，无法修改' };
    }
    const nextBindings: Record<string, WorkflowStepBinding> = { ...current.stepBindings };
    if (patch.stepBindings) {
      const validIds = new Set(current.spec.steps.map((s) => s.id));
      for (const [stepId, b] of Object.entries(patch.stepBindings)) {
        const stepDef = current.spec.steps.find((s) => s.id === stepId);
        if (!stepDef) continue;
        if (b.permission !== undefined) {
          if (!WORKFLOW_PERMISSION_CAPS.includes(b.permission)) {
            return {
              ok: false,
              issues: [],
              error: `步骤 ${stepId} 不允许设置 full-access 或非法权限上限`
            };
          }
          const ceiling = resolveStepPermissionCeiling(stepDef, current.requestedPermission);
          if (WORKFLOW_PERMISSION_RANK[b.permission] > WORKFLOW_PERMISSION_RANK[ceiling]) {
            return {
              ok: false,
              issues: [],
              error: `权限只降不升：步骤「${stepDef.name}」的权限上限为 ${ceiling}，不能提升为 ${b.permission}`
            };
          }
        }
        nextBindings[stepId] = {
          ...(nextBindings[stepId] || {}),
          ...b,
          permission: b.permission as WorkflowStepPermissionCap | undefined,
          promptOverride:
            typeof b.promptOverride === 'string' ? b.promptOverride.slice(0, 8000) : nextBindings[stepId]?.promptOverride
        };
      }
    }
    const updated: WorkflowDraft = {
      ...current,
      revision: current.revision + 1,
      goal: typeof patch.goal === 'string' ? patch.goal.trim().slice(0, 8000) : current.goal,
      projectGroupId:
        patch.projectGroupId !== undefined ? patch.projectGroupId || undefined : current.projectGroupId,
      stepBindings: nextBindings,
      updatedAt: new Date().toISOString()
    };
    const nextDrafts = this.drafts.map((d, i) => (i === idx ? updated : d));
    const saved = this.persistAtomic(this.entries, nextDrafts, this.runs);
    if (!saved.ok) return { ok: false, issues: [], error: saved.error };
    return { ok: true, draft: updated, issues: [] };
  }

  /** Explicit boss approval: validates revision, narrow-only permissions, and review_of cross-member rules before creating WorkflowRun. */
  approveDraft(draftId: string, projectGroupId: string, expectedRevision?: number): WorkflowRunResult {
    const idx = this.drafts.findIndex((d) => d.id === draftId);
    if (idx < 0) return { ok: false, error: '未找到待审批的工作流草案' };
    const draft = this.drafts[idx];
    if (draft.status !== 'awaiting_approval') {
      return { ok: false, error: `草案当前状态为 ${draft.status}，无法重复启动` };
    }
    if (expectedRevision !== undefined && draft.revision !== expectedRevision) {
      return {
        ok: false,
        error: `草案已更新（当前 v${draft.revision}，预期 v${expectedRevision}），请确认最新流程图后再启动`
      };
    }
    if (!projectGroupId || !projectGroupId.trim()) {
      return { ok: false, error: '启动工作流需要绑定目标项目群 ID' };
    }
    const firstStep = draft.spec.steps[0];
    if (!firstStep) return { ok: false, error: '工作流没有可执行步骤' };

    // Enforce review_of cross-member isolation and narrow-only permission ceilings
    for (const step of draft.spec.steps) {
      const ceiling = resolveStepPermissionCeiling(step, draft.requestedPermission);
      const overridePerm = draft.stepBindings[step.id]?.permission;
      if (overridePerm && WORKFLOW_PERMISSION_RANK[overridePerm] > WORKFLOW_PERMISSION_RANK[ceiling]) {
        return {
          ok: false,
          error: `步骤「${step.name}」权限 ${overridePerm} 超过上限 ${ceiling}，审批被拒绝`
        };
      }
      const revRaw = step.options?.review_of;
      if (revRaw) {
        const targets = Array.isArray(revRaw) ? revRaw : [revRaw];
        const selfMember = draft.stepBindings[step.id]?.memberId;
        for (const tId of targets) {
          const targetMember = draft.stepBindings[tId]?.memberId;
          if (selfMember && targetMember && selfMember === targetMember) {
            return {
              ok: false,
              error: `交叉审查冲突：步骤「${step.name}」与被审查步骤「${tId}」不能绑定同一位成员`
            };
          }
        }
      }
    }

    const now = new Date().toISOString();
    const stepRuns: Record<string, WorkflowStepRun> = {};
    for (const step of draft.spec.steps) {
      const isFirst = step.id === firstStep.id;
      const ceiling = resolveStepPermissionCeiling(step, draft.requestedPermission);
      const effectivePermission = draft.stepBindings[step.id]?.permission || ceiling;
      const initialStatus = isFirst
        ? step.mode === 'review' || step.mode === 'input'
          ? 'waiting_review'
          : 'running'
        : 'pending';
      stepRuns[step.id] = {
        stepId: step.id,
        name: step.name,
        mode: step.mode,
        status: initialStatus,
        round: isFirst ? 1 : 0,
        binding: draft.stepBindings[step.id],
        effectivePermission,
        startedAt: isFirst ? now : undefined
      };
    }

    const run: WorkflowRun = {
      id: `wfr-${crypto.randomBytes(6).toString('hex')}`,
      draftId: draft.id,
      templateId: draft.templateId,
      name: draft.spec.name,
      goal: draft.goal,
      projectGroupId: projectGroupId.trim(),
      requestedPermission: draft.requestedPermission,
      spec: draft.spec,
      stepBindings: { ...draft.stepBindings },
      stepRuns,
      activeStepIds: [firstStep.id],
      joinArrivals: {},
      sendBackCounts: {},
      totalRounds: 1,
      status: firstStep.mode === 'review' || firstStep.mode === 'input' ? 'waiting_review' : 'running',
      createdAt: now,
      updatedAt: now
    };

    const nextDrafts = this.drafts.map((d, i) =>
      i === idx ? { ...d, status: 'approved' as const, projectGroupId: run.projectGroupId, updatedAt: now } : d
    );
    const nextRuns = [run, ...this.runs].slice(0, 60);
    const saved = this.persistAtomic(this.entries, nextDrafts, nextRuns);
    if (!saved.ok) return { ok: false, error: saved.error };
    return { ok: true, run };
  }

  /** Record a structured step dispatch with strict per-round idempotency & max_minutes check. */
  markStepDispatched(
    runId: string,
    stepId: string,
    taskId?: string
  ): {
    ok: boolean;
    run?: WorkflowRun;
    stepRun?: WorkflowStepRun;
    effectivePermission?: WorkflowStepPermissionCap;
    allowedPaths?: string[];
    error?: string;
  } {
    const idx = this.runs.findIndex((r) => r.id === runId);
    if (idx < 0) return { ok: false, error: '未找到工作流运行实例' };
    const run = this.runs[idx];
    if (run.status === 'done' || run.status === 'dropped' || run.status === 'cancelled') {
      return { ok: false, error: '工作流已处于终态，不能派发' };
    }
    if (run.spec.limits?.max_minutes) {
      const elapsedMin = (Date.now() - Date.parse(run.createdAt)) / 60_000;
      if (Number.isFinite(elapsedMin) && elapsedMin > run.spec.limits.max_minutes) {
        return {
          ok: false,
          error: `已触发全局时长熔断（max_minutes = ${run.spec.limits.max_minutes}），禁止继续派发`
        };
      }
    }
    if (!run.activeStepIds.includes(stepId)) {
      return { ok: false, error: `步骤 "${stepId}" 当前不在活跃状态` };
    }
    const stepDef = run.spec.steps.find((s) => s.id === stepId);
    const stepRun = run.stepRuns[stepId];
    if (!stepDef || !stepRun) return { ok: false, error: `步骤 "${stepId}" 不存在` };

    // Strict per-round idempotency: block duplicate dispatch unless prior attempt failed
    if (stepRun.dispatchedRound === stepRun.round && stepRun.status !== 'failed') {
      return {
        ok: false,
        error: `步骤「${stepDef.name}」第 ${stepRun.round} 轮已派发（幂等拦截，禁止重复派单）`
      };
    }

    const ceiling = resolveStepPermissionCeiling(stepDef, run.requestedPermission);
    const effectivePermission = stepRun.effectivePermission || stepRun.binding?.permission || ceiling;
    const now = new Date().toISOString();
    const updatedStepRun: WorkflowStepRun = {
      ...stepRun,
      status: stepDef.mode === 'review' || stepDef.mode === 'input' ? 'waiting_review' : 'running',
      effectivePermission,
      taskId: taskId || stepRun.taskId,
      dispatchedRound: stepRun.round,
      dispatchedAt: now,
      pathViolations: undefined
    };
    const updatedRun: WorkflowRun = {
      ...run,
      stepRuns: { ...run.stepRuns, [stepId]: updatedStepRun },
      updatedAt: now
    };
    const nextRuns = this.runs.map((r, i) => (i === idx ? updatedRun : r));
    const saved = this.persistAtomic(this.entries, this.drafts, nextRuns);
    if (!saved.ok) return { ok: false, error: saved.error };
    return {
      ok: true,
      run: updatedRun,
      stepRun: updatedStepRun,
      effectivePermission,
      allowedPaths: stepDef.options?.allowed_paths
    };
  }

  /** Attach real CLI taskId, failure status, allowed_paths violations, or Muse pre-review note onto a step run. */
  updateStepRunMeta(
    runId: string,
    stepId: string,
    patch: {
      taskId?: string;
      status?: WorkflowStepRun['status'];
      outputSummary?: string;
      pathViolations?: string[];
      musePreReview?: string;
    }
  ): WorkflowRunResult {
    const idx = this.runs.findIndex((r) => r.id === runId);
    if (idx < 0) return { ok: false, error: '未找到工作流运行实例' };
    const run = this.runs[idx];
    const stepRun = run.stepRuns[stepId];
    if (!stepRun) return { ok: false, error: `步骤 "${stepId}" 不存在` };
    const now = new Date().toISOString();
    const updatedStep: WorkflowStepRun = {
      ...stepRun,
      ...(patch.taskId !== undefined ? { taskId: patch.taskId } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.outputSummary !== undefined ? { outputSummary: patch.outputSummary } : {}),
      ...(patch.pathViolations !== undefined ? { pathViolations: patch.pathViolations } : {}),
      ...(patch.musePreReview !== undefined ? { musePreReview: patch.musePreReview } : {})
    };
    const updatedRun: WorkflowRun = {
      ...run,
      stepRuns: { ...run.stepRuns, [stepId]: updatedStep },
      updatedAt: now
    };
    const nextRuns = this.runs.map((r, i) => (i === idx ? updatedRun : r));
    const saved = this.persistAtomic(this.entries, this.drafts, nextRuns);
    if (!saved.ok) return { ok: false, error: saved.error };
    return { ok: true, run: updatedRun };
  }

  /** Advance a running/waiting_review step along `next` or a chosen branch with parallel fan-in join, send_back & max_minutes/max_rounds guards. */
  advanceRunStep(
    runId: string,
    stepId: string,
    outcome: { outputSummary?: string; reviewNote?: string; branchLabel?: string }
  ): WorkflowRunResult {
    const idx = this.runs.findIndex((r) => r.id === runId);
    if (idx < 0) return { ok: false, error: '未找到工作流运行实例' };
    const run = this.runs[idx];
    if (run.status === 'done' || run.status === 'dropped' || run.status === 'cancelled') {
      return { ok: false, error: '工作流已结束' };
    }
    if (!run.activeStepIds.includes(stepId)) {
      return { ok: false, error: `步骤 "${stepId}" 当前不在活跃状态` };
    }
    const stepDef = run.spec.steps.find((s) => s.id === stepId);
    if (!stepDef) return { ok: false, error: `步骤 "${stepId}" 不存在` };

    // Check max_minutes circuit breaker if declared
    if (run.spec.limits?.max_minutes) {
      const elapsedMin = (Date.now() - Date.parse(run.createdAt)) / 60_000;
      if (Number.isFinite(elapsedMin) && elapsedMin > run.spec.limits.max_minutes) {
        return {
          ok: false,
          error: `已触发全局时长熔断（max_minutes = ${run.spec.limits.max_minutes}）`
        };
      }
    }

    const maxRounds = run.spec.limits?.max_rounds ?? 50;
    const defaultSendBackLimit = run.spec.limits?.send_back ?? 3;
    const now = new Date().toISOString();

    let nextTargets: string[] = [];
    let endState: 'done' | 'dropped' | null = null;
    let branchLimit: number | undefined;
    let chosenLabel: string | undefined;

    if (stepDef.branches && stepDef.branches.length > 0) {
      if (!outcome.branchLabel) {
        return { ok: false, error: '分支步骤必须明确指定 branchLabel，禁止默认选择' };
      }
      const branch = stepDef.branches.find((b) => b.label === outcome.branchLabel);
      if (!branch) {
        return { ok: false, error: `未找到分支 "${outcome.branchLabel}"` };
      }
      chosenLabel = branch.label;
      branchLimit = branch.limit;
      if (branch.end) {
        endState = branch.end;
      } else if (branch.to) {
        const list = Array.isArray(branch.to) ? branch.to : [branch.to];
        for (const t of list) {
          if (t === 'done' || t === 'dropped') endState = t;
          else nextTargets.push(t);
        }
      }
    } else if (stepDef.next) {
      const list = Array.isArray(stepDef.next) ? stepDef.next : [stepDef.next];
      for (const t of list) {
        if (t === 'done' || t === 'dropped') endState = t;
        else nextTargets.push(t);
      }
    } else {
      endState = 'done';
    }

    const stepOrder = new Map<string, number>();
    run.spec.steps.forEach((s, i) => stepOrder.set(s.id, i));
    const curOrder = stepOrder.get(stepId) ?? 0;

    // Build forward-only adjacency & predecessor maps to handle unequal-length & nested parallel joins
    const forwardPreds = new Map<string, string[]>();
    const forwardOut = new Map<string, string[]>();
    for (const s of run.spec.steps) {
      const sOrd = stepOrder.get(s.id) ?? 0;
      const targets: string[] = [];
      if (s.next) targets.push(...(Array.isArray(s.next) ? s.next : [s.next]));
      if (s.branches) {
        for (const b of s.branches) {
          if (b.to) targets.push(...(Array.isArray(b.to) ? b.to : [b.to]));
        }
      }
      for (const t of targets) {
        if (stepOrder.has(t) && (stepOrder.get(t) ?? 0) > sOrd) {
          if (!forwardPreds.has(t)) forwardPreds.set(t, []);
          if (!forwardPreds.get(t)!.includes(s.id)) forwardPreds.get(t)!.push(s.id);
          if (!forwardOut.has(s.id)) forwardOut.set(s.id, []);
          if (!forwardOut.get(s.id)!.includes(t)) forwardOut.get(s.id)!.push(t);
        }
      }
    }

    const canReachForward = (fromId: string, targetId: string): boolean => {
      if (fromId === targetId) return true;
      const visited = new Set<string>([fromId]);
      const queue: string[] = [fromId];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const nxt of forwardOut.get(cur) || []) {
          if (nxt === targetId) return true;
          if (!visited.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
      }
      return false;
    };

    const nextSendBackCounts = { ...run.sendBackCounts };
    for (const target of nextTargets) {
      const targetOrder = stepOrder.get(target) ?? curOrder + 1;
      if (targetOrder <= curOrder) {
        const edgeKey = `${stepId}:${chosenLabel || 'next'}->${target}`;
        const count = (nextSendBackCounts[edgeKey] || 0) + 1;
        const limit = branchLimit ?? defaultSendBackLimit;
        if (count > limit) {
          return {
            ok: false,
            error: `已触发退回熔断上限（${stepId} → ${target} 最多退回 ${limit} 次），请老板人工介入或调整方案`
          };
        }
        nextSendBackCounts[edgeKey] = count;
      }
    }

    const nextStepRuns: Record<string, WorkflowStepRun> = {
      ...run.stepRuns,
      [stepId]: {
        ...run.stepRuns[stepId],
        status: 'done',
        outputSummary: outcome.outputSummary?.trim() || run.stepRuns[stepId]?.outputSummary,
        reviewNote: outcome.reviewNote?.trim() || run.stepRuns[stepId]?.reviewNote,
        branchTaken: chosenLabel,
        finishedAt: now
      }
    };

    const remainingActive = run.activeStepIds.filter((id) => id !== stepId);
    const nextJoinArrivals: Record<string, string[]> = { ...(run.joinArrivals || {}) };
    let activatedAny = false;

    for (const target of nextTargets) {
      const targetDef = run.spec.steps.find((s) => s.id === target);
      if (!targetDef) continue;
      const targetOrder = stepOrder.get(target) ?? curOrder + 1;
      const isSendBack = targetOrder <= curOrder;

      if (!isSendBack) {
        const preds = forwardPreds.get(target) || [];
        if (preds.length > 1) {
          const arrived = new Set([...(nextJoinArrivals[target] || []), stepId]);
          nextJoinArrivals[target] = Array.from(arrived);
          // Transitive check: wait if ANY other currently active step can still reach `target` along forward edges
          // (handles unequal-length branches like A->B->E vs A->C->D->E and nested parallel splits)
          const hasUpstreamActive = remainingActive.some(
            (activeId) => activeId !== target && canReachForward(activeId, target)
          );
          if (hasUpstreamActive) {
            continue;
          }
          delete nextJoinArrivals[target];
        }
      } else {
        delete nextJoinArrivals[target];
      }

      if (!remainingActive.includes(target)) remainingActive.push(target);
      const prevRun = nextStepRuns[target];
      const ceiling = resolveStepPermissionCeiling(targetDef, run.requestedPermission);
      nextStepRuns[target] = {
        stepId: target,
        name: targetDef.name,
        mode: targetDef.mode,
        status: targetDef.mode === 'review' || targetDef.mode === 'input' ? 'waiting_review' : 'running',
        round: (prevRun?.round || 0) + 1,
        binding: run.stepBindings[target],
        effectivePermission: run.stepBindings[target]?.permission || ceiling,
        reviewNote: outcome.reviewNote?.trim(),
        startedAt: now
      };
      activatedAny = true;
    }

    // Re-evaluate any previously parked join nodes whose remaining upstream branches just exited (e.g. via conditional branch to done)
    for (const joinId of Object.keys(nextJoinArrivals)) {
      if (remainingActive.includes(joinId)) continue;
      const stillBlocked = remainingActive.some(
        (activeId) => activeId !== joinId && canReachForward(activeId, joinId)
      );
      if (!stillBlocked) {
        const joinDef = run.spec.steps.find((s) => s.id === joinId);
        delete nextJoinArrivals[joinId];
        if (joinDef) {
          remainingActive.push(joinId);
          const prevRun = nextStepRuns[joinId];
          const ceiling = resolveStepPermissionCeiling(joinDef, run.requestedPermission);
          nextStepRuns[joinId] = {
            stepId: joinId,
            name: joinDef.name,
            mode: joinDef.mode,
            status: joinDef.mode === 'review' || joinDef.mode === 'input' ? 'waiting_review' : 'running',
            round: (prevRun?.round || 0) + 1,
            binding: run.stepBindings[joinId],
            effectivePermission: run.stepBindings[joinId]?.permission || ceiling,
            startedAt: now
          };
          activatedAny = true;
        }
      }
    }

    const nextTotalRounds = run.totalRounds + (activatedAny ? 1 : 0);
    if (nextTotalRounds > maxRounds) {
      return { ok: false, error: `已触发全局最大轮次熔断（max_rounds = ${maxRounds}）` };
    }

    let nextStatus: WorkflowRun['status'] = run.status;
    if (endState === 'dropped') {
      nextStatus = 'dropped';
      remainingActive.length = 0;
    } else if (endState === 'done' && remainingActive.length === 0) {
      nextStatus = 'done';
    } else if (remainingActive.length === 0) {
      nextStatus = 'done';
    } else if (remainingActive.some((id) => nextStepRuns[id]?.status === 'waiting_review')) {
      nextStatus = 'waiting_review';
    } else {
      nextStatus = 'running';
    }

    const updated: WorkflowRun = {
      ...run,
      stepRuns: nextStepRuns,
      activeStepIds: remainingActive,
      joinArrivals: nextJoinArrivals,
      sendBackCounts: nextSendBackCounts,
      totalRounds: nextTotalRounds,
      status: nextStatus,
      updatedAt: now
    };

    const nextRuns = this.runs.map((r, i) => (i === idx ? updated : r));
    const saved = this.persistAtomic(this.entries, this.drafts, nextRuns);
    if (!saved.ok) return { ok: false, error: saved.error };
    return { ok: true, run: updated };
  }

  cancelRun(runId: string): WorkflowRunResult {
    const idx = this.runs.findIndex((r) => r.id === runId);
    if (idx < 0) return { ok: false, error: '未找到工作流运行实例' };
    const existing = this.runs[idx];
    if (existing.status === 'done' || existing.status === 'dropped' || existing.status === 'cancelled') {
      return { ok: false, error: `工作流已处于终态 (${existing.status})，无法取消` };
    }
    const cancelledTaskIds = existing.activeStepIds
      .map((sid) => existing.stepRuns[sid]?.taskId)
      .filter((tid): tid is string => Boolean(tid));
    const updated: WorkflowRun = {
      ...existing,
      activeStepIds: [],
      status: 'cancelled',
      updatedAt: new Date().toISOString()
    };
    const nextRuns = this.runs.map((r, i) => (i === idx ? updated : r));
    const saved = this.persistAtomic(this.entries, this.drafts, nextRuns);
    if (!saved.ok) return { ok: false, error: saved.error };
    return { ok: true, run: updated, cancelledTaskIds };
  }

  listRuns(projectGroupId?: string): WorkflowRun[] {
    if (!projectGroupId) return [...this.runs];
    return this.runs.filter((r) => r.projectGroupId === projectGroupId);
  }

  deleteDraft(draftId: string): { ok: boolean; error?: string } {
    const nextDrafts = this.drafts.filter((d) => d.id !== draftId);
    if (nextDrafts.length === this.drafts.length) return { ok: false };
    const saved = this.persistAtomic(this.entries, nextDrafts, this.runs);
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
