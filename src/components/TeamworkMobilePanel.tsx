import React, { useState } from 'react';
import { BarChart3, CheckCircle2, Loader2, Play, RotateCcw, Sparkles, Square, Trash2, Workflow } from 'lucide-react';
import type { TeamworkRunRecord, TeamworkTemplateId, TeamworkWorkflowRecord } from '../types';

interface TeamworkMobilePanelProps {
  groupId: string;
  workflows: TeamworkWorkflowRecord[];
  runs?: TeamworkRunRecord[];
  onDraft: (prompt: string, templateId?: TeamworkTemplateId) => Promise<void>;
  onRun: (workflowId: string, goal?: string, continueFromRunId?: string) => Promise<void>;
  onStop: (runId: string) => Promise<void>;
  onResume?: (runId: string) => Promise<void>;
  onPublishMetricsSpace?: (workflowId: string) => Promise<void>;
  onDelete: (workflowId: string) => Promise<void>;
}

export const TeamworkMobilePanel: React.FC<TeamworkMobilePanelProps> = ({
  workflows,
  onDraft,
  onRun,
  onStop,
  onResume,
  onPublishMetricsSpace,
  onDelete
}) => {
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [expandedWfId, setExpandedWfId] = useState('');

  const handleDraft = async (tpl?: TeamworkTemplateId) => {
    setBusy(true);
    try {
      await onDraft(prompt.trim() || '先并行调研再实现，最后评审打回最多 2 轮', tpl);
      setPrompt('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl border border-[#e4e6ed] bg-white p-3" data-testid="teamwork-mobile-panel">
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[13px] font-bold text-[#0f172a]">
          <Workflow className="h-4 w-4 text-indigo-600" />
          团队编排工作流 ({workflows.length})
        </div>
        <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-700">
          DAG · 后台自动跑
        </span>
      </div>

      {/* One-sentence Muse draft */}
      <div className="mb-2.5 flex items-center gap-1.5">
        <input
          type="text"
          value={prompt}
          disabled={busy}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="一句话让 Muse 起草编排工作流..."
          className="min-w-0 flex-1 rounded-xl border border-[#dce0e8] bg-[#f8fafc] px-2.5 py-1.5 text-[12px] text-[#0f172a] focus:border-indigo-500 focus:bg-white focus:outline-none"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleDraft()}
          className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-indigo-600 px-3 py-1.5 text-[11.5px] font-semibold text-white active:bg-indigo-700 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          Muse 起草
        </button>
      </div>

      {/* Quick blueprint templates */}
      <div className="mb-2 flex flex-wrap gap-1">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleDraft('autoresearch_sota_loop')}
          className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-2 py-0.5 text-[10px] font-medium text-indigo-700"
        >
          科研 AutoResearch
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleDraft('engineering_wiki_dual_review')}
          className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-medium text-slate-700"
        >
          工程 Wiki 双审
        </button>
      </div>

      {workflows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#dce0e8] p-3 text-center text-[11.5px] text-[#64748b]">
          输入一句话点击「Muse 起草」，即可生成并行广播/汇聚/评审回环工作流。
        </div>
      ) : (
        <div className="space-y-2">
          {workflows.map((wf) => {
            const run = wf.latestRun;
            const isRunning = run?.status === 'running';
            const isExpanded = expandedWfId === wf.id;
            const completedCount = wf.nodes.filter((n) => run?.nodeStates?.[n.id]?.status === 'completed').length;

            return (
              <div key={wf.id} className="rounded-xl border border-[#e5e7ee] bg-[#fafbfc] p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setExpandedWfId(isExpanded ? '' : wf.id)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="truncate text-[12.5px] font-semibold text-[#0f172a]">{wf.name}</div>
                    <div className="mt-0.5 text-[11px] text-[#64748b]">
                      {wf.nodes.length} 节点 · {wf.edges.length} 连线
                      {run ? ` · 已完成 ${completedCount}/${wf.nodes.length}` : ''}
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-1">
                    {isRunning && run ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await onStop(run.id);
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                      >
                        <Square className="h-2.5 w-2.5 fill-current" />
                        停止
                      </button>
                    ) : (
                      <>
                        {onResume && run && (run.status === 'stopped' || run.status === 'failed') && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                await onResume(run.id);
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2 py-1 text-[10.5px] font-semibold text-white"
                          >
                            <RotateCcw className="h-2.5 w-2.5" />
                            断点续跑
                          </button>
                        )}
                        {wf.continuousMode && run?.status === 'completed' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                await onRun(wf.id, wf.draftGoal || wf.kickoffTemplate, run.id);
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-[10.5px] font-semibold text-white"
                          >
                            <Play className="h-2.5 w-2.5" />
                            续跑
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await onRun(wf.id, wf.draftGoal || wf.kickoffTemplate);
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#0f172a] px-2.5 py-1 text-[11px] font-semibold text-white"
                        >
                          <Play className="h-3 w-3" />
                          运行
                        </button>
                        {onPublishMetricsSpace && wf.nodes.some((n) => Boolean(n.metricKey)) && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              setBusy(true);
                              try {
                                await onPublishMetricsSpace(wf.id);
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className="rounded-lg bg-indigo-50 p-1 text-indigo-700"
                            title="发布指标趋势看板空间"
                          >
                            <BarChart3 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await onDelete(wf.id);
                        } finally {
                          setBusy(false);
                        }
                      }}
                      className="rounded-lg p-1 text-[#94a3b8] hover:text-rose-600"
                      title="删除工作流"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Node status pills */}
                <div className="mt-2 flex flex-wrap gap-1">
                  {wf.nodes.map((n) => {
                    const st = run?.nodeStates?.[n.id]?.status || 'idle';
                    return (
                      <span
                        key={n.id}
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          st === 'running'
                            ? 'bg-indigo-100 text-indigo-700'
                            : st === 'blocked'
                              ? 'bg-amber-100 text-amber-800'
                              : st === 'completed'
                                ? 'bg-emerald-100 text-emerald-700'
                                : st === 'failed'
                                  ? 'bg-rose-100 text-rose-700'
                                  : 'bg-white text-[#64748b] border border-[#e5e7ee]'
                        }`}
                      >
                        {st === 'running' && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
                        {st === 'completed' && <CheckCircle2 className="h-2.5 w-2.5" />}
                        {n.memberName}
                      </span>
                    );
                  })}
                </div>

                {isExpanded && run?.summary && (
                  <div className="mt-2 rounded-lg border border-[#e5e7ee] bg-white p-2 text-[11px] whitespace-pre-wrap text-[#475569]">
                    {run.summary}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
