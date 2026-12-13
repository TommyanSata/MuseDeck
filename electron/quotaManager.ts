import { execFile, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { locateCommand } from './cliScanner';
import { defaultCliProfile } from './controlServer';
import { CliUserConfig, FmcStore } from './store';

const execFileAsync = promisify(execFile);

export interface CliQuotaBucket {
  id: string;
  groupName: string;
  window: '5h' | 'weekly' | 'other';
  remainingPct: number;
  usedPct: number;
  resetAt?: string;
  description?: string;
}

export interface CliQuotaSnapshot {
  cliId: string;
  costTier: 'subscription' | 'metered';
  balanceText?: string;
  balanceNumeric?: number;
  currency?: string;
  planType?: string;
  window5hUsedPct?: number;
  window5hRemainingPct?: number;
  window5hResetAt?: string;
  window7dUsedPct?: number;
  window7dRemainingPct?: number;
  window7dResetAt?: string;
  window30dUsedPct?: number;
  nextResetAt?: string;
  buckets?: CliQuotaBucket[];
  local5hTokens: number;
  local7dTokens: number;
  local30dTokens: number;
  health: 'healthy' | 'tight' | 'exhausted' | 'unknown';
  source: string;
  checkedAt: string;
  error?: string;
}

export interface QuotaRecoveryEstimate {
  resetAt: string;
  waitMs: number;
  bucketLabel: string;
  remainingPct?: number;
  snapshot: CliQuotaSnapshot;
}

export function formatCountdownZh(ms: number): string {
  const safe = Math.max(0, Math.round(ms / 1000));
  if (safe < 60) return `${safe} 秒`;
  const mins = Math.floor(safe / 60);
  if (mins < 60) return `${mins} 分钟`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours} 小时 ${remMins} 分钟` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} 天 ${remHours} 小时` : `${days} 天`;
}

function unixSecToIso(val?: number | string | null): string | undefined {
  if (val == null) return undefined;
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(val)) return val;
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const ms = num > 1e12 ? num : num * 1000;
  return new Date(ms).toISOString();
}

/**
 * Queries official Antigravity CLI (`agy usage --json`) for exact 5h & weekly remaining quotas and ISO reset times!
 * Inspired by Cockpit Tools (`antigravity_cli_quota.rs`), using documented official CLI subcommand.
 */
