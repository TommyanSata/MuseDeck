import type { PermissionLevel } from './store';

/**
 * Kettu-inspired 4-tier unified permission ladder across all CLI harnesses:
 *   Rank 1: ask          <-> MuseDeck 'ask_review' (只读询问)
 *   Rank 2: accept_edits <-> MuseDeck 'default'    (允许改文件)
 *   Rank 3: auto         <-> MuseDeck 'auto'       (自动执行)
 *   Rank 4: full_access  <-> MuseDeck 'turbo'      (全权放行)
 */

export type UnifiedPermissionMode = 'ask' | 'accept_edits' | 'auto' | 'full_access';
export type UnifiedPermissionRank = 1 | 2 | 3 | 4;

export interface PermissionTierMeta {
  level: PermissionLevel;
  mode: UnifiedPermissionMode;
  rank: UnifiedPermissionRank;
  label: string;
  shortLabel: string;
  description: string;
}

export const PERMISSION_TIERS: PermissionTierMeta[] = [
  {
    level: 'ask_review',
    mode: 'ask',
    rank: 1,
    label: 'L1 · 只读询问（Ask）',
    shortLabel: '只读询问',
    description: '修改文件、运行命令或联网前均需老板确认，适合高敏感项目'
  },
  {
    level: 'default',
    mode: 'accept_edits',
    rank: 2,
    label: 'L2 · 允许改文件（Accept Edits）',
    shortLabel: '允许改文件',
    description: '允许在工作区内读写文件，执行高风险命令或外部调用前询问'
  },
  {
    level: 'auto',
    mode: 'auto',
    rank: 3,
    label: 'L3 · 自动执行（Auto）',
    shortLabel: '自动执行',
    description: '常规开发、测试、构建自动放行，仅高危删除或关键节点请求确认'
  },
  {
    level: 'turbo',
    mode: 'full_access',
    rank: 4,
    label: 'L4 · 全权放行（Full Access）',
    shortLabel: '全权放行',
    description: '除不可逆高危操作外全自动推进，自动工作流步骤仍受“只降不升”安全上限约束'
  }
];

export function levelToRank(level?: PermissionLevel | null): UnifiedPermissionRank {
  switch (level) {
    case 'ask_review':
      return 1;
    case 'default':
      return 2;
    case 'auto':
      return 3;
    case 'turbo':
      return 4;
    default:
      return 2;
  }
}

export function rankToLevel(rank: UnifiedPermissionRank): PermissionLevel {
  switch (rank) {
    case 1:
      return 'ask_review';
    case 2:
      return 'default';
    case 3:
      return 'auto';
    case 4:
      return 'turbo';
  }
}

export function getPermissionTierMeta(level?: PermissionLevel | null): PermissionTierMeta {
  const rank = levelToRank(level);
  return PERMISSION_TIERS[rank - 1];
}

/**
 * StepPermissionCap ("only lower, never escalate"):
 * Autonomous workflow steps can never escalate above the global/project base level,
 * and unattended workflow steps are capped at L3 ('auto') unless explicitly overridden.
 */
export function capWorkflowStepPermission(
  baseLevel: PermissionLevel,
  opts?: { stepCap?: PermissionLevel; unattendedStep?: boolean }
): PermissionLevel {
  let effectiveRank = levelToRank(baseLevel);
  if (opts?.stepCap) {
    effectiveRank = Math.min(effectiveRank, levelToRank(opts.stepCap)) as UnifiedPermissionRank;
  }
  if (opts?.unattendedStep !== false) {
    effectiveRank = Math.min(effectiveRank, 3) as UnifiedPermissionRank;
  }
  return rankToLevel(effectiveRank);
}

/**
 * Translate the unified 4-tier permission ladder into harness-specific CLI flags.
 */
export function mapPermissionToCliFlags(cliId: string, level: PermissionLevel): string[] {
  const id = (cliId || '').trim().toLowerCase();
  const rank = levelToRank(level);
  if (id === 'claude') {
    if (rank === 1) return ['--permission-mode', 'plan'];
    if (rank === 2) return ['--permission-mode', 'acceptEdits'];
    if (rank === 3) return ['--permission-mode', 'dontAsk'];
    return ['--dangerously-skip-permissions'];
  }
  if (id === 'codex') {
    if (rank === 1) return ['--ask-for-approval', 'untrusted', '--sandbox', 'read-only'];
    if (rank === 2) return ['--ask-for-approval', 'on-request', '--sandbox', 'workspace-write'];
    if (rank === 3) return ['--ask-for-approval', 'never', '--sandbox', 'workspace-write'];
    return ['--ask-for-approval', 'never', '--sandbox', 'danger-full-access'];
  }
  if (id === 'gemini') {
    if (rank <= 2) return [];
    return ['--yolo'];
  }
  return [];
}
