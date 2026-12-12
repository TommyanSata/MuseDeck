import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  GitBranch,
  Loader2,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  Sliders,
  Sparkles,
  Square,
  Terminal,
  XCircle
} from 'lucide-react';
import { DetectedCli, FmcState, OrgMember, ReasoningEffort } from '../types';
import { CliBrandIcon } from './CliBrandIcon';
import { DiffReviewPanel } from './DiffReviewPanel';
import { formatOrgMemberDisplay, OrgMemberAvatar } from './OrgAvatar';
import { cleanCliReply } from './WorkspaceView';

interface MemberProcessWindowProps {
  memberId: string;
  projectId?: string;
  groupId?: string;
  state: FmcState;
  clis: DetectedCli[];
  onStateChange: (next: FmcState) => void;
  onCancelTask: (taskId: string) => Promise<void>;
}

export const MemberProcessWindow: React.FC<MemberProcessWindowProps> = ({
  memberId,
  projectId,
  groupId,
  state,
  clis,
  onStateChange,
  onCancelTask
}) => {
  const member: OrgMember | undefined = (state.orgMembers || []).find((m) => m.id === memberId);
  const sourceGroup = (state.orgGroups || []).find((g) => g.id === groupId);
  const resolvedProjectId = projectId || sourceGroup?.projectId || 'proj-default';
  const project =
    (state.projects || []).find((p) => p.id === resolvedProjectId) || state.projects?.[0];

  const [tab, setTab] = useState<'process' | 'diff' | 'tasks' | 'role'>('process');
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [showSessionMenu, setShowSessionMenu] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [useWorktree, setUseWorktree] = useState(true);
  const [sending, setSending] = useState(false);
  const [rawVisibleMap, setRawVisibleMap] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Tasks tab
  const [tasks, setTasks] = useState<Awaited<ReturnType<typeof window.fmc.orgGetMemberTasks>>>([]);
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [loadingTasks, setLoadingTasks] = useState(false);

  // Role editor tab
  const [nickname, setNickname] = useState('');
  const [cliId, setCliId] = useState('codex');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState<ReasoningEffort>('default');
  const [persona, setPersona] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [isLead, setIsLead] = useState(false);
  const [savingRole, setSavingRole] = useState(false);
  const [savedTip, setSavedTip] = useState('');

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);

  const memberCliId = member?.cliId || 'codex';
  const activeCli = clis.find((c) => c.id === memberCliId);

  const dmGroup = useMemo(
    () => (state.orgGroups || []).find((g) => g.id === `ogrp-dm-${memberId}`),
    [state.orgGroups, memberId]
  );
  const hasDmHistory = useMemo(
    () => Boolean(dmGroup && (state.orgMessages || []).some((m) => m.groupId === dmGroup.id)),
    [dmGroup, state.orgMessages]
  );

  const threadSessions = useMemo(
    () =>
      (state.sessions || [])
        .filter((s) => s.projectId === project?.id && s.cliId === memberCliId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [state.sessions, project?.id, memberCliId]
  );
  const currentSession = threadSessions.find((s) => s.id === activeSessionId);

  const threadMessages = useMemo(
    () =>
      (state.messages || []).filter(
        (m) =>
          m.projectId === project?.id &&
          m.agentId === memberCliId &&
          (activeSessionId ? m.sessionId === activeSessionId : !m.sessionId)
      ),
    [state.messages, project?.id, memberCliId, activeSessionId]
  );

  const refreshTasks = async () => {
    if (!memberId) return;
    setLoadingTasks(true);
    try {
      const list = await window.fmc.orgGetMemberTasks(memberId);
      setTasks(list);
      setSelectedTaskId((prev) => (prev && list.some((x) => x.taskId === prev) ? prev : list[0]?.taskId || ''));
    } finally {
      setLoadingTasks(false);
    }
  };

  useEffect(() => {
    if (!member) return;
    setNickname(member.nickname);
    setCliId(member.cliId || 'codex');
    setModel(member.model || '');
    setEffort(member.reasoningEffort || 'default');
    setPersona(member.persona || '');
    setDepartmentId(member.departmentId || '');
    setIsLead(Boolean(member.isDepartmentLead));
    document.title = `${formatOrgMemberDisplay(member)}${project ? ` · ${project.name}` : ''} — 分析过程`;
    void refreshTasks();
  }, [member?.id, member?.nickname, member?.model, project?.name]);

  // Refresh structured task list when member status changes or messages arrive
  useEffect(() => {
    void refreshTasks();
  }, [member?.status, state.messages.length]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [threadMessages.length, activeSessionId]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (sessionMenuRef.current && !sessionMenuRef.current.contains(e.target as Node)) {
        setShowSessionMenu(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  if (!member) {
    return (
      <div className="flex h-screen items-center justify-center bg-white text-[13px] text-[#71717a]">
        未找到该成员信息，请关闭窗口后重试。
      </div>
    );
  }

  const activeTask = tasks.find((t) => t.taskId === selectedTaskId) || tasks[0];
  const cliSpec = clis.find((c) => c.id === cliId);
  const modelOptions = Array.from(
    new Set([model, ...(cliSpec?.config.allowedModels || []), ...(cliSpec?.models || [])].filter(Boolean))
  );
  const departments = state.orgDepartments || [];

  const handleSendDirect = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const content = prompt.trim();
    if (!content || sending || member.kind !== 'cli') return;
    setSending(true);
    try {
      setPrompt('');
      const res = await window.fmc.orgSendMemberProcessMessage({
        memberId: member.id,
        projectId: project?.id,
        groupId,
        sessionId: activeSessionId || undefined,
        content,
        useWorktree
      });
      onStateChange(res.state);
    } finally {
      setSending(false);
    }
  };

  const handleCreateSession = async () => {
    if (!project) return;
    const res = await window.fmc.createSessionThread(project.id, memberCliId);
    onStateChange(res.state);
    setActiveSessionId(res.session.id);
    setShowSessionMenu(false);
  };

  const handleSaveRole = async () => {
    setSavingRole(true);
    try {
      const res = await window.fmc.orgUpdateMember(member.id, {
        nickname: nickname.trim() || member.nickname,
        cliId: member.kind === 'cli' ? cliId : undefined,
        model: member.kind === 'cli' ? model : undefined,
        reasoningEffort: effort,
        persona,
        departmentId: departmentId || undefined,
        isDepartmentLead: isLead
      });
      onStateChange(res.state);
      setSavedTip('已保存角色与模型配置');
      setTimeout(() => setSavedTip(''), 2500);
    } finally {
      setSavingRole(false);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#f8f9fb] text-[#0f172a]">
      {/* Window Header */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#e5e7ee] bg-white/95 px-4 py-3 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-3">
          <OrgMemberAvatar member={member} muse={state.muse} clis={clis} size="md" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[14.5px] font-bold tracking-tight text-[#0f172a]">
                {formatOrgMemberDisplay(member)}
              </h1>
              <span
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                  member.status === 'busy'
                    ? 'bg-red-50 text-red-600 ring-1 ring-red-200/70'
                    : member.status === 'error'
                      ? 'bg-amber-50 text-amber-700 ring-1 ring-amber-200/70'
                      : 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    member.status === 'busy'
                      ? 'animate-pulse bg-red-500'
                      : member.status === 'error'
                        ? 'bg-amber-500'
                        : 'bg-emerald-500'
                  }`}
                />
                {member.status === 'busy' ? '繁忙执行中' : member.status === 'error' ? '上次异常' : '休闲待命'}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#64748b]">
              <span className="inline-flex items-center gap-1 truncate rounded-md bg-[#f1f5f9] px-1.5 py-0.2 font-medium text-[#334155]">
                <FolderOpen className="h-3 w-3 shrink-0 text-indigo-500" />
                {project?.name || '默认总控台'}
              </span>
              {project?.repoPath && (
                <span className="max-w-[260px] truncate font-mono text-[10.5px] text-[#94a3b8]">
                  {project.repoPath}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Session Switcher */}
        {member.kind === 'cli' && (
          <div ref={sessionMenuRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setShowSessionMenu((v) => !v)}
              className="inline-flex max-w-[180px] items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#3f3f46] hover:bg-[#f4f4f5]"
              title="切换当前项目下该 CLI 的独立会话（含已导入的本地历史会话）"
            >
              <span className="truncate">{currentSession ? currentSession.title : '默认主会话'}</span>
              {threadSessions.length > 0 && (
                <span className="shrink-0 rounded bg-[#ececef] px-1 text-[10px] text-[#52525b]">
                  {threadSessions.length + 1}
                </span>
              )}
              <ChevronDown className="h-3 w-3 shrink-0 text-[#8a8f98]" />
            </button>

            {showSessionMenu && (
              <div className="absolute top-full right-0 z-50 mt-1.5 w-72 overflow-hidden rounded-xl border border-[#e4e4e7] bg-white p-1.5 text-[12px] shadow-xl">
                <div className="mb-1 flex items-center justify-between px-2 py-1">
                  <span className="text-[11px] font-medium text-[#8a8f98]">当前项目 CLI 会话</span>
                  <button
                    type="button"
                    onClick={() => void handleCreateSession()}
                    className="inline-flex items-center gap-0.5 rounded-md bg-[#18181b] px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-[#27272a]"
                  >
                    <Plus className="h-2.5 w-2.5" />
                    新建会话
                  </button>
                </div>
                <div className="max-h-60 space-y-0.5 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveSessionId('');
                      setShowSessionMenu(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left ${
                      !activeSessionId ? 'bg-[#f4f4f5] font-medium text-[#111827]' : 'text-[#3f3f46] hover:bg-[#fafafa]'
                    }`}
                  >
                    <span className="truncate">默认主会话</span>
                    {!activeSessionId && <Check className="h-3.5 w-3.5 text-[#18181b]" />}
                  </button>
                  {threadSessions.map((sess) => {
                    const selected = sess.id === activeSessionId;
                    return (
                      <button
                        key={sess.id}
                        type="button"
                        onClick={() => {
                          setActiveSessionId(sess.id);
                          setShowSessionMenu(false);
                        }}
                        className={`flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left ${
                          selected ? 'bg-[#f4f4f5] font-medium text-[#111827]' : 'text-[#3f3f46] hover:bg-[#fafafa]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12px]">{sess.title}</div>
                          <div className="mt-0.5 text-[10.5px] text-[#8a8f98]">
                            {sess.source === 'imported' ? '本地导入 · resume · ' : ''}
                            {new Date(sess.updatedAt).toLocaleDateString('zh-CN')}
                          </div>
                        </div>
                        {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#18181b]" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </header>

      {/* Sub-Tabs */}
      <div className="flex shrink-0 items-center justify-between border-b border-[#e5e7ee] bg-white px-4 pt-2 text-[12px] font-semibold">
        <div className="flex items-center gap-5">
          <button
            type="button"
            onClick={() => setTab('process')}
            className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 transition-colors ${
              tab === 'process' ? 'border-[#0f172a] text-[#0f172a]' : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>分析过程与对话</span>
            <span className="rounded-md bg-[#f1f5f9] px-1.5 py-0.2 text-[10px] font-semibold text-[#475569] tabular-nums">
              {threadMessages.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setTab('diff')}
            className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 transition-colors ${
              tab === 'diff' ? 'border-[#0f172a] text-[#0f172a]' : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
            }`}
          >
            <GitBranch className="h-3.5 w-3.5" />
            Diff & 快照回退
          </button>
          <button
            type="button"
            onClick={() => setTab('tasks')}
            className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 transition-colors ${
              tab === 'tasks' ? 'border-[#0f172a] text-[#0f172a]' : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span>任务流</span>
            <span className="rounded-md bg-[#f1f5f9] px-1.5 py-0.2 text-[10px] font-semibold text-[#475569] tabular-nums">
              {tasks.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setTab('role')}
            className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 transition-colors ${
              tab === 'role' ? 'border-[#0f172a] text-[#0f172a]' : 'border-transparent text-[#64748b] hover:text-[#0f172a]'
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            角色与模型
          </button>
        </div>

        {hasDmHistory && dmGroup && (
          <button
            type="button"
            onClick={() =>
              void window.fmc.openPopoutWindow({
                kind: 'group',
                groupId: dmGroup.id,
                title: `${formatOrgMemberDisplay(member)} · 私聊`
              })
            }
            className="mb-1.5 inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-[#fafafa] px-2 py-0.5 text-[11px] font-medium text-[#52525b] hover:bg-[#f0f0f2] hover:text-[#111827]"
            title="在独立窗口打开与该成员的私聊记录"
          >
            <MessageSquare className="h-3 w-3" />
            私聊窗口
            <ExternalLink className="h-2.5 w-2.5" />
          </button>
        )}
      </div>

      {/* Tab 1: Unified Project CLI Process & Direct Chat */}
      {tab === 'process' && (
        <>
          <div className="flex-1 overflow-y-auto bg-[#fafafa] px-4 py-4">
            {threadMessages.length === 0 ? (
              <div className="mx-auto flex max-w-md flex-col items-center justify-center py-14 text-center">
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-[#eaecef] bg-white">
                  <CliBrandIcon cliId={memberCliId} avatarUrl={activeCli?.config.avatarUrl} className="h-6 w-6" />
                </div>
                <div className="text-[14px] font-semibold text-[#111827]">
                  {member.nickname} · {project?.name || '默认总控台'}
                </div>
                <p className="mt-1.5 text-[12px] leading-relaxed text-[#71717a]">
                  该成员在当前项目的完整 CLI 分析与执行过程将实时显示在这里。你也可以直接在下方输入框向 TA 发消息追问或微调。
                </p>
              </div>
            ) : (
              <div className="mx-auto max-w-[760px] space-y-4">
                {threadMessages.map((msg) => {
                  const isUserBubble = msg.role === 'directive' && msg.source !== 'cli';
                  if (isUserBubble) {
                    const senderLabel =
                      msg.source === 'muse' ? 'Muse 派单' : msg.source === 'system' ? '系统' : '你';
                    return (
                      <div key={msg.id} className="flex items-start justify-end gap-2">
                        <div className="flex max-w-[80%] flex-col items-end gap-1">
                          <div className="flex items-center gap-1.5 px-1 text-[10.5px] text-[#8a8f98]">
                            <span className="font-medium text-[#71717a]">{senderLabel}</span>
                            <span>·</span>
                            <span>{new Date(msg.createdAt).toLocaleTimeString()}</span>
                          </div>
                          <div className="whitespace-pre-wrap break-words rounded-2xl rounded-tr-md bg-[#18181b] px-3.5 py-2.5 text-[13px] leading-relaxed text-white">
                            {msg.content}
                          </div>
                        </div>
                        <div className="mt-4 flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[#eaecef] bg-[#18181b] text-[10.5px] font-semibold text-white">
                          {msg.source === 'muse' ? <Sparkles className="h-3.5 w-3.5 text-amber-300" /> : '你'}
                        </div>
                      </div>
                    );
                  }

                  const { clean, hasExtra } = cleanCliReply(msg.content, msg.agentId || memberCliId);
                  const showRaw = Boolean(rawVisibleMap[msg.id]);
                  const displayedText = showRaw ? msg.content : clean;

                  return (
                    <div key={msg.id} className="flex items-start gap-2.5">
                      <div className="relative mt-1 flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[#eaecef] bg-white">
                        <CliBrandIcon
                          cliId={msg.agentId || memberCliId}
                          avatarUrl={activeCli?.config.avatarUrl}
                          className="h-4.5 w-4.5"
                        />
                        <span
                          className={`absolute -right-0.5 -bottom-0.5 h-2 w-2 rounded-full border border-white ${
                            msg.status === 'running'
                              ? 'animate-pulse bg-red-500'
                              : msg.status === 'error' || msg.role === 'error'
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                          }`}
                        />
                      </div>

                      <div
                        className={`min-w-0 flex-1 overflow-hidden rounded-2xl rounded-tl-md border ${
                          msg.role === 'error'
                            ? 'border-red-200 bg-red-50/30'
                            : 'border-[#eaecef] bg-white shadow-2xs'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-[#f1f1f3] bg-[#fafafa] px-3.5 py-1.5">
                          <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
                            <span className="font-semibold text-[#111827]">{member.nickname}</span>
                            {msg.status === 'running' && (
                              <span className="inline-flex items-center gap-1 text-red-600 font-medium">
                                <Loader2 className="h-3 w-3 animate-spin" />
                                执行中
                              </span>
                            )}
                            {msg.status === 'done' && (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                            )}
                            {(msg.status === 'error' || msg.role === 'error') && (
                              <XCircle className="h-3.5 w-3.5 text-red-500" />
                            )}
                            {msg.worktreeBranch && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-[#ececef] px-1.5 py-0.5 font-mono text-[10px] text-[#52525b]">
                                <GitBranch className="h-2.5 w-2.5" />
                                {msg.worktreeBranch}
                              </span>
                            )}
                            <span className="font-mono text-[10px] text-[#a1a1aa]">
                              {new Date(msg.createdAt).toLocaleTimeString()}
                            </span>
                          </div>

                          <div className="flex shrink-0 items-center gap-1">
                            {hasExtra && (
                              <button
                                type="button"
                                onClick={() =>
                                  setRawVisibleMap((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                                }
                                className="rounded px-1.5 py-0.5 text-[10.5px] text-[#71717a] hover:bg-[#ececef] hover:text-[#111827]"
                              >
                                {showRaw ? '精简视图' : '完整终端日志'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleCopy(msg.id, displayedText)}
                              className="rounded p-1 text-[#71717a] hover:bg-[#ececef] hover:text-[#111827]"
                              title="复制内容"
                            >
                              {copiedId === msg.id ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                            </button>
                            {msg.status === 'running' && msg.taskId && (
                              <button
                                type="button"
                                onClick={() => void onCancelTask(msg.taskId!)}
                                className="inline-flex items-center gap-1 rounded bg-red-600 px-2 py-0.5 text-[10.5px] font-semibold text-white hover:bg-red-700"
                              >
                                <Square className="h-2.5 w-2.5 fill-current" />
                                停止
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="px-3.5 py-2.5">
                          <div
                            className={`whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-[#18181b] ${
                              showRaw ? 'font-mono text-[11.5px]' : ''
                            }`}
                          >
                            {displayedText || '（等待输出...）'}
                          </div>
                          {msg.diffStat && (
                            <details className="mt-2.5 rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-2 text-[11px]">
                              <summary className="cursor-pointer font-semibold text-[#52525b]">
                                <FileText className="mr-1 inline h-3 w-3" />
                                Git 变更摘要
                              </summary>
                              <pre className="mt-1.5 overflow-x-auto font-mono text-[10.5px] text-[#3f3f46]">
                                {msg.diffStat}
                              </pre>
                            </details>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div ref={bottomRef} />
              </div>
            )}
          </div>

          {/* Direct Chat Composer */}
          {member.kind === 'cli' && (
            <form
              onSubmit={(e) => void handleSendDirect(e)}
              className="shrink-0 bg-gradient-to-t from-[#f8f9fb] via-[#f8f9fb] to-transparent px-4 pt-2 pb-4"
            >
              <div className="rounded-2xl border border-[#dce0e8] bg-white shadow-composer transition-all focus-within:border-[#0f172a] focus-within:shadow-composer-focus">
                <textarea
                  rows={2}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendDirect();
                    }
                  }}
                  placeholder={`直接向 ${member.nickname} 补充要求或追问（Enter 发送，Shift+Enter 换行）...`}
                  className="w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[13px] text-[#0f172a] placeholder:text-[#94a3b8] focus:outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 pb-2.5">
                  <div className="flex items-center gap-2 text-[11px] text-[#64748b]">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
                      <input
                        type="checkbox"
                        checked={useWorktree}
                        onChange={(e) => setUseWorktree(e.target.checked)}
                        className="rounded border-[#cbd5e1] accent-[#0f172a]"
                      />
                      <span>Worktree 隔离</span>
                    </label>
                    <span className="text-[#cbd5e1]">·</span>
                    <span className="truncate">
                      {hasDmHistory
                        ? '已同步至左侧「私聊」'
                        : '仅查看不入左侧「私聊」，发消息后自动归入「私聊」'}
                    </span>
                  </div>
                  <button
                    type="submit"
                    disabled={!prompt.trim() || sending}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f172a] px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-2xs transition-colors hover:bg-[#1e293b] disabled:opacity-35"
                  >
                    {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUp className="h-3.5 w-3.5" />}
                    发送
                  </button>
                </div>
              </div>
            </form>
          )}
        </>
      )}

      {/* Tab 2: Visual Diff & Hidden Git Checkpoints + Inline Review Comments */}
      {tab === 'diff' && (
        <DiffReviewPanel
          projectId={project?.id}
          agentId={memberCliId}
          cwd={project?.repoPath}
          onSendReviewComments={
            member.kind === 'cli'
              ? async (compiledPrompt) => {
                  const res = await window.fmc.orgSendMemberProcessMessage({
                    memberId: member.id,
                    projectId: project?.id,
                    groupId,
                    sessionId: activeSessionId || undefined,
                    content: compiledPrompt,
                    useWorktree
                  });
                  onStateChange(res.state);
                  setTab('process');
                }
              : undefined
          }
        />
      )}

      {/* Tab 3: Structured Tasks & Diff */}
      {tab === 'tasks' && (
        <div className="flex min-h-0 flex-1">
          <div className="w-56 shrink-0 overflow-y-auto border-r border-[#eaecef] bg-[#fafafa] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between px-1 pb-1 text-[11px] font-medium text-[#71717a]">
              <span>历史执行任务</span>
              <button
                type="button"
                onClick={() => void refreshTasks()}
                className="rounded p-1 hover:bg-[#ececef] hover:text-[#111827]"
                title="刷新任务流"
              >
                <RefreshCw className={`h-3 w-3 ${loadingTasks ? 'animate-spin' : ''}`} />
              </button>
            </div>
            {tasks.length === 0 ? (
              <div className="p-4 text-center text-[12px] text-[#8a8f98]">暂无任务执行记录</div>
            ) : (
              tasks.map((t) => (
                <button
                  key={t.taskId}
                  type="button"
                  onClick={() => setSelectedTaskId(t.taskId)}
                  className={`w-full rounded-xl border p-2 text-left transition-colors ${
                    activeTask?.taskId === t.taskId
                      ? 'border-[#18181b] bg-[#18181b] text-white'
                      : 'border-[#e4e4e7] bg-white text-[#18181b] hover:bg-[#f4f4f5]'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-semibold">
                    <span className="truncate">{t.model || t.agentId}</span>
                    <span className={t.status === 'running' ? 'text-red-400' : 'text-emerald-400'}>
                      {t.status === 'running' ? '运行中' : t.status === 'done' ? '完成' : t.status}
                    </span>
                  </div>
                  <div
                    className={`mt-1 truncate text-[10.5px] ${
                      activeTask?.taskId === t.taskId ? 'text-zinc-300' : 'text-[#71717a]'
                    }`}
                  >
                    {(t.prompt || '').slice(0, 60)}
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
            {!activeTask ? (
              <div className="flex h-full items-center justify-center text-[12.5px] text-[#8a8f98]">
                选择左侧任务查看完整指令、改动文件与终端日志
              </div>
            ) : (
              <>
                <div className="rounded-2xl border border-[#eaecef] bg-[#fafafa] p-3 text-[12px] space-y-1">
                  <div className="font-semibold text-[#111827]">接收指令 & 工作目录</div>
                  <div className="font-mono text-[11px] text-[#71717a]">{activeTask.cwd}</div>
                  <div className="whitespace-pre-wrap text-[#3f3f46]">{(activeTask.prompt || '').slice(0, 1400)}</div>
                </div>
                {activeTask.changedFiles && activeTask.changedFiles.length > 0 && (
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3 text-[12px]">
                    <div className="mb-1.5 font-semibold text-emerald-900">
                      产出 / 修改文件 ({activeTask.changedFiles.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeTask.changedFiles.map((f) => (
                        <span
                          key={f.relPath}
                          className="rounded-lg border border-emerald-200 bg-white px-2 py-0.5 font-mono text-[11px] text-emerald-900"
                        >
                          {f.relPath}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {activeTask.diffStat && (
                  <pre className="overflow-x-auto rounded-2xl border border-[#e4e4e7] bg-[#fafafa] p-3 font-mono text-[11px] text-[#3f3f46]">
                    {activeTask.diffStat}
                  </pre>
                )}
                <div className="rounded-2xl bg-[#18181b] p-3.5 font-mono text-[11.5px] text-zinc-100">
                  <div className="mb-2 flex items-center gap-2 border-b border-white/10 pb-1.5 text-zinc-400">
                    <Terminal className="h-3.5 w-3.5" />
                    <span>CLI 完整输出</span>
                  </div>
                  <pre className="max-h-[340px] overflow-y-auto whitespace-pre-wrap break-words">
                    {activeTask.output || '（等待终端输出...）'}
                  </pre>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Role & Model Configuration */}
      {tab === 'role' && (
        <div className="flex-1 overflow-y-auto p-5 max-w-2xl space-y-4 text-[12.5px]">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11.5px] font-semibold text-[#52525b]">职责昵称</label>
              <input
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                className="w-full rounded-xl border border-[#e4e4e7] px-3 py-2 text-[12.5px]"
              />
            </div>

            {member.kind === 'cli' && (
              <div>
                <label className="mb-1 block text-[11.5px] font-semibold text-[#52525b]">CLI 引擎</label>
                <select
                  value={cliId}
                  onChange={(e) => {
                    const c = clis.find((x) => x.id === e.target.value);
                    setCliId(e.target.value);
                    setModel(c?.config.defaultModel || c?.models[0] || '');
                  }}
                  className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[12.5px]"
                >
                  {clis.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.installed ? '' : '(未安装)'}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {member.kind === 'cli' && (
              <div>
                <label className="mb-1 block text-[11.5px] font-semibold text-[#52525b]">绑定模型</label>
                <input
                  list="member-process-model-options"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="选择或输入模型名"
                  className="w-full rounded-xl border border-[#e4e4e7] px-3 py-2 font-mono text-[12px]"
                />
                <datalist id="member-process-model-options">
                  {modelOptions.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </div>
            )}

            <div>
              <label className="mb-1 block text-[11.5px] font-semibold text-[#52525b]">思考强度 (Effort)</label>
              <select
                value={effort}
                onChange={(e) => setEffort(e.target.value as ReasoningEffort)}
                className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[12.5px]"
              >
                <option value="default">跟随默认</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="xhigh">Max</option>
              </select>
            </div>

            {member.kind === 'cli' && (
              <>
                <div>
                  <label className="mb-1 block text-[11.5px] font-semibold text-[#52525b]">所属部门</label>
                  <select
                    value={departmentId}
                    onChange={(e) => setDepartmentId(e.target.value)}
                    className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[12.5px]"
                  >
                    <option value="">无部门（独立员工）</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-2 pt-5">
                  <input
                    id="mpw-is-lead"
                    type="checkbox"
                    checked={isLead}
                    onChange={(e) => setIsLead(e.target.checked)}
                  />
                  <label htmlFor="mpw-is-lead" className="text-[12px] font-medium text-[#18181b]">
                    设为部门主管（自动在部门群派活汇总）
                  </label>
                </div>
              </>
            )}
          </div>

          <div>
            <label className="mb-1 block text-[11.5px] font-semibold text-[#52525b]">岗位职能与职责说明</label>
            <textarea
              rows={4}
              value={persona}
              onChange={(e) => setPersona(e.target.value)}
              className="w-full rounded-xl border border-[#e4e4e7] px-3 py-2 text-[12.5px]"
            />
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              disabled={savingRole}
              onClick={() => void handleSaveRole()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181b] px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-[#27272a]"
            >
              <Save className="h-3.5 w-3.5" />
              {savingRole ? '保存中...' : '保存角色设置'}
            </button>
            {savedTip && <span className="text-[12px] text-emerald-700">{savedTip}</span>}
          </div>
        </div>
      )}
    </div>
  );
};
