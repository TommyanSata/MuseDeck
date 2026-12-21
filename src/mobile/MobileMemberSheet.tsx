import {ModelCheck} from '../components/ProjectLaunch';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  GitBranch,
  History,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Settings2,
  Terminal,
  X
} from 'lucide-react';
import {
  AggregatedMessage,
  GitCheckpointRecord,
  MuseConfig,
  OrgChatGroup,
  OrgMember,
  ParsedDiffFile,
  ReasoningEffort
} from '../types';
import { formatOrgMemberDisplay, getMemberVisualState, OrgMemberAvatar } from '../components/OrgAvatar';
import { MobileApiFetchFn, MobileCliOption, MobileOrgPatch } from './types';

interface MobileMemberSheetProps {
  member: OrgMember;
  group?: OrgChatGroup;
  muse?: MuseConfig;
  recentCliMessages: AggregatedMessage[];
  availableClis: MobileCliOption[];
  apiFetch: MobileApiFetchFn;
  onOrgPatch: (patch: MobileOrgPatch) => void;
  onOpenDmGroup: (dmGroup: OrgChatGroup) => void;
  onClose: () => void;
  showToast: (msg: string) => void;
}

interface InlineCommentItem {
  id: string;
  file: string;
  line: number;
  codeSnippet: string;
  comment: string;
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export const MobileMemberSheet: React.FC<MobileMemberSheetProps> = ({
  member,
  group,
  muse,
  recentCliMessages,
  availableClis,
  apiFetch,
  onOrgPatch,
  onOpenDmGroup,
  onClose,
  showToast
}) => {
  const [subTab, setSubTab] = useState<'process' | 'diff' | 'config'>('process');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  // Diff & Checkpoint state
  const [diffMode, setDiffMode] = useState<'uncommitted' | 'turn' | 'branch'>('uncommitted');
  const [checkpoints, setCheckpoints] = useState<GitCheckpointRecord[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [diffFiles, setDiffFiles] = useState<ParsedDiffFile[]>([]);
  const [diffSummary, setDiffSummary] = useState('');
  const [diffError, setDiffError] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);
  const [reverting, setReverting] = useState(false);
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});
  const [commentTarget, setCommentTarget] = useState<{ file: string; line: number; codeSnippet: string } | null>(null);
  const [commentText, setCommentText] = useState('');
  const [comments, setComments] = useState<InlineCommentItem[]>([]);

  // Role & Model config state
  const [nickname, setNickname] = useState(member.nickname);
  const [cliId, setCliId] = useState(member.cliId || 'codex');
  const [model, setModel] = useState(member.model || '');
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(member.reasoningEffort || 'default');
  const [persona, setPersona] = useState(member.persona || '');
  const [savingCfg, setSavingCfg] = useState(false);

  useEffect(() => {
    setNickname(member.nickname);
    setCliId(member.cliId || 'codex');
    setModel(member.model || '');
    setReasoningEffort(member.reasoningEffort || 'default');
    setPersona(member.persona || '');
  }, [member]);

  const memberCliLogs = useMemo(() => {
    const pid = group?.projectId;
    return [...recentCliMessages]
      .filter((m) => {
        if (m.sessionId !== `org:${group?.id}:${member.id}`) return false;
        if (pid && m.projectId && m.projectId !== pid) return false;
        return true;
      })
      .reverse();
  }, [recentCliMessages, member.id, group?.id, group?.projectId]);

  const loadDiffData = useCallback(
    async (mode = diffMode, taskId = selectedTaskId) => {
      setDiffLoading(true);
      setDiffError('');
      try {
        const cpUrl = `/api/mobile/checkpoints?${new URLSearchParams({
          ...(group?.projectId ? { projectId: group.projectId } : {}),
          ...(member.cliId ? { agentId: member.cliId } : {})
        }).toString()}`;
        const cpRes = await apiFetch<{ checkpoints?: GitCheckpointRecord[] }>(cpUrl);
        const list = cpRes.checkpoints || [];
        setCheckpoints(list);
        const effTaskId = taskId || list[0]?.taskId || '';
        if (!taskId && effTaskId) setSelectedTaskId(effTaskId);

        const qs = new URLSearchParams({
          mode,
          ...(group?.repoPath ? { cwd: group.repoPath } : {}),
          ...(mode === 'turn' && effTaskId ? { taskId: effTaskId } : {})
        });
        const diffRes = await apiFetch<{
          files?: ParsedDiffFile[];
          summary?: string;
          error?: string;
        }>(`/api/mobile/checkpoints/diff?${qs.toString()}`);
        if (!diffRes.ok) {
          setDiffError(diffRes.error || '无法读取 Git Diff');
          setDiffFiles([]);
          setDiffSummary('');
        } else {
          setDiffFiles(diffRes.files || []);
          setDiffSummary(diffRes.summary || '');
        }
      } finally {
        setDiffLoading(false);
      }
    },
    [apiFetch, diffMode, selectedTaskId, group?.projectId, group?.repoPath, member.cliId]
  );

  useEffect(() => {
    if (subTab === 'diff') {
      void loadDiffData(diffMode, selectedTaskId);
    }
  }, [subTab, diffMode, selectedTaskId, loadDiffData]);

  const handleSendDirect = async (overrideText?: string) => {
    if(group && group.kind!=='member_dm') {
      if(!overrideText)return;
      const res=await apiFetch<MobileOrgPatch>('/api/mobile/org/groups/message',{method:'POST',body:JSON.stringify({groupId:group.id,content:'@'+member.nickname+' '+overrideText})});
      if(res.ok)onOrgPatch(res);
      return;
    }
    const text = (overrideText !== undefined ? overrideText : draft).trim();
    if (!text || sending || member.kind !== 'cli') return;
    if (overrideText === undefined) setDraft('');
    setSending(true);
    try {
      const res = await apiFetch<MobileOrgPatch & { dmGroup?: OrgChatGroup }>(
        '/api/mobile/org/members/process-message',
        {
          method: 'POST',
          body: JSON.stringify({
            memberId: member.id,
            groupId: group?.id,
            projectId: group?.projectId,
            content: text
          })
        }
      );
      if (res.ok) {
        onOrgPatch(res);
        showToast(`已派发给 ${member.nickname}，对话已归入左侧私聊`);
      } else {
        showToast(res.error || '发送失败');
      }
    } finally {
      setSending(false);
    }
  };

  const selectedCheckpoint = checkpoints.find(c => c.taskId === selectedTaskId);
  const handleRevertCheckpoint = async () => {
    const target = selectedCheckpoint;
    if (!target?.endRef || target.revertedAt || reverting) return;
    if (!window.confirm(`确定回退本轮 ${target.fileCount} 个文件的改动吗？（回退前会自动拍摄安全备份快照）`)) {
      return;
    }
    setReverting(true);
    try {
      const res = await apiFetch<{ message?: string }>('/api/mobile/checkpoints/revert', {
        method: 'POST',
        body: JSON.stringify({ taskId: target.taskId })
      });
      showToast(res.message || (res.ok ? '已回退改动' : '回退失败'));
      await loadDiffData(diffMode, selectedTaskId);
    } finally {
      setReverting(false);
    }
  };

  const handleDispatchReviewComments = async () => {
    if (comments.length === 0) return;
    const compiled = [
      '请按以下行级代码审阅批注逐条修改：',
      '',
      ...comments.map(
        (c, i) =>
          `${i + 1}. \`${c.file}:${c.line}\`（\`${c.codeSnippet.trim().slice(0, 72)}\`）\n   修改意见：${c.comment}`
      )
    ].join('\n');
    await handleSendDirect(compiled);
    setComments([]);
    setSubTab('process');
  };

  const handleSaveConfig = async () => {
    if (savingCfg) return;
    setSavingCfg(true);
    try {
      const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/members/update', {
        method: 'POST',
        body: JSON.stringify({
          memberId: member.id,
          nickname: nickname.trim() || member.nickname,
          cliId,
          model: model.trim(),
          reasoningEffort,
          persona: persona.trim()
        })
      });
      if (res.ok) {
        onOrgPatch(res);
        showToast('已更新成员角色与模型配置');
      } else {
        showToast(res.error || '保存失败');
      }
    } finally {
      setSavingCfg(false);
    }
  };

  const handleOpenDm = async () => {
    const res = await apiFetch<MobileOrgPatch & { group?: OrgChatGroup }>('/api/mobile/org/members/open-dm', {
      method: 'POST',
      body: JSON.stringify({ memberId: member.id })
    });
    if (res.ok) {
      onOrgPatch(res);
      if (res.group) {
        onOpenDmGroup(res.group);
        onClose();
      }
    }
  };

  const cliPool = availableClis.length > 0 ? availableClis : [];
  const activeCliSpec = cliPool.find((c) => c.id === cliId);
  const modelChoices = Array.from(new Set([model, ...(activeCliSpec?.models || [])].filter(Boolean)));
  const vis = getMemberVisualState(member);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#f4f5fa] text-[#191919]">
      {/* Authentic WeChat Top Bar */}
      <header
        className="flex shrink-0 items-center justify-between gap-2 border-b border-[#DCDCDC] bg-[#f4f5fa] px-2 pb-2"
        style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
            aria-label="返回"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
          <OrgMemberAvatar member={member} muse={muse} size="sm" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[15px] font-semibold text-[#191919]">
                {formatOrgMemberDisplay(member)}
              </span>
              <span
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${vis.pillClass}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${vis.dotClass}`} />
                {vis.shortLabel}
              </span>
            </div>
            <div className="truncate text-[11px] text-[#7F7F7F]">
              {vis.isUnavailable && vis.reason
                ? `⚠️ ${vis.reason}`
                : member.currentTaskSummary || group?.name || member.persona || '等待指派任务'}
            </div>
          </div>
        </div>
        {vis.isUnavailable && vis.suggestedModel && (
          <button
            type="button"
            onClick={async () => {
              const res = await apiFetch<MobileOrgPatch & { ok: boolean }>('/api/mobile/org/members/replace-models', {
                method: 'POST',
                body: JSON.stringify({
                  updates: [{ memberId: member.id, cliId: vis.suggestedCliId, model: vis.suggestedModel }]
                })
              });
              if (res.ok) onOrgPatch(res);
            }}
            className="shrink-0 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white active:bg-indigo-700"
          >
            一键换模
          </button>
        )}

      </header>

      {/* Clean WeChat Underline Sub-Tabs */}
      <div className="shrink-0 border-b border-[#E5E5E5] bg-white px-2">
        <div className="grid grid-cols-3 text-[13px]">
          {(
            [
              { id: 'process', label: '分析过程', icon: Terminal },
              { id: 'diff', label: 'Diff & 回退', icon: GitBranch },
              { id: 'config', label: '角色与模型', icon: Settings2 }
            ] as const
          ).filter(t=>group?.kind!=='member_dm'||t.id!=='diff').map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`relative flex items-center justify-center gap-1 py-2.5 transition-colors ${
                  active ? 'font-semibold text-indigo-600' : 'text-[#7F7F7F]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
                {active && (
                  <span className="absolute bottom-0 left-6 right-6 h-[2.5px] rounded-full bg-indigo-600" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Sub-Tab 1: Real-time Analysis Process & Direct Chat */}
      {subTab === 'process' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-2.5 overflow-y-auto px-3.5 py-3.5">
            {memberCliLogs.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#dfe3ec] bg-white/80 p-6 text-center text-[12.5px] text-[#64748b]">
                <Terminal className="mx-auto mb-2 h-6 w-6 text-[#94a3b8]" />
                <div>该成员暂无执行过程记录</div>
                <div className="mt-1 text-[11px] text-[#94a3b8]">
                  这里只显示当前会话的任务，项目派单请在群内 @ 员工
                </div>
              </div>
            ) : (
              memberCliLogs.map((msg) => {
                const isDirective = msg.role === 'directive';
                const running = msg.status === 'running';
                return (
                  <div
                    key={msg.id}
                    className={`rounded-2xl border p-3 shadow-card ${
                      isDirective
                        ? 'border-[#0f172a] bg-gradient-to-br from-[#0f172a] to-[#1e293b] text-white'
                        : 'border-[#e5e7ee] bg-white text-[#0f172a]'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                      <span className={`font-semibold ${isDirective ? 'text-amber-200' : 'text-[#334155]'}`}>
                        {msg.title || (isDirective ? '派发指令' : `${member.nickname} 输出`)}
                      </span>
                      <span className={`inline-flex items-center gap-1 font-mono ${isDirective ? 'text-slate-300' : 'text-[#94a3b8]'}`}>
                        {running && <Loader2 className="h-3 w-3 animate-spin text-amber-500" />}
                        {formatShortTime(msg.createdAt)}
                      </span>
                    </div>
                    <pre
                      className={`max-h-[45vh] overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed ${
                        isDirective ? 'text-slate-100' : 'text-[#1e293b]'
                      }`}
                    >
                      {msg.content || (running ? '正在流式思考与执行中...' : '（无内容）')}
                    </pre>
                  </div>
                );
              })
            )}
          </div>

          {group?.kind==='member_dm' && member.kind === 'cli' && (
            <div
              className="shrink-0 border-t border-[#e5e7ee] bg-white px-3 pt-2.5"
              style={{ paddingBottom: 'max(10px, env(safe-area-inset-bottom))' }}
            >
              <div className="flex items-end gap-2 rounded-2xl border border-[#dfe3ec] bg-[#fafbfc] p-1.5 shadow-composer">
                <textarea
                  rows={1}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={`直接给 ${member.nickname} 发指令（发送后自动进入私聊）...`}
                  className="max-h-24 flex-1 resize-none bg-transparent px-2 py-1.5 text-[13.5px] text-[#0f172a] placeholder-[#94a3b8] outline-none"
                />
                <button
                  type="button"
                  disabled={!draft.trim() || sending}
                  onClick={() => void handleSendDirect()}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0f172a] text-white active:bg-[#1e293b] disabled:bg-[#cbd5e1]"
                  aria-label="发送指令"
                >
                  {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Sub-Tab 2: Mobile Diff Review & Hidden Git Snapshot Revert */}
      {subTab === 'diff' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[#e5e7ee] bg-white px-3.5 py-2">
            <div className="flex items-center gap-1 rounded-xl border border-[#e5e7ee] bg-[#f1f4f8] p-0.5 text-[11px]">
              {(
                [
                  ['uncommitted', '未提交'],
                  ['turn', `快照 (${checkpoints.length})`],
                  ['branch', '分支']
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setDiffMode(id)}
                  className={`rounded-lg px-2 py-1 font-medium ${
                    diffMode === id ? 'bg-white font-semibold text-[#0f172a] shadow-row' : 'text-[#64748b]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              {diffSummary && (
                <span className="font-mono text-[10.5px] text-[#64748b] tabular-nums">{diffSummary}</span>
              )}
              <button
                type="button"
                onClick={() => void loadDiffData(diffMode, selectedTaskId)}
                className="rounded-lg border border-[#e2e5ec] bg-white p-1.5 text-[#475569]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${diffLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {diffMode === 'turn' && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[#e5e7ee] bg-[#f6f7fa] px-3.5 py-2 text-[11px]">
              <History className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />
              {checkpoints.length === 0 ? (
                <span className="text-[#64748b]">暂无隐藏 Git 回合快照</span>
              ) : (
                <>
                  <select
                    value={selectedTaskId}
                    onChange={(e) => setSelectedTaskId(e.target.value)}
                    className="min-w-0 flex-1 truncate rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[11px]"
                  >
                    {checkpoints.map((cp) => (
                      <option key={cp.taskId} value={cp.taskId}>
                        {formatShortTime(cp.createdAt)} · {cp.fileCount}文件 (+{cp.insertions}/-{cp.deletions}) — {cp.promptSummary.slice(0, 24)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={reverting || !selectedCheckpoint?.endRef || !!selectedCheckpoint.revertedAt}
                    onClick={() => void handleRevertCheckpoint()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {reverting ? '回退中' : !selectedCheckpoint?.endRef ? '缺少结束快照' : selectedCheckpoint.revertedAt ? '已回退' : '一键回退'}
                  </button>
                </>
              )}
            </div>
          )}

          <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
            {diffError ? (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/75 p-4 text-[12px] text-amber-900">
                {diffError}
              </div>
            ) : diffFiles.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#dfe3ec] bg-white/80 py-12 text-center text-[12px] text-[#64748b]">
                <FileCode2 className="mx-auto mb-2 h-6 w-6 text-[#94a3b8]" />
                {diffLoading ? '正在解析代码差异...' : '当前视图暂无代码变动'}
              </div>
            ) : (
              diffFiles.map((f) => {
                const isCollapsed = Boolean(collapsedFiles[f.path]);
                return (
                  <div key={f.path} className="overflow-hidden rounded-2xl border border-[#e5e7ee] bg-white shadow-card">
                    <button
                      type="button"
                      onClick={() => setCollapsedFiles((p) => ({ ...p, [f.path]: !p[f.path] }))}
                      className="flex w-full items-center justify-between gap-2 border-b border-[#eef0f4] bg-[#f8f9fb] px-3 py-2 text-left"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#64748b]" />
                        )}
                        <span className="truncate font-mono text-[11.5px] font-semibold text-[#0f172a]">{f.path}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1 font-mono text-[10.5px] font-semibold tabular-nums">
                        <span className="rounded bg-emerald-50 px-1 text-emerald-700">+{f.additions}</span>
                        <span className="rounded bg-red-50 px-1 text-red-600">-{f.deletions}</span>
                      </div>
                    </button>
                    {!isCollapsed && (
                      <div className="overflow-x-auto font-mono text-[10.5px] leading-[1.6]">
                        {f.lines.slice(0, 220).map((ln, idx) => {
                          const displayLine = ln.newLine ?? ln.oldLine ?? 0;
                          const canComment =
                            member.kind === 'cli' && (ln.type === 'add' || ln.type === 'del' || ln.type === 'context');
                          return (
                            <div
                              key={idx}
                              onClick={() => {
                                if (!canComment) return;
                                setCommentTarget({ file: f.path, line: displayLine, codeSnippet: ln.text });
                                setCommentText('');
                              }}
                              className={`flex items-stretch ${
                                ln.type === 'add'
                                  ? 'bg-emerald-50/80 text-emerald-950'
                                  : ln.type === 'del'
                                    ? 'bg-red-50/80 text-red-950'
                                    : ln.type === 'hunk'
                                      ? 'bg-indigo-50/70 font-semibold text-indigo-700'
                                      : 'bg-white text-[#334155]'
                              }`}
                            >
                              <div className="flex w-11 shrink-0 select-none items-center justify-end gap-0.5 border-r border-[#eef0f4] px-1 text-[9.5px] text-[#94a3b8] tabular-nums">
                                {canComment && <MessageSquarePlus className="h-2.5 w-2.5 text-indigo-400" />}
                                <span>{ln.newLine ?? ln.oldLine ?? ''}</span>
                              </div>
                              <div className="w-3.5 shrink-0 text-center opacity-70">
                                {ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ''}
                              </div>
                              <pre className="flex-1 whitespace-pre px-1">{ln.text}</pre>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {commentTarget && (
            <div className="shrink-0 border-t border-indigo-200 bg-indigo-50/90 px-3.5 py-2.5 space-y-2">
              <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-900">
                <span className="truncate font-mono">
                  批注 {commentTarget.file}:{commentTarget.line}
                </span>
                <button type="button" onClick={() => setCommentTarget(null)} className="p-0.5">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex gap-1.5">
                <input
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder="输入行级修改意见..."
                  className="flex-1 rounded-xl border border-indigo-200 bg-white px-2.5 py-1.5 text-[12px] outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!commentText.trim()) return;
                    setComments((prev) => [
                      ...prev,
                      {
                        id: `mc-${Date.now()}`,
                        file: commentTarget.file,
                        line: commentTarget.line,
                        codeSnippet: commentTarget.codeSnippet,
                        comment: commentText.trim()
                      }
                    ]);
                    setCommentTarget(null);
                    setCommentText('');
                  }}
                  className="rounded-xl bg-indigo-600 px-3 py-1.5 text-[11.5px] font-semibold text-white"
                >
                  添加
                </button>
              </div>
            </div>
          )}

          {comments.length > 0 && (
            <div
              className="shrink-0 border-t border-[#e5e7ee] bg-white px-3.5 pt-2.5 space-y-2"
              style={{ paddingBottom: 'max(10px, env(safe-area-inset-bottom))' }}
            >
              <div className="flex flex-wrap gap-1">
                {comments.map((c) => (
                  <span
                    key={c.id}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10.5px] text-indigo-900"
                  >
                    <span className="font-mono font-semibold">{c.file}:{c.line}</span>
                    <span className="max-w-[140px] truncate">{c.comment}</span>
                    <button
                      type="button"
                      onClick={() => setComments((p) => p.filter((x) => x.id !== c.id))}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
              <button
                type="button"
                disabled={sending}
                onClick={() => void handleDispatchReviewComments()}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#0f172a] py-2 text-[12px] font-semibold text-white"
              >
                <Send className="h-3.5 w-3.5" />
                {group?.kind==="member_dm"?"私聊发送":"群内公开发送"} {comments.length} 条批注给 {member.nickname} 修改
              </button>
            </div>
          )}
        </div>
      )}

      {/* Sub-Tab 3: Member Role & Model Configuration */}
      {subTab === 'config' && (
        <div
          className="flex-1 overflow-y-auto p-4"
          style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}
        >
          <div className="mx-auto max-w-lg rounded-2xl border border-[#e5e7ee] bg-white p-4 shadow-card space-y-3.5">
            <div>
              <label className="mb-1 block text-[11.5px] font-semibold text-[#475569]">岗位昵称</label>
              <input
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                className="w-full rounded-xl border border-[#e2e5ec] bg-[#fafbfc] px-3 py-2 text-[13px] text-[#0f172a] outline-none focus:border-[#0f172a] focus:bg-white"
              />
            </div>

            {member.kind === 'cli' && (
              <>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block text-[11.5px] font-semibold text-[#475569]">底层 CLI 引擎</label>
                    <select
                      value={cliId}
                      onChange={(e) => {
                        const next = cliPool.find((c) => c.id === e.target.value);
                        setCliId(e.target.value);
                        if (next?.defaultModel) setModel(next.defaultModel);
                      }}
                      className="w-full rounded-xl border border-[#e2e5ec] bg-white px-2.5 py-2 text-[12.5px]"
                    >
                      {cliPool.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] font-semibold text-[#475569]">思考深度</label>
                    <select
                      value={reasoningEffort}
                      onChange={(e) => setReasoningEffort(e.target.value as ReasoningEffort)}
                      className="w-full rounded-xl border border-[#e2e5ec] bg-white px-2.5 py-2 text-[12.5px]"
                    >
                      <option value="default">默认</option>
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                      <option value="xhigh">Max</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11.5px] font-semibold text-[#475569]">绑定模型</label>
                  <input
                    list="mob-member-models"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    className="w-full rounded-xl border border-[#e2e5ec] bg-[#fafbfc] px-3 py-2 font-mono text-[12.5px] text-[#0f172a] outline-none focus:border-[#0f172a] focus:bg-white"
                  />
                  <datalist id="mob-member-models">
                    {modelChoices.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                  <ModelCheck cliId={cliId} model={model} reasoningEffort={reasoningEffort} mobile={apiFetch}/>
                </div>
              </>
            )}

            <div>
              <label className="mb-1 block text-[11.5px] font-semibold text-[#475569]">职能与人设说明</label>
              <textarea
                rows={3}
                value={persona}
                onChange={(e) => setPersona(e.target.value)}
                className="w-full resize-none rounded-xl border border-[#e2e5ec] bg-[#fafbfc] px-3 py-2 text-[12.5px] leading-relaxed text-[#0f172a] outline-none focus:border-[#0f172a] focus:bg-white"
              />
            </div>

            <button
              type="button"
              disabled={savingCfg}
              onClick={() => void handleSaveConfig()}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#0f172a] py-2.5 text-[13px] font-semibold text-white active:bg-[#1e293b] disabled:opacity-50"
            >
              {savingCfg ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              保存角色配置
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
