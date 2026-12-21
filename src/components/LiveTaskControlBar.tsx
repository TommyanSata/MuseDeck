import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Compass,
  HelpCircle,
  Loader2,
  Send,
  ShieldAlert,
  Square,
  Terminal,
  Wrench,
  X
} from 'lucide-react';
import type {
  ActiveStreamingTaskItem,
  InteractionResolutionInput,
  PendingInteractionItem,
  SteerTurnResponse,
  TaskStreamEventRecord
} from '../types';

function protocolBadgeLabel(protocol?: string): { label: string; streaming: boolean } {
  if (protocol === 'codex-app-server') return { label: 'Codex 流式', streaming: true };
  if (protocol === 'claude-stream-json') return { label: 'Claude 流式', streaming: true };
  if (protocol === 'acp') return { label: 'ACP 流式', streaming: true };
  return { label: '标准进程', streaming: false };
}

interface PendingInteractionCardsProps {
  interactions: PendingInteractionItem[];
  onRespond: (
    interactionId: string,
    resolution: InteractionResolutionInput
  ) => Promise<{ ok?: boolean; error?: string } | void>;
  compact?: boolean;
}

export const PendingInteractionCards: React.FC<PendingInteractionCardsProps> = ({
  interactions,
  onRespond,
  compact = false
}) => {
  const [busyId, setBusyId] = useState('');
  const [answersByCard, setAnswersByCard] = useState<Record<string, Record<string, string>>>({});
  const [errorByCard, setErrorByCard] = useState<Record<string, string>>({});

  if (!interactions || interactions.length === 0) return null;

  const setQuestionAnswer = (cardId: string, qId: string, value: string, multiSelect?: boolean) => {
    setAnswersByCard((prev) => {
      const card = { ...(prev[cardId] || {}) };
      if (multiSelect) {
        const current = (card[qId] || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const idx = current.indexOf(value);
        if (idx >= 0) current.splice(idx, 1);
        else current.push(value);
        card[qId] = current.join(', ');
      } else {
        card[qId] = value;
      }
      return { ...prev, [cardId]: card };
    });
  };

  const submit = async (card: PendingInteractionItem, resolution: InteractionResolutionInput) => {
    setBusyId(card.id);
    setErrorByCard((prev) => ({ ...prev, [card.id]: '' }));
    try {
      const res = await onRespond(card.id, resolution);
      if (res && res.ok === false && res.error) {
        setErrorByCard((prev) => ({ ...prev, [card.id]: res.error || '提交失败' }));
      }
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className={compact ? 'space-y-2 px-3 py-2' : 'mb-2 space-y-2'} data-testid="pending-interaction-cards">
      {interactions.map((card) => {
        const isBusy = busyId === card.id;
        const cardAnswers = answersByCard[card.id] || {};
        const errText = errorByCard[card.id];
        const isQuestion = card.kind === 'question';
        const questions = card.questions || [];

        return (
          <div
            key={card.id}
            data-testid={`interaction-card-${card.id}`}
            className={`rounded-2xl border shadow-sm ${
              isQuestion
                ? 'border-indigo-200 bg-indigo-50/95 text-[var(--ink)]'
                : 'border-amber-300 bg-amber-50/95 text-[var(--ink)]'
            } ${compact ? 'px-3 py-2.5' : 'px-3.5 py-3'}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <div
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
                    isQuestion ? 'bg-indigo-600 text-white' : 'bg-amber-600 text-white'
                  }`}
                >
                  {isQuestion ? <HelpCircle className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold">
                    <span>{card.title}</span>
                    <span className="rounded-full bg-[var(--bg-floating)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                      {card.memberName || card.agentId}
                    </span>
                    <span className="rounded-full bg-[var(--bg-floating)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted)]">
                      {card.toolName}
                    </span>
                  </div>
                  {card.cwd && (
                    <div className="truncate font-mono text-[10.5px] text-[var(--muted)]">{card.cwd}</div>
                  )}
                </div>
              </div>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  isQuestion ? 'bg-indigo-100 text-indigo-700' : 'bg-amber-200/80 text-amber-900'
                }`}
              >
                {isQuestion ? '等待回答' : '等待审批'}
              </span>
            </div>

            {!isQuestion && (card.command || card.summary) && (
              <div className="mt-2 rounded-xl border border-amber-200/80 bg-[var(--bg-floating)] px-2.5 py-2 font-mono text-[11.5px] text-[var(--ink)] break-all">
                <Terminal className="mr-1.5 inline h-3 w-3 text-amber-600" />
                {card.command || card.summary}
              </div>
            )}

            {isQuestion && (
              <div className="mt-2.5 space-y-2.5">
                {questions.length > 0 ? (
                  questions.map((q) => {
                    const selectedVal = cardAnswers[q.id] || '';
                    const selectedSet = new Set(
                      selectedVal
                        .split(',')
                        .map((s) => s.trim())
                        .filter(Boolean)
                    );
                    return (
                      <div key={q.id} className="rounded-xl border border-indigo-200/70 bg-[var(--bg-floating)] p-2.5">
                        {q.header && (
                          <div className="mb-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-indigo-600">
                            {q.header}
                          </div>
                        )}
                        <div className="text-[12px] font-medium text-[var(--ink)]">{q.question}</div>
                        {q.options && q.options.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {q.options.map((opt) => {
                              const picked = q.multiSelect
                                ? selectedSet.has(opt.label)
                                : selectedVal === opt.label;
                              return (
                                <button
                                  key={opt.label}
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setQuestionAnswer(card.id, q.id, opt.label, q.multiSelect)}
                                  className={`rounded-lg border px-2.5 py-1 text-left text-[11.5px] transition-colors ${
                                    picked
                                      ? 'border-indigo-600 bg-indigo-600 text-white'
                                      : 'border-[var(--line)] bg-[var(--bg-floating)] text-[var(--ink)] hover:border-indigo-300 hover:bg-indigo-50/50'
                                  }`}
                                >
                                  <span className="font-medium">{opt.label}</span>
                                  {opt.description && (
                                    <span
                                      className={`ml-1.5 text-[10.5px] ${
                                        picked ? 'text-indigo-100' : 'text-[var(--muted)]'
                                      }`}
                                    >
                                      {opt.description}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        {(q.allowFreeText !== false || !q.options?.length) && (
                          <input
                            type="text"
                            disabled={isBusy}
                            value={selectedVal}
                            onChange={(e) => setQuestionAnswer(card.id, q.id, e.target.value, false)}
                            placeholder={q.options?.length ? '或输入自定义回答...' : '输入你的回答...'}
                            className="mt-2 w-full rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-indigo-500 focus:outline-none"
                          />
                        )}
                      </div>
                    );
                  })
                ) : (
                  <input
                    type="text"
                    disabled={isBusy}
                    value={cardAnswers.default || ''}
                    onChange={(e) => setQuestionAnswer(card.id, 'default', e.target.value, false)}
                    placeholder="输入回复给 CLI..."
                    className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] focus:border-indigo-500 focus:outline-none"
                  />
                )}
              </div>
            )}

            {errText && <div className="mt-1.5 text-[11px] font-medium text-rose-600">{errText}</div>}

            <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
              {isQuestion ? (
                <>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void submit(card, { behavior: 'deny', note: '老板已取消该提问' })}
                    className="rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                  >
                    跳过
                  </button>
                  <button
                    type="button"
                    disabled={isBusy || Object.values(cardAnswers).every((v) => !v?.trim())}
                    onClick={() => {
                      const answers: Record<string, string> = {};
                      if (questions.length > 0) {
                        for (const q of questions) {
                          const v = (cardAnswers[q.id] || '').trim();
                          if (v) {
                            answers[q.id] = v;
                            answers[q.question] = v;
                          }
                        }
                      } else if (cardAnswers.default?.trim()) {
                        answers.default = cardAnswers.default.trim();
                      }
                      void submit(card, { behavior: 'allow', scope: 'once', answers });
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                    提交回答
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void submit(card, { behavior: 'deny' })}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                  >
                    <X className="h-3 w-3" />
                    拒绝
                  </button>
                  {card.allowSessionScope && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void submit(card, { behavior: 'allow', scope: 'session' })}
                      className="rounded-lg border border-amber-300 bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-amber-900 hover:bg-amber-100/70 disabled:opacity-50"
                    >
                      本会话允许
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void submit(card, { behavior: 'allow', scope: 'once' })}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#0f172a] px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-[#1e293b] disabled:opacity-50"
                  >
                    {isBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                    允许本次
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};

interface ActiveSteerBarProps {
  tasks: ActiveStreamingTaskItem[];
  onSteer: (taskId: string, text: string) => Promise<SteerTurnResponse>;
  onCancelTask?: (taskId: string) => Promise<void> | void;
  compact?: boolean;
}

export const ActiveSteerBar: React.FC<ActiveSteerBarProps> = ({
  tasks,
  onSteer,
  onCancelTask,
  compact = false
}) => {
  const [expandedTaskId, setExpandedTaskId] = useState<string>('');
  const [steerText, setSteerText] = useState('');
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ taskId: string; ok: boolean; msg: string } | null>(null);

  if (!tasks || tasks.length === 0) return null;

  const submitSteer = async (taskId: string) => {
    const clean = steerText.trim();
    if (!clean || sending) return;
    setSending(true);
    setFeedback(null);
    try {
      const res = await onSteer(taskId, clean);
      if (res.ok) {
        setSteerText('');
        setExpandedTaskId('');
        setFeedback({ taskId, ok: true, msg: '纠偏指令已无缝注入当前轮次' });
      } else {
        setFeedback({ taskId, ok: false, msg: res.reason || '当前无法注入途中纠偏' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className={compact ? 'space-y-1.5 border-t border-[#E5E5E5] bg-[#FAFAFA] px-3 py-2' : 'mb-2 space-y-1.5'} data-testid="active-steer-bar">
      {tasks.map((task) => {
        const badge = protocolBadgeLabel(task.protocol);
        const isExpanded = expandedTaskId === task.taskId;
        const lastSteer = task.steerHistory?.[task.steerHistory.length - 1];
        const taskFeedback = feedback?.taskId === task.taskId ? feedback : null;

        return (
          <div
            key={task.taskId}
            data-testid={`active-task-row-${task.taskId}`}
            className="rounded-xl border border-indigo-200/80 bg-[var(--bg-floating)] px-3 py-2 shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 text-[11.5px]">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600" />
                <span className="truncate font-semibold text-[var(--ink)]">
                  {task.memberName || task.agentId}
                </span>
                <span
                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                    badge.streaming
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {badge.label}
                </span>
                {task.liveActivity && (
                  <span className="truncate text-[11px] text-[var(--muted)]">{task.liveActivity}</span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {task.supportsSteer ? (
                  <button
                    type="button"
                    onClick={() => {
                      setExpandedTaskId(isExpanded ? '' : task.taskId);
                      setFeedback(null);
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
                      isExpanded
                        ? 'bg-indigo-600 text-white'
                        : 'border border-indigo-200 bg-indigo-50/80 text-indigo-700 hover:bg-indigo-100'
                    }`}
                  >
                    <Compass className="h-3 w-3" />
                    途中插话纠偏
                  </button>
                ) : (
                  <span className="text-[10.5px] text-[var(--muted)]">传统模式 · 不可插话</span>
                )}
                {onCancelTask && (
                  <button
                    type="button"
                    onClick={() => void onCancelTask(task.taskId)}
                    title="中止该任务"
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                    中止
                  </button>
                )}
              </div>
            </div>

            {lastSteer && !isExpanded && (
              <div className="mt-1 flex items-center gap-1.5 text-[10.5px] text-indigo-700">
                <CheckCircle2 className="h-3 w-3 shrink-0" />
                <span className="truncate">最近纠偏：{lastSteer.text}</span>
              </div>
            )}

            {taskFeedback && (
              <div
                className={`mt-1 text-[11px] font-medium ${
                  taskFeedback.ok ? 'text-emerald-700' : 'text-rose-600'
                }`}
              >
                {taskFeedback.msg}
              </div>
            )}

            {isExpanded && (
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  type="text"
                  autoFocus
                  value={steerText}
                  disabled={sending}
                  onChange={(e) => setSteerText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void submitSteer(task.taskId);
                    }
                  }}
                  placeholder={`直接给正在运行的 ${task.memberName || task.agentId} 插话纠偏（不中断当前上下文）...`}
                  className="min-w-0 flex-1 rounded-lg border border-indigo-200 bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-indigo-500 focus:bg-[var(--bg-floating)] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={sending || !steerText.trim()}
                  onClick={() => void submitSteer(task.taskId)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {sending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                  注入
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

interface TaskStreamTimelineProps {
  events: TaskStreamEventRecord[];
}

export const TaskStreamTimeline: React.FC<TaskStreamTimelineProps> = ({ events }) => {
  if (!events || events.length === 0) return null;
  const visible = events.filter((e) => e.type !== 'assistant_text').slice(-18);
  if (visible.length === 0) return null;

  return (
    <div className="mb-3 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] p-2.5">
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
        <Wrench className="h-3 w-3 text-indigo-500" />
        实时流式执行轨迹（最近 {visible.length} 步）
      </div>
      <div className="max-h-36 space-y-1 overflow-y-auto text-[11px]">
        {visible.map((ev, idx) => {
          let label = '';
          let tone = 'text-[var(--text-secondary)]';
          if (ev.type === 'thinking') {
            label = `💭 思考：${(ev.text || '').replace(/\s+/g, ' ').slice(0, 120)}`;
          } else if (ev.type === 'tool_use') {
            label = `🔧 调用工具 · ${ev.toolName || 'tool'}${ev.summary ? ` — ${ev.summary.slice(0, 80)}` : ''}`;
            tone = 'text-indigo-700';
          } else if (ev.type === 'tool_result') {
            label = `${ev.isError ? '⚠️ 工具异常' : '✅ 工具完成'} · ${ev.toolName || 'tool'}`;
            tone = ev.isError ? 'text-rose-700' : 'text-emerald-700';
          } else if (ev.type === 'plan_update') {
            label = `📋 计划更新（${ev.steps?.length || 0} 步）`;
            tone = 'text-indigo-700';
          } else if (ev.type === 'steer_sent' || ev.type === 'steer_applied') {
            label = `🧭 途中纠偏（${ev.status || 'sent'}）：${ev.text || ''}`;
            tone = 'text-amber-800 font-medium';
          } else if (ev.type === 'interaction_requested') {
            label = `🛡️ 请求确认：${ev.summary || ev.toolName || ''}`;
            tone = 'text-amber-800';
          } else if (ev.type === 'interaction_resolved') {
            label = `✅ 确认完成：${ev.summary || ev.toolName || ''}`;
            tone = 'text-emerald-700';
          }
          return (
            <div key={`${ev.at}-${idx}`} className={`truncate ${tone}`}>
              {label}
            </div>
          );
        })}
      </div>
    </div>
  );
};
