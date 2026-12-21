import { MessageHistory } from './messageHistory';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { app } from 'electron';

export type CliId = string;

export type ApiProtocol =
  | 'openai_chat'
  | 'openai_responses'
  | 'anthropic'
  | 'gemini_native'
  | 'custom_raw';

export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high' | 'xhigh';

export type WorkflowReviewMode = 'muse_review' | 'direct_user' | 'auto_sprint';

export type PlanApprovalMode = 'always' | 'adaptive' | 'never';

export type ModelRoutingMode = 'user_default' | 'muse_auto' | 'muse_ask';

export interface DecisionPriorityWeights {
  capability: number;
  price: number;
  quota: number;
  speed: number;
}

export interface WorkflowConfig {
  reviewMode: WorkflowReviewMode;
  planApprovalMode?: PlanApprovalMode;
  modelRoutingMode?: ModelRoutingMode;
  decisionWeights?: DecisionPriorityWeights;
  userHabits?: string[];
  autoFetchBenchmarks?: boolean;
  projectSecretary?: 'off'|'status'|'materials';
  cloudResearchFirst?: boolean;
  autonomousThinkingEnabled?: boolean;
  proactivePushEnabled?: boolean;
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
  maxAutoRounds: number;
  tokenBudget: number;
  stallLimit: number;
  autoWakeMuse: boolean;
}

export interface OpenQuestionItem {
  id: string;
  projectId?: string;
  projectName?: string;
  question: string;
  context?: string;
  options?: string[];
  status: 'open' | 'resolved';
  resolution?: string;
  source: 'muse' | 'user' | 'cli';
  createdAt: string;
  updatedAt: string;
  lastAskedAt?: string;
}

export interface ResearchNoteItem {
  id: string;
  projectId?: string;
  projectName?: string;
  title: string;
  summary: string;
  sources?: string[];
  savedFilePath?: string;
  createdAt: string;
}

export interface CliUserConfig {
  scannedModels?: string[];
  enabled: boolean;
  authMode: 'oauth' | 'api_key';
  apiProtocol?: ApiProtocol;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  /** Optional user-confirmed model pool for Muse smart-group dynamic selection (empty/undefined = allow all scanned models) */
  allowedModels?: string[];
  reasoningEffort?: ReasoningEffort;
  roles?: string[];
  roleWeights?: Record<string, number>;
  weight?: number;
  costTier?: 'subscription' | 'metered';
  balanceUrl?: string;
  limit5hTokens?: number;
  limit7dTokens?: number;
  limit30dTokens?: number;
  avatarUrl?: string;
  extraArgs: string;
  /** 'auto' uses persistent streaming protocols (Codex app-server / Claude stream-json / ACP) with automatic fallback; 'process' forces legacy one-shot spawn. */
  streamingProtocol?: 'auto' | 'process';
}

export type MobileAccessMode = 'mobile_web';

