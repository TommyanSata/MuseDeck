import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { app, net, shell } from 'electron';

const GITHUB_REPO = 'TommyanSata/MuseDeck';
const GITHUB_API_LATEST = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const GITHUB_ATOM_RELEASES = `https://github.com/${GITHUB_REPO}/releases.atom`;
const GITHUB_WEB_LATEST = `https://github.com/${GITHUB_REPO}/releases/latest`;

export interface AppUpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseTitle?: string;
  highlights: string[];
  rawNotes?: string;
  downloadUrl?: string;
  htmlUrl: string;
  publishedAt?: string;
  checkedAt: string;
  error?: string;
}

export interface WhatsNewInfo {
  currentVersion: string;
  shouldShow: boolean;
  title: string;
  highlights: string[];
}

export const BUILTIN_RELEASE_HIGHLIGHTS: Record<string, { title: string; highlights: string[] }> = {
  '1.6.1': {
    title: '多电脑互联（Peer Hosts）与跨机工作流路由 · 手机端多主机一键切换与产出未读角标',
    highlights: [
      '多电脑互联（Peer Hosts）：复用现有局域网 / Tailscale HTTPS 直连（零自建中继服务器），支持 musedeck-peer://v1 配对码一键互联、在线状态与延迟实时探测，桌面左侧栏新增「全部电脑 / 本机 / 远程主机」分组切换与一键跨机派单',
      '跨机多 CLI 工作流路由：工作流审批卡节点新增「执行主机」绑定，支持把不同步骤路由到不同电脑的本地 CLI 执行，并严格遵守目标主机权限上限（只降不升）',
      '手机端（/m PWA & Capacitor）多主机监管与体验细节：点击顶部主机胶囊即可滑出底部抽屉秒切多台电脑或扫码新增电脑，无需退出重新配对；底部「产出」角标改为仅统计新增未读数量，进入产出页自动清零'
    ]
  },
  '1.6.0': {
    title: 'Kettu 级工作台视觉与交互全面革新 · 成员即步骤工作流市场与 SVG 流程图审批引擎 · 手机端决策与监督体验升级',
    highlights: [
      '全新暖纸面 / 暗幕原子换肤与工作台壳层：统一桌面端与手机端设计令牌（tokens.css），支持双栏（Activity Bar）与经典侧栏自由切换、老板总览收件箱（1.2s 撤销与稍后提醒）、720px 编排式阅读流、折叠思考步骤、建议回复芯片与隐藏窗口托盘恢复防错位保护',
      '工作流市场与「成员即步骤」可视化引擎：兼容 Kettu format:2 YAML 解析/校验/导入导出（内置 SSRF 防护与 6 套精选多员工模板），支持 Muse AI 智能规划工作流、交互式 SVG 流程图审批卡（节点绑定成员与只缩不放权限上限）、项目群「群聊 | 流程图」双视图切换、并行汇合（Join）与 allowed_paths 独立 worktree 守卫',
      '手机端（/m PWA & Capacitor）全面对齐桌面质感：接入暖纸面与深色模式、原生触控与安全区适配、毛玻璃底部 5 Tab（项目群 / Muse / 总览 / 产出 / 我的），总览栏内置老板待拍板收件箱与工作流审批/进度监督（支持手势下滑 BottomSheet 查看 SVG 流程图），聊天输入框升级为抬升圆角卡片与建议回复芯片'
    ]
  },
  '1.5.1': {
    title: 'Muse 原生对话回复格式与交互卡片全面升级 · 双端统一 Markdown 表格/链接/多附件归组 · 原生单选多选同步与文字选项优化',
    highlights: [
      'MD / 空间 / 播客多附件精准识别与双端清爽归组：按独立附件节点提取标题（兼容副标题、文件大小与更新时间元信息并排除表格/普通双行正文误识别），彻底清除灰色静态文件图标与正文末尾重复标题/MD 标记；桌面端与手机端统一支持连续附件归组展示（告别重复头像与气泡套卡片），点击卡片按精确 DOM ID 触发，卡片失效不再盲点最后一个，标题匹配升级为唯一精确匹配防撞车',
      'Muse 原生单选 / 多选控件与未知交互卡片支持：同步回读网页 HTML 输入框与常见 ARIA 控件的选中/禁用状态，点击后自动等待网页状态回写并防并发重复触发；自动过滤消息下方无实际作用的「留下心情」「更多选项」工具栏按钮（含历史缓存清理）；失效或异常时明确提示，禁止将失败点击误发成聊天文本；未能直接渲染的未知交互卡片提供「在 Muse 网页中查看」安全入口',
      '双端统一富文本与文字选项体验升级：桌面端与手机端共用同一套 Markdown 渲染器（支持标题、粗体、行内代码、列表、引用、行内可点超链接、代码一键复制与横向滚动表格）；最新一轮支持 A–F（. / 、 / ) / ））及勾选列表逐题独立判定单选/多选，先选后发支持多题合并回复，桌面端新增 Ctrl + Enter 快捷发送并防中文输入法误触'
    ]
  },
  '1.5.0': {
    title: 'Muse 对话操作卡与手机全功能管理 · 部门/小组与岗位规划重构 · 项目知识库 SQLite 历史与多 CLI 安全执行加固',
    highlights: [
      'Muse 对话内置操作卡与手机端全功能管理：电脑端 Muse 对话与手机端 Muse/「我的」页统一接入 18 项管理与查询动作卡（导入会话、建项目群、同步、验收、建部门/小组、招人调岗归档、组织规划、CLI 模型池、画像、协作预算、通知与显示），支持多步表单校验、脱敏预览、10 分钟有效期确认卡与跨端单次确认防重，消息前加 // 可跳过本地意图直发聊天模型',
      '部门、小组、岗位规划与模型池全面打通：新增部门下可选「小组」与可折叠树形通讯录，修复新建岗位看不到扫描模型的问题并全链路严格遵守 CLI 模型池；支持按用户画像、项目与每日评测推荐岗位（及经确认的「请 Muse 规划」），支持自定义员工归档与恢复；派单自动附带岗位职责、方法、验收标准及该项目近 3 条验收意见',
      '项目知识库安全加固与 SQLite 文档历史：重复入驻项目时自动保留人工编辑文档、原会话绑定与主会话选择，元数据损坏时停止导入保护原档案；新增每项目独立 history.sqlite 记录每次编辑前的旧版文档（支持查看最近 100 版并作为草稿加载），外部变更引入文件状态指纹消除重复脏工作区提醒，支持桌面项目群前台约 2 分钟自动同步',
      '多 CLI 执行边界、只读沙箱与严格隔离加固：修复 Codex Windows 下 exec/sandbox/resume 参数顺序并改用 stdin 传递多行指令、移除 --full-auto 依赖；只读模式在执行层强制走 Codex read-only 沙箱并拦截未验证执行器；并行工作树创建前先检查干净基线并禁止跨工作树复用原生会话；同项目/成员/工具维度绑定原生会话并防并发冲突，项目群与私聊上下文严格隔离'
    ]
  },
  '1.4.0': {
    title: '完整项目知识库（Project Brain）与外部 CLI/GUI 项目一键企业入驻 · 手机端载入自动检测更新（Android 原生内下载覆盖安装） · Muse 头像与配图全端修复',
    highlights: [
      '完整项目知识库（Project Brain）：独立持久化于 MuseDeck AppData（零污染代码仓库，支持按需一键导出 12 份 Markdown 档案），自动提炼并持续维护 9 份核心文档（项目总览 / 原始需求 / 技术架构 / 开发规范 / 历史技术决策 / 已知问题与方案 / 当前开发进度 / 待办事项 / 接口与数据库说明），彻底摆脱 40 条截断导致早期架构记忆丢失的问题',
      '外部 CLI/GUI 项目一键入驻企业管理体系：自动按目录聚合扫描本机 Codex（CLI+官方客户端）、Claude Code 与 Antigravity 历史会话与文档产物，内置 API Key/Token 自动脱敏与预览、5 档企业接管深度（只读入驻 / 原员工续写 / 多员工协作 / 部门接管 / 全权托管）、多会话绑定（ProjectSessionBinding）与群聊原生 resume 透传，以及员工离职/额度耗尽一键交接',
      '外部进度自动发现与严格 Worktree 安全隔离：实时检测外部客户端新增轮次与 Git 变动并支持增量游标同步（自动过滤 MuseDeck 自产会话防回环）及 5 态工作区状态提示；彻底修复 CliRunner Worktree 创建失败静默回退原目录的隐患，隔离工作树移至 AppData 外部目录且创建失败立即中止派单',
      '手机端每次载入自动检测更新（完整原生 Android 版）：电脑端安全代理查询 GitHub Release 并流式中转官方 APK（手机免翻墙高速直下），Android 原生层集成 REQUEST_INSTALL_PACKAGES + FileProvider + 进度条 + ZIP 魔数校验 + 权限页返回自动续装，支持无缝覆盖升级',
      '彻底修复手机端 Muse 头像消失与带配图消息无法加载：修复桌面 127.0.0.1 代理地址直传手机、原生 App 跨域加载媒体缺少 mtoken 导致 403、SSE 遗漏同步 museAvatarUrl 以及动态视频头像未用 <video> 渲染的问题，全端支持配图/视频/动态头像与失败点击重试'
    ]
  },
  '1.3.1': {
    title: '全新 MuseDeck 品牌默认图标（全平台同步焕新） · 包含 v1.3.0 全部可靠性与新 UI 升级',
    highlights: [
      '⚠️ 从 v1.2.x 升级前必读：请先完全退出 MuseDeck（含系统托盘）并备份整个 fmc-data 目录！首次启动 v1.3.x 会将项目历史迁入 messages.sqlite，不可直接降级与旧版共用同一目录',
      '全新 MuseDeck 品牌默认图标：全平台同步替换为纯图形蓝紫指挥家 M 徽章图标（去除底部文字、1024×1024 高清主图与 6 档多分辨率 Windows ICO），覆盖 Windows/macOS/Linux 桌面安装包与托盘、桌面端左上角徽章、Android/iOS 启动图标及手机端 PWA'
    ]
  },
  '1.3.0': {
    title: '可靠性与 SQLite 历史库全面升级 · Git 安全回退与远程权限护栏 · 全端深浅色新 UI',
    highlights: [
      '⚠️ 升级前必读：请先完全退出 MuseDeck（含系统托盘）并备份整个 fmc-data 目录！首次启动 v1.3.0 会将项目历史迁入 messages.sqlite，不可直接降级与旧版共用同一目录',
      'Git 快照回退安全加固：采用独立临时索引（GIT_INDEX_FILE）与字面路径规格，彻底修复中文路径、重命名、覆盖暂存区及误覆盖任务后手动修改的问题；备份失败直接中止，无结束快照禁止回退',
      '本地状态防丢与 SQLite 分项目历史库：state.json 引入双代轮换备份（.bak / .bak.prev）与损坏隔离，不再静默重置；项目聚合消息迁入 messages.sqlite，并在设置页支持每项目 50 条分页浏览与完整 JSONL 导出',
      '手机端弱网可靠性与安全护栏：发送失败保留草稿、45 秒超时、10 分钟 requestId 去重、退出清理缓存/草稿（离线时无法保证服务器媒体 Cookie 立即清除）；关闭「允许手机直连」立即断开连接，手机端禁止提权与规划模式下远程回退',
      '全端全新蓝紫设计系统与深色模式：桌面端新增浅色/深色/跟随系统主题、可折叠图标侧栏、支持 @/@项目/指令/图片粘贴的自适应输入框、三标签动态右侧工作台与 4 分类设置页；手机端统一蓝紫配色与 Android 原生系统栏主题联动，新增「工作台」标签、长按引用复制与大图预览'
    ]
  },
  '1.2.3': {
    title: 'Android 永久固定正式签名（无缝覆盖更新） · 聊天内全静默直开 MD/空间/播客与「加入右侧常驻」 · 右侧分类栏与调研笔记直读修复',
    highlights: [
      'Android 启用永久固定正式签名（Release Keystore）：彻底解决此前每次 CI 临时 debug 签名变化导致手机覆盖安装报错「签名不一致」的问题；从 v1.2.3 起先卸载旧测试版安装一次后，后续 v1.2.4+ 均可无缝覆盖升级，配对登录态与本地缓存永久保留',
      '聊天内全静默直开（绝不突兀跳网页视图）：无论是桌面端原生对话还是手机端，点击 Muse 生成的 Markdown 文档、交互式 HTML 空间、音频播客卡片时，全部在后台隐形视图静默完成无损抓取（新增 Performance API 资源直拉 + DOM 结构化解析 + 后台自动复原）并直接在当前聊天窗打开阅读/交互/播放，不再强行跳回网页视图',
      '按需「加入右侧常驻 / 取消常驻」开关：在聊天内直接打开的 MD 文档、交互空间与播客，弹窗顶栏（桌面端与手机端均支持）新增一键「加入右侧常驻 / 已常驻右侧」切换按钮，常用内容随时钉在桌面右侧栏，临时浏览不把侧边栏塞乱；同时修复原生 Android/iOS App 聊天内联播客音频路径解析',
      '桌面端右侧栏恢复清晰四大分类 + 调研笔记直读修复：右侧栏拆分为「交互空间」「播客音频」「Markdown 文档」「云端调研笔记」四大独立分类板块，同时修复点击云端调研笔记（如学习/调研摘要）无法打开的问题，现点击直接在内置 Markdown 排版阅读器中秒开全文'
    ]
  },
  '1.2.2': {
    title: '移动端微信级 UI 视觉全面重构 · 沉浸式聊天室与「+」工具抽屉 · 微信「我」控制台页',
    highlights: [
      '原汁原味微信视觉规范重构：统一采用微信标志性 #EDEDED 灰底、#FFFFFF 列表行与 76px 缩进分割线、#07C160 微信绿品牌高亮、#FA5151 提醒红点及 48px 方圆角群九宫格头像，Android 状态栏与导航栏原生无缝匹配 #EDEDED / #F7F7F7',
      '微信级消息列表与搜索筛选：消息页顶部新增实时搜索框（搜群名/部门/成员）与分类筛选胶囊，消息预览自带微信风格 [执行中] / [待自动续跑] 状态前缀；右上角新增经典深色 #4C4C4C 「+」浮层菜单（发起项目群 / 创建部门群 / 扫一扫直连 / 添加到桌面）',
      '沉浸式群聊室与 Muse 单聊体验：手机端进入群聊自动全屏隐藏外层顶栏与底栏；气泡升级为经典 #95EC69 浅绿己方气泡 + #FFFFFF 白色来信气泡配三角尖角、5 分钟自动时间分割线、点击气泡浮出深色引用/复制/详情操作条、微信式文件卡片与底部「+」4 宫格工具抽屉',
      '全新微信「我」控制台页与极简登录页：个人头部卡片 + 扫码切换电脑入口 + 白底分组设置行（局域网/公网切换、CLI 5h/周限额雷达、防休眠监控、选型策略与权限、居中微信红退出行）；未登录页升级为纯白微信风，顶部醒目微信绿「扫一扫连接电脑端」主按钮'
    ]
  },
  '1.2.1': {
    title: '移动端真机深度适配 · 扫码一键直连 · 侧滑返回与安卓返回键防误退 · 状态栏与键盘安全区精修',
    highlights: [
      '移动端原生扫码一键直连：配对页顶部新增「扫码一键直连电脑端」主按钮（及控制台「扫码切换电脑」），内置后置实时相机扫码（硬件 BarcodeDetector + 通用 jsQR 双引擎 + 手电筒 + 镜头切换 + 相册/截图识码兜底），扫电脑端二维码即可免输入地址与配对码秒连',
      '全栈多级返回导航与安卓返回键适配：接入 @capacitor/app 原生返回键监听，修复安卓实体/手势返回键直接退回桌面的问题，逐级关闭弹窗 → 群信息子页 → 群信息 → 成员详情 → 群聊 → 首页列表，根页面双击返回键（2 秒内）并提示「再按一次返回键回到桌面」后安全切至后台',
      '左边缘右滑返回手势 + Web/PWA 返回栈：全端支持左边缘右滑返回上一级（附跟手悬浮返回胶囊，不与横向滑动条冲突），移动端浏览器同步维护 History 栈防误关页面',
      'Android 10-16 与 iOS 真机体验精修：新增 CAMERA / RECORD_AUDIO / MODIFY_AUDIO_SETTINGS 原生权限、浅色状态栏深色图标、刘海屏/挖孔屏安全区与 IME 软键盘自动顶起输入框，消除页面回弹抖动与图标路径异常'
    ]
  },
  '1.2.0': {
    title: '全平台桌面端与移动端正式发布 · Antigravity/Codex 5h/周限额雷达与 Muse 到点自动续跑 · 微信/QQ 风格移动端群聊',
    highlights: [
      'CLI 实时限额雷达与 Muse 到点自动续跑（借鉴 Cockpit Tools 并深度发挥 Muse 主动性）：直接调用官方 Antigravity CLI (`agy usage --json`) 与 Codex CLI (`codex app-server`) 实时读取 5h / 周限剩余额度与精确重置倒计时；群聊中 CLI 成员额度耗尽时自动 @Muse总管 报备，Muse 立即查询精确恢复时间并排程，到点后自动核验余量恢复并 @成员 续跑原任务（支持桌面端/移动端随时「立即续跑」或「取消」）',
      '全平台桌面端安装包：同步支持 Windows x64 (.exe)、macOS Apple Silicon & Intel (.dmg)、Linux x64 (.AppImage & .deb)，内嵌各架构原生编译的 Go Tailscale 443 隧道组件，自动更新按系统智能匹配对应安装包',
      '全平台移动端交付：新增 Android 原生安装包 (.apk) 与 iOS 工程/免签包 (.ipa)，并全面升级 /m PWA（支持手机单栏与 iPad/平板双栏自适应），支持独立 App 填写电脑端地址/粘贴配对链接一键直连与局域网/公网无缝热切换',
      '移动端群聊与组织协作完全体：同步桌面端三段非重合导航（项目群/公司大群、部门群、私聊）、步骤 1&2 建群与成员确认卡、@成员派单、实时 150ms 流式输出、成员分析过程与 Git Diff 行内批注回退、以及主机防休眠/健康状态卡',
      '微信 / QQ 风格群聊交互：彻底修复手机端横向撑爆并优化顶部成员滑动条，右上角新增经典「••• 聊天信息」页（5 列成员头像宫格、+/- 拉人移出、修改群名/群公告/工作目录、群共享文件、查找聊天记录与 24h 只读访客外链）',
      'macOS & Linux 体验精修：Finder/Dock 启动自动探测 Homebrew / ~/.local/bin / nvm 等常用 CLI 路径，支持 macOS Dock 图标唤醒与原生 PNG 托盘图标'
    ]
  },
  '1.1.0': {
    title: '旗舰级 UI 视觉焕新 · 隐藏 Git 快照与行内 Diff 批注 · 流式输出与防休眠 · MCP/ACP 生态开放 · Muse Code 官方一键安装',
    highlights: [
      '全新桌面级设计系统视觉焕新（零改动交互逻辑）：冷调三层表面对比、精细微阴影层级、统一品牌超椭圆图标（含 Muse Code / ACP 专属图标）、呼吸光环繁忙状态点与马赛克群头像',
      '隐藏 Git Ref 回合快照与行内 Diff 批注（借鉴 T3 Code）：每次 CLI 执行前后自动拍摄不污染 Git 提交树的隐藏快照，支持未提交/回合/分支三视图审阅、点击行号添加行内批注打包派改与一键安全回退',
      '通用 ACP (Agent Client Protocol) 与外部 MCP 控制平面（POST /mcp）：支持一键接入任意本地 ACP 兼容 CLI；开放标准 Streamable HTTP MCP 服务端（9 大组织编排工具），允许外部 Claude / Codex / ChatGPT 直接协同读写群聊与共享文件',
      'Muse Code CLI 官方一键安装与完整支持：接入 Meta 官方脚本（irm https://dev.meta.ai/install.ps1 | iex）一键安装/更新/卸载，支持实时模型扫描（--list-models）与官方无头模式（muse exec）',
      '全链路工程可靠性增强：增量流式渲染（零磁盘 I/O 抖动）、系统级智能防休眠（带 60s 宽限期与内存/磁盘健康监控）、Token 预算可控交接上下文、Ctrl+K 全局命令面板、一键 AI 排障自检、24 小时只读访客外链、交互空间本地图片自包含内联与工作流状态磁盘持久化'
    ]
  },
  '1.0.0': {
    title: '项目群聊与部门协作 · 独立多窗口实时联动 · 播客原生播放 · 手机直连 (/m) 与 Muse 自主榜单检索',
    highlights: [
      '全新三栏组织协作工作台：左侧整合为「项目群（默认总控台置顶为公司大群）/ 部门群 / 私聊」，消除项目与群聊重合；支持拉员工/部门主管进群、五步选人确认与部门级联派活',
      '右侧 CLI 分析过程收拢与独立小窗：项目下的各 CLI 对话自动归集到群聊右侧，双击成员弹出独立小窗实时查看分析过程与对话（仅查看不入左侧私聊，发消息后自动沉淀至私聊）',
      '全聊天窗口独立多开联动：项目群、部门群、私聊、成员过程窗与 Muse 总管均支持单独弹出窗口并排观察实时跨群联动',
      '原生「播客」音频支持（三层自动捕获 + HTTP 206 拖拽播放 + 桌面端与手机 `/m` 锁屏播放控制）、手机直连 `/m` PWA（支持自定义固定配对码）、原生语音输入、Muse 思考过程展示、自主思考开关、零丢失上下文总线、以及移除飞书通道',
      '每日大模型榜单升级为由 Muse 自主全网检索（不再限定固定三网址），动态跟踪最新最具公信力的评测梯队'
    ]
  },
  '0.9.0': {
    title: 'Muse 交互空间公网托管与跨源捕获 · Markdown 文档专栏与阅读器 · 原生对话持久化 · 自主思考推送修复',
    highlights: [
      '全新「✨ 交互空间 (HTML)」双端直达引擎：支持跨源读取 Muse 空间 iframe 或自动接管下载的 .html 文件，借公网隧道托管为带随机口令的在线链接（手机飞书点开保留 100% 切换/筛选互动按钮），附带首屏预览图、桌面全屏交互预览窗及按需静态离线 PDF 存档',
      '全新「📝 Markdown 文档 (MD)」右侧专栏与内置排版阅读器：自动接管 Muse 下载的 .md 文件、云端调研落盘与 POST /api/v1/docs/save 接口，原生对话识别 MD 卡片，支持桌面端全屏排版阅读、一键发送 .md 原文件到飞书及本地打开',
      '原生对话历史磁盘持久化（重启秒恢复上次上下文、切换标签零闪烁）+ 输入框草稿持久化（切换 CLI 管理/设置页或重启绝不丢失未发送文字）',
      '全面重构 Meta Muse StyleX 通用气泡几何识别：彻底修复高卡片/MD 卡片被视口裁剪、后台未自动滚底及重启吞掉隔夜自主思考消息的问题，桌面提问与自主思考消息均实时同步到原生对话与手机飞书'
    ]
  },
  '0.8.0': {
    title: '全局画像与工作细分固定分组 · 三合一自有服务器公网中心 · 精简飞书顺序指引 · Muse 云端榜单与代理更新',
    highlights: [
      '「🤖 Muse 智能决策组」纯粹全由 Muse 结合全局用户画像自主决策，支持点击「+ 添加固定分组」按工作场景细分（支持重命名、任务前按分组名匹配 A/B/C 三选一推荐，以及飞书图文 + ABCD 单字母秒回）',
      '全新三合一公网接入中心：支持内置永久免费域名、自有云服务器 SSH 反向隧道（免装 frps、127.0.0.1 反代模式与 Caddy/Nginx 模板）及已有公网域名/frp/路由端口映射，附一键公网连通性检测',
      '全新精简的飞书 6 步顺序引导：快捷代填与 App ID / Secret / 长连接全部内嵌进对应步骤，支持每步手动确认推进、每步独立指引开关、高透毛玻璃上方避让与鼠标靠近渐隐',
      '切换在线更新与榜单刷新为 Electron 原生系统代理通道（支持 Win10/11 系统代理 + GitHub releases.atom 无 API 限流检测）与 Muse 海外云端联网拉取权威榜单'
    ]
  },
  '0.7.0': {
    title: '飞书双向看图与话题隔离 · 额度触顶无缝接力 · Muse 隐私脱敏接管飞书配置',
    highlights: [
      '飞书体感升级：收到消息 0.2 秒贴 👀 (OnIt) 表情，支持手机直接发报错截图给 Muse 与本地 CLI 看图修 Bug，并支持话题串回复隔离多任务',
      '额度用完不断档：精准识别 CLI 429 / 限额报错，自动由 Muse 在同一工作区无缝移交备选 CLI 接力；单 CLI 时支持冷却倒计时自动续跑',
      '重构初始向导顺序（先打通隧道与 Muse，再配飞书），新增「让 Muse 智能接管飞书配置」：内置本地隐私脱敏护盾，密钥全程本机自动托管、Muse 零接触任何敏感凭证'
    ]
  },
  '0.6.3': {
    title: '彻底修复飞书一键代配跳窗口与页面滚动点偏问题',
    highlights: [
      '改用免滚动 DOM 节点直接锁定点击与 preventScroll 聚焦输入，彻底消除识别画框后页面下滑导致的误点',
      '锁死飞书开放平台视图的新窗口弹窗拦截（屏蔽说明文档外链抢占窗口），确保机器人能力稳定在同一窗口添加成功',
      '保留在线检查更新、一键下载自动覆盖升级与启动更新检测开关'
    ]
  },
  '0.6.2': {
    title: '支持在线检测与一键安装更新 · 升级后更新说明提示',
    highlights: [
      '软件设置新增「检查更新」与「一键下载并自动安装新版本」，支持显示实时下载进度',
      '新增「启动时自动检测一次更新」开关（可在软件设置随时勾选或关闭）',
      '每次版本升级后首次打开软件，自动弹出简洁明了的「本次更新内容」卡片',
      '保留并优化飞书开放平台 6 步可视自动代配（原生剪贴板写入权限 JSON）与本地浏览器双通道'
    ]
  },
  '0.6.1': {
    title: '修复飞书一键自动代配与 6 步核对清单',
    highlights: [
      '采用原生硬件点击 + 系统剪贴板真粘贴写入飞书 Monaco 权限编辑器，彻底解决 JSON 未导入问题',
      '加入页面顶部实时步骤浮窗与绿色点击高亮节奏，并输出 6 步逐项校验结果清单'
    ]
  },
  '0.6.0': {
    title: '本地真实 IP 浏览器双通道与一键自动代配',
    highlights: [
      '自动检测并一键唤醒本机 Chrome 官方 Muse from Meta 插件，内置 /api/v1/browser/* 本地受控浏览器防风控',
      '新增飞书开放平台扫码后一键自动代配与 Tailscale 授权窗口自动点击 Connect / Enable Funnel'
    ]
  },
  '0.5.1': {
    title: 'HTTP 静默云端同步与对话界面零冗余净化',
    highlights: [
      '取消配置修改后的 Rev #N 协议刷屏，改为随 HTTP 接口 _livePolicy 实时静默生效',
      '原生对话界面将协议握手与本地 CLI 执行回执自动折叠为清爽的单行胶囊'
    ]
  },
  '0.5.0': {
    title: '云端探路协同 · 主动思考实时触达 · 未决议题池',
    highlights: [
      '发挥 Muse 海外云端联网与网页操作特长，调研结论可一键落盘供本地 CLI 施工',
      '后台捕捉 Muse 跨时间主动思考追问并推送到手机飞书与桌面通知（支持夜间免打扰时段）',
      '右侧栏新增「未决议题池」与像素小人灵感灯泡动画'
    ]
  }
};

