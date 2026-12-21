import {LaunchOptions, ModelCheck, useLaunch} from './ProjectLaunch';
import { modelsFor } from '../staffing';
import React, { useState } from 'react';
import { Building2, Check, Crown, FolderOpen, Plus, Trash2, Users, X } from 'lucide-react';
import {
  DetectedCli,
  FmcState,
  OrgChatGroup,
  OrgProposedMember,
  OrgRosterProposal,
  ReasoningEffort
} from '../types';

interface RosterConfirmCardProps {
  state: FmcState;
  clis: DetectedCli[];
  proposal: OrgRosterProposal;
  sourceGroupId?: string;
  messageId?: string;
  onConfirmed: (group: OrgChatGroup, nextState: FmcState) => void;
  onCancelled?: (nextState: FmcState) => void;
}

export const RosterConfirmCard: React.FC<RosterConfirmCardProps> = ({
  state,
  clis,
  proposal,
  sourceGroupId,
  messageId,
  onConfirmed,
  onCancelled
}) => {
  const [groupAction, setGroupAction] = useState<'create_new' | 'use_existing'>(proposal.groupAction);
  const [targetGroupName, setTargetGroupName] = useState(proposal.targetGroupName);
  const [targetGroupId, setTargetGroupId] = useState(proposal.targetGroupId || '');
  const [repoPath, setRepoPath] = useState(proposal.groupAction==='create_new'?proposal.repoPath||'':'');
  const [rows, setRows] = useState<OrgProposedMember[]>(proposal.members);
  const launch=useLaunch(proposal,groupAction==='create_new');
  const [problem,setProblem]=useState('');
  const [submitting, setSubmitting] = useState(false);

  const isConfirmed = proposal.status === 'confirmed';
  const departments = state.orgDepartments || [];
  const allMembers = state.orgMembers || [];
  const projectGroups = (state.orgGroups || []).filter((g) => g.kind === 'project');

  const updateRow = (idx: number, patch: Partial<OrgProposedMember>) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const handleAddMember = () => {
    const first = clis.find((c) => c.installed && c.config.enabled) || clis[0];
    setRows((prev) => [
      ...prev,
      {
        tempId: `custom-${Date.now()}`,
        nickname: `协同专员 ${prev.length + 1}`,
        cliId: first?.id || 'codex',
        model: first?.config.allowedModels?.[0] || first?.config.defaultModel || first?.models[0] || '',
        reasoningEffort: 'medium',
        persona: '配合项目群成员完成指定任务并回传结果',
        taskBrief: proposal.taskPrompt,
        reason: '老板手动新增成员'
      }
    ]);
  };

  const handlePullDepartment = (deptId: string) => {
    const dept = departments.find((d) => d.id === deptId);
    if (!dept || rows.some((r) => r.departmentId === dept.id)) return;
    const lead = dept.leadMemberId ? allMembers.find((m) => m.id === dept.leadMemberId) : undefined;
    const fallback = clis.find((c) => c.installed && c.config.enabled) || clis[0];
    setRows((prev) => [
      ...prev,
      {
        tempId: `dept-${dept.id}`,
        existingMemberId: lead?.id,
        nickname: lead?.nickname || `${dept.name}主管`,
        cliId: lead?.cliId || fallback?.id || 'codex',
        model: lead?.model || fallback?.config.defaultModel || fallback?.models[0] || '',
        reasoningEffort: lead?.reasoningEffort || 'high',
        persona: lead?.persona || `统筹「${dept.name}」部门群员工并行派活与汇总`,
        departmentId: dept.id,
        isDepartmentLead: true,
        taskBrief: proposal.taskPrompt,
        reason: `拉入部门「${dept.name}」（${dept.leadMode === 'cli_lead' ? '主管带队并行' : 'Muse直管'}）`
      }
    ]);
  };

  const handleConfirm = async () => {
    if ((!rows.length && !launch.createOnly) || submitting) return;
    setProblem('');
    setSubmitting(true);
    try {
      const res = await window.fmc.orgConfirmRoster({
        ...launch.payload(rows),
        proposalId: proposal.proposalId,
        sourceGroupId,
        messageId,
        groupAction,
        targetGroupName: targetGroupName.trim() || proposal.targetGroupName,
        targetGroupId: groupAction === 'use_existing' ? targetGroupId || sourceGroupId : undefined,
        repoPath: repoPath.trim() || undefined,
        members: rows
      });
      onConfirmed(res.group, res.state);
    } catch (e) {
      setProblem(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const modeLabel =
    proposal.decisionMode === 'habit'
      ? '用户习惯决策'
      : proposal.decisionMode === 'custom'
        ? '用户自主决策'
        : '智能决策';

  return (
    <div className="rounded-2xl border border-[#dfe3ec] bg-white p-4 space-y-3 text-[#0f172a] shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-gradient-to-br from-[#0f172a] to-[#334155] text-amber-200 shadow-2xs">
            <Users className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="text-[12.5px] font-semibold text-[#0f172a]">步骤 1 & 2 · 建群决策与团队成员确认</div>
            <div className="text-[11px] text-[#64748b]">
              当前策略：{modeLabel}
              {proposal.habitHint ? ` · ${proposal.habitHint}` : ''}
            </div>
          </div>
        </div>
        {isConfirmed ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80">
            <Check className="h-3 w-3" /> 已确认并 @分派
          </span>
        ) : (
          onCancelled && (
            <button
              type="button"
              onClick={async () => {
                const st = await window.fmc.orgCancelPendingProposal();
                onCancelled(st);
              }}
              className="rounded-lg p-1 text-[#94a3b8] transition-colors hover:bg-[#f1f5f9] hover:text-[#0f172a]"
              title="关闭此建议卡"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )
        )}
      </div>

      {/* Step 1: Create new vs Reuse existing project group */}
      <div className="grid grid-cols-1 gap-2 rounded-xl border border-[#eef0f4] bg-[#f8f9fb] p-2.5 sm:grid-cols-2">
        <div className="flex items-center gap-1.5">
          <select
            disabled={isConfirmed}
            value={groupAction}
            onChange={(e) => setGroupAction(e.target.value as 'create_new' | 'use_existing')}
            className="rounded-lg border border-[#e2e5ec] bg-white px-2 py-1.5 text-[11.5px] font-medium text-[#0f172a] outline-none focus:border-[#0f172a]"
          >
            <option value="create_new">新建项目群</option>
            {projectGroups.length > 0 && <option value="use_existing">放入已有项目群</option>}
          </select>
          {groupAction === 'create_new' ? (
            <input
              disabled={isConfirmed}
              value={targetGroupName}
              onChange={(e) => setTargetGroupName(e.target.value)}
              placeholder="输入项目群名称"
              className="min-w-0 flex-1 rounded-lg border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#0f172a] outline-none focus:border-[#0f172a]"
            />
          ) : (
            <select
              disabled={isConfirmed}
              value={targetGroupId}
              onChange={(e) => {
                const gid = e.target.value;
                setTargetGroupId(gid);
                const hit = projectGroups.find((g) => g.id === gid);
                if (hit) {
                  setTargetGroupName(hit.name);
                  setRepoPath("");
                }
              }}
              className="min-w-0 flex-1 rounded-lg border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[12px] text-[#0f172a] outline-none focus:border-[#0f172a]"
            >
              <option value="">选择已有项目群</option>
              {projectGroups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <input
            disabled={isConfirmed}
            readOnly={groupAction!=='create_new'}
            value={groupAction==='create_new'?repoPath:projectGroups.find(g=>g.id===targetGroupId)?.repoPath||''}
            onChange={(e) => setRepoPath(e.target.value)}
            placeholder={'自动创建 · '+(proposal.projectRoot||'默认目录')+' / '+targetGroupName}
            className="min-w-0 flex-1 rounded-lg border border-[#e2e5ec] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#334155] outline-none focus:border-[#0f172a]"
          />
          {!isConfirmed && groupAction==="create_new" && (
            <button
              type="button"
              onClick={async () => {
                const picked = await window.fmc.pickDirectory();
                if (picked) setRepoPath(picked);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#475569] shadow-2xs transition-colors hover:border-[#cbd5e1] hover:bg-[#f8fafc] hover:text-[#0f172a]"
            >
              <FolderOpen className="h-3.5 w-3.5" /> 目录
            </button>
          )}
        </div>
      </div>

      {!isConfirmed && <LaunchOptions p={proposal} rows={rows} change={setRows} people={allMembers} options={launch}/>}
      {problem&&<div role="alert" className="text-xs text-red-600">{problem}</div>}
      {/* Step 2: Member Roster Rows */}
      <div className="space-y-1.5">
        {rows.map((row, idx) => {
          const cliSpec = clis.find((c) => c.id === row.cliId);
          const modelOpts = Array.from(
            new Set([row.model, ...modelsFor(cliSpec)].filter(Boolean))
          );
          return (
            <div key={row.tempId || idx} className="rounded-xl border border-[#e5e7ee] bg-[#fafbfc] p-2.5 space-y-1.5 transition-colors hover:border-[#d5dae6]">
              <div className="flex flex-wrap items-center gap-1.5">
                {row.isDepartmentLead && (
                  <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                    <Crown className="h-3 w-3" /> 部门主管
                  </span>
                )}
                <input
                  disabled={isConfirmed}
                  value={row.nickname}
                  onChange={(e) => updateRow(idx, { nickname: e.target.value })}
                  placeholder="职责昵称"
                  className="w-28 rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[12px] font-semibold text-[#0f172a] outline-none focus:border-[#0f172a]"
                />
                <select
                  disabled={isConfirmed}
                  value={row.cliId}
                  onChange={(e) => {
                    const nextCli = clis.find((c) => c.id === e.target.value);
                    updateRow(idx, {
                      cliId: e.target.value,
                      model: nextCli?.config.allowedModels?.[0] || nextCli?.config.defaultModel || nextCli?.models[0] || ''
                    });
                  }}
                  className="rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[11.5px] text-[#334155] outline-none focus:border-[#0f172a]"
                >
                  {clis.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.installed ? '' : '(未安装)'}
                    </option>
                  ))}
                </select>
                <select
                  disabled={isConfirmed}
                  value={row.model}
                  onChange={(e) => updateRow(idx, { model: e.target.value })}
                  className="min-w-[130px] flex-1 rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 font-mono text-[11.5px] text-[#0f172a] outline-none focus:border-[#0f172a]"
                >
                  {modelOpts.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <select
                  disabled={isConfirmed}
                  value={row.reasoningEffort}
                  onChange={(e) => updateRow(idx, { reasoningEffort: e.target.value as ReasoningEffort })}
                  className="rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[11px] text-[#475569] outline-none focus:border-[#0f172a]"
                >
                  <option value="default">默认思考</option>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="xhigh">Max</option>
                </select>
                {!isConfirmed && (
                  <button
                    type="button"
                    onClick={() => setRows((p) => p.filter((_, i) => i !== idx))}
                    className="rounded-lg p-1 text-[#94a3b8] transition-colors hover:bg-red-50 hover:text-red-600"
                    title="移除成员"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {!isConfirmed && <ModelCheck cliId={row.cliId} model={row.model} reasoningEffort={row.reasoningEffort} />}
              {row.reason && <div className="text-[11px] text-[#64748b]">分工说明：{row.reason}</div>}
            </div>
          );
        })}
      </div>

      {!isConfirmed && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eef0f4] pt-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleAddMember}
              className="inline-flex items-center gap-1 rounded-xl border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-[#334155] shadow-2xs transition-colors hover:border-[#cbd5e1] hover:bg-[#f8fafc] hover:text-[#0f172a]"
            >
              <Plus className="h-3.5 w-3.5" /> 添加成员
            </button>
            {departments.length > 0 && (
              <select
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) {
                    handlePullDepartment(e.target.value);
                    e.target.value = '';
                  }
                }}
                className="rounded-xl border border-violet-200 bg-violet-50/70 px-2.5 py-1.5 text-[11.5px] font-medium text-violet-900 outline-none focus:border-violet-400"
              >
                <option value="">+ 拉入部门主管...</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.leadMode === 'cli_lead' ? 'CLI主管并行' : 'Muse直管'})
                  </option>
                ))}
              </select>
            )}
          </div>

          <button
            type="button"
            disabled={submitting || (!launch.createOnly && !rows.length)}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f172a] px-4 py-1.5 text-[12px] font-semibold text-white shadow-2xs transition-colors hover:bg-[#1e293b] disabled:opacity-50"
          >
            <Building2 className="h-3.5 w-3.5" />
            {submitting ? '正在建群并派发...' : launch.createOnly ? '确认建群，不派单' : `确认阵容并 @分派 (${rows.length}人)`}
          </button>
        </div>
      )}
    </div>
  );
};
