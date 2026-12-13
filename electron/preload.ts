import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('fmc', {
  // State & onboarding
  getState: () => ipcRenderer.invoke('state:get'),
  completeOnboarding: () => ipcRenderer.invoke('onboarding:complete'),
  resetOnboarding: () => ipcRenderer.invoke('onboarding:reset'),
  updateMuseConfig: (patch: { webUrl?: string; autoBriefSynced?: boolean }) =>
    ipcRenderer.invoke('muse:updateConfig', patch),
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
  historyPage: (id: string, before?: number) => ipcRenderer.invoke('history:page', id, before),
  exportHistory: (id: string) => ipcRenderer.invoke('history:export', id),
  openDataDir: () => ipcRenderer.invoke('shell:openDataDir'),
  museActions: (request: import('./actionCatalog').Request) => ipcRenderer.invoke('muse:actions', request),
  sendMuseChat: (text: string, images?: string[]) => ipcRenderer.invoke('muse:sendChat', text, images),
  readMuseMessages: () => ipcRenderer.invoke('muse:readMessages'),
  getMuseActivity: () => ipcRenderer.invoke('muse:getActivity'),
  startMuseVoice: () => ipcRenderer.invoke('muse:voiceStart'),
  stopMuseVoice: (cancel?: boolean) => ipcRenderer.invoke('muse:voiceStop', cancel),
  clickMuseAction: (actionId: string) => ipcRenderer.invoke('muse:clickAction', actionId),
  saveMediaFile: (url: string, suggestedName?: string) =>
    ipcRenderer.invoke('muse:saveMediaFile', url, suggestedName),
  syncTunnelToMuse: () => ipcRenderer.invoke('muse:syncTunnel'),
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
    url?: string
  ) => ipcRenderer.invoke('browser:show', target, bounds, url),
  hideEmbeddedViews: () => ipcRenderer.invoke('browser:hideAll'),
  navigateEmbeddedView: (target: 'muse', url: string) =>
    ipcRenderer.invoke('browser:navigate', target, url),
  reloadEmbeddedView: (target: 'muse') =>
    ipcRenderer.invoke('browser:reload', target),
  goBackEmbeddedView: (target: 'muse') =>
    ipcRenderer.invoke('browser:goBack', target),

  // Interactive HTML Spaces (hosted via public tunnel + static PDF archive)
  listSpaces: () => ipcRenderer.invoke('spaces:list'),
  captureMuseSpace: (opts?: { domId?: string; title?: string; pinToSidebar?: boolean }) =>
    ipcRenderer.invoke('spaces:captureFromMuse', opts),
  setSpacePinned: (spaceId: string, pinned: boolean) =>
    ipcRenderer.invoke('spaces:setPinned', spaceId, pinned),
  importHtmlSpace: () => ipcRenderer.invoke('spaces:importHtml'),
  deleteSpace: (spaceId: string) => ipcRenderer.invoke('spaces:delete', spaceId),
  openMuseSpaceCard: (domId: string) => ipcRenderer.invoke('spaces:openCardInMuse', domId),

  // Generated Markdown Documents (.md)
  listMdDocs: () => ipcRenderer.invoke('mddocs:list'),
  readMdDoc: (docId: string) => ipcRenderer.invoke('mddocs:read', docId),
  captureMuseMd: (opts?: { domId?: string; title?: string; pinToSidebar?: boolean }) =>
    ipcRenderer.invoke('mddocs:captureFromMuse', opts),
  setMdDocPinned: (docId: string, pinned: boolean) =>
    ipcRenderer.invoke('mddocs:setPinned', docId, pinned),
  importMdDoc: () => ipcRenderer.invoke('mddocs:import'),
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
  }) => ipcRenderer.invoke('podcasts:captureFromMuse', opts),
  setPodcastPinned: (podcastId: string, pinned: boolean) =>
    ipcRenderer.invoke('podcasts:setPinned', podcastId, pinned),
  importAudioPodcast: () => ipcRenderer.invoke('podcasts:importAudio'),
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

  // Event subscriptions from Main Process
  onEvent: (channel: string, cb: (payload: unknown) => void) => {
    const listener = (_ev: Electron.IpcRendererEvent, payload: unknown) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  }
});
