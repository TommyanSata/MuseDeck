import {
  CliPackageActionResult,
  CliUpdateInfo,
  CliUserConfig,
  DetectedCli,
  EmbeddedBrowserBounds,
  FmcState,
  ModelScanResult,
  ProjectGroup,
  TunnelStatusEvent
} from './types';

export interface FmcApi {
  getState: () => Promise<FmcState>;
  completeOnboarding: () => Promise<FmcState>;
  resetOnboarding: () => Promise<FmcState>;
  updateMuseConfig: (patch: {
    webUrl?: string;
    autoBriefSynced?: boolean;
    showSystemMessagesInChat?: boolean;
    transportMode?: 'auto' | 'protocol' | 'webview';
  }) => Promise<FmcState>;
  updateControlApi: (patch: {
    tunnelUrl?: string;
    preferredTunnelMode?: import('./types').PublicAccessMode;
    allowLanAccess?: boolean;
    regenerateToken?: boolean;
    autoStartTunnel?: boolean;
    autoSyncToMuse?: boolean;
    sshTunnel?: Partial<import('./types').SshTunnelConfig>;
  }) => Promise<FmcState>;
  setPermissionLevel: (level: import('./types').PermissionLevel) => Promise<FmcState>;
  updateSettings: (patch: Partial<import('./types').AppSettings>) => Promise<FmcState>;
  updateUserProfile: (patch: Partial<import('./types').UserProfileConfig>) => Promise<FmcState>;
  recommendCliRoles: (
    mode: 'muse' | 'preset',
    profilePatch?: Partial<import('./types').UserProfileConfig>
  ) => Promise<{ ok: boolean; mode: 'muse' | 'preset'; message: string; state?: FmcState }>;
  recommendSingleCliRoles: (
    cliId: string,
    cliName: string,
    modelId: string,
    mode: 'muse' | 'preset'
  ) => Promise<{
    ok: boolean;
    mode: 'muse' | 'preset';
    message: string;
    recommendation?: {
      cliId: string;
      defaultModel?: string;
      reasoningEffort?: import('./types').ReasoningEffort;
      roleWeights: Record<string, number>;
      reason: string;
    };
  }>;
  mutateCliPreset: (payload: {
    action: 'activate' | 'save_new' | 'update_current' | 'delete';
    presetId?: string;
    name?: string;
    dispatchPolicy?: 'muse_decide' | 'strict_custom';
    description?: string;
    autoPopulateByGroupName?: boolean;
  }) => Promise<FmcState>;
  updateWorkflowConfig: (patch: Partial<import('./types').WorkflowConfig>) => Promise<FmcState>;
  getWorkflowStatus: () => Promise<import('./types').WorkflowRunState>;
  approveProject: (forceDefaultProject?: boolean) => Promise<import('./types').WorkflowRunState>;
  approvePlan: (choice?: 'A' | 'B' | 'C') => Promise<import('./types').WorkflowRunState>;
  approveWorkflow: () => Promise<import('./types').WorkflowRunState>;
  resumeWorkflowBudget: (extraTokens?: number) => Promise<import('./types').WorkflowRunState>;
  retryWorkflowQuota: () => Promise<import('./types').WorkflowRunState>;
  sendWorkflowFeedback: (text: string) => Promise<import('./types').WorkflowRunState>;
  resetWorkflow: () => Promise<import('./types').WorkflowRunState>;
  performCloseAction: (action: 'tray' | 'quit', remember: boolean) => Promise<boolean>;
  syncWindowTheme?: (mode: 'system' | 'light' | 'dark', isDark: boolean) => Promise<void>;
  historyPage: (id: string, before?: number) => Promise<{ items: FmcState['messages']; next: number | null }>;
  exportHistory: (id: string) => Promise<string>;
  openDataDir: () => Promise<boolean>;
  museActions: (request: import('../electron/actionCatalog').Request) => Promise<import('../electron/actionCatalog').Reply>;
  sendMuseChat: (
    text: string,
    images?: string[],
    opts?: { threadId?: string; category?: string; logTitle?: string; files?: string[] }
  ) => Promise<{ ok: boolean; message: string }>;
  readMuseMessages: (
    threadId?: string,
    opts?: { forceSwitch?: boolean }
  ) => Promise<{
    messages: import('./types').MuseChatMessage[];
    hasPendingPermission: boolean;
    threadId?: string;
    urlDrift?: import('./types').MuseUrlDriftInfo | null;
    unbound?: boolean;
  }>;
  getMuseActivity: () => Promise<import('./types').MuseActivityTrace | null>;
  getMuseThreads: () => Promise<Record<string, import('./types').MuseThreadBinding>>;
  getMuseThreadRuntime: () => Promise<import('./types').MuseThreadRuntimeStatus | null>;
  focusMuseThread: (threadId: string) => Promise<{ ok: boolean; runtime: import('./types').MuseThreadRuntimeStatus | null }>;
  clearMuseThreadUnread: (threadId: string) => Promise<{ ok: boolean }>;
  createMuseThread: (opts: {
    groupId?: string;
    kind?: 'project' | 'system';
    includeKickoff?: boolean;
  }) => Promise<{ ok: boolean; binding?: import('./types').MuseThreadBinding; message: string }>;
  bindMuseThread: (opts: {
    groupId?: string;
    kind?: 'project' | 'system';
    url: string;
  }) => Promise<{ ok: boolean; binding?: import('./types').MuseThreadBinding; message: string }>;
  bindCurrentMuseWebThread: (opts: {
    groupId?: string;
    kind?: 'project' | 'system';
  }) => Promise<{ ok: boolean; binding?: import('./types').MuseThreadBinding; message: string }>;
  unbindMuseThread: (opts: {
    groupId?: string;
    kind?: 'project' | 'system';
  }) => Promise<{ ok: boolean; message: string }>;
  returnToExpectedMuseThread: (threadId?: string) => Promise<{ ok: boolean; message?: string }>;
  flushQueuedMuseSwitches: () => Promise<{ ok: boolean }>;
  forwardMuseMessageToProject: (opts: {
    targetGroupId: string;
    text: string;
    role?: 'user' | 'muse';
    images?: Array<{ src: string; alt?: string }>;
    autoCreateIfUnbound?: boolean;
  }) => Promise<{ ok: boolean; needsBind?: boolean; message: string }>;
  listMuseSystemLogs: (filter?: {
    category?: string;
    threadId?: string;
    limit?: number;
  }) => Promise<import('./types').MuseSystemLogEntry[]>;
  markMuseSystemLogsRead: () => Promise<{ ok: boolean; unreadSystemAlertCount: number }>;
  clearMuseSystemLogs: () => Promise<{ ok: boolean }>;
  getMuseApprovals?: () => Promise<import('./types').MusePendingApproval[]>;
  decideMuseApproval?: (opts: {
    approvalId: string;
    decision: string;
    expectedRevision?: number;
    allowAlwaysScope?: string;
  }) => Promise<{ ok: boolean; message: string }>;
  onMuseStreamDelta?: (cb: (ev: import('./types').MuseStreamDeltaEvent) => void) => () => void;
  listTieredMemory?: (filter?: {
    layer?: 'project' | 'role' | 'global';
    status?: 'active' | 'proposed' | 'dismissed';
    projectId?: string;
    memberId?: string;
  }) => Promise<import('./types').TieredMemoryEntry[]>;
  upsertTieredMemory?: (input: {
    layer: 'project' | 'role' | 'global';
    title: string;
    content: string;
    source?: 'user' | 'muse' | 'cli';
    projectId?: string;
    memberId?: string;
  }) => Promise<import('./types').TieredMemoryEntry>;
  approveMemoryProposal?: (id: string) => Promise<import('./types').TieredMemoryEntry | null>;
  dismissMemoryProposal?: (id: string) => Promise<boolean>;
  undoMemoryWrite?: (id: string) => Promise<boolean>;
  listDecisionCards?: (filter?: {
    status?: 'pending' | 'decided' | 'dismissed';
    threadId?: string;
    groupId?: string;
  }) => Promise<import('./types').DecisionCard[]>;
  createDecisionCard?: (input: {
    preview?: string;
    title: string;
    prompt: string;
    source: 'muse' | 'group' | 'cli';
    threadId?: string;
    groupId?: string;
    options: Array<{ id?: string; label: string; summary: string; then: string; badge?: string; pros?: string; cons?: string }>;
  }) => Promise<import('./types').DecisionCard>;
  decideDecisionCard?: (cardId: string, optionId: string) => Promise<{ ok: boolean; message: string }>;
  dismissDecisionCard?: (cardId: string) => Promise<boolean>;
  onDecisionCardsChanged?: (cb: (cards: import('./types').DecisionCard[]) => void) => () => void;
  onTieredMemoryChanged?: (cb: (entries: import('./types').TieredMemoryEntry[]) => void) => () => void;
  startMuseVoice: (threadId?: string) => Promise<{ ok: boolean; message: string }>;
  stopMuseVoice: (
    cancel?: boolean
  ) => Promise<{ ok: boolean; transcript?: string; autoSent?: boolean; message: string }>;
  clickMuseAction: (actionId: string, threadId?: string) => Promise<{ ok: boolean; message: string }>;
  saveMediaFile: (
    url: string,
    suggestedName?: string
  ) => Promise<{ ok: boolean; savedPath?: string; message: string }>;
  syncTunnelToMuse: (threadId?: string) => Promise<{ ok: boolean; message: string }>;
  testMuseSitePermission: () => Promise<{ ok: boolean; message: string }>;
  autoClickMuseAlwaysAllow: () => Promise<{ ok: boolean; message: string }>;
  fetchMuseAvatar: () => Promise<{
    ok: boolean;
    kind?: 'image' | 'video';
    url?: string;
    message?: string;
  }>;
  applyMuseDesktopIcon: (payload?: { pngDataUrl?: string; avatarUrl?: string }) => Promise<{
    ok: boolean;
    message: string;
  }>;
  resetDesktopIcon: () => Promise<{
    ok: boolean;
    message: string;
  }>;

