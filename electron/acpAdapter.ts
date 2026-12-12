import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import { PermissionLevel } from './store';

export interface AcpRunParams {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  prompt: string;
  permissionLevel: PermissionLevel;
  onDelta: (chunk: string) => void;
  onProcess?: (proc: ChildProcess) => void;
}

export interface AcpRunResult {
  exitCode: number;
  output: string;
  sessionId?: string;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

/**
 * Lightweight Universal ACP (Agent Client Protocol) JSON-RPC 2.0 stdio client
 * inspired by T3 Code's packages/effect-acp.
 * Supports ANY local ACP-compatible agent without hardcoding CLI flags or regex output parsers.
 */
export function runAcpPrompt(params: AcpRunParams): Promise<AcpRunResult> {
  return new Promise((resolve) => {
    const child = spawn(params.command, params.args, {
      cwd: fs.existsSync(params.cwd) ? params.cwd : process.cwd(),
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
    let sessionId = '';
    let lineBuf = '';
    const pending = new Map<
      number,
      { resolve: (res: Record<string, unknown>) => void; reject: (err: Error) => void }
    >();

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      for (const [, p] of pending) p.reject(new Error('ACP session closed'));
      pending.clear();
      try {
        if (!child.killed) child.kill('SIGTERM');
      } catch {
        // ignore
      }
      const finalOut = output.trim() || stderrBuf.trim() || `(ACP 进程已退出，code=${exitCode})`;
      resolve({ exitCode, output: finalOut, sessionId: sessionId || undefined });
    };

    const sendRaw = (obj: Record<string, unknown>) => {
      try {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...obj })}\n`);
        }
      } catch {
        // ignore broken pipe
      }
    };

    const callRpc = (method: string, rpcParams: Record<string, unknown>, timeoutMs = 45_000) => {
      const id = nextId++;
      return new Promise<Record<string, unknown>>((res, rej) => {
        const t = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`ACP RPC timeout: ${method}`));
        }, timeoutMs);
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
        sendRaw({ id, method, params: rpcParams });
      });
    };

    const emitDelta = (text: string) => {
      if (!text) return;
      output += text;
      params.onDelta(text);
    };

    const handleIncoming = (msg: JsonRpcMessage) => {
      // 1. Response to our outgoing request
      if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || `ACP error ${msg.error.code}`));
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
          emitDelta(text);
        } else if (kind === 'tool_call') {
          const title = String(upd.title || upd.name || 'tool');
          emitDelta(`\n[工具调用] ${title}\n`);
        } else if (kind === 'tool_call_update' && upd.status === 'completed') {
          const title = String(upd.title || '');
          if (title) emitDelta(`[工具完成] ${title}\n`);
        }
        return;
      }

      // 3. Server-to-client permission request
      if (msg.method === 'session/request_permission' && msg.id !== undefined) {
        const options = Array.isArray(msg.params?.options)
          ? (msg.params!.options as Array<{ optionId?: string; kind?: string }>)
          : [];
        const allow = params.permissionLevel === 'turbo' || params.permissionLevel === 'auto';
        const picked = allow
          ? options.find((o) => o.kind === 'allow_once' || o.kind === 'allow_always') || options[0]
          : options.find((o) => o.kind === 'reject_once' || o.kind === 'reject_always');
        sendRaw({
          id: msg.id,
          result: picked?.optionId
            ? { outcome: { outcome: 'selected', optionId: picked.optionId } }
            : { outcome: { outcome: 'cancelled' } }
        });
        return;
      }

      // 4. Optional local fs/read_text_file callback from ACP agent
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
      const s = buf.toString('utf-8');
      stderrBuf += s;
    });

    child.on('error', (err) => {
      emitDelta(`\n[ACP 启动失败] ${err.message}`);
      finish(1);
    });

    child.on('close', (code) => {
      finish(code ?? 0);
    });

    // Execute ACP handshake -> session/new -> session/prompt
    void (async () => {
      try {
        await callRpc('initialize', {
          protocolVersion: 1,
          clientInfo: { name: 'MuseDeck', version: '1.1.0' },
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: false }
          }
        });
        const sess = await callRpc('session/new', {
          cwd: fs.existsSync(params.cwd) ? params.cwd : process.cwd(),
          mcpServers: []
        });
        sessionId = String(sess.sessionId || '');
        if (!sessionId) {
          throw new Error('ACP agent did not return a sessionId');
        }
        const promptRes = await callRpc(
          'session/prompt',
          {
            sessionId,
            prompt: [{ type: 'text', text: params.prompt }]
          },
          10 * 60_000
        );
        // Some ACP agents return final text directly in result.output or result.content
        if (!output.trim() && promptRes && typeof promptRes === 'object') {
          const fallbackText =
            typeof promptRes.output === 'string'
              ? promptRes.output
              : typeof promptRes.text === 'string'
                ? promptRes.text
                : '';
          if (fallbackText) emitDelta(fallbackText);
        }
        finish(0);
      } catch (err) {
        if (!settled) {
          emitDelta(`\n[ACP 协议错误] ${err instanceof Error ? err.message : String(err)}`);
          finish(1);
        }
      }
    })();
  });
}
