// Pure TypeScript Kettu format:2 Workflow YAML parser, strict validator, graph checker,
// WorkflowDraft types, and curated built-in catalog. Zero Node.js dependencies.

export type WorkflowStepMode = 'auto' | 'input' | 'collab' | 'review';
export type WorkflowStepOutput = 'note' | 'document';
export type WorkflowStepPermissionCap = 'read-only' | 'ask' | 'accept-edits' | 'auto';

export const WORKFLOW_STEP_MODES: readonly WorkflowStepMode[] = ['auto', 'input', 'collab', 'review'];
export const WORKFLOW_PERMISSION_CAPS: readonly WorkflowStepPermissionCap[] = [
  'read-only',
  'ask',
  'accept-edits',
  'auto'
];

export const WORKFLOW_PERMISSION_RANK: Record<WorkflowStepPermissionCap, number> = {
  'read-only': 1,
  ask: 2,
  'accept-edits': 3,
  auto: 4
};

export function mapRequestedPermissionToWorkflowCap(requested?: string): WorkflowStepPermissionCap {
  if (requested === 'read-only') return 'read-only';
  if (requested === 'ask_review' || requested === 'ask') return 'ask';
  if (requested === 'default' || requested === 'accept-edits') return 'accept-edits';
  return 'auto';
}

/** Compute the narrow-only permission ceiling for a step: min(templateStepCap, requestedPermissionCap). */
export function resolveStepPermissionCeiling(
  step: WorkflowStepDef,
  requestedPermission?: string
): WorkflowStepPermissionCap {
  const tplCap: WorkflowStepPermissionCap = step.options?.permission || 'auto';
  const reqCap = mapRequestedPermissionToWorkflowCap(requestedPermission);
  return WORKFLOW_PERMISSION_RANK[tplCap] <= WORKFLOW_PERMISSION_RANK[reqCap] ? tplCap : reqCap;
}