  scanClis: () => Promise<DetectedCli[]>;
  checkCliUpdates: () => Promise<Record<string, CliUpdateInfo>>;
  installCli: (cliId: string) => Promise<CliPackageActionResult>;
  updateCli: (cliId: string) => Promise<CliPackageActionResult>;
  uninstallCli: (cliId: string) => Promise<CliPackageActionResult>;
  testCliEndpoint: (
    cliId: string,
    draft: Partial<CliUserConfig>
  ) => Promise<{ ok: boolean; latencyMs: number; status?: number; modelCount?: number; message: string }>;
  getCliQuota: (cliId: string, force?: boolean) => Promise<import('./types').CliQuotaSnapshot>;
  getAllQuotas: (
    force?: boolean,
    cliIds?: string[]
  ) => Promise<Record<string, import('./types').CliQuotaSnapshot>>;
  scanCliModels: (cliId: string, draft?: Partial<CliUserConfig>) => Promise<ModelScanResult>;
  saveCliConfig: (cliId: string, config: CliUserConfig) => Promise<FmcState>;

  createProject: (input: {
    name: string;
    description?: string;
    repoPath?: string;
    createdBy?: 'user' | 'muse';
  }) => Promise<ProjectGroup>;
  updateProject: (
    id: string,
    patch: { name?: string; description?: string; repoPath?: string; allowedClis?: string[] | null }
  ) => Promise<FmcState>;
  deleteProject: (id: string) => Promise<FmcState>;
  scanLocalSessions: (repoPath?: string) => Promise<import('./types').ScannedLocalSession[]>;
  importLocalSessions: (
    items: Array<{
      cliId: string;
      externalSessionId: string;
      filePath: string;
      cwd: string;
      title: string;
    }>,
    targetProjectId?: string
  ) => Promise<{ state: FmcState; importedCount: number }>;
  createSessionThread: (
    projectId: string,
    cliId: string,
    title?: string
  ) => Promise<{ state: FmcState; session: import('./types').CliSessionThread }>;
  getBenchmarks: () => Promise<import('./types').BenchmarkCache>;
  refreshBenchmarks: () => Promise<import('./types').BenchmarkCache>;
  openPath: (targetPath: string) => Promise<boolean>;
  pickDirectory: () => Promise<string>;
  pickFile: (options?: { title?: string }) => Promise<string>;
  pickFiles?: (options?: { title?: string }) => Promise<
    Array<{ path: string; name: string; size: number; isImage: boolean; previewDataUrl?: string }>
  >;
  getPathForFile?: (file: File) => string;
  dispatchTask: (req: {
    projectId: string;
    agentId: string;
    prompt: string;
    source: 'user' | 'muse';
    model?: string;
    repoPath?: string;
    useWorktree?: boolean;
  }) => Promise<unknown>;
  cancelTask: (taskId: string) => Promise<boolean>;
  getMuseBrief: () => Promise<string>;

