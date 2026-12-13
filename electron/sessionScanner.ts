import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CliId } from './store';

export type ResumeCapability = 'native' | 'history' | 'brief_only';

export interface ScannedSessionMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

export interface ScannedLocalSession {
  key: string;
  cliId: CliId;
  providerLabel: string;
  externalSessionId: string;
  cwd: string;
  projectGuessName: string;
  title: string;
  messageCount: number;
  updatedAt: string;
  filePath: string;
  resumeCapability: ResumeCapability;
  resumeSupported: boolean;
  artifactPaths?: string[];
}

export interface GitDirectorySnapshot {
  isGitRepo: boolean;
  branch: string;
  headCommit: string;
  dirtyCount: number;
  untrackedCount: number;
  hasConflicts: boolean;
  changedFiles: string[];
  recentCommits: Array<{ hash: string; date: string; subject: string }>;
}

export interface LocalProjectInspection {
  repoPath: string;
  projectName: string;
  techStack: string[];
  readmeSnippet: string;
  manifestSummary: string;
  git: GitDirectorySnapshot;
  sessions: ScannedLocalSession[];
}

export interface ExternalProjectCandidate {
  key: string;
  repoPath: string;
  projectName: string;
  providers: Array<{
    cliId: CliId;
    label: string;
    sessionCount: number;
    messageCount: number;
    resumeCapability: ResumeCapability;
  }>;
  totalSessions: number;
  totalMessages: number;
  latestUpdatedAt: string;
  git: GitDirectorySnapshot;
  sessions: ScannedLocalSession[];
}