export interface MobilePairedDevice {
  id: string;
  name: string;
  token: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface MobileConfig {
  preferredMode: MobileAccessMode;
  enabled: boolean;
  customPasscode?: string;
  pairedDevices: MobilePairedDevice[];
}

export interface ModelCapabilityProfile {
  summary: string;
  strengths?: string[];
  costLevel?: 'low' | 'medium' | 'high' | 'flagship';
  updatedAt: string;
}

export interface UserProfileConfig {
  profession: string;
  purposes: string[];
  customNote?: string;
  recommendedAt?: string;
  lastRecommendationSummary?: string;
  lastRecommendationSource?: 'muse' | 'preset';
  cliReasons?: Record<string, string>;
}

export interface CliPresetCliSnapshot {
  enabled: boolean;
  defaultModel: string;
  /** Optional user-confirmed model pool for Muse smart-group dynamic selection (empty/undefined = allow all scanned models) */
  allowedModels?: string[];
  reasoningEffort?: ReasoningEffort;
  roleWeights?: Record<string, number>;
  roles?: string[];
}

export interface CliPresetGroup {
  id: string;
  name: string;
  kind: 'smart' | 'custom';
  dispatchPolicy: 'muse_decide' | 'strict_custom';
  description?: string;
  decisionWeights?: DecisionPriorityWeights;
  cliSnapshots: Record<string, CliPresetCliSnapshot>;
  updatedAt: string;
}

export interface MuseConfig {
  webUrl: string;
  autoBriefSynced: boolean;
  tunnelVerified?: boolean;
  avatarUrl?: string;
  avatarKind?: 'image' | 'video';
  lastBriefHash?: string;
  lastSyncedEndpointSig?: string;
  briefRevision?: number;
  unreadProactiveCount?: number;
  lastProactiveText?: string;
  lastProactiveAt?: string;
  /** Multi-thread Side Chat bindings keyed by threadId ('main' | 'system' | 'proj:<groupId>') */
  threads?: Record<string, import('./museThreads').MuseThreadBinding>;
  /** Count of unread warn/error entries in userData/muse-system-logs.json */
  unreadSystemAlertCount?: number;
  /** Whether to show hidden system/protocol messages inline in chat (default false) */
  showSystemMessagesInChat?: boolean;
  /** Transport channel preference: 'auto' (Noise protocol first, fallback WebView), 'protocol', or 'webview' */
  transportMode?: 'auto' | 'protocol' | 'webview';
}

export interface SshTunnelConfig {
  host: string;
  sshPort?: number;
  user: string;
  keyPath: string;
  remotePort: number;
  bindMode?: 'local_proxy' | 'public_port';
  publicUrl?: string;
}

export type PublicAccessMode = 'tailscale' | 'ssh' | 'custom' | 'serveo' | 'cloudflared';

export interface ControlApiConfig {
  port: number;
  allowLanAccess?: boolean;
  token: string;
  tunnelUrl: string;
  preferredTunnelMode?: PublicAccessMode;
  autoStartTunnel?: boolean;
  autoSyncToMuse?: boolean;
  sshTunnel?: SshTunnelConfig;
}

export interface ProjectGroup {
  id: string;
  name: string;
  description: string;
  repoPath: string;
  allowedClis?: string[];
  createdBy: 'user' | 'muse';
  createdAt: string;
  updatedAt: string;
}

export type OrgDecisionMode = 'smart' | 'habit' | 'custom';
export type OrgMemberKind = 'user' | 'muse' | 'cli';
export type OrgMemberStatus = 'idle' | 'busy' | 'error';
export type OrgMemberAvailabilityState = 'available' | 'degraded' | 'unavailable';
export type OrgMemberAvailabilityReason =
  | 'ok'
  | 'cli_not_installed'
  | 'cli_disabled'
  | 'cli_login_required'
  | 'cli_cooldown'
  | 'quota_exhausted'
  | 'model_not_in_pool'
  | 'model_unsupported';

export interface OrgMemberAvailability {
  state: OrgMemberAvailabilityState;
  reasonCode: OrgMemberAvailabilityReason;
  reason?: string;
  suggestedCliId?: string;
  suggestedModel?: string;
  checkedAt: string;
}

export interface OrgMember {
  teamName?: string;
  isTeamLead?: boolean;
  id: string;
  kind: OrgMemberKind;
  nickname: string;
  cliId?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  persona: string;
  avatarColor: string;
  departmentId?: string;
  isDepartmentLead?: boolean;
  status: OrgMemberStatus;
  availability?: OrgMemberAvailability;
  lastFailureNote?: string;
  currentTaskSummary?: string;
  createdAt: string;
  updatedAt: string;
}

export type OrgDepartmentLeadMode = 'cli_lead' | 'muse_direct';

export interface OrgDepartment {
  teams?: string[];
  id: string;
  name: string;
  description: string;
  leadMode: OrgDepartmentLeadMode;
  leadMemberId?: string;
  groupId: string;
  memberIds: string[];
  createdAt: string;
  updatedAt: string;
}

export type OrgChatGroupKind = 'project' | 'department' | 'member_dm';

export interface OrgChatGroup {
  policyOverride?: import('./projectPolicy').ProjectPolicyOverride;
  secretaryReports?: {at:string; goal:string; summary:string; cloud:boolean; materials:{name:string;completed:boolean;answer:string}[]}[];
  supervision?:import('./projectSupervision').Watch;
  museReports?: {reviewNote?:string; authored?:boolean; reviewed?:boolean; topic?:string; date:string; text:string; at:string; failed:boolean}[];
  dailyReport?: { cloud?:boolean; feedback?:string; time: string; memberId: string; prompt: string; lastDate?: string; enabled: boolean };
  id: string;
  kind: OrgChatGroupKind;
  name: string;
  description: string;
  projectId?: string;
  repoPath: string;
  departmentId?: string;
  memberIds: string[];
  /** Members explicitly removed by user so auto-sync will not silently re-add them */
  excludedMemberIds?: string[];
  status: 'idle' | 'pending_confirm' | 'active';
  /** Bound Muse Side Chat threadId ('proj:<groupId>') for non-default project groups */
  museThreadId?: string;
  /** Whether the user opted into a dedicated Muse Side Chat when creating this project */
  museThreadWanted?: boolean;
  /** Remembered active tab inside a project group ('muse' | 'group') */
  lastActiveView?: 'muse' | 'group';
  lastMessagePreview: string;
  lastMessageAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrgProposedMember {
  tempId: string;
  existingMemberId?: string;
  nickname: string;
  cliId: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  persona: string;
  roleBoundary?: string;
  departmentId?: string;
  isDepartmentLead?: boolean;
  taskBrief: string;
  reason: string;
}

export interface OrgRosterProposal {
  defaultMembers?:OrgProposedMember[];
  policy?: import('./projectPolicy').ProjectPolicy;
  teamworkBlueprint?: import('./teamworkEngine').TeamworkBlueprintDraft;
  projectRoot?: string;
  dailyTime?: string;
  proposalId: string;
  taskTitle: string;
  taskPrompt: string;
  decisionMode: OrgDecisionMode;
  groupAction: 'create_new' | 'use_existing';
  targetGroupName: string;
  targetGroupId?: string;
  repoPath?: string;
  members: OrgProposedMember[];
  status: 'pending' | 'confirmed' | 'cancelled';
  habitHint?: string;
  createdAt: string;
  confirmedAt?: string;
}

export interface OrgChatMessage {
  id: string;
  groupId: string;
  topicId?: string;
  senderId: string;
  senderName: string;
  senderKind: OrgMemberKind;
  kind: 'chat' | 'dispatch' | 'ack' | 'report' | 'roster_proposal' | 'file_share' | 'system';
  content: string;
  replyToMessageId?: string;
  replyToSenderName?: string;
  replyToSnippet?: string;
  mentions: Array<{ memberId: string; displayName: string }>;
  rosterProposal?: OrgRosterProposal;
  taskId?: string;
  sharedFileIds?: string[];
  createdAt: string;
}

export interface OrgSharedFile {
  id: string;
  groupId: string;
  kind: 'space' | 'markdown' | 'handoff' | 'artifact' | 'other';
  title: string;
  summary?: string;
  filePath: string;
  relPath?: string;
  spaceId?: string;
  docId?: string;
  sizeBytes: number;
  sourceMemberId: string;
  sourceMemberName: string;
  createdAt: string;
}

export interface OrgHabitRecord {
  id: string;
  taskCategory: string;
  preferredCliId: string;
  preferredModel: string;
  preferredNickname: string;
  preferredEffort: ReasoningEffort;
  departmentId?: string;
  weight: number;
  updatedAt: string;
}

export interface CliSessionThread {
  id: string;
  projectId: string;
  cliId: CliId;
  title: string;
  externalSessionId?: string;
  source: 'local' | 'imported';
  createdAt: string;
  updatedAt: string;
}

export interface AggregatedMessage {
  id: string;
  projectId: string;
  sessionId?: string;
  source: 'user' | 'muse' | 'cli' | 'system';
  agentId?: string;
  model?: string;
  role: 'directive' | 'output' | 'error' | 'summary';
  title?: string;
  content: string;
  status?: 'running' | 'done' | 'error' | 'cancelled';
  worktreeBranch?: string;
  diffStat?: string;
  taskId?: string;
  createdAt: string;
}

export type PermissionLevel = 'ask_review' | 'default' | 'auto' | 'turbo';

export type CloseBehavior = 'ask' | 'tray' | 'quit';

export type MuseDisplayMode = 'avatar' | 'compact';

export interface CustomAcpAgentConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  badgeColor?: string;
  createdAt: string;
}

export interface AppSettings {
  projectRoot?: string;
  fontSize: 'small' | 'normal' | 'large' | 'xlarge';
  fontFamily: 'system' | 'yahei' | 'inter' | 'mono';
  monoFont: 'system' | 'cascadia' | 'jetbrains' | 'consolas';
  closeBehavior: CloseBehavior;
  launchAtLogin: boolean;
  checkUpdateOnStartup?: boolean;
  keepAwakeOnTunnel?: boolean;
  museDisplayMode: MuseDisplayMode;
  themeMode?: 'system' | 'light' | 'dark';
  reduceMotion?: boolean;
  sidebarLayout?: 'classic' | 'activity';
  showMuseMascot?: boolean;
}

export interface OrgPendingQuotaResume {
  id: string;
  groupId: string;
  groupName: string;
  memberId: string;
  memberName: string;
  cliId: string;
  model?: string;
  upstreamMemberId: string;
  originalPrompt: string;
  partialOutput?: string;
  sharedFileIds?: string[];
  roundId?: string;
  cascadeBatchId?: string;
  bucketLabel: string;
  remainingPct?: number;
  reason: string;
  resumeAt: string;
  retryCount: number;
  status: 'waiting' | 'resuming' | 'resumed' | 'cancelled';
  createdAt: string;
  resumedAt?: string;
}

export interface FmcState {
  onboardingCompleted: boolean;
  lastSeenAppVersion?: string;
  permissionLevel: PermissionLevel;
  userProfile?: UserProfileConfig;
  activePresetId?: string;
  cliPresets?: CliPresetGroup[];
  settings: AppSettings;
  workflow: WorkflowConfig;
  mobile: MobileConfig;
  muse: MuseConfig;
  controlApi: ControlApiConfig;
  cliConfigs: Record<string, CliUserConfig>;
  customAcpAgents?: CustomAcpAgentConfig[];
  projects: ProjectGroup[];
  sessions?: CliSessionThread[];
  openQuestions?: OpenQuestionItem[];
  researchNotes?: ResearchNoteItem[];
  modelProfiles?: Record<string, ModelCapabilityProfile>;
  cliUpdatesCache?: Record<string, { latestVersion: string; checkedAt: string }>;
  messages: AggregatedMessage[];
  orgDecisionMode?: OrgDecisionMode;
  orgMembers?: OrgMember[];
  archivedEmployees?: OrgMember[];
  orgDepartments?: OrgDepartment[];
  orgGroups?: OrgChatGroup[];
  orgMessages?: OrgChatMessage[];
  orgSharedFiles?: OrgSharedFile[];
  orgHabits?: OrgHabitRecord[];
  pendingMuseProposal?: OrgRosterProposal | null;
  orgPendingQuotaResumes?: OrgPendingQuotaResume[];
}

function defaultState(): FmcState {
  const now = new Date().toISOString();
  return {
    onboardingCompleted: false,
    lastSeenAppVersion: app.getVersion(),
    permissionLevel: 'auto',
    userProfile: {
      profession: '',
      purposes: []
    },
    activePresetId: 'preset-smart-default',
    cliPresets: [
      {
        id: 'preset-smart-default',
        name: 'Muse 智能决策组',
        kind: 'smart',
        dispatchPolicy: 'muse_decide',
        description: '由 Muse 结合任务难度、评测榜单与可用模型池动态选择最优模型与分工',
        cliSnapshots: {},
        updatedAt: now
      }
    ],
    settings: {
      fontSize: 'normal',
      fontFamily: 'system',
      monoFont: 'system',
      closeBehavior: 'ask',
      launchAtLogin: false,
      checkUpdateOnStartup: true,
      museDisplayMode: 'avatar'
    },
    workflow: {
      reviewMode: 'muse_review',
      planApprovalMode: 'adaptive',
      modelRoutingMode: 'muse_ask',
      decisionWeights: { capability: 45, price: 25, quota: 20, speed: 10 },
      userHabits: [],
      autoFetchBenchmarks: true,
      cloudResearchFirst: false,
      autonomousThinkingEnabled: true,
      proactivePushEnabled: true,
      quietHoursEnabled: true,
      quietHoursStart: '23:00',
      quietHoursEnd: '08:00',
      maxAutoRounds: 3,
      tokenBudget: 150000,
      stallLimit: 2,
      autoWakeMuse: true
    },
    mobile: {
      preferredMode: 'mobile_web',
      enabled: true,
      pairedDevices: []
    },
    muse: {
      webUrl: 'https://muse.ai',
      autoBriefSynced: false
    },
    controlApi: {
      port: 18787,
      token: crypto.randomBytes(16).toString('hex'),
      tunnelUrl: '',
      autoStartTunnel: true,
      autoSyncToMuse: true,
      sshTunnel: {
        host: '',
        user: '',
        keyPath: '',
        remotePort: 18787
      }
    },
    cliConfigs: {},
    projects: [
      {
        id: 'proj-default',
        name: '默认总控台',
        description: '所有未归类任务与首次测试对话会汇总于此；Muse 发现新项目时会自动创建独立分组。',
        repoPath: process.cwd(),
        createdBy: 'user',
        createdAt: now,
        updatedAt: now
      }
    ],
    messages: [
      {
        id: 'msg-welcome',
        projectId: 'proj-default',
        source: 'system',
        role: 'summary',
        title: '欢迎使用 MuseDeck',
        content:
          '点击左上角 Muse 形象可直接唤出内嵌 Muse 网页对话；Muse 调用本地 Control API 派单时，会自动按项目分组并在此实时流式聚合各家 CLI 的执行记录与代码 Diff。',
        status: 'done',
        createdAt: now
      }
    ]
  };
}

export class FmcStore {
  private filePath: string;
  private state: FmcState;
  private history: MessageHistory;

