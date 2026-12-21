import {DailySettings, ProjectPolicySettings, WatchSettings} from '../components/ProjectLaunch';
import { TicketLedgerPanel } from '../components/TicketLedgerPanel';
import { GroupDiscussionSettingsCard } from '../components/GroupDiscussionPanel';
import { TeamworkMobilePanel } from '../components/TeamworkMobilePanel';
import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crown,
  FileText,
  FolderOpen,
  Link2,
  Loader2,
  Minus,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Sliders,
  Trash2,
  X
} from 'lucide-react';
import {
  MuseConfig,
  OrgChatGroup,
  OrgChatMessage,
  OrgDecisionMode,
  OrgMember,
  OrgSharedFile,
  ProjectBrainDocKey,
  ProjectBrainSnapshot
} from '../types';
import { formatOrgMemberDisplay, getMemberVisualState, OrgMemberAvatar } from '../components/OrgAvatar';
import { MobileApiFetchFn, MobileCliOption, MobileOrgPatch } from './types';

interface MobileGroupInfoSheetProps {
  group: OrgChatGroup;
  groupMembers: OrgMember[];
  allMembers: OrgMember[];
  messages: OrgChatMessage[];
  sharedFiles: OrgSharedFile[];
  availableClis: MobileCliOption[];
  orgDecisionMode: OrgDecisionMode;
  orgTickets?: import('../types').DispatchTicketRecord[];
  engineHealth?: import('../types').EngineHealthItem[];
  orgSchedules?: import('../types').ScheduledJobRecord[];
  discussionSettings?: import('../types').GroupDiscussionSettings;
  activeDiscussion?: import('../types').DiscussionRunRecord | null;
  topics?: import('../types').GroupTopicRecord[];
  teamworkWorkflows?: import('../types').TeamworkWorkflowRecord[];
  teamworkRuns?: import('../types').TeamworkRunRecord[];
  globalWorkflowPolicy?: MobileOrgPatch['globalWorkflowPolicy'];
  muse?: MuseConfig;
  showMemberStrip: boolean;
  onToggleMemberStrip: (next: boolean) => void;
  apiFetch: MobileApiFetchFn;
  onOrgPatch: (patch: MobileOrgPatch) => void;
  onSelectMember: (m: OrgMember) => void;
  onOpenSharedFile: (f: OrgSharedFile) => void;
  onGroupDeleted: () => void;
  onClose: () => void;
  backHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
  showToast: (msg: string) => void;
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return '';
  }
}

