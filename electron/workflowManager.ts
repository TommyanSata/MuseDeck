import {projectPolicy, resolveEffectiveWorkflow} from './projectPolicy';
import {projectDirectory} from './projectLaunch';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { app } from 'electron';
import { DispatchRequest, RunningTaskInfo, TaskChangedFile } from './cliRunner';
import { QuotaManager } from './quotaManager';
import { formatPresetCliSummary, matchCustomPresetByTask } from './roleRecommender';
import { FmcStore, WorkflowConfig } from './store';

export type WorkflowPhase =
  | 'idle'
  | 'awaiting_project_approval'
  | 'awaiting_plan_approval'
  | 'running'
  | 'reviewing'
  | 'awaiting_user'
  | 'paused_quota'
  | 'paused_budget'
  | 'completed';

export interface PendingProjectProposal {
  action: 'use_existing' | 'create_new';
  projectName: string;
  projectId?: string;
  description?: string;
  repoPath?: string;
  reason?: string;
}

export interface PendingPlanOptions {
  optionA: string;
  optionB: string;
  optionC: string;
  matchedPresetId?: string;
  matchedPresetName?: string;
  activePresetName?: string;
}

export interface WorkflowRunState {
  id: string;
  phase: WorkflowPhase;
  goal: string;
  round: number;
  maxRounds: number;
  tokensUsed: number;
  tokenBudget: number;
  consecutiveStalls: number;
  activeTaskIds: string[];
  completedTaskCount: number;
  pendingProjectProposal?: PendingProjectProposal;
  projectApproved?: boolean;
  approvedProjectName?: string;
  pendingPlan?: string;
  pendingPlanOptions?: PendingPlanOptions;
  selectedPlanChoice?: 'A' | 'B' | 'C';
  planApproved?: boolean;
  lastSummary?: string;
  pauseReason?: string;
  quotaRetryAt?: string;
  lastHandoffFrom?: string;
  updatedAt: string;
}

interface CompletedBatchItem {
  taskId: string;
  projectId: string;
  agentId: string;
  model: string;
  status: 'done' | 'error' | 'cancelled';
  cleanOutput: string;
  diffStat?: string;
  changedFiles?: TaskChangedFile[];
  reportPath?: string;
  cwd?: string;
  prompt: string;
  quotaExhausted?: boolean;
  quotaReason?: string;
  quotaRetryAfterMs?: number;
  tokens: number;
}

interface PendingQuotaResumeTask {
  projectId: string;
  agentId: string;
  model?: string;
  prompt: string;
  repoPath?: string;
}