function cleanVer(v: string): string {
  return (v || '').trim().replace(/^v/i, '');
}

export function compareSemver(a: string, b: string): number {
  const pa = cleanVer(a).split('.').map((x) => Number.parseInt(x, 10) || 0);
  const pb = cleanVer(b).split('.').map((x) => Number.parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function parseReleaseHighlights(markdownBody: string, ver: string): string[] {
  const lines = (markdownBody || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^[-*•]\s+/.test(l))
    .map((l) =>
      l
        .replace(/^[-*•]\s+/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .trim()
    )
    .filter((l) => l.length >= 4);

  if (lines.length > 0) return lines.slice(0, 5);
  const builtin = BUILTIN_RELEASE_HIGHLIGHTS[cleanVer(ver)];
  if (builtin) return builtin.highlights;
  return [`MuseDeck v${cleanVer(ver)} 常规体验优化与问题修复`];
}

function getNotesCachePath(): string {
  const dir = path.join(app.getPath('userData'), 'fmc-data');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'release-notes-cache.json');
}

export function saveCachedReleaseNotes(version: string, title: string, highlights: string[]): void {
  try {
    const p = getNotesCachePath();
    let map: Record<string, { title: string; highlights: string[] }> = {};
    if (fs.existsSync(p)) {
      map = JSON.parse(fs.readFileSync(p, 'utf-8')) as typeof map;
    }
    map[cleanVer(version)] = { title, highlights };
    fs.writeFileSync(p, JSON.stringify(map, null, 2), 'utf-8');
  } catch {
    // ignore cache write error
  }
}

export function resolveWhatsNewForVersion(version: string): { title: string; highlights: string[] } {
  const v = cleanVer(version);
  // Prefer builtin curated Chinese summary when available
  if (BUILTIN_RELEASE_HIGHLIGHTS[v]) {
    return BUILTIN_RELEASE_HIGHLIGHTS[v];
  }
  try {
    const p = getNotesCachePath();
    if (fs.existsSync(p)) {
      const map = JSON.parse(fs.readFileSync(p, 'utf-8')) as Record<
        string,
        { title: string; highlights: string[] }
      >;
      if (map[v] && map[v].highlights?.length > 0) {
        return map[v];
      }
    }
  } catch {
    // ignore
  }
  return {
    title: `已升级至 MuseDeck v${v}`,
    highlights: [`欢迎使用 MuseDeck v${v}，本次更新包含稳定性提升与细节体验优化。`]
  };
}

async function proxyAwareFetch(
  url: string,
  init: {
    headers?: Record<string, string>;
    redirect?: 'follow' | 'error' | 'manual';
    timeoutMs?: number;
  } = {}
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs || 15000);
  try {
    // Electron net.fetch uses Chromium's network stack and automatically honors Windows System Proxy / PAC / TUN!
    return await net.fetch(url, {
      headers: init.headers,
      redirect: init.redirect || 'follow',
      signal: controller.signal
    });
  } catch (netErr) {
    // Fallback to Node fetch in case net.fetch is unavailable
    try {
      return await fetch(url, {
        headers: init.headers,
        redirect: init.redirect || 'follow',
        signal: controller.signal
      });
    } catch {
      throw netErr;
    }
  } finally {
    clearTimeout(timer);
  }
}

function defaultDownloadUrlForPlatform(latest: string): string {
  const base = `https://github.com/${GITHUB_REPO}/releases/download/v${latest}`;
  if (process.platform === 'darwin') {
    const archTag = process.arch === 'arm64' ? 'arm64' : 'x64';
    return `${base}/MuseDeck-${latest}-${archTag}.dmg`;
  }
  if (process.platform === 'linux') {
    const archTag = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    return `${base}/MuseDeck-${latest}-${archTag}.AppImage`;
  }
  return `${base}/MuseDeck-Setup-${latest}.exe`;
}

function pickPlatformDownloadAsset(
  assets: Array<{ name?: string; browser_download_url?: string }>,
  latest: string
): string {
  if (process.platform === 'darwin') {
    const archKey = process.arch === 'arm64' ? 'arm64' : 'x64';
    const exact = assets.find((a) => {
      const n = (a.name || '').toLowerCase();
      return n.endsWith('.dmg') && n.includes(archKey);
    });
    const anyDmg = assets.find((a) => (a.name || '').toLowerCase().endsWith('.dmg'));
    return (exact || anyDmg)?.browser_download_url || defaultDownloadUrlForPlatform(latest);
  }
  if (process.platform === 'linux') {
    const appImg = assets.find((a) => (a.name || '').toLowerCase().endsWith('.appimage'));
    const deb = assets.find((a) => (a.name || '').toLowerCase().endsWith('.deb'));
    return (appImg || deb)?.browser_download_url || defaultDownloadUrlForPlatform(latest);
  }
  const exe = assets.find((a) => (a.name || '').toLowerCase().endsWith('.exe'));
  return exe?.browser_download_url || defaultDownloadUrlForPlatform(latest);
}

export async function checkAppUpdate(currentVersion: string): Promise<AppUpdateCheckResult> {
  const cur = cleanVer(currentVersion);
  const nowIso = new Date().toISOString();
  const diagNotes: string[] = [];

  // Channel 1: Official GitHub Releases REST API (via Chromium net.fetch -> honors Win10/11 system proxy)
  try {
    const resp = await proxyAwareFetch(GITHUB_API_LATEST, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `MuseDeck-Desktop/${cur}`
      },
      timeoutMs: 12000
    });
    if (resp.ok) {
      const data = (await resp.json()) as {
        tag_name?: string;
        name?: string;
        body?: string;
        html_url?: string;
        published_at?: string;
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };
      const latest = cleanVer(data.tag_name || '');
      if (latest) {
        const hasUpdate = compareSemver(latest, cur) > 0;
        const downloadUrl = pickPlatformDownloadAsset(data.assets || [], latest);
        const highlights = parseReleaseHighlights(data.body || '', latest);
        if (hasUpdate) {
          saveCachedReleaseNotes(latest, data.name || `MuseDeck v${latest}`, highlights);
        }
        return {
          ok: true,
          currentVersion: cur,
          latestVersion: latest,
          hasUpdate,
          releaseTitle: data.name || `MuseDeck v${latest}`,
          highlights,
          rawNotes: data.body || '',
          downloadUrl,
          htmlUrl: data.html_url || `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`,
          publishedAt: data.published_at,
          checkedAt: nowIso
        };
      }
    } else {
      diagNotes.push(`API=${resp.status}`);
    }
  } catch (e) {
    diagNotes.push(`API=${e instanceof Error ? e.message : 'err'}`);
  }

  // Channel 2: Zero rate-limit GitHub Releases Atom XML feed (immune to shared proxy IP 403 limits!)
  try {
    const atomResp = await proxyAwareFetch(GITHUB_ATOM_RELEASES, {
      headers: {
        Accept: 'application/atom+xml, application/xml, text/xml',
        'User-Agent': `MuseDeck-Desktop/${cur}`
      },
      timeoutMs: 12000
    });
    if (atomResp.ok) {
      const xml = await atomResp.text();
      const firstEntry = xml.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1] || '';
      const tagMatch =
        firstEntry.match(/\/releases\/tag\/v?([\d.]+)/i) ||
        xml.match(/\/releases\/tag\/v?([\d.]+)/i);
      if (tagMatch) {
        const latest = cleanVer(tagMatch[1]);
        const titleRaw = (firstEntry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')
          .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
          .replace(/&amp;/g, '&')
          .trim();
        const contentRaw = (firstEntry.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] || '')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&')
          .replace(/&quot;/g, '"');
        const liMatches = Array.from(contentRaw.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi))
          .map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
          .filter((t) => t.length >= 4 && t.length <= 200)
          .slice(0, 5);
        const highlights =
          liMatches.length > 0
            ? liMatches
            : BUILTIN_RELEASE_HIGHLIGHTS[latest]?.highlights || [
                `发现新版本 MuseDeck v${latest}，点击可下载更新安装包`
              ];
        const hasUpdate = compareSemver(latest, cur) > 0;
        const releaseTitle = titleRaw || `MuseDeck v${latest}`;
        if (hasUpdate) {
          saveCachedReleaseNotes(latest, releaseTitle, highlights);
        }
        return {
          ok: true,
          currentVersion: cur,
          latestVersion: latest,
          hasUpdate,
          releaseTitle,
          highlights,
          downloadUrl: defaultDownloadUrlForPlatform(latest),
          htmlUrl: `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`,
          checkedAt: nowIso
        };
      }
      diagNotes.push(`Atom=200(no-tag)`);
    } else {
      diagNotes.push(`Atom=${atomResp.status}`);
    }
  } catch (e) {
    diagNotes.push(`Atom=${e instanceof Error ? e.message : 'err'}`);
  }

  // Channel 3: GitHub /releases/latest HTML & Redirect fallback (checks finalUrl, Location header AND HTML body!)
  try {
    const webResp = await proxyAwareFetch(GITHUB_WEB_LATEST, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
      },
      timeoutMs: 14000
    });
    const html = await webResp.text();
    const finalUrl = webResp.url || '';
    const locHeader = webResp.headers.get('location') || '';
    const tagMatch =
      finalUrl.match(/\/releases\/tag\/v?([\d.]+)/i) ||
      locHeader.match(/\/releases\/tag\/v?([\d.]+)/i) ||
      html.match(new RegExp(`${GITHUB_REPO.replace('/', '\\/')}/releases/tag/v?([\\d.]+)`, 'i')) ||
      html.match(/\/releases\/tag\/v?([\d.]+)/i);
    if (tagMatch) {
      const latest = cleanVer(tagMatch[1]);
      const liMatches = Array.from(html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi))
        .map((m) =>
          m[1]
            .replace(/<[^>]+>/g, ' ')
            .replace(/&amp;|&quot;|&#39;|&lt;|&gt;/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        )
        .filter((t) => t.length >= 8 && t.length <= 180)
        .slice(0, 4);
      const highlights =
        liMatches.length > 0
          ? liMatches
          : BUILTIN_RELEASE_HIGHLIGHTS[latest]?.highlights || [
              `发现新版本 MuseDeck v${latest}，点击可下载更新安装包`
            ];
      const hasUpdate = compareSemver(latest, cur) > 0;
      if (hasUpdate) {
        saveCachedReleaseNotes(latest, `MuseDeck v${latest}`, highlights);
      }
      return {
        ok: true,
        currentVersion: cur,
        latestVersion: latest,
        hasUpdate,
        releaseTitle: `MuseDeck v${latest}`,
        highlights,
        downloadUrl: `https://github.com/${GITHUB_REPO}/releases/download/v${latest}/MuseDeck-Setup-${latest}.exe`,
        htmlUrl: `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`,
        checkedAt: nowIso
      };
    }
    diagNotes.push(`Web=${webResp.status}(no-tag)`);
  } catch (err) {
    diagNotes.push(`Web=${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    ok: false,
    currentVersion: cur,
    latestVersion: cur,
    hasUpdate: false,
    highlights: [],
    htmlUrl: `https://github.com/${GITHUB_REPO}/releases`,
    checkedAt: nowIso,
    error: `暂时无法解析 GitHub 最新版本信息（${diagNotes.join(' | ')}）`
  };
}

