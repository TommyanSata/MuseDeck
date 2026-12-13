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
import { parseInlineAndMultilineOptions } from '../components/OrgAvatar';
import { PodcastPlayerCard } from '../components/PodcastPlayerCard';
import { QuotaMeterPills } from '../components/QuotaMeterPills';
import { MobileOrgExternalActions, MobileOrgView } from './MobileOrgView';
import { MobileQrScannerModal } from './MobileQrScannerModal';
import { MobileRosterCard } from './MobileRosterCard';
import { SwipeBackIndicator, useSwipeBack } from './useSwipeBack';
import {
  MobileBootstrapData,
  MobileOrgPatch,
  MobilePodcastItem,
  MobileSpaceItem,
  MobileTab
} from './types';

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

function extractLetterOptions(text: string): Array<{ letter: string; label: string }> {
  const qs = parseInlineAndMultilineOptions(text);
  if (qs.length > 0 && qs[0].options.length >= 2) {
    return qs[0].options.map((o) => ({ letter: o.key, label: o.label.slice(0, 72) }));
  }
  return [];
}

function formatInlineMd(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|https?:\/\/[^\s)）\]>]+)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const seg = match[0];
    if (seg.startsWith('**') && seg.endsWith('**')) {
      tokens.push(
        <strong key={`b-${keyIdx++}`} className="font-semibold text-[#111827]">
          {seg.slice(2, -2)}
        </strong>
      );
    } else if (seg.startsWith('`') && seg.endsWith('`')) {
      tokens.push(
        <code
          key={`c-${keyIdx++}`}
          className="rounded bg-[#f1f1f3] px-1 py-0.5 font-mono text-[12px] text-[#18181b]"
        >
          {seg.slice(1, -1)}
        </code>
      );
    } else if (/^https?:\/\//.test(seg)) {
      tokens.push(
        <a
          key={`a-${keyIdx++}`}
          href={seg}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all text-blue-600 underline decoration-blue-300 underline-offset-2"
        >
          {seg}
        </a>
      );
    }
    lastIndex = match.index + seg.length;
  }
  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

