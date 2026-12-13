import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Building2,
  Check,
  Clock,
  Copy,
  Crown,
  ExternalLink,
  FileCode2,
  FileText,
  FolderOpen,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  RefreshCw,
  Reply,
  Send,
  Share2,
  Sparkles,
  UserMinus,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import {
  DetectedCli,
  ExternalProgressDelta,
  FmcState,
  OrgChatGroup,
  OrgChatMessage,
  OrgDecisionMode,
  OrgMember,
  OrgSharedFile,
  WorkspaceStatusInfo
} from '../types';
import {
  formatOrgMemberDisplay,
  OrgGroupMosaicAvatar,
  OrgMemberAvatar,
  parseInlineAndMultilineOptions
} from './OrgAvatar';
import { ProjectBrainModal } from './ProjectBrainModal';
import { RosterConfirmCard } from './RosterConfirmCard';
import { formatShortResetCountdown } from './QuotaMeterPills';

interface GroupChatViewProps {
  groupId: string;
  state: FmcState;
  clis: DetectedCli[];
  isPopout?: boolean;
  onStateChange: (next: FmcState) => void;
  onSelectGroup: (group: OrgChatGroup) => void;
  onOpenMemberProcess: (memberId: string, projectId?: string, groupId?: string) => void;
  onPopoutGroup?: (group: OrgChatGroup) => void;
  onOpenDepartments: () => void;
}

