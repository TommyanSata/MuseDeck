import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('fmc', {
  // State & onboarding
  getState: () => ipcRenderer.invoke('state:get'),
  completeOnboarding: () => ipcRenderer.invoke('onboarding:complete'),
  resetOnboarding: () => ipcRenderer.invoke('onboarding:reset'),
  updateMuseConfig: (patch: {
    webUrl?: string;
    autoBriefSynced?: boolean;
    showSystemMessagesInChat?: boolean;
    transportMode?: 'auto' | 'protocol' | 'webview';
  }) => ipcRenderer.invoke('muse:updateConfig', patch),
  updateControlApi: (patch: {
    tunnelUrl?: string;
    preferredTunnelMode?: string;
    allowLanAccess?: boolean;
    regenerateToken?: boolean;
    autoStartTunnel?: boolean;
    autoSyncToMuse?: boolean;
    sshTunnel?: Record<string, unknown>;
  }) => ipcRenderer.invoke('controlApi:update', patch),
  setPermissionLevel: (level: 'ask_review' | 'default' | 'auto' | 'turbo') =>
    ipcRenderer.invoke('permission:set', level),
  updateSettings: (patch: Record<string, unknown>) =>
    ipcRenderer.invoke('settings:update', patch),
  updateUserProfile: (patch: Record<string, unknown>) =>
    ipcRenderer.invoke('profile:update', patch),
  recommendCliRoles: (mode: 'muse' | 'preset', profilePatch?: Record<string, unknown>) =>
    ipcRenderer.invoke('cli:recommendRoles', mode, profilePatch),
  recommendSingleCliRoles: (
    cliId: string,
    cliName: string,
    modelId: string,
    mode: 'muse' | 'preset'
  ) => ipcRenderer.invoke('cli:recommendSingleModelRoles', cliId, cliName, modelId, mode),
  mutateCliPreset: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('cli:mutatePreset', payload),
  updateWorkflowConfig: (patch: Record<string, unknown>) =>
    ipcRenderer.invoke('workflow:updateConfig', patch),
  getWorkflowStatus: () => ipcRenderer.invoke('workflow:status'),
  approveProject: (forceDefaultProject?: boolean) =>
    ipcRenderer.invoke('workflow:approveProject', forceDefaultProject),
  approvePlan: (choice?: 'A' | 'B' | 'C') => ipcRenderer.invoke('workflow:approvePlan', choice),
  approveWorkflow: () => ipcRenderer.invoke('workflow:approve'),
  resumeWorkflowBudget: (extraTokens?: number) =>
    ipcRenderer.invoke('workflow:addBudget', extraTokens),
  retryWorkflowQuota: () => ipcRenderer.invoke('workflow:retryQuota'),
  sendWorkflowFeedback: (text: string) => ipcRenderer.invoke('workflow:feedback', text),
  resetWorkflow: () => ipcRenderer.invoke('workflow:reset'),
  performCloseAction: (action: 'tray' | 'quit', remember: boolean) =>
    ipcRenderer.invoke('window:closeAction', action, remember),
  syncWindowTheme: (mode: 'system' | 'light' | 'dark', isDark: boolean) =>
    ipcRenderer.invoke('window:syncTheme', mode, isDark),
  historyPage: (id: string, before?: number) => ipcRenderer.invoke('history:page', id, before),
  exportHistory: (id: string) => ipcRenderer.invoke('history:export', id),
  openDataDir: () => ipcRenderer.invoke('shell:openDataDir'),
  museActions: (request: import('./actionCatalog').Request) => ipcRenderer.invoke('muse:actions', request),
  sendMuseChat: (
    text: string,
    images?: string[],
    opts?: { threadId?: string; category?: string; logTitle?: string; files?: string[] }
  ) => ipcRenderer.invoke('muse:sendChat', text, images, opts),
  readMuseMessages: (threadId?: string, opts?: { forceSwitch?: boolean }) =>
    ipcRenderer.invoke('muse:readMessages', threadId, opts),
  getMuseActivity: () => ipcRenderer.invoke('muse:getActivity'),
  getMuseThreads: () => ipcRenderer.invoke('muse:getThreads'),
  getMuseThreadRuntime: () => ipcRenderer.invoke('muse:getThreadRuntime'),
  focusMuseThread: (threadId: string) => ipcRenderer.invoke('muse:focusThread', threadId),
  clearMuseThreadUnread: (threadId: string) => ipcRenderer.invoke('muse:clearThreadUnread', threadId),
  createMuseThread: (opts: { groupId?: string; kind?: 'project' | 'system'; includeKickoff?: boolean }) =>
    ipcRenderer.invoke('muse:createThread', opts),
  bindMuseThread: (opts: { groupId?: string; kind?: 'project' | 'system'; url: string }) =>
    ipcRenderer.invoke('muse:bindThread', opts),
  bindCurrentMuseWebThread: (opts: { groupId?: string; kind?: 'project' | 'system' }) =>
    ipcRenderer.invoke('muse:bindCurrentWebThread', opts),
  unbindMuseThread: (opts: { groupId?: string; kind?: 'project' | 'system' }) =>
    ipcRenderer.invoke('muse:unbindThread', opts),
  returnToExpectedMuseThread: (threadId?: string) => ipcRenderer.invoke('muse:returnToThread', threadId),
  flushQueuedMuseSwitches: () => ipcRenderer.invoke('muse:flushQueuedSwitches'),
  forwardMuseMessageToProject: (opts: {
    targetGroupId: string;
    text: string;
    role?: 'user' | 'muse';
    images?: Array<{ src: string; alt?: string }>;
    autoCreateIfUnbound?: boolean;
  }) => ipcRenderer.invoke('muse:forwardMessage', opts),
  listMuseSystemLogs: (filter?: { category?: string; threadId?: string; limit?: number }) =>
    ipcRenderer.invoke('muse:listSystemLogs', filter),
  markMuseSystemLogsRead: () => ipcRenderer.invoke('muse:markSystemLogsRead'),
  clearMuseSystemLogs: () => ipcRenderer.invoke('muse:clearSystemLogs'),
  getMuseApprovals: () => ipcRenderer.invoke('muse:getApprovals'),
  decideMuseApproval: (opts: {
    approvalId: string;
    decision: string;
    expectedRevision?: number;
    allowAlwaysScope?: string;
  }) => ipcRenderer.invoke('muse:decideApproval', opts),
  onMuseStreamDelta: (cb: (ev: { threadId: string; text: string; statusText?: string; done?: boolean }) => void) => {
    const handler = (_e: unknown, ev: { threadId: string; text: string; statusText?: string; done?: boolean }) => cb(ev);
    ipcRenderer.on('muse:streamDelta', handler);
    return () => ipcRenderer.removeListener('muse:streamDelta', handler);
  },
  // Tiered 3-layer memory & Decision Cards
  listTieredMemory: (filter?: { layer?: 'project' | 'role' | 'global'; status?: 'active' | 'proposed' | 'dismissed'; projectId?: string; memberId?: string }) =>
    ipcRenderer.invoke('memory:list', filter),
  upsertTieredMemory: (input: { layer: 'project' | 'role' | 'global'; title: string; content: string; source?: 'user' | 'muse' | 'cli'; projectId?: string; memberId?: string }) =>
    ipcRenderer.invoke('memory:upsert', input),
  approveMemoryProposal: (id: string) => ipcRenderer.invoke('memory:approveProposal', id),
  dismissMemoryProposal: (id: string) => ipcRenderer.invoke('memory:dismissProposal', id),
  undoMemoryWrite: (id: string) => ipcRenderer.invoke('memory:undoWrite', id),
  listDecisionCards: (filter?: { status?: 'pending' | 'decided' | 'dismissed'; threadId?: string; groupId?: string }) =>
    ipcRenderer.invoke('decisions:list', filter),
  createDecisionCard: (input: Record<string, unknown>) => ipcRenderer.invoke('decisions:create', input),
  decideDecisionCard: (cardId: string, optionId: string) => ipcRenderer.invoke('decisions:decide', cardId, optionId),
  dismissDecisionCard: (cardId: string) => ipcRenderer.invoke('decisions:dismiss', cardId),
  onDecisionCardsChanged: (cb: (cards: unknown[]) => void) => {
    const handler = (_e: unknown, cards: unknown[]) => cb(cards);
    ipcRenderer.on('decisions:changed', handler);
    return () => ipcRenderer.removeListener('decisions:changed', handler);
  },
  onTieredMemoryChanged: (cb: (entries: unknown[]) => void) => {
    const handler = (_e: unknown, entries: unknown[]) => cb(entries);
    ipcRenderer.on('memory:changed', handler);
    return () => ipcRenderer.removeListener('memory:changed', handler);
  },
  startMuseVoice: (threadId?: string) => ipcRenderer.invoke('muse:voiceStart', threadId),
  stopMuseVoice: (cancel?: boolean) => ipcRenderer.invoke('muse:voiceStop', cancel),
  clickMuseAction: (actionId: string, threadId?: string) => ipcRenderer.invoke('muse:clickAction', actionId, threadId),
  saveMediaFile: (url: string, suggestedName?: string) =>
    ipcRenderer.invoke('muse:saveMediaFile', url, suggestedName),
  syncTunnelToMuse: (threadId?: string) => ipcRenderer.invoke('muse:syncTunnel', threadId),
  testMuseSitePermission: () => ipcRenderer.invoke('muse:testSitePermission'),
  autoClickMuseAlwaysAllow: () => ipcRenderer.invoke('muse:autoClickAlwaysAllow'),
  fetchMuseAvatar: () => ipcRenderer.invoke('muse:fetchAvatar'),
  applyMuseDesktopIcon: (payload?: { pngDataUrl?: string; avatarUrl?: string }) =>
    ipcRenderer.invoke('app:applyMuseDesktopIcon', payload),
  resetDesktopIcon: () => ipcRenderer.invoke('app:resetDesktopIcon'),

  // CLI scanner & configuration
  scanClis: () => ipcRenderer.invoke('cli:scan'),
  checkCliUpdates: () => ipcRenderer.invoke('cli:checkUpdates'),
  installCli: (cliId: string) => ipcRenderer.invoke('cli:install', cliId),
  updateCli: (cliId: string) => ipcRenderer.invoke('cli:update', cliId),
  uninstallCli: (cliId: string) => ipcRenderer.invoke('cli:uninstall', cliId),
  testCliEndpoint: (cliId: string, draft: Record<string, unknown>) =>
    ipcRenderer.invoke('cli:testEndpoint', cliId, draft),
  getCliQuota: (cliId: string, force?: boolean) => ipcRenderer.invoke('cli:getQuota', cliId, force),
  getAllQuotas: (force?: boolean, cliIds?: string[]) => ipcRenderer.invoke('cli:getAllQuotas', force, cliIds),
  scanCliModels: (cliId: string, draft?: Record<string, unknown>) =>
    ipcRenderer.invoke('cli:scanModels', cliId, draft),
  saveCliConfig: (cliId: string, config: Record<string, unknown>) =>
    ipcRenderer.invoke('cli:saveConfig', cliId, config),

  // Projects & tasks
  createProject: (input: { name: string; description?: string; repoPath?: string; createdBy?: 'user' | 'muse' }) =>
    ipcRenderer.invoke('project:create', input),
  updateProject: (
    id: string,
    patch: { name?: string; description?: string; repoPath?: string; allowedClis?: string[] | null }
  ) => ipcRenderer.invoke('project:update', id, patch),
  deleteProject: (id: string) => ipcRenderer.invoke('project:delete', id),
  scanLocalSessions: (repoPath?: string) => ipcRenderer.invoke('sessions:scanLocal', repoPath),
  importLocalSessions: (
    items: Array<{ cliId: string; externalSessionId: string; filePath: string; cwd: string; title: string }>,
    targetProjectId?: string
  ) => ipcRenderer.invoke('sessions:importLocal', items, targetProjectId),
  createSessionThread: (projectId: string, cliId: string, title?: string) =>
    ipcRenderer.invoke('sessions:create', projectId, cliId, title),
  getBenchmarks: () => ipcRenderer.invoke('benchmarks:get'),
  refreshBenchmarks: () => ipcRenderer.invoke('benchmarks:refresh'),
  openPath: (targetPath: string) => ipcRenderer.invoke('shell:openPath', targetPath),
  pickDirectory: () => ipcRenderer.invoke('dialog:pickDirectory'),
  pickFile: (options?: { title?: string }) => ipcRenderer.invoke('dialog:pickFile', options),
  pickFiles: (options?: { title?: string }) => ipcRenderer.invoke('dialog:pickFiles', options),
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  dispatchTask: (req: Record<string, unknown>) => ipcRenderer.invoke('task:dispatch', req),
  cancelTask: (taskId: string) => ipcRenderer.invoke('task:cancel', taskId),
  getMuseBrief: () => ipcRenderer.invoke('muse:getBrief'),

  clearProactiveUnread: () => ipcRenderer.invoke('muse:clearProactiveUnread'),
  mutateOpenQuestion: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('questions:mutate', payload),
  readResearchNote: (id: string) => ipcRenderer.invoke('research:read', id),
  deleteResearchNote: (id: string) => ipcRenderer.invoke('research:delete', id),
  getMuseExtensionStatus: () => ipcRenderer.invoke('browser:getExtensionStatus'),
  launchMuseExtensionHost: (openStore?: boolean) =>
    ipcRenderer.invoke('browser:launchExtensionHost', openStore),
  openLocalControlledBrowser: (url?: string) =>
    ipcRenderer.invoke('browser:openLocalControlled', url),
  getWhatsNew: () => ipcRenderer.invoke('app:getWhatsNew'),
  ackWhatsNew: () => ipcRenderer.invoke('app:ackWhatsNew'),
  checkAppUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  downloadAppUpdate: (payload: { downloadUrl: string; version: string; highlights?: string[] }) =>
    ipcRenderer.invoke('app:downloadUpdate', payload),

  // Built-in Embedded Tailscale, Serveo 443, Cloudflare & SSH Reverse Tunnel
  getTunnelStatus: () => ipcRenderer.invoke('tunnel:status'),
  startTailscaleTunnel: () => ipcRenderer.invoke('tunnel:startTailscale'),
  startServeoTunnel: () => ipcRenderer.invoke('tunnel:startServeo'),
  startTunnel: () => ipcRenderer.invoke('tunnel:start'),
  startSshTunnel: (cfg?: Record<string, unknown>) => ipcRenderer.invoke('tunnel:startSsh', cfg),
  verifyPublicTunnel: (targetUrl?: string) => ipcRenderer.invoke('tunnel:verifyPublicUrl', targetUrl),
  stopTunnel: () => ipcRenderer.invoke('tunnel:stop'),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),

  // Embedded Chromium WebContentsView controls (persist:fmc-muse)
  showEmbeddedView: (
    target: 'muse',
    bounds: { x: number; y: number; width: number; height: number },
    url?: string,
    threadId?: string
  ) => ipcRenderer.invoke('browser:show', target, bounds, url, threadId),
  hideEmbeddedViews: () => ipcRenderer.invoke('browser:hideAll'),
  navigateEmbeddedView: (target: 'muse', url: string) =>
    ipcRenderer.invoke('browser:navigate', target, url),
  reloadEmbeddedView: (target: 'muse') =>
    ipcRenderer.invoke('browser:reload', target),
  goBackEmbeddedView: (target: 'muse') =>
    ipcRenderer.invoke('browser:goBack', target),

  // Interactive HTML Spaces (hosted via public tunnel + static PDF archive)
  listSpaces: () => ipcRenderer.invoke('spaces:list'),
  captureMuseSpace: (opts?: { domId?: string; title?: string; pinToSidebar?: boolean; projectId?: string; threadId?: string }) =>
    ipcRenderer.invoke('spaces:captureFromMuse', opts),
  setSpacePinned: (spaceId: string, pinned: boolean) =>
    ipcRenderer.invoke('spaces:setPinned', spaceId, pinned),
  importHtmlSpace: (projectId?: string) => ipcRenderer.invoke('spaces:importHtml', projectId),
  deleteSpace: (spaceId: string) => ipcRenderer.invoke('spaces:delete', spaceId),
  openMuseSpaceCard: (domId: string) => ipcRenderer.invoke('spaces:openCardInMuse', domId),

  // Generated Markdown Documents (.md)
  listMdDocs: () => ipcRenderer.invoke('mddocs:list'),
  readMdDoc: (docId: string) => ipcRenderer.invoke('mddocs:read', docId),
  captureMuseMd: (opts?: { domId?: string; title?: string; pinToSidebar?: boolean; projectId?: string; threadId?: string }) =>
    ipcRenderer.invoke('mddocs:captureFromMuse', opts),
  setMdDocPinned: (docId: string, pinned: boolean) =>
    ipcRenderer.invoke('mddocs:setPinned', docId, pinned),
  importMdDoc: (projectId?: string) => ipcRenderer.invoke('mddocs:import', projectId),
  deleteMdDoc: (docId: string) => ipcRenderer.invoke('mddocs:delete', docId),
  openMuseMdCard: (domId: string) => ipcRenderer.invoke('mddocs:openCardInMuse', domId),

  // Generated Podcasts / Audio Briefings (.mp3 / .m4a / .wav)
  listPodcasts: () => ipcRenderer.invoke('podcasts:list'),
  captureMusePodcast: (opts?: {
    domId?: string;
    title?: string;
    coverUrl?: string;
    durationText?: string;
    pinToSidebar?: boolean;
    projectId?: string;
    threadId?: string;
  }) => ipcRenderer.invoke('podcasts:captureFromMuse', opts),
  setPodcastPinned: (podcastId: string, pinned: boolean) =>
    ipcRenderer.invoke('podcasts:setPinned', podcastId, pinned),
  importAudioPodcast: (projectId?: string) => ipcRenderer.invoke('podcasts:importAudio', projectId),
  deletePodcast: (podcastId: string) => ipcRenderer.invoke('podcasts:delete', podcastId),
  openMusePodcastCard: (domId: string) => ipcRenderer.invoke('podcasts:openCardInMuse', domId),
  savePodcastToDisk: (podcastId: string) => ipcRenderer.invoke('podcasts:saveToDisk', podcastId),

  // Mobile Direct Workbench (/m PWA pairing & device management)
  getMobilePairingInfo: (options?: { regenerate?: boolean }) =>
    ipcRenderer.invoke('mobile:getPairingInfo', options),
  updateMobileConfig: (patch: { preferredMode?: string; enabled?: boolean; customPasscode?: string }) =>
    ipcRenderer.invoke('mobile:updateConfig', patch),
  revokeMobileDevice: (deviceId: string) => ipcRenderer.invoke('mobile:revokeDevice', deviceId),
  sendArtifactToCli: (payload: {
    kind: 'space' | 'md';
    id: string;
    projectId?: string;
    agentId: string;
    instruction?: string;
  }) => ipcRenderer.invoke('artifacts:sendToCli', payload),
  setArtifactProject: (payload: {
    kind: 'space' | 'md' | 'podcast' | 'research' | 'question';
    id: string;
    projectId?: string | null;
  }) => ipcRenderer.invoke('artifacts:setProject', payload),
  orgSetGroupLastActiveView: (groupId: string, view: 'muse' | 'group') =>
    ipcRenderer.invoke('org:setGroupLastActiveView', groupId, view),

  orgTestModel: (input:unknown) => ipcRenderer.invoke('org:testModel',input),
  orgCloudTeam:(id:string,rows:unknown)=>ipcRenderer.invoke('org:cloudTeam',id,rows),
  orgDailyFeedback:(id:string,text:string)=>ipcRenderer.invoke('org:dailyFeedback',id,text),
  orgSupervision:(id:string,minutes:number,share?:boolean)=>ipcRenderer.invoke('org:supervision',id,minutes,share),
  orgSetGroupPolicy:(groupId:string,policyOverride:unknown)=>ipcRenderer.invoke('org:groupPolicy',groupId,policyOverride),
  orgListTickets:(filter?:{groupId?:string;openOnly?:boolean;offset?:number;limit?:number})=>ipcRenderer.invoke('org:listTickets',filter),
  orgCreateTicket:(input:Record<string,unknown>)=>ipcRenderer.invoke('org:createTicket',input),
  orgTicketAction:(ticketId:string,action:string,opts?:{memberId?:string;note?:string})=>ipcRenderer.invoke('org:ticketAction',ticketId,action,opts),
  orgListEngineHealth:()=>ipcRenderer.invoke('org:listEngineHealth'),
  orgResetEngineHealth:(cliId:string)=>ipcRenderer.invoke('org:resetEngineHealth',cliId),
  orgListSchedules:(groupId?:string)=>ipcRenderer.invoke('org:listSchedules',groupId),
  orgCreateSchedule:(input:Record<string,unknown>)=>ipcRenderer.invoke('org:createSchedule',input),
  orgToggleSchedule:(jobId:string,enabled:boolean)=>ipcRenderer.invoke('org:toggleSchedule',jobId,enabled),
  orgDeleteSchedule:(jobId:string)=>ipcRenderer.invoke('org:deleteSchedule',jobId),
  orgRunScheduleNow:(jobId:string)=>ipcRenderer.invoke('org:runScheduleNow',jobId),
  orgListTopics:(groupId:string,includeArchived?:boolean)=>ipcRenderer.invoke('org:listTopics',groupId,includeArchived),
  orgCreateTopic:(groupId:string,title:string)=>ipcRenderer.invoke('org:createTopic',groupId,title),
  orgArchiveTopic:(topicId:string,archived?:boolean)=>ipcRenderer.invoke('org:archiveTopic',topicId,archived),
  orgGetDiscussionSettings:(groupId:string)=>ipcRenderer.invoke('org:getDiscussionSettings',groupId),
  orgSaveDiscussionSettings:(groupId:string,patch:Record<string,unknown>)=>ipcRenderer.invoke('org:saveDiscussionSettings',groupId,patch),
  orgGetActiveDiscussion:(groupId:string)=>ipcRenderer.invoke('org:getActiveDiscussion',groupId),
  orgListDiscussions:(groupId:string,limit?:number)=>ipcRenderer.invoke('org:listDiscussions',groupId,limit),
  orgStartDiscussion:(input:Record<string,unknown>)=>ipcRenderer.invoke('org:startDiscussion',input),
  orgControlDiscussion:(discussionId:string,action:string)=>ipcRenderer.invoke('org:controlDiscussion',discussionId,action),
  cliSteerTask:(taskId:string,text:string)=>ipcRenderer.invoke('cli:steerTask',taskId,text),
  cliGetTaskEvents:(taskId:string)=>ipcRenderer.invoke('cli:getTaskEvents',taskId),
  cliListInteractions:(filter?:{groupId?:string;taskId?:string;memberId?:string})=>ipcRenderer.invoke('cli:listInteractions',filter),
  cliRespondInteraction:(interactionId:string,resolution:Record<string,unknown>)=>ipcRenderer.invoke('cli:respondInteraction',interactionId,resolution),
  orgSteerMember:(params:Record<string,unknown>)=>ipcRenderer.invoke('org:steerMember',params),
  orgListGroupLive:(groupId?:string)=>ipcRenderer.invoke('org:listGroupLive',groupId),
  orgListTeamworkWorkflows:(groupId?:string)=>ipcRenderer.invoke('org:listTeamworkWorkflows',groupId),
  orgSaveTeamworkWorkflow:(input:Record<string,unknown>)=>ipcRenderer.invoke('org:saveTeamworkWorkflow',input),
  orgDeleteTeamworkWorkflow:(workflowId:string)=>ipcRenderer.invoke('org:deleteTeamworkWorkflow',workflowId),
  orgDraftTeamworkWorkflow:(params:Record<string,unknown>)=>ipcRenderer.invoke('org:draftTeamworkWorkflow',params),
  orgListTeamworkRuns:(workflowId:string,limit?:number)=>ipcRenderer.invoke('org:listTeamworkRuns',workflowId,limit),
  orgListGroupTeamworkRuns:(groupId:string,limit?:number)=>ipcRenderer.invoke('org:listGroupTeamworkRuns',groupId,limit),
  orgStartTeamworkRun:(params:Record<string,unknown>)=>ipcRenderer.invoke('org:startTeamworkRun',params),
  orgStopTeamworkRun:(runId:string)=>ipcRenderer.invoke('org:stopTeamworkRun',runId),
  orgResumeTeamworkRun:(runId:string)=>ipcRenderer.invoke('org:resumeTeamworkRun',runId),
  orgListTeamworkMetrics:(groupId:string,workflowId?:string)=>ipcRenderer.invoke('org:listTeamworkMetrics',groupId,workflowId),
  orgSetTeamworkKv:(input:Record<string,unknown>)=>ipcRenderer.invoke('org:setTeamworkKv',input),
  orgDeleteTeamworkKv:(groupId:string,key:string,workflowId?:string)=>ipcRenderer.invoke('org:deleteTeamworkKv',groupId,key,workflowId),
  orgPublishTeamworkMetricsSpace:(groupId:string,workflowId:string)=>ipcRenderer.invoke('org:publishTeamworkMetricsSpace',groupId,workflowId),
  orgAuditMembersAvailability:()=>ipcRenderer.invoke('org:auditMembersAvailability'),
  orgApplyMemberModelReplacements:(updates:Array<{memberId:string;cliId?:string;model:string}>)=>ipcRenderer.invoke('org:applyMemberModelReplacements',updates),
  orgDailyReport: (groupId:string,input:unknown) => ipcRenderer.invoke('org:dailyReport',groupId,input),
  orgProposeTeam: (params: Record<string, unknown>) => ipcRenderer.invoke('org:proposeTeam', params),
  orgConfirmRoster: (input: Record<string, unknown>) => ipcRenderer.invoke('org:confirmRoster', input),
  orgCancelPendingProposal: () => ipcRenderer.invoke('org:cancelPendingProposal'),
  orgSendGroupMessage: (params: Record<string, unknown>) => ipcRenderer.invoke('org:sendGroupMessage', params),
  orgCreateProjectGroup: (input: Record<string, unknown>) => ipcRenderer.invoke('org:createProjectGroup', input),
  orgDeleteGroup: (groupId: string) => ipcRenderer.invoke('org:deleteGroup', groupId),
  archiveEmployee:(id:string,restore=false)=>ipcRenderer.invoke('org:archiveEmployee',id,restore),
  brainVersions: (id:string,key:string,rev?:number)=>ipcRenderer.invoke('brain:versions',id,key,rev),
  orgCreateDepartment: (input: Record<string, unknown>) => ipcRenderer.invoke('org:createDepartment', input),
  orgDeleteDepartment: (deptId: string) => ipcRenderer.invoke('org:deleteDepartment', deptId),
  orgUpdateMember: (memberId: string, patch: Record<string, unknown>) =>
    ipcRenderer.invoke('org:updateMember', memberId, patch),
  orgAddMemberToGroup: (groupId: string, params: Record<string, unknown>) =>
    ipcRenderer.invoke('org:addMemberToGroup', groupId, params),
  orgRemoveMemberFromGroup: (groupId: string, memberId: string) =>
    ipcRenderer.invoke('org:removeMemberFromGroup', groupId, memberId),
  orgSendMemberProcessMessage: (params: Record<string, unknown>) =>
    ipcRenderer.invoke('org:sendMemberProcessMessage', params),
  orgOpenMemberDm: (memberId: string) => ipcRenderer.invoke('org:openMemberDm', memberId),
  orgSetDecisionMode: (mode: 'smart' | 'habit' | 'custom') => ipcRenderer.invoke('org:setDecisionMode', mode),
  orgShareFileToGroup: (params: Record<string, unknown>) => ipcRenderer.invoke('org:shareFileToGroup', params),
  orgReadSharedFile: (fileId: string) => ipcRenderer.invoke('org:readSharedFile', fileId),
  orgGetMemberTasks: (memberId: string) => ipcRenderer.invoke('org:getMemberTasks', memberId),
  orgRunQuotaResumeNow: (resumeId: string) => ipcRenderer.invoke('org:runQuotaResumeNow', resumeId),
  orgCancelQuotaResume: (resumeId: string) => ipcRenderer.invoke('org:cancelQuotaResume', resumeId),
  openPopoutWindow: (req: {
    kind: 'group' | 'member' | 'muse';
    groupId?: string;
    memberId?: string;
    projectId?: string;
    threadId?: string;
    initialView?: 'muse' | 'group';
    title?: string;
  }) => ipcRenderer.invoke('window:openPopout', req),

  // T3 Code inspired: System Health & KeepAwake, AI Triage, Git Checkpoints & Diff, Custom ACP, Guest Links
  getSystemHealth: () => ipcRenderer.invoke('system:getHealth'),
  runAiTriage: (opts?: { agentId?: string; symptom?: string }) =>
    ipcRenderer.invoke('system:runTriage', opts),
  listCheckpoints: (filter?: { projectId?: string; agentId?: string }) =>
    ipcRenderer.invoke('checkpoint:list', filter),
  getCheckpointDiff: (params: { cwd?: string; mode: 'turn' | 'uncommitted' | 'branch'; taskId?: string }) =>
    ipcRenderer.invoke('checkpoint:diff', params),
  revertCheckpoint: (taskId: string) => ipcRenderer.invoke('checkpoint:revert', taskId),
  saveAcpAgent: (input: {
    id?: string;
    name: string;
    command: string;
    args: string[];
    env?: Record<string, string>;
    badgeColor?: string;
  }) => ipcRenderer.invoke('acp:saveAgent', input),
  deleteAcpAgent: (id: string) => ipcRenderer.invoke('acp:deleteAgent', id),
  createGuestLink: (groupId: string) => ipcRenderer.invoke('guest:createLink', groupId),
  getGuestLink: (groupId: string) => ipcRenderer.invoke('guest:getLink', groupId),
  revokeGuestLink: (groupId: string) => ipcRenderer.invoke('guest:revokeLink', groupId),

  // External Project Onboarding & Full Project Brain (v1.4.0)
  scanExternalProjectCandidates: () => ipcRenderer.invoke('project:scanExternalCandidates'),
  inspectLocalProjectDirectory: (repoPath: string) => ipcRenderer.invoke('project:inspectDirectory', repoPath),
  previewLocalSession: (params: { cliId: string; filePath: string; redact?: boolean }) =>
    ipcRenderer.invoke('project:previewSession', params),
  onboardExternalProject: (input: Record<string, unknown>) =>
    ipcRenderer.invoke('project:onboardExternal', input),
  getProjectBrain: (projectId: string) => ipcRenderer.invoke('brain:get', projectId),
  updateProjectBrainDoc: (projectId: string, key: string, content: string) =>
    ipcRenderer.invoke('brain:updateDoc', projectId, key, content),
  updateProjectBrainGovernance: (projectId: string, patch: Record<string, unknown>) =>
    ipcRenderer.invoke('brain:updateGovernance', projectId, patch),
  setPrimarySessionBinding: (projectId: string, bindingId: string, memberId?: string) =>
    ipcRenderer.invoke('brain:setPrimaryBinding', projectId, bindingId, memberId),
  removeSessionBinding: (projectId: string, bindingId: string) =>
    ipcRenderer.invoke('brain:removeBinding', projectId, bindingId),
  detectProjectExternalDelta: (projectId: string) => ipcRenderer.invoke('brain:detectExternalDelta', projectId),
  syncProjectExternalDelta: (projectId: string, options?: { includeNewSessions?: boolean }) =>
    ipcRenderer.invoke('brain:syncExternalDelta', projectId, options),
  reviewProjectBrainTask: (
    projectId: string,
    reviewId: string,
    decision: 'accepted' | 'rejected',
    reviewedBy?: string,
    note?: string
  ) => ipcRenderer.invoke('brain:reviewTask', projectId, reviewId, decision, reviewedBy, note),
  transferProjectResponsibility: (input: Record<string, unknown>) =>
    ipcRenderer.invoke('brain:transferResponsibility', input),
  exportProjectBrainMarkdown: (projectId: string, targetDir?: string) =>
    ipcRenderer.invoke('brain:exportMarkdown', projectId, targetDir),

  // Workflow Template Marketplace & User Library (Kettu format:2 YAML)
  workflowMarketList: () => ipcRenderer.invoke('workflowMarket:list'),
  workflowMarketInstall: (builtinId: string) => ipcRenderer.invoke('workflowMarket:install', builtinId),
  workflowMarketSave: (input: {
    id?: string;
    yaml: string;
    category?: string;
    tags?: string[];
    source?: 'library' | 'imported';
    sourceUrl?: string;
  }) => ipcRenderer.invoke('workflowMarket:save', input),
  workflowMarketDelete: (id: string) => ipcRenderer.invoke('workflowMarket:delete', id),
  workflowMarketImportUrl: (rawUrl: string, saveToLibrary?: boolean) =>
    ipcRenderer.invoke('workflowMarket:importUrl', rawUrl, saveToLibrary),
  workflowMarketCreateDraft: (input: {
    goal: string;
    yaml: string;
    templateId?: string;
    projectGroupId?: string;
    requestedPermission?: string;
  }) => ipcRenderer.invoke('workflowMarket:createDraft', input),
  workflowMarketDeleteDraft: (draftId: string) =>
    ipcRenderer.invoke('workflowMarket:deleteDraft', draftId),
  workflowMarketUpdateDraft: (draftId: string, patch: Record<string, unknown>) =>
    ipcRenderer.invoke('workflowMarket:updateDraft', draftId, patch),
  workflowMarketApproveDraft: (draftId: string, projectGroupId?: string, expectedRevision?: number) =>
    ipcRenderer.invoke('workflowMarket:approveDraft', draftId, projectGroupId, expectedRevision),
  workflowMarketDispatchRunStep: (runId: string, stepId: string, note?: string) =>
    ipcRenderer.invoke('workflowMarket:dispatchRunStep', runId, stepId, note),
  workflowMarketListRuns: (projectGroupId?: string) =>
    ipcRenderer.invoke('workflowMarket:listRuns', projectGroupId),
  workflowMarketAdvanceRunStep: (
    runId: string,
    stepId: string,
    outcome?: { outputSummary?: string; reviewNote?: string; branchLabel?: string }
  ) => ipcRenderer.invoke('workflowMarket:advanceRunStep', runId, stepId, outcome),
  workflowMarketCancelRun: (runId: string) =>
    ipcRenderer.invoke('workflowMarket:cancelRun', runId),
  workflowMarketPlanWithAi: (input: {
    goal: string;
    forceAi?: boolean;
    projectGroupId?: string;
    requestedPermission?: string;
  }) => ipcRenderer.invoke('workflowMarket:planWithAi', input),
  workflowMarketRequestMusePreReview: (runId: string, stepId: string) =>
    ipcRenderer.invoke('workflowMarket:requestMusePreReview', runId, stepId),

  // Multi-Host Peer Interconnection (全部电脑 / 本机 / 远程主机)
  peersList: () => ipcRenderer.invoke('peers:list'),
  peersRefresh: () => ipcRenderer.invoke('peers:refresh'),
  peersGetLocalInvite: () => ipcRenderer.invoke('peers:getLocalInvite'),
  peersAdd: (input: {
    inviteCode?: string;
    name?: string;
    lanUrl?: string;
    publicUrl?: string;
    token?: string;
  }) => ipcRenderer.invoke('peers:add', input),
  peersRemove: (hostId: string) => ipcRenderer.invoke('peers:remove', hostId),
  peersDispatch: (input: {
    hostId: string;
    agentId: string;
    prompt: string;
    projectId?: string;
    groupId?: string;
    model?: string;
    permissionLevel?: 'ask_review' | 'default' | 'auto' | 'turbo';
  }) => ipcRenderer.invoke('peers:dispatch', input),

  // Event subscriptions from Main Process
  onEvent: (channel: string, cb: (payload: unknown) => void) => {
    const listener = (_ev: Electron.IpcRendererEvent, payload: unknown) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  }
});