  clearProactiveUnread: () => Promise<FmcState>;
  mutateOpenQuestion: (payload: {
    action: 'add' | 'resolve' | 'reopen' | 'delete' | 'ask_muse';
    id?: string;
    question?: string;
    context?: string;
    projectId?: string;
    projectName?: string;
    resolution?: string;
  }) => Promise<FmcState>;
  readResearchNote: (id: string) => Promise<{
    ok: boolean;
    note?: import('./types').ResearchNoteItem;
    content?: string;
    message?: string;
  }>;
  deleteResearchNote: (id: string) => Promise<FmcState>;
  getMuseExtensionStatus: () => Promise<import('./types').MuseExtensionStatus>;
  launchMuseExtensionHost: (openStore?: boolean) => Promise<{
    ok: boolean;
    message: string;
    status: import('./types').MuseExtensionStatus;
  }>;
  openLocalControlledBrowser: (url?: string) => Promise<{ ok: boolean; url: string }>;
  getWhatsNew: () => Promise<import('./types').WhatsNewInfo>;
  ackWhatsNew: () => Promise<FmcState>;
  checkAppUpdate: () => Promise<import('./types').AppUpdateCheckResult>;
  downloadAppUpdate: (payload: {
    downloadUrl: string;
    version: string;
    highlights?: string[];
  }) => Promise<{ ok: boolean; message: string }>;

  getTunnelStatus: () => Promise<TunnelStatusEvent>;
  startTailscaleTunnel: () => Promise<TunnelStatusEvent>;
  startServeoTunnel: () => Promise<TunnelStatusEvent>;
  startTunnel: () => Promise<TunnelStatusEvent>;
  startSshTunnel: (cfg?: Partial<import('./types').SshTunnelConfig>) => Promise<TunnelStatusEvent>;
  verifyPublicTunnel: (targetUrl?: string) => Promise<import('./types').PublicTunnelVerifyResult>;
  stopTunnel: () => Promise<TunnelStatusEvent>;
  openExternal: (url: string) => Promise<boolean>;

  showEmbeddedView: (
    target: 'muse',
    bounds: EmbeddedBrowserBounds,
    url?: string,
    threadId?: string
  ) => Promise<boolean>;
  hideEmbeddedViews: () => Promise<boolean>;
  navigateEmbeddedView: (target: 'muse', url: string) => Promise<boolean>;
  reloadEmbeddedView: (target: 'muse') => Promise<boolean>;
  goBackEmbeddedView: (target: 'muse') => Promise<boolean>;

  listSpaces: () => Promise<import('./types').PublishedSpaceItem[]>;
  captureMuseSpace: (opts?: { domId?: string; title?: string; pinToSidebar?: boolean; projectId?: string; threadId?: string }) => Promise<{
    ok: boolean;
    space?: import('./types').PublishedSpaceItem;
    publicUrl?: string;
    message: string;
  }>;
  setSpacePinned: (spaceId: string, pinned: boolean) => Promise<import('./types').PublishedSpaceItem[]>;
  importHtmlSpace: (projectId?: string) => Promise<{
    ok: boolean;
    space?: import('./types').PublishedSpaceItem;
    publicUrl?: string;
    message: string;
  }>;
  deleteSpace: (spaceId: string) => Promise<import('./types').PublishedSpaceItem[]>;
  openMuseSpaceCard: (domId: string) => Promise<{ ok: boolean; message: string }>;