export const MobileGroupInfoSheet: React.FC<MobileGroupInfoSheetProps> = ({
  group,
  groupMembers,
  allMembers,
  messages,
  sharedFiles,
  availableClis,
  orgDecisionMode,
  orgTickets = [],
  engineHealth = [],
  orgSchedules = [],
  discussionSettings,
  activeDiscussion = null,
  teamworkWorkflows = [],
  teamworkRuns = [],
  globalWorkflowPolicy,
  muse,
  showMemberStrip,
  onToggleMemberStrip,
  apiFetch,
  onOrgPatch,
  onSelectMember,
  onOpenSharedFile,
  onGroupDeleted,
  onClose,
  backHandlerRef,
  showToast
}) => {
  const [removeMode, setRemoveMode] = useState(false);
  const [expandAllMembers, setExpandAllMembers] = useState(false);

  // Sub-views / Modals
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [showBrainModal, setShowBrainModal] = useState(false);
  const [brainSnap, setBrainSnap] = useState<ProjectBrainSnapshot | null>(null);
  const [brainLoading, setBrainLoading] = useState(false);
  const [brainSyncing, setBrainSyncing] = useState(false);
  const [brainDocKey, setBrainDocKey] = useState<ProjectBrainDocKey>('overview');
  const [inviteModel,setInviteModel]=useState('');
  const [inviteCliId, setInviteCliId] = useState(availableClis.find(c=>c.enabled)?.id || 'codex');
  const [inviteNick, setInviteNick] = useState('');
  const [inviting, setInviting] = useState(false);

  const [editField, setEditField] = useState<'name' | 'description' | 'repoPath' | null>(null);
  const [editValue, setEditValue] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [showFilesModal, setShowFilesModal] = useState(false);
  const [showSearchModal, setShowSearchModal] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [sharingGuest, setSharingGuest] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState(false);

  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = () => {
      if (showInviteModal) {
        setShowInviteModal(false);
        return true;
      }
      if (editField) {
        setEditField(null);
        return true;
      }
      if (showBrainModal) {
        setShowBrainModal(false);
        return true;
      }
      if (showFilesModal) {
        setShowFilesModal(false);
        return true;
      }
      if (showSearchModal) {
        setShowSearchModal(false);
        return true;
      }
      if (removeMode) {
        setRemoveMode(false);
        return true;
      }
      return false;
    };
    return () => {
      backHandlerRef.current = null;
    };
  }, [backHandlerRef, showInviteModal, editField, showBrainModal, showFilesModal, showSearchModal, removeMode]);

  const openMobileBrain = async () => {
    if (!group.projectId) return;
    setShowBrainModal(true);
    setBrainLoading(true);
    try {
      const res = await apiFetch<{ brain?: ProjectBrainSnapshot }>(
        `/api/mobile/brain?projectId=${encodeURIComponent(group.projectId)}`
      );
      if (res.ok && res.brain) setBrainSnap(res.brain);
      else showToast(res.error || '暂未获取到项目知识库');
    } finally {
      setBrainLoading(false);
    }
  };

  const handleMobileBrainSync = async () => {
    if (!group.projectId || brainSyncing) return;
    setBrainSyncing(true);
    try {
      const res = await apiFetch<{ snapshot?: ProjectBrainSnapshot; summary?: string }>(
        '/api/mobile/brain/sync',
        { method: 'POST', body: JSON.stringify({ projectId: group.projectId, includeNewSessions: true }) }
      );
      if (res.ok && res.snapshot) {
        setBrainSnap(res.snapshot);
        showToast(res.summary || '已同步外部进度');
      } else {
        showToast(res.error || '同步外部进度失败');
      }
    } finally {
      setBrainSyncing(false);
    }
  };

  const isHq = group.projectId === 'proj-default';
  const isDm = group.kind === 'member_dm';
  const canManageMembers = !isDm;
  const removableCliMembers = groupMembers.filter((m) => m.kind === 'cli');
  const invitableExisting = allMembers.filter(
    (m) => m.kind === 'cli' && !group.memberIds.includes(m.id)
  );

  const visibleMembers = expandAllMembers ? groupMembers : groupMembers.slice(0, 18);

  const searchHits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return messages
      .filter(
        (m) =>
          (m.content || '').toLowerCase().includes(q) ||
          (m.senderName || '').toLowerCase().includes(q)
      )
      .slice(-50)
      .reverse();
  }, [messages, searchQuery]);

  const openEditor = (field: 'name' | 'description' | 'repoPath') => {
    if (field === 'name' && (isHq || isDm)) {
      showToast(isHq ? '公司大群名称不支持修改' : '私聊名称跟随成员昵称');
      return;
    }
    setEditField(field);
    setEditValue(
      field === 'name'
        ? group.name
        : field === 'description'
          ? group.description || ''
          : group.repoPath || ''
    );
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editField || savingEdit) return;
    setSavingEdit(true);
    try {
      const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/groups/update', {
        method: 'POST',
        body: JSON.stringify({
          groupId: group.id,
          [editField]: editValue.trim()
        })
      });
      if (res.ok) {
        onOrgPatch(res);
        setEditField(null);
        showToast('已更新群信息');
      } else {
        showToast(res.error || '更新失败');
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleInviteMember = async (existingMemberId?: string) => {
    if (inviting) return;
    setInviting(true);
    try {
      const cliSpec = availableClis.find((c) => c.id === inviteCliId);
      const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/groups/add-member', {
        method: 'POST',
        body: JSON.stringify(
          existingMemberId
            ? { groupId: group.id, memberId: existingMemberId }
            : {
                groupId: group.id,
                cliId: inviteCliId,
                nickname: inviteNick.trim() || undefined,
                model: inviteModel || cliSpec?.defaultModel || undefined
              }
        )
      });
      if (res.ok) {
        onOrgPatch(res);
        setShowInviteModal(false);
        setInviteNick('');
        showToast('已拉入新成员进群');
      } else {
        showToast(res.error || '邀请失败');
      }
    } finally {
      setInviting(false);
    }
  };

  const handleRemoveMember = async (m: OrgMember) => {
    const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/groups/remove-member', {
      method: 'POST',
      body: JSON.stringify({ groupId: group.id, memberId: m.id })
    });
    if (res.ok) {
      onOrgPatch(res);
      showToast(`已将 ${m.nickname} 移出本群`);
    } else {
      showToast(res.error || '移出失败');
    }
  };

  const handleCopyGuestShare = async () => {
    if (sharingGuest) return;
    setSharingGuest(true);
    try {
      const res = await apiFetch<{ url?: string }>('/api/mobile/org/guest-share', {
        method: 'POST',
        body: JSON.stringify({ groupId: group.id })
      });
      if (res.ok && res.url) {
        const fullUrl = res.url.startsWith('http') ? res.url : `${window.location.origin}${res.url}`;
        await navigator.clipboard?.writeText(fullUrl).catch(() => {});
        showToast('已复制 24 小时只读访客分享链接');
      } else {
        showToast(res.error || '生成分享链接失败');
      }
    } finally {
      setSharingGuest(false);
    }
  };

  const handleSwitchDecisionMode = async (mode: OrgDecisionMode) => {
    const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/decision-mode', {
      method: 'POST',
      body: JSON.stringify({ mode })
    });
    if (res.ok) {
      onOrgPatch(res);
      showToast(
        mode === 'habit' ? '已切换：用户习惯决策' : mode === 'custom' ? '已切换：用户自主决策' : '已切换：智能决策'
      );
    }
  };

  const handleDeleteGroup = async () => {
    if (isHq || deletingGroup) return;
    const tip = isDm
      ? `确定关闭与「${group.name}」的私聊会话吗？`
      : `确定删除并解散「${group.name}」吗？该操作会同步移除群消息与共享文件索引。`;
    if (!window.confirm(tip)) return;
    setDeletingGroup(true);
    try {
      const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/groups/delete', {
        method: 'POST',
        body: JSON.stringify({ groupId: group.id })
      });
      if (res.ok) {
        onOrgPatch(res);
        showToast(isDm ? '已关闭私聊' : '已解散群聊');
        onGroupDeleted();
      } else {
        showToast(res.error || '操作失败');
      }
    } finally {
      setDeletingGroup(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#f4f5fa] text-[#191919]">
      {/* Authentic WeChat Top Header (#EDEDED) */}
      <header
        className="flex shrink-0 items-center justify-between border-b border-[#DCDCDC] bg-[#f4f5fa] px-2 pb-2"
        style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
      >
        <button
          type="button"
          onClick={onClose}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
          aria-label="返回群聊"
        >
          <ChevronLeft className="h-6 w-6" />
        </button>
        <h2 className="text-[16.5px] font-semibold text-[#191919]">
          聊天信息({groupMembers.length})
        </h2>
        <button
          type="button"
          onClick={() => setShowSearchModal(true)}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
          aria-label="查找聊天记录"
        >
          <Search className="h-5 w-5" />
        </button>
      </header>

      {/* Scrollable Sections */}
      <div
        className="flex-1 overflow-y-auto pb-8 space-y-2.5"
        style={{ paddingBottom: 'max(28px, env(safe-area-inset-bottom))' }}
      >
        {/* Block 1: 5-Column Member Avatar Grid (Exact WeChat/QQ Pattern) */}
        <section className="bg-white px-4 py-4">
          <div className="grid grid-cols-5 gap-x-2.5 gap-y-4">
            {visibleMembers.map((m) => {
              const canRemoveThis = removeMode && canManageMembers && m.kind === 'cli';
              return (
                <div key={m.id} className="relative flex flex-col items-center">
                  <button
                    type="button"
                    onClick={() => {
                      if (canRemoveThis) {
                        void handleRemoveMember(m);
                      } else if (m.kind !== 'user') {
                        onSelectMember(m);
                      }
                    }}
                    className="relative flex flex-col items-center active:scale-95 transition-transform"
                  >
                    <div className="relative">
                      <OrgMemberAvatar member={m} muse={muse} size="lg" />
                      {canRemoveThis && (
                        <span className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-red-500 text-white ring-2 ring-white shadow-sm">
                          <Minus className="h-3 w-3" />
                        </span>
                      )}
                    </div>
                    <span className="mt-1.5 w-[60px] truncate text-center text-[11px] font-medium text-[#475569]">
                      {m.nickname}
                    </span>
                    {(() => {
                      const vis = getMemberVisualState(m);
                      if (vis.isBusy) {
                        return (
                          <span className="mt-0.5 rounded-full bg-red-50 px-1.5 text-[9px] font-semibold text-red-600">
                            繁忙
                          </span>
                        );
                      }
                      if (vis.isUnavailable) {
                        return (
                          <span className="mt-0.5 rounded-full bg-slate-200 px-1.5 text-[9px] font-semibold text-slate-600">
                            不可用
                          </span>
                        );
                      }
                      if (vis.isDegraded) {
                        return (
                          <span className="mt-0.5 rounded-full bg-amber-100 px-1.5 text-[9px] font-semibold text-amber-700">
                            {vis.shortLabel}
                          </span>
                        );
                      }
                      return null;
                    })()}
                  </button>
                </div>
              );
            })}

            {/* '+' Invite Member Tile */}
            {canManageMembers && (
              <div className="flex flex-col items-center">
                <button
                  type="button"
                  onClick={() => {
                    setRemoveMode(false);
                    setShowInviteModal(true);
                  }}
                  className="flex h-11 w-11 items-center justify-center rounded-xl border border-dashed border-[#cbd5e1] bg-[#f8f9fb] text-[#64748b] active:bg-[#eef0f5]"
                  aria-label="拉成员进群"
                >
                  <Plus className="h-5 w-5" />
                </button>
                <span className="mt-1.5 text-[11px] text-[#94a3b8]">拉人</span>
              </div>
            )}

            {/* '-' Remove Member Toggle Tile */}
            {canManageMembers && removableCliMembers.length > 0 && (
              <div className="flex flex-col items-center">
                <button
                  type="button"
                  onClick={() => setRemoveMode((v) => !v)}
                  className={`flex h-11 w-11 items-center justify-center rounded-xl border border-dashed transition-colors ${
                    removeMode
                      ? 'border-red-400 bg-red-50 text-red-600'
                      : 'border-[#cbd5e1] bg-[#f8f9fb] text-[#64748b] active:bg-[#eef0f5]'
                  }`}
                  aria-label="移出成员"
                >
                  <Minus className="h-5 w-5" />
                </button>
                <span className={`mt-1.5 text-[11px] ${removeMode ? 'font-semibold text-red-600' : 'text-[#94a3b8]'}`}>
                  {removeMode ? '完成' : '移出'}
                </span>
              </div>
            )}
          </div>

          {groupMembers.length > 18 && (
            <button
              type="button"
              onClick={() => setExpandAllMembers((v) => !v)}
              className="mt-4 flex w-full items-center justify-center gap-1 border-t border-[#f1f3f7] pt-3 text-[12.5px] font-medium text-[#64748b]"
            >
              <span>{expandAllMembers ? '收起群成员' : `查看更多群成员 (${groupMembers.length})`}</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}

          <div className="mt-3 text-center text-[11px] text-[#94a3b8]">
            点击任意成员头像可查看实时分析过程、Git Diff 回退与修改模型/职责
          </div>
        </section>

        {group.kind === 'project' && (
          <div className="px-3">
            <TeamworkMobilePanel
              groupId={group.id}
              workflows={teamworkWorkflows}
              runs={teamworkRuns}
              onDraft={async (prompt, templateId) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/teamwork/draft', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ groupId: group.id, prompt, templateId, save: true })
                });
                if (r.ok) {
                  onOrgPatch(r);
                  showToast('✨ Muse 已生成编排工作流');
                } else {
                  showToast(r.error || '起草失败');
                }
              }}
              onRun={async (workflowId, goal, continueFromRunId) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/teamwork/run', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ workflowId, goal, continueFromRunId })
                });
                if (r.ok) {
                  onOrgPatch(r);
                  showToast('▶ 工作流已在主机后台启动');
                } else {
                  showToast(r.error || '启动失败');
                }
              }}
              onStop={async (runId) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/teamwork/stop', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ runId })
                });
                if (r.ok) {
                  onOrgPatch(r);
                  showToast('已停止工作流');
                }
              }}
              onResume={async (runId) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/teamwork/resume', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ runId })
                });
                if (r.ok) {
                  onOrgPatch(r);
                  showToast('🔁 已从断点续跑工作流');
                } else {
                  showToast(r.error || '续跑失败');
                }
              }}
              onPublishMetricsSpace={async (workflowId) => {
                const r = await apiFetch<{ ok: boolean; error?: string }>('/api/mobile/org/teamwork/metrics/space', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ groupId: group.id, workflowId })
                });
                showToast(r.ok ? '📊 已生成指标看板，请在「空间」查看' : r.error || '发布失败');
              }}
              onDelete={async (workflowId) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/teamwork/delete', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ workflowId })
                });
                if (r.ok) {
                  onOrgPatch(r);
                  showToast('已删除工作流');
                }
              }}
            />
          </div>
        )}

        {group.kind === 'project' && (
          <div className="px-3">
            <GroupDiscussionSettingsCard
              groupId={group.id}
              members={groupMembers}
              settings={
                discussionSettings || {
                  groupId: group.id,
                  mode: 'mentions',
                  memberOrder: [],
                  maxRounds: 3,
                  updatedAt: 0
                }
              }
              activeRun={activeDiscussion}
              onSave={async (patch) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/discussion/settings', {
                  method: 'POST',
                  body: JSON.stringify({ groupId: group.id, ...patch })
                });
                if (!r.ok) throw new Error(r.error || '保存讨论模式失败');
                onOrgPatch(r);
              }}
              onStart={async (input) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/discussion/start', {
                  method: 'POST',
                  body: JSON.stringify({ groupId: group.id, ...input })
                });
                if (!r.ok) throw new Error(r.error || '发起讨论失败');
                onOrgPatch(r);
              }}
              onControl={async (discussionId, action) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/discussion/control', {
                  method: 'POST',
                  body: JSON.stringify({ discussionId, action })
                });
                if (!r.ok) throw new Error(r.error || '控制讨论失败');
                onOrgPatch(r);
              }}
            />
          </div>
        )}
        {group.kind==='project' && <ProjectPolicySettings key={'policy'+group.id} group={group} globalPolicy={globalWorkflowPolicy} save={async override=>{
          const r=await apiFetch<MobileOrgPatch>('/api/mobile/org/group-policy',{method:'POST',body:JSON.stringify({groupId:group.id,policyOverride:override})});
          if(!r.ok) throw Error(r.error||'无法保存');
          onOrgPatch(r);
        }}/>}
        {group.kind === 'project' && (
          <div className="px-3">
            <TicketLedgerPanel
              groupId={group.id}
              members={groupMembers}
              tickets={orgTickets}
              engineHealth={engineHealth}
              schedules={orgSchedules}
              onTicketAction={async (ticketId, action, opts) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/tickets/action', {
                  method: 'POST',
                  body: JSON.stringify({ ticketId, action, ...(opts || {}) })
                });
                if (!r.ok) throw new Error(r.error || '工单操作失败');
                onOrgPatch(r);
              }}
              onResetEngine={async (cliId) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/engines/reset', {
                  method: 'POST',
                  body: JSON.stringify({ cliId })
                });
                if (!r.ok) throw new Error(r.error || '重置引擎失败');
                onOrgPatch(r);
              }}
              onCreateSchedule={async (input) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/schedules/create', {
                  method: 'POST',
                  body: JSON.stringify(input)
                });
                if (!r.ok) throw new Error(r.error || '创建定时任务失败');
                onOrgPatch(r);
              }}
              onToggleSchedule={async (jobId, enabled) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/schedules/toggle', {
                  method: 'POST',
                  body: JSON.stringify({ jobId, enabled })
                });
                if (!r.ok) throw new Error(r.error || '切换定时状态失败');
                onOrgPatch(r);
              }}
              onRunScheduleNow={async (jobId) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/schedules/run', {
                  method: 'POST',
                  body: JSON.stringify({ jobId })
                });
                if (!r.ok) throw new Error(r.error || '试跑定时任务失败');
                onOrgPatch(r);
              }}
              onDeleteSchedule={async (jobId) => {
                const r = await apiFetch<MobileOrgPatch>('/api/mobile/org/schedules/delete', {
                  method: 'POST',
                  body: JSON.stringify({ jobId })
                });
                if (!r.ok) throw new Error(r.error || '删除定时任务失败');
                onOrgPatch(r);
              }}
            />
          </div>
        )}
        {group.kind==='project' && <WatchSettings key={'watch'+group.id} group={group} save={async (minutes,share)=>{
          const r=await apiFetch<MobileOrgPatch>('/api/mobile/org/supervision',{method:'POST',body:JSON.stringify({id:group.id,minutes,share})});
          if(!r.ok) throw Error(r.error||'无法保存');
          onOrgPatch(r);
        }}/>}
        {group.kind==='project' && <DailySettings key={group.id} group={group} people={groupMembers} save={async job=>{
          const r=await apiFetch<MobileOrgPatch>('/api/mobile/org/daily-report',{method:'POST',body:JSON.stringify({groupId:group.id,enabled:!!job,...job})});
          if(!r.ok) throw Error(r.error||'无法保存');
          onOrgPatch(r);
        }}/>}
        {/* Block 2: Group Basic Info & Settings */}
        <section className="divide-y divide-[#f1f3f7] bg-white">
          <button
            type="button"
            onClick={() => openEditor('name')}
            className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left active:bg-[#f8f9fb]"
          >
            <span className="shrink-0 text-[14.5px] text-[#0f172a]">群聊名称</span>
            <span className="flex min-w-0 items-center gap-1 text-[13.5px] text-[#64748b]">
              <span className="truncate">{group.name}</span>
              {!isHq && !isDm && <ChevronRight className="h-4 w-4 shrink-0 text-[#cbd5e1]" />}
            </span>
          </button>

          <button
            type="button"
            onClick={() => openEditor('description')}
            className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left active:bg-[#f8f9fb]"
          >
            <span className="shrink-0 text-[14.5px] text-[#0f172a]">群公告 / 简介</span>
            <span className="flex min-w-0 items-center gap-1 text-[13.5px] text-[#64748b]">
              <span className="truncate">{group.description || '未设置'}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-[#cbd5e1]" />
            </span>
          </button>

          {!isDm && (
            <button
              type="button"
              onClick={() => openEditor('repoPath')}
              className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left active:bg-[#f8f9fb]"
            >
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[14.5px] text-[#0f172a]">
                <FolderOpen className="h-4 w-4 text-[#64748b]" />
                绑定工作目录
              </span>
              <span className="flex min-w-0 items-center gap-1 font-mono text-[12px] text-[#64748b]">
                <span className="truncate">{group.repoPath || '默认目录'}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-[#cbd5e1]" />
              </span>
            </button>
          )}

          <button
            type="button"
            disabled={sharingGuest}
            onClick={() => void handleCopyGuestShare()}
            className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left active:bg-[#f8f9fb]"
          >
            <span className="text-[14.5px] text-[#0f172a]">只读访客分享链接 (24h)</span>
            <span className="flex items-center gap-1.5 text-[13px] text-[#64748b]">
              {sharingGuest ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <QrCode className="h-4 w-4 text-[#64748b]" />
                  <Link2 className="h-3.5 w-3.5 text-[#94a3b8]" />
                </>
              )}
              <ChevronRight className="h-4 w-4 text-[#cbd5e1]" />
            </span>
          </button>
        </section>

        {/* Block 3: Project Brain, Shared Files & Message Search */}
        <section className="divide-y divide-[#f1f3f7] bg-white">
          {group.kind === 'project' && group.projectId && (
            <button
              type="button"
              onClick={() => void openMobileBrain()}
              className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left active:bg-[#f8f9fb]"
            >
              <span className="inline-flex items-center gap-2 text-[14.5px] font-medium text-[#0f172a]">
                <BookOpen className="h-4 w-4 text-indigo-600" />
                项目知识库（9 份档案 / 同步 / 验收）
              </span>
              <ChevronRight className="h-4 w-4 text-[#cbd5e1]" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowFilesModal(true)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left active:bg-[#f8f9fb]"
          >
            <span className="inline-flex items-center gap-2 text-[14.5px] text-[#0f172a]">
              <FileText className="h-4 w-4 text-indigo-600" />
              群共享文件
            </span>
            <span className="flex items-center gap-1 text-[13.5px] text-[#64748b] tabular-nums">
              <span>{sharedFiles.length} 份</span>
              <ChevronRight className="h-4 w-4 text-[#cbd5e1]" />
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowSearchModal(true)}
            className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left active:bg-[#f8f9fb]"
          >
            <span className="inline-flex items-center gap-2 text-[14.5px] text-[#0f172a]">
              <Search className="h-4 w-4 text-[#64748b]" />
              查找聊天记录
            </span>
            <ChevronRight className="h-4 w-4 text-[#cbd5e1]" />
          </button>
        </section>

        {/* Block 4: Display & Collaboration Toggles (WeChat Green Switch Style) */}
        <section className="divide-y divide-[#f1f3f7] bg-white">
          <div className="flex items-center justify-between gap-3 px-4 py-3.5">
            <div>
              <div className="text-[14.5px] text-[#0f172a]">顶部成员快捷滑动条</div>
              <div className="text-[11.5px] text-[#94a3b8]">在群聊顶部显示可左右滑动的 CLI 成员快捷状态栏</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={showMemberStrip}
              onClick={() => onToggleMemberStrip(!showMemberStrip)}
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                showMemberStrip ? 'bg-indigo-600' : 'bg-[#D9D9D9]'
              }`}
            >
              <span
                className={`inline-block h-6 w-6 transform rounded-full bg-white shadow-sm transition-transform ${
                  showMemberStrip ? 'translate-x-[22px]' : 'translate-x-[2px]'
                }`}
              />
            </button>
          </div>

          <div className="px-4 py-3.5 space-y-2.5">
            <div className="flex items-center gap-1.5 text-[14px] font-medium text-[#0f172a]">
              <Sliders className="h-4 w-4 text-[#64748b]" />
              <span>组队与成员选型策略</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'smart', label: '智能决策' },
                  { id: 'habit', label: '用户习惯' },
                  { id: 'custom', label: '自主决策' }
                ] as Array<{ id: OrgDecisionMode; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => void handleSwitchDecisionMode(opt.id)}
                  className={`rounded-[6px] py-2 text-[12.5px] font-medium transition-colors ${
                    orgDecisionMode === opt.id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-[#F2F2F2] text-[#555555] active:bg-[#E5E5E5]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* Block 5: WeChat Red Danger Row */}
        {!isHq && (
          <section className="border-y border-[#E5E5E5] bg-white">
            <button
              type="button"
              disabled={deletingGroup}
              onClick={() => void handleDeleteGroup()}
              className="flex w-full items-center justify-center gap-1.5 py-3.5 text-[15.5px] font-medium text-[#FA5151] active:bg-[#ECECEC] disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" />
              {deletingGroup ? '处理中...' : isDm ? '关闭此私聊会话' : '删除并退出'}
            </button>
          </section>
        )}
      </div>

      {/* Modal: Edit Group Name / Description / RepoPath */}
      {editField && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/35 p-3 backdrop-blur-[2px] sm:items-center"
          onClick={() => setEditField(null)}
        >
          <form
            onSubmit={(e) => void handleSaveEdit(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl border border-[#dfe3ec] bg-white p-5 shadow-popover space-y-3"
          >
            <div className="flex items-center justify-between">
              <div className="text-[15px] font-bold text-[#0f172a]">
                {editField === 'name'
                  ? '修改群聊名称'
                  : editField === 'description'
                    ? '修改群公告 / 简介'
                    : '修改绑定工作目录'}
              </div>
              <button type="button" onClick={() => setEditField(null)} className="p-1 text-[#64748b]">
                <X className="h-4 w-4" />
              </button>
            </div>
            {editField === 'description' ? (
              <textarea
                autoFocus
                rows={3}
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                placeholder="输入群职责公告或背景说明..."
                className="w-full resize-none rounded-xl border border-[#e2e5ec] bg-[#fafbfc] px-3 py-2.5 text-[13.5px] outline-none focus:border-[#0f172a] focus:bg-white"
              />
            ) : (
              <input
                autoFocus
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                placeholder={editField === 'name' ? '输入新群名' : '例如 D:\\Projects\\MyApp'}
                className={`w-full rounded-xl border border-[#e2e5ec] bg-[#fafbfc] px-3 py-2.5 text-[13.5px] outline-none focus:border-[#0f172a] focus:bg-white ${
                  editField === 'repoPath' ? 'font-mono text-[12.5px]' : ''
                }`}
              />
            )}
            <button
              type="submit"
              disabled={savingEdit}
              className="w-full rounded-xl bg-[#0f172a] py-2.5 text-[13.5px] font-semibold text-white disabled:opacity-50"
            >
              {savingEdit ? '保存中...' : '保存修改'}
            </button>
          </form>
        </div>
      )}

      {/* Modal: Invite Member into Group */}
      {showInviteModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/35 p-3 backdrop-blur-[2px] sm:items-center"
          onClick={() => setShowInviteModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl border border-[#dfe3ec] bg-white p-5 shadow-popover space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <div className="text-[15px] font-bold text-[#0f172a]">拉成员进群</div>
              <button type="button" onClick={() => setShowInviteModal(false)} className="p-1 text-[#64748b]">
                <X className="h-4 w-4" />
              </button>
            </div>

            {invitableExisting.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11.5px] font-semibold text-[#64748b]">已有 CLI 员工 / 部门主管</div>
                <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                  {invitableExisting.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      disabled={inviting}
                      onClick={() => void handleInviteMember(m.id)}
                      className="inline-flex items-center gap-1 rounded-xl border border-[#e2e5ec] bg-[#f8f9fb] px-2.5 py-1.5 text-[12px] font-medium text-[#0f172a] active:bg-[#eef0f5]"
                    >
                      {m.isDepartmentLead && <Crown className="h-3 w-3 text-amber-500" />}
                      <Plus className="h-3 w-3 text-[#64748b]" />
                      {formatOrgMemberDisplay(m)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2 border-t border-[#eef0f4] pt-3">
              <div className="text-[11.5px] font-semibold text-[#64748b]">新派一位 CLI 专员入群</div>
              <select
                value={inviteCliId}
                onChange={(e) => {setInviteCliId(e.target.value);setInviteModel('')}}
                className="w-full rounded-xl border border-[#e2e5ec] bg-white px-3 py-2 text-[13px]"
              >
                {availableClis.filter(c=>c.enabled).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.defaultModel ? `(${c.defaultModel})` : ''}
                  </option>
                ))}
              </select>
              <select className="w-full rounded-xl border bg-white p-2 text-sm" value={inviteModel} onChange={e=>setInviteModel(e.target.value)}>
                <option value="">CLI 默认模型</option>
                {availableClis.find(c=>c.id===inviteCliId)?.models.map(m=><option key={m}>{m}</option>)}
              </select>
              <input
                value={inviteNick}
                onChange={(e) => setInviteNick(e.target.value)}
                placeholder="自定义岗位昵称（可选，如：前端主程 / 测试专员）"
                className="w-full rounded-xl border border-[#e2e5ec] bg-[#fafbfc] px-3 py-2 text-[13px] outline-none focus:border-[#0f172a] focus:bg-white"
              />
              <button
                type="button"
                disabled={inviting || !availableClis.some(c=>c.id===inviteCliId&&c.enabled)}
                onClick={() => void handleInviteMember()}
                className="w-full rounded-xl bg-[#0f172a] py-2.5 text-[13px] font-semibold text-white disabled:opacity-50"
              >
                {inviting ? '添加中...' : '确认拉入本群'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Shared Files List */}
      {showFilesModal && (
        <div className="fixed inset-0 z-50 flex flex-col bg-[#f8f9fb]">
          <div
            className="flex shrink-0 items-center justify-between border-b border-[#e5e7ee] bg-white px-3 pb-2.5"
            style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
          >
            <button
              type="button"
              onClick={() => setShowFilesModal(false)}
              className="flex h-9 w-9 items-center justify-center rounded-xl text-[#0f172a]"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <div className="text-[15px] font-bold text-[#0f172a]">群共享文件 ({sharedFiles.length})</div>
            <div className="w-9" />
          </div>
          <div className="flex-1 space-y-2 overflow-y-auto p-3.5">
            {sharedFiles.length === 0 ? (
              <div className="mt-10 rounded-2xl border border-dashed border-[#dfe3ec] bg-white p-6 text-center text-[12.5px] text-[#64748b]">
                暂无群共享文件，Muse 调研报告、交互空间与 CLI 交接产物会自动同步于此
              </div>
            ) : (
              sharedFiles.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    setShowFilesModal(false);
                    onOpenSharedFile(f);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-2xl border border-[#e5e7ee] bg-white px-3.5 py-3 text-left shadow-card active:bg-[#f8f9fb]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-semibold text-[#0f172a]">{f.title}</div>
                    <div className="mt-0.5 truncate text-[11px] text-[#64748b]">
                      {f.sourceMemberName} · {formatShortTime(f.createdAt)}
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#94a3b8]" />
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Modal: Search Group Chat History */}
      {showSearchModal && (
        <div className="fixed inset-0 z-50 flex flex-col bg-[#f8f9fb]">
          <div
            className="flex shrink-0 items-center gap-2 border-b border-[#e5e7ee] bg-white px-3 pb-2.5"
            style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
          >
            <button
              type="button"
              onClick={() => setShowSearchModal(false)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#0f172a]"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <div className="flex flex-1 items-center gap-2 rounded-xl border border-[#e2e5ec] bg-[#f8f9fb] px-3 py-1.5">
              <Search className="h-4 w-4 text-[#94a3b8]" />
              <input
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索群聊消息内容或发送者..."
                className="min-w-0 flex-1 bg-transparent text-[13.5px] text-[#0f172a] outline-none"
              />
              {searchQuery && (
                <button type="button" onClick={() => setSearchQuery('')} className="text-[#94a3b8]">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
          <div className="flex-1 space-y-2 overflow-y-auto p-3.5">
            {!searchQuery.trim() ? (
              <div className="py-12 text-center text-[12.5px] text-[#94a3b8]">
                输入关键词即可检索本群全部历史消息与交接汇报
              </div>
            ) : searchHits.length === 0 ? (
              <div className="py-12 text-center text-[12.5px] text-[#94a3b8]">未找到相关聊天记录</div>
            ) : (
              searchHits.map((m) => (
                <div key={m.id} className="rounded-2xl border border-[#e5e7ee] bg-white p-3 shadow-card">
                  <div className="flex items-center justify-between text-[11px] text-[#64748b]">
                    <span className="font-semibold text-[#0f172a]">{m.senderName}</span>
                    <span className="font-mono">{formatShortTime(m.createdAt)}</span>
                  </div>
                  <div className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[#334155]">
                    {m.content}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Full-Screen Mobile Project Brain Viewer */}
      {showBrainModal && (
        <div className="fixed inset-0 z-50 flex flex-col bg-[#f4f5fa]">
          <div
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[#e5e7ee] bg-white px-3 pb-2.5"
            style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
          >
            <button
              type="button"
              onClick={() => setShowBrainModal(false)}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#0f172a]"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <div className="min-w-0 flex-1 truncate text-center text-[15px] font-semibold text-[#0f172a]">
              项目知识库 · {group.name}
            </div>
            <button
              type="button"
              disabled={brainSyncing}
              onClick={() => void handleMobileBrainSync()}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-2.5 text-[11.5px] font-medium text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${brainSyncing ? 'animate-spin' : ''}`} />
              同步
            </button>
          </div>

          {brainLoading || !brainSnap ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-[13px] text-[#64748b]">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在加载项目知识库...
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              {/* Workspace Status + External Session Count */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5e7ee] bg-white px-4 py-2 text-[11.5px] text-[#475569]">
                <span className="font-medium text-indigo-700">{brainSnap.workspaceStatus.label}</span>
                <span>
                  {brainSnap.meta.sessionBindings.length} 条会话绑定 · 接管：{brainSnap.meta.governance.takeoverMode}
                </span>
              </div>

              {/* Horizontal 9-Doc Switcher */}
              <div className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-[#e5e7ee] bg-white px-3 py-2">
                {brainSnap.docMetas.map((d) => (
                  <button
                    key={d.key}
                    type="button"
                    onClick={() => setBrainDocKey(d.key)}
                    className={`shrink-0 rounded-full px-3 py-1 text-[12px] font-medium ${
                      brainDocKey === d.key ? 'bg-indigo-600 text-white' : 'bg-[#f4f5fa] text-[#475569]'
                    }`}
                  >
                    {d.title}
                  </button>
                ))}
              </div>

              {/* Document Content + Pending Task Reviews */}
              <div
                className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
                style={{ paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}
              >
                {brainSnap.meta.governance.reviews.some((r) => r.status === 'pending_review') && (
                  <div className="space-y-2 rounded-2xl border border-amber-200 bg-amber-50/80 p-3">
                    <div className="text-[12px] font-semibold text-amber-900">待验收任务交付</div>
                    {brainSnap.meta.governance.reviews
                      .filter((r) => r.status === 'pending_review')
                      .slice(0, 4)
                      .map((rev) => (
                        <div key={rev.id} className="rounded-xl bg-white p-2.5 text-[12px]">
                          <div className="font-semibold text-[#111827]">{rev.memberName}</div>
                          <p className="mt-1 line-clamp-2 text-[#475569]">{rev.summary}</p>
                          <button
                            type="button"
                            onClick={async () => {
                              if (!group.projectId) return;
                              const res = await apiFetch<{ brain?: ProjectBrainSnapshot }>(
                                '/api/mobile/brain/review',
                                {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    projectId: group.projectId,
                                    reviewId: rev.id,
                                    decision: 'accepted'
                                  })
                                }
                              );
                              if (res.ok && res.brain) {
                                setBrainSnap(res.brain);
                                showToast('已验收通过并写入正式进度');
                              }
                            }}
                            className="mt-2 inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11.5px] font-semibold text-white"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            验收通过
                          </button>
                        </div>
                      ))}
                  </div>
                )}

                <div className="rounded-2xl border border-[#e5e7ee] bg-white p-4">
                  <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-[#1e293b]">
                    {brainSnap.docs[brainDocKey]}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