  constructor() {
    const dir = path.join(app.getPath('userData'), 'fmc-data');
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, 'state.json');
    this.state = this.load();
    const migrated = 'historyVersion' in this.state;
    const original = this.filePath + '.before-sqlite';
    if (!migrated && !fs.existsSync(original)) {
      fs.copyFileSync(this.filePath, original, fs.constants.COPYFILE_EXCL);
    }
    this.history = new MessageHistory(dir, this.state, id => this.historyPath(id));
    this.state.messages = this.state.projects.flatMap(p => this.history.recent(p.id))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    if (!migrated) {
      try { this.saveState(this.state); }
      catch (error) { this.history.close(); throw error; }
    }
  }

  recoveryNotice = '';
  private lastBackup = 0;

  private load(): FmcState {
    const backup = this.filePath + '.bak';
    const candidates = [this.filePath, this.filePath + '.writing', backup, backup + '.prev', this.filePath + '.tmp'];
    const failures: string[] = [];
    for (const file of candidates) {
      let state: FmcState;
      try {
        state = this.parseState(fs.readFileSync(file, 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
        failures.push(file);
        continue;
      }
      if (file !== this.filePath) {
        // Keep damaged data for manual recovery before replacing anything.
        if (failures.includes(this.filePath)) {
          fs.copyFileSync(this.filePath, this.filePath + '.corrupt-' + Date.now(), fs.constants.COPYFILE_EXCL);
        }
        this.writeState(state);
        this.recoveryNotice = '已从 ' + file + ' 恢复数据，最近更改可能缺失。请核对项目及配置。';
      }
      return state;
    }
    if (failures.length || fs.existsSync(path.join(path.dirname(this.filePath), 'messages.sqlite'))) throw new Error('状态文件及可用备份均无法解析，原文件已保留。请检查 ' + this.filePath);
    const init = defaultState();
    this.writeState(init);
    return init;
  }

  private parseState(raw: string): FmcState {
      const parsed = JSON.parse(raw) as Partial<FmcState>;
      if (!parsed || !Array.isArray(parsed.projects) || !Array.isArray(parsed.messages) ||
          !parsed.projects.every(p => typeof p?.id === 'string') ||
          !parsed.messages.every(m => typeof m?.id === 'string')) {
        throw new TypeError('无效的项目或消息数据');
      }
      const base = defaultState();
      return {
        ...base,
        ...parsed,
        // Preserve parsed.lastSeenAppVersion (even if undefined on upgrade from <=0.6.1) so upgraded users see What's New once!
        lastSeenAppVersion: parsed.lastSeenAppVersion,
        userProfile: {
          profession: '',
          purposes: [],
          ...(parsed.userProfile || {})
        },
        activePresetId: parsed.activePresetId || 'preset-smart-default',
        cliPresets: (() => {
          const rawList =
            Array.isArray(parsed.cliPresets) && parsed.cliPresets.length > 0
              ? parsed.cliPresets
              : base.cliPresets!;
          const normalized: CliPresetGroup[] = [];
          let hasSmart = false;
          for (const item of rawList) {
            if (item.id === 'preset-smart-default' || item.kind === 'smart') {
              if (hasSmart) continue;
              hasSmart = true;
              normalized.unshift({
                ...item,
                id: 'preset-smart-default',
                name: 'Muse 智能决策组',
                kind: 'smart',
                dispatchPolicy: 'muse_decide',
                description: '全权交由 Muse 动态挑选 CLI、模型与思考等级（无固定分工限制）'
              });
            } else {
              normalized.push({
                ...item,
                kind: 'custom',
                dispatchPolicy: 'strict_custom',
                description: item.description || '固定按此分组设定的各 CLI 模型与职能分工执行'
              });
            }
          }
          if (!hasSmart) {
            normalized.unshift(base.cliPresets![0]);
          }
          return normalized;
        })(),
        settings: { ...base.settings, ...(parsed.settings || {}) },
        workflow: { ...base.workflow, ...(parsed.workflow || {}) },
        mobile: {
          preferredMode: 'mobile_web',
          enabled: parsed.mobile?.enabled !== false,
          customPasscode:
            typeof parsed.mobile?.customPasscode === 'string'
              ? parsed.mobile.customPasscode.trim()
              : '',
          pairedDevices: Array.isArray(parsed.mobile?.pairedDevices)
            ? parsed.mobile!.pairedDevices
            : []
        },
        muse: { ...base.muse, ...(parsed.muse || {}) },
        controlApi: { ...base.controlApi, ...(parsed.controlApi || {}) },
        cliConfigs: { ...base.cliConfigs, ...(parsed.cliConfigs || {}) },
        projects: parsed.projects && parsed.projects.length > 0 ? parsed.projects : base.projects,
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        openQuestions: Array.isArray(parsed.openQuestions) ? parsed.openQuestions : [],
        researchNotes: Array.isArray(parsed.researchNotes) ? parsed.researchNotes : [],
        modelProfiles: parsed.modelProfiles || {},
        cliUpdatesCache: parsed.cliUpdatesCache || {},
        messages: parsed.messages
      };
  }

  private writeState(st: FmcState): void {
    const tmp = this.filePath + '.writing';
    const disk = this.history ? { ...st, messages: [], historyVersion: 1 } : st;
    fs.writeFileSync(tmp, JSON.stringify(disk, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  private saveState(st: FmcState): void {
    const now = Date.now();
    if (now - this.lastBackup >= 60_000 && fs.existsSync(this.filePath)) {
      const backup = this.filePath + '.bak';
      const raw = fs.readFileSync(this.filePath, 'utf8');
      this.parseState(raw);
      fs.writeFileSync(backup + '.tmp', raw, { mode: 0o600 });
      if (fs.existsSync(backup)) fs.renameSync(backup, backup + '.prev');
      fs.renameSync(backup + '.tmp', backup);
      this.lastBackup = now;
    }
    this.writeState(st);
  }

  getState(): FmcState {
    return this.state;
  }

  update(mutator: (draft: FmcState) => void): FmcState {
    mutator(this.state);
    this.saveState(this.state);
    return this.state;
  }

  addProject(input: {
    name: string;
    description?: string;
    repoPath?: string;
    createdBy: 'user' | 'muse';
  }): ProjectGroup {
    const existing = this.state.projects.find(
      (p) => p.name.trim().toLowerCase() === input.name.trim().toLowerCase()
    );
    if (existing) {
      if (input.repoPath) existing.repoPath = input.repoPath;
      if (input.description) existing.description = input.description;
      existing.updatedAt = new Date().toISOString();
      this.saveState(this.state);
      return existing;
    }
    const now = new Date().toISOString();
    const proj: ProjectGroup = {
      id: `proj-${crypto.randomBytes(4).toString('hex')}`,
      name: input.name.trim(),
      description: input.description?.trim() || '',
      repoPath: input.repoPath?.trim() || process.cwd(),
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now
    };
    this.state.projects.unshift(proj);
    this.saveState(this.state);
    return proj;
  }

  updateProject(
    id: string,
    patch: { name?: string; description?: string; repoPath?: string; allowedClis?: string[] | null }
  ): ProjectGroup | null {
    const target = this.state.projects.find((p) => p.id === id);
    if (!target) return null;
    if (patch.name !== undefined && patch.name.trim()) {
      target.name = patch.name.trim();
    }
    if (patch.description !== undefined) {
      target.description = patch.description.trim();
    }
    if (patch.repoPath !== undefined && patch.repoPath.trim()) {
      target.repoPath = patch.repoPath.trim();
    }
    if (patch.allowedClis === null) {
      delete target.allowedClis;
    } else if (Array.isArray(patch.allowedClis)) {
      target.allowedClis = Array.from(new Set(patch.allowedClis.map((x) => x.trim()).filter(Boolean)));
    }
    target.updatedAt = new Date().toISOString();
    this.saveState(this.state);
    return target;
  }

  private historyPath(id: string): string {
    const key = crypto.createHash('sha256').update(id).digest('hex');
    return path.join(path.dirname(this.filePath), 'message-history', key + '.jsonl');
  }

  historyPage(id: string, before?: number) {
    if (!this.state.projects.some(p => p.id === id)) throw new Error('项目不存在');
    return this.history.page(id, before);
  }

  async exportHistory(id: string, destination: string) {
    if (!this.state.projects.some(p => p.id === id)) throw new Error('项目不存在');
    await this.history.export(id, destination);
  }

  close() { this.history.close(); }

  deleteProject(id: string): boolean {
    if (!id || id === 'proj-default') return false;
    const before = this.state.projects.length;
    this.state.projects = this.state.projects.filter((p) => p.id !== id);
    if (this.state.projects.length === before) return false;
    this.state.messages = this.state.messages.filter((m) => m.projectId !== id);
    this.saveState(this.state);
    this.history.remove(id);
    fs.rmSync(this.historyPath(id), { force: true });
    return true;
  }

  addMessage(msg: Omit<AggregatedMessage, 'id' | 'createdAt'>): AggregatedMessage {
    const full: AggregatedMessage = {
      ...msg,
      id: `msg-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      createdAt: new Date().toISOString()
    };
    this.history.put(full);
    const recent = this.state.messages.filter(m => m.projectId === full.projectId && m.status !== 'running');
    if (recent.length >= 800 && full.status !== 'running') {
      const expired = new Set(recent.slice(0, recent.length - 799));
      this.state.messages = this.state.messages.filter(m => !expired.has(m));
    }
    this.state.messages.push(full);
    const proj = this.state.projects.find((p) => p.id === full.projectId);
    if (proj) proj.updatedAt = full.createdAt;
    this.saveState(this.state);
    return full;
  }

  updateMessage(
    id: string,
    patch: Partial<AggregatedMessage>,
    skipPersist = false
  ): AggregatedMessage | undefined {
    const target = this.state.messages.find((m) => m.id === id);
    if (!target) return undefined;
    Object.assign(target, patch);
    if (!skipPersist) this.history.put(target);
    return target;
  }
}
