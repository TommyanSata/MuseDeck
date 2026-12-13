<!-- MUSEDECK_MIGRATION_NOTICE_START -->
> **升级前请先完全退出 MuseDeck，包括系统托盘，并备份整个 `fmc-data` 目录。** 首次启动 `v1.3.0` 会把项目聚合消息和旧归档迁入 `messages.sqlite`。`state.json.before-sqlite` 只保留迁移前的状态文件，无法替代完整目录备份。若需降级，请先导出新增消息，再使用升级前的完整目录副本。请勿让新旧版本直接共用迁移后的目录。完整备份、恢复与降级步骤见 [数据恢复说明（docs/reliability-zh.md）](https://github.com/TommyanSata/MuseDeck/blob/v1.3.0/docs/reliability-zh.md)。
<!-- MUSEDECK_MIGRATION_NOTICE_END -->

# MuseDeck v1.3.0 — 数据可靠性与 SQLite 历史库 · Git 回退与远程安全加固 · 全端深浅色新 UI

## 核心升级

### 1. Git 回退与本地数据可靠性加固
- **安全 Git 快照回退**：改用独立临时索引（`GIT_INDEX_FILE`）与 `GIT_LITERAL_PATHSPECS=1` / `-z`，完整支持中文与特殊字符路径及文件重命名；保留用户暂存区改动，检测任务后手动修改冲突，无结束快照或备份失败时立即中止回退。
- **状态防丢与双代备份**：`state.json` 支持双代轮换备份（`.bak` / `.bak.prev`）与损坏文件隔离（`.corrupt-*`），损坏时弹窗提示而非静默清空配置。
- **SQLite 分项目历史库**：引入 `node-sqlite3-wasm` 将项目聚合消息独立存入 `messages.sqlite`（单事务迁移与完整性校验），解决全局共享 800 条互挤问题；设置页新增「项目聚合消息」50 条分页浏览与全量 JSONL 导出。

### 2. 移动端弱网可靠传输与远程权限护栏
- **发送防丢与去重**：发送失败保留草稿且不清空发送中继续输入的新内容，45 秒超时 + 10 分钟设备级 `requestId` 去重；退出登录自动清理本地草稿与缓存（离线时无法保证服务器设置的媒体 Cookie 已清除，恢复联网或于电脑端撤销配对即可彻底失效）。
- **远程访问权限加固**：桌面关闭「允许手机直连」立即断开所有 SSE 连接并阻止新配对；撤销设备即时阻断访问；手机端仅允许降权、不可提权，只读规划模式下禁止远程文件回退；手机配对凭证与控制 API 凭证彻底分离。

### 3. 全端新 UI、深色模式与原生适配
- **桌面端**：新增浅色 / 深色 / 跟随系统外观切换、可折叠图标侧栏、项目置顶/收藏/归档与自定义图标、自适应多行输入框（支持 `@` 提及、`/` 指令、图片粘贴与文本/目录插入）、三标签动态右侧工作台（任务 / 资源 / 活动）及 4 分类设置页（修复版本显示与快捷键平台适配、像素助手开关实时生效、深色模式语义按钮独立配色）。
- **移动端**：统一全站蓝紫视觉体系，新增「工作台」标签（支持全部/运行中/异常筛选）、长按消息引用复制、全屏大图预览与发送失败一键重试；Android 原生状态栏与导航栏支持随前端浅色/深色/跟随系统主题实时联动。

### 4. 主进程模块化与全链路 CI 门禁
- 将主进程 `main.ts` 拆出 `appIcons.ts`、`projectIpc.ts`、`remoteIpc.ts`、`historyIpc.ts`、`messageHistory.ts` 五个独立模块；
- 纳入单元测试、集成测试（`npm run test:integration`）与 Electron 冒烟测试到 GitHub Actions `reliability` 门禁，并强制全 7 端构建全部成功且产物校验通过后才允许发布。

## 全平台安装包说明
| 平台 | 文件 | 说明 |
| :--- | :--- | :--- |
| **Windows (x64)** | `MuseDeck-Setup-1.3.0.exe` | NSIS 一键安装/覆盖升级包（内嵌 Go `fmc-tsnet.exe`） |
| **macOS (Apple Silicon)** | `MuseDeck-1.3.0-arm64.dmg` | M1/M2/M3/M4 原生包 |
| **macOS (Intel)** | `MuseDeck-1.3.0-x64.dmg` | Intel Mac 原生包 |
| **Linux (x64)** | `MuseDeck-1.3.0-x86_64.AppImage` / `MuseDeck-1.3.0-amd64.deb` | 便携 AppImage & Debian/Ubuntu 安装包 |
| **Android** | `MuseDeck-1.3.0-Android.apk` | 永久固定正式签名 Release APK（已装 `v1.2.3` 可直接覆盖升级） |
| **iOS** | `MuseDeck-1.3.0-iOS-unsigned.ipa` | **未签名 IPA**（需通过 AltStore / SideStore / Sideloadly 自签安装，或直接用 Safari 访问 `/m` 添加至主屏幕） |