/** Serialize a ParsedWorkflowSpec (merged with optional approved stepBindings) back into valid format:2 YAML with full field fidelity. */
export function serializeWorkflowSpecToYaml(
  spec: ParsedWorkflowSpec,
  stepBindings?: Record<string, WorkflowStepBinding>
): string {
  const esc = (s: string) =>
    /[:#,\n"'[\]{}]|^\s|\s$/.test(s) ? JSON.stringify(s) : s;
  const lines: string[] = [
    `format: ${spec.format}`,
    `name: ${esc(spec.name)}`
  ];
  if (spec.short_name) lines.push(`short_name: ${esc(spec.short_name)}`);
  if (spec.description) lines.push(`description: ${esc(spec.description)}`);
  if (spec.when) lines.push(`when: ${esc(spec.when)}`);
  if (spec.category) lines.push(`category: ${esc(spec.category)}`);
  if (spec.limits && (spec.limits.send_back !== undefined || spec.limits.max_rounds !== undefined || spec.limits.max_minutes !== undefined)) {
    lines.push('limits:');
    if (spec.limits.send_back !== undefined) lines.push(`  send_back: ${spec.limits.send_back}`);
    if (spec.limits.max_rounds !== undefined) lines.push(`  max_rounds: ${spec.limits.max_rounds}`);
    if (spec.limits.max_minutes !== undefined) lines.push(`  max_minutes: ${spec.limits.max_minutes}`);
  }
  lines.push('steps:');
  for (const step of spec.steps) {
    const binding = stepBindings?.[step.id];
    const effectivePrompt = binding?.promptOverride?.trim() || step.prompt;
    const effectivePerm = binding?.permission || step.options?.permission;
    lines.push(`  - id: ${step.id}`);
    lines.push(`    name: ${esc(step.name)}`);
    if (step.prefix) lines.push(`    prefix: ${esc(step.prefix)}`);
    lines.push(`    mode: ${step.mode}`);
    if (step.output) lines.push(`    output: ${step.output}`);
    if (effectivePrompt) {
      lines.push('    prompt: |');
      for (const pl of effectivePrompt.split(/\r?\n/)) {
        lines.push(`      ${pl}`);
      }
    }
    if (step.input) {
      lines.push('    input:');
      if (step.input.placeholder) lines.push(`      placeholder: ${esc(step.input.placeholder)}`);
      if (step.input.allow_attachments !== undefined) {
        lines.push(`      allow_attachments: ${step.input.allow_attachments}`);
      }
      if (step.input.required !== undefined) {
        lines.push(`      required: ${step.input.required}`);
      }
      if (step.input.choices?.length) {
        lines.push(`      choices: [${step.input.choices.map(esc).join(', ')}]`);
      }
    }
    if (step.next !== undefined) {
      if (Array.isArray(step.next)) {
        lines.push(`    next: [${step.next.map(esc).join(', ')}]`);
      } else {
        lines.push(`    next: ${esc(step.next)}`);
      }
    } else if (step.branches && step.branches.length > 0) {
      lines.push('    branches:');
      for (const b of step.branches) {
        lines.push(`      - label: ${esc(b.label)}`);
        if (b.to !== undefined) {
          lines.push(`        to: ${Array.isArray(b.to) ? `[${b.to.map(esc).join(', ')}]` : esc(b.to)}`);
        }
        if (b.end) lines.push(`        end: ${b.end}`);
        if (b.limit !== undefined) lines.push(`        limit: ${b.limit}`);
      }
    }
    if (step.mode !== 'input') {
      const role = binding?.memberName || step.options?.role;
      const hasOpts = Boolean(
        role ||
          effectivePerm ||
          step.options?.review_of ||
          step.options?.allowed_paths?.length ||
          step.options?.model_hint ||
          step.options?.member ||
          step.options?.host ||
          step.options?.project
      );
      if (hasOpts) {
        lines.push('    options:');
        if (role) lines.push(`      role: ${esc(role)}`);
        if (step.options?.review_of) {
          const r = step.options.review_of;
          lines.push(`      review_of: ${Array.isArray(r) ? `[${r.map(esc).join(', ')}]` : esc(r)}`);
        }
        if (effectivePerm) lines.push(`      permission: ${effectivePerm}`);
        if (step.options?.allowed_paths?.length) {
          lines.push(`      allowed_paths: [${step.options.allowed_paths.map(esc).join(', ')}]`);
        }
        if (step.options?.model_hint) lines.push(`      model_hint: ${esc(step.options.model_hint)}`);
        if (step.options?.member) lines.push(`      member: ${esc(step.options.member)}`);
        if (step.options?.host) lines.push(`      host: ${esc(step.options.host)}`);
        if (step.options?.project) lines.push(`      project: ${esc(step.options.project)}`);
      }
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Check changed relative file paths against a step's allowed_paths whitelist; returns violating paths. */
export function checkAllowedPathsViolations(
  changedRelPaths: string[],
  allowedPaths?: string[]
): string[] {
  if (!allowedPaths || allowedPaths.length === 0 || changedRelPaths.length === 0) return [];
  const norm = (p: string) =>
    p
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/\/+$/, '');
  const prefixes = allowedPaths.map(norm).filter(Boolean);
  if (prefixes.length === 0) return [];
  const violations: string[] = [];
  for (const rel of changedRelPaths) {
    const n = norm(rel);
    if (!n) continue;
    const allowed = prefixes.some((pre) => n === pre || n.startsWith(`${pre}/`));
    if (!allowed) violations.push(n);
  }
  return violations;
}

/** Extract a Kettu format:2 YAML block from an AI reply (fenced ```yaml or raw format: 2). */
export function extractYamlFromAiReply(text: string): string | null {
  if (!text || typeof text !== 'string') return null;
  const fenced = /```(?:ya?ml)?\s*\r?\n([\s\S]*?)```/i.exec(text);
  if (fenced && fenced[1] && /steps\s*:/.test(fenced[1])) {
    return fenced[1].trim();
  }
  const idx = text.search(/^format\s*:\s*[12]\b/m);
  if (idx >= 0) {
    return text.slice(idx).trim();
  }
  return null;
}
export const MAX_WORKFLOW_YAML_BYTES = 256 * 1024;
const MAX_PARSE_DEPTH = 16;

export interface WorkflowBranch {
  label: string;
  to?: string | string[];
  end?: 'done' | 'dropped';
  limit?: number;
}

export interface WorkflowStepInputConfig {
  placeholder?: string;
  allow_attachments?: boolean;
  required?: boolean;
  choices?: string[];
}

export interface WorkflowStepOptions {
  review_of?: string | string[];
  permission?: WorkflowStepPermissionCap;
  allowed_paths?: string[];
  role?: string;
  model_hint?: string;
  member?: string;
  host?: string;
  project?: string;
}

export interface WorkflowStepDef {
  id: string;
  name: string;
  prefix?: string;
  mode: WorkflowStepMode;
  output?: WorkflowStepOutput;
  prompt: string;
  input?: WorkflowStepInputConfig;
  next?: string | string[];
  branches?: WorkflowBranch[];
  options?: WorkflowStepOptions;
}

export interface WorkflowLimits {
  send_back?: number;
  max_rounds?: number;
  max_minutes?: number;
}

export interface ParsedWorkflowSpec {
  format: 1 | 2;
  name: string;
  short_name?: string;
  description: string;
  when?: string;
  category?: string;
  limits?: WorkflowLimits;
  steps: WorkflowStepDef[];
}

export interface WorkflowValidationIssue {
  path: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface WorkflowParseResult {
  ok: boolean;
  spec?: ParsedWorkflowSpec;
  issues: WorkflowValidationIssue[];
}

export interface WorkflowMarketItem {
  id: string;
  source: 'builtin' | 'library' | 'imported';
  sourceUrl?: string;
  name: string;
  shortName?: string;
  description: string;
  when?: string;
  category: string;
  tags: string[];
  yaml: string;
  spec: ParsedWorkflowSpec;
  installed?: boolean;
  installedAt?: string;
  updatedAt?: string;
}

/** Per-step member binding & override stored on a WorkflowDraft or WorkflowRun. */
export interface WorkflowStepBinding {
  memberId?: string;
  memberName?: string;
  cliId?: string;
  model?: string;
  hostId?: string;
  hostName?: string;
  permission?: WorkflowStepPermissionCap;
  promptOverride?: string;
}

/** Structured workflow draft awaiting explicit boss approval before any dispatch (M1 -> M2 bridge). */
export interface WorkflowDraft {
  id: string;
  templateId?: string;
  planSource?: 'template' | 'ai_matched' | 'ai_generated';
  revision: number;
  goal: string;
  projectGroupId?: string;
  requestedPermission: string;
  spec: ParsedWorkflowSpec;
  yaml: string;
  stepBindings: Record<string, WorkflowStepBinding>;
  status: 'draft' | 'awaiting_approval' | 'approved' | 'cancelled';
  createdAt: string;
  updatedAt: string;
}

export type WorkflowStepRunStatus =
  | 'pending'
  | 'running'
  | 'waiting_review'
  | 'done'
  | 'failed'
  | 'skipped';

export interface WorkflowStepRun {
  stepId: string;
  name: string;
  mode: WorkflowStepMode;
  status: WorkflowStepRunStatus;
  round: number;
  binding?: WorkflowStepBinding;
  effectivePermission?: WorkflowStepPermissionCap;
  taskId?: string;
  dispatchedRound?: number;
  dispatchedAt?: string;
  pathViolations?: string[];
  musePreReview?: string;
  outputSummary?: string;
  reviewNote?: string;
  branchTaken?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface WorkflowRun {
  id: string;
  draftId: string;
  templateId?: string;
  name: string;
  goal: string;
  projectGroupId: string;
  requestedPermission: string;
  spec: ParsedWorkflowSpec;
  stepBindings: Record<string, WorkflowStepBinding>;
  stepRuns: Record<string, WorkflowStepRun>;
  activeStepIds: string[];
  /** Tracks which forward predecessors have completed toward a join step in the current wave. */
  joinArrivals?: Record<string, string[]>;
  sendBackCounts: Record<string, number>;
  totalRounds: number;
  status: 'running' | 'waiting_review' | 'done' | 'dropped' | 'cancelled';
  createdAt: string;
  updatedAt: string;
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

// ---------------------------------------------------------------------------
// Deterministic YAML subset parser with inline comment stripping, quote +
// bracket depth tracking for inline arrays/objects, and depth guard.
// ---------------------------------------------------------------------------

interface YamlLine {
  lineNo: number;
  indent: number;
  text: string;
  raw: string;
}

function stripInlineComment(value: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(value[i - 1]))) {
      return value.slice(0, i).trimEnd();
    }
  }
  return value.trimEnd();
}

function splitTopLevelCommas(inner: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
        cur += inner[++i];
      } else if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '[' || ch === '{') {
      depth++;
      cur += ch;
    } else if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function splitKeyValue(text: string): { key: string; rest: string } | null {
  let quote: '"' | "'" | null = null;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '[' || ch === '{') {
      depth++;
    } else if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ':' && depth === 0 && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
      const rawKey = text.slice(0, i).trim();
      const key =
        (rawKey.startsWith('"') && rawKey.endsWith('"')) ||
        (rawKey.startsWith("'") && rawKey.endsWith("'"))
          ? rawKey.slice(1, -1)
          : rawKey;
      const rest = text.slice(i + 1).trim();
      return { key, rest };
    }
  }
  return null;
}

