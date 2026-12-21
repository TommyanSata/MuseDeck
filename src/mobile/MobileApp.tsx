import { MuseActions, type ActionHandle } from '../components/MuseActions';
import type { Request as MuseRequest, Reply as MuseReply } from '../../electron/actionCatalog';
import { ThemeSelector } from '../appearance';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import {
  AlertCircle,
  ArrowUp,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  Headphones,
  HelpCircle,
  Inbox,
  KeyRound,
  Layers,
  Lightbulb,
  Loader2,
  LogOut,
  MessageSquare,
  Mic,
  Pin,
  PinOff,
  Plus,
  PlusCircle,
  QrCode,
  RefreshCw,
  Shield,
  ShieldCheck,
  Sliders,
  Smartphone,
  Sparkles,
  Square,
  StopCircle,
  Terminal,
  User,
  Users,
  Wifi,
  X
} from 'lucide-react';
import {
  MuseActivityTrace,
  MuseChatMessage,
  OpenQuestionItem,
  OrgDecisionMode,
  PublishedMdDocItem,
  SystemHealthStatus,
  WorkflowRunState
} from '../types';
import { DecisionCardDeck } from '../components/DecisionCardDeck';
import { ChatRichBody, ReplyControls, TextQuestions, prepareTurn, isCardReply } from '../components/MuseReplyView';
import { matchMuseTitle } from '../../electron/museReply';
import { isProjectRequest } from '../../electron/actionCatalog';
import { PodcastPlayerCard } from '../components/PodcastPlayerCard';
import { QuotaMeterPills } from '../components/QuotaMeterPills';
import { MobileOrgExternalActions, MobileOrgView } from './MobileOrgView';
import { MobileQrScannerModal } from './MobileQrScannerModal';
import { MobileRosterCard } from './MobileRosterCard';
import { MobileBottomSheet } from './MobileBottomSheet';
import { MobileInboxPanel } from './MobileInboxPanel';
import { MobileWorkflowMarketView } from './MobileWorkflowMarketView';
import { NextSteps, splitNext } from '../components/ui/NextSteps';
import { SwipeBackIndicator, useSwipeBack } from './useSwipeBack';
import {
  AndroidApkUpdateProgress,
  MobileAppUpdateInfo,
  MobileBootstrapData,
  MobileOrgPatch,
  MobilePodcastItem,
  MobileSpaceItem,
  MobileTab
} from './types';

declare const __MUSEDECK_APP_VERSION__: string | undefined;

interface AndroidUpdaterBridge {
  isAvailable?: () => boolean;
  getAppVersion?: () => string;
  canRequestPackageInstalls?: () => boolean;
  openInstallPermissionSettings?: () => void;
  installPendingApk?: () => boolean;
  cancelDownload?: () => void;
  downloadAndInstall?: (primaryUrl: string, authToken: string, version: string, fallbackUrl: string) => void;
}

function getAndroidUpdaterBridge(): AndroidUpdaterBridge | null {
  const w = window as unknown as { MuseDeckAndroidUpdater?: AndroidUpdaterBridge };
  return w.MuseDeckAndroidUpdater?.isAvailable?.() ? w.MuseDeckAndroidUpdater : null;
}

function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function emptyBootstrap(): MobileBootstrapData {
    return {
      messages: [],
      hasPendingPermission: false,
      museLive: { isBusy: false, statusText: '', hasPendingPermission: false },
      workflow: null,
      permissionLevel: 'auto',
      spaces: [],
      mdDocs: [],
      podcasts: [],
      projects: [],
      openQuestions: [],
      recentCliMessages: [],
      enabledClis: [],
      activePresetName: 'Muse 智能决策组',
      orgGroups: [],
      orgMembers: [],
      orgDepartments: [],
      orgMessages: [],
      orgSharedFiles: [],
      orgPendingQuotaResumes: [],
      cliQuotas: {},
      pendingMuseProposal: null,
      orgDecisionMode: 'smart',
      autonomousThinkingEnabled: true,
      availableClis: [],
      systemHealth: null,
      endpoints: { lanUrl: '', publicUrl: '', desktopHost: '' }
    };
}

const STORAGE_PENDING_KEY = "musedeck:mobile:pending";
const STORAGE_TOKEN_KEY = 'musedeck:mobile:token';
const STORAGE_DEVICE_KEY = 'musedeck:mobile:device';
const STORAGE_CACHE_KEY = 'musedeck:mobile:cache:v1';
const STORAGE_DRAFT_KEY = 'musedeck:mobile:draft';
const STORAGE_ENDPOINTS_KEY = 'musedeck:mobile:endpoints';
const STORAGE_SERVER_BASE_KEY = 'musedeck:mobile:serverBase';

function detectIsNativeShell(): boolean {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap?.isNativePlatform?.()) return true;
  if (window.location.protocol === 'capacitor:' || window.location.protocol === 'file:') return true;
  if (
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
    !window.location.pathname.startsWith('/m') &&
    window.location.port !== '5173' &&
    window.location.port !== '18787'
  ) {
    return true;
  }
  return false;
}

function normalizeServerBase(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  try {
    const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
    const u = new URL(withProto);
    return `${u.protocol}//${u.host}`;
  } catch {
    return s.replace(/\/+$/, '');
  }
}

function isLanHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    /^192\.168\./.test(hostname) ||
    /^10\./.test(hostname) ||
    /^172\.(?:1[6-9]|2\d|3[0-1])\./.test(hostname)
  );
}

function isProtocolNoise(text: string): boolean {
  const t = (text || '').trim();
  return (
    t.startsWith('# MuseDeck 本地多智能体调度协议') ||
    t.startsWith('【MuseDeck 协议同步') ||
    t.startsWith('【MuseDeck 连通性自检') ||
    t.startsWith('【MuseDeck 本地 CLI 执行回执') ||
    t.startsWith('【MuseDeck 自动同步')
  );
}

