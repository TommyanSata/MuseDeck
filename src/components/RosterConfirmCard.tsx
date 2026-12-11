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
  const [repoPath, setRepoPath] = useState(proposal.repoPath || state.projects[0]?.repoPath || '');
  const [rows, setRows] = useState<OrgProposedMember[]>(proposal.members);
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
        model: first?.config.defaultModel || first?.models[0] || '',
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
    if (rows.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const res = await window.fmc.orgConfirmRoster({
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
    <div className="rounded-2xl border border-[#e4e4e7] bg-[#fafafa] p-3.5 space-y-3 text-[#18181b] shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-[#18181b] text-white">
            <Users className="h-3.5 w-3.5" />
          </span>
          <div>
            <div className="text-[12.5px] font-semibold">步骤 1 & 2 · 建群决策与团队成员确认</div>
            <div className="text-[11px] text-[#71717a]">
              当前策略：{modeLabel}
              {proposal.habitHint ? ` · ${proposal.habitHint}` : ''}
            </div>
          </div>
        </div>
        {isConfirmed ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">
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
              className="rounded-lg p-1 text-[#71717a] hover:bg-[#e4e4e7] hover:text-[#18181b]"
              title="关闭此建议卡"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )
        )}
      </div>

      {/* Step 1: Create new vs Reuse existing project group */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="flex items-center gap-1.5">
          <select
            disabled={isConfirmed}
            value={groupAction}
            onChange={(e) => setGroupAction(e.target.value as 'create_new' | 'use_existing')}
            className="rounded-lg border border-[#e4e4e7] bg-white px-2 py-1.5 text-[11.5px] font-medium"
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
              className="min-w-0 flex-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1.5 text-[12px] font-medium"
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
                  if (hit.repoPath) setRepoPath(hit.repoPath);
                }
              }}
              className="min-w-0 flex-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1.5 text-[12px]"
            >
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
            value={repoPath}
            onChange={(e) => setRepoPath(e.target.value)}
            placeholder="项目工作目录"
            className="min-w-0 flex-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1.5 font-mono text-[11px]"
          />
          {!isConfirmed && (
            <button
              type="button"
              onClick={async () => {
                const picked = await window.fmc.pickDirectory();
                if (picked) setRepoPath(picked);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2 py-1.5 text-[11px] hover:bg-[#f4f4f5]"
            >
              <FolderOpen className="h-3.5 w-3.5" /> 目录
            </button>
          )}
        </div>
      </div>

      {/* Step 2: Member Roster Rows */}
      <div className="space-y-1.5">
        {rows.map((row, idx) => {
          const cliSpec = clis.find((c) => c.id === row.cliId);
          const modelOpts = Array.from(
            new Set([row.model, ...(cliSpec?.config.allowedModels || []), ...(cliSpec?.models || [])].filter(Boolean))
          );
          return (
            <div key={row.tempId || idx} className="rounded-xl border border-[#e4e4e7] bg-white p-2.5 space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {row.isDepartmentLead && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                    <Crown className="h-3 w-3" /> 部门主管
                  </span>
                )}
                <input
                  disabled={isConfirmed}
                  value={row.nickname}
                  onChange={(e) => updateRow(idx, { nickname: e.target.value })}
                  placeholder="职责昵称"
                  className="w-28 rounded-md border border-[#e4e4e7] px-2 py-1 text-[12px] font-semibold"
                />
                <select
                  disabled={isConfirmed}
                  value={row.cliId}
                  onChange={(e) => {
                    const nextCli = clis.find((c) => c.id === e.target.value);
                    updateRow(idx, {
                      cliId: e.target.value,
                      model: nextCli?.config.defaultModel || nextCli?.models[0] || ''
                    });
                  }}
                  className="rounded-md border border-[#e4e4e7] bg-white px-2 py-1 text-[11.5px]"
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
                  className="min-w-[130px] flex-1 rounded-md border border-[#e4e4e7] bg-white px-2 py-1 font-mono text-[11.5px]"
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
                  className="rounded-md border border-[#e4e4e7] bg-white px-2 py-1 text-[11px]"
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
                    className="rounded p-1 text-[#a1a1aa] hover:bg-red-50 hover:text-red-600"
                    title="移除成员"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {row.reason && <div className="text-[11px] text-[#71717a]">分工说明：{row.reason}</div>}
            </div>
          );
        })}
      </div>

      {!isConfirmed && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={handleAddMember}
              className="inline-flex items-center gap-1 rounded-lg border border-[#d4d4d8] bg-white px-2.5 py-1.5 text-[11.5px] font-medium hover:bg-[#f4f4f5]"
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
                className="rounded-lg border border-[#d4d4d8] bg-white px-2 py-1.5 text-[11.5px]"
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
            disabled={submitting || rows.length === 0}
            onClick={() => void handleConfirm()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181b] px-4 py-1.5 text-[12px] font-semibold text-white shadow-2xs hover:bg-[#27272a] disabled:opacity-50"
          >
            <Building2 className="h-3.5 w-3.5" />
            {submitting ? '正在建群并派发...' : `确认阵容并 @分派 (${rows.length}人)`}
          </button>
        </div>
      )}
    </div>
  );
};
