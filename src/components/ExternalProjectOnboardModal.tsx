import React, { useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Eye,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Users,
  X
} from 'lucide-react';
import { CliBrandIcon } from './CliBrandIcon';
import { formatOrgMemberDisplay } from './OrgAvatar';
import {
  ExternalProjectCandidate,
  FmcState,
  LocalProjectInspection,
  ProjectTakeoverMode,
  ResumeCapability
} from '../types';

interface ExternalProjectOnboardModalProps {
  open: boolean;
  state: FmcState;
  initialRepoPath?: string;
  onClose: () => void;
  onOnboarded: (result: { projectId: string; groupId: string; state: FmcState }) => void;
}

const TAKEOVER_MODES: Array<{ id: ProjectTakeoverMode; title: string; desc: string }> = [
  { id: 'readonly', title: '只读入驻', desc: '整理代码、历史与知识库，严禁员工改动项目文件' },
  { id: 'original_resume', title: '原员工续写', desc: '保留原 CLI 为主责并优先原生 resume 接续记忆' },
  { id: 'multi_cli', title: '多员工协作（推荐）', desc: '原 CLI + 协作成员共享项目知识库与隔离工作树' },
  { id: 'department_lead', title: '部门接管', desc: '指定部门主管带队承接研发、拆解与汇总验收' },
  { id: 'full_managed', title: '全权托管', desc: 'Muse 总管在授权范围内自动组织开发、测试与汇报' }
];

function capabilityBadge(cap?: ResumeCapability) {
  if (cap === 'native') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 ring-1 ring-emerald-200">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        可原生续聊
      </span>
    );
  }
  if (cap === 'history') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-700 ring-1 ring-amber-200">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
        导入历史与产物
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[10.5px] font-medium text-sky-700 ring-1 ring-sky-200">
      <span className="h-1.5 w-1.5 rounded-full bg-sky-500" />
      知识库简报接管
    </span>
  );
}

