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
import {
  StreamingAdapterRegistry,
  type ExecutionProtocol,
  type InteractionRequestPayload,
  type InteractionResolution,
  type PendingInteraction,
  type SteerTurnResult,
  type StreamingSessionHandle,
  type TaskStreamEvent
} from './cliStreamingAdapters';
import { classifyEngineFailure, type EngineFailureCategory } from './engineErrors';
import { levelToRank, rankToLevel, type UnifiedPermissionRank } from './permissionLadder';
import { AggregatedMessage, FmcStore, type PermissionLevel } from './store';
import { checkAllowedPathsViolations } from './workflowYaml';

export type {
  ExecutionProtocol,
  InteractionResolution,
  PendingInteraction,
  PendingInteractionQuestion,
  SteerTurnResult,
  TaskStreamEvent
} from './cliStreamingAdapters';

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
  /** Narrow-only permission override (e.g. from a WorkflowStepRun ceiling); never escalates above global permissionLevel. */
  permissionOverride?: PermissionLevel;
  /** Relative file/folder whitelist enforced on changedFiles after task completion. */
  allowedPaths?: string[];
  workflowRunId?: string;
  workflowStepId?: string;
}

export interface TaskChangedFile {
  path: string;
  relPath: string;
  sizeBytes: number;
  kind: 'markdown' | 'html' | 'image' | 'data' | 'code' | 'other';
}

export interface RunningTaskInfo {
  lastOutputAt?:string;
  answer?: string;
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
  pathViolations?: string[];
  workflowRunId?: string;
  workflowStepId?: string;
  reportPath?: string;
  quotaExhausted?: boolean;
  quotaReason?: string;
  quotaRetryAfterMs?: number;
  failureCategory?: EngineFailureCategory;
  failureSummary?: string;
  resetHint?: string;
  isStaleSession?: boolean;
  orgGroupId?: string;
  orgMemberId?: string;
  protocol?: ExecutionProtocol;
  supportsSteer?: boolean;
  liveActivity?: string;
  steerHistory?: Array<{ id: string; text: string; at: string; outcome: string }>;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number | null;
}

export function detectQuotaExhaustion(
  output: string,
  exitCode?: number | null
): { exhausted: boolean; reason: string; retryAfterMs?: number } {
  const classified = classifyEngineFailure(output, exitCode);
  if (classified.category !== 'engine-quota' && classified.category !== 'engine-rate-limit') {
    return { exhausted: false, reason: '' };
  }
  const retryAfterMs = classified.resetAtMs
    ? Math.min(24 * 60 * 60_000, Math.max(45_000, classified.resetAtMs - Date.now()))
    : classified.category === 'engine-rate-limit'
      ? classified.cooldownMs
      : undefined;
  return {
    exhausted: true,
    reason: classified.reasonLine.slice(0, 180),
    retryAfterMs
  };
}

export class CliRunner {
  projectBrain?: import('./projectBrain').ProjectBrainManager;
  private store: FmcStore;
  private onUiUpdate: (event: string, payload: unknown) => void;
  private tasks = new Map<string, RunningTaskInfo>();
  private procs = new Map<string, ChildProcess>();
  private handles = new Map<string, StreamingSessionHandle>();
  private taskEvents = new Map<string, TaskStreamEvent[]>();
  private pendingInteractions = new Map<
    string,
    { info: PendingInteraction; resolve: (res: InteractionResolution) => void }
  >();
  private fallbackBinaries = new Map<string, number>();
  private streaming = new StreamingAdapterRegistry();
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