  listMdDocs: () => Promise<import('./types').PublishedMdDocItem[]>;
  readMdDoc: (docId: string) => Promise<{ ok: boolean; doc?: import('./types').PublishedMdDocItem; content?: string }>;
  captureMuseMd: (opts?: { domId?: string; title?: string; pinToSidebar?: boolean; projectId?: string; threadId?: string }) => Promise<{
    ok: boolean;
    doc?: import('./types').PublishedMdDocItem;
    content?: string;
    message: string;
  }>;
  setMdDocPinned: (docId: string, pinned: boolean) => Promise<import('./types').PublishedMdDocItem[]>;
  importMdDoc: (projectId?: string) => Promise<{
    ok: boolean;
    doc?: import('./types').PublishedMdDocItem;
    message: string;
  }>;
  deleteMdDoc: (docId: string) => Promise<import('./types').PublishedMdDocItem[]>;
  openMuseMdCard: (domId: string) => Promise<{ ok: boolean; message: string }>;

  listPodcasts: () => Promise<import('./types').PublishedPodcastItem[]>;
  captureMusePodcast: (opts?: {
    domId?: string;
    title?: string;
    coverUrl?: string;
    durationText?: string;
    pinToSidebar?: boolean;
    projectId?: string;
    threadId?: string;
  }) => Promise<{
    ok: boolean;
    podcast?: import('./types').PublishedPodcastItem;
    message: string;
  }>;
  setPodcastPinned: (podcastId: string, pinned: boolean) => Promise<import('./types').PublishedPodcastItem[]>;
  importAudioPodcast: (projectId?: string) => Promise<{
    ok: boolean;
    podcast?: import('./types').PublishedPodcastItem;
    message: string;
  }>;
  deletePodcast: (podcastId: string) => Promise<import('./types').PublishedPodcastItem[]>;
  openMusePodcastCard: (domId: string) => Promise<{ ok: boolean; message: string }>;
  savePodcastToDisk: (podcastId: string) => Promise<{ ok: boolean; path?: string; message: string }>;

  getMobilePairingInfo: (options?: {
    regenerate?: boolean;
  }) => Promise<import('./types').MobilePairingInfo>;
  updateMobileConfig: (patch: {
    preferredMode?: import('./types').MobileAccessMode;
    enabled?: boolean;
    customPasscode?: string;
  }) => Promise<FmcState>;
  revokeMobileDevice: (deviceId: string) => Promise<FmcState>;
  sendArtifactToCli: (payload: {
    kind: 'space' | 'md';
    id: string;
    projectId?: string;
    agentId: string;
    instruction?: string;
  }) => Promise<{ ok: boolean; message: string; stagedPath?: string; taskId?: string }>;

