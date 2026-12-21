import React, { useEffect, useState, useRef } from 'react';
import { Building2, Sparkles, X, Plus, MessageCircle, Pencil, Trash2 } from 'lucide-react';
import type { DetectedCli, FmcState, OrgChatGroup, OrgMember, BenchmarkCache } from '../types';
import { modelsFor, suggestPosts, parseProposal, type Post } from '../staffing';
import { getMemberVisualState } from './OrgAvatar';

interface Props {
  open: boolean;
  state: FmcState;
  clis: DetectedCli[];
  onClose: () => void;
  onStateChange: (next: FmcState) => void;
  onOpenGroup: (g: OrgChatGroup) => void;
}
const button =
  'rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-indigo-50 disabled:opacity-40';
const primary =
  'rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-40';
const field = 'w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800';
const empty = {
  department: '',
  team: '',
  nickname: '',
  persona: '',
  model: '',
  cliId: '',
  reason: '',
  primary: true,
};

export function DepartmentTree({
  state,
  query,
  chat,
  edit,
}: {
  state: Pick<FmcState, 'orgMembers' | 'orgDepartments'>;
  query: string;
  chat: (m: OrgMember) => void;
  edit: () => void;
}) {
  const members = (state.orgMembers || []).filter((m) => m.kind === 'cli');
  const departments = [...(state.orgDepartments || []), { id: '', name: '独立员工', teams: [] }];
  return (
    <div className="max-h-[32vh] overflow-y-auto text-xs">
      {departments.map((d) => {
        const people = members.filter(
          (m) =>
            (m.departmentId || '') === d.id &&
            [d.name, m.teamName, m.nickname, m.model, m.persona].join(' ').toLowerCase().includes(query)
        );
        if (!people.length && (query || !d.id)) return null;
        const row = (m: OrgMember) => {
          const vis = getMemberVisualState(m);
          const tipParts = [
            m.persona,
            vis.isBusy
              ? '状态：繁忙工作中'
              : vis.isUnavailable
                ? `模型不可用：${vis.reason || '需更换模型'}${vis.suggestedModel ? `（建议换为 ${vis.suggestedCliId}/${vis.suggestedModel}）` : ''}`
                : vis.isDegraded
                  ? `受限：${vis.reason || vis.longLabel}`
                  : '状态：休闲待命',
            '点击私聊'
          ].filter(Boolean);
          return (
            <button
              key={m.id}
              title={tipParts.join(' · ')}
              onClick={() => chat(m)}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-indigo-50"
            >
              <i className={`h-1.5 w-1.5 shrink-0 rounded-full ${vis.dotClass}`} />
              <span className={`flex-1 truncate ${vis.isUnavailable ? 'text-slate-400' : ''}`}>
                {m.nickname}
              </span>
              {vis.isUnavailable ? (
                <span className="shrink-0 rounded bg-slate-200/90 px-1 py-0.2 text-[9.5px] font-semibold text-slate-600">
                  不可用
                </span>
              ) : vis.isDegraded ? (
                <span className="shrink-0 rounded bg-amber-100 px-1 py-0.2 text-[9.5px] font-semibold text-amber-700">
                  {vis.shortLabel}
                </span>
              ) : (
                <small>{m.isDepartmentLead ? '部长' : m.isTeamLead ? '组长' : ''}</small>
              )}
              <MessageCircle size={12} />
            </button>
          );
        };
        return (
          <details key={d.id + Boolean(query)} open={query ? true : undefined} className="mb-1 text-slate-600">
            <summary className="cursor-pointer rounded-lg px-2 py-2 font-medium hover:bg-slate-100">
              {d.name} <span className="text-slate-400">{people.length}</span>
            </summary>
            <div className="ml-3 border-l border-slate-200 pl-1">
              {people.filter((m) => !m.teamName).map(row)}
              {[...new Set([...(d.teams || []), ...people.map((m) => m.teamName).filter(Boolean)])].map((t) => (
                <details key={t} open={query ? true : undefined}>
                  <summary className="cursor-pointer px-2 py-1.5">
                    {t} · {people.filter((m) => m.teamName === t).length}
                  </summary>
                  <div className="pl-2">{people.filter((m) => m.teamName === t).map(row)}</div>
                </details>
              ))}
              {!people.length && (
                <button className="px-3 py-1" onClick={edit}>
                  添加员工
                </button>
              )}
            </div>
          </details>
        );
      })}
    </div>
  );
}