export const GroupChatView: React.FC<GroupChatViewProps> = ({
  groupId,
  state,
  clis,
  isPopout = false,
  onStateChange,
  onSelectGroup,
  onOpenMemberProcess,
  onPopoutGroup,
  onOpenDepartments
}) => {
  const group = (state.orgGroups || []).find((g) => g.id === groupId);
  const allMembers = state.orgMembers || [];
  const memberMap = useMemo(() => new Map(allMembers.map((m) => [m.id, m])), [allMembers]);
  const groupMembers = useMemo(
    () => (group ? group.memberIds.map((id) => memberMap.get(id)).filter((x): x is OrgMember => Boolean(x)) : []),
    [group, memberMap]
  );
  const messages = useMemo(
    () => (state.orgMessages || []).filter((m) => m.groupId === groupId),
    [state.orgMessages, groupId]
  );
  const sharedFiles = useMemo(
    () => (state.orgSharedFiles || []).filter((f) => f.groupId === groupId),
    [state.orgSharedFiles, groupId]
  );
  const pendingQuotaResumes = useMemo(
    () => (state.orgPendingQuotaResumes || []).filter((r) => r.groupId === groupId && r.status === 'waiting'),
    [state.orgPendingQuotaResumes, groupId]
  );
  const [busyResumeId, setBusyResumeId] = useState('');

  const handleRunQuotaResumeNow = async (resumeId: string) => {
    setBusyResumeId(resumeId);
    try {
      const res = await window.fmc.orgRunQuotaResumeNow(resumeId);
      if (res.state) onStateChange(res.state);
    } finally {
      setBusyResumeId('');
    }
  };

  const handleCancelQuotaResume = async (resumeId: string) => {
    setBusyResumeId(resumeId);
    try {
      const res = await window.fmc.orgCancelQuotaResume(resumeId);
      if (res.state) onStateChange(res.state);
    } finally {
      setBusyResumeId('');
    }
  };

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTarget, setReplyTarget] = useState<OrgChatMessage | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightWidth, setRightWidth] = useState(308);
  const [rightTab, setRightTab] = useState<'status' | 'files' | 'org'>('status');
  const [copiedId, setCopiedId] = useState('');
  const [readingFile, setReadingFile] = useState<{ file: OrgSharedFile; content: string } | null>(null);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteCliId, setInviteCliId] = useState<string>('');
  const [inviteNickname, setInviteNickname] = useState('');
  const [inviteModel, setInviteModel] = useState('');
  const [invitePersona, setInvitePersona] = useState('');
  const [inviteAsLead, setInviteAsLead] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [showGuestModal, setShowGuestModal] = useState(false);
  const [guestLink, setGuestLink] = useState<import('../types').GuestShareLinkInfo | null>(null);
  const [guestCopied, setGuestCopied] = useState(false);
  const [showBrainModal, setShowBrainModal] = useState(false);
  const [externalDelta, setExternalDelta] = useState<ExternalProgressDelta | null>(null);
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceStatusInfo | null>(null);
  const [dismissedDeltaKey, setDismissedDeltaKey] = useState('');
  const [syncingDelta, setSyncingDelta] = useState(false);

  // Lightweight background check for Project Brain workspace status & external CLI/GUI changes
  useEffect(() => {
    if (!group || group.kind !== 'project' || !group.projectId) {
      setExternalDelta(null);
      setWorkspaceStatus(null);
      return;
    }
    let cancelled = false;
    const pid = group.projectId;
    void Promise.all([
      window.fmc.getProjectBrain(pid).catch(() => null),
      window.fmc.detectProjectExternalDelta(pid).catch(() => null)
    ]).then(([snap, delta]) => {
      if (cancelled) return;
      setWorkspaceStatus(snap?.workspaceStatus || null);
      setExternalDelta(delta);
    });
    return () => {
      cancelled = true;
    };
  }, [group?.id, group?.projectId, group?.repoPath]);

  const handleQuickSyncExternal = async () => {
    if (!group?.projectId || syncingDelta) return;
    setSyncingDelta(true);
    try {
      const res = await window.fmc.syncProjectExternalDelta(group.projectId, { includeNewSessions: true });
      if (res) {
        setWorkspaceStatus(res.snapshot.workspaceStatus);
        setExternalDelta(await window.fmc.detectProjectExternalDelta(group.projectId).catch(() => null));
      }
    } finally {
      setSyncingDelta(false);
    }
  };

  const openGuestShareModal = async () => {
    if (!group) return;
    setShowGuestModal(true);
    setGuestCopied(false);
    try {
      const existing = await window.fmc.getGuestLink(group.id);
      setGuestLink(existing);
    } catch {
      setGuestLink(null);
    }
  };

  const departmentsMap = useMemo(
    () => new Map((state.orgDepartments || []).map((d) => [d.id, d])),
    [state.orgDepartments]
  );

  // Per-member CLI analysis process summary for this project
  const memberProcessStats = useMemo(() => {
    const map = new Map<string, { msgCount: number; sessionCount: number; latestSnippet: string; running: boolean }>();
    const targetProjId = group?.projectId || 'proj-default';
    for (const m of groupMembers) {
      if (m.kind !== 'cli' || !m.cliId) continue;
      const cliMsgs = (state.messages || []).filter(
        (msg) => msg.projectId === targetProjId && msg.agentId === m.cliId
      );
      const cliSessions = (state.sessions || []).filter(
        (s) => s.projectId === targetProjId && s.cliId === m.cliId
      );
      const latest = cliMsgs[cliMsgs.length - 1];
      const snippet = latest
        ? (latest.content || '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l && !/^warning:/i.test(l) && !/^session id:/i.test(l))
            ?.slice(0, 48) || ''
        : '';
      map.set(m.id, {
        msgCount: cliMsgs.length,
        sessionCount: cliSessions.length,
        latestSnippet: snippet,
        running: cliMsgs.some((x) => x.status === 'running')
      });
    }
    return map;
  }, [group?.projectId, groupMembers, state.messages, state.sessions]);

  const invitableExistingMembers = useMemo(() => {
    if (!group) return [];
    const currentSet = new Set(group.memberIds);
    return allMembers.filter((m) => m.kind === 'cli' && !currentSet.has(m.id));
  }, [allMembers, group]);

  const openInvitePicker = () => {
    const first = clis.find((c) => c.installed && c.config.enabled) || clis[0];
    setInviteCliId(first?.id || 'codex');
    setInviteModel(first?.config.defaultModel || first?.models[0] || '');
    setInviteNickname('');
    setInvitePersona('');
    setInviteAsLead(false);
    setShowInviteModal(true);
  };

  const handleOpenMemberWindow = (m: OrgMember) => {
    if (m.kind === 'user') return;
    if (m.kind === 'muse') {
      void window.fmc.openPopoutWindow({ kind: 'muse', title: 'Muse 总管 — MuseDeck' });
      return;
    }
    onOpenMemberProcess(m.id, group?.projectId || 'proj-default', group?.id);
  };

  const handleInviteExisting = async (memberId: string) => {
    if (!group || inviting) return;
    setInviting(true);
    try {
      const res = await window.fmc.orgAddMemberToGroup(group.id, { memberId });
      onStateChange(res.state);
    } finally {
      setInviting(false);
    }
  };

  const handleInviteNewCli = async () => {
    if (!group || !inviteCliId || inviting) return;
    setInviting(true);
    try {
      const res = await window.fmc.orgAddMemberToGroup(group.id, {
        cliId: inviteCliId,
        nickname: inviteNickname.trim() || undefined,
        model: inviteModel.trim() || undefined,
        persona: invitePersona.trim() || undefined,
        makeDepartmentLead: group.kind === 'department' ? inviteAsLead : false
      });
      onStateChange(res.state);
      setShowInviteModal(false);
    } finally {
      setInviting(false);
    }
  };

  const handleRemoveMember = async (m: OrgMember) => {
    if (!group || m.kind !== 'cli') return;
    const ok = window.confirm(`确定将「${formatOrgMemberDisplay(m)}」移出「${group.name}」吗？`);
    if (!ok) return;
    const res = await window.fmc.orgRemoveMemberFromGroup(group.id, m.id);
    onStateChange(res.state);
  };

  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const draggingRight = useRef(false);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, groupId]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRight.current) return;
      setRightWidth(Math.max(250, Math.min(460, window.innerWidth - e.clientX)));
    };
    const onUp = () => {
      draggingRight.current = false;
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return groupMembers.filter((m) => {
      if (m.kind === 'user') return false;
      const disp = formatOrgMemberDisplay(m).toLowerCase();
      return !q || disp.includes(q) || m.nickname.toLowerCase().includes(q) || (m.cliId || '').includes(q);
    });
  }, [mentionQuery, groupMembers]);

  const handleDraftChange = (val: string) => {
    setDraft(val);
    const cursor = textareaRef.current?.selectionStart ?? val.length;
    const match = val.slice(0, cursor).match(/@([^\s@]*)$/);
    setMentionQuery(match ? match[1] : null);
  };

  const insertMention = (m: OrgMember) => {
    const disp = formatOrgMemberDisplay(m);
    const cursor = textareaRef.current?.selectionStart ?? draft.length;
    const before = draft.slice(0, cursor).replace(/@([^\s@]*)$/, `@${disp} `);
    setDraft(before + draft.slice(cursor));
    setMentionQuery(null);
    textareaRef.current?.focus();
  };

  const handleSend = async (override?: string) => {
    const content = (override ?? draft).trim();
    if (!content || !group || sending) return;
    setSending(true);
    try {
      const res = await window.fmc.orgSendGroupMessage({
        groupId: group.id,
        content,
        replyToMessageId: replyTarget?.id
      });
      onStateChange(res.state);
      if (!override) setDraft('');
      setReplyTarget(null);
      setMentionQuery(null);
    } finally {
      setSending(false);
    }
  };

  const handleOpenFile = async (f: OrgSharedFile) => {
    const res = await window.fmc.orgReadSharedFile(f.id);
    if (res.ok && res.content !== undefined) {
      setReadingFile({ file: f, content: res.content });
    }
  };

  const handleAddLocalFileToGroup = async () => {
    if (!group) return;
    const picked = await window.fmc.pickFile({ title: '选择要共享到群文件中心的文档或资料' });
    if (!picked) return;
    const title = picked.split(/[\\/]/).pop() || '共享文件';
    const kind: OrgSharedFile['kind'] = /\.html?$/i.test(title)
      ? 'space'
      : /\.(md|txt)$/i.test(title)
        ? 'markdown'
        : 'artifact';
    const res = await window.fmc.orgShareFileToGroup({ groupId: group.id, kind, title, filePath: picked });
    onStateChange(res.state);
  };

  if (!group) {
    return (
      <div className="flex flex-1 items-center justify-center text-[13px] text-[#8a8f98]">
        请在左侧选择一个项目群或部门群
      </div>
    );
  }

  return (
    <div className="flex h-full flex-1 overflow-hidden bg-white text-[#0f172a]">
      {/* Center Group IM Area */}
      <div className="flex min-w-0 flex-1 flex-col bg-[#f8f9fb]">
        {/* Translucent Crisp Header */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[#e5e7ee] bg-white/95 px-4 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-3">
            {group.kind === 'member_dm' ? (
              <OrgMemberAvatar
                member={groupMembers.find((m) => m.kind === 'cli')}
                muse={state.muse}
                clis={clis}
                size="sm"
              />
            ) : (
              <OrgGroupMosaicAvatar members={groupMembers} muse={state.muse} clis={clis} size="md" />
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-[14.5px] font-bold tracking-tight text-[#0f172a]">{group.name}</h2>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                    group.projectId === 'proj-default'
                      ? 'bg-gradient-to-r from-[#1e293b] to-[#0f172a] text-amber-200'
                      : group.kind === 'department'
                        ? 'bg-violet-50 text-violet-700 ring-1 ring-violet-200/70'
                        : group.kind === 'member_dm'
                          ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70'
                          : 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/70'
                  }`}
                >
                  {group.projectId === 'proj-default'
                    ? `公司大群 · ${groupMembers.length} 人`
                    : group.kind === 'department'
                      ? `部门群 · ${groupMembers.length} 人`
                      : group.kind === 'member_dm'
                        ? '私聊'
                        : `${groupMembers.length} 人项目群`}
                </span>
                {group.kind === 'project' && workspaceStatus && (
                  <span
                    title={workspaceStatus.detail}
                    className={`hidden shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium xl:inline-flex ${
                      workspaceStatus.state === 'conflict'
                        ? 'bg-red-50 text-red-700'
                        : workspaceStatus.state === 'parallel_worktrees'
                          ? 'bg-violet-50 text-violet-700'
                          : workspaceStatus.state === 'musedeck_busy'
                            ? 'bg-blue-50 text-blue-700'
                            : workspaceStatus.state === 'external_changes'
                              ? 'bg-amber-50 text-amber-700'
                              : 'bg-emerald-50 text-emerald-700'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        workspaceStatus.state === 'conflict'
                          ? 'bg-red-500'
                          : workspaceStatus.state === 'parallel_worktrees'
                            ? 'bg-violet-500'
                            : workspaceStatus.state === 'musedeck_busy'
                              ? 'bg-blue-500'
                              : workspaceStatus.state === 'external_changes'
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                      }`}
                    />
                    {workspaceStatus.label}
                  </span>
                )}
              </div>
              <div className="truncate text-[11px] text-[#64748b]">
                {group.kind === 'department'
                  ? '部门群用于管理部门员工与选择员工私聊 · 双击成员可独立小窗查看分析过程'
                  : group.kind === 'member_dm'
                    ? '老板与成员的独立私聊窗口 · 支持独立弹窗并行查看'
                    : '双击右侧成员或头像弹出独立小窗查看 CLI 分析过程 · 输入 @ 可直接指派成员'}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div className="mr-1 hidden items-center -space-x-1.5 xl:flex">
              {groupMembers
                .filter((m) => m.kind !== 'user')
                .slice(0, 6)
                .map((m) => (
                  <div key={m.id} className="rounded-full ring-2 ring-white transition-transform hover:z-10 hover:scale-105">
                    <OrgMemberAvatar
                      member={m}
                      muse={state.muse}
                      clis={clis}
                      size="xs"
                      onDoubleClick={() => handleOpenMemberWindow(m)}
                    />
                  </div>
                ))}
            </div>
            {group.kind !== 'member_dm' && (
              <>
                {group.kind === 'project' && group.projectId && (
                  <button
                    type="button"
                    onClick={() => setShowBrainModal(true)}
                    className="relative inline-flex h-8 items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 px-2.5 text-[11.5px] font-semibold text-indigo-700 shadow-2xs transition-colors hover:bg-indigo-100/80"
                    title="打开完整项目知识库（9 份核心档案、多会话绑定、企业治理与验收、外部同步）"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">项目知识库</span>
                    {externalDelta?.hasChanges && (
                      <span className="h-2 w-2 rounded-full bg-amber-500" title="检测到外部开发新进度" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void openGuestShareModal()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#e2e5ec] bg-white px-2.5 text-[11.5px] font-medium text-[#475569] shadow-2xs transition-colors hover:border-[#cbd5e1] hover:bg-[#f8fafc] hover:text-[#0f172a]"
                  title="生成 24 小时访客只读分享链接（仅查看本群进度，不可操作）"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  <span className="hidden lg:inline">访客分享</span>
                </button>
                <button
                  type="button"
                  onClick={openInvitePicker}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[#0f172a] px-2.5 text-[11.5px] font-semibold text-white shadow-2xs transition-colors hover:bg-[#1e293b]"
                  title={group.kind === 'department' ? '向本部门添加或拉入员工' : '拉员工或部门主管进群'}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{group.kind === 'department' ? '添加员工' : '拉员工进群'}</span>
                </button>
              </>
            )}
            {!isPopout && (
              <button
                type="button"
                onClick={() => {
                  if (onPopoutGroup) {
                    onPopoutGroup(group);
                  } else {
                    void window.fmc.openPopoutWindow({
                      kind: 'group',
                      groupId: group.id,
                      title: `${group.name} — MuseDeck`
                    });
                  }
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#e2e5ec] bg-white px-2.5 text-[11.5px] font-medium text-[#475569] shadow-2xs transition-colors hover:border-[#cbd5e1] hover:bg-[#f8fafc] hover:text-[#0f172a]"
                title="在独立窗口中打开此聊天（可同时打开多个群观察联动）"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span className="hidden md:inline">独立窗口</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setRightOpen((v) => !v)}
              className={`flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
                rightOpen
                  ? 'border-[#e2e5ec] bg-[#f4f5f7] text-[#0f172a]'
                  : 'border-transparent text-[#64748b] hover:bg-[#f1f5f9] hover:text-[#0f172a]'
              }`}
              title={rightOpen ? '收起右栏' : '展开右栏'}
            >
              {rightOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {/* External CLI/GUI Progress Auto-Discovery Banner */}
        {group.kind === 'project' &&
          group.projectId &&
          externalDelta?.hasChanges &&
          (externalDelta.updatedSessions.length > 0 ||
            externalDelta.newSessions.length > 0 ||
            externalDelta.gitNewCommits.length > 0) &&
          dismissedDeltaKey !== `${group.projectId}::${externalDelta.checkedAt.slice(0, 13)}` && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/90 px-4 py-2 text-[11.5px] text-amber-900">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold">🔔 检测到外部客户端开发进度：</span>
                {externalDelta.updatedSessions.slice(0, 2).map((u) => (
                  <span key={u.bindingId} className="rounded bg-white/85 px-1.5 py-0.5 text-[11px]">
                    {u.provider} +{u.newMessages} 条
                  </span>
                ))}
                {externalDelta.newSessions.length > 0 && (
                  <span className="rounded bg-white/85 px-1.5 py-0.5 text-[11px]">
                    新会话 {externalDelta.newSessions.length} 个
                  </span>
                )}
                {externalDelta.gitNewCommits.length > 0 && (
                  <span className="rounded bg-white/85 px-1.5 py-0.5 text-[11px]">
                    Git +{externalDelta.gitNewCommits.length} 提交
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={syncingDelta}
                  onClick={() => void handleQuickSyncExternal()}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${syncingDelta ? 'animate-spin' : ''}`} />
                  同步并更新档案
                </button>
                <button
                  type="button"
                  onClick={() => setShowBrainModal(true)}
                  className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100/50"
                >
                  查看知识库
                </button>
                <button
                  type="button"
                  onClick={() => setDismissedDeltaKey(`${group.projectId}::${externalDelta.checkedAt.slice(0, 13)}`)}
                  className="rounded p-1 text-amber-700 hover:bg-amber-200/50"
                  title="暂不处理"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

        {/* Message Stream */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
          {messages.length === 0 ? (
            <div className="mx-auto flex max-w-md flex-col items-center justify-center py-20 text-center">
              <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#1e293b] to-[#0f172a] text-amber-300 shadow-card ring-4 ring-slate-900/[0.04]">
                <Sparkles className="h-6 w-6" />
              </div>
              <div className="text-[15.5px] font-bold tracking-tight text-[#0f172a]">欢迎来到「{group.name}」</div>
              <p className="mt-2 text-[12.5px] leading-relaxed text-[#64748b]">
                直接发任务将由 <span className="font-semibold text-[#0f172a]">Muse总管</span> 评估并弹出成员确认卡；输入{' '}
                <kbd className="rounded-md border border-[#dde1ea] bg-white px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#0f172a] shadow-2xs">
                  @
                </kbd>{' '}
                可直接点名任意 CLI 成员或部门主管执行。
              </p>
            </div>
          ) : (
            messages.map((msg, idx) => {
              if (msg.kind === 'system') {
                return (
                  <div key={msg.id} className="flex justify-center">
                    <span className="rounded-full border border-[#e5e7ee] bg-white/80 px-3 py-1 text-[11px] text-[#64748b] shadow-2xs">
                      {msg.content}
                    </span>
                  </div>
                );
              }
              const isUser = msg.senderKind === 'user';
              const sender = memberMap.get(msg.senderId);
              const questions = msg.senderKind !== 'user' ? parseInlineAndMultilineOptions(msg.content) : [];
              const showOptions = questions.length > 0 && idx >= messages.length - 4;
              const attachedFiles = (msg.sharedFileIds || [])
                .map((fid) => sharedFiles.find((f) => f.id === fid))
                .filter((x): x is OrgSharedFile => Boolean(x));

              return (
                <div key={msg.id} className={`group flex items-start gap-2.5 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
                  <OrgMemberAvatar
                    member={sender}
                    muse={state.muse}
                    clis={clis}
                    size="sm"
                    onDoubleClick={() => sender && handleOpenMemberWindow(sender)}
                  />

                  <div className={`flex max-w-[82%] min-w-0 flex-col ${isUser ? 'items-end' : 'items-start'}`}>
                    <div className={`mb-1 flex items-center gap-2 px-0.5 text-[11px] ${isUser ? 'flex-row-reverse' : ''}`}>
                      <span
                        onDoubleClick={() => sender && handleOpenMemberWindow(sender)}
                        className="cursor-pointer font-semibold text-[#334155] hover:text-[#0f172a] hover:underline"
                      >
                        {msg.senderName}
                      </span>
                      {msg.kind === 'dispatch' && (
                        <span className="rounded-md bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-sky-200/70">派单</span>
                      )}
                      {msg.kind === 'ack' && (
                        <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200/70">接单</span>
                      )}
                      {msg.kind === 'report' && (
                        <span className="rounded-md bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700 ring-1 ring-violet-200/70">验收汇报</span>
                      )}
                      <span className="font-mono text-[10px] text-[#94a3b8] tabular-nums">
                        {new Date(msg.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                      </span>

                      <div className="flex items-center gap-0.5 rounded-lg border border-[#e5e7ee] bg-white px-0.5 py-0.5 opacity-0 shadow-2xs transition-opacity group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => {
                            setReplyTarget(msg);
                            textareaRef.current?.focus();
                          }}
                          className="rounded-md p-1 text-[#64748b] hover:bg-[#f1f5f9] hover:text-[#0f172a]"
                          title="引用回复此消息"
                        >
                          <Reply className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(msg.content);
                            setCopiedId(msg.id);
                            setTimeout(() => setCopiedId(''), 1500);
                          }}
                          className="rounded-md p-1 text-[#64748b] hover:bg-[#f1f5f9] hover:text-[#0f172a]"
                          title="复制消息"
                        >
                          {copiedId === msg.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                        </button>
                      </div>
                    </div>

                    <div
                      className={`rounded-2xl px-4 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                        isUser
                          ? 'rounded-tr-sm bg-gradient-to-br from-[#1e2433] to-[#111520] text-white shadow-card'
                          : 'rounded-tl-sm border border-[#e5e7ee] bg-white text-[#0f172a] shadow-bubble'
                      }`}
                    >
                      {msg.replyToSnippet && (
                        <div
                          className={`mb-2 rounded-r border-l-2 pl-2.5 py-1 text-[11px] ${
                            isUser ? 'border-zinc-500 bg-white/10 text-zinc-300' : 'border-zinc-300 bg-[#fafafa] text-[#71717a]'
                          }`}
                        >
                          <div className="font-semibold">{msg.replyToSenderName}</div>
                          <div className="truncate">{msg.replyToSnippet}</div>
                        </div>
                      )}

                      <div>{msg.content}</div>

                      {attachedFiles.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {attachedFiles.map((f) => (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => void handleOpenFile(f)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-[#e4e4e7] bg-[#fafafa] px-2.5 py-1 text-[11.5px] font-medium text-[#18181b] hover:bg-[#f0f0f2]"
                            >
                              <FileText className="h-3.5 w-3.5 text-indigo-600" />
                              <span className="max-w-[180px] truncate">{f.title}</span>
                            </button>
                          ))}
                        </div>
                      )}

                      {msg.taskId && sender && (
                        <div className="mt-2 border-t border-[#f4f4f5] pt-1.5">
                          <button
                            type="button"
                            onClick={() => handleOpenMemberWindow(sender)}
                            className="text-[11px] font-medium text-indigo-600 hover:underline"
                          >
                            独立小窗查看 {sender.nickname} 完整分析过程与对话 →
                          </button>
                        </div>
                      )}

                      {msg.rosterProposal && (
                        <div className="mt-2.5">
                          <RosterConfirmCard
                            state={state}
                            clis={clis}
                            proposal={msg.rosterProposal}
                            sourceGroupId={group.id}
                            messageId={msg.id}
                            onConfirmed={(g, nextState) => {
                              onStateChange(nextState);
                              onSelectGroup(g);
                            }}
                          />
                        </div>
                      )}
                    </div>

                    {showOptions && (
                      <div className="mt-2 w-full space-y-1.5">
                        {questions.map((q) => (
                          <div key={q.id} className="rounded-xl border border-[#e4e4e7] bg-white p-2.5 space-y-1.5">
                            <div className="text-[11px] font-medium text-[#52525b]">{q.prompt}</div>
                            <div className="flex flex-wrap gap-1.5">
                              {q.options.map((opt) => (
                                <button
                                  key={opt.key}
                                  type="button"
                                  onClick={() => void handleSend(`${opt.key}. ${opt.label}`)}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#e4e4e7] bg-[#fafafa] px-2.5 py-1.5 text-left text-[12px] text-[#18181b] hover:border-[#18181b] hover:bg-white"
                                >
                                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-[#18181b] font-mono text-[10.5px] font-bold text-white">
                                    {opt.key}
                                  </span>
                                  <span>{opt.label}</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
          <div ref={endRef} />
        </div>

        {/* Floating Elevated Composer */}
        <div className="relative shrink-0 bg-gradient-to-t from-[#f8f9fb] via-[#f8f9fb] to-transparent px-4 pt-2 pb-4">
          {pendingQuotaResumes.length > 0 && (
            <div className="mb-2 space-y-1.5">
              {pendingQuotaResumes.map((rec) => {
                const cd = formatShortResetCountdown(rec.resumeAt);
                const clockStr = new Date(rec.resumeAt).toLocaleTimeString('zh-CN', {
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false
                });
                const isBusy = busyResumeId === rec.id;
                return (
                  <div
                    key={rec.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/90 bg-amber-50/90 px-3 py-2 text-[12px] text-amber-950 shadow-2xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Clock className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                      <div className="min-w-0">
                        <span className="font-semibold">Muse 自动续跑已排程</span>
                        <span className="mx-1.5 text-amber-700">·</span>
                        <span>
                          待 <b>{rec.memberName}</b> 于 <b>{clockStr}</b>
                          {cd ? `（约 ${cd} 后）` : ''} 恢复{rec.bucketLabel ? `【${rec.bucketLabel}】` : '限额'}后自动继续任务
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRunQuotaResumeNow(rec.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#0f172a] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1e293b] disabled:opacity-50"
                      >
                        <Play className="h-3 w-3" />
                        立即续跑
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleCancelQuotaResume(rec.id)}
                        className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100/70 disabled:opacity-50"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {mentionCandidates.length > 0 && (
            <div className="absolute bottom-full left-4 mb-2 z-30 max-h-56 w-72 overflow-y-auto rounded-2xl border border-[#e2e5ec] bg-white p-1.5 shadow-popover">
              <div className="px-2.5 py-1 text-[10.5px] font-semibold text-[#64748b]">选择要 @ 的群成员</div>
              {mentionCandidates.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => insertMention(m)}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition-colors hover:bg-[#f4f5f7]"
                >
                  <OrgMemberAvatar member={m} muse={state.muse} clis={clis} size="xs" />
                  <span className="truncate text-[12px] font-medium text-[#0f172a]">{formatOrgMemberDisplay(m)}</span>
                </button>
              ))}
            </div>
          )}

          <div className="rounded-2xl border border-[#dce0e8] bg-white shadow-composer transition-all focus-within:border-[#0f172a] focus-within:shadow-composer-focus">
            {replyTarget && (
              <div className="flex items-center justify-between gap-2 rounded-t-2xl border-b border-[#eef0f5] bg-[#f8f9fb] px-3.5 py-1.5 text-[11.5px] text-[#475569]">
                <span className="truncate">
                  <Reply className="mr-1 inline h-3 w-3 text-indigo-500" />
                  回复 <b>{replyTarget.senderName}</b>：{replyTarget.content}
                </span>
                <button type="button" onClick={() => setReplyTarget(null)} className="rounded p-0.5 hover:bg-[#e5e7ee] hover:text-[#0f172a]">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <textarea
              ref={textareaRef}
              rows={2}
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="在群里发消息（输入 @ 直接指派任意成员或部门主管，Enter 发送）..."
              className="w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[13px] text-[#0f172a] placeholder:text-[#94a3b8] focus:outline-none"
            />

            <div className="flex items-center justify-between px-3.5 pb-2.5">
              <div className="flex items-center gap-1.5 text-[11px] text-[#64748b]">
                <span>双击任意成员头像可独立小窗查看过程与配置模型</span>
              </div>
              <button
                type="button"
                disabled={!draft.trim() || sending}
                onClick={() => void handleSend()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f172a] px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-2xs transition-all hover:bg-[#1e293b] disabled:opacity-35"
              >
                <Send className="h-3.5 w-3.5" />
                发送
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Resizable Right Inspector */}
      {rightOpen && (
        <>
          <div
            onMouseDown={() => {
              draggingRight.current = true;
              document.body.style.cursor = 'col-resize';
            }}
            className="w-[3px] shrink-0 cursor-col-resize bg-[#e5e7ee] transition-colors hover:bg-indigo-400/60"
          />
          <aside className="flex h-full shrink-0 flex-col bg-[#f6f7fa]" style={{ width: rightWidth }}>
            <div className="border-b border-[#e5e7ee] bg-white/90 px-3 py-2.5 backdrop-blur-sm">
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#eef0f5] p-1 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => setRightTab('status')}
                  className={`rounded-lg py-1.5 transition-all ${rightTab === 'status' ? 'bg-white text-[#0f172a] shadow-row' : 'text-[#64748b] hover:text-[#0f172a]'}`}
                >
                  成员状态
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab('files')}
                  className={`rounded-lg py-1.5 transition-all tabular-nums ${rightTab === 'files' ? 'bg-white text-[#0f172a] shadow-row' : 'text-[#64748b] hover:text-[#0f172a]'}`}
                >
                  群文件 ({sharedFiles.length})
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab('org')}
                  className={`rounded-lg py-1.5 transition-all ${rightTab === 'org' ? 'bg-white text-[#0f172a] shadow-row' : 'text-[#64748b] hover:text-[#0f172a]'}`}
                >
                  群设置
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {rightTab === 'status' && (
                <section className="overflow-hidden rounded-2xl border border-[#e5e7ee] bg-white shadow-card">
                  <div className="flex items-center justify-between border-b border-[#eef0f5] px-3.5 py-2.5 text-[12px] font-bold text-[#0f172a]">
                    <span>{group.kind === 'department' ? '部门员工管理' : '成员分析过程与状态'}</span>
                    {group.kind !== 'member_dm' ? (
                      <button
                        type="button"
                        onClick={openInvitePicker}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#0f172a] px-2 py-1 text-[10.5px] font-semibold text-white transition-colors hover:bg-[#1e293b]"
                      >
                        <UserPlus className="h-3 w-3" />
                        {group.kind === 'department' ? '添加员工' : '拉人进群'}
                      </button>
                    ) : (
                      <span className="text-[10.5px] font-normal text-[#64748b]">🟢休闲 / 🔴繁忙</span>
                    )}
                  </div>
                  <div className="border-b border-[#eef0f5] bg-[#f8f9fb] px-3.5 py-1.5 text-[10.5px] text-[#64748b]">
                    {group.kind === 'department'
                      ? '双击员工独立小窗查看过程；点「私聊」直接开启 1v1 对话'
                      : '双击成员独立小窗查看其 CLI 完整分析过程与对话（仅查看不进左侧私聊）'}
                  </div>
                  <div className="divide-y divide-[#eef0f5]">
                    {groupMembers
                      .filter((m) => m.kind !== 'user')
                      .map((m) => {
                        const stats = memberProcessStats.get(m.id);
                        const dept = m.departmentId ? departmentsMap.get(m.departmentId) : undefined;
                        const isBusy = m.status === 'busy' || stats?.running;
                        return (
                          <div
                            key={m.id}
                            onDoubleClick={() => handleOpenMemberWindow(m)}
                            title="双击弹出独立小窗查看该成员的分析过程与对话"
                            className="group/row flex cursor-pointer items-start gap-2.5 px-3 py-3 transition-colors hover:bg-[#f8f9fc] select-none"
                          >
                            <OrgMemberAvatar member={m} muse={state.muse} clis={clis} size="sm" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <div className="flex min-w-0 items-center gap-1">
                                  <span className="truncate text-[12px] font-semibold text-[#0f172a]">
                                    {formatOrgMemberDisplay(m)}
                                  </span>
                                  {m.isDepartmentLead && (
                                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-700 ring-1 ring-amber-200/70">
                                      <Crown className="h-2.5 w-2.5" />
                                      主管
                                    </span>
                                  )}
                                </div>
                                <span
                                  className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                                    isBusy
                                      ? 'bg-red-50 text-red-600 ring-1 ring-red-200/70'
                                      : 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70'
                                  }`}
                                >
                                  <span className={`h-1.5 w-1.5 rounded-full ${isBusy ? 'animate-pulse bg-red-500' : 'bg-emerald-500'}`} />
                                  {isBusy ? '繁忙' : '休闲'}
                                </span>
                              </div>

                              <div className="mt-1 truncate text-[11px] text-[#64748b]">
                                {isBusy && m.currentTaskSummary
                                  ? m.currentTaskSummary
                                  : stats?.latestSnippet
                                    ? stats.latestSnippet
                                    : m.persona || '待命中，双击可独立小窗查看过程或配置模型'}
                              </div>

                              <div className="mt-1.5 flex items-center justify-between gap-1">
                                <div className="flex min-w-0 items-center gap-1.5 text-[10px]">
                                  {m.kind === 'cli' && (
                                    <span className="rounded-md bg-[#f1f5f9] px-1.5 py-0.5 font-medium text-[#475569] tabular-nums">
                                      {stats?.msgCount || 0} 条过程
                                      {stats && stats.sessionCount > 0 ? ` · ${stats.sessionCount} 会话` : ''}
                                    </span>
                                  )}
                                  {dept && (
                                    <span className="truncate rounded-md bg-violet-50 px-1.5 py-0.5 font-medium text-violet-700">
                                      {dept.name}
                                    </span>
                                  )}
                                </div>

                                <div className="flex shrink-0 items-center gap-0.5">
                                  {group.kind === 'department' && m.kind === 'cli' && (
                                    <button
                                      type="button"
                                      onClick={async (e) => {
                                        e.stopPropagation();
                                        const res = await window.fmc.orgOpenMemberDm(m.id);
                                        onStateChange(res.state);
                                        onSelectGroup(res.group);
                                      }}
                                      className="inline-flex items-center gap-0.5 rounded-lg border border-[#e2e5ec] bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#0f172a] shadow-2xs transition-colors hover:bg-[#0f172a] hover:text-white"
                                      title="发起私聊"
                                    >
                                      <MessageSquare className="h-2.5 w-2.5" />
                                      私聊
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleOpenMemberWindow(m);
                                    }}
                                    className="rounded-lg p-1 text-[#64748b] opacity-70 transition-all hover:bg-[#e6eaf0] hover:text-[#0f172a] hover:opacity-100"
                                    title="独立小窗查看分析过程"
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                  </button>
                                  {m.kind === 'cli' && group.kind !== 'member_dm' && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleRemoveMember(m);
                                      }}
                                      className="rounded-lg p-1 text-[#94a3b8] opacity-0 transition-all hover:bg-red-50 hover:text-red-600 group-hover/row:opacity-100"
                                      title="移出本群"
                                    >
                                      <UserMinus className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </section>
              )}

              {rightTab === 'files' && (
                <section className="overflow-hidden rounded-2xl border border-[#eaecef] bg-white">
                  <div className="flex items-center justify-between border-b border-[#f4f4f5] px-3.5 py-2.5">
                    <span className="text-[12px] font-semibold">群共享文件</span>
                    <button
                      type="button"
                      onClick={() => void handleAddLocalFileToGroup()}
                      className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#52525b] hover:text-[#111827]"
                    >
                      <Plus className="h-3 w-3" /> 上传共享
                    </button>
                  </div>
                  <div className="border-b border-[#f4f4f5] bg-[#fafafa] px-3.5 py-2 text-[11px] text-[#71717a]">
                    本群所有文件（含空间 / MD / 交接报告）将在派发任务时由零丢失总线自动送达 CLI。
                  </div>
                  {sharedFiles.length === 0 ? (
                    <div className="p-6 text-center text-[11.5px] text-[#a1a1aa]">暂无群共享文件</div>
                  ) : (
                    <div className="divide-y divide-[#f4f4f5]">
                      {sharedFiles.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => void handleOpenFile(f)}
                          className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left hover:bg-[#fafafa]"
                        >
                          {f.kind === 'space' ? (
                            <FileCode2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                          ) : (
                            <FileText className="mt-0.5 h-4 w-4 shrink-0 text-[#71717a]" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] font-medium text-[#111827]">{f.title}</div>
                            <div className="mt-0.5 flex items-center justify-between text-[10.5px] text-[#8a8f98]">
                              <span className="truncate">来自 {f.sourceMemberName}</span>
                              <span>{Math.max(1, Math.round(f.sizeBytes / 1024))} KB</span>
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {rightTab === 'org' && (
                <div className="space-y-3">
                  <section className="rounded-2xl border border-[#eaecef] bg-white p-3.5 space-y-2">
                    <div className="text-[12px] font-semibold">任务分派决策模式</div>
                    <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                      {(
                        [
                          ['smart', '智能决策'],
                          ['habit', '习惯决策'],
                          ['custom', '自主决策']
                        ] as Array<[OrgDecisionMode, string]>
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={async () => {
                            const next = await window.fmc.orgSetDecisionMode(mode);
                            onStateChange(next);
                          }}
                          className={`rounded-lg border py-1.5 font-medium ${
                            (state.orgDecisionMode || 'smart') === mode
                              ? 'border-[#18181b] bg-[#18181b] text-white'
                              : 'border-[#e4e4e7] bg-white text-[#52525b] hover:bg-[#fafafa]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </section>

                  <section className="rounded-2xl border border-[#eaecef] bg-white p-3.5 space-y-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                      <FolderOpen className="h-3.5 w-3.5 text-[#71717a]" />
                      工作区目录
                    </div>
                    <div className="break-all rounded-lg bg-[#fafafa] p-2 font-mono text-[11px] text-[#52525b]">
                      {group.repoPath || '默认工作目录'}
                    </div>
                  </section>

                  <section className="overflow-hidden rounded-2xl border border-[#eaecef] bg-white">
                    <div className="flex items-center justify-between border-b border-[#f4f4f5] px-3.5 py-2.5 text-[12px] font-semibold">
                      <span className="flex items-center gap-1.5">
                        <Users className="h-3.5 w-3.5" /> 成员快捷私聊
                      </span>
                      <button type="button" onClick={onOpenDepartments} className="text-[11px] text-indigo-600 hover:underline">
                        管理部门
                      </button>
                    </div>
                    <div className="divide-y divide-[#f4f4f5]">
                      {groupMembers
                        .filter((m) => m.kind === 'cli')
                        .map((m) => (
                          <div key={m.id} className="flex items-center justify-between gap-2 px-3.5 py-2">
                            <button
                              type="button"
                              onClick={() => handleOpenMemberWindow(m)}
                              className="truncate text-left text-[12px] font-medium text-[#18181b] hover:underline"
                            >
                              {formatOrgMemberDisplay(m)}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const res = await window.fmc.orgOpenMemberDm(m.id);
                                onStateChange(res.state);
                                onSelectGroup(res.group);
                              }}
                              className="rounded-lg p-1.5 text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#111827]"
                              title="单独私聊该员工"
                            >
                              <MessageSquare className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                    </div>
                  </section>
                </div>
              )}
            </div>
          </aside>
        </>
      )}

      {/* Guest Read-Only Share Modal */}
      {showGuestModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md overflow-hidden rounded-3xl border border-[#e4e4e7] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#eaecef] bg-[#fafafa] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Share2 className="h-4 w-4 text-[#18181b]" />
                <span className="text-[13.5px] font-bold text-[#111827]">访客只读分享链接</span>
              </div>
              <button
                type="button"
                onClick={() => setShowGuestModal(false)}
                className="rounded-xl p-1.5 text-[#71717a] hover:bg-[#ececef]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5 text-[12px]">
              <p className="leading-relaxed text-[#52525b]">
                生成单群 <b>24 小时有效</b> 的只读实时看板链接，同事可在浏览器直接观看「{group.name}」进展与群共享文件清单；<b>无法操作任务、无法看其他群或凭证</b>，且随时可一键撤销。
              </p>
              {guestLink ? (
                <div className="space-y-2.5 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3.5">
                  <div className="flex items-center justify-between text-[11px] text-emerald-900">
                    <span className="font-semibold">分享已开启</span>
                    <span>有效期至 {new Date(guestLink.expiresAt).toLocaleString('zh-CN')}</span>
                  </div>
                  <div className="break-all rounded-xl border border-emerald-200 bg-white px-2.5 py-2 font-mono text-[11px] text-[#18181b]">
                    {guestLink.url}
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await window.fmc.revokeGuestLink(group.id);
                        setGuestLink(null);
                      }}
                      className="rounded-xl border border-red-200 bg-white px-3 py-1.5 text-[11.5px] font-medium text-red-600 hover:bg-red-50"
                    >
                      立即撤销
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(guestLink.url);
                        setGuestCopied(true);
                        setTimeout(() => setGuestCopied(false), 1800);
                      }}
                      className="inline-flex items-center gap-1 rounded-xl bg-[#18181b] px-3.5 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#27272a]"
                    >
                      {guestCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {guestCopied ? '已复制链接' : '复制访客链接'}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={async () => {
                      const created = await window.fmc.createGuestLink(group.id);
                      setGuestLink(created);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181b] px-4 py-2 text-[12px] font-semibold text-white hover:bg-[#27272a]"
                  >
                    <Share2 className="h-3.5 w-3.5" />
                    生成 24h 只读链接
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Invite Employee Modal */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]">
          <div className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-[#e4e4e7] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#eaecef] bg-[#fafafa] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-[#18181b] text-white">
                  <UserPlus className="h-3.5 w-3.5" />
                </span>
                <div>
                  <div className="text-[13.5px] font-bold text-[#111827]">
                    {group.kind === 'department' ? `向「${group.name}」添加员工` : `拉员工加入「${group.name}」`}
                  </div>
                  <div className="text-[11px] text-[#71717a]">
                    可从现有员工/部门主管中直接拉入，或新建一名 CLI 岗位成员
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="rounded-xl p-1.5 text-[#71717a] hover:bg-[#ececef]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Existing Employees */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[12px] font-semibold text-[#52525b]">
                  <span>现有员工与部门主管 ({invitableExistingMembers.length})</span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowInviteModal(false);
                      onOpenDepartments();
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline"
                  >
                    <Building2 className="h-3 w-3" />
                    管理部门
                  </button>
                </div>

                {invitableExistingMembers.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[#e4e4e7] bg-[#fafafa] p-4 text-center text-[11.5px] text-[#8a8f98]">
                    当前所有已有员工均已在本群中，可在下方快速新建一名 CLI 员工加入。
                  </div>
                ) : (
                  <div className="max-h-52 divide-y divide-[#f4f4f5] overflow-y-auto rounded-2xl border border-[#e4e4e7]">
                    {invitableExistingMembers.map((m) => {
                      const dept = m.departmentId ? departmentsMap.get(m.departmentId) : undefined;
                      return (
                        <div key={m.id} className="flex items-center justify-between gap-2.5 px-3 py-2.5 hover:bg-[#fafafa]">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <OrgMemberAvatar member={m} muse={state.muse} clis={clis} size="xs" />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[12px] font-semibold text-[#111827]">
                                  {formatOrgMemberDisplay(m)}
                                </span>
                                {m.isDepartmentLead && (
                                  <span className="rounded bg-amber-50 px-1.5 py-0.2 text-[10px] font-semibold text-amber-700">
                                    部门主管
                                  </span>
                                )}
                                {dept && (
                                  <span className="rounded bg-indigo-50 px-1.5 py-0.2 text-[10px] text-indigo-700">
                                    {dept.name}
                                  </span>
                                )}
                              </div>
                              <div className="truncate text-[11px] text-[#71717a]">
                                {m.persona || `${m.cliId} 员工`}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={inviting}
                            onClick={() => void handleInviteExisting(m.id)}
                            className="shrink-0 rounded-xl bg-[#18181b] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#27272a] disabled:opacity-50"
                          >
                            + 拉入群
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Create New CLI Employee */}
              <div className="rounded-2xl border border-[#e4e4e7] bg-[#fafafa] p-4 space-y-3">
                <div className="text-[12px] font-bold text-[#111827]">新建 CLI 岗位员工并直接拉入</div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#52525b]">CLI 引擎</label>
                    <select
                      value={inviteCliId}
                      onChange={(e) => {
                        const c = clis.find((x) => x.id === e.target.value);
                        setInviteCliId(e.target.value);
                        setInviteModel(c?.config.defaultModel || c?.models[0] || '');
                      }}
                      className="w-full rounded-xl border border-[#e4e4e7] bg-white px-2.5 py-1.5 text-[12px]"
                    >
                      {clis.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} {c.installed ? (c.config.enabled ? '' : '(未启用)') : '(未安装)'}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#52525b]">绑定模型</label>
                    <input
                      list="invite-cli-model-list"
                      value={inviteModel}
                      onChange={(e) => setInviteModel(e.target.value)}
                      placeholder="留空则跟随 CLI 默认模型"
                      className="w-full rounded-xl border border-[#e4e4e7] bg-white px-2.5 py-1.5 font-mono text-[11.5px]"
                    />
                    <datalist id="invite-cli-model-list">
                      {(clis.find((c) => c.id === inviteCliId)?.models || []).map((mod) => (
                        <option key={mod} value={mod} />
                      ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#52525b]">岗位昵称（选填）</label>
                    <input
                      value={inviteNickname}
                      onChange={(e) => setInviteNickname(e.target.value)}
                      placeholder="如：前端主程 / 数据分析师"
                      className="w-full rounded-xl border border-[#e4e4e7] bg-white px-2.5 py-1.5 text-[12px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[#52525b]">职责说明（选填）</label>
                    <input
                      value={invitePersona}
                      onChange={(e) => setInvitePersona(e.target.value)}
                      placeholder="如：负责界面重构与交互细节"
                      className="w-full rounded-xl border border-[#e4e4e7] bg-white px-2.5 py-1.5 text-[12px]"
                    />
                  </div>
                </div>

                {group.kind === 'department' && (
                  <label className="inline-flex items-center gap-2 text-[11.5px] font-medium text-[#18181b]">
                    <input
                      type="checkbox"
                      checked={inviteAsLead}
                      onChange={(e) => setInviteAsLead(e.target.checked)}
                    />
                    同时设为该部门主管（在项目群 @该主管 时自动派活给本部门全体员工）
                  </label>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!inviteCliId || inviting}
                    onClick={() => void handleInviteNewCli()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181b] px-4 py-1.5 text-[12px] font-semibold text-white hover:bg-[#27272a] disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加并拉入本群
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* File Content Preview Modal */}
      {readingFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]">
          <div className="flex h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-[#e4e4e7] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#eaecef] bg-[#fafafa] px-5 py-3.5">
              <div>
                <div className="text-[14px] font-bold text-[#111827]">{readingFile.file.title}</div>
                <div className="text-[11px] text-[#71717a]">来自 {readingFile.file.sourceMemberName} · 群共享文件</div>
              </div>
              <button
                type="button"
                onClick={() => setReadingFile(null)}
                className="rounded-xl p-2 text-[#71717a] hover:bg-[#ececef]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="flex-1 overflow-y-auto whitespace-pre-wrap p-5 font-mono text-[12px] leading-relaxed text-[#18181b]">
              {readingFile.content}
            </pre>
          </div>
        </div>
      )}

      {/* Complete Project Brain Modal (9 Knowledge Docs, Session Bindings, Governance & Reviews, Handoffs) */}
      {group.kind === 'project' && group.projectId && (
        <ProjectBrainModal
          open={showBrainModal}
          projectId={group.projectId}
          group={group}
          state={state}
          onClose={() => setShowBrainModal(false)}
          onStateChange={onStateChange}
        />
      )}
    </div>
  );
};
