import {
  AggregatedMessage,
  CliQuotaSnapshot,
  MuseActivityTrace,
  MuseChatMessage,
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
  cliQuotas?: Record<string, CliQuotaSnapshot>;
  pendingMuseProposal?: OrgRosterProposal | null;
  orgDecisionMode?: OrgDecisionMode;
  autonomousThinkingEnabled?: boolean;
  availableClis?: MobileCliOption[];
  museWebOrigin?: string;
  museAvatarUrl?: string;
  museAvatarKind?: 'image' | 'video';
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