async function queryAntigravityUsage(): Promise<{
  buckets: CliQuotaBucket[];
  window5hUsedPct?: number;
  window5hRemainingPct?: number;
  window5hResetAt?: string;
  window7dUsedPct?: number;
  window7dRemainingPct?: number;
  window7dResetAt?: string;
  source: string;
} | null> {
  const agyPath = await locateCommand('agy');
  if (!agyPath) return null;

  try {
    const isWinScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(agyPath);
    const { stdout } = await execFileAsync(
      isWinScript ? 'cmd.exe' : agyPath,
      isWinScript ? ['/c', agyPath, 'usage', '--json'] : ['usage', '--json'],
      { timeout: 12000, windowsHide: true }
    );
    const raw = (stdout || '').trim();
    const buckets: CliQuotaBucket[] = [];

    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as {
        response?: string;
        command?: {
          data?: {
            groups?: Array<{
              name?: string;
              description?: string;
              buckets?: Array<{
                id?: string;
                name?: string;
                description?: string;
                window?: string;
                remaining_fraction?: number;
                reset_time?: string;
              }>;
            }>;
          };
        };
      };
      const groups = parsed.command?.data?.groups || [];
      for (const grp of groups) {
        const gName = (grp.name || 'Antigravity').trim();
        for (const b of grp.buckets || []) {
          const frac = typeof b.remaining_fraction === 'number' ? b.remaining_fraction : 1;
          const remPct = Math.max(0, Math.min(100, Math.round(frac * 100)));
          const winRaw = (b.window || b.name || '').toLowerCase();
          const window: CliQuotaBucket['window'] =
            winRaw.includes('5h') || winRaw.includes('five hour')
              ? '5h'
              : winRaw.includes('week') || winRaw.includes('7d')
                ? 'weekly'
                : 'other';
          buckets.push({
            id: b.id || `${gName.toLowerCase().replace(/\s+/g, '-')}-${window}`,
            groupName: gName,
            window,
            remainingPct: remPct,
            usedPct: 100 - remPct,
            resetAt: b.reset_time || undefined,
            description: b.description || undefined
          });
        }
      }
      // Fallback: parse tab-separated text response if command.data.groups was empty
      if (buckets.length === 0 && parsed.response) {
        for (const line of parsed.response.split(/\r?\n/)) {
          const cols = line.split('\t').map((c) => c.trim());
          if (cols.length < 3) continue;
          const pctM = cols[2].match(/(\d+(?:\.\d+)?)%/);
          if (!pctM) continue;
          const remPct = Math.max(0, Math.min(100, Math.round(Number(pctM[1]))));
          const lower = cols[1].toLowerCase();
          const window: CliQuotaBucket['window'] =
            lower.includes('five hour') || lower.includes('5h')
              ? '5h'
              : lower.includes('week')
                ? 'weekly'
                : 'other';
          buckets.push({
            id: `${cols[0].toLowerCase().replace(/\s+/g, '-')}-${window}`,
            groupName: cols[0],
            window,
            remainingPct: remPct,
            usedPct: 100 - remPct,
            resetAt: cols[3] || undefined
          });
        }
      }
    }

    if (buckets.length === 0) return null;

    // Pick primary 5h & weekly summary: prefer the most constrained (lowest remainingPct) or Gemini primary bucket
    const b5hList = buckets.filter((b) => b.window === '5h');
    const bWkList = buckets.filter((b) => b.window === 'weekly');
    const pickPrimary = (list: CliQuotaBucket[]) =>
      list.sort((a, b) => a.remainingPct - b.remainingPct)[0];
    const b5h = pickPrimary([...b5hList]);
    const bWk = pickPrimary([...bWkList]);

    return {
      buckets,
      window5hRemainingPct: b5h?.remainingPct,
      window5hUsedPct: b5h?.usedPct,
      window5hResetAt: b5h?.resetAt,
      window7dRemainingPct: bWk?.remainingPct,
      window7dUsedPct: bWk?.usedPct,
      window7dResetAt: bWk?.resetAt,
      source: 'Antigravity CLI (agy usage)'
    };
  } catch {
    return null;
  }
}

/**
 * Queries official Codex CLI JSON-RPC (`codex app-server` -> `account/rateLimits/read`)
 * for exact 5h & weekly usage percentages, plan type, and Unix `resetsAt` timestamps!
 */