export async function downloadAndInstallUpdate(params: {
  downloadUrl: string;
  version: string;
  highlights?: string[];
  onProgress: (p: { percent: number; transferredMB: string; totalMB: string }) => void;
  onBeforeQuitAndInstall: () => void;
}): Promise<{ ok: boolean; message: string }> {
  const ver = cleanVer(params.version);
  if (params.highlights && params.highlights.length > 0) {
    saveCachedReleaseNotes(ver, `MuseDeck v${ver}`, params.highlights);
  }
  const dir = path.join(app.getPath('temp'), 'MuseDeck-Updates');
  fs.mkdirSync(dir, { recursive: true });
  const extFromUrl = (() => {
    const cleanPath = params.downloadUrl.split('?')[0].toLowerCase();
    if (cleanPath.endsWith('.dmg')) return '.dmg';
    if (cleanPath.endsWith('.appimage')) return '.AppImage';
    if (cleanPath.endsWith('.deb')) return '.deb';
    return '.exe';
  })();
  const destPath = path.join(dir, `MuseDeck-Update-${ver}${extFromUrl}`);

  try {
    // Use Electron net.fetch so installer download ALSO honors Windows System Proxy & follows GitHub CDN redirects!
    const resp = await net.fetch(params.downloadUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent': `MuseDeck-Updater/${app.getVersion()}`
      }
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const total = Number.parseInt(resp.headers.get('content-length') || '0', 10) || 0;
    const reader = resp.body?.getReader();
    if (!reader) {
      const arr = Buffer.from(await resp.arrayBuffer());
      fs.writeFileSync(destPath, arr);
      params.onProgress({
        percent: 100,
        transferredMB: (arr.length / (1024 * 1024)).toFixed(1),
        totalMB: (arr.length / (1024 * 1024)).toFixed(1)
      });
    } else {
      const file = fs.createWriteStream(destPath);
      let received = 0;
      let lastEmit = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            if (!file.write(buf)) {
              await new Promise<void>((r) => file.once('drain', r));
            }
            received += buf.byteLength;
            const now = Date.now();
            if (now - lastEmit > 150 || (total > 0 && received >= total)) {
              lastEmit = now;
              const pct = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 50;
              params.onProgress({
                percent: pct,
                transferredMB: (received / (1024 * 1024)).toFixed(1),
                totalMB: total > 0 ? (total / (1024 * 1024)).toFixed(1) : '?'
              });
            }
          }
        }
        await new Promise<void>((resolve, reject) => {
          file.end(() => resolve());
          file.on('error', reject);
        });
      } catch (streamErr) {
        file.destroy();
        try {
          fs.unlinkSync(destPath);
        } catch {
          // ignore
        }
        throw streamErr;
      }
    }

    const stat = fs.statSync(destPath);
    if (stat.size < 1024 * 1024) {
      throw new Error('下载的安装包体积异常，请改用浏览器前往 GitHub 下载');
    }

    if (process.platform === 'win32') {
      const child = spawn(destPath, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });
      child.unref();
      setTimeout(() => {
        params.onBeforeQuitAndInstall();
      }, 650);
      return { ok: true, message: '安装包下载完成，正在拉起更新向导...' };
    }

    if (extFromUrl === '.AppImage') {
      try {
        fs.chmodSync(destPath, 0o755);
      } catch {
        // ignore
      }
    }
    await shell.openPath(destPath);
    return {
      ok: true,
      message:
        process.platform === 'darwin'
          ? '新版本 DMG 已下载并打开，请拖入「应用程序」文件夹完成覆盖升级'
          : `新版本安装包已下载至 ${destPath}`
    };
  } catch (err) {
    return {
      ok: false,
      message: `自动下载失败：${err instanceof Error ? err.message : String(err)}（你可点击前往 GitHub 手动下载）`
    };
  }
}

