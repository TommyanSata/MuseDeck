import { ChildProcess, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import { StringDecoder } from 'string_decoder';
import { runAcpPrompt } from './acpAdapter';
import { defaultProtocolForCli, resolveProtocolEndpoints } from './cliScanner';
import type { CliUserConfig, PermissionLevel, ReasoningEffort } from './store';

export type ExecutionProtocol = 'codex-app-server' | 'claude-stream-json' | 'acp' | 'process';

export interface TaskStreamEvent {
  type:
    | 'thinking'
    | 'assistant_text'
    | 'tool_use'
    | 'tool_result'
    | 'plan_update'
    | 'steer_sent'
    | 'steer_applied'
    | 'interaction_requested'
    | 'interaction_resolved';
  at: string;
  text?: string;
  delta?: boolean;
  toolUseId?: string;
  toolName?: string;
  summary?: string;
  input?: unknown;
  output?: string;
  isError?: boolean;
  steps?: Array<{ step: string; status: string }>;
  steerId?: string;
  status?: 'accepted' | 'applied' | 'rejected' | 'queued';
  interactionId?: string;
}

export interface PendingInteractionQuestion {
  id: string;
  header?: string;
  question: string;
  options?: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
  allowFreeText?: boolean;
}

export interface PendingInteraction {
  id: string;
  taskId: string;
  agentId: string;
  projectId: string;
  groupId?: string;
  memberId?: string;
  memberName?: string;
  kind: 'approval' | 'question';
  toolName: string;
  title: string;
  summary?: string;
  command?: string;
  cwd?: string;
  questions?: PendingInteractionQuestion[];
  rawInput?: unknown;
  allowSessionScope?: boolean;
  createdAt: string;
  status: 'pending' | 'resolved' | 'cancelled';
  resolutionSummary?: string;
}

export interface InteractionResolution {
  behavior: 'allow' | 'deny';
  scope?: 'once' | 'session';
  answers?: Record<string, string>;
  note?: string;
}

export interface SteerTurnResult {
  ok: boolean;
  outcome: 'accepted' | 'rejected' | 'unsupported' | 'stale';
  protocol?: ExecutionProtocol;
  reason?: string;
  steerId?: string;
}

export interface StreamingSessionHandle {
  protocol: ExecutionProtocol;
  supportsSteer: boolean;
  steer: (text: string) => Promise<SteerTurnResult>;
  interrupt: () => Promise<void>;
  dispose: () => void;
}

export interface InteractionRequestPayload {
  kind: 'approval' | 'question';
  toolName: string;
  title: string;
  summary?: string;
  command?: string;
  cwd?: string;
  questions?: PendingInteractionQuestion[];
  rawInput?: unknown;
  allowSessionScope?: boolean;
  abortSignal?: AbortSignal;
}

export interface StreamingTurnRequest {
  taskId: string;
  agentId: string;
  executable: string;
  launch: { command: string; prefixArgs: string[]; shell: boolean };
  cwd: string;
  env: NodeJS.ProcessEnv;
  prompt: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  permissionLevel: PermissionLevel;
  readOnly?: boolean;
  cliCfg?: CliUserConfig;
  externalSessionId?: string;
  /** Stable thread scope key (e.g. `org:<groupId>:<memberId>`) for reusing warm persistent threads/workers. */
  threadScopeKey?: string;
  onDelta: (chunk: string) => void;
  onAnswerDelta?: (chunk: string) => void;
  onStreamEvent: (ev: TaskStreamEvent) => void;
  onInteractionRequest: (req: InteractionRequestPayload) => Promise<InteractionResolution>;
  onHandle: (handle: StreamingSessionHandle) => void;
  onNativeSession?: (sessionId: string) => void;
}

export interface StreamingTurnResult {
  exitCode: number;
  output: string;
  answer: string;
  nativeSessionId?: string;
  protocol: ExecutionProtocol;
  /** True only when the streaming protocol failed BEFORE submitting user prompt — safe to fall back without duplicate side effects. */
  preCommitFallback?: boolean;
  fallbackReason?: string;
}

const IDLE_WORKER_TTL_MS = 5 * 60_000;
const CODEX_INIT_TIMEOUT_MS = 18_000;
const CODEX_RPC_TIMEOUT_MS = 45_000;
const CODEX_STEER_TIMEOUT_MS = 6_000;

/** Exact turn/steer refusal regexes verified against codex-cli 0.167+ / TaroBird app-server-adapter. */
const CODEX_STEER_NO_ACTIVE_TURN = /^no active turn to steer$/i;
const CODEX_STEER_TURN_MISMATCH = /^expected active turn id `[^`]*` but found `[^`]*`$/i;

function hashShort(value: string): string {
  return crypto.createHash('sha1').update(value).digest('hex').slice(0, 12);
}

function normalizeEffort(
  effortOverride?: ReasoningEffort,
  cliCfg?: CliUserConfig
): string | undefined {
  const eff =
    effortOverride && effortOverride !== 'default'
      ? effortOverride
      : cliCfg?.reasoningEffort && cliCfg.reasoningEffort !== 'default'
        ? cliCfg.reasoningEffort
        : undefined;
  return eff;
}

function summarizeToolInput(toolName: string, rawInput: unknown): { summary?: string; command?: string } {
  if (!rawInput) return {};
  if (typeof rawInput === 'string') return { summary: rawInput.slice(0, 400) };
  if (typeof rawInput === 'object') {
    const rec = rawInput as Record<string, unknown>;
    const command =
      typeof rec.command === 'string'
        ? rec.command
        : Array.isArray(rec.command)
          ? rec.command.map(String).join(' ')
          : typeof rec.cmd === 'string'
            ? rec.cmd
            : undefined;
    if (command) return { command, summary: command.slice(0, 400) };
    const filePath = typeof rec.file_path === 'string' ? rec.file_path : typeof rec.path === 'string' ? rec.path : undefined;
    if (filePath) return { summary: `${toolName}: ${filePath}` };
    const reason = typeof rec.reason === 'string' ? rec.reason : typeof rec.description === 'string' ? rec.description : undefined;
    if (reason) return { summary: reason.slice(0, 400) };
    try {
      return { summary: JSON.stringify(rec).slice(0, 400) };
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeCodexQuestions(params: Record<string, unknown>): {
  questions: PendingInteractionQuestion[];
  answerKeyById: Map<string, string>;
} | null {
  const rawList = Array.isArray(params.questions) ? params.questions : [];
  if (rawList.length === 0) return null;
  const questions: PendingInteractionQuestion[] = [];
  const answerKeyById = new Map<string, string>();
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i] as Record<string, unknown> | undefined;
    if (!item || typeof item !== 'object') continue;
    if (item.isSecret === true) return null;
    const id = String(item.id || `q_${i + 1}`);
    const question = String(item.question || '').trim();
    if (!question) continue;
    const header = typeof item.header === 'string' ? item.header : undefined;
    const rawOpts = Array.isArray(item.options) ? item.options : [];
    const options: Array<{ label: string; description?: string }> = [];
    for (const o of rawOpts) {
      if (!o || typeof o !== 'object') continue;
      const rec = o as Record<string, unknown>;
      const label = String(rec.label || '').trim();
      if (!label) continue;
      options.push({
        label,
        ...(typeof rec.description === 'string' ? { description: rec.description } : {})
      });
    }
    questions.push({
      id,
      header,
      question,
      options: options.length > 0 ? options : undefined,
      multiSelect: false,
      allowFreeText: Boolean(item.isOther) || options.length === 0
    });
    answerKeyById.set(id, question);
  }
  return questions.length > 0 ? { questions, answerKeyById } : null;
}

function normalizeClaudeQuestions(rawInput: unknown): PendingInteractionQuestion[] {
  if (!rawInput || typeof rawInput !== 'object') return [];
  const rec = rawInput as Record<string, unknown>;
  const rawList = Array.isArray(rec.questions) ? rec.questions : [];
  const questions: PendingInteractionQuestion[] = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const q = rawList[i] as Record<string, unknown> | undefined;
    if (!q || typeof q !== 'object') continue;
    const question = String(q.question || q.prompt || '').trim();
    if (!question) continue;
    const rawOpts = Array.isArray(q.options) ? q.options : [];
    const options: Array<{ label: string; description?: string }> = [];
    for (const o of rawOpts) {
      if (typeof o === 'string') {
        if (o.trim()) options.push({ label: o.trim() });
      } else if (o && typeof o === 'object') {
        const or = o as Record<string, unknown>;
        const label = String(or.label || or.value || '').trim();
        if (!label) continue;
        options.push({
          label,
          ...(typeof or.description === 'string' ? { description: or.description } : {})
        });
      }
    }
    questions.push({
      id: String(q.id || question),
      header: typeof q.header === 'string' ? q.header : undefined,
      question,
      options: options.length > 0 ? options : undefined,
      multiSelect: Boolean(q.multiSelect),
      allowFreeText: true
    });
  }
  return questions;
}

// ============================================================================
// 1. Codex App-Server Persistent Streaming Worker & Pool
//    Protocol verified against codex-cli 0.167+ & TaroBird app-server-adapter.ts
// ============================================================================

interface CodexRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

interface ActiveCodexTurn {
  threadId: string;
  turnId?: string;
  req: StreamingTurnRequest;
  output: string;
  answer: string;
  settled: boolean;
  interactionAbort: AbortController;
  resolve: (res: StreamingTurnResult) => void;
}

class CodexAppServerWorker {
  readonly key: string;
  private child: ChildProcess | null = null;
  private generation = 0;
  private nextId = 1;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private lineBuf = '';
  private stderrTail = '';
  private pendingRpc = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error & { code?: number }) => void }
  >();
  private activeTurns = new Map<string, ActiveCodexTurn>(); // threadId -> active turn
  private scopeThreads = new Map<string, string>(); // threadScopeKey -> threadId
  private loadedThreads = new Set<string>();
  private idleTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(
    key: string,
    private readonly launch: { command: string; prefixArgs: string[]; shell: boolean },
    private readonly appServerArgs: string[],
    private readonly cwd: string,
    private readonly env: NodeJS.ProcessEnv
  ) {
    this.key = key;
  }

  private touchIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.activeTurns.size > 0 || this.disposed) return;
    this.idleTimer = setTimeout(() => {
      if (this.activeTurns.size === 0) {
        this.terminateChild('idle timeout');
      }
    }, IDLE_WORKER_TTL_MS);
    this.idleTimer.unref?.();
  }

  private writeJsonRpc(obj: Record<string, unknown>): boolean {
    try {
      if (this.child?.stdin && !this.child.stdin.destroyed) {
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
        return true;
      }
    } catch {
      // broken pipe handled by close/error
    }
    return false;
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = CODEX_RPC_TIMEOUT_MS
  ): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        reject(new Error(`Codex app-server RPC timeout: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pendingRpc.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        }
      });
      if (!this.writeJsonRpc({ id, method, params })) {
        clearTimeout(timer);
        this.pendingRpc.delete(id);
        reject(new Error(`Codex app-server stdin unavailable for ${method}`));
      }
    });
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized && this.child && !this.child.killed) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const gen = ++this.generation;
      this.lineBuf = '';
      this.stderrTail = '';
      const child = spawn(this.launch.command, [...this.launch.prefixArgs, ...this.appServerArgs], {
        cwd: fs.existsSync(this.cwd) ? this.cwd : process.cwd(),
        env: { ...this.env, PYTHONUTF8: '1', FORCE_COLOR: '0' },
        shell: this.launch.shell,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
      this.child = child;
      const outDecoder = new StringDecoder('utf8');
      const errDecoder = new StringDecoder('utf8');

      child.stdout?.on('data', (chunk: Buffer) => {
        if (gen !== this.generation) return;
        this.handleStdout(outDecoder.write(chunk));
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (gen !== this.generation) return;
        this.stderrTail = (this.stderrTail + errDecoder.write(chunk)).slice(-6000);
      });
      child.stdin?.on('error', () => {
        // surfaced by close
      });
      child.once('error', (err) => {
        if (gen !== this.generation) return;
        this.failAll(`Codex app-server spawn error: ${err.message}`);
      });
      child.once('close', (code) => {
        if (gen !== this.generation) return;
        const tail = outDecoder.end();
        if (tail) this.handleStdout(`${tail}\n`);
        const errTail = errDecoder.end();
        if (errTail) this.stderrTail = (this.stderrTail + errTail).slice(-6000);
        this.failAll(
          this.stderrTail.trim() || `Codex app-server exited (code=${code ?? 'null'})`,
          code ?? 1
        );
      });

      await this.request(
        'initialize',
        {
          clientInfo: { name: 'MuseDeck', version: '1.6.0' },
          capabilities: { experimentalApi: true }
        },
        CODEX_INIT_TIMEOUT_MS
      );
      this.writeJsonRpc({ method: 'initialized', params: {} });
      this.initialized = true;
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  private handleStdout(chunk: string): void {
    this.lineBuf += chunk;
    const lines = this.lineBuf.split(/\r?\n/);
    this.lineBuf = lines.pop() || '';
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (!trimmed || !trimmed.startsWith('{')) continue;
      let parsed: CodexRpcMessage;
      try {
        parsed = JSON.parse(trimmed) as CodexRpcMessage;
      } catch {
        continue;
      }
      this.dispatchMessage(parsed);
    }
  }

  private dispatchMessage(msg: CodexRpcMessage): void {
    // 1. Response to client request
    if (typeof msg.id === 'number' && !msg.method && this.pendingRpc.has(msg.id)) {
      const entry = this.pendingRpc.get(msg.id)!;
      this.pendingRpc.delete(msg.id);
      if (msg.error) {
        const err = new Error(msg.error.message || `Codex RPC error ${msg.error.code}`) as Error & { code?: number };
        err.code = msg.error.code;
        entry.reject(err);
      } else {
        entry.resolve((msg.result || {}) as Record<string, unknown>);
      }
      return;
    }

    // 2. Server-to-client interactive request (approval / user input)
    if ((typeof msg.id === 'number' || typeof msg.id === 'string') && typeof msg.method === 'string') {
      void this.handleServerRequest(msg.id, msg.method, msg.params || {});
      return;
    }

    // 3. Notification
    if (typeof msg.method === 'string') {
      this.handleNotification(msg.method, msg.params || {});
    }
  }

  private findTurn(params: Record<string, unknown>): ActiveCodexTurn | undefined {
    const threadId = typeof params.threadId === 'string' ? params.threadId : '';
    if (threadId && this.activeTurns.has(threadId)) return this.activeTurns.get(threadId);
    const turnObj = params.turn as Record<string, unknown> | undefined;
    const turnId =
      typeof params.turnId === 'string'
        ? params.turnId
        : typeof turnObj?.id === 'string'
          ? turnObj.id
          : '';
    if (turnId) {
      for (const t of this.activeTurns.values()) {
        if (t.turnId === turnId) return t;
      }
    }
    return this.activeTurns.size === 1 ? Array.from(this.activeTurns.values())[0] : undefined;
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    const turn = this.findTurn(params);
    if (!turn || turn.settled) return;
    const now = new Date().toISOString();

    if (method === 'turn/started') {
      const tObj = params.turn as Record<string, unknown> | undefined;
      if (typeof tObj?.id === 'string' && !turn.turnId) {
        turn.turnId = tObj.id;
      }
      return;
    }

    if (method === 'item/agentMessage/delta') {
      const delta = typeof params.delta === 'string' ? params.delta : '';
      if (delta) {
        turn.output += delta;
        turn.answer += delta;
        turn.req.onDelta(delta);
        turn.req.onAnswerDelta?.(delta);
        turn.req.onStreamEvent({ type: 'assistant_text', at: now, text: delta, delta: true });
      }
      return;
    }

    if (
      method === 'item/reasoning/delta' ||
      method === 'item/reasoning/summaryTextDelta' ||
      method === 'item/reasoning/textDelta'
    ) {
      const delta = typeof params.delta === 'string' ? params.delta : '';
      if (delta) {
        turn.req.onStreamEvent({ type: 'thinking', at: now, text: delta, delta: true });
      }
      return;
    }

    if (method === 'turn/plan/updated') {
      const plan = Array.isArray(params.plan) ? params.plan : [];
      const steps = plan
        .map((p) => {
          if (!p || typeof p !== 'object') return null;
          const rec = p as Record<string, unknown>;
          return { step: String(rec.step || rec.content || ''), status: String(rec.status || 'pending') };
        })
        .filter((x): x is { step: string; status: string } => Boolean(x && x.step));
      if (steps.length > 0) {
        turn.req.onStreamEvent({ type: 'plan_update', at: now, steps });
      }
      return;
    }

    if (method === 'item/started') {
      const item = (params.item || {}) as Record<string, unknown>;
      const itemType = String(item.type || '');
      if (itemType === 'commandExecution' || itemType === 'fileChange' || itemType === 'mcpToolCall') {
        const toolName =
          itemType === 'commandExecution'
            ? 'Bash'
            : itemType === 'fileChange'
              ? 'FileChange'
              : String(item.tool || item.name || itemType);
        const { summary } = summarizeToolInput(toolName, item);
        turn.req.onStreamEvent({
          type: 'tool_use',
          at: now,
          toolUseId: typeof item.id === 'string' ? item.id : undefined,
          toolName,
          summary
        });
      }
      return;
    }

    if (method === 'item/completed') {
      const item = (params.item || {}) as Record<string, unknown>;
      const itemType = String(item.type || '');
      if (itemType === 'agentMessage') {
        const text = typeof item.text === 'string' ? item.text : '';
        if (text && !turn.answer.trim()) {
          turn.output += text;
          turn.answer = text;
          turn.req.onDelta(text);
          turn.req.onAnswerDelta?.(text);
        }
      } else if (itemType === 'commandExecution' || itemType === 'fileChange' || itemType === 'mcpToolCall') {
        const toolName =
          itemType === 'commandExecution'
            ? 'Bash'
            : itemType === 'fileChange'
              ? 'FileChange'
              : String(item.tool || item.name || itemType);
        const exitCode = typeof item.exitCode === 'number' ? item.exitCode : undefined;
        const aggregated = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput.slice(0, 600) : undefined;
        turn.req.onStreamEvent({
          type: 'tool_result',
          at: now,
          toolUseId: typeof item.id === 'string' ? item.id : undefined,
          toolName,
          output: aggregated,
          isError: (exitCode !== undefined && exitCode !== 0) || item.status === 'failed'
        });
      }
      return;
    }

    if (method === 'error') {
      const errObj = (params.error || params) as Record<string, unknown>;
      const msg = typeof errObj.message === 'string' ? errObj.message : '';
      const willRetry = params.willRetry === true;
      if (msg && !willRetry) {
        turn.output += `\n[Codex 错误] ${msg}`;
        turn.req.onDelta(`\n[Codex 错误] ${msg}`);
      }
      return;
    }

    if (method === 'turn/completed') {
      const completedTurn = (params.turn || {}) as Record<string, unknown>;
      const status = String(completedTurn.status || 'completed');
      const items = Array.isArray(completedTurn.items) ? (completedTurn.items as Array<Record<string, unknown>>) : [];
      // Extract final text from items if streaming deltas didn't deliver it
      if (!turn.answer.trim()) {
        const texts = items
          .filter((it) => it && it.type === 'agentMessage' && typeof it.text === 'string')
          .map((it) => String(it.text));
        if (texts.length > 0) {
          const joined = texts.join('\n\n');
          turn.answer = joined;
          if (!turn.output.includes(joined)) {
            turn.output += joined;
            turn.req.onDelta(joined);
          }
        }
      }
      const errObj = completedTurn.error as Record<string, unknown> | undefined;
      if (status === 'failed' && errObj && typeof errObj.message === 'string' && !turn.output.includes(errObj.message)) {
        turn.output += `\n${errObj.message}`;
        turn.req.onDelta(`\n${errObj.message}`);
      }
      const exitCode = status === 'completed' ? 0 : 1;
      this.settleTurn(turn, exitCode);
    }
  }

  private async handleServerRequest(
    reqId: number | string,
    method: string,
    params: Record<string, unknown>
  ): Promise<void> {
    const turn = this.findTurn(params);
    if (!turn || turn.settled) {
      if (method === 'item/tool/requestUserInput') {
        this.writeJsonRpc({ id: reqId, result: { answers: {} } });
      } else {
        this.writeJsonRpc({ id: reqId, result: { decision: 'cancel' } });
      }
      return;
    }

    if (method === 'item/tool/requestUserInput') {
      const normalized = normalizeCodexQuestions(params);
      if (!normalized) {
        this.writeJsonRpc({ id: reqId, result: { answers: {} } });
        return;
      }
      try {
        const decision = await turn.req.onInteractionRequest({
          kind: 'question',
          toolName: 'AskUserQuestion',
          title: 'Codex 需要你的决策确认',
          questions: normalized.questions,
          rawInput: params,
          allowSessionScope: false,
          abortSignal: turn.interactionAbort.signal
        });
        if (turn.settled || decision.behavior !== 'allow' || !decision.answers) {
          this.writeJsonRpc({ id: reqId, result: { answers: {} } });
          return;
        }
        const answers: Record<string, { answers: string[] }> = {};
        for (const q of normalized.questions) {
          const chosen = decision.answers[q.id] ?? decision.answers[q.question];
          if (chosen && chosen.trim()) {
            answers[q.id] = { answers: [chosen.trim()] };
          }
        }
        this.writeJsonRpc({ id: reqId, result: { answers } });
      } catch {
        this.writeJsonRpc({ id: reqId, result: { answers: {} } });
      }
      return;
    }

    if (
      method === 'item/commandExecution/requestApproval' ||
      method === 'execCommandApproval' ||
      method === 'item/fileChange/requestApproval' ||
      method === 'applyPatchApproval'
    ) {
      const isCmd = method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval';
      const toolName = isCmd ? 'Codex 命令执行审批' : 'Codex 文件修改审批';
      if (turn.req.permissionLevel === 'turbo' && !turn.req.readOnly) {
        this.writeJsonRpc({ id: reqId, result: { decision: 'accept' } });
        return;
      }
      const { command, summary } = summarizeToolInput(toolName, params);
      try {
        const decision = await turn.req.onInteractionRequest({
          kind: 'approval',
          toolName,
          title: toolName,
          summary,
          command,
          cwd: typeof params.cwd === 'string' ? params.cwd : turn.req.cwd,
          rawInput: params,
          allowSessionScope: true,
          abortSignal: turn.interactionAbort.signal
        });
        const mapped =
          decision.behavior !== 'allow'
            ? 'decline'
            : decision.scope === 'session'
              ? 'acceptForSession'
              : 'accept';
        this.writeJsonRpc({ id: reqId, result: { decision: mapped } });
      } catch {
        this.writeJsonRpc({ id: reqId, result: { decision: 'decline' } });
      }
      return;
    }

    this.writeJsonRpc({
      id: reqId,
      error: { code: -32601, message: `Unsupported Codex app-server request: ${method}` }
    });
  }

  private settleTurn(turn: ActiveCodexTurn, exitCode: number): void {
    if (turn.settled) return;
    turn.settled = true;
    turn.interactionAbort.abort();
    if (this.activeTurns.get(turn.threadId) === turn) {
      this.activeTurns.delete(turn.threadId);
    }
    this.touchIdle();
    turn.resolve({
      exitCode,
      output: turn.output.trim() || this.stderrTail.trim() || `(Codex turn 已结束，code=${exitCode})`,
      answer: turn.answer.trim() || turn.output.trim(),
      nativeSessionId: turn.threadId,
      protocol: 'codex-app-server'
    });
  }

  private failAll(reason: string, exitCode = 1): void {
    this.initialized = false;
    this.loadedThreads.clear();
    for (const [, p] of this.pendingRpc) p.reject(new Error(reason));
    this.pendingRpc.clear();
    for (const turn of Array.from(this.activeTurns.values())) {
      if (!turn.output.includes(reason)) {
        turn.output += (turn.output ? '\n' : '') + reason;
      }
      this.settleTurn(turn, exitCode);
    }
    this.activeTurns.clear();
    this.child = null;
  }

  async runTurn(req: StreamingTurnRequest): Promise<StreamingTurnResult> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    // 1. Initialize warm child (pre-commit: failure here is 100% safe to fall back!)
    try {
      await this.ensureInitialized();
    } catch (err) {
      this.terminateChild('init failed');
      return {
        exitCode: 1,
        output: '',
        answer: '',
        protocol: 'codex-app-server',
        preCommitFallback: true,
        fallbackReason: err instanceof Error ? err.message : String(err)
      };
    }

    // 2. Resolve thread (resume existing or start fresh)
    const approvalPolicy =
      req.readOnly || req.permissionLevel === 'ask_review'
        ? 'on-request'
        : req.permissionLevel === 'turbo'
          ? 'never'
          : 'on-request';
    const sandbox =
      req.readOnly || req.permissionLevel === 'ask_review'
        ? 'read-only'
        : req.permissionLevel === 'turbo'
          ? 'danger-full-access'
          : 'workspace-write';
    const sandboxPolicy =
      req.readOnly || req.permissionLevel === 'ask_review'
        ? { type: 'readOnly', networkAccess: false }
        : req.permissionLevel === 'turbo'
          ? { type: 'dangerFullAccess' }
          : { type: 'workspaceWrite' };

    let threadId = req.externalSessionId || (req.threadScopeKey ? this.scopeThreads.get(req.threadScopeKey) : undefined) || '';
    try {
      if (threadId && !this.loadedThreads.has(threadId)) {
        try {
          const resumed = await this.request('thread/resume', {
            threadId,
            cwd: fs.existsSync(req.cwd) ? req.cwd : process.cwd(),
            approvalPolicy,
            sandbox
          });
          const resumedId = String((resumed.thread as { id?: string } | undefined)?.id || threadId);
          threadId = resumedId;
          this.loadedThreads.add(threadId);
        } catch {
          threadId = '';
        }
      }
      if (!threadId) {
        const started = await this.request('thread/start', {
          cwd: fs.existsSync(req.cwd) ? req.cwd : process.cwd(),
          ...(req.model ? { model: req.model } : {}),
          approvalPolicy,
          sandbox
        });
        threadId = String((started.thread as { id?: string } | undefined)?.id || '');
        if (!threadId) throw new Error('Codex app-server did not return thread.id');
        this.loadedThreads.add(threadId);
      }
    } catch (err) {
      return {
        exitCode: 1,
        output: '',
        answer: '',
        protocol: 'codex-app-server',
        preCommitFallback: true,
        fallbackReason: err instanceof Error ? err.message : String(err)
      };
    }

    if (req.threadScopeKey) this.scopeThreads.set(req.threadScopeKey, threadId);
    req.onNativeSession?.(threadId);

    // 3. Submit turn/start and wire StreamingSessionHandle (steer + interrupt)
    return new Promise<StreamingTurnResult>((resolve) => {
      const turn: ActiveCodexTurn = {
        threadId,
        req,
        output: '',
        answer: '',
        settled: false,
        interactionAbort: new AbortController(),
        resolve
      };
      this.activeTurns.set(threadId, turn);

      const handle: StreamingSessionHandle = {
        protocol: 'codex-app-server',
        supportsSteer: true,
        steer: async (text: string): Promise<SteerTurnResult> => {
          const clean = text.trim();
          if (!clean) {
            return { ok: false, outcome: 'rejected', protocol: 'codex-app-server', reason: '纠偏内容不能为空' };
          }
          if (turn.settled || !turn.turnId || !this.child?.stdin) {
            return { ok: false, outcome: 'stale', protocol: 'codex-app-server', reason: '当前 Codex 轮次已结束或尚未就绪' };
          }
          const steerId = `steer-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
          try {
            await this.request(
              'turn/steer',
              {
                threadId: turn.threadId,
                expectedTurnId: turn.turnId,
                input: [{ type: 'text', text: clean }]
              },
              CODEX_STEER_TIMEOUT_MS
            );
            const now = new Date().toISOString();
            req.onStreamEvent({ type: 'steer_sent', at: now, steerId, text: clean, status: 'accepted' });
            req.onStreamEvent({ type: 'steer_applied', at: now, steerId, text: clean, status: 'applied' });
            req.onDelta(`\n\n[途中纠偏已注入] ${clean}\n`);
            return { ok: true, outcome: 'accepted', protocol: 'codex-app-server', steerId };
          } catch (err) {
            const code = (err as { code?: number })?.code;
            const msg = err instanceof Error ? err.message : String(err);
            const isStale =
              code === -32600 && (CODEX_STEER_NO_ACTIVE_TURN.test(msg) || CODEX_STEER_TURN_MISMATCH.test(msg));
            req.onStreamEvent({
              type: 'steer_applied',
              at: new Date().toISOString(),
              steerId,
              text: clean,
              status: 'rejected'
            });
            return {
              ok: false,
              outcome: isStale ? 'stale' : 'rejected',
              protocol: 'codex-app-server',
              reason: msg
            };
          }
        },
        interrupt: async () => {
          turn.interactionAbort.abort();
          if (turn.turnId) {
            try {
              await this.request('turn/interrupt', { threadId: turn.threadId, turnId: turn.turnId }, 3000);
            } catch {
              // ignore and settle
            }
          }
          this.settleTurn(turn, 130);
        },
        dispose: () => {
          turn.interactionAbort.abort();
          if (!turn.settled) this.settleTurn(turn, 130);
        }
      };
      req.onHandle(handle);

      const effort = normalizeEffort(req.reasoningEffort, req.cliCfg);
      this.request('turn/start', {
        threadId,
        approvalPolicy,
        sandboxPolicy,
        ...(req.model ? { model: req.model } : {}),
        ...(effort ? { effort } : {}),
        input: [{ type: 'text', text: req.prompt, text_elements: [] }]
      })
        .then((res) => {
          const startedId = String((res.turn as { id?: string } | undefined)?.id || '');
          if (startedId && !turn.turnId) {
            turn.turnId = startedId;
          }
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          turn.output += (turn.output ? '\n' : '') + msg;
          req.onDelta(msg);
          this.settleTurn(turn, 1);
        });
    });
  }

  terminateChild(_reason?: string): void {
    this.generation += 1;
    this.initialized = false;
    this.loadedThreads.clear();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const c = this.child;
    this.child = null;
    if (c) {
      try { c.stdin?.destroy(); } catch { /* ignore */ }
      try { c.stdout?.destroy(); } catch { /* ignore */ }
      try { c.stderr?.destroy(); } catch { /* ignore */ }
      try {
        if (!c.killed) c.kill('SIGTERM');
      } catch {
        // ignore
      }
      try { c.unref?.(); } catch { /* ignore */ }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.terminateChild('dispose');
    this.failAll('Codex app-server disposed', 130);
  }
}

