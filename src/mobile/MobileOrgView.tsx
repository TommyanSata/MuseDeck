import { DepartmentTree } from '../components/DepartmentModal';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  AtSign,
  Building2,
  Check,
  ChevronLeft,
  Clock,
  Copy,
  FileText,
  FolderPlus,
  Link2,
  Loader2,
  MoreHorizontal,
  Play,
  PlusCircle,
  RefreshCw,
  Reply,
  Search,
  Settings2,
  Sparkles,
  Users,
  X
} from 'lucide-react';
import {
  AggregatedMessage,
  MuseChatMessage,
  MuseConfig,
  MuseThreadBinding,
  OrgChatGroup,
  OrgChatMessage,
  OrgDecisionMode,
  OrgDepartment,
  OrgDepartmentLeadMode,
  OrgMember,
  OrgPendingQuotaResume,
  OrgSharedFile
} from '../types';
import { OrgGroupMosaicAvatar, OrgMemberAvatar } from '../components/OrgAvatar';
import { ActiveSteerBar, PendingInteractionCards } from '../components/LiveTaskControlBar';
import { formatShortResetCountdown } from '../components/QuotaMeterPills';
import { MobileGroupInfoSheet } from './MobileGroupInfoSheet';
import { MobileMemberSheet } from './MobileMemberSheet';
import { MobileRosterCard } from './MobileRosterCard';
import { ChatRichBody, ReplyControls, prepareTurn } from '../components/MuseReplyView';
import {
  classifyMuseSystemMessage,
  getProjectMuseThreadId,
  MAIN_MUSE_THREAD_ID
} from '../../electron/museReply';
import { MobileApiFetchFn, MobileCliOption, MobileOrgPatch } from './types';

export interface MobileOrgExternalActions {
  openNewGroup: () => void;
  openNewDept: () => void;
}

interface MobileOrgViewProps {
  orgGroups: OrgChatGroup[];
  orgMembers: OrgMember[];
  orgDepartments: OrgDepartment[];
  orgMessages: OrgChatMessage[];
  orgSharedFiles: OrgSharedFile[];
  orgPendingQuotaResumes?: OrgPendingQuotaResume[];
  orgTickets?: import('../types').DispatchTicketRecord[];
  engineHealth?: import('../types').EngineHealthItem[];
  orgSchedules?: import('../types').ScheduledJobRecord[];
  orgTopicsByGroup?: Record<string, import('../types').GroupTopicRecord[]>;
  orgDiscussionSettingsByGroup?: Record<string, import('../types').GroupDiscussionSettings>;
  orgActiveDiscussionsByGroup?: Record<string, import('../types').DiscussionRunRecord | null>;
  activeTasks?: import('../types').ActiveStreamingTaskItem[];
  pendingInteractions?: import('../types').PendingInteractionItem[];
  orgTeamworkWorkflowsByGroup?: Record<string, import('../types').TeamworkWorkflowRecord[]>;
  orgTeamworkRunsByGroup?: Record<string, import('../types').TeamworkRunRecord[]>;
  orgDecisionMode: OrgDecisionMode;
  globalWorkflowPolicy?: MobileOrgPatch['globalWorkflowPolicy'];
  recentCliMessages: AggregatedMessage[];
  availableClis: MobileCliOption[];
  museAvatarUrl?: string;
  museAvatarKind?: 'image' | 'video';
  museThreads?: Record<string, MuseThreadBinding>;
  threadMessagesById?: Record<string, MuseChatMessage[]>;
  showSystemMessagesInChat?: boolean;
  resolveMediaUrl?: (raw: string) => string;
  onPreviewPhoto?: (src: string) => void;
  onThreadMessagesUpdate?: (threadId: string, msgs: MuseChatMessage[]) => void;
  onOpenMainChat?: () => void;
  selectedGroupId: string;
  onSelectGroupId: (gid: string) => void;
  apiFetch: MobileApiFetchFn;
  onOrgPatch: (patch: MobileOrgPatch) => void;
  backHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
  externalActionRef?: React.MutableRefObject<MobileOrgExternalActions | null>;
  onSubDepthChange?: (hasSubView: boolean) => void;
  onDetailOpenChange?: (inChat: boolean) => void;
  showToast: (msg: string) => void;
}

function formatListTime(iso?: string): string {
  if (!iso) return '';
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '';
    const now = new Date();
    const sameDay =
      dt.getFullYear() === now.getFullYear() &&
      dt.getMonth() === now.getMonth() &&
      dt.getDate() === now.getDate();
    if (sameDay) {
      return dt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    }
    return `${dt.getMonth() + 1}/${dt.getDate()}`;
  } catch {
    return '';
  }
}

function formatDividerTime(iso?: string): string {
  if (!iso) return '';
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '';
    const now = new Date();
    const hhmm = dt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    const sameDay =
      dt.getFullYear() === now.getFullYear() &&
      dt.getMonth() === now.getMonth() &&
      dt.getDate() === now.getDate();
    if (sameDay) return hhmm;
    return `${dt.getMonth() + 1}月${dt.getDate()}日 ${hhmm}`;
  } catch {
    return '';
  }
}