  orgProposeTeam: (params: {
    taskPrompt: string;
    sourceGroupId?: string;
    groupAction?: 'create_new' | 'use_existing';
    targetGroupName?: string;
    targetGroupId?: string;
    repoPath?: string;
  }) => Promise<{
    proposal: import('./types').OrgRosterProposal;
    groupMessage?: import('./types').OrgChatMessage;
    state: FmcState;
  }>;
  orgTestModel: (input:{cliId:string;model:string;reasoningEffort?:string}) => Promise<{ok:boolean;message:string}>;
  orgCloudTeam:(id:string,rows:import('./types').OrgProposedMember[])=>Promise<{index:number;focus:string}[]>;
  orgDailyFeedback:(id:string,text:string)=>Promise<boolean>;
  orgSupervision:(id:string,minutes:number,share?:boolean)=>Promise<FmcState>;
  orgSetGroupPolicy:(groupId:string,policyOverride:import('./types').ProjectPolicyOverride | null)=>Promise<FmcState>;
  orgListTickets: (filter?: {
    groupId?: string;
    openOnly?: boolean;
    offset?: number;
    limit?: number;
  }) => Promise<import('./types').DispatchTicketRecord[]>;
  orgCreateTicket: (input: {
    groupId: string;
    title?: string;
    request: string;
    memberId?: string;
    requestId?: string;
    autoDispatch?: boolean;
  }) => Promise<{ ok: boolean; ticket: import('./types').DispatchTicketRecord; dispatched: boolean; message: string }>;
  orgTicketAction: (
    ticketId: string,
    action: 'pause' | 'resume' | 'cancel' | 'accept' | 'reassign',
    opts?: { memberId?: string; note?: string }
  ) => Promise<{ ok: boolean; ticket?: import('./types').DispatchTicketRecord; message: string }>;
  orgListEngineHealth: () => Promise<import('./types').EngineHealthItem[]>;
  orgResetEngineHealth: (cliId: string) => Promise<import('./types').EngineHealthItem>;
  orgListSchedules: (groupId?: string) => Promise<import('./types').ScheduledJobRecord[]>;
  orgCreateSchedule: (input: {
    groupId: string;
    title?: string;
    prompt: string;
    scheduleKind: import('./types').ScheduleKind;
    scheduleExpr: string;
    deliveryMode?: import('./types').ScheduleDeliveryMode;
    memberId?: string;
  }) => Promise<import('./types').ScheduledJobRecord>;
  orgToggleSchedule: (jobId: string, enabled: boolean) => Promise<import('./types').ScheduledJobRecord | undefined>;
  orgDeleteSchedule: (jobId: string) => Promise<boolean>;
  orgRunScheduleNow: (jobId: string) => Promise<{ ok: boolean; message: string; ticketId?: string }>;
  orgListTopics: (groupId: string, includeArchived?: boolean) => Promise<import('./types').GroupTopicRecord[]>;
  orgCreateTopic: (groupId: string, title: string) => Promise<import('./types').GroupTopicRecord>;
  orgArchiveTopic: (topicId: string, archived?: boolean) => Promise<import('./types').GroupTopicRecord | undefined>;
  orgGetDiscussionSettings: (groupId: string) => Promise<import('./types').GroupDiscussionSettings>;
  orgSaveDiscussionSettings: (
    groupId: string,
    patch: { mode?: import('./types').GroupDiscussionMode; memberOrder?: string[]; maxRounds?: number }
  ) => Promise<import('./types').GroupDiscussionSettings>;
  orgGetActiveDiscussion: (groupId: string) => Promise<import('./types').DiscussionRunRecord | null>;
  orgListDiscussions: (groupId: string, limit?: number) => Promise<import('./types').DiscussionRunRecord[]>;
  orgStartDiscussion: (input: {
    groupId: string;
    topicId?: string;
    topic: string;
    mode?: 'sequential' | 'independent';
    maxRounds?: number;
    memberIds?: string[];
  }) => Promise<import('./types').DiscussionRunRecord>;
  orgControlDiscussion: (
    discussionId: string,
    action: 'pause' | 'resume' | 'retry' | 'end'
  ) => Promise<{ ok: boolean; run?: import('./types').DiscussionRunRecord; message: string }>;
  cliSteerTask: (taskId: string, text: string) => Promise<import('./types').SteerTurnResponse>;
  cliGetTaskEvents: (taskId: string) => Promise<import('./types').TaskStreamEventRecord[]>;
  cliListInteractions: (filter?: {
    groupId?: string;
    taskId?: string;
    memberId?: string;
  }) => Promise<import('./types').PendingInteractionItem[]>;
  cliRespondInteraction: (
    interactionId: string,
    resolution: import('./types').InteractionResolutionInput
  ) => Promise<{ ok: boolean; interaction?: import('./types').PendingInteractionItem; error?: string }>;
  orgSteerMember: (params: {
    groupId?: string;
    memberId?: string;
    taskId?: string;
    topicId?: string;
    text: string;
  }) => Promise<import('./types').SteerTurnResponse>;
  orgListGroupLive: (groupId?: string) => Promise<{
    activeTasks: import('./types').ActiveStreamingTaskItem[];
    pendingInteractions: import('./types').PendingInteractionItem[];
  }>;
  orgListTeamworkWorkflows: (groupId?: string) => Promise<import('./types').TeamworkWorkflowRecord[]>;
  orgSaveTeamworkWorkflow: (input: {
    id?: string;
    groupId: string;
    config: import('./types').TeamworkWorkflowConfig;
    createdBy?: 'user' | 'muse';
  }) => Promise<{ ok: boolean; workflow?: import('./types').TeamworkWorkflowRecord; error?: string }>;
  orgDeleteTeamworkWorkflow: (workflowId: string) => Promise<boolean>;
  orgDraftTeamworkWorkflow: (params: {
    groupId: string;
    prompt: string;
    templateId?: import('./types').TeamworkTemplateId;
    save?: boolean;
    createdBy?: 'user' | 'muse';
  }) => Promise<{
    ok: boolean;
    config?: import('./types').TeamworkWorkflowConfig;
    workflow?: import('./types').TeamworkWorkflowRecord;
    error?: string;
  }>;
  orgListTeamworkRuns: (workflowId: string, limit?: number) => Promise<import('./types').TeamworkRunRecord[]>;
  orgListGroupTeamworkRuns: (groupId: string, limit?: number) => Promise<import('./types').TeamworkRunRecord[]>;
  orgStartTeamworkRun: (params: {
    workflowId: string;
    goal?: string;
    continueFromRunId?: string;
  }) => Promise<{ ok: boolean; run?: import('./types').TeamworkRunRecord; error?: string }>;
  orgStopTeamworkRun: (runId: string) => Promise<{ ok: boolean; run?: import('./types').TeamworkRunRecord; error?: string }>;
  orgResumeTeamworkRun: (runId: string) => Promise<{ ok: boolean; run?: import('./types').TeamworkRunRecord; error?: string }>;
  orgListTeamworkMetrics: (groupId: string, workflowId?: string) => Promise<import('./types').TeamworkKvRecord[]>;
  orgSetTeamworkKv: (input: {
    groupId: string;
    workflowId?: string;
    key: string;
    value: unknown;
    direction?: import('./types').TeamworkMetricDirection;
  }) => Promise<import('./types').TeamworkKvRecord>;
  orgDeleteTeamworkKv: (groupId: string, key: string, workflowId?: string) => Promise<boolean>;
  orgPublishTeamworkMetricsSpace: (
    groupId: string,
    workflowId: string
  ) => Promise<{ ok: boolean; spaceId?: string; title?: string; error?: string }>;
  orgAuditMembersAvailability: () => Promise<{
    audit: import('./types').OrgMemberAvailabilityAudit;
    state: FmcState;
  }>;
  orgApplyMemberModelReplacements: (
    updates: Array<{ memberId: string; cliId?: string; model: string }>
  ) => Promise<{
    ok: boolean;
    updated: number;
    errors: string[];
    audit: import('./types').OrgMemberAvailabilityAudit;
    state: FmcState;
  }>;
  orgDailyReport: (groupId:string,input:{time:string;memberId:string;prompt:string;cloud?:boolean;feedback?:string}|null) => Promise<FmcState>;
  orgConfirmRoster: (input: {
    createOnly?:boolean;
    policyOverride?:import('./types').ProjectPolicyOverride | null;
    teamworkBlueprint?:import('./types').TeamworkBlueprintDraft | null;
    dailyTime?:string;
    dailyIndex?:number;
    watchMinutes?:number;
    shareMaterials?:boolean;
    cloudDaily?:boolean;
    cloudSummary?:boolean;
    proposalId: string;
    sourceGroupId?: string;
    messageId?: string;
    groupAction?: 'create_new' | 'use_existing';
    targetGroupName: string;
    targetGroupId?: string;
    repoPath?: string;
    enableMuseThread?: boolean;
    includeMuseKickoff?: boolean;
    members: import('./types').OrgProposedMember[];
  }) => Promise<{
    group: import('./types').OrgChatGroup;
    members: import('./types').OrgMember[];
    state: FmcState;
  }>;
  orgCancelPendingProposal: () => Promise<FmcState>;
  orgSendGroupMessage: (params: {
    groupId: string;
    topicId?: string;
    content: string;
    replyToMessageId?: string;
    sharedFileIds?: string[];
  }) => Promise<{ message: import('./types').OrgChatMessage; state: FmcState }>;
  orgCreateProjectGroup: (input: {
    name: string;
    description?: string;
    repoPath?: string;
    memberIds?: string[];
    enableMuseThread?: boolean;
    includeMuseKickoff?: boolean;
  }) => Promise<{ group: import('./types').OrgChatGroup; state: FmcState }>;
  orgDeleteGroup: (groupId: string) => Promise<FmcState>;
  archiveEmployee:(id:string,restore?:boolean)=>Promise<FmcState>;
  brainVersions: (id:string,key:string,rev?:number)=>Promise<{id:number;stamp:string;body?:string}[]>;
  orgCreateDepartment: (input: {
    name: string;
    description: string;
    leadMode: import('./types').OrgDepartmentLeadMode;
    leadCliId?: string;
    leadModel?: string;
    leadNickname?: string;
    employees: Array<{
      nickname: string;
      cliId: string;
      model: string;
      persona: string;
      reasoningEffort?: import('./types').ReasoningEffort;
    }>;
  }) => Promise<{
    department: import('./types').OrgDepartment;
    group: import('./types').OrgChatGroup;
    state: FmcState;
  }>;
  orgDeleteDepartment: (deptId: string) => Promise<FmcState>;
  orgUpdateMember: (
    memberId: string,
    patch: Partial<
      Pick<
        import('./types').OrgMember,
        'nickname' | 'cliId' | 'model' | 'reasoningEffort' | 'persona' | 'departmentId' | 'isDepartmentLead' | 'teamName' | 'isTeamLead'
      >
    >
  ) => Promise<{ member: import('./types').OrgMember | null; state: FmcState }>;
  orgAddMemberToGroup: (
    groupId: string,
    params: {
      memberId?: string;
      cliId?: string;
      nickname?: string;
      model?: string;
      reasoningEffort?: import('./types').ReasoningEffort;
      persona?: string;
      makeDepartmentLead?: boolean;
    }
  ) => Promise<{ group: import('./types').OrgChatGroup; member: import('./types').OrgMember; state: FmcState }>;
  orgRemoveMemberFromGroup: (
    groupId: string,
    memberId: string
  ) => Promise<{ group: import('./types').OrgChatGroup; state: FmcState }>;
  orgSendMemberProcessMessage: (params: {
    memberId: string;
    projectId?: string;
    groupId?: string;
    sessionId?: string;
    content: string;
    useWorktree?: boolean;
  }) => Promise<{ task: unknown; dmGroup: import('./types').OrgChatGroup; state: FmcState }>;
  orgOpenMemberDm: (memberId: string) => Promise<{ group: import('./types').OrgChatGroup; state: FmcState }>;
  orgSetDecisionMode: (mode: import('./types').OrgDecisionMode) => Promise<FmcState>;
  orgShareFileToGroup: (params: {
    groupId: string;
    kind: import('./types').OrgSharedFile['kind'];
    title: string;
    filePath: string;
    summary?: string;
    spaceId?: string;
    docId?: string;
  }) => Promise<{ file: import('./types').OrgSharedFile; state: FmcState }>;
  orgReadSharedFile: (fileId: string) => Promise<{
    ok: boolean;
    content?: string;
    file?: import('./types').OrgSharedFile;
  }>;
  orgGetMemberTasks: (memberId: string) => Promise<
    Array<{
      taskId: string;
      projectId: string;
      agentId: string;
      model: string;
      status: 'running' | 'done' | 'error' | 'cancelled';
      output: string;
      cwd?: string;
      prompt?: string;
      diffStat?: string;
      changedFiles?: Array<{ path: string; relPath: string; sizeBytes: number; kind: string }>;
      reportPath?: string;
      startedAt: string;
      finishedAt?: string;
      exitCode?: number | null;
    }>
  >;
  orgRunQuotaResumeNow: (resumeId: string) => Promise<{
    ok: boolean;
    message: string;
    record?: import('./types').OrgPendingQuotaResume;
    state: FmcState;
  }>;
  orgCancelQuotaResume: (resumeId: string) => Promise<{
    ok: boolean;
    message: string;
    state: FmcState;
  }>;
  setArtifactProject: (payload: {
    kind: 'space' | 'md' | 'podcast' | 'research' | 'question';
    id: string;
    projectId?: string | null;
  }) => Promise<{
    ok: boolean;
    spaces: import('./types').PublishedSpaceItem[];
    mdDocs: import('./types').PublishedMdDocItem[];
    podcasts: import('./types').PublishedPodcastItem[];
    state: FmcState;
  }>;
  orgSetGroupLastActiveView: (groupId: string, view: 'muse' | 'group') => Promise<{ ok: boolean; state: FmcState }>;
  openPopoutWindow: (req: {
    kind: 'group' | 'member' | 'muse';
    groupId?: string;
    memberId?: string;
    projectId?: string;
    threadId?: string;
    initialView?: 'muse' | 'group';
    title?: string;
  }) => Promise<{ ok: boolean; windowKey: string }>;

