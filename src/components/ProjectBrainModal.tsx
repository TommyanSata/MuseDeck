import React, { useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  BookOpen,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  GitBranch,
  History,
  Link2,
  Loader2,
  RefreshCw,
  Save,
  Shield,
  Star,
  Trash2,
  X,
  XCircle
} from 'lucide-react';
import { CliBrandIcon } from './CliBrandIcon';
import { formatOrgMemberDisplay } from './OrgAvatar';
import {
  ExternalProgressDelta,
  FmcState,
  GovernanceRole,
  OrgChatGroup,
  ProjectBrainDocKey,
  ProjectBrainSnapshot,
  ProjectTakeoverMode,
  RolePermissionPolicy
} from '../types';

interface ProjectBrainModalProps {
  open: boolean;
  projectId: string;
  group?: OrgChatGroup;
  state: FmcState;
  onClose: () => void;
  onStateChange: (next: FmcState) => void;
}

const TAKEOVER_LABELS: Record<ProjectTakeoverMode, string> = {
  readonly: '只读入驻',
  original_resume: '原员工续写',
  multi_cli: '多员工协作',
  department_lead: '部门接管',
  full_managed: '全权托管'
};

const ROLE_LABELS: Record<GovernanceRole, string> = {
  boss: '老板',
  muse: 'Muse 总管',
  dept_lead: '部门主管',
  employee: '普通员工'
};