export function normalizeFsPath(p: string): string {
  return (p || '').trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

/**
 * Redacts common API keys, bearer tokens, private key blocks and secret assignments
 * before showing previews or writing imported sessions into the Project Brain.
 */
export function redactSensitiveText(raw: string): { text: string; redactedCount: number } {
  if (!raw) return { text: '', redactedCount: 0 };
  let count = 0;
  let out = raw;

  const patterns: Array<[RegExp, string]> = [
    [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[已脱敏: PRIVATE_KEY]'],
    [/\b(sk-[A-Za-z0-9_-]{18,})\b/g, '[已脱敏: API_KEY]'],
    [/\b(sk-proj-[A-Za-z0-9_-]{18,})\b/g, '[已脱敏: API_KEY]'],
    [/\b(sk-ant-[A-Za-z0-9_-]{18,})\b/g, '[已脱敏: ANTHROPIC_KEY]'],
    [/\b(AIza[0-9A-Za-z_-]{28,})\b/g, '[已脱敏: GOOGLE_KEY]'],
    [/\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, '[已脱敏: GITHUB_TOKEN]'],
    [/\b(xox[baprs]-[A-Za-z0-9-]{16,})\b/g, '[已脱敏: SLACK_TOKEN]'],
    [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/gi, '$1[已脱敏: BEARER_TOKEN]'],
    [/((?:api[_-]?key|secret|password|passwd|access[_-]?token|refresh[_-]?token)\s*[:=]\s*["']?)[^\s"',;]{8,}/gi, '$1[已脱敏]'],
    [/([?&](?:token|mtoken|key|api_key|access_token)=)[^&\s"']{8,}/gi, '$1[已脱敏]']
  ];

  for (const [re, replacement] of patterns) {
    out = out.replace(re, (...args) => {
      count += 1;
      if (replacement.includes('$1')) {
        return replacement.replace('$1', String(args[1] || ''));
      }
      return replacement;
    });
  }

  return { text: out, redactedCount: count };
}

function walkFiles(dir: string, filterExt: string, maxDepth = 4, out: string[] = [], depth = 0): string[] {
  if (depth > maxDepth || !fs.existsSync(dir)) return out;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(full, filterExt, maxDepth, out, depth + 1);
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith(filterExt)) {
      out.push(full);
    }
  }
  return out;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === 'string') parts.push(obj.text);
        else if (typeof obj.content === 'string') parts.push(obj.content);
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

function cleanUserTitle(raw: string): string {
  const cleaned = raw
    .replace(/<[^>]+>[\s\S]*?<\/[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 68) || '本地历史对话';
}

function parseCodexFile(
  filePath: string,
  includeMessages: boolean,
  afterCursor = 0
): {
  meta: ScannedLocalSession | null;
  messages: ScannedSessionMessage[];
  totalMessages: number;
} {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    let sessionId = '';
    let cwd = '';
    let firstUserText = '';
    let updatedAt = fs.statSync(filePath).mtime.toISOString();
    let msgCount = 0;
    const messages: ScannedSessionMessage[] = [];

    for (const line of lines) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof obj.timestamp === 'string') updatedAt = obj.timestamp;
      if (obj.type === 'session_meta' && obj.payload && typeof obj.payload === 'object') {
        const p = obj.payload as Record<string, unknown>;
        if (typeof p.session_id === 'string') sessionId = p.session_id;
        else if (typeof p.id === 'string') sessionId = p.id;
        if (typeof p.cwd === 'string') cwd = p.cwd;
      } else if (obj.type === 'response_item' && obj.payload && typeof obj.payload === 'object') {
        const p = obj.payload as Record<string, unknown>;
        const role = p.role === 'user' ? 'user' : p.role === 'assistant' ? 'assistant' : null;
        if (!role) continue;
        const text = extractTextFromContent(p.content);
        if (!text) continue;
        if (
          role === 'user' &&
          (text.startsWith('<environment_context>') ||
            text.startsWith('# AGENTS.md') ||
            text.startsWith('<INSTRUCTIONS>'))
        ) {
          continue;
        }
        msgCount += 1;
        if (role === 'user' && !firstUserText) {
          firstUserText = text;
        }
        if (includeMessages && msgCount > afterCursor) {
          messages.push({
            role,
            content: text.slice(0, 10000),
            timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : updatedAt
          });
        }
      }
    }

    if (!sessionId || msgCount === 0) return { meta: null, messages: [], totalMessages: 0 };
    const guessName = cwd ? path.basename(cwd) || cwd : 'Codex 本地项目';
    return {
      meta: {
        key: `codex::${sessionId}`,
        cliId: 'codex',
        providerLabel: 'Codex (CLI / 官方客户端)',
        externalSessionId: sessionId,
        cwd,
        projectGuessName: guessName,
        title: cleanUserTitle(firstUserText),
        messageCount: msgCount,
        updatedAt,
        filePath,
        resumeCapability: 'native',
        resumeSupported: true
      },
      messages,
      totalMessages: msgCount
    };
  } catch {
    return { meta: null, messages: [], totalMessages: 0 };
  }
}

function parseClaudeFile(
  filePath: string,
  includeMessages: boolean,
  afterCursor = 0
): {
  meta: ScannedLocalSession | null;
  messages: ScannedSessionMessage[];
  totalMessages: number;
} {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    let sessionId = path.basename(filePath, '.jsonl');
    let cwd = '';
    let firstUserText = '';
    let updatedAt = fs.statSync(filePath).mtime.toISOString();
    let msgCount = 0;
    const messages: ScannedSessionMessage[] = [];

    for (const line of lines) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof obj.sessionId === 'string') sessionId = obj.sessionId;
      if (typeof obj.timestamp === 'string') updatedAt = obj.timestamp;
      if (typeof obj.cwd === 'string' && !cwd) cwd = obj.cwd;
      if (obj.attachment && typeof obj.attachment === 'object') {
        const snap = (obj.attachment as Record<string, unknown>).snapshot as
          | Record<string, unknown>
          | undefined;
        if (snap && typeof snap.workingDirectory === 'string' && !cwd) {
          cwd = snap.workingDirectory;
        }
      }

      if (obj.type === 'user' || obj.type === 'assistant') {
        const msg = obj.message as Record<string, unknown> | undefined;
        const text = extractTextFromContent(msg?.content ?? obj.content);
        if (!text) continue;
        msgCount += 1;
        if (obj.type === 'user' && !firstUserText) {
          firstUserText = text;
        }
        if (includeMessages && msgCount > afterCursor) {
          messages.push({
            role: obj.type === 'user' ? 'user' : 'assistant',
            content: text.slice(0, 10000),
            timestamp: typeof obj.timestamp === 'string' ? obj.timestamp : updatedAt
          });
        }
      }
    }

    if (msgCount === 0) return { meta: null, messages: [], totalMessages: 0 };
    if (!cwd) {
      const parentName = path.basename(path.dirname(filePath));
      const m = parentName.match(/^([A-Za-z])--(.+)$/);
      if (m) cwd = `${m[1].toUpperCase()}:\\${m[2].replace(/-/g, '\\')}`;
    }
    const guessName = cwd ? path.basename(cwd) || cwd : 'Claude 本地项目';
    return {
      meta: {
        key: `claude::${sessionId}`,
        cliId: 'claude',
        providerLabel: 'Claude Code',
        externalSessionId: sessionId,
        cwd,
        projectGuessName: guessName,
        title: cleanUserTitle(firstUserText),
        messageCount: msgCount,
        updatedAt,
        filePath,
        resumeCapability: 'native',
        resumeSupported: true
      },
      messages,
      totalMessages: msgCount
    };
  } catch {
    return { meta: null, messages: [], totalMessages: 0 };
  }
}