  getSystemHealth: () => Promise<import('./types').SystemHealthStatus | null>;
  runAiTriage: (opts?: { agentId?: string; symptom?: string }) => Promise<{
    ok: boolean;
    message?: string;
    memberId?: string;
    taskId?: string;
    state?: FmcState;
  }>;
  listCheckpoints: (filter?: {
    projectId?: string;
    agentId?: string;
  }) => Promise<import('./types').GitCheckpointRecord[]>;
  getCheckpointDiff: (params: {
    cwd?: string;
    mode: 'turn' | 'uncommitted' | 'branch';
    taskId?: string;
  }) => Promise<{
    ok: boolean;
    files: import('./types').ParsedDiffFile[];
    summary: string;
    checkpoint?: import('./types').GitCheckpointRecord;
    error?: string;
  }>;
  revertCheckpoint: (taskId: string) => Promise<{
    ok: boolean;
    message: string;
    checkpoint?: import('./types').GitCheckpointRecord;
  }>;
  saveAcpAgent: (input: {
    id?: string;
    name: string;
    command: string;
    args: string[];
    env?: Record<string, string>;
    badgeColor?: string;
  }) => Promise<{ id: string; state: FmcState }>;
  deleteAcpAgent: (id: string) => Promise<FmcState>;
  createGuestLink: (groupId: string) => Promise<import('./types').GuestShareLinkInfo>;
  getGuestLink: (groupId: string) => Promise<import('./types').GuestShareLinkInfo | null>;
  revokeGuestLink: (groupId: string) => Promise<boolean>;