function cleanUserText(raw: string): string {
  return (raw || '')
    .replace(/^【来自手机飞书的(?:新需求|消息)】(?:（飞书话题串\s*#[^）]+）)?/, '')
    .replace(/\n（(?:飞书沟通规范|请先调用|若这是联网查资料)[\s\S]*$/, '')
    .trim();
}

function formatTimeShort(iso?: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export const MobileApp: React.FC = () => {
  const isNativeShell = useMemo(() => detectIsNativeShell(), []);
  const [serverBase, setServerBase] = useState<string>(() => {
    const saved = localStorage.getItem(STORAGE_SERVER_BASE_KEY) || '';
    return saved ? normalizeServerBase(saved) : '';
  });
  const [serverInput, setServerInput] = useState<string>(() => localStorage.getItem(STORAGE_SERVER_BASE_KEY) || '');
  const [token, setToken] = useState<string>(() => localStorage.getItem(STORAGE_TOKEN_KEY) || '');
  const [showHostSwitcher, setShowHostSwitcher] = useState(false);
  const [savedHosts, setSavedHosts] = useState<
    Array<{ id: string; name: string; serverBase: string; token: string; lastUsedAt: string }>
  >(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('musedeck:mobile:hosts:v1') || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  });
  const [deviceName, setDeviceName] = useState<string>(
    () => localStorage.getItem(STORAGE_DEVICE_KEY) || ''
  );
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairError, setPairError] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [deviceNickname, setDeviceNickname] = useState('');

  const [tab,setTab]=useState<MobileTab>(()=>{
    const saved=localStorage.getItem('md-mobile-tab');
    return token && saved && ['groups','chat','tasks','docs','console'].includes(saved)?saved as MobileTab:'chat'
  });
  useEffect(()=>{if(token)localStorage.setItem('md-mobile-tab',tab)},[token,tab]);
  const [photo,setPhoto]=useState('');
  const [selection,selectText]=useState('');
  const [retry,setRetry]=useState('');
  const hold=useRef<number>();
  const clearHold=()=>window.clearTimeout(hold.current);
  useEffect(()=>()=>clearHold(),[]);
  const [taskFilter,filterTasks]=useState<'全部'|'运行中'|'异常'>('全部');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [proposingGroup, setProposingGroup] = useState(false);
  const [docsSubTab, setDocsSubTab] = useState<'spaces' | 'md' | 'podcasts' | 'questions'>('md');
  const [inboxCount, setInboxCount] = useState(0);
  const [seenOutputIds, setSeenOutputIds] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('musedeck:mobile:seenOutputs:v1') || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  });
  const [capturingPodcast, setCapturingPodcast] = useState(false);
  const [connState, setConnState] = useState<'connecting' | 'online' | 'reconnecting'>('connecting');
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState('');

  const [data, setData] = useState<MobileBootstrapData>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_CACHE_KEY);
      if (raw) return JSON.parse(raw) as MobileBootstrapData;
    } catch {
      // ignore
    }
    return emptyBootstrap();
  });

  // Persist current connected desktop host into multi-host switcher list
  useEffect(() => {
    if (!token) return;
    const hostLabel = data.endpoints?.desktopHost || (serverBase ? serverBase.replace(/^https?:\/\//, '') : '当前电脑');
    const normBase = serverBase || '';
    const hostId = `${normBase || window.location.origin}::${token.slice(0, 8)}`;
    setSavedHosts((prev) => {
      const idx = prev.findIndex((h) => h.id === hostId || (h.serverBase === normBase && h.token === token));
      const entry = { id: hostId, name: hostLabel, serverBase: normBase, token, lastUsedAt: new Date().toISOString() };
      const next = idx >= 0 ? prev.map((h, i) => (i === idx ? entry : h)) : [entry, ...prev].slice(0, 10);
      try {
        localStorage.setItem('musedeck:mobile:hosts:v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, [token, serverBase, data.endpoints?.desktopHost]);

  const handleSwitchSavedHost = (host: { id: string; name: string; serverBase: string; token: string }) => {
    setShowHostSwitcher(false);
    localStorage.setItem(STORAGE_TOKEN_KEY, host.token);
    if (host.serverBase) {
      localStorage.setItem(STORAGE_SERVER_BASE_KEY, host.serverBase);
    } else {
      localStorage.removeItem(STORAGE_SERVER_BASE_KEY);
    }
    setServerBase(host.serverBase);
    setToken(host.token);
    setSelectedGroupId('');
    showToast(`已切换至电脑：${host.name}`);
  };

  const handleRemoveSavedHost = (id: string) => {
    setSavedHosts((prev) => {
      const next = prev.filter((h) => h.id !== id);
      try {
        localStorage.setItem('musedeck:mobile:hosts:v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  let lastVisibleMuse = -2;
  const turn=useMemo(()=>prepareTurn(data.messages),[data.messages]);
  const [draft, setDraft] = useState<string>(() => localStorage.getItem(STORAGE_DRAFT_KEY) || '');
  const [sending, setSending] = useState(false);
  const [refreshingQuotas, setRefreshingQuotas] = useState(false);
  const [capturingSpace, setCapturingSpace] = useState(false);
  const [capturingMd, setCapturingMd] = useState(false);
  const [activeSpace, setActiveSpace] = useState<MobileSpaceItem | null>(null);
  const [activeDoc, setActiveDoc] = useState<{
    doc: PublishedMdDocItem;
    content: string;
    loading: boolean;
  } | null>(null);
  const [copiedDoc, setCopiedDoc] = useState(false);
  const [newQuestionText, setNewQuestionText] = useState('');
  const [addingQuestion, setAddingQuestion] = useState(false);
  const [expandedProtocols, setExpandedProtocols] = useState<Record<number, boolean>>({});
  const [expandedCliIds, setExpandedCliIds] = useState<Record<string, boolean>>({});
  const [showPwaGuide, setShowPwaGuide] = useState(false);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [showTopPlusMenu, setShowTopPlusMenu] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<MobileAppUpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [apkProgress, setApkProgress] = useState<AndroidApkUpdateProgress>({
    stage: 'idle',
    percent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    message: ''
  });
  const [museAvatarBroken, setMuseAvatarBroken] = useState(false);
  const [failedImgKeys, setFailedImgKeys] = useState<Record<string, boolean>>({});
  const [imgRetrySeed, setImgRetrySeed] = useState<Record<string, number>>({});
  const lastAutoCheckedKeyRef = useRef('');
  const [orgHasSubView, setOrgHasSubView] = useState(false);
  const [orgInDetail, setOrgInDetail] = useState(false);
  const orgBackHandlerRef = useRef<(() => boolean) | null>(null);
  const orgExternalActionRef = useRef<MobileOrgExternalActions | null>(null);
  const lastBackPressRef = useRef<number>(0);
  const historySentinelPushedRef = useRef<boolean>(false);
  const [activityExpanded, setActivityExpanded] = useState(true);
  const [listeningVoice, setListeningVoice] = useState(false);
  const speechRecRef = useRef<{ stop: () => void } | null>(null);
  const lastActivityRunRef = useRef('');

  const actionsRef = useRef<ActionHandle>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const [mobileDecisionCards, setMobileDecisionCards] = useState<import('../types').DecisionCard[]>([]);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const serverBaseRef = useRef(serverBase);
  serverBaseRef.current = serverBase;

  const resolveUrl = useCallback((relPath: string): string => {
    if (!relPath) return '';
    if (/^(https?:|data:|blob:)/i.test(relPath)) return relPath;
    const base = serverBaseRef.current;
    if (!base) return relPath;
    return `${base}${relPath.startsWith('/') ? relPath : `/${relPath}`}`;
  }, []);

  // Media URL resolver for <img>/<video>/<audio>/<iframe>:
  // 1) Rewrites legacy desktop 127.0.0.1/localhost URLs & external Meta CDN URLs into desktop-proxied paths;
  // 2) Prepends serverBase on native Capacitor;
  // 3) Appends mtoken so cross-origin native WebView media requests pass authentication!
  const resolveMediaUrl = useCallback(
    (rawPath: string): string => {
      const trimmed = (rawPath || '').trim();
      if (!trimmed) return '';
      if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;

      let normalized = trimmed;
      const localMediaMatch = normalized.match(
        /^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/api\/v1\/muse-media\?(.*)$/i
      );
      if (localMediaMatch) {
        try {
          const sp = new URLSearchParams(localMediaMatch[1]);
          const target = sp.get('url');
          normalized = target ? `/api/v1/muse-media?url=${encodeURIComponent(target)}` : '';
        } catch {
          normalized = '';
        }
      } else {
        const localAssetMatch = normalized.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+(\/(?:p|s)\/.+)$/i);
        if (localAssetMatch) {
          normalized = localAssetMatch[1];
        } else if (/^https?:\/\//i.test(normalized)) {
          const base = serverBaseRef.current;
          const alreadyOnHost =
            (base && normalized.startsWith(base)) ||
            (!base && normalized.startsWith(window.location.origin));
          if (!alreadyOnHost) {
            normalized = `/api/v1/muse-media?url=${encodeURIComponent(normalized)}`;
          }
        }
      }
      if (!normalized) return '';

      let full = resolveUrl(normalized);
      const tok = tokenRef.current;
      if (
        tok &&
        /\/(?:api\/v1\/muse-media|p\/|s\/)/i.test(full) &&
        !/[?&]mtoken=/.test(full)
      ) {
        full += `${full.includes('?') ? '&' : '?'}mtoken=${encodeURIComponent(tok)}`;
      }
      return full;
    },
    [resolveUrl]
  );

  const isIosDevice = useMemo(() => /iPhone|iPad|iPod/i.test(navigator.userAgent), []);
  const mobilePlatform: 'android' | 'ios' | 'web' = useMemo(() => {
    if (!isNativeShell) return 'web';
    const capPlat = Capacitor.getPlatform();
    if (capPlat === 'android' || Boolean(getAndroidUpdaterBridge())) return 'android';
    if (capPlat === 'ios' || isIosDevice) return 'ios';
    return 'web';
  }, [isNativeShell, isIosDevice]);

  const currentAppVersion = useMemo(() => {
    const nativeVer = getAndroidUpdaterBridge()?.getAppVersion?.()?.trim();
    if (nativeVer) return nativeVer;
    return (typeof __MUSEDECK_APP_VERSION__ === 'string' && __MUSEDECK_APP_VERSION__) || '1.3.1';
  }, []);

  const resolvedMuseAvatarUrl = useMemo(() => {
    return resolveMediaUrl(data.museAvatarUrl || '');
  }, [data.museAvatarUrl, resolveMediaUrl, token, serverBase]);

  useEffect(() => {
    setMuseAvatarBroken(false);
  }, [resolvedMuseAvatarUrl, data.museAvatarKind]);

  const isLanNow = useMemo(() => {
    try {
      const host = serverBase ? new URL(serverBase).hostname : window.location.hostname;
      return isLanHostname(host);
    } catch {
      return isLanHostname(window.location.hostname);
    }
  }, [serverBase]);
  const isStandalonePwa = useMemo(() => {
    const nav = window.navigator as Navigator & { standalone?: boolean };
    return (
      Boolean(nav.standalone) ||
      window.matchMedia?.('(display-mode: standalone)').matches
    );
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((cur) => (cur === msg ? '' : cur));
    }, 2800);
  }, []);

  const persistCache = useCallback((next: MobileBootstrapData) => {
    try {
      if (!tokenRef.current) return;
      localStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify(next));
      if (next.endpoints?.lanUrl || next.endpoints?.publicUrl) {
        localStorage.setItem(STORAGE_ENDPOINTS_KEY, JSON.stringify(next.endpoints));
      }
    } catch {
      // ignore quota errors
    }
  }, []);

  const applyOrgPatch = useCallback(
    (patch: MobileOrgPatch) => {
      setData((prev) => {
        const next: MobileBootstrapData = {
          ...prev,
          ...(patch.orgGroups !== undefined ? { orgGroups: patch.orgGroups } : {}),
          ...(patch.orgMembers !== undefined ? { orgMembers: patch.orgMembers } : {}),
          ...(patch.orgDepartments !== undefined ? { orgDepartments: patch.orgDepartments } : {}),
          ...(patch.orgMessages !== undefined ? { orgMessages: patch.orgMessages } : {}),
          ...(patch.orgSharedFiles !== undefined ? { orgSharedFiles: patch.orgSharedFiles } : {}),
          ...(patch.orgPendingQuotaResumes !== undefined
            ? { orgPendingQuotaResumes: patch.orgPendingQuotaResumes }
            : {}),
          ...(patch.cliQuotas !== undefined ? { cliQuotas: patch.cliQuotas } : {}),
          ...(patch.pendingMuseProposal !== undefined ? { pendingMuseProposal: patch.pendingMuseProposal } : {}),
          ...(patch.orgDecisionMode !== undefined ? { orgDecisionMode: patch.orgDecisionMode } : {}),
          ...(patch.autonomousThinkingEnabled !== undefined
            ? { autonomousThinkingEnabled: patch.autonomousThinkingEnabled }
            : {}),
          ...(patch.availableClis !== undefined ? { availableClis: patch.availableClis } : {}),
          ...(patch.museAvatarUrl !== undefined ? { museAvatarUrl: patch.museAvatarUrl } : {}),
          ...(patch.museAvatarKind !== undefined ? { museAvatarKind: patch.museAvatarKind } : {}),
          ...(patch.systemHealth !== undefined ? { systemHealth: patch.systemHealth } : {})
        };
        persistCache(next);
        return next;
      });
    },
    [persistCache]
  );

  const sendingRef = useRef(false);
  const pending = useRef<{ text: string; id: string } | null>(null);
  const handleLogout = useCallback(() => {
    if (!serverBaseRef.current) {
      void fetch('/api/mobile/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    }
    tokenRef.current = '';
    speechRecRef.current?.stop();
    speechRecRef.current = null;
    setListeningVoice(false);
    pending.current = null;
    setDraft('');
    setData(emptyBootstrap());setTab('chat');setRetry('');setPhoto('');selectText('');localStorage.removeItem('md-mobile-tab');
    setToken('');
    for (const key of [STORAGE_TOKEN_KEY, STORAGE_CACHE_KEY, STORAGE_DRAFT_KEY, STORAGE_PENDING_KEY, STORAGE_ENDPOINTS_KEY]) {
      localStorage.removeItem(key);
    }
  }, []);

  const apiFetch = useCallback(
    async <T,>(url: string, init?: RequestInit): Promise<T & { ok?: boolean; unauthorized?: boolean; error?: string }> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(init?.headers as Record<string, string>)
      };
      if (tokenRef.current) {
        headers['Authorization'] = `Bearer ${tokenRef.current}`;
      }
      const session = tokenRef.current;
      const targetUrl = resolveUrl(url);
      const isCrossOrigin = Boolean(serverBaseRef.current);
      const resp = await fetch(targetUrl, {
        ...init,
        credentials: isCrossOrigin ? 'omit' : 'same-origin',
        headers
      });
      const json = (await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }))) as T & {
        ok?: boolean;
        unauthorized?: boolean;
        error?: string;
      };
      if (session && session !== tokenRef.current) throw new Error('会话已更换');
      if (session && (resp.status === 401 || json.unauthorized)) handleLogout();
      return json;
    },
    [resolveUrl, handleLogout]
  );

  const loadBootstrap = useCallback(
    async (fresh = false) => {
      if (!tokenRef.current) return;
      setSyncing(true);
      try {
        const res = await apiFetch<MobileBootstrapData>(
          `/api/mobile/bootstrap${fresh ? '?fresh=1' : ''}`
        );
        if (res && res.ok) {
          setData((prev) => {
            const merged: MobileBootstrapData = {
              ...prev,
              ...res,
              endpoints: res.endpoints || prev.endpoints
            };
            persistCache(merged);
            return merged;
          });
          if (res.deviceName) {
            setDeviceName(res.deviceName);
            localStorage.setItem(STORAGE_DEVICE_KEY, res.deviceName);
          }
          setConnState('online');
        }
      } catch {
        setConnState('reconnecting');
      } finally {
        setSyncing(false);
      }
    },
    [apiFetch, persistCache]
  );

  const callActions = async (request: MuseRequest) => {
    const reply = await apiFetch<MuseReply>('/api/mobile/actions', {method:'POST', body:JSON.stringify(request)});
    if (request.op === 'confirm' && reply.ticket) void loadBootstrap(false);
    return reply;
  };
  const openActionGroup = (id: string) => { setSelectedGroupId(id); setTab('groups'); };

  const checkAppUpdate = useCallback(
    async (manual = false) => {
      if (!tokenRef.current) return;
      setCheckingUpdate(true);
      try {
        const res = await apiFetch<MobileAppUpdateInfo>(
          `/api/mobile/app-update?platform=${encodeURIComponent(mobilePlatform)}&version=${encodeURIComponent(
            currentAppVersion
          )}${manual ? '&force=1' : ''}`
        );
        if (res && typeof res.latestVersion === 'string') {
          setUpdateInfo(res);
          if (manual) {
            if (!res.ok) {
              showToast(res.error || '检查更新失败，请稍后重试');
            } else if (res.hasUpdate) {
              setShowUpdateModal(true);
            } else {
              showToast(`当前已是最新版本 v${res.latestVersion}`);
            }
          } else if (res.ok && res.hasUpdate) {
            // Auto-prompt on native app load when a newer mobile build is published
            if (mobilePlatform !== 'web') {
              setShowUpdateModal(true);
            } else {
              showToast(`发现新版本 v${res.latestVersion}，可在「我的」查看更新`);
            }
          }
        } else if (manual) {
          showToast(res?.error || '检查更新失败，请确认电脑端网络连接');
        }
      } catch {
        if (manual) showToast('检查更新失败，请稍后重试');
      } finally {
        setCheckingUpdate(false);
      }
    },
    [apiFetch, currentAppVersion, mobilePlatform, showToast]
  );

  // Auto-check version update on every load once paired token is ready
  useEffect(() => {
    if (!token) {
      lastAutoCheckedKeyRef.current = '';
      return;
    }
    const key = `${serverBase || 'same-origin'}::${token}`;
    if (lastAutoCheckedKeyRef.current === key) return;
    lastAutoCheckedKeyRef.current = key;
    void checkAppUpdate(false);
  }, [token, serverBase, checkAppUpdate]);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    const pullDecisions = async () => {
      try {
        const data = await apiFetch<{ cards?: import('../types').DecisionCard[] }>('/api/mobile/decisions?status=pending');
        if (alive && Array.isArray(data.cards)) setMobileDecisionCards(data.cards);
      } catch {
        // ignore offline polling
      }
    };
    void pullDecisions();
    const timer = window.setInterval(() => void pullDecisions(), 10_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [token, apiFetch]);

  // Listen to Android native APK downloader/installer progress events
  useEffect(() => {
    const onApkProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<AndroidApkUpdateProgress>).detail;
      if (!detail || !detail.stage) return;
      setApkProgress({
        stage: detail.stage,
        percent: typeof detail.percent === 'number' ? detail.percent : 0,
        downloadedBytes: typeof detail.downloadedBytes === 'number' ? detail.downloadedBytes : 0,
        totalBytes: typeof detail.totalBytes === 'number' ? detail.totalBytes : 0,
        message: detail.message || ''
      });
      if (detail.stage === 'installing') {
        showToast('已唤起系统安装器，请点击更新覆盖安装');
      } else if (detail.stage === 'need_permission') {
        showToast('请开启允许安装未知应用，返回后将自动继续');
      } else if (detail.stage === 'cancelled') {
        showToast('已取消下载更新');
      } else if (detail.stage === 'error' && detail.message) {
        showToast(detail.message);
      }
    };
    window.addEventListener('musedeck:apk-update-progress', onApkProgress);
    return () => window.removeEventListener('musedeck:apk-update-progress', onApkProgress);
  }, [showToast]);

  const handleStartNativeAndroidUpdate = useCallback(() => {
    if (!updateInfo) return;
    const bridge = getAndroidUpdaterBridge();
    const proxyUrl = resolveUrl(
      updateInfo.proxyApkPath || `/api/mobile/app-update/download?version=${encodeURIComponent(updateInfo.latestVersion)}`
    );
    if (bridge?.downloadAndInstall) {
      setApkProgress({
        stage: 'downloading',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: updateInfo.androidApkSize || 0,
        message: '正在通过电脑端安全代理高速拉取安装包...'
      });
      bridge.downloadAndInstall(
        proxyUrl,
        tokenRef.current || '',
        updateInfo.latestVersion,
        updateInfo.androidApkUrl || ''
      );
      return;
    }
    // Browser / fallback direct download via desktop proxy (with mtoken)
    const fallbackDownload = `${proxyUrl}${proxyUrl.includes('?') ? '&' : '?'}mtoken=${encodeURIComponent(
      tokenRef.current || ''
    )}`;
    window.open(fallbackDownload, '_blank', 'noopener,noreferrer');
  }, [resolveUrl, updateInfo]);

  // Handle #pair=<code> or #resume=<token> hash on first load
  useEffect(() => {
    const rawHash = (window.location.hash || '').replace(/^#/, '');
    if (!rawHash) return;
    const params = new URLSearchParams(rawHash);
    const pairCode = params.get('pair');
    const resumeToken = params.get('resume');
    const hintPub = params.get('pub') || '';
    const hintLan = params.get('lan') || '';

    // Always strip sensitive hash immediately from URL bar
    window.history.replaceState(null, '', window.location.pathname + window.location.search);

    if (hintPub || hintLan) {
      setData((prev) => ({
        ...prev,
        endpoints: {
          ...prev.endpoints,
          publicUrl: hintPub || prev.endpoints.publicUrl,
          lanUrl: hintLan || prev.endpoints.lanUrl
        }
      }));
    }

    if (pairCode) {
      setPairingBusy(true);
      setPairError('');
      void fetch('/api/mobile/pair', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: pairCode })
      })
        .then((r) => r.json())
        .then((res: { ok?: boolean; token?: string; deviceName?: string; error?: string }) => {
          if (res.ok && res.token) {
            localStorage.setItem(STORAGE_TOKEN_KEY, res.token);
            if (res.deviceName) {
              localStorage.setItem(STORAGE_DEVICE_KEY, res.deviceName);
              setDeviceName(res.deviceName);
            }
            tokenRef.current = res.token;
            setToken(res.token);
            showToast('配对成功，已直连电脑端 MuseDeck');
          } else {
            setPairError(res.error || '二维码已过期，请在电脑端刷新二维码重试');
          }
        })
        .catch(() => {
          setPairError('无法连接电脑端，请检查网络或公网隧道状态');
        })
        .finally(() => setPairingBusy(false));
    } else if (resumeToken) {
      setPairingBusy(true);
      void fetch('/api/mobile/session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: resumeToken })
      })
        .then((r) => r.json())
        .then((res: { ok?: boolean }) => {
          if (res.ok) {
            localStorage.setItem(STORAGE_TOKEN_KEY, resumeToken);
            tokenRef.current = resumeToken;
            setToken(resumeToken);
            showToast(isLanNow ? '已无缝切换至局域网直连（超低延迟）' : '已切换至公网通道');
          }
        })
        .finally(() => setPairingBusy(false));
    }
  }, [isLanNow, showToast]);

  // Bootstrap + SSE Real-Time Push Stream
  useEffect(() => {
    if (!token) return;
    void loadBootstrap(false);

    let es: EventSource | null = null;
    let retryTimer: number | null = null;
    let closed = false;

    const connectSse = () => {
      if (closed || !tokenRef.current) return;
      setConnState((c) => (c === 'online' ? 'online' : 'connecting'));
      es = new EventSource(resolveUrl(`/api/mobile/stream?mtoken=${encodeURIComponent(tokenRef.current)}`));

      es.addEventListener('connected', () => {
        setConnState('online');
      });

      es.addEventListener('chat', (ev) => {
        try {
          const payload = JSON.parse((ev as MessageEvent).data) as {
            messages?: MuseChatMessage[];
            hasPendingPermission?: boolean;
          };
          if (Array.isArray(payload.messages)) {
            setData((prev) => {
              const next = {
                ...prev,
                messages: payload.messages!,
                hasPendingPermission:
                  payload.hasPendingPermission !== undefined
                    ? payload.hasPendingPermission
                    : prev.hasPendingPermission
              };
              persistCache(next);
              return next;
            });
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('liveState', (ev) => {
        try {
          const live = JSON.parse((ev as MessageEvent).data) as {
            isBusy: boolean;
            statusText: string;
            hasPendingPermission: boolean;
          };
          setData((prev) => ({
            ...prev,
            museLive: live,
            hasPendingPermission: live.hasPendingPermission
          }));
        } catch {
          // ignore
        }
      });

      es.addEventListener('workflow', (ev) => {
        try {
          const wf = JSON.parse((ev as MessageEvent).data) as WorkflowRunState;
          setData((prev) => {
            const next = { ...prev, workflow: wf };
            persistCache(next);
            return next;
          });
        } catch {
          // ignore
        }
      });

      es.addEventListener('spaces', (ev) => {
        try {
          const list = JSON.parse((ev as MessageEvent).data) as MobileSpaceItem[];
          if (Array.isArray(list)) {
            setData((prev) => {
              const next = { ...prev, spaces: list };
              persistCache(next);
              return next;
            });
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('mddocs', (ev) => {
        try {
          const list = JSON.parse((ev as MessageEvent).data) as PublishedMdDocItem[];
          if (Array.isArray(list)) {
            setData((prev) => {
              const next = { ...prev, mdDocs: list };
              persistCache(next);
              return next;
            });
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('podcasts', (ev) => {
        try {
          const list = JSON.parse((ev as MessageEvent).data) as MobilePodcastItem[];
          if (Array.isArray(list)) {
            setData((prev) => {
              const next = { ...prev, podcasts: list };
              persistCache(next);
              return next;
            });
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('proactive', (ev) => {
        try {
          const p = JSON.parse((ev as MessageEvent).data) as { text?: string };
          if (p.text) {
            showToast('💡 收到 Muse 主动思考追问');
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('activity', (ev) => {
        try {
          const tr = JSON.parse((ev as MessageEvent).data) as MuseActivityTrace;
          if (tr) {
            setData((prev) => ({ ...prev, activity: tr }));
            if (tr.runId !== lastActivityRunRef.current) {
              lastActivityRunRef.current = tr.runId;
              setActivityExpanded(true);
            } else if (!tr.active) {
              setActivityExpanded(false);
            }
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('state', (ev) => {
        try {
          const patch = JSON.parse((ev as MessageEvent).data) as Partial<MobileBootstrapData>;
          setData((prev) => {
            const next: MobileBootstrapData = {
              ...prev,
              permissionLevel: patch.permissionLevel || prev.permissionLevel,
              openQuestions: patch.openQuestions || prev.openQuestions,
              projects: patch.projects || prev.projects,
              recentCliMessages: patch.recentCliMessages || prev.recentCliMessages,
              ...(patch.orgGroups !== undefined ? { orgGroups: patch.orgGroups } : {}),
              ...(patch.orgMembers !== undefined ? { orgMembers: patch.orgMembers } : {}),
              ...(patch.orgDepartments !== undefined ? { orgDepartments: patch.orgDepartments } : {}),
              ...(patch.orgMessages !== undefined ? { orgMessages: patch.orgMessages } : {}),
              ...(patch.orgSharedFiles !== undefined ? { orgSharedFiles: patch.orgSharedFiles } : {}),
              ...(patch.orgPendingQuotaResumes !== undefined
                ? { orgPendingQuotaResumes: patch.orgPendingQuotaResumes }
                : {}),
              ...(patch.cliQuotas !== undefined ? { cliQuotas: patch.cliQuotas } : {}),
              ...(patch.pendingMuseProposal !== undefined ? { pendingMuseProposal: patch.pendingMuseProposal } : {}),
              ...(patch.orgDecisionMode !== undefined ? { orgDecisionMode: patch.orgDecisionMode } : {}),
              ...(patch.autonomousThinkingEnabled !== undefined
                ? { autonomousThinkingEnabled: patch.autonomousThinkingEnabled }
                : {}),
              ...(patch.museAvatarUrl !== undefined ? { museAvatarUrl: patch.museAvatarUrl } : {}),
              ...(patch.museAvatarKind !== undefined ? { museAvatarKind: patch.museAvatarKind } : {}),
              ...(patch.systemHealth !== undefined ? { systemHealth: patch.systemHealth } : {})
            };
            persistCache(next);
            return next;
          });
        } catch {
          // ignore
        }
      });

      es.addEventListener('cliChunk', (ev) => {
        try {
          const chunk = JSON.parse((ev as MessageEvent).data) as { messageId?: string; delta?: string };
          if (!chunk?.messageId || !chunk?.delta) return;
          setData((prev) => ({
            ...prev,
            recentCliMessages: (prev.recentCliMessages || []).map((m) =>
              m.id === chunk.messageId ? { ...m, content: (m.content || '') + chunk.delta } : m
            )
          }));
        } catch {
          // ignore
        }
      });

      es.addEventListener('health', (ev) => {
        try {
          const h = JSON.parse((ev as MessageEvent).data) as SystemHealthStatus;
          setData((prev) => ({ ...prev, systemHealth: h }));
        } catch {
          // ignore
        }
      });

      es.onerror = () => {
        setConnState('reconnecting');
        es?.close();
        es = null;
        if (!closed) {
          retryTimer = window.setTimeout(connectSse, 3000);
        }
      };
    };

    connectSse();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void loadBootstrap(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (retryTimer) window.clearTimeout(retryTimer);
      es?.close();
    };
  }, [token, serverBase, resolveUrl, loadBootstrap, persistCache, showToast]);

  useEffect(() => {
    try {
      if (draft && tokenRef.current) localStorage.setItem(STORAGE_DRAFT_KEY, draft);
      else localStorage.removeItem(STORAGE_DRAFT_KEY);
    } catch {
      // ignore
    }
  }, [draft]);

  useEffect(() => {
    if (tab === 'chat') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [data.messages.length, tab]);

  const executePair = useCallback(
    async (opts: { effectiveBase: string; extractedCode?: string; cleanPin?: string }) => {
      const effectiveBase = (opts.effectiveBase || '').trim().replace(/\/+$/, '');
      const extractedCode = (opts.extractedCode || '').trim();
      const cleanPin = (opts.cleanPin || '').trim();

      if (isNativeShell && !effectiveBase) {
        setPairError('请先扫码，或填写电脑端 MuseDeck 公网域名 / 局域网地址');
        return;
      }
      if (!extractedCode && cleanPin.length < 4) {
        setPairError('请输入电脑端显示的 6 位临时码，或你设置的自定义固定配对码');
        return;
      }

      setPairingBusy(true);
      setPairError('');
      try {
        const targetPairUrl = effectiveBase ? `${effectiveBase}/api/mobile/pair` : '/api/mobile/pair';
        const resp = await fetch(targetPairUrl, {
          method: 'POST',
          credentials: effectiveBase ? 'omit' : 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            extractedCode
              ? { code: extractedCode, deviceName: deviceNickname.trim() || undefined }
              : { pin: cleanPin, deviceName: deviceNickname.trim() || undefined }
          )
        });
        const res = (await resp.json()) as {
          ok?: boolean;
          token?: string;
          deviceName?: string;
          error?: string;
        };
        if (res.ok && res.token) {
          if (effectiveBase) {
            localStorage.setItem(STORAGE_SERVER_BASE_KEY, effectiveBase);
            serverBaseRef.current = effectiveBase;
            setServerBase(effectiveBase);
            setServerInput(effectiveBase);
          }
          localStorage.setItem(STORAGE_TOKEN_KEY, res.token);
          if (res.deviceName) {
            localStorage.setItem(STORAGE_DEVICE_KEY, res.deviceName);
            setDeviceName(res.deviceName);
          }
          tokenRef.current = res.token;
          setToken(res.token);
          setPinInput('');
          showToast('扫码/配对成功，欢迎进入 MuseDeck');
        } else {
          setPairError(res.error || '配对码无效或已过期');
        }
      } catch {
        setPairError('连接失败，请确认手机与电脑网络连通且电脑端 MuseDeck 正在运行');
      } finally {
        setPairingBusy(false);
      }
    },
    [deviceNickname, isNativeShell, showToast]
  );

  const handleQrDetected = useCallback(
    async (rawText: string) => {
      setShowQrScanner(false);
      const raw = (rawText || '').trim();
      if (!raw) return;

      // Case 1: Full MuseDeck QR URL (e.g. https://xxx.ts.net/m/#pair=xxxx or http://192.168.1.5:18787/m/?pair=xxxx)
      if (/^https?:\/\//i.test(raw) || raw.includes('/m/') || raw.includes('#pair=') || raw.includes('pair=')) {
        try {
          const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
          const base = `${parsed.protocol}//${parsed.host}`;
          const hashParams = new URLSearchParams((parsed.hash || '').replace(/^#/, ''));
          const code =
            hashParams.get('pair') ||
            parsed.searchParams.get('pair') ||
            parsed.searchParams.get('code') ||
            '';
          const pin = hashParams.get('pin') || parsed.searchParams.get('pin') || '';
          setServerInput(base);
          if (code || pin) {
            await executePair({ effectiveBase: base, extractedCode: code, cleanPin: pin });
            return;
          }
          localStorage.setItem(STORAGE_SERVER_BASE_KEY, base);
          serverBaseRef.current = base;
          setServerBase(base);
          showToast('已识别电脑端地址，请输入 6 位配对码');
          return;
        } catch {
          // fall through to raw pin/base parsing
        }
      }

      // Case 2: Raw 4..32 char passcode / PIN
      if (raw.length >= 4 && raw.length <= 32 && !/\s/.test(raw)) {
        setPinInput(raw);
        const knownBase = serverInput.trim() || serverBase;
        if (!isNativeShell || knownBase) {
          await executePair({ effectiveBase: knownBase, cleanPin: raw });
        } else {
          showToast('已识别配对码，请补充电脑端地址后连接');
        }
        return;
      }

      setPairError('未能识别该二维码，请扫描电脑端 MuseDeck →「手机直连」页面的配对二维码');
    },
    [executePair, isNativeShell, serverBase, serverInput, showToast]
  );

  const handlePinPair = async (e: React.FormEvent) => {
    e.preventDefault();
    let effectiveBase = serverBase;
    const cleanPin = pinInput.trim();
    let extractedCode = '';

    // Allow pasting full QR pair URL (e.g. https://fmc-hub.xxx.ts.net/m/#pair=xxxx) in either field!
    const maybeUrl = serverInput.trim() || (cleanPin.startsWith('http') ? cleanPin : '');
    if (maybeUrl) {
      try {
        const parsed = new URL(/^https?:\/\//i.test(maybeUrl) ? maybeUrl : `https://${maybeUrl}`);
        effectiveBase = `${parsed.protocol}//${parsed.host}`;
        const hashParams = new URLSearchParams((parsed.hash || '').replace(/^#/, ''));
        const hashCode = hashParams.get('pair') || parsed.searchParams.get('pair') || '';
        if (hashCode) extractedCode = hashCode;
      } catch {
        effectiveBase = normalizeServerBase(maybeUrl);
      }
    }

    await executePair({ effectiveBase, extractedCode, cleanPin });
  };

  const handleToggleMobileVoice = () => {
    if (listeningVoice) {
      speechRecRef.current?.stop();
      speechRecRef.current = null;
      setListeningVoice(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        continuous: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        continuous: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      showToast('当前浏览器不支持网页语音，请用 Safari/Chrome 打开或点手机键盘听写键');
      return;
    }
    try {
      const rec = new Ctor();
      rec.lang = 'zh-CN';
      rec.interimResults = true;
      rec.continuous = true;
      const voiceSession = tokenRef.current;
      const baseDraft = draft ? `${draft} ` : '';
      rec.onresult = (ev) => {
        let spoken = '';
        for (let i = 0; i < ev.results.length; i += 1) {
          spoken += ev.results[i][0]?.transcript || '';
        }
        if (spoken.trim() && voiceSession === tokenRef.current) {
          setDraft(baseDraft + spoken.trim());
        }
      };
      rec.onerror = () => {
        setListeningVoice(false);
        speechRecRef.current = null;
        showToast('语音识别已结束，请检查麦克风权限');
      };
      rec.onend = () => {
        setListeningVoice(false);
        speechRecRef.current = null;
      };
      rec.start();
      speechRecRef.current = rec;
      setListeningVoice(true);
      showToast('🎙️ 正在听你说话，说完点一下红键停止');
    } catch {
      showToast('未能启动麦克风，请确认浏览器已授予录音权限');
    }
  };

  const handleSend = async (overrideText?: string, clearComposer = true) => {
    let text = (overrideText !== undefined ? overrideText : draft).trim();
    if (!text || sendingRef.current || !tokenRef.current) return;
    const session = tokenRef.current;
    const route = overrideText === undefined && !isProjectRequest(text) && actionsRef.current?.route(text);
    if (route === 'busy') return;
    if (route) {
      setDraft(''); setRetry(''); return;
    }
    if (overrideText === undefined) text = text.replace(/^\/\//, '');
    const original = draft;setRetry('');
    sendingRef.current = true;
    setSending(true);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
      if (!pending.current && clearComposer) {
        try { pending.current = JSON.parse(localStorage.getItem(STORAGE_PENDING_KEY) || 'null'); } catch { /* storage unavailable */ }
      }
      if (pending.current?.text !== text || !pending.current.id) {
        const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
        pending.current = { text, id };
      }
      if (clearComposer) {
        try { localStorage.setItem(STORAGE_PENDING_KEY, JSON.stringify(pending.current)); } catch { /* retry in memory */ }
      }
      const res = await apiFetch<{ ok: boolean; message?: string }>('/api/mobile/chat/send', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ text, requestId: pending.current.id })
      });
      if (session !== tokenRef.current) return;
      if (res.error && /^HTTP /.test(res.error)) throw new Error(res.error);
      pending.current = null;
      if (clearComposer) {
        try { localStorage.removeItem(STORAGE_PENDING_KEY); } catch { /* storage unavailable */ }
      }
      if (!res.ok) {
        if(clearComposer)setRetry(original);
        showToast(res.message || res.error || '发送失败，请重试');
        return;
      }
      if (clearComposer) setDraft(current => current === original ? '' : current);
      showToast('桌面端已接收');
      void loadBootstrap(true);
    } catch {
      if(session===tokenRef.current){if(clearComposer)setRetry(original);showToast('未确认送达，请先核对对话再重试')}
    } finally {
      clearTimeout(timeout);
      sendingRef.current = false;
      setSending(false);
    }
  };

  const handleApproveProject = async (forceDefault: boolean) => {
    const res = await apiFetch<{ ok: boolean; workflow?: WorkflowRunState }>(
      '/api/mobile/workflow/approve-project',
      { method: 'POST', body: JSON.stringify({ forceDefault }) }
    );
    if (res.workflow) {
      setData((prev) => ({ ...prev, workflow: res.workflow! }));
      showToast(forceDefault ? '已改放默认总控台' : '已确认项目归属');
    }
  };

  const handleApprovePlan = async (choice: 'A' | 'B' | 'C') => {
    const res = await apiFetch<{ ok: boolean; workflow?: WorkflowRunState }>(
      '/api/mobile/workflow/approve-plan',
      { method: 'POST', body: JSON.stringify({ choice }) }
    );
    if (res.workflow) {
      setData((prev) => ({ ...prev, workflow: res.workflow! }));
      showToast(`已批准方案 ${choice}，开始调度本地 CLI`);
    }
  };

  const handleCaptureSpace = async () => {
    if (capturingSpace) return;
    setCapturingSpace(true);
    try {
      const res = await apiFetch<{ ok: boolean; message?: string; spaces?: MobileSpaceItem[] }>(
        '/api/mobile/spaces/capture',
        { method: 'POST', body: JSON.stringify({}) }
      );
      if (Array.isArray(res.spaces)) {
        setData((prev) => ({ ...prev, spaces: res.spaces! }));
      }
      showToast(res.message || (res.ok ? '已捕获最新交互空间' : '暂未检测到打开的空间页面'));
    } finally {
      setCapturingSpace(false);
    }
  };

  const handleOpenDoc = async (doc: PublishedMdDocItem) => {
    setActiveDoc({ doc, content: '', loading: true });
    try {
      const res = await apiFetch<{ ok: boolean; content?: string }>(
        `/api/mobile/mddocs/${encodeURIComponent(doc.id)}`
      );
      setActiveDoc({
        doc,
        content: res.content || doc.excerpt || '（文档内容为空）',
        loading: false
      });
    } catch {
      setActiveDoc({ doc, content: doc.excerpt || '加载失败，请重试', loading: false });
    }
  };

  const handleAddQuestion = async () => {
    const q = newQuestionText.trim();
    if (!q || addingQuestion) return;
    setAddingQuestion(true);
    try {
      const res = await apiFetch<{ ok: boolean; openQuestions?: OpenQuestionItem[] }>(
        '/api/mobile/questions',
        { method: 'POST', body: JSON.stringify({ action: 'add', question: q }) }
      );
      if (res.openQuestions) {
        setData((prev) => ({ ...prev, openQuestions: res.openQuestions! }));
      }
      setNewQuestionText('');
      showToast('已加入未决议题池');
    } finally {
      setAddingQuestion(false);
    }
  };

  const handleMutateQuestion = async (action: 'resolve' | 'ask_muse', id: string) => {
    const res = await apiFetch<{ ok: boolean; openQuestions?: OpenQuestionItem[] }>(
      '/api/mobile/questions',
      { method: 'POST', body: JSON.stringify({ action, id }) }
    );
    if (res.openQuestions) {
      setData((prev) => ({ ...prev, openQuestions: res.openQuestions! }));
    }
    if (action === 'ask_muse') {
      setTab('chat');
      showToast('已发给 Muse 展开深度探讨');
    } else {
      showToast('已标记定论');
    }
  };

  const handleSwitchEndpoint = (targetBase: string) => {
    if (!targetBase || !token) return;
    const clean = targetBase.replace(/\/+$/, '');
    if (isNativeShell || serverBase) {
      localStorage.setItem(STORAGE_SERVER_BASE_KEY, clean);
      serverBaseRef.current = clean;
      setServerBase(clean);
      setServerInput(clean);
      showToast(isLanHostname(new URL(clean).hostname) ? '已无缝切换至局域网直连' : '已无缝切换至公网 HTTPS 通道');
      return;
    }
    window.location.href = `${clean}/m/#resume=${encodeURIComponent(token)}`;
  };

  const openQuestionsCount = useMemo(
    () => (data.openQuestions || []).filter((q) => q.status === 'open').length,
    [data.openQuestions]
  );

  const runningTasksCount = useMemo(
    () => (data.recentCliMessages || []).filter((m) => m.status === 'running').length,
    [data.recentCliMessages]
  );

  const busyOrgMembersCount = useMemo(
    () => (data.orgMembers || []).filter((m) => m.kind === 'cli' && m.status === 'busy').length,
    [data.orgMembers]
  );

  const handleLaunchGroupProposal = async (promptText: string) => {
    const clean = promptText.trim();
    if (!clean || proposingGroup) return;
    setProposingGroup(true);
    try {
      const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/propose', {
        method: 'POST',
        body: JSON.stringify({ taskPrompt: clean })
      });
      if (res.ok) {
        applyOrgPatch(res);
        showToast('已生成建群与成员确认卡');
      } else {
        showToast(res.error || '生成组队建议失败');
      }
    } finally {
      setProposingGroup(false);
    }
  };

  const handleToggleAutonomous = async () => {
    const nextVal = data.autonomousThinkingEnabled === false;
    const res = await apiFetch<{ enabled?: boolean }>('/api/mobile/muse/autonomous', {
      method: 'POST',
      body: JSON.stringify({ enabled: nextVal })
    });
    if (res.ok) {
      applyOrgPatch({ autonomousThinkingEnabled: nextVal });
      showToast(nextVal ? '已开启 Muse 自主思考' : '已暂停 Muse 自主思考');
    }
  };

  // ================= UNIFIED BACK STACK (ANDROID BACK + SWIPE-BACK + PWA POPSTATE) =================
  const handleBackNavigation = useCallback((): boolean => {
    if(photo){setPhoto('');return true}
    if(selection){selectText('');return true}
    if (showUpdateModal) {
      setShowUpdateModal(false);
      return true;
    }
    if (showQrScanner) {
      setShowQrScanner(false);
      return true;
    }
    if (showTopPlusMenu) {
      setShowTopPlusMenu(false);
      return true;
    }
    if (!token) return false;
    if (showPwaGuide) {
      setShowPwaGuide(false);
      return true;
    }
    if (activeSpace) {
      setActiveSpace(null);
      return true;
    }
    if (activeDoc) {
      setActiveDoc(null);
      return true;
    }
    if (tab === 'groups' && orgBackHandlerRef.current?.()) {
      return true;
    }
    if (tab !== 'groups') {
      setTab('groups');
      return true;
    }
    return false;
  }, [photo,selection,showUpdateModal,showQrScanner, showTopPlusMenu, token, showPwaGuide, activeSpace, activeDoc, tab]);

  const handleBackRef = useRef(handleBackNavigation);
  handleBackRef.current = handleBackNavigation;

  const canSwipeBack = Boolean(
    showUpdateModal ||
      showQrScanner ||
      (token &&
        (showPwaGuide ||
          Boolean(activeSpace) ||
          Boolean(activeDoc) ||
          (tab === 'groups' && orgHasSubView) ||
          tab !== 'groups'))
  );

  // Left-edge swipe-right back gesture (silky native feel on iOS IPA, Safari PWA, Android)
  const swipeBackState = useSwipeBack(canSwipeBack, handleBackNavigation);

  // Android native hardware/gesture Back Button interception via @capacitor/app
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    let disposed = false;
    let listenerHandle: { remove: () => Promise<void> } | null = null;
    void CapApp.addListener('backButton', () => {
      if (handleBackRef.current()) return;
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        if (tokenRef.current) {
          void CapApp.minimizeApp();
        } else {
          void CapApp.exitApp();
        }
      } else {
        lastBackPressRef.current = now;
        showToast('再按一次返回键回到桌面');
      }
    }).then((h) => {
      if (disposed) {
        void h.remove();
      } else {
        listenerHandle = h;
      }
    });
    return () => {
      disposed = true;
      if (listenerHandle) void listenerHandle.remove();
    };
  }, [showToast]);

  // Mobile Web / PWA Browser Back Button guard via History sentinel
  useEffect(() => {
    if (isNativeShell) return;
    if (canSwipeBack && !historySentinelPushedRef.current) {
      try {
        window.history.pushState({ musedeckSub: true }, '');
        historySentinelPushedRef.current = true;
      } catch {
        // ignore history errors
      }
    }
  }, [canSwipeBack, isNativeShell]);

  useEffect(() => {
    if (isNativeShell) return;
    const onPopState = () => {
      historySentinelPushedRef.current = false;
      handleBackRef.current();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isNativeShell]);

  // ================= UNPAIRED SCREEN (WECHAT MINIMALIST LOGIN) =================
  if (!token) {
    return (
      <div
        className="flex min-h-[100dvh] flex-col items-center justify-center bg-white px-6"
        style={{
          paddingTop: 'max(28px, env(safe-area-inset-top))',
          paddingBottom: 'max(28px, env(safe-area-inset-bottom))'
        }}
      >
        {toast && (
          <div className="pointer-events-none fixed left-1/2 top-14 z-[85] -translate-x-1/2 rounded-[6px] bg-[#4C4C4C]/95 px-4 py-2 text-[13px] font-medium text-white shadow-lg">
            {toast}
          </div>
        )}

        <div className="w-full max-w-sm">
          <div className="flex flex-col items-center text-center">
            <img
              src={isNativeShell ? './icon.png' : '/m/icon.png'}
              alt="MuseDeck"
              className="h-16 w-16 rounded-[14px] border border-[#E5E5E5] bg-[#191919] object-cover shadow-sm"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
            />
            <h1 className="mt-4 text-[21px] font-semibold tracking-tight text-[#191919]">
              MuseDeck
            </h1>
            <p className="mt-1 text-[13px] text-[#888888]">免 VPN 直连电脑端 · 多智能体群聊工作台</p>
          </div>

          {pairingBusy ? (
            <div className="mt-10 flex flex-col items-center gap-2.5 py-6 text-[13.5px] text-[#7F7F7F]">
              <Loader2 className="h-6 w-6 animate-spin text-indigo-600" />
              <span>正在安全验证配对凭证...</span>
            </div>
          ) : (
            <form onSubmit={(e) => void handlePinPair(e)} className="mt-8 space-y-4">
              {/* WeChat Signature Green Primary CTA */}
              <button
                type="button"
                onClick={() => {
                  setPairError('');
                  setShowQrScanner(true);
                }}
                className="flex w-full items-center justify-center gap-2 rounded-[8px] bg-indigo-600 py-3.5 text-[16px] font-medium text-white active:bg-indigo-700"
              >
                <QrCode className="h-5 w-5" />
                <span>扫一扫连接电脑端</span>
              </button>

              <div className="flex items-center gap-2.5 pt-2 text-[12px] text-[#B2B2B2]">
                <span className="h-[0.5px] flex-1 bg-[#E5E5E5]" />
                <span>或输入地址与配对码</span>
                <span className="h-[0.5px] flex-1 bg-[#E5E5E5]" />
              </div>

              {isNativeShell && (
                <div>
                  <label className="mb-1 block text-[12px] text-[#7F7F7F]">
                    电脑端地址（公网域名 / 局域网 IP / 配对链接）
                  </label>
                  <input
                    type="url"
                    value={serverInput}
                    onChange={(e) => setServerInput(e.target.value)}
                    placeholder="https://fmc-hub.xxxx.ts.net 或 http://192.168.1.5:18787"
                    className="w-full border-b border-[#E5E5E5] bg-transparent py-2.5 font-mono text-[13px] text-[#191919] placeholder-[#B2B2B2] outline-none focus:border-indigo-600"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-[12px] text-[#7F7F7F]">
                  6 位临时配对码 / 自定义固定码
                </label>
                <input
                  type="text"
                  autoComplete="one-time-code"
                  maxLength={32}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.slice(0, 32))}
                  placeholder="输入配对码"
                  className="w-full border-b border-[#E5E5E5] bg-transparent py-2.5 font-mono text-[18px] font-semibold tracking-[0.14em] text-[#191919] placeholder-[#B2B2B2] outline-none focus:border-indigo-600"
                />
              </div>

              <div>
                <label className="mb-1 block text-[12px] text-[#7F7F7F]">设备备注（可选）</label>
                <input
                  value={deviceNickname}
                  onChange={(e) => setDeviceNickname(e.target.value)}
                  placeholder="例如 我的手机 / 平板"
                  className="w-full border-b border-[#E5E5E5] bg-transparent py-2.5 text-[14px] text-[#191919] placeholder-[#B2B2B2] outline-none focus:border-indigo-600"
                />
              </div>

              {pairError && (
                <div className="flex items-start gap-2 rounded-[6px] bg-[#FA5151]/10 px-3 py-2 text-[12.5px] text-[#FA5151]">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{pairError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={pinInput.trim().length < 4 && !serverInput.includes('#pair=')}
                className="flex w-full items-center justify-center gap-2 rounded-[8px] bg-[#F2F2F2] py-3 text-[15px] font-medium text-[#191919] active:bg-[#E5E5E5] disabled:opacity-40"
              >
                <KeyRound className="h-4 w-4 text-indigo-600" />
                验证配对码登录
              </button>
            </form>
          )}
        </div>

        <MobileQrScannerModal
          open={showQrScanner}
          onClose={() => setShowQrScanner(false)}
          onDetected={(raw) => void handleQrDetected(raw)}
        />
        <SwipeBackIndicator state={swipeBackState} />
      </div>
    );
  }

  // ================= PAIRED MOBILE WORKBENCH =================
  const wf = data.workflow;


  const hideOuterChromeOnPhone = tab === 'groups' && orgInDetail;
  const filteredTasks=data.recentCliMessages.filter(m=>taskFilter==='全部'||m.status===(taskFilter==='运行中'?'running':'error'));
  const allOutputIds = useMemo(() => {
    const ids: string[] = [];
    for (const d of data.mdDocs || []) ids.push(`md:${d.id}`);
    for (const s of data.spaces || []) ids.push(`sp:${s.id}`);
    for (const p of data.podcasts || []) ids.push(`pod:${p.id}`);
    for (const q of data.openQuestions || []) {
      if (q.status === 'open') ids.push(`q:${q.id}`);
    }
    return ids;
  }, [data.mdDocs, data.spaces, data.podcasts, data.openQuestions]);

  const unreadOutputCount = useMemo(() => {
    const seen = new Set(seenOutputIds);
    return allOutputIds.filter((id) => !seen.has(id)).length;
  }, [allOutputIds, seenOutputIds]);

  useEffect(() => {
    if (tab !== 'docs' || allOutputIds.length === 0) return;
    setSeenOutputIds((prev) => {
      const set = new Set(prev);
      let changed = false;
      for (const id of allOutputIds) {
        if (!set.has(id)) {
          set.add(id);
          changed = true;
        }
      }
      if (!changed) return prev;
      const next = Array.from(set).slice(-300);
      try {
        localStorage.setItem('musedeck:mobile:seenOutputs:v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, [tab, allOutputIds]);

  const tabHeaderTitle =
    tab === 'groups'
      ? `MuseDeck${busyOrgMembersCount > 0 ? ` (${busyOrgMembersCount})` : ''}`
      : tab === 'chat'
        ? data.museLive.isBusy
          ? 'Muse 总管 (输入中...)'
          : 'Muse 总管'
        : tab === 'tasks'
          ? '总览'
          : tab === 'docs'
            ? '产出'
            : '我的';

  return (
    <div className="md-mobile-surface flex h-[100dvh] w-full max-w-[100vw] flex-col overflow-hidden">
      {photo && <button aria-label="关闭图片" className="fixed inset-0 z-[100] flex items-center justify-center bg-black/95" onClick={()=>setPhoto('')}><img src={photo} alt="大图" className="max-h-full max-w-full object-contain"/><span className="absolute right-6 top-12 text-2xl text-white">×</span></button>}
      {selection && <div className="fixed inset-0 z-[90] flex items-end bg-black/35 backdrop-blur-[2px]" onClick={()=>selectText('')}>
        <div className="md-bottom-sheet w-full p-5 pb-10">
          <p className="mb-4 line-clamp-2 text-sm text-[var(--text-muted)]">{selection}</p>
          <div className="flex gap-2">
            <button className="flex-1 rounded-xl bg-[var(--tint)] py-3 text-sm font-semibold text-[var(--accent)]" onClick={()=>{setDraft(v=>'【引用】'+selection.slice(0,240)+'\n'+v);setTimeout(()=>document.querySelector('textarea')?.focus(),50)}}>引用回复</button>
            <button className="flex-1 rounded-xl border border-[var(--border-default)] py-3 text-sm font-medium text-[var(--text-primary)]" onClick={async()=>{try{await navigator.clipboard.writeText(selection);showToast('已复制')}catch{showToast('当前环境无法复制')}}}>复制文字</button>
          </div>
        </div></div>}
      {/* Frosted Floating Toast Notification */}
      {toast && (
        <div className="pointer-events-none fixed left-1/2 top-14 z-[85] -translate-x-1/2 rounded-full border border-[var(--border-subtle)] bg-[var(--ink)]/92 px-4 py-2 text-[12.5px] font-medium text-[var(--bg-floating)] shadow-lg backdrop-blur-md">
          {toast}
        </div>
      )}

      {/* Kettu-style Frosted Top Bar (z-40 ensures '+' popover stays above chat messages) */}
      {tab !== 'console' && (
        <header
          className={`${
            hideOuterChromeOnPhone ? 'hidden lg:flex' : 'flex'
          } md-mobile-header relative z-40 shrink-0 items-center justify-between px-4 pb-2.5`}
          style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
        >
          <div className="flex min-w-0 items-center gap-2">
            {tab === 'chat' && resolvedMuseAvatarUrl && !museAvatarBroken && (
              <span className="h-6 w-6 shrink-0 overflow-hidden rounded-full ring-1 ring-[var(--border-default)]">
                {data.museAvatarKind === 'video' ? (
                  <video
                    src={resolvedMuseAvatarUrl}
                    autoPlay
                    loop
                    muted
                    playsInline
                    onError={() => setMuseAvatarBroken(true)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <img
                    src={resolvedMuseAvatarUrl}
                    alt="Muse"
                    onError={() => setMuseAvatarBroken(true)}
                    className="h-full w-full object-cover"
                  />
                )}
              </span>
            )}
            <span className="truncate text-[16.5px] font-semibold tracking-tight text-[var(--text-primary)]">
              {tabHeaderTitle}
            </span>
            <button
              type="button"
              onClick={() => setShowHostSwitcher(true)}
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition-opacity active:opacity-75 ${
                connState === 'online'
                  ? 'bg-[var(--tint)] text-[var(--accent)]'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
              }`}
              title="点击切换多台已配对电脑"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connState === 'online' ? 'bg-[var(--accent)]' : 'animate-pulse bg-amber-500'
                }`}
              />
              <span className="max-w-[78px] truncate">
                {data.endpoints?.desktopHost || (connState === 'online' ? (isLanNow ? '局域网' : '公网') : '重连')}
              </span>
              <ChevronDown className="h-3 w-3 opacity-75" />
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void loadBootstrap(true)}
              className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]"
              aria-label="刷新同步"
            >
              <RefreshCw className={`h-[18px] w-[18px] ${syncing ? 'animate-spin text-[var(--accent)]' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setShowTopPlusMenu((v) => !v)}
              className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]"
              aria-label="快捷操作"
            >
              <PlusCircle className="h-[20px] w-[20px] stroke-[1.8]" />
            </button>
          </div>

          {/* Kettu-style Floating Quick Action Popover */}
          {showTopPlusMenu && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setShowTopPlusMenu(false)}
              />
              <div className="absolute right-3 top-full z-50 mt-1.5 w-48 overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-floating)] p-1.5 text-[13.5px] text-[var(--text-primary)] shadow-popover">
                <button
                  type="button"
                  onClick={() => {
                    setShowTopPlusMenu(false);
                    setTab('groups');
                    setTimeout(() => orgExternalActionRef.current?.openNewGroup(), 50);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left active:bg-[var(--bg-subtle)]"
                >
                  <Users className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                  <span>发起项目群</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowTopPlusMenu(false);
                    setTab('groups');
                    setTimeout(() => orgExternalActionRef.current?.openNewDept(), 50);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left active:bg-[var(--bg-subtle)]"
                >
                  <Building2 className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  <span>创建部门群</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowTopPlusMenu(false);
                    setShowQrScanner(true);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left active:bg-[var(--bg-subtle)]"
                >
                  <QrCode className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  <span>扫一扫直连</span>
                </button>
                {!isStandalonePwa && !isNativeShell && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowTopPlusMenu(false);
                      setShowPwaGuide(true);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left active:bg-[var(--bg-subtle)]"
                  >
                    <Download className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                    <span>添加到桌面</span>
                  </button>
                )}
              </div>
            </>
          )}
        </header>
      )}

      {/* ================= TAB 0: ORG GROUPS & DEPARTMENTS & DMs ================= */}
      {tab === 'groups' && (
        <MobileOrgView
          orgGroups={data.orgGroups || []}
          orgMembers={data.orgMembers || []}
          orgDepartments={data.orgDepartments || []}
          orgMessages={data.orgMessages || []}
          orgSharedFiles={data.orgSharedFiles || []}
          orgPendingQuotaResumes={data.orgPendingQuotaResumes || []}
          orgTickets={data.orgTickets || []}
          engineHealth={data.engineHealth || []}
          orgSchedules={data.orgSchedules || []}
          orgTopicsByGroup={data.orgTopicsByGroup || {}}
          orgDiscussionSettingsByGroup={data.orgDiscussionSettingsByGroup || {}}
          orgActiveDiscussionsByGroup={data.orgActiveDiscussionsByGroup || {}}
          activeTasks={data.activeTasks || []}
          pendingInteractions={data.pendingInteractions || []}
          orgTeamworkWorkflowsByGroup={data.orgTeamworkWorkflowsByGroup || {}}
          orgTeamworkRunsByGroup={data.orgTeamworkRunsByGroup || {}}
          orgDecisionMode={data.orgDecisionMode || 'smart'}
          globalWorkflowPolicy={data.globalWorkflowPolicy}
          recentCliMessages={data.recentCliMessages || []}
          availableClis={data.availableClis || []}
          museAvatarUrl={museAvatarBroken ? '' : resolvedMuseAvatarUrl}
          museAvatarKind={data.museAvatarKind}
          museThreads={data.museThreads}
          showSystemMessagesInChat={data.showSystemMessagesInChat}
          resolveMediaUrl={resolveUrl}
          onPreviewPhoto={(src) => {
            window.open(src, '_blank', 'noopener,noreferrer');
          }}
          onOpenMainChat={() => {
            setSelectedGroupId('');
            setTab('chat');
          }}
          selectedGroupId={selectedGroupId}
          onSelectGroupId={setSelectedGroupId}
          apiFetch={apiFetch}
          onOrgPatch={applyOrgPatch}
          backHandlerRef={orgBackHandlerRef}
          externalActionRef={orgExternalActionRef}
          onSubDepthChange={setOrgHasSubView}
          onDetailOpenChange={setOrgInDetail}
          showToast={showToast}
        />
      )}

      {/* ================= TAB 1: WECHAT-STYLE MUSE 1V1 CHAT ================= */}
      {tab === 'chat' && (
        <div className="flex min-h-0 flex-1 flex-col bg-[#f4f5fa]">
          <div className="flex-1 space-y-3.5 overflow-y-auto px-3 py-3">
            {data.messages.length === 0 ? (
              <div className="mx-auto mt-10 max-w-xs rounded-[8px] bg-white/90 p-5 text-center">
                {resolvedMuseAvatarUrl && !museAvatarBroken ? (
                  <div className="mx-auto h-14 w-14 overflow-hidden rounded-2xl ring-1 ring-black/10">
                    {data.museAvatarKind === 'video' ? (
                      <video
                        src={resolvedMuseAvatarUrl}
                        autoPlay
                        loop
                        muted
                        playsInline
                        onError={() => setMuseAvatarBroken(true)}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <img
                        src={resolvedMuseAvatarUrl}
                        alt="Muse"
                        onError={() => setMuseAvatarBroken(true)}
                        className="h-full w-full object-cover"
                      />
                    )}
                  </div>
                ) : (
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[10px] bg-indigo-600/12 text-indigo-600">
                    <Sparkles className="h-5 w-5" />
                  </div>
                )}
                <div className="mt-2.5 text-[15px] font-semibold text-[#191919]">
                  今天想完成什么？
                </div>
                <p className="mt-1 text-[12.5px] leading-relaxed text-[#7F7F7F]">
                  告诉我你的目标，或从下方开始。更改项目和设置前，我会先请你确认。
                </p>
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  {['导入本地项目', '规划组织', '使用说明'].map(label =>
                    <button type="button" key={label} className="rounded-full bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-700"
                      onClick={() => actionsRef.current?.route(label)}>{label}</button>)}
                </div>
              </div>
            ) : (
              turn.messages.map((m, idx) => {
                const isUser = m.role === 'user';
                const displayText = isUser ? cleanUserText(m.text) : turn.body[idx];
                if (
                  !displayText && !m.hasInteractiveCard &&
                  !m.spaceCard &&
                  !m.mdCard &&
                  !m.podcastCard && !m.videos?.length &&
                  !(m.images && m.images.length > 0) &&
                  !(m.audios && m.audios.length > 0) &&
                  !(m.actions && m.actions.length > 0)
                ) {
                  return null;
                }
                if (isProtocolNoise(m.text)) {
                  const expanded = Boolean(expandedProtocols[idx]);
                  return (
                    <div key={idx} className="flex justify-center">
                      <div className="w-full max-w-[92%] rounded-[6px] bg-black/[0.05] px-3 py-1.5 text-[11.5px] text-[#7F7F7F]">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedProtocols((p) => ({ ...p, [idx]: !p[idx] }))
                          }
                          className="flex w-full items-center justify-between gap-2 text-left"
                        >
                          <span className="truncate font-medium">
                            系统同步 / 执行回执（点击展开）
                          </span>
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                          )}
                        </button>
                        {expanded && (
                          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap border-t border-black/10 pt-2 font-mono text-[11px] text-[#555555]">
                            {m.text}
                          </pre>
                        )}
                      </div>
                    </div>
                  );
                }

                const cardReply = isCardReply(m);
                const bare = cardReply && !displayText;
                const attached = bare && lastVisibleMuse === idx - 1 && (!m.time || turn.messages[idx-1]?.time === m.time);
                if (!isUser) lastVisibleMuse = idx;
                const matchedSpace = m.spaceCard && matchMuseTitle(data.spaces,m.spaceCard.title);
                const matchedDoc = m.mdCard && matchMuseTitle(data.mdDocs,m.mdCard.title);
                const podcastsList = data.podcasts || [];
                const matchedPodcast = m.podcastCard && ((m.podcastCard.podcastId ? podcastsList.find(p=>p.id===m.podcastCard?.podcastId):undefined)||matchMuseTitle(podcastsList,m.podcastCard.title));

                return (
                  <div key={idx} data-reply-attached={attached ? '' : undefined} className={attached ? '!mt-2' : 'space-y-1'}>
                    {!attached && m.time && (
                      <div className="flex justify-center py-0.5">
                        <span className="text-[11px] text-[#999999] tabular-nums">{m.time}</span>
                      </div>
                    )}
                    <div className={`flex items-start gap-2.5 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
                      {/* Retain the avatar column for consecutive attachments. */}
                      {attached ? <span aria-hidden className="w-10 shrink-0" /> : isUser ? (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[6px] bg-[#191919] text-[13px] font-semibold text-white">
                          你
                        </div>
                      ) : resolvedMuseAvatarUrl && !museAvatarBroken ? (
                        data.museAvatarKind === 'video' ? (
                          <video
                            src={resolvedMuseAvatarUrl}
                            autoPlay
                            loop
                            muted
                            playsInline
                            onError={() => setMuseAvatarBroken(true)}
                            className="h-10 w-10 shrink-0 rounded-xl object-cover bg-white ring-1 ring-black/[0.06]"
                          />
                        ) : (
                          <img
                            src={resolvedMuseAvatarUrl}
                            alt="Muse"
                            onError={() => setMuseAvatarBroken(true)}
                            className="h-10 w-10 shrink-0 rounded-xl object-cover bg-white ring-1 ring-black/[0.06]"
                          />
                        )
                      ) : (
                        <span className="md-mobile-avatar"><Sparkles size={20}/></span>
                      )}

                      <div className={`relative min-w-0 max-w-[82%] ${cardReply ? 'w-full' : ''} ${isUser ? 'items-end' : 'items-start'}`}>
                        {/* Bubble Tail */}
                        {!bare && <span
                          className={`pointer-events-none absolute top-[12px] h-2.5 w-2.5 rotate-45 ${
                            isUser ? '-right-[4px] bg-[#dedfff]' : '-left-[4px] bg-white'
                          }`}
                        />}
                        <div
                          className={cardReply ? 'w-full [&>*:first-child]:mt-0' : `relative rounded-[6px] px-3 py-2.5 text-[#191919] ${
                            isUser ? 'bg-[#dedfff]' : 'bg-white'
                          }`}
                        >
                      {displayText && <div className={cardReply ? 'relative rounded-[6px] bg-white px-3 py-2.5 text-[#191919]' : undefined} onTouchStart={()=>{clearHold();hold.current=window.setTimeout(()=>selectText(displayText),550)}} onTouchMove={clearHold} onTouchEnd={clearHold} onTouchCancel={clearHold} onContextMenu={e=>{e.preventDefault();selectText(displayText)}}>
                        <ChatRichBody text={displayText} isUser={isUser} /></div>}

                      {/* Inline Images */}
                      {m.images && m.images.length > 0 && (
                        <div className="mt-2 space-y-2">
                          {m.images.map((im, iIdx) => {
                            const imgKey = `${idx}-${iIdx}-${im.src}`;
                            const retryN = imgRetrySeed[imgKey] || 0;
                            const baseMedia = resolveMediaUrl(im.src);
                            const finalSrc =
                              retryN > 0 && baseMedia && !baseMedia.startsWith('data:')
                                ? `${baseMedia}${baseMedia.includes('?') ? '&' : '?'}_r=${retryN}`
                                : baseMedia;
                            const isBroken = Boolean(failedImgKeys[imgKey]) || !finalSrc;
                            if (isBroken) {
                              return (
                                <button
                                  key={iIdx}
                                  type="button"
                                  onClick={() => {
                                    setFailedImgKeys((p) => {
                                      const n = { ...p };
                                      delete n[imgKey];
                                      return n;
                                    });
                                    setImgRetrySeed((p) => ({ ...p, [imgKey]: (p[imgKey] || 0) + 1 }));
                                  }}
                                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#d4d4d8] bg-[#fafafa] px-3 py-5 text-[12px] text-[#71717a]"
                                >
                                  <RefreshCw className="h-3.5 w-3.5" />
                                  配图加载失败，点击重新加载
                                </button>
                              );
                            }
                            return (
                              <a
                                key={iIdx}
                                href={finalSrc}
                                onClick={(e) => {
                                  e.preventDefault();
                                  setPhoto(finalSrc);
                                }}
                                className="block overflow-hidden rounded-xl border border-[#eaecef]"
                              >
                                <img
                                  src={finalSrc}
                                  alt={im.alt || '配图'}
                                  loading="lazy"
                                  onError={() =>
                                    setFailedImgKeys((p) => ({ ...p, [imgKey]: true }))
                                  }
                                  className="max-h-64 w-full object-contain bg-[#fafafa]"
                                />
                              </a>
                            );
                          })}
                        </div>
                      )}

                      {/* Inline Videos */}
                      {m.videos && m.videos.length > 0 && (
                        <div className="mt-2 space-y-2">
                          {m.videos.map((vi, vIdx) => {
                            const vidSrc = resolveMediaUrl(vi.src);
                            if (!vidSrc) return null;
                            return (
                              <video
                                key={vIdx}
                                src={vidSrc}
                                poster={vi.poster ? resolveMediaUrl(vi.poster) : undefined}
                                controls
                                playsInline
                                preload="metadata"
                                className="max-h-64 w-full overflow-hidden rounded-xl border border-[#eaecef] bg-black"
                              />
                            );
                          })}
                        </div>
                      )}

                      {/* Inline Interactive Space Card */}
                      {m.spaceCard && (
                        <button
                          type="button"
                          onClick={async () => {
                            if (matchedSpace) {
                              setActiveSpace(matchedSpace);
                              return;
                            }
                            showToast('正在从电脑端自动捕获交互空间...');
                            try {
                              const res = await apiFetch<{
                                ok?: boolean;
                                message?: string;
                                mobileSpace?: MobileSpaceItem | null;
                                spaces?: MobileSpaceItem[];
                              }>('/api/mobile/spaces/capture', {
                                method: 'POST',
                                body: JSON.stringify({
                                  domId: m.spaceCard!.id,
                                  title: m.spaceCard!.title,
                                  pinToSidebar: false
                                })
                              });
                              if (Array.isArray(res.spaces)) {
                                setData((prev) => {
                                  const next = { ...prev, spaces: res.spaces! };
                                  persistCache(next);
                                  return next;
                                });
                              }
                              if (res.ok && res.mobileSpace) {
                                setActiveSpace(res.mobileSpace);
                              } else {
                                showToast(res.message || '暂未捕获到该空间，请先在电脑端打开一次');
                              }
                            } catch {
                              showToast('捕获空间失败，请检查网络连接');
                            }
                          }}
                          className="mt-2.5 flex w-full items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-indigo-50 px-3 py-2.5 text-left first:mt-0 active:bg-indigo-100"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-[#576B95]">
                              <Sparkles className="h-3.5 w-3.5" />
                              交互式 HTML 空间
                            </div>
                            <div className="line-clamp-3 text-[13.5px] font-semibold text-[#191919] [overflow-wrap:anywhere]">
                              {matchedSpace?.title || m.spaceCard.title}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-[5px] bg-indigo-600 px-2.5 py-1 text-[11.5px] font-medium text-white">
                            {matchedSpace ? '全屏打开' : '打开'}
                          </span>
                        </button>
                      )}

                      {/* Inline MD Document Card */}
                      {m.mdCard && (
                        <button
                          type="button"
                          onClick={async () => {
                            if (matchedDoc) {
                              void handleOpenDoc(matchedDoc);
                              return;
                            }
                            const placeholderDoc: PublishedMdDocItem = {
                              id: `capturing-${m.mdCard!.id}`,
                              title: m.mdCard!.title,
                              summary: '',
                              excerpt: '',
                              mdPath: '',
                              source: 'muse_capture',
                              createdAt: new Date().toISOString()
                            };
                            setActiveDoc({ doc: placeholderDoc, content: '', loading: true });
                            try {
                              const res = await apiFetch<{
                                ok?: boolean;
                                message?: string;
                                doc?: PublishedMdDocItem;
                                content?: string;
                                mdDocs?: PublishedMdDocItem[];
                              }>('/api/mobile/mddocs/capture', {
                                method: 'POST',
                                body: JSON.stringify({
                                  domId: m.mdCard!.id,
                                  title: m.mdCard!.title,
                                  pinToSidebar: false
                                })
                              });
                              if (Array.isArray(res.mdDocs)) {
                                setData((prev) => {
                                  const next = { ...prev, mdDocs: res.mdDocs! };
                                  persistCache(next);
                                  return next;
                                });
                              }
                              if (res.ok && res.doc && typeof res.content === 'string') {
                                setActiveDoc({ doc: res.doc, content: res.content, loading: false });
                                showToast(res.message || '已收录并打开文档');
                              } else {
                                setActiveDoc(null);
                                showToast(res.message || '暂未捕获到该 MD 正文，请稍后重试');
                              }
                            } catch {
                              setActiveDoc(null);
                              showToast('捕获文档失败，请检查网络连接');
                            }
                          }}
                          className="mt-2.5 flex w-full items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-indigo-50 px-3 py-2.5 text-left first:mt-0 active:bg-indigo-100"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-indigo-600">
                              <FileText className="h-3.5 w-3.5" />
                              Markdown 文档
                            </div>
                            <div className="line-clamp-3 text-[13.5px] font-semibold text-[#191919] [overflow-wrap:anywhere]">
                              {matchedDoc?.title || m.mdCard.title}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-[5px] bg-indigo-600 px-2.5 py-1 text-[11.5px] font-medium text-white">
                            阅读
                          </span>
                        </button>
                      )}

                      {/* Inline Podcast Audio Player Card */}
                      {m.podcastCard && (
                        <div className={displayText ? 'mt-2.5' : ''}>
                          <PodcastPlayerCard
                            compact
                            title={matchedPodcast?.title || m.podcastCard.title}
                            subtitle={matchedPodcast?.subtitle || m.podcastCard.subtitle || '播客'}
                            durationText={matchedPodcast?.durationText || m.podcastCard.durationText}
                            coverUrl={
                              matchedPodcast?.coverUrl
                                ? resolveMediaUrl(matchedPodcast.coverUrl)
                                : m.podcastCard.coverUrl
                                  ? resolveMediaUrl(m.podcastCard.coverUrl)
                                  : undefined
                            }
                            audioUrl={
                              matchedPodcast?.relativeUrl
                                ? resolveMediaUrl(matchedPodcast.relativeUrl)
                                : m.podcastCard.audioUrl
                                  ? resolveMediaUrl(m.podcastCard.audioUrl)
                                  : undefined
                            }
                            pinnedToSidebar={matchedPodcast?.pinnedToSidebar}
                            onTogglePin={
                              matchedPodcast
                                ? async () => {
                                    const nextPin = matchedPodcast.pinnedToSidebar === false;
                                    const res = await apiFetch<{
                                      ok?: boolean;
                                      podcasts?: MobilePodcastItem[];
                                    }>('/api/mobile/artifacts/pin', {
                                      method: 'POST',
                                      body: JSON.stringify({
                                        kind: 'podcast',
                                        id: matchedPodcast.id,
                                        pinned: nextPin
                                      })
                                    });
                                    if (Array.isArray(res.podcasts)) {
                                      setData((prev) => {
                                        const next = { ...prev, podcasts: res.podcasts! };
                                        persistCache(next);
                                        return next;
                                      });
                                    }
                                    showToast(nextPin ? '已加入电脑右侧常驻' : '已取消右侧常驻');
                                  }
                                : undefined
                            }
                            onCaptureAudio={async () => {
                              try {
                                const json = await apiFetch<{
                                  ok?: boolean;
                                  message?: string;
                                  podcast?: { id?: string; key?: string; coverPath?: string };
                                  podcasts?: MobilePodcastItem[];
                                }>('/api/mobile/podcasts/capture', {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    domId: m.podcastCard!.id,
                                    title: m.podcastCard!.title,
                                    coverUrl: m.podcastCard!.coverUrl,
                                    durationText: m.podcastCard!.durationText,
                                    pinToSidebar: false
                                  })
                                });
                                if (Array.isArray(json.podcasts)) {
                                  setData((prev) => {
                                    const next = { ...prev, podcasts: json.podcasts! };
                                    persistCache(next);
                                    return next;
                                  });
                                }
                                if (json.ok && json.podcast?.id && json.podcast?.key) {
                                  return {
                                    ok: true,
                                    audioUrl: resolveMediaUrl(
                                      `/p/${encodeURIComponent(json.podcast.id)}?k=${encodeURIComponent(json.podcast.key)}`
                                    ),
                                    coverUrl: json.podcast.coverPath
                                      ? resolveMediaUrl(
                                          `/p/${encodeURIComponent(json.podcast.id)}/cover?k=${encodeURIComponent(json.podcast.key)}`
                                        )
                                      : undefined,
                                    message: json.message
                                  };
                                }
                                return { ok: false, message: json.message || '暂未能捕获播客音频' };
                              } catch {
                                return { ok: false, message: '网络异常，捕获失败' };
                              }
                            }}
                          />
                        </div>
                      )}

                      {!m.podcastCard && m.audios && m.audios.length > 0 && (
                        <div className="mt-2 space-y-2">
                          {m.audios.map((au, aIdx) => (
                            <PodcastPlayerCard
                              key={aIdx}
                              compact
                              title="Muse 音频简报"
                              subtitle="播客"
                              audioUrl={resolveMediaUrl(au.src)}
                            />
                          ))}
                        </div>
                      )}

                      {!isUser && m.hasInteractiveCard && !m.spaceCard && !m.mdCard && !m.podcastCard && (
                        <a className="mt-2 block rounded-xl border border-indigo-200 px-3 py-2 text-sm text-indigo-700"
                          href={/^https?:\/\//i.test(data.museWebOrigin || '') ? data.museWebOrigin : 'https://muse.ai/'}
                          target="_blank" rel="noopener noreferrer">在 Muse 网页中查看</a>
                      )}
                      {!isUser&&m.actions?.length ? <ReplyControls actions={m.actions} media={resolveMediaUrl}
                        click={async id=>{
                          const json=await apiFetch<{ok:boolean;message?:string}>('/api/mobile/chat/action',{method:'POST',body:JSON.stringify({actionId:id})});
                          await loadBootstrap(true);
                          return json;
                        }} send={text=>handleSend(text,false)}/> : null}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}

            <TextQuestions key={turn.key} questions={turn.questions} busy={sending} send={text=>handleSend(text,false)} />
            {/* Inline Workflow Approval Cards */}
            {wf && wf.phase === 'awaiting_project_approval' && wf.pendingProjectProposal && (
              <div className="rounded-2xl border border-[#18181b] bg-white p-4 shadow-sm">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#111827]">
                  <Sparkles className="h-4 w-4 text-emerald-600" />
                  确认项目归属
                </div>
                <div className="mt-1.5 text-[13.5px] font-semibold text-[#111827]">
                  {wf.pendingProjectProposal.action === 'create_new' ? '新建项目：' : '归入已有项目：'}
                  《{wf.pendingProjectProposal.projectName}》
                </div>
                {wf.pendingProjectProposal.reason && (
                  <p className="mt-1 text-[12.5px] leading-relaxed text-[#52525b]">
                    {wf.pendingProjectProposal.reason}
                  </p>
                )}
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleApproveProject(false)}
                    className="rounded-xl bg-[#18181b] py-2.5 text-[13px] font-semibold text-white active:bg-[#27272a]"
                  >
                    A. 确认此项目
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApproveProject(true)}
                    className="rounded-xl border border-[#e4e4e7] bg-[#fafafa] py-2.5 text-[13px] font-medium text-[#111827] active:bg-[#f1f1f3]"
                  >
                    B. 放默认总控台
                  </button>
                </div>
              </div>
            )}

            {wf && wf.phase === 'awaiting_plan_approval' && wf.pendingPlan && (
              <div className="rounded-2xl border border-[#18181b] bg-white p-4 shadow-sm">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#111827]">
                  <Sparkles className="h-4 w-4 text-indigo-600" />
                  开工前方案审批（三选一）
                </div>
                <div className="mt-2 whitespace-pre-wrap rounded-xl bg-[#fafafa] p-3 text-[12.5px] leading-relaxed text-[#27272a]">
                  {wf.pendingPlan}
                </div>
                <div className="mt-3 space-y-2">
                  <button
                    type="button"
                    onClick={() => void handleApprovePlan('A')}
                    className="w-full rounded-xl bg-[#18181b] px-3 py-2.5 text-left text-[12.5px] font-medium text-white active:bg-[#27272a]"
                  >
                    <strong>A. Muse 推荐：</strong>
                    {wf.pendingPlanOptions?.optionA || '按 Muse 推荐最优模型分工开工'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApprovePlan('B')}
                    className="w-full rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-2.5 text-left text-[12.5px] font-medium text-[#111827] active:bg-[#f1f1f3]"
                  >
                    <strong>B. 固定分组：</strong>
                    {wf.pendingPlanOptions?.optionB || '按匹配固定分组执行'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApprovePlan('C')}
                    className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3 py-2.5 text-left text-[12.5px] font-medium text-[#52525b] active:bg-[#f4f4f5]"
                  >
                    <strong>C. 当前预设：</strong>
                    {wf.pendingPlanOptions?.optionC || '沿用当前激活预设开工'}
                  </button>
                </div>
              </div>
            )}

            {wf && wf.phase === 'awaiting_user' && (
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-3.5">
                <div className="text-[12.5px] font-semibold text-emerald-900">
                  🎉 本地任务已完工，等待验收
                </div>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch('/api/mobile/workflow/approve', { method: 'POST', body: '{}' });
                      showToast('已验收结项');
                      void loadBootstrap(false);
                    }}
                    className="flex-1 rounded-xl bg-emerald-700 py-2 text-[12.5px] font-semibold text-white"
                  >
                    A. 满意结项
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch('/api/mobile/workflow/reset', { method: 'POST', body: '{}' });
                      void loadBootstrap(false);
                    }}
                    className="rounded-xl border border-emerald-300 bg-white px-3 py-2 text-[12px] font-medium text-emerald-800"
                  >
                    重置状态
                  </button>
                </div>
              </div>
            )}

            {(data.activity || data.museLive.isBusy) && (() => {
              const tr = data.activity;
              const isLive = Boolean(tr?.active || data.museLive.isBusy);
              const steps = tr?.steps || [
                {
                  id: 'live-fallback',
                  kind: 'muse_think' as const,
                  label: data.museLive.statusText || 'Muse 正在深度思考中...',
                  status: 'running' as const,
                  startedAt: new Date().toISOString()
                }
              ];
              return (
                <div className="overflow-hidden rounded-2xl border border-[#e5e7eb] bg-white">
                  <button
                    type="button"
                    onClick={() => setActivityExpanded((v) => !v)}
                    className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {isLive ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#18181b]" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      )}
                      <span className="truncate text-[12.5px] font-medium text-[#111827]">
                        {isLive
                          ? tr?.headline || data.museLive.statusText || 'Muse 正在思考与调度...'
                          : `已完成思考与调度（${steps.length} 步）`}
                      </span>
                    </div>
                    {activityExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#71717a]" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#71717a]" />
                    )}
                  </button>
                  {activityExpanded && (
                    <div className="border-t border-[#f1f1f3] bg-[#fafafa] px-4 py-2.5">
                      <div className="space-y-2 border-l border-[#e4e4e7] pl-3">
                        {steps.map((st) => (
                          <div key={st.id} className="relative text-[12px] leading-snug">
                            <span
                              className={`absolute -left-[16px] top-[5px] h-2 w-2 rounded-full ring-2 ring-[#fafafa] ${
                                st.status === 'running'
                                  ? 'animate-pulse bg-[#18181b]'
                                  : st.status === 'warn'
                                    ? 'bg-amber-500'
                                    : 'bg-emerald-500'
                              }`}
                            />
                            <div
                              className={
                                st.status === 'running' ? 'font-medium text-[#111827]' : 'text-[#52525b]'
                              }
                            >
                              {st.label}
                            </div>
                            {st.detail && (
                              <div className="mt-0.5 truncate text-[11px] text-[#8a8f98]">{st.detail}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
            {data.pendingMuseProposal && (
              <MobileRosterCard
                proposal={data.pendingMuseProposal}
                orgGroups={data.orgGroups || []}
                orgMembers={data.orgMembers || []}
                orgDepartments={data.orgDepartments || []}
                availableClis={data.availableClis || []}
                apiFetch={apiFetch}
                onOrgPatch={applyOrgPatch}
                onConfirmed={(grp) => {
                  setDraft('');
                  setSelectedGroupId(grp.id);
                  setTab('groups');
                }}
                showToast={showToast}
              />
            )}
            {mobileDecisionCards.length > 0 && (
              <div className="my-2">
                <DecisionCardDeck
                  compact
                  cards={mobileDecisionCards}
                  onDecide={async (cardId, optionId) => {
                    try {
                      await apiFetch(`/api/mobile/decisions/${encodeURIComponent(cardId)}/decide`, {
                        method: 'POST',
                        body: JSON.stringify({ optionId })
                      });
                      setMobileDecisionCards((prev) => prev.filter((c) => c.id !== cardId));
                      showToast('已提交决策拍板');
                    } catch {
                      showToast('提交决策失败，请稍后重试');
                    }
                  }}
                  onDismiss={async (cardId) => {
                    try {
                      await apiFetch(`/api/mobile/decisions/${encodeURIComponent(cardId)}/dismiss`, {
                        method: 'POST'
                      });
                    } catch {
                      // ignore
                    }
                    setMobileDecisionCards((prev) => prev.filter((c) => c.id !== cardId));
                  }}
                />
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <MuseActions key={serverBase+token} ref={actionsRef} request={callActions} openGroup={openActionGroup} />
          {/* Kettu-style Elevated Composer Bar + NextSteps Chips */}
          <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-desk)] px-3 pt-2 pb-2.5">
            {retry && retry === draft && (
              <button
                type="button"
                data-tone="warning"
                className="mb-2 w-full rounded-xl border p-2 text-xs"
                onClick={() => void handleSend()}
              >
                未确认送达，核对后点此重试
              </button>
            )}
            {(() => {
              const lastMuse = [...data.messages].reverse().find((m) => m.role === 'muse' && m.text);
              if (!lastMuse || data.museLive.isBusy) return null;
              const parsed = splitNext(lastMuse.text || '');
              if (parsed.suggestions.length === 0) return null;
              return (
                <div className="mb-1.5 overflow-x-auto pb-0.5">
                  <NextSteps
                    suggestions={parsed.suggestions}
                    context={parsed.body}
                    fill={(text) => setDraft(text)}
                  />
                </div>
              );
            })()}
            <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5">
              <button
                type="button"
                onClick={() => void handleToggleAutonomous()}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  data.autonomousThinkingEnabled !== false
                    ? 'bg-[var(--tint)] text-[var(--accent)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                }`}
              >
                <Lightbulb className="h-3 w-3" />
                <span>自主思考：{data.autonomousThinkingEnabled !== false ? '开' : '关'}</span>
              </button>
              <button
                type="button"
                disabled={!draft.trim() || proposingGroup}
                onClick={() => void handleLaunchGroupProposal(draft)}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] active:opacity-80 disabled:opacity-40"
              >
                {proposingGroup ? <Loader2 className="h-3 w-3 animate-spin" /> : <Users className="h-3 w-3" />}
                一键建群组队
              </button>
            </div>
            {listeningVoice && (
              <div className="mb-1.5 flex items-center justify-between rounded-xl bg-red-500/10 px-3 py-1.5 text-[12px] text-red-600 dark:text-red-400">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
                  正在听你说话并实时转文字...
                </span>
                <button
                  type="button"
                  onClick={handleToggleMobileVoice}
                  className="rounded-lg bg-red-500 px-2 py-0.5 text-[11px] font-medium text-white"
                >
                  停止
                </button>
              </div>
            )}
            <div className="md-mobile-composer flex items-end gap-1.5 p-1.5">
              <button
                type="button"
                onClick={handleToggleMobileVoice}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
                  listeningVoice
                    ? 'bg-red-500 text-white'
                    : 'text-[var(--text-secondary)] active:bg-[var(--bg-subtle)]'
                }`}
                aria-label="语音输入"
              >
                {listeningVoice ? <Square className="h-3.5 w-3.5 fill-current" /> : <Mic className="h-4.5 w-4.5" />}
              </button>
              <textarea
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="给 Muse 总管发消息..."
                className="max-h-28 min-h-[36px] flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[15px] leading-snug text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
              <button
                type="button"
                disabled={!draft.trim() || sending}
                onClick={() => void handleSend()}
                className="flex h-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] px-3.5 text-[13.5px] font-semibold text-white transition-opacity active:opacity-85 disabled:opacity-35"
                aria-label="发送"
              >
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4 stroke-[2.4]" />}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 4: OUTPUTS (DOCS / SPACES / PODCASTS / QUESTIONS) ================= */}
      {tab === 'docs' && (
        <div className="flex shrink-0 items-center justify-around gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-floating)] px-2 py-2">
          {(['md', 'spaces', 'podcasts', 'questions'] as const).map((key, i) => (
            <button
              key={key}
              type="button"
              onClick={() => setDocsSubTab(key)}
              className={`rounded-xl px-3 py-1.5 text-[13px] transition-colors ${
                docsSubTab === key
                  ? 'bg-[var(--tint)] font-semibold text-[var(--accent)]'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              {['文档', '空间', '播客', '议题'][i]}
            </button>
          ))}
        </div>
      )}
      {tab==='docs' && docsSubTab==='spaces' && (
        <div className="flex-1 overflow-y-auto px-4 py-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[16px] font-bold text-[#111827]">交互式 HTML 空间</h2>
              <p className="text-[11.5px] text-[#71717a]">点击全屏打开 · 100% 保留原生交互按钮与筛选</p>
            </div>
            <button
              type="button"
              disabled={capturingSpace}
              onClick={() => void handleCaptureSpace()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-[6px] bg-indigo-600 px-3 py-2 text-[12.5px] font-medium text-white active:bg-indigo-700 disabled:opacity-50"
            >
              {capturingSpace ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              捕获最新空间
            </button>
          </div>

          {data.spaces.length === 0 ? (
            <div className="mt-8 rounded-2xl border border-dashed border-[#d4d4d8] bg-white p-6 text-center">
              <Layers className="mx-auto h-7 w-7 text-[#a1a1aa]" />
              <div className="mt-2 text-[13.5px] font-semibold text-[#111827]">暂无已托管的交互空间</div>
              <p className="mt-1 text-[12px] text-[#71717a]">
                当 Muse 生成「空间」页面后，可点右上角「捕获最新空间」或在电脑端导出 HTML，自动同步到这里。
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {data.spaces.map((sp) => (
                <button
                  key={sp.id}
                  type="button"
                  onClick={() => setActiveSpace(sp)}
                  className="block w-full overflow-hidden rounded-2xl border border-[#eaecef] bg-white text-left shadow-[0_1px_2px_rgba(0,0,0,0.03)] active:scale-[0.99]"
                >
                  {sp.previewUrl && (
                    <img
                      src={resolveMediaUrl(sp.previewUrl)}
                      alt={sp.title}
                      loading="lazy"
                      className="h-36 w-full border-b border-[#f1f1f3] object-cover object-top bg-[#fafafa]"
                    />
                  )}
                  <div className="p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-[14.5px] font-semibold text-[#111827]">{sp.title}</div>
                      <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-700">
                        可交互
                      </span>
                    </div>
                    {sp.summary && (
                      <p className="mt-1 line-clamp-2 text-[12px] text-[#71717a]">{sp.summary}</p>
                    )}
                    <div className="mt-2 text-[11px] text-[#a1a1aa]">
                      {new Date(sp.createdAt).toLocaleString('zh-CN')}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 3: MD DOCS & OPEN QUESTIONS ================= */}
      {tab === 'docs' && docsSubTab!=='spaces' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 overflow-y-auto px-4 py-3.5">
            {docsSubTab === 'podcasts' ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[14px] font-semibold text-[#111827]">Muse 音频播客</div>
                    <div className="text-[11px] text-[#71717a]">支持锁屏续播、15 秒快进退与倍速调节</div>
                  </div>
                  <button
                    type="button"
                    disabled={capturingPodcast}
                    onClick={async () => {
                      setCapturingPodcast(true);
                      try {
                        const json = await apiFetch<{
                          ok?: boolean;
                          message?: string;
                          podcasts?: MobilePodcastItem[];
                        }>('/api/mobile/podcasts/capture', {
                          method: 'POST',
                          body: JSON.stringify({})
                        });
                        if (Array.isArray(json.podcasts)) {
                          setData((prev) => {
                            const next = { ...prev, podcasts: json.podcasts! };
                            persistCache(next);
                            return next;
                          });
                        }
                        if (json.message) showToast(json.message);
                      } finally {
                        setCapturingPodcast(false);
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-indigo-600 px-3 py-1.5 text-[12px] font-medium text-white active:bg-indigo-700 disabled:opacity-50"
                  >
                    {capturingPodcast ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Headphones className="h-3.5 w-3.5" />
                    )}
                    捕获最新播客
                  </button>
                </div>

                {(data.podcasts || []).length === 0 ? (
                  <div className="mt-6 rounded-2xl border border-dashed border-[#d4d4d8] bg-white p-6 text-center">
                    <Headphones className="mx-auto h-7 w-7 text-[#a1a1aa]" />
                    <div className="mt-2 text-[13.5px] font-semibold text-[#111827]">
                      暂无已收录的播客音频
                    </div>
                    <p className="mt-1 text-[12px] text-[#71717a]">
                      Muse 生成播客音频后会自动收录于此，也可以点右上角「捕获最新播客」立即同步到手机随时听。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {(data.podcasts || []).map((pod) => (
                      <PodcastPlayerCard
                        key={pod.id}
                        compact
                        title={pod.title}
                        subtitle={pod.subtitle || '播客'}
                        durationText={pod.durationText}
                        coverUrl={pod.coverUrl ? resolveMediaUrl(pod.coverUrl) : undefined}
                        audioUrl={resolveMediaUrl(pod.relativeUrl)}
                      />
                    ))}
                  </div>
                )}
              </div>
            ) : docsSubTab === 'md' ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[14px] font-semibold text-[#111827]">Markdown 文档</div>
                    <div className="text-[11px] text-[#71717a]">聊天中直接点开即可静默同步并随时精读</div>
                  </div>
                  <button
                    type="button"
                    disabled={capturingMd}
                    onClick={async () => {
                      setCapturingMd(true);
                      try {
                        const json = await apiFetch<{
                          ok?: boolean;
                          message?: string;
                          doc?: PublishedMdDocItem;
                          content?: string;
                          mdDocs?: PublishedMdDocItem[];
                        }>('/api/mobile/mddocs/capture', {
                          method: 'POST',
                          body: JSON.stringify({ pinToSidebar: true })
                        });
                        if (Array.isArray(json.mdDocs)) {
                          setData((prev) => {
                            const next = { ...prev, mdDocs: json.mdDocs! };
                            persistCache(next);
                            return next;
                          });
                        }
                        if (json.ok && json.doc && typeof json.content === 'string') {
                          setActiveDoc({ doc: json.doc, content: json.content, loading: false });
                        }
                        if (json.message) showToast(json.message);
                      } finally {
                        setCapturingMd(false);
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-indigo-600 px-3 py-1.5 text-[12px] font-medium text-white active:bg-indigo-700 disabled:opacity-50"
                  >
                    {capturingMd ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileText className="h-3.5 w-3.5" />
                    )}
                    捕获最新 MD
                  </button>
                </div>

                {data.mdDocs.length === 0 ? (
                  <div className="mt-6 rounded-2xl border border-dashed border-[#d4d4d8] bg-white p-6 text-center">
                    <FileText className="mx-auto h-7 w-7 text-[#a1a1aa]" />
                    <div className="mt-2 text-[13.5px] font-semibold text-[#111827]">
                      暂无收录的 Markdown 文档
                    </div>
                    <p className="mt-1 text-[12px] text-[#71717a]">
                      在 Muse 聊天里直接点击任意 MD 卡片即可静默打开，也可以点右上角「捕获最新 MD」。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {data.mdDocs.map((doc) => (
                      <button
                        key={doc.id}
                        type="button"
                        onClick={() => void handleOpenDoc(doc)}
                        className="block w-full rounded-2xl border border-[#eaecef] bg-white p-3.5 text-left active:bg-[#fafafa]"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-[14px] font-semibold text-[#111827]">{doc.title}</div>
                          <span className="shrink-0 rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-700">
                            MD
                          </span>
                        </div>
                        {doc.excerpt && (
                          <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[#71717a]">
                            {doc.excerpt}
                          </p>
                        )}
                        <div className="mt-2 text-[10.5px] text-[#a1a1aa]">
                          {new Date(doc.createdAt).toLocaleString('zh-CN')}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex gap-2">
                  <input
                    value={newQuestionText}
                    onChange={(e) => setNewQuestionText(e.target.value)}
                    placeholder="随手记一条待定问题，供 Muse 后续主动思考..."
                    className="flex-1 rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[13px] outline-none focus:border-[#18181b]"
                  />
                  <button
                    type="button"
                    disabled={!newQuestionText.trim() || addingQuestion}
                    onClick={() => void handleAddQuestion()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-indigo-600 px-3.5 py-2 text-[13px] font-medium text-white active:bg-indigo-700 disabled:opacity-40"
                  >
                    <Plus className="h-4 w-4" />
                    记下
                  </button>
                </div>

                {(data.openQuestions || []).length === 0 ? (
                  <div className="mt-6 rounded-2xl border border-dashed border-[#d4d4d8] bg-white p-6 text-center text-[12.5px] text-[#71717a]">
                    <HelpCircle className="mx-auto mb-2 h-6 w-6 text-[#a1a1aa]" />
                    暂无未决议题
                  </div>
                ) : (
                  (data.openQuestions || []).map((q) => (
                    <div
                      key={q.id}
                      className={`rounded-2xl border p-3.5 ${
                        q.status === 'resolved'
                          ? 'border-[#f1f1f3] bg-[#fafafa] opacity-70'
                          : 'border-[#eaecef] bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-[13.5px] font-medium text-[#111827]">{q.question}</div>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            q.status === 'resolved'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-amber-50 text-amber-700'
                          }`}
                        >
                          {q.status === 'resolved' ? '已定论' : '待定'}
                        </span>
                      </div>
                      {q.context && (
                        <p className="mt-1 text-[12px] text-[#71717a]">{q.context}</p>
                      )}
                      {q.status === 'open' && (
                        <div className="mt-2.5 flex gap-2">
                          <button
                            type="button"
                            onClick={() => void handleMutateQuestion('ask_muse', q.id)}
                            className="rounded-lg bg-[#18181b] px-2.5 py-1.5 text-[11.5px] font-medium text-white"
                          >
                            让 Muse 探讨
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleMutateQuestion('resolve', q.id)}
                            className="rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-[#52525b]"
                          >
                            标记定论
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================= TAB 4: AUTHENTIC WECHAT "我" PROFILE & CONSOLE ================= */}
      {tab === 'console' && (
        <div className="flex-1 overflow-y-auto bg-[#f4f5fa] pb-6 space-y-2.5">
          {/* WeChat Signature Pure-White Profile Hero */}
          <section
            className="flex items-center gap-4 border-b border-[#E5E5E5] bg-white px-5 pb-6"
            style={{ paddingTop: 'max(28px, env(safe-area-inset-top))' }}
          >
            <img
              src={isNativeShell ? './icon.png' : '/m/icon.png'}
              alt="MuseDeck"
              className="h-16 w-16 shrink-0 rounded-[10px] border border-[#E5E5E5] bg-[#191919] object-cover"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[20px] font-semibold text-[#191919]">
                {deviceName || 'MuseDeck 随身工作台'}
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-[13px] text-[#7F7F7F]">
                <span
                  className={`h-2 w-2 rounded-full ${
                    connState === 'online' ? 'bg-indigo-600' : 'animate-pulse bg-[#FA9D3B]'
                  }`}
                />
                <span className="truncate">
                  {data.endpoints.desktopHost || '电脑主机'} · {isLanNow ? '局域网 5ms' : '公网 HTTPS'}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowQrScanner(true)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[#7F7F7F] active:bg-[#ECECEC]"
              aria-label="扫一扫切换电脑"
            >
              <QrCode className="h-5 w-5" />
            </button>
          </section>

          <MuseActions key={serverBase+token} settings request={callActions} openGroup={openActionGroup} />

          {/* Block 1: Connection Channel & Quick Actions (WeChat Grouped List) */}
          <section className="border-y border-[#E5E5E5] bg-white divide-y divide-[#EFEFEF]">
            {!isLanNow && data.endpoints.lanUrl && (
              <button
                type="button"
                onClick={() => handleSwitchEndpoint(data.endpoints.lanUrl)}
                className="flex w-full items-center justify-between px-4 py-3.5 text-left active:bg-[#ECECEC]"
              >
                <div className="flex items-center gap-3 text-[15px] text-[#191919]">
                  <Wifi className="h-5 w-5 text-indigo-600" />
                  <span>在家切换局域网直连（5ms 秒连）</span>
                </div>
                <ChevronRight className="h-4 w-4 text-[#B2B2B2]" />
              </button>
            )}
            {isLanNow && data.endpoints.publicUrl && (
              <button
                type="button"
                onClick={() => handleSwitchEndpoint(data.endpoints.publicUrl)}
                className="flex w-full items-center justify-between px-4 py-3.5 text-left active:bg-[#ECECEC]"
              >
                <div className="flex items-center gap-3 text-[15px] text-[#191919]">
                  <Globe className="h-5 w-5 text-[#576B95]" />
                  <span>外出切换公网 HTTPS 通道</span>
                </div>
                <ChevronRight className="h-4 w-4 text-[#B2B2B2]" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowQrScanner(true)}
              className="flex w-full items-center justify-between px-4 py-3.5 text-left active:bg-[#ECECEC]"
            >
              <div className="flex items-center gap-3 text-[15px] text-[#191919]">
                <QrCode className="h-5 w-5 text-indigo-600" />
                <span>扫一扫配对 / 切换电脑端</span>
              </div>
              <ChevronRight className="h-4 w-4 text-[#B2B2B2]" />
            </button>
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={() => {
                if (updateInfo?.hasUpdate) {
                  setShowUpdateModal(true);
                } else {
                  void checkAppUpdate(true);
                }
              }}
              className="flex w-full items-center justify-between px-4 py-3.5 text-left active:bg-[#ECECEC] disabled:opacity-60"
            >
              <div className="flex min-w-0 items-center gap-3 text-[15px] text-[#191919]">
                {checkingUpdate ? (
                  <Loader2 className="h-5 w-5 shrink-0 animate-spin text-indigo-600" />
                ) : (
                  <Download className="h-5 w-5 shrink-0 text-indigo-600" />
                )}
                <div className="min-w-0">
                  <div className="truncate">检查软件更新</div>
                  <div className="truncate text-[11.5px] text-[#888888]">
                    {mobilePlatform === 'web' ? `网页版 v${currentAppVersion}` : `客户端 v${currentAppVersion}`}
                    {data.desktopVersion ? ` · 电脑端 v${data.desktopVersion}` : ''}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {updateInfo?.hasUpdate ? (
                  <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[11px] font-semibold text-white">
                    新版 v{updateInfo.latestVersion}
                  </span>
                ) : updateInfo?.ok ? (
                  <span className="text-[12px] text-[#888888]">已是最新</span>
                ) : null}
                <ChevronRight className="h-4 w-4 text-[#B2B2B2]" />
              </div>
            </button>
            {!isStandalonePwa && !isNativeShell && (
              <button
                type="button"
                onClick={() => setShowPwaGuide(true)}
                className="flex w-full items-center justify-between px-4 py-3.5 text-left active:bg-[#ECECEC]"
              >
                <div className="flex items-center gap-3 text-[15px] text-[#191919]">
                  <Download className="h-5 w-5 text-[#576B95]" />
                  <span>添加到手机桌面（全屏 PWA）</span>
                </div>
                <ChevronRight className="h-4 w-4 text-[#B2B2B2]" />
              </button>
            )}
            <div className="flex items-center justify-between px-4 py-2.5 text-[12px] text-[#888888]">
              <span>当前地址</span>
              <span className="max-w-[68%] truncate font-mono text-[#555555]">
                {serverBase || window.location.origin}
              </span>
            </div>
          </section>

          {/* Block 2: Live CLI 5h & Weekly Quota Radar (Antigravity + Codex) */}
          <section className="border-y border-[#E5E5E5] bg-white px-4 py-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[15px] font-medium text-[#191919]">
                <Terminal className="h-4.5 w-4.5 text-indigo-600" />
                CLI 实时限额雷达 (5h / 周限)
              </div>
              <button
                type="button"
                disabled={refreshingQuotas}
                onClick={async () => {
                  setRefreshingQuotas(true);
                  try {
                    const res = await apiFetch<{
                      cliQuotas?: Record<string, import('../types').CliQuotaSnapshot>;
                      orgPendingQuotaResumes?: import('../types').OrgPendingQuotaResume[];
                    }>('/api/mobile/quotas/refresh', { method: 'POST', body: JSON.stringify({}) });
                    if (res.cliQuotas) {
                      applyOrgPatch({
                        cliQuotas: res.cliQuotas,
                        ...(res.orgPendingQuotaResumes !== undefined
                          ? { orgPendingQuotaResumes: res.orgPendingQuotaResumes }
                          : {})
                      });
                      showToast('已刷新 Antigravity / Codex 实时额度');
                    }
                  } finally {
                    setRefreshingQuotas(false);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-[6px] bg-indigo-600/12 px-2.5 py-1 text-[12px] font-medium text-indigo-600 active:bg-indigo-600/20 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${refreshingQuotas ? 'animate-spin' : ''}`} />
                {refreshingQuotas ? '读取中' : '刷新额度'}
              </button>
            </div>
            {(() => {
              const entries = Object.values(data.cliQuotas || {}).filter(
                (q) =>
                  (q.buckets && q.buckets.length > 0) ||
                  q.window5hRemainingPct !== undefined ||
                  q.window7dRemainingPct !== undefined ||
                  Boolean(q.balanceText)
              );
              if (entries.length === 0) {
                return (
                  <p className="mt-2 text-[12.5px] text-[#888888]">
                    点击右上角「刷新额度」实时查看 Antigravity 与 Codex 的 5h 与周限余量；群聊限额耗尽时 Muse 自动排程到点续跑。
                  </p>
                );
              }
              return (
                <div className="mt-3 space-y-2.5">
                  {entries.map((q) => (
                    <div key={q.cliId} className="rounded-[8px] border border-[#EFEFEF] bg-[#F7F7F7] p-2.5">
                      <div className="flex items-center justify-between text-[12.5px]">
                        <span className="font-semibold text-[#191919]">
                          {q.cliId === 'antigravity' ? 'Antigravity CLI' : q.cliId === 'codex' ? 'Codex CLI' : q.cliId}
                        </span>
                        <span className="text-[11px] text-[#888888]">{q.source}</span>
                      </div>
                      <QuotaMeterPills quota={q} compact />
                    </div>
                  ))}
                </div>
              );
            })()}
          </section>

          {/* Block 3: Host Keep-Awake & Health */}
          {data.systemHealth && (
            <section className="border-y border-[#E5E5E5] bg-white px-4 py-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[15px] font-medium text-[#191919]">
                  <ShieldCheck className={`h-4.5 w-4.5 ${data.systemHealth.keepAwakeActive ? 'text-indigo-600' : 'text-[#B2B2B2]'}`} />
                  电脑端健康与防休眠
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    data.systemHealth.keepAwakeActive
                      ? 'bg-indigo-600/12 text-indigo-600'
                      : 'bg-[#F2F2F2] text-[#7F7F7F]'
                  }`}
                >
                  {data.systemHealth.keepAwakeActive ? '防休眠守护中' : '常规省电'}
                </span>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-[6px] bg-[#F7F7F7] py-2">
                  <div className="font-mono text-[14px] font-semibold text-[#191919] tabular-nums">
                    {Math.round((data.systemHealth.freeMemMb / 1024) * 10) / 10} GB
                  </div>
                  <div className="text-[11px] text-[#888888]">可用内存</div>
                </div>
                <div className="rounded-[6px] bg-[#F7F7F7] py-2">
                  <div className="font-mono text-[14px] font-semibold text-[#191919] tabular-nums">
                    {data.systemHealth.freeDiskGb ?? '—'} GB
                  </div>
                  <div className="text-[11px] text-[#888888]">剩余磁盘</div>
                </div>
                <div className="rounded-[6px] bg-[#F7F7F7] py-2">
                  <div className="font-mono text-[14px] font-semibold text-[#191919] tabular-nums">
                    {data.systemHealth.activeTasks}
                  </div>
                  <div className="text-[11px] text-[#888888]">运行任务</div>
                </div>
              </div>
            </section>
          )}

          {/* Block 4: Team Strategy & Local Permission */}
          <section className="border-y border-[#E5E5E5] bg-white px-4 py-3.5 space-y-4">
            <div>
              <div className="flex items-center gap-2 text-[15px] font-medium text-[#191919]">
                <Sliders className="h-4.5 w-4.5 text-[#576B95]" />
                建群与成员选型策略
              </div>
              <div className="mt-2.5 grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'smart', label: '智能决策' },
                    { id: 'habit', label: '用户习惯' },
                    { id: 'custom', label: '自主决策' }
                  ] as Array<{ id: OrgDecisionMode; label: string }>
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={async () => {
                      const res = await apiFetch<MobileOrgPatch>('/api/mobile/org/decision-mode', {
                        method: 'POST',
                        body: JSON.stringify({ mode: m.id })
                      });
                      if (res.ok) {
                        applyOrgPatch(res);
                        showToast(`已切换为：${m.label}`);
                      }
                    }}
                    className={`rounded-[6px] py-2 text-[12.5px] font-medium transition-colors ${
                      (data.orgDecisionMode || 'smart') === m.id
                        ? 'bg-indigo-600 text-white'
                        : 'bg-[#F2F2F2] text-[#555555] active:bg-[#E5E5E5]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="border-t border-[#EFEFEF] pt-3.5">
              <div className="flex items-center gap-2 text-[15px] font-medium text-[#191919]">
                <Shield className="h-4.5 w-4.5 text-indigo-600" />
                本地 CLI 执行权限
              </div>
              <div className="mt-2.5 grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'auto', label: '自动编辑（推荐）' },
                    { id: 'turbo', label: 'Turbo 全放行' },
                    { id: 'default', label: '默认安全确认' },
                    { id: 'ask_review', label: '只读规划' }
                  ] as const
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={async () => {
                      const res = await apiFetch<{ ok: boolean }>('/api/mobile/permission', {
                        method: 'POST',
                        body: JSON.stringify({ level: p.id })
                      });
                      if (res.ok) {
                        setData((prev) => ({ ...prev, permissionLevel: p.id }));
                        showToast(`已切换为：${p.label}`);
                      } else showToast(res.error || '权限切换失败');
                    }}
                    className={`rounded-[6px] py-2 text-[12.5px] font-medium transition-colors ${
                      data.permissionLevel === p.id
                        ? 'bg-indigo-600 text-white'
                        : 'bg-[#F2F2F2] text-[#555555] active:bg-[#E5E5E5]'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {data.enabledClis.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[#EFEFEF] pt-3">
                  {data.enabledClis.map((c) => (
                    <span
                      key={c.id}
                      className="rounded-[4px] bg-[#F2F2F2] px-2 py-1 font-mono text-[11px] text-[#555555]"
                    >
                      {c.id} · {c.defaultModel}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </section>

          <ThemeSelector/>
          <button type="button" data-tone="danger" className="w-full bg-white py-4 font-medium" onClick={handleLogout}>退出登录（重新配对）</button>
        </div>
      )}
      {tab === 'tasks' && (
        <div className="min-h-0 flex-1 space-y-3.5 overflow-auto p-3.5">
          <MobileInboxPanel
            apiFetch={apiFetch}
            showToast={showToast}
            onCountChange={setInboxCount}
          />
          <MobileWorkflowMarketView
            apiFetch={apiFetch}
            showToast={showToast}
            monitorOnly
            onApprovedGroup={(gid) => {
              setSelectedGroupId(gid);
              setTab('groups');
            }}
          />
          <div className="md-task-hero rounded-2xl">
            <div className="flex justify-between"><span>任务概览</span><button className="text-xs" onClick={()=>void loadBootstrap(true)}>刷新</button></div>
            <strong>{runningTasksCount}<small> 项进行中</small></strong>
            <button onClick={()=>setTab('chat')}>{data.hasPendingPermission||data.pendingMuseProposal||data.workflow?.phase?.startsWith('awaiting')?'等待确认 · 前往 Muse 处理':'向 Muse 分配新任务'} <ChevronRight size={14}/></button>
          </div>
          <div className="flex gap-2">
            {(['全部', '运行中', '异常'] as const).map((name) => (
              <button
                key={name}
                type="button"
                className={`rounded-full px-4 py-1.5 text-[13px] transition-colors ${
                  taskFilter === name
                    ? 'bg-[var(--accent)] font-semibold text-white'
                    : 'border border-[var(--border-subtle)] bg-[var(--bg-floating)] text-[var(--text-secondary)]'
                }`}
                onClick={() => filterTasks(name)}
              >
                {name}
              </button>
            ))}
          </div>
          <section className="md-mobile-card px-4 py-3.5">
            <div className="mb-2.5 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[15px] font-medium text-[#191919]">
                <Terminal className="h-4.5 w-4.5 text-[#576B95]" />
                最近本地 CLI 执行记录
              </div>
              <span className="text-[12px] text-[#888888]">{filteredTasks.length} 条</span>
            </div>

            {filteredTasks.length === 0 ? (
              <div className="py-5 text-center text-[13px] text-[#B2B2B2]">暂无 CLI 调度记录</div>
            ) : (
              <div className="divide-y divide-[#EFEFEF]">
                {filteredTasks.map((msg) => {
                  const expanded = Boolean(expandedCliIds[msg.id]);
                  const isRunning = msg.status === 'running';
                  return (
                    <div key={msg.id} className="py-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedCliIds((p) => ({ ...p, [msg.id]: !p[msg.id] }))
                          }
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1.5 text-[13px] font-medium text-[#191919]">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                isRunning
                                  ? 'animate-pulse bg-[#FA9D3B]'
                                  : msg.status === 'error'
                                    ? 'bg-[#FA5151]'
                                    : 'bg-indigo-600'
                              }`}
                            />
                            <span className="truncate">
                              {msg.agentId || msg.source}
                              {msg.model ? ` (${msg.model})` : ''}
                            </span>
                            <span className="ml-auto shrink-0 font-normal text-[11px] text-[#71717a]">
                              {isRunning?'运行中':msg.status==='error'?'异常':msg.status==='done'?'已完成':msg.status==='cancelled'?'已取消':''} · {formatTimeShort(msg.createdAt)}
                            </span>
                          </div>
                          <div className="mt-1 line-clamp-2 text-[12.5px] text-[#7F7F7F]">
                            {msg.title || msg.content.slice(0, 100)}
                          </div>
                        </button>
                        {isRunning && msg.taskId && (
                          <button
                            type="button"
                            data-tone="danger-solid"
                            onClick={async () => {
                              await apiFetch('/api/mobile/tasks/cancel', {
                                method: 'POST',
                                body: JSON.stringify({ taskId: msg.taskId })
                              });
                              showToast('已发送终止任务信号');
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded-[5px] px-2.5 py-1 text-[11.5px] font-medium"
                          >
                            <StopCircle className="h-3 w-3" />
                            终止
                          </button>
                        )}
                      </div>
                      {expanded && (
                        <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-[6px] bg-[#F7F7F7] p-2.5 font-mono text-[11px] text-[#333333]">
                          {msg.content}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>


        </div>
      )}

      {/* ================= FROSTED EDITORIAL BOTTOM TAB BAR ================= */}
      <nav
        className={`${
          hideOuterChromeOnPhone ? 'hidden lg:grid' : 'grid'
        } md-mobile-tabbar shrink-0 grid-cols-5`}
        style={{ paddingBottom: 'max(6px, env(safe-area-inset-bottom))' }}
      >
        {(
          [
            { id: 'groups', label: '项目群', icon: Users, badge: busyOrgMembersCount },
            { id: 'chat', label: 'Muse', icon: MessageSquare, badge: data.pendingMuseProposal ? 1 : 0 },
            { id: 'tasks', label: '总览', icon: Inbox, badge: inboxCount + runningTasksCount },
            {
              id: 'docs',
              label: '产出',
              icon: Layers,
              badge: unreadOutputCount
            },
            { id: 'console', label: '我的', icon: User, badge: updateInfo?.hasUpdate ? 1 : 0 }
          ] as const
        ).map((it) => {
          const Icon = it.icon;
          const active = tab === it.id;
          return (
            <button
              key={it.id}
              type="button"
              onClick={() => setTab(it.id)}
              className={`relative flex flex-col items-center justify-center gap-0.5 pt-2 pb-1 transition-colors ${
                active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
              }`}
            >
              <div className="relative">
                <Icon className={`h-[21px] w-[21px] ${active ? 'stroke-[2.2]' : 'stroke-[1.7]'}`} />
                {it.badge > 0 && (
                  <span className="absolute -right-2.5 -top-1 rounded-full bg-red-500 px-1 text-[9.5px] font-bold leading-tight text-white tabular-nums">
                    {it.badge > 99 ? '99' : it.badge}
                  </span>
                )}
              </div>
              <span
                className={`text-[10.5px] ${
                  active ? 'font-semibold text-[var(--accent)]' : 'text-[var(--text-muted)]'
                }`}
              >
                {it.label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* ================= MULTI-HOST SWITCHER BOTTOM SHEET ================= */}
      <MobileBottomSheet
        open={showHostSwitcher}
        title="切换监管的电脑"
        subtitle="一部手机可同时绑定家里、公司或实验室的多台电脑"
        onClose={() => setShowHostSwitcher(false)}
        footer={
          <button
            type="button"
            onClick={() => {
              setShowHostSwitcher(false);
              setShowQrScanner(true);
            }}
            className="md-touch-btn flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] py-2.5 text-[13.5px] font-semibold text-white"
          >
            <QrCode className="h-4 w-4" />
            <span>扫一扫添加新电脑</span>
          </button>
        }
      >
        <div className="space-y-2">
          {savedHosts.map((h) => {
            const isCurrent = h.token === token && h.serverBase === serverBase;
            return (
              <div
                key={h.id}
                className={`flex items-center justify-between gap-2 rounded-2xl border p-3 ${
                  isCurrent
                    ? 'border-[var(--accent)]/40 bg-[var(--tint)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-desk)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleSwitchSavedHost(h)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex items-center gap-1.5">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${isCurrent ? 'bg-emerald-500' : 'bg-[var(--border-strong)]'}`} />
                    <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">{h.name}</span>
                    {isCurrent && (
                      <span className="shrink-0 rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
                        当前
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate pl-3.5 text-[11px] text-[var(--text-muted)]">
                    {h.serverBase || '当前站点直连'}
                  </div>
                </button>
                {!isCurrent && (
                  <button
                    type="button"
                    onClick={() => handleRemoveSavedHost(h.id)}
                    className="rounded-lg p-1.5 text-[var(--text-muted)] active:bg-red-500/10 active:text-red-500"
                    aria-label="移除该电脑"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </MobileBottomSheet>

      {/* ================= FULL-SCREEN INTERACTIVE SPACE MODAL ================= */}
      {activeSpace && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white">
          <div
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[#DCDCDC] bg-[#f4f5fa] px-2 pb-2"
            style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
          >
            <button
              type="button"
              onClick={() => setActiveSpace(null)}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
            <div className="min-w-0 flex-1 truncate text-center text-[15px] font-semibold text-[#191919]">
              {activeSpace.title}
            </div>
            <button
              type="button"
              onClick={async () => {
                const nextPin = activeSpace.pinnedToSidebar === false;
                const res = await apiFetch<{ ok?: boolean; spaces?: MobileSpaceItem[] }>(
                  '/api/mobile/artifacts/pin',
                  {
                    method: 'POST',
                    body: JSON.stringify({ kind: 'space', id: activeSpace.id, pinned: nextPin })
                  }
                );
                if (Array.isArray(res.spaces)) {
                  setData((prev) => {
                    const next = { ...prev, spaces: res.spaces! };
                    persistCache(next);
                    return next;
                  });
                }
                setActiveSpace({ ...activeSpace, pinnedToSidebar: nextPin });
                showToast(nextPin ? '已加入电脑右侧常驻' : '已取消右侧常驻');
              }}
              className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium ${
                activeSpace.pinnedToSidebar !== false
                  ? 'bg-indigo-600/12 text-indigo-600'
                  : 'bg-[#191919] text-white'
              }`}
              title={activeSpace.pinnedToSidebar !== false ? '已常驻电脑右侧栏' : '加入电脑右侧栏常驻'}
            >
              {activeSpace.pinnedToSidebar !== false ? (
                <>
                  <PinOff className="h-3.5 w-3.5" />
                  已常驻
                </>
              ) : (
                <>
                  <Pin className="h-3.5 w-3.5" />
                  常驻
                </>
              )}
            </button>
            <a
              href={resolveMediaUrl(activeSpace.relativeUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
              aria-label="新标签打开"
            >
              <ExternalLink className="h-4.5 w-4.5" />
            </a>
          </div>
          <iframe
            src={resolveMediaUrl(activeSpace.relativeUrl)}
            title={activeSpace.title}
            className="min-h-0 w-full flex-1 border-0 bg-white"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
          />
        </div>
      )}

      {/* ================= FULL-SCREEN MD DOCUMENT READER MODAL ================= */}
      {activeDoc && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white">
          <div
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[#DCDCDC] bg-[#f4f5fa] px-2 pb-2"
            style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
          >
            <button
              type="button"
              onClick={() => setActiveDoc(null)}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
            <div className="min-w-0 flex-1 truncate text-center text-[15px] font-semibold text-[#191919]">
              {activeDoc.doc.title}
            </div>
            {!activeDoc.loading && !activeDoc.doc.id.startsWith('capturing-') && (
              <button
                type="button"
                onClick={async () => {
                  const nextPin = activeDoc.doc.pinnedToSidebar === false;
                  const res = await apiFetch<{ ok?: boolean; mdDocs?: PublishedMdDocItem[] }>(
                    '/api/mobile/artifacts/pin',
                    {
                      method: 'POST',
                      body: JSON.stringify({ kind: 'md', id: activeDoc.doc.id, pinned: nextPin })
                    }
                  );
                  if (Array.isArray(res.mdDocs)) {
                    setData((prev) => {
                      const next = { ...prev, mdDocs: res.mdDocs! };
                      persistCache(next);
                      return next;
                    });
                  }
                  setActiveDoc({
                    ...activeDoc,
                    doc: { ...activeDoc.doc, pinnedToSidebar: nextPin }
                  });
                  showToast(nextPin ? '已加入电脑右侧常驻' : '已取消右侧常驻');
                }}
                className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-[6px] px-2 text-[11.5px] font-medium ${
                  activeDoc.doc.pinnedToSidebar !== false
                    ? 'bg-indigo-600/12 text-indigo-600'
                    : 'bg-[#191919] text-white'
                }`}
                title={activeDoc.doc.pinnedToSidebar !== false ? '已常驻电脑右侧栏' : '加入电脑右侧栏常驻'}
              >
                {activeDoc.doc.pinnedToSidebar !== false ? (
                  <>
                    <PinOff className="h-3.5 w-3.5" />
                    已常驻
                  </>
                ) : (
                  <>
                    <Pin className="h-3.5 w-3.5" />
                    常驻
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(activeDoc.content);
                setCopiedDoc(true);
                setTimeout(() => setCopiedDoc(false), 1800);
              }}
              className="inline-flex h-8 items-center gap-1 rounded-[6px] bg-indigo-600 px-2.5 text-[12px] font-medium text-white"
            >
              {copiedDoc ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedDoc ? '已复制' : '复制'}
            </button>
          </div>
          <div
            className="flex-1 overflow-y-auto px-4 py-4"
            style={{ paddingBottom: 'max(24px, env(safe-area-inset-bottom))' }}
          >
            {activeDoc.loading ? (
              <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[#71717a]">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在加载文档全文...
              </div>
            ) : (
              <ChatRichBody text={activeDoc.content} />
            )}
          </div>
        </div>
      )}

      {/* ================= ADD TO HOME SCREEN (PWA) GUIDE MODAL ================= */}
      {showPwaGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 backdrop-blur-[1px]"
          onClick={() => setShowPwaGuide(false)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-5 shadow-xl"
            style={{ marginBottom: 'max(6px, env(safe-area-inset-bottom))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[15px] font-bold text-[#111827]">
                <Smartphone className="h-4 w-4 text-[#18181b]" />
                添加到手机桌面（零自签独立全屏 App）
              </div>
              <button
                type="button"
                onClick={() => setShowPwaGuide(false)}
                className="rounded-lg p-1 text-[#71717a]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 space-y-2 text-[13px] leading-relaxed text-[#3f3f46]">
              {isIosDevice ? (
                <>
                  <p>
                    1. 请确保当前是在 <strong>Safari 浏览器</strong> 中打开本页面。
                  </p>
                  <p>
                    2. 点击屏幕底部的 <strong>分享按钮（方框带向上箭头）</strong> → 下滑点击{' '}
                    <strong>「添加到主屏幕」</strong> → 点右上角「添加」。
                  </p>
                  <p className="text-[12px] text-[#71717a]">
                    ✨ 添加后即可像原生 iOS App 一样全屏无地址栏启动、本地缓存秒开，且永不掉签！
                  </p>
                </>
              ) : (
                <>
                  <p>
                    1. 点击浏览器右上角菜单 <strong>「⋮」</strong> → 选择{' '}
                    <strong>「安装应用」</strong> 或 <strong>「添加到主屏幕」</strong>。
                  </p>
                  <p className="text-[12px] text-[#71717a]">
                    ✨ 安装后会在手机桌面生成独立 MuseDeck 图标，界面本地缓存秒开！
                  </p>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowPwaGuide(false)}
              className="mt-4 w-full rounded-xl bg-[#18181b] py-2.5 text-[13px] font-semibold text-white"
            >
              <CheckCircle2 className="mr-1 inline h-4 w-4" />
              知道了
            </button>
          </div>
        </div>
      )}
      {/* ================= NATIVE APP VERSION UPDATE MODAL ================= */}
      {showUpdateModal && updateInfo && (
        <div
          className="fixed inset-0 z-[70] flex items-end justify-center bg-black/45 p-3 backdrop-blur-[1px]"
          onClick={() => {
            if (apkProgress.stage !== 'downloading' && apkProgress.stage !== 'verifying') {
              setShowUpdateModal(false);
            }
          }}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-5 shadow-2xl"
            style={{ marginBottom: 'max(6px, env(safe-area-inset-bottom))' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600/12 text-indigo-600">
                    <Download className="h-4.5 w-4.5" />
                  </span>
                  <div>
                    <div className="text-[15.5px] font-bold text-[#111827]">
                      发现新版本 v{updateInfo.latestVersion}
                    </div>
                    <div className="text-[11.5px] text-[#71717a]">
                      当前 v{updateInfo.clientVersion}
                      {updateInfo.androidApkSize
                        ? ` · 安装包 ${formatBytesMb(updateInfo.androidApkSize)}`
                        : ''}
                    </div>
                  </div>
                </div>
              </div>
              {apkProgress.stage !== 'downloading' && apkProgress.stage !== 'verifying' && (
                <button
                  type="button"
                  onClick={() => setShowUpdateModal(false)}
                  className="rounded-lg p-1 text-[#71717a] active:bg-black/5"
                  aria-label="关闭更新弹窗"
                >
                  <X className="h-4.5 w-4.5" />
                </button>
              )}
            </div>

            {updateInfo.releaseTitle && (
              <div className="mt-3 text-[12.5px] font-medium text-[#374151]">
                {updateInfo.releaseTitle}
              </div>
            )}

            {updateInfo.highlights.length > 0 && (
              <ul className="mt-2.5 max-h-44 space-y-1.5 overflow-y-auto rounded-2xl bg-[#f4f5fa] p-3 text-[12px] leading-relaxed text-[#3f3f46]">
                {updateInfo.highlights.map((item, i) => (
                  <li key={i} className="flex items-start gap-1.5">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-600" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}

            {/* Live Native Android Download & Install Progress */}
            {apkProgress.stage !== 'idle' && (
              <div className="mt-3 rounded-2xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                <div className="flex items-center justify-between text-[12px] font-medium text-[#111827]">
                  <span className="truncate">{apkProgress.message || '准备更新...'}</span>
                  {apkProgress.stage === 'downloading' && (
                    <span className="ml-2 shrink-0 font-mono text-indigo-600 tabular-nums">
                      {apkProgress.percent >= 0 ? `${apkProgress.percent}%` : formatBytesMb(apkProgress.downloadedBytes)}
                    </span>
                  )}
                </div>
                {(apkProgress.stage === 'downloading' || apkProgress.stage === 'verifying') && (
                  <>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#e5e7eb]">
                      <div
                        className={`h-full rounded-full bg-indigo-600 transition-all duration-200 ${
                          apkProgress.percent < 0 ? 'w-2/3 animate-pulse' : ''
                        }`}
                        style={apkProgress.percent >= 0 ? { width: `${Math.max(4, apkProgress.percent)}%` } : undefined}
                      />
                    </div>
                    {apkProgress.downloadedBytes > 0 && (
                      <div className="mt-1.5 text-[11px] text-[#71717a] tabular-nums">
                        已下载 {formatBytesMb(apkProgress.downloadedBytes)}
                        {apkProgress.totalBytes > 0 ? ` / ${formatBytesMb(apkProgress.totalBytes)}` : ''}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="mt-4 space-y-2">
              {mobilePlatform === 'android' ? (
                apkProgress.stage === 'downloading' || apkProgress.stage === 'verifying' ? (
                  <button
                    type="button"
                    onClick={() => getAndroidUpdaterBridge()?.cancelDownload?.()}
                    className="w-full rounded-xl border border-[#e4e4e7] bg-white py-2.5 text-[13px] font-semibold text-[#52525b]"
                  >
                    取消下载
                  </button>
                ) : apkProgress.stage === 'need_permission' ? (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => getAndroidUpdaterBridge()?.openInstallPermissionSettings?.()}
                      className="rounded-xl border border-indigo-600 bg-indigo-600/10 py-2.5 text-[13px] font-semibold text-indigo-600"
                    >
                      去开启权限
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const ok = getAndroidUpdaterBridge()?.installPendingApk?.();
                        if (!ok) handleStartNativeAndroidUpdate();
                      }}
                      className="rounded-xl bg-indigo-600 py-2.5 text-[13px] font-semibold text-white"
                    >
                      已开启，立即安装
                    </button>
                  </div>
                ) : apkProgress.stage === 'installing' ? (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setShowUpdateModal(false)}
                      className="rounded-xl border border-[#e4e4e7] bg-white py-2.5 text-[13px] font-semibold text-[#52525b]"
                    >
                      稍后
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const ok = getAndroidUpdaterBridge()?.installPendingApk?.();
                        if (!ok) handleStartNativeAndroidUpdate();
                      }}
                      className="rounded-xl bg-indigo-600 py-2.5 text-[13px] font-semibold text-white"
                    >
                      重新唤起安装
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setShowUpdateModal(false)}
                      className="rounded-xl border border-[#e4e4e7] bg-white py-2.5 text-[13px] font-semibold text-[#52525b]"
                    >
                      暂不更新
                    </button>
                    <button
                      type="button"
                      onClick={handleStartNativeAndroidUpdate}
                      className="rounded-xl bg-indigo-600 py-2.5 text-[13px] font-semibold text-white active:bg-indigo-700"
                    >
                      一键下载并覆盖安装
                    </button>
                  </div>
                )
              ) : mobilePlatform === 'ios' ? (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setShowUpdateModal(false)}
                    className="rounded-xl border border-[#e4e4e7] bg-white py-2.5 text-[13px] font-semibold text-[#52525b]"
                  >
                    暂不更新
                  </button>
                  <a
                    href={updateInfo.htmlUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-center gap-1 rounded-xl bg-indigo-600 py-2.5 text-[13px] font-semibold text-white"
                  >
                    前往下载新版 IPA
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="rounded-xl bg-[#f4f5fa] px-3 py-2 text-[11.5px] text-[#52525b]">
                    网页端页面会随电脑端 MuseDeck 升级自动同步；如需直接下载 Android 安装包，可点下方按钮通过电脑端代理高速下载。
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setShowUpdateModal(false)}
                      className="rounded-xl border border-[#e4e4e7] bg-white py-2.5 text-[13px] font-semibold text-[#52525b]"
                    >
                      知道了
                    </button>
                    <button
                      type="button"
                      onClick={handleStartNativeAndroidUpdate}
                      className="rounded-xl bg-indigo-600 py-2.5 text-[13px] font-semibold text-white"
                    >
                      下载 Android APK
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <MobileQrScannerModal
        open={showQrScanner}
        onClose={() => setShowQrScanner(false)}
        onDetected={(raw) => void handleQrDetected(raw)}
      />
      <SwipeBackIndicator state={swipeBackState} />
    </div>
  );
};
