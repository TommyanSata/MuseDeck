<div align="center">
  <img src="build/icon.png" alt="MuseDeck" width="84" />
  <h1>MuseDeck</h1>
  <p><strong>把 Codex、Claude Code 和 Gemini CLI 拉进同一个项目群。</strong></p>
  <p>接着已有会话开发，换个工具做审查，出门用手机验收。</p>
  <p><a href="README.md">English</a> · <a href="README_zh.md">简体中文</a></p>
  <p>
    <a href="https://github.com/TommyanSata/MuseDeck/releases/latest"><img src="https://img.shields.io/github/v/release/TommyanSata/MuseDeck?style=flat-square&amp;color=4f46e5" alt="GitHub Release" /></a>
    <a href=".github/workflows/release.yml"><img src="https://img.shields.io/badge/desktop-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-334155?style=flat-square" alt="Windows, macOS, Linux" /></a>
    <img src="https://img.shields.io/badge/mobile-Android%20%C2%B7%20iOS-047857?style=flat-square" alt="Android, iOS" />
  </p>
  <p><a href="https://github.com/TommyanSata/MuseDeck/releases/latest"><strong>下载安装包</strong></a> · <a href="#第一次使用">第一次使用</a> · <a href="#从源码运行">从源码运行</a> · <a href="https://github.com/TommyanSata/MuseDeck/issues">Issues</a></p>
</div>

**MuseDeck 是一个在你电脑上运行的多 CLI 协作工作台。** 一个项目做了一半，想换个模型审查，往往要先翻出旧对话，解释当初为什么这么改。MuseDeck 把这些决定留在项目里，下一位接手的成员可以从交接记录开始。

![项目群示例，Codex 实现 CSV 导出，Claude Code 指出零值被误删，Codex 根据反馈补上回归测试](docs/screenshots/project-zh.png)

*实际界面，模拟对话。导出 `[0, null, 7]` 要得到 `0,,7`。谁发现问题、谁负责修改、怎样才算修好，都留在同一个项目群里。*

## 换一个工具，项目怎么接着做？

| 你正在做的事 | MuseDeck 怎样处理 |
| --- | --- |
| 从 Codex 或 Claude Code 继续昨天的工作 | 按项目目录发现本地会话，预览后选择导入。工具、工作区和主会话绑定匹配时，原成员可尝试原生续聊。 |
| 把实现交给另一种 CLI 审查 | 按权限和长度预算，从项目知识库、近期群聊、相关任务及交接记录中提取上下文。新工具读到的是交接材料，原会话仍归原工具。 |
| 回到原客户端又改了几处 | 在群里同步已绑定会话和 Git 进度。Antigravity 支持导入可识别的本地记录与产物，后续通过知识库交接。 |
| 同一个问题第二次出现 | 验收时写下具体批注。下次给同一项目的同一成员派单，最多带入最近三条批注，以及岗位方法和验收标准。 |

知识库里可以维护架构、约定、已知问题、待办和决策。修改文档后能查看历史版本，加载旧稿核对再保存。实现可查阅 [会话扫描](electron/sessionScanner.ts)、[项目知识库](electron/projectBrain.ts) 和 [群内派单](electron/groupOrgManager.ts)。

## 第一次使用