export interface MobileAppUpdateCheckResult {
  ok: boolean;
  platform: 'android' | 'ios' | 'web';
  clientVersion: string;
  desktopVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  desktopHasUpdate: boolean;
  releaseTitle?: string;
  highlights: string[];
  androidApkUrl: string;
  androidApkName: string;
  androidApkSize?: number;
  iosIpaUrl: string;
  iosIpaName: string;
  htmlUrl: string;
  publishedAt?: string;
  checkedAt: string;
  error?: string;
}

interface CachedMobileRelease {
  fetchedAt: number;
  latestVersion: string;
  releaseTitle: string;
  highlights: string[];
  androidApkUrl: string;
  androidApkName: string;
  androidApkSize?: number;
  iosIpaUrl: string;
  iosIpaName: string;
  htmlUrl: string;
  publishedAt?: string;
}

const MOBILE_RELEASE_CACHE_TTL_MS = 30_000;
let cachedMobileRelease: CachedMobileRelease | null = null;
const verifiedApkUrlsByVersion = new Map<string, string>();

const SAFE_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const TRUSTED_RELEASE_PREFIX = `https://github.com/${GITHUB_REPO}/releases/download/`;

function defaultAndroidApkUrl(ver: string): string {
  return `${TRUSTED_RELEASE_PREFIX}v${ver}/MuseDeck-${ver}-Android.apk`;
}

