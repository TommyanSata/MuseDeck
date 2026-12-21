import { DecisionCardDeck, useDecisionCards, reviseDecision } from './DecisionCardDeck';
import { ComposerQueueStack, useComposerQueue } from './ui/ComposerQueueStack';
import { TurnStepsGroup, TaskSteps } from './ui/TurnStepsGroup';
import { NextSteps, splitNext } from './ui/NextSteps';
import { ChatRichBody } from './MuseReplyView';
import { SegmentedControl } from './ui/SegmentedControl';
import { GroupWorkflowView } from './GroupWorkflowView';
import { DiffReviewPanel } from './DiffReviewPanel';
import {DailySettings, ProjectPolicySettings, WatchSettings} from './ProjectLaunch';
import { MuseChatView } from './MuseChatView';
import { TicketLedgerPanel } from './TicketLedgerPanel';
import {
  ActiveDiscussionBanner,
  GroupDiscussionSettingsCard,
  GroupTopicBar
} from './GroupDiscussionPanel';
import { ActiveSteerBar, PendingInteractionCards } from './LiveTaskControlBar';
import { TeamworkCanvasModal } from './TeamworkCanvasModal';
import { modelsFor } from '../staffing';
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
  Globe,
  Headphones,
  Layers,
  Link2,
  Loader2,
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
  Unlink,
  UserMinus,
  UserPlus,
  Users,
  Workflow,
  X
} from 'lucide-react';
import {
  ActiveStreamingTaskItem,
  DetectedCli,
  DiscussionRunRecord,
  DispatchTicketRecord,
  EngineHealthItem,
  FmcState,
  GroupDiscussionSettings,
  GroupTopicRecord,
  OrgChatGroup,
  OrgChatMessage,
  OrgDecisionMode,
  OrgMember,
  OrgSharedFile,
  PendingInteractionItem,
  PermissionLevel,
  PublishedMdDocItem,
  PublishedPodcastItem,
  PublishedSpaceItem,
  ScheduledJobRecord,
  TeamworkWorkflowRecord,
  TunnelStatusEvent,
  WorkflowRunState,
  WorkspaceStatusInfo
} from '../types';
import { getProjectMuseThreadId } from '../../electron/museReply';
import {
  formatOrgMemberDisplay,
  getMemberVisualState,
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
  initialView?: 'muse' | 'group';
  tunnelStatus?: TunnelStatusEvent;
  workflowStatus?: WorkflowRunState | null;
  onChangePermission?: (level: PermissionLevel) => Promise<void>;
  onCopyBrief?: () => Promise<void>;
  copiedBrief?: boolean;
  onNavigateBridge?: () => void;
  onNavigateClis?: () => void;
  onOpenSystemLogs?: () => void;
  onBackToMainMuse?: () => void;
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
  initialView,
  tunnelStatus,
  workflowStatus,
  onChangePermission,
  onCopyBrief,
  copiedBrief = false,
  onNavigateBridge,
  onNavigateClis,
  onOpenSystemLogs,
  onBackToMainMuse,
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
  const [activeTopicId, setActiveTopicId] = useState('');
  const [groupCanvasMode, setGroupCanvasMode] = useState<'chat' | 'workflow'>('chat');
  const [groupTopics, setGroupTopics] = useState<GroupTopicRecord[]>([]);
  const [discussionSettings, setDiscussionSettings] = useState<GroupDiscussionSettings>({
    groupId,
    mode: 'mentions',
    memberOrder: [],
    maxRounds: 3,
    updatedAt: 0
  });
  const [activeDiscussion, setActiveDiscussion] = useState<DiscussionRunRecord | null>(null);

  const allGroupMessages = useMemo(
    () => (state.orgMessages || []).filter((m) => m.groupId === groupId),
    [state.orgMessages, groupId]
  );
  const messages = useMemo(
    () =>
      activeTopicId
        ? allGroupMessages.filter((m) => m.topicId === activeTopicId)
        : allGroupMessages.filter((m) => !m.topicId),
    [allGroupMessages, activeTopicId]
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
  type WorkTab = 'status' | 'ledger' | 'diff' | 'files' | 'org';
  const [rightTab, setRightTab] = useState<WorkTab>('status');
  const [widths, setWidths] = useState({normal:380, diff:600});
  const widthKey = rightTab === 'diff' ? 'diff' : 'normal';
  const [recipientId,setRecipientId] = useState('');
  const recipients = groupMembers.filter(m=>m.kind==='cli');
  const reviewPath = group?.repoPath || state.projects.find(p=>p.id===group?.projectId)?.repoPath;
  const recipient = recipients.find(m=>m.id===recipientId) || recipients[0];
  const cards=useDecisionCards();
  const [groupTickets, setGroupTickets] = useState<DispatchTicketRecord[]>([]);
  const [engineHealth, setEngineHealth] = useState<EngineHealthItem[]>([]);
  const [groupSchedules, setGroupSchedules] = useState<ScheduledJobRecord[]>([]);
  const [activeTasks, setActiveTasks] = useState<ActiveStreamingTaskItem[]>([]);
  const [pendingInteractions, setPendingInteractions] = useState<PendingInteractionItem[]>([]);
  const [teamworkWorkflows, setTeamworkWorkflows] = useState<TeamworkWorkflowRecord[]>([]);
  const [showTeamworkModal, setShowTeamworkModal] = useState(false);

  const isProjectGroup = group?.kind === 'project';
  const isNonDefaultProject = Boolean(isProjectGroup && group && group.id !== 'ogrp-proj-default');
  const museThreadId = getProjectMuseThreadId(group?.id);
  const museBinding = isProjectGroup ? state.muse.threads?.[museThreadId] : undefined;
  const museUnread = isNonDefaultProject ? museBinding?.unreadCount || 0 : 0;

  const resolveInitialProjectView = (targetGroup?: OrgChatGroup): 'muse' | 'group' => {
    if (!targetGroup || targetGroup.kind !== 'project') return 'group';
    if (initialView === 'muse' || initialView === 'group') return initialView;
    if (targetGroup.lastActiveView === 'muse' || targetGroup.lastActiveView === 'group') {
      return targetGroup.lastActiveView;
    }
    const members = targetGroup.memberIds
      .map((id) => memberMap.get(id))
      .filter((x): x is OrgMember => Boolean(x));
    const cliMembers = members.filter((m) => m.kind === 'cli');
    const busyCount = cliMembers.filter((m) => m.status === 'busy').length;
    const unread =
      targetGroup.id !== 'ogrp-proj-default'
        ? state.muse.threads?.[getProjectMuseThreadId(targetGroup.id)]?.unreadCount || 0
        : 0;
    if (cliMembers.length === 0 || (unread > 0 && busyCount === 0)) return 'muse';
    return 'group';
  };

  const [projectView, setProjectView] = useState<'muse' | 'group'>(() =>
    resolveInitialProjectView(group)
  );
  const [museWebOpenReq, setMuseWebOpenReq] = useState(false);
  const [projSpaces, setProjSpaces] = useState<PublishedSpaceItem[]>([]);
  const [projMdDocs, setProjMdDocs] = useState<PublishedMdDocItem[]>([]);
  const [projPodcasts, setProjPodcasts] = useState<PublishedPodcastItem[]>([]);
  const [threadUrlDraft, setThreadUrlDraft] = useState('');
  const [threadCfgBusy, setThreadCfgBusy] = useState('');
  const [threadCfgTip, setThreadCfgTip] = useState('');
  useEffect(() => { setRightTab('status'); setRecipientId(''); }, [groupId]);
  const prevGroupIdRef = useRef(groupId);

  const handleSwitchProjectView = (next: 'muse' | 'group', openWeb = false) => {
    if (next === 'group') {
      setMuseWebOpenReq(false);
      void window.fmc?.hideEmbeddedViews?.();
    } else if (openWeb) {
      setMuseWebOpenReq(true);
    } else {
      setMuseWebOpenReq(false);
    }
    setProjectView(next);
    if (group && group.kind === 'project') {
      void window.fmc.orgSetGroupLastActiveView?.(group.id, next).then((r) => {
        if (r?.state) onStateChange(r.state);
      }).catch(() => {});
    }
  };

  const refreshGroupLive = async () => {
    try {
      const [live, twList] = await Promise.all([
        window.fmc.orgListGroupLive?.(groupId) ?? Promise.resolve(null),
        window.fmc.orgListTeamworkWorkflows?.(groupId) ?? Promise.resolve([])
      ]);
      if (live) {
        setActiveTasks(Array.isArray(live.activeTasks) ? live.activeTasks : []);
        setPendingInteractions(Array.isArray(live.pendingInteractions) ? live.pendingInteractions : []);
      }
      if (Array.isArray(twList)) {
        setTeamworkWorkflows(twList);
      }
    } catch {
      // ignore
    }
  };

  const refreshLedger = async () => {
    if (!group || group.kind !== 'project') return;
    try {
      const [tList, hList, sList, topList, dSet, dAct] = await Promise.all([
        window.fmc.orgListTickets?.({ groupId: group.id, limit: 40 }) ?? Promise.resolve([]),
        window.fmc.orgListEngineHealth?.() ?? Promise.resolve([]),
        window.fmc.orgListSchedules?.(group.id) ?? Promise.resolve([]),
        window.fmc.orgListTopics?.(group.id) ?? Promise.resolve([]),
        window.fmc.orgGetDiscussionSettings?.(group.id) ?? Promise.resolve(null),
        window.fmc.orgGetActiveDiscussion?.(group.id) ?? Promise.resolve(null)
      ]);
      setGroupTickets(Array.isArray(tList) ? tList : []);
      setEngineHealth(Array.isArray(hList) ? hList : []);
      setGroupSchedules(Array.isArray(sList) ? sList : []);
      setGroupTopics(Array.isArray(topList) ? topList : []);
      if (dSet) setDiscussionSettings(dSet);
      setActiveDiscussion(dAct || null);
    } catch {
      // ignore transient load failures
    }
  };

  useEffect(() => {
    setActiveTopicId('');
    void refreshGroupLive();
    if (prevGroupIdRef.current !== groupId) {
      prevGroupIdRef.current = groupId;
      setMuseWebOpenReq(false);
      setThreadCfgTip('');
      setThreadUrlDraft('');
      setProjectView(resolveInitialProjectView(group));
    }
  }, [groupId]);

  useEffect(() => {
    if (!isNonDefaultProject || !group?.projectId) {
      setProjSpaces([]);
      setProjMdDocs([]);
      setProjPodcasts([]);
      return;
    }
    const pid = group.projectId;
    const syncSpaces = (list: PublishedSpaceItem[]) =>
      setProjSpaces(list.filter((s) => s.projectId === pid));
    const syncMd = (list: PublishedMdDocItem[]) =>
      setProjMdDocs(list.filter((d) => d.projectId === pid));
    const syncPod = (list: PublishedPodcastItem[]) =>
      setProjPodcasts(list.filter((p) => p.projectId === pid));
    void window.fmc.listSpaces?.().then(syncSpaces).catch(() => {});
    void window.fmc.listMdDocs?.().then(syncMd).catch(() => {});
    void window.fmc.listPodcasts?.().then(syncPod).catch(() => {});
    const offS = window.fmc.onEvent?.('spaces:updated', (p) => Array.isArray(p) && syncSpaces(p as PublishedSpaceItem[]));
    const offM = window.fmc.onEvent?.('mddocs:updated', (p) => Array.isArray(p) && syncMd(p as PublishedMdDocItem[]));
    const offP = window.fmc.onEvent?.('podcasts:updated', (p) => Array.isArray(p) && syncPod(p as PublishedPodcastItem[]));
    return () => {
      offS?.();
      offM?.();
      offP?.();
    };
  }, [isNonDefaultProject, group?.projectId]);

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    if (window.fmc?.onEvent) {
      unsubs.push(
        window.fmc.onEvent('task:started', () => void refreshGroupLive()),
        window.fmc.onEvent('task:finished', () => void refreshGroupLive()),
        window.fmc.onEvent('interaction:requested', (payload) => {
          const item = payload as PendingInteractionItem;
          if (!item || (item.groupId && item.groupId !== groupId)) return;
          setPendingInteractions((prev) =>
            prev.some((p) => p.id === item.id) ? prev : [...prev, item]
          );
        }),
        window.fmc.onEvent('interaction:resolved', (payload) => {
          const item = payload as PendingInteractionItem;
          if (!item?.id) return;
          setPendingInteractions((prev) => prev.filter((p) => p.id !== item.id));
        }),
        window.fmc.onEvent('task:stream', (payload) => {
          const ev = payload as {
            taskId?: string;
            groupId?: string;
            liveActivity?: string;
            protocol?: string;
            supportsSteer?: boolean;
          };
          if (!ev?.taskId || (ev.groupId && ev.groupId !== groupId)) return;
          setActiveTasks((prev) =>
            prev.map((t) =>
              t.taskId === ev.taskId
                ? {
                    ...t,
                    liveActivity: ev.liveActivity ?? t.liveActivity,
                    protocol: ev.protocol ?? t.protocol,
                    supportsSteer: ev.supportsSteer ?? t.supportsSteer
                  }
                : t
            )
          );
        })
      );
    }
    return () => {
      for (const fn of unsubs) fn();
    };
  }, [groupId]);

  useEffect(() => {
    if (!group || group.kind !== 'project') {
      setGroupTickets([]);
      setGroupSchedules([]);
      setGroupTopics([]);
      setActiveDiscussion(null);
      return;
    }
    void refreshLedger();
  }, [group?.id, group?.kind, allGroupMessages.length]);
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
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceStatusInfo | null>(null);

  // Lightweight check for Project Brain workspace status (Git worktree / conflict state only; never auto-scans external CLI logs)
  useEffect(() => {
    setWorkspaceStatus(null);
    if (!group || group.kind !== 'project' || !group.projectId) {
      return;
    }
    let cancelled = false;
    const pid = group.projectId;
    void window.fmc
      .getProjectBrain(pid)
      .catch(() => null)
      .then((snap) => {
        if (cancelled) return;
        setWorkspaceStatus(snap?.workspaceStatus || null);
      });
    return () => {
      cancelled = true;
    };
  }, [group?.id, group?.projectId, group?.repoPath]);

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

  const [expandedTeams,setExpandedTeams] = useState<string[]>([]);
  const teamKey = (m:OrgMember)=>[groupId,m.departmentId,m.teamName].join(':');
  const teamOf = (m:OrgMember)=>groupMembers.filter(peer=>peer.id!==m.id && !!m.teamName && teamKey(peer)===teamKey(m));
  const visibleRoster = groupMembers.filter(m=>m.kind!=='user' && (m.isTeamLead || m.isDepartmentLead ||
    !teamOf(m).some(p=>p.isTeamLead) || expandedTeams.includes(teamKey(m))))
    .sort((a,b)=> Number(b.kind==='muse')-Number(a.kind==='muse') || Number(!!b.isDepartmentLead)-Number(!!a.isDepartmentLead) || Number(!!b.isTeamLead)-Number(!!a.isTeamLead));
  // Per-member CLI analysis process summary for this project
  const memberProcessStats = useMemo(() => {
    const map = new Map<string, { msgCount: number; sessionCount: number; latestSnippet: string; running: boolean }>();

    for (const m of groupMembers) {
      if (m.kind !== 'cli' || !m.cliId) continue;
      const cliMsgs = (state.messages || []).filter(msg=>msg.sessionId===`org:${groupId}:${m.id}`);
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
        sessionCount: Number(cliMsgs.length > 0),
        latestSnippet: snippet,
        running: cliMsgs.some((x) => x.status === 'running')
      });
    }
    return map;
  }, [groupId, groupMembers, state.messages]);

  const invitableExistingMembers = useMemo(() => {
    if (!group) return [];
    const currentSet = new Set(group.memberIds);
    return allMembers.filter((m) => m.kind === 'cli' && !currentSet.has(m.id));
  }, [allMembers, group]);

  const openInvitePicker = () => {
    const first = clis.find((c) => c.installed && c.config.enabled);
    setInviteCliId(first?.id || '');
    setInviteModel(modelsFor(first)[0] || '');
    setInviteNickname('');
    setInvitePersona('');
    setInviteAsLead(false);
    setShowInviteModal(true);
  };

  const handleOpenMemberWindow = (m: OrgMember) => {
    if (m.kind === 'user') return;
    if (m.kind === 'muse') {
      if (group && group.kind === 'project') {
        void window.fmc.openPopoutWindow({
          kind: 'group',
          groupId: group.id,
          initialView: 'muse',
          title: `${group.name} · 与 Muse 对话 — MuseDeck`
        });
      } else {
        void window.fmc.openPopoutWindow({ kind: 'muse', title: 'Muse 总管 — MuseDeck' });
      }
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
    if(!inviteNickname.trim() && groupMembers.some(m=>m.cliId===inviteCliId)){
      alert('本群已有相同 CLI，请给新岗位设置独立昵称，方便精准 @。');return;
    }
    if(groupMembers.some(m=>m.nickname===inviteNickname.trim())){alert('群内已有同名员工，请更换昵称。');return}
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
  const draggingRight = useRef<{x:number; width:number; key:'normal'|'diff'} | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, groupId]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRight.current) return;
      const {x,width,key} = draggingRight.current;
      const next = Math.max(key === 'diff' ? 420 : 300, Math.min(900, width+x-e.clientX));
      setWidths(prev=>({...prev,[key]:next}));
    };
    const onUp = () => {
      draggingRight.current = null;
      document.body.style.cursor = '';
    };
    window.addEventListener('blur', onUp);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      if (draggingRight.current) onUp();
      window.removeEventListener('blur', onUp);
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
    const before = draft.slice(0,cursor).replace(/@[^\s@]*$/,'')+`@${disp} `;
    setDraft(before + draft.slice(cursor));
    setMentionQuery(null);
    textareaRef.current?.focus();
  };

  type GroupDraft={text:string; targets:string[]; reply:OrgChatMessage|null};
  const sendingRef=useRef(false);
  const targetIds=(content:string)=>{
    const mentioned=recipients.filter(m=>{
      const names=[m.nickname,formatOrgMemberDisplay(m)];
      if(m.cliId && recipients.filter(r=>r.cliId===m.cliId).length===1) names.push(m.cliId);
      return names.some(name=>{
        const start=content.toLowerCase().indexOf('@'+name.toLowerCase());
        return start>=0 && /[\s,，。；;：:！!？?）)】\]]/.test(content[start+name.length+1] || ' ');
      });
    });
    if(mentioned.length)return mentioned.map(m=>m.id);
    if(group?.kind==='member_dm')return recipients.map(m=>m.id);
    if(content.includes('@') || activeDiscussion)return [];
    const busy=recipients.filter(m=>m.status==='busy'||activeTasks.some(t=>t.memberId===m.id));
    return busy.length===1 ? [busy[0].id] : [];
  };
  const dispatch=async(item:GroupDraft,now:boolean)=>{
    if(now && item.targets.length===1){
      const live=await window.fmc.orgListGroupLive(groupId);
      const matches=live.activeTasks.filter(t=>t.memberId===item.targets[0] && (!t.groupId || t.groupId===groupId));
      if(matches.length===1 && matches[0].supportsSteer){
        const result=await window.fmc.orgSteerMember({groupId,topicId:activeTopicId || undefined,
          memberId:item.targets[0],taskId:matches[0].taskId,text:item.text});
        if(result.ok)return;
        if(result.outcome==='rejected')throw new Error(result.reason || '纠偏被拒绝');
      }
    }
    const res=await window.fmc.orgSendGroupMessage({groupId,topicId:activeTopicId || undefined,
      content:item.text,replyToMessageId:item.reply?.id});
    onStateChange(res.state);
  };
  const queue=useComposerQueue<GroupDraft>(JSON.stringify(['group',groupId,activeTopicId]),{
    busy:async item=>{
      if(sendingRef.current)return true;
      const live=await window.fmc.orgListGroupLive(groupId);
      if(live.activeTasks.some(t=>t.memberId && item.targets.includes(t.memberId)))return true;
      const latest=await window.fmc.getState?.();
      return Boolean(latest?.orgMembers?.some(m=>item.targets.includes(m.id) && m.status==='busy'));
    },
    deliver:dispatch,
    edit:item=>{
      setDraft(prev=>[item.text,prev].filter(Boolean).join('\n'));
      setReplyTarget(item.reply);
      textareaRef.current?.focus();
    }
  });
  const handleSend = async (override?: string) => {
    const content = (override ?? draft).trim();
    if (!content || !group) return;
    const item={text:content,targets:targetIds(content),reply:replyTarget};
    const busy=item.targets.some(id=>memberMap.get(id)?.status==='busy'||activeTasks.some(t=>t.memberId===id));
    if(!override && (busy || sendingRef.current || queue.state.items.some(row=>!row.removedUntil))){
      queue.add(item);
      setDraft('');setReplyTarget(null);setMentionQuery(null);
      return;
    }
    if(sendingRef.current)return;
    sendingRef.current=true;
    setSending(true);
    if(!override)setDraft('');
    setReplyTarget(null);
    setMentionQuery(null);
    try {
      await dispatch(item,false);
    } catch(error) {
      if(!override)setDraft(prev=>[content,prev].filter(Boolean).join('\n'));
      setReplyTarget(prev=>prev || item.reply);
      window.alert('发送失败：'+String(error));
    } finally {
      sendingRef.current=false;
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
      <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--muted)]">
        请在左侧选择一个项目群或部门群
      </div>
    );
  }

  const projectArtifactCount = projSpaces.length + projMdDocs.length + projPodcasts.length;

  const projectViewSwitcher = isProjectGroup ? (
    <div className="inline-flex shrink-0 items-center rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] p-0.5 text-[11.5px] font-semibold">
      <button
        type="button"
        onClick={() => handleSwitchProjectView('muse')}
        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 transition-all ${
          projectView === 'muse'
            ? 'bg-[var(--bg-floating)] text-[var(--ink)] shadow-2xs'
            : 'text-[var(--muted)] hover:text-[var(--ink)]'
        }`}
      >
        <Sparkles className="h-3 w-3 shrink-0 text-indigo-600" />
        <span className="xl:hidden">与 Muse</span>
        <span className="hidden xl:inline">与 Muse 对话</span>
        {museUnread > 0 && projectView !== 'muse' && (
          <span className="ml-0.5 inline-flex min-w-[15px] items-center justify-center rounded-full bg-indigo-600 px-1 text-[9.5px] font-semibold text-white">
            {museUnread}
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={() => handleSwitchProjectView('group')}
        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 transition-all ${
          projectView === 'group'
            ? 'bg-[var(--bg-floating)] text-[var(--ink)] shadow-2xs'
            : 'text-[var(--muted)] hover:text-[var(--ink)]'
        }`}
      >
        <Users className="h-3 w-3 shrink-0" />
        <span className="xl:hidden">群聊</span>
        <span className="hidden xl:inline">团队群聊</span>
      </button>
    </div>
  ) : null;

  if (isProjectGroup && projectView === 'muse') {
    return (
      <div className="flex h-full flex-1 flex-col overflow-hidden bg-[var(--bg-floating)]">
        <MuseChatView
          key={`${group.id}:${museThreadId}`}
          state={state}
          clis={clis}
          tunnelStatus={tunnelStatus || { state: 'stopped' }}
          workflowStatus={workflowStatus ?? null}
          onChangePermission={
            onChangePermission ||
            (async (level) => {
              const next = await window.fmc.setPermissionLevel(level);
              onStateChange(next);
            })
          }
          onCopyBrief={
            onCopyBrief ||
            (async () => {
              const text = await window.fmc.getMuseBrief();
              await navigator.clipboard.writeText(text);
            })
          }
          copiedBrief={copiedBrief}
          onNavigateBridge={onNavigateBridge || (() => {})}
          onNavigateClis={onNavigateClis || (() => {})}
          onStateChange={onStateChange}
          onOpenOrgGroup={onSelectGroup}
          isPopout={isPopout}
          threadId={museThreadId}
          scopeGroup={group}
          initialViewMode={museWebOpenReq ? 'web' : undefined}
          onBackToMainMuse={onBackToMainMuse}
          onOpenSystemLogs={onOpenSystemLogs}
          headerLeftSlot={
            <div className="flex min-w-0 items-center gap-2.5">
              <OrgGroupMosaicAvatar members={groupMembers} muse={state.muse} clis={clis} size="sm" />
              <h2 className="max-w-[180px] truncate text-[14px] font-bold tracking-tight text-[var(--ink)]">
                {group.name}
              </h2>
              {projectViewSwitcher}
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-1 overflow-hidden bg-[var(--bg-floating)] text-[var(--ink)]">
      {/* Center Group IM Area */}
      <div className="flex min-w-0 flex-1 flex-col bg-[var(--canvas)]">
        {/* Translucent Crisp Header */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-[var(--line)] bg-[var(--bg-floating)] px-3.5 backdrop-blur-md">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
            {group.kind === 'member_dm' ? (
              <OrgMemberAvatar
                member={groupMembers.find((m) => m.kind === 'cli')}
                muse={state.muse}
                clis={clis}
                size="sm"
              />
            ) : (
              <OrgGroupMosaicAvatar members={groupMembers} muse={state.muse} clis={clis} size="sm" />
            )}
            <div className="min-w-0 flex-1 overflow-hidden">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="min-w-0 truncate text-[14px] font-bold tracking-tight text-[var(--ink)]" title={group.name}>
                  {group.name}
                </h2>
                {group.kind === 'project' && (
                  <SegmentedControl
                    label="群聊与流程图切换"
                    value={groupCanvasMode}
                    options={[
                      ['chat', '群聊'],
                      ['workflow', '流程图']
                    ]}
                    onChange={setGroupCanvasMode}
                  />
                )}
                {projectViewSwitcher}
                <span
                  className={`hidden shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-semibold 2xl:inline-flex ${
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
                    className={`hidden shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium 2xl:inline-flex ${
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
              <div className="hidden truncate text-[11px] text-[var(--muted)] 2xl:block">
                {group.kind === 'department'
                  ? '部门群用于管理部门员工与选择员工私聊 · 双击成员可独立小窗查看分析过程'
                  : group.kind === 'member_dm'
                    ? '老板与成员的独立私聊窗口 · 支持独立弹窗并行查看'
                    : '双击右侧成员或头像弹出独立小窗查看 CLI 分析过程 · 输入 @ 可直接指派成员'}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <div className="mr-1 hidden items-center -space-x-1.5 2xl:flex">
              {groupMembers
                .filter((m) => m.kind !== 'user')
                .slice(0, 6)
                .map((m) => (
                  <div key={m.id} className="rounded-full ring-2 ring-[var(--line)] transition-transform hover:z-10 hover:scale-105">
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
                {group.kind === 'project' && (
                  <button
                    type="button"
                    onClick={() => {
                      void refreshGroupLive();
                      setShowTeamworkModal(true);
                    }}
                    className="relative inline-flex h-8 items-center gap-1.5 rounded-xl border border-violet-200 bg-violet-50/70 px-2.5 text-[11.5px] font-semibold text-violet-700 shadow-2xs transition-colors hover:bg-violet-100/80"
                    title="打开可视化团队编排 DAG 画布（支持并行广播、汇聚、评审回环与 Muse 一句话起草）"
                  >
                    <Workflow className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">编排画布</span>
                    {teamworkWorkflows.some((w) => w.latestRun?.status === 'running') && (
                      <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" title="有工作流正在后台运行" />
                    )}
                  </button>
                )}
                {group.kind === 'project' && group.projectId && (
                  <button
                    type="button"
                    onClick={() => setShowBrainModal(true)}
                    className="relative inline-flex h-8 items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 px-2 text-[11.5px] font-semibold text-indigo-700 shadow-2xs transition-colors hover:bg-indigo-100/80"
                    title="打开完整项目知识库（9 份核心档案、多会话绑定、企业治理与验收、外部同步）"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span className="hidden xl:inline">知识库</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void openGuestShareModal()}
                  className="inline-flex h-8 items-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] shadow-2xs transition-colors hover:border-[var(--line)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                  title="生成 24 小时访客只读分享链接（仅查看本群进度，不可操作）"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  <span className="hidden 2xl:inline">访客分享</span>
                </button>
                <button
                  type="button"
                  onClick={openInvitePicker}
                  className="inline-flex h-8 items-center gap-1 rounded-xl bg-[#0f172a] px-2.5 text-[11.5px] font-semibold text-white shadow-2xs transition-colors hover:bg-[#1e293b]"
                  title={group.kind === 'department' ? '向本部门添加或拉入员工' : '拉员工或部门主管进群'}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span className="hidden lg:inline">{group.kind === 'department' ? '添加员工' : '拉员工进群'}</span>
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
                className="inline-flex h-8 items-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] shadow-2xs transition-colors hover:border-[var(--line)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                title="在独立窗口中打开此聊天（可同时打开多个群观察联动）"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span className="hidden 2xl:inline">独立窗口</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setRightOpen((v) => !v)}
              className={`flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
                rightOpen
                  ? 'border-[var(--line)] bg-[var(--bg-subtle)] text-[var(--ink)]'
                  : 'border-transparent text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]'
              }`}
              title={rightOpen ? '收起右栏' : '展开右栏'}
            >
              {rightOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {group.kind === 'project' && groupCanvasMode === 'workflow' ? (
          <GroupWorkflowView
            groupId={group.id}
            onDispatchToChat={async (text) => {
              const res = await window.fmc.orgSendGroupMessage({ groupId: group.id, content: text });
              onStateChange(res.state);
            }}
            onSwitchToChat={() => setGroupCanvasMode('chat')}
          />
        ) : (
          <>

        {/* Per-Group Sub-Topic Strip + Discussion Mode Pill */}
        {group.kind === 'project' && (
          <GroupTopicBar
            topics={groupTopics}
            activeTopicId={activeTopicId}
            mode={discussionSettings.mode}
            onSelectTopic={setActiveTopicId}
            onCreateTopic={async (title) => {
              const created = await window.fmc.orgCreateTopic(group.id, title);
              await refreshLedger();
              if (created?.id) setActiveTopicId(created.id);
            }}
            onOpenSettings={() => {
              setRightOpen(true);
              setRightTab('org');
            }}
          />
        )}

        {/* Active Structured Discussion Control Strip */}
        {group.kind === 'project' && activeDiscussion && (
          <ActiveDiscussionBanner
            run={activeDiscussion}
            onControl={async (action) => {
              await window.fmc.orgControlDiscussion(activeDiscussion.id, action);
              await refreshLedger();
            }}
          />
        )}

        {/* Message Stream */}
        <div className="flex-1 overflow-y-auto px-5 py-5">
          <div className="mx-auto max-w-[var(--thread-column)] space-y-4">
          {messages.length === 0 ? (
            <div className="mx-auto flex max-w-md flex-col items-center justify-center py-20 text-center">
              <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#1e293b] to-[#0f172a] text-amber-300 shadow-card ring-4 ring-slate-900/[0.04]">
                <Sparkles className="h-6 w-6" />
              </div>
              <div className="text-[15.5px] font-bold tracking-tight text-[var(--ink)]">欢迎来到「{group.name}」</div>
              <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--muted)]">
                直接发任务将由 <span className="font-semibold text-[var(--ink)]">Muse总管</span> 评估并弹出成员确认卡；输入{' '}
                <kbd className="rounded-md border border-[var(--line)] bg-[var(--bg-floating)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink)] shadow-2xs">
                  @
                </kbd>{' '}
                可直接点名任意 CLI 成员或部门主管执行。
              </p>
            </div>
          ) : (
            (() => {
              const lastReply = messages.reduce((last,m,i)=>m.senderKind==='user' ? -1 :
                ['chat','report'].includes(m.kind) ? i : last,-1);
              const renderMessage = (original: OrgChatMessage, idx:number) => {
              const parsed = original.senderKind==='user' ? {body:original.content,suggestions:[]} : splitNext(original.content);
              const msg = {...original,content:parsed.body};
              if (msg.kind === 'system') {
                return (
                  <div key={msg.id} className="flex justify-center">
                    <span className="rounded-full border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-1 text-[11px] text-[var(--muted)] shadow-2xs">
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
                  {!isUser && <OrgMemberAvatar
                    member={sender}
                    muse={state.muse}
                    clis={clis}
                    size="sm"
                    onDoubleClick={() => sender && handleOpenMemberWindow(sender)}
                  />}

                  <div className={`flex min-w-0 flex-col ${isUser ? 'max-w-[80%] items-end' : 'flex-1 items-start'}`}>
                    <div className={`mb-1 flex items-center gap-2 px-0.5 text-[11px] ${isUser ? 'flex-row-reverse' : ''}`}>
                      <span
                        onDoubleClick={() => sender && handleOpenMemberWindow(sender)}
                        className="cursor-pointer font-semibold text-[var(--ink)] hover:text-[var(--ink)] hover:underline"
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
                      <span className="font-mono text-[10px] text-[var(--muted)] tabular-nums">
                        {new Date(msg.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                      </span>

                    </div>

                    <div
                      className={isUser ? 'turn-user' : 'min-w-0 w-full text-[var(--ink)]'}
                    >
                      {msg.replyToSnippet && (
                        <div
                          className={`mb-2 rounded-r border-l-2 pl-2.5 py-1 text-[11px] ${
                            isUser ? 'border-[var(--line)] text-[var(--muted)]' : 'border-zinc-300 bg-[var(--bg-subtle)] text-[var(--muted)]'
                          }`}
                        >
                          <div className="font-semibold">{msg.replyToSenderName}</div>
                          <div className="truncate">{msg.replyToSnippet}</div>
                        </div>
                      )}

                      <ChatRichBody text={msg.content} isUser={isUser}/>

                      {attachedFiles.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {attachedFiles.map((f) => (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() => void handleOpenFile(f)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                            >
                              <FileText className="h-3.5 w-3.5 text-indigo-600" />
                              <span className="max-w-[180px] truncate">{f.title}</span>
                            </button>
                          ))}
                        </div>
                      )}

                      {msg.taskId && sender && (
                        <div className="mt-2 border-t border-[var(--line)] pt-1.5">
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

                      <div className="turn-actions flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setReplyTarget(msg);
                            textareaRef.current?.focus();
                          }}
                          className="rounded-md p-1 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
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
                          className="rounded-md p-1 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                          title="复制消息"
                        >
                          {copiedId === msg.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                        </button>
                      </div>
                    {idx===lastReply && !sending && !activeTasks.length &&
                      <NextSteps suggestions={parsed.suggestions} context={msg.content+' '+groupTickets.map(t=>t.status).join(' ')}
                        fill={text=>{ setDraft(prev=>prev ? prev+'\n'+text : text); textareaRef.current?.focus(); }}/>}
                    {showOptions && (
                      <div className="mt-2 w-full space-y-1.5">
                        {questions.map((q) => (
                          <div key={q.id} className="rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] p-2.5 space-y-1.5">
                            <div className="text-[11px] font-medium text-[var(--text-secondary)]">{q.prompt}</div>
                            <div className="flex flex-wrap gap-1.5">
                              {q.options.map((opt) => (
                                <button
                                  key={opt.key}
                                  type="button"
                                  onClick={() => void handleSend(`${opt.key}. ${opt.label}`)}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-left text-[12px] text-[var(--ink)] hover:border-[var(--line)] hover:bg-[var(--bg-floating)]"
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
              };
              const rows: React.ReactNode[] = [];
              const progress = (m:OrgChatMessage) => m.senderKind!=='user' && (m.kind==='dispatch' || m.kind==='ack') && !m.rosterProposal;
              for(let i=0;i<messages.length;){
                if(!progress(messages[i])) { rows.push(renderMessage(messages[i],i)); i++; continue; }
                const start=i;
                while(i<messages.length && progress(messages[i])) i++;
                const batch=messages.slice(start,i);
                rows.push(<TurnStepsGroup key={batch[0].id} running={i===messages.length && activeTasks.length>0}
                  steps={batch.map((m,k)=>({id:m.id,label:m.senderName+' · '+(m.kind==='ack'?'接单':'派单'),
                    detail:renderMessage(m,start+k)}))}/>);
              }
              return rows;
            })()
          )}
          <TaskSteps key={groupId} tasks={activeTasks.filter(t=>!t.groupId || t.groupId===groupId)}/>
          {isProjectGroup && <DecisionCardDeck key={groupId} onRevise={reviseDecision}
            cards={cards.filter(c=>c.groupId ? c.groupId===groupId : isNonDefaultProject && c.threadId===museThreadId)}
            onDecide={async(id,option)=>{
              const result=await window.fmc.decideDecisionCard!(id,option);
              if(!result.ok) throw new Error(result.message);
            }}
            onDismiss={async id=>{await window.fmc.dismissDecisionCard?.(id)}}/>}
          <div ref={endRef} />
          </div>
        </div>

        {/* Floating Elevated Composer */}
        <div className="relative shrink-0 bg-gradient-to-t from-[var(--canvas)] via-[var(--canvas)] to-transparent px-4 pt-2 pb-4">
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
                        className="rounded-lg border border-amber-300 bg-[var(--bg-floating)] px-2 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100/70 disabled:opacity-50"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <PendingInteractionCards
            interactions={pendingInteractions}
            onRespond={async (interactionId, resolution) => {
              const res = await window.fmc.cliRespondInteraction(interactionId, resolution);
              await refreshGroupLive();
              await refreshLedger();
              return res;
            }}
          />

          <ActiveSteerBar
            tasks={activeTasks}
            onSteer={async (taskId, text) => {
              const res = await window.fmc.orgSteerMember({
                groupId: group.id,
                topicId: activeTopicId || undefined,
                taskId,
                text
              });
              await refreshGroupLive();
              return res;
            }}
            onCancelTask={async (taskId) => {
              await window.fmc.cancelTask(taskId);
              await refreshGroupLive();
            }}
          />

          {mentionCandidates.length > 0 && (
            <div className="absolute bottom-full left-4 mb-2 z-30 max-h-56 w-72 overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-1.5 shadow-popover">
              <div className="px-2.5 py-1 text-[10.5px] font-semibold text-[var(--muted)]">选择要 @ 的群成员</div>
              {mentionCandidates.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => insertMention(m)}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-subtle)]"
                >
                  <OrgMemberAvatar member={m} muse={state.muse} clis={clis} size="xs" />
                  <span className="truncate text-[12px] font-medium text-[var(--ink)]">{formatOrgMemberDisplay(m)}</span>
                </button>
              ))}
            </div>
          )}

          <ComposerQueueStack queue={queue}/>
          <div
            className="rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-composer transition-all focus-within:border-[var(--line)] focus-within:shadow-composer-focus"
            onDragOver={(e) => {
              if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
              }
            }}
            onDrop={(e) => {
              const files = Array.from(e.dataTransfer?.files || []);
              if (!files.length) return;
              e.preventDefault();
              e.stopPropagation();
              const paths = files
                .map((f) => window.fmc.getPathForFile?.(f) || f.name)
                .filter(Boolean);
              if (paths.length > 0) {
                setDraft((prev) => `${prev}${prev && !prev.endsWith('\n') ? '\n' : ''}${paths.join('\n')}\n`);
                textareaRef.current?.focus();
              }
            }}
          >
            {replyTarget && (
              <div className="flex items-center justify-between gap-2 rounded-t-2xl border-b border-[var(--line)] bg-[var(--bg-subtle)] px-3.5 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
                <span className="truncate">
                  <Reply className="mr-1 inline h-3 w-3 text-indigo-500" />
                  回复 <b>{replyTarget.senderName}</b>：{replyTarget.content}
                </span>
                <button type="button" onClick={() => setReplyTarget(null)} className="rounded p-0.5 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]">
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
                if(e.nativeEvent.isComposing)return;
                if(e.key==='Enter' && (e.ctrlKey || e.metaKey) && !draft.trim()){
                  e.preventDefault();void queue.send();return;
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="在群里发消息（输入 @ 直接指派任意成员或部门主管，Enter 发送）..."
              className="w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[13px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
            />

            <div className="flex items-center justify-between px-3.5 pb-2.5">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]">
                <span>双击任意成员头像可独立小窗查看过程与配置模型</span>
              </div>
              <button
                type="button"
                disabled={!draft.trim()}
                onClick={() => void handleSend()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f172a] px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-2xs transition-all hover:bg-[#1e293b] disabled:opacity-35"
              >
                <Send className="h-3.5 w-3.5" />
                发送
              </button>
            </div>
          </div>
        </div>
          </>
        )}
      </div>

      {/* Resizable Right Inspector */}
      {rightOpen && (
        <>
          <div
            onMouseDown={(event) => {
              event.preventDefault();
              draggingRight.current = {x:event.clientX, width:event.currentTarget.nextElementSibling?.clientWidth || widths[widthKey], key:widthKey};
              document.body.style.cursor = 'col-resize';
            }}
            className="w-[3px] shrink-0 cursor-col-resize bg-[var(--bg-subtle)] transition-colors hover:bg-indigo-400/60"
          />
          <aside className="md-workbench flex h-full shrink-0 flex-col bg-[var(--canvas)]" style={{width:widths[widthKey]}}>
            <div className="overflow-x-auto border-b border-[var(--line)] px-2 py-2">
              <SegmentedControl<WorkTab> label="项目工作台" value={rightTab}
                options={[
                  ['status','状态'],
                  ...(isProjectGroup ? [['ledger','账本 '+groupTickets.filter(t=>!['done','cancelled'].includes(t.status)).length] as const,
                    ['diff','Diff'] as const] : []),
                  ['files','文件 '+(sharedFiles.length+projectArtifactCount)],['org','组织']
                ]}
                onChange={tab=>{setRightTab(tab); if(tab==='ledger') void refreshLedger();}}/>
            </div>
            {rightTab === 'diff' && isProjectGroup && <>
              <label className="flex items-center gap-2 px-4 py-2">批注回传给
                <select className="min-w-0 rounded-lg bg-[var(--surface)] p-1" disabled={!recipient}
                  value={recipient?.id || ''} onChange={e=>setRecipientId(e.target.value)}>
                  {!recipient && <option value="">群内暂无 CLI 员工</option>}
                  {recipients.map(m=><option key={m.id} value={m.id}>{m.nickname} · {m.cliId}</option>)}
                </select>
              </label>
              {reviewPath ?
                <DiffReviewPanel key={group.id+':'+recipient?.id} projectId={group.projectId}
                  cwd={reviewPath}
                  agentId={recipient?.cliId} onSendReviewComments={recipient ? async content=>{
                    const res = await window.fmc.orgSendMemberProcessMessage({
                      memberId:recipient.id, projectId:group.projectId, groupId:group.id, content
                    });
                    onStateChange(res.state);
                  } : undefined}/> : <p className="p-4">请先为项目绑定仓库目录。</p>}
            </>}
            <div className={rightTab==='diff' ? 'hidden' : 'flex-1 overflow-y-auto p-3 space-y-3'}>
              {rightTab === 'ledger' && group.kind === 'project' && (
                <TicketLedgerPanel
                  groupId={group.id}
                  members={groupMembers}
                  tickets={groupTickets}
                  engineHealth={engineHealth}
                  schedules={groupSchedules}
                  onRefresh={refreshLedger}
                  onTicketAction={async (ticketId, action, opts) => {
                    const res = await window.fmc.orgTicketAction(ticketId, action, opts);
                    if (!res.ok) throw new Error(res.message || '操作失败');
                    await refreshLedger();
                  }}
                  onResetEngine={async (cliId) => {
                    await window.fmc.orgResetEngineHealth(cliId);
                    await refreshLedger();
                  }}
                  onCreateSchedule={async (input) => {
                    await window.fmc.orgCreateSchedule(input);
                    await refreshLedger();
                  }}
                  onToggleSchedule={async (jobId, enabled) => {
                    await window.fmc.orgToggleSchedule(jobId, enabled);
                    await refreshLedger();
                  }}
                  onRunScheduleNow={async (jobId) => {
                    const res = await window.fmc.orgRunScheduleNow(jobId);
                    if (!res.ok) throw new Error(res.message || '试跑失败');
                    await refreshLedger();
                  }}
                  onDeleteSchedule={async (jobId) => {
                    await window.fmc.orgDeleteSchedule(jobId);
                    await refreshLedger();
                  }}
                />
              )}
              {rightTab === 'status' && (
                <section className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-card">
                  <div className="flex items-center justify-between border-b border-[var(--line)] px-3.5 py-2.5 text-[12px] font-bold text-[var(--ink)]">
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
                      <span className="text-[10.5px] font-normal text-[var(--muted)]">🟢休闲 / 🔴繁忙</span>
                    )}
                  </div>
                  <div className="border-b border-[var(--line)] bg-[var(--bg-subtle)] px-3.5 py-1.5 text-[10.5px] text-[var(--muted)]">
                    双击查看本群记录 · 点 @ 派单
                  </div>
                  <div className="divide-y divide-[var(--line)]">
                    {visibleRoster.map((m) => {
                        const stats = memberProcessStats.get(m.id);
                        const dept = m.departmentId ? departmentsMap.get(m.departmentId) : undefined;
                        const vis = getMemberVisualState(m, Boolean(stats?.running));
                        return (
                          <div
                            key={m.id}
                            onDoubleClick={() => handleOpenMemberWindow(m)}
                            title={
                              vis.isUnavailable
                                ? `模型不可用：${vis.reason || '需更换模型'} · 双击更换模型或点右侧「换模」`
                                : '双击弹出独立小窗查看该成员的分析过程与对话'
                            }
                            className={`group/row flex cursor-pointer items-start gap-2 px-3 py-2.5 transition-colors hover:bg-[var(--bg-subtle)] select-none ${!m.isTeamLead && teamOf(m).some(p=>p.isTeamLead)?"ml-4 border-l-2 border-indigo-100 bg-indigo-50/30":""}`}
                          >
                            <OrgMemberAvatar member={m} muse={state.muse} clis={clis} size="sm" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <div className="flex min-w-0 items-center gap-1">
                                  <span className={`truncate text-[12px] font-semibold ${vis.isUnavailable ? 'text-[var(--muted)]' : 'text-[var(--ink)]'}`}>
                                    {m.nickname}
                                  </span>
                                  {(m.isDepartmentLead || m.isTeamLead) && (
                                    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-700 ring-1 ring-amber-200/70">
                                      <Crown className="h-2.5 w-2.5" />
                                      {m.isDepartmentLead?'部长':'组长'}
                                    </span>
                                  )}
                                </div>
                                <span
                                  title={vis.reason}
                                  className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${vis.pillClass}`}
                                >
                                  <span className={`h-1.5 w-1.5 rounded-full ${vis.dotClass}`} />
                                  {vis.shortLabel}
                                </span>
                              </div>

                              <div className="mt-1 truncate text-[11px] text-[var(--muted)]">
                                {vis.isUnavailable && vis.reason
                                  ? `⚠️ ${vis.reason}`
                                  : stats?.running && m.currentTaskSummary
                                    ? m.currentTaskSummary
                                    : stats?.latestSnippet
                                      ? stats.latestSnippet
                                      : m.persona || '待命中，双击可独立小窗查看过程或配置模型'}
                              </div>

                              <div className="mt-1.5 flex items-center justify-between gap-1">
                                <div className="flex min-w-0 items-center gap-1.5 text-[10px]">
                                  <span className="min-w-0 truncate text-slate-500" title={[dept?.name,m.teamName,m.model].filter(Boolean).join(' · ')}>
                                    {m.kind==='cli' ? [m.teamName||dept?.name,m.model||m.cliId].filter(Boolean).join(' · ') : '协调与汇总'}
                                  </span>
                                </div>

                                <div className="flex shrink-0 items-center gap-0.5">
                                  {vis.isUnavailable && vis.suggestedModel && (
                                    <button
                                      type="button"
                                      onClick={async (e) => {
                                        e.stopPropagation();
                                        const res = await window.fmc.orgApplyMemberModelReplacements([
                                          {
                                            memberId: m.id,
                                            cliId: vis.suggestedCliId,
                                            model: vis.suggestedModel!
                                          }
                                        ]);
                                        onStateChange(res.state);
                                      }}
                                      title={`一键换为推荐模型 ${vis.suggestedCliId}/${vis.suggestedModel}`}
                                      className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 hover:bg-indigo-100"
                                    >
                                      一键换模
                                    </button>
                                  )}
                                  {m.isTeamLead && teamOf(m).length>0 && <button className="text-[11px] text-indigo-600" onClick={()=>setExpandedTeams(prev=>prev.includes(teamKey(m))?prev.filter(x=>x!==teamKey(m)):[...prev,teamKey(m)])}>
                                    {expandedTeams.includes(teamKey(m))?'收起':'组员 '+teamOf(m).length}</button>}
                                  <button title="在群内提及" className="px-1 text-indigo-600" onClick={()=>insertMention(m)}>@</button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleOpenMemberWindow(m);
                                    }}
                                    className="rounded-lg p-1 text-[var(--muted)] opacity-70 transition-all hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] hover:opacity-100"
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
                                      className="rounded-lg p-1 text-[var(--muted)] opacity-0 transition-all hover:bg-red-50 hover:text-red-600 group-hover/row:opacity-100"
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
                <section className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)]">
                  <div className="flex items-center justify-between border-b border-[var(--line)] px-3.5 py-2.5">
                    <span className="text-[12px] font-semibold">群共享文件</span>
                    <button
                      type="button"
                      onClick={() => void handleAddLocalFileToGroup()}
                      className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--ink)]"
                    >
                      <Plus className="h-3 w-3" /> 上传共享
                    </button>
                  </div>
                  <div className="border-b border-[var(--line)] bg-[var(--bg-subtle)] px-3.5 py-2 text-[11px] text-[var(--muted)]">
                    本群所有文件（含空间 / MD / 交接报告）将在派发任务时由零丢失总线自动送达 CLI。
                  </div>
                  {sharedFiles.length === 0 ? (
                    <div className="p-6 text-center text-[11.5px] text-[var(--muted)]">暂无群共享文件</div>
                  ) : (
                    <div className="divide-y divide-[var(--line)]">
                      {sharedFiles.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => void handleOpenFile(f)}
                          className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left hover:bg-[var(--bg-subtle)]"
                        >
                          {f.kind === 'space' ? (
                            <FileCode2 className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                          ) : (
                            <FileText className="mt-0.5 h-4 w-4 shrink-0 text-[var(--muted)]" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] font-medium text-[var(--ink)]">{f.title}</div>
                            <div className="mt-0.5 flex items-center justify-between text-[10.5px] text-[var(--muted)]">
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

              {rightTab === 'files' && isNonDefaultProject && (
                <section className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)]">
                  <div className="flex items-center justify-between border-b border-[var(--line)] px-3.5 py-2.5">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold">
                      <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
                      本项目 Muse 产物 ({projectArtifactCount})
                    </span>
                    <button
                      type="button"
                      onClick={() => handleSwitchProjectView('muse')}
                      className="text-[11px] font-medium text-indigo-600 hover:underline"
                    >
                      去「与 Muse 对话」预览
                    </button>
                  </div>
                  {projectArtifactCount === 0 ? (
                    <div className="p-4 text-center text-[11px] text-[var(--muted)]">
                      暂无归属本项目的空间 / MD / 播客（可在 Muse 右侧资源栏一键归类到此项目）
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--line)]">
                      {projSpaces.map((sp) => (
                        <button
                          key={`sp:${sp.id}`}
                          type="button"
                          onClick={() => handleSwitchProjectView('muse')}
                          className="flex w-full items-center gap-2 px-3.5 py-2 text-left hover:bg-[var(--bg-subtle)]"
                          title={sp.title}
                        >
                          <Layers className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--ink)]">
                            {sp.title}
                          </span>
                          <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 text-[9.5px] text-indigo-700">
                            空间
                          </span>
                        </button>
                      ))}
                      {projMdDocs.map((doc) => (
                        <button
                          key={`md:${doc.id}`}
                          type="button"
                          onClick={() => handleSwitchProjectView('muse')}
                          className="flex w-full items-center gap-2 px-3.5 py-2 text-left hover:bg-[var(--bg-subtle)]"
                          title={doc.title}
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--ink)]">
                            {doc.title}
                          </span>
                          <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 text-[9.5px] text-emerald-700">
                            MD
                          </span>
                        </button>
                      ))}
                      {projPodcasts.map((pod) => (
                        <button
                          key={`pod:${pod.id}`}
                          type="button"
                          onClick={() => handleSwitchProjectView('muse')}
                          className="flex w-full items-center gap-2 px-3.5 py-2 text-left hover:bg-[var(--bg-subtle)]"
                          title={pod.title}
                        >
                          <Headphones className="h-3.5 w-3.5 shrink-0 text-violet-600" />
                          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--ink)]">
                            {pod.title}
                          </span>
                          <span className="shrink-0 rounded bg-violet-50 px-1.5 py-0.5 text-[9.5px] text-violet-700">
                            播客
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {rightTab === 'org' && (
                <div className="space-y-3">
                  {isNonDefaultProject && (
                    <details
                      open={museBinding?.status !== 'bound'}
                      className="space-y-2 rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-3.5 text-[11.5px]"
                    >
                      <summary className="flex cursor-pointer items-center justify-between gap-2 font-semibold text-[var(--ink)]">
                        <span className="inline-flex items-center gap-1.5">
                          <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
                          Muse 独立支线对话
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            museBinding?.status === 'bound'
                              ? 'bg-emerald-50 text-emerald-700'
                              : museBinding?.status === 'creating'
                                ? 'bg-indigo-50 text-indigo-700'
                                : museBinding?.status === 'pending'
                                  ? 'bg-amber-50 text-amber-800'
                                  : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {museBinding?.status === 'bound'
                            ? '已绑定'
                            : museBinding?.status === 'creating'
                              ? '创建中'
                              : museBinding?.status === 'pending'
                                ? '待开启'
                                : '未绑定'}
                        </span>
                      </summary>
                      <p className="text-[11px] leading-4 text-[var(--muted)]">
                        绑定 Meta Muse 独立 Side Chat，隔离本项目上下文。删除本群或解除绑定均不会删除云端对话。
                      </p>
                      {museBinding?.url && (
                        <div className="rounded-lg border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-1.5">
                          <div className="truncate font-mono text-[10px] text-[var(--text-secondary)]" title={museBinding.url}>
                            {museBinding.url}
                          </div>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={async () => {
                                await navigator.clipboard.writeText(museBinding.url!);
                                setThreadCfgTip('已复制支线链接');
                              }}
                              className="inline-flex items-center gap-1 rounded border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-0.5 text-[10.5px] text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                            >
                              <Copy className="h-2.5 w-2.5" /> 复制
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSwitchProjectView('muse', true)}
                              className="inline-flex items-center gap-1 rounded border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-0.5 text-[10.5px] text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                            >
                              <Globe className="h-2.5 w-2.5" /> 内嵌打开
                            </button>
                            <button
                              type="button"
                              onClick={() => void window.fmc.openExternal(museBinding.url!)}
                              className="inline-flex items-center gap-1 rounded border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-0.5 text-[10.5px] text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                            >
                              <ExternalLink className="h-2.5 w-2.5" /> 外部打开
                            </button>
                          </div>
                        </div>
                      )}
                      {museBinding?.lastError && museBinding.status !== 'bound' && (
                        <div className="rounded-lg bg-amber-50 px-2 py-1.5 text-[10.5px] text-amber-900">
                          {museBinding.lastError}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          disabled={Boolean(threadCfgBusy)}
                          onClick={async () => {
                            setThreadCfgBusy('create');
                            setThreadCfgTip('');
                            try {
                              const r = await window.fmc.createMuseThread({
                                kind: 'project',
                                groupId: group.id,
                                includeKickoff: true
                              });
                              setThreadCfgTip(r.message);
                              onStateChange(await window.fmc.getState());
                            } finally {
                              setThreadCfgBusy('');
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#0f172a] px-2.5 py-1 text-[10.5px] font-medium text-white hover:bg-[#1e293b] disabled:opacity-50"
                        >
                          {threadCfgBusy === 'create' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                          {museBinding?.status === 'bound' ? '重建/同步' : '一键自动创建'}
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(threadCfgBusy)}
                          onClick={async () => {
                            setThreadCfgBusy('bindCur');
                            setThreadCfgTip('');
                            try {
                              const r = await window.fmc.bindCurrentMuseWebThread({
                                kind: 'project',
                                groupId: group.id
                              });
                              setThreadCfgTip(r.message);
                              onStateChange(await window.fmc.getState());
                            } finally {
                              setThreadCfgBusy('');
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                        >
                          <Link2 className="h-3 w-3" /> 绑定当前网页对话
                        </button>
                        {museBinding && museBinding.status !== 'unbound' && (
                          <button
                            type="button"
                            disabled={Boolean(threadCfgBusy)}
                            onClick={async () => {
                              if (!confirm('仅解除本地绑定，保留 Meta Muse 云端对话。确认解绑？')) return;
                              setThreadCfgBusy('unbind');
                              setThreadCfgTip('');
                              try {
                                const r = await window.fmc.unbindMuseThread({
                                  kind: 'project',
                                  groupId: group.id
                                });
                                setThreadCfgTip(r.message);
                                onStateChange(await window.fmc.getState());
                              } finally {
                                setThreadCfgBusy('');
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-[10.5px] font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                          >
                            <Unlink className="h-3 w-3" /> 解除绑定
                          </button>
                        )}
                      </div>
                      <form
                        className="flex items-center gap-1.5"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!threadUrlDraft.trim() || threadCfgBusy) return;
                          setThreadCfgBusy('bind');
                          setThreadCfgTip('');
                          try {
                            const r = await window.fmc.bindMuseThread({
                              kind: 'project',
                              groupId: group.id,
                              url: threadUrlDraft.trim()
                            });
                            setThreadCfgTip(r.message);
                            if (r.ok) setThreadUrlDraft('');
                            onStateChange(await window.fmc.getState());
                          } finally {
                            setThreadCfgBusy('');
                          }
                        }}
                      >
                        <input
                          value={threadUrlDraft}
                          onChange={(e) => setThreadUrlDraft(e.target.value)}
                          placeholder="粘贴 https://muse.ai/thread/... 替换"
                          className="min-w-0 flex-1 rounded-lg border border-[var(--line)] px-2 py-1 font-mono text-[10.5px] outline-none focus:border-[var(--line)]"
                        />
                        <button
                          type="submit"
                          disabled={Boolean(threadCfgBusy) || !threadUrlDraft.trim()}
                          className="rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                        >
                          绑定
                        </button>
                      </form>
                      {threadCfgTip && (
                        <div className="rounded-lg bg-slate-100 px-2 py-1 text-[10.5px] text-slate-700">
                          {threadCfgTip}
                        </div>
                      )}
                    </details>
                  )}
                  {group.kind === 'project' && (
                    <GroupDiscussionSettingsCard
                      groupId={group.id}
                      members={groupMembers}
                      settings={discussionSettings}
                      activeRun={activeDiscussion}
                      activeTopicId={activeTopicId}
                      onSave={async (patch) => {
                        const saved = await window.fmc.orgSaveDiscussionSettings(group.id, patch);
                        setDiscussionSettings(saved);
                      }}
                      onStart={async (input) => {
                        const run = await window.fmc.orgStartDiscussion({ groupId: group.id, ...input });
                        setActiveDiscussion(run);
                        await refreshLedger();
                      }}
                      onControl={async (discussionId, action) => {
                        await window.fmc.orgControlDiscussion(discussionId, action);
                        await refreshLedger();
                      }}
                    />
                  )}
                  {group.kind==='project' && <ProjectPolicySettings key={'policy'+group.id} group={group} globalPolicy={state.workflow} save={async (override)=>onStateChange(await window.fmc.orgSetGroupPolicy(group.id,override))}/>}
                  {group.kind==='project' && <WatchSettings key={'watch'+group.id} group={group} save={async (minutes,share)=>onStateChange(await window.fmc.orgSupervision(group.id,minutes,share))}/>}
                  {group.kind==='project' && <DailySettings key={group.id} group={group} people={allMembers}
                    save={async job=>onStateChange(await window.fmc.orgDailyReport(group.id,job))}/>}
                  <section className="rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-3.5 space-y-2">
                    <div className="text-[12px] font-semibold">默认候选排序偏好</div>
                    <p className="text-[10.5px] leading-4 text-[var(--muted)]">未单独覆写审批策略时，影响组队候选的默认排序方式。</p>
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
                              ? 'border-[var(--line)] bg-[#18181b] text-white'
                              : 'border-[var(--line)] bg-[var(--bg-floating)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </section>

                  <section className="rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-3.5 space-y-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                      <FolderOpen className="h-3.5 w-3.5 text-[var(--muted)]" />
                      工作区目录
                    </div>
                    <div className="break-all rounded-lg bg-[var(--bg-subtle)] p-2 font-mono text-[11px] text-[var(--text-secondary)]">
                      {group.repoPath || '默认工作目录'}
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
          <div className="w-full max-w-md overflow-hidden rounded-3xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--bg-subtle)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Share2 className="h-4 w-4 text-[var(--ink)]" />
                <span className="text-[13.5px] font-bold text-[var(--ink)]">访客只读分享链接</span>
              </div>
              <button
                type="button"
                onClick={() => setShowGuestModal(false)}
                className="rounded-xl p-1.5 text-[var(--muted)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-3.5 text-[12px]">
              <p className="leading-relaxed text-[var(--text-secondary)]">
                生成单群 <b>24 小时有效</b> 的只读实时看板链接，同事可在浏览器直接观看「{group.name}」进展与群共享文件清单；<b>无法操作任务、无法看其他群或凭证</b>，且随时可一键撤销。
              </p>
              {guestLink ? (
                <div className="space-y-2.5 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3.5">
                  <div className="flex items-center justify-between text-[11px] text-emerald-900">
                    <span className="font-semibold">分享已开启</span>
                    <span>有效期至 {new Date(guestLink.expiresAt).toLocaleString('zh-CN')}</span>
                  </div>
                  <div className="break-all rounded-xl border border-emerald-200 bg-[var(--bg-floating)] px-2.5 py-2 font-mono text-[11px] text-[var(--ink)]">
                    {guestLink.url}
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        await window.fmc.revokeGuestLink(group.id);
                        setGuestLink(null);
                      }}
                      className="rounded-xl border border-red-200 bg-[var(--bg-floating)] px-3 py-1.5 text-[11.5px] font-medium text-red-600 hover:bg-red-50"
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
          <div className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--bg-subtle)] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-[#18181b] text-white">
                  <UserPlus className="h-3.5 w-3.5" />
                </span>
                <div>
                  <div className="text-[13.5px] font-bold text-[var(--ink)]">
                    {group.kind === 'department' ? `向「${group.name}」添加员工` : `拉员工加入「${group.name}」`}
                  </div>
                  <div className="text-[11px] text-[var(--muted)]">
                    可从现有员工/部门主管中直接拉入，或新建一名 CLI 岗位成员
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="rounded-xl p-1.5 text-[var(--muted)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Existing Employees */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[12px] font-semibold text-[var(--text-secondary)]">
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
                    规划与扩充岗位
                  </button>
                </div>

                {invitableExistingMembers.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-[var(--line)] bg-[var(--bg-subtle)] p-4 text-center text-[11.5px] text-[var(--muted)]">
                    当前所有已有员工均已在本群中，可在下方快速新建一名 CLI 员工加入。
                  </div>
                ) : (
                  <div className="max-h-52 divide-y divide-[var(--line)] overflow-y-auto rounded-2xl border border-[var(--line)]">
                    {invitableExistingMembers.map((m) => {
                      const dept = m.departmentId ? departmentsMap.get(m.departmentId) : undefined;
                      return (
                        <div key={m.id} className="flex items-center justify-between gap-2.5 px-3 py-2.5 hover:bg-[var(--bg-subtle)]">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <OrgMemberAvatar member={m} muse={state.muse} clis={clis} size="xs" />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[12px] font-semibold text-[var(--ink)]">
                                  {formatOrgMemberDisplay(m)}
                                </span>
                                {m.isDepartmentLead && (
                                  <span className="rounded bg-amber-50 px-1.5 py-0.2 text-[10px] font-semibold text-amber-700">
                                    部门主管
                                  </span>
                                )}
                                {dept && (
                                  <span className="rounded bg-indigo-50 px-1.5 py-0.2 text-[10px] text-indigo-700">
                                    {dept.name}{m.teamName && ` · ${m.teamName}${m.isTeamLead?"组长":""}`}
                                  </span>
                                )}
                              </div>
                              <div className="truncate text-[11px] text-[var(--muted)]">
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
              <div className="rounded-2xl border border-[var(--line)] bg-[var(--bg-subtle)] p-4 space-y-3">
                <div className="text-[12px] font-bold text-[var(--ink)]">新建 CLI 岗位员工并直接拉入</div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">CLI 引擎</label>
                    <select
                      value={inviteCliId}
                      onChange={(e) => {
                        const c = clis.find((x) => x.id === e.target.value);
                        setInviteCliId(e.target.value);
                        setInviteModel(modelsFor(c)[0] || '');
                      }}
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[12px]"
                    >
                      {clis.filter(c=>c.installed && c.config.enabled).map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} {c.installed ? (c.config.enabled ? '' : '(未启用)') : '(未安装)'}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">绑定模型</label>
                    <select value={inviteModel} onChange={e=>setInviteModel(e.target.value)}
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 font-mono text-xs">
                      {!clis.find(c=>c.id===inviteCliId)?.config.allowedModels?.length && <option value="">跟随 CLI 默认模型</option>}
                      {modelsFor(clis.find(c=>c.id===inviteCliId)).map(mod=><option key={mod}>{mod}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">岗位昵称（选填）</label>
                    <input
                      value={inviteNickname}
                      onChange={(e) => setInviteNickname(e.target.value)}
                      placeholder="如：前端主程 / 数据分析师"
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[12px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">职责说明（选填）</label>
                    <input
                      value={invitePersona}
                      onChange={(e) => setInvitePersona(e.target.value)}
                      placeholder="如：负责界面重构与交互细节"
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[12px]"
                    />
                  </div>
                </div>

                {group.kind === 'department' && (
                  <label className="inline-flex items-center gap-2 text-[11.5px] font-medium text-[var(--ink)]">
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
                    disabled={!inviteCliId || inviting || !clis.some(c=>c.id===inviteCliId && c.config.enabled && c.installed)}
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
          <div className="flex h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--bg-subtle)] px-5 py-3.5">
              <div>
                <div className="text-[14px] font-bold text-[var(--ink)]">{readingFile.file.title}</div>
                <div className="text-[11px] text-[var(--muted)]">来自 {readingFile.file.sourceMemberName} · 群共享文件</div>
              </div>
              <button
                type="button"
                onClick={() => setReadingFile(null)}
                className="rounded-xl p-2 text-[var(--muted)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="flex-1 overflow-y-auto whitespace-pre-wrap p-5 font-mono text-[12px] leading-relaxed text-[var(--ink)]">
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

      {/* Phase 4: Visual Teamwork DAG Canvas Modal */}
      {group.kind === 'project' && showTeamworkModal && (
        <TeamworkCanvasModal
          group={group}
          members={groupMembers}
          workflows={teamworkWorkflows}
          onRefresh={refreshGroupLive}
          onClose={() => setShowTeamworkModal(false)}
        />
      )}
    </div>
  );
};