export const ProjectBrainModal: React.FC<ProjectBrainModalProps> = ({
  open,
  projectId,
  group,
  state,
  onClose,
  onStateChange
}) => {
  const [activeTab, setActiveTab] = useState<'docs' | 'sessions' | 'governance' | 'handoffs'>('docs');
  const [brain, setBrain] = useState<ProjectBrainSnapshot | null>(null);
  const [delta, setDelta] = useState<ExternalProgressDelta | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [selectedDocKey, setSelectedDocKey] = useState<ProjectBrainDocKey>('overview');
  const [notes,setNotes]=useState<Record<string,string>>({});
  const [versions,setVersions]=useState<{id:number;stamp:string}[]>([]);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [bannerMsg, setBannerMsg] = useState('');

  // Employee Transfer form state
  const [fromMemberId, setFromMemberId] = useState('');
  const [toMemberId, setToMemberId] = useState('');
  const [transferReason, setTransferReason] = useState('触发额度限制 / 阶段岗位轮换，交接当前未完成任务');
  const [transferPrompt, setTransferPrompt] = useState('');
  const [transferring, setTransferring] = useState(false);

  const cliMembers = (state.orgMembers || []).filter((m) => m.kind === 'cli');

  const loadAll = async (checkExternal = false) => {
    if (!projectId) return;
    setLoading(true);
    try {
      const snap = await window.fmc.getProjectBrain(projectId);
      if (snap) {
        setBrain(snap);
        setEditDraft(snap.docs[selectedDocKey] || '');
      }
      if (checkExternal) {
        setDelta(await window.fmc.detectProjectExternalDelta(projectId));
      } else {
        setDelta(null);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open || !projectId) return;
    setVersions([]);
    setNotes({});
    setEditing(false);
    setBannerMsg('');
    void loadAll();
  }, [open, projectId]);

  useEffect(() => {
    if (brain && !editing) {
      setEditDraft(brain.docs[selectedDocKey] || '');
    }
  }, [selectedDocKey, brain, editing]);

  if (!open) return null;

  const showNotice = (msg: string) => {
    setBannerMsg(msg);
    setTimeout(() => {
      setBannerMsg((cur) => (cur === msg ? '' : cur));
    }, 3500);
  };

  const handleSaveDoc = async () => {
    if (!brain) return;
    setSaving(true);
    try {
      const next = await window.fmc.updateProjectBrainDoc(projectId, selectedDocKey, editDraft);
      if (next) {
        setBrain(next);
        setEditing(false);
        showNotice('知识库文档已保存至 MuseDeck 独立档案库');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSyncExternal = async () => {
    setSyncing(true);
    try {
      const res = await window.fmc.syncProjectExternalDelta(projectId, { includeNewSessions: true });
      if (res) {
        setBrain(res.snapshot);
        setDelta(await window.fmc.detectProjectExternalDelta(projectId));
        showNotice(res.summary);
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleExportMarkdown = async () => {
    const res = await window.fmc.exportProjectBrainMarkdown(projectId);
    if (res.ok) {
      showNotice(`已导出 ${res.fileCount} 份 Markdown 档案至：${res.exportDir}`);
      void window.fmc.openPath(res.exportDir);
    } else {
      showNotice(`导出失败：${res.error || '未知错误'}`);
    }
  };

  const handleTogglePerm = async (role: GovernanceRole, key: keyof RolePermissionPolicy) => {
    if (!brain || role === 'boss') return;
    const perms = structuredClone(brain.meta.governance.permissions);
    perms[role][key] = !perms[role][key];
    const next = await window.fmc.updateProjectBrainGovernance(projectId, { permissions: perms });
    if (next) setBrain(next);
  };

  const handleTransfer = async () => {
    if (!group || !fromMemberId || !toMemberId || fromMemberId === toMemberId || transferring) return;
    setTransferring(true);
    try {
      const res = await window.fmc.transferProjectResponsibility({
        groupId: group.id,
        fromMemberId,
        toMemberId,
        reason: transferReason.trim() || '项目岗位临时交接',
        taskPrompt: transferPrompt.trim() || undefined,
        autoDispatch: Boolean(transferPrompt.trim())
      });
      if (res.ok) {
        onStateChange(res.state);
        setTransferPrompt('');
        await loadAll();
        showNotice(res.message);
      } else {
        showNotice(res.message);
      }
    } finally {
      setTransferring(false);
    }
  };

  const wsBadgeStyle = (st?: string) => {
    switch (st) {
      case 'conflict':
        return 'bg-red-50 text-red-700 ring-red-200';
      case 'parallel_worktrees':
        return 'bg-violet-50 text-violet-700 ring-violet-200';
      case 'musedeck_busy':
        return 'bg-blue-50 text-blue-700 ring-blue-200';
      case 'external_changes':
        return 'bg-amber-50 text-amber-700 ring-amber-200';
      default:
        return 'bg-emerald-50 text-emerald-700 ring-emerald-200';
    }
  };

  const pendingReviews = (brain?.meta.governance.reviews || []).filter((r) => r.status === 'pending_review').length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]">
      <div className="flex h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#e4e4e7] bg-white shadow-2xl">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#eaecef] px-5 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <BookOpen className="h-5 w-5 shrink-0 text-indigo-600" />
              <h3 className="truncate text-[15px] font-bold text-[#111827]">
                {brain?.meta.projectName || group?.name || '项目'} · 项目知识库（Project Brain）
              </h3>
              {brain?.workspaceStatus && (
                <span
                  title={brain.workspaceStatus.detail}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ring-1 ${wsBadgeStyle(
                    brain.workspaceStatus.state
                  )}`}
                >
                  {brain.workspaceStatus.label}
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#71717a]">
              {brain?.meta.repoPath && <span className="font-mono">{brain.meta.repoPath}</span>}
              {brain?.workspaceStatus.branch && (
                <span className="inline-flex items-center gap-1">
                  <GitBranch className="h-3 w-3" />
                  {brain.workspaceStatus.branch}
                </span>
              )}
              {brain?.meta.techStack.map((t) => (
                <span key={t} className="rounded bg-[#f4f5fa] px-1.5 py-0.5 text-[10.5px] text-[#475569]">
                  {t}
                </span>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncExternal()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#e4e4e7] bg-white px-3 py-1.5 text-[12px] font-medium text-[#3f3f46] hover:bg-[#f4f4f5] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              同步外部进度
            </button>
            <button
              type="button"
              onClick={() => void handleExportMarkdown()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#e4e4e7] bg-white px-3 py-1.5 text-[12px] font-medium text-[#3f3f46] hover:bg-[#f4f4f5]"
              title="按需导出 9 份完整 Markdown 知识库到目录"
            >
              <Download className="h-3.5 w-3.5" />
              导出 Markdown
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#111827]"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        {/* External Delta Auto-Discovery Alert Banner */}
        {delta?.hasChanges && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/90 px-5 py-2 text-[12px] text-amber-900">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">🔔 检测到项目存在外部开发记录：</span>
              {delta.updatedSessions.map((u) => (
                <span key={u.bindingId} className="rounded bg-white/80 px-1.5 py-0.5 text-[11px]">
                  {u.providerLabel} 新增 {u.newMessages} 条
                </span>
              ))}
              {delta.newSessions.length > 0 && (
                <span className="rounded bg-white/80 px-1.5 py-0.5 text-[11px]">
                  新外部会话 {delta.newSessions.length} 个
                </span>
              )}
              {delta.gitNewCommits.length > 0 && (
                <span className="rounded bg-white/80 px-1.5 py-0.5 text-[11px]">
                  Git 新提交 {delta.gitNewCommits.length} 次
                </span>
              )}
              {delta.gitDirtyCount + delta.gitUntrackedCount > 0 && (
                <span className="rounded bg-white/80 px-1.5 py-0.5 text-[11px]">
                  工作区变动 {delta.gitDirtyCount + delta.gitUntrackedCount} 个文件
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncExternal()}
              className="rounded-lg bg-amber-600 px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {syncing ? '同步中...' : '同步并更新档案'}
            </button>
          </div>
        )}

        {bannerMsg && (
          <div className="border-b border-indigo-200 bg-indigo-50 px-5 py-2 text-[12px] font-medium text-indigo-800">
            {bannerMsg}
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="flex items-center gap-1 border-b border-[#eaecef] bg-[#f8f9fb] px-5 pt-2">
          {(
            [
              { id: 'docs', label: '知识文档（9 份）', icon: BookOpen },
              { id: 'sessions', label: `外部会话绑定（${brain?.meta.sessionBindings.length || 0}）`, icon: Link2 },
              {
                id: 'governance',
                label: `企业治理与验收${pendingReviews > 0 ? ` (${pendingReviews})` : ''}`,
                icon: Shield
              },
              { id: 'handoffs', label: `交接时间线（${brain?.meta.handoffs.length || 0}）`, icon: History }
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-t-xl border-b-2 px-3.5 py-2 text-[12.5px] font-semibold transition-colors ${
                  active
                    ? 'border-indigo-600 bg-white text-indigo-600'
                    : 'border-transparent text-[#64748b] hover:text-[#111827]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Main Content */}
        <div className="min-h-0 flex-1 overflow-hidden">
          {loading || !brain ? (
            <div className="flex h-full items-center justify-center gap-2 text-[13px] text-[#71717a]">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在加载项目知识库...
            </div>
          ) : activeTab === 'docs' ? (
            <div className="grid h-full grid-cols-1 md:grid-cols-12">
              <div className="overflow-y-auto border-b border-[#eaecef] bg-[#fafafa] p-3 md:col-span-4 md:border-r md:border-b-0 lg:col-span-3">
                <div className="space-y-1">
                  {brain.docMetas.map((d) => {
                    const active = selectedDocKey === d.key;
                    return (
                      <button
                        key={d.key}
                        type="button"
                        onClick={() => {
                          setVersions([]);setSelectedDocKey(d.key);
                          setEditing(false);
                        }}
                        className={`w-full rounded-xl px-3 py-2 text-left transition-colors ${
                          active
                            ? 'bg-indigo-600 text-white shadow-xs'
                            : 'text-[#334155] hover:bg-white hover:shadow-2xs'
                        }`}
                      >
                        <div className="text-[12.5px] font-semibold">{d.title}</div>
                        <div className={`mt-0.5 truncate text-[10.5px] ${active ? 'text-indigo-100' : 'text-[#71717a]'}`}>
                          {d.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex min-h-0 flex-col md:col-span-8 lg:col-span-9">
                <div className="flex items-center justify-between border-b border-[#f1f2f5] px-5 py-2.5">
                  <div>
                    <div className="text-[13.5px] font-bold text-[#111827]">
                      {brain.docMetas.find((d) => d.key === selectedDocKey)?.title}
                    </div>
                    <div className="text-[11px] text-[#71717a]">
                      {brain.docMetas.find((d) => d.key === selectedDocKey)?.description}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {!editing && <button className="text-xs text-indigo-600" onClick={async()=>{
                      const list=await window.fmc.brainVersions(projectId,selectedDocKey);
                      setVersions(list);if(!list.length)showNotice('暂无旧版本')
                    }}>历史版本</button>}
                    {!editing && versions.length>0 && <select className="max-w-36 text-xs" value="" onChange={async e=>{
                      if(!e.target.value)return;
                      const [old]=await window.fmc.brainVersions(projectId,selectedDocKey,Number(e.target.value));
                      if(old?.body!==undefined){setEditDraft(old.body);setEditing(true);setVersions([]);showNotice('已加载为草稿，保存后才会替换当前版本')}
                    }}><option value="">查看旧版</option>{versions.map(v=><option key={v.id} value={v.id}>{new Date(v.stamp).toLocaleString()}</option>)}</select>}
                    {editing ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setEditing(false);
                            setEditDraft(brain.docs[selectedDocKey] || '');
                          }}
                          className="rounded-lg border border-[#e4e4e7] px-3 py-1 text-[12px] text-[#52525b]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSaveDoc()}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 text-[12px] font-semibold text-white hover:bg-indigo-700"
                        >
                          <Save className="h-3.5 w-3.5" />
                          {saving ? '保存中...' : '保存档案'}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setEditing(true)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-3 py-1 text-[12px] font-medium text-[#3f3f46] hover:bg-[#f4f4f5]"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        编辑文档
                      </button>
                    )}
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto p-5">
                  {editing ? (
                    <textarea
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      className="h-full min-h-[360px] w-full resize-none rounded-xl border border-[#d4d4d8] p-3.5 font-mono text-[12.5px] leading-relaxed text-[#111827] outline-none focus:border-indigo-600"
                    />
                  ) : (
                    <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-[#1e293b]">
                      {brain.docs[selectedDocKey]}
                    </pre>
                  )}
                </div>
              </div>
            </div>
          ) : activeTab === 'sessions' ? (
            <div className="h-full overflow-y-auto p-5">
              {brain.meta.sessionBindings.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#d4d4d8] py-16 text-center text-[13px] text-[#71717a]">
                  尚未绑定外部 CLI / GUI 会话。可通过「导入本地项目」或点击右上角「同步外部进度」自动发现并纳入。
                </div>
              ) : (
                <div className="space-y-3">
                  {brain.meta.sessionBindings.map((b) => (
                    <div key={b.id} className="rounded-2xl border border-[#eaecef] bg-white p-4 shadow-2xs">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <CliBrandIcon cliId={b.provider} className="mt-0.5 h-5 w-5 shrink-0" />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-[13.5px] font-semibold text-[#111827]">{b.title}</span>
                              {b.isPrimary && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-700">
                                  <Star className="h-3 w-3 fill-indigo-600" />
                                  主续聊会话
                                </span>
                              )}
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                                  b.resumeSupported
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-amber-50 text-amber-700'
                                }`}
                              >
                                {b.resumeSupported ? '🟢 可原生 resume 续聊' : '🟡 知识库上下文交接'}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-[#71717a]">
                              <span>{b.providerLabel}</span>
                              <span>ID: {b.externalSessionId.slice(0, 16)}</span>
                              <span>已同步 {b.syncCursor}/{b.messageCount} 条</span>
                              <span>同步于 {new Date(b.lastSyncedAt).toLocaleString('zh-CN')}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          {b.resumeSupported && <select title="原生会话所属员工" className="max-w-36 rounded border p-1 text-xs" value={b.memberId||''} onChange={async e=>{
                            if(!confirm('确认将原生会话交给该员工并设为其主会话？这会让该员工延续原始上下文。'))return;
                            const next=await window.fmc.setPrimarySessionBinding(projectId,b.id,e.target.value);
                            if(next)setBrain(next);
                          }}><option value="">不续聊</option>{cliMembers.filter(m=>m.cliId===b.provider).map(m=><option key={m.id} value={m.id}>{m.nickname}</option>)}</select>}
                          {!!b.memberId && !b.isPrimary && b.resumeSupported && (
                            <button
                              type="button"
                              onClick={async () => {
                                const next = await window.fmc.setPrimarySessionBinding(projectId, b.id);
                                if (next) {
                                  setBrain(next);
                                  showNotice(`已将「${b.title}」设为 ${b.provider} 主续聊会话`);
                                }
                              }}
                              className="rounded-lg border border-[#e4e4e7] px-2.5 py-1 text-[11.5px] font-medium text-[#3f3f46] hover:bg-[#f4f4f5]"
                            >
                              设为主会话
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={async () => {
                              const next = await window.fmc.removeSessionBinding(projectId, b.id);
                              if (next) setBrain(next);
                            }}
                            className="rounded-lg p-1.5 text-[#94a3b8] hover:bg-red-50 hover:text-red-600"
                            title="解绑此外部会话"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      {b.summary && (
                        <pre className="mt-2.5 whitespace-pre-wrap rounded-xl bg-[#f8f9fb] p-3 font-sans text-[11.5px] leading-relaxed text-[#475569]">
                          {b.summary}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : activeTab === 'governance' ? (
            <div className="h-full space-y-5 overflow-y-auto p-5">
              {/* Takeover Mode & Guardrails */}
              <div className="rounded-2xl border border-[#eaecef] p-4">
                <div className="text-[13px] font-bold text-[#111827]">接管模式与隔离保护</div>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {(Object.keys(TAKEOVER_LABELS) as ProjectTakeoverMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={async () => {
                        const next = await window.fmc.updateProjectBrainGovernance(projectId, { takeoverMode: mode });
                        if (next) {
                          setBrain(next);
                          showNotice(`已切换为：${TAKEOVER_LABELS[mode]}`);
                        }
                      }}
                      className={`rounded-xl px-3 py-1.5 text-[12px] font-semibold transition-colors ${
                        brain.meta.governance.takeoverMode === mode
                          ? 'bg-indigo-600 text-white'
                          : 'bg-[#f4f5fa] text-[#475569] hover:bg-[#e8eaf3]'
                      }`}
                    >
                      {TAKEOVER_LABELS[mode]}
                    </button>
                  ))}
                </div>
                <label className="mt-3 block text-xs"><input type="checkbox" checked={brain.meta.governance.autoSyncExternal} onChange={async e=>{
                  const next=await window.fmc.updateProjectBrainGovernance(projectId,{autoSyncExternal:e.target.checked});
                  if(next)setBrain(next);
                }}/> 在桌面项目群前台每两分钟同步已绑定会话与 Git 进度，新会话仍需确认</label>
                <div className="mt-3 flex flex-wrap gap-4 text-[12px] text-[#3f3f46]">
                  <label className="inline-flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={brain.meta.governance.requireWorktreeForParallel}
                      onChange={async (e) => {
                        const next = await window.fmc.updateProjectBrainGovernance(projectId, {
                          requireWorktreeForParallel: e.target.checked
                        });
                        if (next) setBrain(next);
                      }}
                      className="accent-indigo-600"
                    />
                    多 CLI 并行强制独立 Worktree 隔离（创建失败直接中止，禁止回退改原目录）
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={brain.meta.governance.redactSecretsOnImport}
                      onChange={async (e) => {
                        const next = await window.fmc.updateProjectBrainGovernance(projectId, {
                          redactSecretsOnImport: e.target.checked
                        });
                        if (next) setBrain(next);
                      }}
                      className="accent-indigo-600"
                    />
                    同步外部会话时自动脱敏凭证
                  </label>
                </div>
              </div>

              {/* Role Permission Matrix */}
              <div className="rounded-2xl border border-[#eaecef] p-4">
                <div className="mb-2.5 text-[13px] font-bold text-[#111827]">企业角色权限</div><p className="mb-2 text-xs text-slate-500">派单会检查写入权限，知识库会按角色提供摘要。合并与发布等选项用于记录分工，实际权限仍需在仓库和发布平台配置。</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[12px]">
                    <thead>
                      <tr className="border-b border-[#eaecef] text-[#71717a]">
                        <th className="py-2 pr-3">角色</th>
                        <th className="px-2 py-2 text-center">导入外部项目</th>
                        <th className="px-2 py-2 text-center">读完整历史</th>
                        <th className="px-2 py-2 text-center">修改代码</th>
                        <th className="px-2 py-2 text-center">代码审查</th>
                        <th className="px-2 py-2 text-center">合并主分支</th>
                        <th className="px-2 py-2 text-center">发布版本</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f1f2f5]">
                      {(['boss', 'muse', 'dept_lead', 'employee'] as GovernanceRole[]).map((role) => {
                        const p = brain.meta.governance.permissions[role];
                        const cols: Array<keyof RolePermissionPolicy> = [
                          'canImportExternal',
                          'canReadFullHistory',
                          'canModifyCode',
                          'canReviewCode',
                          'canMergeMain',
                          'canRelease'
                        ];
                        return (
                          <tr key={role}>
                            <td className="py-2 pr-3 font-semibold text-[#111827]">{ROLE_LABELS[role]}</td>
                            {cols.map((col) => (
                              <td key={col} className="px-2 py-2 text-center">
                                <button
                                  type="button"
                                  disabled={role === 'boss'}
                                  onClick={() => void handleTogglePerm(role, col)}
                                  className={`inline-flex h-6 w-6 items-center justify-center rounded-md ${
                                    p[col]
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-[#f4f4f5] text-[#a1a1aa]'
                                  } ${role === 'boss' ? 'cursor-default opacity-80' : 'hover:ring-1 hover:ring-indigo-400'}`}
                                >
                                  {p[col] ? <Check className="h-3.5 w-3.5" /> : <X className="h-3 w-3" />}
                                </button>
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Employee Temporary Handover / Quota Offboarding */}
              {group && cliMembers.length >= 2 && (
                <div className="rounded-2xl border border-[#eaecef] p-4">
                  <div className="flex items-center gap-2 text-[13px] font-bold text-[#111827]">
                    <ArrowRightLeft className="h-4 w-4 text-indigo-600" />
                    员工离职 / 额度耗尽临时交接
                  </div>
                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <select
                      value={fromMemberId}
                      onChange={(e) => setFromMemberId(e.target.value)}
                      className="rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[12px]"
                    >
                      <option value="">选择移交方（原负责员工）</option>
                      {cliMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {formatOrgMemberDisplay(m)}
                        </option>
                      ))}
                    </select>
                    <select
                      value={toMemberId}
                      onChange={(e) => setToMemberId(e.target.value)}
                      className="rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[12px]"
                    >
                      <option value="">选择接管方（新负责员工）</option>
                      {cliMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {formatOrgMemberDisplay(m)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    value={transferReason}
                    onChange={(e) => setTransferReason(e.target.value)}
                    placeholder="交接原因（如：Codex 5h 额度耗尽，由 Claude Code 临时接管）"
                    className="mt-2 w-full rounded-xl border border-[#e4e4e7] px-3 py-2 text-[12px]"
                  />
                  <input
                    value={transferPrompt}
                    onChange={(e) => setTransferPrompt(e.target.value)}
                    placeholder="可选：填写待接力的具体任务（填写后交接完将自动派发给接管方）"
                    className="mt-2 w-full rounded-xl border border-[#e4e4e7] px-3 py-2 text-[12px]"
                  />
                  <button
                    type="button"
                    disabled={!fromMemberId || !toMemberId || fromMemberId === toMemberId || transferring}
                    onClick={() => void handleTransfer()}
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-[12px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
                  >
                    {transferring ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRightLeft className="h-3.5 w-3.5" />}
                    执行岗位交接并归档知识库
                  </button>
                </div>
              )}

              {/* Task Acceptance Review Queue */}
              <div className="rounded-2xl border border-[#eaecef] p-4">
                <div className="mb-2.5 text-[13px] font-bold text-[#111827]">
                  任务交付与主管验收记录（验收通过将自动写入「当前开发进度」）
                </div>
                {brain.meta.governance.reviews.length === 0 ? (
                  <div className="py-6 text-center text-[12px] text-[#94a3b8]">暂无已提交验收的任务记录</div>
                ) : (
                  <div className="space-y-2">
                    {brain.meta.governance.reviews.map((rev) => (
                      <div key={rev.id} className="rounded-xl border border-[#f1f2f5] bg-[#fafafa] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[#111827]">
                            <span>{rev.memberName}</span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                                rev.status === 'accepted'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : rev.status === 'rejected'
                                    ? 'bg-red-50 text-red-700'
                                    : 'bg-amber-50 text-amber-700'
                              }`}
                            >
                              {rev.status === 'accepted'
                                ? `已验收（${rev.reviewedBy || '主管'}）`
                                : rev.status === 'rejected'
                                  ? '已驳回'
                                  : '待验收'}
                            </span>
                          </div>
                          {rev.status === 'pending_review' && (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={async () => {
                                  const next = await window.fmc.reviewProjectBrainTask(
                                    projectId,
                                    rev.id,
                                    'accepted',
                                    '老板',notes[rev.id]
                                  ).catch(()=>{showNotice('验收状态已变化或保存失败，请刷新核对');return null});
                                  if (next) {
                                    setBrain(next);
                                    showNotice('已验收通过并自动同步到「当前开发进度」');
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                验收通过
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const next = await window.fmc.reviewProjectBrainTask(
                                    projectId,
                                    rev.id,
                                    'rejected',
                                    '老板',notes[rev.id]
                                  ).catch(()=>{showNotice('验收状态已变化或保存失败，请刷新核对');return null});
                                  if (next) setBrain(next);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-50"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                驳回
                              </button>
                            </div>
                          )}
                        </div>
                        {rev.status==='pending_review'?<input className="mt-2 w-full rounded border px-2 py-1 text-xs" placeholder="验收意见（选填，仅供本项目该岗位后续参考）" value={notes[rev.id]||''} onChange={e=>setNotes({...notes,[rev.id]:e.target.value})}/>:rev.reviewNote && <p className="mt-1 text-xs text-indigo-600">{rev.reviewNote}</p>}
                        <p className="mt-1.5 line-clamp-3 text-[12px] text-[#475569]">{rev.summary}</p>
                        {rev.changedFiles.length > 0 && (
                          <div className="mt-1.5 truncate font-mono text-[10.5px] text-[#71717a]">
                            改动文件（{rev.changedFiles.length}）：{rev.changedFiles.slice(0, 6).join(', ')}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="h-full overflow-y-auto p-5">
              {brain.meta.handoffs.length === 0 ? (
                <div className="py-16 text-center text-[13px] text-[#71717a]">暂无历史交接记录</div>
              ) : (
                <div className="space-y-3">
                  {brain.meta.handoffs.map((h) => (
                    <div key={h.id} className="rounded-2xl border border-[#eaecef] bg-white p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[13px] font-semibold text-[#111827]">{h.title}</div>
                        <span className="text-[11px] text-[#71717a]">
                          {new Date(h.createdAt).toLocaleString('zh-CN')}
                        </span>
                      </div>
                      <div className="mt-1 text-[11.5px] text-indigo-600">
                        {h.fromActor} → {h.toActor}
                      </div>
                      <div className="mt-1.5 text-[12px] font-medium text-[#334155]">{h.summary}</div>
                      {h.details && (
                        <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl bg-[#f8f9fb] p-3 font-sans text-[11.5px] text-[#475569]">
                          {h.details}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
