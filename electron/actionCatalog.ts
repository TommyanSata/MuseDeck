// Shared by the desktop, paired mobile client and the Muse capability description.
export const catalog = {
  overview: ['查看工作现状', '查看项目、团队和可用模型'],
  import: ['导入本地会话', '授权扫描 Codex、Claude Code、Antigravity，按目录选择会话并接管项目'],
  project: ['建立项目群', '填写电脑上的工作目录，选择初始成员，不自动派单'],
  sync: ['同步项目进度', '同步已绑定会话与 Git，或调整自动同步和隔离设置'],
  invite: ['邀请成员', '将已有员工加入指定项目群'],
  task: ['指派项目任务', '向项目群内一名员工发出指令，可能产生模型费用'],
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
  if (/创建|新建|建立|成立|设立|帮我建/.test(s) && /项目群/.test(s)) return 'project';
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
  if (/建|成立|增加/.test(s) && /项目群|新项目/.test(s)) return 'project';
  if (/同步.*(项目|外部|进度)|工作树隔离/.test(s)) return 'sync';
  if (/验收.*(项目|任务|交付)|待验收/.test(s)) return 'review';
  if (/(指派|派单|安排).*(项目群|员工|任务)|项目群.*(派单|指派)/.test(s)) return 'task';
  if (/规划组织|推荐岗位|推荐部门|配备人员|规划架构|规划公司/.test(s)) return 'plan';
  if (/画像|设置我的职业/.test(s)) return 'profile';
  if (/免打扰|静默时段|每日评测|主动通知|自动唤醒/.test(s)) return 'reminders';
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