function parseScalar(raw: string, depth = 0): unknown {
  if (depth > MAX_PARSE_DEPTH) throw new Error('YAML 嵌套深度超过安全上限');
  const s = stripInlineComment(raw).trim();
  if (!s) return '';
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    if (s.startsWith('"')) {
      try {
        return JSON.parse(s);
      } catch {
        return s.slice(1, -1);
      }
    }
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevelCommas(inner).map((p) => parseScalar(p, depth + 1));
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return {};
    const out: Record<string, unknown> = {};
    for (const chunk of splitTopLevelCommas(inner)) {
      const kv = splitKeyValue(chunk);
      if (kv) {
        if (Object.prototype.hasOwnProperty.call(out, kv.key)) {
          throw new Error(`行内对象存在重复键 "${kv.key}"`);
        }
        out[kv.key] = parseScalar(kv.rest, depth + 1);
      }
    }
    return out;
  }
  return s;
}

export function parseSimpleYaml(yamlText: string): unknown {
  const rawLines = yamlText.replace(/^\uFEFF/, '').split(/\r?\n/);
  const lines: YamlLine[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    lines.push({ lineNo: i + 1, indent, text: trimmed, raw });
  }
  if (!lines.length) return {};

  let idx = 0;

  const readBlockScalar = (parentIndent: number, style: '|' | '>'): string => {
    const startLineNo = lines[idx - 1]?.lineNo ?? 0;
    const collected: string[] = [];
    let blockIndent = -1;
    let rawCursor = startLineNo;
    while (rawCursor < rawLines.length) {
      const rawLine = rawLines[rawCursor];
      const trimmed = rawLine.trim();
      if (!trimmed) {
        collected.push('');
        rawCursor++;
        continue;
      }
      const ind = rawLine.length - rawLine.trimStart().length;
      if (ind <= parentIndent) break;
      if (blockIndent < 0) blockIndent = ind;
      collected.push(rawLine.slice(Math.min(blockIndent, ind)));
      rawCursor++;
    }
    while (idx < lines.length && lines[idx].lineNo <= rawCursor) idx++;
    while (collected.length && collected[collected.length - 1] === '') collected.pop();
    if (style === '>') {
      return collected
        .join('\n')
        .replace(/([^\n])\n([^\n])/g, '$1 $2')
        .trim();
    }
    return collected.join('\n');
  };

  const parseValueAfterKey = (restRaw: string, parentIndent: number, depth: number): unknown => {
    // Strip trailing inline comments BEFORE checking empty/block-scalar markers
    const cleanedRest = stripInlineComment(restRaw).trim();
    if (cleanedRest === '|' || cleanedRest === '>') {
      return readBlockScalar(parentIndent, cleanedRest);
    }
    if (cleanedRest === '') {
      if (idx < lines.length && lines[idx].indent > parentIndent) {
        return parseNode(lines[idx].indent, depth + 1);
      }
      return null;
    }
    return parseScalar(cleanedRest, depth + 1);
  };

  const parseNode = (minIndent: number, depth: number): unknown => {
    if (depth > MAX_PARSE_DEPTH) throw new Error('YAML 嵌套深度超过安全上限');
    if (idx >= lines.length) return null;
    const first = lines[idx];
    if (first.indent < minIndent) return null;
    if (first.text.startsWith('- ') || first.text === '-') {
      return parseSeq(first.indent, depth);
    }
    return parseMap(first.indent, depth);
  };

  const parseSeq = (seqIndent: number, depth: number): unknown[] => {
    const arr: unknown[] = [];
    while (idx < lines.length) {
      const cur = lines[idx];
      if (cur.indent !== seqIndent) break;
      if (!cur.text.startsWith('- ') && cur.text !== '-') break;
      const afterDash = cur.text === '-' ? '' : cur.text.slice(2).trim();
      idx++;
      if (!afterDash || stripInlineComment(afterDash).trim() === '') {
        arr.push(parseNode(seqIndent + 1, depth + 1));
        continue;
      }
      const kv = splitKeyValue(afterDash);
      if (kv) {
        const obj: Record<string, unknown> = {};
        const itemIndent = seqIndent + 2;
        obj[kv.key] = parseValueAfterKey(kv.rest, seqIndent, depth + 1);
        while (idx < lines.length && lines[idx].indent >= itemIndent) {
          const nextLine = lines[idx];
          if (nextLine.indent === seqIndent && (nextLine.text.startsWith('- ') || nextLine.text === '-')) {
            break;
          }
          const subKv = splitKeyValue(nextLine.text);
          if (!subKv) throw new Error(`第 ${nextLine.lineNo} 行语法无法解析：${nextLine.text}`);
          if (Object.prototype.hasOwnProperty.call(obj, subKv.key)) {
            throw new Error(`第 ${nextLine.lineNo} 行存在重复键 "${subKv.key}"`);
          }
          idx++;
          obj[subKv.key] = parseValueAfterKey(subKv.rest, nextLine.indent, depth + 1);
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(afterDash, depth + 1));
      }
    }
    return arr;
  };

  const parseMap = (mapIndent: number, depth: number): Record<string, unknown> => {
    const obj: Record<string, unknown> = {};
    while (idx < lines.length) {
      const cur = lines[idx];
      if (cur.indent !== mapIndent) break;
      if (cur.text.startsWith('- ') || cur.text === '-') break;
      const kv = splitKeyValue(cur.text);
      if (!kv) {
        throw new Error(`第 ${cur.lineNo} 行语法无法解析：${cur.text}`);
      }
      if (Object.prototype.hasOwnProperty.call(obj, kv.key)) {
        throw new Error(`第 ${cur.lineNo} 行存在重复键 "${kv.key}"`);
      }
      idx++;
      obj[kv.key] = parseValueAfterKey(kv.rest, cur.indent, depth + 1);
    }
    return obj;
  };

  const result = parseNode(0, 0);
  if (idx < lines.length) {
    throw new Error(`第 ${lines[idx].lineNo} 行存在多余或缩进异常的未解析内容：${lines[idx].text}`);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Strict Validation & Workflow Graph Verification (Kettu format:2)
// ---------------------------------------------------------------------------

const KEBAB_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RESERVED_STEP_IDS = new Set(['done', 'dropped']);

function strictStringArray(
  val: unknown,
  path: string,
  issues: WorkflowValidationIssue[]
): string[] | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'string') {
    const t = val.trim();
    return t ? [t] : undefined;
  }
  if (Array.isArray(val)) {
    const out: string[] = [];
    for (let i = 0; i < val.length; i++) {
      if (typeof val[i] !== 'string' || !val[i].trim()) {
        issues.push({ path: `${path}[${i}]`, message: '数组元素必须是非空字符串', severity: 'error' });
      } else {
        out.push(val[i].trim());
      }
    }
    return out;
  }
  issues.push({ path, message: '字段必须是字符串或字符串数组', severity: 'error' });
  return undefined;
}