export function extractTokensFromOutput(prompt: string, output: string): number {
  const normalized = (output || '').replace(/\r\n/g, '\n');
  const codexMatch = normalized.match(/tokens used\s*\n\s*([\d,]+)/i);
  if (codexMatch) {
    const n = Number(codexMatch[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) return n;
  }
  const genericMatch = normalized.match(/total[_ ]tokens["']?\s*[:=]\s*([\d,]+)/i);
  if (genericMatch) {
    const n = Number(genericMatch[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) return n;
  }
  const chars = (prompt || '').length + normalized.length;
  return Math.max(100, Math.round(chars / 3));
}

function cleanBriefOutput(raw: string, reportPath?: string): string {
  const normalized = (raw || '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
  const afterTokens = normalized.match(/\ntokens used\n[\d,]+\s*\n([\s\S]+)$/i);
  const body = afterTokens?.[1]?.trim() || normalized;
  if (body.length <= 3600) return body;
  const head = body.slice(0, 1000).trimEnd();
  const tail = body.slice(-2600).trimStart();
  const readHint = reportPath
    ? `完整原始输出已落盘至 \`${reportPath}\`，如需逐字核验请调 GET /api/v1/files/read?path=${encodeURIComponent(reportPath)}`
    : '完整内容见 MuseDeck 桌面端';
  return `${head}\n\n...（中间省略 ${body.length - 3600} 字；${readHint}）...\n\n${tail}`;
}

function buildArtifactExcerpts(files?: TaskChangedFile[]): string {
  if (!files || files.length === 0) return '';
  const dataOrDoc = files.filter(
    (f) => (f.kind === 'markdown' || f.kind === 'data') && f.sizeBytes > 0 && f.sizeBytes <= 512 * 1024
  );
  const snippets: string[] = [];
  for (const f of dataOrDoc.slice(0, 2)) {
    try {
      const txt = fs.readFileSync(f.path, 'utf-8').trim();
      if (!txt) continue;
      const preview = txt.length > 650 ? `${txt.slice(0, 650)}\n...(完整内容请用 GET /api/v1/files/read 读取)` : txt;
      snippets.push(`- 产物摘录 \`${f.relPath}\`:\n\`\`\`\n${preview}\n\`\`\``);
    } catch {
      // ignore binary/unreadable
    }
  }
  return snippets.join('\n');
}

export class WorkflowManager {
  private store: FmcStore;
  private onStatus: (status: WorkflowRunState) => void;
  private wakeMuse: (text: string) => Promise<{ ok: boolean; message: string }>;
  private notifyUser: (text: string) => Promise<boolean>;
  private quotas?: QuotaManager;
  private redispatchTask?: (req: DispatchRequest) => Promise<RunningTaskInfo>;

  private run: WorkflowRunState;
  private readonly statePath: string;
  private batchResults: CompletedBatchItem[] = [];
  private taskPrompts = new Map<string, string>();
  private batchTimer: NodeJS.Timeout | null = null;
  private quotaResumeTimer: NodeJS.Timeout | null = null;
  private quotaRetryCount = 0;
  private pendingQuotaTasks: PendingQuotaResumeTask[] = [];
  private dynamicModelOverrideForRun: boolean | null = null;

  isDynamicModelAllowed(): boolean {
    if (this.dynamicModelOverrideForRun !== null) {
      return this.dynamicModelOverrideForRun;
    }
    return (this.getConfig().modelRoutingMode || 'muse_ask') !== 'user_default';
  }

  constructor(
    store: FmcStore,
    onStatus: (status: WorkflowRunState) => void,
    wakeMuse: (text: string) => Promise<{ ok: boolean; message: string }>,
    notifyUser: (text: string) => Promise<boolean>
  ) {
    this.store = store;
    this.onStatus = onStatus;
    this.wakeMuse = wakeMuse;
    this.notifyUser = notifyUser;
    let dataDir = '';
    try {
      dataDir = path.join(app.getPath('userData'), 'fmc-data');
    } catch {
      dataDir = path.join(os.tmpdir(), 'musedeck-workflow');
    }
    try {
      fs.mkdirSync(dataDir, { recursive: true });
    } catch {
      // ignore
    }
    this.statePath = path.join(dataDir, 'workflow-state.json');
    this.run = this.loadPersistedRun() || this.createIdleRun();
  }

  private loadPersistedRun(): WorkflowRunState | null {
    try {
      if (!fs.existsSync(this.statePath)) return null;
      const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf-8')) as WorkflowRunState;
      if (!parsed || typeof parsed.phase !== 'string' || parsed.phase === 'idle') return null;
      // Recover gracefully: if app restarted mid-run, settle active task IDs and pause cleanly for resume
      if (parsed.phase === 'running' || parsed.phase === 'reviewing') {
        parsed.phase = 'awaiting_user';
        parsed.activeTaskIds = [];
        parsed.pauseReason = '上次应用重启前该工作流仍在执行中，已为你保留断点，可发反馈继续或重置。';
        parsed.updatedAt = new Date().toISOString();
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private persistRun(): void {
    try {
      fs.writeFileSync(this.statePath, JSON.stringify(this.run, null, 2), 'utf-8');
    } catch {
      // ignore
    }
  }

  attachQuotaServices(
    quotas: QuotaManager,
    redispatchTask: (req: DispatchRequest) => Promise<RunningTaskInfo>
  ): void {
    this.quotas = quotas;
    this.redispatchTask = redispatchTask;
  }

  private clearTimers(): void {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    if (this.quotaResumeTimer) {
      clearTimeout(this.quotaResumeTimer);
      this.quotaResumeTimer = null;
    }
  }

  private getConfig(projectNameOrId?: string): WorkflowConfig {
    const state = this.store.getState();
    const base: WorkflowConfig =
      state.workflow || {
        reviewMode: 'muse_review',
        maxAutoRounds: 3,
        tokenBudget: 150000,
        stallLimit: 2,
        autoWakeMuse: true
      };
    const key = projectNameOrId || this.run?.approvedProjectName || this.run?.pendingProjectProposal?.projectId || this.run?.pendingProjectProposal?.projectName;
    if (!key) return base;
    const grp = (state.orgGroups || []).find(
      (g) => g.kind === 'project' && (g.projectId === key || g.id === key || g.name === key)
    );
    return resolveEffectiveWorkflow(base, grp?.policyOverride);
  }

  private createIdleRun(): WorkflowRunState {
    const cfg = this.getConfig();
    return {
      id: `wf-${Date.now()}`,
      phase: 'idle',
      goal: '',
      round: 0,
      maxRounds: cfg.maxAutoRounds,
      tokensUsed: 0,
      tokenBudget: cfg.tokenBudget,
      consecutiveStalls: 0,
      activeTaskIds: [],
      completedTaskCount: 0,
      updatedAt: new Date().toISOString()
    };
  }

  private emit(): void {
    this.run.updatedAt = new Date().toISOString();
    this.persistRun();
    this.onStatus({ ...this.run, activeTaskIds: [...this.run.activeTaskIds] });
  }

  getStatus(): WorkflowRunState {
    const cfg = this.getConfig();
    this.run.maxRounds = cfg.maxAutoRounds;
    if (this.run.phase === 'idle') {
      this.run.tokenBudget = cfg.tokenBudget;
    }
    return { ...this.run, activeTaskIds: [...this.run.activeTaskIds] };
  }

  /** Called when a user sends a new high-level requirement to Muse (desktop or mobile /m) */
  startNewGoal(goal: string): void {
    const cfg = this.getConfig();
    this.clearTimers();
    this.batchResults = [];
    this.pendingQuotaTasks = [];
    this.quotaRetryCount = 0;
    this.dynamicModelOverrideForRun = null;
    const policy=projectPolicy(cfg,goal,1);
    this.run = {
      id: `wf-${Date.now()}`,
      phase: 'awaiting_project_approval',
      goal: goal.slice(0, 200),
      round: 0,
      maxRounds: cfg.maxAutoRounds,
      tokensUsed: 0,
      tokenBudget: cfg.tokenBudget,
      consecutiveStalls: 0,
      activeTaskIds: [],
      completedTaskCount: 0,
      pendingProjectProposal: undefined,
      projectApproved: false,
      approvedProjectName: undefined,
      pendingPlan: undefined,
      planApproved: !policy.needsApproval,
      updatedAt: new Date().toISOString()
    };
    this.emit();
  }

  /** Guardrail check before Muse dispatches a local CLI task */
  checkCanDispatch(): { allowed: boolean; statusCode: number; reason?: string } {
    const cfg = this.getConfig();
    this.run.maxRounds = cfg.maxAutoRounds;
    const approvalMode = cfg.planApprovalMode || 'adaptive';

    if (this.run.phase === 'awaiting_project_approval' && !this.run.projectApproved) {
      return {
        allowed: false,
        statusCode: 409,
        reason:
          '当前任务正在等待用户确认【项目归属】。请先调用 POST /api/v1/workflow/propose-project 询问用户将本次任务放入哪个已有项目或新建项目，获批后再继续制定执行方案与派单。'
      };
    }

    if (
      (approvalMode === 'always' && !this.run.planApproved) ||
      (this.run.phase === 'awaiting_plan_approval' && !this.run.planApproved)
    ) {
      return {
        allowed: false,
        statusCode: 409,
        reason:
          '当前任务正在等待用户批准执行方案。请先调用 POST /api/v1/workflow/propose-plan 向用户汇报职能分工、模型配置、审阅标准与预计预算，等用户批准后再派单执行。'
      };
    }

    if (this.run.phase === 'paused_budget') {
      return {
        allowed: false,
        statusCode: 402,
        reason: this.run.pauseReason || '当前工作流已因预算或熔断暂停，请等待用户确认或追加预算。'
      };
    }

    if (this.run.tokenBudget > 0 && this.run.tokensUsed >= this.run.tokenBudget) {
      this.triggerPause(
        `已达到单次需求 Token 预算上限（${Math.round(this.run.tokensUsed / 1000)}k / ${Math.round(this.run.tokenBudget / 1000)}k）`
      );
      return {
        allowed: false,
        statusCode: 402,
        reason: this.run.pauseReason
      };
    }

    if (
      this.run.activeTaskIds.length === 0 &&
      cfg.maxAutoRounds > 0 &&
      this.run.round >= cfg.maxAutoRounds
    ) {
      this.run.phase = 'awaiting_user';
      this.run.pauseReason = `已达到最大自动迭代轮次（${this.run.round}/${cfg.maxAutoRounds}），请向用户凝练汇报并等待验收。`;
      this.emit();
      return {
        allowed: false,
        statusCode: 429,
        reason: this.run.pauseReason
      };
    }

    return { allowed: true, statusCode: 200 };
  }

  onTaskDispatched(task: RunningTaskInfo, prompt: string, source: 'user' | 'muse'): void {
    if (source !== 'muse') return;
    this.clearTimers();
    this.run.quotaRetryAt = undefined;
    const cfg = this.getConfig();
    if (this.run.phase === 'idle' || this.run.phase === 'completed' || this.run.phase === 'awaiting_user') {
      this.run = {
        ...this.createIdleRun(),
        phase: 'running',
        goal: prompt.slice(0, 160),
        round: 1,
        tokenBudget: cfg.tokenBudget
      };
      this.batchResults = [];
    } else if (this.run.activeTaskIds.length === 0) {
      this.run.round += 1;
      this.run.phase = 'running';
      this.run.pauseReason = undefined;
      this.batchResults = [];
    }

    this.run.activeTaskIds.push(task.taskId);
    this.taskPrompts.set(task.taskId, prompt);
    this.emit();
  }

  onTaskFinished(task: RunningTaskInfo): void {
    const idx = this.run.activeTaskIds.indexOf(task.taskId);
    if (idx === -1) return;

    this.run.activeTaskIds.splice(idx, 1);
    const prompt = this.taskPrompts.get(task.taskId) || task.prompt || '';
    this.taskPrompts.delete(task.taskId);

    if (task.status === 'done') {
      this.quotas?.clearRuntimeExhausted(task.agentId);
      this.quotaRetryCount = 0;
    }

    const tokens = extractTokensFromOutput(prompt, task.output);
    this.run.tokensUsed += tokens;
    this.run.completedTaskCount += 1;

    this.batchResults.push({
      taskId: task.taskId,
      projectId: task.projectId,
      agentId: task.agentId,
      model: task.model,
      status: task.status === 'running' ? 'done' : task.status,
      cleanOutput: cleanBriefOutput(task.output, task.reportPath),
      diffStat: task.diffStat,
      changedFiles: task.changedFiles,
      reportPath: task.reportPath,
      cwd: task.cwd || task.worktreePath,
      prompt,
      quotaExhausted: task.quotaExhausted,
      quotaReason: task.quotaReason,
      quotaRetryAfterMs: task.quotaRetryAfterMs,
      tokens
    });

    this.emit();

    if (this.run.activeTaskIds.length === 0) {
      if (this.batchTimer) clearTimeout(this.batchTimer);
      this.batchTimer = setTimeout(() => {
        void this.handleBatchCompleted();
      }, 2500);
    }
  }

  private triggerPause(reason: string): void {
    this.clearTimers();
    this.run.phase = 'paused_budget';
    this.run.quotaRetryAt = undefined;
    this.run.pauseReason = reason;
    this.emit();
    void this.notifyUser(
      `⚠️ 【MuseDeck 工作流已自动暂停】\n原因：${reason}\n已完成子任务：${this.run.completedTaskCount} 个，累计消耗约 ${Math.round(this.run.tokensUsed / 1000)}k tokens。\n请在桌面端点击继续或直接回复修改意见。`
    );
  }

  /** Immediately resume tasks that were waiting for quota cooldown */
  async retryQuotaNow(): Promise<WorkflowRunState> {
    if (this.quotaResumeTimer) {
      clearTimeout(this.quotaResumeTimer);
      this.quotaResumeTimer = null;
    }
    this.run.quotaRetryAt = undefined;
    this.run.pauseReason = undefined;

    const tasksToRun = [...this.pendingQuotaTasks];
    this.pendingQuotaTasks = [];

    if (tasksToRun.length > 0 && this.redispatchTask) {
      this.run.phase = 'running';
      this.emit();
      for (const item of tasksToRun) {
        this.quotas?.clearRuntimeExhausted(item.agentId);
        const resumedPrompt = `【额度恢复自动续跑】请检查当前工作区已有代码改动，直接接着完成未竟任务（无需重复已完成部分）：\n\n${item.prompt}`;
        const dispatched = await this.redispatchTask({
          projectId: item.projectId,
          agentId: item.agentId,
          model: item.model || undefined,
          prompt: resumedPrompt,
          source: 'muse',
          repoPath: item.repoPath,
          useWorktree: false
        });
        this.onTaskDispatched(dispatched, resumedPrompt, 'muse');
      }
      return this.getStatus();
    }

    this.run.phase = 'reviewing';
    this.emit();
    await this.wakeMuse(
      '【额度冷却结束 · 请继续推进任务】用户或自动定时器已触发续跑，请检查当前工作流进度并继续派单完成剩余任务。'
    );
    return this.getStatus();
  }

  private async handleBatchCompleted(): Promise<void> {
    this.batchTimer = null;
    if (this.run.activeTaskIds.length > 0 || this.batchResults.length === 0) return;

    const cfg = this.getConfig();
    const results = [...this.batchResults];
    this.batchResults = [];

    // ==================== QUOTA EXHAUSTION SEAMLESS HANDOFF & AUTO-RESUME ====================
    const quotaHitItems = results.filter((r) => r.status === 'error' && r.quotaExhausted);
    if (quotaHitItems.length > 0) {
      for (const q of quotaHitItems) {
        this.quotas?.markRuntimeExhausted(
          q.agentId,
          q.quotaReason || 'CLI 额度或速率达到上限',
          q.quotaRetryAfterMs || 30 * 60_000
        );
      }
      // Do NOT penalize round count or stall breaker when hitting provider quota limits!
      this.run.round = Math.max(0, this.run.round - 1);

      const st = this.store.getState();
      const targetProj =
        st.projects.find((p) => p.id === quotaHitItems[0].projectId) || st.projects[0];
      const exhaustedSet = new Set(quotaHitItems.map((q) => q.agentId));
      const backupClis = Object.entries(st.cliConfigs || {})
        .filter(([id, c]) => {
          if (!c.enabled || exhaustedSet.has(id)) return false;
          if (this.quotas?.isRuntimeExhausted(id)) return false;
          if (
            targetProj?.allowedClis &&
            targetProj.allowedClis.length > 0 &&
            !targetProj.allowedClis.includes(id)
          ) {
            return false;
          }
          return true;
        })
        .map(([id, c]) => ({
          id,
          defaultModel: c.defaultModel || 'default',
          weight: c.weight ?? 4
        }))
        .sort((a, b) => b.weight - a.weight);

      const exhaustedNames = Array.from(exhaustedSet).join(', ');

      // Case A: Healthy backup CLI(s) available -> Instant Seamless Cross-CLI Handoff via Muse!
      if (backupClis.length > 0 && cfg.autoWakeMuse) {
        this.run.projectApproved = true;
        this.run.planApproved = true;
        this.run.phase = 'reviewing';
        this.run.lastHandoffFrom = exhaustedNames;
        this.run.pauseReason = `检测到 ${exhaustedNames} 额度触顶，正在自动移交 ${backupClis.map((b) => b.id).join('/')} 接力`;
        this.emit();

        void this.notifyUser(
          `⚡ 【额度触顶 · 自动无缝接力】\n检测到 [${exhaustedNames}] 触发额度/速率上限（${quotaHitItems[0].quotaReason || 'Usage limit'}）。\nMuseDeck 已自动唤醒 Muse 将同一工作区无缝移交给备选工具 [${backupClis.map((b) => b.id).join(' / ')}] 接力完成，无需你手动干预！`
        );

        const handoffDetails = quotaHitItems
          .map((q, i) => {
            const diffInfo = q.diffStat ? `\n- 已产生的半成品改动 (Git Status/Diff):\n${q.diffStat}` : '\n- 当前尚未产生代码改动，可直接从头实现';
            return `### 待接力子任务 ${i + 1}
- 原执行 CLI: \`${q.agentId}\`（因限额中断：${q.quotaReason || 'rate/usage limit'}）
- 所属项目: 《${targetProj?.name || '默认总控台'}》 (projectId: \`${q.projectId}\`)
- 接力工作目录 (repoPath): \`${q.cwd || targetProj?.repoPath || ''}\`${diffInfo}
- 原任务指令:\n${q.prompt}`;
          })
          .join('\n\n');

        const handoffPrompt = `【⚡ CLI 额度触顶 · 自动跨工具无缝接力】
刚刚执行的 \`${exhaustedNames}\` 触发了额度/速率限制，已被本地临时标记为冷却状态。
当前工作流已保持 \`planApproved = true\`，**请勿重复询问用户审批**！

【当前健康可用的备选 CLI（已按用户优先级排序）】
${backupClis.map((b) => `- \`${b.id}\` (默认模型: \`${b.defaultModel}\`)`).join('\n')}

${handoffDetails}

【无缝接力要求】
请立即从上述健康备选 CLI 中挑选最合适的一个，调用 \`POST /api/v1/dispatch\`：
1. 传入上面给出的相同 \`repoPath\`，并将 \`useWorktree\` 设为 \`false\`（直接在原工作区/分支上检查已有进展并接着完成剩余工作！）；
2. 在 \`prompt\` 中提醒接力 CLI 先查看当前目录已有改动，衔接完成未竟部分。`;

        await this.wakeMuse(handoffPrompt);
        return;
      }

      // Case B: Single-CLI user (no other enabled healthy CLI) -> Smart Cooldown Wait & Auto-Resume!
      if (this.quotaRetryCount < 3) {
        this.quotaRetryCount += 1;
        const delayMs =
          quotaHitItems[0].quotaRetryAfterMs ||
          (this.quotaRetryCount === 1 ? 2 * 60_000 : 15 * 60_000);
        const waitMin = Math.max(1, Math.round(delayMs / 60_000));
        this.pendingQuotaTasks = quotaHitItems.map((q) => ({
          projectId: q.projectId,
          agentId: q.agentId,
          model: q.model,
          prompt: q.prompt,
          repoPath: q.cwd
        }));
        this.run.phase = 'paused_quota';
        this.run.quotaRetryAt = new Date(Date.now() + delayMs).toISOString();
        this.run.pauseReason = `[${exhaustedNames}] 额度触顶，约 ${waitMin} 分钟后自动续跑（第 ${this.quotaRetryCount}/3 次）`;
        this.emit();

        if (this.quotaResumeTimer) clearTimeout(this.quotaResumeTimer);
        this.quotaResumeTimer = setTimeout(() => {
          void this.retryQuotaNow();
        }, delayMs);

        void this.notifyUser(
          `⏳ 【额度冷却等待 · 到点自动续跑】\n[${exhaustedNames}] 暂时触发限额（${quotaHitItems[0].quotaReason || 'Usage limit'}），当前未启用其他备选 CLI。\n系统将在约 ${waitMin} 分钟后自动在同一工作区续跑（第 ${this.quotaRetryCount}/3 次）；你也可开启其他 CLI，或回复「继续」立即重试。`
        );
        return;
      }

      this.triggerPause(
        `[${exhaustedNames}] 连续 3 次冷却等待后额度仍未恢复；请在 CLI 管理页启用备选工具接力，或等额度重置后点击「立即续跑」`
      );
      return;
    }

    // ==================== NORMAL BATCH COMPLETION ====================
    const allFailed = results.every((r) => r.status === 'error');
    if (allFailed) {
      this.run.consecutiveStalls += 1;
    } else {
      this.run.consecutiveStalls = 0;
    }

    if (this.run.tokenBudget > 0 && this.run.tokensUsed >= this.run.tokenBudget) {
      this.triggerPause(
        `单次需求 Token 消耗已达预算阈值（${Math.round(this.run.tokensUsed / 1000)}k / ${Math.round(this.run.tokenBudget / 1000)}k）`
      );
      return;
    }

    if (cfg.stallLimit > 0 && this.run.consecutiveStalls >= cfg.stallLimit) {
      this.triggerPause(`连续 ${this.run.consecutiveStalls} 轮子任务执行出错，已触发防空转熔断`);
      return;
    }

    if (!cfg.autoWakeMuse) {
      this.run.phase = 'awaiting_user';
      this.emit();
      return;
    }

    this.run.phase = 'reviewing';
    this.emit();

    const budgetRatio =
      this.run.tokenBudget > 0 ? Math.round((this.run.tokensUsed / this.run.tokenBudget) * 100) : 0;
    const reachedMaxRounds = cfg.maxAutoRounds > 0 && this.run.round >= cfg.maxAutoRounds;

    const taskSummaries = results
      .map((r, i) => {
        const diffPart = r.diffStat ? `\n[Git Diff]\n${r.diffStat}` : '';
        const reportPart = r.reportPath
          ? `\n[完整交接报告路径] \`${r.reportPath}\`（若上方输出有省略，可调 \`GET /api/v1/files/read?path=${encodeURIComponent(r.reportPath)}\` 读取完整原始输出）`
          : '';
        const filesPart =
          r.changedFiles && r.changedFiles.length > 0
            ? `\n[本次新增/修改文件 (${r.changedFiles.length} 个)]\n${r.changedFiles
                .slice(0, 18)
                .map(
                  (f) =>
                    `- [${f.kind}] \`${f.relPath}\` (${Math.max(1, Math.round(f.sizeBytes / 1024))} KB) → \`${f.path}\``
                )
                .join('\n')}`
            : '';
        const imgFiles = (r.changedFiles || []).filter((f) => f.kind === 'image');
        const imgPart =
          imgFiles.length > 0
            ? `\n[生成图片产物（可直接放进 ask-user 的 images 数组展示给用户）]\n${imgFiles
                .slice(0, 6)
                .map((f) => `- \`${f.path}\``)
                .join('\n')}`
            : '';
        const excerptText = buildArtifactExcerpts(r.changedFiles);
        const excerptPart = excerptText ? `\n[新生成文档/数据摘录]\n${excerptText}` : '';
        return `### 子任务 ${i + 1}: ${r.agentId} (${r.model}) — 状态: ${r.status} | 约 ${Math.round(r.tokens / 1000)}k tokens\n${r.cleanOutput}${reportPart}${filesPart}${imgPart}${excerptPart}${diffPart}`;
      })
      .join('\n\n');

    const dataVerifyTip =
      '\n⚠️ **协同数据零遗漏核验**：审阅与汇报前，请核对上方 `[本次新增/修改文件]` 与 `[完整交接报告路径]`；若有关键数据文件或截断详情，先用 `GET /api/v1/files/read` 读全再汇报，并把效果图路径放进 `ask-user` 的 `images`、重要交付文件放进 `files`！';

    let nextInstruction = '';
    if (reachedMaxRounds) {
      nextInstruction =
        '⚠️ 已达到本轮最大自动迭代上限，请【不要再派发新任务】，立即凝练以上成果并调用 POST /api/v1/workflow/ask-user 向用户汇报并询问是否满意。';
    } else if (cfg.reviewMode === 'direct_user') {
      nextInstruction =
        '当前策略为【跑完直接凝练问用户】：请勿自动返工，直接把上述结果凝练成清晰结论，并调用 POST /api/v1/workflow/ask-user 向用户汇报并询问是否满意。';
    } else if (cfg.reviewMode === 'auto_sprint') {
      nextInstruction =
        '当前策略为【自动闭环冲刺】：请核对目标和员工回执，技术审查与 Diff 核验交给 CLI 主管或审阅员工。依据员工报告的未完成项，在已批准范围和预算内拆单修复（【递进式升档省预算】：若因难度高或理解不足导致不满意，下一轮派单时可在 dispatch 中针对性调高 model 或把 reasoningEffort 升档至 high/xhigh），若员工已提供完整交付与验证证据则调用 POST /api/v1/workflow/ask-user 向用户汇报。';
    } else {
      nextInstruction =
        '当前策略为【Muse 先审阅再问用户】：请核对交付清单、遗漏与待决策事项，技术判断和 Diff 审阅交由 CLI 负责。若员工明确报告缺陷或报错，在批准的范围内交对应 CLI 修复（【递进式升档省预算】：若本轮用常规/低档模型不达标，返工时可针对性调高 model 或 reasoningEffort 到 high/xhigh）；若材料齐全，请凝练要点并调用 POST /api/v1/workflow/ask-user 向用户汇报并询问是否满意。';
    }

    const budgetWarning =
      budgetRatio >= 75
        ? `\n⚠️ 预算提醒：当前已消耗 ${budgetRatio}% 预算，请尽量精简上下文并尽快收尾。`
        : '';

    const wakeupPrompt = `【FMC 工作流自动回执 · 第 ${this.run.round}/${cfg.maxAutoRounds} 轮完成】
累计消耗：约 ${Math.round(this.run.tokensUsed / 1000)}k / ${this.run.tokenBudget > 0 ? `${Math.round(this.run.tokenBudget / 1000)}k` : '不限'} tokens${budgetWarning}

${taskSummaries}

【下一步指令】
${nextInstruction}${dataVerifyTip}`;

    await this.wakeMuse(wakeupPrompt);
  }

  private getDefaultProject() {
    const projects = this.store.getState().projects;
    return projects.find((p) => p.id === 'proj-default') || projects[projects.length - 1] || projects[0];
  }

  /** Stage 1: Called by Muse via POST /api/v1/workflow/propose-project before plan & dispatch */
  async proposeProject(
    proposal: PendingProjectProposal,
    shouldNotify = true
  ): Promise<boolean> {
    this.run.phase = 'awaiting_project_approval';
    this.run.pendingProjectProposal = proposal;
    this.run.projectApproved = false;
    this.run.pauseReason = undefined;
    this.emit();

    if (shouldNotify) {
      const actionLine =
        proposal.action === 'create_new'
          ? `建议新建项目：《${proposal.projectName}》`
          : `建议归入已有项目：《${proposal.projectName}》`;
      const extraLines = [
        proposal.description ? `· 项目简介：${proposal.description}` : '',
        proposal.repoPath ? `· 本地目录：${proposal.repoPath}` : '',
        proposal.reason ? `· 归类理由：${proposal.reason}` : ''
      ]
        .filter(Boolean)
        .join('\n');
      const defaultProj = this.getDefaultProject();
      const defaultProjName = defaultProj?.name || '默认总控台';
      const isAlreadyDefault =
        proposal.projectId === 'proj-default' ||
        proposal.projectName.trim() === defaultProjName;
      const optionBLine = isAlreadyDefault
        ? 'B. 改为新建独立项目（请直接回复你想新建的项目名）'
        : `B. 改为放入《${defaultProjName}》`;
      const msg = `📁 【项目归属确认 · 请回复 A / B】\n${actionLine}${extraLines ? `\n${extraLines}` : ''}\n\nA. 确认采用《${proposal.projectName}》，进入下一步模型与方案选择\n${optionBLine}\n\n👉 请直接回复字母 A${isAlreadyDefault ? '' : ' 或 B'}（也可直接回复你想指定的其他项目名）！`;
      return this.notifyUser(msg);
    }
    return true;
  }

  async approveProject(
    onProjectsChanged?: () => void,
    forceDefaultProject = false
  ): Promise<WorkflowRunState> {
    const prop = this.run.pendingProjectProposal;
    let targetProj = this.getDefaultProject();

    if (prop && !forceDefaultProject) {
      if (prop.action === 'create_new' && prop.projectName.trim()) {
        const cleanName = prop.projectName.trim();
        const existingByName = this.store
          .getState()
          .projects.find((p) => p.name.trim().toLowerCase() === cleanName.toLowerCase());
        if (existingByName) {
          targetProj = existingByName;
        } else {
          const dir = projectDirectory(this.store.getState(), cleanName, prop.repoPath || undefined);
          targetProj = this.store.addProject({
            name: cleanName,
            description: prop.description || '',
            repoPath: dir,
            createdBy: 'muse'
          });
          onProjectsChanged?.();
        }
      } else {
        const matched =
          this.store.getState().projects.find(
            (p) =>
              (prop.projectId && p.id === prop.projectId) ||
              p.name.trim().toLowerCase() === prop.projectName.trim().toLowerCase()
          ) || this.getDefaultProject();
        targetProj = matched;
      }
    }

    const cfg = this.getConfig(targetProj?.id || targetProj?.name);
    const policy = projectPolicy(cfg, this.run.goal, 1);
    this.run.maxRounds = cfg.maxAutoRounds;
    this.run.tokenBudget = cfg.tokenBudget;

    this.run.projectApproved = true;
    this.run.approvedProjectName =
      targetProj?.name || (forceDefaultProject ? '默认总控台' : prop?.projectName) || '默认总控台';
    this.run.planApproved=!policy.needsApproval;
    this.run.phase = this.run.planApproved ? 'running' : 'awaiting_plan_approval';
    this.run.pauseReason = undefined;
    this.emit();

    const st = this.store.getState();
    const matchInfo = matchCustomPresetByTask(this.run.goal, st.cliPresets, st.cliConfigs);
    const curPreset = (st.cliPresets || []).find(
      (p) => p.id === (st.activePresetId || 'preset-smart-default')
    );
    const matchHint = matchInfo.matched
      ? `（系统已按分组名称为你匹配到用户自定义分组：《${matchInfo.matched.name}》[presetId: ${matchInfo.matched.id}]，配置：${matchInfo.summary} —— 请将其放入 optionB！）`
      : '（用户暂未创建匹配的自定义分组，optionB 可按任务场景给出预设建议）';

    const nextStep =
      this.run.planApproved
        ? `按已选模型策略执行。若发现任务需扩大范围或多员工协作，按审批策略先提交方案。请向项目《${this.run.approvedProjectName}》(projectId: ${targetProj?.id || 'proj-default'}) 派单执行。`
        : `现在请制定精炼的任务方案，调用 POST /api/v1/workflow/propose-plan 提交并附上 A / B / C 三套模型分工选项供用户单字母选择：\n- optionA：你（Muse）结合子任务与榜单智能推荐的 CLI + 模型 + 思考等级方案；\n- optionB：按任务匹配的用户自定义预设推荐 ${matchHint}；\n- optionC：用户当前激活预设（《${curPreset?.name || '当前配置'}》）。`;

    await this.wakeMuse(
      `【用户已确认项目归属】本次任务归属项目：《${this.run.approvedProjectName}》（projectId: ${targetProj?.id || 'proj-default'}）。\n${nextStep}`
    );
    return this.getStatus();
  }

  async reviseProjectFeedback(feedback: string): Promise<WorkflowRunState> {
    this.run.projectApproved = false;
    this.run.phase = 'awaiting_project_approval';
    this.emit();
    await this.wakeMuse(
      `【用户对项目归属提出修改】\n「${feedback}」\n请按用户的要求调整归属项目（放进已有项目或改名新建），再次调用 POST /api/v1/workflow/propose-project 请用户确认。`
    );
    return this.getStatus();
  }

  /** Stage 2: Called by Muse via POST /api/v1/workflow/propose-plan before dispatching tasks */
  async proposePlan(
    input:
      | string
      | {
          plan: string;
          optionA?: string;
          optionB?: string;
          optionC?: string;
          matchedPresetId?: string;
          matchedPresetName?: string;
        },
    shouldNotify = true
  ): Promise<boolean> {
    const rawObj = typeof input === 'string' ? { plan: input } : input;
    const planText = (rawObj.plan || '').trim();

    const st = this.store.getState();
    const presets = st.cliPresets || [];
    const activePreset =
      presets.find((p) => p.id === (st.activePresetId || 'preset-smart-default')) || presets[0];
    const currentSummary = activePreset
      ? formatPresetCliSummary(activePreset, st.cliConfigs)
      : '沿用当前各 CLI 默认模型与职能权重';

    // Match custom preset by task goal (or explicit matchedPresetId / matchedPresetName from Muse)
    const explicitPreset =
      (rawObj.matchedPresetId
        ? presets.find((p) => p.id === rawObj.matchedPresetId)
        : undefined) ||
      (rawObj.matchedPresetName
        ? presets.find(
            (p) => p.name.trim().toLowerCase() === rawObj.matchedPresetName!.trim().toLowerCase()
          )
        : undefined);
    const autoMatch = matchCustomPresetByTask(
      `${this.run.goal} ${planText}`,
      presets,
      st.cliConfigs
    );
    const chosenCustomPreset = explicitPreset || autoMatch.matched || undefined;

    const optionA =
      (rawObj.optionA || '').trim() ||
      'Muse 智能推荐（结合子任务难度与评测榜单动态选择最优 CLI + 模型 + 思考等级）';
    const optionB =
      (rawObj.optionB || '').trim() ||
      (chosenCustomPreset
        ? `匹配自定义分组《${chosenCustomPreset.name}》：${formatPresetCliSummary(chosenCustomPreset, st.cliConfigs)}`
        : '场景预设推荐（暂未保存同名自定义分组，按本任务类型匹配推荐分工）');
    const optionC =
      (rawObj.optionC || '').trim() ||
      `用户当前预设《${activePreset?.name || '默认配置'}》：${currentSummary}`;

    const optionsMeta: PendingPlanOptions = {
      optionA,
      optionB,
      optionC,
      matchedPresetId: chosenCustomPreset?.id,
      matchedPresetName: chosenCustomPreset?.name,
      activePresetName: activePreset?.name || '当前预设'
    };

    this.run.phase = 'awaiting_plan_approval';
    this.run.pendingPlan = planText;
    this.run.pendingPlanOptions = optionsMeta;
    this.run.selectedPlanChoice = undefined;
    this.run.planApproved = false;
    this.run.pauseReason = undefined;
    this.emit();

    if (shouldNotify) {
      // Avoid repeating A/B/C lines if Muse already wrote explicit "A." & "B." & "C." lines inside planText
      const alreadyHasAbc =
        /(?:^|\n)\s*[🅰️A][.、：:\s]/m.test(planText) &&
        /(?:^|\n)\s*[🅱️B][.、：:\s]/m.test(planText) &&
        /(?:^|\n)\s*[🅲C][.、：:\s]/m.test(planText);

      const abcBlock = alreadyHasAbc
        ? ''
        : `\n\n【请选择本次任务的模型与分工方案】\nA. Muse 推荐：${optionA}\nB. 用户预设推荐：${optionB}\nC. 用户当前预设：${optionC}`;

      const msg = `📝 【执行方案与模型分工选择 · 请回复 A / B / C】\n${planText}${abcBlock}\n\n👉 请直接回复字母 A、B 或 C 立即开工（或直接回复修改意见）！`;
      return this.notifyUser(msg);
    }
    return true;
  }

  async approvePlan(
    choice: 'A' | 'B' | 'C' = 'A',
    onStateChanged?: () => void
  ): Promise<WorkflowRunState> {
    this.run.projectApproved = true;
    this.run.planApproved = true;
    this.run.selectedPlanChoice = choice;
    this.run.phase = 'running';
    this.run.pauseReason = undefined;

    const opts = this.run.pendingPlanOptions;
    const st = this.store.getState();

    let instruction = '';
    if (choice === 'A') {
      this.dynamicModelOverrideForRun = true;
      instruction = `【用户已选择 A · Muse 智能推荐方案】\n${opts?.optionA ? `方案详情：${opts.optionA}\n` : ''}请立即按照你推荐的 A 方案（为各子任务动态指定最优 CLI、model 与 reasoningEffort）调用 POST /api/v1/dispatch 派单执行！`;
    } else if (choice === 'B') {
      const matchedPreset = opts?.matchedPresetId
        ? (st.cliPresets || []).find((p) => p.id === opts.matchedPresetId)
        : matchCustomPresetByTask(this.run.goal, st.cliPresets, st.cliConfigs).matched;

      if (matchedPreset) {
        // Apply matched custom preset's CLI configs so dispatch strictly uses them
        this.store.update((s) => {
          for (const [cid, snap] of Object.entries(matchedPreset.cliSnapshots || {})) {
            const prev = s.cliConfigs[cid];
            if (!prev) continue;
            s.cliConfigs[cid] = {
              ...prev,
              enabled: snap.enabled,
              defaultModel: snap.defaultModel || prev.defaultModel,
              reasoningEffort: snap.reasoningEffort || prev.reasoningEffort,
              roleWeights: snap.roleWeights ? { ...snap.roleWeights } : prev.roleWeights,
              roles: snap.roles ? [...snap.roles] : prev.roles
            };
          }
          s.activePresetId = matchedPreset.id;
        });
        onStateChanged?.();
        this.dynamicModelOverrideForRun = matchedPreset.dispatchPolicy !== 'strict_custom';
        const summary = formatPresetCliSummary(matchedPreset, this.store.getState().cliConfigs);
        instruction = `【用户已选择 B · 用户预设推荐（已激活分组：《${matchedPreset.name}》）】\n该分组配置：${summary}\n请严格按照此预设分组的 CLI、模型与职能权重调用 POST /api/v1/dispatch 派单执行！`;
      } else {
        this.dynamicModelOverrideForRun = true;
        instruction = `【用户已选择 B · 预设推荐方案】\n${opts?.optionB ? `方案详情：${opts.optionB}\n` : ''}请立即按 B 方案的预设分工调用 POST /api/v1/dispatch 派单执行！`;
      }
    } else {
      const activePreset = (st.cliPresets || []).find(
        (p) => p.id === (st.activePresetId || 'preset-smart-default')
      );
      this.dynamicModelOverrideForRun = activePreset
        ? activePreset.dispatchPolicy !== 'strict_custom'
        : (st.workflow.modelRoutingMode || 'muse_ask') !== 'user_default';
      const summary = activePreset
        ? formatPresetCliSummary(activePreset, st.cliConfigs)
        : '当前各 CLI 默认模型与权重';
      instruction = `【用户已选择 C · 用户当前预设（《${activePreset?.name || '当前预设'}》）】\n当前配置：${summary}\n请严格按照用户当前预设中各 CLI 的模型与职能权重调用 POST /api/v1/dispatch 派单执行！`;
    }

    this.emit();
    await this.wakeMuse(instruction);
    return this.getStatus();
  }

  markApprovedSilently(stage: 'project' | 'plan', onProjectsChanged?: () => void): WorkflowRunState {
    if (stage === 'project' || !this.run.projectApproved) {
      const prop = this.run.pendingProjectProposal;
      if (prop && prop.action === 'create_new' && prop.projectName.trim()) {
        const created = this.store.addProject({
          name: prop.projectName.trim(),
          description: prop.description || '',
          repoPath: prop.repoPath || '',
          createdBy: 'muse'
        });
        this.run.approvedProjectName = created.name;
        onProjectsChanged?.();
      }
      this.run.projectApproved = true;
      if (stage === 'project') {
        const cfg = this.getConfig();
        this.run.planApproved=!projectPolicy(cfg,this.run.goal,1).needsApproval;
        this.run.phase = this.run.planApproved ? 'running' : 'awaiting_plan_approval';
      }
    }
    if (stage === 'plan') {
      this.run.projectApproved = true;
      this.run.planApproved = true;
      this.run.phase = 'running';
      this.run.pauseReason = undefined;
    }
    this.emit();
    return this.getStatus();
  }

  async revisePlanFeedback(feedback: string): Promise<WorkflowRunState> {
    this.run.planApproved = false;
    this.run.phase = 'awaiting_plan_approval';
    this.emit();
    await this.wakeMuse(
      `【用户对执行方案提出修改意见】\n「${feedback}」\n请按用户要求调整职能分工或审阅设置，并再次调用 POST /api/v1/workflow/propose-plan 请用户确认。若其中包含用户的长期偏好/习惯，请顺手调用 POST /api/v1/workflow/habits 记住。`
    );
    return this.getStatus();
  }

  async markAwaitingUser(summary: string, shouldNotify = true): Promise<boolean> {
    this.run.phase = 'awaiting_user';
    this.run.lastSummary = summary;
    this.run.pauseReason = undefined;
    this.emit();

    if (shouldNotify) {
      const msg = `📋 【Muse 审阅完成 · 请回复 A / B 验收】\n${summary}\n\n（累计 ${this.run.round} 轮 · 约 ${Math.round(this.run.tokensUsed / 1000)}k tokens）\nA. 验收满意，直接结项 ✅\nB. 需要继续调整（请直接发送修改意见或截图）\n\n👉 回复字母 A 立即结项，或直接发送具体修改要求继续迭代！`;
      return this.notifyUser(msg);
    }
    return true;
  }

  approveByUser(): WorkflowRunState {
    this.clearTimers();
    this.run.phase = 'completed';
    this.run.pauseReason = undefined;
    this.emit();
    return this.getStatus();
  }

  async addBudgetAndResume(extraTokens = 100000): Promise<WorkflowRunState> {
    this.clearTimers();
    this.run.tokenBudget = Math.max(this.run.tokensUsed, this.run.tokenBudget) + extraTokens;
    this.run.consecutiveStalls = 0;
    this.run.pauseReason = undefined;
    this.run.phase = 'reviewing';
    this.emit();
    await this.wakeMuse(
      `【MuseDeck 通知】用户已追加 +${Math.round(extraTokens / 1000)}k tokens 预算（新上限 ${Math.round(this.run.tokenBudget / 1000)}k），工作流已解除暂停，请继续推进未完成的任务。`
    );
    return this.getStatus();
  }

  async sendUserFeedback(feedback: string): Promise<WorkflowRunState> {
    if (this.run.phase === 'paused_quota' && /^(继续|重试|续跑|retry|continue)$/i.test(feedback.trim())) {
      return this.retryQuotaNow();
    }
    this.clearTimers();
    this.run.round = 0;
    this.run.consecutiveStalls = 0;
    this.run.pauseReason = undefined;
    this.run.phase = 'running';
    this.emit();
    await this.wakeMuse(
      `【用户验收反馈】${feedback}\n请根据用户反馈继续调度合适的本地 CLI 修改，并在完成后再次汇报验收。`
    );
    return this.getStatus();
  }

  reset(): WorkflowRunState {
    this.clearTimers();
    this.batchResults = [];
    this.pendingQuotaTasks = [];
    this.quotaRetryCount = 0;
    this.run = this.createIdleRun();
    this.emit();
    return this.getStatus();
  }
}
