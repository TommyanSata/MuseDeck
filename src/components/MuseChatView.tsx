import { ComposerQueueStack, useComposerQueue } from './ui/ComposerQueueStack';
import { MuseBotCapabilityDrawer } from './MuseBotCapabilityDrawer';
import type { WorkflowMarketItem } from '../../electron/workflowYaml';
import { TurnStepsGroup } from './ui/TurnStepsGroup';
import { NextSteps, splitNext } from './ui/NextSteps';
import { isProjectRequest } from '../../electron/actionCatalog';
import {MuseReports,SecretaryIntro} from './ProjectLaunch';
import { MuseActions, type ActionHandle } from './MuseActions';
import React, { useMemo, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUp,
  BookMarked,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FolderInput,
  Globe,
  Headphones,
  HelpCircle,
  Layers,
  Lightbulb,
  Link2,
  Loader2,
  Maximize2,
  MessageSquare,
  Mic,
  PanelRight,
  Pin,
  PinOff,
  Plus,
  Radio,
  Reply,
  ScrollText,
  Send,
  Smartphone,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Users,
  X,
  XCircle
} from 'lucide-react';
import {
  DetectedCli,
  FmcState,
  MuseActivityTrace,
  MuseChatMessage,
  MuseThreadRuntimeStatus,
  OrgChatGroup,
  PermissionLevel,
  PublishedMdDocItem,
  PublishedPodcastItem,
  PublishedSpaceItem,
  TunnelStatusEvent,
  WorkflowRunState
} from '../types';
import { EmbeddedBrowserSlot } from './EmbeddedBrowserSlot';
import { DecisionCardDeck, useDecisionCards, reviseDecision } from './DecisionCardDeck';
import { MemoryProposalBanner } from './MemoryProposalBanner';
import { MobilePairCard } from './MobilePairCard';
import { MusePixelStage } from './MusePixelStage';
import { ChatRichBody, ReplyControls, TextQuestions, prepareTurn, isCardReply } from './MuseReplyView';
import {
  MAIN_MUSE_THREAD_ID,
  SYSTEM_MUSE_THREAD_ID,
  classifyMuseSystemMessage,
  matchMuseTitle
} from '../../electron/museReply';
import { PermissionMenu } from './PermissionMenu';
import { PodcastPlayerCard } from './PodcastPlayerCard';
import { RosterConfirmCard } from './RosterConfirmCard';

interface MuseChatViewProps {
  state: FmcState;
  clis: DetectedCli[];
  tunnelStatus: TunnelStatusEvent;
  workflowStatus: WorkflowRunState | null;
  onChangePermission: (level: PermissionLevel) => Promise<void>;
  onCopyBrief: () => Promise<void>;
  copiedBrief: boolean;
  onNavigateBridge: () => void;
  onNavigateClis: () => void;
  onStateChange?: (next: FmcState) => void;
  onOpenOrgGroup?: (group: OrgChatGroup) => void;
  onUseWorkflow?: (template: WorkflowMarketItem) => void;
  isPopout?: boolean;
  threadId?: string;
  scopeGroup?: OrgChatGroup;
  initialViewMode?: 'native' | 'web';
  headerLeftSlot?: React.ReactNode;
  onBackToMainMuse?: () => void;
  onOpenSystemLogs?: () => void;
}

const QUICK_PROMPTS = [
  '检查本地所有已启用的 CLI 状态与默认模型',
  '发挥你的云端联网与网页操作能力，帮我查最新文档并把核心结论落盘到项目',
  '查看当前未决议题池，结合云端最新实践给我拍板建议'
];

interface PendingAttachment {
  id: string;
  name: string;
  size: number;
  isImage: boolean;
  path?: string;
  previewDataUrl?: string;
}

const MAX_ATTACH_BYTES = 200 * 1024 * 1024;
const MAX_ATTACH_COUNT = 10;

function formatAttachSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Keep last rendered messages per thread in memory across tab switches for instant zero-flash return
let cachedPictures:string[]=[];
let cachedAttachments: PendingAttachment[] = [];
const cachedMessagesByThread = new Map<string, MuseChatMessage[]>();