  scanExternalProjectCandidates: () => Promise<import('./types').ExternalProjectCandidate[]>;
  inspectLocalProjectDirectory: (repoPath: string) => Promise<import('./types').LocalProjectInspection>;
  previewLocalSession: (params: {
    cliId: string;
    filePath: string;
    redact?: boolean;
  }) => Promise<{
    meta: import('./types').ScannedLocalSession | null;
    totalMessages: number;
    redactedCount: number;
    earlyMessages: Array<{ role: 'user' | 'assistant'; content: string; timestamp: string }>;
    recentMessages: Array<{ role: 'user' | 'assistant'; content: string; timestamp: string }>;
  }>;
  onboardExternalProject: (input: {
    projectName: string;
    repoPath: string;
    takeoverMode: import('./types').ProjectTakeoverMode;
    redactSecrets?: boolean;
    notifyMuse?: boolean;
    extraMemberIds?: string[];
    departmentId?: string;
    sessions: Array<{
      cliId: string;
      externalSessionId: string;
      filePath: string;
      cwd: string;
      title: string;
      purpose?: string;
      isPrimary?: boolean;
    }>;
  }) => Promise<{
    ok: boolean;
    projectId: string;
    groupId: string;
    importedSessions: number;
    importedMessages: number;
    redactedCount: number;
    onboardingBrief: string;
    state: FmcState;
  }>;
  getProjectBrain: (projectId: string) => Promise<import('./types').ProjectBrainSnapshot | null>;
  updateProjectBrainDoc: (
    projectId: string,
    key: import('./types').ProjectBrainDocKey,
    content: string
  ) => Promise<import('./types').ProjectBrainSnapshot | null>;
  updateProjectBrainGovernance: (
    projectId: string,
    patch: Record<string, unknown>
  ) => Promise<import('./types').ProjectBrainSnapshot | null>;
  setPrimarySessionBinding: (
    projectId: string,
    bindingId: string,
    memberId?: string
  ) => Promise<import('./types').ProjectBrainSnapshot | null>;
  removeSessionBinding: (
    projectId: string,
    bindingId: string
  ) => Promise<import('./types').ProjectBrainSnapshot | null>;
  detectProjectExternalDelta: (
    projectId: string
  ) => Promise<import('./types').ExternalProgressDelta | null>;
  syncProjectExternalDelta: (
    projectId: string,
    options?: { includeNewSessions?: boolean }
  ) => Promise<{
    snapshot: import('./types').ProjectBrainSnapshot;
    syncedMessages: number;
    addedBindings: number;
    gitCommitsCount: number;
    summary: string;
  } | null>;
  reviewProjectBrainTask: (
    projectId: string,
    reviewId: string,
    decision: 'accepted' | 'rejected',
    reviewedBy?: string,
    note?: string
  ) => Promise<import('./types').ProjectBrainSnapshot | null>;
  transferProjectResponsibility: (input: {
    groupId: string;
    fromMemberId: string;
    toMemberId: string;
    reason: string;
    taskPrompt?: string;
    autoDispatch?: boolean;
  }) => Promise<{ ok: boolean; message: string; state: FmcState }>;
  exportProjectBrainMarkdown: (
    projectId: string,
    targetDir?: string
  ) => Promise<{ ok: boolean; exportDir: string; fileCount: number; error?: string }>;