function defaultIosIpaUrl(ver: string): string {
  return `${TRUSTED_RELEASE_PREFIX}v${ver}/MuseDeck-${ver}-iOS-unsigned.ipa`;
}

export function resolveTrustedMobileApkUrl(version: string): { url: string; fileName: string } | null {
  const ver = cleanVer(version);
  if (!SAFE_VERSION_RE.test(ver)) return null;
  const cached = verifiedApkUrlsByVersion.get(ver);
  if (cached && cached.startsWith(TRUSTED_RELEASE_PREFIX) && cached.toLowerCase().endsWith('.apk')) {
    const fileName = cached.split('/').pop() || `MuseDeck-${ver}-Android.apk`;
    return { url: cached, fileName };
  }
  return {
    url: defaultAndroidApkUrl(ver),
    fileName: `MuseDeck-${ver}-Android.apk`
  };
}

export async function fetchTrustedMobileApk(version: string): Promise<{
  ok: boolean;
  response?: Response;
  fileName?: string;
  error?: string;
}> {
  const resolved = resolveTrustedMobileApkUrl(version);
  if (!resolved) {
    return { ok: false, error: '无效的版本号格式' };
  }
  try {
    const resp = await proxyAwareFetch(resolved.url, {
      redirect: 'follow',
      headers: {
        Accept: 'application/octet-stream, application/vnd.android.package-archive, */*',
        'User-Agent': `MuseDeck-MobileUpdater/${cleanVer(version)}`
      },
      timeoutMs: 180_000
    });
    if (!resp.ok) {
      return { ok: false, error: `GitHub 下载返回 HTTP ${resp.status}` };
    }
    return { ok: true, response: resp, fileName: resolved.fileName };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function fetchLatestMobileRelease(force = false): Promise<{
  release?: CachedMobileRelease;
  error?: string;
}> {
  const now = Date.now();
  if (!force && cachedMobileRelease && now - cachedMobileRelease.fetchedAt < MOBILE_RELEASE_CACHE_TTL_MS) {
    return { release: cachedMobileRelease };
  }

  const diagNotes: string[] = [];

  // Channel 1: Official GitHub Releases REST API (gives exact asset URLs + file size)
  try {
    const resp = await proxyAwareFetch(GITHUB_API_LATEST, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'MuseDeck-MobileUpdater'
      },
      timeoutMs: 12000
    });
    if (resp.ok) {
      const data = (await resp.json()) as {
        tag_name?: string;
        name?: string;
        body?: string;
        html_url?: string;
        published_at?: string;
        assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
      };
      const latest = cleanVer(data.tag_name || '');
      if (latest) {
        const assets = Array.isArray(data.assets) ? data.assets : [];
        const apkAsset = assets.find((a) => (a.name || '').toLowerCase().endsWith('.apk'));
        const ipaAsset = assets.find((a) => (a.name || '').toLowerCase().endsWith('.ipa'));
        const androidApkUrl =
          apkAsset?.browser_download_url && apkAsset.browser_download_url.startsWith(TRUSTED_RELEASE_PREFIX)
            ? apkAsset.browser_download_url
            : defaultAndroidApkUrl(latest);
        const androidApkName = apkAsset?.name || `MuseDeck-${latest}-Android.apk`;
        const iosIpaUrl =
          ipaAsset?.browser_download_url && ipaAsset.browser_download_url.startsWith(TRUSTED_RELEASE_PREFIX)
            ? ipaAsset.browser_download_url
            : defaultIosIpaUrl(latest);
        const iosIpaName = ipaAsset?.name || `MuseDeck-${latest}-iOS-unsigned.ipa`;
        const highlights = parseReleaseHighlights(data.body || '', latest);
        const rel: CachedMobileRelease = {
          fetchedAt: now,
          latestVersion: latest,
          releaseTitle: data.name || `MuseDeck v${latest}`,
          highlights,
          androidApkUrl,
          androidApkName,
          androidApkSize: typeof apkAsset?.size === 'number' && apkAsset.size > 0 ? apkAsset.size : undefined,
          iosIpaUrl,
          iosIpaName,
          htmlUrl: data.html_url || `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`,
          publishedAt: data.published_at
        };
        cachedMobileRelease = rel;
        verifiedApkUrlsByVersion.set(latest, androidApkUrl);
        return { release: rel };
      }
    } else {
      diagNotes.push(`API=${resp.status}`);
    }
  } catch (e) {
    diagNotes.push(`API=${e instanceof Error ? e.message : 'err'}`);
  }

  // Channel 2: GitHub Releases Atom XML feed (immune to shared proxy IP API rate limits)
  try {
    const atomResp = await proxyAwareFetch(GITHUB_ATOM_RELEASES, {
      headers: {
        Accept: 'application/atom+xml, application/xml, text/xml',
        'User-Agent': 'MuseDeck-MobileUpdater'
      },
      timeoutMs: 12000
    });
    if (atomResp.ok) {
      const xml = await atomResp.text();
      const firstEntry = xml.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1] || '';
      const tagMatch =
        firstEntry.match(/\/releases\/tag\/v?([\d.]+)/i) ||
        xml.match(/\/releases\/tag\/v?([\d.]+)/i);
      if (tagMatch) {
        const latest = cleanVer(tagMatch[1]);
        const titleRaw = (firstEntry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')
          .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
          .replace(/&amp;/g, '&')
          .trim();
        const contentRaw = (firstEntry.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] || '')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&')
          .replace(/&quot;/g, '"');
        const liMatches = Array.from(contentRaw.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi))
          .map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
          .filter((t) => t.length >= 4 && t.length <= 200)
          .slice(0, 5);
        const highlights =
          liMatches.length > 0
            ? liMatches
            : BUILTIN_RELEASE_HIGHLIGHTS[latest]?.highlights || [
                `发现新版本 MuseDeck v${latest}，点击即可更新`
              ];
        const androidApkUrl = defaultAndroidApkUrl(latest);
        const rel: CachedMobileRelease = {
          fetchedAt: now,
          latestVersion: latest,
          releaseTitle: titleRaw || `MuseDeck v${latest}`,
          highlights,
          androidApkUrl,
          androidApkName: `MuseDeck-${latest}-Android.apk`,
          iosIpaUrl: defaultIosIpaUrl(latest),
          iosIpaName: `MuseDeck-${latest}-iOS-unsigned.ipa`,
          htmlUrl: `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`
        };
        cachedMobileRelease = rel;
        verifiedApkUrlsByVersion.set(latest, androidApkUrl);
        return { release: rel };
      }
      diagNotes.push('Atom=200(no-tag)');
    } else {
      diagNotes.push(`Atom=${atomResp.status}`);
    }
  } catch (e) {
    diagNotes.push(`Atom=${e instanceof Error ? e.message : 'err'}`);
  }

  // Channel 3: GitHub /releases/latest web redirect fallback
  try {
    const webResp = await proxyAwareFetch(GITHUB_WEB_LATEST, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
      },
      timeoutMs: 14000
    });
    const html = await webResp.text();
    const finalUrl = webResp.url || '';
    const locHeader = webResp.headers.get('location') || '';
    const tagMatch =
      finalUrl.match(/\/releases\/tag\/v?([\d.]+)/i) ||
      locHeader.match(/\/releases\/tag\/v?([\d.]+)/i) ||
      html.match(new RegExp(`${GITHUB_REPO.replace('/', '\\/')}/releases/tag/v?([\\d.]+)`, 'i')) ||
      html.match(/\/releases\/tag\/v?([\d.]+)/i);
    if (tagMatch) {
      const latest = cleanVer(tagMatch[1]);
      const highlights = BUILTIN_RELEASE_HIGHLIGHTS[latest]?.highlights || [
        `发现新版本 MuseDeck v${latest}，点击即可更新`
      ];
      const androidApkUrl = defaultAndroidApkUrl(latest);
      const rel: CachedMobileRelease = {
        fetchedAt: now,
        latestVersion: latest,
        releaseTitle: `MuseDeck v${latest}`,
        highlights,
        androidApkUrl,
        androidApkName: `MuseDeck-${latest}-Android.apk`,
        iosIpaUrl: defaultIosIpaUrl(latest),
        iosIpaName: `MuseDeck-${latest}-iOS-unsigned.ipa`,
        htmlUrl: `https://github.com/${GITHUB_REPO}/releases/tag/v${latest}`
      };
      cachedMobileRelease = rel;
      verifiedApkUrlsByVersion.set(latest, androidApkUrl);
      return { release: rel };
    }
    diagNotes.push(`Web=${webResp.status}(no-tag)`);
  } catch (e) {
    diagNotes.push(`Web=${e instanceof Error ? e.message : 'err'}`);
  }

  return {
    error: `暂时无法获取 GitHub 最新版本信息（${diagNotes.join(' | ')}）`
  };
}

