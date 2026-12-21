import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Play,
  RefreshCw,
  Server,
  Shield,
  Users,
  X
} from 'lucide-react';
import type { PeerHostPublicView } from '../../electron/peerHostManager';
import {
  resolveStepPermissionCeiling,
  WORKFLOW_PERMISSION_CAPS,
  WORKFLOW_PERMISSION_RANK,
  type WorkflowDraft,
  type WorkflowStepBinding,
  type WorkflowStepPermissionCap
} from '../../electron/workflowYaml';
import type { OrgMember } from '../types';
import { WorkflowFlowchartSvg } from './ui/WorkflowFlowchartSvg';

interface WorkflowApprovalCardProps {
  draft: WorkflowDraft;
  orgMembers: OrgMember[];
  onDraftUpdated: (draft: WorkflowDraft) => void;
  onApproveStart: (draft: WorkflowDraft) => Promise<void>;
  onSaveAsTemplate: (draft: WorkflowDraft) => Promise<{ ok: boolean; error?: string }>;
  onReplan?: () => void;
  onCancelDraft: (draftId: string) => Promise<void>;
}

const PERM_LABELS: Record<WorkflowStepPermissionCap, string> = {
  'read-only': '只读 (read-only)',
  ask: '每步询问 (ask)',
  'accept-edits': '允许改文件 (accept-edits)',
  auto: '自动执行 (auto)'
};