function isSafeRelativeAllowedPath(p: string): boolean {
  const trimmed = p.trim();
  if (!trimmed || trimmed.length > 260) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || trimmed.startsWith('~')) return false;
  if (/^[a-zA-Z]:/.test(trimmed)) return false;
  const parts = trimmed.split(/[\\/]+/);
  if (parts.some((seg) => seg === '..')) return false;
  return true;
}

export function validateWorkflowGraph(
  steps: WorkflowStepDef[],
  issues: WorkflowValidationIssue[]
): void {
  if (steps.length === 0) return;
  const stepMap = new Map<string, WorkflowStepDef>();
  steps.forEach((s) => stepMap.set(s.id, s));

  const outgoing = new Map<string, string[]>();
  const reverse = new Map<string, string[]>();
  const addEdge = (from: string, to: string) => {
    if (!outgoing.has(from)) outgoing.set(from, []);
    outgoing.get(from)!.push(to);
    if (!reverse.has(to)) reverse.set(to, []);
    reverse.get(to)!.push(from);
  };

  steps.forEach((step, idx) => {
    const p = `steps[${idx}]`;
    const hasNext = step.next !== undefined;
    const hasBranches = step.branches !== undefined;
    if (!hasNext && !hasBranches) {
      issues.push({ path: p, message: `步骤 "${step.id}" 必须声明 next 或 branches 路由`, severity: 'error' });
      return;
    }
    if (hasNext && hasBranches) return; // already reported

    if (hasNext) {
      const targets = Array.isArray(step.next) ? step.next : [step.next!];
      if (targets.length === 0) {
        issues.push({ path: `${p}.next`, message: 'next 不能为空', severity: 'error' });
      }
      for (const target of targets) {
        if (target === 'done' || target === 'dropped') {
          addEdge(step.id, target);
        } else if (!stepMap.has(target)) {
          issues.push({ path: `${p}.next`, message: `引用了不存在的目标步骤 "${target}"`, severity: 'error' });
        } else {
          addEdge(step.id, target);
        }
      }
    }

    if (hasBranches) {
      if (!step.branches || step.branches.length === 0) {
        issues.push({ path: `${p}.branches`, message: 'branches 不能为空数组', severity: 'error' });
      } else {
        const labels = new Set<string>();
        step.branches.forEach((b, bi) => {
          const bp = `${p}.branches[${bi}]`;
          if (labels.has(b.label)) {
            issues.push({ path: `${bp}.label`, message: `分支标签 "${b.label}" 重复`, severity: 'error' });
          } else {
            labels.add(b.label);
          }
          const hasTo = b.to !== undefined && (Array.isArray(b.to) ? b.to.length > 0 : Boolean(b.to));
          const hasEnd = b.end !== undefined;
          if (!hasTo && !hasEnd) {
            issues.push({ path: bp, message: '分支必须指定 to 或 end', severity: 'error' });
          } else if (hasTo && hasEnd) {
            issues.push({ path: bp, message: '分支不能同时指定 to 和 end', severity: 'error' });
          } else if (hasEnd) {
            addEdge(step.id, b.end!);
          } else if (hasTo) {
            const targets = Array.isArray(b.to) ? b.to : [b.to!];
            for (const target of targets) {
              if (target === 'done' || target === 'dropped') {
                addEdge(step.id, target);
              } else if (!stepMap.has(target)) {
                issues.push({ path: `${bp}.to`, message: `引用了不存在的目标步骤 "${target}"`, severity: 'error' });
              } else {
                addEdge(step.id, target);
              }
            }
          }
        });
      }
    }
  });

  // 1. Forward reachability from steps[0]
  const reachable = new Set<string>();
  const qFwd: string[] = [steps[0].id];
  reachable.add(steps[0].id);
  while (qFwd.length > 0) {
    const cur = qFwd.shift()!;
    for (const nxt of outgoing.get(cur) || []) {
      if (stepMap.has(nxt) && !reachable.has(nxt)) {
        reachable.add(nxt);
        qFwd.push(nxt);
      }
    }
  }
  for (const step of steps) {
    if (!reachable.has(step.id)) {
      issues.push({
        path: `steps.${step.id}`,
        message: `步骤 "${step.id}" 从起始步骤不可达`,
        severity: 'error'
      });
    }
  }

  // 2. Backward reachability from terminal states ('done', 'dropped') — prevents trap cycles
  const canTerminate = new Set<string>(['done', 'dropped']);
  const qBwd: string[] = ['done', 'dropped'];
  while (qBwd.length > 0) {
    const cur = qBwd.shift()!;
    for (const prev of reverse.get(cur) || []) {
      if (!canTerminate.has(prev)) {
        canTerminate.add(prev);
        qBwd.push(prev);
      }
    }
  }
  for (const step of steps) {
    if (reachable.has(step.id) && !canTerminate.has(step.id)) {
      issues.push({
        path: `steps.${step.id}`,
        message: `步骤 "${step.id}" 存在无出口死循环，无法到达 done / dropped`,
        severity: 'error'
      });
    }
  }
}

