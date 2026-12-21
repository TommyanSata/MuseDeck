import {LaunchOptions, ModelCheck, useLaunch} from '../components/ProjectLaunch';
import React, { useState } from 'react';
import { Building2, Check, Crown, Loader2, Plus, Trash2, Users, X } from 'lucide-react';
import {
  OrgChatGroup,
  OrgDepartment,
  OrgMember,
  OrgProposedMember,
  OrgRosterProposal,
  ReasoningEffort
} from '../types';
import { MobileApiFetchFn, MobileCliOption, MobileOrgPatch } from './types';

interface MobileRosterCardProps {
  proposal: OrgRosterProposal;
  orgGroups: OrgChatGroup[];
  orgMembers: OrgMember[];
  orgDepartments: OrgDepartment[];
  availableClis: MobileCliOption[];
  sourceGroupId?: string;
  messageId?: string;
  apiFetch: MobileApiFetchFn;
  onOrgPatch: (patch: MobileOrgPatch) => void;
  onConfirmed: (group: OrgChatGroup) => void;
  showToast: (msg: string) => void;
}

export const MobileRosterCard: React.FC<MobileRosterCardProps> = ({
  proposal,
  orgGroups,
  orgMembers,
  orgDepartments,
  availableClis,
  sourceGroupId,
  messageId,
  apiFetch,
  onOrgPatch,
  onConfirmed,
  showToast
}) => {
  const [groupAction, setGroupAction] = useState<'create_new' | 'use_existing'>(proposal.groupAction);
  const [targetGroupName, setTargetGroupName] = useState(proposal.targetGroupName);
  const [targetGroupId, setTargetGroupId] = useState(proposal.targetGroupId || '');
  const [repoPath,setRepoPath]=useState(proposal.groupAction==='create_new'?proposal.repoPath||'':'');
  const [rows, setRows] = useState<OrgProposedMember[]>(proposal.members || []);
  const launch=useLaunch(proposal,groupAction==='create_new');
  const [problem,setProblem]=useState('');
  const [submitting, setSubmitting] = useState(false);

  const isConfirmed = proposal.status === 'confirmed';
  const projectGroups = orgGroups.filter((g) => g.kind === 'project');
  const cliPool =
    availableClis.length > 0
      ? availableClis
      : [{ id: 'codex', name: 'Codex', defaultModel: 'gpt-5', models: ['gpt-5'], enabled: true }];

  const updateRow = (idx: number, patch: Partial<OrgProposedMember>) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const handleAddMember = () => {
    const first = cliPool.find((c) => c.enabled) || cliPool[0];
    setRows((prev) => [
      ...prev,
      {
        tempId: `mob-${Date.now()}`,
        nickname: `协同专员 ${prev.length + 1}`,
        cliId: first.id,
        model: first.models[0] || first.defaultModel || '',
        reasoningEffort: 'medium',
        persona: '配合项目群成员完成指定任务并回传结果',
        taskBrief: proposal.taskPrompt,
        reason: '老板在移动端新增成员'
      }
    ]);
  };

  const handlePullDepartment = (deptId: string) => {
    const dept = orgDepartments.find((d) => d.id === deptId);
    if (!dept || rows.some((r) => r.departmentId === dept.id)) return;
    const lead = dept.leadMemberId ? orgMembers.find((m) => m.id === dept.leadMemberId) : undefined;
    const fallback = cliPool.find((c) => c.enabled) || cliPool[0];
    setRows((prev) => [
      ...prev,
      {
        tempId: `dept-${dept.id}`,
        existingMemberId: lead?.id,
        nickname: lead?.nickname || `${dept.name}主管`,
        cliId: lead?.cliId || fallback.id,
        model: lead?.model || fallback.defaultModel || fallback.models[0] || '',
        reasoningEffort: lead?.reasoningEffort || 'high',
        persona: lead?.persona || `统筹「${dept.name}」部门群员工并行派活与汇总`,
        departmentId: dept.id,
        isDepartmentLead: true,
        taskBrief: proposal.taskPrompt,
        reason: `拉入部门「${dept.name}」（${dept.leadMode === 'cli_lead' ? '主管并行' : 'Muse直管'}）`
      }
    ]);
  };

  const handleConfirm = async () => {
    if ((!rows.length && !launch.createOnly) || submitting) return;
    setProblem('');
    setSubmitting(true);
    try {
      const res = await apiFetch<MobileOrgPatch & { group?: OrgChatGroup }>('/api/mobile/org/confirm-roster', {
        method: 'POST',
        body: JSON.stringify({
          ...launch.payload(rows),
          proposalId: proposal.proposalId,
          sourceGroupId,
          messageId,
          groupAction,
          targetGroupName: targetGroupName.trim() || proposal.targetGroupName,
          targetGroupId: groupAction === 'use_existing' ? targetGroupId || sourceGroupId : undefined,
          repoPath: groupAction==='create_new'?repoPath.trim():undefined,
          members: rows
        })
      });
      if (res.ok) {
        onOrgPatch(res);
        if (res.group) onConfirmed(res.group);
        showToast(launch.createOnly?"已建群":`已确认阵容并 @分派 ${rows.length} 位成员`);
      } else {
        showToast(res.error || '确认分派失败');
      }
    } catch (e) {
      setProblem(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/cancel-proposal', {
      method: 'POST',
      body: JSON.stringify({})
    });
    if (res.ok) onOrgPatch(res);
  };

  const modeLabel =
    proposal.decisionMode === 'habit'
      ? '习惯决策'
      : proposal.decisionMode === 'custom'
        ? '自主决策'
        : '智能决策';

  return (
    <div className="rounded-2xl border border-[#dfe3ec] bg-white p-3.5 text-[#0f172a] shadow-card space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#0f172a] to-[#334155] text-amber-200 shadow-2xs">
            <Users className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="text-[12.5px] font-bold text-[#0f172a]">步骤 1 & 2 · 建群与成员确认</div>
            <div className="text-[11px] text-[#64748b]">
              {modeLabel}
              {proposal.habitHint ? ` · ${proposal.habitHint}` : ''}
            </div>
          </div>
        </div>
        {isConfirmed ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 ring-1 ring-emerald-200/80">
            <Check className="h-3 w-3" /> 已 @分派
          </span>
        ) : !sourceGroupId ? (
          <button
            type="button"
            onClick={() => void handleCancel()}
            className="rounded-lg p-1 text-[#94a3b8] active:bg-[#f1f5f9]"
            aria-label="关闭建议卡"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      {/* Step 1: Group Action */}
      <div className="space-y-2 rounded-xl border border-[#eef0f4] bg-[#f8f9fb] p-2.5">
        <div className="flex gap-1.5">
          <select
            disabled={isConfirmed}
            value={groupAction}
            onChange={(e) => setGroupAction(e.target.value as 'create_new' | 'use_existing')}
            className="rounded-lg border border-[#e2e5ec] bg-white px-2 py-1.5 text-[11.5px] font-medium text-[#0f172a] outline-none"
          >
            <option value="create_new">新建项目群</option>
            {projectGroups.length > 0 && <option value="use_existing">放入已有群</option>}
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
                if (hit) setTargetGroupName(hit.name);
              }}
              className="min-w-0 flex-1 rounded-lg border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[12px] text-[#0f172a] outline-none"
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
      </div>

      {!isConfirmed && groupAction==='create_new' && <input value={repoPath} onChange={e=>setRepoPath(e.target.value)}
        className="w-full min-w-0 rounded-xl border p-2 text-xs" placeholder={'自动创建 · '+(proposal.projectRoot||'默认目录')+' / '+targetGroupName}/>}
      {!isConfirmed && <LaunchOptions mobile={apiFetch} p={proposal} rows={rows} change={setRows} people={orgMembers} options={launch}/>}
      {problem&&<div role="alert" className="text-xs text-red-600">{problem}</div>}
      {/* Step 2: Member Roster */}
      <div className="space-y-2">
        {rows.map((row, idx) => {
          const cliSpec = cliPool.find((c) => c.id === row.cliId);
          const modelOpts = Array.from(new Set([row.model, ...(cliSpec?.models || [])].filter(Boolean)));
          return (
            <div
              key={row.tempId || idx}
              className="rounded-xl border border-[#e5e7ee] bg-[#fafbfc] p-2.5 space-y-1.5"
            >
              <div className="flex items-center gap-1.5">
                {row.isDepartmentLead && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-800">
                    <Crown className="h-2.5 w-2.5" /> 主管
                  </span>
                )}
                <input
                  disabled={isConfirmed}
                  value={row.nickname}
                  onChange={(e) => updateRow(idx, { nickname: e.target.value })}
                  placeholder="岗位昵称"
                  className="min-w-0 flex-1 rounded-lg border border-[#e2e5ec] bg-white px-2 py-1 text-[12px] font-semibold text-[#0f172a] outline-none"
                />
                {!isConfirmed && (
                  <button
                    type="button"
                    onClick={() => setRows((p) => p.filter((_, i) => i !== idx))}
                    className="rounded-lg p-1 text-[#94a3b8] active:bg-red-50 active:text-red-600"
                    aria-label="移除成员"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-12 gap-1.5">
                <select
                  disabled={isConfirmed}
                  value={row.cliId}
                  onChange={(e) => {
                    const nextCli = cliPool.find((c) => c.id === e.target.value);
                    updateRow(idx, {
                      cliId: e.target.value,
                      model: nextCli?.models[0] || nextCli?.defaultModel || ''
                    });
                  }}
                  className="col-span-4 rounded-lg border border-[#e2e5ec] bg-white px-1.5 py-1 text-[11px] text-[#334155]"
                >
                  {cliPool.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  disabled={isConfirmed}
                  value={row.model}
                  onChange={(e) => updateRow(idx, { model: e.target.value })}
                  className="col-span-5 rounded-lg border border-[#e2e5ec] bg-white px-1.5 py-1 font-mono text-[11px] text-[#0f172a]"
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
                  className="col-span-3 rounded-lg border border-[#e2e5ec] bg-white px-1 py-1 text-[10.5px] text-[#475569]"
                >
                  <option value="default">默认</option>
                  <option value="low">Low</option>
                  <option value="medium">Med</option>
                  <option value="high">High</option>
                  <option value="xhigh">Max</option>
                </select>
              </div>
              {!isConfirmed && <ModelCheck cliId={row.cliId} model={row.model} reasoningEffort={row.reasoningEffort} mobile={apiFetch}/>}
              {row.reason && <div className="text-[10.5px] text-[#64748b]">分工：{row.reason}</div>}
            </div>
          );
        })}
      </div>

      {!isConfirmed && (
        <div className="space-y-2 border-t border-[#eef0f4] pt-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleAddMember}
              className="inline-flex items-center gap-1 rounded-xl border border-[#e2e5ec] bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-[#334155] active:bg-[#f1f5f9]"
            >
              <Plus className="h-3.5 w-3.5" /> 添加成员
            </button>
            {orgDepartments.length > 0 && (
              <select
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) {
                    handlePullDepartment(e.target.value);
                    e.target.value = '';
                  }
                }}
                className="rounded-xl border border-violet-200 bg-violet-50/70 px-2 py-1.5 text-[11.5px] font-medium text-violet-900"
              >
                <option value="">+ 拉入部门主管...</option>
                {orgDepartments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          <button
            type="button"
            disabled={submitting || (!launch.createOnly && !rows.length)}
            onClick={() => void handleConfirm()}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#0f172a] py-2.5 text-[12.5px] font-semibold text-white shadow-2xs active:bg-[#1e293b] disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Building2 className="h-3.5 w-3.5" />
            )}
            {submitting ? '正在建群并 @分派...' : launch.createOnly ? '确认建群，不派单' : `确认阵容并 @分派 (${rows.length}人)`}
          </button>
        </div>
      )}
    </div>
  );
};
