export type CliId =
  | 'claude'
  | 'codex'
  | 'gemini'
  | 'pi'
  | 'antigravity'
  | 'opencode'
  | 'openclaw'
  | 'grok'
  | 'kimi'
  | 'deepseek';

export interface CliDefinition {
  id: CliId;
  name: string;
  command: string;
  installHint: string;
  installCmd: string;
  updateCmd?: string;
  npmPackage?: string;
  pypiPackage?: string;
  canAutoInstall?: boolean;
  models: string[];
  apiKeyEnv: string;
  baseUrlEnv?: string;
  badgeColor: string;
}

export interface DetectedCli extends CliDefinition {
  installed: boolean;
  executablePath: string;
  version: string;
  config: CliUserConfig;
}

export interface CliUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  checkedAt: string;
  error?: string;
}

export interface CliPackageActionResult {
  ok: boolean;
  exitCode: number;
  message: string;
  command: string;
  clis: DetectedCli[];
}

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

export interface CliQuotaBucket {
  id: string;
  groupName: string;
  window: '5h' | 'weekly' | 'other';
  remainingPct: number;
  usedPct: number;
  resetAt?: string;
  description?: string;
}

export interface CliQuotaSnapshot {
  cliId: string;
  costTier: 'subscription' | 'metered';
  balanceText?: string;
  balanceNumeric?: number;
  currency?: string;
  planType?: string;
  window5hUsedPct?: number;
  window5hRemainingPct?: number;
  window5hResetAt?: string;
  window7dUsedPct?: number;
  window7dRemainingPct?: number;
  window7dResetAt?: string;
  window30dUsedPct?: number;
  nextResetAt?: string;
  buckets?: CliQuotaBucket[];
  local5hTokens: number;
  local7dTokens: number;
  local30dTokens: number;
  health: 'healthy' | 'tight' | 'exhausted' | 'unknown';
  source: string;
  checkedAt: string;
  error?: string;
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

export type WorkflowPhase =
  | 'idle'
  | 'awaiting_project_approval'
  | 'awaiting_plan_approval'
  | 'running'
  | 'reviewing'
  | 'awaiting_user'
  | 'paused_quota'
  | 'paused_budget'
  | 'completed';

export interface PendingProjectProposal {
  action: 'use_existing' | 'create_new';
  projectName: string;
  projectId?: string;
  description?: string;
  repoPath?: string;
  reason?: string;
}

export interface PendingPlanOptions {
  optionA: string;
  optionB: string;
  optionC: string;
  matchedPresetId?: string;
  matchedPresetName?: string;
  activePresetName?: string;
}

export interface WorkflowRunState {
  id: string;
  phase: WorkflowPhase;
  goal: string;
  round: number;
  maxRounds: number;
  tokensUsed: number;
  tokenBudget: number;
  consecutiveStalls: number;
  activeTaskIds: string[];
  completedTaskCount: number;
  pendingProjectProposal?: PendingProjectProposal;
  projectApproved?: boolean;
  approvedProjectName?: string;
  pendingPlan?: string;
  pendingPlanOptions?: PendingPlanOptions;
  selectedPlanChoice?: 'A' | 'B' | 'C';
  planApproved?: boolean;
  lastSummary?: string;
  pauseReason?: string;
  quotaRetryAt?: string;
  lastHandoffFrom?: string;
  updatedAt: string;
}

export interface CliUserConfig {
  scannedModels?: string[];
  enabled: boolean;
  authMode: 'oauth' | 'api_key';
  apiProtocol: ApiProtocol;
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
}

export type MobileAccessMode = 'mobile_web';

export interface MobilePairedDevice {
  id: string;
  name: string;
  token?: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface MobileConfig {
  preferredMode: MobileAccessMode;
  enabled: boolean;
  customPasscode?: string;
  pairedDevices: MobilePairedDevice[];
}

export interface MobilePairingInfo {
  ok: boolean;
  code: string;
  pin: string;
  customPasscode?: string;
  hasCustomPasscode?: boolean;
  expiresAt: string;
  publicUrl: string;
  lanUrl: string;
  lanIps: string[];
  allowLanAccess: boolean;
  primaryPairUrl: string;
  lanPairUrl: string;
  qrSvgDataUrl: string;
  lanQrSvgDataUrl: string;
  onlineClients: number;
  pairedDevices: Array<{
    id: string;
    name: string;
    createdAt: string;
    lastSeenAt: string;
  }>;
}

export type MuseThreadKind = 'main' | 'project' | 'system';
export type MuseThreadStatus = 'bound' | 'pending' | 'creating' | 'unbound';

export interface MuseThreadBinding {
  id: string;
  kind: MuseThreadKind;
  groupId?: string;
  projectId?: string;
  title: string;
  url?: string;
  resolvedMainUrl?: string;
  status: MuseThreadStatus;
  lastError?: string;
  lastSyncedEndpointSig?: string;
  lastBriefHash?: string;
  briefRevision?: number;
  kickoffSent?: boolean;
  unreadCount?: number;
  lastMessageAt?: string;
  lastMessagePreview?: string;
  createdAt: string;
  updatedAt: string;
}

export type MuseSystemLogCategory =
  | 'protocol'
  | 'benchmark'
  | 'supervision'
  | 'cloud_job'
  | 'role'
  | 'permission'
  | 'thread'
  | 'workflow'
  | 'quota'
  | 'system';

export interface MuseSystemLogEntry {
  id: string;
  at: string;
  category: MuseSystemLogCategory;
  threadId: string;
  groupId?: string;
  projectName?: string;
  status: 'ok' | 'pending' | 'warn' | 'error';
  title: string;
  summary: string;
  detail?: string;
  reply?: string;
  read?: boolean;
}

export interface MuseUrlDriftInfo {
  expectedThreadId: string;
  actualUrl: string;
  matchedThreadId: string | null;
}

export interface MusePendingApproval {
  id: string;
  title: string;
  summary: string;
  toolName?: string;
  risk?: 'low' | 'medium' | 'high';
  expectedRevision?: number;
  allowAlwaysScope?: string;
  options: Array<{ decision: string; label: string; scope?: string }>;
}

export interface MuseStreamDeltaEvent {
  threadId: string;
  text: string;
  statusText?: string;
  done?: boolean;
}

export type MemoryLayer = 'project' | 'role' | 'global';

export interface TieredMemoryEntry {
  id: string;
  layer: MemoryLayer;
  status: 'active' | 'proposed' | 'dismissed';
  projectId?: string;
  memberId?: string;
  title: string;
  content: string;
  source: 'user' | 'muse' | 'cli';
  createdAt: string;
  updatedAt: string;
}

export interface DecisionCardOption {
  id: string;
  label: string;
  summary: string;
  then: string;
  badge?: string;
  pros?: string;
  cons?: string;
}

export interface DecisionCard {
  preview?: string;
  id: string;
  title: string;
  prompt: string;
  source: 'muse' | 'group' | 'cli';
  threadId?: string;
  groupId?: string;
  status: 'pending' | 'decided' | 'dismissed';
  options: DecisionCardOption[];
  selectedOptionId?: string;
  selectedOptionLabel?: string;
  createdAt: string;
  decidedAt?: string;
}

export interface MuseThreadRuntimeStatus {
  focusedThreadId: string;
  activeWebViewThreadId: string;
  observedUrl: string;
  isWebViewVisible: boolean;
  urlDrift: MuseUrlDriftInfo | null;
  queuedCount: number;
  pendingSwitchCount: number;
  pendingSwitchLabels: string[];
  waitingThreadIds: string[];
  transportChannel?: 'protocol' | 'webview_fallback' | 'webview_only' | 'connecting';
  transportReason?: string;
  pendingApprovals?: MusePendingApproval[];
}

export interface MuseConfig {
  webUrl: string;
  autoBriefSynced: boolean;
  tunnelVerified?: boolean;
  avatarUrl?: string;
  avatarKind?: 'image' | 'video';
  unreadProactiveCount?: number;
  lastProactiveText?: string;
  lastProactiveAt?: string;
  threads?: Record<string, MuseThreadBinding>;
  unreadSystemAlertCount?: number;
  showSystemMessagesInChat?: boolean;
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

export interface PublicTunnelVerifyResult {
  ok: boolean;
  url: string;
  isHttps: boolean;
  statusCode?: number;
  latencyMs?: number;
  authenticated?: boolean;
  message: string;
  hint?: string;
}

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

export interface OrgMemberAvailabilityIssue {
  memberId: string;
  nickname: string;
  cliId: string;
  currentModel: string;
  availability: OrgMemberAvailability;
}

export interface OrgMemberAvailabilityAudit {
  checkedAt: string;
  total: number;
  availableCount: number;
  degradedCount: number;
  unavailableCount: number;
  issues: OrgMemberAvailabilityIssue[];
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

export type ProjectPolicyOverride = import('../electron/projectPolicy').ProjectPolicyOverride;

export interface OrgChatGroup {
  policyOverride?: ProjectPolicyOverride;
  secretaryReports?: {at:string; goal:string; summary:string; cloud:boolean; materials:{name:string;completed:boolean;answer:string}[]}[];
  supervision?:import('../electron/projectSupervision').Watch;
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
  excludedMemberIds?: string[];
  status: 'idle' | 'pending_confirm' | 'active';
  museThreadId?: string;
  museThreadWanted?: boolean;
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
  policy?: import('../electron/projectPolicy').ProjectPolicy;
  teamworkBlueprint?: TeamworkBlueprintDraft;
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

export interface ScannedLocalSession {
  key: string;
  cliId: CliId;
  externalSessionId: string;
  cwd: string;
  projectGuessName: string;
  title: string;
  messageCount: number;
  updatedAt: string;
  filePath: string;
}

export interface BenchmarkCache {
  updatedAt: string;
  sources: Array<{
    id: string;
    name: string;
    url: string;
    ok: boolean;
    fetchedAt: string;
    highlights: string[];
    error?: string;
  }>;
  digest: string;
}

export interface AggregatedMessage {
  id: string;
  projectId: string;
  sessionId?: string;
  source: 'user' | 'muse' | 'cli' | 'system';
  agentId?: CliId;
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

export interface SystemHealthStatus {
  keepAwakeActive: boolean;
  keepAwakeReason: string;
  activeTasks: number;
  lowMemory: boolean;
  lowDisk: boolean;
  freeMemMb: number;
  totalMemMb: number;
  freeDiskGb: number;
  warningText: string;
  checkedAt: string;
}

export interface CliChunkEvent {
  taskId: string;
  messageId: string;
  projectId: string;
  agentId: string;
  sessionId?: string;
  content: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
}

export interface GitCheckpointRecord {
  taskId: string;
  projectId: string;
  agentId: string;
  model?: string;
  cwd: string;
  baseRef: string;
  endRef?: string;
  promptSummary: string;
  fileCount: number;
  insertions: number;
  deletions: number;
  revertedAt?: string;
  createdAt: string;
}

export interface ParsedDiffLine {
  type: 'context' | 'add' | 'del' | 'hunk' | 'meta';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface ParsedDiffFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  additions: number;
  deletions: number;
  lines: ParsedDiffLine[];
}

export interface GuestShareLinkInfo {
  token: string;
  groupId: string;
  groupName: string;
  url: string;
  localUrl: string;
  expiresAt: string;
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
  settings?: AppSettings;
  workflow?: WorkflowConfig;
  mobile?: MobileConfig;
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

export interface EmbeddedBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TunnelStatusEvent {
  state: 'stopped' | 'starting' | 'running' | 'error';
  mode?: 'tailscale' | 'serveo' | 'cloudflared' | 'ssh';
  url?: string;
  authUrl?: string;
  message?: string;
}

export interface MuseLiveStateEvent {
  isBusy: boolean;
  statusText: string;
  hasPendingPermission: boolean;
  avatarUrl?: string;
  avatarKind?: 'image' | 'video';
}

export type MuseActivityStepKind =
  | 'receive'
  | 'muse_think'
  | 'api_read'
  | 'proposal'
  | 'dispatch'
  | 'cli_wait'
  | 'cli_done'
  | 'review'
  | 'artifact'
  | 'reply';

export interface MuseActivityStep {
  id: string;
  kind: MuseActivityStepKind;
  label: string;
  detail?: string;
  status: 'running' | 'done' | 'warn';
  startedAt: string;
  endedAt?: string;
}

export interface MuseActivityTrace {
  threadId?: string;
  runId: string;
  active: boolean;
  headline: string;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  steps: MuseActivityStep[];
}

export interface MuseChatAction {
  id: string;
  label: string;
  thumb?: string;
  kind: 'option' | 'approve' | 'danger' | 'action' | 'checkbox' | 'radio';
  checked?: boolean;
  disabled?: boolean;
}

export interface MusePodcastCard {
  id: string;
  title: string;
  subtitle?: string;
  durationText?: string;
  coverUrl?: string;
  audioUrl?: string;
  podcastId?: string;
}

export interface MuseChatMessage {
  role: 'user' | 'muse';
  text: string;
  time?: string;
  images?: Array<{ src: string; alt?: string }>;
  videos?: Array<{ src: string; poster?: string }>;
  audios?: Array<{ src: string }>;
  links?: Array<{ href: string; label: string }>;
  actions?: MuseChatAction[];
  hasInteractiveCard?: boolean;
  spaceCard?: { id: string; title: string };
  mdCard?: { id: string; title: string };
  podcastCard?: MusePodcastCard;
  forwardedTo?: { groupId: string; groupName: string; at: string };
}

export interface PublishedPodcastItem {
  id: string;
  key: string;
  title: string;
  subtitle?: string;
  summary?: string;
  durationText?: string;
  durationSec?: number;
  mimeType: string;
  audioPath: string;
  coverPath?: string;
  sourceUrl?: string;
  projectId?: string;
  source?: 'muse_capture' | 'muse_download' | 'muse_api' | 'import';
  pinnedToSidebar?: boolean;
  createdAt: string;
  localUrl: string;
  publicUrl: string;
  coverUrl: string;
}

export interface PublishedMdDocItem {
  id: string;
  title: string;
  summary?: string;
  excerpt: string;
  mdPath: string;
  projectId?: string;
  source?: 'muse_api' | 'muse_download' | 'muse_capture' | 'research' | 'import';
  pinnedToSidebar?: boolean;
  createdAt: string;
}

export interface PublishedSpaceItem {
  id: string;
  key: string;
  title: string;
  summary?: string;
  projectId?: string;
  htmlPath: string;
  previewPngPath?: string;
  pdfPath?: string;
  pinnedToSidebar?: boolean;
  createdAt: string;
  localUrl: string;
  publicUrl: string;
  previewUrl: string;
}

export interface ModelScanResult {
  models: string[];
  sources: string[];
  error?: string;
}

export interface MuseExtensionStatus {
  installed: boolean;
  extensionId: string;
  storeUrl: string;
  browser?: 'chrome' | 'edge';
  profileDir?: string;
  version?: string;
  executablePath?: string;
}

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

export type ResumeCapability = 'native' | 'history' | 'brief_only';

export interface GitDirectorySnapshot {
  isGitRepo: boolean;
  branch: string;
  headCommit: string;
  dirtyCount: number;
  untrackedCount: number;
  hasConflicts: boolean;
  changedFiles: string[];
  recentCommits: Array<{ hash: string; date: string; subject: string }>;
}

export interface ExternalProjectCandidate {
  key: string;
  repoPath: string;
  projectName: string;
  providers: Array<{
    cliId: string;
    label: string;
    sessionCount: number;
    messageCount: number;
    resumeCapability: ResumeCapability;
  }>;
  totalSessions: number;
  totalMessages: number;
  latestUpdatedAt: string;
  git: GitDirectorySnapshot;
  sessions: Array<
    ScannedLocalSession & {
      providerLabel?: string;
      resumeCapability?: ResumeCapability;
      resumeSupported?: boolean;
      artifactPaths?: string[];
    }
  >;
}

export interface LocalProjectInspection {
  repoPath: string;
  projectName: string;
  techStack: string[];
  readmeSnippet: string;
  manifestSummary: string;
  git: GitDirectorySnapshot;
  sessions: Array<
    ScannedLocalSession & {
      providerLabel?: string;
      resumeCapability?: ResumeCapability;
      resumeSupported?: boolean;
      artifactPaths?: string[];
    }
  >;
}

export type ProjectBrainDocKey =
  | 'overview'
  | 'requirements'
  | 'architecture'
  | 'conventions'
  | 'decisions'
  | 'knownIssues'
  | 'progress'
  | 'todos'
  | 'apiSchema';

export interface ProjectBrainDocMeta {
  key: ProjectBrainDocKey;
  title: string;
  fileName: string;
  description: string;
}

export type ProjectTakeoverMode =
  | 'readonly'
  | 'original_resume'
  | 'multi_cli'
  | 'department_lead'
  | 'full_managed';

export type GovernanceRole = 'boss' | 'muse' | 'dept_lead' | 'employee';

export interface RolePermissionPolicy {
  canImportExternal: boolean;
  canReadFullHistory: boolean;
  canModifyCode: boolean;
  canReviewCode: boolean;
  canMergeMain: boolean;
  canRelease: boolean;
}

export interface ProjectSessionBinding {
  id: string;
  projectId: string;
  memberId?: string;
  provider: string;
  providerLabel: string;
  environmentId: string;
  externalSessionId: string;
  filePath: string;
  workspacePath: string;
  title: string;
  purpose: string;
  isPrimary: boolean;
  messageCount: number;
  importedMessageCount: number;
  syncCursor: number;
  lastSyncedAt: string;
  resumeSupported: boolean;
  resumeCapability: ResumeCapability;
  summary: string;
  artifactPaths?: string[];
  origin: 'external' | 'musedeck';
}

export interface ProjectApprovalRecord {
  id: string;
  kind: 'onboard' | 'takeover_mode' | 'team_confirm' | 'quota_transfer' | 'external_sync';
  summary: string;
  actor: string;
  decision: 'approved' | 'rejected';
  createdAt: string;
}

export interface ProjectReviewRecord {
  id: string;
  taskId: string;
  memberId?: string;
  memberName: string;
  cliId?: string;
  summary: string;
  changedFiles: string[];
  diffStat?: string;
  status: 'pending_review' | 'accepted' | 'rejected';
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
  createdAt: string;
}

export interface ProjectHandoffRecord {
  id: string;
  kind: 'onboarding' | 'cross_cli' | 'external_sync' | 'quota_transfer' | 'manual';
  title: string;
  fromActor: string;
  toActor: string;
  summary: string;
  details: string;
  createdAt: string;
}

export interface ProjectGovernance {
  takeoverMode: ProjectTakeoverMode;
  leadMemberId?: string;
  leadDepartmentId?: string;
  redactSecretsOnImport: boolean;
  autoSyncExternal: boolean;
  requireWorktreeForParallel: boolean;
  permissions: Record<GovernanceRole, RolePermissionPolicy>;
  approvals: ProjectApprovalRecord[];
  reviews: ProjectReviewRecord[];
}

export type WorkspaceStatusState =
  | 'idle'
  | 'external_changes'
  | 'musedeck_busy'
  | 'parallel_worktrees'
  | 'conflict';

export interface WorkspaceStatusInfo {
  state: WorkspaceStatusState;
  label: string;
  detail: string;
  branch: string;
  headCommit: string;
  dirtyCount: number;
  untrackedCount: number;
  activeTasks: number;
  worktreeTasks: number;
}

export interface ExternalProgressDelta {
  hasChanges: boolean;
  checkedAt: string;
  updatedSessions: Array<{
    bindingId: string;
    provider: string;
    providerLabel: string;
    title: string;
    previousCount: number;
    latestCount: number;
    newMessages: number;
  }>;
  newSessions: ScannedLocalSession[];
  newArtifacts: string[];
  gitNewCommits: Array<{ hash: string; date: string; subject: string }>;
  gitDirtyCount: number;
  gitUntrackedCount: number;
  gitChangedFiles: string[];
}

export interface ProjectBrainMeta {
  version: number;
  projectId: string;
  projectName: string;
  repoPath: string;
  techStack: string[];
  lastKnownHeadCommit: string;
  lastKnownBranch: string;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
  governance: ProjectGovernance;
  sessionBindings: ProjectSessionBinding[];
  ownedSessionIds: string[];
  handoffs: ProjectHandoffRecord[];
}

export interface ProjectBrainSnapshot {
  meta: ProjectBrainMeta;
  docs: Record<ProjectBrainDocKey, string>;
  docMetas: ProjectBrainDocMeta[];
  workspaceStatus: WorkspaceStatusInfo;
}

export type TicketStatus =
  | 'queued'
  | 'working'
  | 'needs_answer'
  | 'needs_review'
  | 'blocked'
  | 'done'
  | 'cancelled';

export interface TicketAttemptRecord {
  attemptId: string;
  taskId: string;
  memberId: string;
  memberName: string;
  cliId: string;
  model: string;
  effort: string;
  status: 'working' | 'done' | 'failed' | 'cancelled' | 'interrupted' | 'reassigned';
  startedAt: number;
  finishedAt?: number;
  failureCategory?: string;
  failureReason?: string;
  handoffFromCliId?: string;
  resultExcerpt?: string;
}

export interface DispatchTicketRecord {
  id: string;
  groupId: string;
  requestId: string;
  title: string;
  request: string;
  status: TicketStatus;
  paused: boolean;
  assignedMemberId?: string;
  assignedMemberName?: string;
  assignedCliId?: string;
  assignedModel?: string;
  assignedEffort?: string;
  upstreamMemberId?: string;
  workspacePath?: string;
  attempts: TicketAttemptRecord[];
  resultExcerpt?: string;
  note?: string;
  source: 'user' | 'muse' | 'schedule' | 'auto_fallback';
  activeTaskId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface EngineHealthItem {
  cliId: string;
  name: string;
  enabled: boolean;
  state: 'healthy' | 'cooldown' | 'login_required';
  untilMs?: number;
  category?: string;
  reason?: string;
  updatedAt: number;
}

export type ScheduleKind = 'once' | 'daily' | 'weekly' | 'interval';
export type ScheduleDeliveryMode = 'notify' | 'ticket' | 'muse_report';

export interface ScheduledJobRecord {
  id: string;
  groupId: string;
  title: string;
  prompt: string;
  scheduleKind: ScheduleKind;
  scheduleExpr: string;
  deliveryMode: ScheduleDeliveryMode;
  memberId?: string;
  enabled: boolean;
  nextRunAt?: number;
  lastRunAt?: number;
  lastStatus?: 'ok' | 'failed' | 'skipped';
  lastSummary?: string;
  createdBy: 'user' | 'muse';
  createdAt: number;
  updatedAt: number;
}

export type GroupDiscussionMode = 'mentions' | 'parallel' | 'sequential' | 'independent';
export type GroupStanceKind = 'propose' | 'agree' | 'disagree' | 'abstain';

export interface GroupStance {
  stance: GroupStanceKind;
  proposalId?: string;
  proposal?: string;
  summary?: string;
}

export interface GroupDiscussionSettings {
  groupId: string;
  mode: GroupDiscussionMode;
  memberOrder: string[];
  maxRounds: number;
  updatedAt: number;
}

export interface GroupTopicRecord {
  id: string;
  groupId: string;
  title: string;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface DiscussionTurnRecord {
  id: string;
  discussionId: string;
  seq: number;
  round: number;
  position: number;
  attempt: number;
  memberId: string;
  memberName: string;
  cliId: string;
  blind: boolean;
  seenProposalId?: string;
  taskId?: string;
  state: 'active' | 'settled';
  result?: 'answered' | 'failed' | 'cancelled' | 'interrupted' | 'no_reply';
  replyText?: string;
  stance?: GroupStance;
  acknowledged: boolean;
  createdAt: number;
  settledAt?: number;
}

export interface DiscussionRunRecord {
  id: string;
  groupId: string;
  topicId?: string;
  mode: 'sequential' | 'independent';
  topic: string;
  participants: Array<{ memberId: string; memberName: string; cliId: string }>;
  maxRounds: number;
  stage: 'blind' | 'discussion';
  round: number;
  status: 'running' | 'pausing' | 'paused' | 'ending' | 'completed' | 'ended' | 'failed';
  pauseReason?: string;
  outcome?: 'consensus' | 'different_views' | 'stopped' | 'participants_insufficient';
  proposal?: { id: string; memberId: string; memberName: string; text: string; turnId: string };
  proposalSeq: number;
  notes: Array<{ id: string; text: string; createdAt: number }>;
  summary?: string;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  turns?: DiscussionTurnRecord[];
}

export type ExecutionProtocol = 'codex-app-server' | 'claude-stream-json' | 'acp' | 'process';

export interface TaskStreamEventRecord {
  type:
    | 'thinking'
    | 'assistant_text'
    | 'tool_use'
    | 'tool_result'
    | 'plan_update'
    | 'steer_sent'
    | 'steer_applied'
    | 'interaction_requested'
    | 'interaction_resolved';
  at: string;
  text?: string;
  delta?: boolean;
  toolUseId?: string;
  toolName?: string;
  summary?: string;
  output?: string;
  isError?: boolean;
  steps?: Array<{ step: string; status: string }>;
  steerId?: string;
  status?: 'accepted' | 'applied' | 'rejected' | 'queued';
  interactionId?: string;
}

export interface PendingInteractionQuestion {
  id: string;
  header?: string;
  question: string;
  options?: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
  allowFreeText?: boolean;
}

export interface PendingInteractionItem {
  id: string;
  taskId: string;
  agentId: string;
  projectId: string;
  groupId?: string;
  memberId?: string;
  memberName?: string;
  kind: 'approval' | 'question';
  toolName: string;
  title: string;
  summary?: string;
  command?: string;
  cwd?: string;
  questions?: PendingInteractionQuestion[];
  rawInput?: unknown;
  allowSessionScope?: boolean;
  createdAt: string;
  status: 'pending' | 'resolved' | 'cancelled';
  resolutionSummary?: string;
}

export interface InteractionResolutionInput {
  behavior: 'allow' | 'deny';
  scope?: 'once' | 'session';
  answers?: Record<string, string>;
  note?: string;
}

export interface ActiveStreamingTaskItem {
  taskId: string;
  groupId?: string;
  memberId?: string;
  memberName?: string;
  agentId: string;
  model: string;
  protocol: ExecutionProtocol | string;
  supportsSteer: boolean;
  liveActivity?: string;
  startedAt: string;
  steerHistory?: Array<{ id: string; text: string; at: string; outcome: string }>;
}

export interface SteerTurnResponse {
  ok: boolean;
  outcome: 'accepted' | 'rejected' | 'unsupported' | 'stale';
  protocol?: ExecutionProtocol | string;
  reason?: string;
  steerId?: string;
  taskId?: string;
  memberName?: string;
}

export type TeamworkEdgeRelation = 'handoff' | 'broadcast' | 'merge' | 'review_loop';
export type TeamworkMergePolicy = 'all' | 'any';
export type TeamworkPayloadMode = 'full_reply' | 'summary';
export type TeamworkQuestionPolicy = 'auto_resolve' | 'pause_branch';
export type TeamworkLayoutPreset = 'horizontal' | 'vertical' | 'free';
export type TeamworkTemplateId =
  | 'dev_review_loop'
  | 'parallel_research_merge'
  | 'three_stage_pipeline'
  | 'dual_audit_finalize'
  | 'autoresearch_sota_loop'
  | 'engineering_wiki_dual_review';

export type TeamworkNodeAccessMode = 'read_only' | 'read_write';
export type TeamworkNodeKind = 'agent' | 'script';
export type TeamworkWorkspaceMode = 'shared' | 'worktree';
export type TeamworkMetricDirection = 'higher_is_better' | 'lower_is_better';
export type TeamworkOutputFieldType = 'string' | 'number' | 'boolean' | 'string_array';
export type TeamworkGateOperator = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte';

export interface TeamworkOutputField {
  key: string;
  type: TeamworkOutputFieldType;
  required?: boolean;
  description?: string;
}

export interface TeamworkGateRule {
  field: string;
  op: TeamworkGateOperator;
  value: string | number | boolean;
}

export interface TeamworkMetricPoint {
  round: number;
  runId: string;
  value: number;
  at: number;
  improved: boolean;
}

export interface TeamworkKvRecord {
  id: string;
  groupId: string;
  workflowId?: string;
  key: string;
  value: unknown;
  numericValue?: number;
  bestValue?: number;
  direction?: TeamworkMetricDirection;
  runId?: string;
  history: TeamworkMetricPoint[];
  updatedAt: number;
}

export interface TeamworkNodeItem {
  id: string;
  nodeKind?: TeamworkNodeKind;
  memberId: string;
  memberName: string;
  cliId: string;
  model?: string;
  role: string;
  doNot?: string;
  accessMode?: TeamworkNodeAccessMode;
  phaseLabel?: string;
  workspaceMode?: TeamworkWorkspaceMode;
  resourcePool?: string;
  resourceLimit?: number;
  outputSchema?: TeamworkOutputField[];
  scriptCommand?: string;
  scriptTimeoutSec?: number;
  scriptRequiresApproval?: boolean;
  metricKey?: string;
  metricDirection?: TeamworkMetricDirection;
  x: number;
  y: number;
}

export interface TeamworkEdgeItem {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  relation: TeamworkEdgeRelation;
  taskPrompt: string;
  mergePolicy: TeamworkMergePolicy;
  maxRounds: number;
  payloadMode: TeamworkPayloadMode;
  gateRules?: TeamworkGateRule[];
}

export interface TeamworkWorkflowConfig {
  name: string;
  description: string;
  questionPolicy: TeamworkQuestionPolicy;
  layoutPreset: TeamworkLayoutPreset;
  nodes: TeamworkNodeItem[];
  edges: TeamworkEdgeItem[];
  draftGoal?: string;
  wikiDir?: string;
  kickoffTemplate?: string;
  stopCondition?: string;
  continuousMode?: boolean;
}

export interface TeamworkBlueprintNodeDraft {
  id: string;
  nodeKind?: TeamworkNodeKind;
  memberTempId?: string;
  memberNickname?: string;
  cliId?: string;
  role: string;
  doNot?: string;
  accessMode?: TeamworkNodeAccessMode;
  phaseLabel?: string;
  workspaceMode?: TeamworkWorkspaceMode;
  resourcePool?: string;
  resourceLimit?: number;
  outputSchema?: TeamworkOutputField[];
  scriptCommand?: string;
  scriptTimeoutSec?: number;
  scriptRequiresApproval?: boolean;
  metricKey?: string;
  metricDirection?: TeamworkMetricDirection;
}

export interface TeamworkBlueprintEdgeDraft {
  id?: string;
  fromNodeId: string;
  toNodeId: string;
  relation: TeamworkEdgeRelation;
  taskPrompt?: string;
  mergePolicy?: TeamworkMergePolicy;
  maxRounds?: number;
  payloadMode?: TeamworkPayloadMode;
  gateRules?: TeamworkGateRule[];
}

export interface TeamworkBlueprintDraft {
  name: string;
  description?: string;
  templateId?: TeamworkTemplateId;
  wikiDir?: string;
  kickoffTemplate?: string;
  stopCondition?: string;
  continuousMode?: boolean;
  questionPolicy?: TeamworkQuestionPolicy;
  nodes?: TeamworkBlueprintNodeDraft[];
  edges?: TeamworkBlueprintEdgeDraft[];
}

export interface TeamworkNodeRunState {
  status: 'idle' | 'queued' | 'running' | 'completed' | 'failed' | 'blocked';
  taskId?: string;
  startedAt?: number;
  finishedAt?: number;
  outputExcerpt?: string;
  fullOutput?: string;
  structuredOutput?: Record<string, unknown>;
  schemaRetries?: number;
  exitCode?: number;
  worktreePath?: string;
  queueReason?: string;
  metricRecorded?: {
    key: string;
    value: number;
    best: number;
    previousBest?: number;
    improved: boolean;
  };
  error?: string;
  roundsCompleted: number;
}

export interface TeamworkEdgeRunState {
  status: 'idle' | 'running' | 'completed' | 'failed';
  transfers: number;
  lastTransferredAt?: number;
  durationMs?: number;
  preview?: string;
  error?: string;
}

export interface TeamworkRunRecord {
  id: string;
  workflowId: string;
  groupId: string;
  goal: string;
  status: 'idle' | 'running' | 'completed' | 'failed' | 'stopped';
  startedAt: number;
  finishedAt?: number;
  error?: string;
  nodeStates: Record<string, TeamworkNodeRunState>;
  edgeStates: Record<string, TeamworkEdgeRunState>;
  summary?: string;
  updatedAt: number;
}

export interface TeamworkWorkflowRecord extends TeamworkWorkflowConfig {
  id: string;
  groupId: string;
  createdBy: 'user' | 'muse';
  revision: number;
  createdAt: number;
  updatedAt: number;
  latestRun?: TeamworkRunRecord;
}
