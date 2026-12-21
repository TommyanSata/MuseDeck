import { useEffect, useState } from 'react';
import type {
  ModelRoutingMode,
  OrgChatGroup,
  OrgMember,
  OrgProposedMember,
  OrgRosterProposal,
  PlanApprovalMode,
  ProjectPolicyOverride,
  WorkflowReviewMode,
} from '../types';
import type { MobileApiFetchFn } from '../mobile/types';
import { ChatRichBody } from './MuseReplyView';

export type GlobalPolicySummary = {
  planApprovalMode?: PlanApprovalMode;
  modelRoutingMode?: ModelRoutingMode;
  reviewMode?: WorkflowReviewMode;
  projectSecretary?: 'off' | 'status' | 'materials';
  maxAutoRounds?: number;
  tokenBudget?: number;
};

const APPROVAL_LABEL: Record<string, string> = {
  always: '总是先报方案',
  adaptive: '按需自适应',
  never: '直接执行',
};
const ROUTING_LABEL: Record<string, string> = {
  muse_ask: '模型问询',
  muse_auto: '智能自动选模型',
  user_default: '沿用 CLI 默认',
};
const REVIEW_LABEL: Record<string, string> = {
  muse_review: 'Muse 核对交付',
  direct_user: '跑完直接问我',
  auto_sprint: '自动闭环冲刺',
};
const SECRETARY_LABEL: Record<string, string> = {
  off: '仅按需手动开',
  status: '督办进度',
  materials: '督办并整理交付',
};
const IMPORTANCE_LABEL: Record<string, string> = {
  normal: '常规',
  high: '重点项目',
  critical: '核心严控',
};

function formatBudgetLabel(budget?: number): string {
  if (budget === 0) return '不限';
  const n = budget ?? 150000;
  if (n >= 1_000_000) return `${Math.round(n / 100000) / 10}M`;
  return `${Math.round(n / 1000)}k`;
}

function compactPolicyOverride(ov?: ProjectPolicyOverride | null): ProjectPolicyOverride | undefined {
  if (!ov) return undefined;
  const out: ProjectPolicyOverride = {};
  if (ov.importance) out.importance = ov.importance;
  if (ov.planApprovalMode) out.planApprovalMode = ov.planApprovalMode;
  if (ov.modelRoutingMode) out.modelRoutingMode = ov.modelRoutingMode;
  if (ov.reviewMode) out.reviewMode = ov.reviewMode;
  if (ov.projectSecretary) out.projectSecretary = ov.projectSecretary;
  if (typeof ov.maxAutoRounds === 'number') out.maxAutoRounds = ov.maxAutoRounds;
  if (typeof ov.tokenBudget === 'number') out.tokenBudget = ov.tokenBudget;
  return Object.keys(out).length > 0 ? out : undefined;
}

const box = 'w-full min-w-0 rounded-lg border border-slate-200 bg-white p-2 text-xs text-slate-800';
const button =
  'rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-50';
export function ProjectRootPicker({
  value,
  save,
}: {
  value?: string;
  save: (path: string) => Promise<unknown>;
}) {
  const [root, setRoot] = useState(value);
  useEffect(() => {
    setRoot(value);
  }, [value]);
  async function change(path: string) {
    await save(path);
    setRoot(path);
  }
  return (
    <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 text-xs">
      <strong>项目群默认目录</strong>
      <div className="break-all text-slate-600">{root || '用户主目录下的 MuseDeck Projects'} / 项目名称</div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          className={button}
          type="button"
          onClick={async () => {
            const path = await window.fmc.pickDirectory();
            if (path) await change(path);
          }}
        >
          选择文件夹
        </button>
        {root && (
          <button type="button" className={button} onClick={() => void change('')}>
            恢复默认
          </button>
        )}
        <span className="text-slate-500">每个新群单独建文件夹，已有项目保持原位置。</span>
      </div>
    </section>
  );
}

