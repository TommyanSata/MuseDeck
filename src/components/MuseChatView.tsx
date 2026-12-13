import { MuseActions, type ActionHandle } from './MuseActions';
import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  BookMarked,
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
  Layers,
  Lightbulb,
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
  OrgChatGroup,
  PermissionLevel,
  PublishedMdDocItem,
  PublishedPodcastItem,
  PublishedSpaceItem,
  TunnelStatusEvent,
  WorkflowRunState
} from '../types';
import { EmbeddedBrowserSlot } from './EmbeddedBrowserSlot';
import { MobilePairCard } from './MobilePairCard';
import { MusePixelStage } from './MusePixelStage';
import { parseInlineAndMultilineOptions } from './OrgAvatar';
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
  isPopout?: boolean;
}

const QUICK_PROMPTS = [
  '检查本地所有已启用的 CLI 状态与默认模型',
  '发挥你的云端联网与网页操作能力，帮我查最新文档并把核心结论落盘到项目',
  '查看当前未决议题池，结合云端最新实践给我拍板建议'
];

// Keep last rendered messages in memory across tab switches for instant zero-flash return
let cachedPictures:string[]=[];
let cachedNativeMessages: MuseChatMessage[] = [];

function renderInlineRich(text: string): React.ReactNode[] {
  const tokens = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|https?:\/\/[^\s)）》」】]+)/g);
  return tokens.map((tok, idx) => {
    if (!tok) return null;
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-inherit">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code
          key={idx}
          className="rounded-md bg-black/[0.06] px-1.5 py-0.5 font-mono text-[12px] text-[#18181b]"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    if (/^https?:\/\//i.test(tok)) {
      return (
        <button
          key={idx}
          type="button"
          onClick={() => void window.fmc.openExternal(tok)}
          className="inline break-all text-sky-600 underline decoration-sky-300 underline-offset-2 hover:text-sky-700"
        >
          {tok}
        </button>
      );
    }
    return <React.Fragment key={idx}>{tok}</React.Fragment>;
  });
}