function findGitRootUpwards(startPath: string): string {
  try {
    let cur = fs.existsSync(startPath) && fs.statSync(startPath).isFile()
      ? path.dirname(startPath)
      : startPath;
    for (let depth = 0; depth < 6; depth++) {
      if (!cur) break;
      if (fs.existsSync(path.join(cur, '.git'))) return cur;
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  } catch {
    // ignore
  }
  return '';
}

function inferWorkspaceFromAntigravityLines(lines: string[]): string {
  const counts = new Map<string, number>();
  const record = (rawPath: string) => {
    const clean = rawPath.replace(/[\\/]+$/, '');
    if (!clean || clean.length < 4) return;
    if (/\\\.gemini\\|AppData\\Local|AppData\\Roaming|Windows\\|Program Files/i.test(clean)) return;
    try {
      if (!fs.existsSync(clean)) return;
      const root = findGitRootUpwards(clean);
      const target = root || (fs.statSync(clean).isDirectory() ? clean : path.dirname(clean));
      if (!target || target.length <= 3) return;
      counts.set(target, (counts.get(target) || 0) + 1);
    } catch {
      // ignore
    }
  };

  const sample = lines.length <= 160 ? lines : [...lines.slice(0, 80), ...lines.slice(-80)];
  for (const line of sample) {
    // Match Windows drive paths or file:/// URIs in tool arguments & user requests
    const winMatches = line.match(/[A-Za-z]:(?:\\\\|\\|\/)[^\s"'<>|?*`[\](),;]{2,140}/g);
    if (winMatches) {
      for (const m of winMatches.slice(0, 6)) {
        record(m.replace(/\\\\/g, '\\').replace(/\//g, '\\'));
      }
    }
  }

  let best = '';
  let bestScore = 0;
  for (const [dir, score] of counts.entries()) {
    if (score > bestScore) {
      bestScore = score;
      best = dir;
    }
  }
  return best;
}

function extractAntigravityUserText(raw: string): string {
  const reqMatch = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (reqMatch && reqMatch[1]) return reqMatch[1].trim();
  const stripped = raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, '')
    .trim();
  return stripped;
}

function parseAntigravityFile(
  filePath: string,
  includeMessages: boolean,
  afterCursor = 0
): {
  meta: ScannedLocalSession | null;
  messages: ScannedSessionMessage[];
  totalMessages: number;
} {
  try {
    // Expected path: ~/.gemini/antigravity/brain/<convId>/.system_generated/logs/transcript.jsonl
    const convDir = path.resolve(path.dirname(filePath), '..', '..');
    const sessionId = path.basename(convDir);
    if (!/^[0-9a-f-]{8,}$/i.test(sessionId)) return { meta: null, messages: [], totalMessages: 0 };

    const stat = fs.statSync(filePath);
    // Avoid freezing on massive multi-hundred-MB debug logs during metadata scan
    if (!includeMessages && stat.size > 32 * 1024 * 1024) {
      return { meta: null, messages: [], totalMessages: 0 };
    }

    const raw = fs.readFileSync(filePath, 'utf-8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    let firstUserText = '';
    let updatedAt = stat.mtime.toISOString();
    let msgCount = 0;
    let hasExplicitUser = false;
    const messages: ScannedSessionMessage[] = [];

    for (const line of lines) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof obj.created_at === 'string') updatedAt = obj.created_at;
      const src = String(obj.source || '');
      const typ = String(obj.type || '');
      if (src === 'USER_EXPLICIT' && typ === 'USER_INPUT') {
        const text = extractAntigravityUserText(String(obj.content || ''));
        if (!text) continue;
        hasExplicitUser = true;
        msgCount += 1;
        if (!firstUserText) firstUserText = text;
        if (includeMessages && msgCount > afterCursor) {
          messages.push({
            role: 'user',
            content: text.slice(0, 10000),
            timestamp: typeof obj.created_at === 'string' ? obj.created_at : updatedAt
          });
        }
      } else if (src === 'MODEL' && typ === 'PLANNER_RESPONSE') {
        const text = String(obj.content || '').trim();
        if (!text) continue;
        msgCount += 1;
        if (includeMessages && msgCount > afterCursor) {
          messages.push({
            role: 'assistant',
            content: text.slice(0, 10000),
            timestamp: typeof obj.created_at === 'string' ? obj.created_at : updatedAt
          });
        }
      }
    }

    // Skip subagent-only logs that never had an explicit user turn
    if (!hasExplicitUser || msgCount === 0) return { meta: null, messages: [], totalMessages: 0 };

    const cwd = inferWorkspaceFromAntigravityLines(lines);
    let artifactPaths: string[] = [];
    try {
      artifactPaths = fs
        .readdirSync(convDir, { withFileTypes: true })
        .filter((ent) => ent.isFile() && /\.(?:md|txt)$/i.test(ent.name))
        .map((ent) => path.join(convDir, ent.name))
        .slice(0, 12);
    } catch {
      artifactPaths = [];
    }

    const guessName = cwd ? path.basename(cwd) || cwd : 'Antigravity 对话项目';
    return {
      meta: {
        key: `antigravity::${sessionId}`,
        cliId: 'antigravity',
        providerLabel: 'Antigravity (IDE / Brain)',
        externalSessionId: sessionId,
        cwd,
        projectGuessName: guessName,
        title: cleanUserTitle(firstUserText),
        messageCount: msgCount,
        updatedAt,
        filePath,
        resumeCapability: 'history',
        resumeSupported: false,
        artifactPaths
      },
      messages,
      totalMessages: msgCount
    };
  } catch {
    return { meta: null, messages: [], totalMessages: 0 };
  }
}

function matchesPathFilter(sessionCwd: string, normFilter: string): boolean {
  if (!normFilter) return true;
  if (!sessionCwd) return false;
  const norm = normalizeFsPath(sessionCwd);
  return norm === normFilter || norm.startsWith(`${normFilter}\\`);
}

export function scanLocalCliSessions(
  filterRepoPath?: string,
  options?: { providers?: string[]; excludeSessionIds?: Set<string> | string[]; limit?: number }
): ScannedLocalSession[] {
  const home = os.homedir();
  const normFilter = filterRepoPath ? normalizeFsPath(filterRepoPath) : '';
  const excluded = new Set(options?.excludeSessionIds ? Array.from(options.excludeSessionIds) : []);
  const all: ScannedLocalSession[] = [];

  // 1. Codex sessions (~/.codex/sessions/**/*.jsonl) — shared by Codex CLI & Codex Desktop GUI
  const codexDir = path.join(home, '.codex', 'sessions');
  const codexFiles = options?.providers && !options.providers.includes('codex') ? [] : walkFiles(codexDir, '.jsonl', 4)
    .map((f) => ({ f, mtime: fs.statSync(f).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 100);

  for (const { f } of codexFiles) {
    const { meta } = parseCodexFile(f, false);
    if (!meta || excluded.has(meta.externalSessionId)) continue;
    if (!matchesPathFilter(meta.cwd, normFilter)) continue;
    all.push(meta);
  }

  // 2. Claude Code sessions (~/.claude/projects/**/*.jsonl)
  const claudeDir = path.join(home, '.claude', 'projects');
  const claudeFiles = options?.providers && !options.providers.includes('claude') ? [] : walkFiles(claudeDir, '.jsonl', 3)
    .map((f) => ({ f, mtime: fs.statSync(f).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 100);

  for (const { f } of claudeFiles) {
    const { meta } = parseClaudeFile(f, false);
    if (!meta || excluded.has(meta.externalSessionId)) continue;
    if (!matchesPathFilter(meta.cwd, normFilter)) continue;
    all.push(meta);
  }

  // 3. Antigravity Brain transcripts (~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl)
  const agBrainDir = path.join(home, '.gemini', 'antigravity', 'brain');
  if ((!options?.providers || options.providers.includes('antigravity')) && fs.existsSync(agBrainDir)) {
    try {
      const convDirs = fs
        .readdirSync(agBrainDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^[0-9a-f-]{8,}$/i.test(d.name))
        .map((d) => {
          const tr = path.join(agBrainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
          return { tr, exists: fs.existsSync(tr), mtime: fs.existsSync(tr) ? fs.statSync(tr).mtimeMs : 0 };
        })
        .filter((x) => x.exists)
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 60);

      for (const { tr } of convDirs) {
        const { meta } = parseAntigravityFile(tr, false);
        if (!meta || excluded.has(meta.externalSessionId)) continue;
        if (!matchesPathFilter(meta.cwd, normFilter)) continue;
        all.push(meta);
      }
    } catch {
      // ignore unreadable brain dir
    }
  }

  const limit = options?.limit || 90;
  return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}

export function readLocalCliSessionMessages(
  cliId: CliId,
  filePath: string,
  options?: { afterCursor?: number; redact?: boolean }
): {
  meta: ScannedLocalSession | null;
  messages: ScannedSessionMessage[];
  totalMessages: number;
  redactedCount: number;
} {
  if (!filePath || !fs.existsSync(filePath)) {
    return { meta: null, messages: [], totalMessages: 0, redactedCount: 0 };
  }
  const afterCursor = options?.afterCursor || 0;
  const raw =
    cliId === 'codex'
      ? parseCodexFile(filePath, true, afterCursor)
      : cliId === 'claude'
        ? parseClaudeFile(filePath, true, afterCursor)
        : cliId === 'antigravity'
          ? parseAntigravityFile(filePath, true, afterCursor)
          : { meta: null, messages: [], totalMessages: 0 };

  if (!options?.redact) {
    return { ...raw, redactedCount: 0 };
  }

  let redactedCount = 0;
  const messages = raw.messages.map((m) => {
    const r = redactSensitiveText(m.content);
    redactedCount += r.redactedCount;
    return { ...m, content: r.text };
  });
  return { meta: raw.meta, messages, totalMessages: raw.totalMessages, redactedCount };
}

export function inspectGitDirectory(repoPath: string): GitDirectorySnapshot {
  const empty: GitDirectorySnapshot = {
    isGitRepo: false,
    branch: '',
    headCommit: '',
    dirtyCount: 0,
    untrackedCount: 0,
    hasConflicts: false,
    changedFiles: [],
    recentCommits: []
  };
  if (!repoPath || !fs.existsSync(repoPath)) return empty;
  const runGit = (args: string[]): string => {
    try {
      return execFileSync('git', args, {
        cwd: repoPath,
        encoding: 'utf-8',
        timeout: 4000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
    } catch {
      return '';
    }
  };

  if (runGit(['rev-parse', '--is-inside-work-tree']) !== 'true') return empty;

  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']) || 'HEAD';
  const headCommit = runGit(['rev-parse', '--short', 'HEAD']);
  const porcelain = runGit(['-c', 'core.quotePath=false', 'status', '--porcelain']);
  const statusLines = porcelain ? porcelain.split(/\r?\n/).filter(Boolean) : [];
  let dirtyCount = 0;
  let untrackedCount = 0;
  let hasConflicts = false;
  const changedFiles: string[] = [];

  for (const line of statusLines) {
    const code = line.slice(0, 2);
    const file = line.slice(3).trim();
    if (file) changedFiles.push(file);
    if (code === '??') untrackedCount += 1;
    else dirtyCount += 1;
    if (/^(?:UU|AA|DD|AU|UA|DU|UD)$/.test(code)) hasConflicts = true;
  }

  const logOut = runGit(['log', '-n', '10', '--pretty=format:%h|%cs|%s']);
  const recentCommits = logOut
    ? logOut
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [hash, date, ...rest] = line.split('|');
          return { hash: hash || '', date: date || '', subject: rest.join('|') || '' };
        })
    : [];

  return {
    isGitRepo: true,
    branch,
    headCommit,
    dirtyCount,
    untrackedCount,
    hasConflicts,
    changedFiles: changedFiles.slice(0, 40),
    recentCommits
  };
}

export function inspectLocalProjectDirectory(
  repoPath: string,
  options?: { excludeSessionIds?: Set<string> | string[] }
): LocalProjectInspection {
  const cleanPath = path.resolve(repoPath);
  const projectName = path.basename(cleanPath) || cleanPath;
  const git = inspectGitDirectory(cleanPath);
  const techStack: string[] = [];
  const manifestLines: string[] = [];

  const pkgPath = path.join(cleanPath, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
        name?: string;
        version?: string;
        description?: string;
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      techStack.push('Node.js');
      if (allDeps.typescript) techStack.push('TypeScript');
      if (allDeps.react) techStack.push('React');
      if (allDeps.vue) techStack.push('Vue');
      if (allDeps.next) techStack.push('Next.js');
      if (allDeps.electron) techStack.push('Electron');
      if (allDeps['@capacitor/core']) techStack.push('Capacitor');
      if (allDeps.tailwindcss) techStack.push('Tailwind CSS');
      if (allDeps.vite) techStack.push('Vite');
      if (pkg.name) manifestLines.push(`package: ${pkg.name}${pkg.version ? `@${pkg.version}` : ''}`);
      if (pkg.description) manifestLines.push(`description: ${pkg.description}`);
      if (pkg.scripts) {
        const keys = Object.keys(pkg.scripts).slice(0, 10);
        if (keys.length > 0) manifestLines.push(`scripts: ${keys.join(', ')}`);
      }
    } catch {
      // ignore invalid package.json
    }
  }
  if (fs.existsSync(path.join(cleanPath, 'pyproject.toml')) || fs.existsSync(path.join(cleanPath, 'requirements.txt'))) {
    techStack.push('Python');
  }
  if (fs.existsSync(path.join(cleanPath, 'Cargo.toml'))) techStack.push('Rust');
  if (fs.existsSync(path.join(cleanPath, 'go.mod'))) techStack.push('Go');
  if (fs.existsSync(path.join(cleanPath, 'pom.xml')) || fs.existsSync(path.join(cleanPath, 'build.gradle'))) {
    techStack.push('Java / Gradle');
  }

  let readmeSnippet = '';
  for (const name of ['README_zh.md', 'README.md', 'readme.md']) {
    const rp = path.join(cleanPath, name);
    if (fs.existsSync(rp)) {
      try {
        readmeSnippet = fs.readFileSync(rp, 'utf-8').slice(0, 2600).trim();
        break;
      } catch {
        // ignore
      }
    }
  }

  const sessions = scanLocalCliSessions(cleanPath, {
    excludeSessionIds: options?.excludeSessionIds,
    limit: 60
  });

  return {
    repoPath: cleanPath,
    projectName,
    techStack: Array.from(new Set(techStack)),
    readmeSnippet,
    manifestSummary: manifestLines.join('\n'),
    git,
    sessions
  };
}

/**
 * Aggregates discovered external Codex / Claude / Antigravity sessions by project directory,
 * giving the user a clean project-centric onboarding catalog.
 */
export function scanExternalProjectCandidates(options?: {
  excludeSessionIds?: Set<string> | string[];
}): ExternalProjectCandidate[] {
  const sessions = scanLocalCliSessions(undefined, {
    excludeSessionIds: options?.excludeSessionIds,
    limit: 120
  });
  const byDir = new Map<string, { repoPath: string; sessions: ScannedLocalSession[] }>();

  for (const s of sessions) {
    if (!s.cwd || !fs.existsSync(s.cwd)) continue;
    const norm = normalizeFsPath(s.cwd);
    const existing = byDir.get(norm);
    if (existing) {
      existing.sessions.push(s);
    } else {
      byDir.set(norm, { repoPath: s.cwd, sessions: [s] });
    }
  }

  const results: ExternalProjectCandidate[] = [];
  for (const [norm, bucket] of byDir.entries()) {
    const sorted = bucket.sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const provMap = new Map<
      string,
      { cliId: CliId; label: string; sessionCount: number; messageCount: number; resumeCapability: ResumeCapability }
    >();
    let totalMessages = 0;
    for (const s of sorted) {
      totalMessages += s.messageCount;
      const cur = provMap.get(s.cliId);
      if (cur) {
        cur.sessionCount += 1;
        cur.messageCount += s.messageCount;
      } else {
        provMap.set(s.cliId, {
          cliId: s.cliId,
          label: s.providerLabel,
          sessionCount: 1,
          messageCount: s.messageCount,
          resumeCapability: s.resumeCapability
        });
      }
    }
    const git = inspectGitDirectory(bucket.repoPath);
    results.push({
      key: norm,
      repoPath: bucket.repoPath,
      projectName: path.basename(bucket.repoPath) || bucket.repoPath,
      providers: Array.from(provMap.values()),
      totalSessions: sorted.length,
      totalMessages,
      latestUpdatedAt: sorted[0]?.updatedAt || new Date().toISOString(),
      git,
      sessions: sorted
    });
  }

  return results.sort((a, b) => b.latestUpdatedAt.localeCompare(a.latestUpdatedAt)).slice(0, 30);
}