export const ExternalProjectOnboardModal: React.FC<ExternalProjectOnboardModalProps> = ({
  open,
  state,
  initialRepoPath,
  onClose,
  onOnboarded
}) => {
  const [sourceTab, setSourceTab] = useState<'auto' | 'folder'>('auto');
  const [loading, setLoading] = useState(false);
  const [candidates, setCandidates] = useState<ExternalProjectCandidate[]>([]);
  const [selectedCandidate, setSelectedCandidate] = useState<ExternalProjectCandidate | null>(null);
  const [inspection, setInspection] = useState<LocalProjectInspection | null>(null);

  const [projectName, setProjectName] = useState('');
  const [repoPath, setRepoPath] = useState('');
  const [takeoverMode, setTakeoverMode] = useState<ProjectTakeoverMode>('multi_cli');
  const [selectedSessions, setSelectedSessions] = useState<Record<string, boolean>>({});
  const [extraMemberIds, setExtraMemberIds] = useState<string[]>([]);
  const [departmentId, setDepartmentId] = useState('');
  const [redactSecrets, setRedactSecrets] = useState(true);
  const [notifyMuse, setNotifyMuse] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [previewData, setPreviewData] = useState<{
    title: string;
    cliId: string;
    totalMessages: number;
    redactedCount: number;
    earlyMessages: Array<{ role: 'user' | 'assistant'; content: string; timestamp: string }>;
    recentMessages: Array<{ role: 'user' | 'assistant'; content: string; timestamp: string }>;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const cliMembers = (state.orgMembers || []).filter((m) => m.kind === 'cli');
  const departments = state.orgDepartments || [];

  const loadCandidates = async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const list = await window.fmc.scanExternalProjectCandidates();
      setCandidates(list || []);
      if (initialRepoPath) {
        const normInit = initialRepoPath.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
        const hit = (list || []).find(
          (c) => c.repoPath.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() === normInit
        );
        if (hit) {
          applyCandidate(hit);
        } else {
          await inspectFolder(initialRepoPath);
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '扫描本地外部项目失败');
    } finally {
      setLoading(false);
    }
  };

  const applyCandidate = (cand: ExternalProjectCandidate) => {
    setSelectedCandidate(cand);
    setInspection(null);
    setProjectName(cand.projectName);
    setRepoPath(cand.repoPath);
    const sel: Record<string, boolean> = {};
    cand.sessions.slice(0, 12).forEach((s) => {
      sel[s.key] = true;
    });
    setSelectedSessions(sel);
  };

  const inspectFolder = async (dirPath: string) => {
    if (!dirPath) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const info = await window.fmc.inspectLocalProjectDirectory(dirPath);
      setInspection(info);
      setSelectedCandidate(null);
      setSourceTab('folder');
      setProjectName(info.projectName);
      setRepoPath(info.repoPath);
      const sel: Record<string, boolean> = {};
      info.sessions.slice(0, 12).forEach((s) => {
        sel[s.key] = true;
      });
      setSelectedSessions(sel);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '读取项目目录失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setPreviewData(null);
    setSelectedCandidate(null);
    setInspection(null);
    setExtraMemberIds([]);
    setDepartmentId('');
    setTakeoverMode('multi_cli');
    void loadCandidates();
  }, [open, initialRepoPath]);

  if (!open) return null;

  const activeSessions = selectedCandidate?.sessions || inspection?.sessions || [];
  const activeGit = selectedCandidate?.git || inspection?.git;
  const hasChosenTarget = Boolean(repoPath.trim());

  const handlePickFolder = async () => {
    const picked = await window.fmc.pickDirectory();
    if (picked) {
      await inspectFolder(picked);
    }
  };

  const handlePreviewSession = async (cliId: string, filePath: string, title: string) => {
    setPreviewLoading(true);
    try {
      const res = await window.fmc.previewLocalSession({ cliId, filePath, redact: redactSecrets });
      setPreviewData({
        title,
        cliId,
        totalMessages: res.totalMessages,
        redactedCount: res.redactedCount,
        earlyMessages: res.earlyMessages,
        recentMessages: res.recentMessages
      });
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleConfirmOnboard = async () => {
    if (!repoPath.trim() || submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const picked = activeSessions
        .filter((s) => selectedSessions[s.key])
        .map((s) => ({
          cliId: s.cliId,
          externalSessionId: s.externalSessionId,
          filePath: s.filePath,
          cwd: s.cwd || repoPath,
          title: s.title
        }));

      const res = await window.fmc.onboardExternalProject({
        projectName: projectName.trim() || repoPath.split(/[\\/]/).pop() || '外部导入项目',
        repoPath: repoPath.trim(),
        takeoverMode,
        redactSecrets,
        notifyMuse,
        extraMemberIds,
        departmentId: takeoverMode === 'department_lead' && departmentId ? departmentId : undefined,
        sessions: picked
      });
      if (res.ok) {
        onOnboarded({ projectId: res.projectId, groupId: res.groupId, state: res.state });
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '入驻项目失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#e4e4e7] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#eaecef] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <Building2 className="h-5 w-5" />
            </span>
            <div>
              <h3 className="text-[15px] font-bold text-[#111827]">
                导入本地已有项目 / 外部 CLI·GUI 会话入驻企业
              </h3>
              <p className="text-[11.5px] text-[#71717a]">
                自动扫描 Codex、Claude Code、Antigravity 本地历史并构建 9 份完整项目知识库（默认存 AppData，不污染原仓库）
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#111827]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Source Mode Bar */}
        <div className="flex items-center justify-between border-b border-[#f1f2f5] bg-[#f8f9fb] px-5 py-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSourceTab('auto')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${
                sourceTab === 'auto'
                  ? 'bg-[#111827] text-white'
                  : 'bg-white text-[#52525b] ring-1 ring-[#e4e4e7] hover:bg-[#f4f4f5]'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              自动发现外部项目（{candidates.length}）
            </button>
            <button
              type="button"
              onClick={() => void handlePickFolder()}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${
                sourceTab === 'folder'
                  ? 'bg-[#111827] text-white'
                  : 'bg-white text-[#52525b] ring-1 ring-[#e4e4e7] hover:bg-[#f4f4f5]'
              }`}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              选择任意本地代码目录
            </button>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadCandidates()}
            className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1 text-[11.5px] text-[#52525b] hover:bg-[#f4f4f5] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            重新扫描
          </button>
        </div>

        {/* Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden md:grid-cols-12">
          {/* Left Column: Discovered External Projects */}
          <div className="overflow-y-auto border-b border-[#eaecef] p-4 md:col-span-5 md:border-r md:border-b-0">
            <div className="mb-2.5 text-[11.5px] font-semibold text-[#71717a]">
              {sourceTab === 'auto' ? '已发现的本地 CLI / GUI 项目' : '手动选定的本地目录'}
            </div>
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-[12.5px] text-[#71717a]">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在扫描 Codex / Claude / Antigravity 历史...
              </div>
            ) : candidates.length === 0 && !inspection ? (
              <div className="rounded-xl border border-dashed border-[#d4d4d8] p-6 text-center">
                <FolderGit2 className="mx-auto h-7 w-7 text-[#a1a1aa]" />
                <div className="mt-2 text-[12.5px] font-medium text-[#3f3f46]">暂未自动发现外部会话项目</div>
                <p className="mt-1 text-[11.5px] text-[#71717a]">
                  点击上方「选择任意本地代码目录」，可直接为任意 Git/代码仓库建立完整项目知识库。
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {inspection && (
                  <div className="rounded-xl border-2 border-indigo-600 bg-indigo-50/40 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-semibold text-[#111827]">{inspection.projectName}</span>
                      <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-medium text-white">已选目录</span>
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-[#64748b]">{inspection.repoPath}</div>
                    {inspection.techStack.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {inspection.techStack.map((t) => (
                          <span key={t} className="rounded bg-white px-1.5 py-0.5 text-[10px] text-[#475569] ring-1 ring-[#e2e8f0]">
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {candidates.map((cand) => {
                  const isSel = selectedCandidate?.key === cand.key;
                  return (
                    <button
                      key={cand.key}
                      type="button"
                      onClick={() => applyCandidate(cand)}
                      className={`w-full rounded-xl border p-3 text-left transition-all ${
                        isSel
                          ? 'border-indigo-600 bg-indigo-50/50 ring-1 ring-indigo-500/20'
                          : 'border-[#eaecef] bg-white hover:border-[#cbd5e1] hover:bg-[#fafafa]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold text-[#111827]">{cand.projectName}</span>
                        <span className="shrink-0 text-[11px] font-medium text-indigo-600">
                          {cand.totalSessions} 会话 · {cand.totalMessages} 条
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10.5px] text-[#71717a]">{cand.repoPath}</div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {cand.providers.map((p) => (
                          <span
                            key={p.cliId}
                            className="inline-flex items-center gap-1 rounded-md bg-[#f4f5fa] px-1.5 py-0.5 text-[10.5px] font-medium text-[#334155]"
                          >
                            <CliBrandIcon cliId={p.cliId} className="h-3 w-3" />
                            {p.cliId} ({p.messageCount})
                          </span>
                        ))}
                        {cand.git.isGitRepo && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] text-slate-600">
                            <GitBranch className="h-3 w-3" />
                            {cand.git.branch}
                            {cand.git.dirtyCount + cand.git.untrackedCount > 0
                              ? ` · ${cand.git.dirtyCount + cand.git.untrackedCount} 改动`
                              : ''}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Column: Configure Onboarding, Sessions, Takeover Mode & Collaborators */}
          <div className="overflow-y-auto p-4 md:col-span-7">
            {!hasChosenTarget ? (
              <div className="flex h-full flex-col items-center justify-center py-12 text-center text-[#71717a]">
                <Building2 className="h-10 w-10 text-[#cbd5e1]" />
                <div className="mt-3 text-[13.5px] font-semibold text-[#334155]">
                  请在左侧选择一个已发现项目，或点击「选择任意本地代码目录」
                </div>
                <p className="mt-1 max-w-sm text-[12px]">
                  入驻后将自动构建 9 份完整项目知识库，保留原 CLI 原生续聊能力，并纳入 Muse 总管与企业群聊协同管理。
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Basic Info + Git Snapshot */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11.5px] font-semibold text-[#52525b]">项目群名称</label>
                    <input
                      value={projectName}
                      onChange={(e) => setProjectName(e.target.value)}
                      className="w-full rounded-xl border border-[#e4e4e7] px-3 py-2 text-[12.5px] text-[#111827] outline-none focus:border-indigo-600"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11.5px] font-semibold text-[#52525b]">绑定本地目录</label>
                    <input
                      value={repoPath}
                      onChange={(e) => setRepoPath(e.target.value)}
                      className="w-full rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-2 font-mono text-[11.5px] text-[#3f3f46] outline-none focus:border-indigo-600"
                    />
                  </div>
                </div>

                {activeGit?.isGitRepo && (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#eaecef] bg-[#f8f9fb] px-3 py-2 text-[11.5px] text-[#475569]">
                    <GitBranch className="h-3.5 w-3.5 text-indigo-600" />
                    <span>分支：<strong>{activeGit.branch}</strong></span>
                    {activeGit.headCommit && <span>HEAD: <code>{activeGit.headCommit}</code></span>}
                    <span>未提交修改：{activeGit.dirtyCount}</span>
                    <span>未跟踪：{activeGit.untrackedCount}</span>
                    {activeGit.hasConflicts && (
                      <span className="font-semibold text-red-600">存在未解决合并冲突</span>
                    )}
                  </div>
                )}

                {/* Takeover Mode */}
                <div>
                  <div className="mb-1.5 text-[11.5px] font-semibold text-[#52525b]">企业接管深度</div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {TAKEOVER_MODES.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setTakeoverMode(m.id)}
                        className={`rounded-xl border p-2.5 text-left transition-all ${
                          takeoverMode === m.id
                            ? 'border-indigo-600 bg-indigo-50/60'
                            : 'border-[#eaecef] bg-white hover:bg-[#fafafa]'
                        }`}
                      >
                        <div className="text-[12px] font-semibold text-[#111827]">{m.title}</div>
                        <div className="mt-0.5 text-[10.5px] leading-snug text-[#64748b]">{m.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {takeoverMode === 'department_lead' && departments.length > 0 && (
                  <div>
                    <label className="mb-1 block text-[11.5px] font-semibold text-[#52525b]">指定接管部门</label>
                    <select
                      value={departmentId}
                      onChange={(e) => setDepartmentId(e.target.value)}
                      className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[12.5px] text-[#111827]"
                    >
                      <option value="">暂不指定部门（仅群内成员协作）</option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}（{d.memberIds.length} 人）
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Extra Collaborating CLI Employees */}
                {cliMembers.length > 0 && (
                  <div>
                    <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-[#52525b]">
                      <Users className="h-3.5 w-3.5" />
                      同步拉入协同 CLI 员工（原开发 CLI 会自动作为主责入群）
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {cliMembers.map((m) => {
                        const active = extraMemberIds.includes(m.id);
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() =>
                              setExtraMemberIds((prev) =>
                                prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]
                              )
                            }
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                              active
                                ? 'border-indigo-600 bg-indigo-600 text-white'
                                : 'border-[#e4e4e7] bg-white text-[#3f3f46] hover:bg-[#f4f4f5]'
                            }`}
                          >
                            {m.cliId && <CliBrandIcon cliId={m.cliId} className="h-3.5 w-3.5" />}
                            {formatOrgMemberDisplay(m)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Detected Sessions Checklist with Privacy Preview */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11.5px] font-semibold text-[#52525b]">
                      纳入项目知识库的外部会话（已选 {activeSessions.filter((s) => selectedSessions[s.key]).length} / {activeSessions.length}）
                    </span>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#52525b]">
                      <input
                        type="checkbox"
                        checked={redactSecrets}
                        onChange={(e) => setRedactSecrets(e.target.checked)}
                        className="accent-indigo-600"
                      />
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                      自动脱敏 API Key / Token
                    </label>
                  </div>

                  {activeSessions.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[#d4d4d8] px-3 py-4 text-center text-[11.5px] text-[#71717a]">
                      该目录暂无可导入的外部 CLI 会话，将直接基于 Git 记录、README 与项目清单生成完整 9 份知识库。
                    </div>
                  ) : (
                    <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
                      {activeSessions.map((s) => {
                        const checked = Boolean(selectedSessions[s.key]);
                        return (
                          <div
                            key={s.key}
                            className={`flex items-start gap-2.5 rounded-xl border p-2.5 ${
                              checked ? 'border-indigo-500/70 bg-indigo-50/25' : 'border-[#eaecef] bg-white'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setSelectedSessions((prev) => ({ ...prev, [s.key]: e.target.checked }))
                              }
                              className="mt-1 accent-indigo-600"
                            />
                            <CliBrandIcon cliId={s.cliId} className="mt-0.5 h-4 w-4 shrink-0" />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[12px] font-medium text-[#111827]">{s.title}</div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#64748b]">
                                {capabilityBadge(s.resumeCapability)}
                                <span>{s.messageCount} 条记录</span>
                                {s.artifactPaths && s.artifactPaths.length > 0 && (
                                  <span>含 {s.artifactPaths.length} 份文档产物</span>
                                )}
                                <span>{new Date(s.updatedAt).toLocaleDateString('zh-CN')}</span>
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={previewLoading}
                              onClick={() => void handlePreviewSession(s.cliId, s.filePath, s.title)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2 py-1 text-[11px] text-[#52525b] hover:bg-[#f4f4f5]"
                              title="脱敏预览早期与近期历史内容"
                            >
                              <Eye className="h-3 w-3" />
                              预览
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Inline Redacted Preview Box */}
                {previewData && (
                  <div className="rounded-xl border border-indigo-200 bg-[#f8f9fc] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[12px] font-semibold text-[#111827]">
                        脱敏预览：{previewData.title}（共 {previewData.totalMessages} 条
                        {previewData.redactedCount > 0 ? `，已自动脱敏 ${previewData.redactedCount} 处敏感凭证` : ''}）
                      </div>
                      <button
                        type="button"
                        onClick={() => setPreviewData(null)}
                        className="text-[11px] text-[#71717a] hover:text-[#111827]"
                      >
                        收起
                      </button>
                    </div>
                    <div className="mt-2 max-h-40 space-y-1.5 overflow-y-auto text-[11px] text-[#334155]">
                      {previewData.earlyMessages.map((m, i) => (
                        <div key={`e-${i}`} className="rounded-lg bg-white p-2 ring-1 ring-black/[0.04]">
                          <span className="font-semibold text-indigo-600">[早期 · {m.role}] </span>
                          {m.content.slice(0, 200)}
                        </div>
                      ))}
                      {previewData.recentMessages.length > 0 && (
                        <>
                          <div className="py-0.5 text-center text-[10px] text-[#94a3b8]">··· 中间历史已自动归档索引 ···</div>
                          {previewData.recentMessages.map((m, i) => (
                            <div key={`r-${i}`} className="rounded-lg bg-white p-2 ring-1 ring-black/[0.04]">
                              <span className="font-semibold text-emerald-600">[近期 · {m.role}] </span>
                              {m.content.slice(0, 200)}
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                  </div>
                )}

                <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[#3f3f46]">
                  <input
                    type="checkbox"
                    checked={notifyMuse}
                    onChange={(e) => setNotifyMuse(e.target.checked)}
                    className="accent-indigo-600"
                  />
                  入驻完成后自动向 Muse 总管发送建档汇报（让 Muse 立即掌握项目背景）
                </label>

                {errorMsg && (
                  <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
                    {errorMsg}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[#eaecef] bg-[#fafafa] px-5 py-3">
          <div className="text-[11.5px] text-[#71717a]">
            重复入驻会保留已有文档与绑定。历史对话仅作参考，不会自动执行历史命令。
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[#e4e4e7] bg-white px-4 py-2 text-[12.5px] font-medium text-[#52525b] hover:bg-[#f4f4f5]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!hasChosenTarget || submitting}
              onClick={() => void handleConfirmOnboard()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
            >
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              正式入驻并构建项目知识库
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
