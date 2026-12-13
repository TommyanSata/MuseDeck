import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import {
  AlertCircle,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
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
  Plus,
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
import { MobileOrgView } from './MobileOrgView';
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

  const [tab, setTab] = useState<MobileTab>('groups');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [proposingGroup, setProposingGroup] = useState(false);
  const [docsSubTab, setDocsSubTab] = useState<'md' | 'podcasts' | 'questions'>('md');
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
  });

  const [draft, setDraft] = useState<string>(() => localStorage.getItem(STORAGE_DRAFT_KEY) || '');
  const [sending, setSending] = useState(false);
  const [refreshingQuotas, setRefreshingQuotas] = useState(false);
  const [capturingSpace, setCapturingSpace] = useState(false);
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
  const [orgHasSubView, setOrgHasSubView] = useState(false);
  const orgBackHandlerRef = useRef<(() => boolean) | null>(null);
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
    if (/^https?:\/\//i.test(relPath)) return relPath;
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

  const apiFetch = useCallback(
    async <T,>(url: string, init?: RequestInit): Promise<T & { ok?: boolean; unauthorized?: boolean; error?: string }> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(init?.headers as Record<string, string>)
      };
      if (tokenRef.current) {
        headers['Authorization'] = `Bearer ${tokenRef.current}`;
      }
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
      if (resp.status === 401 || json.unauthorized) {
        localStorage.removeItem(STORAGE_TOKEN_KEY);
        setToken('');
      }
      return json;
    },
    [resolveUrl]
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
      localStorage.setItem(STORAGE_DRAFT_KEY, draft);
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
      const baseDraft = draft ? `${draft} ` : '';
      rec.onresult = (ev) => {
        let spoken = '';
        for (let i = 0; i < ev.results.length; i += 1) {
          spoken += ev.results[i][0]?.transcript || '';
        }
        if (spoken.trim()) {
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
    if (!text || sending) return;
    if (clearComposer) setDraft('');
    setSending(true);
    // Optimistic append for instant zero-lag feel
    const nowTime = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    setData((prev) => ({
      ...prev,
      messages: [...prev.messages, { role: 'user', text, time: nowTime }]
    }));
    setTimeout(() => chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 30);

    try {
      const res = await apiFetch<{ ok: boolean; message?: string }>('/api/mobile/chat/send', {
        method: 'POST',
        body: JSON.stringify({ text })
      });
      if (!res.ok) {
        showToast(res.message || res.error || '发送失败，请重试');
      }
    } catch {
      showToast('网络不稳定，消息可能未送达');
    } finally {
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

  const handleLogout = () => {
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    localStorage.removeItem(STORAGE_CACHE_KEY);
    setToken('');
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
    if (showQrScanner) {
      setShowQrScanner(false);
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
  }, [showQrScanner, token, showPwaGuide, activeSpace, activeDoc, tab]);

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

  // ================= UNPAIRED SCREEN =================
  if (!token) {
    return (
      <div
        className="flex min-h-[100dvh] flex-col items-center justify-center bg-[#f8f9fb] px-5"
        style={{
          paddingTop: 'max(24px, env(safe-area-inset-top))',
          paddingBottom: 'max(24px, env(safe-area-inset-bottom))'
        }}
      >
        {toast && (
          <div className="pointer-events-none fixed left-1/2 top-14 z-[85] -translate-x-1/2 rounded-full bg-[#0f172a]/95 px-4 py-2 text-[12.5px] font-medium text-white shadow-popover">
            {toast}
          </div>
        )}

        <div className="w-full max-w-sm rounded-3xl border border-[#dfe3ec] bg-white p-6 shadow-popover">
          <div className="flex items-center gap-3">
            <img
              src={isNativeShell ? './icon.png' : '/m/icon.png'}
              alt="MuseDeck"
              className="h-11 w-11 rounded-2xl border border-[#e5e7ee] bg-[#0f172a] object-cover shadow-2xs"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
            />
            <div>
              <h1 className="text-[18px] font-bold tracking-tight text-[#0f172a]">
                MuseDeck 随身工作台
              </h1>
              <p className="text-[12px] text-[#64748b]">免 VPN 直连电脑端 · 群聊协作与全屏空间</p>
            </div>
          </div>

          {pairingBusy ? (
            <div className="mt-6 flex flex-col items-center gap-2 py-6 text-[13px] text-[#52525b]">
              <Loader2 className="h-6 w-6 animate-spin text-[#18181b]" />
              <span>正在验证设备配对凭证...</span>
            </div>
          ) : (
            <form onSubmit={(e) => void handlePinPair(e)} className="mt-5 space-y-4">
              {/* Primary 1-Tap QR Camera Scan Button */}
              <button
                type="button"
                onClick={() => {
                  setPairError('');
                  setShowQrScanner(true);
                }}
                className="flex w-full items-center justify-center gap-2.5 rounded-2xl bg-gradient-to-r from-[#0f172a] to-[#1e293b] py-3.5 text-[14.5px] font-semibold text-white shadow-card active:scale-[0.99]"
              >
                <QrCode className="h-5 w-5 text-emerald-400" />
                <span>扫码一键直连电脑端</span>
              </button>

              <div className="flex items-center gap-2 text-[11px] text-[#94a3b8]">
                <span className="h-px flex-1 bg-[#e5e7ee]" />
                <span>或手动填写地址与配对码</span>
                <span className="h-px flex-1 bg-[#e5e7ee]" />
              </div>

              {isNativeShell && (
                <div>
                  <label className="mb-1.5 block text-[12px] font-medium text-[#3f3f46]">
                    电脑端 MuseDeck 地址（公网域名 / 局域网 IP / 完整配对链接）
                  </label>
                  <input
                    type="url"
                    value={serverInput}
                    onChange={(e) => setServerInput(e.target.value)}
                    placeholder="https://fmc-hub.xxxx.ts.net 或 http://192.168.1.5:18787"
                    className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3.5 py-2.5 font-mono text-[12.5px] text-[#0f172a] outline-none focus:border-[#0f172a]"
                  />
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-[#3f3f46]">
                  临时 6 位配对码 / 自定义固定配对码
                </label>
                <input
                  type="text"
                  autoComplete="one-time-code"
                  maxLength={32}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.slice(0, 32))}
                  placeholder="输入 6 位临时码或自定义固定码"
                  className="w-full rounded-xl border border-[#e4e4e7] bg-white px-4 py-3 text-center font-mono text-[18px] font-bold tracking-[0.12em] text-[#111827] outline-none focus:border-[#18181b]"
                />
              </div>

              <div>
                <label className="mb-1 block text-[12px] font-medium text-[#3f3f46]">
                  设备备注（可选）
                </label>
                <input
                  value={deviceNickname}
                  onChange={(e) => setDeviceNickname(e.target.value)}
                  placeholder="例如 我的手机 / 实验室平板"
                  className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3.5 py-2.5 text-[13.5px] text-[#111827] outline-none focus:border-[#18181b]"
                />
              </div>

              {pairError && (
                <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-700">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{pairError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={pinInput.trim().length < 4 && !serverInput.includes('#pair=')}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#0f172a] bg-white py-2.5 text-[13.5px] font-semibold text-[#0f172a] active:bg-[#f1f5f9] disabled:opacity-40"
              >
                <KeyRound className="h-4 w-4" />
                验证配对码连接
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

  return (
    <div className="flex h-[100dvh] w-full max-w-[100vw] flex-col overflow-hidden bg-[#f8f9fb] text-[#0f172a]">
      {/* Toast Notification */}
      {toast && (
        <div className="pointer-events-none fixed left-1/2 top-14 z-50 -translate-x-1/2 rounded-full bg-[#0f172a]/95 px-4 py-2 text-[12.5px] font-medium text-white shadow-popover">
          {toast}
        </div>
      )}

      {/* Top Safe-Area Header */}
      <header
        className="flex shrink-0 items-center justify-between border-b border-[#e5e7ee] bg-white/95 px-4 pb-2.5 backdrop-blur-md"
        style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
      >
        <div className="flex items-center gap-2.5">
          <img
            src={isNativeShell ? './icon.png' : '/m/icon.png'}
            alt="Muse"
            className="h-8 w-8 rounded-xl border border-[#e5e7ee] bg-[#0f172a] object-cover shadow-2xs"
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).style.display = 'none';
            }}
          />
          <div>
            <div className="flex items-center gap-1.5 text-[15px] font-bold tracking-[-0.01em] leading-tight text-[#0f172a]">
              <span>MuseDeck</span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                  connState === 'online'
                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70'
                    : 'bg-amber-50 text-amber-700 ring-1 ring-amber-200/70'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    connState === 'online' ? 'bg-emerald-500' : 'animate-pulse bg-amber-500'
                  }`}
                />
                {connState === 'online' ? (isLanNow ? '局域网' : '公网实时') : '重连中'}
              </span>
            </div>
            <div className="text-[11px] text-[#64748b]">
              {data.museLive.isBusy
                ? data.museLive.statusText || 'Muse 正在深度思考中...'
                : busyOrgMembersCount > 0
                  ? `${busyOrgMembersCount} 位 CLI 员工正在执行任务`
                  : data.endpoints.desktopHost
                    ? `${data.endpoints.desktopHost} · ${data.activePresetName}`
                    : data.activePresetName}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {!isStandalonePwa && (
            <button
              type="button"
              onClick={() => setShowPwaGuide(true)}
              className="rounded-xl border border-[#e2e5ec] bg-[#f8f9fb] px-2.5 py-1 text-[11px] font-semibold text-[#334155] active:bg-[#eef0f5]"
            >
              加桌面
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadBootstrap(true)}
            className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#e2e5ec] bg-white text-[#475569] shadow-2xs active:bg-[#f1f5f9]"
            aria-label="刷新同步"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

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
          onSubDepthChange={setOrgHasSubView}
          showToast={showToast}
        />
      )}

      {/* ================= TAB 1: CHAT ================= */}
      {tab === 'chat' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-3 overflow-y-auto px-3.5 py-4">
            {data.messages.length === 0 ? (
              <div className="mx-auto mt-10 max-w-xs rounded-2xl border border-[#eaecef] bg-white p-5 text-center">
                <Sparkles className="mx-auto h-7 w-7 text-[#18181b]" />
                <div className="mt-2.5 text-[14.5px] font-semibold text-[#111827]">
                  已直连桌面 Muse 总管
                </div>
                <p className="mt-1 text-[12.5px] leading-relaxed text-[#71717a]">
                  直接发消息即可让云端 Muse 调研或调度你电脑上的 Codex / Claude / Antigravity 干活，无需 VPN。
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
                      <div className="w-full max-w-[92%] rounded-xl border border-[#eaecef] bg-white px-3 py-1.5 text-[11.5px] text-[#71717a]">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedProtocols((p) => ({ ...p, [idx]: !p[idx] }))
                          }
                          className="flex w-full items-center justify-between gap-2 text-left"
                        >
                          <span className="truncate font-medium">
                            ⚡ 系统同步 / 执行回执（已折叠）
                          </span>
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                          )}
                        </button>
                        {expanded && (
                          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap border-t border-[#f1f1f3] pt-2 font-mono text-[11px] text-[#52525b]">
                            {m.text}
                          </pre>
                        )}
                      </div>
                    </div>
                  );
                }

                const options = !isUser && idx === latestMuseIdx ? extractLetterOptions(displayText) : [];
                const matchedSpace = m.spaceCard
                  ? data.spaces.find((s) =>
                      s.title.includes(m.spaceCard!.title.slice(0, 8))
                    ) || data.spaces[0]
                  : null;
                const matchedDoc = m.mdCard
                  ? data.mdDocs.find((d) =>
                      d.title.includes(m.mdCard!.title.slice(0, 8))
                    ) || data.mdDocs[0]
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
                  <div
                    key={idx}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 shadow-bubble ${
                        isUser
                          ? 'rounded-br-sm bg-gradient-to-br from-[#0f172a] to-[#1e293b] text-white'
                          : 'rounded-bl-sm border border-[#e5e7ee] bg-white text-[#0f172a]'
                      }`}
                    >
                      {displayText && <MobileRichText text={displayText} dark={isUser} />}

                      {/* Inline Images */}
                      {m.images && m.images.length > 0 && (
                        <div className="mt-2 space-y-2">
                          {m.images.map((im, iIdx) => (
                            <a
                              key={iIdx}
                              href={im.src}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="block overflow-hidden rounded-xl border border-[#eaecef]"
                            >
                              <img
                                src={im.src}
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
                          onClick={() => {
                            if (matchedSpace) setActiveSpace(matchedSpace);
                            else setTab('spaces');
                          }}
                          className="mt-2.5 flex w-full items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-2.5 text-left active:bg-indigo-100"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-indigo-700">
                              <Sparkles className="h-3.5 w-3.5" />
                              交互式 HTML 空间
                            </div>
                            <div className="truncate text-[13px] font-semibold text-[#111827]">
                              {m.spaceCard.title}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11.5px] font-medium text-white">
                            全屏打开
                          </span>
                        </button>
                      )}

                      {/* Inline MD Document Card */}
                      {m.mdCard && (
                        <button
                          type="button"
                          onClick={() => {
                            if (matchedDoc) void handleOpenDoc(matchedDoc);
                            else {
                              setTab('docs');
                              setDocsSubTab('md');
                            }
                          }}
                          className="mt-2.5 flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2.5 text-left active:bg-emerald-100"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                              <FileText className="h-3.5 w-3.5" />
                              Markdown 文档
                            </div>
                            <div className="truncate text-[13px] font-semibold text-[#111827]">
                              {m.mdCard.title}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11.5px] font-medium text-white">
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
                            coverUrl={matchedPodcast?.coverUrl || m.podcastCard.coverUrl}
                            audioUrl={matchedPodcast?.relativeUrl || m.podcastCard.audioUrl}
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
                                    durationText: m.podcastCard!.durationText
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
                                    audioUrl: `/p/${encodeURIComponent(json.podcast.id)}?k=${encodeURIComponent(json.podcast.key)}`,
                                    coverUrl: json.podcast.coverPath
                                      ? `/p/${encodeURIComponent(json.podcast.id)}/cover?k=${encodeURIComponent(json.podcast.key)}`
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
                        <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[#f1f1f3] pt-2.5">
                          {options.map((opt) => (
                            <button
                              key={opt.letter}
                              type="button"
                              onClick={() => void handleSend(opt.letter, false)}
                              className="inline-flex items-center gap-1 rounded-xl border border-[#18181b] bg-[#fafafa] px-3 py-1.5 text-[12px] font-semibold text-[#111827] active:bg-[#18181b] active:text-white"
                            >
                              选 {opt.letter}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {m.time && (
                      <span className="mt-1 px-1 text-[10.5px] text-[#a1a1aa]">{m.time}</span>
                    )}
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

          {/* Sticky Composer */}
          <div className="shrink-0 border-t border-[#e5e7ee] bg-white/95 px-3 py-2 backdrop-blur-md">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void handleToggleAutonomous()}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  data.autonomousThinkingEnabled !== false
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-[#e2e5ec] bg-[#f8f9fb] text-[#64748b]'
                }`}
              >
                <Lightbulb className="h-3 w-3" />
                <span>自主思考：{data.autonomousThinkingEnabled !== false ? '开' : '关'}</span>
              </button>
              <button
                type="button"
                disabled={!draft.trim() || proposingGroup}
                onClick={() => void handleLaunchGroupProposal(draft)}
                className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50/80 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 active:bg-indigo-100 disabled:opacity-40"
              >
                {proposingGroup ? <Loader2 className="h-3 w-3 animate-spin" /> : <Users className="h-3 w-3" />}
                建群组队
              </button>
            </div>
            {listeningVoice && (
              <div className="mb-1.5 flex items-center justify-between rounded-xl bg-red-50 px-3 py-1.5 text-[11.5px] text-red-700">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" />
                  正在听你说话并实时转文字...
                </span>
                <button
                  type="button"
                  onClick={handleToggleMobileVoice}
                  className="rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-medium text-white"
                >
                  停止
                </button>
              </div>
            )}
            <div className="flex items-end gap-2">
              <textarea
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder="给 Muse 总管发指令（免 VPN 直连电脑）..."
                className="max-h-28 min-h-[40px] flex-1 resize-none rounded-2xl border border-[#dfe3ec] bg-[#fafbfc] px-3.5 py-2.5 text-[14.5px] leading-snug text-[#0f172a] shadow-composer outline-none focus:border-[#0f172a] focus:bg-white"
              />
              <button
                type="button"
                onClick={handleToggleMobileVoice}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border active:scale-95 ${
                  listeningVoice
                    ? 'border-red-500 bg-red-600 text-white'
                    : 'border-[#e2e5ec] bg-white text-[#475569] shadow-2xs'
                }`}
                aria-label="语音输入"
              >
                {listeningVoice ? <Square className="h-4 w-4 fill-current" /> : <Mic className="h-5 w-5" />}
              </button>
              <button
                type="button"
                disabled={!draft.trim() || sending}
                onClick={() => void handleSend()}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#0f172a] text-white shadow-2xs active:scale-95 disabled:opacity-35"
                aria-label="发送"
              >
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-5 w-5" />}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 2: INTERACTIVE SPACES ================= */}
      {tab === 'spaces' && (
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
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#18181b] px-3 py-2 text-[12px] font-medium text-white active:bg-[#27272a] disabled:opacity-50"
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
      {tab === 'docs' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 border-b border-[#eaecef] bg-white px-4 py-2.5">
            <div className="grid grid-cols-3 rounded-xl bg-[#f4f4f5] p-1">
              <button
                type="button"
                onClick={() => setDocsSubTab('md')}
                className={`rounded-lg py-1.5 text-[12px] font-semibold transition-colors ${
                  docsSubTab === 'md' ? 'bg-white text-[#111827] shadow-2xs' : 'text-[#71717a]'
                }`}
              >
                📝 MD ({data.mdDocs.length})
              </button>
              <button
                type="button"
                onClick={() => setDocsSubTab('podcasts')}
                className={`rounded-lg py-1.5 text-[12px] font-semibold transition-colors ${
                  docsSubTab === 'podcasts' ? 'bg-white text-[#111827] shadow-2xs' : 'text-[#71717a]'
                }`}
              >
                🎧 播客 ({(data.podcasts || []).length})
              </button>
              <button
                type="button"
                onClick={() => setDocsSubTab('questions')}
                className={`rounded-lg py-1.5 text-[12px] font-semibold transition-colors ${
                  docsSubTab === 'questions' ? 'bg-white text-[#111827] shadow-2xs' : 'text-[#71717a]'
                }`}
              >
                💡 议题 ({openQuestionsCount})
              </button>
            </div>
          </div>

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
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#18181b] px-3 py-1.5 text-[11.5px] font-medium text-white active:bg-[#27272a] disabled:opacity-50"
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
              data.mdDocs.length === 0 ? (
                <div className="mt-8 rounded-2xl border border-dashed border-[#d4d4d8] bg-white p-6 text-center">
                  <FileText className="mx-auto h-7 w-7 text-[#a1a1aa]" />
                  <div className="mt-2 text-[13.5px] font-semibold text-[#111827]">
                    暂无收录的 Markdown 文档
                  </div>
                  <p className="mt-1 text-[12px] text-[#71717a]">
                    Muse 输出的调研报告、精读提炼或导出的 .md 文件都会自动收录在这里随时精读。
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
              )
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
                    className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#18181b] px-3 py-2 text-[12.5px] font-medium text-white disabled:opacity-40"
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

      {/* ================= TAB 4: CONSOLE & CONNECTION ================= */}
      {tab === 'console' && (
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {/* Connection & Dual-Endpoint Switch Card */}
          <section className="rounded-2xl border border-[#eaecef] bg-white p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[#111827]">
                {isLanNow ? (
                  <Wifi className="h-4 w-4 text-emerald-600" />
                ) : (
                  <Globe className="h-4 w-4 text-indigo-600" />
                )}
                连接通道与提速切换
              </div>
              <span className="rounded-full bg-[#f4f4f5] px-2 py-0.5 text-[11px] font-medium text-[#52525b]">
                {deviceName || '已配对设备'}
              </span>
            </div>

            <div className="mt-2.5 space-y-1.5 text-[12px] text-[#52525b]">
              <div>
                当前访问：<span className="font-mono text-[#111827]">{serverBase || window.location.origin}</span>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              {!isLanNow && data.endpoints.lanUrl && (
                <button
                  type="button"
                  onClick={() => handleSwitchEndpoint(data.endpoints.lanUrl)}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-[12px] font-semibold text-white active:bg-emerald-700"
                >
                  <Wifi className="h-3.5 w-3.5" />
                  在家切局域网（5ms 秒连）
                </button>
              )}
              {isLanNow && data.endpoints.publicUrl && (
                <button
                  type="button"
                  onClick={() => handleSwitchEndpoint(data.endpoints.publicUrl)}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#18181b] px-3 py-2 text-[12px] font-semibold text-white"
                >
                  <Globe className="h-3.5 w-3.5" />
                  外出切公网 HTTPS 通道
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowQrScanner(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-2 text-[12px] font-medium text-[#111827] active:bg-[#eef0f5]"
              >
                <QrCode className="h-3.5 w-3.5" />
                扫码切换电脑
              </button>
              {!isStandalonePwa && !isNativeShell && (
                <button
                  type="button"
                  onClick={() => setShowPwaGuide(true)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-2 text-[12px] font-medium text-[#111827]"
                >
                  <Download className="h-3.5 w-3.5" />
                  添加到手机桌面
                </button>
              )}
            </div>
          </section>

          {/* Host Keep-Awake & System Health + Org Decision Mode */}
          {data.systemHealth && (
            <section className="rounded-2xl border border-[#e5e7ee] bg-white p-4 shadow-card">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[14px] font-semibold text-[#0f172a]">
                  <ShieldCheck className={`h-4 w-4 ${data.systemHealth.keepAwakeActive ? 'text-emerald-600' : 'text-[#94a3b8]'}`} />
                  电脑端健康与防休眠
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                    data.systemHealth.keepAwakeActive
                      ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80'
                      : 'bg-[#f1f5f9] text-[#64748b]'
                  }`}
                >
                  {data.systemHealth.keepAwakeActive ? '防休眠守护中' : '常规省电'}
                </span>
              </div>
              <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl border border-[#eef0f4] bg-[#f8f9fb] p-2">
                  <div className="font-mono text-[13px] font-bold text-[#0f172a] tabular-nums">
                    {Math.round(data.systemHealth.freeMemMb / 1024 * 10) / 10} GB
                  </div>
                  <div className="text-[10.5px] text-[#64748b]">可用内存</div>
                </div>
                <div className="rounded-xl border border-[#eef0f4] bg-[#f8f9fb] p-2">
                  <div className="font-mono text-[13px] font-bold text-[#0f172a] tabular-nums">
                    {data.systemHealth.freeDiskGb ?? '—'} GB
                  </div>
                  <div className="text-[10.5px] text-[#64748b]">剩余磁盘</div>
                </div>
                <div className="rounded-xl border border-[#eef0f4] bg-[#f8f9fb] p-2">
                  <div className="font-mono text-[13px] font-bold text-[#0f172a] tabular-nums">
                    {data.systemHealth.activeTasks}
                  </div>
                  <div className="text-[10.5px] text-[#64748b]">运行任务</div>
                </div>
              </div>
            </section>
          )}

          {/* Live CLI 5h & Weekly Quota Radar (Antigravity + Codex) */}
          <section className="rounded-2xl border border-[#e5e7ee] bg-white p-4 shadow-card">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[#0f172a]">
                <Terminal className="h-4 w-4 text-emerald-600" />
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
                className="inline-flex items-center gap-1 rounded-xl border border-[#e2e5ec] bg-[#f8f9fb] px-2.5 py-1 text-[11.5px] font-medium text-[#334155] active:bg-[#eef0f5] disabled:opacity-50"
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
                  <p className="mt-2 text-[12px] text-[#64748b]">
                    点击右上角「刷新额度」实时读取本机 Antigravity (`agy usage`) 与 Codex (`app-server`) 的 5h 与周限余量；群聊成员额度耗尽时 Muse 将自动排程恢复后续跑。
                  </p>
                );
              }
              return (
                <div className="mt-3 space-y-3">
                  {entries.map((q) => (
                    <div key={q.cliId} className="rounded-xl border border-[#eef0f4] bg-[#fafbfc] p-2.5">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="font-semibold text-[#0f172a] capitalize">
                          {q.cliId === 'antigravity' ? 'Antigravity CLI' : q.cliId === 'codex' ? 'Codex CLI' : q.cliId}
                        </span>
                        <span className="text-[10.5px] text-[#64748b]">{q.source}</span>
                      </div>
                      <QuotaMeterPills quota={q} compact />
                    </div>
                  ))}
                </div>
              );
            })()}
          </section>

          {/* Team Decision Mode Switcher */}
          <section className="rounded-2xl border border-[#e5e7ee] bg-white p-4 shadow-card">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[#0f172a]">
              <Sliders className="h-4 w-4 text-[#0f172a]" />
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
                  className={`rounded-xl border py-2 text-[12px] font-semibold transition-all ${
                    (data.orgDecisionMode || 'smart') === m.id
                      ? 'border-[#0f172a] bg-[#0f172a] text-white shadow-2xs'
                      : 'border-[#e2e5ec] bg-[#f8f9fb] text-[#475569]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </section>

          {/* Local CLI Permission & Fleet */}
          <section className="rounded-2xl border border-[#e5e7ee] bg-white p-4 shadow-card">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-[#111827]">
              <Shield className="h-4 w-4 text-[#18181b]" />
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
                    }
                  }}
                  className={`rounded-xl border py-2 text-[12px] font-medium ${
                    data.permissionLevel === p.id
                      ? 'border-[#18181b] bg-[#18181b] text-white'
                      : 'border-[#e4e4e7] bg-[#fafafa] text-[#3f3f46]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {data.enabledClis.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[#f1f1f3] pt-3">
                {data.enabledClis.map((c) => (
                  <span
                    key={c.id}
                    className="rounded-lg bg-[#f4f4f5] px-2 py-1 font-mono text-[11px] text-[#27272a]"
                  >
                    {c.id} · {c.defaultModel}
                  </span>
                ))}
              </div>
            )}
          </section>

          {/* Live CLI Execution Logs */}
          <section className="rounded-2xl border border-[#eaecef] bg-white p-4">
            <div className="mb-2.5 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-[#111827]">
                <Terminal className="h-4 w-4 text-[#18181b]" />
                最近本地 CLI 执行记录
              </div>
              <span className="text-[11px] text-[#71717a]">{data.recentCliMessages.length} 条</span>
            </div>

            {data.recentCliMessages.length === 0 ? (
              <div className="py-5 text-center text-[12px] text-[#a1a1aa]">
                暂无 CLI 调度记录
              </div>
            ) : (
              <div className="space-y-2">
                {data.recentCliMessages.map((msg) => {
                  const expanded = Boolean(expandedCliIds[msg.id]);
                  const isRunning = msg.status === 'running';
                  return (
                    <div
                      key={msg.id}
                      className="rounded-xl border border-[#eaecef] bg-[#fafafa] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedCliIds((p) => ({ ...p, [msg.id]: !p[msg.id] }))
                          }
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#111827]">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                isRunning
                                  ? 'animate-pulse bg-amber-500'
                                  : msg.status === 'error'
                                    ? 'bg-red-500'
                                    : 'bg-emerald-500'
                              }`}
                            />
                            <span className="truncate">
                              {msg.agentId || msg.source}
                              {msg.model ? ` (${msg.model})` : ''}
                            </span>
                            <span className="ml-auto shrink-0 font-normal text-[10.5px] text-[#a1a1aa]">
                              {formatTimeShort(msg.createdAt)}
                            </span>
                          </div>
                          <div className="mt-1 line-clamp-2 text-[12px] text-[#52525b]">
                            {msg.title || msg.content.slice(0, 100)}
                          </div>
                        </button>
                        {isRunning && msg.taskId && (
                          <button
                            type="button"
                            onClick={async () => {
                              await apiFetch('/api/mobile/tasks/cancel', {
                                method: 'POST',
                                body: JSON.stringify({ taskId: msg.taskId })
                              });
                              showToast('已发送终止任务信号');
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-red-600 px-2 py-1 text-[11px] font-medium text-white"
                          >
                            <StopCircle className="h-3 w-3" />
                            终止
                          </button>
                        )}
                      </div>
                      {expanded && (
                        <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-lg border border-[#eaecef] bg-white p-2.5 font-mono text-[11px] text-[#27272a]">
                          {msg.content}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-1.5 rounded-2xl border border-red-200 bg-white py-3 text-[13px] font-medium text-red-600 active:bg-red-50"
          >
            <LogOut className="h-4 w-4" />
            退出当前设备登录（重新配对）
          </button>
        </div>
      )}

      {/* ================= BOTTOM TAB BAR (5 Flagship v1.1 Tabs) ================= */}
      <nav
        className="grid shrink-0 grid-cols-5 border-t border-[#e5e7ee] bg-white/95 backdrop-blur-md"
        style={{ paddingBottom: 'max(6px, env(safe-area-inset-bottom))' }}
      >
        {(
          [
            { id: 'groups', label: '群聊', icon: Users, badge: busyOrgMembersCount, badgeCls: 'bg-red-500' },
            { id: 'chat', label: 'Muse', icon: MessageSquare, badge: data.pendingMuseProposal ? 1 : 0, badgeCls: 'bg-indigo-600' },
            { id: 'spaces', label: '空间', icon: Sparkles, badge: data.spaces.length, badgeCls: 'bg-[#0f172a]' },
            {
              id: 'docs',
              label: '文档',
              icon: FileText,
              badge: data.mdDocs.length + (data.podcasts || []).length + openQuestionsCount,
              badgeCls: 'bg-[#0f172a]'
            },
            { id: 'console', label: '控制台', icon: Terminal, badge: runningTasksCount, badgeCls: 'bg-amber-500' }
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
                active ? 'text-[#0f172a]' : 'text-[#94a3b8]'
              }`}
            >
              {active && (
                <span className="absolute top-0 left-1/2 h-[2.5px] w-7 -translate-x-1/2 rounded-b-full bg-[#0f172a]" />
              )}
              <div className="relative">
                <Icon className="h-5 w-5" />
                {it.badge > 0 && (
                  <span
                    className={`absolute -right-2.5 -top-1 rounded-full px-1 text-[9.5px] font-bold leading-tight text-white tabular-nums ${it.badgeCls}`}
                  >
                    {it.badge > 99 ? '99' : it.badge}
                  </span>
                )}
              </div>
              <span className={`text-[10.5px] ${active ? 'font-bold' : 'font-medium'}`}>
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
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[#eaecef] bg-white px-3 pb-2.5"
            style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
          >
            <button
              type="button"
              onClick={() => setActiveSpace(null)}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#f4f4f5] text-[#111827]"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1 truncate text-center text-[13.5px] font-semibold text-[#111827]">
              {activeSpace.title}
            </div>
            <a
              href={resolveUrl(activeSpace.relativeUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#e4e4e7] text-[#52525b]"
              aria-label="新标签打开"
            >
              <ExternalLink className="h-4 w-4" />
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
            className="flex shrink-0 items-center justify-between gap-2 border-b border-[#eaecef] bg-white px-3 pb-2.5"
            style={{ paddingTop: 'max(10px, env(safe-area-inset-top))' }}
          >
            <button
              type="button"
              onClick={() => setActiveDoc(null)}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#f4f4f5] text-[#111827]"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1 truncate text-center text-[13.5px] font-semibold text-[#111827]">
              {activeDoc.doc.title}
            </div>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(activeDoc.content);
                setCopiedDoc(true);
                setTimeout(() => setCopiedDoc(false), 1800);
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#18181b] px-2.5 text-[11.5px] font-medium text-white"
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
