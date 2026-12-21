import {
  AggregatedMessage,
  CliQuotaSnapshot,
  DispatchTicketRecord,
  EngineHealthItem,
  MuseActivityTrace,
  MuseChatMessage,
  MuseThreadBinding,
  MuseThreadRuntimeStatus,
  OpenQuestionItem,
  OrgChatGroup,
  OrgChatMessage,
  OrgDecisionMode,
  OrgDepartment,
  OrgMember,
  OrgPendingQuotaResume,
  OrgRosterProposal,
  OrgSharedFile,
  PermissionLevel,
  PublishedMdDocItem,
  ScheduledJobRecord,
  SystemHealthStatus,
  WorkflowRunState
} from '../types';

export type MobileTab = 'groups' | 'chat' | 'tasks' | 'docs' | 'console';

export interface MobileSpaceItem {
  id: string;
  key: string;
  title: string;
  summary?: string;
  projectId?: string;
  pinnedToSidebar?: boolean;
  createdAt: string;
  relativeUrl: string;
  previewUrl?: string;
}

export interface MobilePodcastItem {
  id: string;
  key: string;
  title: string;
  subtitle?: string;
  summary?: string;
  durationText?: string;
  durationSec?: number;
  mimeType?: string;
  projectId?: string;
  pinnedToSidebar?: boolean;
  createdAt: string;
  relativeUrl: string;
  coverUrl?: string;
}

export interface MobileCliOption {
  id: string;
  name: string;
  defaultModel: string;
  models: string[];
  enabled: boolean;
}

export interface MobileOrgPatch {
  orgGroups?: OrgChatGroup[];
  orgMembers?: OrgMember[];
  orgDepartments?: OrgDepartment[];
  orgMessages?: OrgChatMessage[];
  orgSharedFiles?: OrgSharedFile[];
  orgPendingQuotaResumes?: OrgPendingQuotaResume[];
  orgTickets?: DispatchTicketRecord[];
  engineHealth?: EngineHealthItem[];
  orgSchedules?: ScheduledJobRecord[];
  orgTopicsByGroup?: Record<string, import('../types').GroupTopicRecord[]>;
  orgDiscussionSettingsByGroup?: Record<string, import('../types').GroupDiscussionSettings>;
  orgActiveDiscussionsByGroup?: Record<string, import('../types').DiscussionRunRecord | null>;
  activeTasks?: import('../types').ActiveStreamingTaskItem[];
  pendingInteractions?: import('../types').PendingInteractionItem[];
  orgTeamworkWorkflowsByGroup?: Record<string, import('../types').TeamworkWorkflowRecord[]>;
  orgTeamworkRunsByGroup?: Record<string, import('../types').TeamworkRunRecord[]>;
  cliQuotas?: Record<string, CliQuotaSnapshot>;
  pendingMuseProposal?: OrgRosterProposal | null;
  orgDecisionMode?: OrgDecisionMode;
  globalWorkflowPolicy?: {
    planApprovalMode?: import('../types').PlanApprovalMode;
    modelRoutingMode?: import('../types').ModelRoutingMode;
    reviewMode?: import('../types').WorkflowReviewMode;
    projectSecretary?: 'off' | 'status' | 'materials';
    maxAutoRounds?: number;
    tokenBudget?: number;
  };
  autonomousThinkingEnabled?: boolean;
  availableClis?: MobileCliOption[];
  museWebOrigin?: string;
  museAvatarUrl?: string;
  museAvatarKind?: 'image' | 'video';
  museThreads?: Record<string, MuseThreadBinding>;
  museThreadRuntime?: MuseThreadRuntimeStatus | null;
  unreadSystemAlertCount?: number;
  showSystemMessagesInChat?: boolean;
  researchNotes?: import('../types').ResearchNoteItem[];
  systemHealth?: SystemHealthStatus | null;
}

export interface MobileAppUpdateInfo {
  ok: boolean;
  platform: 'android' | 'ios' | 'web';
  clientVersion: string;
  desktopVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  desktopHasUpdate: boolean;
  releaseTitle?: string;
  highlights: string[];
  androidApkUrl: string;
  androidApkName: string;
  androidApkSize?: number;
  iosIpaUrl: string;
  iosIpaName: string;
  htmlUrl: string;
  proxyApkPath: string;
  publishedAt?: string;
  checkedAt: string;
  error?: string;
}

export interface AndroidApkUpdateProgress {
  stage: 'idle' | 'downloading' | 'verifying' | 'need_permission' | 'installing' | 'cancelled' | 'error';
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
}

export interface MobileBootstrapData extends MobileOrgPatch {
  deviceName?: string;
  desktopVersion?: string;
  messages: MuseChatMessage[];
  hasPendingPermission: boolean;
  museLive: { isBusy: boolean; statusText: string; hasPendingPermission: boolean };
  activity?: MuseActivityTrace | null;
  workflow: WorkflowRunState | null;
  permissionLevel: PermissionLevel;
  spaces: MobileSpaceItem[];
  mdDocs: PublishedMdDocItem[];
  podcasts?: MobilePodcastItem[];
  projects: Array<{ id: string; name: string; description?: string; repoPath?: string; updatedAt: string }>;
  openQuestions: OpenQuestionItem[];
  recentCliMessages: AggregatedMessage[];
  enabledClis: Array<{ id: string; defaultModel: string; reasoningEffort?: string }>;
  activePresetName: string;
  endpoints: {
    lanUrl: string;
    publicUrl: string;
    desktopHost: string;
  };
}

export type MobileApiFetchFn = <T>(
  url: string,
  init?: RequestInit
) => Promise<T & { ok?: boolean; unauthorized?: boolean; error?: string }>;