  listActiveTasks(filter?: { groupId?: string; memberId?: string }): RunningTaskInfo[] {
    return Array.from(this.tasks.values())
      .filter((t) => {
        if (t.status !== 'running') return false;
        if (filter?.groupId && t.orgGroupId !== filter.groupId) return false;
        if (filter?.memberId && t.orgMemberId !== filter.memberId) return false;
        return true;
      })
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  getTaskEvents(taskId: string): TaskStreamEvent[] {
    return [...(this.taskEvents.get(taskId) || [])];
  }

  private recordTaskEvent(taskInfo: RunningTaskInfo, ev: TaskStreamEvent): void {
    let arr = this.taskEvents.get(taskInfo.taskId);
    if (!arr) {
      arr = [];
      this.taskEvents.set(taskInfo.taskId, arr);
    }
    // Coalesce consecutive streaming text/thinking deltas so the event ring stays compact
    const prev = arr[arr.length - 1];
    if (
      prev &&
      ev.delta &&
      (ev.type === 'assistant_text' || ev.type === 'thinking') &&
      prev.type === ev.type &&
      prev.delta
    ) {
      prev.text = ((prev.text || '') + (ev.text || '')).slice(-4000);
      prev.at = ev.at;
    } else {
      arr.push(ev);
      if (arr.length > 120) arr.splice(0, arr.length - 120);
    }
    if (ev.type === 'thinking') {
      taskInfo.liveActivity = '深度思考中...';
    } else if (ev.type === 'tool_use') {
      taskInfo.liveActivity = `执行工具 · ${ev.toolName || 'tool'}${ev.summary ? ` (${ev.summary.slice(0, 48)})` : ''}`;
    } else if (ev.type === 'tool_result') {
      taskInfo.liveActivity = ev.isError
        ? `工具返回异常 · ${ev.toolName || 'tool'}`
        : `整理工具结果 · ${ev.toolName || 'tool'}`;
    } else if (ev.type === 'assistant_text') {
      taskInfo.liveActivity = '正在流式生成回复...';
    } else if (ev.type === 'plan_update') {
      taskInfo.liveActivity = `更新执行计划（${ev.steps?.length || 0} 步）`;
    } else if (ev.type === 'steer_sent') {
      taskInfo.liveActivity = '已收到途中纠偏，正在调整...';
    } else if (ev.type === 'interaction_requested') {
      taskInfo.liveActivity = ev.summary || '等待老板确认...';
    }
    this.onUiUpdate('task:stream', {
      taskId: taskInfo.taskId,
      groupId: taskInfo.orgGroupId,
      memberId: taskInfo.orgMemberId,
      agentId: taskInfo.agentId,
      protocol: taskInfo.protocol,
      supportsSteer: taskInfo.supportsSteer,
      liveActivity: taskInfo.liveActivity,
      event: ev
    });
  }

  listPendingInteractions(filter?: { groupId?: string; taskId?: string; memberId?: string }): PendingInteraction[] {
    return Array.from(this.pendingInteractions.values())
      .map((e) => e.info)
      .filter((i) => {
        if (i.status !== 'pending') return false;
        if (filter?.groupId && i.groupId !== filter.groupId) return false;
        if (filter?.taskId && i.taskId !== filter.taskId) return false;
        if (filter?.memberId && i.memberId !== filter.memberId) return false;
        return true;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  respondInteraction(
    interactionId: string,
    resolution: InteractionResolution
  ): { ok: boolean; interaction?: PendingInteraction; error?: string } {
    const entry = this.pendingInteractions.get(interactionId);
    if (!entry || entry.info.status !== 'pending') {
      return { ok: false, error: '该审批或提问卡片已处理或已失效' };
    }
    this.pendingInteractions.delete(interactionId);
    const info = entry.info;
    info.status = 'resolved';
    if (info.kind === 'question') {
      const answeredCount = resolution.answers ? Object.keys(resolution.answers).length : 0;
      info.resolutionSummary =
        resolution.behavior === 'allow' ? `已提交回答（${answeredCount} 项）` : '已取消提问';
    } else {
      info.resolutionSummary =
        resolution.behavior === 'allow'
          ? resolution.scope === 'session'
            ? '本会话已放行'
            : '已允许本次执行'
          : '已拒绝执行';
    }
    const task = this.tasks.get(info.taskId);
    if (task && task.status === 'running') {
      this.recordTaskEvent(task, {
        type: 'interaction_resolved',
        at: new Date().toISOString(),
        interactionId: info.id,
        toolName: info.toolName,
        summary: info.resolutionSummary
      });
    }
    this.onUiUpdate('interaction:resolved', info);
    entry.resolve(resolution);
    return { ok: true, interaction: info };
  }

  private cancelTaskInteractions(taskId: string): void {
    for (const [id, entry] of Array.from(this.pendingInteractions.entries())) {
      if (entry.info.taskId !== taskId) continue;
      this.pendingInteractions.delete(id);
      entry.info.status = 'cancelled';
      entry.info.resolutionSummary = '任务已结束，交互自动取消';
      this.onUiUpdate('interaction:resolved', entry.info);
      entry.resolve({ behavior: 'deny', note: 'Task cancelled or finished' });
    }
  }

  private requestInteraction(
    taskInfo: RunningTaskInfo,
    memberName: string | undefined,
    req: InteractionRequestPayload
  ): Promise<InteractionResolution> {
    return new Promise<InteractionResolution>((resolve) => {
      if (taskInfo.status !== 'running' || req.abortSignal?.aborted) {
        resolve({ behavior: 'deny' });
        return;
      }
      const id = `int-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
      const info: PendingInteraction = {
        id,
        taskId: taskInfo.taskId,
        agentId: taskInfo.agentId,
        projectId: taskInfo.projectId,
        groupId: taskInfo.orgGroupId,
        memberId: taskInfo.orgMemberId,
        memberName,
        kind: req.kind,
        toolName: req.toolName,
        title: req.title,
        summary: req.summary,
        command: req.command,
        cwd: req.cwd,
        questions: req.questions,
        rawInput: req.rawInput,
        allowSessionScope: req.allowSessionScope,
        createdAt: new Date().toISOString(),
        status: 'pending'
      };
      const onAbort = () => {
        if (!this.pendingInteractions.has(id)) return;
        this.pendingInteractions.delete(id);
        info.status = 'cancelled';
        info.resolutionSummary = '任务已结束，交互自动关闭';
        this.onUiUpdate('interaction:resolved', info);
        resolve({ behavior: 'deny' });
      };
      if (req.abortSignal) {
        req.abortSignal.addEventListener('abort', onAbort, { once: true });
      }
      this.pendingInteractions.set(id, {
        info,
        resolve: (decision) => {
          if (req.abortSignal) {
            req.abortSignal.removeEventListener('abort', onAbort);
          }
          resolve(decision);
        }
      });
      this.recordTaskEvent(taskInfo, {
        type: 'interaction_requested',
        at: info.createdAt,
        interactionId: info.id,
        toolName: info.toolName,
        summary: info.kind === 'question' ? '等待老板回答提问...' : `等待审批 · ${info.toolName}`
      });
      this.onUiUpdate('interaction:requested', info);
    });
  }

  async steerTask(taskId: string, text: string): Promise<SteerTurnResult> {
    const clean = (text || '').trim();
    if (!clean) {
      return { ok: false, outcome: 'rejected', reason: '请输入纠偏指令' };
    }
    const task = this.tasks.get(taskId);
    if (!task || task.status !== 'running') {
      return { ok: false, outcome: 'stale', reason: '该任务已结束，请直接发起新任务或追问' };
    }
    const handle = this.handles.get(taskId);
    if (!handle || !handle.supportsSteer) {
      return {
        ok: false,
        outcome: 'unsupported',
        protocol: task.protocol || 'process',
        reason: '当前 CLI 运行在传统一次性进程模式，暂不支持途中无缝插话；可中止后重新派发。'
      };
    }
    const res = await handle.steer(clean);
    if (!task.steerHistory) task.steerHistory = [];
    task.steerHistory.push({
      id: res.steerId || `st-${Date.now().toString(36)}`,
      text: clean.slice(0, 240),
      at: new Date().toISOString(),
      outcome: res.outcome
    });
    if (task.steerHistory.length > 20) {
      task.steerHistory = task.steerHistory.slice(-20);
    }
    return res;
  }

  dispose(): void {
    for (const id of Array.from(this.pendingInteractions.keys())) {
      const entry = this.pendingInteractions.get(id);
      if (entry) {
        this.pendingInteractions.delete(id);
        entry.resolve({ behavior: 'deny', note: 'Runner disposed' });
      }
    }
    for (const h of this.handles.values()) {
      try {
        h.dispose();
      } catch {
        // ignore
      }
    }
    this.handles.clear();
    this.streaming.dispose();
    for (const proc of this.procs.values()) {
      try {
        if (!proc.killed) proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.procs.clear();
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

  private cliEnvironment(agentId:string,cliCfg?:import('./store').CliUserConfig) {
    const def = CLI_REGISTRY.find(c=>c.id===agentId);
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (cliCfg?.authMode === 'api_key') {
      if (cliCfg.apiKey && def?.apiKeyEnv) {
        env[def.apiKeyEnv] = cliCfg.apiKey;
      }
      if (agentId === 'codex' && cliCfg.apiKey) {
        env.FMC_CODEX_API_KEY = cliCfg.apiKey;
      }
      if (agentId === 'claude' && cliCfg.apiKey) {
        env.ANTHROPIC_AUTH_TOKEN = cliCfg.apiKey;
      }
      if (cliCfg.baseUrl && def?.baseUrlEnv) {
        const protocol = cliCfg.apiProtocol || defaultProtocolForCli(agentId);
        const { baseUrl: resolvedBase } = resolveProtocolEndpoints(protocol, cliCfg.baseUrl, agentId);
        env[def.baseUrlEnv] = resolvedBase;
      }
    }

    return env;
  }

  private probing = new Set<string>();
  private modelChecks = new Map<string,{at:number;status:'passed'|'unsupported'}>();

  private testKey(id:string,model:string) {
    const cfg=this.store.getState().cliConfigs[id];
    return crypto.createHash('sha256').update(JSON.stringify([id,model,cfg?.authMode,cfg?.baseUrl,cfg?.apiKey])).digest('hex');
  }

  modelStatus(id:string,model:string) {
    const check=this.modelChecks.get(this.testKey(id,model));
    return check && Date.now()-check.at < 30*60*1000 ? check.status : undefined;
  }

  private rememberModel(key:string,log:string,passed:boolean) {
    if (passed || /not supported when using Codex with a ChatGPT account|model.*(?:not found|unsupported|not supported|does not exist)/i.test(log))
      this.modelChecks.set(key,{at:Date.now(),status:passed?'passed':'unsupported'});
  }

  async testModel(input:{cliId:string;model:string;reasoningEffort?:import('./store').ReasoningEffort}) {
    const {cliId,model,reasoningEffort} = input;
    const state = this.store.getState();
    const cfg = state.cliConfigs[cliId];
    const fail = (message:string)=>({ok:false,message});
    if (!cfg?.enabled) return fail('请先启用并保存该 CLI');
    if (!['codex','claude','gemini','antigravity','pi','muse-code'].includes(cliId) ||
      state.customAcpAgents?.some(a=>a.id===cliId)) return fail('该执行器暂不支持独立模型测试');
    if (!model || !/^[a-zA-Z0-9][\w.:/@+-]{0,159}$/.test(model) ||
        (cfg.allowedModels?.length && !cfg.allowedModels.includes(model))) return fail('请从已保存的模型池中选择模型');
    if (reasoningEffort && !['default','low','medium','high','xhigh'].includes(reasoningEffort)) return fail('无效思考等级');
    if (this.probing.has(cliId)) return fail('该 CLI 正在测试中');
    const checkKey = this.testKey(cliId,model);
    this.probing.add(cliId);
    let cwd = '';
    try {
      const marker = 'MDOK'+crypto.randomBytes(4).toString('hex');
      const prompt = 'Reply with only '+marker+'. Do not use tools or access files.';
      const {cmd,args} = this.buildCommand(cliId,prompt,model,'',cfg,'ask_review',reasoningEffort);
      const executable = await locateCommand(cmd);
      if (!executable) return fail('找不到该 CLI，请检查安装与 PATH');
      const launch = await resolveWindowsCmdTarget(executable);
      const spawnArgs = [...launch.prefixArgs, ...args];
      if (launch.shell && spawnArgs.some(a=>/[&|<>^%!\r\n"]/.test(a))) return fail('当前参数不适合批处理启动器，请改用可执行文件');
      cwd = fs.mkdtempSync(path.join(os.tmpdir(),'musedeck-test-'));
      const result = await new Promise<{code:number|null;out:string;err:string;timeout:boolean}>((resolve,reject)=>{
        const child = spawn(launch.shell ? '"'+launch.command+'"' : launch.command,
          launch.shell ? spawnArgs.map(a=>a.includes(' ') ? '"'+a+'"' : a) : spawnArgs,
          {cwd,env:this.cliEnvironment(cliId,cfg),windowsHide:true,shell:launch.shell,stdio:['pipe','pipe','pipe']});
        let out='',err='',timeout=false;
        const timer = setTimeout(()=>{
          timeout=true;
          if (process.platform==='win32' && child.pid)
            execFile('taskkill',['/pid',String(child.pid),'/T','/F'],{windowsHide:true},()=>child.kill());
          else child.kill('SIGKILL');
        },60000);
        child.stdin.on('error',()=>{});
        child.stdin.end(cliId==='codex'?prompt:'');
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data',b=>{out=(out+b).slice(-12000);});
        child.stderr.on('data',b=>{err=(err+b).slice(-12000);});
        child.once('error',e=>{clearTimeout(timer);reject(e);});
        child.once('close',code=>{clearTimeout(timer);resolve({code,out,err,timeout});});
      });
      const verdict=modelTestResult(result,marker);
      this.rememberModel(checkKey,result.err+'\n'+result.out,verdict.ok);
      return verdict;
    } catch { return fail('测试未能启动，请检查 CLI、配置和临时目录'); }
    finally {
      this.probing.delete(cliId);
      if (cwd) fs.rm(cwd,{recursive:true,force:true,maxRetries:2},()=>{});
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
      orgGroupId: req.orgGroupId,
      orgMemberId: req.orgMemberId,
      protocol: 'process',
      supportsSteer: false,
      liveActivity: '正在启动执行环境...',
      startedAt: new Date().toISOString(),
      workflowRunId: req.workflowRunId,
      workflowStepId: req.workflowStepId
    };
    taskInfo.originalRepo = repoPath;
    taskInfo.nativeSession = externalSessionId;
    this.tasks.set(taskId, taskInfo);

    // 4. Build environment with optional custom API Key / Base URL & narrow-only effective permission
    const env = this.cliEnvironment(req.agentId, cliCfg);
    const globalRank = levelToRank(state.permissionLevel || 'auto');
    const overrideRank = req.permissionOverride ? levelToRank(req.permissionOverride) : 4;
    const effectivePermissionLevel: PermissionLevel = readOnly
      ? 'ask_review'
      : rankToLevel(Math.min(globalRank, overrideRank) as UnifiedPermissionRank);

    const customAcp = (state.customAcpAgents || []).find((a) => a.id === req.agentId);
    const { cmd, args } = customAcp
      ? { cmd: customAcp.command, args: customAcp.args || [] }
      : this.buildCommand(
          req.agentId,
          req.prompt,
          model,
          readOnly ? '' : cliCfg?.extraArgs || '',
          cliCfg,
          effectivePermissionLevel,
          req.reasoningEffort,
          externalSessionId
        );

    const resolvedExec = await locateCommand(cmd);
    if (!resolvedExec) {
      const msg = `未在系统 PATH 检测到命令 "${cmd}"（${customAcp?.name || def?.name || req.agentId} 尚未安装）。\n请先前往左侧「应用 / CLI 雷达」安装或检查自定义 ACP 命令路径。`;
      taskInfo.status = 'error';
      taskInfo.output = msg;
      taskInfo.failureCategory = 'engine-cli';
      taskInfo.failureSummary = `未在系统 PATH 检测到命令 "${cmd}"`;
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
      taskInfo.lastOutputAt = new Date().toISOString();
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

    const checkKey=this.testKey(req.agentId,model);
    const finalizeTask = async (code: number | null) => {
      this.procs.delete(taskId);
      this.handles.delete(taskId);
      this.cancelTaskInteractions(taskId);
      taskInfo.supportsSteer = false;
      taskInfo.liveActivity = undefined;
      if (taskInfo.status === 'cancelled') return;
      taskInfo.exitCode = code;
      if (code!==0) this.rememberModel(checkKey,taskInfo.output,false);
      const classified = classifyEngineFailure(taskInfo.output, code);
      const isQuotaOrRate = classified.category === 'engine-quota' || classified.category === 'engine-rate-limit';
      if (isQuotaOrRate) {
        taskInfo.status = 'error';
        taskInfo.quotaExhausted = true;
        taskInfo.quotaReason = classified.reasonLine;
        taskInfo.quotaRetryAfterMs = classified.resetAtMs
          ? Math.min(24 * 60 * 60_000, Math.max(45_000, classified.resetAtMs - Date.now()))
          : classified.category === 'engine-rate-limit'
            ? classified.cooldownMs
            : undefined;
        taskInfo.failureCategory = classified.category;
        taskInfo.failureSummary = classified.userSummary;
        taskInfo.resetHint = classified.resetHint;
      } else if (code === 0) {
        taskInfo.status = 'done';
      } else {
        taskInfo.status = 'error';
        taskInfo.failureCategory = classified.category;
        taskInfo.failureSummary = classified.userSummary;
        taskInfo.resetHint = classified.resetHint;
        taskInfo.isStaleSession = classified.isStaleSession;
      }
      taskInfo.finishedAt = new Date().toISOString();
      if (!readOnly) await this.checkpoints?.capturePostTurn(taskId);
      const diffStat = await this.collectDiffStat(effectiveCwd);
      taskInfo.diffStat = diffStat || undefined;
      const changedFiles = readOnly ? [] : this.collectChangedFiles(effectiveCwd, taskStartedAtMs);
      taskInfo.changedFiles = changedFiles.length > 0 ? changedFiles : undefined;

      if (req.allowedPaths && req.allowedPaths.length > 0 && changedFiles.length > 0) {
        const violations = checkAllowedPathsViolations(
          changedFiles.map((f) => f.relPath),
          req.allowedPaths
        );
        if (violations.length > 0) {
          taskInfo.pathViolations = violations;
          taskInfo.status = 'error';
          taskInfo.failureCategory = 'unknown';
          taskInfo.failureSummary = `改动越出步骤 allowed_paths 白名单：${violations.slice(0, 5).join(', ')}`;
          taskInfo.output = `${taskInfo.output.trim()}\n\n[工作流路径白名单拦截] 以下文件超出允许修改范围（${req.allowedPaths.join(', ')}）：\n${violations.map((v) => `- ${v}`).join('\n')}`;
        }
      }

      const finalText = taskInfo.output.trim() || `(进程已退出，exit code = ${code})`;
      const native = taskInfo.nativeSession || taskInfo.output.match(/^session id:\s*([a-f0-9-]{32,40})/im)?.[1];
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

    const memberDisplayName = actor ? `${actor.nickname}${model ? ` (${model})` : ''}` : def?.name || req.agentId;

    // Universal ACP runner branch (for any user-registered ACP agent)
    if (customAcp) {
      const acpEnv = { ...env, ...(customAcp.env || {}) };
      taskInfo.protocol = 'acp';
      taskInfo.supportsSteer = true;
      void runAcpPrompt({
        command: resolvedExec,
        args,
        cwd: effectiveCwd,
        env: acpEnv,
        prompt: req.prompt,
        permissionLevel: effectivePermissionLevel,
        model,
        resumeSessionId: externalSessionId,
        onDelta: (delta) => {
          taskInfo.answer = ((taskInfo.answer || '') + delta).slice(-48000);
          appendOutput(delta);
        },
        onProcess: (proc) => this.procs.set(taskId, proc),
        onStreamEvent: (ev) => this.recordTaskEvent(taskInfo, ev),
        onInteractionRequest: (iReq) => this.requestInteraction(taskInfo, memberDisplayName, iReq),
        onHandle: (handle) => {
          this.handles.set(taskId, handle);
          taskInfo.protocol = handle.protocol;
          taskInfo.supportsSteer = handle.supportsSteer;
        }
      }).then((res) => {
        if (res.sessionId) taskInfo.nativeSession = res.sessionId;
        if (!taskInfo.output.trim() && res.output) {
          taskInfo.output = res.output;
        }
        taskInfo.answer = res.output || taskInfo.output;
        void finalizeTask(res.exitCode);
      });
      return taskInfo;
    }

    const launch = await resolveWindowsCmdTarget(resolvedExec);
    const spawnLegacyProcess = () => {
      taskInfo.protocol = 'process';
      taskInfo.supportsSteer = false;
      taskInfo.liveActivity = '正在执行本地 CLI 任务...';
      const child = spawn(launch.command, [...launch.prefixArgs, ...args], {
        cwd: effectiveCwd,
        env: { ...env, PYTHONUTF8: '1', FORCE_COLOR: '0' },
        shell: launch.shell,
        stdio: [req.agentId === 'codex' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
      this.procs.set(taskId, child);
      if (req.agentId === 'codex' && child.stdin) {
        child.stdin.on('error', () => { /* process exit reports a broken pipe */ });
        child.stdin.end(req.prompt, 'utf8');
      }

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        taskInfo.answer = ((taskInfo.answer || '') + chunk).slice(-48000);
        appendOutput(chunk);
      });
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
    };

    // Phase 3: Persistent streaming protocol branch (Codex app-server / Claude stream-json / Antigravity & OpenCode ACP)
    // Automatically falls back to legacy process mode if handshake fails BEFORE prompt submission!
    const fallbackExpiry = this.fallbackBinaries.get(`${req.agentId}:${resolvedExec}`);
    const fallbackCached = Boolean(fallbackExpiry && Date.now() < fallbackExpiry);
    const streamingProtocol = fallbackCached ? null : this.streaming.resolveBuiltinProtocol(req.agentId, cliCfg);
    if (streamingProtocol) {
      taskInfo.protocol = streamingProtocol;
      taskInfo.supportsSteer = true;
      taskInfo.liveActivity = `已接入 ${streamingProtocol} 持久流式通道...`;
      void this.streaming
        .runBuiltinStreaming(streamingProtocol, {
          taskId,
          agentId: req.agentId,
          executable: resolvedExec,
          launch,
          cwd: effectiveCwd,
          env,
          prompt: req.prompt,
          model,
          reasoningEffort: req.reasoningEffort,
          permissionLevel: effectivePermissionLevel,
          readOnly: readOnly || effectivePermissionLevel === 'ask_review',
          cliCfg,
          externalSessionId,
          threadScopeKey: effectiveSessionId,
          onDelta: (chunk) => appendOutput(chunk),
          onAnswerDelta: (chunk) => {
            taskInfo.answer = ((taskInfo.answer || '') + chunk).slice(-48000);
          },
          onStreamEvent: (ev) => this.recordTaskEvent(taskInfo, ev),
          onInteractionRequest: (iReq) => this.requestInteraction(taskInfo, memberDisplayName, iReq),
          onHandle: (handle) => {
            this.handles.set(taskId, handle);
            taskInfo.protocol = handle.protocol;
            taskInfo.supportsSteer = handle.supportsSteer;
          },
          onNativeSession: (sid) => {
            taskInfo.nativeSession = sid;
          }
        })
        .then((res) => {
          if (taskInfo.status === 'cancelled') return;
          if (res.preCommitFallback) {
            this.handles.delete(taskId);
            // Cache unsupported binary for 10 min so subsequent calls skip handshake overhead
            this.fallbackBinaries.set(`${req.agentId}:${resolvedExec}`, Date.now() + 10 * 60_000);
            spawnLegacyProcess();
            return;
          }
          if (res.nativeSessionId) taskInfo.nativeSession = res.nativeSessionId;
          if (!taskInfo.output.trim() && res.output) taskInfo.output = res.output;
          if (!taskInfo.answer?.trim() && res.answer) taskInfo.answer = res.answer;
          void finalizeTask(res.exitCode);
        })
        .catch(() => {
          if (taskInfo.status === 'cancelled') return;
          this.handles.delete(taskId);
          if (!taskInfo.output.trim()) {
            spawnLegacyProcess();
          } else {
            void finalizeTask(1);
          }
        });
      return taskInfo;
    }

    spawnLegacyProcess();
    return taskInfo;
  }

  cancel(taskId: string): boolean {
    const proc = this.procs.get(taskId);
    const handle = this.handles.get(taskId);
    const info = this.tasks.get(taskId);
    if (!info) return false;
    const alreadySettled = info.status === 'cancelled' || info.status === 'done' || info.status === 'error';
    info.status = 'cancelled';
    info.supportsSteer = false;
    info.liveActivity = undefined;
    info.finishedAt = new Date().toISOString();
    this.cancelTaskInteractions(taskId);
    if (handle) {
      this.handles.delete(taskId);
      void handle.interrupt().catch(() => {});
    }
    if (proc && !proc.killed) {
      proc.kill('SIGTERM');
    }
    this.procs.delete(taskId);
    const updated = this.store.updateMessage(info.messageId, {
      status: 'cancelled',
      content: `${info.output}\n\n[已手动中止]`
    });
    if (updated) this.onUiUpdate('message:updated', updated);
    if (!alreadySettled) {
      this.onUiUpdate('task:finished', info);
    }
    return true;
  }
}

export async function resolveWindowsCmdTarget(
  executable: string,
  findNode: () => Promise<string> = () => locateCommand('node')
): Promise<{ command: string; prefixArgs: string[]; shell: boolean }> {
  if (process.platform !== 'win32' || !/\.(bat|cmd)$/i.test(executable)) {
    return { command: executable, prefixArgs: [], shell: false };
  }
  try {
    const stat = fs.statSync(executable, { throwIfNoEntry: false });
    if (stat && stat.isFile() && stat.size <= 16384) {
      const content = fs.readFileSync(executable, 'utf8');
      const match = content.match(/"(?:%dp0%[\\/]+|%~dp0[\\/]*)([^"\r\n]+\.(?:cjs|mjs|js))"/i);
      if (match) {
        const scriptPath = path.resolve(path.dirname(executable), match[1]);
        if (fs.existsSync(scriptPath)) {
          const localNode = path.join(path.dirname(executable), 'node.exe');
          const nodeExe = fs.existsSync(localNode) ? localNode : await findNode();
          if (nodeExe) {
            return { command: nodeExe, prefixArgs: [scriptPath], shell: false };
          }
        }
      }
    }
  } catch {
    // Fall back to cmd.exe wrapper if the batch file cannot be unwrapped safely.
  }
  return { command: executable, prefixArgs: [], shell: true };
}

export function modelTestResult(r:{code:number|null;out:string;err:string;timeout:boolean},marker:string) {
  const log = r.err+'\n'+r.out;
  if (!r.timeout && r.code===0 && r.out.split(/\r?\n/).some(l=>l.trim()===marker))
    return {ok:true,message:/rmcp.*(error|closed)/i.test(log)?'模型已响应，另有 MCP 连接异常':'调用成功，模型已返回测试口令'};
  const message = /not supported when using Codex with a ChatGPT account/i.test(log)
    ? '当前 ChatGPT 登录方式不支持该模型，请换模型或检查认证方式'
    : /model.*(not found|unsupported|not supported|does not exist)/i.test(log) ? '模型不存在或当前账号无权使用'
    : /429|quota exceeded|rate limit|usage limit/i.test(log) ? '额度不足或被限流'
    : /401|403|unauthorized|not logged in|login required/i.test(log) ? '请检查 CLI 登录状态和授权'
    : r.timeout ? '测试超过 60 秒，请检查网络或登录状态'
    : '未收到有效测试回复，请检查模型、CLI 和网络';
  return {ok:false,message};
}