const MobileRichText: React.FC<{ text: string; dark?: boolean }> = ({ text, dark }) => {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const segments = useMemo(() => {
    const out: Array<{ type: 'text' | 'code'; content: string; lang?: string }> = [];
    const codeRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = codeRe.exec(text || '')) !== null) {
      if (m.index > last) out.push({ type: 'text', content: text.slice(last, m.index) });
      out.push({ type: 'code', lang: m[1] || '', content: m[2].replace(/\n$/, '') });
      last = m.index + m[0].length;
    }
    if (last < (text || '').length) {
      out.push({ type: 'text', content: text.slice(last) });
    }
    return out;
  }, [text]);

  if (dark) {
    return <div className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed">{text}</div>;
  }

  return (
    <div className="space-y-2 break-words text-[14.5px] leading-[1.65] text-[#1f2937]">
      {segments.map((seg, idx) => {
        if (seg.type === 'code') {
          return (
            <div key={idx} className="overflow-hidden rounded-xl border border-[#e4e4e7] bg-[#18181b]">
              <div className="flex items-center justify-between border-b border-white/10 px-3 py-1.5 text-[11px] text-[#a1a1aa]">
                <span className="font-mono">{seg.lang || 'code'}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(seg.content);
                    setCopiedIdx(idx);
                    setTimeout(() => setCopiedIdx(null), 1600);
                  }}
                  className="inline-flex items-center gap-1 rounded bg-white/10 px-2 py-0.5 text-white active:bg-white/20"
                >
                  {copiedIdx === idx ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedIdx === idx ? '已复制' : '复制'}
                </button>
              </div>
              <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-[#f4f4f5]">
                {seg.content}
              </pre>
            </div>
          );
        }
        const lines = seg.content.split(/\r?\n/);
        return (
          <div key={idx} className="space-y-1">
            {lines.map((line, li) => {
              const trimmed = line.trim();
              if (!trimmed) return <div key={li} className="h-1" />;
              const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
              if (hMatch) {
                const lvl = hMatch[1].length;
                return (
                  <div
                    key={li}
                    className={`font-semibold text-[#111827] ${
                      lvl === 1 ? 'pt-1 text-[16px]' : lvl === 2 ? 'pt-1 text-[15px]' : 'text-[14px]'
                    }`}
                  >
                    {formatInlineMd(hMatch[2])}
                  </div>
                );
              }
              if (/^[-*•]\s+/.test(trimmed)) {
                return (
                  <div key={li} className="flex items-start gap-2 pl-1">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#71717a]" />
                    <span className="flex-1">{formatInlineMd(trimmed.replace(/^[-*•]\s+/, ''))}</span>
                  </div>
                );
              }
              if (/^>\s?/.test(trimmed)) {
                return (
                  <div
                    key={li}
                    className="border-l-2 border-[#d4d4d8] pl-2.5 text-[13.5px] text-[#52525b]"
                  >
                    {formatInlineMd(trimmed.replace(/^>\s?/, ''))}
                  </div>
                );
              }
              return <p key={li}>{formatInlineMd(line)}</p>;
            })}
          </div>
        );
      })}
    </div>
  );
};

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
  const [docsSubTab,setDocsSubTab]=useState<'spaces'|'md'|'podcasts'|'questions'>('md');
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

  const chatEndRef = useRef<HTMLDivElement | null>(null);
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
  const isIosDevice = useMemo(() => /iPhone|iPad|iPod/i.test(navigator.userAgent), []);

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
    const text = (overrideText !== undefined ? overrideText : draft).trim();
    if (!text || sendingRef.current || !tokenRef.current) return;
    const session = tokenRef.current;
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
        setDraft('');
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
  }, [photo,selection,showQrScanner, showTopPlusMenu, token, showPwaGuide, activeSpace, activeDoc, tab]);

  const handleBackRef = useRef(handleBackNavigation);
  handleBackRef.current = handleBackNavigation;

  const canSwipeBack = Boolean(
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
  const latestMuseIdx = (() => {
    for (let i = data.messages.length - 1; i >= 0; i -= 1) {
      if (data.messages[i].role === 'muse') return i;
    }
    return -1;
  })();

  const hideOuterChromeOnPhone = tab === 'groups' && orgInDetail;
  const filteredTasks=data.recentCliMessages.filter(m=>taskFilter==='全部'||m.status===(taskFilter==='运行中'?'running':'error'));
  const tabHeaderTitle =
    tab === 'groups'
      ? `MuseDeck${busyOrgMembersCount > 0 ? ` (${busyOrgMembersCount})` : ''}`
      : tab === 'chat'
        ? data.museLive.isBusy
          ? 'Muse 总管 (输入中...)'
          : 'Muse 总管'
        : tab==='tasks'?'工作台':tab==='docs'?'资源':'我的';

  return (
    <div className="flex h-[100dvh] w-full max-w-[100vw] flex-col overflow-hidden bg-[#f4f5fa] text-[#191919]">
      {photo && <button aria-label="关闭图片" className="fixed inset-0 z-[100] flex items-center justify-center bg-black/95" onClick={()=>setPhoto('')}><img src={photo} alt="大图" className="max-h-full max-w-full object-contain"/><span className="absolute right-6 top-12 text-2xl text-white">×</span></button>}
      {selection && <div className="fixed inset-0 z-[90] flex items-end bg-black/30" onClick={()=>selectText('')}>
        <div className="w-full rounded-t-2xl bg-white p-5 pb-10">
          <p className="mb-4 line-clamp-2 text-sm text-[#71717a]">{selection}</p>
          <button className="w-1/2 py-3" onClick={()=>{setDraft(v=>'【引用】'+selection.slice(0,240)+'\n'+v);setTimeout(()=>document.querySelector('textarea')?.focus(),50)}}>引用回复</button>
          <button className="w-1/2 py-3" onClick={async()=>{try{await navigator.clipboard.writeText(selection);showToast('已复制')}catch{showToast('当前环境无法复制')}}}>复制文字</button>
        </div></div>}
      {/* WeChat Dark Toast Notification */}
      {toast && (
        <div className="pointer-events-none fixed left-1/2 top-14 z-[85] -translate-x-1/2 rounded-[6px] bg-[#4C4C4C]/95 px-4 py-2 text-[13px] font-medium text-white shadow-lg">
          {toast}
        </div>
      )}

      {/* Authentic WeChat Top Bar (#EDEDED, hidden on phone when inside immersive Group Chat room!) */}
      {tab !== 'console' && (
        <header
          className={`${
            hideOuterChromeOnPhone ? 'hidden lg:flex' : 'flex'
          } relative shrink-0 items-center justify-between border-b border-[#DCDCDC] bg-[#f4f5fa] px-4 pb-2.5`}
          style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[17px] font-semibold tracking-tight text-[#191919]">
              {tabHeaderTitle}
            </span>
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                connState === 'online'
                  ? 'bg-indigo-600/12 text-indigo-600'
                  : 'bg-[#FA9D3B]/15 text-[#B45309]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connState === 'online' ? 'bg-indigo-600' : 'animate-pulse bg-[#FA9D3B]'
                }`}
              />
              {connState === 'online' ? (isLanNow ? '局域网' : '公网') : '重连'}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void loadBootstrap(true)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
              aria-label="刷新同步"
            >
              <RefreshCw className={`h-[18px] w-[18px] ${syncing ? 'animate-spin text-indigo-600' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setShowTopPlusMenu((v) => !v)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
              aria-label="快捷操作"
            >
              <PlusCircle className="h-[21px] w-[21px] stroke-[1.8]" />
            </button>
          </div>

          {/* Iconic WeChat Top-Right Dark Floating '+' Menu (#4C4C4C) */}
          {showTopPlusMenu && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setShowTopPlusMenu(false)}
              />
              <div className="absolute right-3 top-full z-50 mt-1 w-44 rounded-[6px] bg-[#4C4C4C] py-1 text-[14.5px] text-white shadow-xl">
                <span className="pointer-events-none absolute -top-1.5 right-3 h-3 w-3 rotate-45 bg-[#4C4C4C]" />
                <button
                  type="button"
                  onClick={() => {
                    setShowTopPlusMenu(false);
                    setTab('groups');
                    setTimeout(() => orgExternalActionRef.current?.openNewGroup(), 50);
                  }}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left active:bg-white/10"
                >
                  <Users className="h-4.5 w-4.5 shrink-0" />
                  <span>发起项目群</span>
                </button>
                <div className="mx-3 h-[0.5px] bg-white/15" />
                <button
                  type="button"
                  onClick={() => {
                    setShowTopPlusMenu(false);
                    setTab('groups');
                    setTimeout(() => orgExternalActionRef.current?.openNewDept(), 50);
                  }}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left active:bg-white/10"
                >
                  <Building2 className="h-4.5 w-4.5 shrink-0" />
                  <span>创建部门群</span>
                </button>
                <div className="mx-3 h-[0.5px] bg-white/15" />
                <button
                  type="button"
                  onClick={() => {
                    setShowTopPlusMenu(false);
                    setShowQrScanner(true);
                  }}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left active:bg-white/10"
                >
                  <QrCode className="h-4.5 w-4.5 shrink-0" />
                  <span>扫一扫直连</span>
                </button>
                {!isStandalonePwa && !isNativeShell && (
                  <>
                    <div className="mx-3 h-[0.5px] bg-white/15" />
                    <button
                      type="button"
                      onClick={() => {
                        setShowTopPlusMenu(false);
                        setShowPwaGuide(true);
                      }}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left active:bg-white/10"
                    >
                      <Download className="h-4.5 w-4.5 shrink-0" />
                      <span>添加到桌面</span>
                    </button>
                  </>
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
          orgDecisionMode={data.orgDecisionMode || 'smart'}
          recentCliMessages={data.recentCliMessages || []}
          availableClis={data.availableClis || []}
          museAvatarUrl={data.museAvatarUrl}
          museAvatarKind={data.museAvatarKind}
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
                <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-[10px] bg-indigo-600/12 text-indigo-600">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div className="mt-2.5 text-[15px] font-semibold text-[#191919]">
                  已直连 Muse 总管秘书
                </div>
                <p className="mt-1 text-[12.5px] leading-relaxed text-[#7F7F7F]">
                  发消息或语音即可让云端 Muse 调研、建群组队或调度电脑上的 Codex / Claude / Antigravity。
                </p>
              </div>
            ) : (
              data.messages.map((m, idx) => {
                const isUser = m.role === 'user';
                const displayText = isUser ? cleanUserText(m.text) : m.text;
                if (
                  !displayText &&
                  !m.spaceCard &&
                  !m.mdCard &&
                  !m.podcastCard &&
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

                const options = !isUser && idx === latestMuseIdx ? extractLetterOptions(displayText) : [];
                const matchedSpace = m.spaceCard
                  ? data.spaces.find((s) => {
                      const a = (s.title || '').trim().toLowerCase();
                      const b = (m.spaceCard!.title || '').trim().toLowerCase();
                      return a === b || (b.length >= 6 && (a.includes(b.slice(0, 10)) || b.includes(a.slice(0, 10))));
                    }) || null
                  : null;
                const matchedDoc = m.mdCard
                  ? data.mdDocs.find((d) => {
                      const a = (d.title || '').trim().toLowerCase();
                      const b = (m.mdCard!.title || '').trim().toLowerCase();
                      return a === b || (b.length >= 6 && (a.includes(b.slice(0, 10)) || b.includes(a.slice(0, 10))));
                    }) || null
                  : null;
                const podcastsList = data.podcasts || [];
                const matchedPodcast = m.podcastCard
                  ? (m.podcastCard.podcastId
                      ? podcastsList.find((p) => p.id === m.podcastCard!.podcastId)
                      : undefined) ||
                    podcastsList.find(
                      (p) =>
                        p.title === m.podcastCard!.title ||
                        (m.podcastCard!.title.length >= 6 &&
                          (p.title.includes(m.podcastCard!.title.slice(0, 10)) ||
                            m.podcastCard!.title.includes(p.title.slice(0, 10))))
                    ) ||
                    null
                  : null;

                return (
                  <div key={idx} className="space-y-1">
                    {m.time && (
                      <div className="flex justify-center py-0.5">
                        <span className="text-[11px] text-[#999999] tabular-nums">{m.time}</span>
                      </div>
                    )}
                    <div className={`flex items-start gap-2.5 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
                      {/* 40x40 WeChat Squircle Avatar */}
                      {isUser ? (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[6px] bg-[#191919] text-[13px] font-semibold text-white">
                          你
                        </div>
                      ) : (
                        data.museAvatarUrl ? <img src={resolveUrl(data.museAvatarUrl)} alt="Muse" className="h-10 w-10 shrink-0 rounded-xl object-cover" /> :
                          <span className="md-mobile-avatar"><Sparkles size={20}/></span>
                      )}

                      <div className={`relative max-w-[78%] ${isUser ? 'items-end' : 'items-start'}`}>
                        {/* Bubble Tail */}
                        <span
                          className={`pointer-events-none absolute top-[12px] h-2.5 w-2.5 rotate-45 ${
                            isUser ? '-right-[4px] bg-[#dedfff]' : '-left-[4px] bg-white'
                          }`}
                        />
                        <div
                          className={`relative rounded-[6px] px-3 py-2.5 text-[#191919] ${
                            isUser ? 'bg-[#dedfff]' : 'bg-white'
                          }`}
                        >
                      {displayText && <div onTouchStart={()=>{clearHold();hold.current=window.setTimeout(()=>selectText(displayText),550)}} onTouchMove={clearHold} onTouchEnd={clearHold} onTouchCancel={clearHold} onContextMenu={e=>{e.preventDefault();selectText(displayText)}}>
                        <MobileRichText text={displayText} dark={false} /></div>}

                      {/* Inline Images */}
                      {m.images && m.images.length > 0 && (
                        <div className="mt-2 space-y-2">
                          {m.images.map((im, iIdx) => (
                            <a
                              key={iIdx}
                              href={resolveUrl(im.src)} onClick={e=>{e.preventDefault();setPhoto(resolveUrl(im.src))}}
                              className="block overflow-hidden rounded-xl border border-[#eaecef]"
                            >
                              <img
                                src={resolveUrl(im.src)}
                                alt={im.alt || '配图'}
                                loading="lazy"
                                className="max-h-64 w-full object-contain bg-[#fafafa]"
                              />
                            </a>
                          ))}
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
                          className="mt-2.5 flex w-full items-center justify-between gap-2 rounded-[6px] border border-[#E5E5E5] bg-[#F7F7F7] px-3 py-2.5 text-left active:bg-[#ECECEC]"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-[#576B95]">
                              <Sparkles className="h-3.5 w-3.5" />
                              交互式 HTML 空间
                            </div>
                            <div className="truncate text-[13.5px] font-semibold text-[#191919]">
                              {matchedSpace?.title || m.spaceCard.title}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-[5px] bg-indigo-600 px-2.5 py-1 text-[11.5px] font-medium text-white">
                            {matchedSpace ? '全屏打开' : '捕获打开'}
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
                          className="mt-2.5 flex w-full items-center justify-between gap-2 rounded-[6px] border border-[#E5E5E5] bg-[#F7F7F7] px-3 py-2.5 text-left active:bg-[#ECECEC]"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-indigo-600">
                              <FileText className="h-3.5 w-3.5" />
                              Markdown 文档
                            </div>
                            <div className="truncate text-[13.5px] font-semibold text-[#191919]">
                              {matchedDoc?.title || m.mdCard.title}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-[5px] bg-indigo-600 px-2.5 py-1 text-[11.5px] font-medium text-white">
                            {matchedDoc ? '阅读' : '收录阅读'}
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
                                ? resolveUrl(matchedPodcast.coverUrl)
                                : m.podcastCard.coverUrl
                                  ? resolveUrl(m.podcastCard.coverUrl)
                                  : undefined
                            }
                            audioUrl={
                              matchedPodcast?.relativeUrl
                                ? resolveUrl(matchedPodcast.relativeUrl)
                                : m.podcastCard.audioUrl
                                  ? resolveUrl(m.podcastCard.audioUrl)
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
                                    audioUrl: resolveUrl(
                                      `/p/${encodeURIComponent(json.podcast.id)}?k=${encodeURIComponent(json.podcast.key)}`
                                    ),
                                    coverUrl: json.podcast.coverPath
                                      ? resolveUrl(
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
                              audioUrl={au.src}
                            />
                          ))}
                        </div>
                      )}

                      {/* Muse Interactive Choice Buttons (e.g. follow-up choice pills) */}
                      {!isUser && m.actions && m.actions.length > 0 && (
                        <div className="mt-2.5 flex flex-col gap-1.5 border-t border-[#f1f1f3] pt-2.5">
                          {m.actions.map((act) => (
                            <button
                              key={act.id}
                              type="button"
                              onClick={async () => {
                                try {
                                  const json = await apiFetch<{ ok?: boolean; message?: string }>(
                                    '/api/mobile/chat/action',
                                    {
                                      method: 'POST',
                                      body: JSON.stringify({ actionId: act.id })
                                    }
                                  );
                                  if (!json.ok) {
                                    await handleSend(act.label, false);
                                  } else if (json.message) {
                                    showToast(json.message);
                                  }
                                } catch {
                                  await handleSend(act.label, false);
                                }
                              }}
                              className="w-full rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-2 text-left text-[12.5px] font-medium text-[#111827] active:bg-[#18181b] active:text-white"
                            >
                              {act.label}
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Quick A/B/C/D Reply Chips */}
                      {options.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[#EFEFEF] pt-2.5">
                          {options.map((opt) => (
                            <button
                              key={opt.letter}
                              type="button"
                              onClick={() => void handleSend(opt.letter, false)}
                              className="inline-flex items-center gap-1 rounded-[6px] border border-indigo-600 bg-indigo-600/10 px-3 py-1.5 text-[12.5px] font-semibold text-indigo-600 active:bg-indigo-600 active:text-white"
                            >
                              选 {opt.letter}
                            </button>
                          ))}
                        </div>
                      )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}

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
                  setSelectedGroupId(grp.id);
                  setTab('groups');
                }}
                showToast={showToast}
              />
            )}
            <div ref={chatEndRef} />
          </div>

          {/* WeChat-Style Muse Composer Bar (#F7F7F7) */}
          <div className="shrink-0 border-t border-[#E5E5E5] bg-[#F7F7F7] px-2.5 py-2">
            {retry && retry===draft && <button type="button" data-tone="warning" className="mb-2 w-full rounded-xl border p-2 text-xs" onClick={()=>void handleSend()}>未确认送达，核对后点此重试</button>}
            <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5">
              <button
                type="button"
                onClick={() => void handleToggleAutonomous()}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                  data.autonomousThinkingEnabled !== false
                    ? 'bg-indigo-600/12 text-indigo-600'
                    : 'bg-[#E5E5E5] text-[#666666]'
                }`}
              >
                <Lightbulb className="h-3 w-3" />
                <span>自主思考：{data.autonomousThinkingEnabled !== false ? '开' : '关'}</span>
              </button>
              <button
                type="button"
                disabled={!draft.trim() || proposingGroup}
                onClick={() => void handleLaunchGroupProposal(draft)}
                className="inline-flex items-center gap-1 rounded-full bg-[#576B95]/12 px-2.5 py-0.5 text-[11px] font-medium text-[#576B95] active:bg-[#576B95]/20 disabled:opacity-40"
              >
                {proposingGroup ? <Loader2 className="h-3 w-3 animate-spin" /> : <Users className="h-3 w-3" />}
                一键建群组队
              </button>
            </div>
            {listeningVoice && (
              <div className="mb-1.5 flex items-center justify-between rounded-[6px] bg-[#FA5151]/10 px-3 py-1.5 text-[12px] text-[#FA5151]">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-[#FA5151]" />
                  正在听你说话并实时转文字...
                </span>
                <button
                  type="button"
                  onClick={handleToggleMobileVoice}
                  className="rounded-[4px] bg-[#FA5151] px-2 py-0.5 text-[11px] font-medium text-white"
                >
                  停止
                </button>
              </div>
            )}
            <div className="flex items-end gap-2">
              <button
                type="button"
                onClick={handleToggleMobileVoice}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors ${
                  listeningVoice
                    ? 'border-[#FA5151] bg-[#FA5151] text-white'
                    : 'border-[#191919]/75 text-[#191919] active:bg-black/5'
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
                className="max-h-28 min-h-[38px] flex-1 resize-none rounded-[6px] bg-white px-3 py-2 text-[15px] leading-snug text-[#191919] placeholder-[#B2B2B2] outline-none"
              />
              <button
                type="button"
                disabled={!draft.trim() || sending}
                onClick={() => void handleSend()}
                className="flex h-[38px] shrink-0 items-center justify-center rounded-[6px] bg-indigo-600 px-3.5 text-[14.5px] font-medium text-white active:bg-indigo-700 disabled:bg-indigo-200 disabled:text-white/90"
                aria-label="发送"
              >
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : '发送'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 2: INTERACTIVE SPACES ================= */}
      {tab==='docs' && <div className="flex shrink-0 justify-around border-b bg-white py-2">
        {(['spaces','md','podcasts','questions'] as const).map((key,i)=><button key={key} onClick={()=>setDocsSubTab(key)} className={'rounded-xl px-3 py-2 text-sm '+(docsSubTab===key?'bg-indigo-50 font-semibold text-indigo-700':'text-[#71717a]')}>{['空间','文档','播客','议题'][i]}</button>)}
      </div>}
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
                      src={resolveUrl(sp.previewUrl)}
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
                        coverUrl={pod.coverUrl ? resolveUrl(pod.coverUrl) : undefined}
                        audioUrl={resolveUrl(pod.relativeUrl)}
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
      {tab==='tasks' && (<div className="min-h-0 flex-1 space-y-3 overflow-auto p-4">
        <div className="md-task-hero rounded-2xl">
          <div className="flex justify-between"><span>任务概览</span><button className="text-xs" onClick={()=>void loadBootstrap(true)}>刷新</button></div>
          <strong>{runningTasksCount}<small> 项进行中</small></strong>
          <button onClick={()=>setTab('chat')}>{data.hasPendingPermission||data.pendingMuseProposal||data.workflow?.phase?.startsWith('awaiting')?'等待确认 · 前往 Muse 处理':'向 Muse 分配新任务'} <ChevronRight size={14}/></button>
        </div>
        <div className="flex gap-2">{(['全部','运行中','异常'] as const).map(name=><button className={'rounded-full px-4 py-2 text-sm '+(taskFilter===name?'bg-indigo-600 text-white':'bg-white')} key={name} onClick={()=>filterTasks(name)}>{name}</button>)}</div>
          <section className="border-y border-[#E5E5E5] bg-white px-4 py-3.5">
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

      {/* ================= AUTHENTIC WECHAT BOTTOM TAB BAR (#F7F7F7, #07C160 Active) ================= */}
      <nav
        className={`${
          hideOuterChromeOnPhone ? 'hidden lg:grid' : 'grid'
        } shrink-0 grid-cols-5 border-t border-[#E5E5E5] bg-[#F7F7F7]`}
        style={{ paddingBottom: 'max(6px, env(safe-area-inset-bottom))' }}
      >
        {(
          [
            { id: 'groups', label: '消息', icon: Users, badge: busyOrgMembersCount },
            { id: 'chat', label: 'Muse', icon: MessageSquare, badge: data.pendingMuseProposal ? 1 : 0 },
            { id: 'tasks', label: '工作台', icon: Terminal, badge: runningTasksCount },
            {
              id: 'docs',
              label: '资源',
              icon: FileText,
              badge: data.mdDocs.length + (data.podcasts || []).length + openQuestionsCount
            },
            { id: 'console', label: '我的', icon: User, badge: 0 }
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
                active ? 'text-indigo-600' : 'text-[#191919]'
              }`}
            >
              <div className="relative">
                <Icon className={`h-[22px] w-[22px] ${active ? 'stroke-[2.2]' : 'stroke-[1.7]'}`} />
                {it.badge > 0 && (
                  <span className="absolute -right-2.5 -top-1 rounded-full bg-[#FA5151] px-1 text-[9.5px] font-bold leading-tight text-white tabular-nums">
                    {it.badge > 99 ? '99' : it.badge}
                  </span>
                )}
              </div>
              <span className={`text-[10.5px] ${active ? 'font-semibold text-indigo-600' : 'text-[#555555]'}`}>
                {it.label}
              </span>
            </button>
          );
        })}
      </nav>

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
              href={resolveUrl(activeSpace.relativeUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-[#191919] active:bg-black/5"
              aria-label="新标签打开"
            >
              <ExternalLink className="h-4.5 w-4.5" />
            </a>
          </div>
          <iframe
            src={resolveUrl(activeSpace.relativeUrl)}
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
              <MobileRichText text={activeDoc.content} />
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
      <MobileQrScannerModal
        open={showQrScanner}
        onClose={() => setShowQrScanner(false)}
        onDetected={(raw) => void handleQrDetected(raw)}
      />
      <SwipeBackIndicator state={swipeBackState} />
    </div>
  );
};