export const WorkflowApprovalCard: React.FC<WorkflowApprovalCardProps> = ({
  draft,
  orgMembers,
  onDraftUpdated,
  onApproveStart,
  onSaveAsTemplate,
  onReplan,
  onCancelDraft
}) => {
  const [selectedStepId, setSelectedStepId] = useState<string>(draft.spec.steps[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [savedTip, setSavedTip] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [peers, setPeers] = useState<PeerHostPublicView[]>([]);

  useEffect(() => {
    void window.fmc?.peersList?.().then((list) => {
      if (Array.isArray(list)) setPeers(list);
    }).catch(() => {});
  }, []);

  const selectedStep = useMemo(
    () => draft.spec.steps.find((s) => s.id === selectedStepId) || draft.spec.steps[0],
    [draft.spec.steps, selectedStepId]
  );

  const cliMembers = useMemo(
    () => orgMembers.filter((m) => m.kind === 'cli' && m.availability?.state !== 'unavailable'),
    [orgMembers]
  );

  // Cross-review conflict detection: warn if a review_of step is bound to the same member
  const crossReviewWarnings = useMemo(() => {
    const warnings: string[] = [];
    for (const step of draft.spec.steps) {
      const revRaw = step.options?.review_of;
      if (!revRaw) continue;
      const targets = Array.isArray(revRaw) ? revRaw : [revRaw];
      const selfMember = draft.stepBindings[step.id]?.memberId;
      if (!selfMember) continue;
      for (const targetId of targets) {
        const targetMember = draft.stepBindings[targetId]?.memberId;
        if (targetMember && targetMember === selfMember) {
          warnings.push(`步骤「${step.name}」与被审查步骤「${targetId}」绑定了同一位成员，建议改派另一位 CLI 员工实现交叉审查。`);
        }
      }
    }
    return warnings;
  }, [draft.spec.steps, draft.stepBindings]);

  const updateStepBinding = async (stepId: string, patch: Partial<WorkflowStepBinding>) => {
    setActionErr(null);
    const res = await window.fmc?.workflowMarketUpdateDraft?.(draft.id, {
      stepBindings: {
        [stepId]: {
          ...(draft.stepBindings[stepId] || {}),
          ...patch
        }
      }
    });
    if (res?.ok && res.draft) {
      onDraftUpdated(res.draft);
    } else if (res?.error) {
      setActionErr(res.error);
    }
  };

  const currentBinding = selectedStep ? draft.stepBindings[selectedStep.id] || {} : {};
  const stepPermCeiling = selectedStep
    ? resolveStepPermissionCeiling(selectedStep, draft.requestedPermission)
    : 'auto';

  return (
    <div className="rounded-2xl border border-[var(--accent)]/45 bg-[var(--bg-floating)] p-4 shadow-[var(--elevation-card)]">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-600 dark:text-amber-300">
              待老板审批 · 尚未派单
            </span>
            <span className="rounded-full bg-[var(--tint)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
              {draft.planSource === 'ai_generated'
                ? 'Muse AI 生成'
                : draft.planSource === 'ai_matched'
                  ? '智能匹配模板'
                  : '选定模板'}
            </span>
            <h3 className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
              {draft.spec.name}
            </h3>
            <span className="text-[11px] text-[var(--text-muted)]">
              {draft.spec.steps.length} 位成员步骤 · v{draft.revision}
            </span>
          </div>
          <p className="mt-1 text-[12px] text-[var(--text-secondary)]">目标：{draft.goal}</p>
        </div>
        <button
          type="button"
          onClick={() => void onCancelDraft(draft.id)}
          className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
          title="撤销并关闭审批卡"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Interactive SVG Flowchart */}
      <div className="mt-3">
        <WorkflowFlowchartSvg
          spec={draft.spec}
          stepBindings={draft.stepBindings}
          selectedStepId={selectedStep?.id}
          onSelectStep={setSelectedStepId}
        />
      </div>

      {crossReviewWarnings.length > 0 && (
        <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-[11.5px] text-[var(--warn-ink)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="space-y-0.5">
            {crossReviewWarnings.map((w, i) => (
              <div key={i}>{w}</div>
            ))}
          </div>
        </div>
      )}

      {/* Selected Step Inline Configurator */}
      {selectedStep && (
        <div className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sheet)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
              节点配置：{selectedStep.name}
              <span className="ml-2 font-mono text-[10.5px] font-normal text-[var(--text-muted)]">
                #{selectedStep.id}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-floating)] px-2 py-1 text-[11.5px]">
                <Users className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <select
                  value={currentBinding.memberId || ''}
                  onChange={(e) => {
                    const id = e.target.value;
                    if (id === '__muse__') {
                      void updateStepBinding(selectedStep.id, {
                        memberId: '__muse__',
                        memberName: 'Muse 总管',
                        cliId: 'muse'
                      });
                      return;
                    }
                    const found = cliMembers.find((m) => m.id === id);
                    void updateStepBinding(selectedStep.id, {
                      memberId: found?.id || undefined,
                      memberName: found?.nickname || undefined,
                      cliId: found?.cliId || undefined,
                      model: found?.model || undefined
                    });
                  }}
                  className="bg-transparent text-[11.5px] text-[var(--text-primary)] outline-none"
                >
                  <option value="">自动匹配成员 ({selectedStep.options?.role || '默认'})</option>
                  <option value="__muse__">Muse 总管（云端秘书）</option>
                  {cliMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.nickname}（{m.cliId}）
                    </option>
                  ))}
                </select>
              </label>

              {peers.length > 0 && (
                <label
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-floating)] px-2 py-1 text-[11.5px]"
                  title="指定该步骤在哪台电脑上执行（支持跨机工作流路由）"
                >
                  <Server className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <select
                    value={currentBinding.hostId || 'local'}
                    onChange={(e) => {
                      const hostId = e.target.value;
                      if (hostId === 'local') {
                        void updateStepBinding(selectedStep.id, { hostId: undefined, hostName: undefined });
                        return;
                      }
                      const found = peers.find((p) => p.id === hostId);
                      const firstCli = found?.summary?.clis?.[0];
                      void updateStepBinding(selectedStep.id, {
                        hostId,
                        hostName: found?.name || hostId,
                        cliId: firstCli?.id || currentBinding.cliId || 'codex',
                        model: firstCli?.defaultModel || currentBinding.model
                      });
                    }}
                    className="bg-transparent text-[11.5px] text-[var(--text-primary)] outline-none"
                  >
                    <option value="local">本机执行</option>
                    {peers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.online ? '🟢 ' : '⚪ '}
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {selectedStep.mode !== 'input' && (
                <label
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-floating)] px-2 py-1 text-[11.5px]"
                  title={`权限只降不升：该步骤上限为 ${stepPermCeiling}`}
                >
                  <Shield className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <select
                    value={currentBinding.permission || stepPermCeiling}
                    onChange={(e) =>
                      void updateStepBinding(selectedStep.id, {
                        permission: e.target.value as WorkflowStepPermissionCap
                      })
                    }
                    className="bg-transparent text-[11.5px] text-[var(--text-primary)] outline-none"
                  >
                    {WORKFLOW_PERMISSION_CAPS.map((cap) => {
                      const exceeds =
                        WORKFLOW_PERMISSION_RANK[cap] > WORKFLOW_PERMISSION_RANK[stepPermCeiling];
                      return (
                        <option key={cap} value={cap} disabled={exceeds}>
                          {PERM_LABELS[cap]}
                          {exceeds ? '（超上限）' : ''}
                        </option>
                      );
                    })}
                  </select>
                </label>
              )}
            </div>
          </div>

          <textarea
            rows={2}
            value={currentBinding.promptOverride ?? selectedStep.prompt}
            onChange={(e) =>
              void updateStepBinding(selectedStep.id, { promptOverride: e.target.value })
            }
            placeholder="步骤提示词..."
            className="mt-2 w-full resize-none rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[12px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          />
        </div>
      )}

      {actionErr && (
        <div className="mt-2.5 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-[11.5px] text-[var(--danger-ink)]">
          {actionErr}
        </div>
      )}

      {/* Action bar */}
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setActionErr(null);
              try {
                const res = await onSaveAsTemplate(draft);
                if (res.ok) {
                  setSavedTip('已保存调整后的流程到「我的模板库」');
                  window.setTimeout(() => setSavedTip(null), 2500);
                } else {
                  setActionErr(res.error || '保存模板失败');
                }
              } finally {
                setBusy(false);
              }
            }}
            className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-default)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            <BookmarkPlus className="h-3.5 w-3.5" />
            保存为模板
          </button>
          {onReplan && (
            <button
              type="button"
              disabled={busy}
              onClick={onReplan}
              className="inline-flex items-center gap-1 rounded-xl border border-[var(--border-default)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新规划
            </button>
          )}
          {savedTip && (
            <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--ok-ink)]">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {savedTip}
            </span>
          )}
        </div>

        <button
          type="button"
          data-tone="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onApproveStart(draft);
            } finally {
              setBusy(false);
            }
          }}
          className="inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 text-[12.5px] font-semibold"
        >
          <Play className="h-3.5 w-3.5" />
          {busy ? '启动中...' : '确认启动（建群开跑）'}
        </button>
      </div>
    </div>
  );
};