export function parseAndValidateWorkflowYaml(yamlText: string): WorkflowParseResult {
  const issues: WorkflowValidationIssue[] = [];
  if (typeof yamlText !== 'string' || !yamlText.trim()) {
    return { ok: false, issues: [{ path: 'yaml', message: 'YAML 内容不能为空', severity: 'error' }] };
  }
  if (utf8ByteLength(yamlText) > MAX_WORKFLOW_YAML_BYTES) {
    return { ok: false, issues: [{ path: 'yaml', message: 'YAML 文件超过 256 KB (UTF-8) 上限', severity: 'error' }] };
  }

  let raw: unknown;
  try {
    raw = parseSimpleYaml(yamlText);
  } catch (err) {
    return {
      ok: false,
      issues: [{ path: 'yaml', message: `YAML 解析失败：${err instanceof Error ? err.message : String(err)}`, severity: 'error' }]
    };
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, issues: [{ path: 'root', message: 'YAML 顶层必须是键值对对象', severity: 'error' }] };
  }

  const root = raw as Record<string, unknown>;
  const formatNum = root.format === undefined ? 2 : Number(root.format);
  if (formatNum !== 1 && formatNum !== 2) {
    issues.push({ path: 'format', message: '仅支持 format: 2（或兼容 format: 1）', severity: 'error' });
  }

  const name = typeof root.name === 'string' ? root.name.trim() : '';
  if (!name) {
    issues.push({ path: 'name', message: '缺少工作流名称 (name)', severity: 'error' });
  } else if (name.length > 80) {
    issues.push({ path: 'name', message: '工作流名称不能超过 80 字符', severity: 'error' });
  }

  const description = typeof root.description === 'string' ? root.description.trim() : '';
  if (!description) {
    issues.push({ path: 'description', message: '缺少工作流描述 (description)', severity: 'warning' });
  }

  const rawSteps = root.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    issues.push({ path: 'steps', message: '工作流至少需要定义 1 个步骤 (steps)', severity: 'error' });
  } else if (rawSteps.length > 30) {
    issues.push({ path: 'steps', message: '单个工作流最多支持 30 个步骤', severity: 'error' });
  }

  const steps: WorkflowStepDef[] = [];
  const seenIds = new Set<string>();

  if (Array.isArray(rawSteps)) {
    rawSteps.forEach((item, index) => {
      const p = `steps[${index}]`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        issues.push({ path: p, message: '步骤定义必须是对象', severity: 'error' });
        return;
      }
      const s = item as Record<string, unknown>;
      const id = typeof s.id === 'string' ? s.id.trim() : '';
      const stepName = typeof s.name === 'string' ? s.name.trim() : '';
      if (!id || !KEBAB_RE.test(id)) {
        issues.push({ path: `${p}.id`, message: `步骤 id 必须为小写字母/数字/短横线 (kebab-case)，当前为 "${id}"`, severity: 'error' });
      } else if (RESERVED_STEP_IDS.has(id)) {
        issues.push({ path: `${p}.id`, message: `步骤 id 不能使用保留字 "${id}"`, severity: 'error' });
      } else if (seenIds.has(id)) {
        issues.push({ path: `${p}.id`, message: `步骤 id "${id}" 重复`, severity: 'error' });
      } else {
        seenIds.add(id);
      }
      if (!stepName) {
        issues.push({ path: `${p}.name`, message: '缺少步骤名称 (name)', severity: 'error' });
      }

      let mode: WorkflowStepMode = 'auto';
      if (s.mode !== undefined) {
        if (typeof s.mode !== 'string' || !WORKFLOW_STEP_MODES.includes(s.mode.trim() as WorkflowStepMode)) {
          issues.push({
            path: `${p}.mode`,
            message: `不支持的 mode，仅允许 auto | input | collab | review`,
            severity: 'error'
          });
        } else {
          mode = s.mode.trim() as WorkflowStepMode;
        }
      }

      const prompt = typeof s.prompt === 'string' ? s.prompt.trim() : '';
      if (mode !== 'input' && !prompt) {
        issues.push({ path: `${p}.prompt`, message: `非 input 步骤必须提供 prompt`, severity: 'error' });
      }

      if (s.next !== undefined && s.branches !== undefined) {
        issues.push({ path: `${p}`, message: '步骤不能同时设置 next 和 branches，请二选一', severity: 'error' });
      }

      let next: string | string[] | undefined;
      if (s.next !== undefined) {
        const list = strictStringArray(s.next, `${p}.next`, issues);
        if (list) next = Array.isArray(s.next) ? list : list[0];
      }

      let branches: WorkflowBranch[] | undefined;
      if (s.branches !== undefined) {
        if (!Array.isArray(s.branches)) {
          issues.push({ path: `${p}.branches`, message: 'branches 必须是数组', severity: 'error' });
        } else {
          branches = [];
          s.branches.forEach((bRaw, bIdx) => {
            const bp = `${p}.branches[${bIdx}]`;
            if (!bRaw || typeof bRaw !== 'object' || Array.isArray(bRaw)) {
              issues.push({ path: bp, message: '分支定义必须是对象', severity: 'error' });
              return;
            }
            const b = bRaw as Record<string, unknown>;
            const label = typeof b.label === 'string' ? b.label.trim() : '';
            if (!label) {
              issues.push({ path: `${bp}.label`, message: '分支缺少 label', severity: 'error' });
              return;
            }
            let to: string | string[] | undefined;
            if (b.to !== undefined) {
              const list = strictStringArray(b.to, `${bp}.to`, issues);
              if (list) to = Array.isArray(b.to) ? list : list[0];
            }
            let end: 'done' | 'dropped' | undefined;
            if (b.end !== undefined) {
              if (b.end === 'done' || b.end === 'dropped') {
                end = b.end;
              } else {
                issues.push({ path: `${bp}.end`, message: '分支 end 仅允许 done 或 dropped', severity: 'error' });
              }
            }
            let limit: number | undefined;
            if (b.limit !== undefined) {
              if (typeof b.limit !== 'number' || !Number.isInteger(b.limit) || b.limit < 1 || b.limit > 20) {
                issues.push({ path: `${bp}.limit`, message: '分支 limit 必须是 1-20 的整数', severity: 'error' });
              } else {
                limit = b.limit;
              }
            }
            branches!.push({ label, to, end, limit });
          });
        }
      }

      let options: WorkflowStepOptions | undefined;
      if (s.options !== undefined && s.options !== null) {
        if (typeof s.options !== 'object' || Array.isArray(s.options)) {
          issues.push({ path: `${p}.options`, message: 'options 必须是键值对对象', severity: 'error' });
        } else {
          if (mode === 'input') {
            issues.push({ path: `${p}.options`, message: 'mode: input 步骤不允许声明 options', severity: 'error' });
          }
          const opt = s.options as Record<string, unknown>;
          let permission: WorkflowStepPermissionCap | undefined;
          if (Object.prototype.hasOwnProperty.call(opt, 'permission')) {
            if (typeof opt.permission !== 'string') {
              issues.push({
                path: `${p}.options.permission`,
                message: 'permission 必须是非空字符串（read-only | ask | accept-edits | auto），禁止 null 或数组',
                severity: 'error'
              });
            } else {
              const rawPerm = opt.permission.trim();
              if (rawPerm === 'full-access') {
                issues.push({
                  path: `${p}.options.permission`,
                  message: '安全策略禁止在工作流 YAML 中声明 full-access（权限只降不升）',
                  severity: 'error'
                });
              } else if (WORKFLOW_PERMISSION_CAPS.includes(rawPerm as WorkflowStepPermissionCap)) {
                permission = rawPerm as WorkflowStepPermissionCap;
              } else {
                issues.push({
                  path: `${p}.options.permission`,
                  message: `无效的 permission "${rawPerm}"，仅允许 read-only | ask | accept-edits | auto`,
                  severity: 'error'
                });
              }
            }
          }

          const reviewOf = strictStringArray(opt.review_of, `${p}.options.review_of`, issues);
          const allowedPaths = strictStringArray(opt.allowed_paths, `${p}.options.allowed_paths`, issues);
          if (allowedPaths) {
            if (allowedPaths.length > 20) {
              issues.push({ path: `${p}.options.allowed_paths`, message: 'allowed_paths 最多 20 条', severity: 'error' });
            }
            allowedPaths.forEach((ap, ai) => {
              if (!isSafeRelativeAllowedPath(ap)) {
                issues.push({
                  path: `${p}.options.allowed_paths[${ai}]`,
                  message: `allowed_paths 必须是项目内相对路径且不能包含 ".."：${ap}`,
                  severity: 'error'
                });
              }
            });
          }

          options = {
            review_of: reviewOf ? (reviewOf.length === 1 ? reviewOf[0] : reviewOf) : undefined,
            permission,
            allowed_paths: allowedPaths,
            role: typeof opt.role === 'string' ? opt.role.trim() : undefined,
            model_hint: typeof opt.model_hint === 'string' ? opt.model_hint.trim() : undefined,
            member: typeof opt.member === 'string' ? opt.member.trim() : undefined,
            host: typeof opt.host === 'string' ? opt.host.trim() : undefined,
            project: typeof opt.project === 'string' ? opt.project.trim() : undefined
          };
        }
      }

      const rawOutput = typeof s.output === 'string' ? s.output.trim() : undefined;
      const output: WorkflowStepOutput | undefined =
        rawOutput === 'document' || rawOutput === 'note' ? rawOutput : undefined;

      let input: WorkflowStepInputConfig | undefined;
      if (s.input && typeof s.input === 'object' && !Array.isArray(s.input)) {
        const inp = s.input as Record<string, unknown>;
        input = {
          placeholder: typeof inp.placeholder === 'string' ? inp.placeholder : undefined,
          allow_attachments: typeof inp.allow_attachments === 'boolean' ? inp.allow_attachments : undefined,
          required: typeof inp.required === 'boolean' ? inp.required : undefined,
          choices: strictStringArray(inp.choices, `${p}.input.choices`, issues)
        };
      }

      steps.push({
        id: id || `step-${index + 1}`,
        name: stepName || `步骤 ${index + 1}`,
        prefix: typeof s.prefix === 'string' ? s.prefix.trim() : undefined,
        mode,
        output,
        prompt,
        input,
        next,
        branches,
        options
      });
    });
  }

  // Validate review_of references strictly
  const stepIdSet = new Set(steps.map((s) => s.id));
  steps.forEach((step, i) => {
    const revRaw = step.options?.review_of;
    const revTargets = typeof revRaw === 'string' ? [revRaw] : Array.isArray(revRaw) ? revRaw : [];
    revTargets.forEach((rt) => {
      if (rt === step.id) {
        issues.push({ path: `steps[${i}].options.review_of`, message: '步骤不能审查自身 (review_of)', severity: 'error' });
      } else if (!stepIdSet.has(rt)) {
        issues.push({ path: `steps[${i}].options.review_of`, message: `review_of 引用了不存在的步骤 "${rt}"`, severity: 'error' });
      }
    });
  });

  // Full graph verification (routing completeness, reachability, no trap cycles)
  validateWorkflowGraph(steps, issues);

  // Strict limits validation
  let limits: WorkflowLimits | undefined;
  if (root.limits !== undefined && root.limits !== null) {
    if (typeof root.limits !== 'object' || Array.isArray(root.limits)) {
      issues.push({ path: 'limits', message: 'limits 必须是对象', severity: 'error' });
    } else {
      const lr = root.limits as Record<string, unknown>;
      limits = {};
      if (lr.send_back !== undefined) {
        if (typeof lr.send_back !== 'number' || !Number.isInteger(lr.send_back) || lr.send_back < 0 || lr.send_back > 20) {
          issues.push({ path: 'limits.send_back', message: 'limits.send_back 必须是 0-20 的整数', severity: 'error' });
        } else {
          limits.send_back = lr.send_back;
        }
      }
      if (lr.max_rounds !== undefined) {
        if (typeof lr.max_rounds !== 'number' || !Number.isInteger(lr.max_rounds) || lr.max_rounds < 1 || lr.max_rounds > 500) {
          issues.push({ path: 'limits.max_rounds', message: 'limits.max_rounds 必须是 1-500 的整数', severity: 'error' });
        } else {
          limits.max_rounds = lr.max_rounds;
        }
      }
      if (lr.max_minutes !== undefined) {
        if (typeof lr.max_minutes !== 'number' || !Number.isInteger(lr.max_minutes) || lr.max_minutes < 1 || lr.max_minutes > 10080) {
          issues.push({ path: 'limits.max_minutes', message: 'limits.max_minutes 必须是 1-10080 的整数', severity: 'error' });
        } else {
          limits.max_minutes = lr.max_minutes;
        }
      }
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  if (hasError) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    spec: {
      format: formatNum === 1 ? 1 : 2,
      name,
      short_name: typeof root.short_name === 'string' ? root.short_name.trim() : undefined,
      description,
      when: typeof root.when === 'string' ? root.when.trim() : undefined,
      category: typeof root.category === 'string' ? root.category.trim() : undefined,
      limits,
      steps
    },
    issues
  };
}