1. **[下载桌面端](https://github.com/TommyanSata/MuseDeck/releases/latest)**。Windows x64 选安装程序，macOS 按芯片选 arm64 或 x64 的 DMG，Linux x64 选 AppImage 或 deb。各版本实际提供的文件以下载页为准。
2. **接入自己的工具**。先确保一个 CLI 能在终端独立工作，再到「智能体管理」检测、启用并保存可用模型（支持 Codex、Claude Code、Gemini CLI、Antigravity CLI 及自定义 ACP Agent）。使用云端 Muse 时，按向导登录 Meta Muse 并配置连接。各工具使用自己的账号、额度和计费方式。
3. **选一个小项目试手**。点击「Muse 能做什么」→「导入本地会话」，或输入 `帮我导入本地 Codex 会话`。授权本次扫描，选目录、勾选会话、检查预览后确认。只有代码目录也可以直接「建立项目群」。
4. **先看交接，再派单**。打开「项目知识库」，核对原来的约定和待办。只读入驻适合先查档，当前只读执行仅支持内置 Codex。要让其他 CLI 实际运行，先检查项目授权，再切换到合适的协作模式。
5. **做一次可验证的交接**。在群里用 `@` 选择已有成员。先让实现者修改，再让审查者独立检查，最后在「验收任务」写下结论。

> [!TIP]
> 先用一个项目群就能开始。下面是两个可以按顺序发送的任务，成员名换成你自己的。
>
> `@实现 处理 CSV 导出里的缺测值，保留数字 0，附上回归测试。`
>
> `@审查 检查刚才的改动。用含 0、空值和正常读数的同一行数据验证，报告实际输出。`

## 核心工作方式

**找 Muse 办事。** 输入 `帮我建一个科研写作部`、`同步项目进度` 或 `查看待验收任务`。本地操作卡会引导你补齐参数。涉及写入或派单时，先看摘要，再确认执行。用 `//` 开头可跳过本地动作识别。支持范围见 [操作目录](electron/actionCatalog.ts)。

**项目群聊 + 「成员即步骤」可视化工作流。** 既可以随时 `@成员` 自由协作与独立盲审，也可以从工作流市场选用或让 Muse AI 规划 `format: 2` YAML 工作流。在交互式 SVG 流程图审批卡中为每个节点绑定成员与只降不升的权限上限，并在项目群内随时切换 **「群聊 | 流程图」** 双视图；声明 `allowed_paths` 的步骤会自动隔离到独立 Git worktree 执行。

**多电脑直连互通（Peer Hosts）与岗位复用。** 复用局域网与内置 Tailscale HTTPS 控制面，通过 `musedeck-peer://v1` 配对码一键互联多台电脑（无需自建中继服务器）。在左侧栏切换 **「全部电脑 / 本机 / 远程主机」**、一键跨机派单，或在工作流审批卡中把不同步骤路由到不同电脑的本地 CLI 执行。部门与小组支持跨项目复用已调优的岗位与验收标准。

**老板总览收件箱与现代工作台壳层。** 统一聚合所有待拍板决策卡（支持快捷键与 1.2 秒内撤回、稍后提醒）；支持暖纸面 / 暗幕原子无闪烁换肤、双栏（Activity Bar）与经典侧栏切换及多窗格分屏。

<details>
<summary>怎样控制模型选择和用量？</summary>

在「智能体管理」中为每个工具保存允许使用的模型。岗位和派单都会检查这个范围。可以固定默认模型，也可以让 Muse 在可用模型中建议分工，按能力、价格、剩余额度和速度调整偏好。各服务能提供的额度数据不同，预算设置不能代替供应商账单。

任务遇到限额时，检查可用的续跑或交接选项。换工具前先确认还有哪些改动没提交，以及前一个工具执行到了哪一步。

</details>

## 离开电脑，也能做决定与监督

手机配对后聚焦「决策、监督与看产出」，底部毛玻璃 5 栏覆盖 **项目群 / Muse / 总览 / 产出 / 我的**，电脑与手机共享同一张操作确认卡（10 分钟内有效，执行一次后失效）：

- **总览与监督**：单手拇指拍板待决策卡（支持 1.2 秒内撤回与稍后提醒），在手势下滑抽屉中查看工作流 SVG 流程图、批准启动或监督进度与异常。
- **产出中心**：集中阅读 Markdown 文档、打开交互式 HTML 空间、收听原生播客与记录未决议题（角标仅统计新增未读数）。
- **一部手机监管多台电脑**：点击顶部主机胶囊即可秒切家里、公司或实验室的多台电脑，无需退出重新扫码。

<table>
  <tr>
    <th>确认操作</th>
    <th>管理团队和模型</th>
    <th>阅读文档、打开空间、听播客</th>
  </tr>
  <tr>
    <td><img src="docs/screenshots/phone-muse.png" width="240" alt="手机确认创建部门" /></td>
    <td><img src="docs/screenshots/phone-admin.png" width="240" alt="手机管理功能" /></td>
    <td><img src="docs/screenshots/phone-replies.png" width="240" alt="手机混排回复" /></td>
  </tr>
</table>

*手机界面使用示例数据。另见[同一条回复里的单选与多选](docs/screenshots/phone-choices.png)。*

- [下载移动端](https://github.com/TommyanSata/MuseDeck/releases/latest)后，使用电脑端配对二维码或配对码。Android 提供 APK，iOS 提供未签名 IPA，需要自行签名。
- **执行仍在电脑上进行**，请保持主机在线且手机可达。安装 CLI、录入密钥和管理配对请在电脑完成。详见[本地数据与远程访问说明](docs/reliability-zh.md)。公网远程接入（如 Tailscale 隧道）与通知可按需开启。

## 数据与使用边界

- 项目档案和消息历史保存在电脑上。扫描时在本机读取所选来源，导入前请检查脱敏预览。实际派单、云端对话或启用远程访问时，相关内容可能发送至所选服务。
- 只连接可信设备，只授权你有权使用的目录。可先在测试仓库试用，给模型写入权限前检查 Git 状态及预算。
- Muse 的富文本和交互卡片依赖网页结构。遇到未识别的卡片，可回到 Muse 网页核对。MuseDeck 是独立项目，各第三方服务由对应提供方运营。
- 完整功能说明见 [v1.0.0 发布说明](release-notes-v1.0.0.md)。

## 从源码运行

使用 Git 和 Node.js 22，版本与 [CI](.github/workflows/release.yml) 一致。

```bash
git clone https://github.com/TommyanSata/MuseDeck.git
cd MuseDeck
npm ci
npm run dev
```

<details>
<summary>构建、测试与打包</summary>

```bash
npm run typecheck
npm test
npm run build
npm run test:integration
npm run test:replies
npm run test:staffing
npm run test:mobile
npm run test:product
npm run privacy:check
```

桌面端在对应系统运行 `npm run dist:win`、`npm run dist:mac:arm64`、`npm run dist:mac:x64` 或 `npm run dist:linux`。需要内嵌 Tailscale 时，先按 [发布工作流](.github/workflows/release.yml) 编译 [Go 辅助进程](sidecar/tsnet-funnel)。`npm run build:mobile:cap` 只生成移动端网页资源，原生安装包还需对应平台工具链和签名步骤。

</details>

## 参与项目

欢迎提交 [Issue](https://github.com/TommyanSata/MuseDeck/issues) 或 PR。遇到交接遗漏时，请附上系统、MuseDeck 和 CLI 版本、接手方式、最小复现步骤及预期结果。请先删除密钥、配对码、私有路径和真实会话内容。

感谢 [LINUX DO](https://linux.do/) 社区的开源项目分享与开发经验交流。

[MIT](LICENSE) © [TommyanSata](https://github.com/TommyanSata)