export async function checkMobileAppUpdate(params: {
  clientVersion: string;
  platform: 'android' | 'ios' | 'web';
  desktopVersion: string;
  force?: boolean;
}): Promise<MobileAppUpdateCheckResult> {
  const deskVer = cleanVer(params.desktopVersion || '0.0.0');
  const cliVer = cleanVer(params.clientVersion || deskVer || '0.0.0');
  const nowIso = new Date().toISOString();
  const { release, error } = await fetchLatestMobileRelease(Boolean(params.force));
  if (!release) {
    return {
      ok: false,
      platform: params.platform,
      clientVersion: cliVer,
      desktopVersion: deskVer,
      latestVersion: cliVer,
      hasUpdate: false,
      desktopHasUpdate: false,
      highlights: [],
      androidApkUrl: defaultAndroidApkUrl(deskVer),
      androidApkName: `MuseDeck-${deskVer}-Android.apk`,
      iosIpaUrl: defaultIosIpaUrl(deskVer),
      iosIpaName: `MuseDeck-${deskVer}-iOS-unsigned.ipa`,
      htmlUrl: `https://github.com/${GITHUB_REPO}/releases`,
      checkedAt: nowIso,
      error: error || '检测更新失败'
    };
  }
  const hasUpdate =
    params.platform === 'web'
      ? compareSemver(release.latestVersion, deskVer) > 0
      : compareSemver(release.latestVersion, cliVer) > 0;
  const desktopHasUpdate = compareSemver(release.latestVersion, deskVer) > 0;
  return {
    ok: true,
    platform: params.platform,
    clientVersion: cliVer,
    desktopVersion: deskVer,
    latestVersion: release.latestVersion,
    hasUpdate,
    desktopHasUpdate,
    releaseTitle: release.releaseTitle,
    highlights: release.highlights,
    androidApkUrl: release.androidApkUrl,
    androidApkName: release.androidApkName,
    androidApkSize: release.androidApkSize,
    iosIpaUrl: release.iosIpaUrl,
    iosIpaName: release.iosIpaName,
    htmlUrl: release.htmlUrl,
    publishedAt: release.publishedAt,
    checkedAt: nowIso
  };
}