// ---------------------------------------------------------------------------
// Curated Built-in Workflow Templates ("每个成员就是工作流上的一个步骤")
// Compatible with Kettu format:2 YAML
// ---------------------------------------------------------------------------

interface RawBuiltinTemplate {
  id: string;
  category: string;
  tags: string[];
  yaml: string;
}

const RAW_BUILTIN_TEMPLATES: RawBuiltinTemplate[] = [
  {
    id: 'builtin-feature-delivery',
    category: '研发交付',
    tags: ['全栈', '交叉审查', '推荐'],
    yaml: `format: 2
name: 全栈功能交付流水线
short_name: 功能交付
description: Muse 总管先拆解需求与方案并请老板拍板，再由本地 CLI 员工实现、独立 CLI 交叉审查并跑回归验证。
when: 开发完整新功能或跨前后端模块改造时使用
limits:
  send_back: 3
  max_rounds: 12
steps:
  - id: spec-review
    name: Muse 需求拆解与方案评审
    mode: review
    output: document
    prompt: |
      阅读老板需求与当前仓库结构，输出清晰的改动方案、边界约束与验收清单，等待老板确认后再进入编码。
    next: implement
    options:
      role: Muse 总管（产品架构）
      permission: read-only
  - id: implement
    name: 主力 CLI 编码实现
    mode: auto
    output: note
    prompt: |
      严格按照已确认方案完成代码实现与单元测试，确保类型检查与构建通过，并输出变更文件清单。
    next: cross-review
    options:
      role: 主力研发员工
      permission: accept-edits
  - id: cross-review
    name: 独立 CLI 交叉审查
    mode: auto
    output: note
    prompt: |
      以只读视角审查 implement 阶段的改动：检查逻辑边界、安全隐患、回归风险与代码风格。若无阻塞问题则放行，否则指出具体问题退回修复。
    branches:
      - label: 审查通过
        to: verify-ship
      - label: 发现问题退回修改
        to: implement
        limit: 2
    options:
      role: 代码审查员
      review_of: implement
      permission: read-only
  - id: verify-ship
    name: 回归验收与交付汇报
    mode: review
    output: document
    prompt: |
      汇总全量构建与自动化测试结果，生成最终交付简报呈交老板验收。
    next: done
    options:
      role: Muse 总管（验收把关）
      permission: auto
`
  },
  {
    id: 'builtin-bug-triage-fix',
    category: '研发交付',
    tags: ['排障', '回归', '高频'],
    yaml: `format: 2
name: Bug 根因诊断与回归修复
short_name: Bug修复
description: 先只读复现定位根因，再精准修复并由另一位 CLI 交叉复核，最后跑回归测试闭环。
when: 定位线上故障、界面异常或测试失败时使用
limits:
  send_back: 3
steps:
  - id: diagnose
    name: 根因诊断与最小复现
    mode: auto
    output: note
    prompt: |
      根据报错信息与日志定位根因，给出受影响文件、触发路径与最小修复思路，不要直接大改代码。
    next: fix
    options:
      role: 诊断工程师
      permission: read-only
  - id: fix
    name: 精准修复与补测
    mode: auto
    output: note
    prompt: |
      基于根因分析实施最小闭环修复，并补充覆盖该 Bug 的回归测试用例。
    next: review-fix
    options:
      role: 修复工程师
      permission: accept-edits
  - id: review-fix
    name: 交叉复核与回归验证
    mode: auto
    output: note
    prompt: |
      独立复核补丁是否引入副作用，运行相关测试与构建确认全部通过。
    branches:
      - label: 验证通过
        end: done
      - label: 仍有回归风险
        to: fix
        limit: 2
    options:
      role: 质量复核员
      review_of: fix
      permission: auto
`
  },
  {
    id: 'builtin-tech-research',
    category: '调研决策',
    tags: ['调研', '方案对比', '低成本'],
    yaml: `format: 2
name: 深度技术调研与方案拍板
short_name: 方案调研
description: 并行搜集竞品/源码事实，汇总成结构化优缺点对比请老板拍板，拍板后产出可运行原型。
when: 技术选型、学习开源项目或评估新架构方向时使用
limits:
  send_back: 2
steps:
  - id: collect-facts
    name: 源码与方案调研
    mode: auto
    output: document
    prompt: |
      围绕目标问题调研核心源码、生态方案与约束条件，整理出 2-3 个可执行候选方案及其取舍。
    next: boss-pick
    options:
      role: 调研员
      permission: read-only
  - id: boss-pick
    name: 老板方案拍板
    mode: review
    output: document
    prompt: |
      将候选方案以清晰的决策摘要呈现给老板，等待确认最终方向与范围边界。
    branches:
      - label: 确认方案进入原型
        to: prototype
      - label: 补充调研细节
        to: collect-facts
        limit: 2
    options:
      role: Muse 总管（决策秘书）
      permission: read-only
  - id: prototype
    name: 最小原型验证
    mode: auto
    output: note
    prompt: |
      按老板拍板的方案实现最小可验证原型（MVP）并输出实测结论。
    next: done
    options:
      role: 原型工程师
      permission: accept-edits
`
  },
  {
    id: 'builtin-research-academic',
    category: '科研协作',
    tags: ['论文', '实验', '多智能体'],
    yaml: `format: 2
name: 科研多智能体协作流
short_name: 科研流
description: 从文献综述与创新点定位出发，经老板确认实验设计后，并行推进代码实验与结果分析写作。
when: 科研选题、论文复现、消融实验与初稿撰写时使用
limits:
  send_back: 3
steps:
  - id: literature
    name: 文献整理与现状综述
    mode: auto
    output: document
    prompt: |
      整理核心论文方法、评测指标与现有局限，提炼 2-3 个有潜力的切入点。
    next: design-review
    options:
      role: 文献研究员
      permission: read-only
  - id: design-review
    name: 选题定位与实验方案确认
    mode: review
    output: document
    prompt: |
      给出明确的研究假设、Baseline、数据集与消融实验表格，等待老板拍板。
    branches:
      - label: 方案通过开始实验
        to: run-exp
      - label: 调整选题方向
        to: literature
        limit: 2
    options:
      role: Muse 总管（科研幕僚）
      permission: read-only
  - id: run-exp
    name: 实验代码实现与运行
    mode: auto
    output: note
    prompt: |
      编写并运行实验脚本，记录关键指标、超参数与消融结果。
    next: writeup
    options:
      role: 实验工程师
      permission: auto
  - id: writeup
    name: 结果分析与论文初稿
    mode: review
    output: document
    prompt: |
      基于实测结果撰写实验分析、图表说明与方法章节初稿，呈交老板审阅。
    next: done
    options:
      role: 论文撰写助手
      permission: accept-edits
`
  },
  {
    id: 'builtin-code-audit',
    category: '代码质量',
    tags: ['审计', '重构', '安全'],
    yaml: `format: 2
name: 代码架构审计与渐进重构
short_name: 审计重构
description: 先进行全仓只读健康审计，经老板确认重构优先级后小步重构并做独立回归复核。
when: 清理技术债、排查安全/性能隐患或拆分巨型模块时使用
limits:
  send_back: 2
steps:
  - id: audit
    name: 只读架构与安全审计
    mode: auto
    output: document
    prompt: |
      只读扫描目标模块，识别耦合瓶颈、性能隐患、类型漏洞与安全风险，按 ROI 排序输出清单。
    next: approve-plan
    options:
      role: 架构审计师
      permission: read-only
  - id: approve-plan
    name: 确认重构范围与优先级
    mode: review
    output: document
    prompt: |
      请老板勾选本轮要落地的重构项并确认禁止改动的高风险边界。
    next: refactor
    options:
      role: Muse 总管
      permission: read-only
  - id: refactor
    name: 小步重构与测试验证
    mode: auto
    output: note
    prompt: |
      按已批准范围实施重构，保持对外接口向后兼容，并运行全量类型检查与测试。
    next: final-check
    options:
      role: 重构工程师
      permission: accept-edits
  - id: final-check
    name: 独立交叉复核
    mode: auto
    output: note
    prompt: |
      独立复核重构 Diff，确认无行为回归、无遗漏边界。
    next: done
    options:
      role: 审查员
      review_of: refactor
      permission: read-only
`
  },
  {
    id: 'builtin-release-ship',
    category: '发布运维',
    tags: ['发版', '隐私检查', '回归'],
    yaml: `format: 2
name: 版本发版前全量验收流
short_name: 发版验收
description: 自动执行变更盘点、隐私泄露扫描、全量构建与回归测试，生成 Release Notes 后请老板确认发版。
when: 准备打包发布新版本前执行最后一道防线
limits:
  send_back: 2
steps:
  - id: preflight
    name: 变更盘点与隐私安全检查
    mode: auto
    output: note
    prompt: |
      检查 git diff、版本号一致性、敏感密钥/隐私扫描与依赖完整性。
    next: test-suite
    options:
      role: 发布守门员
      permission: read-only
  - id: test-suite
    name: 全量构建与自动化回归
    mode: auto
    output: note
    prompt: |
      执行 typecheck、桌面端与移动端构建、集成测试及端到端验收，汇总测试报告。
    next: release-notes
    options:
      role: QA 自动化员工
      permission: auto
  - id: release-notes
    name: Release Notes 与发版拍板
    mode: review
    output: document
    prompt: |
      基于本版改动与验收报告撰写中英双语 Release Notes，等待老板最终确认打包发布。
    next: done
    options:
      role: Muse 总管（发布秘书）
      permission: read-only
`
  }
];