export function ModelPoolCheck({ cliId, models }: { cliId: string; models: string[] }) {
  const [choice, setChoice] = useState('');
  const model = models.includes(choice) ? choice : models[0];
  if (!model) return <p className="text-xs">请先扫描并保存可用模型。</p>;
  return (
    <div className="my-2 space-y-2 rounded-xl bg-slate-50 p-2">
      <select
        aria-label="选择要测试的模型"
        className={box}
        value={model}
        onChange={(e) => setChoice(e.target.value)}
      >
        {models.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
      <ModelCheck cliId={cliId} model={model} />
      <p className="text-[11px] text-slate-500">
        使用已保存的认证和模型池。测试在空目录中运行，不加载项目或附加参数。
      </p>
    </div>
  );
}

export function ModelCheck({
  cliId,
  model,
  reasoningEffort,
  mobile,
}: {
  cliId: string;
  model: string;
  reasoningEffort?: string;
  mobile?: MobileApiFetchFn;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ key: string; ok: boolean; message: string }>();
  const key = JSON.stringify([cliId, model, reasoningEffort]);
  async function run() {
    if (busy) return;
    setBusy(true);
    const input = { cliId, model, reasoningEffort };
    try {
      const res = mobile
        ? (
            await mobile<{ result: { ok: boolean; message: string } }>('/api/mobile/org/test-model', {
              method: 'POST',
              body: JSON.stringify(input),
            })
          ).result
        : await window.fmc.orgTestModel(input);
      if (!res) throw Error();
      setResult({ ...res, key });
    } catch {
      setResult({ key, ok: false, message: '未收到测试结果，请检查连接' });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-[11px]">
      <button type="button" disabled={busy || !model} className={button} onClick={() => void run()}>
        {busy ? '正在测试…' : '测试模型'}
      </button>
      {result?.key === key && !busy ? (
        <span role="status" className={result.ok ? 'text-emerald-700' : 'text-red-600'}>
          {result.message}
        </span>
      ) : (
        <span className="text-slate-500">真实调用一次，消耗少量额度</span>
      )}
    </div>
  );
}

export function useLaunch(proposal: OrgRosterProposal, creating: boolean) {
  const [mode, setMode] = useState<'muse' | 'custom' | 'defaults'>('muse');
  const [watch, setWatch] = useState(!!proposal.policy?.secretary && proposal.policy.secretary !== 'off');
  const [share, setShare] = useState(proposal.policy?.secretary === 'materials');
  const [cloudDaily, setCloudDaily] = useState(proposal.policy?.secretary === 'materials');
  const [cloudSummary, setCloudSummary] = useState(false);
  const [daily, setDaily] = useState(!!proposal.dailyTime);
  const [time, setTime] = useState(proposal.dailyTime || '14:00');
  const [owner, setOwner] = useState('');
  const [policyOverride, setPolicyOverrideState] = useState<ProjectPolicyOverride | undefined>(undefined);
  const [enableMuseThread, setEnableMuseThread] = useState(true);
  const [includeMuseKickoff, setIncludeMuseKickoff] = useState(true);
  const [createOnly, setCreateOnly] = useState(
    !proposal.targetGroupId &&
      /项目群|建群/.test(proposal.taskPrompt) &&
      !/调研|研究|分析|写|开发|做|制作|报告|学习|每天|每日|派单|分发|实现|设计|优化|完成|部署|编程|整理|查找|规划|修复|总结|评估|翻译|测试|审阅|生成|[，,。；;]\s*\S/.test(
        proposal.taskPrompt
      )
  );
  function setPolicyOverride(next: ProjectPolicyOverride | undefined) {
    const clean = compactPolicyOverride(next);
    setPolicyOverrideState(clean);
    if (clean?.projectSecretary === 'materials') {
      setWatch(true);
      setShare(true);
    } else if (clean?.projectSecretary === 'status') {
      setWatch(true);
      setShare(false);
    } else if (clean?.projectSecretary === 'off') {
      setWatch(false);
      setShare(false);
    }
  }
  return {
    mode,
    watch,
    setWatch,
    share,
    setShare,
    cloudDaily,
    setCloudDaily,
    cloudSummary,
    setCloudSummary,
    setMode,
    daily,
    setDaily,
    time,
    setTime,
    owner,
    setOwner,
    policyOverride,
    setPolicyOverride,
    enableMuseThread,
    setEnableMuseThread,
    includeMuseKickoff,
    setIncludeMuseKickoff,
    creating,
    createOnly: creating && createOnly,
    setCreateOnly,
    payload: (rows: OrgProposedMember[]) => ({
      createOnly: creating && createOnly,
      policyOverride: creating ? policyOverride : undefined,
      enableMuseThread: creating ? enableMuseThread : undefined,
      includeMuseKickoff: creating && enableMuseThread ? includeMuseKickoff : undefined,
      teamworkBlueprint: pBlueprintRef(proposal),
      watchMinutes: watch && creating ? 30 : undefined,
      shareMaterials: watch && share && creating,
      cloudDaily: daily && cloudDaily && !(creating && createOnly),
      cloudSummary: cloudSummary && !(creating && createOnly),
      dailyTime: daily && !(creating && createOnly) ? time : undefined,
      dailyIndex: Math.max(
        0,
        rows.findIndex((r) => r.tempId === owner)
      ),
    }),
  };
}

function pBlueprintRef(p: OrgRosterProposal) {
  return p.teamworkBlueprint || undefined;
}

function CloudTeam({
  p,
  rows,
  change,
  mobile,
}: {
  p: OrgRosterProposal;
  rows: OrgProposedMember[];
  change: (rows: OrgProposedMember[]) => void;
  mobile?: MobileApiFetchFn;
}) {
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');
  const [preview, setPreview] = useState<{ base: OrgProposedMember[]; next: OrgProposedMember[] }>();
  async function plan() {
    setBusy(true);
    setPreview(undefined);
    setHint('');
    try {
      let roles: { index: number; focus: string }[];
      if (mobile) {
        const res = await mobile<{ roles: { index: number; focus: string }[] }>(
          '/api/mobile/org/cloud-team',
          { method: 'POST', body: JSON.stringify({ id: p.proposalId, rows }) }
        );
        if (!res.ok) throw Error(res.error || '云端未返回分工');
        roles = res.roles;
      } else roles = await window.fmc.orgCloudTeam(p.proposalId, rows);
      const next = roles.map(({ index, focus }) => ({
        ...rows[index],
        reason: '云端 Muse · ' + focus,
        taskBrief: p.taskPrompt + '\n【确认后的本岗位分工】' + focus,
      }));
      setPreview({ base: rows, next });
    } catch (e) {
      setHint(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1.5 rounded-lg border border-indigo-100 bg-indigo-50/40 p-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-indigo-800">
          当前为本地快速匹配，点此由云端 Muse 精排
        </span>
        <button type="button" className={button} disabled={busy || !rows.length} onClick={() => void plan()}>
          {busy ? '等待云端 Muse 分工…' : '请云端 Muse 选人并分工'}
        </button>
      </div>
      <p className="text-[11px] leading-4 text-slate-500">
        仅发任务与候选人名称、模型和岗位说明，先预览再采用；深度规划也可切到项目「与 Muse 对话」页签。
      </p>
      {hint && <p role="status">{hint}</p>}
      {preview &&
        (preview.base === rows ? (
          <div className="space-y-2 rounded-lg bg-white p-2">
            {preview.next.map((r) => (
              <div key={r.tempId}>
                <strong>{r.nickname}</strong> · {r.reason}
              </div>
            ))}
            <button
              type="button"
              className={button}
              onClick={() => {
                change(preview.next);
                setPreview(undefined);
                setHint('已采用云端分工，确认后才会派单。');
              }}
            >
              采用这份分工
            </button>
          </div>
        ) : (
          <p>候选人已变更，请重新请求分工。</p>
        ))}
    </div>
  );
}

function CloudDailyChoice({ value, change }: { value: boolean; change: (v: boolean) => void }) {
  return (
    <div className="space-y-1 rounded-lg bg-white/70 p-2">
      <label className="flex gap-2 items-center">
        <input type="checkbox" checked={value} onChange={(e) => change(e.target.checked)} />
        CLI 员工撰写日报，云端 Muse 协调选题、整理提要
      </label>
      <p className="text-[11px] leading-4 text-slate-500">
        {value
          ? '将项目名称、目标、近期摘要、学习反馈与员工稿件交给云端 Muse。未收到云端结果时保留员工原稿并标注。'
          : '仅由员工撰写，原稿在 Muse 对话里显示。'}
      </p>
    </div>
  );
}

export function LaunchOptions({
  p,
  options: o,
  mobile,
  rows,
  change,
  people,
}: {
  p: OrgRosterProposal;
  options: ReturnType<typeof useLaunch>;
  mobile?: MobileApiFetchFn;
  rows: OrgProposedMember[];
  change: (rows: OrgProposedMember[]) => void;
  people: OrgMember[];
}) {
  const choices = people.filter(
    (m) => m.kind === 'cli' && m.cliId && !rows.some((r) => r.existingMemberId === m.id)
  );
  // Dynamically adapt card verbosity to effective approval & model-routing policy:
  // strict ('always' / 'muse_ask') or explicit daily-report launch stays expanded upfront;
  // balanced/hands-off ('adaptive' / 'never' without 'muse_ask') collapses advanced knobs by default.
  const compactByPolicy = Boolean(p.policy?.compactCard) && !p.dailyTime && !o.policyOverride;

  const controls = (
    <div className="space-y-2 pt-1">
      {p.teamworkBlueprint && (
        <div
          data-testid="blueprint-proposal-preview"
          className="space-y-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 p-2.5 text-[11.5px] text-indigo-950"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <strong className="text-indigo-900">🕸️ 附带协作蓝图：{p.teamworkBlueprint.name}</strong>
            <div className="flex flex-wrap gap-1">
              {p.teamworkBlueprint.wikiDir && (
                <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-indigo-700">
                  Wiki · {p.teamworkBlueprint.wikiDir}
                </span>
              )}
              {p.teamworkBlueprint.continuousMode && (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                  持续多轮迭代
                </span>
              )}
            </div>
          </div>
          {p.teamworkBlueprint.stopCondition && (
            <div className="text-[11px] text-indigo-800">门禁目标：{p.teamworkBlueprint.stopCondition}</div>
          )}
          <div className="text-[11px] text-slate-600">
            确认后将一站式建群、创建角色并落库 DAG 工作流{p.teamworkBlueprint.kickoffTemplate ? '，同时生成填空式「开炼 Prompt 模板」等你填入粗糙 Idea 后再耗额启动' : ''}。
          </div>
        </div>
      )}
      <strong className="block">这次由谁来选成员？</strong>
      <div className="flex flex-wrap gap-2">
        {p.defaultMembers && (
          <button
            type="button"
            className={o.mode === 'defaults' ? 'rounded-lg bg-indigo-600 px-3 py-2 text-white' : button}
            aria-pressed={o.mode === 'defaults'}
            onClick={() => {
              o.setMode('defaults');
              o.setOwner('');
              change(p.defaultMembers!);
            }}
          >
            CLI 默认配置
          </button>
        )}
        {(['muse', 'custom'] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={o.mode === m}
            className={o.mode === m ? 'rounded-lg bg-indigo-600 px-3 py-2 text-white' : button}
            onClick={() => {
              if (o.mode !== m || m === 'muse') {
                o.setMode(m);
                o.setOwner('');
                change(m === 'muse' ? p.members : []);
              }
            }}
          >
            {m === 'muse' ? '本地推荐' : '我自己选'}
          </button>
        ))}
      </div>
      {o.creating && (
        <>
          <div className="space-y-1.5 rounded-lg bg-white/80 p-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <strong className="text-[11.5px]">本项目独立策略（可选，默认继承全局）</strong>
              {o.policyOverride && (
                <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                  已独立设定
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                className={!o.policyOverride ? 'rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] text-white' : button}
                onClick={() => o.setPolicyOverride(undefined)}
              >
                继承全局默认
              </button>
              <button
                type="button"
                className={
                  o.policyOverride?.importance === 'critical'
                    ? 'rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] text-white'
                    : button
                }
                onClick={() =>
                  o.setPolicyOverride({
                    importance: 'critical',
                    planApprovalMode: 'always',
                    modelRoutingMode: 'muse_ask',
                    reviewMode: 'auto_sprint',
                    projectSecretary: 'materials',
                    maxAutoRounds: 5,
                    tokenBudget: 500000,
                  })
                }
              >
                核心重点（严控+高预算）
              </button>
              <button
                type="button"
                className={
                  o.policyOverride?.importance === 'high'
                    ? 'rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] text-white'
                    : button
                }
                onClick={() =>
                  o.setPolicyOverride({
                    importance: 'high',
                    planApprovalMode: 'always',
                    reviewMode: 'muse_review',
                    projectSecretary: 'materials',
                    tokenBudget: 300000,
                  })
                }
              >
                重点把控（先审批）
              </button>
            </div>
            {o.policyOverride && (
              <div className="grid grid-cols-2 gap-1.5 pt-1">
                <select
                  aria-label="本项目审批策略"
                  className={box}
                  value={o.policyOverride.planApprovalMode || ''}
                  onChange={(e) =>
                    o.setPolicyOverride({
                      ...o.policyOverride,
                      planApprovalMode: (e.target.value || undefined) as PlanApprovalMode | undefined,
                    })
                  }
                >
                  <option value="">审批：继承全局</option>
                  <option value="always">审批：总是先报方案</option>
                  <option value="adaptive">审批：按需自适应</option>
                  <option value="never">审批：直接执行</option>
                </select>
                <select
                  aria-label="本项目预算上限"
                  className={box}
                  value={o.policyOverride.tokenBudget !== undefined ? String(o.policyOverride.tokenBudget) : ''}
                  onChange={(e) =>
                    o.setPolicyOverride({
                      ...o.policyOverride,
                      tokenBudget: e.target.value === '' ? undefined : Number(e.target.value),
                    })
                  }
                >
                  <option value="">预算：继承全局</option>
                  <option value="150000">预算：150k</option>
                  <option value="300000">预算：300k</option>
                  <option value="500000">预算：500k</option>
                  <option value="1000000">预算：1M</option>
                  <option value="0">预算：不限</option>
                </select>
              </div>
            )}
          </div>
          <label className="flex items-start gap-2 leading-5">
            <input
              type="checkbox"
              className="mt-1"
              checked={o.watch}
              onChange={(e) => o.setWatch(e.target.checked)}
            />
            <span>
              开启 Muse 项目督办 · 向云端共享项目名、员工和任务状态。失败、待确认或 30
              分钟无输出时提醒。需开启主动思考。
            </span>
          </label>
          {o.watch && (
            <label className="flex items-start gap-2 leading-5">
              <input
                className="mt-1"
                type="checkbox"
                checked={o.share}
                onChange={(e) => o.setShare(e.target.checked)}
              />
              允许云端 Muse 整理本群每轮目标和员工答复节选
            </label>
          )}
        </>
      )}
      <select
        className={box}
        aria-label="从通讯录选员工"
        value=""
        onChange={(e) => {
          const m = choices.find((x) => x.id === e.target.value);
          if (m)
            change([
              ...rows,
              {
                tempId: 'existing-' + m.id,
                existingMemberId: m.id,
                nickname: m.nickname,
                cliId: m.cliId!,
                model: m.model || '',
                reasoningEffort: m.reasoningEffort || 'default',
                persona: m.persona,
                departmentId: m.departmentId,
                isDepartmentLead: m.isDepartmentLead,
                taskBrief: p.taskPrompt,
                reason: '从通讯录加入',
              },
            ]);
        }}
      >
        <option value="">从通讯录加入员工，或在下方新增岗位</option>
        {choices.map((m) => (
          <option key={m.id} value={m.id}>
            {m.teamName ? m.teamName + ' · ' : ''}
            {m.nickname} · {m.model || m.cliId}
          </option>
        ))}
      </select>
      {!o.createOnly && <CloudTeam p={p} mobile={mobile} rows={rows} change={change} />}
      {o.creating && (
        <div className="space-y-1.5 rounded-lg border border-slate-200/80 bg-white/80 p-2">
          <label className="flex items-start gap-2 leading-5">
            <input
              className="mt-1"
              type="checkbox"
              checked={o.enableMuseThread}
              onChange={(e) => o.setEnableMuseThread(e.target.checked)}
            />
            <span>
              <strong>开启独立 Muse 支线对话</strong>（推荐，与主对话及其他项目上下文隔离，后台静默创建不阻塞建群）
            </span>
          </label>
          {o.enableMuseThread && (
            <label className="ml-5 flex items-center gap-2 text-[11px] text-slate-600">
              <input
                type="checkbox"
                checked={o.includeMuseKickoff}
                onChange={(e) => o.setIncludeMuseKickoff(e.target.checked)}
              />
              首次同步合并发送「项目交接开场白 + 协议握手」
            </label>
          )}
        </div>
      )}
      {o.creating && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={o.createOnly} onChange={(e) => o.setCreateOnly(e.target.checked)} />
          只建群，不派单
        </label>
      )}
      {!o.createOnly && (
        <>
          <div className="text-slate-500">确认后将完整需求派给所选团队，可能消耗模型额度。</div>
          {!(o.watch && o.share && o.creating) && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={o.cloudSummary}
                onChange={(e) => o.setCloudSummary(e.target.checked)}
              />
              首轮结束后，将目标和员工答复节选交给云端 Muse 整理汇报
            </label>
          )}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={o.daily} onChange={(e) => o.setDaily(e.target.checked)} />
            每天由 Muse 在对话中向我汇报
          </label>
          {o.daily && (
            <>
              <div className="flex gap-2">
                <input
                  type="time"
                  aria-label="开始时间"
                  className={box}
                  value={o.time}
                  onChange={(e) => o.setTime(e.target.value)}
                />
                <select
                  className={box}
                  aria-label="日报负责人"
                  value={rows.some((r) => r.tempId === o.owner) ? o.owner : rows[0]?.tempId || ''}
                  onChange={(e) => o.setOwner(e.target.value)}
                >
                  {rows.map((r) => (
                    <option key={r.tempId} value={r.tempId}>
                      负责人 · {r.nickname}
                    </option>
                  ))}
                </select>
              </div>
              <CloudDailyChoice value={o.cloudDaily} change={o.setCloudDaily} />
              <div>每天按电脑本地时间启动一次，需桌面端运行。可在群设置暂停。</div>
            </>
          )}
        </>
      )}
    </div>
  );

  return (
    <div className="space-y-2 rounded-xl bg-indigo-50/60 p-3 text-xs text-slate-700">
      <div className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words leading-5">{p.taskPrompt}</div>
      {p.policy && (
        <div className="rounded-lg bg-white p-2 leading-5">
          <strong>{o.policyOverride ? '已为本项目单独设定策略' : p.policy.overridden ? '已沿用本项目独立策略' : '已沿用全局默认策略'}</strong>
          <p>{p.policy.description}</p>
          <p>{rows.map((m) => m.nickname + ' · ' + m.model).join('，') || '请选一位可用员工'}</p>
        </div>
      )}
      {compactByPolicy ? (
        <details className="rounded-lg bg-white/70 p-2">
          <summary className="cursor-pointer font-medium text-indigo-700">
            自定义成员、督办与本项目独立策略（默认省心模式已按全局策略预填）
          </summary>
          {controls}
        </details>
      ) : (
        controls
      )}
    </div>
  );
}

type Job = { time: string; memberId: string; prompt: string; cloud: boolean; feedback?: string };
export function DailySettings({
  group,
  people,
  save,
}: {
  group: OrgChatGroup;
  people: OrgMember[];
  save: (job: Job | null) => Promise<void>;
}) {
  const job = group.dailyReport;
  const candidates = people.filter((m) => m.kind === 'cli' && group.memberIds.includes(m.id));
  const [cloud, setCloud] = useState(job ? !!job.cloud : !!group.supervision?.shareMaterials);
  const [time, setTime] = useState(job?.time || '14:00');
  const [memberId, setMember] = useState(
    candidates.find((m) => m.id === job?.memberId)?.id || candidates[0]?.id || ''
  );
  const [prompt, setPrompt] = useState(job?.prompt || group.description || '');
  const [status, setStatus] = useState('');
  useEffect(() => {
    setCloud(job ? !!job.cloud : !!group.supervision?.shareMaterials);
    setTime(job?.time || '14:00');
    setPrompt(job?.prompt || group.description || '');
    setMember((prev) =>
      candidates.some((m) => m.id === job?.memberId)
        ? job!.memberId
        : candidates.some((m) => m.id === prev)
          ? prev
          : candidates[0]?.id || ''
    );
  }, [
    group.id,
    group.description,
    group.supervision?.shareMaterials,
    job?.enabled,
    job?.cloud,
    job?.time,
    job?.memberId,
    job?.prompt,
  ]);
  const validMemberId = candidates.some((m) => m.id === memberId)
    ? memberId
    : candidates.find((m) => m.id === job?.memberId)?.id || candidates[0]?.id || '';
  async function submit(v: Job | null) {
    setStatus('保存中…');
    try {
      await save(v);
      setStatus(v ? '已保存' : '已暂停');
    } catch (e) {
      setStatus(String(e));
    }
  }
  return (
    <details className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs">
      <summary className="cursor-pointer font-semibold">
        Muse 每日报告 · {job?.enabled ? job.time : '未开启'}
      </summary>
      <p>
        每天按电脑本地时间开始，完成后仅在 Muse 对话汇报。需桌面端运行，会消耗模型额度。当天错过会补一次。
      </p>
      <CloudDailyChoice value={cloud} change={setCloud} />
      <input
        aria-label="每日开始时间"
        className={box}
        type="time"
        value={time}
        onChange={(e) => setTime(e.target.value)}
      />
      <select
        aria-label="负责人"
        className={box}
        value={validMemberId}
        onChange={(e) => setMember(e.target.value)}
      >
        <option value="">选择群内负责人</option>
        {candidates.map((m) => (
          <option key={m.id} value={m.id}>
            {m.nickname} · {m.model}
          </option>
        ))}
      </select>
      <textarea
        className={box}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        rows={4}
        placeholder="日报目标和要求"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={button}
          disabled={!validMemberId || !time || !prompt.trim()}
          onClick={() =>
            void submit({
              time,
              memberId: validMemberId,
              prompt,
              cloud,
              feedback: job?.feedback,
            })
          }
        >
          保存并启用
        </button>
        {job?.enabled && (
          <button type="button" className={button} onClick={() => void submit(null)}>
            暂停
          </button>
        )}
        <span>{status}</span>
      </div>
    </details>
  );
}

function ReportFeedback({ group, mobile }: { group: OrgChatGroup; mobile?: MobileApiFetchFn }) {
  const [text, setText] = useState(group.dailyReport?.feedback || '');
  const [hint, setHint] = useState('');
  useEffect(() => {
    setText(group.dailyReport?.feedback || '');
  }, [group.id, group.dailyReport?.feedback]);
  async function save() {
    setHint('保存中…');
    try {
      if (mobile) {
        const res = await mobile('/api/mobile/org/daily-feedback', {
          method: 'POST',
          body: JSON.stringify({ id: group.id, text }),
        });
        if (!res.ok) throw Error(res.error || '反馈未保存');
      } else await window.fmc.orgDailyFeedback(group.id, text);
      setHint(text.trim() ? '已保存，后续报告会参考此反馈。' : '已清除反馈');
    } catch (e) {
      setHint(String(e));
    }
  }
  return (
    <details className="space-y-2 rounded-lg bg-indigo-50/60 p-2 text-xs">
      <summary className="cursor-pointer text-indigo-700">给 Muse 学习反馈</summary>
      <textarea
        className={box}
        maxLength={800}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setHint('');
        }}
        placeholder="例如：昨天的内容没看懂，先复习，举一个实际焊接的例子。"
      />
      <button type="button" className={button} onClick={() => void save()}>
        更新后续报告要求
      </button>
      <div role="status">{hint}</div>
    </details>
  );
}

type SecretaryMode = 'off' | 'status' | 'materials';
export function SecretaryIntro({ open }: { open: (text: string) => void }) {
  const [dismissed, dismiss] = useState(() => localStorage.getItem('muse:skipIntro') === '1');
  if (dismissed) return null;
  return (
    <div className="mx-auto my-2 max-w-3xl rounded-xl border border-indigo-100 bg-white p-3 text-xs leading-5 text-slate-700">
      <div className="flex items-center justify-between">
        <strong className="text-indigo-700">Muse 建议 · 先搭一支小团队</strong>
        <button
          type="button"
          className="text-slate-500"
          onClick={() => {
            localStorage.setItem('muse:skipIntro', '1');
            dismiss(true);
          }}
        >
          不再提示
        </button>
      </div>
      我可以按你的画像、已启用的模型和项目推荐岗位。也可以先交给我一个项目，需要时再建部门。
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={button} onClick={() => open('推荐初始部门')}>
          看看岗位建议
        </button>
        <button type="button" className={button} onClick={() => open('推荐全局协作策略')}>
          看看秘书建议
        </button>
        <button type="button" className={button} onClick={() => open('设置审批方式和模型路由')}>
          调整全局分工与审批
        </button>
      </div>
    </div>
  );
}
export function SecretaryChoice({
  value = 'off',
  change,
  recommend,
}: {
  value?: SecretaryMode;
  change: (mode: SecretaryMode) => void;
  recommend: () => void;
}) {
  return (
    <div className="space-y-2 text-sm">
      <label className="block font-medium">
        新项目群的 Muse 秘书
        <select
          className={box + ' mt-2'}
          value={value}
          onChange={(e) => change(e.target.value as SecretaryMode)}
        >
          <option value="off">每次建群时决定</option>
          <option value="status">默认督办进度</option>
          <option value="materials">默认督办并整理交付</option>
        </select>
      </label>
      <p className="text-xs leading-5 text-slate-500">
        此处为新项目群的全局默认秘书策略，单个重点项目可随时在群设置里独立调节。仅督办进度只传项目名、员工和状态；选择督办并整理交付后，还会发送每轮目标和员工答复节选给云端 Muse 汇总汇报。
      </p>
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-indigo-50 p-2 text-xs leading-5 text-indigo-900">
        <span className="flex-1 min-w-48">
          建议全局采用按需审批、自动选模型、Muse 核对并整理交付（督办进度 + 云端整理汇报）。高重要性项目可在群里单独收紧审批或提高预算。
        </span>
        <button type="button" className={button} onClick={recommend}>
          采用秘书建议
        </button>
      </div>
    </div>
  );
}

export function ProjectPolicySettings({
  group,
  globalPolicy,
  save,
}: {
  group: OrgChatGroup;
  globalPolicy?: GlobalPolicySummary;
  save: (override: ProjectPolicyOverride | null) => Promise<void>;
}) {
  const ov = group.policyOverride;
  const [draft, setDraft] = useState<ProjectPolicyOverride>(ov ? { ...ov } : {});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  useEffect(() => {
    setDraft(group.policyOverride ? { ...group.policyOverride } : {});
  }, [group.id, JSON.stringify(group.policyOverride || null)]);

  const hasOverride = Boolean(compactPolicyOverride(ov));
  const summaryTag = !hasOverride
    ? '继承全局默认'
    : ov?.importance
      ? `独立策略 · ${IMPORTANCE_LABEL[ov.importance] || '自定义'}`
      : '已独立覆写';

  async function apply(next: ProjectPolicyOverride | null) {
    setBusy(true);
    setStatus('保存中…');
    try {
      const cleaned = compactPolicyOverride(next);
      await save(cleaned || null);
      setDraft(cleaned || {});
      setStatus(cleaned ? '已应用本项目独立策略' : '已恢复继承全局默认');
    } catch (err) {
      setStatus(String(err));
    } finally {
      setBusy(false);
    }
  }

  const gApp = APPROVAL_LABEL[globalPolicy?.planApprovalMode || 'adaptive'] || '按需自适应';
  const gRout = ROUTING_LABEL[globalPolicy?.modelRoutingMode || 'muse_ask'] || '模型问询';
  const gRev = REVIEW_LABEL[globalPolicy?.reviewMode || 'muse_review'] || 'Muse 核对交付';
  const gSec = SECRETARY_LABEL[globalPolicy?.projectSecretary || 'off'] || '仅按需手动开';
  const gRounds = globalPolicy?.maxAutoRounds ?? 3;
  const gBudget = formatBudgetLabel(globalPolicy?.tokenBudget);

  return (
    <details className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs leading-5">
      <summary className="cursor-pointer font-semibold">本项目策略与预算 · {summaryTag}</summary>
      <p className="text-[11px] text-slate-500">
        默认继承全局设置；遇到高重要性或特殊项目，可单独收紧审批、切换闭环冲刺或调高预算与轮次，不影响其他项目。
      </p>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          disabled={busy}
          className={!hasOverride ? 'rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] text-white' : button}
          onClick={() => void apply(null)}
        >
          继承全局默认
        </button>
        <button
          type="button"
          disabled={busy}
          className={
            ov?.importance === 'critical'
              ? 'rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] text-white'
              : button
          }
          onClick={() =>
            void apply({
              importance: 'critical',
              planApprovalMode: 'always',
              modelRoutingMode: 'muse_ask',
              reviewMode: 'auto_sprint',
              projectSecretary: 'materials',
              maxAutoRounds: 5,
              tokenBudget: 500000,
            })
          }
        >
          核心严控（高预算）
        </button>
        <button
          type="button"
          disabled={busy}
          className={
            ov?.importance === 'normal' && hasOverride
              ? 'rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] text-white'
              : button
          }
          onClick={() =>
            void apply({
              importance: 'normal',
              planApprovalMode: 'adaptive',
              modelRoutingMode: 'muse_auto',
              reviewMode: 'muse_review',
              projectSecretary: 'materials',
            })
          }
        >
          日常高效（自动推进）
        </button>
      </div>
      <div className="space-y-1.5 pt-1">
        <label className="block">
          执行前方案审批
          <select
            aria-label="项目执行前方案审批"
            className={box + ' mt-1'}
            disabled={busy}
            value={draft.planApprovalMode || ''}
            onChange={(e) =>
              setDraft({
                ...draft,
                planApprovalMode: (e.target.value || undefined) as PlanApprovalMode | undefined,
              })
            }
          >
            <option value="">继承全局（当前：{gApp}）</option>
            <option value="always">总是先报方案等批准（严格把控）</option>
            <option value="adaptive">按需自适应（熟悉任务直派）</option>
            <option value="never">直接执行（跳过前置审批）</option>
          </select>
        </label>
        <label className="block">
          项目模型与分工决策
          <select
            aria-label="项目模型与分工决策"
            className={box + ' mt-1'}
            disabled={busy}
            value={draft.modelRoutingMode || ''}
            onChange={(e) =>
              setDraft({
                ...draft,
                modelRoutingMode: (e.target.value || undefined) as ModelRoutingMode | undefined,
              })
            }
          >
            <option value="">继承全局（当前：{gRout}）</option>
            <option value="muse_auto">Muse 智能自动匹配模型</option>
            <option value="muse_ask">每次先对比方案请我选</option>
            <option value="user_default">严格沿用 CLI 默认模型</option>
          </select>
        </label>
        <label className="block">
          审阅与验收策略
          <select
            aria-label="项目审阅与验收策略"
            className={box + ' mt-1'}
            disabled={busy}
            value={draft.reviewMode || ''}
            onChange={(e) =>
              setDraft({
                ...draft,
                reviewMode: (e.target.value || undefined) as WorkflowReviewMode | undefined,
              })
            }
          >
            <option value="">继承全局（当前：{gRev}）</option>
            <option value="muse_review">Muse 核对并整理交付再问我</option>
            <option value="direct_user">跑完直接交我，不自动返工</option>
            <option value="auto_sprint">自动闭环冲刺（异常自动修复）</option>
          </select>
        </label>
        <label className="block">
          项目秘书模式
          <select
            aria-label="项目秘书模式"
            className={box + ' mt-1'}
            disabled={busy}
            value={draft.projectSecretary || ''}
            onChange={(e) =>
              setDraft({
                ...draft,
                projectSecretary: (e.target.value || undefined) as ProjectPolicyOverride['projectSecretary'],
              })
            }
          >
            <option value="">继承全局（当前：{gSec}）</option>
            <option value="materials">督办进度并由云端 Muse 整理交付</option>
            <option value="status">仅督办进度（不上传正文节选）</option>
            <option value="off">关闭本项目秘书督办</option>
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            最大自动返工轮次
            <select
              aria-label="项目最大返工轮次"
              className={box + ' mt-1'}
              disabled={busy}
              value={draft.maxAutoRounds !== undefined ? String(draft.maxAutoRounds) : ''}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  maxAutoRounds: e.target.value === '' ? undefined : Number(e.target.value),
                })
              }
            >
              <option value="">继承全局（{gRounds} 轮）</option>
              {[1, 2, 3, 5, 8].map((n) => (
                <option key={n} value={n}>
                  {n} 轮
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            单次 Token 预算
            <select
              aria-label="项目预算上限"
              className={box + ' mt-1'}
              disabled={busy}
              value={draft.tokenBudget !== undefined ? String(draft.tokenBudget) : ''}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  tokenBudget: e.target.value === '' ? undefined : Number(e.target.value),
                })
              }
            >
              <option value="">继承全局（{gBudget}）</option>
              <option value="50000">50k</option>
              <option value="150000">150k</option>
              <option value="300000">300k</option>
              <option value="500000">500k</option>
              <option value="1000000">1M</option>
              <option value="0">不限</option>
            </select>
          </label>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button type="button" disabled={busy} className={button} onClick={() => void apply(draft)}>
          保存本项目策略
        </button>
        {hasOverride && (
          <button type="button" disabled={busy} className={button} onClick={() => void apply(null)}>
            清除覆写
          </button>
        )}
        {status && <span role="status" className="text-[11px] text-slate-500">{status}</span>}
      </div>
    </details>
  );
}
export function WatchSettings({
  group,
  save,
}: {
  group: OrgChatGroup;
  save: (minutes: number, share: boolean) => Promise<void>;
}) {
  const w = group.supervision;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <details className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-xs leading-5">
      <summary className="cursor-pointer font-semibold">Muse 项目督办 · {w ? '已启用' : '未开启'}</summary>
      <p>
        仅共享项目名、员工、进度状态和活动时间。需开启主动思考，桌面端保持运行并连接云端。长时间无输出只作提醒，任务会继续运行。
      </p>
      <label>
        无输出提醒
        <select
          className={box}
          value={w?.minutes || 0}
          disabled={busy}
          onChange={async (e) => {
            const value = Number(e.target.value);
            setBusy(true);
            setError('');
            try {
              await save(value, !!w?.shareMaterials);
            } catch (err) {
              setError(String(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <option value={0}>关闭督办</option>
          {[15, 30, 60, 120].map((n) => (
            <option value={n} key={n}>
              {n} 分钟
            </option>
          ))}
        </select>
      </label>
      {w && (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            disabled={busy}
            checked={!!w.shareMaterials}
            onChange={async (e) => {
              setBusy(true);
              setError('');
              try {
                await save(w.minutes, e.target.checked);
              } catch (err) {
                setError(String(err));
              } finally {
                setBusy(false);
              }
            }}
          />
          允许向云端 Muse 提交本群每轮目标和员工答复节选，用于整理交付清单
        </label>
      )}
      {w && (
        <div className="rounded-lg bg-slate-50 p-2">
          {w.note && (
            <p>
              {w.source === 'cloud' ? '云端 Muse' : '本地状态'} · {w.note}
            </p>
          )}
          {w.lastChecked ? '上次云端确认 ' + new Date(w.lastChecked).toLocaleString() : '尚无云端确认'}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}

export function MuseReports({ groups = [], mobile }: { groups?: OrgChatGroup[]; mobile?: MobileApiFetchFn }) {
  const alerts = groups.filter((g) => g.supervision?.attention);
  const reports = groups
    .flatMap((g) => (g.secretaryReports || []).map((r) => ({ ...r, name: g.name, id: g.id })))
    .sort((a, b) => b.at.localeCompare(a.at));
  return (
    <>
      {(alerts.length > 0 || reports.length > 0) && (
        <section className="mx-auto my-3 max-w-3xl space-y-2 rounded-2xl border border-indigo-100 bg-white p-3 text-sm text-slate-800">
          <div className="text-xs font-semibold text-indigo-700">Muse 总管 · 项目汇报</div>
          {alerts.map((g) => (
            <p key={g.id} className="rounded-lg bg-amber-50 p-2 text-xs leading-5 text-amber-900">
              {g.supervision?.source === 'cloud' ? '云端 Muse' : '本地提醒'} · {g.name} ·{' '}
              {g.supervision?.note}
            </p>
          ))}
          {reports.length > 0 && (
            <details open={true}>
              <summary className="cursor-pointer py-1 font-medium">交付记录 · {reports.length} 份</summary>
              <div className="max-h-96 overflow-auto">
                {reports.map((r, i) => (
                  <details key={r.id + r.at} open={i === 0} className="border-t py-2">
                    <summary className="cursor-pointer">
                      {r.name} · {new Date(r.at).toLocaleString()} ·{' '}
                      {r.cloud ? '云端 Muse 整理' : '本地交付清单'}
                    </summary>
                    <p className="my-2 whitespace-pre-wrap break-words text-xs text-slate-500">
                      原始目标 · {r.goal}
                    </p>
                    <ChatRichBody text={r.summary} />
                    {r.materials.map((m, j) => (
                      <details key={j} className="mt-2">
                        <summary className="cursor-pointer text-indigo-700">
                          {m.name} · {m.completed ? '已交付' : '未完成'} · 答复节选
                        </summary>
                        <ChatRichBody text={m.answer} />
                      </details>
                    ))}
                  </details>
                ))}
              </div>
            </details>
          )}
        </section>
      )}
      <DailyReports groups={groups} mobile={mobile} />
    </>
  );
}

function DailyReports({ groups, mobile }: { groups?: OrgChatGroup[]; mobile?: MobileApiFetchFn }) {
  const reports = (groups || [])
    .flatMap((g) => (g.museReports || []).map((r) => ({ ...r, name: g.name, group: g })))
    .sort((a, b) => b.at.localeCompare(a.at));
  const [history, showHistory] = useState(false);
  if (!reports.length) return null;
  return (
    <section className="mx-auto my-3 max-w-3xl space-y-2 rounded-2xl border border-indigo-100 bg-white p-3 text-sm text-slate-800">
      <div className="text-xs font-semibold text-indigo-700">Muse 总管 · 每日报告</div>
      {(history ? reports : reports.slice(0, 1)).map((r, i) => (
        <details key={r.at + r.name} open={i === 0}>
          <summary className="cursor-pointer py-1 font-medium">
            {r.date} · {r.name}
            {r.failed
              ? ' · 未完成'
              : r.authored
                ? ' · 云端 Muse 独立撰写'
                : r.reviewed
                  ? ' · 云端 Muse 已整理'
                  : ' · 员工原稿'}
            {r.topic && <div className="text-xs text-indigo-600">云端选题 · {r.topic}</div>}
          </summary>
          <div className="max-h-96 overflow-auto py-2">
            {r.reviewNote ? (
              <>
                <ChatRichBody text={r.reviewNote} />
                <details className="mt-2">
                  <summary className="cursor-pointer text-indigo-700">查看 CLI 员工原稿</summary>
                  <ChatRichBody text={r.text} />
                </details>
              </>
            ) : (
              <ChatRichBody text={r.text} />
            )}
          </div>
          {r.group.dailyReport?.enabled && <ReportFeedback group={r.group} mobile={mobile} />}
        </details>
      ))}
      {reports.length > 1 && (
        <button type="button" className={button} onClick={() => showHistory(!history)}>
          {history ? '收起往期报告' : '查看往期报告 · ' + (reports.length - 1)}
        </button>
      )}
    </section>
  );
}
