export type EngineFailureCategory =
  | 'engine-quota'
  | 'auth'
  | 'engine-rate-limit'
  | 'engine-backend'
  | 'engine-settings'
  | 'engine-content-policy'
  | 'engine-timeout'
  | 'engine-busy'
  | 'engine-incomplete'
  | 'engine-cli'
  | 'write-permission'
  | 'session-state'
  | 'unknown';

export interface ClassifiedEngineFailure {
  category: EngineFailureCategory;
  /** True when the failure is specific to this engine/account and switching to another healthy CLI is safe. */
  switchable: boolean;
  /** True when retrying the same engine after a brief wait may succeed. */
  retryable: boolean;
  /** True when bound external session ID is stale and can fall back cleanly to a fresh session. */
  isStaleSession: boolean;
  /** Short one-line raw reason extracted from CLI output. */
  reasonLine: string;
  /** Actionable Chinese user-facing summary. */
  userSummary: string;
  /** Raw reset hint text if extracted (e.g. "resets in 2h 30m"). */
  resetHint?: string;
  /** Parsed absolute reset epoch ms if determinable. */
  resetAtMs?: number;
  /** Suggested cooldown duration in ms when marking engine_health. */
  cooldownMs?: number;
}

/** Engine failures that call for switching to another healthy CLI rather than failing the ticket. */
export const SWITCHABLE_ENGINE_CATEGORIES: ReadonlySet<EngineFailureCategory> = new Set([
  'engine-quota',
  'auth',
  'engine-rate-limit',
  'engine-backend',
  'engine-cli'
]);

export const DEFAULT_ENGINE_COOLDOWN_MS: Partial<Record<EngineFailureCategory, number>> = {
  'engine-quota': 60 * 60_000,
  'engine-rate-limit': 2 * 60_000,
  'engine-backend': 2 * 60_000,
  'engine-cli': 2 * 60_000
};

/**
 * Strips appended MCP startup warnings (e.g. a broken MCP server returning 401)
 * before classifying the underlying CLI engine failure.
 */
export function stripMcpStartupWarnings(raw: string): string {
  const s = String(raw || '');
  const idx = s.search(/⚠️?\s*MCP startup warnings?:/iu);
  return idx >= 0 ? s.slice(0, idx) : s;
}

export function extractQuotaResetHint(raw: string): string | undefined {
  const text = stripMcpStartupWarnings(raw).replace(/\s+/g, ' ').trim();
  const en = text.match(/\b(?:resets?|will reset|try again|retry|wait)\s+(?:in|at|on)\s+([^.;\n]{1,96})/i);
  if (en?.[0]) return en[0].trim();
  const zhRel = text.match(/(\d+(?:\.\d+)?\s*(?:小时|分钟|秒)(?:\s*\d+\s*(?:分钟|分))?\s*(?:后|内)\s*(?:重置|恢复|重试)?)/);
  if (zhRel?.[1]) return zhRel[1].trim();
  const zhClock = text.match(/((?:今天|明天)?\s*\d{1,2}\s*(?:[:：]\s*\d{2}|点半|点(?:\d{1,2}分)?)\s*(?:重置|恢复))/);
  if (zhClock?.[1]) return zhClock[1].trim();
  return undefined;
}

/**
 * Parses reset hints like "resets at 5pm", "resets in 2h 30m", "17:00", "2小时30分钟后"
 * into an epoch millisecond timestamp. Returns undefined when ambiguous.
 */
export function parseResetHint(hint: string | undefined, now = Date.now()): number | undefined {
  if (!hint) return undefined;
  const text = hint.toLowerCase().trim();

  // Relative durations: "in 2h 30m", "15 minutes", "2小时30分钟后"
  const relative = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?|s|sec|secs|seconds?|小时|分钟|分|秒)/g)];
  if ((/\bin\b|后|内|retry|wait|try again/.test(text) || relative.length >= 1) && relative.length > 0 && !/:\d{2}/.test(text) && !/\b(?:am|pm)\b/.test(text) && !/点/.test(text)) {
    let ms = 0;
    for (const m of relative) {
      const n = Number(m[1]);
      const unit = m[2];
      if (!Number.isFinite(n) || n <= 0) continue;
      if (/^(?:h|hr|hrs|hour|hours|小时)$/.test(unit)) ms += n * 3_600_000;
      else if (/^(?:m|min|mins|minute|minutes|分钟|分)$/.test(unit)) ms += n * 60_000;
      else ms += n * 1000;
    }
    if (ms > 0 && ms <= 7 * 86_400_000) {
      return now + Math.max(45_000, Math.round(ms));
    }
  }

  // Clock time: "at 5pm", "at 17:30", "18点重置", "18点半恢复"
  const halfZh = /(\d{1,2})\s*点半/.exec(text);
  const clock = halfZh
    ? [halfZh[0], halfZh[1], '30', undefined]
    : /(\d{1,2})(?:[:：](\d{2})|\s*点(?:\s*(\d{1,2})\s*分?)?)?\s*(am|pm)?/.exec(text);
  if (!clock || !/\bat\b|[:：]|am|pm|点/.test(text)) return undefined;
  let hour = Number(clock[1]);
  const minute = Number(clock[2] ?? clock[3] ?? 0);
  const mer = clock[4];
  if (mer === 'pm' && hour < 12) hour += 12;
  if (mer === 'am' && hour === 12) hour = 0;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return undefined;
  }
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