const ChatRichBody: React.FC<{
  text: string;
  isUser?: boolean;
  interactiveOptions?: boolean;
  onPickOption?: (letter: string) => void;
}> = ({ text, isUser = false, interactiveOptions = false, onPickOption }) => {
  const [copiedBlock, setCopiedBlock] = useState<number | null>(null);

  if (isUser) {
    return <div className="whitespace-pre-wrap break-words">{text}</div>;
  }

  // Split by fenced code blocks ```lang ... ```
  const segments = text.split(/(```[\s\S]*?```)/g);

  return (
    <div className="space-y-2.5">
      {segments.map((seg, sIdx) => {
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const inner = seg.slice(3, -3);
          const firstNewline = inner.indexOf('\n');
          const lang =
            firstNewline >= 0 && firstNewline < 24
              ? inner.slice(0, firstNewline).trim()
              : '';
          const code = firstNewline >= 0 ? inner.slice(firstNewline + 1) : inner;
          return (
            <div
              key={sIdx}
              className="overflow-hidden rounded-xl border border-[#27272a] bg-[#18181b] text-[#f4f4f5]"
            >
              <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] text-zinc-400">
                <span className="font-mono">{lang || 'code'}</span>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(code.trim());
                    setCopiedBlock(sIdx);
                    setTimeout(() => setCopiedBlock(null), 1600);
                  }}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-zinc-300 hover:bg-white/10 hover:text-white"
                >
                  {copiedBlock === sIdx ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      复制代码
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-zinc-100">
                <code>{code.trim()}</code>
              </pre>
            </div>
          );
        }

        const lines = seg.split('\n');
        const blocks: React.ReactNode[] = [];
        let idx = 0;

        while (idx < lines.length) {
          const rawLine = lines[idx];
          const trimmed = rawLine.trim();

          if (!trimmed) {
            idx++;
            continue;
          }

          // Heading
          const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
          if (hMatch) {
            const level = hMatch[1].length;
            blocks.push(
              <div
                key={`h-${idx}`}
                className={
                  level === 1
                    ? 'pt-1 text-[15px] font-bold text-[#111827]'
                    : level === 2
                      ? 'pt-1 text-[14px] font-semibold text-[#111827]'
                      : 'pt-0.5 text-[13.5px] font-semibold text-[#18181b]'
                }
              >
                {renderInlineRich(hMatch[2])}
              </div>
            );
            idx++;
            continue;
          }

          // Interactive / Highlighted ABCD Option Line (e.g. "A. xxx", "B、xxx", "C：xxx")
          const optMatch = trimmed.match(/^([A-F])[.、：:]\s+(.+)$/);
          if (optMatch) {
            const letter = optMatch[1];
            const content = optMatch[2];
            if (interactiveOptions && onPickOption) {
              blocks.push(
                <button
                  key={`opt-${idx}`}
                  type="button"
                  onClick={() => onPickOption(letter)}
                  className="group/opt flex w-full items-start gap-2.5 rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-2 text-left transition-all hover:border-[#18181b] hover:bg-white"
                  title={`点击直接回复选择 ${letter}`}
                >
                  <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[#18181b] font-mono text-[11px] font-semibold text-white">
                    {letter}
                  </span>
                  <span className="min-w-0 flex-1 text-[13px] leading-relaxed text-[#18181b]">
                    {renderInlineRich(content)}
                  </span>
                  <span className="shrink-0 self-center rounded-md bg-[#f4f4f5] px-1.5 py-0.5 text-[10.5px] font-medium text-[#52525b] opacity-0 transition-opacity group-hover/opt:opacity-100">
                    选 {letter}
                  </span>
                </button>
              );
            } else {
              blocks.push(
                <div
                  key={`opt-${idx}`}
                  className="flex items-start gap-2.5 rounded-xl border border-[#f1f1f3] bg-[#fafafa] px-3 py-2"
                >
                  <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[#e4e4e7] font-mono text-[11px] font-semibold text-[#27272a]">
                    {letter}
                  </span>
                  <span className="min-w-0 flex-1 text-[13px] leading-relaxed text-[#27272a]">
                    {renderInlineRich(content)}
                  </span>
                </div>
              );
            }
            idx++;
            continue;
          }

          // Blockquote
          if (trimmed.startsWith('> ')) {
            blocks.push(
              <blockquote
                key={`q-${idx}`}
                className="border-l-2 border-[#d4d4d8] pl-3 text-[13px] text-[#52525b]"
              >
                {renderInlineRich(trimmed.slice(2))}
              </blockquote>
            );
            idx++;
            continue;
          }

          // Bullet list item
          const ulMatch = trimmed.match(/^[-*•·]\s+(.+)$/);
          if (ulMatch) {
            blocks.push(
              <div key={`ul-${idx}`} className="flex items-start gap-2 pl-1">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#71717a]" />
                <span className="min-w-0 flex-1">{renderInlineRich(ulMatch[1])}</span>
              </div>
            );
            idx++;
            continue;
          }

          // Numbered list item
          const olMatch = trimmed.match(/^(\d+)[.)、]\s+(.+)$/);
          if (olMatch) {
            blocks.push(
              <div key={`ol-${idx}`} className="flex items-start gap-2 pl-0.5">
                <span className="shrink-0 font-mono text-[12px] font-semibold text-[#52525b]">
                  {olMatch[1]}.
                </span>
                <span className="min-w-0 flex-1">{renderInlineRich(olMatch[2])}</span>
              </div>
            );
            idx++;
            continue;
          }

          // Normal paragraph
          blocks.push(
            <p key={`p-${idx}`} className="whitespace-pre-wrap break-words">
              {renderInlineRich(rawLine)}
            </p>
          );
          idx++;
        }

        return blocks.length > 0 ? (
          <div key={sIdx} className="space-y-1.5">
            {blocks}
          </div>
        ) : null;
      })}
    </div>
  );
};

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
  isPopout = false
}) => {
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
  const fileRef=useRef<HTMLInputElement>(null);
  const field=useRef<HTMLTextAreaElement>(null);
  const addFile=async(file:File)=>{
    if(file.type.startsWith('image/')){
      if(!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>8*1024*1024||pictures.length>=4)return alert('最多 4 张 PNG、JPEG 或 WebP，每张不超过 8 MB');
      const reader=new FileReader();
      reader.onload=()=>setPictures(old=>[...old,String(reader.result)].slice(0,4));
      reader.readAsDataURL(file);
    } else {
      if(file.size>64000 || !/\.(md|txt|json|csv|ts|js|py|css|html|log)$/i.test(file.name)) return alert('请选择小于 64 KB 的文本或代码文件');
      const content=await file.text();
      setInput(prev=>prev+'\n【'+file.name+'】\n'+content+'\n');
    }
    field.current?.focus();
  };
  const [viewMode, setViewMode] = useState<'native' | 'web'>('native');
  const [showInspector, setShowInspector] = useState(()=>localStorage.getItem('md-inspector')!=='off' && window.innerWidth>=920);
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
  const [messages, setMessages] = useState<MuseChatMessage[]>(() => cachedNativeMessages);
  const [lightboxImg, setLightboxImg] = useState<{ src: string; alt?: string } | null>(null);
  const [saveTip, setSaveTip] = useState('');
  const [hasPendingPermission, setHasPendingPermission] = useState(false);
  const [input, setInput] = useState(() => {
    try {
      return window.localStorage.getItem('musedeck:muse-chat-draft') || '';
    } catch {
      return '';
    }
  });
  const [sending, setSending] = useState(false);
  const [syncingBrief, setSyncingBrief] = useState(false);
  const [syncTip, setSyncTip] = useState('');
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [replyingTo, setReplyingTo] = useState<{ role: 'user' | 'muse'; snippet: string } | null>(null);
  const [multiOptionPicks, setMultiOptionPicks] = useState<Record<string, string>>({});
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
  const [activity, setActivity] = useState<MuseActivityTrace | null>(null);
  const [activityExpanded, setActivityExpanded] = useState(true);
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
        setActivityExpanded(tr.active);
      }
    }).catch(() => {});
    const offActivity = window.fmc.onEvent('muse:activity', (payload) => {
      const tr = payload as MuseActivityTrace | null;
      if (!tr) return;
      setActivity(tr);
      if (tr.runId !== lastActivityRunRef.current) {
        lastActivityRunRef.current = tr.runId;
        setActivityExpanded(true);
      } else if (!tr.active) {
        setActivityExpanded(false);
        // Immediately pull fresh Muse messages (and once more 1.2s later in case Muse finishes mounting the bubble slightly after spinner stops)
        const pullFresh = () =>
          void window.fmc.readMuseMessages().then((res) => {
            if (res?.messages?.length) {
              cachedNativeMessages = res.messages;
              setMessages(res.messages);
            }
          }).catch(() => {});
        pullFresh();
        window.setTimeout(pullFresh, 1200);
      }
    });
    return () => offActivity();
  }, []);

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
        const res = await window.fmc.startMuseVoice();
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
    try {
      if (input) window.localStorage.setItem('musedeck:muse-chat-draft', input);
      else window.localStorage.removeItem('musedeck:muse-chat-draft');
    } catch {
      // ignore storage quota errors
    }
  }, [input]);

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
    const poll = async () => {
      const res = await window.fmc.readMuseMessages();
      if (res.messages.length > 0) {
        cachedNativeMessages = res.messages;
        setMessages(res.messages);
      }
      setHasPendingPermission(res.hasPendingPermission);
    };
    void poll();
    const timer = setInterval(() => void poll(), 2200);
    return () => clearInterval(timer);
  }, [viewMode]);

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

  const sendText = async (raw: string, clearComposer = false) => {
    const clean = raw.trim() || (clearComposer && pictures.length ? '请查看这张图片。' : '');
    if (!clean || sending) return;
    const quotePrefix =
      clearComposer && replyingTo
        ? `【回复 ${replyingTo.role === 'muse' ? 'Muse' : '我'}：「${replyingTo.snippet}」】\n`
        : '';
    const text = `${quotePrefix}${clean}`;
    if ((state.muse.unreadProactiveCount || 0) > 0) {
      void window.fmc.clearProactiveUnread();
    }
    setPicker(null);
    setMultiOptionPicks({});
    setSending(true);
    setMessages((prev) => [...prev, { role: 'user', text }]);
    try {
      const res = await window.fmc.sendMuseChat(text, clearComposer ? pictures : undefined).catch(()=>({ok:false,message:'连接中断，请核对后重试'}));
      if(res.ok && clearComposer) {
        setInput(prev=>prev===raw?'':prev);setReplyingTo(null);setPictures([]);
      }
      if (!res.ok) {
        setMessages((prev) => [
          ...prev,
          { role: 'muse', text: `⚠️ ${res.message}（可点右上角切换至「网页视图」检查登录态）` }
        ]);
      }
    } finally {
      setSending(false);
    }
  };

  const handleLaunchGroupProposal = async (taskText: string) => {
    const clean = taskText.trim();
    if (!clean || proposingGroup) return;
    setProposingGroup(true);
    try {
      const res = await window.fmc.orgProposeTeam({ taskPrompt: clean });
      onStateChange?.(res.state);
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 80);
    } finally {
      setProposingGroup(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const route = !pictures.length && !replyingTo && actionsRef.current?.route(input);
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
  const runningCliIds = Array.from(
    new Set(
      state.messages
        .filter((m) => m.source === 'cli' && m.status === 'running' && m.agentId)
        .map((m) => m.agentId as string)
    )
  );
  const recentTasks = state.messages
    .filter((m) => m.source === 'cli')
    .reverse().sort((a,b)=>Number(b.status==='running')-Number(a.status==='running')).slice(0,30);
  const runningCount=state.messages.filter(m=>m.source==='cli'&&m.status==='running').length;

  const allQuestions = state.openQuestions || [];
  const openQuestions = allQuestions.filter((q) => q.status === 'open');
  const resolvedQuestions = allQuestions.filter((q) => q.status === 'resolved');
  const researchNotes = (state.researchNotes || []).slice(0, 6);
  const unreadProactive = state.muse.unreadProactiveCount || 0;
  const waiting=hasPendingPermission||workflowStatus?.phase?.startsWith('awaiting');
  const hasResources=[...spaces,...mdDocs,...podcasts].some(r=>r.pinnedToSidebar!==false)||researchNotes.length>0;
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
      projectId: state.projects[0]?.id,
      projectName: state.projects[0]?.name
    });
  };

  const activeTunnelUrl = tunnelStatus.url || state.controlApi.tunnelUrl;

  if (viewMode === 'web') {
    return (
      <EmbeddedBrowserSlot
        target="muse"
        initialUrl={state.muse.webUrl || 'https://muse.ai'}
        visible={true}
        presets={[
          { label: 'Meta Muse', url: state.muse.webUrl || 'https://muse.ai' }
        ]}
        headerRight={
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              disabled={capturingSpace}
              onClick={async () => {
                if (capturingSpace) return;
                setCapturingSpace(true);
                try {
                  const res = await window.fmc.captureMuseSpace();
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
                  const res = await window.fmc.captureMusePodcast();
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
                const res = await window.fmc.syncTunnelToMuse();
                setSyncTip(res.ok ? '已同步' : res.message);
                setTimeout(() => setSyncTip(''), 3000);
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#eaecef] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#3f3f46] transition-colors hover:bg-[#f4f4f5]"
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
    <div className="md-desk flex h-full flex-col overflow-hidden bg-[#f8f9fb]" onClick={()=>setPicker(null)}>
      {/* Slim Unified Top Header */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-[#e5e7ee] bg-white/95 px-5 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 className="truncate text-[14px] font-bold tracking-tight text-[#0f172a]">Muse 总管</h2>
          <span className="md-presence">{waiting?'等待确认':activity?.active||sending?'工作中':'对话'}</span>
        </div>

        <div className="flex items-center gap-1">
          <details className="md-connect relative" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))e.currentTarget.open=false}}>
            <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-xs">
              <span className={'h-2 w-2 rounded-full '+(tunnelStatus.state==='running'?'bg-emerald-500':'bg-slate-400')}/>
              {tunnelStatus.state==='running'?'远程已连接':'本地模式'} <ChevronDown size={13}/>
            </summary>
            <div className="md-popup absolute right-0 top-full z-50 flex w-56 flex-col bg-white">
              <button onClick={onNavigateBridge}><Radio size={15}/>{tunnelStatus.mode || '连接设置'} · 远程连接</button>
          <button
            onClick={async () => {
              if (syncingBrief) return;
              setSyncingBrief(true);
              setSyncTip('同步中...');
              try {
                const res = await window.fmc.syncTunnelToMuse();
                setSyncTip(res.message);
                setTimeout(() => setSyncTip(''), 3500);
              } finally {
                setSyncingBrief(false);
              }
            }}
            disabled={syncingBrief}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium text-[#475569] transition-colors hover:bg-[#f1f5f9] hover:text-[#0f172a] disabled:opacity-60"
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
            className="inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium text-[#475569] transition-colors hover:bg-[#f1f5f9] hover:text-[#0f172a]"
          >
            {copiedBrief ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedBrief ? '已复制协议' : '复制协议'}
          </button>

          <button
            onClick={() => setShowMobilePairModal(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium text-[#475569] transition-colors hover:bg-[#f1f5f9] hover:text-[#0f172a]"
            title="手机免 VPN 扫码直连 MuseDeck (/m 随身工作台)"
          >
            <Smartphone className="h-3.5 w-3.5" />
            手机扫码
          </button>
            </div></details>

          {!isPopout && (
            <>
              <button
                onClick={() => setViewMode('web')}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-[12px] font-medium text-[#475569] transition-colors hover:bg-[#f1f5f9] hover:text-[#0f172a]"
              >
                <Globe className="h-3.5 w-3.5" />
                网页视图
              </button>

              <button
                onClick={() =>
                  void window.fmc.openPopoutWindow({
                    kind: 'muse',
                    title: 'Muse 总管 — MuseDeck'
                  })
                }
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#e2e5ec] bg-white px-2.5 text-[12px] font-medium text-[#475569] shadow-2xs transition-colors hover:border-[#cbd5e1] hover:bg-[#f8fafc] hover:text-[#0f172a]"
                title="在独立窗口打开 Muse 总管（可与多个群聊并排联动）"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                独立窗口
              </button>
            </>
          )}

          <div className="mx-1 h-4 w-[1px] bg-[#e5e7ee]" />

          <button
            onClick={toggleInspector}
            className={`flex h-8 w-8 items-center justify-center rounded-xl border transition-colors ${
              showInspector
                ? 'border-[#e2e5ec] bg-[#f4f5f7] text-[#0f172a]'
                : 'border-transparent text-[#64748b] hover:bg-[#f1f5f9] hover:text-[#0f172a]'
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
        <div className="flex min-w-0 flex-1 flex-col bg-[#f8f9fb]">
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
                  className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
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
                className="shrink-0 rounded-lg border border-amber-300 bg-white px-2.5 py-0.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
              >
                知道了
              </button>
            </div>
          )}

          {/* Live Multi-Agent Workflow Progress & HITL Bar */}
          {workflowStatus && workflowStatus.phase !== 'idle' && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#eaecef] bg-[#fafafa] px-5 py-2 text-[12px]">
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
                              ? 'bg-[#ececef] text-[#52525b]'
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
                  <span className="truncate rounded-md bg-[#f4f4f5] px-2 py-0.5 text-[11px] font-medium text-[#3f3f46]">
                    {workflowStatus.phase === 'awaiting_project_approval' && workflowStatus.pendingProjectProposal
                      ? `${workflowStatus.pendingProjectProposal.action === 'create_new' ? '拟新建' : '拟归入'}《${workflowStatus.pendingProjectProposal.projectName}》`
                      : `项目：《${workflowStatus.approvedProjectName || workflowStatus.pendingProjectProposal?.projectName}》`}
                  </span>
                )}

                <span className="font-mono text-[11.5px] text-[#52525b]">
                  第 {workflowStatus.round}/{workflowStatus.maxRounds} 轮
                </span>

                <span className="font-mono text-[11.5px] text-[#71717a]">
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
                      className="inline-flex items-center gap-1 rounded-lg border border-[#d4d4d8] bg-white px-2.5 py-1 text-[11px] font-medium text-[#27272a] hover:bg-[#f4f4f5]"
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
                      className="inline-flex items-center gap-1 rounded-lg border border-[#d4d4d8] bg-white px-2.5 py-1 text-[11px] font-medium text-[#27272a] hover:bg-[#f4f4f5]"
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
                  className="rounded-lg border border-[#e4e4e7] bg-white px-2 py-1 text-[11px] font-medium text-[#52525b] hover:bg-[#f4f4f5] hover:text-[#111827]"
                >
                  重置
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto">
            <div className="mx-auto flex min-h-full max-w-[760px] flex-col px-6 py-6">
              {messages.length === 0 ? (
                <div className="md-welcome my-auto flex flex-col items-center justify-center text-center">
                  <div className="md-orbit"><Sparkles size={29}/></div>
                  <h3>今天想完成什么？</h3>
                  <p>交给 Muse，或输入 @ 指定智能体和项目</p>
                  <div className="md-prompts">
                    {QUICK_PROMPTS.map((q,i)=>(
                      <button key={q} title={q} onClick={()=>{setInput(q);field.current?.focus()}}>
                        {i===0?<Terminal size={17}/>:i===1?<Globe size={17}/>:<Lightbulb size={17}/>}
                        <span>{['检查环境','调研资料','梳理议题'][i]}</span>
                        <small>{['查看可用智能体','查找最新文档','整理待定事项'][i]}</small>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-5">
                  {messages.map((m, i) => {
                    const renderRichMedia = () => (
                      <>
                        {m.images && m.images.length > 0 && (
                          <div
                            className={`mt-2 grid gap-2 ${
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
                                className="group/img relative overflow-hidden rounded-xl border border-[#eaecef] bg-[#fafafa] text-left transition-all hover:border-[#d4d4d8]"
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
                                className="max-h-[320px] w-full rounded-xl border border-[#eaecef] bg-black"
                              />
                            ))}
                          </div>
                        )}

                        {m.podcastCard && (() => {
                          const pc = m.podcastCard!;
                          const matchedPod =
                            (pc.podcastId ? podcasts.find((p) => p.id === pc.podcastId) : undefined) ||
                            podcasts.find(
                              (p) =>
                                p.title === pc.title ||
                                (pc.title.length >= 6 &&
                                  (p.title.includes(pc.title.slice(0, 10)) ||
                                    pc.title.includes(p.title.slice(0, 10))))
                            ) ||
                            null;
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
                                    pinToSidebar: false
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
                                className="inline-flex max-w-full items-center gap-1 rounded-lg border border-[#eaecef] bg-[#fafafa] px-2 py-1 text-[11.5px] text-[#3f3f46] transition-colors hover:border-[#d4d4d8] hover:bg-[#f4f4f5] hover:text-[#111827]"
                                title={lk.href}
                              >
                                <ExternalLink className="h-3 w-3 shrink-0 text-[#71717a]" />
                                <span className="truncate">{lk.label}</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {m.actions && m.actions.length > 0 && (
                          <div className="mt-2.5 border-t border-[#f1f1f3] pt-2.5">
                            {m.actions.some((a) => a.thumb) ? (
                              <div className="grid grid-cols-2 gap-2">
                                {m.actions.map((act) => (
                                  <button
                                    key={act.id}
                                    type="button"
                                    data-tone={act.kind === 'approve' ? 'primary' : act.kind === 'danger' ? 'danger' : undefined}
                                    onClick={() => void window.fmc.clickMuseAction(act.id)}
                                    className="group/act flex flex-col overflow-hidden rounded-xl border border-[#e4e4e7] bg-[#fafafa] text-left transition-all hover:border-[#18181b] hover:bg-white"
                                  >
                                    {act.thumb && (
                                      <img
                                        src={act.thumb}
                                        alt={act.label}
                                        className="h-28 w-full object-cover"
                                      />
                                    )}
                                    <div className="px-2.5 py-1.5 text-[11.5px] font-medium text-[#111827] group-hover/act:text-[#18181b]">
                                      {act.label}
                                    </div>
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <div className="flex flex-wrap gap-1.5">
                                {m.actions.map((act) => (
                                  <button
                                    key={act.id}
                                    type="button"
                                    data-tone={act.kind === 'approve' ? 'primary' : act.kind === 'danger' ? 'danger' : undefined}
                                    onClick={() => void window.fmc.clickMuseAction(act.id)}
                                    className={`rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                                      act.kind === 'approve'
                                        ? 'bg-[#18181b] text-white hover:bg-[#27272a]'
                                        : act.kind === 'danger'
                                          ? 'border border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                                          : 'border border-[#e4e4e7] bg-[#fafafa] text-[#3f3f46] hover:border-[#18181b] hover:bg-white hover:text-[#111827]'
                                    }`}
                                  >
                                    {act.label}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {m.spaceCard ? (() => {
                          const matchedSp =
                            spaces.find((s) => {
                              const a = (s.title || '').trim().toLowerCase();
                              const b = (m.spaceCard!.title || '').trim().toLowerCase();
                              return (
                                a === b ||
                                (b.length >= 6 &&
                                  (a.includes(b.slice(0, 10)) || b.includes(a.slice(0, 10))))
                              );
                            }) || null;
                          const isBusySpace = capturingSpaceId === m.spaceCard!.id;
                          return (
                            <div className="mt-2.5 overflow-hidden rounded-xl border border-indigo-200/80 bg-indigo-50/35">
                              {matchedSp?.previewUrl && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewSpace(matchedSp)}
                                  className="block w-full overflow-hidden border-b border-indigo-100 bg-white"
                                  title="点击直接在聊天窗口全屏交互浏览"
                                >
                                  <img
                                    src={matchedSp.previewUrl}
                                    alt={matchedSp.title}
                                    className="max-h-44 w-full object-cover object-top transition-transform hover:scale-[1.01]"
                                  />
                                </button>
                              )}
                              <div className="p-3">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-indigo-950">
                                    <Layers className="h-3.5 w-3.5 text-indigo-600" />
                                    {matchedSp?.title || m.spaceCard.title}
                                  </span>
                                  <span className="rounded-md bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium text-indigo-800">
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
                                        直接打开交互预览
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
                                            : 'border-indigo-200 bg-white text-indigo-800 hover:bg-indigo-50'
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
                                        className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-indigo-800 hover:bg-indigo-50"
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
                                            pinToSidebar: false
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
                                      {isBusySpace ? '正在后台加载交互空间...' : '直接打开交互预览'}
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })() : m.mdCard ? (() => {
                          const matchedMd =
                            mdDocs.find((d) => {
                              const a = (d.title || '').trim().toLowerCase();
                              const b = (m.mdCard!.title || '').trim().toLowerCase();
                              return (
                                a === b ||
                                (b.length >= 6 &&
                                  (a.includes(b.slice(0, 10)) || b.includes(a.slice(0, 10))))
                              );
                            }) || null;
                          const isBusyMd = capturingMdId === m.mdCard!.id;
                          return (
                            <div className="mt-2.5 rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-3">
                              <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-emerald-950">
                                  <FileText className="h-3.5 w-3.5 text-emerald-600" />
                                  {matchedMd?.title || m.mdCard.title}
                                </span>
                                <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">
                                  {matchedMd
                                    ? matchedMd.pinnedToSidebar !== false
                                      ? '已常驻右侧'
                                      : '可直接阅读'
                                    : 'Markdown 文档'}
                                </span>
                              </div>
                              {matchedMd?.excerpt && (
                                <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[#52525b]">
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
                                          : 'border-emerald-200 bg-white text-emerald-800 hover:bg-emerald-50'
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
                                          pinToSidebar: false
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
                                    {isBusyMd ? '正在后台静默读取...' : '直接打开阅读 MD'}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })() : (
                          m.hasInteractiveCard && (
                            <div className="mt-2.5 border-t border-[#f1f1f3] pt-2">
                              <button
                                type="button"
                                disabled={capturingSpaceId === `generic-${i}`}
                                onClick={async () => {
                                  setCapturingSpaceId(`generic-${i}`);
                                  try {
                                    const spRes = await window.fmc.captureMuseSpace({ pinToSidebar: false });
                                    if (spRes.ok && spRes.space) {
                                      const fresh = await window.fmc.listSpaces();
                                      setSpaces(fresh);
                                      setPreviewSpace(spRes.space);
                                      return;
                                    }
                                    const mdRes = await window.fmc.captureMuseMd({ pinToSidebar: false });
                                    if (mdRes.ok && mdRes.doc && typeof mdRes.content === 'string') {
                                      const fresh = await window.fmc.listMdDocs();
                                      setMdDocs(fresh);
                                      setReadingMdDoc({ doc: mdRes.doc, content: mdRes.content });
                                      return;
                                    }
                                    flashSpaceTip('暂未在后台识别到可展开的卡片内容，可稍后重试');
                                  } finally {
                                    setCapturingSpaceId(null);
                                  }
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-[#e4e4e7] bg-[#fafafa] px-2.5 py-1 text-[11.5px] font-medium text-[#3f3f46] transition-colors hover:bg-[#f4f4f5] hover:text-[#111827] disabled:opacity-60"
                              >
                                {capturingSpaceId === `generic-${i}` ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#52525b]" />
                                ) : (
                                  <Sparkles className="h-3.5 w-3.5 text-[#52525b]" />
                                )}
                                {capturingSpaceId === `generic-${i}`
                                  ? '正在后台解析卡片...'
                                  : '直接打开互动卡片'}
                              </button>
                            </div>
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
                        m.podcastCard ||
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

                    // Detect automated system envelopes so they fold into a clean 1-line capsule
                    let systemCapsuleLabel = '';
                    if (m.role === 'user') {
                      if (
                        /^【(?:MuseDeck|FMC)\s*(?:调度协议|初始站点权限|连通性|自动同步)/i.test(rawMsgText) ||
                        rawMsgText.includes('# MuseDeck 本地多智能体调度协议') ||
                        rawMsgText.includes('# FMC 本地多智能体调度协议') ||
                        rawMsgText.startsWith('【首次连通与站点访问权限预检】')
                      ) {
                        const revM = rawMsgText.match(/Rev\s*#(\d+)/i);
                        systemCapsuleLabel = rawMsgText.includes('权限') || rawMsgText.includes('预检')
                          ? '🔗 已静默完成站点权限与连通性预检'
                          : `⚡ 已静默同步调度协议与接口凭证${revM ? ` (Rev #${revM[1]})` : ''}`;
                      } else if (/^【(?:FMC\s*)?工作流自动回执/.test(rawMsgText)) {
                        const roundM = rawMsgText.match(/第\s*\d+\/\d+\s*轮完成/);
                        systemCapsuleLabel = `📦 已向 Muse 静默回传本地 CLI 执行结果与 Diff${roundM ? ` · ${roundM[0]}` : ''}`;
                      } else if (rawMsgText.startsWith('【用户已批准项目归属】') || rawMsgText.startsWith('【用户已确认项目归属】')) {
                        systemCapsuleLabel = '✅ 已向 Muse 同步确认项目归属';
                      } else if (rawMsgText.startsWith('【用户已批准执行方案】') || rawMsgText.startsWith('【用户已选择 ')) {
                        systemCapsuleLabel = '✅ 已向 Muse 同步批准执行方案';
                      } else if (rawMsgText.startsWith('【用户对项目归属提出修改】')) {
                        systemCapsuleLabel = '✏️ 已向 Muse 同步项目归属修改要求';
                      } else if (rawMsgText.startsWith('【用户对执行方案提出修改意见】')) {
                        systemCapsuleLabel = '✏️ 已向 Muse 同步执行方案修改意见';
                      } else if (rawMsgText.startsWith('【用户验收反馈】') || rawMsgText.startsWith('【用户验收修改意见')) {
                        systemCapsuleLabel = '📝 已向 Muse 同步验收修改反馈';
                      } else if (rawMsgText.startsWith('【MuseDeck 通知】')) {
                        systemCapsuleLabel = '🔋 已向 Muse 同步工作流预算与状态更新';
                      } else if (rawMsgText.includes('/api/v1/clis/apply-recommendations')) {
                        systemCapsuleLabel = '✨ 已向 Muse 请求定制专属 CLI 职能智能推荐';
                      } else if (
                        rawMsgText.startsWith('【MuseDeck 云端权威榜单刷新任务】') ||
                        rawMsgText.includes('/api/v1/benchmarks/update')
                      ) {
                        systemCapsuleLabel = '📊 已向 Muse 请求云端刷新权威评测榜单';
                      } else if (
                        rawMsgText.startsWith('【⚡ CLI 额度触顶') ||
                        rawMsgText.startsWith('【额度恢复自动续跑】') ||
                        rawMsgText.startsWith('【额度冷却结束')
                      ) {
                        systemCapsuleLabel = '⚡ 检测到 CLI 限额，已自动触发跨工具无缝接力 / 续跑';
                      }
                    } else if (
                      m.role === 'muse' &&
                      !hasMediaOrActions &&
                      /^Rev\s*#\d+\s*(?:已覆盖|已更新|记下了)/i.test(rawMsgText) &&
                      rawMsgText.length < 360
                    ) {
                      const revM = rawMsgText.match(/Rev\s*#(\d+)/i);
                      systemCapsuleLabel = `✓ Muse 已静默更新协议记忆${revM ? ` (Rev #${revM[1]})` : ''}`;
                    }

                    if (systemCapsuleLabel) {
                      const isExpanded = Boolean(expandedCapsules[i]);
                      return (
                        <div key={i} className="my-1 flex flex-col items-center">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedCapsules((prev) => ({ ...prev, [i]: !prev[i] }))
                            }
                            className="inline-flex items-center gap-1.5 rounded-full border border-[#eaecef] bg-[#fafafa] px-3 py-1 text-[11px] font-medium text-[#71717a] transition-colors hover:border-[#d4d4d8] hover:text-[#111827]"
                          >
                            <span>{systemCapsuleLabel}</span>
                            {m.time && <span className="font-mono text-[10px] text-[#a1a1aa]">· {m.time}</span>}
                            {isExpanded ? (
                              <ChevronDown className="h-3 w-3 text-[#a1a1aa]" />
                            ) : (
                              <ChevronRight className="h-3 w-3 text-[#a1a1aa]" />
                            )}
                          </button>
                          {isExpanded && (
                            <div className="mt-2 max-h-64 w-full max-w-[88%] overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-[#eaecef] bg-[#fafafa] px-3.5 py-2.5 font-mono text-[11px] leading-relaxed text-[#52525b]">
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

                    // Enable clickable A/B/C/D options across ALL consecutive bubbles in the latest Muse turn!
                    const isLatestMuseBubble =
                      m.role === 'muse' &&
                      !messages.slice(i + 1).some((later) => later.role === 'user');
                    const parsedBubbleQuestions =
                      isLatestMuseBubble && m.text ? parseInlineAndMultilineOptions(m.text) : [];
                    const totalTurnQuestions = isLatestMuseBubble
                      ? messages
                          .slice(
                            Math.max(
                              0,
                              messages.reduce((lastU, cur, idx2) => (cur.role === 'user' ? idx2 + 1 : lastU), 0)
                            )
                          )
                          .filter((x) => x.role === 'muse' && x.text)
                          .reduce((acc, x) => acc + parseInlineAndMultilineOptions(x.text).length, 0)
                      : 0;

                    return m.role === 'user' ? (
                      <div key={i} className="group flex items-start justify-end gap-2.5">
                        <div className="flex max-w-[78%] flex-col items-end gap-1">
                          <div className="flex items-center gap-1.5 px-1 text-[11px] text-[#8a8f98]">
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
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReplyingTo({
                                      role: 'user',
                                      snippet: displayUserText.replace(/\s+/g, ' ').slice(0, 80)
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-[#8a8f98] opacity-0 transition-all group-hover:opacity-100 hover:bg-[#f4f4f5] hover:text-[#111827]"
                                  title="单独引用回复此条消息"
                                >
                                  <Reply className="h-3 w-3" />
                                  回复
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyMessage(i, displayUserText)}
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] text-[#8a8f98] opacity-0 transition-all group-hover:opacity-100 hover:bg-[#f4f4f5] hover:text-[#111827]"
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
                            <span className="font-medium text-[#71717a]">你</span>
                            {m.time && (
                              <>
                                <span>·</span>
                                <span className="font-mono text-[10.5px]">{m.time}</span>
                              </>
                            )}
                          </div>
                          <div className="rounded-2xl rounded-tr-sm bg-gradient-to-br from-[#0f172a] to-[#1e293b] px-4 py-2.5 text-[13.5px] leading-[1.68] text-white shadow-bubble">
                            {displayUserText && <ChatRichBody text={displayUserText} isUser={true} />}
                            {renderRichMedia()}
                          </div>
                        </div>
                        <div className="mt-5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#0f172a] to-[#334155] text-[11px] font-semibold text-white ring-2 ring-white shadow-2xs">
                          你
                        </div>
                      </div>
                    ) : (
                      <div key={i} className="group flex items-start gap-2.5">
                        <div className="mt-5 flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[#eaecef] bg-white shadow-2xs">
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
                            <Sparkles className="h-4 w-4 text-[#52525b]" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between px-0.5">
                            <div className="flex items-center gap-1.5 text-[11px] text-[#8a8f98]">
                              <span className="font-semibold text-[#3f3f46]">Muse</span>
                              {m.time && (
                                <>
                                  <span>·</span>
                                  <span className="font-mono text-[10.5px]">{m.time}</span>
                                </>
                              )}
                            </div>
                            {m.text && (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReplyingTo({
                                      role: 'muse',
                                      snippet: m.text.replace(/\s+/g, ' ').slice(0, 80)
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[#8a8f98] opacity-0 transition-all group-hover:opacity-100 hover:bg-[#f4f4f5] hover:text-[#111827]"
                                  title="单独引用回复此条消息"
                                >
                                  <Reply className="h-3 w-3" />
                                  回复
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyMessage(i, m.text)}
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[#8a8f98] opacity-0 transition-all group-hover:opacity-100 hover:bg-[#f4f4f5] hover:text-[#111827]"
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
                          </div>
                          {m.podcastCard && !m.text ? (
                            <div className="max-w-[90%]">{renderRichMedia()}</div>
                          ) : (
                            <div className="max-w-[90%] rounded-2xl rounded-tl-sm border border-[#e5e7ee] bg-white px-4 py-3 text-[15px] leading-[1.75] text-[#0f172a] shadow-bubble transition-shadow hover:shadow-card">
                              {m.text && (
                                <ChatRichBody
                                  text={m.text}
                                  interactiveOptions={isLatestMuseBubble}
                                  onPickOption={(letter) => void sendText(letter)}
                                />
                              )}
                              {renderRichMedia()}
                            </div>
                          )}

                          {/* Inline & Multi-Bubble Interactive A/B/C/D Option Buttons */}
                          {parsedBubbleQuestions.length > 0 && (
                            <div className="mt-1.5 max-w-[90%] space-y-1.5">
                              {parsedBubbleQuestions.map((q) => {
                                const qKey = `${i}:${q.id}`;
                                return (
                                  <div
                                    key={q.id}
                                    className="rounded-xl border border-[#e4e4e7] bg-[#fafafa] p-2.5 space-y-1.5"
                                  >
                                    {q.prompt && (
                                      <div className="text-[11px] font-medium text-[#52525b]">{q.prompt}</div>
                                    )}
                                    <div className="flex flex-wrap gap-1.5">
                                      {q.options.map((opt) => {
                                        const isPicked = multiOptionPicks[qKey]?.includes(`选 ${opt.key}（`);
                                        return (
                                          <button
                                            key={opt.key}
                                            type="button"
                                            onClick={() => {
                                              if (totalTurnQuestions <= 1) {
                                                void sendText(`${opt.key}. ${opt.label}`);
                                              } else {
                                                setMultiOptionPicks((prev) => ({
                                                  ...prev,
                                                  [qKey]: `${q.prompt ? `${q.prompt} → ` : ''}选 ${opt.key}（${opt.label}）`
                                                }));
                                              }
                                            }}
                                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-[12px] transition-all ${
                                              isPicked
                                                ? 'border-[#18181b] bg-[#18181b] text-white'
                                                : 'border-[#e4e4e7] bg-white text-[#18181b] hover:border-[#18181b]'
                                            }`}
                                          >
                                            <span
                                              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded font-mono text-[10.5px] font-bold ${
                                                isPicked ? 'bg-white/20 text-white' : 'bg-[#18181b] text-white'
                                              }`}
                                            >
                                              {opt.key}
                                            </span>
                                            <span className="leading-snug">{opt.label}</span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {Object.keys(multiOptionPicks).length > 0 && (
                    <div className="flex justify-center pt-1">
                      <button
                        type="button"
                        onClick={() => void sendText(Object.values(multiOptionPicks).join('\n'))}
                        className="inline-flex items-center gap-1.5 rounded-full bg-[#18181b] px-4 py-1.5 text-[12px] font-semibold text-white shadow-md hover:bg-[#27272a]"
                      >
                        <Check className="h-3.5 w-3.5" />
                        一键提交已选的 {Object.keys(multiOptionPicks).length} 项决策
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Step 1 & 2 Project Group Roster Confirmation Card (triggered from Muse DM) */}
              {state.pendingMuseProposal && (
                <div className="mt-4">
                  <RosterConfirmCard
                    state={state}
                    clis={clis}
                    proposal={state.pendingMuseProposal}
                    onConfirmed={(grp, nextState) => {
                      onStateChange?.(nextState);
                      onOpenOrgGroup?.(grp);
                    }}
                    onCancelled={(nextState) => onStateChange?.(nextState)}
                  />
                </div>
              )}

              {/* Live Thinking Timeline inside Chat Stream ONLY while active (completed progress stays cleanly in Right Panel!) */}
              {(activity?.active ||
                sending ||
                (workflowStatus?.phase === 'awaiting_project_approval' &&
                  !workflowStatus.pendingProjectProposal) ||
                (workflowStatus?.phase === 'awaiting_plan_approval' &&
                  !workflowStatus.pendingPlan &&
                  !workflowStatus.pendingPlanOptions)) && (() => {
                const isLive = true;
                const startMs = activity?.startedAt ? new Date(activity.startedAt).getTime() : activityNow;
                const elapsedSec = Math.max(0, Math.round((activityNow - startMs) / 1000));
                const steps = activity?.steps || [
                  {
                    id: 'pending-init',
                    kind: 'receive' as const,
                    label:
                      workflowStatus?.phase === 'awaiting_plan_approval'
                        ? 'Muse 正在结合模型池与预设匹配执行方案...'
                        : 'Muse 正在接收并思考你的任务...',
                    status: 'running' as const,
                    startedAt: new Date().toISOString()
                  }
                ];
                const headline =
                  activity?.headline ||
                  (workflowStatus?.phase === 'awaiting_plan_approval'
                    ? 'Muse 正在结合模型池与预设匹配执行方案...'
                    : 'Muse 正在思考与处理你的消息...');

                return (
                  <div className="mt-4 flex items-start gap-2.5">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[#eaecef] bg-white shadow-2xs">
                      {state.muse.avatarUrl && state.muse.avatarKind !== 'video' ? (
                        <img src={state.muse.avatarUrl} alt="Muse" className="h-full w-full object-cover" />
                      ) : (
                        <Sparkles className="h-4 w-4 text-[#52525b]" />
                      )}
                    </div>
                    <div className="min-w-0 max-w-[88%] flex-1 overflow-hidden rounded-2xl rounded-tl-sm border border-[#e5e7eb] bg-[#fafafa]/95 shadow-2xs">
                      <button
                        type="button"
                        onClick={() => setActivityExpanded((v) => !v)}
                        className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-[#f4f4f5]/80"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {isLive ? (
                            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#18181b]" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          )}
                          <span className="truncate text-[12.5px] font-medium text-[#18181b]">
                            {headline}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-[#71717a]">
                          {isLive && (
                            <span className="rounded-md bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-[#52525b] ring-1 ring-[#e4e4e7]">
                              {elapsedSec}s
                            </span>
                          )}
                          {activityExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </div>
                      </button>

                      {activityExpanded && (
                        <div className="border-t border-[#eceef1] bg-white/80 px-4 py-2.5">
                          <div className="space-y-2 border-l border-[#e4e4e7] pl-3.5">
                            {steps.map((st) => {
                              const stepSec =
                                st.startedAt && st.endedAt
                                  ? Math.max(
                                      0,
                                      Math.round(
                                        (new Date(st.endedAt).getTime() - new Date(st.startedAt).getTime()) / 1000
                                      )
                                    )
                                  : null;
                              return (
                                <div key={st.id} className="relative text-[12px] leading-snug">
                                  <span
                                    className={`absolute -left-[19px] top-[5px] h-2 w-2 rounded-full ring-2 ring-white ${
                                      st.status === 'running'
                                        ? 'animate-pulse bg-[#18181b]'
                                        : st.status === 'warn'
                                          ? 'bg-amber-500'
                                          : 'bg-emerald-500'
                                    }`}
                                  />
                                  <div className="flex items-baseline justify-between gap-2">
                                    <span
                                      className={
                                        st.status === 'running'
                                          ? 'font-medium text-[#111827]'
                                          : 'text-[#52525b]'
                                      }
                                    >
                                      {st.label}
                                    </span>
                                    {stepSec !== null && stepSec > 0 && (
                                      <span className="shrink-0 font-mono text-[10.5px] text-[#a1a1aa]">
                                        {stepSec}s
                                      </span>
                                    )}
                                  </div>
                                  {st.detail && (
                                    <div className="mt-0.5 truncate text-[11px] text-[#8a8f98]">
                                      {st.detail}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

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
                  <div className="mt-2.5 space-y-1 text-[13px] leading-relaxed text-[#18181b]">
                    <p>
                      {workflowStatus.pendingProjectProposal.action === 'create_new' ? '建议新建项目：' : '建议归入已有项目：'}
                      <span className="font-semibold">《{workflowStatus.pendingProjectProposal.projectName}》</span>
                    </p>
                    {workflowStatus.pendingProjectProposal.description && (
                      <p className="text-[12.5px] text-[#52525b]">
                        · 项目简介：{workflowStatus.pendingProjectProposal.description}
                      </p>
                    )}
                    {workflowStatus.pendingProjectProposal.repoPath && (
                      <p className="font-mono text-[11.5px] text-[#52525b]">
                        · 本地目录：{workflowStatus.pendingProjectProposal.repoPath}
                      </p>
                    )}
                    {workflowStatus.pendingProjectProposal.reason && (
                      <p className="text-[12.5px] text-[#52525b]">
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
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#d4d4d8] bg-white px-3.5 py-2 text-[12px] font-medium text-[#27272a] hover:bg-[#f4f4f5]"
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
                      <div className="mt-2.5 rounded-xl border border-indigo-100 bg-white px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#27272a]">
                        <ChatRichBody text={workflowStatus.pendingPlan} />
                      </div>
                    )}
                    {workflowStatus.pendingPlanOptions && (
                      <div className="mt-3 grid grid-cols-1 gap-2">
                        <button
                          type="button"
                          onClick={() => void window.fmc.approvePlan('A')}
                          className="flex items-start justify-between gap-3 rounded-xl border border-[#18181b] bg-[#18181b] px-3.5 py-2.5 text-left text-white transition-colors hover:bg-[#27272a]"
                        >
                          <div className="min-w-0">
                            <div className="text-[12px] font-semibold">A · Muse 智能推荐</div>
                            <div className="mt-0.5 text-[11.5px] leading-relaxed text-zinc-200">
                              {workflowStatus.pendingPlanOptions.optionA}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-lg bg-white/15 px-2 py-0.5 text-[11px] font-medium">
                            采用 A
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void window.fmc.approvePlan('B')}
                          className="flex items-start justify-between gap-3 rounded-xl border border-indigo-200 bg-white px-3.5 py-2.5 text-left text-[#18181b] transition-colors hover:border-indigo-400 hover:bg-indigo-50/40"
                        >
                          <div className="min-w-0">
                            <div className="text-[12px] font-semibold text-indigo-900">
                              B ·{' '}
                              {workflowStatus.pendingPlanOptions.matchedPresetName
                                ? `用户预设《${workflowStatus.pendingPlanOptions.matchedPresetName}》`
                                : '用户预设推荐'}
                            </div>
                            <div className="mt-0.5 text-[11.5px] leading-relaxed text-[#52525b]">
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
                          className="flex items-start justify-between gap-3 rounded-xl border border-[#e4e4e7] bg-white px-3.5 py-2.5 text-left text-[#18181b] transition-colors hover:border-[#a1a1aa] hover:bg-[#fafafa]"
                        >
                          <div className="min-w-0">
                            <div className="text-[12px] font-semibold text-[#27272a]">
                              C · 用户当前预设
                              {workflowStatus.pendingPlanOptions.activePresetName
                                ? `《${workflowStatus.pendingPlanOptions.activePresetName}》`
                                : ''}
                            </div>
                            <div className="mt-0.5 text-[11.5px] leading-relaxed text-[#52525b]">
                              {workflowStatus.pendingPlanOptions.optionC}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-lg bg-[#f4f4f5] px-2 py-0.5 text-[11px] font-medium text-[#3f3f46]">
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
          <div className="shrink-0 bg-gradient-to-t from-[#f8f9fb] via-[#f8f9fb] to-[#f8f9fb]/80 px-5 pt-0 pb-4">
            <form onSubmit={(e) => void handleSend(e)} className="mx-auto max-w-[760px]">
              {showPixelHelper && <div className={'md-pixels '+(waiting?'waiting':sending||runningCliIds.length||activity?.active?'working':'')}><MusePixelStage
                museAvatarUrl={state.muse.avatarUrl}
                runningCliIds={runningCliIds}
                clis={clis}
                hasUnreadProactive={unreadProactive > 0}
                openQuestionCount={openQuestions.length}
              /></div>}
              <div className="md-composer relative z-10 rounded-2xl border border-[#dfe3ec] bg-white px-3.5 pt-3 pb-2 shadow-composer transition-all focus-within:border-[#94a3b8] focus-within:shadow-composer-focus">
                {replyingTo && (
                  <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-1.5 text-[11.5px] text-[#52525b]">
                    <span className="truncate">
                      <Reply className="mr-1 inline h-3 w-3 text-[#71717a]" />
                      引用回复 <b>{replyingTo.role === 'muse' ? 'Muse' : '我'}</b>：{replyingTo.snippet}
                    </span>
                    <button
                      type="button"
                      onClick={() => setReplyingTo(null)}
                      className="rounded p-0.5 text-[#71717a] hover:bg-[#e4e4e7] hover:text-[#111827]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                <input hidden type="file" ref={fileRef} onChange={e=>{const f=e.target.files?.[0];if(f)void addFile(f);e.target.value=''}}/>
                {pictures.length>0 && <div className="flex gap-2">{pictures.map((src,i)=><button key={i} type="button" disabled={sending} title="移除图片" onClick={()=>setPictures(p=>p.filter((_,j)=>i!==j))}><img className="h-12 w-12 rounded-lg object-cover" src={src}/>×</button>)}</div>}
                <textarea ref={field} onPaste={e=>{const f=e.clipboardData.files[0];if(f?.type.startsWith('image/')){e.preventDefault();void addFile(f)}}}
                  rows={2}
                  value={input}
                  onChange={e=>{const v=e.target.value;setInput(v);setPicker(/(?:^|\s)@[^\s@]*$/.test(v)?'提及':/(?:^|\s)\/[^\s/]*$/.test(v)?'指令':null)}}
                  onKeyDown={(e) => {
                    if(e.nativeEvent.isComposing)return;
                    if(e.key==='Enter'&&!e.shiftKey&&(picker==='提及'||picker==='指令')&&suggestions.length){e.preventDefault();insertChoice(suggestions[0]);return}
                    if(e.key==='Escape'){setPicker(null);return}
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend(e);
                    }
                  }}
                  placeholder="给 Muse 发送消息，输入 / 查看指令"
                  className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[#111827] placeholder-[#a1a1aa] outline-none"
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
                        className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[11.5px] font-medium text-red-700 hover:bg-red-50"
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
                  <div className="mb-1.5 text-[11.5px] text-[#52525b]">{voiceTip}</div>
                )}

                <div className="md-tools mt-1.5 flex items-center justify-between gap-1 pt-1" onClick={e=>e.stopPropagation()}>
                  <div className="flex items-center gap-1">
                    {(['添加','提及','调度'] as const).map((name,i)=><button className="md-tool" key={name} title={name} type="button" aria-expanded={picker===name} onClick={()=>setPicker(picker===name?null:name)}>
                      {i===0?<Plus size={18}/>:i===1?'@':<><Sparkles size={14}/><span>调度</span><ChevronDown size={12}/></>}</button>)}
                    {picker && <div className="md-popup absolute bottom-full left-0 z-40 mb-2 max-h-60 w-64 overflow-y-auto bg-white" onClick={()=>setPicker(null)}>
                      {picker==='添加'?<>
                        <button type="button" onClick={()=>fileRef.current?.click()}><Plus size={15}/>图片或文本文件</button>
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
                          : 'border-[#e4e4e7] bg-[#fafafa] text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#111827]'
                      }`}
                      title={
                        autonomousThinkingEnabled
                          ? 'Muse 自主思考已开启：允许后台延伸思考与主动追问（点击暂停）'
                          : 'Muse 自主思考已关闭：不再后台延伸思考或主动追问（点击恢复）'
                      }
                    >
                      <Lightbulb
                        className={`h-3 w-3 ${
                          autonomousThinkingEnabled ? 'text-emerald-600' : 'text-[#a1a1aa]'
                        }`}
                      />
                      <span>自主思考</span>
                      <span
                        className={`relative inline-flex h-3.5 w-6 items-center rounded-full transition-colors ${
                          autonomousThinkingEnabled ? 'bg-emerald-500' : 'bg-[#d4d4d8]'
                        }`}
                      >
                        <span
                          className={`inline-block h-2.5 w-2.5 transform rounded-full bg-white shadow-2xs transition-transform ${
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
                        <div className="px-3 py-2 text-xs text-[#64748b]">{picker==='提及'?'由 Muse 根据提及对象调度':'选择指令后可继续编辑'}</div>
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
                          : 'border-[#e4e4e7] bg-white text-[#52525b] hover:border-[#18181b] hover:text-[#111827]'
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
                      disabled={sending || (!input.trim() && !pictures.length)}
                      className="flex h-8 w-8 items-center justify-center rounded-full bg-[#18181b] text-white transition-colors hover:bg-[#27272a] disabled:bg-[#e4e4e7] disabled:text-[#a1a1aa]"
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
        </div>

        {/* Resizable Right Inspector (Clean Segmented Card Aesthetic) */}
        {showInspector && (
          <aside
            style={{ width: 'min('+rightWidth+'px, 36%)' }} data-inspector=""
            className="relative flex shrink-0 flex-col overflow-y-auto border-l border-[#e5e7ee] bg-[#f6f7fa] p-3 text-[12px]"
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
              <div className="overflow-hidden rounded-2xl border border-[#e5e7ee] bg-white shadow-card divide-y divide-[#eef0f4]">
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
                      <span className="text-[11.5px] font-medium text-[#71717a]">后台任务</span>
                      <span className="rounded-full bg-[#f4f4f5] px-1.5 py-0.2 font-mono text-[10.5px] font-medium text-[#71717a]">
                        {recentTasks.length}
                      </span>
                    </div>
                    {recentTasks.length > 0 &&
                      (showAllBgTasks ? (
                        <ChevronDown className="h-3.5 w-3.5 text-[#a1a1aa]" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-[#a1a1aa]" />
                      ))}
                  </button>
                  {!recentTasks.length && <p className="py-4 text-xs leading-5 text-[#71717a]">暂无任务。发送指令后，可以在这里查看执行进度。</p>}
                  {showAllBgTasks && recentTasks.length > 0 && (
                    <div className="mt-2 space-y-1.5">
                      {recentTasks.map((t) => (
                        <details
                          key={t.id}
                          className="rounded-lg text-[12px]">
                          <summary className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-2 hover:bg-[#fafafa]"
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
                          <span className="min-w-0 flex-1 truncate text-[#27272a]">{t.title||t.content.slice(0,48)}</span>
                          <span className="shrink-0 font-mono text-[10px] text-[#a1a1aa]">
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
                  const pinnedSpaces = spaces.filter((s) => s.pinnedToSidebar !== false);
                  const pinnedPodcasts = podcasts.filter((p) => p.pinnedToSidebar !== false);
                  const pinnedMdDocs = mdDocs.filter((d) => d.pinnedToSidebar !== false);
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
                    <div className="divide-y divide-[#f1f1f3]">
                      {(spaceTip || mdTip) && (
                        <div className="px-3.5 pt-2.5">
                          <div className="rounded-lg bg-[#f4f4f5] px-2.5 py-1.5 text-[10.5px] text-[#27272a]">
                            {spaceTip || mdTip}
                          </div>
                        </div>
                      )}

                      {/* 3a. 交互空间 */}
                      <div className="p-3.5">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Layers className="h-3.5 w-3.5 text-indigo-600" />
                            <span className="text-[11.5px] font-medium text-[#52525b]">交互空间</span>
                            <span className="rounded-full bg-[#f4f4f5] px-1.5 py-0.2 font-mono text-[10px] font-medium text-[#71717a]">
                              {pinnedSpaces.length}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await window.fmc.importHtmlSpace();
                              if (res.message) flashSpaceTip(res.message);
                            }}
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#111827]"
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
                                className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-[#f4f4f5]"
                              >
                                <button
                                  type="button"
                                  onClick={() => setPreviewSpace(sp)}
                                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                  title={sp.title}
                                >
                                  <Layers className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                                  <span className="truncate text-[12px] font-medium text-[#111827]">
                                    {sp.title}
                                  </span>
                                </button>
                                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openSendArtifactToCli({ kind: 'space', id: sp.id, title: sp.title })
                                    }
                                    className="rounded p-1 text-[#71717a] hover:bg-white hover:text-[#111827]"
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
                                    className="rounded p-1 text-[#71717a] hover:bg-white hover:text-[#111827]"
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
                                    className="rounded p-1 text-[#a1a1aa] hover:bg-white hover:text-red-600"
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
                            <span className="text-[11.5px] font-medium text-[#52525b]">播客音频</span>
                            <span className="rounded-full bg-[#f4f4f5] px-1.5 py-0.2 font-mono text-[10px] font-medium text-[#71717a]">
                              {pinnedPodcasts.length}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await window.fmc.importAudioPodcast();
                              if (res.message) flashSpaceTip(res.message);
                            }}
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#111827]"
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
                                className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-[#f4f4f5]"
                              >
                                <button
                                  type="button"
                                  onClick={() => setPlayingPodcastModal(pod)}
                                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                  title={pod.title}
                                >
                                  <Headphones className="h-3.5 w-3.5 shrink-0 text-violet-600" />
                                  <span className="truncate text-[12px] font-medium text-[#111827]">
                                    {pod.title}
                                  </span>
                                  {pod.durationText && (
                                    <span className="shrink-0 font-mono text-[10px] text-[#8a8f98]">
                                      {pod.durationText}
                                    </span>
                                  )}
                                </button>
                                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const r = await window.fmc.savePodcastToDisk(pod.id);
                                      if (r.message) flashSpaceTip(r.message);
                                    }}
                                    className="rounded p-1 text-[#71717a] hover:bg-white hover:text-[#111827]"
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
                                    className="rounded p-1 text-[#71717a] hover:bg-white hover:text-[#111827]"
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
                                    className="rounded p-1 text-[#a1a1aa] hover:bg-white hover:text-red-600"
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
                            <span className="text-[11.5px] font-medium text-[#52525b]">Markdown 文档</span>
                            <span className="rounded-full bg-[#f4f4f5] px-1.5 py-0.2 font-mono text-[10px] font-medium text-[#71717a]">
                              {pinnedMdDocs.length}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await window.fmc.importMdDoc();
                              if (res.message) flashMdTip(res.message);
                            }}
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#111827]"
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
                                className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-[#f4f4f5]"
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
                                  <span className="truncate text-[12px] font-medium text-[#111827]">
                                    {doc.title}
                                  </span>
                                </button>
                                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openSendArtifactToCli({ kind: 'md', id: doc.id, title: doc.title })
                                    }
                                    className="rounded p-1 text-[#71717a] hover:bg-white hover:text-[#111827]"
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
                                    className="rounded p-1 text-[#71717a] hover:bg-white hover:text-[#111827]"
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
                                    className="rounded p-1 text-[#a1a1aa] hover:bg-white hover:text-red-600"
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
                            <span className="text-[11.5px] font-medium text-[#52525b]">云端调研笔记</span>
                            <span className="rounded-full bg-[#f4f4f5] px-1.5 py-0.2 font-mono text-[10px] font-medium text-[#71717a]">
                              {researchNotes.length}
                            </span>
                          </div>
                        </div>
                        {researchNotes.length === 0 ? null : (
                          <div className="space-y-1">
                            {researchNotes.map((note) => (
                              <div
                                key={note.id}
                                className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-[#f4f4f5]"
                              >
                                <button
                                  type="button"
                                  onClick={() => void openResearchNote(note.id)}
                                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                                  title={note.title}
                                >
                                  <BookMarked className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                                  <span className="truncate text-[12px] font-medium text-[#111827]">
                                    {note.title}
                                  </span>
                                </button>
                                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                                  <button
                                    type="button"
                                    data-tone="danger"
                                    onClick={() => void window.fmc.deleteResearchNote(note.id)}
                                    className="rounded p-1 text-[#a1a1aa] hover:bg-white hover:text-red-600"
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
                        <span className="text-[11.5px] font-medium text-[#71717a]">任务进度</span>
                        <span className="rounded-full bg-[#f4f4f5] px-1.5 py-0.2 font-mono text-[10.5px] font-medium text-[#71717a]">
                          {steps.length}
                        </span>
                      </div>

                      <div className="mt-3 flex items-center gap-2.5">
                        <div
                          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-dashed ${
                            isRunning
                              ? 'border-[#18181b] text-[#18181b]'
                              : steps.length > 0
                                ? 'border-[#a1a1aa] text-[#111827]'
                                : 'border-[#d4d4d8] text-[#a1a1aa]'
                          }`}
                        >
                          {isRunning ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Check className="h-3.5 w-3.5" />
                          )}
                        </div>
                        <span className="text-[13px] font-medium text-[#111827]">
                          {isRunning ? '进行中' : steps.length > 0 ? '已完成' : '待命'}
                        </span>
                      </div>

                      {steps.length > 0 && (
                        <>
                          <div className="mt-3 ml-[13px] space-y-2 border-l border-[#e5e7eb] pl-3.5">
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
                                      st.status === 'running' ? 'font-medium text-[#111827]' : 'text-[#52525b]'
                                    }`}
                                  >
                                    {st.label}
                                  </span>
                                  <span className="shrink-0 font-mono text-[10.5px] text-[#a1a1aa]">
                                    {stepSec.toFixed(1)}s
                                  </span>
                                </div>
                              );
                            })}
                          </div>

                          <div className="mt-3 flex items-center justify-between border-t border-[#f4f4f5] pt-2 text-[11px] text-[#8a8f98]">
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
              {activePanel==='任务' && <div className="rounded-2xl border border-[#e5e7ee] bg-white p-3.5 shadow-card">
                <div className="mb-2 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-[11.5px] font-medium text-[#71717a]">未决议题池</span>
                    <span className="rounded-full bg-[#f4f4f5] px-1.5 py-0.2 font-mono text-[10.5px] font-medium text-[#71717a]">
                      {openQuestions.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAddingQuestion((v) => !v)}
                    className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[#52525b] hover:bg-[#f4f4f5] hover:text-[#111827]"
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
                      className="w-full rounded-lg border border-[#d4d4d8] bg-white px-2.5 py-1.5 text-[11.5px] text-[#111827] outline-none focus:border-[#18181b]"
                    />
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => setAddingQuestion(false)}
                        className="rounded-md px-2 py-0.5 text-[10.5px] text-[#71717a] hover:bg-[#f1f1f3]"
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
                  <div className="text-[11px] leading-relaxed text-[#a1a1aa]">
                    暂无待定议题。点右上角「记悬念」可留给 Muse 后续自主思考追问。
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {openQuestions.slice(0, 6).map((q) => (
                      <div
                        key={q.id}
                        className="rounded-xl border border-[#f1f1f3] bg-[#fafafa] p-2"
                      >
                        <div className="text-[11.5px] font-medium leading-snug text-[#111827]">
                          {q.question}
                        </div>
                        <div className="mt-1.5 flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              void window.fmc.mutateOpenQuestion({ action: 'ask_muse', id: q.id })
                            }
                            className="inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-[#3f3f46] ring-1 ring-[#e4e4e7] hover:text-[#111827]"
                          >
                            <Sparkles className="h-2.5 w-2.5 text-amber-600" />
                            让 Muse 深思
                          </button>
                          <div className="flex items-center gap-1">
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
                              className="rounded p-0.5 text-[#a1a1aa] hover:text-red-600"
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
                  <div className="mt-2 border-t border-[#f4f4f5] pt-1.5">
                    <button
                      type="button"
                      onClick={() => setShowResolvedQuestions((v) => !v)}
                      className="text-[10.5px] text-[#8a8f98] hover:text-[#111827]"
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
                            className="flex items-center justify-between gap-1 rounded bg-[#fafafa] px-2 py-1 text-[10.5px] text-[#71717a]"
                          >
                            <span className="truncate line-through">{rq.question}</span>
                            <button
                              type="button"
                              onClick={() =>
                                void window.fmc.mutateOpenQuestion({ action: 'reopen', id: rq.id })
                              }
                              className="shrink-0 text-[#52525b] hover:underline"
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
            className="w-full max-w-[480px] rounded-2xl border border-[#e4e4e7] bg-white p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Headphones className="h-4 w-4 text-violet-600" />
                <span className="text-[13.5px] font-semibold text-[#111827]">Muse 播客播放器</span>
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
                    className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2 py-1 text-[11px] font-medium text-[#52525b] hover:bg-[#f4f4f5]"
                  >
                    <Copy className="h-3 w-3" />
                    复制链接
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void window.fmc.openPath(playingPodcastModal.audioPath)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2 py-1 text-[11px] font-medium text-[#52525b] hover:bg-[#f4f4f5]"
                >
                  <ExternalLink className="h-3 w-3" />
                  本地打开
                </button>
                <button
                  type="button"
                  onClick={() => setPlayingPodcastModal(null)}
                  className="rounded-lg p-1 text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#111827]"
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
              <p className="mt-3 rounded-xl bg-[#fafafa] px-3 py-2 text-[12px] leading-relaxed text-[#52525b]">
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
            className="mx-auto flex h-full w-full max-w-[920px] flex-col overflow-hidden rounded-2xl border border-[#e4e4e7] bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#eaecef] bg-[#fafafa] px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <FileText className="h-4 w-4 shrink-0 text-emerald-600" />
                <span className="truncate text-[13px] font-semibold text-[#111827]">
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
                      className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#111827] hover:bg-[#f4f4f5]"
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
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#3f3f46] hover:bg-[#f4f4f5]"
                >
                  <Copy className="h-3 w-3" />
                  复制全文
                </button>
                {readingMdDoc.doc.mdPath && (
                  <button
                    type="button"
                    onClick={() => void window.fmc.openPath(readingMdDoc.doc.mdPath)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#52525b] hover:bg-[#f4f4f5]"
                  >
                    <ExternalLink className="h-3 w-3" />
                    本地打开
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setReadingMdDoc(null)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#e4e4e7] bg-white text-[#52525b] hover:bg-[#f4f4f5] hover:text-[#111827]"
                  title="关闭"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-7 py-6 text-[13.5px] leading-[1.78] text-[#111827]">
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
            className="flex h-full w-full flex-col overflow-hidden rounded-2xl border border-[#e4e4e7] bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#eaecef] bg-[#fafafa] px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Layers className="h-4 w-4 shrink-0 text-indigo-600" />
                <span className="truncate text-[13px] font-semibold text-[#111827]">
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
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#111827] hover:bg-[#f4f4f5]"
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
                  className="inline-flex items-center gap-1 rounded-lg border border-[#e4e4e7] bg-white px-2.5 py-1 text-[11.5px] font-medium text-[#52525b] hover:bg-[#f4f4f5]"
                >
                  <ExternalLink className="h-3 w-3" />
                  浏览器打开
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewSpace(null)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#e4e4e7] bg-white text-[#52525b] hover:bg-[#f4f4f5] hover:text-[#111827]"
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
              className="h-full w-full flex-1 bg-white"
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
            className="w-full max-w-md rounded-2xl border border-[#e4e4e7] bg-white p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-[#111827]" />
                <h3 className="text-[14px] font-semibold text-[#111827]">
                  传输给本地 CLI 读取并执行
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setSendToCliTarget(null)}
                className="rounded-lg p-1 text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#111827]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 rounded-xl border border-[#eaecef] bg-[#fafafa] px-3 py-2 text-[12px]">
              <div className="flex items-center gap-1.5 font-semibold text-[#111827]">
                {sendToCliTarget.kind === 'space' ? (
                  <Layers className="h-3.5 w-3.5 text-indigo-600" />
                ) : (
                  <FileText className="h-3.5 w-3.5 text-emerald-600" />
                )}
                <span className="truncate">{sendToCliTarget.title}</span>
              </div>
              <div className="mt-0.5 text-[11px] text-[#71717a]">
                将自动拷贝到目标项目 <code className="rounded bg-white px-1">.musedeck/context/</code>，确保所有沙盒 CLI 均可直接无权限报错读取。
              </div>
            </div>

            <div className="mt-3 space-y-3 text-[12px]">
              <div>
                <label className="mb-1 block font-medium text-[#3f3f46]">目标项目</label>
                <select
                  value={sendCliProjectId}
                  onChange={(e) => setSendCliProjectId(e.target.value)}
                  className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[12.5px] text-[#111827] outline-none focus:border-[#18181b]"
                >
                  {state.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.repoPath})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block font-medium text-[#3f3f46]">接收 CLI</label>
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
                            ? 'border-[#18181b] bg-[#18181b] text-white'
                            : 'border-[#e4e4e7] bg-white text-[#3f3f46] hover:bg-[#f4f4f5]'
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
                <label className="mb-1 block font-medium text-[#3f3f46]">给 CLI 的任务指令</label>
                <textarea
                  rows={3}
                  value={sendCliInstruction}
                  onChange={(e) => setSendCliInstruction(e.target.value)}
                  className="w-full resize-none rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[12.5px] leading-relaxed text-[#111827] outline-none focus:border-[#18181b]"
                />
              </div>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSendToCliTarget(null)}
                className="rounded-xl border border-[#e4e4e7] px-3.5 py-2 text-[12px] font-medium text-[#52525b] hover:bg-[#f4f4f5]"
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
            className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-[#eaecef] bg-[#fafafa] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-[#111827]" />
                <h3 className="text-[14px] font-semibold text-[#111827]">
                  手机免 VPN 扫码直连（MuseDeck Mobile /m）
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowMobilePairModal(false)}
                className="rounded-lg p-1 text-[#71717a] hover:bg-[#e4e4e7]/60 hover:text-[#111827]"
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
              className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-[12px] font-medium text-[#111827] shadow-sm transition-colors hover:bg-[#f4f4f5]"
            >
              <Download className="h-3.5 w-3.5" />
              {saveTip || '保存图片'}
            </button>
            <button
              type="button"
              onClick={() => setLightboxImg(null)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-white/15 text-white transition-colors hover:bg-white/25"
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
