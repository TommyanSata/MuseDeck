// Shared by the desktop, paired mobile client and the Muse capability description.
export const catalog = {
  overview: ['查看工作现状', '查看项目、团队和可用模型'],
  import: ['导入本地会话', '授权扫描 Codex、Claude Code、Antigravity，按目录选择会话并接管项目'],
  project: ['建立项目群', '可按群名自动建目录。对话中附带任务可组队派单和设置日报'],
  sync: ['同步项目进度', '同步已绑定会话与 Git，或调整自动同步和隔离设置'],
  invite: ['邀请成员', '将已有员工加入指定项目群'],
  task: ['指派项目任务', '向项目群内一名员工发出指令，可能产生模型费用'],
  tickets: ['工单与引擎状态', '查看幕僚长工单进度、自动改派记录和各 CLI 健康冷却表'],
  schedule: ['定时任务', '按每天、每周、间隔或一次性自动触发提醒、CLI 派单或 Muse 整理汇报'],
  discussion: ['群聊讨论模式', '配置项目群普通 @、并行回复、圆桌讨论或独立盲审，并可直接发起结构化讨论'],
  teamwork: ['团队编排画布', '一句话让 Muse 起草多 Agent 协作 DAG 工作流（支持 Wiki 建库、并行广播、双盲评审与持续迭代回环），微调后后台自动跑'],
  repair_models: ['修复不可用员工模型', '检测全体员工绑定的 CLI 与模型可用性，一键替换为当前开放的推荐健康模型'],
  review: ['验收任务', '查看项目待验收交付，填写反馈后通过或驳回'],
  department: ['创建部门', '建立由 Muse 直接协调的部门，可后续任命部长'],
  team: ['创建小组', '选择部门并建立小组，可先不安排人员'],
  hire: ['新建岗位', '选择部门、小组和已启用的模型，指定岗位方法'],
  edit: ['调整员工', '调岗、任命组长或部长、变更职责和模型'],
  archive: ['员工归档与恢复', '移出或恢复自建岗位，保留历史会话'],
  plan: ['规划组织', '按用户画像、项目和每日能力资料推荐岗位，复用已有团队'],
  cli: ['CLI 与模型', '启停已安装的 CLI、选择默认模型、模型池和推理强度'],
  profile: ['用户画像', '调整职业、使用目的和工作偏好'],
  workflow: ['协作与预算', '调整审批方式、模型路由、轮数、预算和组队策略'],
  reminders: ['通知与自动化', '调整免打扰、主动通知、每日评测和自动唤醒'],
  display: ['电脑端显示', '调整字体、字号和启动更新检查'],
  help: ['MuseDeck 使用指南', '查询支持范围，打开可实际执行的操作'],
} as const;
export type Kind = keyof typeof catalog;
export type Input = Record<string, string | string[]>;
export type Choice = { id: string; label: string; hint?: string };
export type Field = {
  key: string;
  label: string;
  type: 'text' | 'long' | 'select' | 'many' | 'bool' | 'number' | 'time';
  value: string | string[];
  options?: Choice[];
  optional?: boolean;
};
export type Form = {
  id: string;
  kind: Kind;
  title: string;
  detail: string;
  fields: Field[];
  next: string;
  links?: Kind[];
};
export type Ticket = {
  id: string;
  kind: Kind;
  title: string;
  summary: string;
  expires: number;
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
  message?: string;
  groupId?: string;
};
export type Request = {
  op: 'open' | 'submit' | 'confirm' | 'cancel' | 'poll';
  id?: string;
  kind?: Kind;
  text?: string;
  values?: Input;
};
export type Reply = {
  preview?: string;
  form?: Form;
  ticket?: Ticket;
  queue?: Ticket[];
  suggestion?: { id: string; kind: Kind; text: string };
  error?: string;
};
export function intent(raw: string): Kind | undefined {
  const s = raw.trim();
  if (/^\/(操作|帮助|help|管理)$/.test(s)) return 'help';
  if (!s || s.startsWith('//') || s.length > 260 || /^(请)?(不要|不用|别|取消)/.test(s)) return;
  const local =
    /(MuseDeck|本软件|这个软件).*(怎么用|如何使用|能做|支持|功能|入门|帮助|指南)|你的功能|你能做什么|你会什么|使用说明|怎么用你|新手引导/i.test(
      s
    );
  if (
    (/导入|接管|扫描|读取|查看|列出|找出/.test(s) &&
      /会话|对话记录|聊天记录|开发记录|本地项目|已有项目|历史记录/.test(s)) ||
    (/导入|接管|扫描/.test(s) && /codex|claude|antigravity/i.test(s))
  )
    return 'import';
  if (/^(?:Muse[，, ]*)?(?:我是新手|我刚开始用|我该从哪开始|如何上手|怎么用|有什么功能|你能帮我做什么)/i.test(s))
    return 'help';
  if (
    /配对|手机端|手机上|手机能|手机可以|手机怎么|主机关机|电脑关机|安装.{0,5}CLI|录入密钥/i.test(s) &&
    /如何|怎么|可以|支持|能否|能用|能做|还能|吗|密钥/.test(s)
  )
    return 'help';
  const nonActionProject = isNonActionProjectMention(s);
  if (!nonActionProject && /创建|新建|建立|成立|设立|帮我建/.test(s) && /项目群/.test(s)) return 'project';
  if (/部门|小组|组长|部长|员工|岗位|组队|团队|[部组][”」》"]?[。！？?]?$/.test(s)) {
    if (/归档|离职|恢复员工|删除员工/.test(s)) return 'archive';
    if (/调岗|调整员工|任命|更换模型|修改员工|升职/.test(s)) return 'edit';
    if (/拉入|拉进|邀请|加入.*群/.test(s)) return 'invite';
    if (/规划|推荐|根据|搭建|组建团队|配置团队|初始|扩充|组队/.test(s)) return 'plan';
    if (/建|设立|新增|添加|成立|招聘|招一/.test(s)) {
      if (/员工|岗位|专员/.test(s)) return 'hire';
      if (/小组|组$|组[”」》"，。！？?]/.test(s)) return 'team';
      if (/部门|部$|部[”」》"，。！？?]/.test(s)) return 'department';
    }
    if (/有哪些|查看|列出|情况/.test(s)) return 'overview';
  }
  if (!nonActionProject && /建|成立|增加/.test(s) && /项目群|新项目/.test(s)) return 'project';
  if (/同步.*(项目|外部|进度)|工作树隔离/.test(s)) return 'sync';
  if (/验收.*(项目|任务|交付)|待验收/.test(s)) return 'review';
  if (/(?:独立盲审|盲审|圆桌讨论|轮流讨论|并行回复|讨论模式|开个.*讨论|发起.*讨论)/.test(s)) return 'discussion';
  if (/(?:团队编排|编排画布|多\s*Agent\s*工作流|DAG\s*工作流|建个?工作流|起草工作流|设计工作流|流水线工作流|评审回环|autoresearch)/i.test(s)) return 'teamwork';
  if (/(?:检测|检查|修复|更换|替换).{0,8}(?:不可用|异常|失效|过期).{0,6}(?:员工|模型)|员工模型(?:不可用|检测|检查|自检|修复|换模)/.test(s)) return 'repair_models';
  if (/(?:查看|看看|列出)?(?:幕僚长)?(?:工单|工单进度|引擎健康|引擎状态|CLI\s*冷却|冷却状态)/.test(s)) return 'tickets';
  if (
    /(?:定时任务|定时提醒|定时巡检|定时汇报|周期任务|计划任务)/.test(s) ||
    (/(?:每天|每日|每周|每隔\s*\d+\s*(?:分钟|小时))/.test(s) && /(?:提醒|巡检|汇总|汇报|执行|检查|发一份|生成)/.test(s))
  )
    return 'schedule';
  if (/(指派|派单|安排).*(项目群|员工|任务)|项目群.*(派单|指派)/.test(s)) return 'task';
  if (/规划组织|推荐岗位|推荐部门|配备人员|规划架构|规划公司/.test(s)) return 'plan';
  if (/画像|设置我的职业/.test(s)) return 'profile';
  if (/免打扰|静默时段|每日评测|主动通知|自动唤醒/.test(s)) return 'reminders';
  if (/秘书建议|秘书模式|全局协作策略|项目督办设置|审阅与验收|执行前方案审批|项目模型与分工/.test(s)) return 'workflow';
  if (/设置.{0,6}预算|令牌预算|自动轮数|审批方式|审批模式|模型路由/.test(s)) return 'workflow';
  if (/调整字号|设置字体|修改字号|启动更新检查/.test(s)) return 'display';
  if (
    /模型池|默认模型|启用.*CLI|停用.*CLI|模型设置|CLI\s*管理|可用模型|(?:启用|停用|禁用|关闭|开启).{0,5}(?:Codex|Claude|Antigravity)/i.test(
      s
    )
  )
    return 'cli';
  if (/工作现状|列出项目|查看项目列表|有哪些项目/.test(s)) return 'overview';
  if (local || /^(打开|查看|修改)?(软件设置|全局设置|设置|操作中心|功能列表|帮助)$/.test(s)) return 'help';
}

function isNonActionProjectMention(text: string): boolean {
  if (
    /(?:怎么|如何|怎样|能不能|能否|可以|可不可以|为什么|在哪|哪里|几个|多少).{0,8}(?:创建|新建|建立|建|组建|成立|增加).{0,12}(?:项目群|群聊|群组|群|新项目)/.test(
      text
    ) ||
    /(?:创建|新建|建立|建|组建|成立|增加).{0,12}(?:项目群|群聊|群组|群|新项目).{0,8}(?:怎么|如何|吗|呢|方法|流程|步骤|规范|教程|注意)/.test(
      text
    )
  ) {
    return true;
  }
  if (/(?:创建|新建|建立|建|组建|成立)了/.test(text)) return true;
  return false;
}

export function isProjectRequest(raw:string) {
  const text=raw.trim();
  if(!text || text.startsWith('//') || /^(请)?(不要|不用|别|取消)/.test(text) || isNonActionProjectMention(text))return false;
  return intent(text)==='project' || /^(?:@?Muse(?:总管)?[，, ]*)?(?:请|麻烦)?(?:帮我|给我|我想)?(?:创建|新建|建立|建|组建)(?:一个|个)?[^，。！？\n]{0,50}?(?:项目群|群聊|群组|群)(?=[，,。！\s]|$)/i.test(text);
}