  workflowMarketList: () => Promise<{
    builtin: import('../electron/workflowYaml').WorkflowMarketItem[];
    library: import('../electron/workflowYaml').WorkflowMarketItem[];
    drafts: import('../electron/workflowYaml').WorkflowDraft[];
    runs: import('../electron/workflowYaml').WorkflowRun[];
  }>;
  workflowMarketInstall: (builtinId: string) => Promise<{
    ok: boolean;
    item?: import('../electron/workflowYaml').WorkflowMarketItem;
    issues: import('../electron/workflowYaml').WorkflowValidationIssue[];
    error?: string;
  }>;
  workflowMarketSave: (input: {
    id?: string;
    yaml: string;
    category?: string;
    tags?: string[];
    source?: 'library' | 'imported';
    sourceUrl?: string;
  }) => Promise<{
    ok: boolean;
    item?: import('../electron/workflowYaml').WorkflowMarketItem;
    issues: import('../electron/workflowYaml').WorkflowValidationIssue[];
    error?: string;
  }>;
  workflowMarketDelete: (id: string) => Promise<{ ok: boolean; error?: string }>;
  workflowMarketImportUrl: (
    rawUrl: string,
    saveToLibrary?: boolean
  ) => Promise<{
    ok: boolean;
    item?: import('../electron/workflowYaml').WorkflowMarketItem;
    yaml?: string;
    issues: import('../electron/workflowYaml').WorkflowValidationIssue[];
    error?: string;
  }>;
  workflowMarketCreateDraft: (input: {
    goal: string;
    yaml: string;
    templateId?: string;
    projectGroupId?: string;
    requestedPermission?: string;
  }) => Promise<{
    ok: boolean;
    draft?: import('../electron/workflowYaml').WorkflowDraft;
    issues: import('../electron/workflowYaml').WorkflowValidationIssue[];
    error?: string;
  }>;
  workflowMarketDeleteDraft: (draftId: string) => Promise<{ ok: boolean; error?: string }>;
  workflowMarketUpdateDraft: (
    draftId: string,
    patch: {
      goal?: string;
      projectGroupId?: string;
      stepBindings?: Record<string, import('../electron/workflowYaml').WorkflowStepBinding>;
    }
  ) => Promise<{
    ok: boolean;
    draft?: import('../electron/workflowYaml').WorkflowDraft;
    issues: import('../electron/workflowYaml').WorkflowValidationIssue[];
    error?: string;
  }>;
  workflowMarketApproveDraft: (
    draftId: string,
    projectGroupId?: string,
    expectedRevision?: number
  ) => Promise<{
    ok: boolean;
    run?: import('../electron/workflowYaml').WorkflowRun;
    projectGroupId?: string;
    state?: FmcState;
    error?: string;
  }>;
  workflowMarketDispatchRunStep: (
    runId: string,
    stepId: string,
    note?: string
  ) => Promise<{
    ok: boolean;
    run?: import('../electron/workflowYaml').WorkflowRun;
    state?: FmcState;
    error?: string;
  }>;
  workflowMarketListRuns: (
    projectGroupId?: string
  ) => Promise<import('../electron/workflowYaml').WorkflowRun[]>;
  workflowMarketAdvanceRunStep: (
    runId: string,
    stepId: string,
    outcome?: { outputSummary?: string; reviewNote?: string; branchLabel?: string }
  ) => Promise<{
    ok: boolean;
    run?: import('../electron/workflowYaml').WorkflowRun;
    error?: string;
  }>;
  workflowMarketCancelRun: (
    runId: string
  ) => Promise<{
    ok: boolean;
    run?: import('../electron/workflowYaml').WorkflowRun;
    cancelledTaskIds?: string[];
    error?: string;
  }>;
  workflowMarketPlanWithAi: (input: {
    goal: string;
    forceAi?: boolean;
    projectGroupId?: string;
    requestedPermission?: string;
  }) => Promise<{
    ok: boolean;
    draft?: import('../electron/workflowYaml').WorkflowDraft;
    issues: import('../electron/workflowYaml').WorkflowValidationIssue[];
    error?: string;
  }>;
  workflowMarketRequestMusePreReview: (
    runId: string,
    stepId: string
  ) => Promise<{
    ok: boolean;
    preReview?: string;
    run?: import('../electron/workflowYaml').WorkflowRun;
    error?: string;
  }>;

  // Multi-Host Peer Interconnection
  peersList: () => Promise<import('../electron/peerHostManager').PeerHostPublicView[]>;
  peersRefresh: () => Promise<import('../electron/peerHostManager').PeerHostPublicView[]>;
  peersGetLocalInvite: () => Promise<{
    inviteCode: string;
    payload: import('../electron/peerHostManager').PeerInvitePayload;
  }>;
  peersAdd: (input: {
    inviteCode?: string;
    name?: string;
    lanUrl?: string;
    publicUrl?: string;
    token?: string;
  }) => Promise<{
    ok: boolean;
    host?: import('../electron/peerHostManager').PeerHostPublicView;
    error?: string;
  }>;
  peersRemove: (hostId: string) => Promise<{ ok: boolean }>;
  peersDispatch: (input: {
    hostId: string;
    agentId: string;
    prompt: string;
    projectId?: string;
    groupId?: string;
    model?: string;
    permissionLevel?: 'ask_review' | 'default' | 'auto' | 'turbo';
  }) => Promise<import('../electron/peerHostManager').PeerRemoteDispatchResult>;

  onEvent: (channel: string, cb: (payload: unknown) => void) => () => void;
}

declare global {
  interface Window {
    fmc: FmcApi;
  }
}