export const MuseChatView: React.FC<MuseChatViewProps> = ({
  state,
  clis,
  tunnelStatus,
  workflowStatus,
  onChangePermission,
  onCopyBrief,
  copiedBrief,
  onNavigateBridge,
  onNavigateClis,
  onStateChange,
  onOpenOrgGroup,
  onUseWorkflow,
  isPopout = false,
  threadId,
  scopeGroup,
  initialViewMode,
  headerLeftSlot,
  onBackToMainMuse,
  onOpenSystemLogs
}) => {
  const effectiveThreadId = (threadId || MAIN_MUSE_THREAD_ID).trim() || MAIN_MUSE_THREAD_ID;
  const isMainThread = effectiveThreadId === MAIN_MUSE_THREAD_ID;
  const isSystemThread = effectiveThreadId === SYSTEM_MUSE_THREAD_ID;
  const isScopedProject = Boolean(
    scopeGroup && scopeGroup.kind === 'project' && scopeGroup.id !== 'ogrp-proj-default'
  );
  const scopeProjectId = isScopedProject ? scopeGroup?.projectId : undefined;
  const threadBinding = state.muse.threads?.[effectiveThreadId];
  const isUnboundProjectThread = isScopedProject && threadBinding?.status !== 'bound';
  const draftStorageKey = isMainThread
    ? 'musedeck:muse-chat-draft'
    : `musedeck:muse-chat-draft:${effectiveThreadId}`;
  const threadIdRef = useRef(effectiveThreadId);
  threadIdRef.current = effectiveThreadId;
  const unboundRef = useRef(isUnboundProjectThread);
  unboundRef.current = isUnboundProjectThread;
  const [panel,setPanel]=useState<'任务'|'资源'|'活动'|null>(null);
  const [picker,setPicker]=useState<'添加'|'提及'|'调度'|'指令'|null>(null);
  const [showPixelHelper,setShowPixelHelper]=useState(()=>localStorage.getItem('md-pixel')!=='off');
  useEffect(()=>{
    const sync=()=>setShowPixelHelper(localStorage.getItem('md-pixel')!=='off');
    window.addEventListener('musedeck:pixel-changed',sync);
    window.addEventListener('storage',sync);
    return ()=>{window.removeEventListener('musedeck:pixel-changed',sync);window.removeEventListener('storage',sync)};
  },[]);
  const [pictures,setPictures]=useState<string[]>(()=>cachedPictures);
  useEffect(()=>{cachedPictures=pictures},[pictures]);
  const [attachments, setAttachments] = useState<PendingAttachment[]>(() => cachedAttachments);
  useEffect(() => {
    cachedAttachments = attachments;
  }, [attachments]);
  const [fileDragging, setFileDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const fileRef=useRef<HTMLInputElement>(null);
  const field=useRef<HTMLTextAreaElement>(null);
  const totalAttachCount = pictures.length + attachments.length;
  const addFile=async(file:File)=>{
    if (file.size > MAX_ATTACH_BYTES) {
      return alert(`文件「${file.name}」超过 200 MB 上限，请压缩后再发送`);
    }
    const nativePath = window.fmc.getPathForFile?.(file) || '';
    const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name);
    if (nativePath) {
      if (pictures.length + attachments.length >= MAX_ATTACH_COUNT) {
        return alert(`单次最多添加 ${MAX_ATTACH_COUNT} 个文件或图片`);
      }
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      if (isImage && file.size <= 15 * 1024 * 1024) {
        const reader = new FileReader();
        reader.onload = () => {
          setAttachments((old) =>
            old.some((a) => a.path === nativePath)
              ? old
              : [...old, { id, name: file.name, size: file.size, isImage: true, path: nativePath, previewDataUrl: String(reader.result) }].slice(0, MAX_ATTACH_COUNT)
          );
        };
        reader.readAsDataURL(file);
      } else {
        setAttachments((old) =>
          old.some((a) => a.path === nativePath)
            ? old
            : [...old, { id, name: file.name, size: file.size, isImage, path: nativePath }].slice(0, MAX_ATTACH_COUNT)
        );
      }
      field.current?.focus();
      return;
    }
    // Fallback for clipboard-pasted images or non-Electron environments without local file path
    if (isImage) {
      if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > 15 * 1024 * 1024 || pictures.length >= 8) {
        return alert('剪贴板图片最多 8 张（PNG/JPEG/WebP/GIF），单张不超过 15 MB');
      }
      const reader = new FileReader();
      reader.onload = () => setPictures((old) => [...old, String(reader.result)].slice(0, 8));
      reader.readAsDataURL(file);
    } else if (file.size <= 512 * 1024 && /\.(md|txt|json|csv|tsv|ts|tsx|js|jsx|py|css|html|xml|yml|yaml|log|sql|sh|ps1)$/i.test(file.name)) {
      const content = await file.text();
      setInput((prev) => prev + '\n【' + file.name + '】\n' + content + '\n');
    } else {
      alert('请点击左下角「+」使用原生文件选择器添加该文件');
    }
    field.current?.focus();
  };
  const handlePickNativeFiles = async () => {
    if (window.fmc.pickFiles) {
      const picked = await window.fmc.pickFiles({ title: '选择要发送的图片或文件（最大 200 MB）' });
      if (!picked || !picked.length) return;
      const oversize = picked.filter((f) => f.size > MAX_ATTACH_BYTES);
      if (oversize.length > 0) {
        alert(`以下文件超过 200 MB 上限已跳过：${oversize.map((f) => f.name).join('、')}`);
      }
      const valid = picked.filter((f) => f.size <= MAX_ATTACH_BYTES);
      if (valid.length > 0) {
        setAttachments((old) => {
          const next = [...old];
          for (const f of valid) {
            if (next.length + pictures.length >= MAX_ATTACH_COUNT) break;
            if (next.some((a) => a.path === f.path)) continue;
            next.push({
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              name: f.name,
              size: f.size,
              isImage: f.isImage,
              path: f.path,
              previewDataUrl: f.previewDataUrl
            });
          }
          return next;
        });
      }
      field.current?.focus();
    } else {
      fileRef.current?.click();
    }
  };
  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setFileDragging(false);
    const files = Array.from(e.dataTransfer?.files || []);
    if (!files.length) return;
    for (const f of files.slice(0, MAX_ATTACH_COUNT)) {
      await addFile(f);
    }
  };
  const [viewMode, setViewMode] = useState<'native' | 'web'>(() => initialViewMode || 'native');
  const [showInspector, setShowInspector] = useState(()=>localStorage.getItem('md-inspector')!=='off' && window.innerWidth>=920);
  const [showBotDrawer, setShowBotDrawer] = useState(false);
  const toggleInspector=()=>{localStorage.setItem('md-inspector',showInspector?'off':'on');setShowInspector(!showInspector)};
  const [rightWidth, setRightWidth] = useState<number>(() => {
    try {
      const saved = Number.parseInt(window.localStorage.getItem('musedeck:right-sidebar-width') || '', 10);
      if (Number.isFinite(saved) && saved >= 236 && saved <= 460) return saved;
    } catch {
      // ignore
    }
    return 296;
  });
  const [draggingRight, setDraggingRight] = useState(false);
  const [showAllBgTasks, setShowAllBgTasks] = useState(true);
  const [showMobilePairModal, setShowMobilePairModal] = useState(false);
  const [sendToCliTarget, setSendToCliTarget] = useState<{
    kind: 'space' | 'md';
    id: string;
    title: string;
  } | null>(null);
  const [sendCliProjectId, setSendCliProjectId] = useState('');
  const [sendCliAgentId, setSendCliAgentId] = useState('');
  const [sendCliInstruction, setSendCliInstruction] = useState('');
  const [sendingToCli, setSendingToCli] = useState(false);
  const [messages, setMessages] = useState<MuseChatMessage[]>(() =>
    isUnboundProjectThread ? [] : cachedMessagesByThread.get(effectiveThreadId) || []
  );
  const [threadRuntime, setThreadRuntime] = useState<MuseThreadRuntimeStatus | null>(null);
  const decisionCards=useDecisionCards();
  const [memoryEntries, setMemoryEntries] = useState<import('../types').TieredMemoryEntry[]>([]);
  useEffect(() => {
    void window.fmc.listTieredMemory?.()?.then((list) => {
      if (Array.isArray(list)) setMemoryEntries(list);
    });
    const offMem = window.fmc.onTieredMemoryChanged?.((entries) => setMemoryEntries(entries || []));
    return () => {
      offMem?.();
    };
  }, []);
  const [streamDraft, setStreamDraft] = useState<{ text: string; statusText?: string } | null>(null);
  const [decidingApprovalId, setDecidingApprovalId] = useState<string | null>(null);
  useEffect(() => {
    setStreamDraft(null);
    const off = window.fmc.onMuseStreamDelta?.((ev) => {
      if (ev.threadId !== threadIdRef.current) return;
      if (ev.done) {
        setStreamDraft(null);
      } else {
        setStreamDraft({ text: ev.text || '', statusText: ev.statusText });
      }
    });
    return () => {
      off?.();
    };
  }, [effectiveThreadId]);
  const [resourceScope, setResourceScope] = useState<'global' | 'all'>('global');
  const [threadBindUrl, setThreadBindUrl] = useState('');
  const [showThreadBindInput, setShowThreadBindInput] = useState(false);
  const [threadIncludeKickoff, setThreadIncludeKickoff] = useState(true);
  const [threadActionBusy, setThreadActionBusy] = useState('');
  const [threadActionTip, setThreadActionTip] = useState('');
  const [forwardMenuIdx, setForwardMenuIdx] = useState<number | null>(null);
  const [forwardingIdx, setForwardingIdx] = useState<number | null>(null);
  const [dismissedAttention, setDismissedAttention] = useState(false);
  const lastDraftKeyRef = useRef(draftStorageKey);
  const [lightboxImg, setLightboxImg] = useState<{ src: string; alt?: string } | null>(null);
  const [saveTip, setSaveTip] = useState('');
  useEffect(() => {
    if (!lightboxImg) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxImg(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxImg]);
  const [hasPendingPermission, setHasPendingPermission] = useState(false);
  const [input, setInput] = useState(() => {
    try {
      return window.localStorage.getItem(draftStorageKey) || '';
    } catch {
      return '';
    }
  });
  const [sending, setSending] = useState(false);
  const [syncingBrief, setSyncingBrief] = useState(false);
  const [syncTip, setSyncTip] = useState('');
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [replyingTo, setReplyingTo] = useState<{ role: 'user' | 'muse'; snippet: string } | null>(null);
  let lastVisibleMuse = -2;
  const turn = useMemo(()=>{
    const parsed = messages.map(m=>m.role==='muse' ? splitNext(m.text || '') : null);
    const result = prepareTurn(messages.map((m,i)=>parsed[i] ? {...m,text:parsed[i]!.body} : m));
    const latest = result.messages.reduce((last,m,i)=>m.role==='user' ? -1 : m.text ? i : last,-1);
    return {...result,latest,suggestions:parsed[latest]?.suggestions || []};
  },[messages]);
  const [approvingPerm, setApprovingPerm] = useState(false);
  const [proposingGroup, setProposingGroup] = useState(false);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [addingQuestion, setAddingQuestion] = useState(false);
  const [newQuestionText, setNewQuestionText] = useState(() => {
    try {
      return window.sessionStorage.getItem('musedeck:open-question-draft') || '';
    } catch {
      return '';
    }
  });
  const [showResolvedQuestions, setShowResolvedQuestions] = useState(false);
  const [expandedCapsules, setExpandedCapsules] = useState<Record<number, boolean>>({});
  const [spaces, setSpaces] = useState<PublishedSpaceItem[]>([]);
  const [previewSpace, setPreviewSpace] = useState<PublishedSpaceItem | null>(null);
  const [spaceTip, setSpaceTip] = useState('');
  const [capturingSpace, setCapturingSpace] = useState(false);
  const [capturingSpaceId, setCapturingSpaceId] = useState<string | null>(null);
  const [mdDocs, setMdDocs] = useState<PublishedMdDocItem[]>([]);
  const [readingMdDoc, setReadingMdDoc] = useState<{ doc: PublishedMdDocItem; content: string } | null>(null);
  const [mdTip, setMdTip] = useState('');
  const [capturingMdId, setCapturingMdId] = useState<string | null>(null);
  const [podcasts, setPodcasts] = useState<PublishedPodcastItem[]>([]);
  const [playingPodcastModal, setPlayingPodcastModal] = useState<PublishedPodcastItem | null>(null);
  const [capturingPodcast, setCapturingPodcast] = useState(false);
  const [trace, setActivity] = useState<MuseActivityTrace | null>(null);

  const activity = trace?.threadId && trace.threadId!==effectiveThreadId ? null : trace;
  const [activityNow, setActivityNow] = useState(() => Date.now());
  const lastActivityRunRef = useRef('');
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceSec, setVoiceSec] = useState(0);
  const [voiceTip, setVoiceTip] = useState('');
  const actionsRef = useRef<ActionHandle>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void window.fmc.getMuseActivity().then((tr) => {
      if (tr) {
        setActivity(tr);
        lastActivityRunRef.current = tr.runId;
      }
    }).catch(() => {});
    const offActivity = window.fmc.onEvent('muse:activity', (payload) => {
      const tr = payload as MuseActivityTrace | null;
      if (!tr) return;
      setActivity(tr);
      if (tr.runId !== lastActivityRunRef.current) {
        lastActivityRunRef.current = tr.runId;
      } else if (!tr.active && (!tr.threadId || tr.threadId===threadIdRef.current)) {
        // Immediately pull fresh Muse messages (and once more 1.2s later in case Muse finishes mounting the bubble slightly after spinner stops)
        const pullFresh = () => {
          const tid = threadIdRef.current;
          if (unboundRef.current) return;
          void window.fmc.readMuseMessages(tid).then((res) => {
            if (threadIdRef.current !== tid || res?.unbound) return;
            if (res?.messages?.length) {
              cachedMessagesByThread.set(tid, res.messages);
              setMessages(res.messages);
            }
          }).catch(() => {});
        };
        pullFresh();
        window.setTimeout(pullFresh, 1200);
      }
    });
    return () => offActivity();
  }, []);

  useEffect(() => {
    void window.fmc.getMuseThreadRuntime?.().then((rt) => {
      if (rt) setThreadRuntime(rt);
    }).catch(() => {});
    const offRuntime = window.fmc.onEvent?.('muse:threadRuntime', (payload) => {
      if (payload && typeof payload === 'object') {
        setThreadRuntime(payload as MuseThreadRuntimeStatus);
      }
    });
    return () => offRuntime?.();
  }, []);

  useEffect(() => {
    if (initialViewMode) setViewMode(initialViewMode);
  }, [initialViewMode]);

  const prevThreadRef = useRef(effectiveThreadId);
  useEffect(() => {
    if (prevThreadRef.current !== effectiveThreadId) {
      prevThreadRef.current = effectiveThreadId;
      setViewMode(initialViewMode || 'native');
      setMessages(isUnboundProjectThread ? [] : cachedMessagesByThread.get(effectiveThreadId) || []);
      setReplyingTo(null);
      setForwardMenuIdx(null);
      setExpandedCapsules({});
      setThreadActionTip('');
      setShowThreadBindInput(false);
      setHasPendingPermission(false);
      try {
        setInput(window.localStorage.getItem(draftStorageKey) || '');
      } catch {
        setInput('');
      }
      lastDraftKeyRef.current = draftStorageKey;
    }
    if (!isUnboundProjectThread) {
      void window.fmc.focusMuseThread?.(effectiveThreadId)?.catch?.(() => {});
      void window.fmc.clearMuseThreadUnread?.(effectiveThreadId)?.catch?.(() => {});
    }
  }, [effectiveThreadId, draftStorageKey, isUnboundProjectThread, initialViewMode]);

  useEffect(() => {
    if (!isUnboundProjectThread && viewMode === 'native' && (threadBinding?.unreadCount || 0) > 0) {
      void window.fmc.clearMuseThreadUnread?.(effectiveThreadId)?.catch?.(() => {});
    }
  }, [effectiveThreadId, isUnboundProjectThread, viewMode, threadBinding?.unreadCount]);

  useEffect(() => {
    if (!activity?.active) return;
    const t = window.setInterval(() => setActivityNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [activity?.active]);

  useEffect(() => {
    if (!voiceRecording) {
      setVoiceSec(0);
      return;
    }
    const t = window.setInterval(() => setVoiceSec((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [voiceRecording]);

  const handleToggleVoice = async () => {
    if (voiceBusy) return;
    if (!voiceRecording) {
      setVoiceBusy(true);
      setVoiceTip('');
      try {
        const res = await window.fmc.startMuseVoice(effectiveThreadId);
        if (res.ok) {
          setVoiceRecording(true);
        } else {
          setVoiceTip(res.message);
          setTimeout(() => setVoiceTip(''), 4000);
        }
      } finally {
        setVoiceBusy(false);
      }
      return;
    }
    setVoiceBusy(true);
    try {
      const res = await window.fmc.stopMuseVoice(false);
      setVoiceRecording(false);
      if (res.transcript && !res.autoSent) {
        setInput((prev) => (prev ? `${prev} ${res.transcript}` : res.transcript || ''));
      }
      if (res.message) {
        setVoiceTip(res.message);
        setTimeout(() => setVoiceTip(''), 3200);
      }
    } finally {
      setVoiceBusy(false);
    }
  };

  const handleCancelVoice = async () => {
    if (!voiceRecording || voiceBusy) return;
    setVoiceBusy(true);
    try {
      await window.fmc.stopMuseVoice(true);
      setVoiceRecording(false);
      setVoiceTip('已取消本次语音录制');
      setTimeout(() => setVoiceTip(''), 2500);
    } finally {
      setVoiceBusy(false);
    }
  };

  const handleStartResizeRight = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = rightWidth;
    setDraggingRight(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    let latestW = startW;
    const onMove = (ev: MouseEvent) => {
      latestW = Math.max(236, Math.min(460, Math.round(startW - (ev.clientX - startX))));
      setRightWidth(latestW);
    };
    const onUp = () => {
      setDraggingRight(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      try {
        window.localStorage.setItem('musedeck:right-sidebar-width', String(latestW));
      } catch {
        // ignore
      }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const openSendArtifactToCli = (target: { kind: 'space' | 'md'; id: string; title: string }) => {
    setSendToCliTarget(target);
    const defaultProj =
      (scopeProjectId ? state.projects.find((p) => p.id === scopeProjectId) : undefined) ||
      state.projects.find((p) => p.id !== 'proj-default') ||
      state.projects[0];
    setSendCliProjectId(defaultProj?.id || 'proj-default');
    setSendCliAgentId(enabledClis[0]?.id || 'codex');
    setSendCliInstruction(
      target.kind === 'space'
        ? '请阅读这份 Muse 生成的交互式 HTML 空间文件，理解其中的页面结构与核心内容，并按需整合或继续开发。'
        : '请阅读这份 Muse 生成的 Markdown 文档，理解核心方案与结论，并基于此在当前项目中落实执行。'
    );
  };

  const handleConfirmSendArtifactToCli = async () => {
    if (!sendToCliTarget || !sendCliAgentId || sendingToCli) return;
    setSendingToCli(true);
    try {
      const res = await window.fmc.sendArtifactToCli({
        kind: sendToCliTarget.kind,
        id: sendToCliTarget.id,
        projectId: sendCliProjectId || undefined,
        agentId: sendCliAgentId,
        instruction: sendCliInstruction.trim() || undefined
      });
      if (sendToCliTarget.kind === 'space') flashSpaceTip(res.message);
      else flashMdTip(res.message);
      if (res.ok) {
        setSendToCliTarget(null);
      }
    } finally {
      setSendingToCli(false);
    }
  };

  const autonomousThinkingEnabled = state.workflow?.autonomousThinkingEnabled !== false;
  const handleToggleAutonomousThinking = async () => {
    const next = !autonomousThinkingEnabled;
    await window.fmc.updateWorkflowConfig({ autonomousThinkingEnabled: next });
    setVoiceTip(
      next
        ? '已开启 Muse 自主思考（允许后台延伸思考与主动追问）'
        : '已暂停 Muse 自主思考（不再后台继续思考或主动追问）'
    );
    setTimeout(() => setVoiceTip(''), 3200);
  };

  useEffect(() => {
    void window.fmc.listSpaces().then(setSpaces).catch(() => {});
    void window.fmc.listMdDocs().then(setMdDocs).catch(() => {});
    void window.fmc.listPodcasts().then(setPodcasts).catch(() => {});
    const offSpaces = window.fmc.onEvent('spaces:updated', (payload) => {
      if (Array.isArray(payload)) {
        setSpaces(payload as PublishedSpaceItem[]);
      }
    });
    const offMd = window.fmc.onEvent('mddocs:updated', (payload) => {
      if (Array.isArray(payload)) {
        setMdDocs(payload as PublishedMdDocItem[]);
      }
    });
    const offPod = window.fmc.onEvent('podcasts:updated', (payload) => {
      if (Array.isArray(payload)) {
        setPodcasts(payload as PublishedPodcastItem[]);
      }
    });
    return () => {
      offSpaces();
      offMd();
      offPod();
    };
  }, []);

  const flashSpaceTip = (msg: string) => {
    setSpaceTip(msg);
    setTimeout(() => setSpaceTip(''), 4200);
  };

  const flashMdTip = (msg: string) => {
    setMdTip(msg);
    setTimeout(() => setMdTip(''), 4200);
  };

  useEffect(() => {
    if (lastDraftKeyRef.current !== draftStorageKey) {
      lastDraftKeyRef.current = draftStorageKey;
      return;
    }
    try {
      if (input) window.localStorage.setItem(draftStorageKey, input);
      else window.localStorage.removeItem(draftStorageKey);
    } catch {
      // ignore storage quota errors
    }
  }, [input, draftStorageKey]);

  useEffect(() => {
    try {
      if (newQuestionText) window.sessionStorage.setItem('musedeck:open-question-draft', newQuestionText);
      else window.sessionStorage.removeItem('musedeck:open-question-draft');
    } catch {
      // ignore
    }
  }, [newQuestionText]);

  useEffect(() => {
    if (viewMode === 'native' && !isPopout) {
      void window.fmc.hideEmbeddedViews();
    }
    if (isUnboundProjectThread && viewMode === 'native') {
      setMessages([]);
      setHasPendingPermission(false);
      return;
    }
    let cancelled = false;
    const tid = effectiveThreadId;
    const poll = async () => {
      const res = await window.fmc.readMuseMessages(tid);
      if (cancelled || !res || res.unbound) return;
      if (res.messages.length > 0) {
        cachedMessagesByThread.set(tid, res.messages);
        setMessages(res.messages);
      }
      setHasPendingPermission(Boolean(res.hasPendingPermission));
    };
    void poll();
    const timer = setInterval(() => void poll(), 2200);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [viewMode, effectiveThreadId, isUnboundProjectThread, isPopout]);

  useEffect(() => {
    if (viewMode === 'native') {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, workflowStatus?.phase]);

  useEffect(() => {
    if (viewMode === 'native') {
      requestAnimationFrame(() => {
        bottomRef.current?.scrollIntoView({ behavior: 'auto' });
      });
    }
  }, [viewMode]);

  type MuseDraft = {text:string; pictures:string[]; attachments:PendingAttachment[]; replyingTo:typeof replyingTo};
  const streaming=useRef(false);
  useEffect(()=>{streaming.current=Boolean(streamDraft);return ()=>{streaming.current=false}},[streamDraft]);
  const composer:MuseDraft={text:input,pictures,attachments,replyingTo};
  const inFlight = useRef(false);
  const sendText = async (raw: string, clearComposer = false, queued?:MuseDraft) => {
    const pictures = queued?.pictures ?? composer.pictures;
    const attachments = queued?.attachments ?? composer.attachments;
    const replyingTo = queued ? queued.replyingTo : composer.replyingTo;
    const visible = () => threadIdRef.current===effectiveThreadId;

    if (isUnboundProjectThread) {
      if(queued) throw new Error('请先绑定项目支线');
      setThreadActionTip('请先开启或绑定该项目的独立 Muse 支线对话');
      return;
    }
    const attachedPaths = clearComposer
      ? attachments.map((a) => a.path).filter((p): p is string => Boolean(p))
      : [];
    const hasPendingMedia = clearComposer && (pictures.length > 0 || attachedPaths.length > 0);
    const defaultMediaPrompt =
      attachedPaths.length > 0 && attachments.some((a) => !a.isImage)
        ? '请查看我上传的文件。'
        : '请查看这张图片。';
    const clean = raw.trim() || (hasPendingMedia ? defaultMediaPrompt : '');
    if (!clean) {
      if(queued) throw new Error('没有可发送的内容');
      return;
    }
    if (inFlight.current) {
      if(queued) throw new Error('上一条消息正在发送');
      return;
    }
    const quotePrefix =
      clearComposer && replyingTo
        ? `【回复 ${replyingTo.role === 'muse' ? 'Muse' : '我'}：「${replyingTo.snippet}」】\n`
        : '';
    const text = `${quotePrefix}${clean}`;
    const displayAttachNote =
      clearComposer && attachments.length > 0
        ? `\n\n📎 已附带文件：${attachments.map((a) => a.name).join('、')}`
        : '';
    if (isMainThread && (state.muse.unreadProactiveCount || 0) > 0) {
      void window.fmc.clearProactiveUnread();
    } else if (!isMainThread) {
      void window.fmc.clearMuseThreadUnread?.(effectiveThreadId)?.catch?.(() => {});
    }
    if(visible() && !queued) setPicker(null);
    if(clearComposer && !queued){
      setInput('');setReplyingTo(null);setPictures([]);setAttachments([]);
    }
    inFlight.current=true;

    setSending(true);
    if(visible()) setMessages((prev) => [...prev, { role: 'user', text: `${text}${displayAttachNote}` }]);
    try {
      const res = await window.fmc
        .sendMuseChat(text, clearComposer ? pictures : undefined, {
          threadId: effectiveThreadId,
          files: attachedPaths.length > 0 ? attachedPaths : undefined
        })
        .catch(()=>({ok:false,message:'连接中断，请核对后重试'}));
      if (!res.ok) {
        if(queued) throw new Error(res.message);
        if(!visible()) {
          if(clearComposer) try{localStorage.setItem(draftStorageKey,composer.text)}catch{}
          return;
        }
        if(clearComposer){
          setInput(prev=>[composer.text,prev].filter(Boolean).join('\n'));
          setReplyingTo(prev=>prev || replyingTo);
          setPictures(prev=>[...pictures,...prev]);setAttachments(prev=>[...attachments,...prev]);
        }
        setMessages((prev) => [
          ...prev,
          { role: 'muse', text: `⚠️ ${res.message}（可点右上角切换至「网页视图」检查登录态）` }
        ]);
      }
    } finally {
      inFlight.current=false;
      setSending(false);
    }
  };

  const queue = useComposerQueue<MuseDraft>('muse:'+effectiveThreadId,{
    busy:async()=>{
      if(inFlight.current)return true;
      const live=await window.fmc.getMuseActivity();
      return Boolean(live?.active && (!live.threadId || live.threadId===effectiveThreadId) ||
        (threadIdRef.current===effectiveThreadId && streaming.current));
    },
    deliver:item=>sendText(item.text.replace(/^\/\//,''),true,item),
    edit:item=>{
      setInput(prev=>[item.text,prev].filter(Boolean).join('\n'));
      setReplyingTo(item.replyingTo);
      setPictures(prev=>[...item.pictures,...prev]);
      setAttachments(prev=>[...item.attachments,...prev]);
      field.current?.focus();
    }
  });

  const handleLaunchGroupProposal = async (taskText: string) => {
    const clean = taskText.trim();
    if (!clean || proposingGroup) return;
    setProposingGroup(true);
    try {
      const res = await window.fmc.orgProposeTeam(
        isScopedProject && scopeGroup
          ? {
              taskPrompt: clean,
              sourceGroupId: scopeGroup.id,
              groupAction: 'use_existing',
              targetGroupId: scopeGroup.id,
              targetGroupName: scopeGroup.name
            }
          : { taskPrompt: clean }
      );
      onStateChange?.(res.state);
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 80);
    } catch(e) {
      window.alert('组队建议生成失败，草稿已保留。'+String(e));
    } finally {
      setProposingGroup(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() && !pictures.length && !attachments.length) return;
    if (inFlight.current || activity?.active || streamDraft || queue.state.items.some(item=>!item.removedUntil)) {
      queue.add(composer);
      setInput('');setPictures([]);setAttachments([]);setReplyingTo(null);setPicker(null);
      return;
    }
    const route =
      !pictures.length && !attachments.length && !replyingTo && !isProjectRequest(input) && actionsRef.current?.route(input);
    if (route === 'busy') return;
    if (route) {
      setInput('');
      setPicker(null);
      return;
    }
    await sendText(input.replace(/^\/\//, ''), true);
  };

  const handleCopyMessage = async (idx: number, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1800);
  };

  const currentPerm = state.permissionLevel || 'auto';
  const enabledClis = clis.filter((c) => c.config.enabled);
  const matchesArtifactScope = (projectId?: string) => {
    if (scopeProjectId) return projectId === scopeProjectId;
    if (resourceScope === 'all') return true;
    return !projectId || projectId === 'proj-default';
  };
  const assignableProjects = useMemo(
    () => (state.projects || []).filter((p) => p.id !== 'proj-default'),
    [state.projects]
  );
  const forwardTargetGroups = useMemo(
    () => (state.orgGroups || []).filter((g) => g.kind === 'project' && g.id !== 'ogrp-proj-default'),
    [state.orgGroups]
  );
  const attentionGroups = useMemo(() => {
    if (!isMainThread) return [];
    return forwardTargetGroups.filter((g) => {
      const tb = state.muse.threads?.[`proj:${g.id}`];
      return Boolean(
        g.supervision?.attention ||
          g.status === 'pending_confirm' ||
          (tb?.status === 'pending' && tb.lastError)
      );
    });
  }, [isMainThread, forwardTargetGroups, state.muse.threads]);

  const handleReassignArtifact = async (
    kind: 'space' | 'md' | 'podcast' | 'research' | 'question',
    id: string,
    nextProjectId: string
  ) => {
    if (!window.fmc.setArtifactProject) return;
    const res = await window.fmc.setArtifactProject({ kind, id, projectId: nextProjectId || null });
    if (res?.ok) {
      if (Array.isArray(res.spaces)) setSpaces(res.spaces);
      if (Array.isArray(res.mdDocs)) setMdDocs(res.mdDocs);
      if (Array.isArray(res.podcasts)) setPodcasts(res.podcasts);
      if (res.state) onStateChange?.(res.state);
      const targetName = nextProjectId
        ? assignableProjects.find((p) => p.id === nextProjectId)?.name || '目标项目'
        : '未归类 / 全局';
      flashSpaceTip(`已移至「${targetName}」`);
    }
  };

  const renderProjectAssignSelect = (
    kind: 'space' | 'md' | 'podcast' | 'research' | 'question',
    id: string,
    currentProjectId?: string
  ) => {
    if (assignableProjects.length === 0) return null;
    const val = currentProjectId && currentProjectId !== 'proj-default' ? currentProjectId : '';
    return (
      <select
        aria-label="归属项目"
        value={val}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          e.stopPropagation();
          void handleReassignArtifact(kind, id, e.target.value);
        }}
        className="max-w-[82px] cursor-pointer rounded border border-[var(--line)] bg-[var(--bg-floating)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)] outline-none hover:border-[var(--line)]"
        title="调整所属项目"
      >
        <option value="">全局</option>
        {assignableProjects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    );
  };

  const refreshAfterThreadAction = async () => {
    if (window.fmc.getState) {
      const st = await window.fmc.getState();
      onStateChange?.(st);
    }
    const rt = await window.fmc.getMuseThreadRuntime?.().catch(() => null);
    if (rt) setThreadRuntime(rt);
  };

  const handleCreateOrBindThread = async (
    action: 'create' | 'bind' | 'bindCurrent',
    url?: string
  ) => {
    if (!isScopedProject && !isSystemThread) return;
    setThreadActionBusy(action);
    setThreadActionTip('');
    try {
      const target = isSystemThread
        ? { kind: 'system' as const }
        : { kind: 'project' as const, groupId: scopeGroup!.id };
      const res =
        action === 'create'
          ? await window.fmc.createMuseThread({ ...target, includeKickoff: threadIncludeKickoff })
          : action === 'bind'
            ? await window.fmc.bindMuseThread({ ...target, url: (url || '').trim() })
            : await window.fmc.bindCurrentMuseWebThread(target);
      if (res?.message) setThreadActionTip(res.message);
      if (res?.ok) {
        setThreadBindUrl('');
        setShowThreadBindInput(false);
        if (action === 'bindCurrent' && viewMode === 'web') {
          setViewMode('native');
        }
      }
      await refreshAfterThreadAction();
    } catch (e) {
      setThreadActionTip(String(e));
    } finally {
      setThreadActionBusy('');
    }
  };

  const handleForwardToProject = async (idx: number, msg: MuseChatMessage, targetGroup: OrgChatGroup) => {
    if (!window.fmc.forwardMuseMessageToProject || forwardingIdx !== null) return;
    setForwardingIdx(idx);
    setForwardMenuIdx(null);
    try {
      let res = await window.fmc.forwardMuseMessageToProject({
        targetGroupId: targetGroup.id,
        text: msg.text,
        role: msg.role,
        images: msg.images
      });
      if (res.needsBind) {
        if (
          !confirm(
            `项目《${targetGroup.name}》尚未绑定独立 Muse 支线对话。是否立即自动创建支线并转发这条消息？`
          )
        ) {
          return;
        }
        res = await window.fmc.forwardMuseMessageToProject({
          targetGroupId: targetGroup.id,
          text: msg.text,
          role: msg.role,
          images: msg.images,
          autoCreateIfUnbound: true
        });
      }
      setSyncTip(res.message || (res.ok ? `已转至《${targetGroup.name}》` : '转发失败'));
      setTimeout(() => setSyncTip(''), 3500);
      if (res.ok) {
        const fresh = await window.fmc.readMuseMessages(effectiveThreadId).catch(() => null);
        if (fresh?.messages?.length) {
          cachedMessagesByThread.set(effectiveThreadId, fresh.messages);
          setMessages(fresh.messages);
        }
      }
    } finally {
      setForwardingIdx(null);
    }
  };

  const scopedCliMessages = state.messages.filter(
    (m) => m.source === 'cli' && (!scopeProjectId || m.projectId === scopeProjectId)
  );
  const runningCliIds = Array.from(
    new Set(
      scopedCliMessages
        .filter((m) => m.status === 'running' && m.agentId)
        .map((m) => m.agentId as string)
    )
  );
  const recentTasks = scopedCliMessages
    .slice()
    .reverse()
    .sort((a,b)=>Number(b.status==='running')-Number(a.status==='running'))
    .slice(0,30);
  const runningCount = scopedCliMessages.filter((m) => m.status === 'running').length;

  const allQuestions = (state.openQuestions || []).filter((q) => matchesArtifactScope(q.projectId));
  const openQuestions = allQuestions.filter((q) => q.status === 'open');
  const resolvedQuestions = allQuestions.filter((q) => q.status === 'resolved');
  const researchNotes = (state.researchNotes || []).filter((n) => matchesArtifactScope(n.projectId)).slice(0, 12);
  const scopedSpaces = spaces.filter((s) => matchesArtifactScope(s.projectId));
  const scopedMdDocs = mdDocs.filter((d) => matchesArtifactScope(d.projectId));
  const scopedPodcasts = podcasts.filter((p) => matchesArtifactScope(p.projectId));
  const unreadProactive = isMainThread ? state.muse.unreadProactiveCount || 0 : 0;
  const unreadSystemAlerts = state.muse.unreadSystemAlertCount || 0;
  const waiting=hasPendingPermission||workflowStatus?.phase?.startsWith('awaiting');
  const hasResources=[...scopedSpaces,...scopedMdDocs,...scopedPodcasts].some(r=>r.pinnedToSidebar!==false)||researchNotes.length>0;
  const activePanel=panel || (waiting||runningCliIds.length||!hasResources?'任务':'资源');
  useEffect(()=>{if(waiting){setPanel('任务');setShowInspector(true)}},[waiting]);
  useEffect(()=>{const el=field.current;if(el){el.style.height='auto';el.style.height=Math.min(180,Math.max(54,el.scrollHeight))+'px'}},[input,viewMode]);
  const query=input.match(/(?:^|\s)@([^\s@]*)$/)?.[1]?.toLowerCase()||'';
  const suggestions=picker==='提及'?[...enabledClis.map(c=>c.name),...state.projects.map(p=>p.name)].filter(q=>q.toLowerCase().includes(query)):QUICK_PROMPTS;
  const insertChoice=(q:string)=>{
    setInput(prev=>prev.replace(/(^|\s)[@/]([^\s@/]*)$/,'$1')+(picker==='提及'?'@'+q+' ':q));setPicker(null);field.current?.focus()
  };

  const handleQuickAddQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = newQuestionText.trim();
    if (!q) return;
    setNewQuestionText('');
    setAddingQuestion(false);
    await window.fmc.mutateOpenQuestion({
      action: 'add',
      question: q,
      projectId: scopeProjectId,
      projectName: isScopedProject ? scopeGroup?.name : undefined
    });
  };

  const activeTunnelUrl = tunnelStatus.url || state.controlApi.tunnelUrl;
  const targetWebUrl = threadBinding?.url || state.muse.webUrl || 'https://muse.ai';

  const runtimeBanners = (
    <>
      {viewMode === 'web' && threadRuntime?.urlDrift && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-[11.5px] text-amber-950">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span className="truncate">
                当前网页已切到其他对话（已暂停写入缓存，避免串台）
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  await window.fmc.returnToExpectedMuseThread?.(effectiveThreadId);
                  await refreshAfterThreadAction();
                }}
                className="rounded-lg border border-amber-300 bg-[var(--bg-floating)] px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
              >
                切回目标对话
              </button>
              {(isScopedProject || isSystemThread) && !threadRuntime.urlDrift.matchedThreadId && (
                <button
                  type="button"
                  disabled={Boolean(threadActionBusy)}
                  onClick={() => void handleCreateOrBindThread('bindCurrent')}
                  className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
                >
                  绑定到当前{isSystemThread ? '系统运维' : '项目'}
                </button>
              )}
            </div>
          </div>
        )}
      {(threadRuntime?.pendingSwitchCount || 0) > 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50/80 px-4 py-2 text-[11.5px] text-indigo-950">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600" />
            <span className="truncate">
              有 {threadRuntime!.pendingSwitchCount} 个排队任务待切换
              {threadRuntime!.pendingSwitchLabels?.length
                ? `：${threadRuntime!.pendingSwitchLabels.slice(0, 2).join('、')}`
                : '（当前正在浏览网页视图，已暂停自动切页）'}
            </span>
          </span>
          <button
            type="button"
            onClick={async () => {
              await window.fmc.flushQueuedMuseSwitches?.();
              await refreshAfterThreadAction();
            }}
            className="shrink-0 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
          >
            立即执行
          </button>
        </div>
      )}
    </>
  );

  if (viewMode === 'web') {
    return (
      <EmbeddedBrowserSlot
        target="muse"
        initialUrl={targetWebUrl}
        threadId={effectiveThreadId}
        visible={true}
        topBanner={runtimeBanners}
        presets={
          threadBinding?.url
            ? [
                { label: isSystemThread ? '系统运维' : scopeGroup?.name || '当前支线', url: threadBinding.url },
                { label: 'Meta Muse 主页', url: state.muse.webUrl || 'https://muse.ai' }
              ]
            : [{ label: 'Meta Muse', url: state.muse.webUrl || 'https://muse.ai' }]
        }
        headerRight={
          <div className="flex shrink-0 items-center gap-1.5">
            {(isScopedProject || isSystemThread) && (
              <button
                type="button"
                disabled={Boolean(threadActionBusy)}
                onClick={() => void handleCreateOrBindThread('bindCurrent')}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11.5px] font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-60"
                title="将当前网页打开的 Meta Muse 支线绑定到此项目/系统运维"
              >
                {threadActionBusy === 'bindCurrent' ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Link2 className="h-3 w-3" />
                )}
                绑定当前网页对话
              </button>
            )}
            <button
              disabled={capturingSpace}
              onClick={async () => {
                if (capturingSpace) return;
                setCapturingSpace(true);
                try {
                  const res = await window.fmc.captureMuseSpace({
                    projectId: scopeProjectId,
                    threadId: effectiveThreadId
                  });
                  flashSpaceTip(res.message);
                } finally {
                  setCapturingSpace(false);
                }
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11.5px] font-medium text-indigo-800 transition-colors hover:bg-indigo-100 disabled:opacity-60"
              title="捕获当前打开的 Muse 空间 HTML，托管为桌面端与手机 /m 可交互空间（若空间受跨域保护，点击空间内的下载图标也会自动接管）"
            >
              {capturingSpace ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              {spaceTip ? spaceTip.slice(0, 24) : '捕获交互空间'}
            </button>
            <button
              disabled={capturingPodcast}
              onClick={async () => {
                if (capturingPodcast) return;
                setCapturingPodcast(true);
                try {
                  const res = await window.fmc.captureMusePodcast({
                    projectId: scopeProjectId,
                    threadId: effectiveThreadId
                  });
                  flashSpaceTip(res.message);
                } finally {
                  setCapturingPodcast(false);
                }
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1 text-[11.5px] font-medium text-violet-800 transition-colors hover:bg-violet-100 disabled:opacity-60"
              title="捕获当前对话中的 Muse 音频播客到本地（桌面与手机 /m 均可直接播放与倍速拖动）"
            >
              {capturingPodcast ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Headphones className="h-3 w-3" />
              )}
              捕获播客
            </button>
            <button
              onClick={async () => {
                const res = await window.fmc.syncTunnelToMuse(effectiveThreadId);
                setSyncTip(res.ok ? '已同步' : res.message);
                setTimeout(() => setSyncTip(''), 3000);
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--bg-subtle)]"
            >
              <Radio className="h-3 w-3" />
              {syncTip || '同步地址'}
            </button>
            <button
              onClick={() => setViewMode('native')}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#18181b] px-2.5 py-1 text-[11.5px] font-medium text-white transition-colors hover:bg-[#27272a]"
            >
              <MessageSquare className="h-3 w-3" />
              原生对话
            </button>
          </div>
        }
      />
    );
  }

  return (
    <div
      className="md-desk relative flex h-full flex-col overflow-hidden bg-[var(--canvas)]"
      onClick={()=>{setPicker(null);setForwardMenuIdx(null)}}
      onDragEnter={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
          e.preventDefault();
          dragDepthRef.current += 1;
          setFileDragging(true);
        }
      }}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDragLeave={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
          e.preventDefault();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setFileDragging(false);
        }
      }}
      onDrop={(e) => void handleDropFiles(e)}
    >
      {fileDragging && (
        <div className="pointer-events-none absolute inset-3 z-50 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-indigo-400 bg-indigo-50/90 backdrop-blur-[2px]">
          <div className="rounded-xl bg-[var(--bg-floating)] px-5 py-3 text-center shadow-sm">
            <div className="text-[14px] font-semibold text-indigo-950">松开即可添加文件到对话</div>
            <div className="mt-1 text-[11.5px] text-indigo-700">
              支持图片、PDF、文档、表格、代码等任意文件（协议直连单文件最大 200 MB，最多 10 个）
            </div>
          </div>
        </div>
      )}
      {/* Slim Unified Top Header */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--bg-floating)] px-5 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-2.5">
          {headerLeftSlot ? (
            <>
              {headerLeftSlot}
              {isScopedProject && (
                <span
                  className={`hidden shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium sm:inline-flex ${
                    threadBinding?.status === 'bound'
                      ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80'
                      : threadBinding?.status === 'creating'
                        ? 'bg-indigo-50 text-indigo-700'
                        : 'bg-amber-50 text-amber-800 ring-1 ring-amber-200/80'
                  }`}
                >
                  {threadBinding?.status === 'bound'
                    ? '独立支线已连接'
                    : threadBinding?.status === 'creating'
                      ? '正在开启支线…'
                      : '未绑定支线'}
                </span>
              )}
            </>
          ) : (
            <>
              <h2 className="truncate text-[14px] font-bold tracking-tight text-[var(--ink)]">
                {isSystemThread ? 'Muse · 系统运维' : 'Muse 总管'}
              </h2>
              <span className="md-presence">{waiting?'等待确认':activity?.active||sending?'工作中':'对话'}</span>
              {threadRuntime?.transportChannel && (
                <span
                  className={`hidden items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium md:inline-flex ${
                    threadRuntime.transportChannel === 'protocol'
                      ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80'
                      : threadRuntime.transportChannel === 'connecting'
                        ? 'bg-slate-100 text-slate-600'
                        : 'bg-amber-50 text-amber-800 ring-1 ring-amber-200/80'
                  }`}
                  title={
                    threadRuntime.transportChannel === 'protocol'
                      ? '协议直连 · Noise_XX 实时流（支持原生旁聊、200MB 上传与内联审批）'
                      : threadRuntime.transportReason || '当前使用网页兼容通道（可在软件设置切换）'
                  }
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      threadRuntime.transportChannel === 'protocol'
                        ? 'bg-emerald-500'
                        : threadRuntime.transportChannel === 'connecting'
                          ? 'bg-slate-400'
                          : 'bg-amber-500'
                    }`}
                  />
                  {threadRuntime.transportChannel === 'protocol'
                    ? '协议直连'
                    : threadRuntime.transportChannel === 'connecting'
                      ? '双轨就绪'
                      : '网页兼容'}
                </span>
              )}
              {isSystemThread && onBackToMainMuse && (
                <button
                  type="button"
                  onClick={onBackToMainMuse}
                  className="rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                >
                  返回主对话
                </button>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          <button
            type="button"
            onClick={() => setShowBotDrawer((v) => !v)}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 text-[12px] font-medium transition-colors ${
              showBotDrawer
                ? 'bg-[var(--tint)] text-[var(--accent)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]'
            }`}
            title="打开 Muse 总管 Bot 能力台（记忆、监督、项目与工作流）"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden 2xl:inline">Bot 能力</span>
          </button>
          {onOpenSystemLogs && (
            <button
              type="button"
              onClick={onOpenSystemLogs}
              className="relative inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
              title="查看系统运维日志（协议握手、每日榜单、巡检与告警）"
            >
              <ScrollText className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden 2xl:inline">系统日志</span>
              {unreadSystemAlerts > 0 && (
                <span className="inline-flex min-w-[16px] items-center justify-center rounded-full bg-red-500 px-1 text-[9.5px] font-semibold text-white">
                  {unreadSystemAlerts}
                </span>
              )}
            </button>
          )}
          <details className="md-connect relative shrink-0" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))e.currentTarget.open=false}}>
            <summary className="flex h-8 cursor-pointer list-none items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs">
              <span className={'h-2 w-2 shrink-0 rounded-full '+(tunnelStatus.state==='running'?'bg-emerald-500':'bg-slate-400')}/>
              <span className="hidden xl:inline">{tunnelStatus.state==='running'?'远程已连接':'本地模式'}</span>
              <ChevronDown size={13} className="shrink-0"/>
            </summary>
            <div className="md-popup absolute right-0 top-full z-50 flex w-56 flex-col bg-[var(--bg-floating)]">
              <button onClick={onNavigateBridge}><Radio size={15}/>{tunnelStatus.mode || '连接设置'} · 远程连接</button>
          <button
            onClick={async () => {
              if (syncingBrief) return;
              setSyncingBrief(true);
              setSyncTip('同步中...');
              try {
                const res = await window.fmc.syncTunnelToMuse(effectiveThreadId);
                setSyncTip(res.message);
                setTimeout(() => setSyncTip(''), 3500);
              } finally {
                setSyncingBrief(false);
              }
            }}
            disabled={syncingBrief}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] disabled:opacity-60"
            title="立即将带版本号的最新协议发给 Muse（覆盖旧记忆）"
          >
            {syncingBrief ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Radio className="h-3.5 w-3.5" />
            )}
            {syncTip || '同步最新协议'}
          </button>

          <button
            onClick={() => void onCopyBrief()}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
          >
            {copiedBrief ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedBrief ? '已复制协议' : '复制协议'}
          </button>

          <button
            onClick={() => setShowMobilePairModal(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
            title="手机免 VPN 扫码直连 MuseDeck (/m 随身工作台)"
          >
            <Smartphone className="h-3.5 w-3.5" />
            手机扫码
          </button>
          <button
            onClick={async () => {
              const next = await window.fmc.updateMuseConfig?.({
                showSystemMessagesInChat: !state.muse.showSystemMessagesInChat
              });
              if (next) onStateChange?.(next);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
            title="在对话流中折叠显示或隐藏协议握手等自动化系统消息（始终可在系统日志中查看）"
          >
            {state.muse.showSystemMessagesInChat ? (
              <EyeOff className="h-3.5 w-3.5" />
            ) : (
              <Eye className="h-3.5 w-3.5" />
            )}
            {state.muse.showSystemMessagesInChat ? '隐藏系统消息' : '显示系统消息'}
          </button>
            </div></details>

          {!isPopout && (
            <>
              <button
                onClick={() => setViewMode('web')}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                title="切换到 Muse 原生网页视图"
              >
                <Globe className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden xl:inline">网页视图</span>
              </button>

              <button
                onClick={() =>
                  void window.fmc.openPopoutWindow(
                    isScopedProject && scopeGroup
                      ? {
                          kind: 'group',
                          groupId: scopeGroup.id,
                          initialView: 'muse',
                          title: `${scopeGroup.name} · 与 Muse 对话 — MuseDeck`
                        }
                      : {
                          kind: 'muse',
                          threadId: effectiveThreadId,
                          title: isSystemThread ? 'Muse 系统运维 — MuseDeck' : 'Muse 总管 — MuseDeck'
                        }
                  )
                }
                className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-2 text-[12px] font-medium text-[var(--text-secondary)] shadow-2xs transition-colors hover:border-[var(--line)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                title="在独立窗口打开 Muse 总管（可与多个群聊并排联动）"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                独立窗口
              </button>
            </>
          )}

          <div className="mx-1 h-4 w-[1px] bg-[var(--bg-subtle)]" />

          <button
            onClick={toggleInspector}
            className={`flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
              showInspector
                ? 'border-[var(--line)] bg-[var(--bg-subtle)] text-[var(--ink)]'
                : 'border-transparent text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]'
            }`}
            title={showInspector ? '收起工作台' : '展开工作台'}
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main Split: Center Chat + Optional Right Overview Inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Center Conversation Stream */}
        <div className="flex min-w-0 flex-1 flex-col bg-[var(--canvas)]">
          {runtimeBanners}
          {isMainThread && !dismissedAttention && attentionGroups.length > 0 && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-indigo-100 bg-indigo-50/50 px-5 py-1.5 text-[11.5px] text-indigo-950">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span className="font-medium text-[var(--ink)]">项目提醒：</span>
                {attentionGroups.map((g) => {
                  const tb = state.muse.threads?.[`proj:${g.id}`];
                  const reason = g.supervision?.attention
                    ? '督办提醒'
                    : g.status === 'pending_confirm'
                      ? '待确认阵容'
                      : tb?.status === 'pending' && tb.lastError
                        ? '支线待绑定'
                        : '待关注';
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => onOpenOrgGroup?.(g)}
                      className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-[var(--bg-floating)] px-2 py-0.5 text-[11px] font-medium text-indigo-800 hover:bg-indigo-100/70"
                    >
                      <span className="max-w-[140px] truncate">{g.name}</span>
                      <span className="text-[10px] text-amber-700">· {reason}</span>
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setDismissedAttention(true)}
                className="shrink-0 rounded p-0.5 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-[var(--ink)]"
                title="暂时收起"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
          {syncTip && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-emerald-200/80 bg-emerald-50/70 px-5 py-1.5 text-[11.5px] font-medium text-emerald-900">
              <span className="truncate">{syncTip}</span>
              <button
                type="button"
                onClick={() => setSyncTip('')}
                className="shrink-0 rounded p-0.5 text-emerald-700 hover:bg-emerald-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
          {hasPendingPermission && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-200/80 bg-amber-50/80 px-5 py-2 text-[12px] text-amber-900">
              <span className="inline-flex items-center gap-2 font-medium">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                Muse 正在请求外部站点访问权限：可直接点击右侧「原生一键授权」或去网页确认。
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={approvingPerm}
                  onClick={async () => {
                    setApprovingPerm(true);
                    try {
                      const res = await window.fmc.autoClickMuseAlwaysAllow();
                      setSyncTip(res.message);
                      setTimeout(() => setSyncTip(''), 4000);
                      if (res.ok) setHasPendingPermission(false);
                    } finally {
                      setApprovingPerm(false);
                    }
                  }}
                  className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
                >
                  {approvingPerm ? '授权中...' : '原生一键授权（总是允许）'}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('web')}
                  className="rounded-lg border border-amber-300 bg-[var(--bg-floating)] px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
                >
                  去网页确认
                </button>
              </div>
            </div>
          )}

          {unreadProactive > 0 && (
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-amber-200/80 bg-amber-50/60 px-5 py-2 text-[12px] text-amber-950">
              <span className="inline-flex min-w-0 items-center gap-2">
                <Lightbulb className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span className="truncate font-medium">
                  Muse 刚刚主动发起了 {unreadProactive} 条新思考追问
                  {state.muse.lastProactiveText ? `：「${state.muse.lastProactiveText.slice(0, 60)}」` : ''}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void window.fmc.clearProactiveUnread()}
                className="shrink-0 rounded-lg border border-amber-300 bg-[var(--bg-floating)] px-2.5 py-0.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
              >
                知道了
              </button>
            </div>
          )}

          {/* Live Multi-Agent Workflow Progress & HITL Bar */}
          {workflowStatus && workflowStatus.phase !== 'idle' && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--bg-subtle)] px-5 py-2 text-[12px]">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    workflowStatus.phase === 'paused_budget' || workflowStatus.phase === 'paused_quota'
                      ? 'bg-amber-100 text-amber-900'
                      : workflowStatus.phase === 'awaiting_project_approval'
                        ? 'bg-sky-100 text-sky-900'
                        : workflowStatus.phase === 'awaiting_plan_approval'
                          ? 'bg-indigo-100 text-indigo-900'
                          : workflowStatus.phase === 'awaiting_user'
                            ? 'bg-emerald-100 text-emerald-900'
                            : workflowStatus.phase === 'completed'
                              ? 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                              : 'bg-[#18181b] text-white'
                  }`}
                >
                  {(workflowStatus.phase === 'running' ||
                    workflowStatus.phase === 'reviewing' ||
                    (workflowStatus.phase === 'awaiting_project_approval' && !workflowStatus.pendingProjectProposal) ||
                    (workflowStatus.phase === 'awaiting_plan_approval' &&
                      !workflowStatus.pendingPlan &&
                      !workflowStatus.pendingPlanOptions)) && (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  {workflowStatus.phase === 'awaiting_project_approval'
                    ? workflowStatus.pendingProjectProposal
                      ? '待批准项目归属'
                      : 'Muse 思考中（等待提案）'
                    : workflowStatus.phase === 'awaiting_plan_approval'
                      ? workflowStatus.pendingPlan || workflowStatus.pendingPlanOptions
                        ? '待批准方案'
                        : 'Muse 制定方案中'
                      : workflowStatus.phase === 'running'
                        ? 'CLI 执行中'
                        : workflowStatus.phase === 'reviewing'
                          ? 'Muse 审阅中'
                          : workflowStatus.phase === 'awaiting_user'
                            ? '等待你验收'
                            : workflowStatus.phase === 'paused_quota'
                              ? '额度冷却等待续跑'
                              : workflowStatus.phase === 'paused_budget'
                                ? '预算 / 熔断暂停'
                                : '已验收结项'}
                </span>

                {(workflowStatus.pendingProjectProposal?.projectName || workflowStatus.approvedProjectName) && (
                  <span className="truncate rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink)]">
                    {workflowStatus.phase === 'awaiting_project_approval' && workflowStatus.pendingProjectProposal
                      ? `${workflowStatus.pendingProjectProposal.action === 'create_new' ? '拟新建' : '拟归入'}《${workflowStatus.pendingProjectProposal.projectName}》`
                      : `项目：《${workflowStatus.approvedProjectName || workflowStatus.pendingProjectProposal?.projectName}》`}
                  </span>
                )}

                <span className="font-mono text-[11.5px] text-[var(--text-secondary)]">
                  第 {workflowStatus.round}/{workflowStatus.maxRounds} 轮
                </span>

                <span className="font-mono text-[11.5px] text-[var(--muted)]">
                  约 {Math.round(workflowStatus.tokensUsed / 1000)}k
                  {workflowStatus.tokenBudget > 0
                    ? ` / ${Math.round(workflowStatus.tokenBudget / 1000)}k`
                    : ''}{' '}
                  tokens
                </span>

                {workflowStatus.pauseReason && (
                  <span className="truncate text-[11.5px] text-amber-800">
                    · {workflowStatus.pauseReason}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {workflowStatus.phase === 'awaiting_project_approval' && workflowStatus.pendingProjectProposal && (
                  <>
                    <button
                      onClick={() => void window.fmc.approveProject(false)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#18181b] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#27272a]"
                    >
                      <Check className="h-3 w-3" />
                      选 A · 确认项目归属
                    </button>
                    <button
                      onClick={() => void window.fmc.approveProject(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                    >
                      选 B · 放入默认总控台
                    </button>
                  </>
                )}
                {workflowStatus.phase === 'awaiting_plan_approval' &&
                  (workflowStatus.pendingPlan || workflowStatus.pendingPlanOptions) && (
                  <>
                    <button
                      onClick={() => void window.fmc.approvePlan('A')}
                      title={workflowStatus.pendingPlanOptions?.optionA || '采用 Muse 动态推荐配置开工'}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#18181b] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#27272a]"
                    >
                      <Check className="h-3 w-3" />
                      选 A · Muse 推荐
                    </button>
                    <button
                      onClick={() => void window.fmc.approvePlan('B')}
                      title={workflowStatus.pendingPlanOptions?.optionB || '采用匹配到的用户预设推荐开工'}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-800 hover:bg-indigo-100"
                    >
                      选 B ·{' '}
                      {workflowStatus.pendingPlanOptions?.matchedPresetName
                        ? `预设《${workflowStatus.pendingPlanOptions.matchedPresetName}》`
                        : '用户预设推荐'}
                    </button>
                    <button
                      onClick={() => void window.fmc.approvePlan('C')}
                      title={workflowStatus.pendingPlanOptions?.optionC || '保持用户当前激活预设开工'}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                    >
                      选 C · 当前预设
                    </button>
                  </>
                )}
                {workflowStatus.phase === 'paused_quota' && (
                  <button
                    onClick={() => void window.fmc.retryWorkflowQuota()}
                    className="rounded-lg bg-[#18181b] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#27272a]"
                  >
                    立即重试续跑
                  </button>
                )}
                {workflowStatus.phase === 'paused_budget' && (
                  <button
                    onClick={() => void window.fmc.resumeWorkflowBudget(100000)}
                    className="rounded-lg bg-[#18181b] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#27272a]"
                  >
                    追加 +100k 继续
                  </button>
                )}
                {(workflowStatus.phase === 'awaiting_user' || workflowStatus.phase === 'reviewing') && (
                  <button
                    onClick={() => void window.fmc.approveWorkflow()}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#18181b] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#27272a]"
                  >
                    <Check className="h-3 w-3" />
                    满意通过
                  </button>
                )}
                <button
                  onClick={() => void window.fmc.resetWorkflow()}
                  className="rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                >
                  重置
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto">
            <div className="mx-auto flex min-h-full max-w-[var(--thread-column)] flex-col px-6 py-6">
              {isUnboundProjectThread ? (
                <div className="my-auto mx-auto w-full max-w-md space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-6 text-center shadow-card">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
                    {threadBinding?.status === 'creating' || threadActionBusy === 'create' ? (
                      <Loader2 className="h-6 w-6 animate-spin" />
                    ) : (
                      <Sparkles className="h-6 w-6" />
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <h3 className="text-[15.5px] font-bold text-[var(--ink)]">
                      为《{scopeGroup?.name}》开启独立 Muse 对话
                    </h3>
                    <p className="text-[12px] leading-relaxed text-[var(--muted)]">
                      开启后将在 Meta Muse 中绑定专属支线（Side Chat），上下文与日常主对话及其他项目完全隔离，删除本项目时也仅解除本地绑定、不删云端记录。
                    </p>
                  </div>
                  {threadBinding?.lastError && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-left text-[11.5px] leading-relaxed text-amber-900">
                      上次自动创建未完成：{threadBinding.lastError}。可直接重试，或手动粘贴 / 打开网页新建后一键绑定。
                    </div>
                  )}
                  <label className="flex items-center justify-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      checked={threadIncludeKickoff}
                      onChange={(e) => setThreadIncludeKickoff(e.target.checked)}
                    />
                    首次同步合并发送「项目交接开场白 + 协议握手」
                  </label>
                  <div className="flex flex-col gap-2 pt-1">
                    <button
                      type="button"
                      disabled={Boolean(threadActionBusy) || threadBinding?.status === 'creating'}
                      onClick={() => void handleCreateOrBindThread('create')}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#0f172a] px-4 py-2.5 text-[12.5px] font-semibold text-white hover:bg-[#1e293b] disabled:opacity-60"
                    >
                      {threadActionBusy === 'create' || threadBinding?.status === 'creating' ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Sparkles className="h-4 w-4" />
                      )}
                      {threadBinding?.status === 'creating' ? '正在创建独立支线…' : '一键开启独立 Muse 对话'}
                    </button>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={Boolean(threadActionBusy)}
                        onClick={() => setShowThreadBindInput((v) => !v)}
                        className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                      >
                        <Link2 className="h-3.5 w-3.5" /> 绑定已有链接
                      </button>
                      {!isPopout ? (
                        <button
                          type="button"
                          disabled={Boolean(threadActionBusy)}
                          onClick={() => setViewMode('web')}
                          className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                        >
                          <Globe className="h-3.5 w-3.5" /> 打开网页新建并绑定
                        </button>
                      ) : (
                        onBackToMainMuse && (
                          <button
                            type="button"
                            onClick={onBackToMainMuse}
                            className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                          >
                            前往总台主对话
                          </button>
                        )
                      )}
                    </div>
                    {showThreadBindInput && (
                      <form
                        className="mt-1 flex items-center gap-1.5"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (threadBindUrl.trim()) {
                            void handleCreateOrBindThread('bind', threadBindUrl);
                          }
                        }}
                      >
                        <input
                          value={threadBindUrl}
                          onChange={(e) => setThreadBindUrl(e.target.value)}
                          placeholder="粘贴 https://muse.ai/thread/... 链接"
                          className="min-w-0 flex-1 rounded-lg border border-[var(--line)] px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-[var(--line)]"
                        />
                        <button
                          type="submit"
                          disabled={Boolean(threadActionBusy) || !threadBindUrl.trim()}
                          className="rounded-lg bg-indigo-600 px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                        >
                          绑定
                        </button>
                      </form>
                    )}
                    {onBackToMainMuse && !isPopout && (
                      <button
                        type="button"
                        onClick={onBackToMainMuse}
                        className="mt-1 text-[11.5px] text-[var(--muted)] underline-offset-2 hover:text-[var(--ink)] hover:underline"
                      >
                        暂不开启，前往总台主对话
                      </button>
                    )}
                  </div>
                  {threadActionTip && (
                    <div className="rounded-lg bg-slate-100 px-3 py-1.5 text-[11.5px] text-slate-700">
                      {threadActionTip}
                    </div>
                  )}
                </div>
              ) : messages.length === 0 ? (
                <div className="md-welcome my-auto flex flex-col items-center justify-center text-center">
                  <div className="md-orbit"><Sparkles size={29}/></div>
                  <h3>今天想完成什么？</h3>
                  <p>交给 Muse，或输入 @ 指定智能体和项目</p>
                  <div className="md-prompts">
                    {QUICK_PROMPTS.map((q,i)=>(
                      <button key={q} title={q} onClick={()=>{setInput(prev=>prev.trim()?prev+'\n'+q:q);field.current?.focus()}}>
                        {i===0?<Terminal size={17}/>:i===1?<Globe size={17}/>:<Lightbulb size={17}/>}
                        <span>{['检查环境','调研资料','梳理议题'][i]}</span>
                        <small>{['查看可用智能体','查找最新文档','整理待定事项'][i]}</small>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-5">
                  {turn.messages.map((m, i) => {
                    const renderRichMedia = () => (
                      <>
                        {m.images && m.images.length > 0 && (
                          <div
                            className={`${turn.body[i] ? 'mt-2 ' : ''}grid gap-2 ${
                              m.images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
                            }`}
                          >
                            {m.images.map((im, idx) => (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => {
                                  setSaveTip('');
                                  setLightboxImg(im);
                                }}
                                className="group/img relative cursor-zoom-in overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] text-left transition-all hover:border-[var(--line)]"
                                title="点击放大查看与保存"
                              >
                                <img
                                  src={im.src}
                                  alt={im.alt || 'Muse image'}
                                  loading="lazy"
                                  className="max-h-[320px] w-full object-contain transition-transform duration-200 group-hover/img:scale-[1.01]"
                                />
                              </button>
                            ))}
                          </div>
                        )}

                        {m.videos && m.videos.length > 0 && (
                          <div className="mt-2 space-y-2">
                            {m.videos.map((v, idx) => (
                              <video
                                key={idx}
                                src={v.src}
                                poster={v.poster}
                                controls
                                playsInline
                                className="max-h-[320px] w-full rounded-xl border border-[var(--line)] bg-black"
                              />
                            ))}
                          </div>
                        )}

                        {m.podcastCard && (() => {
                          const pc = m.podcastCard!;
                          const matchedPod = (pc.podcastId?podcasts.find(p=>p.id===pc.podcastId):undefined) || matchMuseTitle(podcasts,pc.title);
                          return (
                            <div className={m.text ? 'mt-2.5' : ''}>
                              <PodcastPlayerCard
                                title={matchedPod?.title || pc.title}
                                subtitle={matchedPod?.subtitle || pc.subtitle || '播客'}
                                durationText={matchedPod?.durationText || pc.durationText}
                                coverUrl={matchedPod?.coverUrl || pc.coverUrl}
                                audioUrl={matchedPod?.localUrl || pc.audioUrl}
                                pinnedToSidebar={matchedPod?.pinnedToSidebar}
                                onTogglePin={
                                  matchedPod
                                    ? async () => {
                                        const nextPin = matchedPod.pinnedToSidebar === false;
                                        const list = await window.fmc.setPodcastPinned(matchedPod.id, nextPin);
                                        setPodcasts(list);
                                        flashSpaceTip(nextPin ? '已加入右侧播客常驻' : '已从右侧播客栏移除');
                                      }
                                    : undefined
                                }
                                onExpandModal={matchedPod ? () => setPlayingPodcastModal(matchedPod) : undefined}
                                onCaptureAudio={async () => {
                                  const res = await window.fmc.captureMusePodcast({
                                    domId: pc.id,
                                    title: pc.title,
                                    coverUrl: pc.coverUrl,
                                    durationText: pc.durationText,
                                    pinToSidebar: false,
                                    projectId: scopeProjectId,
                                    threadId: effectiveThreadId
                                  });
                                  if (res.ok && res.podcast) {
                                    const freshList = await window.fmc.listPodcasts();
                                    setPodcasts(freshList);
                                    return {
                                      ok: true,
                                      audioUrl: res.podcast.localUrl,
                                      coverUrl: res.podcast.coverUrl,
                                      message: res.message
                                    };
                                  }
                                  return { ok: false, message: res.message };
                                }}
                                onSaveToDisk={
                                  matchedPod
                                    ? async () => {
                                        const r = await window.fmc.savePodcastToDisk(matchedPod.id);
                                        if (r.message) flashSpaceTip(r.message);
                                      }
                                    : undefined
                                }
                              />
                            </div>
                          );
                        })()}

                        {!m.podcastCard && m.audios && m.audios.length > 0 && (
                          <div className="mt-2 space-y-2">
                            {m.audios.map((au, idx) => (
                              <PodcastPlayerCard
                                key={idx}
                                title="Muse 音频简报"
                                subtitle="播客"
                                audioUrl={au.src}
                                compact
                              />
                            ))}
                          </div>
                        )}

                        {m.links && m.links.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {m.links.map((lk, idx) => (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => void window.fmc.openExternal(lk.href)}
                                className="inline-flex max-w-full items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-1 text-[11.5px] text-[var(--ink)] transition-colors hover:border-[var(--line)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                                title={lk.href}
                              >
                                <ExternalLink className="h-3 w-3 shrink-0 text-[var(--muted)]" />
                                <span className="truncate">{lk.label}</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {m.actions?.length ? <ReplyControls actions={m.actions} click={async id=>{
                          const result=await window.fmc.clickMuseAction(id, effectiveThreadId);
                          const updated=await window.fmc.readMuseMessages(effectiveThreadId);
                          if(updated.messages?.length)setMessages(updated.messages);
                          return result;
                        }} onPreviewImage={(im) => { setSaveTip(''); setLightboxImg(im); }} send={text=>sendText(text)}/> : null}
                        {m.spaceCard ? (() => {
                          const matchedSp = matchMuseTitle(spaces,m.spaceCard!.title);
                          const isBusySpace = capturingSpaceId === m.spaceCard!.id;
                          return (
                            <div className="mt-2.5 overflow-hidden rounded-xl border border-indigo-200/80 bg-indigo-50/35">
                              {matchedSp?.previewUrl && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewSpace(matchedSp)}
                                  className="block w-full overflow-hidden border-b border-indigo-100 bg-[var(--bg-floating)]"
                                  title="点击直接在聊天窗口全屏交互浏览"
                                >
                                  <img
                                    src={matchedSp.previewUrl}
                                    alt={matchedSp.title}
                                    className="max-h-44 w-full object-cover object-top transition-transform hover:scale-[1.01]"
                                  />
                                </button>
                              )}
                              <div className={matchedSp?"p-3":"flex flex-wrap items-center justify-between gap-2 p-3 [&>div:last-child]:mt-0"}>
                                <div className="flex min-w-0 items-center justify-between gap-2">
                                  <span className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold text-indigo-700 [overflow-wrap:anywhere]">
                                    <Layers className="h-3.5 w-3.5 text-indigo-600" />
                                    {matchedSp?.title || m.spaceCard.title}
                                  </span>
                                  <span className="shrink-0 rounded-md bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                                    {matchedSp
                                      ? matchedSp.pinnedToSidebar !== false
                                        ? '已常驻右侧'
                                        : '可直接打开'
                                      : 'Muse 交互空间'}
                                  </span>
                                </div>
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  {matchedSp ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => setPreviewSpace(matchedSp)}
                                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181b] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[#27272a]"
                                      >
                                        <Maximize2 className="h-3 w-3" />
                                        打开空间
                                      </button>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const nextPin = matchedSp.pinnedToSidebar === false;
                                          const list = await window.fmc.setSpacePinned(matchedSp.id, nextPin);
                                          setSpaces(list);
                                          flashSpaceTip(nextPin ? '已加入右侧交互空间常驻' : '已取消右侧常驻');
                                        }}
                                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                                          matchedSp.pinnedToSidebar !== false
                                            ? 'border-indigo-200 bg-indigo-100/70 text-indigo-800 hover:bg-indigo-100'
                                            : 'border-indigo-200 bg-[var(--bg-floating)] text-indigo-800 hover:bg-indigo-50'
                                        }`}
                                      >
                                        {matchedSp.pinnedToSidebar !== false ? (
                                          <>
                                            <PinOff className="h-3 w-3" />
                                            已常驻右侧
                                          </>
                                        ) : (
                                          <>
                                            <Pin className="h-3 w-3" />
                                            加入右侧常驻
                                          </>
                                        )}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          openSendArtifactToCli({
                                            kind: 'space',
                                            id: matchedSp.id,
                                            title: matchedSp.title
                                          })
                                        }
                                        className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-indigo-800 hover:bg-indigo-50"
                                      >
                                        <Terminal className="h-3 w-3" />
                                        传给 CLI
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={isBusySpace}
                                      onClick={async () => {
                                        setCapturingSpaceId(m.spaceCard!.id);
                                        try {
                                          const res = await window.fmc.captureMuseSpace({
                                            domId: m.spaceCard!.id,
                                            title: m.spaceCard!.title,
                                            pinToSidebar: false,
                                            projectId: scopeProjectId,
                                            threadId: effectiveThreadId
                                          });
                                          if (res.ok && res.space) {
                                            const fresh = await window.fmc.listSpaces();
                                            setSpaces(fresh);
                                            setPreviewSpace(res.space);
                                          } else {
                                            flashSpaceTip(res.message || '后台静默获取空间失败，请稍后重试');
                                          }
                                        } finally {
                                          setCapturingSpaceId(null);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181b] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[#27272a] disabled:opacity-60"
                                    >
                                      {isBusySpace ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <Maximize2 className="h-3 w-3" />
                                      )}
                                      {isBusySpace ? '正在加载…' : '打开空间'}
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })() : m.mdCard ? (() => {
                          const matchedMd = matchMuseTitle(mdDocs,m.mdCard!.title);
                          const isBusyMd = capturingMdId === m.mdCard!.id;
                          return (
                            <div className={"mt-2.5 rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-3 "+(matchedMd?"":"flex flex-wrap items-center justify-between gap-2 [&>div:last-child]:mt-0")}>
                              <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold text-emerald-700 [overflow-wrap:anywhere]">
                                  <FileText className="h-3.5 w-3.5 text-emerald-600" />
                                  {matchedMd?.title || m.mdCard.title}
                                </span>
                                <span className="shrink-0 rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                                  {matchedMd
                                    ? matchedMd.pinnedToSidebar !== false
                                      ? '已常驻右侧'
                                      : '可直接阅读'
                                    : 'Markdown 文档'}
                                </span>
                              </div>
                              {matchedMd?.excerpt && (
                                <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                                  {matchedMd.excerpt}
                                </p>
                              )}
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {matchedMd ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const r = await window.fmc.readMdDoc(matchedMd.id);
                                        if (r.ok && r.doc && typeof r.content === 'string') {
                                          setReadingMdDoc({ doc: r.doc, content: r.content });
                                        }
                                      }}
                                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181b] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[#27272a]"
                                    >
                                      <FileText className="h-3 w-3" />
                                      直接打开阅读
                                    </button>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const nextPin = matchedMd.pinnedToSidebar === false;
                                        const list = await window.fmc.setMdDocPinned(matchedMd.id, nextPin);
                                        setMdDocs(list);
                                        flashMdTip(nextPin ? '已加入右侧文档常驻' : '已取消右侧常驻');
                                      }}
                                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                                        matchedMd.pinnedToSidebar !== false
                                          ? 'border-emerald-200 bg-emerald-100/70 text-emerald-800 hover:bg-emerald-100'
                                          : 'border-emerald-200 bg-[var(--bg-floating)] text-emerald-800 hover:bg-emerald-50'
                                      }`}
                                    >
                                      {matchedMd.pinnedToSidebar !== false ? (
                                        <>
                                          <PinOff className="h-3 w-3" />
                                          已常驻右侧
                                        </>
                                      ) : (
                                        <>
                                          <Pin className="h-3 w-3" />
                                          加入右侧常驻
                                        </>
                                      )}
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusyMd}
                                    onClick={async () => {
                                      setCapturingMdId(m.mdCard!.id);
                                      try {
                                        const res = await window.fmc.captureMuseMd({
                                          domId: m.mdCard!.id,
                                          title: m.mdCard!.title,
                                          pinToSidebar: false,
                                          projectId: scopeProjectId,
                                          threadId: effectiveThreadId
                                        });
                                        if (res.ok && res.doc && typeof res.content === 'string') {
                                          const fresh = await window.fmc.listMdDocs();
                                          setMdDocs(fresh);
                                          setReadingMdDoc({ doc: res.doc, content: res.content });
                                        } else {
                                          flashMdTip(res.message || '后台静默读取 MD 正文失败，请稍后重试');
                                        }
                                      } finally {
                                        setCapturingMdId(null);
                                      }
                                    }}
                                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181b] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[#27272a] disabled:opacity-60"
                                  >
                                    {isBusyMd ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <FileText className="h-3 w-3" />
                                    )}
                                    {isBusyMd ? '正在读取…' : '阅读文档'}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })() : (
                          m.hasInteractiveCard && (
                            <button type="button" className="mt-2 block rounded-xl border border-indigo-200 px-3 py-2 text-sm text-indigo-700 hover:bg-indigo-50"
                              onClick={() => setViewMode('web')}>在 Muse 网页中查看</button>
                          )
                        )}
                      </>
                    );

                    const rawMsgText = (m.text || '').trim();
                    const hasMediaOrActions = Boolean(
                      (m.images && m.images.length > 0) ||
                        (m.videos && m.videos.length > 0) ||
                        (m.audios && m.audios.length > 0) ||
                        (m.actions && m.actions.length > 0) ||
                        m.podcastCard || m.mdCard || m.spaceCard ||
                        m.hasInteractiveCard
                    );

                    // Hide duplicate raw mirrored proposal text while its live interactive card is actively open below
                    if (
                      m.role === 'muse' &&
                      ((workflowStatus?.phase === 'awaiting_project_approval' &&
                        workflowStatus.pendingProjectProposal &&
                        rawMsgText.startsWith('📁 【项目归属确认')) ||
                        (workflowStatus?.phase === 'awaiting_plan_approval' &&
                          (workflowStatus.pendingPlan || workflowStatus.pendingPlanOptions) &&
                          rawMsgText.startsWith('📝 【执行方案与模型分工选择')))
                    ) {
                      return null;
                    }

                    // Detect automated system envelopes (Q6=A: hidden inline by default, collapsible when toggled on)
                    const sysInfo = classifyMuseSystemMessage({
                      role: m.role,
                      text: rawMsgText,
                      hasMediaOrActions
                    });
                    const systemCapsuleLabel = sysInfo ? sysInfo.label : '';

                    if (m.role==="muse"&&!turn.body[i]&&!hasMediaOrActions&&!m.links?.length)return null;
                    if (systemCapsuleLabel) {
                      if (!state.muse.showSystemMessagesInChat) return null;
                      const isExpanded = Boolean(expandedCapsules[i]);
                      return (
                        <div key={i} className="my-1 flex flex-col items-center">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedCapsules((prev) => ({ ...prev, [i]: !prev[i] }))
                            }
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-3 py-1 text-[11px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--line)] hover:text-[var(--ink)]"
                          >
                            <span>{systemCapsuleLabel}</span>
                            {m.time && <span className="font-mono text-[10px] text-[var(--muted)]">· {m.time}</span>}
                            {isExpanded ? (
                              <ChevronDown className="h-3 w-3 text-[var(--muted)]" />
                            ) : (
                              <ChevronRight className="h-3 w-3 text-[var(--muted)]" />
                            )}
                          </button>
                          {isExpanded && (
                            <div className="mt-2 max-h-64 w-full max-w-[88%] overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                              {rawMsgText}
                            </div>
                          )}
                        </div>
                      );
                    }

                    let displayUserText = m.text || '';
                    let isStillSending = false;
                    if (m.role === 'user') {
                      if (/(\n+仍在发送中|\n+（⏳ 正在发送中\.\.\.）)\s*$/.test(displayUserText)) {
                        isStillSending = true;
                        displayUserText = displayUserText
                          .replace(/(\n+仍在发送中|\n+（⏳ 正在发送中\.\.\.）)\s*$/, '')
                          .trim();
                      }
                    }

                    const previous=turn.messages[i-1];
                    const attached = lastVisibleMuse === i - 1 && !m.text && isCardReply(m) && (!m.time || previous?.time === m.time);
                    if (m.role === 'muse') lastVisibleMuse = i;
                    if(attached)return <div key={i} data-reply-attached="" className="pl-[42px] !mt-2"><div className="max-w-[90%] [&>*:first-child]:mt-0">{renderRichMedia()}</div></div>;
                    return m.role === 'user' ? (
                      <div key={i} className="group flex items-start justify-end gap-2.5">
                        <div className="flex max-w-[80%] min-w-0 flex-col items-end gap-1">
                          <div className="turn-actions order-last flex flex-wrap items-center justify-end gap-1.5 px-1 text-[11px] text-[var(--muted)]">
                            {displayUserText && (
                              <>
                                <button
                                  type="button"
                                  disabled={proposingGroup}
                                  onClick={() => void handleLaunchGroupProposal(displayUserText)}
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-indigo-600 opacity-0 transition-all group-hover:opacity-100 hover:bg-indigo-50"
                                  title="以这条任务发起项目群组建（步骤 1 & 2 组队确认）"
                                >
                                  <Users className="h-3 w-3" />
                                  建群协同
                                </button>
                                {isMainThread && forwardTargetGroups.length > 0 && (
                                  <div className="relative" onClick={(e) => e.stopPropagation()}>
                                    <button
                                      type="button"
                                      disabled={forwardingIdx === i}
                                      onClick={() => setForwardMenuIdx((cur) => (cur === i ? null : i))}
                                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-[var(--muted)] opacity-0 transition-all group-hover:opacity-100 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                                      title="将这条消息转到指定项目的 Muse 独立支线对话"
                                    >
                                      {forwardingIdx === i ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <ArrowRight className="h-3 w-3" />
                                      )}
                                      转到项目
                                    </button>
                                    {forwardMenuIdx === i && (
                                      <div className="absolute right-0 top-full z-40 mt-1 w-44 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] p-1 text-left shadow-popover">
                                        <div className="px-2 py-1 text-[10px] font-semibold text-[var(--muted)]">
                                          转到项目 Muse 支线
                                        </div>
                                        {forwardTargetGroups.map((g) => (
                                          <button
                                            key={g.id}
                                            type="button"
                                            onClick={() => void handleForwardToProject(i, m, g)}
                                            className="flex w-full items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-[11.5px] text-[var(--ink)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                                          >
                                            <span className="truncate">{g.name}</span>
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReplyingTo({
                                      role: 'user',
                                      snippet: displayUserText.replace(/\s+/g, ' ').slice(0, 80)
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-[var(--muted)] opacity-0 transition-all group-hover:opacity-100 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                                  title="单独引用回复此条消息"
                                >
                                  <Reply className="h-3 w-3" />
                                  回复
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyMessage(i, displayUserText)}
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-[var(--muted)] opacity-0 transition-all group-hover:opacity-100 hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                                  title="复制消息"
                                >
                                  {copiedIdx === i ? (
                                    <Check className="h-3 w-3 text-emerald-600" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  {copiedIdx === i ? '已复制' : '复制'}
                                </button>
                              </>
                            )}
                            {isStillSending && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700 ring-1 ring-amber-200/80">
                                <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                发送中
                              </span>
                            )}
                            <span className="font-medium text-[var(--muted)]">你</span>
                            {m.forwardedTo && (
                              <span className="rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                                已转至《{m.forwardedTo.groupName}》
                              </span>
                            )}
                            {m.time && (
                              <>
                                <span>·</span>
                                <span className="font-mono text-[10.5px]">{m.time}</span>
                              </>
                            )}
                          </div>
                          <div className="turn-user">
                            {displayUserText && <ChatRichBody text={displayUserText} isUser={true} />}
                            {renderRichMedia()}
                          </div>
                        </div>

                      </div>
                    ) : (
                      <div key={i} className="group flex items-start gap-2.5">
                        <div className="mt-5 flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--line)] bg-[var(--bg-floating)] shadow-2xs">
                          {state.muse.avatarUrl ? (
                            state.muse.avatarKind === 'video' ? (
                              <video
                                src={state.muse.avatarUrl}
                                autoPlay
                                loop
                                muted
                                playsInline
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <img
                                src={state.muse.avatarUrl}
                                alt="Muse"
                                className="h-full w-full object-cover"
                              />
                            )
                          ) : (
                            <Sparkles className="h-4 w-4 text-[var(--text-secondary)]" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between px-0.5">
                            <div className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]">
                              <span className="font-semibold text-[var(--ink)]">Muse</span>
                              {m.forwardedTo && (
                                <span className="rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                                  已转至《{m.forwardedTo.groupName}》
                                </span>
                              )}
                              {m.time && (
                                <>
                                  <span>·</span>
                                  <span className="font-mono text-[10.5px]">{m.time}</span>
                                </>
                              )}
                            </div>
                          </div>
                          {isCardReply(m) && !turn.body[i] ? (
                            <div className="max-w-[90%] [&>*:first-child]:mt-0">{renderRichMedia()}</div>
                          ) : (
                            <div className="min-w-0 text-[var(--ink)]">
                              {turn.body[i] && <ChatRichBody text={turn.body[i]} />}
                              {renderRichMedia()}
                            </div>
                          )}

                            {m.text && (
                              <div className="turn-actions flex flex-wrap items-center gap-1">
                                {isMainThread && forwardTargetGroups.length > 0 && (
                                  <div className="relative" onClick={(e) => e.stopPropagation()}>
                                    <button
                                      type="button"
                                      disabled={forwardingIdx === i}
                                      onClick={() => setForwardMenuIdx((cur) => (cur === i ? null : i))}
                                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                                      title="将这条回复转到指定项目的 Muse 独立支线对话"
                                    >
                                      {forwardingIdx === i ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        <ArrowRight className="h-3 w-3" />
                                      )}
                                      转到项目
                                    </button>
                                    {forwardMenuIdx === i && (
                                      <div className="absolute right-0 top-full z-40 mt-1 w-44 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] p-1 text-left shadow-popover">
                                        <div className="px-2 py-1 text-[10px] font-semibold text-[var(--muted)]">
                                          转到项目 Muse 支线
                                        </div>
                                        {forwardTargetGroups.map((g) => (
                                          <button
                                            key={g.id}
                                            type="button"
                                            onClick={() => void handleForwardToProject(i, m, g)}
                                            className="flex w-full items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-[11.5px] text-[var(--ink)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                                          >
                                            <span className="truncate">{g.name}</span>
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReplyingTo({
                                      role: 'muse',
                                      snippet: m.text.replace(/\s+/g, ' ').slice(0, 80)
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                                  title="单独引用回复此条消息"
                                >
                                  <Reply className="h-3 w-3" />
                                  回复
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyMessage(i, m.text)}
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                                  title="复制回复"
                                >
                                  {copiedIdx === i ? (
                                    <Check className="h-3 w-3 text-emerald-600" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  {copiedIdx === i ? '已复制' : '复制'}
                                </button>
                              </div>
                            )}
                          {i===turn.latest && !sending && !activity?.active && !streamDraft && !turn.questions.length &&
                            <NextSteps suggestions={turn.suggestions} context={m.text} fill={text=>{
                              setInput(prev=>prev ? prev+'\n'+text : text); field.current?.focus();
                            }}/>}
                        </div>
                      </div>
                    );
                  })}
                  <TextQuestions desktop key={turn.key} questions={turn.questions} busy={sending} send={text=>sendText(text)} />
                </div>
              )}

              {isMainThread && !state.orgDepartments?.length && !state.pendingMuseProposal && <SecretaryIntro open={text=>actionsRef.current?.route(text)}/>}
              <MuseReports
                groups={
                  isScopedProject && scopeGroup
                    ? [scopeGroup]
                    : (state.orgGroups || []).filter((g) => g.id === 'ogrp-proj-default')
                }
              />
              {/* Step 1 & 2 Project Group Roster Confirmation Card (scoped to main or matching project) */}
              {(() => {
                const pending = state.pendingMuseProposal;
                const matches =
                  pending &&
                  (isScopedProject
                    ? pending.targetGroupId === scopeGroup?.id
                    : !pending.targetGroupId || pending.groupAction === 'create_new');
                if (!matches || !pending) return null;
                return (
                  <div className="mt-4">
                    <RosterConfirmCard key={pending.proposalId}
                      state={state}
                      clis={clis}
                      proposal={pending}
                      onConfirmed={(grp, nextState) => {
                        if (input.trim()===pending.taskPrompt) {
                          setInput('');
                          try { localStorage.removeItem(draftStorageKey); } catch {}
                        }
                        onStateChange?.(nextState);
                        onOpenOrgGroup?.(grp);
                      }}
                      onCancelled={(nextState) => onStateChange?.(nextState)}
                    />
                  </div>
                );
              })()}

              {/* Live Thinking Timeline inside Chat Stream ONLY while active (completed progress stays cleanly in Right Panel!) */}
              {(activity || sending || (workflowStatus?.phase==='awaiting_project_approval' && !workflowStatus.pendingProjectProposal) ||
                (workflowStatus?.phase==='awaiting_plan_approval' && !workflowStatus.pendingPlan && !workflowStatus.pendingPlanOptions)) &&
                <TurnStepsGroup key={activity?.runId || 'sending'} running={Boolean(activity?.active || sending || !activity)}
                  elapsed={activity ? Math.max(0,Math.round(((activity.endedAt ? Date.parse(activity.endedAt) : activityNow)-Date.parse(activity.startedAt))/1000)) : undefined}
                  steps={activity?.steps.length ? activity.steps : [{id:'pending',label:'Muse 正在接收并思考你的任务…'}]}/>}

              {/* Live Noise Protocol Streaming Bubble */}
              {streamDraft && (
                <div className="flex justify-start">
                  <div className="min-w-0 flex-1 text-[var(--ink)]">
                    <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-indigo-600">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-500" />
                      <span>Muse 协议直连 · {streamDraft.statusText || '实时流输出中…'}</span>
                    </div>
                    {streamDraft.text ? (
                      <ChatRichBody text={splitNext(streamDraft.text).body} />
                    ) : (
                      <span className="text-[12.5px] text-[var(--muted)]">正在生成回复…</span>
                    )}
                  </div>
                </div>
              )}

              {/* Sentinel Native Inline Approval Cards (Noise Protocol) */}
              {(threadRuntime?.pendingApprovals?.length || 0) > 0 && (
                <div className="space-y-2">
                  {threadRuntime!.pendingApprovals!.map((ap) => (
                    <div
                      key={ap.id}
                      className={`rounded-2xl border px-4 py-3 shadow-2xs ${
                        ap.risk === 'high'
                          ? 'border-red-200 bg-red-50/70 text-red-950'
                          : 'border-amber-200 bg-amber-50/75 text-amber-950'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          <span>{ap.title}</span>
                        </div>
                        {ap.risk === 'high' && (
                          <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-700">
                            高风险确认
                          </span>
                        )}
                      </div>
                      {ap.summary && ap.summary !== ap.title && (
                        <div className="mt-1 whitespace-pre-wrap break-all text-[12px] opacity-85">{ap.summary}</div>
                      )}
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        {ap.options.map((opt) => (
                          <button
                            key={opt.decision}
                            type="button"
                            disabled={decidingApprovalId === ap.id}
                            onClick={async () => {
                              setDecidingApprovalId(ap.id);
                              try {
                                const res = await window.fmc.decideMuseApproval?.({
                                  approvalId: ap.id,
                                  decision: opt.decision,
                                  expectedRevision: ap.expectedRevision,
                                  allowAlwaysScope: opt.scope || ap.allowAlwaysScope
                                });
                                if (res && !res.ok) {
                                  setSaveTip(res.message);
                                  setTimeout(() => setSaveTip(''), 3000);
                                }
                              } finally {
                                setDecidingApprovalId(null);
                              }
                            }}
                            className={`rounded-lg px-3 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-50 ${
                              opt.decision === 'deny'
                                ? 'border border-red-200 bg-[var(--bg-floating)] text-red-700 hover:bg-red-50'
                                : opt.decision === 'allow_always'
                                  ? 'border border-amber-300 bg-[var(--bg-floating)] text-amber-900 hover:bg-amber-100'
                                  : 'bg-[#18181b] text-white hover:bg-[#27272a]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Stage 3: Global Memory Proposals & Recent Project Memory Undo + Decision Cards */}
              <MemoryProposalBanner
                proposals={memoryEntries.filter((m) => m.layer === 'global' && m.status === 'proposed')}
                recentProjectWrites={memoryEntries.filter(
                  (m) =>
                    m.layer === 'project' &&
                    m.status === 'active' &&
                    scopeProjectId &&
                    m.projectId === scopeProjectId &&
                    Date.now() - new Date(m.updatedAt).getTime() < 5 * 60_000
                )}
                onApprove={async (id) => {
                  await window.fmc.approveMemoryProposal?.(id);
                }}
                onDismiss={async (id) => {
                  await window.fmc.dismissMemoryProposal?.(id);
                }}
                onUndoProjectWrite={async (id) => {
                  await window.fmc.undoMemoryWrite?.(id);
                }}
              />
              <DecisionCardDeck onRevise={reviseDecision}
                cards={decisionCards.filter(
                  (c) =>
                    c.status === 'pending' &&
                    (isMainThread || c.threadId===effectiveThreadId || (c.groupId && c.groupId===scopeGroup?.id))
                )}
                onDecide={async (cardId, optionId) => {
                  const res = await window.fmc.decideDecisionCard?.(cardId, optionId);
                  if (res?.message) {
                    setSaveTip(res.message);
                    setTimeout(() => setSaveTip(''), 3000);
                  }
                }}
                onDismiss={async (cardId) => {
                  await window.fmc.dismissDecisionCard?.(cardId);
                }}
              />

              {/* Live In-Stream Proposal Card so user can read full A/B or A/B/C details directly inside native chat */}
              {workflowStatus?.phase === 'awaiting_project_approval' && workflowStatus.pendingProjectProposal && (
                <div className="mt-5 rounded-2xl border border-sky-200 bg-sky-50/60 p-4 shadow-2xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-sky-950">
                      📁 项目归属确认（同步桌面端与手机 /m）
                    </span>
                    <span className="rounded-md bg-sky-100 px-2 py-0.5 text-[10.5px] font-medium text-sky-800">
                      等待你选择 A / B
                    </span>
                  </div>
                  <div className="mt-2.5 space-y-1 text-[13px] leading-relaxed text-[var(--ink)]">
                    <p>
                      {workflowStatus.pendingProjectProposal.action === 'create_new' ? '建议新建项目：' : '建议归入已有项目：'}
                      <span className="font-semibold">《{workflowStatus.pendingProjectProposal.projectName}》</span>
                    </p>
                    {workflowStatus.pendingProjectProposal.description && (
                      <p className="text-[12.5px] text-[var(--text-secondary)]">
                        · 项目简介：{workflowStatus.pendingProjectProposal.description}
                      </p>
                    )}
                    {workflowStatus.pendingProjectProposal.repoPath && (
                      <p className="font-mono text-[11.5px] text-[var(--text-secondary)]">
                        · 本地目录：{workflowStatus.pendingProjectProposal.repoPath}
                      </p>
                    )}
                    {workflowStatus.pendingProjectProposal.reason && (
                      <p className="text-[12.5px] text-[var(--text-secondary)]">
                        · 归类理由：{workflowStatus.pendingProjectProposal.reason}
                      </p>
                    )}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void window.fmc.approveProject(false)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181b] px-3.5 py-2 text-[12px] font-medium text-white hover:bg-[#27272a]"
                    >
                      <Check className="h-3.5 w-3.5" />
                      选 A · 确认采用《{workflowStatus.pendingProjectProposal.projectName}》
                    </button>
                    <button
                      type="button"
                      onClick={() => void window.fmc.approveProject(true)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3.5 py-2 text-[12px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                    >
                      选 B · 放入默认总控台
                    </button>
                  </div>
                </div>
              )}

              {workflowStatus?.phase === 'awaiting_plan_approval' &&
                (workflowStatus.pendingPlan || workflowStatus.pendingPlanOptions) && (
                  <div className="mt-5 rounded-2xl border border-indigo-200 bg-indigo-50/50 p-4 shadow-2xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-indigo-950">
                        📝 执行方案与模型分工选择（同步桌面端与手机 /m）
                      </span>
                      <span className="rounded-md bg-indigo-100 px-2 py-0.5 text-[10.5px] font-medium text-indigo-800">
                        等待你选择 A / B / C
                      </span>
                    </div>
                    {workflowStatus.pendingPlan && (
                      <div className="mt-2.5 rounded-xl border border-indigo-100 bg-[var(--bg-floating)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--ink)]">
                        <ChatRichBody text={workflowStatus.pendingPlan} />
                      </div>
                    )}
                    {workflowStatus.pendingPlanOptions && (
                      <div className="mt-3 grid grid-cols-1 gap-2">
                        <button
                          type="button"
                          onClick={() => void window.fmc.approvePlan('A')}
                          className="flex items-start justify-between gap-3 rounded-xl border border-[var(--line)] bg-[#18181b] px-3.5 py-2.5 text-left text-white transition-colors hover:bg-[#27272a]"
                        >
                          <div className="min-w-0">
                            <div className="text-[12px] font-semibold">A · Muse 智能推荐</div>
                            <div className="mt-0.5 text-[11.5px] leading-relaxed text-zinc-200">
                              {workflowStatus.pendingPlanOptions.optionA}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-lg bg-[var(--bg-floating)] px-2 py-0.5 text-[11px] font-medium">
                            采用 A
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void window.fmc.approvePlan('B')}
                          className="flex items-start justify-between gap-3 rounded-xl border border-indigo-200 bg-[var(--bg-floating)] px-3.5 py-2.5 text-left text-[var(--ink)] transition-colors hover:border-indigo-400 hover:bg-indigo-50/40"
                        >
                          <div className="min-w-0">
                            <div className="text-[12px] font-semibold text-indigo-900">
                              B ·{' '}
                              {workflowStatus.pendingPlanOptions.matchedPresetName
                                ? `用户预设《${workflowStatus.pendingPlanOptions.matchedPresetName}》`
                                : '用户预设推荐'}
                            </div>
                            <div className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                              {workflowStatus.pendingPlanOptions.optionB}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-lg bg-indigo-100 px-2 py-0.5 text-[11px] font-medium text-indigo-800">
                            采用 B
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void window.fmc.approvePlan('C')}
                          className="flex items-start justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3.5 py-2.5 text-left text-[var(--ink)] transition-colors hover:border-[var(--line)] hover:bg-[var(--bg-subtle)]"
                        >
                          <div className="min-w-0">
                            <div className="text-[12px] font-semibold text-[var(--ink)]">
                              C · 用户当前预设
                              {workflowStatus.pendingPlanOptions.activePresetName
                                ? `《${workflowStatus.pendingPlanOptions.activePresetName}》`
                                : ''}
                            </div>
                            <div className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                              {workflowStatus.pendingPlanOptions.optionC}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-lg bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink)]">
                            采用 C
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

              <div ref={bottomRef} />
            </div>
          </div>

          <MuseActions ref={actionsRef} request={window.fmc.museActions} openGroup={id => {
            const group = state.orgGroups?.find(g => g.id === id);
            if (group) onOpenOrgGroup?.(group);
          }} />
          {/* Floating Codex-style Composer with Perched Pixel Stage */}
          {!isUnboundProjectThread && (
          <div className="shrink-0 bg-gradient-to-t from-[var(--canvas)] via-[var(--canvas)] to-[var(--canvas)] px-5 pt-0 pb-4">
            <form onSubmit={(e) => void handleSend(e)} className="mx-auto max-w-[var(--thread-column)]">
              {showPixelHelper && <div className={'md-pixels '+(waiting?'waiting':sending||runningCliIds.length||activity?.active?'working':'')}><MusePixelStage
                museAvatarUrl={state.muse.avatarUrl}
                runningCliIds={runningCliIds}
                clis={clis}
                hasUnreadProactive={unreadProactive > 0}
                openQuestionCount={openQuestions.length}
              /></div>}
              <ComposerQueueStack queue={queue}/>
              <div className="md-composer relative z-10 rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] px-3.5 pt-3 pb-2 shadow-composer transition-all focus-within:border-[var(--line)] focus-within:shadow-composer-focus">
                {replyingTo && (
                  <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
                    <span className="truncate">
                      <Reply className="mr-1 inline h-3 w-3 text-[var(--muted)]" />
                      引用回复 <b>{replyingTo.role === 'muse' ? 'Muse' : '我'}</b>：{replyingTo.snippet}
                    </span>
                    <button
                      type="button"
                      onClick={() => setReplyingTo(null)}
                      className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                <input hidden multiple type="file" ref={fileRef} onChange={e=>{const fs=Array.from(e.target.files||[]);for(const f of fs)void addFile(f);e.target.value=''}}/>
                {(pictures.length > 0 || attachments.length > 0) && (
                  <div className="mb-2 flex flex-wrap gap-2">
                    {pictures.map((src, i) => (
                      <div key={`pic-${i}`} className="group relative">
                        <img className="h-12 w-12 rounded-lg border border-[var(--line)] object-cover" src={src} alt="" />
                        <button
                          type="button"
                          disabled={sending}
                          title="移除图片"
                          onClick={() => setPictures((p) => p.filter((_, j) => i !== j))}
                          className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#18181b] text-[10px] text-white shadow hover:bg-red-600"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                    {attachments.map((att) =>
                      att.isImage && att.previewDataUrl ? (
                        <div key={att.id} className="group relative" title={`${att.name} (${formatAttachSize(att.size)})`}>
                          <img className="h-12 w-12 rounded-lg border border-[var(--line)] object-cover" src={att.previewDataUrl} alt={att.name} />
                          <button
                            type="button"
                            disabled={sending}
                            title={`移除 ${att.name}`}
                            onClick={() => setAttachments((list) => list.filter((x) => x.id !== att.id))}
                            className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#18181b] text-[10px] text-white shadow hover:bg-red-600"
                          >
                            ×
                          </button>
                        </div>
                      ) : (
                        <div
                          key={att.id}
                          className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11.5px] text-[var(--ink)]"
                          title={att.path || att.name}
                        >
                          <FileText className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                          <span className="truncate font-medium">{att.name}</span>
                          <span className="shrink-0 text-[10px] text-[var(--muted)]">{formatAttachSize(att.size)}</span>
                          <button
                            type="button"
                            disabled={sending}
                            title="移除文件"
                            onClick={() => setAttachments((list) => list.filter((x) => x.id !== att.id))}
                            className="ml-0.5 rounded p-0.5 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      )
                    )}
                  </div>
                )}
                <textarea ref={field} onPaste={e=>{const fs=Array.from(e.clipboardData.files||[]);if(fs.length){e.preventDefault();for(const f of fs)void addFile(f)}}}
                  rows={2}
                  value={input}
                  onChange={e=>{const v=e.target.value;setInput(v);setPicker(/(?:^|\s)@[^\s@]*$/.test(v)?'提及':/(?:^|\s)\/[^\s/]*$/.test(v)?'指令':null)}}
                  onKeyDown={(e) => {
                    if(e.nativeEvent.isComposing)return;
                    if(e.key==='Enter' && (e.ctrlKey || e.metaKey) && !input.trim() && !totalAttachCount){
                      e.preventDefault();void queue.send();return;
                    }
                    if(e.key==='Enter'&&!e.shiftKey&&(picker==='提及'||picker==='指令')&&suggestions.length){e.preventDefault();insertChoice(suggestions[0]);return}
                    if(e.key==='Escape'){setPicker(null);return}
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend(e);
                    }
                  }}
                  placeholder="给 Muse 发送消息，输入 / 查看指令"
                  className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--ink)] placeholder-[#a1a1aa] outline-none"
                />

                {voiceRecording && (
                  <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50/80 px-3 py-2 text-[12px] text-red-900">
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-600" />
                      <span className="font-medium">
                        正在录音 {String(Math.floor(voiceSec / 60)).padStart(2, '0')}:
                        {String(voiceSec % 60).padStart(2, '0')} · Muse 原生语音引擎
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCancelVoice()}
                        disabled={voiceBusy}
                        className="rounded-lg border border-red-200 bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-red-700 hover:bg-red-50"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleToggleVoice()}
                        disabled={voiceBusy}
                        className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1 text-[11.5px] font-medium text-white hover:bg-red-700"
                      >
                        <Square className="h-3 w-3 fill-current" />
                        停止并发送
                      </button>
                    </div>
                  </div>
                )}

                {voiceTip && !voiceRecording && (
                  <div className="mb-1.5 text-[11.5px] text-[var(--text-secondary)]">{voiceTip}</div>
                )}

                <div className="md-tools mt-1.5 flex items-center justify-between gap-1 pt-1" onClick={e=>e.stopPropagation()}>
                  <div className="flex items-center gap-1">
                    {(['添加','提及','调度'] as const).map((name,i)=><button className="md-tool" key={name} title={name} type="button" aria-expanded={picker===name} onClick={()=>setPicker(picker===name?null:name)}>
                      {i===0?<Plus size={18}/>:i===1?'@':<><Sparkles size={14}/><span>调度</span><ChevronDown size={12}/></>}</button>)}
                    {picker && <div className="md-popup absolute bottom-full left-0 z-40 mb-2 max-h-60 w-64 overflow-y-auto bg-[var(--bg-floating)]" onClick={()=>setPicker(null)}>
                      {picker==='添加'?<>
                        <button type="button" onClick={() => void handlePickNativeFiles()}><Plus size={15}/>上传图片或文件（最大 200 MB）</button>
                        <button type="button" onClick={async()=>{const p=await window.fmc.pickDirectory();if(p)setInput(prev=>prev+' '+p+' ')}}>插入文件夹路径</button>
                        <button type="button" onClick={async()=>{try{const item=(await navigator.clipboard.read()).find(i=>i.types.includes('image/png'));if(!item)throw Error();void addFile(new File([await item.getType('image/png')],'截图.png',{type:'image/png'}))}catch{alert('请先截图，再粘贴到输入框')}}}>粘贴剪贴板截图</button>
                      </>:picker==='调度'?<>
                        <button type="button" onClick={onNavigateClis}><Terminal size={14}/>{enabledCliCountLabel(enabledClis.length)}</button>
                    <button
                      type="button"
                      onClick={() => void handleToggleAutonomousThinking()}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                        autonomousThinkingEnabled
                          ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100/70'
                          : 'border-[var(--line)] bg-[var(--bg-subtle)] text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]'
                      }`}
                      title={
                        autonomousThinkingEnabled
                          ? 'Muse 自主思考已开启：允许后台延伸思考与主动追问（点击暂停）'
                          : 'Muse 自主思考已关闭：不再后台延伸思考或主动追问（点击恢复）'
                      }
                    >
                      <Lightbulb
                        className={`h-3 w-3 ${
                          autonomousThinkingEnabled ? 'text-emerald-600' : 'text-[var(--muted)]'
                        }`}
                      />
                      <span>自主思考</span>
                      <span
                        className={`relative inline-flex h-3.5 w-6 items-center rounded-full transition-colors ${
                          autonomousThinkingEnabled ? 'bg-emerald-500' : 'bg-[var(--border-strong)]'
                        }`}
                      >
                        <span
                          className={`inline-block h-2.5 w-2.5 transform rounded-full bg-[var(--bg-floating)] shadow-2xs transition-transform ${
                            autonomousThinkingEnabled ? 'translate-x-3' : 'translate-x-0.5'
                          }`}
                        />
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={!input.trim() || proposingGroup}
                      onClick={() => void handleLaunchGroupProposal(input)}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/70 px-2 py-1 text-[11px] font-medium text-indigo-800 transition-colors hover:bg-indigo-100 disabled:opacity-40"
                      title="把当前输入框任务发给 Muse 进行步骤 1 建群决策 + 步骤 2 成员确认卡"
                    >
                      <Users className="h-3 w-3" />
                      <span>建群组队</span>
                    </button>
                      </>:<>
                        <div className="px-3 py-2 text-xs text-[var(--muted)]">{picker==='提及'?'由 Muse 根据提及对象调度':'选择指令后可继续编辑'}</div>
                        {!suggestions.length&&<p className="p-3 text-sm">没有匹配的项目或智能体</p>}
                        {suggestions.map((q,i)=><button key={i} type="button" onClick={()=>insertChoice(q)}>{picker==='提及'?'@ ':''}{q}</button>)}
                      </>}
                    </div>}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <PermissionMenu value={currentPerm} onChange={onChangePermission} />

                    <button
                      type="button"
                      onClick={() => void handleToggleVoice()}
                      disabled={voiceBusy}
                      className={`flex h-8 w-8 items-center justify-center rounded-full border transition-colors ${
                        voiceRecording
                          ? 'border-red-500 bg-red-600 text-white hover:bg-red-700'
                          : 'border-[var(--line)] bg-[var(--bg-floating)] text-[var(--text-secondary)] hover:border-[var(--line)] hover:text-[var(--ink)]'
                      }`}
                      title={voiceRecording ? '停止录音并发送' : '按点击启动 Muse 语音输入'}
                    >
                      {voiceRecording ? (
                        <Square className="h-3 w-3 fill-current" />
                      ) : (
                        <Mic className="h-4 w-4" />
                      )}
                    </button>

                    <button
                      type="submit"
                      disabled={!input.trim() && totalAttachCount === 0}
                      className="flex h-8 w-8 items-center justify-center rounded-full bg-[#18181b] text-white transition-colors hover:bg-[#27272a] disabled:bg-[var(--bg-subtle)] disabled:text-[var(--muted)]"
                      title="发送"
                    >
                      {sending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArrowUp className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </form>
          </div>
          )}
        </div>

        {/* Muse HQ Bot Capability Drawer (Kettu Bot-aligned) */}
        {showBotDrawer && (
          <MuseBotCapabilityDrawer
            botId="muse-hq"
            state={state}
            onClose={() => setShowBotDrawer(false)}
            onOpenOrgGroup={onOpenOrgGroup}
            onUseWorkflow={(tpl) => {
              setShowBotDrawer(false);
              onUseWorkflow?.(tpl);
            }}
          />
        )}

        {/* Resizable Right Inspector (Clean Segmented Card Aesthetic) */}
        {showInspector && (
          <aside
            style={{ width: 'min('+rightWidth+'px, 36%)' }} data-inspector=""
            className="relative flex shrink-0 flex-col overflow-y-auto border-l border-[var(--line)] bg-[var(--bg-subtle)] p-3 text-[12px]"
          >
            {/* Left-edge Drag-Resize Handle */}
            <div
              onMouseDown={handleStartResizeRight}
              onDoubleClick={() => {
                setRightWidth(296);
                try {
                  window.localStorage.setItem('musedeck:right-sidebar-width', '296');
                } catch {
                  // ignore
                }
              }}
              className={`absolute top-0 -left-[3px] z-30 h-full w-[6px] cursor-col-resize transition-colors ${
                draggingRight ? 'bg-[#0f172a]/20' : 'hover:bg-[#0f172a]/15'
              }`}
              title="左右拖拽调整右侧栏宽度（双击恢复默认）"
            />

            <div className="md-tabs">{(['任务','资源','活动'] as const).map(name=><button key={name} aria-pressed={name===activePanel} onClick={()=>setPanel(name)}>{name}{name==='任务'&&runningCount?' · '+runningCount:''}</button>)}</div>
            <div className="space-y-3">
              {/* Unified Segmented Overview + Background Tasks + Files/Spaces + Task Progress Card */}
              <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-card divide-y divide-[var(--line)]">
                {activePanel==='任务' && <>
                  <div className="md-task-hero">
                    <span>{waiting?'等待你的确认':runningCliIds.length?'正在执行':'任务概览'}</span>
                    <strong>{runningCount}<small> 项进行中</small></strong>
                    <button onClick={onNavigateClis}>{enabledClis.length} 个智能体已启用 <ChevronRight size={14}/></button>
                  </div>
                {/* 2. 后台任务 (CLI Dispatches) */}
                <div className="p-3.5">
                  <button
                    type="button"
                    onClick={() => setShowAllBgTasks((v) => !v)}
                    className="flex w-full items-center justify-between text-left"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-[11.5px] font-medium text-[var(--muted)]">后台任务</span>
                      <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[10.5px] font-medium text-[var(--muted)]">
                        {recentTasks.length}
                      </span>
                    </div>
                    {recentTasks.length > 0 &&
                      (showAllBgTasks ? (
                        <ChevronDown className="h-3.5 w-3.5 text-[var(--muted)]" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--muted)]" />
                      ))}
                  </button>
                  {!recentTasks.length && <p className="py-4 text-xs leading-5 text-[var(--muted)]">暂无任务。发送指令后，可以在这里查看执行进度。</p>}
                  {showAllBgTasks && recentTasks.length > 0 && (
                    <div className="mt-2 space-y-1.5">
                      {recentTasks.map((t) => (
                        <details
                          key={t.id}
                          className="rounded-lg text-[12px]">
                          <summary className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-2 hover:bg-[var(--bg-subtle)]"
                        >
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              t.status === 'running'
                                ? 'animate-pulse bg-amber-500'
                                : t.status === 'error'
                                  ? 'bg-red-500'
                                  : 'bg-emerald-500'
                            }`}
                          />
                          <span className="min-w-0 flex-1 truncate text-[var(--ink)]">{t.title||t.content.slice(0,48)}</span>
                          <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">
                            {t.agentId || 'cli'}
                          </span>
                          </summary><pre className="max-h-52 overflow-auto whitespace-pre-wrap break-words p-2 text-xs">{t.content}</pre>
                        </details>
                      ))}
                    </div>
                  )}
                </div>
                </>}
                {activePanel==='资源' && <>
                {/* 3. 常驻分类档案区：交互空间 / 播客音频 / Markdown 文档 / 云端调研笔记 */}
                {(() => {
                  const pinnedSpaces = scopedSpaces.filter((s) => s.pinnedToSidebar !== false);
                  const pinnedPodcasts = scopedPodcasts.filter((p) => p.pinnedToSidebar !== false);
                  const pinnedMdDocs = scopedMdDocs.filter((d) => d.pinnedToSidebar !== false);
                  const openResearchNote = async (noteId: string) => {
                    const res = await window.fmc.readResearchNote(noteId);
                    if (res.ok && res.note && typeof res.content === 'string') {
                      setReadingMdDoc({
                        doc: {
                          id: `research:${res.note.id}`,
                          title: res.note.title,
                          summary: res.note.summary,
                          excerpt: res.note.summary,
                          mdPath: res.note.savedFilePath || '',
                          source: 'research',
                          createdAt: res.note.createdAt
                        },
                        content: res.content
                      });
                    } else {
                      flashMdTip(res.message || '暂无法读取该调研笔记');
                    }
                  };

                  return (
                    <div className="divide-y divide-[var(--line)]">
                      <div className="flex items-center justify-between gap-2 bg-[var(--bg-subtle)] px-3.5 py-2">
                        <span className="inline-flex min-w-0 items-center gap-1 truncate text-[10.5px] font-medium text-[var(--muted)]">
                          <FolderInput className="h-3 w-3 shrink-0" />
                          {isScopedProject ? `仅看《${scopeGroup?.name}》` : '产物范围'}
                        </span>
                        {!isScopedProject && (
                          <div className="inline-flex shrink-0 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] p-0.5 text-[10px]">
                            <button
                              type="button"
                              onClick={() => setResourceScope('global')}
                              className={`rounded-md px-1.5 py-0.5 font-medium ${
                                resourceScope === 'global'
                                  ? 'bg-[#0f172a] text-white'
                                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
                              }`}
                            >
                              全局/未归类
                            </button>
                            <button
                              type="button"
                              onClick={() => setResourceScope('all')}
                              className={`rounded-md px-1.5 py-0.5 font-medium ${
                                resourceScope === 'all'
                                  ? 'bg-[#0f172a] text-white'
                                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
                              }`}
                            >
                              全部项目
                            </button>
                          </div>
                        )}
                      </div>
                      {(spaceTip || mdTip) && (
                        <div className="px-3.5 pt-2.5">
                          <div className="rounded-lg bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[10.5px] text-[var(--ink)]">
                            {spaceTip || mdTip}
                          </div>
                        </div>
                      )}

                      {/* 3a. 交互空间 */}
                      <div className="p-3.5">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Layers className="h-3.5 w-3.5 text-indigo-600" />
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">交互空间</span>
                            <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[10px] font-medium text-[var(--muted)]">
                              {pinnedSpaces.length}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await window.fmc.importHtmlSpace(scopeProjectId);
                              if (res.message) flashSpaceTip(res.message);
                            }}
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                            title="导入本地 HTML 交互空间"
                          >
                            +HTML
                          </button>
                        </div>
                        {pinnedSpaces.length === 0 ? null : (
                          <div className="space-y-1">
                            {pinnedSpaces.map((sp) => (
                              <div
                                key={sp.id}
                                className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-[var(--bg-subtle)]"
                              >
                                <button
                                  type="button"
                                  onClick={() => setPreviewSpace(sp)}
                                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                  title={sp.title}
                                >
                                  <Layers className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                                  <span className="truncate text-[12px] font-medium text-[var(--ink)]">
                                    {sp.title}
                                  </span>
                                </button>
                                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                  {renderProjectAssignSelect('space', sp.id, sp.projectId)}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openSendArtifactToCli({ kind: 'space', id: sp.id, title: sp.title })
                                    }
                                    className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-[var(--ink)]"
                                    title="传给本地 CLI"
                                  >
                                    <Terminal className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const list = await window.fmc.setSpacePinned(sp.id, false);
                                      setSpaces(list);
                                      flashSpaceTip('已取消常驻（仍可在聊天内直接打开）');
                                    }}
                                    className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-[var(--ink)]"
                                    title="取消常驻（保留聊天缓存）"
                                  >
                                    <PinOff className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    data-tone="danger"
                                    onClick={async () => {
                                      const list = await window.fmc.deleteSpace(sp.id);
                                      setSpaces(list);
                                    }}
                                    className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-red-600"
                                    title="彻底删除"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* 3b. 播客音频 */}
                      <div className="p-3.5">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Headphones className="h-3.5 w-3.5 text-violet-600" />
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">播客音频</span>
                            <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[10px] font-medium text-[var(--muted)]">
                              {pinnedPodcasts.length}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await window.fmc.importAudioPodcast(scopeProjectId);
                              if (res.message) flashSpaceTip(res.message);
                            }}
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                            title="导入本地音频 / 播客文件 (.mp3 / .m4a / .wav)"
                          >
                            +播客
                          </button>
                        </div>
                        {pinnedPodcasts.length === 0 ? null : (
                          <div className="space-y-1">
                            {pinnedPodcasts.map((pod) => (
                              <div
                                key={pod.id}
                                className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-[var(--bg-subtle)]"
                              >
                                <button
                                  type="button"
                                  onClick={() => setPlayingPodcastModal(pod)}
                                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                  title={pod.title}
                                >
                                  <Headphones className="h-3.5 w-3.5 shrink-0 text-violet-600" />
                                  <span className="truncate text-[12px] font-medium text-[var(--ink)]">
                                    {pod.title}
                                  </span>
                                  {pod.durationText && (
                                    <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">
                                      {pod.durationText}
                                    </span>
                                  )}
                                </button>
                                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                  {renderProjectAssignSelect('podcast', pod.id, pod.projectId)}
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const r = await window.fmc.savePodcastToDisk(pod.id);
                                      if (r.message) flashSpaceTip(r.message);
                                    }}
                                    className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-[var(--ink)]"
                                    title="另存播客音频文件"
                                  >
                                    <Download className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const list = await window.fmc.setPodcastPinned(pod.id, false);
                                      setPodcasts(list);
                                      flashSpaceTip('已取消常驻（仍可在聊天内直接播放）');
                                    }}
                                    className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-[var(--ink)]"
                                    title="取消常驻（保留聊天缓存）"
                                  >
                                    <PinOff className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    data-tone="danger"
                                    onClick={async () => {
                                      const list = await window.fmc.deletePodcast(pod.id);
                                      setPodcasts(list);
                                    }}
                                    className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-red-600"
                                    title="彻底删除"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* 3c. Markdown 文档 */}
                      <div className="p-3.5">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <FileText className="h-3.5 w-3.5 text-emerald-600" />
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">Markdown 文档</span>
                            <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[10px] font-medium text-[var(--muted)]">
                              {pinnedMdDocs.length}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await window.fmc.importMdDoc(scopeProjectId);
                              if (res.message) flashMdTip(res.message);
                            }}
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                            title="导入本地 Markdown 文档"
                          >
                            +MD
                          </button>
                        </div>
                        {pinnedMdDocs.length === 0 ? null : (
                          <div className="space-y-1">
                            {pinnedMdDocs.map((doc) => (
                              <div
                                key={doc.id}
                                className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-[var(--bg-subtle)]"
                              >
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const r = await window.fmc.readMdDoc(doc.id);
                                    if (r.ok && r.doc && typeof r.content === 'string') {
                                      setReadingMdDoc({ doc: r.doc, content: r.content });
                                    }
                                  }}
                                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                  title={doc.title}
                                >
                                  <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                                  <span className="truncate text-[12px] font-medium text-[var(--ink)]">
                                    {doc.title}
                                  </span>
                                </button>
                                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                  {renderProjectAssignSelect('md', doc.id, doc.projectId)}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openSendArtifactToCli({ kind: 'md', id: doc.id, title: doc.title })
                                    }
                                    className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-[var(--ink)]"
                                    title="传给本地 CLI"
                                  >
                                    <Terminal className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const list = await window.fmc.setMdDocPinned(doc.id, false);
                                      setMdDocs(list);
                                      flashMdTip('已取消常驻（仍可在聊天内直接打开）');
                                    }}
                                    className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-[var(--ink)]"
                                    title="取消常驻（保留聊天缓存）"
                                  >
                                    <PinOff className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    data-tone="danger"
                                    onClick={async () => {
                                      const list = await window.fmc.deleteMdDoc(doc.id);
                                      setMdDocs(list);
                                    }}
                                    className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-red-600"
                                    title="彻底删除"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* 3d. 云端调研笔记 */}
                      <div className="p-3.5">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <BookMarked className="h-3.5 w-3.5 text-sky-600" />
                            <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">云端调研笔记</span>
                            <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[10px] font-medium text-[var(--muted)]">
                              {researchNotes.length}
                            </span>
                          </div>
                        </div>
                        {researchNotes.length === 0 ? null : (
                          <div className="space-y-1">
                            {researchNotes.map((note) => (
                              <div
                                key={note.id}
                                className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-[var(--bg-subtle)]"
                              >
                                <button
                                  type="button"
                                  onClick={() => void openResearchNote(note.id)}
                                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                  title={note.title}
                                >
                                  <BookMarked className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                                  <span className="truncate text-[12px] font-medium text-[var(--ink)]">
                                    {note.title}
                                  </span>
                                </button>
                                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                  {renderProjectAssignSelect('research', note.id, note.projectId)}
                                  <button
                                    type="button"
                                    data-tone="danger"
                                    onClick={() => void window.fmc.deleteResearchNote(note.id)}
                                    className="rounded p-1 text-[var(--muted)] hover:bg-[var(--bg-floating)] hover:text-red-600"
                                    title="移除笔记"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}
                </>}
                {activePanel==='活动' && <>
                {/* 4. 任务进度 (Exact Reference-Style Green-Dot Timeline Card!) */}
                {(() => {
                  const steps = activity?.steps || [];
                  const isRunning = Boolean(activity?.active || sending);
                  const startMs = activity?.startedAt ? new Date(activity.startedAt).getTime() : activityNow;
                  const endMs = !isRunning && activity?.endedAt ? new Date(activity.endedAt).getTime() : activityNow;
                  const totalSec = activity ? Math.max(0, Math.round((endMs - startMs) / 1000)) : 0;
                  const formatDur = (sec: number) => {
                    if (sec >= 60) {
                      return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
                    }
                    return `${sec}s`;
                  };

                  return (
                    <div className="p-3.5">
                      <div className="flex items-center gap-2">
                        <span className="text-[11.5px] font-medium text-[var(--muted)]">任务进度</span>
                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[10.5px] font-medium text-[var(--muted)]">
                          {steps.length}
                        </span>
                      </div>

                      <div className="mt-3 flex items-center gap-2.5">
                        <div
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-dashed ${
                            isRunning
                              ? 'border-[var(--line)] text-[var(--ink)]'
                              : steps.length > 0
                                ? 'border-[var(--line)] text-[var(--ink)]'
                                : 'border-[var(--line)] text-[var(--muted)]'
                          }`}
                        >
                          {isRunning ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5" />
                          )}
                        </div>
                        <span className="text-[13px] font-medium text-[var(--ink)]">
                          {isRunning ? '进行中' : steps.length > 0 ? '已完成' : '待命'}
                        </span>
                      </div>

                      {steps.length > 0 && (
                        <>
                          <div className="mt-3 ml-[13px] space-y-2 border-l border-[var(--line)] pl-3.5">
                            {steps.slice(-8).map((st) => {
                              const stepSec =
                                st.startedAt && st.endedAt
                                  ? Math.max(
                                      0.1,
                                      Math.round(
                                        (new Date(st.endedAt).getTime() - new Date(st.startedAt).getTime()) / 100
                                      ) / 10
                                    )
                                  : st.status === 'running'
                                    ? Math.max(
                                        0.1,
                                        Math.round((activityNow - new Date(st.startedAt).getTime()) / 100) / 10
                                      )
                                    : 0.1;
                              return (
                                <div
                                  key={st.id}
                                  className="relative flex items-baseline justify-between gap-2 text-[11.5px]"
                                  title={st.detail ? `${st.label}\n${st.detail}` : st.label}
                                >
                                  <span
                                    className={`absolute -left-[18px] top-[5px] h-1.5 w-1.5 rounded-full ${
                                      st.status === 'running'
                                        ? 'animate-pulse bg-[#18181b]'
                                        : st.status === 'warn'
                                          ? 'bg-amber-500'
                                          : 'bg-emerald-500'
                                    }`}
                                  />
                                  <span
                                    className={`min-w-0 flex-1 truncate ${
                                      st.status === 'running' ? 'font-medium text-[var(--ink)]' : 'text-[var(--text-secondary)]'
                                    }`}
                                  >
                                    {st.label}
                                  </span>
                                  <span className="shrink-0 font-mono text-[10.5px] text-[var(--muted)]">
                                    {stepSec.toFixed(1)}s
                                  </span>
                                </div>
                              );
                            })}
                          </div>

                          <div className="mt-3 flex items-center justify-between border-t border-[var(--line)] pt-2 text-[11px] text-[var(--muted)]">
                            <span>调度步骤 {steps.length}</span>
                            <span className="font-mono">用时 {formatDur(totalSec)}</span>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}
                </>}
              </div>

              {/* Separate Clean Card: 未决议题池 (记悬念) */}
              {activePanel==='任务' && <div className="rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-3.5 shadow-card">
                <div className="mb-2 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--muted)]">未决议题池</span>
                    <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[10.5px] font-medium text-[var(--muted)]">
                      {openQuestions.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAddingQuestion((v) => !v)}
                    className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                    title="添加尚未定论的问题，供 Muse 后续主动思考与调研追问"
                  >
                    <Plus className="h-3 w-3" />
                    记悬念
                  </button>
                </div>

                {addingQuestion && (
                  <form onSubmit={(e) => void handleQuickAddQuestion(e)} className="mb-2 space-y-1.5">
                    <input
                      value={newQuestionText}
                      onChange={(e) => setNewQuestionText(e.target.value)}
                      placeholder="输入待定论的技术/产品问题..."
                      autoFocus
                      className="w-full rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[11.5px] text-[var(--ink)] outline-none focus:border-[var(--line)]"
                    />
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => setAddingQuestion(false)}
                        className="rounded-md px-2 py-0.5 text-[10.5px] text-[var(--muted)] hover:bg-[var(--bg-subtle)]"
                      >
                        取消
                      </button>
                      <button
                        type="submit"
                        className="rounded-md bg-[#18181b] px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-[#27272a]"
                      >
                        存入议题池
                      </button>
                    </div>
                  </form>
                )}

                {openQuestions.length === 0 ? (
                  <div className="text-[11px] leading-relaxed text-[var(--muted)]">
                    暂无待定议题。点右上角「记悬念」可留给 Muse 后续自主思考追问。
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {openQuestions.slice(0, 6).map((q) => (
                      <div
                        key={q.id}
                        className="rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] p-2"
                      >
                        <div className="text-[11.5px] font-medium leading-snug text-[var(--ink)]">
                          {q.question}
                        </div>
                        <div className="mt-1.5 flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              void window.fmc.mutateOpenQuestion({ action: 'ask_muse', id: q.id })
                            }
                            className="inline-flex items-center gap-1 rounded bg-[var(--bg-floating)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink)] ring-1 ring-[var(--line)] hover:text-[var(--ink)]"
                          >
                            <Sparkles className="h-2.5 w-2.5 text-amber-600" />
                            让 Muse 深思
                          </button>
                          <div className="flex items-center gap-1">
                            {renderProjectAssignSelect('question', q.id, q.projectId)}
                            <button
                              type="button"
                              onClick={() =>
                                void window.fmc.mutateOpenQuestion({ action: 'resolve', id: q.id })
                              }
                              className="rounded px-1.5 py-0.5 text-[10.5px] text-emerald-700 hover:bg-emerald-50"
                            >
                              结项
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void window.fmc.mutateOpenQuestion({ action: 'delete', id: q.id })
                              }
                              className="rounded p-0.5 text-[var(--muted)] hover:text-red-600"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {resolvedQuestions.length > 0 && (
                  <div className="mt-2 border-t border-[var(--line)] pt-1.5">
                    <button
                      type="button"
                      onClick={() => setShowResolvedQuestions((v) => !v)}
                      className="text-[10.5px] text-[var(--muted)] hover:text-[var(--ink)]"
                    >
                      {showResolvedQuestions
                        ? '收起已结项议题'
                        : `查看已结项 (${resolvedQuestions.length})`}
                    </button>
                    {showResolvedQuestions && (
                      <div className="mt-1 space-y-1">
                        {resolvedQuestions.slice(0, 4).map((rq) => (
                          <div
                            key={rq.id}
                            className="flex items-center justify-between gap-1 rounded bg-[var(--bg-subtle)] px-2 py-1 text-[10.5px] text-[var(--muted)]"
                          >
                            <span className="truncate line-through">{rq.question}</span>
                            <button
                              type="button"
                              onClick={() =>
                                void window.fmc.mutateOpenQuestion({ action: 'reopen', id: rq.id })
                              }
                              className="shrink-0 text-[var(--text-secondary)] hover:underline"
                            >
                              重开
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>}
            </div>
          </aside>
        )}
      </div>
      {/* Podcast Player Modal (from Right Inspector list) */}
      {playingPodcastModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
          onClick={() => setPlayingPodcastModal(null)}
        >
          <div
            className="w-full max-w-[480px] rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Headphones className="h-4 w-4 text-violet-600" />
                <span className="text-[13.5px] font-semibold text-[var(--ink)]">Muse 播客播放器</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={async () => {
                    const nextPin = playingPodcastModal.pinnedToSidebar === false;
                    const list = await window.fmc.setPodcastPinned(playingPodcastModal.id, nextPin);
                    setPodcasts(list);
                    setPlayingPodcastModal({ ...playingPodcastModal, pinnedToSidebar: nextPin });
                    flashSpaceTip(nextPin ? '已加入右侧播客栏常驻' : '已从右侧播客栏移除');
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    playingPodcastModal.pinnedToSidebar !== false
                      ? 'bg-violet-100 text-violet-700 hover:bg-violet-200/70'
                      : 'bg-[#18181b] text-white hover:bg-[#27272a]'
                  }`}
                >
                  {playingPodcastModal.pinnedToSidebar !== false ? (
                    <>
                      <PinOff className="h-3 w-3" />
                      已常驻右侧
                    </>
                  ) : (
                    <>
                      <Pin className="h-3 w-3" />
                      加入右侧常驻
                    </>
                  )}
                </button>
                {playingPodcastModal.publicUrl && (
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(playingPodcastModal.publicUrl);
                      flashSpaceTip('已复制播客公网直链');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  >
                    <Copy className="h-3 w-3" />
                    复制链接
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void window.fmc.openPath(playingPodcastModal.audioPath)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                >
                  <ExternalLink className="h-3 w-3" />
                  本地打开
                </button>
                <button
                  type="button"
                  onClick={() => setPlayingPodcastModal(null)}
                  className="rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <PodcastPlayerCard
              title={playingPodcastModal.title}
              subtitle={playingPodcastModal.subtitle || '播客'}
              durationText={playingPodcastModal.durationText}
              coverUrl={playingPodcastModal.coverUrl}
              audioUrl={playingPodcastModal.localUrl}
              onSaveToDisk={async () => {
                const r = await window.fmc.savePodcastToDisk(playingPodcastModal.id);
                if (r.message) flashSpaceTip(r.message);
              }}
            />
            {playingPodcastModal.summary && (
              <p className="mt-3 rounded-xl bg-[var(--bg-subtle)] px-3 py-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                {playingPodcastModal.summary}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Fullscreen Formatted Markdown Document Reader Modal */}
      {readingMdDoc && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => setReadingMdDoc(null)}
        >
          <div
            className="mx-auto flex h-full w-full max-w-[920px] flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--bg-subtle)] px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <FileText className="h-4 w-4 shrink-0 text-emerald-600" />
                <span className="truncate text-[13px] font-semibold text-[var(--ink)]">
                  {readingMdDoc.doc.title}
                </span>
                <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700">
                  Markdown (.md)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {mdTip && (
                  <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                    {mdTip}
                  </span>
                )}
                {!readingMdDoc.doc.id.startsWith('research:') && (
                  <>
                    <button
                      type="button"
                      onClick={async () => {
                        const nextPin = readingMdDoc.doc.pinnedToSidebar === false;
                        const list = await window.fmc.setMdDocPinned(readingMdDoc.doc.id, nextPin);
                        setMdDocs(list);
                        setReadingMdDoc({
                          ...readingMdDoc,
                          doc: { ...readingMdDoc.doc, pinnedToSidebar: nextPin }
                        });
                        flashMdTip(nextPin ? '已加入右侧文档常驻' : '已取消右侧常驻');
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                        readingMdDoc.doc.pinnedToSidebar !== false
                          ? 'border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                          : 'bg-[#18181b] text-white hover:bg-[#27272a]'
                      }`}
                    >
                      {readingMdDoc.doc.pinnedToSidebar !== false ? (
                        <>
                          <PinOff className="h-3 w-3" />
                          已常驻右侧
                        </>
                      ) : (
                        <>
                          <Pin className="h-3 w-3" />
                          加入右侧常驻
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openSendArtifactToCli({
                          kind: 'md',
                          id: readingMdDoc.doc.id,
                          title: readingMdDoc.doc.title
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                      title="将该 .md 文档同步到项目 .musedeck/context/ 并派给指定 CLI"
                    >
                      <Terminal className="h-3 w-3" />
                      传给 CLI
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(readingMdDoc.content);
                    flashMdTip('已复制 Markdown 原文');
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                >
                  <Copy className="h-3 w-3" />
                  复制全文
                </button>
                {readingMdDoc.doc.mdPath && (
                  <button
                    type="button"
                    onClick={() => void window.fmc.openPath(readingMdDoc.doc.mdPath)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  >
                    <ExternalLink className="h-3 w-3" />
                    本地打开
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setReadingMdDoc(null)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                  title="关闭"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-7 py-6 text-[13.5px] leading-[1.78] text-[var(--ink)]">
              <ChatRichBody text={readingMdDoc.content} />
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Interactive HTML Space Modal */}
      {previewSpace && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => setPreviewSpace(null)}
        >
          <div
            className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--bg-subtle)] px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Layers className="h-4 w-4 shrink-0 text-indigo-600" />
                <span className="truncate text-[13px] font-semibold text-[var(--ink)]">
                  {previewSpace.title}
                </span>
                <span className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-medium text-indigo-700">
                  完整网页交互模式
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {spaceTip && (
                  <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                    {spaceTip}
                  </span>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    const nextPin = previewSpace.pinnedToSidebar === false;
                    const list = await window.fmc.setSpacePinned(previewSpace.id, nextPin);
                    setSpaces(list);
                    setPreviewSpace({ ...previewSpace, pinnedToSidebar: nextPin });
                    flashSpaceTip(nextPin ? '已加入右侧交互空间常驻' : '已取消右侧常驻');
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                    previewSpace.pinnedToSidebar !== false
                      ? 'border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                      : 'bg-[#18181b] text-white hover:bg-[#27272a]'
                  }`}
                >
                  {previewSpace.pinnedToSidebar !== false ? (
                    <>
                      <PinOff className="h-3 w-3" />
                      已常驻右侧
                    </>
                  ) : (
                    <>
                      <Pin className="h-3 w-3" />
                      加入右侧常驻
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    openSendArtifactToCli({
                      kind: 'space',
                      id: previewSpace.id,
                      title: previewSpace.title
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--bg-subtle)]"
                  title="将该交互空间 HTML 同步到项目 .musedeck/context/ 并派给指定 CLI"
                >
                  <Terminal className="h-3 w-3" />
                  传给 CLI
                </button>
                {previewSpace.publicUrl && (
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(previewSpace.publicUrl);
                      flashSpaceTip('已复制公网交互链接');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#18181b] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[#27272a]"
                  >
                    <Copy className="h-3 w-3" />
                    复制公网链接
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void window.fmc.openExternal(previewSpace.publicUrl || previewSpace.localUrl)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                >
                  <ExternalLink className="h-3 w-3" />
                  浏览器打开
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewSpace(null)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                  title="关闭"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <iframe
              src={previewSpace.localUrl}
              title={previewSpace.title}
              sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
              className="h-full w-full flex-1 bg-[var(--bg-floating)]"
            />
          </div>
        </div>
      )}

      {/* Send Space / MD Artifact to Local CLI Modal */}
      {sendToCliTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]"
          onClick={() => setSendToCliTarget(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-[var(--ink)]" />
                <h3 className="text-[14px] font-semibold text-[var(--ink)]">
                  传输给本地 CLI 读取并执行
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSendToCliTarget(null)}
                className="rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] px-3 py-2 text-[12px]">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--ink)]">
                {sendToCliTarget.kind === 'space' ? (
                  <Layers className="h-3.5 w-3.5 text-indigo-600" />
                ) : (
                  <FileText className="h-3.5 w-3.5 text-emerald-600" />
                )}
                <span className="truncate">{sendToCliTarget.title}</span>
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                将自动拷贝到目标项目 <code className="rounded bg-[var(--bg-floating)] px-1">.musedeck/context/</code>，确保所有沙盒 CLI 均可直接无权限报错读取。
              </div>
            </div>

            <div className="mt-3 space-y-3 text-[12px]">
              <div>
                <label className="mb-1 block font-medium text-[var(--ink)]">目标项目</label>
                <select
                  value={sendCliProjectId}
                  onChange={(e) => setSendCliProjectId(e.target.value)}
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[12.5px] text-[var(--ink)] outline-none focus:border-[var(--line)]"
                >
                  {state.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.repoPath})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block font-medium text-[var(--ink)]">接收 CLI</label>
                {enabledClis.length === 0 ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11.5px] text-amber-900">
                    暂无已启用的 CLI，请先前往「应用 / CLI 雷达」启用至少一个 CLI。
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {enabledClis.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setSendCliAgentId(c.id)}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[12px] font-medium transition-colors ${
                          sendCliAgentId === c.id
                            ? 'border-[var(--line)] bg-[#18181b] text-white'
                            : 'border-[var(--line)] bg-[var(--bg-floating)] text-[var(--ink)] hover:bg-[var(--bg-subtle)]'
                        }`}
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: c.badgeColor }}
                        />
                        <span>{c.name}</span>
                        {c.config.defaultModel && (
                          <span className="font-mono text-[10.5px] opacity-75">
                            {c.config.defaultModel}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="mb-1 block font-medium text-[var(--ink)]">给 CLI 的任务指令</label>
                <textarea
                  rows={3}
                  value={sendCliInstruction}
                  onChange={(e) => setSendCliInstruction(e.target.value)}
                  className="w-full resize-none rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--ink)] outline-none focus:border-[var(--line)]"
                />
              </div>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSendToCliTarget(null)}
                className="rounded-xl border border-[var(--line)] px-3.5 py-2 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={sendingToCli || enabledClis.length === 0 || !sendCliAgentId}
                onClick={() => void handleConfirmSendArtifactToCli()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181b] px-4 py-2 text-[12px] font-medium text-white hover:bg-[#27272a] disabled:opacity-40"
              >
                {sendingToCli ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                同步文件并派发给 CLI
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Mobile QR Pairing Modal */}
      {showMobilePairModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[1px]"
          onClick={() => setShowMobilePairModal(false)}
        >
          <div
            className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[var(--line)] bg-[var(--bg-subtle)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-[var(--ink)]" />
                <h3 className="text-[14px] font-semibold text-[var(--ink)]">
                  手机免 VPN 扫码直连（MuseDeck Mobile /m）
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowMobilePairModal(false)}
                className="rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <MobilePairCard state={state} />
          </div>
        </div>
      )}

      {/* Fullscreen Image Lightbox */}
      {lightboxImg && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImg.alt || '图片预览'}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/80 p-6 backdrop-blur-xs"
          onClick={() => setLightboxImg(null)}
        >
          <div
            className="mb-3 flex items-center gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={async () => {
                const res = await window.fmc.saveMediaFile(lightboxImg.src, lightboxImg.alt || 'muse-image');
                setSaveTip(res.message);
                setTimeout(() => setSaveTip(''), 3000);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-floating)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink)] shadow-sm transition-colors hover:bg-[var(--bg-subtle)]"
            >
              <Download className="h-3.5 w-3.5" />
              {saveTip || '保存图片'}
            </button>
            <button
              type="button"
              onClick={() => setLightboxImg(null)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--primary-bg)] text-white transition-colors hover:bg-[var(--primary-hover)]"
              title="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <img
            src={lightboxImg.src}
            alt={lightboxImg.alt || 'Muse preview'}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[82vh] max-w-[88vw] rounded-2xl object-contain shadow-2xl"
          />
        </div>
      )}
    </div>
  );
};

function enabledCliCountLabel(count: number): string {
  return count > 0 ? `${count} 个 CLI 已就绪` : '未启用 CLI';
}
