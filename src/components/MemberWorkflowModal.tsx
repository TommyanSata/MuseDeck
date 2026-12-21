import { modelsFor } from '../staffing';
import React, { useEffect, useState } from 'react';
import { Activity, MessageSquare, Save, Sliders, Terminal, X } from 'lucide-react';
import { DetectedCli, FmcState, OrgChatGroup, OrgMember, ReasoningEffort } from '../types';
import { formatOrgMemberDisplay, getMemberVisualState, OrgMemberAvatar } from './OrgAvatar';

interface MemberWorkflowModalProps {
  memberId: string | null;
  state: FmcState;
  clis: DetectedCli[];
  onClose: () => void;
  onStateChange: (next: FmcState) => void;
  onOpenGroup: (group: OrgChatGroup) => void;
}

export const MemberWorkflowModal: React.FC<MemberWorkflowModalProps> = ({
  memberId,
  state,
  clis,
  onClose,
  onStateChange,
  onOpenGroup
}) => {
  const member: OrgMember | undefined = (state.orgMembers || []).find((m) => m.id === memberId);
  const [tab, setTab] = useState<'workflow' | 'role'>('workflow');
  const [tasks, setTasks] = useState<Awaited<ReturnType<typeof window.fmc.orgGetMemberTasks>>>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string>('');
  const [nickname, setNickname] = useState('');
  const [cliId, setCliId] = useState('codex');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState<ReasoningEffort>('default');
  const [persona, setPersona] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [isLead, setIsLead] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedTip, setSavedTip] = useState('');

  useEffect(() => {
    if (!memberId || !member) return;
    setNickname(member.nickname);
    setCliId(member.cliId || 'codex');
    setModel(member.model || '');
    setEffort(member.reasoningEffort || 'default');
    setPersona(member.persona || '');
    setDepartmentId(member.departmentId || '');
    setIsLead(Boolean(member.isDepartmentLead));
    setSavedTip('');

    void window.fmc.orgGetMemberTasks(memberId).then((list) => {
      setTasks(list);
      setSelectedTaskId(list[0]?.taskId || '');
    });
  }, [memberId, member?.id]);

  if (!memberId || !member) return null;

  const activeTask = tasks.find((t) => t.taskId === selectedTaskId) || tasks[0];
  const cliSpec = clis.find((c) => c.id === cliId);
  const modelOptions = Array.from(
    new Set([model, ...modelsFor(cliSpec)].filter(Boolean))
  );
  const departments = state.orgDepartments || [];

  const handleSaveRole = async () => {
    setSaving(true);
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
      setSavedTip('✅ 角色模型与职责已更新');
      setTimeout(() => setSavedTip(''), 2500);
    } finally {
      setSaving(false);
    }
  };

  const handleOpenDm = async () => {
    const res = await window.fmc.orgOpenMemberDm(member.id);
    onStateChange(res.state);
    onClose();
    onOpenGroup(res.group);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]">
      <div className="flex h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-[#e4e4e7] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#eaecef] bg-[#fafafa] px-5 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <OrgMemberAvatar member={member} muse={state.muse} clis={clis} size="md" />
            <div className="min-w-0">
              <div className="truncate text-[14px] font-bold text-[#111827]">{formatOrgMemberDisplay(member)}</div>
              <div className="text-[11.5px] text-[#71717a]">
                {(() => {
                  const vis = getMemberVisualState(member);
                  const icon = vis.isBusy ? '🔴' : vis.isUnavailable ? '⚫' : vis.isDegraded ? '🟠' : '🟢';
                  return `当前状态：${icon} ${vis.longLabel}${vis.isUnavailable && vis.reason ? `（${vis.reason}）` : ''} · 共 ${tasks.length} 次任务执行流`;
                })()}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {member.kind === 'cli' && (
              <button
                type="button"
                onClick={() => void handleOpenDm()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#e4e4e7] bg-white px-3 py-1.5 text-[12px] font-medium text-[#18181b] hover:bg-[#f4f4f5]"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                单独找 TA 聊
              </button>
            )}
            <button type="button" onClick={onClose} className="rounded-xl p-2 text-[#71717a] hover:bg-[#ececef]">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Sub-Tabs */}
        <div className="flex items-center gap-6 border-b border-[#eaecef] bg-white px-5 pt-2.5 text-[12.5px] font-semibold">
          <button
            type="button"
            onClick={() => setTab('workflow')}
            className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 transition-colors ${
              tab === 'workflow' ? 'border-[#18181b] text-[#111827]' : 'border-transparent text-[#71717a] hover:text-[#18181b]'
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            任务具体工作流 ({tasks.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('role')}
            className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 transition-colors ${
              tab === 'role' ? 'border-[#18181b] text-[#111827]' : 'border-transparent text-[#71717a] hover:text-[#18181b]'
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            角色模型与职责设置
          </button>
        </div>

        {tab === 'workflow' ? (
          <div className="flex min-h-0 flex-1">
            <div className="w-64 shrink-0 overflow-y-auto border-r border-[#eaecef] bg-[#fafafa] p-2.5 space-y-1.5">
              {tasks.length === 0 ? (
                <div className="p-4 text-center text-[12px] text-[#8a8f98]">该成员暂未执行过任务</div>
              ) : (
                tasks.map((t) => (
                  <button
                    key={t.taskId}
                    type="button"
                    onClick={() => setSelectedTaskId(t.taskId)}
                    className={`w-full rounded-xl border p-2.5 text-left transition-colors ${
                      activeTask?.taskId === t.taskId
                        ? 'border-[#18181b] bg-[#18181b] text-white'
                        : 'border-[#e4e4e7] bg-white text-[#18181b] hover:bg-[#f4f4f5]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[11px] font-semibold">
                      <span className="truncate">{t.agentId} · {t.model || 'default'}</span>
                      <span className={t.status === 'running' ? 'text-red-400' : 'text-emerald-400'}>
                        {t.status === 'running' ? '运行中' : t.status === 'done' ? '完成' : t.status}
                      </span>
                    </div>
                    <div className={`mt-1 truncate text-[11px] ${activeTask?.taskId === t.taskId ? 'text-zinc-300' : 'text-[#71717a]'}`}>
                      {(t.prompt || '').slice(0, 60)}
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {!activeTask ? (
                <div className="flex h-full items-center justify-center text-[12.5px] text-[#8a8f98]">
                  选择左侧任务即可审查完整指令、改动文件、Git Diff 与终端输出流
                </div>
              ) : (
                <>
                  <div className="rounded-2xl border border-[#eaecef] bg-[#fafafa] p-3.5 text-[12px] space-y-1.5">
                    <div className="font-semibold text-[#111827]">接收指令 & 工作目录</div>
                    <div className="font-mono text-[11px] text-[#71717a]">{activeTask.cwd}</div>
                    <div className="whitespace-pre-wrap text-[#3f3f46]">{(activeTask.prompt || '').slice(0, 1400)}</div>
                  </div>

                  {activeTask.changedFiles && activeTask.changedFiles.length > 0 && (
                    <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-3.5 text-[12px]">
                      <div className="mb-1.5 font-semibold text-emerald-900">
                        本次产出 / 修改文件 ({activeTask.changedFiles.length})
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
                    <pre className="rounded-2xl border border-[#e4e4e7] bg-[#fafafa] p-3 font-mono text-[11px] text-[#3f3f46] overflow-x-auto">
                      {activeTask.diffStat}
                    </pre>
                  )}

                  <div className="rounded-2xl bg-[#18181b] p-4 font-mono text-[11.5px] text-zinc-100">
                    <div className="mb-2 flex items-center gap-2 border-b border-white/10 pb-2 text-zinc-400">
                      <Terminal className="h-3.5 w-3.5" />
                      <span>CLI 实时 / 完整输出</span>
                    </div>
                    <pre className="max-h-[320px] overflow-y-auto whitespace-pre-wrap break-words">
                      {activeTask.output || '（等待终端输出...）'}
                    </pre>
                  </div>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-6 max-w-2xl space-y-4 text-[12.5px]">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
                    list="v09-org-member-models"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="选择或输入模型名"
                    className="w-full rounded-xl border border-[#e4e4e7] px-3 py-2 font-mono text-[12px]"
                  />
                  <datalist id="v09-org-member-models">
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
                      id="org-is-lead"
                      type="checkbox"
                      checked={isLead}
                      onChange={(e) => setIsLead(e.target.checked)}
                    />
                    <label htmlFor="org-is-lead" className="text-[12px] font-medium text-[#18181b]">
                      设为部门主管（收到派单后自动在部门群派活汇总）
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
                disabled={saving}
                onClick={() => void handleSaveRole()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181b] px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-[#27272a]"
              >
                <Save className="h-3.5 w-3.5" />
                {saving ? '保存中...' : '保存角色设置'}
              </button>
              {savedTip && <span className="text-[12px] text-emerald-700">{savedTip}</span>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
