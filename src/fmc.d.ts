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
  updateMuseConfig: (patch: { webUrl?: string; autoBriefSynced?: boolean }) => Promise<FmcState>;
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
  historyPage: (id: string, before?: number) => Promise<{ items: FmcState['messages']; next: number | null }>;
  exportHistory: (id: string) => Promise<string>;
  openDataDir: () => Promise<boolean>;
  museActions: (request: import('../electron/actionCatalog').Request) => Promise<import('../electron/actionCatalog').Reply>;
  sendMuseChat: (text: string, images?: string[]) => Promise<{ ok: boolean; message: string }>;
  readMuseMessages: () => Promise<{
    messages: import('./types').MuseChatMessage[];
    hasPendingPermission: boolean;
  }>;
  getMuseActivity: () => Promise<import('./types').MuseActivityTrace | null>;
  startMuseVoice: () => Promise<{ ok: boolean; message: string }>;
  stopMuseVoice: (
    cancel?: boolean
  ) => Promise<{ ok: boolean; transcript?: string; autoSent?: boolean; message: string }>;
  clickMuseAction: (actionId: string) => Promise<{ ok: boolean; message: string }>;
  saveMediaFile: (
    url: string,
    suggestedName?: string
  ) => Promise<{ ok: boolean; savedPath?: string; message: string }>;
  syncTunnelToMuse: () => Promise<{ ok: boolean; message: string }>;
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
    url?: string
  ) => Promise<boolean>;
  hideEmbeddedViews: () => Promise<boolean>;
  navigateEmbeddedView: (target: 'muse', url: string) => Promise<boolean>;
  reloadEmbeddedView: (target: 'muse') => Promise<boolean>;
  goBackEmbeddedView: (target: 'muse') => Promise<boolean>;

  listSpaces: () => Promise<import('./types').PublishedSpaceItem[]>;
  captureMuseSpace: (opts?: { domId?: string; title?: string; pinToSidebar?: boolean }) => Promise<{
    ok: boolean;
    space?: import('./types').PublishedSpaceItem;
    publicUrl?: string;
    message: string;
  }>;
  setSpacePinned: (spaceId: string, pinned: boolean) => Promise<import('./types').PublishedSpaceItem[]>;
  importHtmlSpace: () => Promise<{
    ok: boolean;
    space?: import('./types').PublishedSpaceItem;
    publicUrl?: string;
    message: string;
  }>;
  deleteSpace: (spaceId: string) => Promise<import('./types').PublishedSpaceItem[]>;
  openMuseSpaceCard: (domId: string) => Promise<{ ok: boolean; message: string }>;

  listMdDocs: () => Promise<import('./types').PublishedMdDocItem[]>;
  readMdDoc: (docId: string) => Promise<{ ok: boolean; doc?: import('./types').PublishedMdDocItem; content?: string }>;
  captureMuseMd: (opts?: { domId?: string; title?: string; pinToSidebar?: boolean }) => Promise<{
    ok: boolean;
    doc?: import('./types').PublishedMdDocItem;
    content?: string;
    message: string;
  }>;
  setMdDocPinned: (docId: string, pinned: boolean) => Promise<import('./types').PublishedMdDocItem[]>;
  importMdDoc: () => Promise<{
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
  }) => Promise<{
    ok: boolean;
    podcast?: import('./types').PublishedPodcastItem;
    message: string;
  }>;
  setPodcastPinned: (podcastId: string, pinned: boolean) => Promise<import('./types').PublishedPodcastItem[]>;
  importAudioPodcast: () => Promise<{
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
  orgConfirmRoster: (input: {
    proposalId: string;
    sourceGroupId?: string;
    messageId?: string;
    groupAction?: 'create_new' | 'use_existing';
    targetGroupName: string;
    targetGroupId?: string;
    repoPath?: string;
    members: import('./types').OrgProposedMember[];
  }) => Promise<{
    group: import('./types').OrgChatGroup;
    members: import('./types').OrgMember[];
    state: FmcState;
  }>;
  orgCancelPendingProposal: () => Promise<FmcState>;
  orgSendGroupMessage: (params: {
    groupId: string;
    content: string;
    replyToMessageId?: string;
    sharedFileIds?: string[];
  }) => Promise<{ message: import('./types').OrgChatMessage; state: FmcState }>;
  orgCreateProjectGroup: (input: {
    name: string;
    description?: string;
    repoPath?: string;
    memberIds?: string[];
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
  openPopoutWindow: (req: {
    kind: 'group' | 'member' | 'muse';
    groupId?: string;
    memberId?: string;
    projectId?: string;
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

  onEvent: (channel: string, cb: (payload: unknown) => void) => () => void;
}

declare global {
  interface Window {
    fmc: FmcApi;
  }
}