// ============================================================================
// 2. Claude Code `stream-json` Persistent Bidirectional Worker & Pool
//    Protocol verified against Claude Code 2.1.x & TaroBird claude-stream-adapter.ts
// ============================================================================

interface ClaudeStreamFrame {
  type?: string;
  subtype?: string;
  session_id?: string;
  result?: string;
  is_error?: boolean;
  request_id?: string;
  event?: Record<string, unknown>;
  request?: {
    subtype?: string;
    tool_name?: string;
    toolName?: string;
    tool_use_id?: string;
    input?: unknown;
    tool_input?: unknown;
    toolInput?: unknown;
    cwd?: string;
  };
  message?: {
    content?: Array<{
      type?: string;
      text?: string;
      thinking?: string;
      name?: string;
      input?: unknown;
      id?: string;
      tool_use_id?: string;
      is_error?: boolean;
      content?: unknown;
    }>;
  };
  errors?: unknown;
}

interface ActiveClaudeTurn {
  req: StreamingTurnRequest;
  output: string;
  answer: string;
  sawPartialText: boolean;
  sawAnyFrame: boolean;
  settled: boolean;
  interactionAbort: AbortController;
  resolve: (res: StreamingTurnResult) => void;
}

class ClaudeStreamWorker {
  readonly key: string;
  private child: ChildProcess | null = null;
  private generation = 0;
  private lineBuf = '';
  private stderrTail = '';
  private currentSessionId = '';
  private activeTurn: ActiveClaudeTurn | null = null;
  private sessionApprovedKeys = new Set<string>();
  private idleTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(
    key: string,
    private readonly launch: { command: string; prefixArgs: string[]; shell: boolean },
    private readonly args: string[],
    private readonly cwd: string,
    private readonly env: NodeJS.ProcessEnv
  ) {
    this.key = key;
  }