async function queryCodexAppServerRateLimits(): Promise<{
  buckets: CliQuotaBucket[];
  window5hUsedPct?: number;
  window5hRemainingPct?: number;
  window5hResetAt?: string;
  window7dUsedPct?: number;
  window7dRemainingPct?: number;
  window7dResetAt?: string;
  balanceText?: string;
  planType?: string;
  ordinaryUsageAllowed?: boolean;
  source: string;
} | null> {
  const codexBin = await locateCommand('codex');
  if (!codexBin) return null;

  return new Promise((resolve) => {
    let settled = false;
    const isWinScript = process.platform === 'win32' && /\.(cmd|bat)$/i.test(codexBin);
    const child = spawn(
      isWinScript ? 'cmd.exe' : codexBin,
      isWinScript ? ['/c', codexBin, 'app-server'] : ['app-server'],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore']
      }
    );

    const finish = (val: ReturnType<typeof queryCodexAppServerRateLimits> extends Promise<infer T> ? T : never) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // ignore
      }
      resolve(val);
    };

    const timer = setTimeout(() => finish(null), 8000);
    let buf = '';

    child.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf-8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const msg = JSON.parse(trimmed) as {
            id?: number;
            result?: {
              ordinaryUsageAllowed?: boolean;
              rateLimits?: {
                primary?: { usedPercent?: number; windowDurationMins?: number; resetsAt?: number } | null;
                secondary?: { usedPercent?: number; windowDurationMins?: number; resetsAt?: number } | null;
                credits?: { balance?: string | number | null } | null;
                planType?: string | null;
                rateLimitReachedType?: string | null;
              };
            };
          };
          if (msg.id === 1) {
            child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} })}\n`);
            child.stdin?.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read', params: {} })}\n`
            );
          } else if (msg.id === 2) {
            const rl = msg.result?.rateLimits;
            if (!rl) {
              finish(null);
              return;
            }
            const plan = rl.planType || undefined;
            const groupLabel = plan ? `Codex (${plan})` : 'Codex';
            const buckets: CliQuotaBucket[] = [];

            const mapWin = (
              w: { usedPercent?: number; windowDurationMins?: number; resetsAt?: number } | null | undefined,
              fallbackKind: '5h' | 'weekly'
            ) => {
              if (!w || typeof w.usedPercent !== 'number') return null;
              const used = Math.max(0, Math.min(100, Math.round(w.usedPercent)));
              const rem = 100 - used;
              const kind: '5h' | 'weekly' =
                typeof w.windowDurationMins === 'number'
                  ? w.windowDurationMins <= 480
                    ? '5h'
                    : 'weekly'
                  : fallbackKind;
              const resetAt = unixSecToIso(w.resetsAt);
              buckets.push({
                id: `codex-${kind}`,
                groupName: groupLabel,
                window: kind,
                remainingPct: rem,
                usedPct: used,
                resetAt
              });
              return { used, rem, resetAt, kind };
            };

            const w1 = mapWin(rl.primary, '5h');
            const w2 = mapWin(rl.secondary, 'weekly');
            const h5 = w1?.kind === '5h' ? w1 : w2?.kind === '5h' ? w2 : undefined;
            const wk = w2?.kind === 'weekly' ? w2 : w1?.kind === 'weekly' ? w1 : undefined;
            const balRaw = rl.credits?.balance;

            finish({
              buckets,
              window5hUsedPct: h5?.used,
              window5hRemainingPct: h5?.rem,
              window5hResetAt: h5?.resetAt,
              window7dUsedPct: wk?.used,
              window7dRemainingPct: wk?.rem,
              window7dResetAt: wk?.resetAt,
              balanceText: balRaw != null && String(balRaw) !== '0' ? String(balRaw) : undefined,
              planType: plan,
              ordinaryUsageAllowed: msg.result?.ordinaryUsageAllowed,
              source: plan ? `Codex 订阅实时 (${plan})` : 'Codex 订阅实时 (app-server)'
            });
            return;
          }
        } catch {
          // ignore non-JSON output
        }
      }
    });

    child.on('error', () => finish(null));
    child.on('close', () => finish(null));

    try {
      child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { clientInfo: { name: 'MuseDeck', version: '1.2.0' } }
        })}\n`
      );
    } catch {
      finish(null);
    }
  });
}

function readLatestCodexRateLimits(): {
  window5hUsedPct?: number;
  window5hRemainingPct?: number;
  window5hResetAt?: string;
  window7dUsedPct?: number;
  window7dRemainingPct?: number;
  window7dResetAt?: string;
  balanceText?: string;
  planType?: string;
} | null {
  try {
    const dir = path.join(os.homedir(), '.codex', 'sessions');
    if (!fs.existsSync(dir)) return null;
    const files: Array<{ f: string; mtime: number }> = [];
    const walk = (d: string, depth: number) => {
      if (depth > 4) return;
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walk(full, depth + 1);
        else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
          files.push({ f: full, mtime: fs.statSync(full).mtimeMs });
        }
      }
    };
    walk(dir, 0);
    files.sort((a, b) => b.mtime - a.mtime);
    for (const { f } of files.slice(0, 5)) {
      const lines = fs.readFileSync(f, 'utf-8').split(/\r?\n/).reverse();
      for (const line of lines) {
        if (!line.includes('rate_limits')) continue;
        try {
          const obj = JSON.parse(line) as {
            payload?: {
              rate_limits?: {
                primary?: { used_percent?: number; window_minutes?: number; resets_at?: number } | null;
                secondary?: { used_percent?: number; window_minutes?: number; resets_at?: number } | null;
                credits?: { balance?: string | number | null } | null;
                plan_type?: string | null;
              };
            };
          };
          const rl = obj.payload?.rate_limits;
          if (!rl) continue;
          const p5h = rl.primary?.used_percent;
          const p7d = rl.secondary?.used_percent;
          const bal = rl.credits?.balance;
          if (p5h !== undefined || p7d !== undefined || bal != null) {
            const u5 = typeof p5h === 'number' ? Math.round(p5h) : undefined;
            const u7 = typeof p7d === 'number' ? Math.round(p7d) : undefined;
            return {
              window5hUsedPct: u5,
              window5hRemainingPct: u5 !== undefined ? Math.max(0, 100 - u5) : undefined,
              window5hResetAt: unixSecToIso(rl.primary?.resets_at),
              window7dUsedPct: u7,
              window7dRemainingPct: u7 !== undefined ? Math.max(0, 100 - u7) : undefined,
              window7dResetAt: unixSecToIso(rl.secondary?.resets_at),
              balanceText: bal != null ? String(bal) : undefined,
              planType: rl.plan_type || undefined
            };
          }
        } catch {
          // skip malformed line
        }
      }
    }
  } catch {
    // ignore
  }
  return null;
}

async function fetchJsonWithTimeout(url: string, headers: Record<string, string>): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const resp = await fetch(url, { headers, signal: ctrl.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(t);
  }
}

async function queryMeteredBalance(
  cliId: string,
  cfg?: CliUserConfig
): Promise<{
  balanceText?: string;
  balanceNumeric?: number;
  currency?: string;
  source: string;
  error?: string;
}> {
  const apiKey = (cfg?.apiKey || '').trim();
  const baseUrl = (cfg?.baseUrl || '').trim().replace(/\/+$/, '');
  const customUrl = (cfg?.balanceUrl || '').trim();
  if (!apiKey && !customUrl) {
    return { source: '未配置 API Key', error: '未填 API Key 或自定义余额查询地址' };
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {})
  };

  // 1. Custom balance URL
  if (customUrl && /^https?:\/\//i.test(customUrl)) {
    try {
      const data = (await fetchJsonWithTimeout(customUrl, headers)) as Record<string, unknown>;
      const raw =
        (data.data as Record<string, unknown> | undefined)?.balance ??
        (data.data as Record<string, unknown> | undefined)?.total_available ??
        data.balance ??
        data.available_balance ??
        data.remaining;
      if (raw !== undefined) {
        const num = Number(raw);
        return {
          balanceText: Number.isFinite(num) ? `${num.toFixed(2)}` : String(raw),
          balanceNumeric: Number.isFinite(num) ? num : undefined,
          source: '自定义余额接口'
        };
      }
    } catch (err) {
      return { source: '自定义余额接口', error: err instanceof Error ? err.message : String(err) };
    }
  }

  const lowerBase = baseUrl.toLowerCase();

  // 2. DeepSeek Official
  if (cliId === 'deepseek' || lowerBase.includes('deepseek.com')) {
    try {
      const url = `${baseUrl ? baseUrl.replace(/\/v1$/i, '') : 'https://api.deepseek.com'}/user/balance`;
      const data = (await fetchJsonWithTimeout(url, headers)) as {
        balance_infos?: Array<{ currency?: string; total_balance?: string }>;
      };
      const infos = data.balance_infos || [];
      if (infos.length > 0) {
        const primary = infos.find((i) => Number(i.total_balance) > 0) || infos[0];
        const num = Number(primary.total_balance || 0);
        const cur = primary.currency || 'CNY';
        const sym = cur === 'CNY' ? '¥' : '$';
        return {
          balanceText: `${sym}${num.toFixed(2)} ${cur}`,
          balanceNumeric: num,
          currency: cur,
          source: 'DeepSeek 官方余额'
        };
      }
    } catch (err) {
      return { source: 'DeepSeek 官方', error: err instanceof Error ? err.message : String(err) };
    }
  }

  // 3. OpenRouter
  if (lowerBase.includes('openrouter.ai')) {
    try {
      const data = (await fetchJsonWithTimeout('https://openrouter.ai/api/v1/credits', headers)) as {
        data?: { total_credits?: number; total_usage?: number };
      };
      const total = data.data?.total_credits ?? 0;
      const used = data.data?.total_usage ?? 0;
      const rem = Math.max(0, total - used);
      return {
        balanceText: `$${rem.toFixed(2)} USD`,
        balanceNumeric: rem,
        currency: 'USD',
        source: 'OpenRouter Credits'
      };
    } catch (err) {
      return { source: 'OpenRouter', error: err instanceof Error ? err.message : String(err) };
    }
  }

  // 4. Kimi / Moonshot
  if (cliId === 'kimi' || lowerBase.includes('moonshot.cn')) {
    try {
      const url = `${baseUrl ? baseUrl.replace(/\/v1$/i, '') : 'https://api.moonshot.cn'}/v1/users/me/balance`;
      const data = (await fetchJsonWithTimeout(url, headers)) as {
        data?: { available_balance?: number };
      };
      const rem = Number(data.data?.available_balance ?? 0);
      return {
        balanceText: `¥${rem.toFixed(2)} CNY`,
        balanceNumeric: rem,
        currency: 'CNY',
        source: 'Moonshot 官方余额'
      };
    } catch (err) {
      return { source: 'Moonshot', error: err instanceof Error ? err.message : String(err) };
    }
  }

  // 5. Generic NewAPI / OneAPI / OpenAI-compatible billing endpoints
  if (baseUrl) {
    const root = baseUrl.replace(/\/v1$/i, '');
    const probes = [
      `${root}/api/user/self`,
      `${root}/v1/dashboard/billing/subscription`,
      `${root}/v1/credits`
    ];
    for (const p of probes) {
      try {
        const data = (await fetchJsonWithTimeout(p, headers)) as Record<string, unknown>;
        const d = (data.data as Record<string, unknown> | undefined) || data;
        if (typeof d.quota === 'number') {
          // NewAPI/OneAPI standard quota unit: 500000 = $1
          const usd = d.quota / 500000;
          return {
            balanceText: `$${usd.toFixed(2)} (NewAPI)`,
            balanceNumeric: usd,
            currency: 'USD',
            source: 'NewAPI / OneAPI'
          };
        }
        if (typeof d.hard_limit_usd === 'number') {
          return {
            balanceText: `$${d.hard_limit_usd.toFixed(2)} 上限`,
            balanceNumeric: d.hard_limit_usd,
            currency: 'USD',
            source: 'Billing Subscription'
          };
        }
        if (typeof d.total_credits === 'number') {
          const rem = Math.max(0, d.total_credits - Number(d.total_usage || 0));
          return {
            balanceText: `$${rem.toFixed(2)}`,
            balanceNumeric: rem,
            currency: 'USD',
            source: 'Credits API'
          };
        }
      } catch {
        // try next probe
      }
    }
    return { source: '中转站探测', error: '该接口未暴露标准余额端点，可手动填写自定义余额 URL' };
  }

  return { source: '未配置', error: '请填写 Base URL 或自定义余额 URL' };
}

export class QuotaManager {
  private store: FmcStore;
  private cache = new Map<string, CliQuotaSnapshot>();
  private runtimeExhausted = new Map<string, { until: number; reason: string }>();

  constructor(store: FmcStore) {
    this.store = store;
  }

  markRuntimeExhausted(cliId: string, reason: string, cooldownMs = 30 * 60_000): void {
    // Allow up to 7d+1h when provider gives exact weekly reset timestamp
    const safeCooldown = Math.min(8 * 24 * 60 * 60_000, Math.max(60_000, cooldownMs));
    this.runtimeExhausted.set(cliId, {
      until: Date.now() + safeCooldown,
      reason: reason || 'CLI 运行时触发额度/速率限制'
    });
    this.cache.delete(cliId);
  }

  getCachedQuotas(): Record<string, CliQuotaSnapshot> {
    const out: Record<string, CliQuotaSnapshot> = {};
    for (const [k, v] of this.cache.entries()) {
      out[k] = v;
    }
    return out;
  }

  async getAllQuotas(cliIds: string[], force = false): Promise<Record<string, CliQuotaSnapshot>> {
    const unique = Array.from(new Set(cliIds.filter(Boolean)));
    const out: Record<string, CliQuotaSnapshot> = {};
    await Promise.all(
      unique.map(async (id) => {
        try {
          out[id] = await this.getQuota(id, force);
        } catch {
          // ignore single CLI error
        }
      })
    );
    return out;
  }

  /**
   * Computes exact recovery time for a rate-limited CLI member by force-reading live official
   * Antigravity (`agy usage --json`) or Codex (`codex app-server account/rateLimits/read`) buckets!
   */
  async getRecoveryEstimate(
    cliId: string,
    model?: string,
    fallbackRetryAfterMs?: number
  ): Promise<QuotaRecoveryEstimate> {
    const snapshot = await this.getQuota(cliId, true);
    const now = Date.now();
    const allBuckets = snapshot.buckets || [];

    // Filter buckets matching the member's model family (e.g. Antigravity Gemini vs Claude/GPT)
    let matchedBuckets = allBuckets;
    if (cliId === 'antigravity' && allBuckets.length > 0 && model) {
      const wantsThirdParty = /claude|gpt|opus|sonnet|haiku|o3|o4/i.test(model);
      const filtered = allBuckets.filter((b) =>
        wantsThirdParty
          ? /claude|gpt|3p/i.test(b.groupName) || /3p/i.test(b.id)
          : /gemini/i.test(b.groupName) || /gemini/i.test(b.id)
      );
      if (filtered.length > 0) matchedBuckets = filtered;
    }

    const futureResetOf = (b?: CliQuotaBucket): number | null => {
      if (!b?.resetAt) return null;
      const ms = new Date(b.resetAt).getTime();
      return Number.isFinite(ms) && ms > now ? ms : null;
    };

    const wkBucket = matchedBuckets.find((b) => b.window === 'weekly');
    const h5Bucket = matchedBuckets.find((b) => b.window === '5h');

    // Priority: if weekly is exhausted (<=2%) wait for weekly reset; else if 5h has future reset wait for 5h reset
    let chosen: CliQuotaBucket | undefined;
    if (wkBucket && wkBucket.remainingPct <= 2 && futureResetOf(wkBucket)) {
      chosen = wkBucket;
    } else if (h5Bucket && futureResetOf(h5Bucket)) {
      chosen = h5Bucket;
    } else if (wkBucket && futureResetOf(wkBucket)) {
      chosen = wkBucket;
    } else {
      chosen = matchedBuckets
        .filter((b) => futureResetOf(b) !== null)
        .sort((a, b) => a.remainingPct - b.remainingPct)[0];
    }

    const chosenResetMs = futureResetOf(chosen);
    if (chosen && chosenResetMs) {
      // Add 15s safety margin so provider window has cleanly rolled over
      const resumeMs = chosenResetMs + 15_000;
      const winLabel = chosen.window === '5h' ? '5h 限额' : chosen.window === 'weekly' ? '周限额' : '限额';
      return {
        resetAt: new Date(resumeMs).toISOString(),
        waitMs: Math.max(15_000, resumeMs - now),
        bucketLabel: `${chosen.groupName} · ${winLabel}`,
        remainingPct: chosen.remainingPct,
        snapshot
      };
    }

    // Fallback to snapshot top-level reset timestamp or parsed error retry-after or 30m
    const topResetMs = snapshot.window5hResetAt
      ? new Date(snapshot.window5hResetAt).getTime()
      : snapshot.window7dResetAt
        ? new Date(snapshot.window7dResetAt).getTime()
        : 0;
    if (Number.isFinite(topResetMs) && topResetMs > now) {
      const resumeMs = topResetMs + 15_000;
      return {
        resetAt: new Date(resumeMs).toISOString(),
        waitMs: Math.max(15_000, resumeMs - now),
        bucketLabel: `${cliId} 5h 限额`,
        remainingPct: snapshot.window5hRemainingPct,
        snapshot
      };
    }

    const waitMs = Math.max(60_000, Math.min(6 * 60 * 60_000, fallbackRetryAfterMs || 30 * 60_000));
    return {
      resetAt: new Date(now + waitMs).toISOString(),
      waitMs,
      bucketLabel: `${cliId} 滚动限额`,
      remainingPct: snapshot.window5hRemainingPct,
      snapshot
    };
  }

  clearRuntimeExhausted(cliId: string): void {
    if (this.runtimeExhausted.delete(cliId)) {
      this.cache.delete(cliId);
    }
  }

  isRuntimeExhausted(cliId: string): boolean {
    const hit = this.runtimeExhausted.get(cliId);
    if (!hit) return false;
    if (Date.now() >= hit.until) {
      this.runtimeExhausted.delete(cliId);
      return false;
    }
    return true;
  }

  private computeLocalWindowTokens(cliId: string): {
    local5hTokens: number;
    local7dTokens: number;
    local30dTokens: number;
  } {
    const now = Date.now();
    const h5 = now - 5 * 60 * 60 * 1000;
    const d7 = now - 7 * 24 * 60 * 60 * 1000;
    const d30 = now - 30 * 24 * 60 * 60 * 1000;
    let local5hTokens = 0;
    let local7dTokens = 0;
    let local30dTokens = 0;

    for (const m of this.store.getState().messages) {
      if (m.agentId !== cliId) continue;
      const ts = new Date(m.createdAt).getTime();
      if (!Number.isFinite(ts) || ts < d30) continue;
      // Estimate tokens (~3 chars/token) or extract exact "tokens used\nN"
      let tokens = Math.max(80, Math.round((m.content || '').length / 3));
      const exact = (m.content || '').match(/tokens used\s*\n\s*([\d,]+)/i);
      if (exact) {
        const n = Number(exact[1].replace(/,/g, ''));
        if (Number.isFinite(n) && n > 0) tokens = n;
      }
      local30dTokens += tokens;
      if (ts >= d7) local7dTokens += tokens;
      if (ts >= h5) local5hTokens += tokens;
    }

    return { local5hTokens, local7dTokens, local30dTokens };
  }

  async getQuota(cliId: string, force = false): Promise<CliQuotaSnapshot> {
    const cached = this.cache.get(cliId);
    if (!force && cached && Date.now() - new Date(cached.checkedAt).getTime() < 5 * 60 * 1000) {
      return cached;
    }

    const st = this.store.getState();
    const cfg = st.cliConfigs[cliId];
    const defProf = defaultCliProfile(cliId);
    const costTier = cfg?.costTier || defProf.costTier;
    const local = this.computeLocalWindowTokens(cliId);
    const checkedAt = new Date().toISOString();

    let snapshot: CliQuotaSnapshot = {
      cliId,
      costTier,
      ...local,
      health: 'healthy',
      source: costTier === 'subscription' ? '本地滚动窗口统计' : '按量余额探测',
      checkedAt
    };

    if (costTier === 'subscription') {
      if (cliId === 'antigravity') {
        const agy = await queryAntigravityUsage();
        if (agy) {
          snapshot.buckets = agy.buckets;
          snapshot.window5hUsedPct = agy.window5hUsedPct;
          snapshot.window5hRemainingPct = agy.window5hRemainingPct;
          snapshot.window5hResetAt = agy.window5hResetAt;
          snapshot.window7dUsedPct = agy.window7dUsedPct;
          snapshot.window7dRemainingPct = agy.window7dRemainingPct;
          snapshot.window7dResetAt = agy.window7dResetAt;
          snapshot.nextResetAt = agy.window5hResetAt || agy.window7dResetAt;
          snapshot.source = agy.source;
        }
      } else if (cliId === 'codex') {
        const liveCodex = await queryCodexAppServerRateLimits();
        if (liveCodex) {
          snapshot.buckets = liveCodex.buckets;
          snapshot.window5hUsedPct = liveCodex.window5hUsedPct;
          snapshot.window5hRemainingPct = liveCodex.window5hRemainingPct;
          snapshot.window5hResetAt = liveCodex.window5hResetAt;
          snapshot.window7dUsedPct = liveCodex.window7dUsedPct;
          snapshot.window7dRemainingPct = liveCodex.window7dRemainingPct;
          snapshot.window7dResetAt = liveCodex.window7dResetAt;
          snapshot.nextResetAt = liveCodex.window5hResetAt || liveCodex.window7dResetAt;
          snapshot.balanceText = liveCodex.balanceText;
          snapshot.planType = liveCodex.planType;
          snapshot.source = liveCodex.source;
          if (liveCodex.ordinaryUsageAllowed === false) {
            snapshot.health = 'exhausted';
          }
        } else {
          const rl = readLatestCodexRateLimits();
          if (rl) {
            snapshot.window5hUsedPct = rl.window5hUsedPct;
            snapshot.window5hRemainingPct = rl.window5hRemainingPct;
            snapshot.window5hResetAt = rl.window5hResetAt;
            snapshot.window7dUsedPct = rl.window7dUsedPct;
            snapshot.window7dRemainingPct = rl.window7dRemainingPct;
            snapshot.window7dResetAt = rl.window7dResetAt;
            snapshot.nextResetAt = rl.window5hResetAt || rl.window7dResetAt;
            snapshot.balanceText = rl.balanceText;
            snapshot.planType = rl.planType;
            snapshot.source = rl.planType ? `Codex 订阅 (${rl.planType})` : 'Codex 本地限额日志';
          }
        }
      }
      // If user set reference token limits for 5h / 7d / 30d, compute percentage when official pct unavailable
      if (snapshot.window5hUsedPct === undefined && cfg?.limit5hTokens && cfg.limit5hTokens > 0) {
        snapshot.window5hUsedPct = Math.min(100, Math.round((local.local5hTokens / cfg.limit5hTokens) * 100));
        snapshot.window5hRemainingPct = Math.max(0, 100 - snapshot.window5hUsedPct);
      }
      if (snapshot.window7dUsedPct === undefined && cfg?.limit7dTokens && cfg.limit7dTokens > 0) {
        snapshot.window7dUsedPct = Math.min(100, Math.round((local.local7dTokens / cfg.limit7dTokens) * 100));
        snapshot.window7dRemainingPct = Math.max(0, 100 - snapshot.window7dUsedPct);
      }
      if (cfg?.limit30dTokens && cfg.limit30dTokens > 0) {
        snapshot.window30dUsedPct = Math.min(100, Math.round((local.local30dTokens / cfg.limit30dTokens) * 100));
      }

      if (snapshot.window5hUsedPct !== undefined && snapshot.window5hRemainingPct === undefined) {
        snapshot.window5hRemainingPct = Math.max(0, 100 - snapshot.window5hUsedPct);
      }
      if (snapshot.window7dUsedPct !== undefined && snapshot.window7dRemainingPct === undefined) {
        snapshot.window7dRemainingPct = Math.max(0, 100 - snapshot.window7dUsedPct);
      }

      const maxPct = Math.max(
        snapshot.window5hUsedPct ?? 0,
        snapshot.window7dUsedPct ?? 0,
        snapshot.window30dUsedPct ?? 0
      );
      if (snapshot.health !== 'exhausted') {
        snapshot.health = maxPct >= 95 ? 'exhausted' : maxPct >= 80 ? 'tight' : 'healthy';
      }
    } else {
      const bal = await queryMeteredBalance(cliId, cfg);
      snapshot.balanceText = bal.balanceText;
      snapshot.balanceNumeric = bal.balanceNumeric;
      snapshot.currency = bal.currency;
      snapshot.source = bal.source;
      snapshot.error = bal.error;
      if (bal.balanceNumeric !== undefined) {
        snapshot.health =
          bal.balanceNumeric <= 0.1 ? 'exhausted' : bal.balanceNumeric < 2 ? 'tight' : 'healthy';
      } else {
        snapshot.health = 'unknown';
      }
    }

    const rtHit = this.runtimeExhausted.get(cliId);
    if (rtHit) {
      if (Date.now() < rtHit.until) {
        snapshot.health = 'exhausted';
        snapshot.error = rtHit.reason;
        snapshot.source = '运行时限额实时熔断';
      } else {
        this.runtimeExhausted.delete(cliId);
      }
    }

    this.cache.set(cliId, snapshot);
    return snapshot;
  }
}
