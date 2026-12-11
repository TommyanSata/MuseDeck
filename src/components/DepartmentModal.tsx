import React, { useState } from 'react';
import { Building2, Crown, ExternalLink, MessageSquare, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { DetectedCli, FmcState, OrgChatGroup, OrgDepartmentLeadMode } from '../types';
import { formatOrgMemberDisplay } from './OrgAvatar';

interface DepartmentModalProps {
  open: boolean;
  state: FmcState;
  clis: DetectedCli[];
  onClose: () => void;
  onStateChange: (next: FmcState) => void;
  onOpenGroup: (group: OrgChatGroup) => void;
}

export const DepartmentModal: React.FC<DepartmentModalProps> = ({
  open,
  state,
  clis,
  onClose,
  onStateChange,
  onOpenGroup
}) => {
  const firstCli = clis.find((c) => c.installed && c.config.enabled) || clis[0];
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [leadMode, setLeadMode] = useState<OrgDepartmentLeadMode>('cli_lead');
  const [leadCliId, setLeadCliId] = useState<string>(firstCli?.id || 'codex');
  const [leadModel, setLeadModel] = useState(firstCli?.config.defaultModel || firstCli?.models[0] || '');
  const [employees, setEmployees] = useState<
    Array<{ nickname: string; cliId: string; model: string; persona: string }>
  >([
    {
      nickname: '开发专员 A',
      cliId: firstCli?.id || 'codex',
      model: firstCli?.config.defaultModel || firstCli?.models[0] || '',
      persona: '核心编码与单测'
    },
    {
      nickname: '审阅专员 B',
      cliId: clis[1]?.id || firstCli?.id || 'claude',
      model: clis[1]?.config.defaultModel || clis[1]?.models[0] || '',
      persona: '代码审查与文档整理'
    }
  ]);
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const departments = state.orgDepartments || [];

  const handleCreate = async () => {
    if (!name.trim() || submitting) return;
    setSubmitting(true);
    try {
      const res = await window.fmc.orgCreateDepartment({
        name: name.trim(),
        description: description.trim(),
        leadMode,
        leadCliId: leadMode === 'cli_lead' ? leadCliId : undefined,
        leadModel: leadMode === 'cli_lead' ? leadModel : undefined,
        leadNickname: `${name.trim()}主管`,
        employees: employees.filter((e) => e.nickname.trim())
      });
      onStateChange(res.state);
      setName('');
      setDescription('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-[#e4e4e7] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#eaecef] bg-[#fafafa] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#18181b] text-white">
              <Building2 className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-[14px] font-bold text-[#111827]">企业部门与主管管理</h3>
              <p className="text-[11.5px] text-[#71717a]">
                Muse 拉部门主管进项目群发任务 → 主管自动在部门群派活给下属员工 → 收齐汇总回传给 Muse总管
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-xl p-2 text-[#71717a] hover:bg-[#ececef]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {departments.length > 0 && (
            <div className="space-y-2">
              <div className="text-[12px] font-semibold text-[#52525b]">现有部门 ({departments.length})</div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {departments.map((d) => {
                  const grp = (state.orgGroups || []).find((g) => g.id === d.groupId);
                  const deptMembers = d.memberIds
                    .map((id) => (state.orgMembers || []).find((m) => m.id === id))
                    .filter((m): m is NonNullable<typeof m> => Boolean(m));
                  return (
                    <div
                      key={d.id}
                      className="flex flex-col justify-between gap-2.5 rounded-2xl border border-[#e4e4e7] bg-[#fafafa] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[13px] font-bold text-[#111827]">{d.name}</span>
                            <span className="rounded bg-[#e4e4e7] px-1.5 py-0.5 text-[10px] font-medium text-[#3f3f46]">
                              {d.leadMode === 'cli_lead' ? 'CLI主管并行' : 'Muse直管'}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#71717a]">{deptMembers.length} 名成员</div>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            const next = await window.fmc.orgDeleteDepartment(d.id);
                            onStateChange(next);
                          }}
                          className="rounded-lg p-1.5 text-[#a1a1aa] hover:bg-red-50 hover:text-red-600"
                          title="删除部门"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {deptMembers.length > 0 && (
                        <div className="space-y-1 rounded-xl border border-[#eaecef] bg-white p-1.5">
                          {deptMembers.map((m) => (
                            <div
                              key={m.id}
                              className="flex items-center justify-between gap-1.5 rounded-lg px-2 py-1 hover:bg-[#fafafa]"
                            >
                              <div className="flex min-w-0 items-center gap-1">
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    m.status === 'busy' ? 'bg-red-500' : 'bg-emerald-500'
                                  }`}
                                />
                                <span className="truncate text-[11.5px] font-medium text-[#18181b]">
                                  {formatOrgMemberDisplay(m)}
                                </span>
                                {m.isDepartmentLead && (
                                  <span className="shrink-0 rounded bg-amber-50 px-1 text-[9.5px] font-semibold text-amber-700">
                                    主管
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await window.fmc.orgOpenMemberDm(m.id);
                                  onStateChange(res.state);
                                  onClose();
                                  onOpenGroup(res.group);
                                }}
                                className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-[#e4e4e7] bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-[#3f3f46] hover:bg-[#18181b] hover:text-white"
                                title="单独私聊该员工"
                              >
                                <MessageSquare className="h-2.5 w-2.5" />
                                私聊
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {grp && (
                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenGroup(grp);
                            }}
                            className="text-[11.5px] font-medium text-indigo-600 hover:underline"
                          >
                            进入部门群 →
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void window.fmc.openPopoutWindow({
                                kind: 'group',
                                groupId: grp.id,
                                title: `${grp.name} — MuseDeck`
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] text-[#52525b] hover:bg-[#ececef] hover:text-[#111827]"
                          >
                            <ExternalLink className="h-3 w-3" />
                            独立窗口
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-[#e4e4e7] p-4 space-y-4">
            <div className="text-[13px] font-bold text-[#111827]">新建部门</div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="部门名称（如：研发部 / 调研部 / 设计部）"
                className="rounded-xl border border-[#e4e4e7] px-3 py-2 text-[12.5px]"
              />
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="部门职责简介（便于 Muse 智能匹配）"
                className="rounded-xl border border-[#e4e4e7] px-3 py-2 text-[12.5px]"
              />
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setLeadMode('cli_lead')}
                className={`rounded-xl border p-3 text-left transition-colors ${
                  leadMode === 'cli_lead'
                    ? 'border-[#18181b] bg-[#18181b] text-white'
                    : 'border-[#e4e4e7] bg-white text-[#18181b] hover:bg-[#fafafa]'
                }`}
              >
                <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                  <Crown className="h-3.5 w-3.5 text-amber-400" />
                  强模型 CLI 担任部门主管（推荐）
                </div>
                <div className={`mt-1 text-[11px] ${leadMode === 'cli_lead' ? 'text-zinc-300' : 'text-[#71717a]'}`}>
                  多部门并行派活与汇总，不阻塞单一 Muse 秘书通道
                </div>
              </button>
              <button
                type="button"
                onClick={() => setLeadMode('muse_direct')}
                className={`rounded-xl border p-3 text-left transition-colors ${
                  leadMode === 'muse_direct'
                    ? 'border-[#18181b] bg-[#18181b] text-white'
                    : 'border-[#e4e4e7] bg-white text-[#18181b] hover:bg-[#fafafa]'
                }`}
              >
                <div className="flex items-center gap-1.5 text-[12px] font-semibold">
                  <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                  由 Muse 秘书直接代管
                </div>
                <div className={`mt-1 text-[11px] ${leadMode === 'muse_direct' ? 'text-zinc-300' : 'text-[#71717a]'}`}>
                  Muse 亲自协调部门群员工，适合强交互决策型部门
                </div>
              </button>
            </div>

            {leadMode === 'cli_lead' && (
              <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-amber-200 bg-amber-50/60 p-3 sm:grid-cols-2">
                <select
                  value={leadCliId}
                  onChange={(e) => {
                    const c = clis.find((x) => x.id === e.target.value);
                    setLeadCliId(e.target.value);
                    setLeadModel(c?.config.defaultModel || c?.models[0] || '');
                  }}
                  className="rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 text-[12px]"
                >
                  {clis.map((c) => (
                    <option key={c.id} value={c.id}>
                      主管引擎：{c.name}
                    </option>
                  ))}
                </select>
                <input
                  value={leadModel}
                  onChange={(e) => setLeadModel(e.target.value)}
                  placeholder="主管绑定模型"
                  className="rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 font-mono text-[12px]"
                />
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between text-[11.5px] font-semibold text-[#52525b]">
                <span>部门下属员工</span>
                <button
                  type="button"
                  onClick={() =>
                    setEmployees((p) => [
                      ...p,
                      {
                        nickname: `专员 ${p.length + 1}`,
                        cliId: firstCli?.id || 'codex',
                        model: firstCli?.config.defaultModel || '',
                        persona: ''
                      }
                    ])
                  }
                  className="inline-flex items-center gap-1 text-[#18181b] hover:underline"
                >
                  <Plus className="h-3 w-3" /> 添加员工
                </button>
              </div>
              {employees.map((emp, i) => (
                <div key={i} className="grid grid-cols-12 items-center gap-2">
                  <input
                    value={emp.nickname}
                    onChange={(e) =>
                      setEmployees((p) => p.map((x, idx) => (idx === i ? { ...x, nickname: e.target.value } : x)))
                    }
                    placeholder="岗位昵称"
                    className="col-span-3 rounded-lg border border-[#e4e4e7] px-2.5 py-1.5 text-[12px]"
                  />
                  <select
                    value={emp.cliId}
                    onChange={(e) => {
                      const c = clis.find((x) => x.id === e.target.value);
                      setEmployees((p) =>
                        p.map((x, idx) =>
                          idx === i ? { ...x, cliId: e.target.value, model: c?.config.defaultModel || '' } : x
                        )
                      );
                    }}
                    className="col-span-3 rounded-lg border border-[#e4e4e7] bg-white px-2 py-1.5 text-[12px]"
                  >
                    {clis.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <input
                    value={emp.model}
                    onChange={(e) =>
                      setEmployees((p) => p.map((x, idx) => (idx === i ? { ...x, model: e.target.value } : x)))
                    }
                    placeholder="模型"
                    className="col-span-3 rounded-lg border border-[#e4e4e7] px-2.5 py-1.5 font-mono text-[11.5px]"
                  />
                  <input
                    value={emp.persona}
                    onChange={(e) =>
                      setEmployees((p) => p.map((x, idx) => (idx === i ? { ...x, persona: e.target.value } : x)))
                    }
                    placeholder="职责"
                    className="col-span-2 rounded-lg border border-[#e4e4e7] px-2 py-1.5 text-[11.5px]"
                  />
                  <button
                    type="button"
                    onClick={() => setEmployees((p) => p.filter((_, idx) => idx !== i))}
                    className="col-span-1 flex justify-center text-[#a1a1aa] hover:text-red-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={submitting || !name.trim()}
                onClick={() => void handleCreate()}
                className="rounded-xl bg-[#18181b] px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-[#27272a] disabled:opacity-50"
              >
                {submitting ? '创建中...' : '创建部门与部门群'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