  isBusy(): boolean {
    return Boolean(this.activeTurn && !this.activeTurn.settled);
  }

  private touchIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.isBusy() || this.disposed) return;
    this.idleTimer = setTimeout(() => {
      if (!this.isBusy()) this.terminateChild();
    }, IDLE_WORKER_TTL_MS);
    this.idleTimer.unref?.();
  }

  private writeJson(obj: Record<string, unknown>): boolean {
    try {
      if (this.child?.stdin && !this.child.stdin.destroyed) {
        this.child.stdin.write(`${JSON.stringify(obj)}\n`);
        return true;
      }
    } catch {
      // handled on close
    }
    return false;
  }

  private ensureChild(): Promise<void> {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const gen = ++this.generation;
      this.lineBuf = '';
      this.stderrTail = '';
      const child = spawn(this.launch.command, [...this.launch.prefixArgs, ...this.args], {
        cwd: fs.existsSync(this.cwd) ? this.cwd : process.cwd(),
        env: { ...this.env, PYTHONUTF8: '1', FORCE_COLOR: '0' },
        shell: this.launch.shell,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
      this.child = child;
      const outDecoder = new StringDecoder('utf8');
      const errDecoder = new StringDecoder('utf8');
      let spawnSettled = false;

      child.once('spawn', () => {
        if (spawnSettled) return;
        spawnSettled = true;
        resolve();
      });
      child.stdout?.on('data', (chunk: Buffer) => {
        if (gen !== this.generation) return;
        this.handleStdout(outDecoder.write(chunk));
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (gen !== this.generation) return;
        this.stderrTail = (this.stderrTail + errDecoder.write(chunk)).slice(-6000);
      });
      child.stdin?.on('error', () => {
        // surfaced on close
      });
      child.once('error', (err) => {
        if (!spawnSettled) {
          spawnSettled = true;
          reject(err);
        }
        if (gen !== this.generation) return;
        this.handleExit(1, err.message);
      });
      child.once('close', (code) => {
        if (!spawnSettled) {
          spawnSettled = true;
          reject(new Error(this.stderrTail.trim() || `Claude stream-json exited early (code=${code})`));
        }
        if (gen !== this.generation) return;
        const tail = outDecoder.end();
        if (tail) this.handleStdout(`${tail}\n`);
        const errTail = errDecoder.end();
        if (errTail) this.stderrTail = (this.stderrTail + errTail).slice(-6000);
        this.handleExit(code ?? 1, this.stderrTail.trim());
      });
    });
  }

  private handleStdout(chunk: string): void {
    this.lineBuf += chunk;
    const lines = this.lineBuf.split(/\r?\n/);
    this.lineBuf = lines.pop() || '';
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (!trimmed || !trimmed.startsWith('{')) continue;
      let frame: ClaudeStreamFrame;
      try {
        frame = JSON.parse(trimmed) as ClaudeStreamFrame;
      } catch {
        continue;
      }
      this.handleFrame(frame);
    }
  }

  private handleFrame(frame: ClaudeStreamFrame): void {
    const turn = this.activeTurn;
    if (typeof frame.session_id === 'string' && frame.session_id) {
      this.currentSessionId = frame.session_id;
      turn?.req.onNativeSession?.(frame.session_id);
    }
    if (!turn || turn.settled) return;
    turn.sawAnyFrame = true;
    const now = new Date().toISOString();

    // 1. Control request (tool approval / AskUserQuestion)
    if (frame.type === 'control_request' && typeof frame.request_id === 'string') {
      void this.handleControlRequest(turn, frame.request_id, frame.request || {});
      return;
    }

    // 2. Partial streaming events (text_delta / thinking_delta)
    if (frame.type === 'stream_event' && frame.event && typeof frame.event === 'object') {
      const ev = frame.event;
      if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta === 'object') {
        const delta = ev.delta as Record<string, unknown>;
        if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
          turn.sawPartialText = true;
          turn.output += delta.text;
          turn.answer += delta.text;
          turn.req.onDelta(delta.text);
          turn.req.onAnswerDelta?.(delta.text);
          turn.req.onStreamEvent({ type: 'assistant_text', at: now, text: delta.text, delta: true });
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
          turn.req.onStreamEvent({ type: 'thinking', at: now, text: delta.thinking, delta: true });
        }
      }
      return;
    }

    // 3. Complete assistant content blocks (fallback text + tool_use)
    if (frame.type === 'assistant' && Array.isArray(frame.message?.content)) {
      for (const block of frame.message.content) {
        if (!block) continue;
        if (block.type === 'text' && typeof block.text === 'string' && block.text && !turn.sawPartialText) {
          turn.output += block.text;
          turn.answer += block.text;
          turn.req.onDelta(block.text);
          turn.req.onAnswerDelta?.(block.text);
          turn.req.onStreamEvent({ type: 'assistant_text', at: now, text: block.text, delta: false });
        } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking) {
          turn.req.onStreamEvent({ type: 'thinking', at: now, text: block.thinking, delta: false });
        } else if (block.type === 'tool_use' && typeof block.name === 'string') {
          const { summary } = summarizeToolInput(block.name, block.input);
          turn.req.onStreamEvent({
            type: 'tool_use',
            at: now,
            toolUseId: block.id,
            toolName: block.name,
            summary,
            input: block.input
          });
        }
      }
      return;
    }

    // 4. Tool results inside synthetic user frames
    if (frame.type === 'user' && Array.isArray(frame.message?.content)) {
      for (const block of frame.message.content) {
        if (block && block.type === 'tool_result') {
          const outText =
            typeof block.content === 'string'
              ? block.content.slice(0, 600)
              : Array.isArray(block.content)
                ? block.content
                    .map((c) => (c && typeof c === 'object' ? String((c as Record<string, unknown>).text || '') : String(c)))
                    .join('\n')
                    .slice(0, 600)
                : undefined;
          turn.req.onStreamEvent({
            type: 'tool_result',
            at: now,
            toolUseId: block.tool_use_id,
            output: outText,
            isError: Boolean(block.is_error)
          });
        }
      }
      return;
    }

    // 5. Authoritative turn completion frame
    if (frame.type === 'result') {
      const resultText = typeof frame.result === 'string' ? frame.result : '';
      if (resultText && !turn.answer.trim()) {
        turn.answer = resultText;
        if (!turn.output.includes(resultText)) {
          turn.output += resultText;
          turn.req.onDelta(resultText);
          turn.req.onAnswerDelta?.(resultText);
        }
      }
      const exitCode = frame.is_error ? 1 : 0;
      this.settleTurn(turn, exitCode);
    }
  }

  private async handleControlRequest(
    turn: ActiveClaudeTurn,
    requestId: string,
    request: NonNullable<ClaudeStreamFrame['request']>
  ): Promise<void> {
    if (request.subtype !== 'can_use_tool') {
      this.writeJson({
        type: 'control_response',
        response: { subtype: 'error', request_id: requestId, error: 'Unsupported control request' }
      });
      return;
    }

    const toolName = String(request.tool_name || request.toolName || 'UnknownTool');
    const toolInput = request.input ?? request.tool_input ?? request.toolInput ?? {};
    const isQuestion = toolName === 'AskUserQuestion';
    const approvalKey = `${toolName}:${JSON.stringify(toolInput).slice(0, 240)}`;

    const respond = (decision: InteractionResolution) => {
      if (turn.settled) return;
      if (decision.behavior !== 'allow') {
        this.writeJson({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: requestId,
            response: { behavior: 'deny', message: decision.note || 'Denied by the user.' }
          }
        });
        return;
      }
      const updatedInput =
        isQuestion && decision.answers
          ? {
              ...(toolInput && typeof toolInput === 'object' ? (toolInput as Record<string, unknown>) : {}),
              answers: decision.answers
            }
          : toolInput;
      this.writeJson({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: requestId,
          response: { behavior: 'allow', updatedInput: updatedInput ?? {} }
        }
      });
    };

    if (!isQuestion && (turn.req.permissionLevel === 'turbo' || this.sessionApprovedKeys.has(approvalKey))) {
      respond({ behavior: 'allow', scope: 'session' });
      return;
    }

    const { command, summary } = summarizeToolInput(toolName, toolInput);
    const questions = isQuestion ? normalizeClaudeQuestions(toolInput) : undefined;
    try {
      const decision = await turn.req.onInteractionRequest({
        kind: isQuestion ? 'question' : 'approval',
        toolName,
        title: isQuestion ? 'Claude 需要你的决策确认' : `Claude 工具审批 · ${toolName}`,
        summary,
        command,
        cwd: typeof request.cwd === 'string' ? request.cwd : turn.req.cwd,
        questions: questions && questions.length > 0 ? questions : undefined,
        rawInput: toolInput,
        allowSessionScope: !isQuestion,
        abortSignal: turn.interactionAbort.signal
      });
      if (!isQuestion && decision.behavior === 'allow' && decision.scope === 'session') {
        this.sessionApprovedKeys.add(approvalKey);
      }
      respond(decision);
    } catch {
      respond({ behavior: 'deny' });
    }
  }

  private settleTurn(turn: ActiveClaudeTurn, exitCode: number, preCommitFallback = false, fallbackReason?: string): void {
    if (turn.settled) return;
    turn.settled = true;
    turn.interactionAbort.abort();
    if (this.activeTurn === turn) this.activeTurn = null;
    this.touchIdle();
    turn.resolve({
      exitCode,
      output: turn.output.trim() || this.stderrTail.trim() || `(Claude stream 结束，code=${exitCode})`,
      answer: turn.answer.trim() || turn.output.trim(),
      nativeSessionId: this.currentSessionId || undefined,
      protocol: 'claude-stream-json',
      preCommitFallback,
      fallbackReason
    });
  }

  private handleExit(code: number, detail: string): void {
    this.child = null;
    const turn = this.activeTurn;
    if (!turn || turn.settled) return;
    // Detect unsupported CLI flags before any stream-json frame arrived -> safe fallback to legacy mode!
    const flagRejected =
      !turn.sawAnyFrame &&
      /unknown option|unrecognized|invalid argument|permission-prompt-tool|input-format/i.test(detail);
    if (flagRejected) {
      this.settleTurn(turn, code, true, detail);
      return;
    }
    if (detail && !turn.output.includes(detail)) {
      turn.output += (turn.output ? '\n' : '') + detail;
    }
    this.settleTurn(turn, code, false);
  }

  async runTurn(req: StreamingTurnRequest): Promise<StreamingTurnResult> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    try {
      await this.ensureChild();
    } catch (err) {
      this.terminateChild();
      return {
        exitCode: 1,
        output: '',
        answer: '',
        protocol: 'claude-stream-json',
        preCommitFallback: true,
        fallbackReason: err instanceof Error ? err.message : String(err)
      };
    }

    return new Promise<StreamingTurnResult>((resolve) => {
      const turn: ActiveClaudeTurn = {
        req,
        output: '',
        answer: '',
        sawPartialText: false,
        sawAnyFrame: false,
        settled: false,
        interactionAbort: new AbortController(),
        resolve
      };
      this.activeTurn = turn;

      const handle: StreamingSessionHandle = {
        protocol: 'claude-stream-json',
        supportsSteer: true,
        steer: async (text: string): Promise<SteerTurnResult> => {
          const clean = text.trim();
          if (!clean) {
            return { ok: false, outcome: 'rejected', protocol: 'claude-stream-json', reason: '纠偏内容不能为空' };
          }
          if (turn.settled || !this.child?.stdin || this.child.killed) {
            return { ok: false, outcome: 'stale', protocol: 'claude-stream-json', reason: '当前 Claude 轮次已结束' };
          }
          const steerId = `steer-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
          const ok = this.writeJson({
            type: 'user',
            uuid: crypto.randomUUID(),
            message: { role: 'user', content: [{ type: 'text', text: clean }] },
            origin: { kind: 'human' }
          });
          if (!ok) {
            return { ok: false, outcome: 'stale', protocol: 'claude-stream-json', reason: 'Claude 输入流不可用' };
          }
          const now = new Date().toISOString();
          req.onStreamEvent({ type: 'steer_sent', at: now, steerId, text: clean, status: 'accepted' });
          req.onDelta(`\n\n[途中纠偏已注入] ${clean}\n`);
          return { ok: true, outcome: 'accepted', protocol: 'claude-stream-json', steerId };
        },
        interrupt: async () => {
          turn.interactionAbort.abort();
          this.writeJson({
            type: 'control_request',
            request_id: `int-${crypto.randomUUID()}`,
            request: { subtype: 'interrupt' }
          });
          await new Promise<void>((r) => {
            const t = setTimeout(r, 800);
            t.unref?.();
          });
          if (!turn.settled) {
            this.terminateChild();
            this.settleTurn(turn, 130);
          }
        },
        dispose: () => {
          turn.interactionAbort.abort();
          if (!turn.settled) {
            this.terminateChild();
            this.settleTurn(turn, 130);
          }
        }
      };
      req.onHandle(handle);

      const wrote = this.writeJson({
        type: 'user',
        uuid: crypto.randomUUID(),
        message: { role: 'user', content: [{ type: 'text', text: req.prompt }] }
      });
      if (!wrote) {
        this.terminateChild();
        this.settleTurn(turn, 1, true, 'Claude stdin closed before prompt write');
      }
    });
  }

  terminateChild(): void {
    this.generation += 1;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const c = this.child;
    this.child = null;
    if (c) {
      try { c.stdin?.destroy(); } catch { /* ignore */ }
      try { c.stdout?.destroy(); } catch { /* ignore */ }
      try { c.stderr?.destroy(); } catch { /* ignore */ }
      try {
        if (!c.killed) c.kill('SIGTERM');
      } catch {
        // ignore
      }
      try { c.unref?.(); } catch { /* ignore */ }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.terminateChild();
    if (this.activeTurn && !this.activeTurn.settled) {
      this.settleTurn(this.activeTurn, 130);
    }
  }
}

// ============================================================================
// 3. StreamingAdapterRegistry — Orchestrates Codex / Claude / ACP + Graceful Fallback
// ============================================================================

export class StreamingAdapterRegistry {
  private codexWorkers = new Map<string, CodexAppServerWorker>();
  private claudeWorkers = new Map<string, ClaudeStreamWorker>();

  /**
   * Decides which streaming protocol to attempt for a built-in CLI.
   * Returns null to use the legacy one-shot process runner directly.
   */
  resolveBuiltinProtocol(agentId: string, cliCfg?: CliUserConfig): ExecutionProtocol | null {
    if (cliCfg?.streamingProtocol === 'process') return null;
    if (process.env.MUSEDECK_CLI_PROTOCOL === 'process') return null;
    if (agentId === 'codex') return 'codex-app-server';
    if (agentId === 'claude') return 'claude-stream-json';
    if (agentId === 'antigravity' || agentId === 'opencode') return 'acp';
    return null;
  }

  private buildCodexAppServerArgs(req: StreamingTurnRequest): string[] {
    const args: string[] = [];
    const effort = normalizeEffort(req.reasoningEffort, req.cliCfg);
    if (req.readOnly || req.permissionLevel === 'ask_review') {
      args.push('-c', 'sandbox_mode="read-only"');
    } else if (req.permissionLevel === 'turbo') {
      args.push('-c', 'sandbox_mode="danger-full-access"');
    } else {
      args.push('-c', 'sandbox_mode="workspace-write"');
    }
    if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
    if (req.model) args.push('-c', `model="${req.model}"`);
    if (req.cliCfg?.authMode === 'api_key' && req.cliCfg.apiKey) {
      const protocol = req.cliCfg.apiProtocol || defaultProtocolForCli('codex');
      const { baseUrl } = resolveProtocolEndpoints(protocol, req.cliCfg.baseUrl, 'codex');
      const wireApi = protocol === 'openai_chat' ? 'chat' : 'responses';
      args.push(
        '-c', 'model_provider="fmc_api"',
        '-c', 'model_providers.fmc_api.name="FMC Custom API"',
        '-c', `model_providers.fmc_api.base_url="${baseUrl}"`,
        '-c', `model_providers.fmc_api.wire_api="${wireApi}"`,
        '-c', 'model_providers.fmc_api.env_key="FMC_CODEX_API_KEY"'
      );
    }
    args.push('app-server');
    return args;
  }

  private buildClaudeStreamArgs(req: StreamingTurnRequest): string[] {
    const args = [
      '-p',
      '--verbose',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--permission-prompt-tool',
      'stdio'
    ];
    if (req.externalSessionId) {
      args.push('-r', req.externalSessionId);
    }
    if (req.readOnly || req.permissionLevel === 'ask_review') {
      args.push('--permission-mode', 'plan');
    } else if (req.permissionLevel === 'turbo') {
      args.push('--dangerously-skip-permissions');
    } else if (req.permissionLevel === 'auto') {
      args.push('--permission-mode', 'acceptEdits');
    } else {
      args.push('--permission-mode', 'default');
    }
    const effort = normalizeEffort(req.reasoningEffort, req.cliCfg);
    if (effort) {
      args.push('--effort', effort === 'xhigh' ? 'max' : effort);
    }
    if (req.model) {
      args.push('--model', req.model);
    }
    const extras = !req.readOnly && req.cliCfg?.extraArgs?.trim() ? req.cliCfg.extraArgs.trim().split(/\s+/) : [];
    args.push(...extras);
    return args;
  }

  async runBuiltinStreaming(
    protocol: ExecutionProtocol,
    req: StreamingTurnRequest
  ): Promise<StreamingTurnResult> {
    if (protocol === 'codex-app-server') {
      const appArgs = this.buildCodexAppServerArgs(req);
      const workerKey = hashShort(
        JSON.stringify([req.executable, req.cwd, req.permissionLevel, Boolean(req.readOnly), appArgs])
      );
      let worker = this.codexWorkers.get(workerKey);
      if (!worker) {
        worker = new CodexAppServerWorker(workerKey, req.launch, appArgs, req.cwd, req.env);
        this.codexWorkers.set(workerKey, worker);
      }
      const res = await worker.runTurn(req);
      if (res.preCommitFallback) {
        worker.dispose();
        this.codexWorkers.delete(workerKey);
      }
      return res;
    }

    if (protocol === 'claude-stream-json') {
      const streamArgs = this.buildClaudeStreamArgs(req);
      const baseKey = hashShort(
        JSON.stringify([
          req.executable,
          req.cwd,
          req.threadScopeKey || '',
          req.externalSessionId || '',
          streamArgs
        ])
      );
      let worker = this.claudeWorkers.get(baseKey);
      // Never collide two concurrent turns onto the same Claude stdin pipe
      const key = worker && worker.isBusy() ? `${baseKey}-${req.taskId}` : baseKey;
      worker = this.claudeWorkers.get(key);
      if (!worker) {
        worker = new ClaudeStreamWorker(key, req.launch, streamArgs, req.cwd, req.env);
        this.claudeWorkers.set(key, worker);
      }
      const res = await worker.runTurn(req);
      if (res.preCommitFallback || key !== baseKey) {
        worker.dispose();
        this.claudeWorkers.delete(key);
      }
      return res;
    }

    if (protocol === 'acp') {
      const acpArgs = ['acp'];
      if (req.agentId === 'antigravity') {
        if (req.readOnly || req.permissionLevel === 'ask_review') {
          acpArgs.push('--mode', 'plan');
        } else if (req.permissionLevel === 'turbo') {
          acpArgs.push('--dangerously-skip-permissions');
        }
      }
      const res = await runAcpPrompt({
        command: req.launch.command,
        args: [...req.launch.prefixArgs, ...acpArgs],
        cwd: req.cwd,
        env: req.env,
        prompt: req.prompt,
        permissionLevel: req.readOnly ? 'ask_review' : req.permissionLevel,
        model: req.model,
        resumeSessionId: req.externalSessionId,
        onDelta: (chunk) => {
          req.onDelta(chunk);
          req.onAnswerDelta?.(chunk);
        },
        onStreamEvent: req.onStreamEvent,
        onInteractionRequest: req.onInteractionRequest,
        onHandle: req.onHandle
      });
      if (res.sessionId) req.onNativeSession?.(res.sessionId);
      return {
        exitCode: res.exitCode,
        output: res.output,
        answer: res.output,
        nativeSessionId: res.sessionId,
        protocol: 'acp',
        preCommitFallback: res.preCommitFailure,
        fallbackReason: res.preCommitFailure ? 'ACP handshake unavailable' : undefined
      };
    }

    return {
      exitCode: 1,
      output: '',
      answer: '',
      protocol: 'process',
      preCommitFallback: true,
      fallbackReason: 'Not a streaming protocol'
    };
  }

  dispose(): void {
    for (const w of this.codexWorkers.values()) w.dispose();
    this.codexWorkers.clear();
    for (const w of this.claudeWorkers.values()) w.dispose();
    this.claudeWorkers.clear();
  }
}
