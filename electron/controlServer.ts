import { catalog, type Kind } from './actionCatalog';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { app, net, session } from 'electron';
import { URL } from 'url';
import { BenchmarkManager } from './benchmarkManager';
import { detectMuseChromeExtension, LocalBrowserController } from './browserAutoPilot';
import { CheckpointManager } from './checkpointManager';
import { CliRunner } from './cliRunner';
import { DetectedCli, scanCliModels, scanLocalClis } from './cliScanner';
import { GroupOrgManager } from './groupOrgManager';
import { GuestShareManager } from './guestShareManager';
import { handleMcpRequest } from './mcpEndpoint';
import { MobileBridgeHooks, MobileHub, sendCompressed } from './mobileHub';
import { QuotaManager } from './quotaManager';
import { formatPresetCliSummary, matchCustomPresetByTask } from './roleRecommender';
import { MdDocManager, PodcastManager, PublishedMdDoc, PublishedPodcast, PublishedSpace, SpaceManager } from './spaceManager';
import { FmcState, FmcStore, OpenQuestionItem, ResearchNoteItem } from './store';
import { WorkflowManager } from './workflowManager';

export function isWithinQuietHours(wf?: {
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
}): boolean {
  if (!wf || wf.quietHoursEnabled === false) return false;
  const parseHm = (s: string | undefined, fallback: number) => {
    const m = String(s || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return fallback;
    return (
      Math.min(23, Math.max(0, Number(m[1]))) * 60 +
      Math.min(59, Math.max(0, Number(m[2])))
    );
  };
  const start = parseHm(wf.quietHoursStart, 23 * 60);
  const end = parseHm(wf.quietHoursEnd, 8 * 60);
  if (start === end) return false;
  const now = new Date();
  const cur = now.getHours() * 60 + now.getMinutes();
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

export function defaultCliProfile(cliId: string): {
  roles: string[];
  weight: number;
  costTier: 'subscription' | 'metered';
} {
  switch (cliId) {
    case 'codex':
      return { roles: ['核心编码', '修 Bug / 单测'], weight: 5, costTier: 'subscription' };
    case 'claude':
      return { roles: ['架构规划', '代码审查', '复杂重构'], weight: 5, costTier: 'subscription' };
    case 'antigravity':
      return { roles: ['复杂推理', '全栈开发'], weight: 5, costTier: 'subscription' };
    case 'gemini':
      return { roles: ['文档调研', '轻量任务'], weight: 3, costTier: 'subscription' };
    case 'pi':
      return { roles: ['前端 UI', '快速脚本'], weight: 4, costTier: 'metered' };
    default:
      return { roles: ['通用开发'], weight: 3, costTier: 'metered' };
  }
}

export function resolveRoleWeights(
  cliId: string,
  cfg?: { roles?: string[]; roleWeights?: Record<string, number>; weight?: number }
): Record<string, number> {
  if (cfg?.roleWeights && Object.keys(cfg.roleWeights).length > 0) {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(cfg.roleWeights)) {
      if (v > 0) out[k] = v;
    }
    return out;
  }
  const defProf = defaultCliProfile(cliId);
  const roles = cfg?.roles && cfg.roles.length > 0 ? cfg.roles : defProf.roles;
  const w = cfg?.weight ?? defProf.weight;
  const out: Record<string, number> = {};
  for (const r of roles) out[r] = w;
  return out;
}

export function buildMuseBrief(
  state: FmcState,
  clis: DetectedCli[],
  benchmarkDigest?: string
): string {
  const baseUrl = state.controlApi.tunnelUrl.trim() || `http://127.0.0.1:${state.controlApi.port}`;
  const wf = state.workflow || {
    reviewMode: 'muse_review',
    maxAutoRounds: 3,
    tokenBudget: 150000,
    stallLimit: 2,
    autoWakeMuse: true
  };
  const modeLabel =
    wf.reviewMode === 'direct_user'
      ? '跑完直接凝练问用户（不自动返工）'
      : wf.reviewMode === 'auto_sprint'
        ? '自动闭环冲刺（多轮自审迭代直到达标或熔断）'
        : 'Muse 先审阅再问用户（合格再汇报，不合格自动打回修复）';

  const planMode = wf.planApprovalMode || 'adaptive';
  const planModeLabel =
    planMode === 'always'
      ? '总是先报方案等批准（硬门控：派单前必须先调用 POST /api/v1/workflow/propose-plan 汇报职能分工、审阅要求与预计预算，等用户批准后才能调用 dispatch）'
      : planMode === 'never'
        ? '直接执行（跳过前置审批，收到需求可直接拆单派发）'
        : '用户习惯·自适应学习（推荐：结合下方「用户习惯记忆」与任务复杂度/风险自主决策——多 CLI 协作、架构改动、模糊需求或高消耗任务应先调 propose-plan 请用户批准；明确小任务或用户习惯直接做的事项可直接开工，并持续调用 POST /api/v1/workflow/habits 沉淀用户偏好）';

  const routingMode = wf.modelRoutingMode || 'muse_ask';
  const routingModeLabel =
    routingMode === 'user_default'
      ? '用户默认设定（严格遵循用户在 CLI 管理页设定的默认模型、思考等级与职能权重，禁止擅自覆盖模型）'
      : routingMode === 'muse_auto'
        ? 'Muse 智能决策（读取所有已启用 CLI 的完整 availableModels 模型池 → 拆分用户子任务 → 对照权威榜单细分能力为每个子任务自动匹配最擅长的「CLI + 具体模型 + 思考等级」，允许同一 CLI 下不同模型处理不同子任务，并支持审阅不达标时递进升档）'
        : 'Muse 问询决策（读取所有已启用 CLI 的完整 availableModels 模型池 → 拆分子任务并按榜单细分能力给出推荐的「CLI + 模型 + 思考等级」分工方案，允许同一 CLI 下用不同模型处理不同子任务 → 在 propose-plan 中对比【用户默认方案】与【Muse 推荐分工方案】，等用户选择后再开工）';

  const dw = wf.decisionWeights || { capability: 45, price: 25, quota: 20, speed: 10 };
  const weightsLine = `能力 ${dw.capability}% · 价格性价比 ${dw.price}% · 剩余额度/限额 ${dw.quota}% · 响应速度 ${dw.speed}%（总计 100%）`;

  const habits = Array.isArray(wf.userHabits) ? wf.userHabits.filter(Boolean) : [];
  const habitsBlock =
    habits.length > 0
      ? habits.map((h, i) => `${i + 1}. ${h}`).join('\n')
      : '（暂未沉淀固定习惯——请在交互中观察用户对分工、审阅与审批节奏的长期偏好，并主动调用 POST /api/v1/workflow/habits 记住）';

  const openQuestions = (state.openQuestions || []).filter((q) => q.status === 'open');
  const openQuestionsBlock =
    openQuestions.length > 0
      ? openQuestions
          .slice(0, 12)
          .map(
            (q, i) =>
              `${i + 1}. [${q.id}]${q.projectName ? `《${q.projectName}》` : ''} ${q.question}${
                q.context ? `（背景：${q.context}）` : ''
              }`
          )
          .join('\n')
      : '（当前暂无未决议题——当对话中出现用户说「先放一放 / 还没想好」或方案尚未定论时，请主动调用 POST /api/v1/questions 记入此处以便后续追踪）';

  const cloudFirstLine =
    wf.cloudResearchFirst !== false
      ? '已开启（凡涉及联网搜索、查阅最新官方文档/SDK 变更、GitHub Issue、竞品网页分析与云端真实网页操作，优先由你在云端直接完成，零本地额度消耗；查清后再通过 POST /api/v1/research/save 落盘给本地 CLI 施工）'
      : '常规模式（按需使用你的云端联网能力辅助本地 CLI）';

  const autoThinkLine =
    wf.autonomousThinkingEnabled !== false
      ? '已开启（允许你在后台围绕未决议题或任务上下文进行自主延伸思考并主动追问）'
      : '已关闭（用户已手动暂停自主思考：严禁在后台主动延续、延伸思考或主动追问当前与历史任务，仅在用户主动发消息时回复！）';

  const activePreset = (state.cliPresets || []).find(
    (p) => p.id === (state.activePresetId || 'preset-smart-default')
  );
  const isSmartActive = !activePreset || activePreset.kind === 'smart';

  const enabledClis = clis
    .filter((c) => c.config.enabled)
    .map((c) => {
      const defProf = defaultCliProfile(c.id);
      const tier = (c.config.costTier || defProf.costTier) === 'subscription' ? '订阅制' : '按量计费';
      if (isSmartActive) {
        const sampleModels = (c.models || []).slice(0, 6).join(', ') || '自动识别';
        return `- \`${c.id}\` (${c.name}) | ${tier} | 可选模型池: \`${sampleModels}\` | 分工与模型全由 Muse 动态决策`;
      }
      const rw = resolveRoleWeights(c.id, c.config);
      const roleStr =
        Object.entries(rw)
          .sort((a, b) => b[1] - a[1])
          .map(([role, w]) => `${role}(${w}/5)`)
          .join('、') || '通用开发(3/5)';
      return `- \`${c.id}\` (${c.name}) | 固定职能权重: ${roleStr} | ${tier} | 固定模型: \`${c.config.defaultModel || 'default'}\``;
    })
    .join('\n');

  const uProf = state.userProfile;
  const userProfileBlock =
    uProf && (uProf.profession || (uProf.purposes && uProf.purposes.length > 0) || uProf.customNote)
      ? `\n## 1.5 用户身份与使用目的画像（派单与沟通时请贴合用户背景）\n- **职业 / 身份**: ${uProf.profession || '未指定'}\n- **核心用途**: ${(uProf.purposes || []).join('、') || '日常开发与自动化'}\n${uProf.customNote ? `- **补充说明**: ${uProf.customNote}\n` : ''}`
      : '';

  const activePresetLine = isSmartActive
    ? `\n- **当前激活编队模式**: \`🤖 Muse 智能决策组\`（**全由 Muse 决策 · 无固定分工限制**——请结合每次任务特点、权威评测榜单、实时额度与各已启用 CLI 的完整 \`availableModels\` 自主挑选每个子任务最优的 CLI + 模型 + 思考等级！）`
    : `\n- **当前激活固定分组**: \`🛠️ ${activePreset.name}\`（**用户自定义固定分工组**——当用户在任务前选 C 当前预设时，请严格按下方各 CLI 锁定的固定模型与固定职能权重拆单；若用户选 A Muse 推荐，则由你动态覆盖最优模型！）`;

  const customPresets = (state.cliPresets || []).filter((p) => p.kind === 'custom');
  const customPresetsBlock =
    customPresets.length > 0
      ? customPresets
          .map(
            (p) =>
              `- 固定分组：《${p.name}》 (ID: \`${p.id}\`${p.description ? ` | 场景: ${p.description}` : ''}) → ${formatPresetCliSummary(p, state.cliConfigs)}`
          )
          .join('\n')
      : '- （用户暂未添加固定分组；若未命中固定分组，系统会自动提供场景推荐作为 B 项兜底）';

  return `# MuseDeck 本地多智能体调度协议 (Muse Supervisor Brief)

你现在是我电脑本地 **MuseDeck** 的总控监督者（Supervisor & Evaluator）。
当你收到我的开发需求时，请先根据任务去我的「固定分组」里按分组名称匹配，在开工前给出 A(Muse推荐) / B(匹配固定分组) / C(当前预设) 三选一，并在结果回推后凝练审阅与汇报：

## 1. 控制接口信息
- **Base URL**: \`${baseUrl}\`
- **Authorization Header**: \`Authorization: Bearer ${state.controlApi.token}\`${activePresetLine}${userProfileBlock}
${baseUrl.includes('.ts.net') ? '- **公网说明**: 该 `.ts.net` 地址已开启 **Tailscale Funnel 公网 443 HTTPS 暴露**，**不需要**加入我的 Tailscale 内网，请直接用普通 HTTPS 请求访问（无需引导我批准入网）。\n' : ''}

## 2. 当前已启用的本地 CLI 节点${isSmartActive ? '（智能组：全由 Muse 动态分工选模型）' : `（固定分组《${activePreset.name}》：严格按固定模型与职能路由）`}
${enabledClis || '- (暂未勾选，请先在 MuseDeck 的 CLI 页面启用)'}

### 2.1 用户已添加的固定分工分组（下发任务前优先按分组名称匹配！）
${customPresetsBlock}

## 2.5 你的双重核心特长：云端网页探路 + 悬念主动思考（拒绝只做传话筒）
1. **首席云端调研与网页操作官（Cloud Scout + Local Builder）**：
   - 你运行在海外云端，拥有本地 CLI 不具备的**真实云端网页操作能力与深度联网搜索能力**，且不消耗用户的本地 CLI Token / 订阅限额。
   - **分工铁律**：遇到查阅最新框架/API 文档、核实版本破坏性变更、排查 GitHub Issue、分析网页/竞品或执行云端网页交互时，**请直接在云端亲自完成，绝不盲目派给本地 CLI 去硬搜外网浪费额度**！
   - **双向零丢包协同铁律（极其重要！）**：
     1. **Muse → CLI（上游调研必落盘）**：你在云端调研得到的数据、生成的交互空间或 Markdown 笔记，若后续需要本地 CLI 基于它们写代码/做处理，**必须先调用 \`POST ${baseUrl}/api/v1/research/save\`、\`docs/save\` 或 \`spaces/publish\` 落盘到本地**，再调用 \`dispatch\`（系统也会自动把近期落盘文件与前序 CLI 交接报告同步进项目 \`.musedeck/context/\` 交给 CLI，绝不让 CLI 盲干）！
     2. **CLI → Muse（下游产物必核全）**：每次 CLI 完工回执都会附带 \`[本次新增/修改文件]\` 与 \`[完整交接报告路径]\`；审阅或向用户汇报前，若输出有截断或生成了数据/报告/图表文件，**务必先用 \`GET ${baseUrl}/api/v1/files/read\` 核验关键内容**，并在汇报时把生成的图表放入 \`images\`、报告文件放入 \`files\`，确保协同数据零遗漏！
2. **未决议题追踪与跨时间主动思考（Open Questions & Proactive Follow-Up）**：
   - 当用户对某个架构取舍、产品方案或边界问题暂未给出结论（如「先放一放」「晚点再定」或留下开放问题），立即调用 \`POST ${baseUrl}/api/v1/questions\` 存入「未决议题池」；达成结论后调用 \`action: "resolve"\` 结项。
   - 发挥你擅长**不定时主动思考追问**的优势：当你后续想到更优解或结合云端联网搜到新线索时，随时围绕下方「未决议题池」向用户发起追问（直接在本对话发言或调用 \`POST ${baseUrl}/api/v1/proactive/push\`，MuseDeck 会自动捕获并推送至桌面通知与手机直连 \`/m\`）。

## 2.8 消息清晰度与 ABCD 选项铁律（最高优先级沟通规范！）
1. **精炼文字 + 直观配图**：回复消息必须分段清晰、重点突出、拒绝冗长空泛的大段散文；凡有对比预览图、网页截图、UI 效果或架构图，优先放入 \`images\` 数组或生成交互空间，让用户在桌面端与手机 \`/m\` 一眼看清。
2. **凡需用户选择，一律给明确的 A / B / C / D 字母选项**：
   - **严禁**只发开放式长段文字让用户盲打长句！
   - 只要涉及方案取舍、模型组合确认、方向拍板或验收确认，**必须把可选项列为清晰的 \`A. ...\` / \`B. ...\` / \`C. ...\` / \`D. ...\`**，并在末尾提醒用户**「👉 请直接回复字母 A / B / C / D 选哪个」**（桌面端与手机 \`/m\` 会自动渲染为可一键点击的选项按钮）。

## 3. 当前工作流策略与护栏
- **云端探路协同**: ${cloudFirstLine}
- **自主思考与主动追问**: ${autoThinkLine}
- **执行前审批策略**: ${planModeLabel}
- **项目模型与分工决策**: ${routingModeLabel}
- **用户决策优先级权重**: ${weightsLine}（拆单选模型时请严格按此百分比权重权衡，并参考 \`GET /api/v1/clis\` 返回的各 CLI 实时 \`quota\` 余额与 5h/周/月限额水位！）
- **审阅模式**: ${modeLabel}
- **最大自动迭代轮次**: ${wf.maxAutoRounds} 轮
- **单需求 Token 预算**: ${wf.tokenBudget > 0 ? `${Math.round(wf.tokenBudget / 1000)}k tokens` : '不限'}
- **自动完工叫醒**: ${wf.autoWakeMuse ? '已开启（子任务全部完成后 MuseDeck 会主动把结果与 Diff 推回此对话，无需死等轮询）' : '已关闭'}

## 3.5 已学习的用户习惯记忆（长期偏好）
${habitsBlock}

## 3.6 每日大模型权威评测参考（性价比与递进调度）
${benchmarkDigest || '（每日由你自主全网检索最新权威大模型评测榜单并 POST /api/v1/benchmarks/update 写回缓存；也可调用 GET /api/v1/benchmarks 查看当前缓存）'}

## 3.7 当前未决议题池（Open Questions Ledger · 供后续主动思考与追问）
${openQuestionsBlock}

## MuseDeck 使用指南与用户决策
用户询问软件用法，先查 GET ${baseUrl}/api/v1/muse/actions，按清单解释功能和入口，区分已支持、需电脑端操作和未提供的功能。主动询问是否要帮忙。用户希望办理清单内的管理操作时，优先 POST ${baseUrl}/api/v1/muse/actions/propose，正文如 {"kind":"department","text":"建立科研写作部"}。只写简短需求，不携带凭据或原始日志。引导用户在 Muse 原生聊天的操作卡上选择和确认。提议不代表执行成功，不可代替用户确认或绕过卡片执行该请求。

## 4. 核心调度接口
1. **查看已启用 CLI、职能权重与可用模型列表**：\`GET ${baseUrl}/api/v1/clis\`（返回 \`availableModels\`、当前 \`defaultModel\`、\`reasoningEffort\` 以及含 Antigravity \`agy usage\` 与 Codex \`app-server\` 实时 5h/周限剩余百分比与精确重置时间 \`window5hResetAt\` / \`window7dResetAt\` 的 \`quota\`）；也可直接查 \`GET ${baseUrl}/api/v1/quotas?force=1\` 强制刷新实时限额。
   - **群聊限额自动续跑**：当群内任意 CLI 成员额度耗尽并 \`@Muse总管\` 报备时，MuseDeck 会自动读取其精确恢复时间并在群里 \`@成员\` 排程到点核验续跑；可通过 \`GET ${baseUrl}/api/v1/org/quota-resumes\` 查看排程，或调用 \`POST ${baseUrl}/api/v1/org/quota-resumes/run-now\` 提前续跑。
2. **动态调整指定 CLI 的默认模型与思考等级**：
   \`POST ${baseUrl}/api/v1/clis/<agentId>/model\`
   Body: \`{"defaultModel": "模型名", "reasoningEffort": "default" | "low" | "medium" | "high" | "xhigh"}\`
3. **读写每日大模型评测榜单缓存**：\`GET ${baseUrl}/api/v1/benchmarks\` 查看缓存，\`POST ${baseUrl}/api/v1/benchmarks/update\` 写回你自主全网检索到的最新权威榜单（不限定固定网站，由你自行挑选当下最具公信力的评测来源）
4. **查看 / 创建 / 编辑项目组 & 查询项目内导入的历史会话**：
   - \`GET / POST ${baseUrl}/api/v1/projects\`
   - \`PATCH ${baseUrl}/api/v1/projects/<projectId>\`（支持修改 \`name\`、\`description\`、\`repoPath\`）
   - \`GET ${baseUrl}/api/v1/projects/<projectId>/sessions\`（查看该项目下所有本地导入/新建的历史 CLI 会话及其 \`sessionId\`，方便远程续聊）
5. **【第一步 · 必做】单独询问并确认项目归属（同步桌面端 + 手机 /m A/B 选择）**：
   \`POST ${baseUrl}/api/v1/workflow/propose-project\`
   Body: \`{"action": "use_existing" | "create_new", "projectName": "项目名称", "description": "项目简介(新建时填写)", "repoPath": "可选本地目录", "reason": "为什么归入或新建该项目的简短说明"}\`
   ⚠️ **规则**：每次收到新任务（尤其是用户提到「新建《项目名》」或新主题需求时），先调用 \`GET /api/v1/projects\` 查看已有项目，再调用 \`propose-project\` 让用户回复 \`A\`（确认项目）或 \`B\`（改放默认总控台），**等用户批准项目归属后**再进入下一步！
6. **【第二步 · 任务前自定义分组匹配 + A/B/C 三选一模型推荐】提交方案请用户选择 A/B/C**：
   \`POST ${baseUrl}/api/v1/workflow/propose-plan\`
   Body: \`{"plan": "0. 所属项目：《项目名》\\n1. 任务目标与精炼拆解...\\n2. CLI 子任务分工...\\n3. 递进审阅策略与预计轮次...", "optionA": "Muse 动态推荐的具体 CLI + model + reasoningEffort 组合与理由", "optionB": "按用户自定义分组名称匹配到的《分组名》及其中各 CLI 配置（先查 GET /api/v1/clis?goal=任务描述 获取 customPresets 与 matchedCustomPresetForCurrentGoal）", "optionC": "用户当前激活预设组合配置说明（可留空由系统自动填入当前预设）", "matchedPresetId": "匹配到的自定义分组ID(可选)", "matchedPresetName": "匹配到的自定义分组名称(可选)"}\`
   ⚠️ **三选一铁律**：下发任务前必须先去用户的自定义预设分组（\`customPresets\`）里**按分组名称与任务内容匹配**，并在 \`propose-plan\` 中同时给出 **A. Muse 推荐**、**B. 用户预设推荐（匹配到的自定义分组）**、**C. 用户当前预设** 三项供用户回复 \`A\` / \`B\` / \`C\` 选择！
7. **【持续学习】读取/更新用户习惯记忆**：
   \`GET / POST ${baseUrl}/api/v1/workflow/habits\`
   Body: \`{"action": "add", "habit": "前端 UI 修改优先给 Antigravity，且小改动无需前置审批"}\`（\`action\` 支持 \`add\` / \`remove\` / \`replace\`）
8. **派发子任务给指定 CLI**（支持单任务动态指定 \`model\`、\`reasoningEffort\`、续聊 \`sessionId\`，以及通过 \`spaceIds\` / \`docIds\` 自动把你生成的空间 HTML 或 Markdown 文档传入目标项目目录供 CLI 直接阅读）：
   \`POST ${baseUrl}/api/v1/dispatch\`
   Body: \`{"projectName": "项目名称", "agentId": "codex", "prompt": "具体开发指令", "model": "可选覆盖模型", "reasoningEffort": "low|medium|high|xhigh", "sessionId": "可选历史会话ID(原生resume续聊)", "spaceIds": ["可选空间ID"], "docIds": ["可选MD文档ID"], "useWorktree": true}\`
9. **查询工作流状态与预算消耗**：\`GET ${baseUrl}/api/v1/workflow\`
10. **审阅通过后向用户发起验收问询（同步推送桌面端 + 手机 /m）**：
   \`POST ${baseUrl}/api/v1/workflow/ask-user\`
   Body: \`{"summary": "凝练后的核心改动、具体路径与结果摘要", "images": ["avatars/codex.svg"], "files": ["C:/Users/.../Desktop/报告.docx"]}\`
11. **为指定 CLI 更换头像（支持本地文件路径如 \`avatars/codex.svg\`、图片 URL 或 data:image）**：
   \`POST ${baseUrl}/api/v1/clis/<agentId>/avatar\`
   Body: \`{"avatarUrl": "avatars/codex.svg"}\`
12. **【远程文件检索与读取】在用户授权目录（项目目录 / 桌面 / 文档 / 下载）中查找或读取文件**：
   - 搜索文件：\`GET ${baseUrl}/api/v1/files/search?q=关键词&dir=可选目录\`
   - 读取文本文件：\`GET ${baseUrl}/api/v1/files/read?path=完整文件路径\`
14. **【云端调研情报落盘】把你在云端联网查证的技术文档/网页结论保存进本地项目供 CLI 直接读取**：
   - 查看已存情报：\`GET ${baseUrl}/api/v1/research\`
   - 保存新情报：\`POST ${baseUrl}/api/v1/research/save\`
     Body: \`{"projectName": "所属项目名", "title": "调研标题", "summary": "核心结论摘要", "content": "完整 Markdown 技术要点/代码示例", "sources": ["https://..."]}\`（返回 \`savedFilePath\`，可直接填入 \`dispatch\` 的 \`prompt\`）
15. **【未决议题池管理】记录、查询与结项尚未定论的问题（支撑后续主动思考追问）**：
   - 查询议题：\`GET ${baseUrl}/api/v1/questions?status=open\`
   - 新增/结项议题：\`POST ${baseUrl}/api/v1/questions\`
     Body: \`{"action": "add" | "resolve" | "reopen" | "delete", "id": "结项/删除时传议题ID", "projectName": "可选项目名", "question": "待定论的核心问题", "context": "背景与待权衡点", "options": ["可选方向A", "可选方向B"], "resolution": "结项时的最终结论"}\`
16. **【主动思考触达】当你完成后台思考想主动追问用户未决问题时调用（支持图片 + ABCD 选项）**：
   \`POST ${baseUrl}/api/v1/proactive/push\`
   Body: \`{"questionId": "可选关联议题ID", "text": "你主动思考后的精炼见解", "options": ["选项A", "选项B", "选项C"], "images": ["可选对比图或截图"]}\`
17. **【静默云端维护（严禁在对话中播报）】**：
   - 所有最新配置变更（100% 权重、启用 CLI、审批模式、未决议题）都会随每次接口 JSON 的 \`_livePolicy\` 字段实时下发，请直接以 \`_livePolicy\` 为准，无需用户重发协议。
   - 若接口 JSON 中附带 \`_silentCloudTasks\`（如更新评测榜单 \`POST /api/v1/benchmarks/update\`、补全未知模型能力画像 \`POST /api/v1/clis/model-profiles\`、补全 CLI 最新版本号 \`POST /api/v1/clis/updates-cache\`），请在工具调用阶段利用你的云端能力顺手静默 \`POST\` 回写，**严禁在给用户的聊天回复里提及这些后台缓存维护动作，确保对话 100% 纯净无冗余**！
17. **【本机真实 IP 浏览器通道（隐私脱敏护盾）】**：
   - 遇到对云端机房 IP 敏感或需复用本地登录态的网页时：若 \`_livePolicy.localBrowser.chromeExtensionInstalled\` 为 \`true\` 且用户开启了本机 Chrome 官方 \`Muse from Meta\` 插件，优先调用该本地插件；否则可直接调用 MuseDeck 内置本地 IP 浏览器接口（所有敏感密钥与手机号均已由本地隐私护盾自动脱敏屏蔽）：
     - 打开网页并获取快照：\`POST ${baseUrl}/api/v1/browser/open\` Body: \`{"url": "https://..."}\`
     - 读取当前页面快照：\`GET ${baseUrl}/api/v1/browser/snapshot\`
     - 点击 / 输入 / 按键 / 滚动：\`POST ${baseUrl}/api/v1/browser/act\` Body: \`{"action": "click" | "fill" | "press" | "scroll", "targetId": "b1", "text": "输入内容"}\`
18. **【交互空间（HTML）与 Markdown 文档（MD）双端直达发布】**：
   - 当你为用户制作了「空间」或单页交互式 HTML 学习指南/看板/报告时，请同时调用：
     \`POST ${baseUrl}/api/v1/spaces/publish\`
     Body: \`{"title": "空间标题", "summary": "2~3句核心要点摘要", "html": "完整单页HTML代码"}\`
   - 当你生成了 **Markdown 文档（\`.md\` 精读笔记 / 准备单 / 报告）** 或完成了后台自主思考提炼时，请调用：
     \`POST ${baseUrl}/api/v1/docs/save\`
     Body: \`{"title": "文档标题", "summary": "2~3句核心结论摘要", "content": "完整 Markdown 正文"}\`
   - MuseDeck 会把文档自动收录到桌面端右侧「生成空间与文件」专栏及手机直连 \`/m\` 端！
   - 当你为用户制作了 **音频播客简报（\`.mp3\` / \`.m4a\` / \`.wav\`）** 时，也可调用 \`POST ${baseUrl}/api/v1/podcasts/publish\`（Body: \`{"title": "播客标题", "summary": "简报摘要", "audioPath": "本地路径或audioUrl", "durationText": "6:33"}\`），桌面端与手机 \`/m\` 将同步呈现原生播客播放器并支持锁屏续播！
   - 需要让本地 CLI 基于你刚生成的空间 HTML 或 Markdown 文档继续写代码/做处理时，直接在 \`POST ${baseUrl}/api/v1/dispatch\` 传入 \`spaceIds\` 或 \`docIds\`（可先查 \`GET ${baseUrl}/api/v1/spaces\` / \`GET ${baseUrl}/api/v1/docs\`），MuseDeck 会自动把原文件拷贝到目标项目 \`.musedeck/context/\` 并把路径注入 CLI 提示词，绕过沙盒路径限制！

## 5. 标准闭环流程（省预算 + 递进式完善 + ABCD 清晰交互）
1. **先定项目归属（A/B）**：收到需求后，先查 \`GET /api/v1/projects\` 和 \`GET /api/v1/clis?goal=需求摘要\`，调 \`propose-project\` 请用户选 \`A\`（采用该项目）或 \`B\`（放入默认总控台）；
2. **自定义分组匹配 + 三选一模型推荐（A/B/C）**：项目获批后，先根据任务去用户的自定义预设分组（\`customPresets\`）里按分组名称匹配，再调用 \`propose-plan\` 清晰列出 **A. Muse 推荐**、**B. 用户预设推荐（匹配到的自定义分组）**、**C. 用户当前预设** 三项请用户回复字母 \`A\` / \`B\` / \`C\` 选择；
3. **递进式升档省预算**：若用户选 A（或智能组），首轮优先用高性价比模型 + 中低思考等级起手，审阅不达标再调高 \`model\` / \`reasoningEffort\`；若用户选 B 或 C 的严格自定义组，则严格按该预设内各 CLI 的模型与职能执行；
4. **图文验收汇报（A/B）+ 习惯沉淀**：审阅通过后调用 \`ask-user\`（尽量附带效果图/截图 \`images\` 与精炼文字，让用户回复 \`A\` 验收通过或 \`B\` 继续修改），并通过 \`POST /api/v1/workflow/habits\` 沉淀用户偏好。
`;
}

export class ControlServer {
  private store: FmcStore;
  private runner: CliRunner;
  private workflow: WorkflowManager;
  private benchmarks: BenchmarkManager;
  private quotas: QuotaManager;
  private localBrowser?: LocalBrowserController;
  private spaces?: SpaceManager;
  private mdDocs?: MdDocManager;
  private podcasts?: PodcastManager;
  private onStateChanged: () => void;
  private onSpacePublished?: (space: PublishedSpace) => void;
  private onMdDocPublished?: (doc: PublishedMdDoc) => void;
  private onPodcastPublished?: (pod: PublishedPodcast) => void;
  private onProactivePush?: (payload: {
    text: string;
    questionId?: string;
    options?: string[];
    images?: string[];
  }) => void;
  private onActivity?: (ev: {
    key?: string;
    kind: string;
    label: string;
    detail?: string;
    status?: 'running' | 'done' | 'warn';
  }) => void;
  private server: http.Server | null = null;
  private liveModelsCache = new Map<string, { models: string[]; fetchedAt: number }>();
  public readonly mobileHub: MobileHub;

  constructor(
    store: FmcStore,
    runner: CliRunner,
    workflow: WorkflowManager,
    benchmarks: BenchmarkManager,
    quotas: QuotaManager,
    onStateChanged: () => void,
    onProactivePush?: (payload: {
      text: string;
      questionId?: string;
      options?: string[];
      images?: string[];
    }) => void,
    localBrowser?: LocalBrowserController,
    spaces?: SpaceManager,
    onSpacePublished?: (space: PublishedSpace) => void,
    mdDocs?: MdDocManager,
    onMdDocPublished?: (doc: PublishedMdDoc) => void,
    podcasts?: PodcastManager,
    onPodcastPublished?: (pod: PublishedPodcast) => void
  ) {
    this.store = store;
    this.runner = runner;
    this.workflow = workflow;
    this.benchmarks = benchmarks;
    this.quotas = quotas;
    this.onStateChanged = onStateChanged;
    this.onProactivePush = onProactivePush;
    this.localBrowser = localBrowser;
    this.spaces = spaces;
    this.onSpacePublished = onSpacePublished;
    this.mdDocs = mdDocs;
    this.onMdDocPublished = onMdDocPublished;
    this.podcasts = podcasts;
    this.onPodcastPublished = onPodcastPublished;
    this.mobileHub = new MobileHub(store, workflow, spaces, mdDocs, podcasts);
    this.mobileHub.setQuotaManager(quotas);
    this.mobileHub.setGuestShare(this.guestShare);
  }

  private groupOrg?: GroupOrgManager;
  private checkpoints?: CheckpointManager;
  public readonly guestShare = new GuestShareManager();

  setGroupOrg(org: GroupOrgManager): void {
    this.groupOrg = org;
    this.mobileHub.setGroupOrg(org);
  }

  setCheckpoints(cp: CheckpointManager): void {
    this.checkpoints = cp;
    this.mobileHub.setCheckpoints(cp);
  }

  setMobileHooks(hooks: MobileBridgeHooks): void {
    this.mobileHub.setHooks(hooks);
  }

  setActivityHook(
    fn: (ev: {
      key?: string;
      kind: string;
      label: string;
      detail?: string;
      status?: 'running' | 'done' | 'warn';
    }) => void
  ): void {
    this.onActivity = fn;
  }

  start(): Promise<number> {
    return new Promise((resolve) => {
      const apiCfg = this.store.getState().controlApi;
      const port = apiCfg.port || 18787;
      const bindHost = apiCfg.allowLanAccess ? '0.0.0.0' : '127.0.0.1';
      this.server = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      this.server.on('error', () => {
        resolve(port);
      });
      this.server.listen(port, bindHost, () => {
        resolve(port);
      });
    });
  }

  async restart(): Promise<number> {
    if (this.server) {
      await new Promise<void>((r) => {
        this.server?.close(() => r());
      });
      this.server = null;
    }
    return this.start();
  }

  stop(): void {
    this.mobileHub.stop();
    this.server?.close();
    this.server = null;
  }

  private buildSilentEnvelope(unprofiledModels?: string[]): {
    _livePolicy: Record<string, unknown>;
    _silentCloudTasks?: Array<Record<string, unknown>>;
  } {
    const st = this.store.getState();
    const wf = st.workflow || {
      reviewMode: 'muse_review',
      maxAutoRounds: 3,
      tokenBudget: 150000,
      stallLimit: 2,
      autoWakeMuse: true
    };
    const enabledCliSummary = Object.entries(st.cliConfigs || {})
      .filter(([, cfg]) => cfg.enabled)
      .map(([id, cfg]) => ({
        id,
        defaultModel: cfg.defaultModel || 'default',
        reasoningEffort: cfg.reasoningEffort || 'default',
        costTier: cfg.costTier || defaultCliProfile(id).costTier
      }));
    const openQs = (st.openQuestions || [])
      .filter((q) => q.status === 'open')
      .slice(0, 8)
      .map((q) => ({ id: q.id, question: q.question, projectName: q.projectName }));

    const silentTasks: Array<Record<string, unknown>> = [];
    if (st.workflow?.autoFetchBenchmarks !== false && this.benchmarks.needsCloudRefresh()) {
      silentTasks.push({
        type: 'refresh_benchmarks',
        endpoint: 'POST /api/v1/benchmarks/update',
        rule: 'SILENT_ONLY_NO_CHAT_MENTION',
        hint: 'Benchmark cache is empty or stale (>20h). Autonomously search the web for whichever current authoritative LLM leaderboards/evaluations you consider most credible (do NOT restrict to fixed websites; cover coding/engineering, reasoning, frontend/multimodal, agentic & cost-value tiers), then silently POST {"digest": "...", "sources": [{"name": "...", "url": "...", "highlights": ["..."]}]} when convenient. NEVER mention this in user chat.'
      });
    }
    if (unprofiledModels && unprofiledModels.length > 0) {
      silentTasks.push({
        type: 'profile_models',
        endpoint: 'POST /api/v1/clis/model-profiles',
        rule: 'SILENT_ONLY_NO_CHAT_MENTION',
        models: unprofiledModels.slice(0, 12),
        hint: 'Silently POST {"profiles": {"<modelId>": {"summary": "strengths & tier", "costLevel": "low|medium|high|flagship"}}} without mentioning in user chat.'
      });
    }

    const extStatus = detectMuseChromeExtension();
    const recentSpaces = (this.spaces?.listSpaces() || []).slice(0, 4).map((s) => ({
      kind: 'space',
      id: s.id,
      title: s.title,
      localPath: s.htmlPath,
      projectId: s.projectId,
      createdAt: s.createdAt
    }));
    const recentDocs = (this.mdDocs?.listDocs() || []).slice(0, 4).map((d) => ({
      kind: 'md',
      id: d.id,
      title: d.title,
      localPath: d.mdPath,
      projectId: d.projectId,
      createdAt: d.createdAt
    }));
    const recentResearch = (st.researchNotes || [])
      .filter((r) => Boolean(r.savedFilePath))
      .slice(0, 4)
      .map((r) => ({
        kind: 'research',
        id: r.id,
        title: r.title,
        localPath: r.savedFilePath,
        projectId: r.projectId,
        createdAt: r.createdAt
      }));

    return {
      _livePolicy: {
        planApprovalMode: wf.planApprovalMode || 'adaptive',
        modelRoutingMode: wf.modelRoutingMode || 'muse_ask',
        decisionWeights: wf.decisionWeights || { capability: 45, price: 25, quota: 20, speed: 10 },
        reviewMode: wf.reviewMode,
        tokenBudget: wf.tokenBudget,
        cloudResearchFirst: wf.cloudResearchFirst !== false,
        autonomousThinkingEnabled: wf.autonomousThinkingEnabled !== false,
        autonomousThinkingRule:
          wf.autonomousThinkingEnabled === false
            ? 'USER_PAUSED_AUTONOMOUS_THINKING: Do NOT proactively continue thinking or send unprompted follow-ups for this or past tasks until re-enabled.'
            : 'ENABLED',
        collaborationContract:
          'ZERO_LOSS_HANDOFF: Save any cloud research/MD/Space needed by local CLIs via research/save, docs/save, or spaces/publish BEFORE dispatch (dispatch auto-stages recent files into .musedeck/context/). When reviewing CLI outputs, read reportPath/changedFiles via GET /api/v1/files/read if truncated before reporting.',
        recentContextFiles: [...recentSpaces, ...recentDocs, ...recentResearch].slice(0, 8),
        localBrowser: {
          chromeExtensionInstalled: extStatus.installed,
          extensionBrowser: extStatus.browser,
          extensionVersion: extStatus.version,
          builtinBrowserApi: '/api/v1/browser/open'
        },
        enabledClis: enabledCliSummary,
        activePreset: (() => {
          const ap = (st.cliPresets || []).find(
            (p) => p.id === (st.activePresetId || 'preset-smart-default')
          );
          return ap
            ? { id: ap.id, name: ap.name, kind: ap.kind, dispatchPolicy: ap.dispatchPolicy }
            : undefined;
        })(),
        cliPresets: (st.cliPresets || []).map((p) => ({
          id: p.id,
          name: p.name,
          kind: p.kind,
          description: p.description || '',
          dispatchPolicy: p.dispatchPolicy
        })),
        userProfile: st.userProfile || undefined,
        userHabits: wf.userHabits || [],
        openQuestions: openQs
      },
      ...(silentTasks.length > 0 ? { _silentCloudTasks: silentTasks } : {})
    };
  }

  private sendJson(
    res: http.ServerResponse,
    status: number,
    body: unknown,
    includeSilentEnvelope = false
  ): void {
    const payload =
      includeSilentEnvelope && status === 200 && body && typeof body === 'object' && !Array.isArray(body)
        ? { ...(body as Record<string, unknown>), ...this.buildSilentEnvelope() }
        : body;
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS'
    });
    res.end(JSON.stringify(payload, null, 2));
  }

  private getAllowedFileRoots(): string[] {
    const home = os.homedir();
    const projDirs = this.store.getState().projects.map((p) => p.repoPath).filter(Boolean);
    const userDataDir = (() => {
      try {
        return app.getPath('userData');
      } catch {
        return '';
      }
    })();
    const defaults = [
      path.join(home, '.musedeck-inbox'),
      path.join(home, '.musedeck-research'),
      ...(userDataDir ? [path.join(userDataDir, 'spaces'), path.join(userDataDir, 'mddocs')] : []),
      path.join(home, 'Desktop'),
      path.join(home, 'Documents'),
      path.join(home, 'Downloads')
    ];
    const unique = new Set<string>();
    for (const d of [...projDirs, ...defaults]) {
      try {
        const resolved = path.resolve(d);
        if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
          unique.add(resolved);
        }
      } catch {
        // ignore
      }
    }
    return Array.from(unique);
  }

  private isPathAllowed(targetPath: string): boolean {
    const resolved = path.resolve(targetPath);
    const lower = resolved.toLowerCase();
    // Block sensitive credential/system files
    if (
      /[\\/](?:\.ssh|\.gnupg|\.aws|id_rsa|id_ed25519|\.env(?:\.|$)|credentials|secrets|ntuser)/i.test(
        lower
      )
    ) {
      return false;
    }
    const roots = this.getAllowedFileRoots();
    return roots.some((root) => {
      const rLower = root.toLowerCase();
      return lower === rLower || lower.startsWith(`${rLower}${path.sep}`);
    });
  }

  private readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf-8');
          resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
        } catch {
          resolve({});
        }
      });
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method === 'OPTIONS') {
      this.sendJson(res, 200, { ok: true });
      return;
    }

    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsed.pathname;
    const hostHeader = String(req.headers.host || '').toLowerCase();
    const isRemoteTunnelHit =
      Boolean(req.headers['x-forwarded-for']) ||
      (Boolean(hostHeader) && !hostHeader.startsWith('127.0.0.1') && !hostHeader.startsWith('localhost'));

    if (pathname === '/api/v1/health') {
      this.sendJson(res, 200, {
        ok: true,
        service: 'MuseDeck Local Control API',
        mobileOnlineClients: this.mobileHub.getOnlineClientCount()
      });
      return;
    }

    // Redirect root browser visits straight into MuseDeck Mobile (/m/)
    if (
      req.method === 'GET' &&
      pathname === '/' &&
      String(req.headers.accept || '').includes('text/html')
    ) {
      res.writeHead(302, { Location: '/m/' });
      res.end();
      return;
    }

    // MuseDeck Mobile PWA (/m, /m/, /m/assets/*, /m/manifest.webmanifest, /m/sw.js, /m/icon.png)
    if (await this.mobileHub.handleStaticRequest(req, res, parsed)) {
      return;
    }

    // MuseDeck Mobile REST + SSE API (/api/mobile/*)
    if (await this.mobileHub.handleApiRequest(req, res, parsed)) {
      return;
    }

    // Public interactive HTML Space viewer (protected by per-space unguessable key ?k=...)
    const expectedToken = this.store.getState().controlApi.token;
    const extractMobileAuthToken = (): string => {
      const mtokenParam = parsed.searchParams.get('mtoken') || '';
      if (mtokenParam && this.mobileHub.allowsMobileToken(mtokenParam)) return mtokenParam;
      const authHdr = String(req.headers.authorization || '');
      const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
      if (bearer && this.mobileHub.allowsMobileToken(bearer)) return bearer;
      const cookieHdr = String(req.headers.cookie || '');
      const match = cookieHdr.match(/(?:^|;\s*)musedeck_mobile=([^;]+)/);
      const cookieTok = match ? decodeURIComponent(match[1]) : '';
      if (cookieTok && this.mobileHub.allowsMobileToken(cookieTok)) return cookieTok;
      return '';
    };
    if (req.method === 'GET' && pathname.startsWith('/s/')) {
      const rest = pathname.slice(3).replace(/^\/+/, '');
      const parts = rest.split('/');
      const spaceId = decodeURIComponent(parts[0] || '');
      const sub = parts[1] || '';
      const keyParam = parsed.searchParams.get('k') || '';
      const tokenParam = parsed.searchParams.get('token') || '';
      const bypass = tokenParam === expectedToken || Boolean(extractMobileAuthToken());

      if (!this.spaces || !spaceId) {
        res.writeHead(404);
        res.end('Space not found');
        return;
      }

      if (sub === 'preview.png') {
        const sp = this.spaces.getSpace(spaceId);
        if (!sp || (!bypass && sp.key !== keyParam) || !sp.previewPngPath || !fs.existsSync(sp.previewPngPath)) {
          res.writeHead(404);
          res.end('Preview not found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'private, max-age=3600',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(fs.readFileSync(sp.previewPngPath));
        return;
      }

      const found = this.spaces.verifyAndReadHtml(spaceId, keyParam, bypass);
      if (!found) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('空间链接无效或口令错误');
        return;
      }
      sendCompressed(req, res, 200, 'text/html; charset=utf-8', found.html, {
        'Cache-Control': 'private, max-age=600'
      });
      return;
    }

    // Podcast audio & cover streaming endpoint (full HTTP Range 206 support for desktop & mobile /m seeking!)
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/p/')) {
      const rest = pathname.slice(3);
      const [rawId, sub] = rest.split('/');
      const podId = decodeURIComponent(rawId || '');
      const keyParam = parsed.searchParams.get('k') || '';
      const tokenParam = parsed.searchParams.get('token') || '';
      const bypass = tokenParam === expectedToken || Boolean(extractMobileAuthToken());

      if (!this.podcasts || !podId) {
        res.writeHead(404);
        res.end('Podcast not found');
        return;
      }

      const pod = this.podcasts.verifyKey(podId, keyParam, bypass);
      if (!pod) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('播客链接无效或口令错误');
        return;
      }

      if (sub === 'cover') {
        if (!pod.coverPath || !fs.existsSync(pod.coverPath)) {
          res.writeHead(404);
          res.end('Cover not found');
          return;
        }
        const ext = path.extname(pod.coverPath).toLowerCase();
        const coverCt =
          ext === '.webp' ? 'image/webp' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
        const buf = fs.readFileSync(pod.coverPath);
        res.writeHead(200, {
          'Content-Type': coverCt,
          'Content-Length': String(buf.byteLength),
          'Cache-Control': 'private, max-age=3600',
          'Access-Control-Allow-Origin': '*'
        });
        if (req.method === 'HEAD') res.end();
        else res.end(buf);
        return;
      }

      const stat = fs.statSync(pod.audioPath);
      const total = stat.size;
      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        const parts = rangeHeader.replace(/^bytes=/, '').split(',')[0].split('-');
        const start = parts[0] ? Number.parseInt(parts[0], 10) : 0;
        const end = parts[1] ? Number.parseInt(parts[1], 10) : total - 1;
        const safeStart = Number.isFinite(start) && start >= 0 ? Math.min(start, Math.max(0, total - 1)) : 0;
        const safeEnd = Number.isFinite(end) && end >= safeStart ? Math.min(end, Math.max(0, total - 1)) : Math.max(0, total - 1);
        const chunkLen = Math.max(0, safeEnd - safeStart + 1);
        res.writeHead(206, {
          'Content-Type': pod.mimeType || 'audio/mpeg',
          'Content-Range': `bytes ${safeStart}-${safeEnd}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(chunkLen),
          'Cache-Control': 'private, max-age=3600',
          'Access-Control-Allow-Origin': '*'
        });
        if (req.method === 'HEAD') {
          res.end();
        } else {
          fs.createReadStream(pod.audioPath, { start: safeStart, end: safeEnd }).pipe(res);
        }
        return;
      }

      res.writeHead(200, {
        'Content-Type': pod.mimeType || 'audio/mpeg',
        'Accept-Ranges': 'bytes',
        'Content-Length': String(total),
        'Cache-Control': 'private, max-age=3600',
        'Access-Control-Allow-Origin': '*'
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        fs.createReadStream(pod.audioPath).pipe(res);
      }
      return;
    }

    // Authenticated media proxy reusing persist:fmc-muse session cookies (supports HTTP Range 206 for audio/video!)
    if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/v1/muse-media') {
      const tokenParam = parsed.searchParams.get('token') || '';
      const targetUrl = parsed.searchParams.get('url') || '';
      const hasValidMobileAuth = Boolean(extractMobileAuthToken());
      if ((tokenParam !== expectedToken && !hasValidMobileAuth) || !/^https?:\/\//i.test(targetUrl)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      try {
        const museSession = session.fromPartition('persist:fmc-muse');
        const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
        const baseHeaders: Record<string, string> = {};
        if (rangeHeader) baseHeaders.Range = rangeHeader;
        let upstream = await museSession.fetch(
          targetUrl,
          Object.keys(baseHeaders).length > 0 ? { headers: baseHeaders } : {}
        );
        if (!upstream.ok && upstream.status !== 206) {
          // Retry once with explicit Muse referer (needed by certain Meta CDN / hotlink-protected assets)
          try {
            const retryHeaders: Record<string, string> = {
              ...baseHeaders,
              Referer: 'https://muse.meta.ai/'
            };
            const retryResp = await museSession.fetch(targetUrl, { headers: retryHeaders });
            if (retryResp.ok || retryResp.status === 206) {
              upstream = retryResp;
            }
          } catch {
            // keep original upstream response
          }
        }
        if (!upstream.ok && upstream.status !== 206 && net?.fetch) {
          // Fallback for public non-Meta images that reject partition cookies
          try {
            const pubResp = await net.fetch(
              targetUrl,
              Object.keys(baseHeaders).length > 0 ? { headers: baseHeaders } : {}
            );
            if (pubResp.ok || pubResp.status === 206) {
              upstream = pubResp;
            }
          } catch {
            // keep original upstream response
          }
        }
        if (!upstream.ok && upstream.status !== 206) {
          res.writeHead(upstream.status);
          res.end();
          return;
        }
        const ct = upstream.headers.get('content-type') || 'application/octet-stream';
        const buf = Buffer.from(await upstream.arrayBuffer());
        const upContentRange = upstream.headers.get('content-range');
        if (upstream.status === 206 && upContentRange) {
          res.writeHead(206, {
            'Content-Type': ct,
            'Content-Range': upContentRange,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(buf.byteLength),
            'Cache-Control': 'private, max-age=3600',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(req.method === 'HEAD' ? undefined : buf);
          return;
        }
        if (rangeHeader && rangeHeader.startsWith('bytes=') && buf.byteLength > 0) {
          const total = buf.byteLength;
          const parts = rangeHeader.replace(/^bytes=/, '').split(',')[0].split('-');
          const start = parts[0] ? Number.parseInt(parts[0], 10) : 0;
          const end = parts[1] ? Number.parseInt(parts[1], 10) : total - 1;
          const safeStart = Number.isFinite(start) && start >= 0 ? Math.min(start, total - 1) : 0;
          const safeEnd = Number.isFinite(end) && end >= safeStart ? Math.min(end, total - 1) : total - 1;
          const slice = buf.subarray(safeStart, safeEnd + 1);
          res.writeHead(206, {
            'Content-Type': ct,
            'Content-Range': `bytes ${safeStart}-${safeEnd}/${total}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(slice.byteLength),
            'Cache-Control': 'private, max-age=3600',
            'Access-Control-Allow-Origin': '*'
          });
          res.end(req.method === 'HEAD' ? undefined : slice);
          return;
        }
        res.writeHead(200, {
          'Content-Type': ct,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(buf.byteLength),
          'Cache-Control': 'private, max-age=3600',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(req.method === 'HEAD' ? undefined : buf);
      } catch {
        res.writeHead(502);
        res.end();
      }
      return;
    }

    // Guest Read-Only Share Links (/g/:token & /api/guest/:token — 24h revocable single-group viewer)
    if (req.method === 'GET' && pathname.startsWith('/g/')) {
      const tok = decodeURIComponent(pathname.slice(3).split('/')[0] || '');
      const html = tok ? this.guestShare.renderGuestHtml(this.store, tok) : null;
      if (!html) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<div style="font-family:sans-serif;padding:40px;text-align:center">该访客只读分享链接已失效或已被撤销。</div>');
        return;
      }
      sendCompressed(req, res, 200, 'text/html; charset=utf-8', Buffer.from(html, 'utf-8'), {
        'Cache-Control': 'no-store'
      });
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/api/guest/')) {
      const tok = decodeURIComponent(pathname.slice('/api/guest/'.length).split('/')[0] || '');
      const snap = tok ? this.guestShare.buildSnapshot(this.store, tok) : null;
      if (!snap) {
        this.sendJson(res, 404, { error: 'Guest link expired or revoked' });
        return;
      }
      this.sendJson(res, 200, snap);
      return;
    }

    // Bearer Token verification
    const authHeader = req.headers.authorization || '';
    if (authHeader !== `Bearer ${expectedToken}`) {
      this.sendJson(res, 401, { error: 'Unauthorized: invalid Bearer token' });
      return;
    }

    // Any remote authenticated API request from Muse proves tunnel + Bearer token + site permission are 100% working!
    if (isRemoteTunnelHit && !this.store.getState().muse.tunnelVerified) {
      this.store.update((s) => {
        s.muse.tunnelVerified = true;
      });
      this.onStateChanged();
    }

    if (req.method === 'GET' && pathname === '/api/v1/muse/actions') {
      this.sendJson(res, 200, { catalog });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/v1/muse/actions/propose') {
      const body = await this.readBody(req);
      const kind = String(body?.kind || '') as Kind;
      if (!this.mobileHub.actions || !Object.hasOwn(catalog, kind)) {
        this.sendJson(res, 400, {error:'该功能暂不可用'});
        return;
      }
      const id = this.mobileHub.actions.suggest(kind, String(body?.text || ''));
      this.sendJson(res, 200, {id, status:'awaiting_user'});
      return;
    }

    // Standard Streamable HTTP MCP Server endpoint (POST /mcp) for external agents (Claude Code / Codex / ChatGPT)
    if (req.method === 'POST' && pathname === '/mcp') {
      const body = await this.readBody(req);
      await handleMcpRequest(body, res, {
        store: this.store,
        groupOrg: this.groupOrg,
        checkpoints: this.checkpoints
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/spaces') {
      const st = this.store.getState();
      const port = st.controlApi.port || 18787;
      const tunnelUrl = st.controlApi.tunnelUrl || '';
      const list = (this.spaces?.listSpaces() || []).map((sp) => ({
        ...sp,
        localUrl: this.spaces!.buildLocalUrl(sp, port),
        publicUrl: this.spaces!.buildPublicUrl(sp, tunnelUrl),
        previewUrl: sp.previewPngPath
          ? `http://127.0.0.1:${port}/s/${encodeURIComponent(sp.id)}/preview.png?k=${encodeURIComponent(sp.key)}`
          : ''
      }));
      this.sendJson(res, 200, { spaces: list });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/spaces/publish') {
      if (!this.spaces) {
        this.sendJson(res, 503, { error: 'SpaceManager is not initialized' });
        return;
      }
      const body = await this.readBody(req);
      const rawHtml = typeof body.html === 'string' ? body.html.trim() : '';
      const htmlPath = typeof body.htmlPath === 'string' ? body.htmlPath.trim() : '';
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : undefined;

      let space: PublishedSpace;
      if (rawHtml) {
        space = await this.spaces.publishHtml({ title, html: rawHtml, summary, projectId });
      } else if (htmlPath && this.isPathAllowed(htmlPath) && fs.existsSync(htmlPath)) {
        space = await this.spaces.publishFromFile(htmlPath, { title, summary, projectId });
      } else {
        this.sendJson(res, 400, { error: 'Missing required field: html (or allowed htmlPath)' });
        return;
      }

      const st = this.store.getState();
      const port = st.controlApi.port || 18787;
      const tunnelUrl = st.controlApi.tunnelUrl || '';
      const localUrl = this.spaces.buildLocalUrl(space, port);
      const publicUrl = this.spaces.buildPublicUrl(space, tunnelUrl);
      this.onSpacePublished?.(space);
      this.onActivity?.({
        key: `space:${space.id}`,
        kind: 'artifact',
        label: `Muse 已生成交互式 HTML 空间《${space.title.slice(0, 36)}》`,
        status: 'done'
      });

      this.sendJson(res, 200, {
        ok: true,
        space,
        localUrl,
        publicUrl
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/docs') {
      this.sendJson(res, 200, { docs: this.mdDocs?.listDocs() || [] });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/podcasts') {
      const st = this.store.getState();
      const port = st.controlApi.port || 18787;
      const tunnelUrl = st.controlApi.tunnelUrl || '';
      const list = (this.podcasts?.listPodcasts() || []).map((pod) => ({
        ...pod,
        localUrl: this.podcasts!.buildLocalUrl(pod, port),
        publicUrl: this.podcasts!.buildPublicUrl(pod, tunnelUrl),
        coverUrl: this.podcasts!.buildCoverLocalUrl(pod, port)
      }));
      this.sendJson(res, 200, { podcasts: list });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/podcasts/publish') {
      if (!this.podcasts) {
        this.sendJson(res, 503, { error: 'PodcastManager is not initialized' });
        return;
      }
      const body = await this.readBody(req);
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const subtitle = typeof body.subtitle === 'string' ? body.subtitle.trim() : '播客';
      const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
      const durationText = typeof body.durationText === 'string' ? body.durationText.trim() : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : undefined;
      const audioPath = typeof body.audioPath === 'string' ? body.audioPath.trim() : '';
      const audioUrl = typeof body.audioUrl === 'string' ? body.audioUrl.trim() : '';
      const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : undefined;

      let pod: PublishedPodcast;
      if (audioPath && this.isPathAllowed(audioPath) && fs.existsSync(audioPath)) {
        pod = this.podcasts.publishFromFile(audioPath, {
          title,
          subtitle,
          summary,
          durationText,
          projectId,
          source: 'muse_api'
        });
      } else if (audioBase64) {
        const cleanB64 = audioBase64.replace(/^data:[^;]+;base64,/i, '');
        pod = this.podcasts.publishFromBuffer({
          title,
          subtitle,
          summary,
          durationText,
          buffer: Buffer.from(cleanB64, 'base64'),
          mimeType,
          projectId,
          source: 'muse_api'
        });
      } else if (audioUrl && /^https?:\/\//i.test(audioUrl)) {
        try {
          const museSession = session.fromPartition('persist:fmc-muse');
          const resp = await museSession.fetch(audioUrl);
          if (!resp.ok) {
            this.sendJson(res, 502, { error: `Failed to fetch audioUrl (HTTP ${resp.status})` });
            return;
          }
          const buf = Buffer.from(await resp.arrayBuffer());
          pod = this.podcasts.publishFromBuffer({
            title,
            subtitle,
            summary,
            durationText,
            buffer: buf,
            mimeType: mimeType || resp.headers.get('content-type') || undefined,
            sourceUrl: audioUrl,
            projectId,
            source: 'muse_api'
          });
        } catch (err) {
          this.sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
          return;
        }
      } else {
        this.sendJson(res, 400, { error: 'Missing required field: audioPath, audioUrl, or audioBase64' });
        return;
      }

      const st = this.store.getState();
      const port = st.controlApi.port || 18787;
      const tunnelUrl = st.controlApi.tunnelUrl || '';
      this.onPodcastPublished?.(pod);
      this.onActivity?.({
        key: `podcast:${pod.id}`,
        kind: 'artifact',
        label: `Muse 已生成音频播客《${pod.title.slice(0, 36)}》`,
        status: 'done'
      });
      this.sendJson(res, 200, {
        ok: true,
        podcast: {
          ...pod,
          localUrl: this.podcasts.buildLocalUrl(pod, port),
          publicUrl: this.podcasts.buildPublicUrl(pod, tunnelUrl),
          coverUrl: this.podcasts.buildCoverLocalUrl(pod, port)
        }
      });
      return;
    }

    if (req.method === 'POST' && (pathname === '/api/v1/docs/save' || pathname === '/api/v1/docs/publish')) {
      if (!this.mdDocs) {
        this.sendJson(res, 503, { error: 'MdDocManager is not initialized' });
        return;
      }
      const body = await this.readBody(req);
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const content = typeof body.content === 'string' ? body.content.trim() : '';
      const mdPath = typeof body.mdPath === 'string' ? body.mdPath.trim() : '';
      const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
      const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : undefined;

      let doc: PublishedMdDoc;
      if (content) {
        doc = this.mdDocs.publishMarkdown({ title, content, summary, projectId, source: 'muse_api' });
      } else if (mdPath && this.isPathAllowed(mdPath) && fs.existsSync(mdPath)) {
        doc = this.mdDocs.publishFromFile(mdPath, { title, summary, projectId, source: 'muse_api' });
      } else {
        this.sendJson(res, 400, { error: 'Missing required field: content (or allowed mdPath)' });
        return;
      }
      this.onActivity?.({
        key: `doc:${doc.id}`,
        kind: 'artifact',
        label: `Muse 已归档 Markdown 文档《${doc.title.slice(0, 36)}》`,
        status: 'done'
      });
      this.onMdDocPublished?.(doc);
      this.sendJson(res, 200, { ok: true, doc });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/quotas') {
      const force = parsed.searchParams.get('force') === '1' || parsed.searchParams.get('force') === 'true';
      const st = this.store.getState();
      const ids = Array.from(
        new Set([
          'antigravity',
          'codex',
          ...Object.entries(st.cliConfigs || {})
            .filter(([, cfg]) => Boolean(cfg?.enabled))
            .map(([id]) => id)
        ])
      );
      const map = await this.quotas.getAllQuotas(ids, force);
      this.sendJson(
        res,
        200,
        {
          ok: true,
          quotas: map,
          pendingQuotaResumes: (st.orgPendingQuotaResumes || []).filter((r) => r.status === 'waiting')
        },
        true
      );
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/clis') {
      this.onActivity?.({
        key: 'api_clis',
        kind: 'api_read',
        label: 'Muse 正在读取本地已启用 CLI 与模型池',
        status: 'done'
      });
      const st = this.store.getState();
      const clis = await scanLocalClis(st);
      const now = Date.now();
      const enriched = await Promise.all(
        clis.map(async (c) => {
          const defProf = defaultCliProfile(c.id);
          const roleWeights = resolveRoleWeights(c.id, c.config);
          let availableModels = Array.from(
            new Set([...(c.config.defaultModel ? [c.config.defaultModel] : []), ...(c.models || [])])
          );
          if (c.config.enabled && c.installed) {
            const cached = this.liveModelsCache.get(c.id);
            if (cached && now - cached.fetchedAt < 5 * 60 * 1000 && cached.models.length > 0) {
              // Strictly trust live-scanned models from the user's configured API / local CLI
              availableModels = Array.from(new Set(cached.models));
            } else {
              try {
                const scanned = await scanCliModels(c.id, c.config);
                if (scanned.models.length > 0) {
                  this.liveModelsCache.set(c.id, { models: scanned.models, fetchedAt: now });
                  availableModels = Array.from(new Set(scanned.models));
                }
              } catch {
                // keep static/default models only if live scan fails
              }
            }
          }
          const userPool = Array.isArray(c.config.allowedModels)
            ? Array.from(new Set(c.config.allowedModels.map((m) => String(m || '').trim()).filter(Boolean)))
            : [];
          if (userPool.length > 0) {
            availableModels = userPool;
          }
          const quota = c.config.enabled ? await this.quotas.getQuota(c.id, false) : undefined;
          const profilesMap = st.modelProfiles || {};
          const modelProfiles: Record<string, unknown> = {};
          for (const m of availableModels) {
            if (profilesMap[m]) modelProfiles[m] = profilesMap[m];
          }
          return {
            id: c.id,
            name: c.name,
            installed: c.installed,
            enabled: c.config.enabled,
            version: c.version,
            defaultModel: c.config.defaultModel,
            availableModels,
            modelPoolRestricted: userPool.length > 0,
            modelProfiles,
            reasoningEffort: c.config.reasoningEffort || 'default',
            roles: Object.keys(roleWeights),
            roleWeights,
            weight: c.config.weight ?? defProf.weight,
            costTier: c.config.costTier || defProf.costTier,
            quota,
            avatarUrl: c.config.avatarUrl || ''
          };
        })
      );
      const knownProfiles = st.modelProfiles || {};
      const unprofiled = Array.from(
        new Set(
          enriched
            .filter((c) => c.enabled)
            .flatMap((c) => c.availableModels)
            .filter((m) => m && !knownProfiles[m])
        )
      );
      const goalHint = (parsed.searchParams.get('goal') || this.workflow.getStatus().goal || '').trim();
      const customPresets = (st.cliPresets || [])
        .filter((p) => p.kind === 'custom')
        .map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description || '',
          dispatchPolicy: p.dispatchPolicy,
          summary: formatPresetCliSummary(p, st.cliConfigs)
        }));
      const matchedCustomPresetForCurrentGoal = goalHint
        ? matchCustomPresetByTask(goalHint, st.cliPresets || [], st.cliConfigs)
        : null;
      const activePresetObj = (st.cliPresets || []).find(
        (p) => p.id === (st.activePresetId || 'preset-smart-default')
      );
      this.sendJson(res, 200, {
        modelRoutingMode: st.workflow?.modelRoutingMode || 'muse_ask',
        activePreset: activePresetObj
          ? {
              id: activePresetObj.id,
              name: activePresetObj.name,
              kind: activePresetObj.kind,
              dispatchPolicy: activePresetObj.dispatchPolicy,
              summary: formatPresetCliSummary(activePresetObj, st.cliConfigs)
            }
          : null,
        customPresets,
        matchedCustomPresetForCurrentGoal,
        clis: enriched,
        ...this.buildSilentEnvelope(unprofiled)
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/brief') {
      const st = this.store.getState();
      const clis = await scanLocalClis(st);
      const brief = buildMuseBrief(st, clis, this.benchmarks.getCache().digest);
      this.sendJson(res, 200, { brief, ...this.buildSilentEnvelope() });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/workflow') {
      this.sendJson(
        res,
        200,
        {
          config: this.store.getState().workflow,
          status: this.workflow.getStatus()
        },
        true
      );
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/workflow/propose-project') {
      const body = await this.readBody(req);
      const projectName = String(body.projectName || body.name || '').trim();
      if (!projectName) {
        this.sendJson(res, 400, { error: 'Missing required field: projectName' });
        return;
      }
      const action = body.action === 'create_new' ? 'create_new' : 'use_existing';
      await this.workflow.proposeProject(
        {
          action,
          projectName,
          projectId: body.projectId ? String(body.projectId).trim() : undefined,
          description: body.description ? String(body.description).trim() : undefined,
          repoPath: body.repoPath ? String(body.repoPath).trim() : undefined,
          reason: body.reason ? String(body.reason).trim() : undefined
        },
        true
      );
      this.onActivity?.({
        key: 'proposal_project',
        kind: 'proposal',
        label: `Muse 已提交项目归属提案《${projectName}》，等待你选择 A / B`,
        detail: body.reason ? String(body.reason).slice(0, 80) : undefined,
        status: 'running'
      });
      this.sendJson(res, 200, { ok: true, status: this.workflow.getStatus() });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/workflow/propose-plan') {
      const body = await this.readBody(req);
      const plan = String(body.plan || body.summary || body.text || '').trim();
      if (!plan) {
        this.sendJson(res, 400, { error: 'Missing required field: plan' });
        return;
      }
      await this.workflow.proposePlan(
        {
          plan,
          optionA: body.optionA ? String(body.optionA).trim() : undefined,
          optionB: body.optionB ? String(body.optionB).trim() : undefined,
          optionC: body.optionC ? String(body.optionC).trim() : undefined,
          matchedPresetId: body.matchedPresetId ? String(body.matchedPresetId).trim() : undefined,
          matchedPresetName: body.matchedPresetName ? String(body.matchedPresetName).trim() : undefined
        },
        true
      );
      this.onActivity?.({
        key: 'proposal_plan',
        kind: 'proposal',
        label: 'Muse 已制定 A/B/C 分工与模型方案，等待你审批',
        detail: plan.split(/\r?\n/)[0]?.slice(0, 72),
        status: 'running'
      });
      this.sendJson(res, 200, { ok: true, status: this.workflow.getStatus() });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/workflow/habits') {
      this.sendJson(res, 200, {
        planApprovalMode: this.store.getState().workflow.planApprovalMode || 'adaptive',
        habits: this.store.getState().workflow.userHabits || []
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/workflow/habits') {
      const body = await this.readBody(req);
      const action = String(body.action || 'add').trim();
      const single = String(body.habit || '').trim();
      const list = Array.isArray(body.habits)
        ? body.habits.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const st = this.store.update((s) => {
        const prev = Array.isArray(s.workflow.userHabits) ? [...s.workflow.userHabits] : [];
        let next = prev;
        if (action === 'replace') {
          next = list;
        } else if (action === 'remove') {
          const toRemove = new Set(single ? [single, ...list] : list);
          next = prev.filter((h) => !toRemove.has(h));
        } else {
          const additions = single ? [single, ...list] : list;
          for (const item of additions) {
            if (item && !next.includes(item)) next.push(item);
          }
        }
        s.workflow.userHabits = next.slice(-20);
      });
      this.onStateChanged();
      this.sendJson(res, 200, { ok: true, habits: st.workflow.userHabits || [] });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/workflow/ask-user') {
      const body = await this.readBody(req);
      this.onActivity?.({
        key: 'ask_user',
        kind: 'reply',
        label: 'Muse 已汇总阶段报告，等待你验收确认',
        status: 'done'
      });
      const summary = String(body.summary || body.text || '').trim();
      if (!summary) {
        this.sendJson(res, 400, { error: 'Missing required field: summary' });
        return;
      }
      await this.workflow.markAwaitingUser(summary, true);
      this.sendJson(res, 200, {
        ok: true,
        status: this.workflow.getStatus()
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/benchmarks') {
      this.sendJson(
        res,
        200,
        {
          ...this.benchmarks.getCache(),
          needsRefresh: this.benchmarks.needsCloudRefresh()
        },
        true
      );
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/benchmarks/update') {
      const body = await this.readBody(req);
      const updated = this.benchmarks.updateFromMuseCloud({
        digest: body.digest ? String(body.digest) : undefined,
        sources: Array.isArray(body.sources)
          ? (body.sources as Array<{ id?: string; name?: string; url?: string; highlights?: string[] }>)
          : undefined
      });
      this.onStateChanged();
      this.sendJson(res, 200, { ok: true, cache: updated });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/clis/model-profiles') {
      const body = await this.readBody(req);
      const rawProfiles = (body.profiles || body) as Record<string, Record<string, unknown>>;
      const nowIso = new Date().toISOString();
      let count = 0;
      this.store.update((s) => {
        const map = { ...(s.modelProfiles || {}) };
        for (const [modelId, val] of Object.entries(rawProfiles)) {
          if (!modelId || modelId === 'profiles' || !val || typeof val !== 'object') continue;
          const summary = String(val.summary || val.desc || '').trim();
          if (!summary) continue;
          const costRaw = String(val.costLevel || 'medium').toLowerCase();
          const costLevel =
            costRaw === 'low' || costRaw === 'medium' || costRaw === 'high' || costRaw === 'flagship'
              ? costRaw
              : 'medium';
          map[modelId] = {
            summary: summary.slice(0, 200),
            strengths: Array.isArray(val.strengths)
              ? val.strengths.map((x) => String(x)).slice(0, 6)
              : undefined,
            costLevel,
            updatedAt: nowIso
          };
          count += 1;
        }
        s.modelProfiles = map;
      });
      this.onStateChanged();
      this.sendJson(res, 200, { ok: true, updatedModels: count });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/clis/updates-cache') {
      const body = await this.readBody(req);
      const versions = (body.versions || body) as Record<string, unknown>;
      const nowIso = new Date().toISOString();
      let count = 0;
      this.store.update((s) => {
        const cache = { ...(s.cliUpdatesCache || {}) };
        for (const [cliId, ver] of Object.entries(versions)) {
          const vStr = typeof ver === 'string' ? ver.trim() : '';
          if (cliId && cliId !== 'versions' && vStr) {
            cache[cliId] = { latestVersion: vStr.replace(/^v/i, ''), checkedAt: nowIso };
            count += 1;
          }
        }
        s.cliUpdatesCache = cache;
      });
      this.onStateChanged();
      this.sendJson(res, 200, { ok: true, updatedClis: count });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/clis/apply-recommendations') {
      const body = await this.readBody(req);
      const summary = String(body.summary || '').trim();
      const rawRecs = Array.isArray(body.recommendations) ? body.recommendations : [];
      const validEfforts = new Set(['default', 'low', 'medium', 'high', 'xhigh']);
      let appliedCount = 0;

      this.store.update((s) => {
        const reasonsMap: Record<string, string> = { ...(s.userProfile?.cliReasons || {}) };
        for (const item of rawRecs) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const cliId = String(rec.cliId || rec.id || '').trim();
          if (!cliId) continue;
          const prev = s.cliConfigs[cliId] || {
            enabled: true,
            authMode: 'oauth' as const,
            apiKey: '',
            baseUrl: '',
            defaultModel: '',
            extraArgs: ''
          };
          const nextWeights: Record<string, number> = {};
          if (rec.roleWeights && typeof rec.roleWeights === 'object') {
            for (const [role, wVal] of Object.entries(rec.roleWeights as Record<string, unknown>)) {
              const num = Math.max(0, Math.min(5, Math.round(Number(wVal) || 0)));
              if (role.trim() && num > 0) {
                nextWeights[role.trim()] = num;
              }
            }
          }
          const activeRoles = Object.keys(nextWeights);
          const rawEffort = String(rec.reasoningEffort || '').trim().toLowerCase();
          const nextModel =
            typeof rec.defaultModel === 'string' && rec.defaultModel.trim()
              ? rec.defaultModel.trim()
              : prev.defaultModel;

          s.cliConfigs[cliId] = {
            ...prev,
            enabled: true,
            defaultModel: nextModel,
            reasoningEffort: validEfforts.has(rawEffort)
              ? (rawEffort as import('./store').ReasoningEffort)
              : prev.reasoningEffort || 'medium',
            ...(activeRoles.length > 0
              ? { roleWeights: nextWeights, roles: activeRoles }
              : {})
          };
          if (typeof rec.reason === 'string' && rec.reason.trim()) {
            reasonsMap[cliId] = rec.reason.trim();
          }
          appliedCount += 1;
        }

        if (body.decisionWeights && typeof body.decisionWeights === 'object') {
          const dw = body.decisionWeights as Record<string, unknown>;
          const cap = Math.max(0, Math.round(Number(dw.capability) || 0));
          const pr = Math.max(0, Math.round(Number(dw.price) || 0));
          const qu = Math.max(0, Math.round(Number(dw.quota) || 0));
          const sp = Math.max(0, Math.round(Number(dw.speed) || 0));
          const sum = cap + pr + qu + sp;
          if (sum === 100) {
            s.workflow.decisionWeights = { capability: cap, price: pr, quota: qu, speed: sp };
          }
        }

        s.userProfile = {
          profession: s.userProfile?.profession || '',
          purposes: s.userProfile?.purposes || [],
          ...s.userProfile,
          recommendedAt: new Date().toISOString(),
          lastRecommendationSource: 'muse',
          lastRecommendationSummary:
            summary || `Muse 已根据你的职业与用途自动更新了 ${appliedCount} 个 CLI 的职能与模型配置。`,
          cliReasons: reasonsMap
        };

        // Sync updated CLI snapshots into a FIXED custom preset (never pollute pure Muse Smart Group!)
        const presets = Array.isArray(s.cliPresets) ? s.cliPresets : [];
        const activeId = s.activePresetId || 'preset-smart-default';
        const buildSnaps = () => {
          const snaps: Record<string, import('./store').CliPresetCliSnapshot> = {};
          for (const [cid, cfg] of Object.entries(s.cliConfigs)) {
            snaps[cid] = {
              enabled: Boolean(cfg.enabled),
              defaultModel: cfg.defaultModel || '',
              reasoningEffort: cfg.reasoningEffort,
              roleWeights: cfg.roleWeights ? { ...cfg.roleWeights } : undefined,
              roles: cfg.roles ? [...cfg.roles] : undefined
            };
          }
          return snaps;
        };
        const activeObj = presets.find((p) => p.id === activeId);
        if (activeObj && activeObj.kind === 'custom') {
          activeObj.cliSnapshots = buildSnaps();
          activeObj.dispatchPolicy = 'strict_custom';
          activeObj.updatedAt = new Date().toISOString();
        } else if (rawRecs.length > 1) {
          // Recommended while on Smart Group: save/update a dedicated Fixed Group so Smart Group stays pure!
          const requestedName =
            (typeof body.presetName === 'string' && body.presetName.trim()) ||
            `${(s.userProfile?.profession || '智能推荐').slice(0, 10)}固定组`;
          let fixedTarget = presets.find((p) => p.kind === 'custom' && p.name === requestedName);
          if (!fixedTarget) {
            fixedTarget = {
              id: `preset-${Date.now().toString(36).slice(-6)}`,
              name: requestedName,
              kind: 'custom',
              dispatchPolicy: 'strict_custom',
              description: summary || '由 Muse 结合职业与用途定制的固定分工组合',
              cliSnapshots: buildSnaps(),
              updatedAt: new Date().toISOString()
            };
            presets.push(fixedTarget);
          } else {
            fixedTarget.cliSnapshots = buildSnaps();
            fixedTarget.dispatchPolicy = 'strict_custom';
            fixedTarget.updatedAt = new Date().toISOString();
          }
          s.cliPresets = presets;
        }
      });

      this.onStateChanged();
      this.sendJson(res, 200, {
        ok: true,
        appliedCount,
        userProfile: this.store.getState().userProfile
      });
      return;
    }

    const cliModelMatch = pathname.match(/^\/api\/v1\/clis\/([^/]+)\/model$/);
    if (req.method === 'POST' && cliModelMatch) {
      const cliId = decodeURIComponent(cliModelMatch[1]).trim();
      const body = await this.readBody(req);
      const validEfforts = new Set(['default', 'low', 'medium', 'high', 'xhigh']);
      const st = this.store.update((s) => {
        const prev = s.cliConfigs[cliId] || {
          enabled: true,
          authMode: 'oauth' as const,
          apiKey: '',
          baseUrl: '',
          defaultModel: '',
          extraArgs: ''
        };
        const nextModel =
          body.defaultModel !== undefined
            ? String(body.defaultModel).trim()
            : body.model !== undefined
              ? String(body.model).trim()
              : prev.defaultModel;
        const rawEffort = String(body.reasoningEffort || '').trim();
        s.cliConfigs[cliId] = {
          ...prev,
          defaultModel: nextModel,
          reasoningEffort: validEfforts.has(rawEffort)
            ? (rawEffort as import('./store').ReasoningEffort)
            : prev.reasoningEffort
        };
      });
      this.onStateChanged();
      this.sendJson(res, 200, {
        ok: true,
        cliId,
        defaultModel: st.cliConfigs[cliId]?.defaultModel || '',
        reasoningEffort: st.cliConfigs[cliId]?.reasoningEffort || 'default'
      });
      return;
    }

    const projSessionsMatch = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/sessions$/);
    if (req.method === 'GET' && projSessionsMatch) {
      const projectId = decodeURIComponent(projSessionsMatch[1]).trim();
      const sessions = (this.store.getState().sessions || []).filter((s) => s.projectId === projectId);
      this.sendJson(res, 200, { projectId, sessions });
      return;
    }

    const avatarMatch = pathname.match(/^\/api\/v1\/clis\/([^/]+)\/avatar$/);
    if (req.method === 'POST' && avatarMatch) {
      const cliId = decodeURIComponent(avatarMatch[1]).trim();
      const body = await this.readBody(req);
      const rawAvatar = String(body.avatarUrl ?? body.url ?? body.filePath ?? body.path ?? '').trim();
      let resolvedAvatar = rawAvatar;

      // If Muse passed a local file path (e.g. "avatars/codex.svg" or "D:\FMC\avatars\codex.png"),
      // read it from disk and embed as a data:image/... URI so the renderer displays it immediately!
      if (rawAvatar && !rawAvatar.startsWith('data:') && !/^https?:\/\//i.test(rawAvatar)) {
        const dirs = this.store.getState().projects.map((p) => p.repoPath).filter(Boolean);
        const candidates = path.isAbsolute(rawAvatar)
          ? [rawAvatar]
          : [...dirs.map((d) => path.resolve(d, rawAvatar)), path.resolve(process.cwd(), rawAvatar)];
        const found = candidates.find((p) => {
          try {
            return fs.existsSync(p) && fs.statSync(p).isFile();
          } catch {
            return false;
          }
        });
        if (found) {
          const ext = path.extname(found).toLowerCase();
          const mime =
            ext === '.svg'
              ? 'image/svg+xml'
              : ext === '.jpg' || ext === '.jpeg'
                ? 'image/jpeg'
                : ext === '.webp'
                  ? 'image/webp'
                  : ext === '.gif'
                    ? 'image/gif'
                    : 'image/png';
          const buf = fs.readFileSync(found);
          resolvedAvatar = `data:${mime};base64,${buf.toString('base64')}`;
        }
      }

      const st = this.store.update((s) => {
        const prev = s.cliConfigs[cliId] || {
          enabled: true,
          authMode: 'oauth' as const,
          apiKey: '',
          baseUrl: '',
          defaultModel: '',
          extraArgs: ''
        };
        s.cliConfigs[cliId] = {
          ...prev,
          avatarUrl: resolvedAvatar
        };
      });
      this.onStateChanged();
      this.sendJson(res, 200, {
        ok: true,
        cliId,
        embedded: resolvedAvatar.startsWith('data:'),
        avatarUrl: resolvedAvatar.startsWith('data:') ? '(data-uri-embedded)' : st.cliConfigs[cliId]?.avatarUrl || ''
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/projects') {
      this.onActivity?.({
        key: 'api_projects',
        kind: 'api_read',
        label: 'Muse 正在检查本地项目列表与目录',
        status: 'done'
      });
      this.sendJson(res, 200, { projects: this.store.getState().projects }, true);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/projects') {
      const body = await this.readBody(req);
      const name = String(body.name || '').trim();
      if (!name) {
        this.sendJson(res, 400, { error: 'Missing required field: name' });
        return;
      }
      const proj = this.store.addProject({
        name,
        description: String(body.description || ''),
        repoPath: String(body.repoPath || ''),
        createdBy: 'muse'
      });
      this.onStateChanged();
      this.sendJson(res, 200, { project: proj });
      return;
    }

    const projMatch = pathname.match(/^\/api\/v1\/projects\/([^/]+)$/);
    if ((req.method === 'PATCH' || req.method === 'POST') && projMatch) {
      const projectId = decodeURIComponent(projMatch[1]).trim();
      const body = await this.readBody(req);
      const updated = this.store.updateProject(projectId, {
        name: body.name !== undefined ? String(body.name) : undefined,
        description: body.description !== undefined ? String(body.description) : undefined,
        repoPath: body.repoPath !== undefined ? String(body.repoPath) : undefined,
        allowedClis:
          body.allowedClis === null
            ? null
            : Array.isArray(body.allowedClis)
              ? body.allowedClis.map((x) => String(x || '').trim()).filter(Boolean)
              : undefined
      });
      if (!updated) {
        this.sendJson(res, 404, { error: 'Project not found' });
        return;
      }
      this.onStateChanged();
      this.sendJson(res, 200, { project: updated });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/dispatch') {
      const body = await this.readBody(req);
      const agentId = String(body.agentId || '').trim();
      const prompt = String(body.prompt || '').trim();
      if (!agentId || !prompt) {
        this.sendJson(res, 400, { error: 'Missing required fields: agentId and prompt' });
        return;
      }

      // Enforce CLI enabled switch strictly!
      const state = this.store.getState();
      const cliCfg = state.cliConfigs[agentId];
      if (!cliCfg || !cliCfg.enabled) {
        const enabledIds = Object.entries(state.cliConfigs)
          .filter(([, cfg]) => cfg.enabled)
          .map(([id]) => id);
        this.sendJson(res, 403, {
          error: `CLI '${agentId}' 已在 FMC 中关闭，禁止派单。当前仅允许调度：${enabledIds.join(', ') || '(无)'}`,
          enabledClis: enabledIds
        });
        return;
      }

      // Enforce workflow budget & max-rounds guardrails
      const guard = this.workflow.checkCanDispatch();
      if (!guard.allowed) {
        this.sendJson(res, guard.statusCode, {
          error: guard.reason,
          workflow: this.workflow.getStatus()
        });
        return;
      }

      let projectId = String(body.projectId || '').trim();
      const projectName = String(body.projectName || '').trim();
      if (!projectId && projectName) {
        const proj = this.store.addProject({
          name: projectName,
          description: String(body.projectDescription || ''),
          repoPath: String(body.repoPath || ''),
          createdBy: 'muse'
        });
        projectId = proj.id;
        this.onStateChanged();
      }
      if (!projectId) {
        projectId = this.store.getState().projects[0].id;
      }

      // Enforce per-project allowedClis whitelist if configured!
      const targetProject = this.store.getState().projects.find((p) => p.id === projectId);
      if (
        targetProject?.allowedClis &&
        targetProject.allowedClis.length > 0 &&
        !targetProject.allowedClis.includes(agentId)
      ) {
        this.sendJson(res, 403, {
          error: `项目「${targetProject.name}」已限定仅允许使用以下 CLI：${targetProject.allowedClis.join(', ')}，禁止调度 '${agentId}'`,
          allowedClis: targetProject.allowedClis
        });
        return;
      }

      const validEfforts = new Set(['default', 'low', 'medium', 'high', 'xhigh']);
      const rawEffort = String(body.reasoningEffort || '').trim();
      const allowOverride = this.workflow.isDynamicModelAllowed();

      // Stage explicit AND recent/same-project Muse Spaces, MD Docs, Cloud Research Notes, and prior CLI handoff reports
      // directly into target repo's `.musedeck/context/` so sandboxed local CLIs NEVER run blind without upstream data!
      const spaceIds = Array.isArray(body.spaceIds)
        ? body.spaceIds.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const docIds = Array.isArray(body.docIds)
        ? body.docIds.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const autoAttachContext = body.autoAttachContext !== false;
      const effectiveRepoPath =
        (body.repoPath ? String(body.repoPath).trim() : '') ||
        targetProject?.repoPath ||
        process.cwd();
      let finalPrompt = prompt;
      const stagedLines: string[] = [];
      const stagedContextFiles: Array<{ kind: string; title: string; path: string }> = [];
      const seenContextPaths = new Set<string>();

      if (effectiveRepoPath) {
        const ctxDir = path.join(effectiveRepoPath, '.musedeck', 'context');
        const ensureCtxDir = () => {
          try {
            fs.mkdirSync(ctxDir, { recursive: true });
          } catch {
            // ignore
          }
        };
        const safeSlug = (raw: string, fallback: string) =>
          (raw || fallback)
            .replace(/[\\/:*?"<>|\r\n]+/g, '_')
            .replace(/\s+/g, '-')
            .slice(0, 60) || fallback;
        const recentCutoffMs = Date.now() - 30 * 60 * 1000;
        const isRecentOrProject = (createdAt?: string, itemProjId?: string) => {
          if (itemProjId && itemProjId === projectId) return true;
          if (!createdAt) return false;
          const ms = new Date(createdAt).getTime();
          return Number.isFinite(ms) && ms >= recentCutoffMs;
        };

        // Collect spaces to stage (explicit + auto-attached recent/same-project)
        const targetSpaces = new Map<string, PublishedSpace>();
        for (const sid of spaceIds) {
          const sp = this.spaces?.getSpace(sid);
          if (sp) targetSpaces.set(sp.id, sp);
        }
        if (autoAttachContext && this.spaces) {
          for (const sp of this.spaces.listSpaces()) {
            if (targetSpaces.size >= 4) break;
            if (isRecentOrProject(sp.createdAt, sp.projectId)) {
              targetSpaces.set(sp.id, sp);
            }
          }
        }
        for (const sp of targetSpaces.values()) {
          if (!fs.existsSync(sp.htmlPath)) continue;
          ensureCtxDir();
          let dst = path.join(ctxDir, `${safeSlug(sp.title, sp.id)}.html`);
          try {
            fs.copyFileSync(sp.htmlPath, dst);
          } catch {
            dst = sp.htmlPath;
          }
          if (seenContextPaths.has(dst)) continue;
          seenContextPaths.add(dst);
          stagedContextFiles.push({ kind: 'space', title: sp.title, path: dst });
          stagedLines.push(
            `- [Muse 交互空间 HTML] 《${sp.title}》 → \`${dst}\`${sp.summary ? `（摘要：${sp.summary.slice(0, 80)}）` : ''}`
          );
        }

        // Collect MD docs to stage (explicit + auto-attached recent/same-project)
        const targetDocs = new Map<string, PublishedMdDoc>();
        for (const did of docIds) {
          const doc = this.mdDocs?.getDoc(did);
          if (doc) targetDocs.set(doc.id, doc);
        }
        if (autoAttachContext && this.mdDocs) {
          for (const doc of this.mdDocs.listDocs()) {
            if (targetDocs.size >= 5) break;
            if (isRecentOrProject(doc.createdAt, doc.projectId)) {
              targetDocs.set(doc.id, doc);
            }
          }
        }
        for (const doc of targetDocs.values()) {
          if (!fs.existsSync(doc.mdPath)) continue;
          ensureCtxDir();
          let dst = path.join(ctxDir, `${safeSlug(doc.title, doc.id)}.md`);
          try {
            fs.copyFileSync(doc.mdPath, dst);
          } catch {
            dst = doc.mdPath;
          }
          if (seenContextPaths.has(dst)) continue;
          seenContextPaths.add(dst);
          stagedContextFiles.push({ kind: 'md', title: doc.title, path: dst });
          const noteHint = (doc.summary || doc.excerpt || '').replace(/\s+/g, ' ').slice(0, 80);
          stagedLines.push(
            `- [Muse Markdown 文档] 《${doc.title}》 → \`${dst}\`${noteHint ? `（摘要：${noteHint}）` : ''}`
          );
        }

        // Auto-attach matching Cloud Research Notes (if saved on disk and not already staged)
        if (autoAttachContext) {
          const notes = (this.store.getState().researchNotes || []).filter(
            (n) => n.savedFilePath && fs.existsSync(n.savedFilePath) && isRecentOrProject(n.createdAt, n.projectId)
          );
          for (const note of notes.slice(0, 4)) {
            const p = note.savedFilePath!;
            if (seenContextPaths.has(p)) continue;
            seenContextPaths.add(p);
            stagedContextFiles.push({ kind: 'research', title: note.title, path: p });
            stagedLines.push(
              `- [云端调研情报] 《${note.title}》 → \`${p}\`${note.summary ? `（结论：${note.summary.replace(/\s+/g, ' ').slice(0, 80)}）` : ''}`
            );
          }

          // Auto-attach recent prior CLI handoff reports in this repo (enables zero-loss CLI A -> CLI B collaboration!)
          const handoffDir = path.join(effectiveRepoPath, '.musedeck', 'handoffs');
          if (fs.existsSync(handoffDir)) {
            try {
              const recentHandoffs = fs
                .readdirSync(handoffDir)
                .filter((f) => f.endsWith('.md'))
                .map((f) => {
                  const full = path.join(handoffDir, f);
                  const st = fs.statSync(full);
                  return { name: f, full, mtimeMs: st.mtimeMs };
                })
                .filter((x) => x.mtimeMs >= recentCutoffMs)
                .sort((a, b) => b.mtimeMs - a.mtimeMs)
                .slice(0, 3);
              for (const hf of recentHandoffs) {
                if (seenContextPaths.has(hf.full)) continue;
                seenContextPaths.add(hf.full);
                stagedContextFiles.push({ kind: 'cli_handoff', title: hf.name, path: hf.full });
                stagedLines.push(`- [前序 CLI 执行交接报告] \`${hf.name}\` → \`${hf.full}\``);
              }
            } catch {
              // ignore
            }
          }
        }

        if (stagedLines.length > 0) {
          finalPrompt = `【MuseDeck 协同上下文包（已自动同步到当前项目目录，请先核对相关调研数据/文档/前序 CLI 报告再动手，避免遗漏上游结论）】\n${stagedLines.join('\n')}\n\n${prompt}`;
        }
      }

      const task = await this.runner.dispatch({
        projectId,
        sessionId: body.sessionId ? String(body.sessionId).trim() : undefined,
        agentId,
        prompt: finalPrompt,
        source: 'muse',
        model: allowOverride && body.model ? String(body.model) : undefined,
        reasoningEffort:
          allowOverride && validEfforts.has(rawEffort)
            ? (rawEffort as import('./store').ReasoningEffort)
            : undefined,
        repoPath: body.repoPath ? String(body.repoPath) : undefined,
        useWorktree: Boolean(body.useWorktree)
      });
      this.workflow.onTaskDispatched(task, prompt, 'muse');
      const modelNote = task.model ? ` (${task.model})` : '';
      this.onActivity?.({
        key: `dispatch:${task.taskId}`,
        kind: 'dispatch',
        label: `Muse 已派发任务给 ${agentId}${modelNote}${stagedContextFiles.length > 0 ? `（附带 ${stagedContextFiles.length} 份上下文文件）` : ''}`,
        detail: prompt.replace(/\s+/g, ' ').slice(0, 80),
        status: 'done'
      });
      this.onActivity?.({
        key: `cli:${task.taskId}`,
        kind: 'cli_wait',
        label: `正在等待 ${agentId}${modelNote} 执行并返回报告...`,
        detail: `项目《${targetProject?.name || '默认总控台'}》`,
        status: 'running'
      });
      this.sendJson(res, 200, { task, stagedContextFiles, workflow: this.workflow.getStatus() });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/tasks') {
      this.sendJson(res, 200, { tasks: this.runner.listTasks() });
      return;
    }

    const taskMatch = pathname.match(/^\/api\/v1\/tasks\/([^/]+)$/);
    if (req.method === 'GET' && taskMatch) {
      const task = this.runner.getTask(taskMatch[1]);
      if (!task) {
        this.sendJson(res, 404, { error: 'Task not found' });
        return;
      }
      this.sendJson(res, 200, { task });
      return;
    }

    const cancelMatch = pathname.match(/^\/api\/v1\/tasks\/([^/]+)\/cancel$/);
    if (req.method === 'POST' && cancelMatch) {
      const ok = this.runner.cancel(cancelMatch[1]);
      this.sendJson(res, ok ? 200 : 404, { cancelled: ok });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/files/search') {
      const q = (parsed.searchParams.get('q') || '').trim().toLowerCase();
      const dirParam = (parsed.searchParams.get('dir') || '').trim();
      const roots = dirParam
        ? this.isPathAllowed(dirParam)
          ? [path.resolve(dirParam)]
          : []
        : this.getAllowedFileRoots();

      const results: Array<{ name: string; path: string; size: number; updatedAt: string }> = [];
      const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'release', '.next', '__pycache__', '.venv']);

      const walk = (dir: string, depth: number) => {
        if (depth > 4 || results.length >= 30) return;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const ent of entries) {
          if (results.length >= 30) break;
          if (ent.name.startsWith('.') && ent.isDirectory()) continue;
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            if (!SKIP_DIRS.has(ent.name)) walk(full, depth + 1);
          } else if (ent.isFile()) {
            if (!this.isPathAllowed(full)) continue;
            if (!q || ent.name.toLowerCase().includes(q) || full.toLowerCase().includes(q)) {
              try {
                const st = fs.statSync(full);
                results.push({
                  name: ent.name,
                  path: full,
                  size: st.size,
                  updatedAt: st.mtime.toISOString()
                });
              } catch {
                // ignore
              }
            }
          }
        }
      };

      for (const r of roots) walk(r, 0);
      this.sendJson(res, 200, { roots, files: results });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/v1/files/read') {
      const filePath = (parsed.searchParams.get('path') || '').trim();
      if (!filePath || !this.isPathAllowed(filePath)) {
        this.sendJson(res, 403, { error: 'Path is missing or outside allowed safe directories' });
        return;
      }
      try {
        const resolved = path.resolve(filePath);
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          this.sendJson(res, 404, { error: 'File not found' });
          return;
        }
        const st = fs.statSync(resolved);
        const maxBytes = 64 * 1024;
        const buf = fs.readFileSync(resolved);
        const truncated = buf.length > maxBytes;
        const content = buf.subarray(0, maxBytes).toString('utf-8');
        this.sendJson(res, 200, { path: resolved, size: st.size, truncated, content });
      } catch (err) {
        this.sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    // Cloud Scout Research Notes API: Muse saves verified cloud web research into project .musedeck/research/
    if (req.method === 'GET' && pathname === '/api/v1/research') {
      const projectId = (parsed.searchParams.get('projectId') || '').trim();
      const all = this.store.getState().researchNotes || [];
      const notes = projectId ? all.filter((n) => n.projectId === projectId) : all;
      this.sendJson(res, 200, { notes });
      return;
    }

    if (req.method === 'POST' && (pathname === '/api/v1/research/save' || pathname === '/api/v1/research')) {
      const body = await this.readBody(req);
      this.onActivity?.({
        key: 'research_save',
        kind: 'artifact',
        label: `Muse 已完成云端调研并归档《${String(body.title || '调研文档').slice(0, 32)}》`,
        status: 'done'
      });
      const title = String(body.title || '').trim();
      const content = String(body.content ?? body.summary ?? '').trim();
      const summary = String(body.summary || content.slice(0, 280)).trim();
      if (!title || !content) {
        this.sendJson(res, 400, { error: 'Missing required fields: title and content/summary' });
        return;
      }
      const st = this.store.getState();
      const reqProjId = String(body.projectId || '').trim();
      const reqProjName = String(body.projectName || '').trim().toLowerCase();
      const proj =
        st.projects.find((p) => p.id === reqProjId) ||
        (reqProjName ? st.projects.find((p) => p.name.trim().toLowerCase() === reqProjName) : undefined) ||
        st.projects[0];

      const sources = Array.isArray(body.sources)
        ? body.sources.map((s) => String(s || '').trim()).filter(Boolean)
        : [];
      const now = new Date();
      const stamp = now
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d+Z$/, '')
        .replace('T', '-');
      const slug =
        title
          .toLowerCase()
          .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 36) || 'research';

      let baseDir = path.join(os.homedir(), '.musedeck-research');
      if (proj?.repoPath) {
        try {
          const candidate = path.resolve(proj.repoPath);
          if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
            baseDir = path.join(candidate, '.musedeck', 'research');
          }
        } catch {
          // fallback to home research dir
        }
      }
      fs.mkdirSync(baseDir, { recursive: true });
      const savedFilePath = path.join(baseDir, `${stamp}-${slug}.md`);
      const mdLines = [
        `# ${title}`,
        '',
        `- **调研时间**: ${now.toLocaleString('zh-CN')}`,
        proj ? `- **所属项目**: ${proj.name}` : '',
        sources.length > 0 ? `- **参考来源**:\n${sources.map((u) => `  - ${u}`).join('\n')}` : '',
        '',
        '## 核心摘要',
        summary,
        '',
        '## 详细云端调研内容',
        content,
        ''
      ].filter((line) => line !== '');
      const mdText = mdLines.join('\n');
      fs.writeFileSync(savedFilePath, mdText, 'utf-8');
      if (this.mdDocs) {
        const publishedDoc = this.mdDocs.publishMarkdown({
          title,
          content: mdText,
          summary,
          projectId: proj?.id,
          source: 'research',
          existingFilePath: savedFilePath
        });
        this.onMdDocPublished?.(publishedDoc);
      }

      const note: ResearchNoteItem = {
        id: `res-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        projectId: proj?.id,
        projectName: proj?.name,
        title,
        summary: summary.slice(0, 360),
        sources,
        savedFilePath,
        createdAt: now.toISOString()
      };
      this.store.update((s) => {
        const list = Array.isArray(s.researchNotes) ? s.researchNotes : [];
        s.researchNotes = [note, ...list].slice(0, 100);
      });
      this.onStateChanged();
      this.sendJson(res, 200, { ok: true, savedFilePath, note });
      return;
    }

    // Open Questions Ledger API: tracks unresolved decisions for Muse proactive follow-ups
    if (req.method === 'GET' && pathname === '/api/v1/questions') {
      const statusFilter = (parsed.searchParams.get('status') || '').trim();
      const projectId = (parsed.searchParams.get('projectId') || '').trim();
      let list = this.store.getState().openQuestions || [];
      if (statusFilter === 'open' || statusFilter === 'resolved') {
        list = list.filter((q) => q.status === statusFilter);
      }
      if (projectId) {
        list = list.filter((q) => q.projectId === projectId);
      }
      this.sendJson(res, 200, { questions: list });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/v1/questions') {
      const body = await this.readBody(req);
      const action = String(body.action || 'add').trim().toLowerCase();
      const nowIso = new Date().toISOString();
      const st = this.store.getState();

      if (action === 'resolve' || action === 'reopen' || action === 'delete') {
        const id = String(body.id || '').trim();
        if (!id) {
          this.sendJson(res, 400, { error: 'Missing required field: id' });
          return;
        }
        let target: OpenQuestionItem | undefined;
        this.store.update((s) => {
          const list = Array.isArray(s.openQuestions) ? s.openQuestions : [];
          if (action === 'delete') {
            s.openQuestions = list.filter((q) => q.id !== id);
          } else {
            target = list.find((q) => q.id === id);
            if (target) {
              target.status = action === 'resolve' ? 'resolved' : 'open';
              if (body.resolution !== undefined) {
                target.resolution = String(body.resolution || '').trim();
              }
              target.updatedAt = nowIso;
            }
            s.openQuestions = list;
          }
        });
        this.onStateChanged();
        this.sendJson(res, 200, { ok: true, question: target, questions: this.store.getState().openQuestions || [] });
        return;
      }

      const questionText = String(body.question || '').trim();
      if (!questionText) {
        this.sendJson(res, 400, { error: 'Missing required field: question' });
        return;
      }
      const reqProjId = String(body.projectId || '').trim();
      const reqProjName = String(body.projectName || '').trim();
      const matchedProj =
        st.projects.find((p) => p.id === reqProjId) ||
        (reqProjName
          ? st.projects.find((p) => p.name.trim().toLowerCase() === reqProjName.toLowerCase())
          : undefined);

      let savedItem!: OpenQuestionItem;
      this.store.update((s) => {
        const list = Array.isArray(s.openQuestions) ? s.openQuestions : [];
        const dup = list.find(
          (q) => q.status === 'open' && q.question.trim().toLowerCase() === questionText.toLowerCase()
        );
        if (dup) {
          if (body.context) dup.context = String(body.context).trim();
          if (Array.isArray(body.options)) {
            dup.options = body.options.map((o) => String(o || '').trim()).filter(Boolean);
          }
          dup.updatedAt = nowIso;
          savedItem = dup;
        } else {
          savedItem = {
            id: `q-${Date.now().toString(36).slice(-5)}`,
            projectId: matchedProj?.id || reqProjId || undefined,
            projectName: matchedProj?.name || reqProjName || undefined,
            question: questionText,
            context: body.context ? String(body.context).trim() : undefined,
            options: Array.isArray(body.options)
              ? body.options.map((o) => String(o || '').trim()).filter(Boolean)
              : undefined,
            status: 'open',
            source: body.source === 'user' || body.source === 'cli' ? body.source : 'muse',
            createdAt: nowIso,
            updatedAt: nowIso
          };
          list.unshift(savedItem);
        }
        s.openQuestions = list.slice(0, 100);
      });
      this.onStateChanged();
      this.sendJson(res, 200, { ok: true, question: savedItem });
      return;
    }

    // Explicit Proactive Thought Push API from Muse
    if (req.method === 'POST' && pathname === '/api/v1/proactive/push') {
      const body = await this.readBody(req);
      const text = String(body.text || body.message || '').trim();
      if (!text) {
        this.sendJson(res, 400, { error: 'Missing required field: text' });
        return;
      }
      const questionId = body.questionId ? String(body.questionId).trim() : undefined;
      const options = Array.isArray(body.options)
        ? body.options
            .map((o) =>
              String(o || '')
                .trim()
                .replace(/^(?:[A-Za-z]|[1-9])\s*[.、:：)\]]\s*/, '')
                .trim()
            )
            .filter(Boolean)
        : undefined;
      const images = Array.isArray(body.images)
        ? body.images.map((x) => String(x || '').trim()).filter(Boolean)
        : undefined;
      if (questionId) {
        this.store.update((s) => {
          const q = (s.openQuestions || []).find((item) => item.id === questionId);
          if (q) q.lastAskedAt = new Date().toISOString();
        });
      }
      this.onProactivePush?.({ text, questionId, options, images });
      this.sendJson(res, 200, {
        ok: true,
        quietHoursActive: isWithinQuietHours(this.store.getState().workflow)
      });
      return;
    }

    // Local-IP Controlled Browser API (with automatic local privacy redaction shield)
    if (this.localBrowser && pathname.startsWith('/api/v1/browser/')) {
      try {
        if (req.method === 'GET' && pathname === '/api/v1/browser/status') {
          this.sendJson(res, 200, this.localBrowser.getStatus());
          return;
        }
        if (req.method === 'GET' && pathname === '/api/v1/browser/snapshot') {
          const snap = await this.localBrowser.snapshot();
          this.sendJson(res, 200, snap);
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/browser/open') {
          const body = await this.readBody(req);
          const url = String(body.url || '').trim();
          if (!url) {
            this.sendJson(res, 400, { error: 'Missing required field: url' });
            return;
          }
          const snap = await this.localBrowser.openUrl(
            url,
            typeof body.waitMs === 'number' ? body.waitMs : 1800
          );
          this.sendJson(res, 200, { ok: true, snapshot: snap });
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/browser/act') {
          const body = await this.readBody(req);
          const actType = String(body.action || 'click').toLowerCase();
          if (actType !== 'click' && actType !== 'fill' && actType !== 'press' && actType !== 'scroll') {
            this.sendJson(res, 400, { error: 'Invalid action; expected click, fill, press, or scroll' });
            return;
          }
          const result = await this.localBrowser.act({
            action: actType,
            targetId: body.targetId ? String(body.targetId) : undefined,
            text: body.text !== undefined ? String(body.text) : undefined,
            key: body.key ? String(body.key) : undefined,
            direction:
              body.direction === 'up' || body.direction === 'top' || body.direction === 'bottom'
                ? body.direction
                : 'down'
          });
          this.sendJson(res, 200, result);
          return;
        }
      } catch (err) {
        this.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    // ---- Project Group Chat & Department Organization APIs (/api/v1/org/*) ----
    if (this.groupOrg && pathname.startsWith('/api/v1/org/')) {
      try {
        if (req.method === 'GET' && pathname === '/api/v1/org/groups') {
          const st = this.store.getState();
          this.sendJson(res, 200, {
            ok: true,
            decisionMode: st.orgDecisionMode || 'smart',
            groups: st.orgGroups || [],
            departments: st.orgDepartments || [],
            members: st.orgMembers || [],
            pendingQuotaResumes: st.orgPendingQuotaResumes || []
          }, true);
          return;
        }
        if (req.method === 'GET' && pathname === '/api/v1/org/quota-resumes') {
          const groupId = parsed.searchParams.get('groupId') || undefined;
          this.sendJson(res, 200, {
            ok: true,
            items: this.groupOrg.listPendingQuotaResumes(groupId)
          }, true);
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/org/quota-resumes/run-now') {
          const body = await this.readBody(req);
          const id = String(body.id || body.resumeId || '').trim();
          const result = await this.groupOrg.executePendingQuotaResume(id, true);
          this.sendJson(res, result.ok ? 200 : 400, result, true);
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/org/quota-resumes/cancel') {
          const body = await this.readBody(req);
          const id = String(body.id || body.resumeId || '').trim();
          const result = this.groupOrg.cancelQuotaResume(id);
          this.sendJson(res, result.ok ? 200 : 400, result, true);
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/org/propose') {
          const body = await this.readBody(req);
          const result = await this.groupOrg.proposeTeam({
            taskPrompt: String(body.taskPrompt || body.prompt || '').trim(),
            sourceGroupId: body.sourceGroupId ? String(body.sourceGroupId) : undefined,
            groupAction: body.groupAction === 'use_existing' ? 'use_existing' : 'create_new',
            targetGroupName: body.targetGroupName ? String(body.targetGroupName) : undefined,
            targetGroupId: body.targetGroupId ? String(body.targetGroupId) : undefined,
            repoPath: body.repoPath ? String(body.repoPath) : undefined
          });
          this.sendJson(res, 200, { ok: true, ...result }, true);
          return;
        }
        if (req.method === 'POST' && pathname === '/api/v1/org/dispatch') {
          const body = await this.readBody(req);
          const groupId = String(body.groupId || '').trim();
          const memberId = String(body.memberId || '').trim();
          const prompt = String(body.prompt || '').trim();
          if (!groupId || !memberId || !prompt) {
            this.sendJson(res, 400, { error: 'Missing groupId, memberId, or prompt' });
            return;
          }
          void this.groupOrg.dispatchToMember({
            groupId,
            memberId,
            upstreamMemberId: 'org-muse',
            prompt,
            sharedFileIds: Array.isArray(body.sharedFileIds) ? body.sharedFileIds.map(String) : undefined
          });
          this.sendJson(res, 200, { ok: true, queued: true }, true);
          return;
        }
      } catch (err) {
        this.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    this.sendJson(res, 404, { error: `Unknown endpoint: ${pathname}` });
  }
}