export function DepartmentModal(props: Props) {
  return props.open ? <Directory {...props} /> : null;
}
function Directory({ state, clis, onClose, onStateChange, onOpenGroup }: Props) {
  const departments = state.orgDepartments || [];
  const members = (state.orgMembers || []).filter((m) => m.kind === 'cli');
  const available = clis.filter((c) => c.installed && c.config.enabled);
  const [cache, setCache] = useState<BenchmarkCache>();
  const [live, setLive] = useState<Post[]>();
  const [waiting, setWaiting] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<Post>();
  const [rank, setRank] = useState('staff');
  const [filter, setFilter] = useState('');
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    void window.fmc
      .getBenchmarks()
      .then(setCache)
      .catch(() => {});
    return () => {
      active.current = false;
    };
  }, []);
  const proposals = live || suggestPosts(state, available, cache);
  const deptName = (m: OrgMember) => departments.find((d) => d.id === m.departmentId)?.name || '';
  const exists = (p: Post) =>
    members.find(
      (m) => deptName(m) === p.department && (m.nickname === p.nickname || (!!p.team && p.team === m.teamName))
    );
  const [chosen, setChosen] = useState<string[]>([]);
  const keyOf = (p: Post) => JSON.stringify([p.department, p.team, p.nickname, p.cliId, p.model]);
  const options = modelsFor(available.find((c) => c.id === draft?.cliId));
  const prepare = (p: Post, m?: OrgMember) => {
    setSelected(m?.id || '');
    setDraft({ ...p });
    setNotice('');
    setRank(m?.isDepartmentLead ? 'head' : m?.isTeamLead ? 'lead' : 'staff');
  };
  const edit = (m: OrgMember) =>
    prepare(
      {
        ...empty,
        nickname: m.nickname,
        team: m.teamName || '',
        department: deptName(m),
        persona: m.persona,
        cliId: m.cliId as DetectedCli['id'],
        model: m.model || '',
      },
      m
    );
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!draft) return;
    const name = draft.department.trim(),
      nickname = draft.nickname.trim();
    if (!nickname || !options.includes(draft.model)) throw Error('请填写岗位和可用模型');
    if (!name && (!selected || draft.team || rank !== 'staff')) throw Error('请填写部门，独立员工不设小组与主管');
    if (members.some((m) => m.id !== selected && m.nickname === nickname))
      throw Error('员工昵称重复，请用不同名称以便 @ 指派');
    const teamName = rank === 'head' ? '' : draft.team.trim();
    if (rank === 'lead' && !teamName) throw Error('请先填写小组名称');
    let d = departments.find((d) => d.name === name);
    const previous =
      d &&
      members.find(
        (m) =>
          m.id !== selected &&
          m.departmentId === d!.id &&
          (rank === 'head' ? m.isDepartmentLead : rank === 'lead' && m.isTeamLead && m.teamName === teamName)
      );
    if (previous && !confirm('将替换现任负责人 ' + previous.nickname + '，继续吗？')) return;
    if (!d && name) {
      const made = await window.fmc.orgCreateDepartment({
        name,
        description: '按岗位职责协同',
        leadMode: 'muse_direct',
        employees: [],
      });
      d = made.department;
      onStateChange(made.state);
    }
    const fields = { nickname, model: draft.model, cliId: draft.cliId, persona: draft.persona.trim() };
    const id = selected || (await window.fmc.orgAddMemberToGroup(d!.groupId, fields)).member.id;
    const saved = await window.fmc.orgUpdateMember(id, {
      ...fields,
      departmentId: d?.id || '',
      teamName,
      isTeamLead: rank === 'lead',
      isDepartmentLead: rank === 'head',
    });
    onStateChange(saved.state);
    setDraft(undefined);
    setNotice('已保存 ' + nickname + ' · 在项目群中按需邀请');
  };
  const adopt = async () => {
    const picks = proposals.filter((p) => !exists(p) && chosen.includes(keyOf(p)));
    const byName = new Map(departments.map((d) => [d.name, d]));
    const taken = new Set(members.map((m) => m.nickname));
    for (const post of picks) {
      if (taken.has(post.nickname)) throw Error('请单独预览并调整重复的岗位名称：' + post.nickname);
      taken.add(post.nickname);
      if (!modelsFor(available.find((c) => c.id === post.cliId)).includes(post.model))
        throw Error('模型已停用，请重新规划');
    }
    for (const post of picks) {
      let dept = byName.get(post.department);
      if (!dept) {
        const res = await window.fmc.orgCreateDepartment({
          name: post.department,
          description: '按岗位职责协同',
          leadMode: 'muse_direct',
          employees: [],
        });
        dept = res.department;
        byName.set(dept.name, dept);
        onStateChange(res.state);
      }
      const { nickname, persona, cliId, model } = post;
      const created = await window.fmc.orgAddMemberToGroup(dept.groupId, { nickname, persona, cliId, model });
      onStateChange(created.state);
      const saved = await window.fmc.orgUpdateMember(created.member.id, { teamName: post.team });
      onStateChange(saved.state);
    }
    setChosen([]);
    setNotice('已创建 ' + picks.length + ' 个岗位，暂由 Muse 直接协调。可在项目群按需邀请。');
  };
  const ask = async () => {
    const candidates = available.flatMap((c) =>
      modelsFor(c).map((model) => ({
        cliId: c.id,
        model,
        ability: state.modelProfiles?.[model]?.summary?.slice(0, 150),
      }))
    );
    if (!candidates.length) {
      setNotice('请先安装并启用 CLI，配置模型池');
      return;
    }
    if (
      !confirm(
        '将用户画像、项目名称与简介、岗位名称、已启用模型与能力摘要发给 Muse「系统运维」支线（不会混入日常主对话）。请确认这些字段未包含敏感信息。继续吗？'
      )
    )
      return;
    setWaiting(true);
    setNotice('等待 Muse 返回建议，关闭窗口可停止等待');
    const token = 'PLAN' + crypto.randomUUID().slice(0, 8);
    try {
      const payload = {
        profile: {
          profession: state.userProfile?.profession,
          purposes: state.userProfile?.purposes,
          note: state.userProfile?.customNote?.slice(0, 500),
        },
        projects: state.projects
          .filter((p) => p.id !== 'proj-default')
          .map((p) => [p.name, p.description?.slice(0, 120)]),
        members: members.map((m) => [deptName(m), m.teamName, m.nickname]),
        candidates,
        benchmark: cache?.digest.slice(0, 2200),
      };
      const sent = await window.fmc.sendMuseChat(
        '只提出组织建议，不执行操作。以下资料仅供参考。按用户目标和新增项目找岗位缺口，优先复用已有员工，无需重复建制。按每日能力和实际候选模型匹配，建议1至4个岗位。persona 写明专长、工作步骤、交付物和验收标准。仅返回以下格式，首尾标记必须相同，替换字段内容，无换行标记或代码块：' +
          token +
          '[{"department":"部门","team":"小组","nickname":"岗位","persona":"方法","cliId":"候选ID","model":"候选模型","reason":"匹配依据"}]' +
          token +
          '\n' +
          JSON.stringify(payload),
        undefined,
        { threadId: 'system', category: 'role', logTitle: '部门与岗位规划' }
      );
      if (!sent.ok) throw Error(sent.message);
      for (let i = 0; i < 45 && active.current; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        if (!active.current) return;
        const msgs = (await window.fmc.readMuseMessages('system')).messages;
        const reply = msgs.filter((m) => m.role === 'muse' && m.text.includes(token)).pop();
        if (!reply) continue;
        const rows = parseProposal(reply.text, token, available);
        if (rows.length) {
          setChosen([]);
          setLive(rows);
          setNotice('Muse 已返回方案，请逐岗审核');
          return;
        }
      }
      setNotice('未取得可用的 Muse 建议，仍可使用本地方案');
    } catch (e) {
      setNotice(String(e));
    } finally {
      setWaiting(false);
    }
  };
  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/35 p-5 backdrop-blur-sm"
      role="dialog"
      aria-label="组织与岗位"
    >
      <div className="flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white text-sm text-slate-800 shadow-2xl">
        <header className="flex items-center gap-3 border-b border-slate-200 px-6 py-4">
          <Building2 size={19} className="text-indigo-600" />
          <b>组织与岗位</b>
          <span className="flex-1 text-xs text-slate-500">
            {departments.length} 个部门 · {members.length} 名员工
          </span>
          <button
            className={button}
            onClick={() =>
              prepare({ ...empty, cliId: available[0]?.id || '', model: modelsFor(available[0])[0] || '' })
            }
          >
            <Plus className="inline" size={14} /> 新增岗位
          </button>
          <button onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </header>
        {notice && <div className="bg-amber-50 px-6 py-2 text-xs text-amber-900">{notice}</div>}
        <div className="grid min-h-0 flex-1 grid-cols-[42%_1fr]">
          <section className="overflow-auto border-r border-slate-200 bg-slate-50 p-4">
            <input
              placeholder="按部门、小组、员工或模型查找"
              className={field}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {[...departments, { id: '', name: '独立员工' }].map((d) => {
              const list = members.filter(
                (m) =>
                  (m.departmentId || '') === d.id &&
                  [d.name, m.teamName, m.nickname, m.model].join(' ').toLowerCase().includes(filter.toLowerCase())
              );
              if (!list.length && (filter || !d.id)) return null;
              return (
                <div className="mt-5" key={d.id}>
                  <div className="mb-2 flex items-center gap-2 text-xs font-semibold">
                    <span className="flex-1">
                      {d.name} · {list.length}
                    </span>
                    {d.id && (
                      <>
                        <button
                          onClick={() =>
                            prepare({
                              ...empty,
                              department: d.name,
                              cliId: available[0]?.id || '',
                              model: modelsFor(available[0])[0] || '',
                            })
                          }
                        >
                          加人
                        </button>
                        <button
                          className="text-slate-500"
                          onClick={() =>
                            void run(async () => {
                              if (confirm('解散部门并保留成员和私聊？'))
                                onStateChange(await window.fmc.orgDeleteDepartment(d.id));
                            })
                          }
                        >
                          解散
                        </button>
                      </>
                    )}
                  </div>
                  {list.map((m) => (
                    <div
                      key={m.id}
                      className="mb-1 flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-3"
                    >
                      <button className="min-w-0 flex-1 text-left" onClick={() => edit(m)}>
                        <div className="truncate text-xs font-semibold">
                          {m.nickname}{' '}
                          <span className="font-normal text-indigo-600">
                            {m.isDepartmentLead ? '部长' : m.isTeamLead ? '组长' : ''}
                          </span>
                        </div>
                        <div className="mt-1 truncate text-[11px] text-slate-500">
                          {m.teamName || '直属'} · {m.cliId} / {m.model || '默认'}
                        </div>
                      </button>
                      <button title="编辑" onClick={() => edit(m)}>
                        <Pencil size={14} />
                      </button>
                      <button
                        title="删除并归档此员工"
                        className="text-slate-400 hover:text-rose-600"
                        onClick={() =>
                          void run(async () => {
                            if (!confirm(`从通讯录和项目群移除「${m.nickname}」？历史对话会保留，之后可随时恢复。`)) return;
                            onStateChange(await window.fmc.archiveEmployee(m.id));
                            if (selected === m.id) setDraft(undefined);
                          })
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                      <button
                        title="私聊"
                        onClick={() =>
                          void run(async () => {
                            const r = await window.fmc.orgOpenMemberDm(m.id);
                            onStateChange(r.state);
                            onClose();
                            onOpenGroup(r.group);
                          })
                        }
                      >
                        <MessageCircle size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              );
            })}
            {state.archivedEmployees?.map((m) => (
              <div key={m.id} className="mt-3 flex items-center justify-between text-xs text-slate-500">
                {m.nickname} · 已归档
                <button
                  className={button}
                  onClick={() => void run(async () => onStateChange(await window.fmc.archiveEmployee(m.id, true)))}
                >
                  恢复
                </button>
              </div>
            ))}
          </section>
          <section className="overflow-auto p-5 text-xs">
            {draft ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <b className="text-base">{selected ? '调整岗位' : '确认岗位'}</b>
                  <button onClick={() => setDraft(undefined)}>返回建议</button>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label>
                    部门 · 可新建
                    <input
                      className={field}
                      list="unit"
                      value={draft.department}
                      onChange={(e) => setDraft({ ...draft, department: e.target.value })}
                    />
                    <datalist id="unit">
                      {departments.map((d) => (
                        <option key={d.id}>{d.name}</option>
                      ))}
                    </datalist>
                  </label>
                  <label>
                    小组 · 可留空
                    <input
                      className={field}
                      disabled={rank === 'head'}
                      list="teams"
                      value={draft.team}
                      onChange={(e) => setDraft({ ...draft, team: e.target.value })}
                    />
                    <datalist id="teams">
                      {departments.find(d => d.name === draft.department)?.teams?.map(t => <option key={t}>{t}</option>)}
                      {members
                        .filter((m) => deptName(m) === draft.department && m.teamName)
                        .map((m) => (
                          <option key={m.id}>{m.teamName}</option>
                        ))}
                    </datalist>
                  </label>
                  <label>
                    员工昵称
                    <input
                      className={field}
                      value={draft.nickname}
                      onChange={(e) => setDraft({ ...draft, nickname: e.target.value })}
                    />
                  </label>
                  <label>
                    职级
                    <select className={field} value={rank} onChange={(e) => setRank(e.target.value)}>
                      <option value="staff">员工</option>
                      <option value="lead">组长</option>
                      <option value="head">部长</option>
                    </select>
                  </label>
                  <label>
                    已启用 CLI
                    <select
                      className={field}
                      value={draft.cliId}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          cliId: e.target.value as DetectedCli['id'],
                          model: modelsFor(available.find((c) => c.id === e.target.value))[0] || '',
                        })
                      }
                    >
                      {!available.some((c) => c.id === draft.cliId) && <option value="">请重新选择</option>}
                      {available.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    模型
                    <select
                      className={field}
                      value={draft.model}
                      onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                    >
                      {!options.includes(draft.model) && <option value="">请选择可用模型</option>}
                      {options.map((m) => (
                        <option key={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="block">
                  岗位方法 · 随每次派单发送
                  <textarea
                    className={field + ' mt-1'}
                    rows={6}
                    placeholder="擅长什么、执行步骤、交付格式、如何验收"
                    value={draft.persona}
                    onChange={(e) => setDraft({ ...draft, persona: e.target.value })}
                  />
                </label>
                <p className="text-slate-500">
                  小组随首位员工创建。部长和组长只协调已加入该项目的下属。小组只有一人时无需任命组长。
                </p>
                <button disabled={busy || !options.length} className={primary} onClick={() => void run(save)}>
                  保存岗位
                </button>
                {selected && members.find((m) => m.id === selected)?.departmentId && (
                  <button
                    className={button + ' ml-2'}
                    onClick={() =>
                      void run(async () => {
                        const d = departments.find(
                          (d) => d.id === members.find((m) => m.id === selected)?.departmentId
                        );
                        if (d && confirm('移出部门？仍可在独立员工中找到该员工。')) {
                          onStateChange((await window.fmc.orgRemoveMemberFromGroup(d.groupId, selected)).state);
                          setDraft(undefined);
                        }
                      })
                    }
                  >
                    移出部门
                  </button>
                )}
                {selected && (
                  <button
                    className={button + ' ml-2 text-rose-600'}
                    onClick={() =>
                      void run(async () => {
                        if (!confirm('从通讯录和项目移除此岗位？保留历史对话，可随时恢复。')) return;
                        onStateChange(await window.fmc.archiveEmployee(selected));
                        setDraft(undefined);
                      })
                    }
                  >
                    删除并归档
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between">
                  <b className="text-base">{live ? 'Muse 组建建议' : '岗位建议'}</b>
                  <button className={primary} disabled={waiting} onClick={() => void ask()}>
                    <Sparkles className="mr-1 inline" size={14} />
                    {waiting ? '正在规划…' : '请 Muse 规划'}
                  </button>
                </div>
                <p className="my-3 leading-5 text-slate-500">
                  根据画像和当前项目推荐。先选一个主责岗位，等需要独立交付或复核时再扩组。
                  {cache?.updatedAt
                    ? '能力资料更新于 ' + new Date(cache.updatedAt).toLocaleDateString()
                    : '暂无每日评测'}
                  。
                </p>
                {live && (
                  <button
                    className={button}
                    onClick={() => {
                      setChosen([]);
                      setLive(undefined);
                    }}
                  >
                    返回本地建议
                  </button>
                )}
                {!proposals.length && <p>请先在 CLI 管理启用执行器并保存模型池。</p>}
                <div className="sticky top-0 mb-3 flex items-center gap-3 bg-white py-2">
                  <button
                    className={button}
                    onClick={() => setChosen(proposals.filter((p) => p.primary && !exists(p)).map(keyOf))}
                  >
                    选择主责岗位
                  </button>
                  <button className={primary} disabled={!chosen.length || busy} onClick={() => void run(adopt)}>
                    确认创建 · {chosen.length}
                  </button>
                  <button onClick={() => setChosen([])}>清空</button>
                </div>
                {proposals.map((p, i) => {
                  const match = exists(p);
                  return (
                    <article key={i} className="mb-3 rounded-xl border border-slate-200 p-4">
                      <div className="flex items-center gap-2">
                        <label className="flex flex-1 items-center gap-2 font-semibold">
                          {!match && (
                            <input
                              type="checkbox"
                              checked={chosen.includes(keyOf(p))}
                              onChange={(e) =>
                                setChosen(
                                  e.target.checked ? [...chosen, keyOf(p)] : chosen.filter((k) => k !== keyOf(p))
                                )
                              }
                            />
                          )}
                          {p.department} / {p.team}
                        </label>
                        <button className={button} onClick={() => (match ? edit(match) : prepare(p))}>
                          {match ? '已有 · ' + match.nickname : '预览岗位'}
                        </button>
                      </div>
                      <p className="my-2 leading-5 text-slate-600">{p.persona}</p>
                      <span className="break-words text-indigo-600">
                        {p.cliId} · {p.model} · {p.reason}
                      </span>
                    </article>
                  );
                })}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