export function getBuiltinWorkflowTemplates(): WorkflowMarketItem[] {
  const out: WorkflowMarketItem[] = [];
  for (const item of RAW_BUILTIN_TEMPLATES) {
    const parsed = parseAndValidateWorkflowYaml(item.yaml);
    if (parsed.ok && parsed.spec) {
      out.push({
        id: item.id,
        source: 'builtin',
        name: parsed.spec.name,
        shortName: parsed.spec.short_name,
        description: parsed.spec.description,
        when: parsed.spec.when,
        category: item.category,
        tags: item.tags,
        yaml: item.yaml,
        spec: parsed.spec
      });
    }
  }
  return out;
}

export function getDefaultNewWorkflowYaml(title = '我的自定义工作流'): string {
  return `format: 2
name: ${title}
short_name: 自定义流
description: 描述这条工作流要解决什么问题，每个步骤都会映射为群内一位专属成员。
when: 适用于需要多角色接力协作的场景
limits:
  send_back: 3
steps:
  - id: plan
    name: Muse 拆解与方案确认
    mode: review
    output: document
    prompt: |
      先理解老板需求并输出执行步骤与边界，等待确认。
    next: execute
    options:
      role: Muse 总管
      permission: read-only
  - id: execute
    name: 本地 CLI 员工执行
    mode: auto
    output: note
    prompt: |
      按已确认方案实施并运行验证，输出改动摘要。
    next: review
    options:
      role: 研发员工
      permission: accept-edits
  - id: review
    name: 独立交叉审查
    mode: auto
    output: note
    prompt: |
      独立检查 execute 的产出质量与回归风险。
    next: done
    options:
      role: 审查员
      review_of: execute
      permission: read-only
`;
}