export function isStaleSessionError(raw: string): boolean {
  const text = stripMcpStartupWarnings(raw).toLowerCase();
  return (
    text.includes('no conversation found') ||
    text.includes('session id not found') ||
    text.includes('no such session') ||
    text.includes('conversation not found') ||
    text.includes('failed to resume session')
  );
}

const NAMED_ENGINE_RE = /(?:^|[^a-z0-9_./-])(?:codex|claude|kimi|deepseek|dsh|antigravity|agy|opencode|gemini|qwen|pi)(?=$|[^a-z0-9_./-])/;
const ENGINE_RUNTIME_RE =
  /\b(?:runtime|process|spawn|adapter|binary|cli|app-server|startup|start|starting|transport|stream|session|turn|exited|exit code|enoent)\b/;
const ENGINE_FAILURE_RE = /\b(?:failed|failure|error|crash|crashed|timeout|timed out|disconnected)\b/;

function pickReasonLine(tail: string, pattern: RegExp, fallback: string): string {
  const found = tail
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && pattern.test(l));
  return (found || fallback).slice(0, 200);
}

export function classifyEngineFailure(
  output: string,
  exitCode?: number | null,
  now = Date.now()
): ClassifiedEngineFailure {
  const cleanFull = stripMcpStartupWarnings(output || '');
  // Avoid false positives when a CLI succeeded cleanly with substantial normal output
  // that merely discusses "rate limit" or "401" in generated code/prose.
  if (exitCode === 0 && cleanFull.trim().length > 520) {
    return {
      category: 'unknown',
      switchable: false,
      retryable: false,
      isStaleSession: false,
      reasonLine: '',
      userSummary: ''
    };
  }

  const tail = cleanFull.slice(-4500);
  const text = tail.toLowerCase();
  const hasEngineSignal = NAMED_ENGINE_RE.test(text);
  const resetHint = extractQuotaResetHint(tail);
  const resetAtMs = parseResetHint(resetHint, now);

  // 1. Settings / unsupported model or effort (check before generic errors)
  const settingsRe =
    /not supported when using codex with a chatgpt account|invalid model selection|antigravity_preset_(?:catalog_)?unavailable|does not support effort|model.*(?:not found|not supported|unsupported|does not exist|not available)|unsupported model|unknown model|invalid_thinking_level|model_not_found|该岗位模型已不在当前模型池/i;
  if (settingsRe.test(tail)) {
    const reasonLine = pickReasonLine(tail, settingsRe, '所选模型或推理强度不被当前 CLI/账号支持');
    return {
      category: 'engine-settings',
      switchable: false,
      retryable: false,
      isStaleSession: false,
      reasonLine,
      userSummary: `所选模型或思考强度不被当前 CLI 账号支持（${reasonLine}）。请更换该岗位模型或恢复默认后重试。`
    };
  }

  // 2. Quota / billing exhaustion (check BEFORE auth because some providers wrap quota in 403/auth wording)
  const quotaRe =
    /(?:you've hit your usage limit|you've hit your limit|you've hit your fast limit|you've hit your monthly spend limit|you've reached your usage limit|you've reached your 5-hour usage limit|quota exceeded|exceeded your current quota|usage[_ ]limit(?:[_ ]exceeded| reached)?|spend limit reached|usagelimitexceeded|quota will reset|purchase extra usage|insufficient[_ ]quota|billing hard limit|credit balance is too low|\binsufficient[\s_-]+(?:quota|balance|credits?)\b|\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b|\bout[\s_-]+of[\s_-]+(?:credits?|budget)\b|额度已用完|额度不足|余额不足|达到.*(?:使用|调用)?限额)/i;
  if (quotaRe.test(tail) || (hasEngineSignal && (text.includes('payment required') || /\b402\b/.test(text)))) {
    const reasonLine = pickReasonLine(tail, /quota|limit|balance|credit|402|payment|额度|余额|限额/i, '账户额度已耗尽');
    const cooldownMs = resetAtMs ? Math.max(60_000, resetAtMs - now) : DEFAULT_ENGINE_COOLDOWN_MS['engine-quota'];
    return {
      category: 'engine-quota',
      switchable: true,
      retryable: false,
      isStaleSession: false,
      reasonLine,
      userSummary: `当前 CLI 额度已用完（${reasonLine}）。系统将尝试自动改派其他可用 CLI，或在额度恢复后自动续跑。`,
      resetHint,
      resetAtMs,
      cooldownMs
    };
  }

  // 3. Transient rate limit (429 / too many requests / resource_exhausted)
  const rateLimitRe =
    /(?:\bapi(?:_| )error(?:_| )status\s*[:=]\s*429\b|\bapi error\s*:\s*429\b|\brate[\s_-]*limit[\s_-]*(?:exceeded|reached)\b|\b429\s+too many requests\b|resource[_ ]exhausted|触发限流)/i;
  if (
    rateLimitRe.test(tail) ||
    (/\b429\b/.test(text) && /\b(?:rate limit(?:ed|ing)?|too many requests|resource[_ ]exhausted)\b/.test(text)) ||
    (hasEngineSignal && /\b(?:http\s*)?(?:status(?: code)?\s*[:=]?\s*)?429\b/.test(text))
  ) {
    const reasonLine = pickReasonLine(tail, /429|rate.?limit|too many|resource.?exhausted|限流/i, '触发平台频率限制 (429)');
    const cooldownMs = resetAtMs ? Math.max(45_000, Math.min(30 * 60_000, resetAtMs - now)) : DEFAULT_ENGINE_COOLDOWN_MS['engine-rate-limit'];
    return {
      category: 'engine-rate-limit',
      switchable: true,
      retryable: true,
      isStaleSession: false,
      reasonLine,
      userSummary: `当前 CLI 触发限流（${reasonLine}），已进入短暂冷却并尝试改派其他可用 CLI。`,
      resetHint,
      resetAtMs,
      cooldownMs
    };
  }

  // 4. Content / safety policy refusal (NEVER switch CLI to bypass safety!)
  const policyRe =
    /(?:content exists risk|responsibleai policy violation|\b(?:content|safety)[\s_-]*(?:filter|policy)[\s_-]*(?:blocked|violation|rejected|triggered)\b|\b(?:blocked|rejected)\b.{0,48}\b(?:content|safety)[\s_-]*(?:filter|policy)\b)/i;
  if (policyRe.test(tail) || (hasEngineSignal && /\b(?:content_filter|policy_violation)\b/.test(text))) {
    const reasonLine = pickReasonLine(tail, /policy|safety|content|risk|filter/i, '内容触发模型安全策略');
    return {
      category: 'engine-content-policy',
      switchable: false,
      retryable: false,
      isStaleSession: false,
      reasonLine,
      userSummary: `模型安全策略拒绝了本轮内容（${reasonLine}），系统不会自动绕过，请调整任务表述后重试。`
    };
  }

  // 5. Authentication / not logged in (word-bounded \b401\b avoids matching "84012 tokens")
  const authRe =
    /(?:not logged in|unauthorized|unauthorised|missing bearer|please run \/login|login required|authentication required|authentication failed|not logged into antigravity|failed to authenticate|authentication_error|invalid authentication credentials|invalid api key|incorrect api key|\b401\b|未登录|登录已过期|登录失效)/i;
  if (authRe.test(tail)) {
    const reasonLine = pickReasonLine(tail, authRe, 'CLI 未登录或凭据已失效');
    return {
      category: 'auth',
      switchable: true,
      retryable: false,
      isStaleSession: false,
      reasonLine,
      userSummary: `当前 CLI 未登录或授权已失效（${reasonLine}）。请重新登录该 CLI；系统将优先改派其他已登录 CLI 继续执行。`
    };
  }

  // 6. Backend transient outage / overloaded / Reconnecting N/M
  const backendRe =
    /(?:reconnecting\D{0,8}\d+\s*\/\s*\d+|api error:\s*529|api_error_status=529|selected model is at capacity|no capacity available for model|service unavailable|bad gateway|gateway timeout|\b502\b|\b503\b|\b504\b|overloaded)/i;
  if (
    backendRe.test(tail) &&
    (!text.includes('overloaded') || text.includes('api') || hasEngineSignal || /\b529\b/.test(text))
  ) {
    const reasonLine = pickReasonLine(tail, backendRe, '模型服务端暂时过载或断连');
    return {
      category: 'engine-backend',
      switchable: true,
      retryable: true,
      isStaleSession: false,
      reasonLine,
      userSummary: `模型服务端暂时过载或连接中断（${reasonLine}），可稍后重试或自动改派其他 CLI。`,
      cooldownMs: DEFAULT_ENGINE_COOLDOWN_MS['engine-backend']
    };
  }

  // 7. Write permission denied
  const permRe = /(?:read-only|write access denied|permission denied|write permission|eacces|eperm|项目只读)/i;
  if (permRe.test(tail)) {
    const reasonLine = pickReasonLine(tail, permRe, '工作区无写入权限');
    return {
      category: 'write-permission',
      switchable: false,
      retryable: false,
      isStaleSession: false,
      reasonLine,
      userSummary: `工作区写入权限受限（${reasonLine}），请检查目录权限或项目只读策略。`
    };
  }

  // 8. Timeout
  const timeoutRe = /(?:\bturn (?:timed out|became inactive) after \d+\s*minute|timed out|timeout exceeded|etimedout|执行超时)/i;
  if (timeoutRe.test(tail)) {
    const reasonLine = pickReasonLine(tail, timeoutRe, 'CLI 执行超时');
    return {
      category: 'engine-timeout',
      switchable: false,
      retryable: false,
      isStaleSession: false,
      reasonLine,
      userSummary: `单轮执行超时（${reasonLine}）。请先检查工作区是否已有阶段性产物，再决定拆分任务或继续执行。`
    };
  }

  // 9. Busy / locked thread
  const busyRe = /(?:already has an in-flight turn|already has an active writer|background task.*still running|session_busy|原生会话正在执行其他任务)/i;
  if (busyRe.test(tail)) {
    const reasonLine = pickReasonLine(tail, busyRe, '当前会话正忙');
    return {
      category: 'engine-busy',
      switchable: false,
      retryable: true,
      isStaleSession: false,
      reasonLine,
      userSummary: `目标会话正在处理其他任务（${reasonLine}），请等待当前轮次结束后重试。`
    };
  }

  // 10. Stale session binding
  if (isStaleSessionError(tail)) {
    const reasonLine = pickReasonLine(tail, /session|conversation/i, '绑定的外部会话已不存在');
    return {
      category: 'session-state',
      switchable: false,
      retryable: true,
      isStaleSession: true,
      reasonLine,
      userSummary: `绑定的历史原生会话已失效（${reasonLine}），可切换为基于项目知识库的新会话继续。`
    };
  }

  // 11. Incomplete / interrupted
  if (/(?:interrupted|aborted|unexpected end of stream|acp session closed|econnreset)/i.test(tail)) {
    const reasonLine = pickReasonLine(tail, /interrupted|aborted|closed|econnreset|stream/i, '执行流意外中断');
    return {
      category: 'engine-incomplete',
      switchable: false,
      retryable: false,
      isStaleSession: false,
      reasonLine,
      userSummary: `执行过程意外中断（${reasonLine}），为避免重复副作用未自动重放，请先核对工作区改动再继续。`
    };
  }

  // 12. Missing binary / CLI runtime crash
  if (
    text.includes('未在系统 path 检测到命令') ||
    text.includes('enoent') ||
    text.includes('acp 启动失败') ||
    text.includes('turn.failed') ||
    (hasEngineSignal && (ENGINE_RUNTIME_RE.test(text) || ENGINE_FAILURE_RE.test(text)))
  ) {
    const reasonLine = pickReasonLine(tail, /enoent|未在系统 path|启动失败|error|failed|crash|exit/i, 'CLI 进程启动或运行异常');
    return {
      category: 'engine-cli',
      switchable: true,
      retryable: true,
      isStaleSession: false,
      reasonLine,
      userSummary: `CLI 进程运行异常（${reasonLine}），已记入短暂冷却并尝试改派其他可用 CLI。`,
      cooldownMs: DEFAULT_ENGINE_COOLDOWN_MS['engine-cli']
    };
  }

  const fallbackLine =
    tail
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-1)[0] || (exitCode != null ? `退出码 ${exitCode}` : '未知错误');

  return {
    category: 'unknown',
    switchable: false,
    retryable: true,
    isStaleSession: false,
    reasonLine: fallbackLine.slice(0, 200),
    userSummary: `任务执行遇到异常（${fallbackLine.slice(0, 140)}），请检查详细输出后决定重试或调整要求。`
  };
}
