import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  AtSign,
  Building2,
  Check,
  ChevronRight,
  Clock,
  Copy,
  FileText,
  FolderKanban,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Play,
  Plus,
  Reply,
  Sparkles,
  X
} from 'lucide-react';
import {
  AggregatedMessage,
  MuseConfig,
  OrgChatGroup,
  OrgChatMessage,
  OrgDecisionMode,
  OrgDepartment,
  OrgDepartmentLeadMode,
  OrgMember,
  OrgPendingQuotaResume,
  OrgSharedFile
} from '../types';
import {
  OrgGroupMosaicAvatar,
  OrgMemberAvatar
} from '../components/OrgAvatar';
import { formatShortResetCountdown } from '../components/QuotaMeterPills';
import { MobileGroupInfoSheet } from './MobileGroupInfoSheet';
import { MobileMemberSheet } from './MobileMemberSheet';
import { MobileRosterCard } from './MobileRosterCard';
import { MobileApiFetchFn, MobileCliOption, MobileOrgPatch } from './types';

interface MobileOrgViewProps {
  orgGroups: OrgChatGroup[];
  orgMembers: OrgMember[];
  orgDepartments: OrgDepartment[];
  orgMessages: OrgChatMessage[];
  orgSharedFiles: OrgSharedFile[];
  orgPendingQuotaResumes?: OrgPendingQuotaResume[];
  orgDecisionMode: OrgDecisionMode;
  recentCliMessages: AggregatedMessage[];
  availableClis: MobileCliOption[];
  museAvatarUrl?: string;
  museAvatarKind?: 'image' | 'video';
  selectedGroupId: string;
  onSelectGroupId: (gid: string) => void;
  apiFetch: MobileApiFetchFn;
  onOrgPatch: (patch: MobileOrgPatch) => void;
  backHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
  onSubDepthChange?: (hasSubView: boolean) => void;
  showToast: (msg: string) => void;
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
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
  orgDecisionMode,
  recentCliMessages,
  availableClis,
  museAvatarUrl,
  museAvatarKind,
  selectedGroupId,
  onSelectGroupId,
  apiFetch,
  onOrgPatch,
  backHandlerRef,
  onSubDepthChange,
  showToast
}) => {
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [composerText, setComposerText] = useState('');
  const [sending, setSending] = useState(false);
  const [replyingMsg, setReplyingMsg] = useState<OrgChatMessage | null>(null);
  const [showMentionBar, setShowMentionBar] = useState(false);

  // WeChat/QQ Style Group Info Sheet & Member Process Sheet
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
  const [creatingGroup, setCreatingGroup] = useState(false);

  // Create Department Modal
  const [showNewDept, setShowNewDept] = useState(false);
  const [deptName, setDeptName] = useState('');
  const [deptDesc, setDeptDesc] = useState('');
  const [deptLeadMode, setDeptLeadMode] = useState<OrgDepartmentLeadMode>('cli_lead');
  const [deptLeadCli, setDeptLeadCli] = useState(availableClis[0]?.id || 'codex');
  const [creatingDept, setCreatingDept] = useState(false);

  const msgEndRef = useRef<HTMLDivElement | null>(null);
  const groupInfoBackRef = useRef<(() => boolean) | null>(null);

  const hasSubView = Boolean(
    readingFile ||
      inspectMember ||
      showGroupInfo ||
      showNewGroup ||
      showNewDept ||
      showMentionBar ||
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

  // Categorize groups identically to Desktop v1.1 (Project Groups with HQ pinned / Department Groups / DMs)
  const { projectGroups, deptGroups, dmGroups } = useMemo(() => {
    const projs = orgGroups
      .filter((g) => g.kind === 'project')
      .sort((a, b) => {
        if (a.projectId === 'proj-default') return -1;
        if (b.projectId === 'proj-default') return 1;
        return new Date(b.lastMessageAt || b.updatedAt).getTime() - new Date(a.lastMessageAt || a.updatedAt).getTime();
      });
    const depts = orgGroups
      .filter((g) => g.kind === 'department')
      .sort((a, b) => new Date(b.lastMessageAt || b.updatedAt).getTime() - new Date(a.lastMessageAt || a.updatedAt).getTime());
    const dms = orgGroups
      .filter((g) => g.kind === 'member_dm')
      .sort((a, b) => new Date(b.lastMessageAt || b.updatedAt).getTime() - new Date(a.lastMessageAt || a.updatedAt).getTime());
    return { projectGroups: projs, deptGroups: depts, dmGroups: dms };
  }, [orgGroups]);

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

  // Keep inspected member fresh when SSE updates member status
  const liveInspectMember = useMemo(() => {
    if (!inspectMember) return null;
    return orgMembers.find((m) => m.id === inspectMember.id) || inspectMember;
  }, [inspectMember, orgMembers]);

  const handleOpenGroup = (grp: OrgChatGroup) => {
    onSelectGroupId(grp.id);
    setMobileShowDetail(true);
    setShowGroupInfo(false);
    setReplyingMsg(null);
  };

  const handleSendGroupMsg = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = composerText.trim();
    if (!text || !activeGroup || sending) return;
    setComposerText('');
    setShowMentionBar(false);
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
        body: JSON.stringify({ name: newGroupName.trim(), description: newGroupDesc.trim() })
      });
      if (res.ok) {
        onOrgPatch(res);
        setShowNewGroup(false);
        setNewGroupName('');
        setNewGroupDesc('');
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
    setComposerText((prev) => (prev.endsWith('@') ? prev.slice(0, -1) + tag : `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${tag}`));
    setShowMentionBar(false);
  };

  const renderGroupRow = (grp: OrgChatGroup, accent: 'project' | 'department' | 'dm') => {
    const members = grp.memberIds
      .map((id) => orgMembers.find((m) => m.id === id))
      .filter((m): m is OrgMember => Boolean(m));
    const busyCount = members.filter((m) => m.kind === 'cli' && m.status === 'busy').length;
    const isHq = grp.projectId === 'proj-default';
    const isSelected = activeGroup?.id === grp.id;
    const accentBar =
      accent === 'department' ? 'bg-violet-600' : accent === 'dm' ? 'bg-emerald-600' : 'bg-[#0f172a]';

    return (
      <button
        key={grp.id}
        type="button"
        onClick={() => handleOpenGroup(grp)}
        className={`relative flex w-full items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left transition-all ${
          isSelected
            ? 'bg-white shadow-row ring-1 ring-[#e2e5ec]'
            : 'bg-white/60 hover:bg-white active:bg-white'
        }`}
      >
        {isSelected && (
          <span className={`absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full ${accentBar}`} />
        )}
        <OrgGroupMosaicAvatar members={members} muse={museConfig} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[13.5px] font-semibold text-[#0f172a]">{grp.name}</span>
              {isHq && (
                <span className="shrink-0 rounded-md bg-gradient-to-r from-[#0f172a] to-[#334155] px-1.5 py-0.2 text-[9.5px] font-semibold text-amber-200">
                  公司大群
                </span>
              )}
            </div>
            <span className="shrink-0 font-mono text-[10px] text-[#94a3b8]">
              {formatShortTime(grp.lastMessageAt || grp.updatedAt)}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <span className="truncate text-[11.5px] text-[#64748b]">
              {grp.lastMessagePreview || grp.description || `${members.length} 人`}
            </span>
            {busyCount > 0 && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-50 px-1.5 py-0.2 text-[10px] font-semibold text-red-600">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />
                {busyCount} 忙
              </span>
            )}
          </div>
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-[#cbd5e1] lg:hidden" />
      </button>
    );
  };

  const activeBusyCount = activeGroupMembers.filter((m) => m.kind === 'cli' && m.status === 'busy').length;

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 overflow-hidden bg-[#f8f9fb] lg:grid lg:grid-cols-[320px_minmax(0,1fr)]">
      {/* ================= LEFT / LIST PANE (Always shown on Tablet/Desktop, toggled on Phone) ================= */}
      <aside
        className={`${
          mobileShowDetail ? 'hidden lg:flex' : 'flex'
        } min-h-0 min-w-0 w-full flex-1 flex-col overflow-y-auto overflow-x-hidden border-r border-[#e5e7ee] bg-[#f4f5f7] px-3 py-3 space-y-4`}
      >
        {/* Section 1: Project Groups (Company HQ pinned) */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#64748b]">
              <FolderKanban className="h-3.5 w-3.5 text-indigo-600" />
              <span>项目群</span>
              <span className="rounded-full bg-white px-1.5 py-0.2 font-mono text-[10px] text-[#475569] tabular-nums shadow-2xs">
                {projectGroups.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowNewGroup(true)}
              className="inline-flex items-center gap-0.5 rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-[#0f172a] shadow-2xs ring-1 ring-[#e2e5ec] active:bg-[#f1f5f9]"
            >
              <Plus className="h-3 w-3" /> 新建群
            </button>
          </div>
          <div className="space-y-1.5">
            {projectGroups.map((g) => renderGroupRow(g, 'project'))}
          </div>
        </section>

        {/* Section 2: Department Groups */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#64748b]">
              <Building2 className="h-3.5 w-3.5 text-violet-600" />
              <span>部门群</span>
              <span className="rounded-full bg-white px-1.5 py-0.2 font-mono text-[10px] text-[#475569] tabular-nums shadow-2xs">
                {deptGroups.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowNewDept(true)}
              className="inline-flex items-center gap-0.5 rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-violet-700 shadow-2xs ring-1 ring-violet-200/80 active:bg-violet-50"
            >
              <Plus className="h-3 w-3" /> 建部门
            </button>
          </div>
          {deptGroups.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#dfe3ec] bg-white/60 px-3 py-3 text-[11.5px] text-[#64748b]">
              可按职能创建「研发部 / 调研部」并指定 CLI 主管带队并行派活
            </div>
          ) : (
            <div className="space-y-1.5">{deptGroups.map((g) => renderGroupRow(g, 'department'))}</div>
          )}
        </section>

        {/* Section 3: Active Employee DMs */}
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 px-1 text-[11px] font-bold uppercase tracking-wider text-[#64748b]">
            <MessageSquare className="h-3.5 w-3.5 text-emerald-600" />
            <span>私聊</span>
            <span className="rounded-full bg-white px-1.5 py-0.2 font-mono text-[10px] text-[#475569] tabular-nums shadow-2xs">
              {dmGroups.length}
            </span>
          </div>
          {dmGroups.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#dfe3ec] bg-white/60 px-3 py-3 text-[11.5px] text-[#64748b]">
              点击群内成员查看分析过程并发消息后，会自动沉淀到此处
            </div>
          ) : (
            <div className="space-y-1.5">{dmGroups.map((g) => renderGroupRow(g, 'dm'))}</div>
          )}
        </section>
      </aside>

      {/* ================= RIGHT / ACTIVE GROUP CHAT ROOM ================= */}
      <div
        className={`${
          mobileShowDetail ? 'flex' : 'hidden lg:flex'
        } min-h-0 min-w-0 w-full flex-1 flex-col overflow-x-hidden bg-[#f8f9fb]`}
      >
        {!activeGroup ? (
          <div className="my-auto p-6 text-center text-[13px] text-[#64748b]">请选择或新建一个群聊</div>
        ) : (
          <>
            {/* WeChat / QQ Style Group Header (Back + Title + Single '...' Menu Button) */}
            <div className="flex w-full min-w-0 shrink-0 items-center justify-between gap-2 border-b border-[#e5e7ee] bg-white/95 px-3 py-2 backdrop-blur-md">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMobileShowDetail(false)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#e2e5ec] bg-white text-[#475569] active:bg-[#f1f5f9] lg:hidden"
                  aria-label="返回群聊列表"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <OrgGroupMosaicAvatar members={activeGroupMembers} muse={museConfig} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[14px] font-bold text-[#0f172a]">{activeGroup.name}</span>
                    <span
                      className={`shrink-0 rounded-full px-1.5 py-0.2 text-[9.5px] font-semibold ${
                        activeGroup.projectId === 'proj-default'
                          ? 'bg-[#0f172a] text-amber-200'
                          : activeGroup.kind === 'department'
                            ? 'bg-violet-50 text-violet-700'
                            : activeGroup.kind === 'member_dm'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-indigo-50 text-indigo-700'
                      }`}
                    >
                      {activeGroup.projectId === 'proj-default'
                        ? '公司大群'
                        : activeGroup.kind === 'department'
                          ? '部门群'
                          : activeGroup.kind === 'member_dm'
                            ? '私聊'
                            : '项目群'}
                    </span>
                  </div>
                  <div className="truncate text-[10.5px] text-[#64748b]">
                    {activeGroupMembers.length} 人
                    {activeBusyCount > 0 ? ` · 🔴 ${activeBusyCount} 位执行中` : ' · 🟢 全员待命'}
                    {activeFiles.length > 0 ? ` · ${activeFiles.length} 份群文件` : ''}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowGroupInfo(true)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#0f172a] transition-colors hover:bg-[#f1f5f9] active:bg-[#e2e8f0]"
                title="群聊信息与功能设置"
                aria-label="聊天信息"
              >
                <MoreHorizontal className="h-5 w-5" />
              </button>
            </div>

            {/* Smooth Touch-Scrollable Quick Member Status Strip (Viewport-locked, never overflows screen!) */}
            {showMemberStrip && activeGroupMembers.some((m) => m.kind === 'cli') && (
              <div className="w-full min-w-0 shrink-0 overflow-x-auto overscroll-x-contain touch-pan-x border-b border-[#eef0f4] bg-white/80 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <div className="flex w-max items-center gap-2 px-3 py-1.5">
                  {activeGroupMembers
                    .filter((m) => m.kind === 'cli')
                    .map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setInspectMember(m)}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#e5e7ee] bg-white py-0.5 pl-1 pr-2.5 text-[11.5px] font-medium text-[#334155] shadow-2xs active:bg-[#f1f5f9]"
                      >
                        <OrgMemberAvatar member={m} muse={museConfig} size="xs" />
                        <span className="max-w-[116px] truncate">{m.nickname}</span>
                      </button>
                    ))}
                </div>
              </div>
            )}

            {/* Message Stream */}
            <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-3.5">
              {activeMessages.length === 0 ? (
                <div className="mx-auto mt-8 max-w-xs rounded-2xl border border-[#e5e7ee] bg-white p-5 text-center shadow-card">
                  <div className="mx-auto mb-2.5 flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-[#0f172a] to-[#334155] text-amber-200">
                    <Sparkles className="h-5 w-5" />
                  </div>
                  <div className="text-[14px] font-bold text-[#0f172a]">欢迎来到「{activeGroup.name}」</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[#64748b]">
                    直接发任务将由 Muse总管 评估并弹出成员确认卡；点击下方「@」可直接点名任意 CLI 成员或部门主管执行。
                  </p>
                </div>
              ) : (
                activeMessages.map((msg) => {
                  const senderMember = orgMembers.find((m) => m.id === msg.senderId);
                  if (msg.kind === 'system') {
                    return (
                      <div key={msg.id} className="flex justify-center">
                        <span className="rounded-full border border-[#e5e7ee] bg-white/85 px-3 py-1 text-[11px] text-[#64748b]">
                          {msg.content}
                        </span>
                      </div>
                    );
                  }

                  const isBoss = msg.senderKind === 'user';
                  const replied = msg.replyToMessageId
                    ? activeMessages.find((x) => x.id === msg.replyToMessageId)
                    : undefined;
                  const attachedFiles = (msg.sharedFileIds || [])
                    .map((fid) => orgSharedFiles.find((f) => f.id === fid))
                    .filter((f): f is OrgSharedFile => Boolean(f));

                  return (
                    <div
                      key={msg.id}
                      className={`flex items-start gap-2 ${isBoss ? 'flex-row-reverse' : 'flex-row'}`}
                    >
                      <OrgMemberAvatar
                        member={senderMember}
                        muse={museConfig}
                        size="sm"
                        onClick={() => {
                          if (senderMember && senderMember.kind !== 'user') {
                            setInspectMember(senderMember);
                          }
                        }}
                      />

                      <div className={`flex min-w-0 max-w-[84%] flex-col ${isBoss ? 'items-end' : 'items-start'}`}>
                        <div className="mb-1 flex items-center gap-1.5 px-0.5 text-[10.5px] text-[#64748b]">
                          <span className="font-semibold text-[#334155]">{msg.senderName}</span>
                          <span className="font-mono">{formatShortTime(msg.createdAt)}</span>
                          <button
                            type="button"
                            onClick={() => setReplyingMsg(msg)}
                            className="rounded px-1 text-[#94a3b8] active:bg-[#eef0f5] active:text-[#0f172a]"
                          >
                            <Reply className="h-3 w-3" />
                          </button>
                        </div>

                        {replied && (
                          <div className="mb-1 max-w-full truncate rounded-lg border border-[#e5e7ee] bg-white/80 px-2 py-0.5 text-[10.5px] text-[#64748b]">
                            回复 {replied.senderName}：{replied.content.slice(0, 48)}
                          </div>
                        )}

                        <div
                          className={`rounded-2xl px-3.5 py-2.5 text-[13.5px] leading-[1.62] shadow-bubble whitespace-pre-wrap break-words ${
                            isBoss
                              ? 'rounded-tr-sm bg-gradient-to-br from-[#0f172a] to-[#1e293b] text-white'
                              : msg.kind === 'dispatch'
                                ? 'rounded-tl-sm border border-indigo-200/80 bg-indigo-50/75 text-indigo-950'
                                : msg.kind === 'report'
                                  ? 'rounded-tl-sm border border-emerald-200/80 bg-white text-[#0f172a]'
                                  : 'rounded-tl-sm border border-[#e5e7ee] bg-white text-[#0f172a]'
                          }`}
                        >
                          {msg.content}

                          {attachedFiles.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5 border-t border-black/5 pt-2">
                              {attachedFiles.map((f) => (
                                <button
                                  key={f.id}
                                  type="button"
                                  onClick={() => void handleOpenSharedFile(f)}
                                  className="inline-flex max-w-full items-center gap-1 rounded-lg border border-indigo-200/80 bg-indigo-50/80 px-2 py-1 text-[11px] font-medium text-indigo-900"
                                >
                                  <FileText className="h-3 w-3 shrink-0" />
                                  <span className="truncate">{f.title}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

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
                  );
                })
              )}
              <div ref={msgEndRef} />
            </div>

            {/* @Mention Quick Picker Strip */}
            {showMentionBar && (
              <div className="w-full min-w-0 shrink-0 overflow-x-auto overscroll-x-contain touch-pan-x border-t border-[#e5e7ee] bg-white [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <div className="flex w-max items-center gap-1.5 px-3 py-2">
                  {activeGroupMembers
                    .filter((m) => m.kind !== 'user')
                    .map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => insertMention(m)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#e2e5ec] bg-[#f8f9fb] px-2.5 py-1 text-[11.5px] font-medium text-[#0f172a] active:bg-[#0f172a] active:text-white"
                      >
                        <span>@{m.nickname}</span>
                      </button>
                    ))}
                </div>
              </div>
            )}

            {/* Scheduled Quota Auto-Resume Banner */}
            {(() => {
              const groupResumes = orgPendingQuotaResumes.filter(
                (r) => r.groupId === activeGroup.id && r.status === 'waiting'
              );
              if (groupResumes.length === 0) return null;
              return (
                <div className="w-full min-w-0 shrink-0 space-y-1.5 border-t border-amber-200/80 bg-amber-50/95 px-3 py-2">
                  {groupResumes.map((rec) => {
                    const cd = formatShortResetCountdown(rec.resumeAt);
                    const clockStr = new Date(rec.resumeAt).toLocaleTimeString('zh-CN', {
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: false
                    });
                    const isBusy = busyResumeId === rec.id;
                    return (
                      <div key={rec.id} className="flex items-center justify-between gap-2 text-[11.5px] text-amber-950">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                          <span className="truncate">
                            <b>{rec.memberName}</b> · {clockStr}
                            {cd ? ` (${cd})` : ''} 自动续跑
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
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
                            className="inline-flex items-center gap-0.5 rounded-lg bg-[#0f172a] px-2 py-1 text-[10.5px] font-semibold text-white disabled:opacity-50"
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
                            className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-[10.5px] font-medium text-amber-900 disabled:opacity-50"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}

            {/* Floating Group Composer */}
            <form
              onSubmit={(e) => void handleSendGroupMsg(e)}
              className="w-full min-w-0 shrink-0 border-t border-[#e5e7ee] bg-white/95 px-3 py-2 backdrop-blur-md"
            >
              {replyingMsg && (
                <div className="mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-[#e5e7ee] bg-[#f8f9fb] px-2.5 py-1 text-[11px] text-[#475569]">
                  <span className="truncate">
                    回复 <strong>{replyingMsg.senderName}</strong>：{replyingMsg.content.slice(0, 60)}
                  </span>
                  <button type="button" onClick={() => setReplyingMsg(null)}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <div className="flex items-end gap-1.5 rounded-2xl border border-[#dfe3ec] bg-[#fafbfc] p-1.5 shadow-composer focus-within:border-[#94a3b8] focus-within:bg-white">
                <button
                  type="button"
                  onClick={() => setShowMentionBar((v) => !v)}
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors ${
                    showMentionBar ? 'bg-[#0f172a] text-white' : 'text-[#64748b] active:bg-[#eef0f5]'
                  }`}
                  title="@点名群成员"
                >
                  <AtSign className="h-4 w-4" />
                </button>
                <textarea
                  rows={1}
                  value={composerText}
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
                  placeholder={
                    activeGroup.kind === 'member_dm'
                      ? `私聊 ${activeGroup.name}...`
                      : '发任务或点左侧 @ 直接指派成员...'
                  }
                  className="max-h-24 flex-1 resize-none bg-transparent py-1.5 text-[14px] text-[#0f172a] placeholder-[#94a3b8] outline-none"
                />
                <button
                  type="submit"
                  disabled={!composerText.trim() || sending}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0f172a] text-white active:bg-[#1e293b] disabled:bg-[#cbd5e1]"
                  aria-label="发送群消息"
                >
                  {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
                </button>
              </div>
            </form>
          </>
        )}
      </div>

      {/* WeChat / QQ Style Group Info & Settings Fullscreen Sheet */}
      {showGroupInfo && activeGroup && (
        <MobileGroupInfoSheet
          group={activeGroup}
          groupMembers={activeGroupMembers}
          allMembers={orgMembers}
          messages={activeMessages}
          sharedFiles={activeFiles}
          availableClis={availableClis}
          orgDecisionMode={orgDecisionMode}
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
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[#e5e7ee] bg-white px-3 pb-2.5"
            style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
          >
            <button
              type="button"
              onClick={() => setReadingFile(null)}
              className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#f1f5f9] text-[#0f172a]"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1 truncate text-center text-[13.5px] font-bold text-[#0f172a]">
              {readingFile.file.title}
            </div>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(readingFile.content);
                setCopiedFile(true);
                setTimeout(() => setCopiedFile(false), 1600);
              }}
              className="inline-flex h-8 items-center gap-1 rounded-xl bg-[#0f172a] px-2.5 text-[11.5px] font-semibold text-white"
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
              <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-[#64748b]">
                <Loader2 className="h-4 w-4 animate-spin" /> 正在读取共享文件...
              </div>
            ) : (
              <pre className="whitespace-pre-wrap break-words font-sans text-[13.5px] leading-[1.72] text-[#1e293b]">
                {readingFile.content}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* New Project Group Modal */}
      {showNewGroup && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/35 p-3 backdrop-blur-[2px] sm:items-center"
          onClick={() => setShowNewGroup(false)}
        >
          <form
            onSubmit={(e) => void handleCreateProjectGroup(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl border border-[#dfe3ec] bg-white p-5 shadow-popover space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="text-[15px] font-bold text-[#0f172a]">新建项目群</div>
              <button type="button" onClick={() => setShowNewGroup(false)} className="p-1 text-[#64748b]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              required
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="项目群名称（如：论文精读 / 移动端改造）"
              className="w-full rounded-xl border border-[#e2e5ec] bg-[#fafbfc] px-3 py-2.5 text-[13.5px] outline-none focus:border-[#0f172a] focus:bg-white"
            />
            <input
              value={newGroupDesc}
              onChange={(e) => setNewGroupDesc(e.target.value)}
              placeholder="项目简介（可选）"
              className="w-full rounded-xl border border-[#e2e5ec] bg-[#fafbfc] px-3 py-2.5 text-[13px] outline-none focus:border-[#0f172a] focus:bg-white"
            />
            <button
              type="submit"
              disabled={!newGroupName.trim() || creatingGroup}
              className="w-full rounded-xl bg-[#0f172a] py-2.5 text-[13.5px] font-semibold text-white disabled:opacity-50"
            >
              {creatingGroup ? '创建中...' : '创建项目群'}
            </button>
          </form>
        </div>
      )}

      {/* New Department Modal */}
      {showNewDept && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/35 p-3 backdrop-blur-[2px] sm:items-center"
          onClick={() => setShowNewDept(false)}
        >
          <form
            onSubmit={(e) => void handleCreateDepartment(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl border border-[#dfe3ec] bg-white p-5 shadow-popover space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="text-[15px] font-bold text-[#0f172a]">创建企业部门</div>
              <button type="button" onClick={() => setShowNewDept(false)} className="p-1 text-[#64748b]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              required
              value={deptName}
              onChange={(e) => setDeptName(e.target.value)}
              placeholder="部门名称（如：研发部 / 调研部）"
              className="w-full rounded-xl border border-[#e2e5ec] bg-[#fafbfc] px-3 py-2.5 text-[13.5px] outline-none focus:border-[#0f172a] focus:bg-white"
            />
            <input
              value={deptDesc}
              onChange={(e) => setDeptDesc(e.target.value)}
              placeholder="职责简介（可选）"
              className="w-full rounded-xl border border-[#e2e5ec] bg-[#fafbfc] px-3 py-2.5 text-[13px] outline-none focus:border-[#0f172a] focus:bg-white"
            />
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setDeptLeadMode('cli_lead')}
                className={`rounded-xl border p-2.5 text-left text-[12px] font-semibold ${
                  deptLeadMode === 'cli_lead'
                    ? 'border-[#0f172a] bg-[#0f172a] text-white'
                    : 'border-[#e2e5ec] bg-white text-[#334155]'
                }`}
              >
                CLI 主管并行带队
              </button>
              <button
                type="button"
                onClick={() => setDeptLeadMode('muse_direct')}
                className={`rounded-xl border p-2.5 text-left text-[12px] font-semibold ${
                  deptLeadMode === 'muse_direct'
                    ? 'border-[#0f172a] bg-[#0f172a] text-white'
                    : 'border-[#e2e5ec] bg-white text-[#334155]'
                }`}
              >
                Muse 秘书直管
              </button>
            </div>
            {deptLeadMode === 'cli_lead' && availableClis.length > 0 && (
              <select
                value={deptLeadCli}
                onChange={(e) => setDeptLeadCli(e.target.value)}
                className="w-full rounded-xl border border-[#e2e5ec] bg-white px-3 py-2 text-[12.5px]"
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
              className="w-full rounded-xl bg-[#0f172a] py-2.5 text-[13.5px] font-semibold text-white disabled:opacity-50"
            >
              {creatingDept ? '创建中...' : '创建部门与部门群'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