export const MobileOrgView: React.FC<MobileOrgViewProps> = ({
  orgGroups,
  orgMembers,
  orgDepartments,
  orgMessages,
  orgSharedFiles,
  orgPendingQuotaResumes = [],
  orgTickets = [],
  engineHealth = [],
  orgSchedules = [],
  orgTopicsByGroup = {},
  orgDiscussionSettingsByGroup = {},
  orgActiveDiscussionsByGroup = {},
  activeTasks = [],
  pendingInteractions = [],
  orgTeamworkWorkflowsByGroup = {},
  orgTeamworkRunsByGroup = {},
  orgDecisionMode,
  globalWorkflowPolicy,
  recentCliMessages,
  availableClis,
  museAvatarUrl,
  museAvatarKind,
  museThreads = {},
  threadMessagesById = {},
  showSystemMessagesInChat = false,
  resolveMediaUrl = (s) => s,
  onPreviewPhoto,
  onThreadMessagesUpdate,
  onOpenMainChat,
  selectedGroupId,
  onSelectGroupId,
  apiFetch,
  onOrgPatch,
  backHandlerRef,
  externalActionRef,
  onSubDepthChange,
  onDetailOpenChange,
  showToast
}) => {
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [listFilter, setListFilter] = useState<'all' | 'project' | 'department' | 'dm'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [composerText, setComposerText] = useState('');
  const [sending, setSending] = useState(false);
  const [replyingMsg, setReplyingMsg] = useState<OrgChatMessage | null>(null);
  const [showMentionBar, setShowMentionBar] = useState(false);
  const [showPlusTray, setShowPlusTray] = useState(false);
  const [activeBubbleMenuId, setActiveBubbleMenuId] = useState('');

  // WeChat Group Info Sheet & Member Process Sheet
  const [showGroupInfo, setShowGroupInfo] = useState(false);
  const [showMemberStrip, setShowMemberStrip] = useState(true);
  const [busyResumeId, setBusyResumeId] = useState('');
  const [inspectMember, setInspectMember] = useState<OrgMember | null>(null);
  const [readingFile, setReadingFile] = useState<{ file: OrgSharedFile; content: string; loading: boolean } | null>(null);
  const [copiedFile, setCopiedFile] = useState(false);

  // Create Project Group Modal
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupDesc, setNewGroupDesc] = useState('');
  const [newGroupMuseThread, setNewGroupMuseThread] = useState(true);
  const [newGroupMuseKickoff, setNewGroupMuseKickoff] = useState(true);
  const [creatingGroup, setCreatingGroup] = useState(false);

  // Per-project dual view: 'muse' (1v1 Side Chat) vs 'group' (team chat)
  const [projectView, setProjectView] = useState<'muse' | 'group'>('group');
  const [museLoading, setMuseLoading] = useState(false);
  const [museDraft, setMuseDraft] = useState('');
  const [museSending, setMuseSending] = useState(false);
  const [museBindUrl, setMuseBindUrl] = useState('');
  const [museThreadBusy, setMuseThreadBusy] = useState('');
  const [museKickoffOpt, setMuseKickoffOpt] = useState(true);

  // Create Department Modal
  const [showNewDept, setShowNewDept] = useState(false);
  const [deptName, setDeptName] = useState('');
  const [deptDesc, setDeptDesc] = useState('');
  const [deptLeadMode, setDeptLeadMode] = useState<OrgDepartmentLeadMode>('cli_lead');
  const [deptLeadCli, setDeptLeadCli] = useState(availableClis[0]?.id || 'codex');
  const [creatingDept, setCreatingDept] = useState(false);

  const msgEndRef = useRef<HTMLDivElement | null>(null);
  const groupInfoBackRef = useRef<(() => boolean) | null>(null);

  useEffect(() => {
    if (!externalActionRef) return;
    externalActionRef.current = {
      openNewGroup: () => setShowNewGroup(true),
      openNewDept: () => setShowNewDept(true)
    };
    return () => {
      externalActionRef.current = null;
    };
  }, [externalActionRef]);

  useEffect(() => {
    onDetailOpenChange?.(mobileShowDetail);
  }, [mobileShowDetail, onDetailOpenChange]);

  const hasSubView = Boolean(
    readingFile ||
      inspectMember ||
      showGroupInfo ||
      showNewGroup ||
      showNewDept ||
      showMentionBar ||
      showPlusTray ||
      mobileShowDetail
  );

  useEffect(() => {
    onSubDepthChange?.(hasSubView);
  }, [hasSubView, onSubDepthChange]);

  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = () => {
      if (readingFile) {
        setReadingFile(null);
        return true;
      }
      if (inspectMember) {
        setInspectMember(null);
        return true;
      }
      if (showGroupInfo) {
        if (groupInfoBackRef.current?.()) return true;
        setShowGroupInfo(false);
        return true;
      }
      if (showNewGroup) {
        setShowNewGroup(false);
        return true;
      }
      if (showNewDept) {
        setShowNewDept(false);
        return true;
      }
      if (showPlusTray) {
        setShowPlusTray(false);
        return true;
      }
      if (showMentionBar) {
        setShowMentionBar(false);
        return true;
      }
      if (mobileShowDetail) {
        setMobileShowDetail(false);
        return true;
      }
      return false;
    };
    return () => {
      backHandlerRef.current = null;
    };
  }, [
    backHandlerRef,
    readingFile,
    inspectMember,
    showGroupInfo,
    showNewGroup,
    showNewDept,
    showPlusTray,
    showMentionBar,
    mobileShowDetail
  ]);

  const museConfig: MuseConfig | undefined = useMemo(
    () =>
      museAvatarUrl
        ? ({ avatarUrl: museAvatarUrl, avatarKind: museAvatarKind || 'image' } as MuseConfig)
        : undefined,
    [museAvatarUrl, museAvatarKind]
  );

  const { projectGroups, deptGroups, dmGroups } = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matches = (g: OrgChatGroup) => {
      if (!q) return true;
      if (g.name.toLowerCase().includes(q)) return true;
      if ((g.lastMessagePreview || '').toLowerCase().includes(q)) return true;
      return g.memberIds.some((mid) => {
        const m = orgMembers.find((x) => x.id === mid);
        return m ? m.nickname.toLowerCase().includes(q) : false;
      });
    };

    const projs = orgGroups
      .filter((g) => g.kind === 'project' && g.projectId !== 'proj-default' && g.id !== 'ogrp-proj-default' && matches(g))
      .sort((a, b) => new Date(b.lastMessageAt || b.updatedAt).getTime() - new Date(a.lastMessageAt || a.updatedAt).getTime());
    const depts = orgGroups
      .filter((g) => g.kind === 'department' && matches(g))
      .sort((a, b) => new Date(b.lastMessageAt || b.updatedAt).getTime() - new Date(a.lastMessageAt || a.updatedAt).getTime());
    const dms = orgGroups
      .filter((g) => g.kind === 'member_dm' && orgMembers.some(m=>m.kind==='cli'&&g.memberIds.includes(m.id)) && matches(g))
      .sort((a, b) => new Date(b.lastMessageAt || b.updatedAt).getTime() - new Date(a.lastMessageAt || a.updatedAt).getTime());
    return { projectGroups: projs, deptGroups: depts, dmGroups: dms };
  }, [orgGroups, orgMembers, searchQuery]);

  const activeGroup = useMemo(() => {
    return orgGroups.find((g) => g.id === selectedGroupId) || projectGroups[0] || orgGroups[0] || null;
  }, [orgGroups, selectedGroupId, projectGroups]);

  useEffect(() => {
    if (!selectedGroupId && activeGroup) {
      onSelectGroupId(activeGroup.id);
    }
  }, [selectedGroupId, activeGroup, onSelectGroupId]);

  const activeGroupMembers = useMemo(() => {
    if (!activeGroup) return [];
    return activeGroup.memberIds
      .map((id) => orgMembers.find((m) => m.id === id))
      .filter((m): m is OrgMember => Boolean(m));
  }, [activeGroup, orgMembers]);

  const activeMessages = useMemo(() => {
    if (!activeGroup) return [];
    return orgMessages.filter((m) => m.groupId === activeGroup.id);
  }, [orgMessages, activeGroup]);

  const activeFiles = useMemo(() => {
    if (!activeGroup) return [];
    return orgSharedFiles.filter((f) => f.groupId === activeGroup.id);
  }, [orgSharedFiles, activeGroup]);

  useEffect(() => {
    msgEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeMessages.length, activeGroup?.id, mobileShowDetail]);

  const liveInspectMember = useMemo(() => {
    if (!inspectMember) return null;
    return orgMembers.find((m) => m.id === inspectMember.id) || inspectMember;
  }, [inspectMember, orgMembers]);

  const resolveSmartMobileView = (grp: OrgChatGroup): 'muse' | 'group' => {
    if (grp.kind !== 'project') return 'group';
    if (grp.lastActiveView === 'muse' || grp.lastActiveView === 'group') return grp.lastActiveView;
    const members = grp.memberIds
      .map((id) => orgMembers.find((m) => m.id === id))
      .filter((m): m is OrgMember => Boolean(m));
    const cliMembers = members.filter((m) => m.kind === 'cli');
    const busyCount = cliMembers.filter((m) => m.status === 'busy').length;
    const unread =
      grp.id !== 'ogrp-proj-default'
        ? museThreads[getProjectMuseThreadId(grp.id)]?.unreadCount || 0
        : 0;
    if (cliMembers.length === 0 || (unread > 0 && busyCount === 0)) return 'muse';
    return 'group';
  };

  const loadActiveMuseThread = async (tid: string, fresh = false) => {
    setMuseLoading(true);
    try {
      const r = await apiFetch<{ messages?: MuseChatMessage[] }>(
        `/api/mobile/muse/thread?threadId=${encodeURIComponent(tid)}${fresh ? '&fresh=1' : ''}`
      );
      if (r.ok && Array.isArray(r.messages)) {
        onThreadMessagesUpdate?.(tid, r.messages);
      }
    } finally {
      setMuseLoading(false);
    }
  };

  const handleSwitchMobileView = (next: 'muse' | 'group') => {
    setProjectView(next);
    if (!activeGroup || activeGroup.kind !== 'project') return;
    void apiFetch('/api/mobile/org/groups/last-view', {
      method: 'POST',
      body: JSON.stringify({ groupId: activeGroup.id, view: next })
    });
    if (next === 'muse') {
      const tid = getProjectMuseThreadId(activeGroup.id);
      const isNonDef = activeGroup.id !== 'ogrp-proj-default';
      if (!isNonDef || museThreads[tid]?.status === 'bound') {
        void loadActiveMuseThread(tid, false);
      }
    }
  };

  const handleOpenGroup = (grp: OrgChatGroup) => {
    onSelectGroupId(grp.id);
    setMobileShowDetail(true);
    setShowGroupInfo(false);
    setShowPlusTray(false);
    setShowMentionBar(false);
    setReplyingMsg(null);
    setActiveBubbleMenuId('');
    const nextView = resolveSmartMobileView(grp);
    setProjectView(nextView);
    if (grp.kind === 'project' && nextView === 'muse') {
      const tid = getProjectMuseThreadId(grp.id);
      const isNonDef = grp.id !== 'ogrp-proj-default';
      if (!isNonDef || museThreads[tid]?.status === 'bound') {
        void loadActiveMuseThread(tid, false);
      }
    }
  };

  const handleSendGroupMsg = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = composerText.trim();
    if (!text || !activeGroup || sending) return;
    setComposerText('');
    setShowMentionBar(false);
    setShowPlusTray(false);
    const replyId = replyingMsg?.id;
    setReplyingMsg(null);
    setSending(true);
    try {
      const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/groups/message', {
        method: 'POST',
        body: JSON.stringify({
          groupId: activeGroup.id,
          content: text,
          replyToMessageId: replyId
        })
      });
      if (res.ok) {
        onOrgPatch(res);
      } else {
        showToast(res.error || '发送失败');
      }
    } finally {
      setSending(false);
    }
  };

  const handleCreateProjectGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim() || creatingGroup) return;
    setCreatingGroup(true);
    try {
      const res = await apiFetch<MobileOrgPatch & { group?: OrgChatGroup }>('/api/mobile/org/groups/create', {
        method: 'POST',
        body: JSON.stringify({
          name: newGroupName.trim(),
          description: newGroupDesc.trim(),
          enableMuseThread: newGroupMuseThread,
          includeMuseKickoff: newGroupMuseKickoff
        })
      });
      if (res.ok) {
        onOrgPatch(res);
        setShowNewGroup(false);
        setNewGroupName('');
        setNewGroupDesc('');
        setNewGroupMuseThread(true);
        setNewGroupMuseKickoff(true);
        if (res.group) handleOpenGroup(res.group);
        showToast('项目群已创建');
      } else {
        showToast(res.error || '创建失败');
      }
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleCreateDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptName.trim() || creatingDept) return;
    setCreatingDept(true);
    try {
      const cliSpec = availableClis.find((c) => c.id === deptLeadCli) || availableClis[0];
      const res = await apiFetch<MobileOrgPatch & { group?: OrgChatGroup }>('/api/mobile/org/departments/create', {
        method: 'POST',
        body: JSON.stringify({
          name: deptName.trim(),
          description: deptDesc.trim(),
          leadMode: deptLeadMode,
          leadCliId: deptLeadMode === 'cli_lead' ? cliSpec?.id || 'codex' : undefined,
          leadModel: deptLeadMode === 'cli_lead' ? cliSpec?.defaultModel || '' : undefined,
          leadNickname: `${deptName.trim()}主管`,
          employees: [
            {
              nickname: `${deptName.trim()}专员 A`,
              cliId: cliSpec?.id || 'codex',
              model: cliSpec?.defaultModel || '',
              persona: '核心执行与产出'
            }
          ]
        })
      });
      if (res.ok) {
        onOrgPatch(res);
        setShowNewDept(false);
        setDeptName('');
        setDeptDesc('');
        if (res.group) handleOpenGroup(res.group);
        showToast('部门及部门群已创建');
      } else {
        showToast(res.error || '创建部门失败');
      }
    } finally {
      setCreatingDept(false);
    }
  };

  const handleOpenSharedFile = async (file: OrgSharedFile) => {
    setReadingFile({ file, content: '', loading: true });
    try {
      const res = await apiFetch<{ content?: string }>(`/api/mobile/org/files/${encodeURIComponent(file.id)}`);
      setReadingFile({
        file,
        content: res.content || file.summary || '（暂无文件内容）',
        loading: false
      });
    } catch {
      setReadingFile({ file, content: file.summary || '读取失败', loading: false });
    }
  };

  const insertMention = (m: OrgMember) => {
    const tag = `@${m.nickname} `;
    setComposerText((prev) =>
      prev.endsWith('@') ? prev.slice(0, -1) + tag : `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${tag}`
    );
    setShowMentionBar(false);
  };

  // Authentic WeChat Chat List Row (68px height, 48px squircle mosaic avatar, 76px inset hairline divider)
  const renderWeChatRow = (grp: OrgChatGroup, isLastInBlock: boolean) => {
    const members = grp.memberIds
      .map((id) => orgMembers.find((m) => m.id === id))
      .filter((m): m is OrgMember => Boolean(m));
    const busyCount = members.filter((m) => m.kind === 'cli' && m.status === 'busy').length;
    const waitingResume = orgPendingQuotaResumes.some((r) => r.groupId === grp.id && r.status === 'waiting');
    const isHq = grp.projectId === 'proj-default';
    const isSelected = activeGroup?.id === grp.id;

    return (
      <button
        key={grp.id}
        type="button"
        onClick={() => handleOpenGroup(grp)}
        className={`relative flex w-full items-center gap-3 px-4 py-3 text-left transition-colors active:bg-[#ECECEC] ${
          isSelected ? 'lg:bg-[#ECECEC] bg-white' : 'bg-white'
        }`}
      >
        {/* 48x48 WeChat Squircle Group Avatar + Crimson Busy Badge */}
        <div className="relative shrink-0">
          <div className="overflow-hidden rounded-[6px] bg-[#E5E5E5] p-0.5">
            <OrgGroupMosaicAvatar members={members} muse={museConfig} size="md" />
          </div>
          {busyCount > 0 ? (
            <span className="absolute -right-1.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#FA5151] px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white tabular-nums">
              {busyCount}
            </span>
          ) : grp.kind === 'project' && !isHq && (museThreads[getProjectMuseThreadId(grp.id)]?.unreadCount || 0) > 0 ? (
            <span className="absolute -right-1.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-indigo-600 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white tabular-nums">
              {museThreads[getProjectMuseThreadId(grp.id)]?.unreadCount}
            </span>
          ) : null}
        </div>

        {/* Title + Preview */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[16px] font-medium leading-snug text-[#191919]">{grp.name}</span>
              {isHq && (
                <span className="shrink-0 rounded-[4px] bg-indigo-600/12 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-600">
                  大群
                </span>
              )}
              {grp.kind === 'department' && (
                <span className="shrink-0 rounded-[4px] bg-[#576B95]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#576B95]">
                  部门
                </span>
              )}
            </div>
            <span className="shrink-0 text-[11.5px] text-[#B2B2B2] tabular-nums">
              {formatListTime(grp.lastMessageAt || grp.updatedAt)}
            </span>
          </div>

          <div className="mt-1 flex items-center justify-between gap-2">
            <p className="truncate text-[13px] leading-snug text-[#888888]">
              {busyCount > 0 && <span className="mr-1 font-medium text-indigo-600">[执行中]</span>}
              {!busyCount && waitingResume && (
                <span className="mr-1 font-medium text-[#FA9D3B]">[待自动续跑]</span>
              )}
              {grp.lastMessagePreview || grp.description || `${members.length} 位成员`}
            </p>
          </div>
        </div>

        {/* Iconic WeChat 76px Inset Bottom Hairline Divider */}
        {!isLastInBlock && (
          <span className="pointer-events-none absolute bottom-0 left-[76px] right-0 h-[0.5px] bg-[#E5E5E5]" />
        )}
      </button>
    );
  };

  const activeBusyCount = activeGroupMembers.filter((m) => m.kind === 'cli' && m.status === 'busy').length;
  const activeGroupResumes = activeGroup
    ? orgPendingQuotaResumes.filter((r) => r.groupId === activeGroup.id && r.status === 'waiting')
    : [];

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 overflow-hidden bg-[#f4f5fa] lg:grid lg:grid-cols-[336px_minmax(0,1fr)]">
      {/* ================= LEFT / WECHAT CHAT LIST PANE ================= */}
      <aside
        className={`${
          mobileShowDetail ? 'hidden lg:flex' : 'flex'
        } min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden border-r border-[#DCDCDC] bg-[#f4f5fa]`}
      >
        {/* WeChat Search Bar + Quick Category Filter */}
        <div className="shrink-0 bg-[#f4f5fa] px-3 pt-2 pb-2 space-y-2">
          <div className="flex items-center gap-2 rounded-[6px] bg-white px-3 py-1.5">
            <Search className="h-4 w-4 shrink-0 text-[#B2B2B2]" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索项目群、部门、成员"
              className="w-full bg-transparent text-[14px] text-[#191919] placeholder-[#B2B2B2] outline-none"
            />
            {searchQuery && (
              <button type="button" onClick={() => setSearchQuery('')} className="text-[#B2B2B2]">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {(
              [
                { id: 'all', label: `全部 (${projectGroups.length + deptGroups.length + dmGroups.length})` },
                { id: 'project', label: `项目群 (${projectGroups.length})` },
                { id: 'department', label: `部门 (${deptGroups.length})` },
                { id: 'dm', label: `私聊 (${dmGroups.length})` }
              ] as const
            ).map((f) => {
              const active = listFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setListFilter(f.id)}
                  className={`shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-indigo-600 text-white'
                      : 'bg-white text-[#555555] active:bg-[#E5E5E5]'
                  }`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Edge-to-edge WeChat Chat Rows */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden bg-[#f4f5fa] pb-4">
          {(listFilter === 'all' || listFilter === 'project') && projectGroups.length > 0 && (
            <section>
              {listFilter === 'all' && (
                <div className="flex items-center justify-between px-4 py-1.5 text-[12px] text-[#888888]">
                  <span>项目群</span>
                  <button
                    type="button"
                    onClick={() => setShowNewGroup(true)}
                    className="font-medium text-[#576B95] active:opacity-70"
                  >
                    + 新建群
                  </button>
                </div>
              )}
              <div className="border-y border-[#E5E5E5] bg-white">
                {projectGroups.map((g, idx) => renderWeChatRow(g, idx === projectGroups.length - 1))}
              </div>
            </section>
          )}

          {(listFilter === 'all' || listFilter === 'department') && (
            <section className={listFilter === 'all' ? 'mt-2' : ''}>
              <div className="flex items-center justify-between px-4 py-1.5 text-[12px] text-[#888888]">
                <span>部门与员工 · 点击员工私聊</span>
                <button
                  type="button"
                  onClick={() => setShowNewDept(true)}
                  className="font-medium text-[#576B95] active:opacity-70"
                >
                  + 建部门
                </button>
              </div>
              <div className="bg-white px-4 py-2">
                <DepartmentTree state={{orgDepartments,orgMembers}} query={searchQuery.trim().toLowerCase()} edit={()=>setShowNewDept(true)} chat={async m=>{
                  const res=await apiFetch<MobileOrgPatch & {group?:OrgChatGroup}>('/api/mobile/org/members/open-dm',{method:'POST',body:JSON.stringify({memberId:m.id})});
                  if(res.ok&&res.group){onOrgPatch(res);handleOpenGroup(res.group)}
                }}/>
              </div>
            </section>
          )}

          {(listFilter === 'all' || listFilter === 'dm') && (
            <section className={listFilter === 'all' ? 'mt-2' : ''}>
              <div className="px-4 py-1.5 text-[12px] text-[#888888]">员工私聊</div>
              {dmGroups.length === 0 ? (
                <div className="border-y border-[#E5E5E5] bg-white px-4 py-3.5 text-[13px] text-[#888888]">
                  在部门通讯录点击员工开启私聊
                </div>
              ) : (
                <div className="border-y border-[#E5E5E5] bg-white">
                  {dmGroups.map((g, idx) => renderWeChatRow(g, idx === dmGroups.length - 1))}
                </div>
              )}
            </section>
          )}
        </div>
      </aside>

      {/* ================= RIGHT / WECHAT IMMERSIVE CHAT ROOM ================= */}
      <div
        className={`${
          mobileShowDetail ? 'flex' : 'hidden lg:flex'
        } min-h-0 min-w-0 w-full flex-1 flex-col overflow-x-hidden bg-[#f4f5fa]`}
      >
        {!activeGroup ? (
          <div className="my-auto p-6 text-center text-[14px] text-[#888888]">请选择或新建一个群聊</div>
        ) : (
          <>
            {/* Authentic WeChat Chat Top Bar (#EDEDED + hairline) */}
            <div
              className="flex w-full min-w-0 shrink-0 items-center justify-between gap-2 border-b border-[#DCDCDC] bg-[#f4f5fa] px-2 pb-2"
              style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
            >
              <button
                type="button"
                onClick={() => setMobileShowDetail(false)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#191919] active:bg-black/5 lg:hidden"
                aria-label="返回消息列表"
              >
                <ChevronLeft className="h-6 w-6" />
              </button>

              <div className="min-w-0 flex-1 text-center lg:pl-2 lg:text-left">
                <div className="truncate text-[15.5px] font-semibold leading-tight text-[#191919]">
                  {activeGroup.name}
                  {activeGroup.kind !== 'member_dm' ? ` (${activeGroupMembers.length})` : ''}
                </div>
                {activeGroup.kind === 'project' ? (
                  <div className="mt-1 inline-flex items-center rounded-lg border border-[#DCDCDC] bg-white p-0.5 text-[11px] font-semibold">
                    <button
                      type="button"
                      onClick={() => handleSwitchMobileView('muse')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 ${
                        projectView === 'muse' ? 'bg-indigo-600 text-white' : 'text-[#52525b]'
                      }`}
                    >
                      <Sparkles className="h-3 w-3" /> 与 Muse
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSwitchMobileView('group')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-0.5 ${
                        projectView === 'group' ? 'bg-indigo-600 text-white' : 'text-[#52525b]'
                      }`}
                    >
                      <Users className="h-3 w-3" /> 群聊
                    </button>
                  </div>
                ) : activeBusyCount > 0 ? (
                  <div className="mt-0.5 truncate text-[11px] font-medium text-indigo-600">
                    {activeBusyCount} 位 CLI 成员正在执行中...
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => setShowGroupInfo(true)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
                title="聊天信息"
                aria-label="聊天信息"
              >
                <MoreHorizontal className="h-6 w-6" />
              </button>
            </div>

            {/* Project-scoped 1v1 Muse Side Chat view (Q2=B) */}
            {activeGroup.kind === 'project' && projectView === 'muse' ? (() => {
              const tid = getProjectMuseThreadId(activeGroup.id);
              const isNonDef = activeGroup.id !== 'ogrp-proj-default';
              const binding = museThreads[tid];
              const isUnbound = isNonDef && binding?.status !== 'bound';
              const rawMsgs = threadMessagesById[tid] || [];
              const threadTurn = prepareTurn(rawMsgs);
              return (
                <>
                  <div className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-3 py-3 space-y-3">
                    {isUnbound ? (
                      <div className="mx-auto mt-8 max-w-sm space-y-3 rounded-2xl border border-[#e4e4e7] bg-white p-5 text-center">
                        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                          {binding?.status === 'creating' || museThreadBusy === 'create' ? (
                            <Loader2 className="h-5 w-5 animate-spin" />
                          ) : (
                            <Sparkles className="h-5 w-5" />
                          )}
                        </div>
                        <div className="text-[15px] font-semibold text-[#111827]">
                          开启《{activeGroup.name}》独立 Muse 对话
                        </div>
                        <p className="text-[12px] leading-relaxed text-[#64748b]">
                          与主对话及其他项目完全隔离；在桌面端还可一键「绑定当前网页对话」。
                        </p>
                        {binding?.lastError && (
                          <div className="rounded-lg bg-amber-50 px-3 py-2 text-left text-[11.5px] text-amber-900">
                            上次失败：{binding.lastError}
                          </div>
                        )}
                        <label className="flex items-center justify-center gap-2 text-[11.5px] text-[#52525b]">
                          <input
                            type="checkbox"
                            checked={museKickoffOpt}
                            onChange={(e) => setMuseKickoffOpt(e.target.checked)}
                          />
                          首次同步附带项目交接开场白
                        </label>
                        <button
                          type="button"
                          disabled={Boolean(museThreadBusy) || binding?.status === 'creating'}
                          onClick={async () => {
                            setMuseThreadBusy('create');
                            try {
                              const r = await apiFetch<MobileOrgPatch & { message?: string }>(
                                '/api/mobile/muse/threads/create',
                                {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    kind: 'project',
                                    groupId: activeGroup.id,
                                    includeKickoff: museKickoffOpt
                                  })
                                }
                              );
                              onOrgPatch(r);
                              showToast(r.message || (r.ok ? '已创建独立支线' : '创建失败'));
                              if (r.ok) void loadActiveMuseThread(tid, true);
                            } finally {
                              setMuseThreadBusy('');
                            }
                          }}
                          className="w-full rounded-xl bg-indigo-600 py-2.5 text-[13.5px] font-semibold text-white active:bg-indigo-700 disabled:opacity-50"
                        >
                          {binding?.status === 'creating' ? '创建中…' : '一键开启独立 Muse 对话'}
                        </button>
                        <form
                          className="flex gap-1.5"
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (!museBindUrl.trim() || museThreadBusy) return;
                            setMuseThreadBusy('bind');
                            try {
                              const r = await apiFetch<MobileOrgPatch & { message?: string }>(
                                '/api/mobile/muse/threads/bind',
                                {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    kind: 'project',
                                    groupId: activeGroup.id,
                                    url: museBindUrl.trim()
                                  })
                                }
                              );
                              onOrgPatch(r);
                              showToast(r.message || (r.ok ? '绑定成功' : '绑定失败'));
                              if (r.ok) {
                                setMuseBindUrl('');
                                void loadActiveMuseThread(tid, true);
                              }
                            } finally {
                              setMuseThreadBusy('');
                            }
                          }}
                        >
                          <input
                            value={museBindUrl}
                            onChange={(e) => setMuseBindUrl(e.target.value)}
                            placeholder="粘贴 muse.ai/thread/... 链接"
                            className="min-w-0 flex-1 rounded-lg border border-[#e4e4e7] px-2.5 py-2 font-mono text-[11.5px] outline-none focus:border-indigo-600"
                          />
                          <button
                            type="submit"
                            disabled={Boolean(museThreadBusy) || !museBindUrl.trim()}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#e4e4e7] px-3 py-2 text-[12px] font-medium text-[#18181b] disabled:opacity-50"
                          >
                            <Link2 className="h-3.5 w-3.5" /> 绑定
                          </button>
                        </form>
                        {onOpenMainChat && (
                          <button
                            type="button"
                            onClick={onOpenMainChat}
                            className="text-[12px] text-[#64748b] underline underline-offset-2"
                          >
                            前往总台主对话
                          </button>
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center justify-between text-[11px] text-[#64748b]">
                          <span>
                            {tid === MAIN_MUSE_THREAD_ID ? '默认总控台（共用主对话）' : '本项目独立 Muse 支线'}
                          </span>
                          <button
                            type="button"
                            onClick={() => void loadActiveMuseThread(tid, true)}
                            className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-0.5 text-[#3f3f46] ring-1 ring-[#e4e4e7]"
                          >
                            <RefreshCw className={`h-3 w-3 ${museLoading ? 'animate-spin' : ''}`} /> 刷新
                          </button>
                        </div>
                        {threadTurn.messages.length === 0 ? (
                          <div className="mt-10 text-center text-[13px] text-[#888888]">
                            {museLoading ? '正在同步对话…' : '暂无消息，发一句开始和本项目 Muse 沟通'}
                          </div>
                        ) : (
                          threadTurn.messages.map((m, idx) => {
                            const isUser = m.role === 'user';
                            const hasMedia = Boolean(m.images?.length || m.actions?.length || m.spaceCard || m.mdCard || m.podcastCard);
                            const sys = classifyMuseSystemMessage({ role: m.role, text: m.text, hasMediaOrActions: hasMedia });
                            if (sys && !showSystemMessagesInChat) return null;
                            if (sys) {
                              return (
                                <div key={idx} className="text-center text-[11px] text-[#7f7f7f]">
                                  <span className="rounded-full bg-black/[0.05] px-2.5 py-0.5">{sys.label}</span>
                                </div>
                              );
                            }
                            const bodyText = isUser ? m.text : threadTurn.body[idx];
                            if (!bodyText && !hasMedia) return null;
                            return (
                              <div key={idx} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                                <div
                                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[14px] leading-relaxed ${
                                    isUser ? 'bg-[#dedfff] text-[#111827]' : 'bg-white text-[#111827] ring-1 ring-black/[0.05]'
                                  }`}
                                >
                                  {bodyText && <ChatRichBody text={bodyText} />}
                                  {m.images?.length ? (
                                    <div className="mt-2 grid gap-1.5">
                                      {m.images.map((im, ii) => (
                                        <img
                                          key={ii}
                                          src={resolveMediaUrl(im.src)}
                                          alt={im.alt || 'Muse image'}
                                          onClick={() => onPreviewPhoto?.(resolveMediaUrl(im.src))}
                                          className="max-h-56 w-full cursor-zoom-in rounded-xl object-contain"
                                        />
                                      ))}
                                    </div>
                                  ) : null}
                                  {!isUser && m.actions?.length ? (
                                    <ReplyControls
                                      actions={m.actions}
                                      media={resolveMediaUrl}
                                      onPreviewImage={(im) => onPreviewPhoto?.(im.src)}
                                      click={async (id) => {
                                        const r = await apiFetch<{ ok: boolean; message?: string }>(
                                          '/api/mobile/chat/action',
                                          { method: 'POST', body: JSON.stringify({ actionId: id, threadId: tid }) }
                                        );
                                        void loadActiveMuseThread(tid, true);
                                        return r;
                                      }}
                                      send={async (text) => {
                                        await apiFetch('/api/mobile/chat/send', {
                                          method: 'POST',
                                          body: JSON.stringify({ text, threadId: tid })
                                        });
                                        void loadActiveMuseThread(tid, true);
                                      }}
                                    />
                                  ) : null}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </>
                    )}
                  </div>
                  {!isUnbound && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const text = museDraft.trim();
                        if (!text || museSending) return;
                        setMuseSending(true);
                        try {
                          const r = await apiFetch<{ ok?: boolean; message?: string; error?: string }>(
                            '/api/mobile/chat/send',
                            { method: 'POST', body: JSON.stringify({ text, threadId: tid }) }
                          );
                          if (r.ok) {
                            setMuseDraft('');
                            onThreadMessagesUpdate?.(tid, [...rawMsgs, { role: 'user', text }]);
                            void loadActiveMuseThread(tid, true);
                          } else {
                            showToast(r.message || r.error || '发送失败');
                          }
                        } finally {
                          setMuseSending(false);
                        }
                      }}
                      className="flex shrink-0 items-center gap-2 border-t border-[#E5E5E5] bg-[#F7F7F7] px-3 py-2"
                      style={{ paddingBottom: 'max(8px, env(safe-area-inset-bottom))' }}
                    >
                      <input
                        value={museDraft}
                        onChange={(e) => setMuseDraft(e.target.value)}
                        placeholder={`给《${activeGroup.name}》Muse 发消息…`}
                        className="min-w-0 flex-1 rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[14px] outline-none focus:border-indigo-600"
                      />
                      <button
                        type="submit"
                        disabled={!museDraft.trim() || museSending}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white disabled:opacity-40"
                        aria-label="发送给项目 Muse"
                      >
                        {museSending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
                      </button>
                    </form>
                  )}
                </>
              );
            })() : (
            <>
            {/* Optional Compact Member Quick-Access Strip (toggled from '•••' Chat Info) */}
            {showMemberStrip && activeGroupMembers.filter((m) => m.kind === 'cli').length > 0 && (
              <div className="w-full min-w-0 shrink-0 overflow-x-auto overscroll-x-contain touch-pan-x border-b border-[#E2E2E2] bg-[#F7F7F7] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <div className="flex w-max items-center gap-1.5 px-3 py-1.5">
                  {activeGroupMembers
                    .filter((m) => m.kind === 'cli')
                    .map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setInspectMember(m)}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-[6px] border border-[#E5E5E5] bg-white px-2 py-1 text-[11.5px] font-medium text-[#191919] active:bg-[#ECECEC]"
                      >
                        <OrgMemberAvatar member={m} muse={museConfig} size="xs" />
                        <span className="max-w-[96px] truncate">{m.nickname}</span>
                      </button>
                    ))}
                </div>
              </div>
            )}

            {/* Authentic WeChat Message Stream (#EDEDED Canvas) */}
            <div
              className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden px-3 py-3 space-y-3.5"
              onClick={() => {
                if (activeBubbleMenuId) setActiveBubbleMenuId('');
                if (showPlusTray) setShowPlusTray(false);
              }}
            >
              {activeMessages.length === 0 ? (
                <div className="mx-auto mt-10 max-w-[290px] rounded-[8px] bg-white/85 px-5 py-6 text-center">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[10px] bg-indigo-600/12 text-indigo-600">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <div className="mt-3 text-[15px] font-semibold text-[#191919]">
                    已进入「{activeGroup.name}」
                  </div>
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#7F7F7F]">
                    直接发任务将由 Muse总管 评估并弹出成员确认卡；点左下角 @ 可直接点名任意 CLI 成员干活。
                  </p>
                </div>
              ) : (
                activeMessages.map((msg, idx) => {
                  const prev = idx > 0 ? activeMessages[idx - 1] : null;
                  const showTimeDivider =
                    !prev ||
                    new Date(msg.createdAt).getTime() - new Date(prev.createdAt).getTime() > 5 * 60 * 1000;

                  if (msg.kind === 'system') {
                    return (
                      <React.Fragment key={msg.id}>
                        {showTimeDivider && (
                          <div className="flex justify-center py-0.5">
                            <span className="text-[11.5px] text-[#999999] tabular-nums">
                              {formatDividerTime(msg.createdAt)}
                            </span>
                          </div>
                        )}
                        <div className="flex justify-center px-6">
                          <span className="rounded-[4px] bg-black/[0.06] px-2.5 py-0.5 text-center text-[11.5px] text-[#7F7F7F]">
                            {msg.content}
                          </span>
                        </div>
                      </React.Fragment>
                    );
                  }

                  const isBoss = msg.senderKind === 'user';
                  const sender = orgMembers.find((m) => m.id === msg.senderId);
                  const replied = msg.replyToMessageId
                    ? activeMessages.find((m) => m.id === msg.replyToMessageId)
                    : null;
                  const attachedFiles = (msg.sharedFileIds || [])
                    .map((fid) => activeFiles.find((f) => f.id === fid))
                    .filter((x): x is OrgSharedFile => Boolean(x));
                  const showActions = activeBubbleMenuId === msg.id;

                  return (
                    <React.Fragment key={msg.id}>
                      {showTimeDivider && (
                        <div className="flex justify-center py-0.5">
                          <span className="text-[11.5px] text-[#999999] tabular-nums">
                            {formatDividerTime(msg.createdAt)}
                          </span>
                        </div>
                      )}

                      <div className={`flex items-start gap-2.5 ${isBoss ? 'flex-row-reverse' : 'flex-row'}`}>
                        {/* 40x40 WeChat Squircle Avatar */}
                        <div
                          className="shrink-0 overflow-hidden rounded-[6px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (sender && sender.kind === 'cli') setInspectMember(sender);
                          }}
                        >
                          <OrgMemberAvatar member={sender} muse={museConfig} size="md" />
                        </div>

                        {/* Bubble Column */}
                        <div className={`flex min-w-0 max-w-[78%] flex-col ${isBoss ? 'items-end' : 'items-start'}`}>
                          {!isBoss && (
                            <div className="mb-1 flex items-center gap-1.5 px-0.5 text-[11.5px] text-[#7F7F7F]">
                              <span className="truncate">{msg.senderName}</span>
                              {msg.kind === 'dispatch' && (
                                <span className="rounded-[3px] bg-[#576B95]/12 px-1 py-0.2 text-[10px] font-medium text-[#576B95]">
                                  派单
                                </span>
                              )}
                              {msg.kind === 'report' && (
                                <span className="rounded-[3px] bg-indigo-600/12 px-1 py-0.2 text-[10px] font-medium text-indigo-600">
                                  汇报
                                </span>
                              )}
                            </div>
                          )}

                          {/* WeChat Bubble with Crisp Speech Triangle Tail */}
                          <div className="relative max-w-full">
                            {/* Speech bubble triangle */}
                            <span
                              className={`pointer-events-none absolute top-[12px] h-2.5 w-2.5 rotate-45 ${
                                isBoss
                                  ? '-right-[4px] bg-[#dedfff]'
                                  : '-left-[4px] bg-white'
                              }`}
                            />
                            <div
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveBubbleMenuId((cur) => (cur === msg.id ? '' : msg.id));
                              }}
                              className={`relative rounded-[6px] px-3 py-2.5 text-[15px] leading-[1.52] text-[#191919] whitespace-pre-wrap break-words ${
                                isBoss ? 'bg-[#dedfff]' : 'bg-white'
                              }`}
                            >
                              {msg.content}

                              {/* WeChat-style Shared File Cards */}
                              {attachedFiles.length > 0 && (
                                <div className="mt-2.5 space-y-1.5">
                                  {attachedFiles.map((f) => (
                                    <button
                                      key={f.id}
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleOpenSharedFile(f);
                                      }}
                                      className="block w-full overflow-hidden rounded-[6px] border border-[#E5E5E5] bg-white text-left active:bg-[#F7F7F7]"
                                    >
                                      <div className="flex items-center gap-2.5 px-2.5 py-2">
                                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-indigo-600/12 text-indigo-600">
                                          <FileText className="h-4 w-4" />
                                        </div>
                                        <div className="min-w-0 flex-1">
                                          <div className="truncate text-[13px] font-medium text-[#191919]">
                                            {f.title}
                                          </div>
                                          <div className="text-[10.5px] text-[#888888]">点击查看完整文件</div>
                                        </div>
                                      </div>
                                      <div className="border-t border-[#F0F0F0] px-2.5 py-1 text-[10px] text-[#B2B2B2]">
                                        MuseDeck 群共享文件
                                      </div>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>

                            {/* Tap Floating WeChat Dark Action Pill (引用 / 复制) */}
                            {showActions && (
                              <div
                                onClick={(e) => e.stopPropagation()}
                                className={`mt-1.5 inline-flex items-center overflow-hidden rounded-[6px] bg-[#4C4C4C] text-[12px] text-white shadow-md ${
                                  isBoss ? 'float-right' : 'float-left'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReplyingMsg(msg);
                                    setActiveBubbleMenuId('');
                                  }}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 active:bg-white/15"
                                >
                                  <Reply className="h-3.5 w-3.5" />
                                  引用
                                </button>
                                <span className="h-3.5 w-[0.5px] bg-white/20" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(msg.content);
                                    setActiveBubbleMenuId('');
                                    showToast('已复制');
                                  }}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 active:bg-white/15"
                                >
                                  <Copy className="h-3.5 w-3.5" />
                                  复制
                                </button>
                                {sender && sender.kind === 'cli' && (
                                  <>
                                    <span className="h-3.5 w-[0.5px] bg-white/20" />
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setActiveBubbleMenuId('');
                                        setInspectMember(sender);
                                      }}
                                      className="inline-flex items-center gap-1 px-3 py-1.5 active:bg-white/15"
                                    >
                                      详情
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Authentic WeChat Quoted Reply Pill BELOW Bubble */}
                          {replied && (
                            <div className="mt-1 max-w-full truncate rounded-[4px] bg-[#E1E1E1] px-2 py-1 text-[11.5px] text-[#666666]">
                              {replied.senderName}：{replied.content.slice(0, 56)}
                            </div>
                          )}

                          {msg.rosterProposal && (
                            <div className="mt-2 w-full">
                              <MobileRosterCard
                                proposal={msg.rosterProposal}
                                orgGroups={orgGroups}
                                orgMembers={orgMembers}
                                orgDepartments={orgDepartments}
                                availableClis={availableClis}
                                sourceGroupId={activeGroup.id}
                                messageId={msg.id}
                                apiFetch={apiFetch}
                                onOrgPatch={onOrgPatch}
                                onConfirmed={(grp) => handleOpenGroup(grp)}
                                showToast={showToast}
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    </React.Fragment>
                  );
                })
              )}
              <div ref={msgEndRef} />
            </div>

            {/* Phase 3: Native Approvals / Questions & Mid-Turn Steer Bar */}
            {activeGroup && (
              <>
                <PendingInteractionCards
                  compact
                  interactions={pendingInteractions.filter(
                    (i) => !i.groupId || i.groupId === activeGroup.id
                  )}
                  onRespond={async (interactionId, resolution) => {
                    const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/interaction/respond', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ interactionId, ...resolution })
                    });
                    if (res.ok) {
                      onOrgPatch(res);
                      showToast(resolution.behavior === 'allow' ? '已确认提交给 CLI' : '已拒绝执行');
                    } else {
                      showToast(res.error || '提交失败');
                    }
                    return res;
                  }}
                />
                <ActiveSteerBar
                  compact
                  tasks={activeTasks.filter((t) => !t.groupId || t.groupId === activeGroup.id)}
                  onSteer={async (taskId, text) => {
                    const res = await apiFetch<MobileOrgPatch & import('../types').SteerTurnResponse>(
                      '/api/mobile/org/steer',
                      {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          groupId: activeGroup.id,
                          taskId,
                          text
                        })
                      }
                    );
                    if (res.ok) {
                      onOrgPatch(res);
                      showToast('🧭 途中纠偏已注入当前轮次');
                    } else {
                      showToast(res.reason || res.error || '无法注入纠偏');
                    }
                    return {
                      ok: Boolean(res.ok),
                      outcome: res.outcome || (res.ok ? 'accepted' : 'rejected'),
                      protocol: res.protocol,
                      reason: res.reason || res.error,
                      steerId: res.steerId
                    };
                  }}
                  onCancelTask={async (taskId) => {
                    const res = await apiFetch<MobileOrgPatch>(`/api/mobile/tasks/${encodeURIComponent(taskId)}/cancel`, {
                      method: 'POST'
                    });
                    if (res.ok) {
                      onOrgPatch(res);
                      showToast('已中止该任务');
                    }
                  }}
                />
              </>
            )}

            {/* @Mention Quick Picker Strip */}
            {showMentionBar && (
              <div className="w-full min-w-0 shrink-0 overflow-x-auto overscroll-x-contain touch-pan-x border-t border-[#E2E2E2] bg-[#F7F7F7] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <div className="flex w-max items-center gap-1.5 px-3 py-2">
                  {activeGroupMembers
                    .filter((m) => m.kind !== 'user')
                    .map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => insertMention(m)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-[#E5E5E5] bg-white px-2.5 py-1 text-[12px] font-medium text-[#191919] active:bg-indigo-600 active:text-white"
                      >
                        <span>@{m.nickname}</span>
                      </button>
                    ))}
                </div>
              </div>
            )}

            {/* Scheduled Quota Auto-Resume Banner */}
            {activeGroupResumes.length > 0 && (
              <div className="w-full min-w-0 shrink-0 space-y-1.5 border-t border-amber-200/90 bg-[#FFFBE6] px-3 py-2">
                {activeGroupResumes.map((rec) => {
                  const cd = formatShortResetCountdown(rec.resumeAt);
                  const clockStr = new Date(rec.resumeAt).toLocaleTimeString('zh-CN', {
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false
                  });
                  const isBusy = busyResumeId === rec.id;
                  return (
                    <div key={rec.id} className="flex items-center justify-between gap-2 text-[12px] text-[#7A5200]">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 shrink-0 text-[#FA9D3B]" />
                        <span className="truncate">
                          <b>{rec.memberName}</b> · {clockStr}
                          {cd ? ` (${cd})` : ''} 自动续跑
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            setBusyResumeId(rec.id);
                            try {
                              const res = await apiFetch<MobileOrgPatch & { message?: string }>(
                                '/api/mobile/org/quota-resumes/run-now',
                                { method: 'POST', body: JSON.stringify({ id: rec.id }) }
                              );
                              onOrgPatch(res);
                              showToast(res.message || '已触发续跑');
                            } finally {
                              setBusyResumeId('');
                            }
                          }}
                          className="inline-flex items-center gap-0.5 rounded-[5px] bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white active:bg-indigo-700 disabled:opacity-50"
                        >
                          <Play className="h-2.5 w-2.5" />
                          续跑
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
                            setBusyResumeId(rec.id);
                            try {
                              const res = await apiFetch<MobileOrgPatch & { message?: string }>(
                                '/api/mobile/org/quota-resumes/cancel',
                                { method: 'POST', body: JSON.stringify({ id: rec.id }) }
                              );
                              onOrgPatch(res);
                              showToast(res.message || '已取消自动续跑');
                            } finally {
                              setBusyResumeId('');
                            }
                          }}
                          className="rounded-[5px] border border-[#E5D5A6] bg-white px-2 py-1 text-[11px] font-medium text-[#7A5200] disabled:opacity-50"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Authentic WeChat Bottom Input Bar (#F7F7F7 + white input + #07C160 Send / + Tray) */}
            <form
              onSubmit={(e) => void handleSendGroupMsg(e)}
              className="w-full min-w-0 shrink-0 border-t border-[#E5E5E5] bg-[#F7F7F7] px-2.5 pt-2"
              style={{ paddingBottom: showPlusTray ? '8px' : 'max(8px, env(safe-area-inset-bottom))' }}
            >
              {replyingMsg && (
                <div className="mb-1.5 flex items-center justify-between gap-2 rounded-[5px] bg-[#EAEAEA] px-2.5 py-1 text-[11.5px] text-[#555555]">
                  <span className="truncate">
                    {replyingMsg.senderName}：{replyingMsg.content.slice(0, 60)}
                  </span>
                  <button type="button" onClick={() => setReplyingMsg(null)} className="text-[#888888]">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <div className="flex items-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowPlusTray(false);
                    setShowMentionBar((v) => !v);
                  }}
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors ${
                    showMentionBar
                      ? 'border-indigo-600 bg-indigo-600 text-white'
                      : 'border-[#191919]/75 text-[#191919] active:bg-black/5'
                  }`}
                  title="@点名成员"
                >
                  <AtSign className="h-4.5 w-4.5" />
                </button>

                <textarea
                  rows={1}
                  value={composerText}
                  onFocus={() => setShowPlusTray(false)}
                  onChange={(e) => {
                    const val = e.target.value;
                    setComposerText(val);
                    if (val.endsWith('@')) setShowMentionBar(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSendGroupMsg();
                    }
                  }}
                  placeholder={activeGroup.kind === 'member_dm' ? `发给 ${activeGroup.name}...` : ''}
                  className="max-h-28 min-h-[38px] flex-1 resize-none rounded-[6px] bg-white px-3 py-2 text-[15px] leading-snug text-[#191919] placeholder-[#B2B2B2] outline-none"
                />

                {composerText.trim() ? (
                  <button
                    type="submit"
                    disabled={sending}
                    className="flex h-[38px] shrink-0 items-center justify-center rounded-[6px] bg-indigo-600 px-3.5 text-[14.5px] font-medium text-white active:bg-indigo-700 disabled:opacity-50"
                  >
                    {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : '发送'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setShowMentionBar(false);
                      setShowPlusTray((v) => !v);
                    }}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#191919] active:bg-black/5"
                    aria-label="更多功能"
                  >
                    <PlusCircle className="h-7 w-7 stroke-[1.6]" />
                  </button>
                )}
              </div>
            </form>

            {/* Authentic WeChat '+' 4-Tile Action Tray */}
            {showPlusTray && (
              <div
                className="grid shrink-0 grid-cols-4 gap-4 border-t border-[#E5E5E5] bg-[#F7F7F7] px-6 pt-5"
                style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setShowPlusTray(false);
                    setShowMemberStrip((v) => !v);
                  }}
                  className="flex flex-col items-center gap-1.5"
                >
                  <span className="flex h-14 w-14 items-center justify-center rounded-[14px] bg-white text-[#191919] active:bg-[#ECECEC]">
                    <Users className="h-6 w-6" />
                  </span>
                  <span className="text-[11.5px] text-[#666666]">{showMemberStrip ? '隐藏成员条' : '成员快捷条'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPlusTray(false);
                    setShowGroupInfo(true);
                  }}
                  className="flex flex-col items-center gap-1.5"
                >
                  <span className="flex h-14 w-14 items-center justify-center rounded-[14px] bg-white text-[#191919] active:bg-[#ECECEC]">
                    <FileText className="h-6 w-6" />
                  </span>
                  <span className="text-[11.5px] text-[#666666]">群文件 ({activeFiles.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPlusTray(false);
                    setShowGroupInfo(true);
                  }}
                  className="flex flex-col items-center gap-1.5"
                >
                  <span className="flex h-14 w-14 items-center justify-center rounded-[14px] bg-white text-[#191919] active:bg-[#ECECEC]">
                    <Settings2 className="h-6 w-6" />
                  </span>
                  <span className="text-[11.5px] text-[#666666]">聊天信息</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPlusTray(false);
                    setShowNewGroup(true);
                  }}
                  className="flex flex-col items-center gap-1.5"
                >
                  <span className="flex h-14 w-14 items-center justify-center rounded-[14px] bg-white text-[#191919] active:bg-[#ECECEC]">
                    <FolderPlus className="h-6 w-6" />
                  </span>
                  <span className="text-[11.5px] text-[#666666]">发起新群</span>
                </button>
              </div>
            )}
            </>
            )}
          </>
        )}
      </div>

      {/* WeChat Group Info & Settings Fullscreen Sheet */}
      {showGroupInfo && activeGroup && (
        <MobileGroupInfoSheet
          group={activeGroup}
          groupMembers={activeGroupMembers}
          allMembers={orgMembers}
          messages={activeMessages}
          sharedFiles={activeFiles}
          availableClis={availableClis}
          orgDecisionMode={orgDecisionMode}
          orgTickets={orgTickets}
          engineHealth={engineHealth}
          orgSchedules={orgSchedules}
          discussionSettings={orgDiscussionSettingsByGroup[activeGroup.id]}
          activeDiscussion={orgActiveDiscussionsByGroup[activeGroup.id] || null}
          topics={orgTopicsByGroup[activeGroup.id] || []}
          teamworkWorkflows={orgTeamworkWorkflowsByGroup[activeGroup.id] || []}
          teamworkRuns={orgTeamworkRunsByGroup[activeGroup.id] || []}
          globalWorkflowPolicy={globalWorkflowPolicy}
          muse={museConfig}
          showMemberStrip={showMemberStrip}
          onToggleMemberStrip={setShowMemberStrip}
          apiFetch={apiFetch}
          onOrgPatch={onOrgPatch}
          onSelectMember={(m) => setInspectMember(m)}
          onOpenSharedFile={(f) => void handleOpenSharedFile(f)}
          onGroupDeleted={() => {
            setShowGroupInfo(false);
            setMobileShowDetail(false);
            onSelectGroupId('ogrp-proj-default');
          }}
          onClose={() => setShowGroupInfo(false)}
          backHandlerRef={groupInfoBackRef}
          showToast={showToast}
        />
      )}

      {/* Member Process + Diff + Config Fullscreen Sheet */}
      {liveInspectMember && (
        <MobileMemberSheet
          member={liveInspectMember}
          group={activeGroup || undefined}
          muse={museConfig}
          recentCliMessages={recentCliMessages}
          availableClis={availableClis}
          apiFetch={apiFetch}
          onOrgPatch={onOrgPatch}
          onOpenDmGroup={(dm) => handleOpenGroup(dm)}
          onClose={() => setInspectMember(null)}
          showToast={showToast}
        />
      )}

      {/* Shared File Reader Modal */}
      {readingFile && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white">
          <div
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[#DCDCDC] bg-[#f4f5fa] px-2 pb-2"
            style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
          >
            <button
              type="button"
              onClick={() => setReadingFile(null)}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
            <div className="min-w-0 flex-1 truncate text-center text-[15px] font-semibold text-[#191919]">
              {readingFile.file.title}
            </div>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(readingFile.content);
                setCopiedFile(true);
                setTimeout(() => setCopiedFile(false), 1600);
              }}
              className="inline-flex h-8 items-center gap-1 rounded-[6px] bg-indigo-600 px-2.5 text-[12px] font-medium text-white"
            >
              {copiedFile ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedFile ? '已复制' : '复制'}
            </button>
          </div>
          <div
            className="flex-1 overflow-y-auto px-4 py-4"
            style={{ paddingBottom: 'max(24px, env(safe-area-inset-bottom))' }}
          >
            {readingFile.loading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-[#888888]">
                <Loader2 className="h-4 w-4 animate-spin text-indigo-600" /> 正在读取共享文件...
              </div>
            ) : (
              <pre className="whitespace-pre-wrap break-words font-sans text-[14px] leading-[1.72] text-[#191919]">
                {readingFile.content}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* New Project Group Modal */}
      {showNewGroup && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-3 sm:items-center"
          onClick={() => setShowNewGroup(false)}
        >
          <form
            onSubmit={(e) => void handleCreateProjectGroup(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="text-[16px] font-semibold text-[#191919]">发起项目群</div>
              <button type="button" onClick={() => setShowNewGroup(false)} className="p-1 text-[#888888]">
                <X className="h-5 w-5" />
              </button>
            </div>
            <input
              required
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="项目群名称（如：论文精读 / 移动端改造）"
              className="w-full rounded-[6px] border border-[#E5E5E5] bg-[#F7F7F7] px-3 py-2.5 text-[14px] text-[#191919] outline-none focus:border-indigo-600 focus:bg-white"
            />
            <input
              value={newGroupDesc}
              onChange={(e) => setNewGroupDesc(e.target.value)}
              placeholder="项目简介（可选）"
              className="w-full rounded-[6px] border border-[#E5E5E5] bg-[#F7F7F7] px-3 py-2.5 text-[13.5px] text-[#191919] outline-none focus:border-indigo-600 focus:bg-white"
            />
            <div className="space-y-1.5 rounded-lg border border-[#E5E5E5] bg-[#FAFAFA] p-2.5 text-[12px]">
              <label className="flex items-start gap-2 text-[#191919]">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={newGroupMuseThread}
                  onChange={(e) => setNewGroupMuseThread(e.target.checked)}
                />
                <span>
                  <b>开启独立 Muse 支线对话</b>（推荐，上下文隔离）
                </span>
              </label>
              {newGroupMuseThread && (
                <label className="ml-5 flex items-center gap-2 text-[11.5px] text-[#666666]">
                  <input
                    type="checkbox"
                    checked={newGroupMuseKickoff}
                    onChange={(e) => setNewGroupMuseKickoff(e.target.checked)}
                  />
                  首次同步附带项目交接开场白
                </label>
              )}
            </div>
            <button
              type="submit"
              disabled={!newGroupName.trim() || creatingGroup}
              className="w-full rounded-[6px] bg-indigo-600 py-2.5 text-[15px] font-medium text-white active:bg-indigo-700 disabled:opacity-45"
            >
              {creatingGroup ? '创建中...' : '创建项目群'}
            </button>
          </form>
        </div>
      )}

      {/* New Department Modal */}
      {showNewDept && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-3 sm:items-center"
          onClick={() => setShowNewDept(false)}
        >
          <form
            onSubmit={(e) => void handleCreateDepartment(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="text-[16px] font-semibold text-[#191919]">创建部门</div>
              <button type="button" onClick={() => setShowNewDept(false)} className="p-1 text-[#888888]">
                <X className="h-5 w-5" />
              </button>
            </div>
            <input
              required
              value={deptName}
              onChange={(e) => setDeptName(e.target.value)}
              placeholder="部门名称（如：研发部 / 调研部）"
              className="w-full rounded-[6px] border border-[#E5E5E5] bg-[#F7F7F7] px-3 py-2.5 text-[14px] text-[#191919] outline-none focus:border-indigo-600 focus:bg-white"
            />
            <input
              value={deptDesc}
              onChange={(e) => setDeptDesc(e.target.value)}
              placeholder="职责简介（可选）"
              className="w-full rounded-[6px] border border-[#E5E5E5] bg-[#F7F7F7] px-3 py-2.5 text-[13.5px] text-[#191919] outline-none focus:border-indigo-600 focus:bg-white"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setDeptLeadMode('cli_lead')}
                className={`rounded-[6px] border p-2.5 text-left text-[12.5px] font-medium ${
                  deptLeadMode === 'cli_lead'
                    ? 'border-indigo-600 bg-indigo-600 text-white'
                    : 'border-[#E5E5E5] bg-white text-[#191919]'
                }`}
              >
                CLI 主管并行带队
              </button>
              <button
                type="button"
                onClick={() => setDeptLeadMode('muse_direct')}
                className={`rounded-[6px] border p-2.5 text-left text-[12.5px] font-medium ${
                  deptLeadMode === 'muse_direct'
                    ? 'border-indigo-600 bg-indigo-600 text-white'
                    : 'border-[#E5E5E5] bg-white text-[#191919]'
                }`}
              >
                Muse 秘书直管
              </button>
            </div>
            {deptLeadMode === 'cli_lead' && availableClis.length > 0 && (
              <select
                value={deptLeadCli}
                onChange={(e) => setDeptLeadCli(e.target.value)}
                className="w-full rounded-[6px] border border-[#E5E5E5] bg-white px-3 py-2 text-[13px] text-[#191919]"
              >
                {availableClis.map((c) => (
                  <option key={c.id} value={c.id}>
                    部门主管引擎：{c.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="submit"
              disabled={!deptName.trim() || creatingDept}
              className="w-full rounded-[6px] bg-indigo-600 py-2.5 text-[15px] font-medium text-white active:bg-indigo-700 disabled:opacity-45"
            >
              {creatingDept ? '创建中...' : '创建部门'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
