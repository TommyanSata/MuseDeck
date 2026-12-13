<!-- MUSEDECK_MIGRATION_NOTICE_START -->
> **从 `v1.2.x` 升级前请先完全退出 MuseDeck（含系统托盘）并备份整个 `fmc-data` 目录。** 首次启动 `v1.3.x` 会把项目聚合消息和旧归档迁入 `messages.sqlite`。`state.json.before-sqlite` 只保留迁移前的状态文件，无法替代完整目录备份。若需降级，请先导出新增消息，再使用升级前的完整目录副本。完整备份、恢复与降级步骤见 [数据恢复说明（docs/reliability-zh.md）](https://github.com/TommyanSata/MuseDeck/blob/v1.3.1/docs/reliability-zh.md)。（已升级至 `v1.3.0` 的用户可直接覆盖安装 `v1.3.1`。）
<!-- MUSEDECK_MIGRATION_NOTICE_END -->

# MuseDeck v1.3.1 — 全新 MuseDeck 品牌默认图标（全平台焕新）

## 本次更新
- **全新 MuseDeck 品牌默认图标**：替换为定制设计的蓝紫渐变 Muse 指挥家「M」纯图形图标（精准去除底部文字、边缘平滑抗锯齿融合与柔白圆角底托），同步生成 `1024×1024` 高清主图（`build/icon.png`）与 6 档多分辨率 Windows 图标（`build/icon.ico`：256/128/64/48/32/16px）；
- **全端一致覆盖**：同步更新 Windows / macOS / Linux 安装包与系统托盘图标、桌面端左上角 `MuseDeck` 品牌徽章、Android 桌面图标、iOS 1024×1024 AppIcon 以及手机端 PWA `/m/icon.png`；
- **完整继承 `v1.3.0` 全部升级**：含安全 Git 快照回退、SQLite 分项目历史库、`state.json` 双代轮换备份、移动端弱网防丢与远程权限护栏、深浅色新 UI、Android 动态系统栏主题联动及严格 7 端 CI 发布门禁。

## 全平台安装包说明
| 平台 | 文件 | 说明 |
| :--- | :--- | :--- |
| **Windows (x64)** | `MuseDeck-Setup-1.3.1.exe` | NSIS 一键安装/覆盖升级包（内嵌 Go `fmc-tsnet.exe`） |
| **macOS (Apple Silicon)** | `MuseDeck-1.3.1-arm64.dmg` | M1/M2/M3/M4 原生包 |
| **macOS (Intel)** | `MuseDeck-1.3.1-x64.dmg` | Intel Mac 原生包 |
| **Linux (x64)** | `MuseDeck-1.3.1-x86_64.AppImage` / `MuseDeck-1.3.1-amd64.deb` | 便携 AppImage & Debian/Ubuntu 安装包 |
| **Android** | `MuseDeck-1.3.1-Android.apk` | 永久固定正式签名 Release APK（已装 `v1.2.3`/`v1.3.0` 可直接覆盖升级） |
| **iOS** | `MuseDeck-1.3.1-iOS-unsigned.ipa` | **未签名 IPA**（需通过 AltStore / SideStore / Sideloadly 自签安装，或直接用 Safari 访问 `/m` 添加至主屏幕） |
