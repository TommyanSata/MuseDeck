import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  MessageSquare,
  Play,
  Send,
  Sparkles,
  StopCircle,
  Workflow
} from 'lucide-react';
import type { WorkflowRun } from '../../electron/workflowYaml';
import { WorkflowFlowchartSvg } from './ui/WorkflowFlowchartSvg';

interface GroupWorkflowViewProps {
  groupId: string;
  onDispatchToChat: (text: string) => Promise<void>;
  onSwitchToChat: () => void;
  onOpenNewWorkflow?: () => void;
}

export const GroupWorkflowView: React.FC<GroupWorkflowViewProps> = ({
  groupId,
  onDispatchToChat,
  onSwitchToChat,
  onOpenNewWorkflow
}) => {
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [selectedStepId, setSelectedStepId] = useState<string>('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadRuns = async () => {
    const list = await window.fmc?.workflowMarketListRuns?.(groupId);
    if (Array.isArray(list)) {
      setRuns(list);
      setSelectedRunId((prev) => {
        if (prev && list.some((r) => r.id === prev)) return prev;
        const first = list[0];
        if (first) {
          setSelectedStepId(first.activeStepIds[0] || first.spec.steps[0]?.id || '');
          return first.id;
        }
        return '';
      });
    }
  };

  useEffect(() => {
    void loadRuns();
    const off = window.fmc?.onEvent?.('workflowRuns:changed', () => {
      void loadRuns();
    });
    return () => {
      off?.();
    };
  }, [groupId]);

  const activeRun = useMemo(
    () => runs.find((r) => r.id === selectedRunId) || runs[0] || null,
    [runs, selectedRunId]
  );

  const selectedStepDef = useMemo(() => {
    if (!activeRun) return null;
    return (
      activeRun.spec.steps.find((s) => s.id === selectedStepId) ||
      activeRun.spec.steps.find((s) => activeRun.activeStepIds.includes(s.id)) ||
      activeRun.spec.steps[0] ||
      null
    );
  }, [activeRun, selectedStepId]);

  const selectedStepRun = selectedStepDef && activeRun ? activeRun.stepRuns[selectedStepDef.id] : undefined;
  const isStepActive = Boolean(
    activeRun && selectedStepDef && activeRun.activeStepIds.includes(selectedStepDef.id)
  );

  const handleDispatchStep = async () => {
    if (!activeRun || !selectedStepDef) return;
    setBusy(true);
    setError(null);
    try {
      const res = await window.fmc?.workflowMarketDispatchRunStep?.(
        activeRun.id,
        selectedStepDef.id,
        note.trim() || undefined
      );
      if (!res?.ok) {
        setError(res?.error || '派发步骤失败');
        return;
      }
      setNote('');
      await loadRuns();
      onSwitchToChat();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAdvance = async (branchLabel?: string) => {
    if (!activeRun || !selectedStepDef) return;
    setBusy(true);
    setError(null);
    try {
      const res = await window.fmc?.workflowMarketAdvanceRunStep?.(activeRun.id, selectedStepDef.id, {
        outputSummary: note.trim() || undefined,
        reviewNote: note.trim() || undefined,
        branchLabel
      });
      if (!res?.ok) {
        setError(res?.error || '推进步骤失败');
        return;
      }
      setNote('');
      if (res.run) {
        setSelectedStepId(res.run.activeStepIds[0] || selectedStepDef.id);
      }
      await loadRuns();
    } finally {
      setBusy(false);
    }
  };

  if (!activeRun) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--tint)] text-[var(--accent)]">
          <Workflow className="h-6 w-6" />
        </div>
        <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">当前项目群还没有运行中的流程图</h3>
        <p className="mt-1 max-w-md text-[12.5px] text-[var(--text-muted)]">
          每个群成员天然就是工作流上的一个步骤。你可以在「新建会话 → 工作流」里让 Muse 规划流程图并审批启动，启动后会在这里实时呈现全流程进度。
        </p>
        <div className="mt-4 flex items-center gap-2">
          {onOpenNewWorkflow && (
            <button
              type="button"
              data-tone="primary"
              onClick={onOpenNewWorkflow}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-[12.5px] font-medium"
            >
              <Play className="h-3.5 w-3.5" />
              新建成员工作流
            </button>
          )}
          <button
            type="button"
            onClick={onSwitchToChat}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-default)] px-3.5 py-2 text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            返回群聊
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-5 space-y-4">
      {/* Run header & run switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
              {activeRun.name}
            </h3>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                activeRun.status === 'done'
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                  : activeRun.status === 'waiting_review'
                    ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                    : activeRun.status === 'cancelled' || activeRun.status === 'dropped'
                      ? 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                      : 'bg-[var(--tint)] text-[var(--accent)]'
              }`}
            >
              {activeRun.status === 'done'
                ? '已完成'
                : activeRun.status === 'waiting_review'
                  ? '等待老板验收'
                  : activeRun.status === 'cancelled'
                    ? '已取消'
                    : activeRun.status === 'dropped'
                      ? '已终止'
                      : '执行中'}
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">第 {activeRun.totalRounds} 轮</span>
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">目标：{activeRun.goal}</p>
        </div>

        <div className="flex items-center gap-2">
          {runs.length > 1 && (
            <select
              value={activeRun.id}
              onChange={(e) => setSelectedRunId(e.target.value)}
              className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-floating)] px-2.5 py-1 text-[12px] text-[var(--text-primary)]"
            >
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.status})
                </option>
              ))}
            </select>
          )}
          {(activeRun.status === 'running' || activeRun.status === 'waiting_review') && (
            <button
              type="button"
              onClick={async () => {
                await window.fmc?.workflowMarketCancelRun?.(activeRun.id);
                await loadRuns();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--danger-border)] px-2.5 py-1 text-[11.5px] text-[var(--danger-ink)] hover:bg-[var(--danger-bg)]"
            >
              <StopCircle className="h-3.5 w-3.5" />
              中止流程
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-[12px] text-[var(--danger-ink)]">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Live SVG Flowchart */}
      <WorkflowFlowchartSvg
        spec={activeRun.spec}
        stepBindings={activeRun.stepBindings}
        stepRuns={activeRun.stepRuns}
        selectedStepId={selectedStepDef?.id}
        onSelectStep={setSelectedStepId}
      />

      {/* Selected Step Detail & Controls */}
      {selectedStepDef && (
        <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-floating)] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                {selectedStepDef.name}
                <span className="ml-2 font-mono text-[11px] font-normal text-[var(--text-muted)]">
                  #{selectedStepDef.id}
                </span>
              </div>
              <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                负责成员：{activeRun.stepBindings[selectedStepDef.id]?.memberName || selectedStepDef.options?.role || 'Muse 总管'} · 权限上限：{activeRun.stepBindings[selectedStepDef.id]?.permission || selectedStepDef.options?.permission || 'auto'}
              </div>
            </div>
            {selectedStepRun?.round ? (
              <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                执行轮次 #{selectedStepRun.round}
              </span>
            ) : null}
          </div>

          <div
            data-selectable
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sheet)] p-3 text-[12.5px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap"
          >
            {activeRun.stepBindings[selectedStepDef.id]?.promptOverride || selectedStepDef.prompt}
          </div>

          {selectedStepRun?.outputSummary && (
            <div className="rounded-xl border border-[var(--ok-border)] bg-[var(--ok-bg)] p-3 text-[12px] text-[var(--ok-ink)]">
              <div className="mb-1 flex items-center gap-1 font-semibold">
                <CheckCircle2 className="h-3.5 w-3.5" />
                步骤交付摘要
              </div>
              <div data-selectable>{selectedStepRun.outputSummary}</div>
            </div>
          )}

          {selectedStepRun?.musePreReview && (
            <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--tint)]/55 p-3 text-[12px] text-[var(--text-primary)]">
              <div className="mb-1 flex items-center gap-1 font-semibold text-[var(--accent)]">
                <Sparkles className="h-3.5 w-3.5" />
                Muse 云端秘书初审建议
              </div>
              <div data-selectable>{selectedStepRun.musePreReview}</div>
            </div>
          )}

          {selectedStepRun?.pathViolations && selectedStepRun.pathViolations.length > 0 && (
            <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-[12px] text-[var(--danger-ink)]">
              <div className="mb-1 font-semibold">路径白名单越界拦截</div>
              <div>{selectedStepRun.pathViolations.join('、')}</div>
            </div>
          )}

          {isStepActive && (
            <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={
                  selectedStepDef.mode === 'review'
                    ? '填写验收结论或打回修改意见（可选）...'
                    : '填写交付摘要或给该成员的补充说明（可选）...'
                }
                className="w-full resize-none rounded-xl border border-[var(--border-default)] bg-[var(--bg-sheet)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || (selectedStepRun?.dispatchedRound === selectedStepRun?.round && selectedStepRun?.status !== 'failed')}
                    onClick={() => void handleDispatchStep()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-default)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {selectedStepRun?.dispatchedRound === selectedStepRun?.round && selectedStepRun?.status !== 'failed'
                      ? '本轮已派发'
                      : '结构化派发给成员执行'}
                  </button>
                  {selectedStepDef.mode === 'review' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await window.fmc?.workflowMarketRequestMusePreReview?.(
                            activeRun.id,
                            selectedStepDef.id
                          );
                          await loadRuns();
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-xl border border-[var(--accent)]/40 bg-[var(--tint)]/50 px-3 py-1.5 text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--tint)]"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      让 Muse 先初审
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedStepDef.branches && selectedStepDef.branches.length > 0 ? (
                    selectedStepDef.branches.map((branch, bi) => (
                      <button
                        key={branch.label}
                        type="button"
                        disabled={busy}
                        data-tone={bi === 0 ? 'primary' : undefined}
                        onClick={() => void handleAdvance(branch.label)}
                        className={
                          bi === 0
                            ? 'rounded-xl px-3.5 py-1.5 text-[12px] font-medium'
                            : 'rounded-xl border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--warn-ink)]'
                        }
                      >
                        {branch.label}
                      </button>
                    ))
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      data-tone="primary"
                      onClick={() => void handleAdvance()}
                      className="rounded-xl px-4 py-1.5 text-[12px] font-medium"
                    >
                      {selectedStepDef.mode === 'review' ? '批准通过并进入下一步' : '标记完成并推进下一步'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
