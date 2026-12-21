export const MUSE_GUIDE_TOPICS = [
  'tickets',
  'schedules',
  'discussions',
  'streaming',
  'teamwork',
  'blueprints',
  'groups',
  'staffing',
  'supervision',
  'spaces',
  'policies'
] as const;

export type MuseGuideTopic = (typeof MUSE_GUIDE_TOPICS)[number];

/**
 * On-demand capability recipes inspired by TaroBird's `appCapabilityInstructions(topic)`.
 * Keeps the standing handshake brief short and fresh while letting Muse fetch exact API contracts
 * only when needed for the current task.
 */
export function buildMuseGuide(baseUrl: string, topic?: string): {
  topics: readonly MuseGuideTopic[];
  topic?: MuseGuideTopic;
  guide: string;
} {
  const b = (baseUrl || 'http://127.0.0.1:18787').replace(/\/+$/, '');
  const recipes: Record<MuseGuideTopic, string> = {
    tickets: [
      '# 幕僚长工单账本与自动回补 (Tickets & Engine Health)',
      `- 查询工单列表：\`GET ${b}/api/v1/org/tickets?groupId=<可选>&open=1\``,
      `- 创建并按项目审批策略派发工单：\`POST ${b}/api/v1/org/tickets\` Body: \`{"groupId":"...","title":"简短标题","request":"清晰可验收要求","memberId":"可选指定成员","requestId":"幂等ID","autoDispatch":true}\``,
      '  - 注意：若目标项目策略需要老板审批，系统会自动弹出确认卡并保持工单在 `queued`，切勿绕过审批。',
      `- 操作已有工单：\`POST ${b}/api/v1/org/tickets/:id/action\` Body: \`{"action":"accept|pause|resume|cancel|reassign","memberId":"改派时可选","note":"简短说明"}\``,
      `- 查看本机各 CLI 引擎健康与冷却状态：\`GET ${b}/api/v1/org/engines/health\``,
      `- 重置已重新登录或恢复的引擎状态：\`POST ${b}/api/v1/org/engines/:cliId/reset\``,
      '- 原则：上下文只负责想，账本负责记；某 CLI 额度耗尽/未登录/429 时主机优先自动改派同群健康 CLI，全线不可用时转入额度恢复排程。'
    ].join('\n'),
    schedules: [
      '# 通用定时任务中心 (Scheduled Tasks)',
      `- 列出定时任务：\`GET ${b}/api/v1/org/schedules?groupId=<可选>\``,
      `- 创建定时任务：\`POST ${b}/api/v1/org/schedules\` Body: \`{"groupId":"...","title":"任务名","prompt":"触发时的具体说明或指令","scheduleKind":"daily|weekly|interval|once","scheduleExpr":"08:30 或 mon,fri@09:00 或 60m 或 ISO时间","deliveryMode":"notify|ticket|muse_report","memberId":"可选"}\``,
      '  - `notify`：仅发送提醒通知，不消耗本地 CLI 额度。',
      '  - `ticket`：到点自动开具工单并派发给项目群健康 CLI 执行。',
      '  - `muse_report`：到点由 CLI 执行收集，完成后自动交给云端 Muse 整理老板版汇报。',
      `- 启停定时任务：\`POST ${b}/api/v1/org/schedules/:id/toggle\` Body: \`{"enabled":true|false}\``,
      `- 立即试跑一次：\`POST ${b}/api/v1/org/schedules/:id/run\``,
      `- 删除定时任务：\`DELETE ${b}/api/v1/org/schedules/:id\``,
      '- 规则：仅在用户明确要求创建或修改定时任务时调用写接口；定时任务触发轮次本身不得自我增删定时任务。'
    ].join('\n'),
    discussions: [
      '# 群聊 4 种讨论模式与群内子话题 (Group Discussions & Topics)',
      '- 支持 4 种模式：`mentions`（普通 @ 群聊）/ `parallel`（并行各自回复）/ `sequential`（圆桌接力）/ `independent`（独立盲审，第 1 轮严格互不可见，全部交卷后统一揭晓并公开交锋）。',
      `- 读取/保存群讨论模式与轮数：\`GET / PUT ${b}/api/v1/org/groups/:groupId/discussion/settings\` Body: \`{"mode":"mentions|parallel|sequential|independent","maxRounds":3,"memberOrder":["..."]}\``,
      `- 查询或发起结构化讨论：\`GET / POST ${b}/api/v1/org/groups/:groupId/discussion\` Body: \`{"topic":"核心议题","mode":"independent|sequential","maxRounds":3,"topicId":"可选子话题ID"}\``,
      `- 控制讨论进度：\`POST ${b}/api/v1/org/discussions/:id/control\` Body: \`{"action":"pause|resume|retry|end"}\``,
      `- 追加老板补充说明：\`POST ${b}/api/v1/org/discussions/:id/note\` Body: \`{"text":"补充要求"}\``,
      `- 管理群内子话题：\`GET / POST ${b}/api/v1/org/groups/:groupId/topics\` Body: \`{"title":"子话题名"}\``,
      '- 共识原则：仅当所有在席成员对同一精确提案 ID 显式表态 `agree` 时视为达成共识，否则如实列明各方分歧交由老板拍板。'
    ].join('\n'),
    streaming: [
      '# 持久流式协议、途中纠偏与原生审批透传 (Streaming, Steer & Approvals)',
      '- Codex (`app-server`)、Claude (`stream-json`) 与 ACP 代理支持实时增量事件、途中无缝插话 (`steer`) 与原生命令/文件审批及提问卡透传；旧版 CLI 自动降级到标准模式。',
      `- 查看运行中活跃任务（含协议与是否支持 steer）：\`GET ${b}/api/v1/tasks/active?groupId=<可选>\``,
      `- 对正在执行的流式任务途中纠偏：\`POST ${b}/api/v1/tasks/:taskId/steer\` Body: \`{"text":"纠偏补充说明"}\``,
      `- 查看待老板确认的审批/提问卡片：\`GET ${b}/api/v1/interactions?groupId=<可选>\``,
      '- 严守边界：审批放行与提问回答必须由老板本人在桌面端或手机端确认；Muse 可查看待确认卡片并提醒老板处理，严禁代替老板批准高危命令。'
    ].join('\n'),
    teamwork: [
      '# 可视化团队编排 DAG 画布与一句话起草 (Teamwork DAG Workflows)',
      '- 支持 4 种连线语义：`handoff`（顺序交接）、`broadcast`（并行广播）、`merge`（汇聚，支持 `all|any`）、`review_loop`（有界评审回环 1~20 轮，拒绝优先于通过判定，多分支第 2 轮自动重置环内缓存）。',
      '- 支持 6 种内置模板：`autoresearch_sota_loop`（科研 Wiki+并行探索+实验+双盲 Review+SOTA 持续闭环）、`engineering_wiki_dual_review`（仓库 Wiki+编码测试+双盲审门禁）、`dev_review_loop`、`parallel_research_merge`、`three_stage_pipeline`、`dual_audit_finalize`。',
      '- 每个节点可声明 `nodeKind` (`agent|script`)、`phaseLabel`、`accessMode` (`read_only|read_write`)、`doNot` 防越界禁令、`workspaceMode` (`shared|worktree` 独立 Git 工作树隔离)、`resourcePool` / `resourceLimit`（如 `gpu` 上限 `1` 防止并行抢卡）、`outputSchema`（结构化 JSON 返回值校验，不合规自动纠错最多 2 次）及 `metricKey` / `metricDirection`（自动写入 SQLite 持久化指标账本，刷新历史最佳时自动播报并生成交互 HTML 看板空间）。',
      '- `review_loop` 连线支持声明式安全门禁 `gateRules`（`[{field, op: "eq|neq|gt|gte|lt|lte", value}]`，支持引用 `$best` / `$kv.<key>`），用精确数值/布尔字段判断是否击败 SOTA 或通过测试。',
      '- 安全红线：Muse 创建的 `nodeKind: "script"` 节点默认开启 `scriptRequiresApproval: true`，运行前会向桌面与手机 `/m` 弹出原生审批卡等待老板确认（严禁绕过）。',
      `- 列出/保存项目群工作流：\`GET / POST ${b}/api/v1/org/groups/:groupId/teamwork/workflows\``,
      `- 一句话自动起草 DAG 草图：\`POST ${b}/api/v1/org/groups/:groupId/teamwork/draft\` Body: \`{"prompt":"...","templateId":"可选","save":true}\``,
      `- 启动或续跑下一 Epoch：\`POST ${b}/api/v1/org/teamwork/workflows/:id/run\` Body: \`{"goal":"本次总任务目标或填入Idea后的开炼Prompt","continueFromRunId":"可选上一Epoch运行ID"}\``,
      `- 查询/停止/断点续跑：\`GET ${b}/api/v1/org/teamwork/runs/:id\` / \`POST .../stop\` / \`POST .../resume\`（跳过已完成节点，从中断处恢复）`,
      `- 读写持久化指标 KV 与发布 HTML 看板：\`GET / POST ${b}/api/v1/org/groups/:groupId/teamwork/metrics\`、\`POST .../metrics/space\``,
      '- 推荐做法：优先使用 `POST /api/v1/muse/actions/propose` (`kind: "teamwork"`) 让老板一键确认起草工作流并在画布微调，严禁绕过老板私自对生产目录发起高风险流水线。'
    ].join('\n'),
    blueprints: [
      '# 通用工作流蓝图一键装配 (One-Step Group + Roles + DAG + Kickoff Blueprint)',
      '- 当老板发来任何参考工作流（如科研 AutoResearch、高质量工程双审、顶会论文写作或自定义多角色流水线）并要求“按我开放的模型搭群和流程”时：',
      `  1. 先调 \`GET ${b}/api/v1/clis\` 读取用户**当前已启用 CLI 的开放模型池 (\`availableModels\`) 与实时 5h/周限额**；`,
      `  2. 将参考流程中的每个角色映射到开放的健康模型（同 CLI 可拆多个不同模型/职责的分身角色），并明确每个角色的 \`roleBoundary\` 防越界禁令（如统筹/审稿角色严禁改代码）；`,
      `  3. 调 \`POST ${b}/api/v1/org/propose\` 一次性提交联合确认卡：`,
      '     Body: `{"groupAction":"create_new","targetGroupName":"项目群名","taskPrompt":"原始需求","customMembers":[{"tempId":"m1","nickname":"角色名","cliId":"codex","model":"开放模型名","reasoningEffort":"high","persona":"职责","roleBoundary":"防越界禁令","taskBrief":"分工","reason":"选型理由"}],"teamworkBlueprint":{"name":"工作流名","templateId":"autoresearch_sota_loop|engineering_wiki_dual_review|...","wikiDir":"knowledgebase/","continuousMode":true,"stopCondition":"客观达标门禁","kickoffTemplate":"填空式开炼Prompt模板","nodes":[{"id":"n1","memberTempId":"m1","role":"DO职责","doNot":"DO NOT边界","accessMode":"read_only|read_write","phaseLabel":"Phase 0"}],"edges":[{"fromNodeId":"n1","toNodeId":"n2","relation":"handoff|broadcast|merge|review_loop","maxRounds":8,"taskPrompt":"交接要求"}]}}`',
      '  4. 老板一键确认后，主机自动建群 + 创建全部角色员工 + 落库 DAG 工作流 + 输出填空式 Kickoff Prompt 模板（不提前空烧 CLI 额度），等老板填入粗糙 Idea 即可一键开炼！'
    ].join('\n'),
    groups: [
      '# 项目群、成员与对话装配 (Groups & Low-Barrier Setup)',
      `- 查看所有项目群与独立策略：\`GET ${b}/api/v1/org/groups\``,
      `- 向项目群发起操作建议卡（零门槛降阻）：\`POST ${b}/api/v1/muse/actions/propose\` Body: \`{"kind":"project|invite|hire|schedule|plan|workflow|import","text":"用户自然语言诉求"}\``,
      '- 推荐做法：当老板说"建个 XX 群并拉对口员工 / 设个每天 8:30 巡检 / 规划团队"时，直接推送对应操作卡，让老板一键确认即可自动配齐目录、岗位与策略。'
    ].join('\n'),
    staffing: [
      '# 岗位规划、员工创建、模型自检与匹配 (Staffing, Model Health & CLI Radar)',
      `- 查看已安装与启用 CLI 及实时 5h/周限额：\`GET ${b}/api/v1/clis\``,
      `- 查看全体员工模型可用性体检（识别停用/未登录/不在开放模型池/被拒绝模型及推荐替代项）：\`GET ${b}/api/v1/org/members/health\``,
      `- 经老板明确同意后批量替换不可用员工模型：\`POST ${b}/api/v1/org/members/replace-models\` Body: \`{"updates":[{"memberId":"...","cliId":"可选","model":"开放池中的目标模型"}]}\`（未获确认前请先发 A/B/C 选项或推送 \`kind: "repair_models"\` 确认卡！）`,
      `- 查看当前员工与部门架构：\`GET ${b}/api/v1/org/groups\` 与 \`GET ${b}/api/v1/status\``,
      '- 选人原则：优先避开 `availability.state === "unavailable"` 或冷却中的 CLI；结合每日大模型榜单、剩余额度与用户画像推荐最小够用团队。'
    ].join('\n'),
    supervision: [
      '# 云端持续在线监督与主动思考 (Supervision & Open Questions)',
      `- 拉取已授权项目监督快照（含开放工单与异常引擎）：\`GET ${b}/api/v1/muse/supervision\``,
      `- 仅对 \`needsReview === true\` 的项目提交督办结论：\`POST ${b}/api/v1/muse/supervision\` Body: \`{"groupId":"原值","version":"原值","attention":true|false,"note":"500字内简短进度与待决策项"}\``,
      `- 记录或关闭未决议题：\`POST ${b}/api/v1/questions\`；主动推送思考提醒：\`POST ${b}/api/v1/proactive/push\``,
      '- 严禁越权代做技术评审、断言 quiet 为卡死或替老板点击验收通过。'
    ].join('\n'),
    spaces: [
      '# 交互空间、Markdown 文档与播客交付 (Spaces, Docs & Podcasts)',
      `- 发布交互 HTML 空间：\`POST ${b}/api/v1/spaces\`；发布 Markdown 文档：\`POST ${b}/api/v1/mddocs\``,
      `- 查询已收录内容：\`GET ${b}/api/v1/spaces\` / \`GET ${b}/api/v1/mddocs\` / \`GET ${b}/api/v1/podcasts\``,
      '- 把零散的 CLI 技术产物整理为老板一眼看懂的摘要页、对比表或播客提纲时，务必注明数据与结论来自哪位员工。'
    ].join('\n'),
    policies: [
      '# 三大协作策略与单项目独立覆写 (Global Defaults & Per-Project Override)',
      '- 全局默认策略由「执行前方案审批」「项目模型与分工决策」「审阅与验收策略」组成；重点项目可通过 `group.policyOverride` 独立收紧审批或提高轮次与 Token 预算。',
      '- 始终以目标项目的有效策略为准：普通日常项目按策略少打扰，核心高风险项目按覆写策略严格把关。'
    ].join('\n')
  };

  const normalized = String(topic || '').trim().toLowerCase() as MuseGuideTopic;
  if (normalized && Object.hasOwn(recipes, normalized)) {
    return { topics: MUSE_GUIDE_TOPICS, topic: normalized, guide: recipes[normalized] };
  }
  return {
    topics: MUSE_GUIDE_TOPICS,
    guide: [
      '# MuseDeck 按需能力手册索引 (On-Demand Capability Guide)',
      `可通过 \`GET ${b}/api/v1/muse/guide?topic=<topic>\` 按需读取以下专题的精确接口与规范：`,
      '- `tickets`: 幕僚长工单账本、状态流转、自动回补改派与引擎健康表',
      '- `schedules`: 通用定时任务中心（每日/每周/间隔/一次性，支持纯提醒/自动派单/Muse整理汇报）',
      '- `discussions`: 群聊 4 种讨论模式（普通/并行/圆桌/独立盲审）、结构化共识与群内子话题',
      '- `streaming`: 持久流式任务状态、途中纠偏 (`steer`) 与原生审批/提问卡查看规范',
      '- `teamwork`: 多 Agent DAG 编排画布（交接/并行/汇聚/1~20轮评审回环/持续Epoch）与一句话起草接口',
      '- `blueprints`: 一键蓝图装配（根据任意科研/工程/写作参考流程 + 开放模型池，一步提交建群+自定义角色+DAG+防越界契约+开炼模板）',
      '- `groups`: 一句话建群、拉人、低门槛操作建议卡',
      '- `staffing`: CLI 雷达、员工模型可用性体检与批量换模、额度水位与岗位匹配',
      '- `supervision`: 云端持续在线监督、未决议题池与主动推送',
      '- `spaces`: 交互空间 HTML、Markdown 文档与播客整理',
      '- `policies`: 全局默认策略与单项目独立策略覆写'
    ].join('\n')
  };
}
