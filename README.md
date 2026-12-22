<div align="center">
  <img src="build/icon.png" alt="MuseDeck" width="84" />
  <h1>MuseDeck</h1>
  <p><strong>Bring Codex, Claude Code and Gemini CLI into one project chat.</strong></p>
  <p>Resume an existing session, hand the work to another agent for review, and sign off from your phone.</p>
  <p><a href="README.md">English</a> · <a href="README_zh.md">简体中文</a></p>
  <p>
    <a href="https://github.com/TommyanSata/MuseDeck/releases/latest"><img src="https://img.shields.io/github/v/release/TommyanSata/MuseDeck?style=flat-square&amp;color=4f46e5" alt="GitHub Release" /></a>
    <a href=".github/workflows/release.yml"><img src="https://img.shields.io/badge/desktop-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-334155?style=flat-square" alt="Windows, macOS, Linux" /></a>
    <img src="https://img.shields.io/badge/mobile-Android%20%C2%B7%20iOS-047857?style=flat-square" alt="Android, iOS" />
  </p>
  <p><a href="https://github.com/TommyanSata/MuseDeck/releases/latest"><strong>Download</strong></a> · <a href="#quick-start">Quick start</a> · <a href="#run-from-source">Run from source</a> · <a href="https://github.com/TommyanSata/MuseDeck/issues">Issues</a></p>
</div>

**MuseDeck is a desktop workspace for the AI command-line tools you already use.** When you bring in a second agent to review a change, the code is usually right there. The reason behind the change may be buried in yesterday’s chat. MuseDeck keeps those decisions with the project and includes them in the next handoff.

![Codex implements CSV export, Claude Code spots a missing zero, and Codex adds a regression test in the same project chat](docs/screenshots/project-en.png)

*Actual interface with a staged conversation. The UI is primarily in Chinese. Follow one acceptance test through the thread — exporting `[0, null, 7]` should produce `0,,7`.*

## What carries over when you switch agents?

| What you want to do | What MuseDeck does |
| --- | --- |
| Pick up yesterday’s Codex or Claude Code session | Find local sessions by project folder, preview them and choose what to import. The original agent can attempt a native resume when the tool, workspace and primary session binding match. |
| Ask a different CLI to review the implementation | Assemble a handoff from project notes, recent chat, relevant task history and the latest handoff record, within the role’s permissions and a context budget. The new tool receives a brief. The original session stays with its provider. |
| Work in the original client again | Sync linked sessions and Git activity back to the project. For Antigravity, import recognized local transcripts and artifacts and continue from the project brief. |
| Avoid repeating the same review comment | Leave a specific note when accepting or returning a task. The next assignment to that member on that project includes up to three recent review notes, alongside the role’s methods and acceptance criteria. |

The project knowledge base (**Project Brain**) stores architecture notes, conventions, known issues, tasks and decisions. You can load an earlier document version as a draft before saving. Explore the [session scanner](electron/sessionScanner.ts), [project memory](electron/projectBrain.ts) and [dispatch logic](electron/groupOrgManager.ts).

## Quick start

