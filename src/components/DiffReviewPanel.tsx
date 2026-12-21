import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  GitBranch,
  History,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Send,
  X
} from 'lucide-react';
import { GitCheckpointRecord, ParsedDiffFile } from '../types';

export interface InlineReviewComment {
  id: string;
  file: string;
  line: number;
  codeSnippet: string;
  comment: string;
}

interface DiffReviewPanelProps {
  projectId?: string;
  agentId?: string;
  cwd?: string;
  onSendReviewComments?: (compiledPrompt: string) => Promise<void>;
}

export const DiffReviewPanel: React.FC<DiffReviewPanelProps> = ({
  projectId,
  agentId,
  cwd,
  onSendReviewComments
}) => {
  const [mode, setMode] = useState<'turn' | 'uncommitted' | 'branch'>('uncommitted');
  const [checkpoints, setCheckpoints] = useState<GitCheckpointRecord[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string>('');
  const [files, setFiles] = useState<ParsedDiffFile[]>([]);
  const [summary, setSummary] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [revertTip, setRevertTip] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  // Inline line-level review comments (T3 Code style!)
  const [activeCommentTarget, setActiveCommentTarget] = useState<{
    file: string;
    line: number;
    codeSnippet: string;
  } | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [comments, setComments] = useState<InlineReviewComment[]>([]);
  const [sendingComments, setSendingComments] = useState(false);

  const loadCheckpoints = async () => {
    try {
      const list = await window.fmc.listCheckpoints({ projectId, agentId });
      setCheckpoints(list);
      if (list.length > 0 && !selectedTaskId) {
        setSelectedTaskId(list[0].taskId);
      }
    } catch {
      // ignore
    }
  };

  const loadDiff = async (targetMode = mode, targetTaskId = selectedTaskId) => {
    setLoading(true);
    setError('');
    try {
      const res = await window.fmc.getCheckpointDiff({
        cwd,
        mode: targetMode,
        taskId: targetMode === 'turn' ? targetTaskId || checkpoints[0]?.taskId : undefined
      });
      if (!res.ok) {
        setError(res.error || '无法读取 Git Diff');
        setFiles([]);
        setSummary('');
      } else {
        setFiles(res.files || []);
        setSummary(res.summary || '');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCheckpoints();
  }, [projectId, agentId]);

  useEffect(() => {
    void loadDiff(mode, selectedTaskId);
  }, [mode, selectedTaskId, cwd]);

  const activeCheckpoint = checkpoints.find((c) => c.taskId === selectedTaskId);

  const handleRevert = async () => {
    if (!activeCheckpoint || reverting) return;
    const ok = window.confirm(
      `确定将工作区回退到本轮执行前的隐藏 Git 快照吗？\n（${activeCheckpoint.fileCount} 个文件受影响；回退前会自动拍备份快照）`
    );
    if (!ok) return;
    setReverting(true);
    setRevertTip('');
    try {
      const res = await window.fmc.revertCheckpoint(activeCheckpoint.taskId);
      setRevertTip(res.message);
      await loadCheckpoints();
      await loadDiff(mode, selectedTaskId);
    } finally {
      setReverting(false);
    }
  };

  const handleAddInlineComment = () => {
    if (!activeCommentTarget || !commentDraft.trim()) return;
    setComments((prev) => [
      ...prev,
      {
        id: `rev-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        file: activeCommentTarget.file,
        line: activeCommentTarget.line,
        codeSnippet: activeCommentTarget.codeSnippet,
        comment: commentDraft.trim()
      }
    ]);
    setCommentDraft('');
    setActiveCommentTarget(null);
  };

  const handleDispatchComments = async () => {
    if (!onSendReviewComments || comments.length === 0 || sendingComments) return;
    setSendingComments(true);
    try {
      const compiled = [
        '请按以下行级代码审阅批注逐条修改：',
        '',
        ...comments.map(
          (c, i) =>
            `${i + 1}. \`${c.file}:${c.line}\`（\`${c.codeSnippet.trim().slice(0, 80)}\`）\n   修改意见：${c.comment}`
        )
      ].join('\n');
      await onSendReviewComments(compiled);
      setComments([]);
    } catch (e) {
      setError(String(e));
    } finally {
      setSendingComments(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--canvas)]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--bg-floating)] px-4 py-2.5 backdrop-blur-md">
        <div className="flex items-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] p-0.5 text-[11px] font-medium">
          {(
            [
              ['uncommitted', '未提交改动'],
              ['turn', `回合快照 (${checkpoints.length})`],
              ['branch', '分支对比']
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id)}
              className={`rounded-lg px-2.5 py-1 transition-all ${
                mode === id ? 'bg-[var(--bg-floating)] font-semibold text-[var(--ink)] shadow-row' : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {summary && (
            <span className="rounded-lg border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
              {summary}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              void loadCheckpoints();
              void loadDiff(mode, selectedTaskId);
            }}
            className="rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] p-1.5 text-[var(--text-secondary)] shadow-2xs transition-colors hover:border-[var(--line)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
            title="刷新 Diff 与快照"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Checkpoint Selector + One-Click Revert Bar */}
      {mode === 'turn' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--bg-subtle)] px-4 py-2 text-[11.5px]">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <History className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
            {checkpoints.length === 0 ? (
              <span className="text-[var(--muted)]">暂无隐藏 Git 回合快照（执行新任务时自动拍摄，不污染 Git 提交）</span>
            ) : (
              <select
                value={selectedTaskId}
                onChange={(e) => setSelectedTaskId(e.target.value)}
                className="max-w-md flex-1 truncate rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] text-[var(--ink)] shadow-2xs outline-none focus:border-[var(--line)]"
              >
                {checkpoints.map((cp) => (
                  <option key={cp.taskId} value={cp.taskId}>
                    {new Date(cp.createdAt).toLocaleTimeString('zh-CN')} · {cp.agentId} ({cp.fileCount} 文件 +{cp.insertions}/-{cp.deletions}) — {cp.promptSummary.slice(0, 36)}
                  </option>
                ))}
              </select>
            )}
          </div>
          {activeCheckpoint && (
            <button
              type="button"
              data-tone="warning"
              disabled={reverting || !activeCheckpoint.endRef || !!activeCheckpoint.revertedAt}
              onClick={() => void handleRevert()}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl border px-2.5 py-1 text-[11px] font-semibold shadow-2xs transition-colors"
            >
              <RotateCcw className="h-3 w-3" />
              {reverting ? '回退中...' : !activeCheckpoint.endRef ? '缺少结束快照' : activeCheckpoint.revertedAt ? '本轮已回退' : '一键回退本轮改动'}
            </button>
          )}
        </div>
      )}

      {revertTip && (
        <div className="border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-[11.5px] font-medium text-emerald-900">
          {revertTip}
        </div>
      )}

      {/* Diff Stream */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {error ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50/75 p-4 text-[12px] text-amber-900 shadow-card">
            <GitBranch className="mr-1.5 inline h-4 w-4" />
            {error}
          </div>
        ) : files.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--line)] bg-[var(--bg-floating)] py-14 text-center text-[12.5px] text-[var(--muted)]">
            <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--bg-subtle)] text-[var(--muted)]">
              <FileCode2 className="h-5 w-5" />
            </div>
            <div className="font-medium text-[var(--ink)]">{loading ? '正在解析代码差异...' : '当前视图暂无代码变更'}</div>
            <div className="mt-1 text-[11px] text-[var(--muted)]">
              提示：有代码变动时点击任意行号即可添加「行内批注」并一键发给成员修改
            </div>
          </div>
        ) : (
          files.map((f) => {
            const isCollapsed = Boolean(collapsed[f.path]);
            return (
              <div key={f.path} className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-card">
                <button
                  type="button"
                  onClick={() => setCollapsed((prev) => ({ ...prev, [f.path]: !prev[f.path] }))}
                  className="flex w-full items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-subtle)]"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {isCollapsed ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                    )}
                    <span className="truncate font-mono text-[11.5px] font-semibold text-[var(--ink)]">{f.path}</span>
                    <span className="shrink-0 rounded-full border border-[var(--line)] bg-[var(--bg-floating)] px-1.5 py-0.2 text-[9.5px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
                      {f.status}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] font-semibold tabular-nums">
                    <span className="rounded bg-emerald-50 px-1.5 py-0.2 text-emerald-700">+{f.additions}</span>
                    <span className="rounded bg-red-50 px-1.5 py-0.2 text-red-600">-{f.deletions}</span>
                  </div>
                </button>

                {!isCollapsed && (
                  <div className="overflow-x-auto font-mono text-[11px] leading-[1.6]">
                    {f.lines.slice(0, 400).map((ln, idx) => {
                      const displayLine = ln.newLine ?? ln.oldLine ?? 0;
                      const isCommentable = (ln.type === 'add' || ln.type === 'del' || ln.type === 'context') && Boolean(onSendReviewComments);
                      return (
                        <div
                          key={idx}
                          className={`group flex items-stretch ${
                            ln.type === 'add'
                              ? 'bg-[var(--ok-bg)] text-[var(--ok-ink)]'
                              : ln.type === 'del'
                                ? 'bg-[var(--danger-bg)] text-[var(--danger-ink)]'
                                : ln.type === 'hunk'
                                  ? 'bg-indigo-50/65 text-indigo-700 font-semibold'
                                  : 'bg-[var(--bg-floating)] text-[var(--ink)]'
                          }`}
                        >
                          <div
                            className={`flex w-16 shrink-0 select-none items-center justify-end gap-1 border-r px-1.5 text-[10px] tabular-nums ${
                              ln.type === 'add'
                                ? 'border-[var(--ok-border)] bg-[var(--ok-bg)] text-[var(--ok-ink)]'
                                : ln.type === 'del'
                                  ? 'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-ink)]'
                                  : 'border-[var(--line)] bg-[var(--bg-subtle)] text-[var(--muted)]'
                            }`}
                          >
                            {isCommentable && (
                              <button
                                type="button"
                                onClick={() => {
                                  setActiveCommentTarget({
                                    file: f.path,
                                    line: displayLine,
                                    codeSnippet: ln.text
                                  });
                                  setCommentDraft('');
                                }}
                                className="rounded p-0.5 text-indigo-600 opacity-0 transition-opacity hover:bg-indigo-100 group-hover:opacity-100"
                                title="针对这一行添加行内审阅批注"
                              >
                                <MessageSquarePlus className="h-3 w-3" />
                              </button>
                            )}
                            <span>{ln.newLine ?? ln.oldLine ?? ''}</span>
                          </div>
                          <div className="w-4 shrink-0 select-none text-center font-semibold opacity-70">
                            {ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ''}
                          </div>
                          <pre data-selectable className="flex-1 whitespace-pre px-1.5">{ln.text}</pre>
                        </div>
                      );
                    })}
                    {f.lines.length > 400 && (
                      <div className="border-t border-[var(--line)] bg-[var(--bg-subtle)] px-3.5 py-1.5 text-[10.5px] text-[var(--muted)]">
                        … 已折叠剩余 {f.lines.length - 400} 行
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Inline Review Comment Popover Bar */}
      {activeCommentTarget && (
        <div className="shrink-0 border-t border-indigo-200/80 bg-indigo-50/75 px-4 py-3 space-y-2 backdrop-blur-xs">
          <div className="flex items-center justify-between text-[11px] text-indigo-900">
            <span className="truncate font-mono font-semibold">
              批注 {activeCommentTarget.file}:{activeCommentTarget.line}
            </span>
            <button
              type="button"
              onClick={() => setActiveCommentTarget(null)}
              className="rounded-lg p-1 text-indigo-700 transition-colors hover:bg-indigo-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex gap-2">
            <input
              autoFocus
              value={commentDraft}
              onChange={(e) => setCommentDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddInlineComment();
                }
              }}
              placeholder="输入针对该行的修改意见（Enter 添加批注芯片）..."
              className="flex-1 rounded-xl border border-indigo-200 bg-[var(--bg-floating)] px-3 py-1.5 text-[12px] text-[var(--ink)] shadow-2xs outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={handleAddInlineComment}
              className="rounded-xl bg-indigo-600 px-3.5 py-1.5 text-[11.5px] font-semibold text-white shadow-2xs transition-colors hover:bg-indigo-700"
            >
              添加批注
            </button>
          </div>
        </div>
      )}

      {/* Accumulated Review Comment Chips */}
      {comments.length > 0 && onSendReviewComments && (
        <div className="shrink-0 border-t border-[var(--line)] bg-[var(--bg-floating)] px-4 py-3 space-y-2 shadow-[0_-4px_12px_-8px_rgba(15,23,42,0.08)]">
          <div className="flex flex-wrap gap-1.5">
            {comments.map((c) => (
              <span
                key={c.id}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-indigo-200/80 bg-indigo-50/75 px-2.5 py-1 text-[11px] text-indigo-900"
              >
                <span className="font-mono font-semibold">{c.file}:{c.line}</span>
                <span className="max-w-[180px] truncate">{c.comment}</span>
                <button
                  type="button"
                  onClick={() => setComments((prev) => prev.filter((x) => x.id !== c.id))}
                  className="hover:text-red-600"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={sendingComments}
              onClick={() => void handleDispatchComments()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f172a] px-3.5 py-1.5 text-[11.5px] font-semibold text-white shadow-2xs transition-colors hover:bg-[#1e293b] disabled:opacity-50"
            >
              <Send className="h-3 w-3" />
              {sendingComments ? '正在派发修改...' : `打包发送 ${comments.length} 条行内批注给该成员修改`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
