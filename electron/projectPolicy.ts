import type {
  WorkflowConfig,
  OrgProposedMember,
  FmcState,
  PlanApprovalMode,
  ModelRoutingMode,
  WorkflowReviewMode,
} from './store';

export type ProjectImportance = 'normal' | 'high' | 'critical';

export interface ProjectPolicyOverride {
  importance?: ProjectImportance;
  planApprovalMode?: PlanApprovalMode;
  modelRoutingMode?: ModelRoutingMode;
  reviewMode?: WorkflowReviewMode;
  projectSecretary?: WorkflowConfig['projectSecretary'];
  maxAutoRounds?: number;
  tokenBudget?: number;
}

const VALID_IMPORTANCE = new Set<ProjectImportance>(['normal', 'high', 'critical']);
const VALID_APPROVAL = new Set<PlanApprovalMode>(['always', 'adaptive', 'never']);
const VALID_ROUTING = new Set<ModelRoutingMode>(['muse_ask', 'muse_auto', 'user_default']);
const VALID_REVIEW = new Set<WorkflowReviewMode>(['muse_review', 'direct_user', 'auto_sprint']);
const VALID_SECRETARY = new Set<NonNullable<WorkflowConfig['projectSecretary']>>(['off', 'status', 'materials']);

export function cleanProjectPolicyOverride(
  input?: Partial<ProjectPolicyOverride> | null
): ProjectPolicyOverride | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const out: ProjectPolicyOverride = {};
  if (input.importance && VALID_IMPORTANCE.has(input.importance)) out.importance = input.importance;
  if (input.planApprovalMode && VALID_APPROVAL.has(input.planApprovalMode))
    out.planApprovalMode = input.planApprovalMode;
  if (input.modelRoutingMode && VALID_ROUTING.has(input.modelRoutingMode))
    out.modelRoutingMode = input.modelRoutingMode;
  if (input.reviewMode && VALID_REVIEW.has(input.reviewMode)) out.reviewMode = input.reviewMode;
  if (input.projectSecretary && VALID_SECRETARY.has(input.projectSecretary))
    out.projectSecretary = input.projectSecretary;
  if (typeof input.maxAutoRounds === 'number' && Number.isFinite(input.maxAutoRounds)) {
    const n = Math.round(input.maxAutoRounds);
    if (n >= 1 && n <= 100) out.maxAutoRounds = n;
  }
  if (typeof input.tokenBudget === 'number' && Number.isFinite(input.tokenBudget)) {
    const n = Math.round(input.tokenBudget);
    if (n >= 0 && n <= 100_000_000) out.tokenBudget = n;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function hasProjectPolicyOverride(override?: ProjectPolicyOverride): boolean {
  return Boolean(cleanProjectPolicyOverride(override));
}

export function resolveEffectiveWorkflow(
  globalWorkflow: WorkflowConfig | undefined,
  override?: ProjectPolicyOverride
): WorkflowConfig {
  const base: WorkflowConfig = {
    reviewMode: 'muse_review',
    planApprovalMode: 'adaptive',
    modelRoutingMode: 'muse_ask',
    maxAutoRounds: 3,
    tokenBudget: 150000,
    stallLimit: 2,
    autoWakeMuse: true,
    ...(globalWorkflow || {}),
  };
  const clean = cleanProjectPolicyOverride(override);
  if (!clean) return base;
  return {
    ...base,
    ...(clean.planApprovalMode !== undefined ? { planApprovalMode: clean.planApprovalMode } : {}),
    ...(clean.modelRoutingMode !== undefined ? { modelRoutingMode: clean.modelRoutingMode } : {}),
    ...(clean.reviewMode !== undefined ? { reviewMode: clean.reviewMode } : {}),
    ...(clean.projectSecretary !== undefined ? { projectSecretary: clean.projectSecretary } : {}),
    ...(clean.maxAutoRounds !== undefined ? { maxAutoRounds: clean.maxAutoRounds } : {}),
    ...(clean.tokenBudget !== undefined ? { tokenBudget: clean.tokenBudget } : {}),
  };
}

export interface ProjectPolicyOptions {
  custom?: boolean;
  habitMatched?: boolean;
  overridden?: boolean;
  importance?: ProjectImportance;
}

export function projectPolicy(
  w: WorkflowConfig,
  goal: string,
  count: number,
  customOrOpts: boolean | ProjectPolicyOptions = false
) {
  const opts: ProjectPolicyOptions =
    typeof customOrOpts === 'boolean' ? { custom: customOrOpts } : customOrOpts || {};
  const custom = Boolean(opts.custom);
  const habitMatched = Boolean(opts.habitMatched);
  const overridden = Boolean(opts.overridden);
  const importance = opts.importance;
  const approval = w.planApprovalMode || 'adaptive';
  const routing = w.modelRoutingMode || 'muse_ask';
  const review = w.reviewMode || 'muse_review';
  const secretary = w.projectSecretary || 'off';
  const maxAutoRounds = Math.max(1, w.maxAutoRounds ?? 3);
  const tokenBudget = Math.max(0, w.tokenBudget ?? 150000);
  const explicit =
    /先问我|先确认|先不要|别动|不要操作|不用执行|不要开工|先别|暂停|仅讨论|只讨论|我自己选|先给.*方案|别执行|不要执行|暂不执行|只.*方案|自定义/.test(
      goal
    );
  const highRisk =
    /多人|协同|并行|多模型|跨部门|修改|写入|转账|采购|支付|清理|覆盖|重置|移除|安装|卸载|提交|架构|重构|部署|迁移|删除|发布|付费|长期|每天|每日|定时|批量|生产环境/.test(
      goal
    );
  const routineVerb =
    /总结|整理|说明|解释|阅读|分析|检查|翻译|润色|审阅|校对|查询|列出|调研|研究|梳理|汇总|对比/.test(goal);
  const learnedRoutine = habitMatched && !highRisk && count <= 3 && goal.length <= 240;
  const complex =
    highRisk ||
    goal.length > 180 ||
    (!learnedRoutine && (!routineVerb || count !== 1));
  const needsApproval =
    custom ||
    explicit ||
    routing === 'muse_ask' ||
    approval === 'always' ||
    (approval === 'adaptive' && complex);
  const compactCard = !custom && !explicit && approval !== 'always' && routing !== 'muse_ask';
  const plan =
    custom || explicit
      ? '按要求先确认'
      : approval === 'always'
        ? '派单前审批'
        : approval === 'never'
          ? '无需方案审批'
          : complex
            ? '复杂任务先确认'
            : learnedRoutine
              ? '命中习惯可直派'
              : '简单任务可直派';
  const model =
    routing === 'user_default'
      ? '沿用 CLI 默认模型'
      : routing === 'muse_auto'
        ? '自动匹配模型'
        : '请你选择模型分工';
  const handoff =
    review === 'direct_user'
      ? '直接交你验收'
      : review === 'auto_sprint'
        ? `自动闭环冲刺（最多 ${maxAutoRounds} 轮）`
        : '员工核验，Muse 核对交付清单';
  const scopePrefix = overridden
    ? importance === 'critical'
      ? '本项目严控策略'
      : importance === 'high'
        ? '重点项目独立策略'
        : '本项目独立策略'
    : '全局默认策略';
  return {
    approval,
    routing,
    review,
    secretary,
    maxAutoRounds,
    tokenBudget,
    overridden,
    importance,
    habitMatched,
    compactCard,
    needsApproval,
    description: `${scopePrefix} · ${[plan, model, handoff].join(' · ')}`,
  };
}
export type ProjectPolicy = ReturnType<typeof projectPolicy>;

export function defaultTeam(state: FmcState, rows: OrgProposedMember[]) {
  return rows.map((row) => {
    const cfg = state.cliConfigs[row.cliId];
    if (!cfg?.defaultModel) return row;
    const model = cfg.defaultModel,
      reasoningEffort = cfg.reasoningEffort || 'default';
    // A proposal must never rewrite an existing specialist's configuration just to use a different model.
    const separate = row.existingMemberId && (row.model !== model || row.reasoningEffort !== reasoningEffort);
    return {
      ...row,
      model,
      reasoningEffort,
      reason: '沿用 CLI 默认配置',
      ...(separate ? { existingMemberId: undefined, departmentId: undefined, isDepartmentLead: false } : {}),
    };
  });
}
export function reviewInstruction(w: WorkflowConfig) {
  const scope = '技术结论由 CLI 负责。请列出实际交付、核验依据、未完成项与待决策事项，勿宣称已经老板验收。';
  if (w.reviewMode === 'direct_user') return scope + '本次结果直接交给老板，不自行启动返工。';
  if (w.reviewMode === 'auto_sprint')
    return (
      scope +
      '在用户已授权的任务范围内自查并修正，最多 ' +
      Math.max(1, w.maxAutoRounds) +
      ' 轮，若没有进展则停下汇报。不得擅自扩大任务。'
    );
  return scope + '先核查自己的交付与原目标是否一致，注明依然需要主管复核的部分，交 Muse 核对材料。';
}
