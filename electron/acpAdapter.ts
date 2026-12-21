import { ChildProcess, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import { PermissionLevel } from './store';
import type {
  InteractionResolution,
  PendingInteractionQuestion,
  SteerTurnResult,
  StreamingSessionHandle,
  TaskStreamEvent
} from './cliStreamingAdapters';

export interface AcpInteractionPayload {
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

export interface AcpRunParams {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  prompt: string;
  permissionLevel: PermissionLevel;
  onDelta: (chunk: string) => void;
  onProcess?: (proc: ChildProcess) => void;
  onStreamEvent?: (ev: TaskStreamEvent) => void;
  onInteractionRequest?: (req: AcpInteractionPayload) => Promise<InteractionResolution>;
  onHandle?: (handle: StreamingSessionHandle) => void;
  /** Optional model / effort hint (best-effort session/set_config_option when supported) */
  model?: string;
  /** Existing ACP session id to try session/load before falling back to session/new */
  resumeSessionId?: string;
}

export interface AcpRunResult {
  exitCode: number;
  output: string;
  sessionId?: string;
  /** True when the process failed before any prompt was sent, allowing caller to fall back cleanly. */
  preCommitFailure?: boolean;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

const QUESTION_TOOL_NAMES = new Set([
  'AskUserQuestion',
  'ask_question',
  'ask_user_question',
  'request_user_input'
]);

function extractQuestionsFromAcpInput(
  rawInput: unknown,
  title: string,
  options: Array<{ optionId?: string; kind?: string; name?: string }>
): PendingInteractionQuestion[] {
  if (rawInput && typeof rawInput === 'object') {
    const rec = rawInput as Record<string, unknown>;
    if (Array.isArray(rec.questions) && rec.questions.length > 0) {
      const normalized: PendingInteractionQuestion[] = [];
      for (let i = 0; i < rec.questions.length; i += 1) {
        const q = rec.questions[i] as Record<string, unknown> | undefined;
        if (!q || typeof q !== 'object') continue;
        const text = String(q.question || q.prompt || q.title || '').trim();
        if (!text) continue;
        const rawOpts = Array.isArray(q.options) ? q.options : [];
        const mappedOpts = rawOpts
          .map((o) => {
            if (typeof o === 'string') return { label: o };
            if (o && typeof o === 'object') {
              const or = o as Record<string, unknown>;
              const label = String(or.label || or.name || or.value || '').trim();
              if (!label) return null;
              return {
                label,
                description: typeof or.description === 'string' ? or.description : undefined
              };
            }
            return null;
          })
          .filter((x): x is { label: string; description?: string } => Boolean(x));
        normalized.push({
          id: String(q.id || `q_${i + 1}`),
          header: typeof q.header === 'string' ? q.header : undefined,
          question: text,
          options: mappedOpts.length > 0 ? mappedOpts : undefined,
          multiSelect: Boolean(q.multiSelect || q.is_multi_select),
          allowFreeText: q.allowFreeText !== false
        });
      }
      if (normalized.length > 0) return normalized;
    }
  }
  const choiceOpts = options
    .filter((o) => (o.kind === 'allow_once' || o.kind === 'allow_always') && Boolean(o.name?.trim()))
    .map((o) => ({ label: String(o.name).trim() }));
  return [
    {
      id: 'choice',
      question: title || '请选择一个选项',
      options: choiceOpts.length > 0 ? choiceOpts : undefined,
      allowFreeText: true
    }
  ];
}

/**
 * Universal ACP (Agent Client Protocol) JSON-RPC 2.0 stdio client.
 * Upgraded for Phase 3:
 * - Structured stream events (thinking, assistant_text, tool_use, tool_result, plan_update)
 * - Native approval & AskUserQuestion / elicitation pass-through to Desktop & Mobile UI
 * - Mid-turn steer via concurrent `session/prompt` takeover (modeled on TaroBird antigravity-acp-adapter)
 * - Graceful `session/cancel` before SIGTERM
 * - Pre-commit failure signaling so callers can fall back cleanly on older binaries
 */
export function runAcpPrompt(params: AcpRunParams): Promise<AcpRunResult> {
  return new Promise((resolve) => {
    const cwd = fs.existsSync(params.cwd) ? params.cwd : process.cwd();
    const child = spawn(params.command, params.args, {
      cwd,
      env: { ...params.env, PYTHONUTF8: '1', FORCE_COLOR: '0' },
      shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(params.command),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    params.onProcess?.(child);

    let nextId = 1;
    let output = '';
    let stderrBuf = '';
    let settled = false;
    let promptCommitted = false;
    let sessionId = '';
    let lineBuf = '';
    let pendingInteractionCount = 0;
    let activePromptCount = 0;
    const interactionAbort = new AbortController();
    const sessionApprovedTools = new Set<string>();
    const pending = new Map<
      number,
      { resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void }
    >();

    const emitEvent = (ev: Omit<TaskStreamEvent, 'at'>) => {
      params.onStreamEvent?.({ ...ev, at: new Date().toISOString() });
    };

    const finish = (exitCode: number, preCommitFailure = false) => {
      if (settled) return;
      settled = true;
      interactionAbort.abort();
      for (const [, p] of pending) p.reject(new Error('ACP session closed'));
      pending.clear();
      try { child.stdin?.destroy(); } catch { /* ignore */ }
      try { child.stdout?.destroy(); } catch { /* ignore */ }
      try { child.stderr?.destroy(); } catch { /* ignore */ }
      try {
        if (!child.killed) child.kill('SIGTERM');
      } catch {
        // ignore
      }
      try { child.unref?.(); } catch { /* ignore */ }
      const finalOut = output.trim() || stderrBuf.trim() || `(ACP 进程已退出，code=${exitCode})`;
      resolve({
        exitCode,
        output: finalOut,
        sessionId: sessionId || undefined,
        preCommitFailure
      });
    };

    const sendRaw = (obj: Record<string, unknown>): boolean => {
      try {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
          return true;
        }
      } catch {
        // ignore broken pipe
      }
      return false;
    };

    const callRpc = (method: string, rpcParams: Record<string, unknown>, timeoutMs = 45_000) => {
      const id = nextId++;
      return new Promise<Record<string, unknown>>((res, rej) => {
        const t = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`ACP RPC timeout: ${method}`));
        }, timeoutMs);
        t.unref?.();
        pending.set(id, {
          resolve: (v) => {
            clearTimeout(t);
            res(v);
          },
          reject: (e) => {
            clearTimeout(t);
            rej(e);
          }
        });
        if (!sendRaw({ id, method, params: rpcParams })) {
          clearTimeout(t);
          pending.delete(id);
          rej(new Error(`ACP stdin unavailable for ${method}`));
        }
      });
    };

    const emitDelta = (text: string) => {
      if (!text) return;
      output += text;
      params.onDelta(text);
    };

    let finishPromptDrain: (() => void) | null = null;
    const checkAllPromptsDone = () => {
      if (activePromptCount <= 0 && finishPromptDrain) {
        const fn = finishPromptDrain;
        finishPromptDrain = null;
        fn();
      }
    };

    const handlePermissionRequest = async (msg: JsonRpcMessage) => {
      const reqId = msg.id!;
      const reqParams = (msg.params || {}) as Record<string, unknown>;
      const toolCall = (reqParams.toolCall || reqParams.tool_call || {}) as Record<string, unknown>;
      const options = Array.isArray(reqParams.options)
        ? (reqParams.options as Array<{ optionId?: string; kind?: string; name?: string }>)
        : [];
      const title = String(toolCall.title || toolCall.name || reqParams.title || '工具调用').trim();
      const toolName = String(toolCall.name || title || 'acp_tool').trim();
      const rawInput = toolCall.rawInput ?? toolCall.input ?? reqParams.input;
      const isQuestion = QUESTION_TOOL_NAMES.has(toolName);
      const allowOnce = options.find((o) => o.kind === 'allow_once') || options.find((o) => o.kind === 'allow_always') || options[0];
      const allowAlways = options.find((o) => o.kind === 'allow_always') || allowOnce;
      const rejectOpt = options.find((o) => o.kind === 'reject_once') || options.find((o) => o.kind === 'reject_always');

      // Fast path for non-question tool approvals when permissionLevel is auto/turbo or already approved in this session
      if (!isQuestion && (params.permissionLevel === 'turbo' || params.permissionLevel === 'auto' || sessionApprovedTools.has(toolName))) {
        sendRaw({
          id: reqId,
          result: allowOnce?.optionId
            ? { outcome: { outcome: 'selected', optionId: allowOnce.optionId } }
            : { outcome: { outcome: 'cancelled' } }
        });
        return;
      }

      if (!params.onInteractionRequest) {
        sendRaw({
          id: reqId,
          result: rejectOpt?.optionId
            ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
            : { outcome: { outcome: 'cancelled' } }
        });
        return;
      }

      pendingInteractionCount += 1;
      try {
        const questions = isQuestion ? extractQuestionsFromAcpInput(rawInput, title, options) : undefined;
        const command =
          rawInput && typeof rawInput === 'object' && typeof (rawInput as Record<string, unknown>).command === 'string'
            ? String((rawInput as Record<string, unknown>).command)
            : undefined;
        const decision = await params.onInteractionRequest({
          kind: isQuestion ? 'question' : 'approval',
          toolName,
          title: isQuestion ? `提问 · ${title}` : `审批 · ${title}`,
          summary: command || (typeof rawInput === 'string' ? rawInput.slice(0, 400) : undefined),
          command,
          cwd,
          questions,
          rawInput,
          allowSessionScope: !isQuestion && Boolean(allowAlways?.optionId),
          abortSignal: interactionAbort.signal
        });
        if (settled) return;
        if (decision.behavior === 'allow') {
          if (!isQuestion && decision.scope === 'session') {
            sessionApprovedTools.add(toolName);
          }
          const picked = decision.scope === 'session' ? allowAlways : allowOnce;
          const resultPayload: Record<string, unknown> = picked?.optionId
            ? { outcome: { outcome: 'selected', optionId: picked.optionId } }
            : { outcome: { outcome: 'cancelled' } };
          if (isQuestion && decision.answers) {
            resultPayload._meta = {
              updatedInput: {
                ...(rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {}),
                answers: decision.answers
              }
            };
          }
          sendRaw({ id: reqId, result: resultPayload });
        } else {
          sendRaw({
            id: reqId,
            result: rejectOpt?.optionId
              ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
              : { outcome: { outcome: 'cancelled' } }
          });
        }
      } catch {
        if (!settled) {
          sendRaw({
            id: reqId,
            result: rejectOpt?.optionId
              ? { outcome: { outcome: 'selected', optionId: rejectOpt.optionId } }
              : { outcome: { outcome: 'cancelled' } }
          });
        }
      } finally {
        pendingInteractionCount = Math.max(0, pendingInteractionCount - 1);
      }
    };

    const handleElicitationRequest = async (msg: JsonRpcMessage) => {
      const reqId = msg.id!;
      const reqParams = (msg.params || {}) as Record<string, unknown>;
      const schema = (reqParams.requestedSchema || {}) as Record<string, unknown>;
      const props = (schema.properties || {}) as Record<string, Record<string, unknown>>;
      const entries = Object.entries(props);
      if (!params.onInteractionRequest || entries.length === 0) {
        sendRaw({ id: reqId, result: { action: 'decline' } });
        return;
      }
      const questions: PendingInteractionQuestion[] = entries.map(([key, prop]) => {
        const enumVals = Array.isArray(prop?.enum) ? prop.enum.map((v) => String(v)) : [];
        return {
          id: key,
          header: String(prop?.title || key),
          question: String(prop?.description || prop?.title || key),
          options: enumVals.length > 0 ? enumVals.map((label) => ({ label })) : undefined,
          allowFreeText: enumVals.length === 0
        };
      });
      pendingInteractionCount += 1;
      try {
        const decision = await params.onInteractionRequest({
          kind: 'question',
          toolName: 'AskUserQuestion',
          title: String(reqParams.message || '请补充确认信息'),
          questions,
          rawInput: reqParams,
          allowSessionScope: false,
          abortSignal: interactionAbort.signal
        });
        if (settled) return;
        if (decision.behavior === 'allow' && decision.answers) {
          const content: Record<string, unknown> = {};
          for (const q of questions) {
            const val = decision.answers[q.id] ?? decision.answers[q.question];
            if (val !== undefined) content[q.id] = val;
          }
          sendRaw({ id: reqId, result: { action: 'accept', content } });
        } else {
          sendRaw({ id: reqId, result: { action: 'decline' } });
        }
      } catch {
        if (!settled) sendRaw({ id: reqId, result: { action: 'cancel' } });
      } finally {
        pendingInteractionCount = Math.max(0, pendingInteractionCount - 1);
      }
    };

    const handleIncoming = (msg: JsonRpcMessage) => {
      // 1. Response to our outgoing request
      if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) {
          const err = new Error(msg.error.message || `ACP error ${msg.error.code}`) as Error & { code?: number };
          err.code = msg.error.code;
          entry.reject(err);
        } else {
          entry.resolve((msg.result || {}) as Record<string, unknown>);
        }
        return;
      }

      // 2. Streaming session/update notification from ACP agent
      if (msg.method === 'session/update' && msg.params) {
        const upd = (msg.params.update || msg.params) as Record<string, unknown>;
        const kind = String(upd.sessionUpdate || upd.type || '');
        const content = upd.content as Record<string, unknown> | undefined;
        if (kind === 'agent_message_chunk' || kind === 'text_delta') {
          const text = String(content?.text || upd.text || upd.delta || '');
          if (text) {
            emitEvent({ type: 'assistant_text', text, delta: true });
            emitDelta(text);
          }
        } else if (kind === 'agent_thought_chunk' || kind === 'thought_delta') {
          const text = String(content?.text || upd.text || upd.delta || '');
          if (text) emitEvent({ type: 'thinking', text, delta: true });
        } else if (kind === 'tool_call') {
          const title = String(upd.title || upd.name || 'tool');
          const toolUseId = String(upd.toolCallId || upd.id || '');
          emitEvent({
            type: 'tool_use',
            toolUseId: toolUseId || undefined,
            toolName: title,
            summary: title,
            input: upd.rawInput
          });
          emitDelta(`\n[工具调用] ${title}\n`);
        } else if (kind === 'tool_call_update') {
          const status = String(upd.status || '');
          const title = String(upd.title || upd.name || '');
          const toolUseId = String(upd.toolCallId || upd.id || '');
          if (status === 'completed' || status === 'failed') {
            emitEvent({
              type: 'tool_result',
              toolUseId: toolUseId || undefined,
              toolName: title || undefined,
              isError: status === 'failed',
              output: typeof upd.output === 'string' ? upd.output.slice(0, 600) : undefined
            });
            if (title) emitDelta(`[工具${status === 'failed' ? '失败' : '完成'}] ${title}\n`);
          }
        } else if (kind === 'plan' && Array.isArray(upd.entries)) {
          const steps = (upd.entries as Array<Record<string, unknown>>).map((e) => ({
            step: String(e.content || e.title || ''),
            status: String(e.status || 'pending')
          }));
          emitEvent({ type: 'plan_update', steps });
        }
        return;
      }

      // 3. Server-to-client permission request
      if (msg.method === 'session/request_permission' && msg.id !== undefined) {
        void handlePermissionRequest(msg);
        return;
      }

      // 4. Server-to-client elicitation form request
      if (msg.method === 'elicitation/create' && msg.id !== undefined) {
        void handleElicitationRequest(msg);
        return;
      }

      // 5. Optional local fs/read_text_file callback from ACP agent
      if (msg.method === 'fs/read_text_file' && msg.id !== undefined) {
        const filePath = String(msg.params?.path || '');
        try {
          const content = fs.readFileSync(filePath, 'utf-8');
          sendRaw({ id: msg.id, result: { content } });
        } catch (err) {
          sendRaw({
            id: msg.id,
            error: { code: -32000, message: err instanceof Error ? err.message : 'Read failed' }
          });
        }
      }
    };

    const handle: StreamingSessionHandle = {
      protocol: 'acp',
      supportsSteer: true,
      steer: async (text: string): Promise<SteerTurnResult> => {
        const clean = text.trim();
        if (!clean) return { ok: false, outcome: 'rejected', protocol: 'acp', reason: '纠偏内容不能为空' };
        if (settled || !sessionId || activePromptCount <= 0) {
          return { ok: false, outcome: 'stale', protocol: 'acp', reason: '当前任务已结束或尚未进入执行阶段' };
        }
        if (pendingInteractionCount > 0) {
          return { ok: false, outcome: 'rejected', protocol: 'acp', reason: '当前正在等待审批/提问确认，请先处理待确认卡片' };
        }
        const steerId = `steer-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
        activePromptCount += 1;
        emitEvent({ type: 'steer_sent', steerId, text: clean, status: 'accepted' });
        emitDelta(`\n\n[途中纠偏] ${clean}\n`);
        // Concurrent ACP session/prompt takeover (modeled on TaroBird antigravity-acp-adapter)
        const promptPromise = callRpc(
          'session/prompt',
          { sessionId, prompt: [{ type: 'text', text: clean }] },
          10 * 60_000
        );
        // Wait briefly for immediate protocol rejection (-32603 / method unsupported)
        const immediate = await Promise.race([
          promptPromise
            .then((res) => ({ kind: 'settled' as const, res }))
            .catch((err) => ({ kind: 'error' as const, err })),
          new Promise<{ kind: 'running' }>((r) => {
            const t = setTimeout(() => r({ kind: 'running' }), 250);
            t.unref?.();
          })
        ]);
        if (immediate.kind === 'error') {
          activePromptCount = Math.max(0, activePromptCount - 1);
          checkAllPromptsDone();
          const code = (immediate.err as { code?: number })?.code;
          emitEvent({ type: 'steer_applied', steerId, text: clean, status: 'rejected' });
          return {
            ok: false,
            outcome: code === -32603 ? 'rejected' : 'stale',
            protocol: 'acp',
            reason: immediate.err instanceof Error ? immediate.err.message : String(immediate.err)
          };
        }
        if (immediate.kind === 'settled') {
          const fallbackText =
            typeof immediate.res.output === 'string'
              ? immediate.res.output
              : typeof immediate.res.text === 'string'
                ? immediate.res.text
                : '';
          if (fallbackText && !output.endsWith(fallbackText)) emitDelta(fallbackText);
          activePromptCount = Math.max(0, activePromptCount - 1);
          checkAllPromptsDone();
          emitEvent({ type: 'steer_applied', steerId, text: clean, status: 'applied' });
          return { ok: true, outcome: 'accepted', protocol: 'acp', steerId };
        }
        // Still running in background; let drain wait for it
        void promptPromise
          .then((res) => {
            const fallbackText =
              typeof res.output === 'string' ? res.output : typeof res.text === 'string' ? res.text : '';
            if (fallbackText && !output.endsWith(fallbackText)) emitDelta(fallbackText);
            emitEvent({ type: 'steer_applied', steerId, text: clean, status: 'applied' });
          })
          .catch(() => {
            emitEvent({ type: 'steer_applied', steerId, text: clean, status: 'rejected' });
          })
          .finally(() => {
            activePromptCount = Math.max(0, activePromptCount - 1);
            checkAllPromptsDone();
          });
        return { ok: true, outcome: 'accepted', protocol: 'acp', steerId };
      },
      interrupt: async () => {
        interactionAbort.abort();
        if (sessionId) {
          sendRaw({ method: 'session/cancel', params: { sessionId } });
          await new Promise<void>((r) => {
            const t = setTimeout(r, 600);
            t.unref?.();
          });
        }
        try {
          if (!child.killed) child.kill('SIGTERM');
        } catch {
          // ignore
        }
      },
      dispose: () => {
        interactionAbort.abort();
        try {
          if (!child.killed) child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    };
    params.onHandle?.(handle);

    child.stdout?.on('data', (buf: Buffer) => {
      lineBuf += buf.toString('utf-8');
      const parts = lineBuf.split(/\r?\n/);
      lineBuf = parts.pop() || '';
      for (const raw of parts) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('{')) {
          try {
            handleIncoming(JSON.parse(trimmed) as JsonRpcMessage);
            continue;
          } catch {
            // fall through to plain output
          }
        }
        emitDelta(`${trimmed}\n`);
      }
    });

    child.stderr?.on('data', (buf: Buffer) => {
      stderrBuf += buf.toString('utf-8');
    });

    child.on('error', (err) => {
      if (!promptCommitted) {
        finish(1, true);
        return;
      }
      emitDelta(`\n[ACP 启动失败] ${err.message}`);
      finish(1, false);
    });

    child.on('close', (code) => {
      finish(code ?? 0, !promptCommitted && (code ?? 1) !== 0);
    });

    // Execute ACP handshake -> session/load or session/new -> session/prompt
    void (async () => {
      try {
        await callRpc(
          'initialize',
          {
            protocolVersion: 1,
            clientInfo: { name: 'MuseDeck', version: '1.6.0' },
            clientCapabilities: {
              fs: { readTextFile: true, writeTextFile: false }
            }
          },
          15_000
        );
        if (params.resumeSessionId) {
          try {
            const loaded = await callRpc('session/load', { sessionId: params.resumeSessionId, cwd }, 10_000);
            sessionId = String(loaded.sessionId || params.resumeSessionId);
          } catch {
            sessionId = '';
          }
        }
        if (!sessionId) {
          const sess = await callRpc('session/new', { cwd, mcpServers: [] }, 20_000);
          sessionId = String(sess.sessionId || '');
        }
        if (!sessionId) {
          throw new Error('ACP agent did not return a sessionId');
        }
        promptCommitted = true;
        activePromptCount += 1;
        const promptRes = await callRpc(
          'session/prompt',
          {
            sessionId,
            prompt: [{ type: 'text', text: params.prompt }]
          },
          10 * 60_000
        );
        if (!output.trim() && promptRes && typeof promptRes === 'object') {
          const fallbackText =
            typeof promptRes.output === 'string'
              ? promptRes.output
              : typeof promptRes.text === 'string'
                ? promptRes.text
                : '';
          if (fallbackText) emitDelta(fallbackText);
        }
        activePromptCount = Math.max(0, activePromptCount - 1);
        // If a steer prompt took over and is still running, wait for it before finishing the turn!
        if (activePromptCount > 0) {
          await new Promise<void>((r) => {
            finishPromptDrain = r;
          });
        }
        finish(0, false);
      } catch (err) {
        if (!settled) {
          if (!promptCommitted) {
            finish(1, true);
            return;
          }
          emitDelta(`\n[ACP 协议错误] ${err instanceof Error ? err.message : String(err)}`);
          finish(1, false);
        }
      }
    })();
  });
}
