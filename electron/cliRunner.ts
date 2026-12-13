import { ChildProcess, execFile, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { app } from 'electron';
import { runAcpPrompt } from './acpAdapter';
import { CheckpointManager } from './checkpointManager';
import { CLI_REGISTRY, defaultProtocolForCli, locateCommand, resolveProtocolEndpoints } from './cliScanner';
import { AggregatedMessage, FmcStore } from './store';

const execFileAsync = promisify(execFile);

export interface DispatchRequest {
  projectId: string;
  sessionId?: string;
  externalSessionId?: string;
  agentId: string;
  prompt: string;
  source: 'user' | 'muse';
  model?: string;
  reasoningEffort?: import('./store').ReasoningEffort;
  repoPath?: string;
  useWorktree?: boolean;
  orgMemberId?: string;
  orgGroupId?: string;
}

export interface TaskChangedFile {
  path: string;
  relPath: string;
  sizeBytes: number;
  kind: 'markdown' | 'html' | 'image' | 'data' | 'code' | 'other';
}

export interface RunningTaskInfo {
  taskId: string;
  projectId: string;
  agentId: string;
  model: string;
  messageId: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  output: string;
  cwd?: string;
  originalRepo?: string;
  nativeSession?: string;
  prompt?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  diffStat?: string;
  changedFiles?: TaskChangedFile[];
  reportPath?: string;
  quotaExhausted?: boolean;
  quotaReason?: string;
  quotaRetryAfterMs?: number;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number | null;
}

export function detectQuotaExhaustion(
  output: string,
  exitCode?: number | null
): { exhausted: boolean; reason: string; retryAfterMs?: number } {
  const tail = (output || '').slice(-4000);
  const fatalRegex =
    /(?:usage[_ ]limit|rate[_ ]limit[_ ]exceeded|rate limit reached|you've hit your limit|hit your usage limit|exceeded your current quota|insufficient[_ ]quota|insufficient balance|credit balance is too low|billing hard limit|429\s+too many requests|resource_exhausted|quota exceeded|额度已用完|额度不足|余额不足|达到.*(?:使用|调用)?限额|触发限流)/i;
  const match = tail.match(fatalRegex);
  if (!match) return { exhausted: false, reason: '' };

  // Avoid false positives when a CLI succeeded (exitCode 0) and merely printed code mentioning "rate limit"
  if (exitCode === 0 && (output || '').length > 520) {
    return { exhausted: false, reason: '' };
  }

  let retryAfterMs: number | undefined;
  const minMatch = tail.match(/(?:try again|resets?|retry|wait)\s+in\s+(\d+)\s*(?:m|min|mins|minutes?)\b/i);
  const secMatch = tail.match(/(?:try again|resets?|retry|wait)\s+in\s+(\d+)\s*(?:s|sec|secs|seconds?)\b/i);
  const hrMatch = tail.match(/(?:try again|resets?|retry|wait)\s+in\s+(\d+)\s*(?:h|hr|hrs|hours?)\b/i);
  if (hrMatch) {
    retryAfterMs = Math.min(60 * 60_000, Math.max(60_000, Number(hrMatch[1]) * 60 * 60_000));
  } else if (minMatch) {
    retryAfterMs = Math.min(60 * 60_000, Math.max(60_000, Number(minMatch[1]) * 60_000));
  } else if (secMatch) {
    retryAfterMs = Math.min(60 * 60_000, Math.max(45_000, Number(secMatch[1]) * 1000));
  }

  const line =
    tail
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => fatalRegex.test(l)) || match[0];

  return {
    exhausted: true,
    reason: line.slice(0, 180),
    retryAfterMs
  };
}

export class CliRunner {
  projectBrain?: import('./projectBrain').ProjectBrainManager;
  private store: FmcStore;
  private onUiUpdate: (event: string, payload: unknown) => void;
  private tasks = new Map<string, RunningTaskInfo>();
  private procs = new Map<string, ChildProcess>();
  private checkpoints?: CheckpointManager;

  constructor(store: FmcStore, onUiUpdate: (event: string, payload: unknown) => void) {
    this.store = store;
    this.onUiUpdate = onUiUpdate;
  }

  setCheckpointManager(cp: CheckpointManager): void {
    this.checkpoints = cp;
  }

  getActiveTaskCount(): number {
    let n = 0;
    for (const t of this.tasks.values()) {
      if (t.status === 'running') n += 1;
    }
    return n;
  }

  getTask(taskId: string): RunningTaskInfo | undefined {
    return this.tasks.get(taskId);
  }

  listTasks(): RunningTaskInfo[] {
    return Array.from(this.tasks.values()).sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt)
    );
  }

  listRunningTasksForRepo(repoPath: string): RunningTaskInfo[] {
    const norm = (repoPath || '').trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    if (!norm) return [];
    return Array.from(this.tasks.values()).filter((t) => {
      if (t.status !== 'running') return false;
      const tCwd = (t.originalRepo || t.cwd || '').trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      return tCwd === norm;
    });
  }

  private async prepareWorktree(
    repoPath: string,
    agentId: string,
    taskId: string
  ): Promise<{ ok: true; cwd: string; branch: string; worktreePath: string } | { ok: false; error: string }> {
    try {
      await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
        cwd: repoPath,
        timeout: 3000,
        windowsHide: true
      });
      const status = await execFileAsync('git',['status','--porcelain'],{cwd:repoPath,timeout:5000,windowsHide:true});
      if(status.stdout.trim()) return {ok:false,error:'当前目录存在未提交改动，新工作树不含这些文件。请先确认开发基线，再继续。'};
      const safeAgent = (agentId || 'cli').replace(/[^a-zA-Z0-9_-]/g, '');
      const branch = `fmc/${safeAgent}-${taskId.slice(-6)}`;
      const repoHash = crypto.createHash('sha1').update(path.resolve(repoPath).toLowerCase()).digest('hex').slice(0, 10);
      let baseDir = '';
      try {
        baseDir = path.join(app.getPath('userData'), 'fmc-data', 'worktrees', repoHash);
      } catch {
        baseDir = path.join(os.tmpdir(), 'musedeck-worktrees', repoHash);
      }
      const wtDir = path.join(baseDir, taskId);
      fs.mkdirSync(baseDir, { recursive: true });
      await execFileAsync('git', ['worktree', 'add', '-b', branch, wtDir], {
        cwd: repoPath,
        timeout: 12000,
        windowsHide: true
      });
      return { ok: true, cwd: wtDir, branch, worktreePath: wtDir };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  private async collectDiffStat(cwd: string): Promise<string> {
    try {
      const { stdout } = await execFileAsync('git', ['status', '--short'], { cwd, timeout: 3000 });
      const { stdout: diffOut } = await execFileAsync('git', ['diff', '--stat'], { cwd, timeout: 3000 });
      return [stdout.trim(), diffOut.trim()].filter(Boolean).join('\n').slice(0, 1500);
    } catch {
      return '';
    }
  }

  private classifyFileKind(filePath: string): TaskChangedFile['kind'] {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.md' || ext === '.markdown' || ext === '.txt') return 'markdown';
    if (ext === '.html' || ext === '.htm') return 'html';
    if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) return 'image';
    if (['.csv', '.tsv', '.json', '.jsonl', '.xlsx', '.xls', '.parquet', '.xml', '.yaml', '.yml'].includes(ext)) {
      return 'data';
    }
    if (
      [
        '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.cpp', '.c', '.h',
        '.css', '.scss', '.sh', '.ps1', '.sql', '.r', '.m', '.ipynb'
      ].includes(ext)
    ) {
      return 'code';
    }
    return 'other';
  }

  /**
   * Works on BOTH Git and Non-Git directories: scans files created or modified during this CLI run
   * so Muse never misses newly generated reports, charts, CSVs, HTMLs, or code changes!
   */
  private collectChangedFiles(cwd: string, startedAtMs: number): TaskChangedFile[] {
    if (!cwd || !fs.existsSync(cwd)) return [];
    const results: Array<TaskChangedFile & { mtimeMs: number }> = [];
    const SKIP_DIRS = new Set([
      'node_modules',
      '.git',
      '.fmc-worktrees',
      'dist',
      'dist-electron',
      'release',
      'build',
      '__pycache__',
      '.venv',
      'venv',
      '.next',
      '.nuxt',
      'target',
      '.cache'
    ]);
    const cutoff = startedAtMs - 1500;
    let visitedDirs = 0;

    const walk = (dir: string, depth: number) => {
      if (depth > 4 || visitedDirs > 400 || results.length >= 60) return;
      visitedDirs += 1;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (results.length >= 60) break;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name)) continue;
          if (entry.name === '.musedeck') continue;
          walk(full, depth + 1);
        } else if (entry.isFile()) {
          try {
            const st = fs.statSync(full);
            if (st.mtimeMs >= cutoff) {
              const relPath = path.relative(cwd, full).replace(/\\/g, '/');
              results.push({
                path: full,
                relPath,
                sizeBytes: st.size,
                kind: this.classifyFileKind(full),
                mtimeMs: st.mtimeMs
              });
            }
          } catch {
            // ignore unreadable transient files
          }
        }
      }
    };

    walk(cwd, 0);
    results.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return results.slice(0, 30).map(({ mtimeMs: _m, ...rest }) => rest);
  }

  /**
   * Persist the complete, untruncated CLI output + generated-file manifest under `<cwd>/.musedeck/handoffs/`
   * so both Muse (via /api/v1/files/read) and subsequent CLIs can inspect 100% of the data without loss.
   */
  private writeHandoffReport(
    cwd: string,
    task: RunningTaskInfo,
    finalText: string
  ): string | undefined {
    try {
      const targetRoot = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
      const handoffDir = path.join(targetRoot, '.musedeck', 'handoffs');
      fs.mkdirSync(handoffDir, { recursive: true });
      const fileName = `${task.taskId}-${task.agentId}.md`;
      const reportPath = path.join(handoffDir, fileName);
      const filesSection =
        task.changedFiles && task.changedFiles.length > 0
          ? task.changedFiles
              .map(
                (f) =>
                  `- [${f.kind}] \`${f.relPath}\` (${Math.max(1, Math.round(f.sizeBytes / 1024))} KB) → \`${f.path}\``
              )
              .join('\n')
          : '- （本次未检测到工作区文件新增或改动）';
      const content = [
        `# CLI 执行交接报告 · ${task.agentId} (${task.model || 'default'})`,
        '',
        `- **Task ID**: \`${task.taskId}\``,
        `- **状态**: \`${task.status}\` (exitCode: \`${task.exitCode ?? 'n/a'}\`)`,
        `- **工作目录**: \`${targetRoot}\``,
        `- **时间**: ${task.startedAt} → ${task.finishedAt || new Date().toISOString()}`,
        '',
        '## 本次新增 / 修改的文件清单',
        filesSection,
        ...(task.diffStat ? ['', '## Git Diff Stat', '```text', task.diffStat, '```'] : []),
        '',
        '## 完整 CLI 输出（未截断）',
        '```text',
        finalText.slice(-120000),
        '```'
      ].join('\n');
      fs.writeFileSync(reportPath, content, 'utf-8');
      return reportPath;
    } catch {
      return undefined;
    }
  }

  private buildCommand(
    agentId: string,
    prompt: string,
    model: string,
    extraArgs: string,
    cliCfg?: import('./store').CliUserConfig,
    permissionLevel: import('./store').PermissionLevel = 'auto',
    effortOverride?: import('./store').ReasoningEffort,
    externalSessionId?: string
  ): {
    cmd: string;
    args: string[];
  } {
    const def = CLI_REGISTRY.find((c) => c.id === agentId);
    const baseCmd = def?.command || agentId;
    const extras = extraArgs.trim() ? extraArgs.trim().split(/\s+/) : [];

    const effectiveEffort =
      effortOverride && effortOverride !== 'default'
        ? effortOverride
        : cliCfg?.reasoningEffort && cliCfg.reasoningEffort !== 'default'
          ? cliCfg.reasoningEffort
          : undefined;
    const effort = effectiveEffort;

    switch (agentId) {
      case 'claude': {
        const args = ['-p', prompt, '--output-format', 'text'];
        if (externalSessionId) {
          args.push('--resume', externalSessionId);
        }
        if (permissionLevel === 'ask_review') {
          args.push('--permission-mode', 'plan');
        } else if (permissionLevel === 'default') {
          args.push('--permission-mode', 'default');
        } else if (permissionLevel === 'auto') {
          args.push('--permission-mode', 'acceptEdits');
        } else if (permissionLevel === 'turbo') {
          args.push('--dangerously-skip-permissions');
        }
        if (effort) {
          args.push('--effort', effort === 'xhigh' ? 'max' : effort);
        }
        if (model) args.push('--model', model);
        return { cmd: baseCmd, args: [...args, ...extras] };
      }
      case 'codex': {
        const args = ['exec', '--skip-git-repo-check'];
        if (permissionLevel === 'ask_review') {
          args.push('--sandbox', 'read-only');
        } else if (permissionLevel === 'default') {
          args.push('--sandbox', 'workspace-write');
        } else if (permissionLevel === 'auto') {
          args.push('--sandbox', 'workspace-write');
        } else if (permissionLevel === 'turbo') {
          args.push('--dangerously-bypass-approvals-and-sandbox');
        }
        if (effort) {
          args.push('-c', `model_reasoning_effort="${effort}"`);
        }
        if (cliCfg?.authMode === 'api_key' && cliCfg.apiKey) {
          const protocol = cliCfg.apiProtocol || defaultProtocolForCli('codex');
          const { baseUrl } = resolveProtocolEndpoints(protocol, cliCfg.baseUrl, 'codex');
          const wireApi = protocol === 'openai_chat' ? 'chat' : 'responses';
          args.push(
            '-c', 'model_provider="fmc_api"',
            '-c', 'model_providers.fmc_api.name="FMC Custom API"',
            '-c', `model_providers.fmc_api.base_url="${baseUrl}"`,
            '-c', `model_providers.fmc_api.wire_api="${wireApi}"`,
            '-c', 'model_providers.fmc_api.env_key="FMC_CODEX_API_KEY"'
          );
        }
        if (model) args.push('-m', model);
        args.push(...extras);
        if (externalSessionId) args.push('resume', externalSessionId);
        // Keep multi-line workspace context out of Windows command-line parsing.
        args.push('-');
        return { cmd: baseCmd, args };
      }
      case 'gemini': {
        const args = ['-p', prompt];
        if (model) args.push('-m', model);
        return { cmd: baseCmd, args: [...args, ...extras] };
      }
      case 'pi': {
        const args = ['-p', prompt];
        if (effort) args.push('--thinking', effort);
        if (model) args.push('--model', model);
        return { cmd: baseCmd, args: [...args, ...extras] };
      }
      case 'antigravity': {
        const args = ['-p', prompt];
        if (permissionLevel === 'ask_review') {
          args.push('--mode', 'plan');
        } else if (permissionLevel === 'default') {
          args.push('--mode', 'accept-edits');
        } else if (permissionLevel === 'auto') {
          args.push('--mode', 'auto');
        } else if (permissionLevel === 'turbo') {
          args.push('--dangerously-skip-permissions');
        }
        if (effort) {
          args.push('--effort', effort);
        }
        if (model) args.push('--model', model);
        return { cmd: baseCmd, args: [...args, ...extras] };
      }
      case 'opencode': {
        return { cmd: baseCmd, args: ['run', prompt, ...extras] };
      }
      case 'muse-code': {
        const args = ['exec'];
        if (model && model !== 'muse-default') args.push('--model', model);
        if (effort) args.push('--reasoning-effort', effort);
        args.push(prompt);
        return { cmd: baseCmd, args: [...args, ...extras] };
      }
      default: {
        return { cmd: baseCmd, args: ['-p', prompt, ...extras] };
      }
    }
  }

  async dispatch(req: DispatchRequest): Promise<RunningTaskInfo> {
    const state = this.store.getState();
    const project =
      state.projects.find((p) => p.id === req.projectId) || state.projects[0];
    const cliCfg = state.cliConfigs[req.agentId];
    const def = CLI_REGISTRY.find((c) => c.id === req.agentId);
    const model = req.model || cliCfg?.defaultModel || def?.models[0] || '';
    const repoPath = req.repoPath || project.repoPath || process.cwd();

    const brain = this.projectBrain;
    const scope = (p: string) => {
      const dir = fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
      return process.platform === 'win32' ? dir.toLowerCase() : dir;
    };
    const cwdKey = scope(repoPath);
    const privateChat = !!req.orgGroupId && state.orgGroups?.some(g=>g.id===req.orgGroupId && g.kind==='member_dm');
    const actor = state.orgMembers?.find(m => m.id === req.orgMemberId);
    const role = actor?.isDepartmentLead ? 'dept_lead' : 'employee';
    const governed = (state.projects || []).filter(p => p.id === project.id || (p.repoPath &&
      (cwdKey === scope(p.repoPath) || cwdKey.startsWith(scope(p.repoPath) + path.sep))));
    const readOnly = governed.some(p => brain?.checkCanModifyCode(p.id,role).allowed === false);
    const thread = req.orgGroupId && actor ? `org:${req.orgGroupId}:${actor.id}` : undefined;
    const taskId = `task-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const matchedSession = req.sessionId
      ? (state.sessions || []).find(
          (s) => s.projectId === project.id && s.cliId === req.agentId && (s.id === req.sessionId || s.externalSessionId === req.sessionId)
        )
      : undefined;
    const effectiveSessionId = thread || matchedSession?.id || req.sessionId;
    const externalSessionId = req.externalSessionId || matchedSession?.externalSessionId;

    const reject = (output: string): RunningTaskInfo => {
      const failed: RunningTaskInfo = {taskId,projectId:project.id,agentId:req.agentId,model,messageId:'',status:'error',output,startedAt:new Date().toISOString()};
      this.tasks.set(taskId,failed);
      this.onUiUpdate('task:finished',failed);
      return failed;
    };
    if (req.repoPath && !fs.existsSync(req.repoPath)) return reject('工作区不存在，已中止派单');
    if (req.orgGroupId && !actor) return reject('岗位不存在，请重新选择成员');
    if (readOnly && (req.agentId !== 'codex' || state.customAcpAgents?.some(a=>a.id===req.agentId))) {
      return reject('项目只读，当前执行器没有经过验证的只读沙箱。请使用 Codex 或调整项目授权。');
    }
    if (req.orgMemberId && cliCfg?.allowedModels?.length && !cliCfg.allowedModels.includes(model))
      return reject('该岗位模型已不在当前模型池，请在通讯录重新选择');
    if (req.orgMemberId && cliCfg?.enabled === false) return reject('该 CLI 已停用，请先调整岗位模型');
    if (externalSessionId && [...this.tasks.values()].some(t=>t.status==='running' && t.nativeSession===externalSessionId && t.agentId===req.agentId))
      return reject('原生会话正在执行其他任务，请稍后重试');
    if (!readOnly && !req.useWorktree && this.listRunningTasksForRepo(repoPath).length &&
      governed.some(p=>brain?.requiresIsolation(p.id))) req={...req,useWorktree:true};
    if (req.useWorktree && !readOnly && externalSessionId) return reject('原生会话不能跨工作树复用，请在原任务结束后续聊');
    if (readOnly) req = {...req,useWorktree:false};
    // 1. Record incoming directive message
    const directiveMsg: AggregatedMessage = this.store.addMessage({
      projectId: project.id,
      sessionId: effectiveSessionId,
      source: req.source,
      agentId: req.agentId,
      model,
      role: 'directive',
      title: `${req.source === 'muse' ? 'Muse 派单' : '本地下发'} → ${def?.name || req.agentId}`,
      content: req.prompt,
      status: 'done',
      taskId
    });
    this.onUiUpdate('message:added', directiveMsg);

    // 2. Prepare optional Git Worktree (strict isolation: NEVER silently fall back to main repoPath!)
    let cwd = repoPath;
    let worktreeBranch: string | undefined;
    let worktreePath: string | undefined;
    if (req.useWorktree) {
      if (!fs.existsSync(repoPath)) {
        const errMsg = `隔离工作树创建失败：项目目录不存在（${repoPath}），已中止派单。`;
        const failMsg = this.store.addMessage({
          projectId: project.id,
          sessionId: effectiveSessionId,
          source: 'cli',
          agentId: req.agentId,
          model,
          role: 'output',
          title: `${def?.name || req.agentId} · 隔离派单已中止`,
          content: errMsg,
          status: 'error',
          taskId
        });
        this.onUiUpdate('message:added', failMsg);
        const failInfo: RunningTaskInfo = {
          taskId,
          projectId: project.id,
          agentId: req.agentId,
          model,
          messageId: failMsg.id,
          status: 'error',
          output: errMsg,
          cwd: repoPath,
          prompt: req.prompt,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString()
        };
        this.tasks.set(taskId, failInfo);
        this.onUiUpdate('task:finished', failInfo);
        return failInfo;
      }
      const wt = await this.prepareWorktree(repoPath, req.agentId, taskId);
      if (!wt.ok) {
        const errMsg = `隔离工作树创建失败，已中止派单以保护原目录（未执行任何修改）：${wt.error}`;
        const failMsg = this.store.addMessage({
          projectId: project.id,
          sessionId: effectiveSessionId,
          source: 'cli',
          agentId: req.agentId,
          model,
          role: 'output',
          title: `${def?.name || req.agentId} · Worktree 隔离失败`,
          content: errMsg,
          status: 'error',
          taskId
        });
        this.onUiUpdate('message:added', failMsg);
        const failInfo: RunningTaskInfo = {
          taskId,
          projectId: project.id,
          agentId: req.agentId,
          model,
          messageId: failMsg.id,
          status: 'error',
          output: errMsg,
          cwd: repoPath,
          prompt: req.prompt,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString()
        };
        this.tasks.set(taskId, failInfo);
        this.onUiUpdate('task:finished', failInfo);
        return failInfo;
      }
      cwd = wt.cwd;
      worktreeBranch = wt.branch;
      worktreePath = wt.worktreePath;
    }

    // 3. Create live streaming output message placeholder
    const outputMsg = this.store.addMessage({
      projectId: project.id,
      sessionId: effectiveSessionId,
      source: 'cli',
      agentId: req.agentId,
      model,
      role: 'output',
      title: `${def?.name || req.agentId} (${model || '默认模型'}${req.reasoningEffort && req.reasoningEffort !== 'default' ? ` · ${req.reasoningEffort}` : ''})`,
      content: '正在启动本地 CLI 进程...',
      status: 'running',
      worktreeBranch,
      taskId
    });
    this.onUiUpdate('message:added', outputMsg);

    const taskInfo: RunningTaskInfo = {
      taskId,
      projectId: project.id,
      agentId: req.agentId,
      model,
      messageId: outputMsg.id,
      status: 'running',
      output: '',
      cwd,
      prompt: req.prompt,
      worktreePath,
      worktreeBranch,
      startedAt: new Date().toISOString()
    };
    taskInfo.originalRepo = repoPath;
    taskInfo.nativeSession = externalSessionId;
    this.tasks.set(taskId, taskInfo);

    // 4. Build environment with optional custom API Key / Base URL
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (cliCfg?.authMode === 'api_key') {
      if (cliCfg.apiKey && def?.apiKeyEnv) {
        env[def.apiKeyEnv] = cliCfg.apiKey;
      }
      if (req.agentId === 'codex' && cliCfg.apiKey) {
        env.FMC_CODEX_API_KEY = cliCfg.apiKey;
      }
      if (req.agentId === 'claude' && cliCfg.apiKey) {
        env.ANTHROPIC_AUTH_TOKEN = cliCfg.apiKey;
      }
      if (cliCfg.baseUrl && def?.baseUrlEnv) {
        const protocol = cliCfg.apiProtocol || defaultProtocolForCli(req.agentId);
        const { baseUrl: resolvedBase } = resolveProtocolEndpoints(protocol, cliCfg.baseUrl, req.agentId);
        env[def.baseUrlEnv] = resolvedBase;
      }
    }

    const customAcp = (state.customAcpAgents || []).find((a) => a.id === req.agentId);
    const { cmd, args } = customAcp
      ? { cmd: customAcp.command, args: customAcp.args || [] }
      : this.buildCommand(
          req.agentId,
          req.prompt,
          model,
          readOnly ? '' : cliCfg?.extraArgs || '',
          cliCfg,
          readOnly ? 'ask_review' : state.permissionLevel || 'auto',
          req.reasoningEffort,
          externalSessionId
        );

    const resolvedExec = await locateCommand(cmd);
    if (!resolvedExec) {
      const msg = `未在系统 PATH 检测到命令 "${cmd}"（${customAcp?.name || def?.name || req.agentId} 尚未安装）。\n请先前往左侧「应用 / CLI 雷达」安装或检查自定义 ACP 命令路径。`;
      taskInfo.status = 'error';
      taskInfo.output = msg;
      taskInfo.finishedAt = new Date().toISOString();
      this.store.updateMessage(outputMsg.id, {
        role: 'error',
        status: 'error',
        content: msg
      });
      this.onUiUpdate('task:finished', taskInfo);
      return taskInfo;
    }

    // Capture pre-turn hidden Git ref checkpoint (non-blocking if not a Git repo)
    const effectiveCwd = fs.existsSync(cwd) ? cwd : process.cwd();
    if (!readOnly) await this.checkpoints?.capturePreTurn({
      taskId,
      projectId: project.id,
      agentId: req.agentId,
      model,
      cwd: effectiveCwd,
      promptSummary: req.prompt
    });

    const taskStartedAtMs = Date.now();
    this.onUiUpdate('task:started', taskInfo);

    let lastPush = 0;
    let lastDiskFlush = Date.now();
    const appendOutput = (chunk: string) => {
      taskInfo.output += chunk;
      const now = Date.now();
      if (now - lastPush > 80) {
        lastPush = now;
        const sliced = taskInfo.output.slice(-24000);
        const shouldPersistDisk = now - lastDiskFlush > 5000;
        if (shouldPersistDisk) lastDiskFlush = now;
        this.store.updateMessage(
          outputMsg.id,
          { content: sliced, status: 'running' },
          !shouldPersistDisk
        );
        // Delta streaming event: bypasses full state.json serialization!
        this.onUiUpdate('cli:chunk', {
          taskId,
          messageId: outputMsg.id,
          projectId: project.id,
          agentId: req.agentId,
          sessionId: effectiveSessionId,
          content: sliced,
          status: 'running'
        });
      }
    };

    const finalizeTask = async (code: number | null) => {
      this.procs.delete(taskId);
      if (taskInfo.status === 'cancelled') return;
      taskInfo.exitCode = code;
      const quotaCheck = detectQuotaExhaustion(taskInfo.output, code);
      if (quotaCheck.exhausted) {
        taskInfo.status = 'error';
        taskInfo.quotaExhausted = true;
        taskInfo.quotaReason = quotaCheck.reason;
        taskInfo.quotaRetryAfterMs = quotaCheck.retryAfterMs;
      } else {
        taskInfo.status = code === 0 ? 'done' : 'error';
      }
      taskInfo.finishedAt = new Date().toISOString();
      if (!readOnly) await this.checkpoints?.capturePostTurn(taskId);
      const diffStat = await this.collectDiffStat(effectiveCwd);
      taskInfo.diffStat = diffStat || undefined;
      const changedFiles = readOnly ? [] : this.collectChangedFiles(effectiveCwd, taskStartedAtMs);
      taskInfo.changedFiles = changedFiles.length > 0 ? changedFiles : undefined;

      const finalText = taskInfo.output.trim() || `(进程已退出，exit code = ${code})`;
      const native = taskInfo.output.match(/^session id:\s*([a-f0-9-]{32,40})/im)?.[1];
      if (native && !externalSessionId && req.agentId === 'codex') brain?.registerOwnedSession(project.id,native);
      if (!readOnly && !privateChat) taskInfo.reportPath = this.writeHandoffReport(effectiveCwd, taskInfo, finalText);
      const updated = this.store.updateMessage(outputMsg.id, {
        content: finalText.slice(-32000),
        status: taskInfo.status,
        role: taskInfo.status === 'error' ? 'error' : 'output',
        diffStat: taskInfo.diffStat
      });
      if (updated) this.onUiUpdate('message:updated', updated);
      this.onUiUpdate('task:finished', taskInfo);
    };

    // Universal ACP runner branch (for any user-registered ACP agent)
    if (customAcp) {
      const acpEnv = { ...env, ...(customAcp.env || {}) };
      void runAcpPrompt({
        command: resolvedExec,
        args,
        cwd: effectiveCwd,
        env: acpEnv,
        prompt: req.prompt,
        permissionLevel: state.permissionLevel || 'auto',
        onDelta: (delta) => appendOutput(delta),
        onProcess: (proc) => this.procs.set(taskId, proc)
      }).then((res) => {
        if (!taskInfo.output.trim() && res.output) {
          taskInfo.output = res.output;
        }
        void finalizeTask(res.exitCode);
      });
      return taskInfo;
    }

    const child = spawn(resolvedExec, args, {
      cwd: effectiveCwd,
      env: { ...env, PYTHONUTF8: '1', FORCE_COLOR: '0' },
      shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedExec),
      stdio: [req.agentId === 'codex' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    this.procs.set(taskId, child);
    if (req.agentId === 'codex' && child.stdin) {
      child.stdin.on('error', () => { /* process exit reports a broken pipe */ });
      child.stdin.end(req.prompt, 'utf8');
    }

    child.stdout?.on('data', (buf: Buffer) => appendOutput(buf.toString('utf-8')));
    child.stderr?.on('data', (buf: Buffer) => appendOutput(buf.toString('utf-8')));

    child.on('error', (err) => {
      taskInfo.status = 'error';
      taskInfo.output += `\n[启动失败] ${err.message}\n请检查该 CLI 是否已安装并在系统 PATH 中。`;
      taskInfo.finishedAt = new Date().toISOString();
      const updated = this.store.updateMessage(outputMsg.id, {
        content: taskInfo.output,
        status: 'error',
        role: 'error'
      });
      if (updated) this.onUiUpdate('message:updated', updated);
      this.onUiUpdate('task:finished', taskInfo);
      this.procs.delete(taskId);
    });

    child.on('close', (code) => {
      void finalizeTask(code);
    });

    return taskInfo;
  }

  cancel(taskId: string): boolean {
    const proc = this.procs.get(taskId);
    const info = this.tasks.get(taskId);
    if (!info) return false;
    info.status = 'cancelled';
    info.finishedAt = new Date().toISOString();
    if (proc && !proc.killed) {
      proc.kill('SIGTERM');
    }
    this.procs.delete(taskId);
    const updated = this.store.updateMessage(info.messageId, {
      status: 'cancelled',
      content: `${info.output}\n\n[已手动中止]`
    });
    if (updated) this.onUiUpdate('message:updated', updated);
    return true;
  }
}
