import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  GitBranch,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  StopCircle,
  Trash2,
  Wand2
} from 'lucide-react';
import type { WorkflowDraft, WorkflowMarketItem, WorkflowRun } from '../../electron/workflowYaml';
import { WorkflowFlowchartSvg } from '../components/ui/WorkflowFlowchartSvg';
import { MobileBottomSheet } from './MobileBottomSheet';
import type { MobileApiFetchFn } from './types';

interface MobileWorkflowMarketViewProps {
  apiFetch: MobileApiFetchFn;
  showToast: (msg: string) => void;
  onApprovedGroup?: (groupId: string) => void;
  /** When true (mobile Overview mode), only show pending drafts for boss approval & active runs for supervision. */
  monitorOnly?: boolean;
}

export const MobileWorkflowMarketView: React.FC<MobileWorkflowMarketViewProps> = ({
  apiFetch,
  showToast,
  onApprovedGroup,
  monitorOnly = false
}) => {
  const [templates, setTemplates] = useState<WorkflowMarketItem[]>([]);
  const [drafts, setDrafts] = useState<WorkflowDraft[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [loading, setLoading] = useState(false);
  const [goalInput, setGoalInput] = useState('');
  const [planning, setPlanning] = useState(false);
  const [busyId, setBusyId] = useState('');

  const [inspectDraft, setInspectDraft] = useState<WorkflowDraft | null>(null);
  const [inspectRun, setInspectRun] = useState<WorkflowRun | null>(null);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        ok?: boolean;
        templates?: WorkflowMarketItem[];
        drafts?: WorkflowDraft[];
        runs?: WorkflowRun[];
      }>('/api/mobile/workflows/overview');
      if (res.ok) {
        setTemplates(res.templates || []);
        setDrafts(res.drafts || []);
        setRuns(res.runs || []);
        if (inspectRun) {
          const updated = (res.runs || []).find((r) => r.id === inspectRun.id);
          if (updated) setInspectRun(updated);
        }
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [apiFetch, inspectRun]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handlePlan = async (templateId?: string) => {
    const goal = goalInput.trim();
    if (!goal && !templateId) {
      showToast('请输入你的需求目标，或直接点击下方模板');
      return;
    }
    setPlanning(true);
    try {
      const res = await apiFetch<{
        ok?: boolean;
        draft?: WorkflowDraft;
        error?: string;
        matchedReason?: string;
      }>('/api/mobile/workflows/plan', {
        method: 'POST',
        body: JSON.stringify({ goal: goal || undefined, templateId })
      });
      if (res.ok && res.draft) {
        setGoalInput('');
        setInspectDraft(res.draft);
        showToast(res.matchedReason ? `已匹配模板：${res.draft.spec.name}` : '已生成工作流审批草案');
        await loadOverview();
      } else {
        showToast(res.error || '规划工作流失败');
      }
    } finally {
      setPlanning(false);
    }
  };

  const handleApproveDraft = async (draft: WorkflowDraft) => {
    setBusyId(draft.id);
    try {
      const res = await apiFetch<{
        ok?: boolean;
        run?: WorkflowRun;
        projectGroupId?: string;
        error?: string;
      }>('/api/mobile/workflows/drafts/approve', {
        method: 'POST',
        body: JSON.stringify({
          draftId: draft.id,
          projectGroupId: draft.projectGroupId,
          expectedRevision: draft.revision
        })
      });
      if (res.ok) {
        setInspectDraft(null);
        showToast('工作流已批准启动');
        await loadOverview();
        if (res.projectGroupId && onApprovedGroup) {
          onApprovedGroup(res.projectGroupId);
        }
      } else {
        showToast(res.error || '审批启动失败');
      }
    } finally {
      setBusyId('');
    }
  };

  const handleDeleteDraft = async (draftId: string) => {
    setBusyId(draftId);
    try {
      const res = await apiFetch<{ ok?: boolean }>('/api/mobile/workflows/drafts/delete', {
        method: 'POST',
        body: JSON.stringify({ draftId })
      });
      if (res.ok) {
        if (inspectDraft?.id === draftId) setInspectDraft(null);
        showToast('已取消该草案');
        await loadOverview();
      }
    } finally {
      setBusyId('');
    }
  };

  const handleAdvanceStep = async (
    runId: string,
    stepId: string,
    outcome: 'done' | 'failed' | 'send_back' | 'skipped'
  ) => {
    setBusyId(`${runId}:${stepId}`);
    try {
      const res = await apiFetch<{ ok?: boolean; run?: WorkflowRun; error?: string }>(
        '/api/mobile/workflows/runs/advance',
        {
          method: 'POST',
          body: JSON.stringify({ runId, stepId, outcome })
        }
      );
      if (res.ok) {
        if (res.run) setInspectRun(res.run);
        showToast(outcome === 'send_back' ? '已打回上一步返工' : '步骤状态已更新');
        await loadOverview();
      } else {
        showToast(res.error || '操作失败');
      }
    } finally {
      setBusyId('');
    }
  };

  const handleCancelRun = async (runId: string) => {
    setBusyId(runId);
    try {
      const res = await apiFetch<{ ok?: boolean; error?: string }>(
        '/api/mobile/workflows/runs/cancel',
        {
          method: 'POST',
          body: JSON.stringify({ runId })
        }
      );
      if (res.ok) {
        setInspectRun(null);
        showToast('已中止工作流');
        await loadOverview();
      } else {
        showToast(res.error || '中止失败');
      }
    } finally {
      setBusyId('');
    }
  };

  const activeRuns = runs.filter((r) => r.status === 'running' || r.status === 'waiting_review');

  if (monitorOnly && drafts.length === 0 && activeRuns.length === 0) {
    return null;
  }

  return (
    <div className="space-y-3.5">
      {/* AI Quick Workflow Planner (hidden in mobile monitor-only Overview) */}
      {!monitorOnly && (
      <section className="md-mobile-card p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
            <Wand2 className="h-4 w-4 text-[var(--accent)]" />
            <span>一句话规划工作流</span>
          </div>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="rounded-lg p-1 text-[var(--text-muted)] active:bg-[var(--bg-subtle)]"
            title="刷新"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={goalInput}
            onChange={(e) => setGoalInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handlePlan();
            }}
            placeholder="例如：帮我把登录模块重构并做双盲代码审查"
            className="min-w-0 flex-1 rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)]/60 px-3 py-2 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
          />
          <button
            type="button"
            disabled={planning || !goalInput.trim()}
            onClick={() => void handlePlan()}
            className="md-touch-btn inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-[13px] font-semibold text-white disabled:opacity-45"
          >
            {planning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            <span>规划</span>
          </button>
        </div>
      </section>
      )}

      {/* Pending Approval Drafts */}
      {drafts.length > 0 && (
        <section className="space-y-2">
          <div className="px-1 text-[12px] font-semibold text-[var(--text-secondary)]">
            待审批工作流草案（{drafts.length}）
          </div>
          {drafts.map((d) => (
            <div
              key={d.id}
              onClick={() => setInspectDraft(d)}
              className="md-mobile-card cursor-pointer border-[var(--accent)]/35 p-3.5 active:scale-[0.99]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded-md bg-[var(--tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                      待审批
                    </span>
                    <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                      {d.spec.name}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[12px] text-[var(--text-secondary)]">{d.goal}</p>
                </div>
                <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                  {d.spec.steps.length} 步
                </span>
              </div>
              <div className="mt-2.5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDeleteDraft(d.id);
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-[11.5px] text-[var(--text-muted)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setInspectDraft(d);
                  }}
                  className="rounded-lg bg-[var(--accent)] px-3 py-1 text-[11.5px] font-semibold text-white"
                >
                  看流程图 & 批准
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {/* Active Runs */}
      {activeRuns.length > 0 && (
        <section className="space-y-2">
          <div className="px-1 text-[12px] font-semibold text-[var(--text-secondary)]">
            进行中的工作流（{activeRuns.length}）
          </div>
          {activeRuns.map((r) => {
            const doneCount = Object.values(r.stepRuns || {}).filter((s) => s.status === 'done').length;
            const total = r.spec.steps.length || 1;
            const pct = Math.round((doneCount / total) * 100);
            return (
              <div
                key={r.id}
                onClick={() => {
                  setInspectRun(r);
                  setSelectedStepId(r.spec.steps[0]?.id || null);
                }}
                className="md-mobile-card cursor-pointer p-3.5 active:scale-[0.99]"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <GitBranch className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                    <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                      {r.spec.name}
                    </span>
                  </div>
                  <span className="shrink-0 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {doneCount}/{total}
                  </span>
                </div>
                <p className="mt-1 truncate text-[12px] text-[var(--text-muted)]">{r.goal}</p>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all"
                    style={{ width: `${Math.max(8, pct)}%` }}
                  />
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* Template Market (hidden in mobile monitor-only Overview) */}
      {!monitorOnly && (
      <section className="space-y-2">
        <div className="px-1 text-[12px] font-semibold text-[var(--text-secondary)]">
          工作流模板市场 · 成员即步骤（{templates.length}）
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {templates.map((tpl) => (
            <div key={tpl.id} className="md-mobile-card flex flex-col justify-between p-3.5">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                    {tpl.spec.name}
                  </span>
                  <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                    {tpl.spec.steps.length} 节点
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  {tpl.description || tpl.spec.description}
                </p>
              </div>
              <div className="mt-3 flex items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1">
                  {(tpl.tags || []).slice(0, 2).map((tag) => (
                    <span
                      key={tag}
                      className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={planning}
                  onClick={() => void handlePlan(tpl.id)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--tint)] px-3 py-1.5 text-[12px] font-semibold text-[var(--accent)] active:opacity-80"
                >
                  <Play className="h-3 w-3" />
                  <span>使用</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
      )}

      {/* Draft Approval Bottom Sheet */}
      <MobileBottomSheet
        open={Boolean(inspectDraft)}
        title={inspectDraft ? `审批工作流 · ${inspectDraft.spec.name}` : ''}
        subtitle={inspectDraft?.goal}
        onClose={() => setInspectDraft(null)}
        footer={
          inspectDraft ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busyId === inspectDraft.id}
                onClick={() => void handleDeleteDraft(inspectDraft.id)}
                className="md-touch-btn inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--border-default)] px-3.5 py-2 text-[13px] font-medium text-[var(--text-secondary)]"
              >
                <Trash2 className="h-4 w-4" />
                <span>取消</span>
              </button>
              <button
                type="button"
                disabled={busyId === inspectDraft.id}
                onClick={() => void handleApproveDraft(inspectDraft)}
                className="md-touch-btn flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-[13.5px] font-semibold text-white disabled:opacity-50"
              >
                {busyId === inspectDraft.id ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                <span>批准并启动流程</span>
              </button>
            </div>
          ) : undefined
        }
      >
        {inspectDraft && (
          <div className="space-y-3">
            <div className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-desk)] p-2">
              <WorkflowFlowchartSvg spec={inspectDraft.spec} />
            </div>
            <div className="space-y-1.5">
              {inspectDraft.spec.steps.map((s, idx) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-[12px]"
                >
                  <span className="truncate font-medium text-[var(--text-primary)]">
                    {idx + 1}. {s.name || s.id}
                  </span>
                  <span className="shrink-0 rounded-md bg-[var(--bg-floating)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)]">
                    {s.mode || 'auto'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </MobileBottomSheet>

      {/* Active Run Flowchart Bottom Sheet */}
      <MobileBottomSheet
        open={Boolean(inspectRun)}
        title={inspectRun ? `流程进度 · ${inspectRun.spec.name}` : ''}
        subtitle={inspectRun?.goal}
        onClose={() => setInspectRun(null)}
        footer={
          inspectRun && inspectRun.status === 'running' ? (
            <button
              type="button"
              disabled={busyId === inspectRun.id}
              onClick={() => void handleCancelRun(inspectRun.id)}
              className="md-touch-btn flex w-full items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 py-2 text-[13px] font-semibold text-red-600 dark:text-red-400"
            >
              <StopCircle className="h-4 w-4" />
              <span>中止整个工作流</span>
            </button>
          ) : undefined
        }
      >
        {inspectRun && (
          <div className="space-y-3">
            <div className="overflow-x-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-desk)] p-2">
              <WorkflowFlowchartSvg
                spec={inspectRun.spec}
                stepRuns={inspectRun.stepRuns}
                selectedStepId={selectedStepId}
                onSelectStep={setSelectedStepId}
              />
            </div>

            {(() => {
              const step =
                inspectRun.spec.steps.find((s) => s.id === selectedStepId) || inspectRun.spec.steps[0];
              if (!step) return null;
              const sr = inspectRun.stepRuns[step.id];
              return (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3 text-[12.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">{step.name || step.id}</span>
                    <span className="rounded-full bg-[var(--bg-floating)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                      {sr?.status || 'pending'}
                    </span>
                  </div>
                  {sr?.outputSummary && (
                    <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                      {sr.outputSummary}
                    </p>
                  )}
                  {(inspectRun.status === 'running' || inspectRun.status === 'waiting_review') &&
                    (sr?.status === 'running' || sr?.status === 'waiting_review') && (
                    <div className="mt-3 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={Boolean(busyId)}
                        onClick={() => void handleAdvanceStep(inspectRun.id, step.id, 'done')}
                        className="flex-1 rounded-xl bg-emerald-600 py-1.5 text-[12px] font-semibold text-white"
                      >
                        标记完成
                      </button>
                      {(step.mode === 'review' || Boolean(step.branches?.length)) && (
                        <button
                          type="button"
                          disabled={Boolean(busyId)}
                          onClick={() => void handleAdvanceStep(inspectRun.id, step.id, 'send_back')}
                          className="inline-flex items-center gap-1 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[12px] font-semibold text-amber-700 dark:text-amber-300"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>打回</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </MobileBottomSheet>
    </div>
  );
};