1. **[Download the desktop app](https://github.com/TommyanSata/MuseDeck/releases/latest).** Choose the Windows x64 installer, the macOS DMG for Apple silicon or Intel, or an x64 AppImage or deb for Linux. Check the specific release for available builds.
2. **Connect one CLI.** Check that it works in your terminal first. In **智能体管理** (agent management), detect the tool, enable it and save your allowed models (supports Codex, Claude Code, Gemini CLI, Antigravity CLI and custom ACP agents). To use cloud Muse, sign in to Meta Muse and follow the connection wizard. Each service has its own credentials, limits and billing.
3. **Start with a small project.** Open **Muse 能做什么** (available actions) → **导入本地会话** (import local sessions). Approve the scan, choose a folder and sessions, review the preview and confirm. If all you have is a folder, choose **建立项目群** (create a project chat).
4. **Check the handoff before running anything.** Open **项目知识库** (Project Brain) and check the constraints and open tasks. Read-only onboarding is useful for inspecting history. Only the built-in Codex integration supports task execution in read-only mode. Review permissions before switching to a mode that allows other tools to run.
5. **Try a handoff.** Type `@` to pick a member. Ask one agent to implement the change, then ask a second to check the result. Record the outcome in **验收任务** (review a task).

> [!TIP]
> One project chat is enough to start. Try these two assignments in order, substituting your own member names.
>
> `@Builder Export missing readings as blank CSV fields. Preserve numeric zeros. Add a regression test.`
>
> `@Reviewer Check the change with a single row containing a zero, a missing value and a normal reading. Report the actual output.`

## Three places to work

**Ask Muse to set things up.** Local action cards guide you through importing sessions, creating teams, syncing progress and reviewing work. Check the summary before confirming a change or assignment. Local shortcuts currently recognize Chinese phrases such as `帮我导入本地 Codex 会话`. Open the [action menu](electron/actionCatalog.ts) to browse available tasks. Prefix a message with `//` to skip local intent detection.

**Run work in project chat — or as a visual workflow.** Mention individual members or ask Muse to plan a **member-as-step** workflow (compatible with `format: 2` YAML templates). Inspect the interactive SVG flowchart approval card, bind members, narrow per-step permission caps (never escalate above ceiling), and switch any project group between **Chat** and **Flowchart** views. Steps declaring `allowed_paths` automatically isolate into dedicated Git worktrees. Direct messages have their own threads.

**Connect multiple computers & reuse roles across projects.** Pair another computer over LAN or Tailscale HTTPS with a one-click `musedeck-peer://v1` invite code (no central relay server required). Switch between **All Computers / Local / Remote Hosts** in the sidebar, dispatch tasks remotely, or route individual workflow steps to specific online hosts. Within each host, departments and subteams let you reuse tuned roles and acceptance criteria across projects.

**Boss Overview Inbox.** Review all pending decision cards in one place with keyboard shortcuts (`1-4`), 1.2-second undo, and snooze. Switch between Activity Bar and Classic sidebar layouts or warm-paper / dark themes with atomic zero-flicker transitions.

<details>
<summary>How do I control model selection and usage?</summary>

Set an allowed model list for each CLI. MuseDeck checks it when you configure roles and dispatch tasks. Keep a fixed default or ask Muse to suggest an allocation based on capability, price, remaining quota and speed. Usage data varies by provider. Check the provider’s bill for actual charges.

If a task hits a limit, review the options to resume or hand it off. Check uncommitted work and the last completed step before switching tools.

</details>

## Make decisions from your phone

Pair a phone to make decisions, supervise workflows, read deliverables and switch between multiple paired computers from one device. Each confirmation card is shared between desktop and phone, expires after ten minutes and can only be executed once.

- **Overview & Supervision**: Approve pending decision cards (with 1.2s undo), inspect workflow SVG flowcharts in a draggable bottom sheet, and monitor running CLI tasks.
- **Outputs**: Read Markdown documents, open interactive HTML spaces, listen to native podcasts and track open questions (with unread-only badge counts).
- **Multi-Host Switcher**: Tap the host pill in the top bar to switch between home, office or lab computers without logging out.

<table>
  <tr>
    <th>Approve an action</th>
    <th>Manage roles and models</th>
    <th>Open files, spaces and podcasts</th>
  </tr>
  <tr>
    <td><img src="docs/screenshots/phone-muse.png" width="240" alt="Confirm department creation" /></td>
    <td><img src="docs/screenshots/phone-admin.png" width="240" alt="Mobile administration" /></td>
    <td><img src="docs/screenshots/phone-replies.png" width="240" alt="Rich replies on a phone" /></td>
  </tr>
</table>

*Mobile views use sample data. See also [single and multiple choices in one reply](docs/screenshots/phone-choices.png).*

- [Download the mobile client](https://github.com/TommyanSata/MuseDeck/releases/latest) and scan the desktop pairing QR code or enter the pairing code. Android builds use APKs. The iOS IPA is unsigned and requires your own signing setup.
- **The desktop runs the work.** Keep it online and reachable. Install CLIs, enter secrets and manage pairing there. See [local storage and remote access notes in Chinese](docs/reliability-zh.md). Remote access and notifications are optional.

## Data and limitations

- Project records and message history live on the desktop. Scans read local files. Inspect the redacted preview before importing. Running tasks, using cloud chat or enabling remote access may send relevant content to your chosen services.
- Pair trusted devices and choose folders you have permission to use. Try a test repository first. Check Git status and your budget before enabling writes.
- Rich replies and controls depend on the Muse web interface. Open the web view if a card is unfamiliar. MuseDeck is an independent project. Third-party services are operated by their respective providers.
- See the [v1.0.0 release notes](release-notes-v1.0.0.md) for the full feature overview.

## Run from source

Use Git and Node.js 22 to match [CI](.github/workflows/release.yml).

```bash
git clone https://github.com/TommyanSata/MuseDeck.git
cd MuseDeck
npm ci
npm run dev
```

<details>
<summary>Build, test and package</summary>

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

On the target OS, run `npm run dist:win`, `npm run dist:mac:arm64`, `npm run dist:mac:x64` or `npm run dist:linux`. For embedded Tailscale, first build the [Go sidecar](sidecar/tsnet-funnel) as shown in the [release workflow](.github/workflows/release.yml). `npm run build:mobile:cap` prepares web assets only. Native packages require the corresponding platform tools and signing steps.

</details>

## Contributing

[Issues](https://github.com/TommyanSata/MuseDeck/issues) and pull requests are welcome. For a failed handoff, include your OS, MuseDeck and CLI versions, handoff mode, minimal steps and expected outcome. Remove credentials, pairing codes, private paths and real transcripts first.

Thanks to the [LINUX DO](https://linux.do/) community for sharing open-source projects and practical development experience.

[MIT](LICENSE) © [TommyanSata](https://github.com/TommyanSata)
