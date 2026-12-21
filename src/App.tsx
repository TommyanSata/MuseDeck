import { PaneDivider, usePaneRatios } from './components/ui/PaneDivider';
import { Inbox, Server, Store } from 'lucide-react';
import { PeerHostsModal } from './components/PeerHostsModal';
import type { PeerHostPublicView } from '../electron/peerHostManager';
import { NewSessionHomeView } from './components/NewSessionHomeView';
import { WorkflowMarketView } from './components/WorkflowMarketView';
import {
  getBuiltinWorkflowTemplates,
  type WorkflowMarketItem
} from '../electron/workflowYaml';
import { GlideHighlight } from './components/ui/GlideHighlight';
import { SessionIndicator } from './components/ui/SessionIndicator';
import { useInbox } from './components/useInbox';
import { OverviewInboxView } from './components/OverviewInboxView';
import { domains } from './staffing';
import { Columns2, Monitor, Moon, PanelLeft, Settings2, Sun } from 'lucide-react';
import { getSavedThemeMode, setSavedThemeMode, syncResolvedTheme } from './appearance';
import type { ThemeMode } from './lib/theme';
import appIconUrl from './assets/app-icon.png';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderKanban,
  FolderOpen,
  History,
  Loader2,
  MessageSquare,
  Minimize2,
  Plus,
  Power,
  Radio,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  SquarePen,
  Terminal,
  Trash2,
  X
} from 'lucide-react';
import { BridgeView } from './components/BridgeView';
import { CliBrandIcon } from './components/CliBrandIcon';
import { CliManagerView } from './components/CliManagerView';
import { CommandPalette } from './components/CommandPalette';
import { DepartmentModal, DepartmentTree } from './components/DepartmentModal';
import { ExternalProjectOnboardModal } from './components/ExternalProjectOnboardModal';
import { GroupChatView } from './components/GroupChatView';
import { MemberProcessWindow } from './components/MemberProcessWindow';
import { MuseChatView } from './components/MuseChatView';
import { MuseSystemLogsDrawer } from './components/MuseSystemLogsDrawer';
import { OnboardingWizard } from './components/OnboardingWizard';
import { OrgGroupMosaicAvatar, OrgMemberAvatar } from './components/OrgAvatar';
import { DEFAULT_APP_SETTINGS, SettingsView } from './components/SettingsView';
import {
  getProjectMuseThreadId,
  MAIN_MUSE_THREAD_ID,
  SYSTEM_MUSE_THREAD_ID
} from '../electron/museReply';
import {
  AppSettings,
  AppUpdateCheckResult,
  CliChunkEvent,
  CliUserConfig,
  DetectedCli,
  FmcState,
  MuseLiveStateEvent,
  OrgChatGroup,
  OrgMember,
  PermissionLevel,
  ProjectGroup,
  ScannedLocalSession,
  SystemHealthStatus,
  TunnelStatusEvent,
  WhatsNewInfo,
  WorkflowRunState
} from './types';

type NavTab = 'new' | 'inbox' | 'market' | 'muse' | 'group' | 'clis' | 'bridge' | 'settings';

const FONT_SIZE_ZOOM: Record<AppSettings['fontSize'], string> = {
  small: '0.92',
  normal: '1',
  large: '1.08',
  xlarge: '1.16'
};

const FONT_FAMILY_MAP: Record<AppSettings['fontFamily'], string> = {
  system: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
  yahei: "'Microsoft YaHei UI', 'Microsoft YaHei', 'Segoe UI', sans-serif",
  inter: "'Inter', 'PingFang SC', -apple-system, BlinkMacSystemFont, sans-serif",
  mono: "ui-monospace, SFMono-Regular, 'Cascadia Code', Consolas, 'Microsoft YaHei', monospace"
};

const MONO_FONT_MAP: Record<AppSettings['monoFont'], string> = {
  system: "ui-monospace, SFMono-Regular, 'Cascadia Code', Consolas, monospace",
  cascadia: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace",
  jetbrains: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
  consolas: "Consolas, 'Courier New', monospace"
};

export const App: React.FC = () => {
  const popoutInfo = useMemo(() => {
    const sp = new URLSearchParams(window.location.search);
    const kind = sp.get('popout');
    if (kind !== 'group' && kind !== 'member' && kind !== 'muse') return null;
    const iv = sp.get('initialView');
    return {
      kind,
      groupId: sp.get('groupId') || '',
      memberId: sp.get('memberId') || '',
      projectId: sp.get('projectId') || '',
      threadId: sp.get('threadId') || '',
      initialView: iv === 'muse' || iv === 'group' ? (iv as 'muse' | 'group') : undefined
    };
  }, []);

  const [state, setState] = useState<FmcState | null>(null);
  const [clis, setClis] = useState<DetectedCli[]>([]);
  const [scanning, setScanning] = useState(false);
  const inbox = useInbox(state, !popoutInfo);
  const [projectsFolded, setProjectsFolded] = useState(false);
  const [tunnelStatus, setTunnelStatus] = useState<TunnelStatusEvent>({ state: 'stopped' });
  const [workflowStatus, setWorkflowStatus] = useState<WorkflowRunState | null>(null);
  const [museLive, setMuseLive] = useState<MuseLiveStateEvent>({
    isBusy: false,
    statusText: '',
    hasPendingPermission: false
  });
  const [activeTab, setActiveTab] = useState<NavTab>('muse');
  const [selectedMarketTemplate, setSelectedMarketTemplate] = useState<WorkflowMarketItem | null>(null);
  const [newSessionResetSignal, setNewSessionResetSignal] = useState(0);
  const [marketInitialAction, setMarketInitialAction] = useState<'new' | null>(null);
  const [marketOverlayOpen, setMarketOverlayOpen] = useState(false);
  const [sidebarLayoutLocal, setSidebarLayoutLocal] = useState<'classic' | 'activity'>(() =>
    localStorage.getItem('md-sidebar-layout') === 'activity' ? 'activity' : 'classic'
  );
  const [activeOrgGroupId, setActiveOrgGroupId] = useState<string>(popoutInfo?.groupId || '');
  const [rail,setRail] = useState(localStorage.getItem('md-rail')==='1');
  const [archived,setArchived] = useState(false);
  const [marks,setMarks] = useState<Record<string,{pin?:boolean;star?:boolean;archive?:boolean;icon?:string;seen?:string}>>(()=>{
    try{return JSON.parse(localStorage.getItem('md-projects')||'{}')}catch{return {}}
  });

  // Prevent browser/Electron default file-drop navigation anywhere in the window
  useEffect(() => {
    const preventNav = (e: DragEvent) => {
      if (e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
      }
    };
    window.addEventListener('dragover', preventNav);
    window.addEventListener('drop', preventNav);
    return () => {
      window.removeEventListener('dragover', preventNav);
      window.removeEventListener('drop', preventNav);
    };
  }, []);
  const mark = (id:string,patch:Partial<typeof marks[string]>)=>{
    const next={...marks,[id]:{...marks[id],...patch}};
    setMarks(next);localStorage.setItem('md-projects',JSON.stringify(next));
  };
  useEffect(()=>{
    const g=state?.orgGroups?.find(g=>g.id===activeOrgGroupId);
    if(activeTab==='group' && g?.projectId && g.lastMessageAt && marks[g.projectId]?.seen!==g.lastMessageAt) mark(g.projectId,{seen:g.lastMessageAt});
  },[activeTab,activeOrgGroupId,state?.orgGroups]);
  useEffect(()=>{
    const initial=(state?.orgGroups||[]).filter(g=>g.projectId && !marks[g.projectId]?.seen && g.lastMessageAt);
    if(!initial.length)return;
    setMarks(old=>{
      const next={...old};
      initial.forEach(g=>{next[g.projectId!]={...next[g.projectId!],seen:g.lastMessageAt}});
      localStorage.setItem('md-projects',JSON.stringify(next));
      return next;
    })
  },[state?.orgGroups]);
  const toggleRail=()=>{localStorage.setItem('md-rail',rail?'0':'1');setRail(!rail);setPeekOpen(false)};
  const [peekOpen, setPeekOpen] = useState(false);
  const peekOpenTimer = useRef<number | null>(null);
  const peekCloseTimer = useRef<number | null>(null);
  const [themeModeUi, setThemeModeUi] = useState<ThemeMode>(getSavedThemeMode);
  const [splitPanes, setSplitPanes] = useState<
    Array<{ id: string; kind: 'muse' | 'group'; groupId?: string; label: string }>
  >([]);
  const paneLayout=usePaneRatios(splitPanes.length+1);
  const [focusedPaneIdx, setFocusedPaneIdx] = useState(0);
  const [paneDropHover, setPaneDropHover] = useState(false);
  const [showDepartmentModal, setShowDepartmentModal] = useState(false);
  const [showSystemLogs, setShowSystemLogs] = useState(false);
  const [peers, setPeers] = useState<PeerHostPublicView[]>([]);
  const [selectedHostFilter, setSelectedHostFilter] = useState<string>('all');
  const [peerModalState, setPeerModalState] = useState<{
    open: boolean;
    tab: 'list' | 'add' | 'share' | 'dispatch';
    hostId?: string;
    groupId?: string;
  }>({ open: false, tab: 'list' });

  useEffect(() => {
    void window.fmc?.peersList?.().then((list) => {
      if (Array.isArray(list)) setPeers(list);
    }).catch(() => {});
    const offPeers = window.fmc?.onEvent?.('peers:updated', (payload) => {
      if (Array.isArray(payload)) setPeers(payload as PeerHostPublicView[]);
    });
    return () => {
      offPeers?.();
    };
  }, []);

  const openInSplitPane = (pane: { id: string; kind: 'muse' | 'group'; groupId?: string; label: string }) => {
    setSplitPanes((prev) => {
      const idx = prev.findIndex((p) => p.id === pane.id);
      if (idx >= 0) {
        setFocusedPaneIdx(idx + 1);
        return prev;
      }
      if (prev.length >= 3) {
        // Main pane + up to 3 split panes = max 4 panes (Q10=A)
        const next = [...prev.slice(0, 2), pane];
        setFocusedPaneIdx(next.length);
        return next;
      }
      const next = [...prev, pane];
      setFocusedPaneIdx(next.length);
      return next;
    });
  };

  const closeSplitPane = (paneId: string) => {
    setSplitPanes((prev) => prev.filter((p) => p.id !== paneId));
    setFocusedPaneIdx(0);
  };

  const schedulePeekOpen = () => {
    if (!rail) return;
    if (peekCloseTimer.current) {
      window.clearTimeout(peekCloseTimer.current);
      peekCloseTimer.current = null;
    }
    if (peekOpen) return;
    peekOpenTimer.current = window.setTimeout(() => {
      setPeekOpen(true);
    }, 120);
  };

  const schedulePeekClose = () => {
    if (peekOpenTimer.current) {
      window.clearTimeout(peekOpenTimer.current);
      peekOpenTimer.current = null;
    }
    peekCloseTimer.current = window.setTimeout(() => {
      setPeekOpen(false);
    }, 280);
  };

  useEffect(() => {
    const syncThemeUi = () => setThemeModeUi(getSavedThemeMode());
    window.addEventListener('musedeck:theme-changed', syncThemeUi);
    const onBlur = () => document.documentElement.setAttribute('data-window-blurred', 'true');
    const onFocus = () => document.documentElement.removeAttribute('data-window-blurred');
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    const onPaneHotkeys = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && ['1', '2', '3', '4'].includes(e.key)) {
        const idx = Number(e.key) - 1;
        if (idx <= splitPanes.length) {
          e.preventDefault();
          setFocusedPaneIdx(idx);
        }
      }
    };
    window.addEventListener('keydown', onPaneHotkeys);
    syncResolvedTheme(false);
    return () => {
      window.removeEventListener('musedeck:theme-changed', syncThemeUi);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', onPaneHotkeys);
    };
  }, [splitPanes.length]);
  const [museThreadView, setMuseThreadView] = useState<{ id: string; view?: 'native' | 'web' }>({
    id: MAIN_MUSE_THREAD_ID
  });
  const [dismissedHealthSig, setDismissedHealthSig] = useState<string>(() => {
    try {
      return window.localStorage.getItem('musedeck:dismissed-health-sig') || '';
    } catch {
      return '';
    }
  });
  const [repairingModels, setRepairingModels] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [systemHealth, setSystemHealth] = useState<SystemHealthStatus | null>(null);
  const [copiedBrief, setCopiedBrief] = useState(false);

  // Sidebar interactions: quick search & resizable width
  const [leftWidth, setLeftWidth] = useState<number>(() => {
    try {
      const saved = Number.parseInt(window.localStorage.getItem('musedeck:left-sidebar-width') || '', 10);
      if (Number.isFinite(saved) && saved >= 172 && saved <= 380) return saved;
    } catch {
      // ignore
    }
    return 256;
  });
  const [draggingLeft, setDraggingLeft] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Create project modal state
  const [showNewProj, setShowNewProj] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const [newProjDesc, setNewProjDesc] = useState('');
  const [newProjPath, setNewProjPath] = useState('');
  const [newProjMuseThread, setNewProjMuseThread] = useState(true);
  const [newProjMuseKickoff, setNewProjMuseKickoff] = useState(true);

  // Close confirmation modal state
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [closeChoice, setCloseChoice] = useState<'tray' | 'quit'>('tray');
  const [rememberClose, setRememberClose] = useState(false);

  // What's New (post-upgrade first open) & Auto-Update states
  const [whatsNewModal, setWhatsNewModal] = useState<WhatsNewInfo | null>(null);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateCheckResult | null>(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [downloadingUpdate, setDownloadingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<{
    percent: number;
    transferredMB: string;
    totalMB: string;
  } | null>(null);
  const [updateModalErr, setUpdateModalErr] = useState('');
  const whatsNewCheckedRef = useRef(false);

  // FMC top-left dropdown & Muse avatar refresh state
  const [showFmcMenu, setShowFmcMenu] = useState(false);
  const [refreshingAvatar, setRefreshingAvatar] = useState(false);
  const fmcMenuRef = useRef<HTMLDivElement | null>(null);

  // Project right-click context menu & edit modal
  const [projectMenu, setProjectMenu] = useState<{ projectId: string; x: number; y: number } | null>(null);
  const [editingProject, setEditingProject] = useState<ProjectGroup | null>(null);
  const [editProjName, setEditProjName] = useState('');
  const [editProjDesc, setEditProjDesc] = useState('');
  const [editProjPath, setEditProjPath] = useState('');
  const [cliConfigProject, setCliConfigProject] = useState<ProjectGroup | null>(null);
  const [cliConfigUseGlobal, setCliConfigUseGlobal] = useState(true);
  const [cliConfigSelected, setCliConfigSelected] = useState<string[]>([]);

  const openProjectCliConfig = (proj: ProjectGroup) => {
    setProjectMenu(null);
    setCliConfigProject(proj);
    const hasCustom = Array.isArray(proj.allowedClis) && proj.allowedClis.length > 0;
    setCliConfigUseGlobal(!hasCustom);
    setCliConfigSelected(
      hasCustom
        ? proj.allowedClis!
        : clis.filter((c) => c.config.enabled).map((c) => c.id)
    );
  };

  const handleSaveProjectCliConfig = async () => {
    if (!cliConfigProject) return;
    const next = await window.fmc.updateProject(cliConfigProject.id, {
      allowedClis: cliConfigUseGlobal ? null : cliConfigSelected
    });
    setState(next);
    setCliConfigProject(null);
  };

  // Scan & Import Local CLI History modal
  const [importModal, setImportModal] = useState<{
    open: boolean;
    targetProjectId?: string;
    targetProjectName?: string;
    loading: boolean;
    importing: boolean;
    items: ScannedLocalSession[];
    selected: Record<string, boolean>;
    tip: string;
  }>({
    open: false,
    loading: false,
    importing: false,
    items: [],
    selected: {},
    tip: ''
  });

  const [onboardModal, setOnboardModal] = useState<{ open: boolean; initialRepoPath?: string }>({
    open: false
  });

  const openScanSessionsModal = async (proj?: ProjectGroup) => {
    setProjectMenu(null);
    setOnboardModal({ open: true, initialRepoPath: proj?.repoPath || undefined });
  };

  const handleImportSelectedSessions = async () => {
    const picked = importModal.items.filter((it) => importModal.selected[it.key]);
    if (picked.length === 0) return;
    setImportModal((prev) => ({ ...prev, importing: true, tip: '' }));
    try {
      const res = await window.fmc.importLocalSessions(
        picked.map((p) => ({
          cliId: p.cliId,
          externalSessionId: p.externalSessionId,
          filePath: p.filePath,
          cwd: p.cwd,
          title: p.title
        })),
        importModal.targetProjectId
      );
      setState(res.state);
      setImportModal((prev) => ({
        ...prev,
        open: false,
        importing: false
      }));
      // Automatically focus the imported project's Project Group so the user sees its CLI members on the right panel
      const newest = (res.state.sessions || [])[0];
      if (newest && res.importedCount > 0) {
        const matchedGroup = (res.state.orgGroups || []).find(
          (g) => g.kind === 'project' && g.projectId === newest.projectId
        );
        if (matchedGroup) {
          setActiveOrgGroupId(matchedGroup.id);
          switchTab('group');
        }
      }
    } finally {
      setImportModal((prev) => ({ ...prev, importing: false }));
    }
  };

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (fmcMenuRef.current && !fmcMenuRef.current.contains(e.target as Node)) {
        setShowFmcMenu(false);
      }
      setProjectMenu(null);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const openEditProject = (proj: ProjectGroup) => {
    setProjectMenu(null);
    setEditingProject(proj);
    setEditProjName(proj.name);
    setEditProjDesc(proj.description || '');
    setEditProjPath(proj.repoPath || '');
  };

  const handleSaveEditProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProject || !editProjName.trim()) return;
    const next = await window.fmc.updateProject(editingProject.id, {
      name: editProjName.trim(),
      description: editProjDesc.trim(),
      repoPath: editProjPath.trim()
    });
    setState(next);
    setEditingProject(null);
  };

  const handleDeleteProject = async (proj: ProjectGroup) => {
    setProjectMenu(null);
    if (proj.id === 'proj-default') return;
    const ok = window.confirm(`确定要删除项目群「${proj.name}」及其会话记录吗？（不会删除你磁盘上的代码文件）`);
    if (!ok) return;
    const next = await window.fmc.deleteProject(proj.id);
    setState(next);
    if (activeOrgGroupId === `ogrp-${proj.id}`) {
      setActiveOrgGroupId('ogrp-proj-default');
    }
  };

  const loadAll = async () => {
    const [st, ts, wf, hl] = await Promise.all([
      window.fmc.getState(),
      window.fmc.getTunnelStatus(),
      window.fmc.getWorkflowStatus(),
      window.fmc.getSystemHealth().catch(() => null)
    ]);
    setState(st);
    setTunnelStatus(ts);
    setWorkflowStatus(wf);
    if (hl) setSystemHealth(hl);
  };

  const rescanClis = async () => {
    setScanning(true);
    try {
      const detected = await window.fmc.scanClis();
      setClis(detected);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    void loadAll();
    void rescanClis();

    const offState = window.fmc.onEvent('state:changed', (payload) => {
      const next = payload as FmcState;
      setState(next);
      setClis((prev) =>
        prev.map((c) =>
          next.cliConfigs[c.id]
            ? { ...c, config: { ...c.config, ...next.cliConfigs[c.id] } }
            : c
        )
      );
    });
    const offTunnel = window.fmc.onEvent('tunnel:status', (payload) => {
      setTunnelStatus(payload as TunnelStatusEvent);
    });
    const offWorkflow = window.fmc.onEvent('workflow:status', (payload) => {
      setWorkflowStatus(payload as WorkflowRunState);
    });
    const offMuseLive = window.fmc.onEvent('muse:liveState', (payload) => {
      setMuseLive(payload as MuseLiveStateEvent);
    });
    const offHealth = window.fmc.onEvent('system:health', (payload) => {
      setSystemHealth(payload as SystemHealthStatus);
    });
    // High-speed delta CLI streaming: patches ONLY the single active message without re-parsing state.json!
    const offCliChunk = window.fmc.onEvent('cli:chunk', (payload) => {
      const ev = payload as CliChunkEvent;
      if (!ev?.messageId) return;
      setState((prev) => {
        if (!prev) return prev;
        const idx = prev.messages.findIndex((m) => m.id === ev.messageId);
        if (idx === -1) return prev;
        const target = prev.messages[idx];
        if (target.content === ev.content && target.status === ev.status) return prev;
        const nextMsgs = [...prev.messages];
        nextMsgs[idx] = { ...target, content: ev.content, status: ev.status };
        return { ...prev, messages: nextMsgs };
      });
    });
    const offCloseReq = window.fmc.onEvent('window:closeRequested', () => {
      if (popoutInfo) return;
      setCloseChoice('tray');
      setRememberClose(false);
      setShowCloseModal(true);
    });
    const offUpdateAvail = window.fmc.onEvent('app:updateAvailable', (payload) => {
      if (popoutInfo) return;
      const upd = payload as AppUpdateCheckResult;
      if (upd?.hasUpdate) {
        setAvailableUpdate(upd);
        void window.fmc.hideEmbeddedViews();
        setShowUpdateModal(true);
      }
    });
    const offUpdateProg = window.fmc.onEvent('app:updateProgress', (payload) => {
      setUpdateProgress(payload as { percent: number; transferredMB: string; totalMB: string });
    });
    return () => {
      offState();
      offTunnel();
      offWorkflow();
      offMuseLive();
      offHealth();
      offCliChunk();
      offCloseReq();
      offUpdateAvail();
      offUpdateProg();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Show concise What's New summary once on first launch after upgrading to a new version (main window only)
  useEffect(() => {
    if (popoutInfo || !state?.onboardingCompleted || whatsNewCheckedRef.current) return;
    whatsNewCheckedRef.current = true;
    void window.fmc.getWhatsNew().then((info) => {
      if (info.shouldShow) {
        void window.fmc.hideEmbeddedViews();
        setWhatsNewModal(info);
      }
    });
  }, [popoutInfo, state?.onboardingCompleted]);

  // Auto-fetch Muse custom avatar once if in avatar mode and not yet cached
  const avatarAutoFetched = useRef(false);
  useEffect(() => {
    const mode = state?.settings?.museDisplayMode || 'avatar';
    if (
      state?.onboardingCompleted &&
      mode === 'avatar' &&
      !state.muse.avatarUrl &&
      !avatarAutoFetched.current
    ) {
      avatarAutoFetched.current = true;
      void window.fmc.fetchMuseAvatar();
    }
  }, [state?.onboardingCompleted, state?.settings?.museDisplayMode, state?.muse.avatarUrl]);

  const handleToggleMuseDisplayMode = async () => {
    const current = state?.settings?.museDisplayMode || 'avatar';
    const nextMode = current === 'avatar' ? 'compact' : 'avatar';
    const next = await window.fmc.updateSettings({ museDisplayMode: nextMode });
    setState(next);
    setShowFmcMenu(false);
  };

  const handleRefreshMuseAvatar = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (refreshingAvatar) return;
    setRefreshingAvatar(true);
    try {
      await window.fmc.fetchMuseAvatar();
    } finally {
      setRefreshingAvatar(false);
      setShowFmcMenu(false);
    }
  };

  // Global Ctrl+K / Cmd+K Command Palette shortcut (main window)
  useEffect(() => {
    if (popoutInfo) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowCommandPalette((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [popoutInfo]);

  // Apply font size & font family settings in real time
  useEffect(() => {
    const s: AppSettings = { ...DEFAULT_APP_SETTINGS, ...(state?.settings || {}) };
    const root = document.documentElement;
    root.style.setProperty('--app-font-family', FONT_FAMILY_MAP[s.fontFamily] || FONT_FAMILY_MAP.system);
    root.style.setProperty('--app-mono-font', MONO_FONT_MAP[s.monoFont] || MONO_FONT_MAP.system);
    (root.style as unknown as { zoom: string }).zoom = FONT_SIZE_ZOOM[s.fontSize] || '1';
  }, [state?.settings]);

  const switchTab = (next: NavTab) => {
    if (!popoutInfo && next !== activeTab) {
      void window.fmc.hideEmbeddedViews();
    }
    if (next === 'muse' && activeTab !== 'muse' && museThreadView.id !== SYSTEM_MUSE_THREAD_ID) {
      setMuseThreadView({ id: MAIN_MUSE_THREAD_ID });
    }
    setActiveTab(next);
  };

  const openMemberProcessWindow = (memberId: string, projectId?: string, groupId?: string) => {
    void window.fmc.openPopoutWindow({
      kind: 'member',
      memberId,
      projectId: projectId || 'proj-default',
      groupId
    });
  };

  const openGroupPopoutWindow = (grp: OrgChatGroup) => {
    const kindLabel =
      grp.kind === 'department' ? '部门群' : grp.kind === 'member_dm' ? '私聊' : '项目群';
    void window.fmc.openPopoutWindow({
      kind: 'group',
      groupId: grp.id,
      title: `${grp.name} · ${kindLabel} — MuseDeck`
    });
  };

  const handleSaveCliConfig = async (cliId: string, config: CliUserConfig) => {
    const nextState = await window.fmc.saveCliConfig(cliId, config);
    setState(nextState);
    setClis((prev) => prev.map((c) => (c.id === cliId ? { ...c, config } : c)));
  };

  const handleCopyBrief = async () => {
    const text = await window.fmc.getMuseBrief();
    await navigator.clipboard.writeText(text);
    setCopiedBrief(true);
    setTimeout(() => setCopiedBrief(false), 2000);
  };

  const handlePickFolder = async () => {
    const dir = await window.fmc.pickDirectory();
    if (dir) setNewProjPath(dir);
  };

  const handleCreateProjSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjName.trim()) return;
    const res = await window.fmc
      .orgCreateProjectGroup({
        name: newProjName.trim(),
        description: newProjDesc.trim(),
        repoPath: newProjPath.trim(),
        enableMuseThread: newProjMuseThread,
        includeMuseKickoff: newProjMuseKickoff
      })
      .catch((err) => {
        window.alert(String(err));
        return null;
      });
    if (!res) return;
    setNewProjName('');
    setNewProjDesc('');
    setNewProjPath('');
    setNewProjMuseThread(true);
    setNewProjMuseKickoff(true);
    setShowNewProj(false);
    setState(res.state);
    if (res.group) {
      setActiveOrgGroupId(res.group.id);
      switchTab('group');
    }
  };

  const hasActiveOverlay = Boolean(
    showNewProj || editingProject || cliConfigProject || showCommandPalette ||
      showFmcMenu ||
      showDepartmentModal ||
      peerModalState.open ||
      showSystemLogs ||
      showCloseModal ||
      showUpdateModal ||
      importModal.open ||
      onboardModal.open ||
      projectMenu ||
      whatsNewModal ||
      marketOverlayOpen
  );

  const openNewSession = (template: WorkflowMarketItem | null = null) => {
    setSelectedMarketTemplate(template);
    setNewSessionResetSignal((n) => n + 1);
    switchTab('new');
  };

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || popoutInfo || hasActiveOverlay) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        const el = e.target as HTMLElement | null;
        const tag = el?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
        e.preventDefault();
        openNewSession(null);
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => window.removeEventListener('keydown', onGlobalKey);
  }, [popoutInfo, hasActiveOverlay]);

  useEffect(() => {
    if (hasActiveOverlay) {
      document.documentElement.setAttribute('data-overlay-open', 'true');
    } else {
      document.documentElement.removeAttribute('data-overlay-open');
    }
    return () => {
      document.documentElement.removeAttribute('data-overlay-open');
    };
  }, [hasActiveOverlay]);

  if (!state) {
    return (
      <div className="md-desk-shell flex h-screen flex-col overflow-hidden">
        <div className="md-drag-region h-10 shrink-0" />
        <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--muted)]">
          正在启动 MuseDeck...
        </div>
      </div>
    );
  }

  // Standalone Independent Popout Windows (Group / Department / DM / Member Process / Muse)
  if (popoutInfo) {
    if (popoutInfo.kind === 'member') {
      return (
        <MemberProcessWindow
          memberId={popoutInfo.memberId}
          projectId={popoutInfo.projectId}
          groupId={popoutInfo.groupId}
          state={state}
          clis={clis}
          onStateChange={(next) => setState(next)}
          onCancelTask={async (taskId) => {
            await window.fmc.cancelTask(taskId);
          }}
        />
      );
    }
    if (popoutInfo.kind === 'muse') {
      return (
        <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg-floating)]">
          <MuseChatView
            state={state}
            clis={clis}
            tunnelStatus={tunnelStatus}
            workflowStatus={workflowStatus}
            isPopout
            threadId={popoutInfo.threadId || MAIN_MUSE_THREAD_ID}
            onOpenSystemLogs={() => setShowSystemLogs(true)}
            onChangePermission={async (level: PermissionLevel) => {
              const next = await window.fmc.setPermissionLevel(level);
              setState(next);
            }}
            onCopyBrief={handleCopyBrief}
            copiedBrief={copiedBrief}
            onNavigateBridge={() => {}}
            onNavigateClis={() => {}}
            onStateChange={(next) => setState(next)}
            onOpenOrgGroup={(grp) => openGroupPopoutWindow(grp)}
          />
          <MuseSystemLogsDrawer
            open={showSystemLogs}
            state={state}
            onClose={() => setShowSystemLogs(false)}
            onStateChange={(next) => setState(next)}
          />
        </div>
      );
    }
    return (
      <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg-floating)]">
        <GroupChatView
          groupId={activeOrgGroupId || popoutInfo.groupId}
          state={state}
          clis={clis}
          isPopout
          initialView={popoutInfo.initialView}
          tunnelStatus={tunnelStatus}
          workflowStatus={workflowStatus}
          onChangePermission={async (level: PermissionLevel) => {
            const next = await window.fmc.setPermissionLevel(level);
            setState(next);
          }}
          onCopyBrief={handleCopyBrief}
          copiedBrief={copiedBrief}
          onOpenSystemLogs={() => setShowSystemLogs(true)}
          onStateChange={(next) => setState(next)}
          onSelectGroup={(grp) => setActiveOrgGroupId(grp.id)}
          onOpenMemberProcess={openMemberProcessWindow}
          onPopoutGroup={openGroupPopoutWindow}
          onOpenDepartments={() => setShowDepartmentModal(true)}
        />
        <MuseSystemLogsDrawer
          open={showSystemLogs}
          state={state}
          onClose={() => setShowSystemLogs(false)}
          onStateChange={(next) => setState(next)}
        />
        <DepartmentModal
          open={showDepartmentModal}
          state={state}
          clis={clis}
          onClose={() => setShowDepartmentModal(false)}
          onStateChange={(next) => setState(next)}
          onOpenGroup={(grp) => setActiveOrgGroupId(grp.id)}
        />
      </div>
    );
  }

  const closeModalNode = showCloseModal ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-5 shadow-popover">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-[14px] font-semibold text-[var(--ink)]">关闭 MuseDeck</h3>
          <button
            onClick={() => setShowCloseModal(false)}
            className="rounded-lg p-1 text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-2 text-[12.5px]">
          <button
            type="button"
            onClick={() => setCloseChoice('tray')}
            className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors ${
              closeChoice === 'tray'
                ? 'border-[var(--line)] bg-[var(--bg-subtle)]'
                : 'border-[var(--line)] hover:bg-[var(--bg-subtle)]'
            }`}
          >
            <Minimize2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ink)]" />
            <div>
              <div className="font-medium text-[var(--ink)]">最小化到系统托盘</div>
              <p className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                后台保持本地 API、手机直连 (/m) 与 Tailscale 永久域名在线，随时可从右下角托盘恢复窗口。
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setCloseChoice('quit')}
            className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors ${
              closeChoice === 'quit'
                ? 'border-[var(--line)] bg-[var(--bg-subtle)]'
                : 'border-[var(--line)] hover:bg-[var(--bg-subtle)]'
            }`}
          >
            <Power className="mt-0.5 h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
            <div>
              <div className="font-medium text-[var(--ink)]">完全退出程序</div>
              <p className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                关闭主窗口并彻底停止本地 API、手机直连及内嵌隧道进程。
              </p>
            </div>
          </button>
        </div>

        <label className="mt-4 flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={rememberClose}
            onChange={(e) => setRememberClose(e.target.checked)}
            className="accent-[#18181b]"
          />
          总是如此，不再询问（可在「软件设置」中随时更改）
        </label>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setShowCloseModal(false)}
            className="rounded-xl border border-[var(--line)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => {
              setShowCloseModal(false);
              void window.fmc.performCloseAction(closeChoice, rememberClose);
            }}
            className="rounded-xl bg-[#18181b] px-4 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#27272a]"
          >
            确认
          </button>
        </div>
      </div>
    </div>
  ) : null;

  // First-run Onboarding Wizard (also mounts closeModalNode so clicking X works during onboarding!)
  if (!state.onboardingCompleted) {
    return (
      <>
        <OnboardingWizard
          state={state}
          clis={clis}
          scanning={scanning}
          onRescanClis={() => void rescanClis()}
          onSaveCliConfig={handleSaveCliConfig}
          onComplete={async () => {
            const next = await window.fmc.completeOnboarding();
            setState(next);
          }}
        />
        {closeModalNode}
      </>
    );
  }

  const enabledClis = clis.filter((c) => c.config.enabled);
  const q = searchQuery.trim().toLowerCase();
  const autoCompactMuse = leftWidth < 216;
  const sidebarLayout: 'classic' | 'activity' =
    state.settings?.sidebarLayout || sidebarLayoutLocal;
  const showMuseMascot = state.settings?.showMuseMascot !== false;
  const showExpandedMuseAvatar =
    showMuseMascot && (state.settings?.museDisplayMode || 'avatar') === 'avatar' && !autoCompactMuse;

  const handleStartResizeLeft = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftWidth;
    setDraggingLeft(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    let latestW = startW;
    const onMove = (ev: MouseEvent) => {
      latestW = Math.max(172, Math.min(380, Math.round(startW + (ev.clientX - startX))));
      setLeftWidth(latestW);
    };
    const onUp = () => {
      setDraggingLeft(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      try {
        window.localStorage.setItem('musedeck:left-sidebar-width', String(latestW));
      } catch {
        // ignore
      }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="md-desk-shell flex h-screen flex-col overflow-hidden select-none">
      {/* Kettu-style Frameless Transparent Top Drag Strip (with Windows titleBarOverlay safe pad) */}
      <div className={`${peekOpen || hasActiveOverlay ? "md-no-drag" : "md-drag-region"} flex h-[40px] shrink-0 items-center justify-between px-3 pr-[144px] text-[length:var(--ui-size)]`}>
        <div className="flex items-center gap-2 text-[var(--muted)]">
          <div ref={fmcMenuRef} className="relative md-no-drag z-50">
            <button
              onClick={() => setShowFmcMenu((v) => !v)}
              className="flex items-center gap-2 rounded-xl px-1.5 py-1 text-[14.5px] font-bold tracking-tight text-[var(--ink)] transition-colors hover:bg-[var(--bg-subtle)]"
              title="切换 Muse 形象展示 / 精简模式"
            >
              <img
                src={appIconUrl}
                alt="MuseDeck"
                className="h-6 w-6 shrink-0 rounded-lg object-cover shadow-2xs"
              />
              <span>MuseDeck</span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-[var(--muted)] transition-transform ${
                  showFmcMenu ? 'rotate-180' : ''
                }`}
              />
            </button>

            {showFmcMenu && (
              <div className="absolute top-full left-0 z-50 mt-1.5 w-52 overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-1.5 text-[12.5px] shadow-popover">
                <button
                  onClick={() => void handleToggleMuseDisplayMode()}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[var(--ink)] transition-colors hover:bg-[var(--bg-subtle)]"
                >
                  {(state.settings?.museDisplayMode || 'avatar') === 'avatar' ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5 text-[var(--muted)]" />
                      <span>收回 Muse 形象（精简）</span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5 text-[var(--muted)]" />
                      <span>展开 Muse 虚拟形象</span>
                    </>
                  )}
                </button>
                <button
                  onClick={() => void handleRefreshMuseAvatar()}
                  disabled={refreshingAvatar}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[var(--ink)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 text-[var(--muted)] ${refreshingAvatar ? 'animate-spin' : ''}`} />
                  <span>{refreshingAvatar ? '正在读取形象...' : '刷新 Muse 账号形象'}</span>
                </button>
                <div className="my-1 border-t border-[var(--line)]" />
                <button
                  onClick={() => {
                    setShowFmcMenu(false);
                    switchTab('settings');
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                >
                  <Settings className="h-3.5 w-3.5 text-[var(--muted)]" />
                  <span>软件设置</span>
                </button>
              </div>
            )}
          </div>

          {splitPanes.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10.5px] font-medium text-indigo-700">
              <Columns2 className="h-3 w-3" />
              {splitPanes.length + 1} 窗格分屏（Ctrl+1..{splitPanes.length + 1}）
            </span>
          )}
        </div>
        <div className="md-no-drag flex items-center gap-1">
          {!rail && <>
            <button
              onClick={() => {
                setShowSearch((v) => !v);
                if (showSearch) setSearchQuery('');
              }}
              className={`rounded-lg p-1.5 transition-colors ${
                showSearch
                  ? 'bg-[var(--bg-floating)] text-[var(--ink)] shadow-2xs ring-1 ring-[var(--line)]'
                  : 'text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]'
              }`}
              title="搜索项目或 CLI 会话"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
            <button className="rounded-lg p-1.5 hover:bg-indigo-50" title="收起侧栏" onClick={toggleRail}><PanelLeft size={15}/></button>
          </>}
          {splitPanes.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setSplitPanes([]);
                setFocusedPaneIdx(0);
              }}
              className="rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
              title="关闭所有分屏，恢复单窗格"
            >
              恢复单屏
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowCommandPalette(true)}
            className="hidden items-center gap-1.5 rounded-lg border border-transparent px-2 py-1 text-[11px] text-[var(--muted)] transition-colors hover:border-[var(--line)] hover:bg-[var(--bg-floating)] hover:text-[var(--ink)] sm:inline-flex"
            title="打开全局命令面板 (Ctrl+K)"
          >
            <Search className="h-3 w-3" />
            <span>搜索 / 指令</span>
            <kbd className="rounded bg-[var(--bg-subtle)] px-1 font-mono text-[9.5px]">Ctrl+K</kbd>
          </button>
          <button
            type="button"
            onClick={() => {
              const order: ThemeMode[] = ['light', 'dark', 'system'];
              const next = order[(order.indexOf(themeModeUi) + 1) % order.length];
              setThemeModeUi(next);
              setSavedThemeMode(next, true);
              void window.fmc?.updateSettings?.({ themeMode: next });
            }}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
            title={`当前外观：${themeModeUi === 'dark' ? '深色' : themeModeUi === 'light' ? '浅色' : '跟随系统'}（点击切换）`}
          >
            {themeModeUi === 'dark' ? (
              <Moon className="h-3.5 w-3.5" />
            ) : themeModeUi === 'light' ? (
              <Sun className="h-3.5 w-3.5" />
            ) : (
              <Monitor className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 gap-2 px-2 pb-2">
      {/* Resizable Left Sidebar — Kettu Desk + Activity Bar / Classic + Hover Peek */}
      {!rail && sidebarLayout === 'activity' && (
        <aside
          aria-label="活动导航栏"
          className="md-rail rounded-xl !w-[46px] !px-1.5 !py-2"
        >
          {([
            ['new', '新建会话 (Ctrl+N)', SquarePen],
            ['inbox', '总览 / 收件箱', Inbox],
            ['muse', 'Muse 总管', Sparkles],
            ['market', '工作流市场', Store]
          ] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              title={label}
              aria-pressed={activeTab === key}
              onClick={() => (key === 'new' ? openNewSession(null) : switchTab(key))}
              className="relative"
            >
              <Icon size={17} />
              {key === 'inbox' && inbox.queue.length > 0 && (
                <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-orange-400" />
              )}
            </button>
          ))}
          <div className="mt-auto flex flex-col items-center gap-1.5">
            {([
              ['clis', 'CLI 员工管理', Terminal],
              ['bridge', '手机远程 (/m)', Radio]
            ] as const).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                title={label}
                aria-pressed={activeTab === key}
                onClick={() => switchTab(key)}
              >
                <Icon size={17} />
              </button>
            ))}
            <button
              type="button"
              title="系统运维日志"
              onClick={() => setShowSystemLogs(true)}
              className="relative"
            >
              <ScrollText size={17} />
              {(state.muse.unreadSystemAlertCount || 0) > 0 && (
                <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-red-500" />
              )}
            </button>
            <button
              type="button"
              title="软件设置（含界面风格与 Muse 形象开关）"
              aria-pressed={activeTab === 'settings'}
              onClick={() => switchTab('settings')}
              className="relative"
            >
              <Settings2 size={17} />
              {availableUpdate?.hasUpdate && (
                <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-emerald-500" />
              )}
            </button>
          </div>
        </aside>
      )}
      {rail && (
        <aside
          className="md-rail rounded-xl"
          onMouseEnter={schedulePeekOpen}
          onMouseLeave={schedulePeekClose}
        >
          <button title="展开侧栏（悬停可偷看）" onClick={toggleRail}><PanelLeft size={18}/></button>
          <button title="新建会话 (Ctrl+N)" aria-pressed={activeTab==='new'} onClick={()=>openNewSession(null)}><SquarePen size={18}/></button>
          <button title="搜索" onClick={()=>setShowCommandPalette(true)}><Search size={18}/></button>
          {([['inbox','收件箱',Inbox],['muse','Muse',Sparkles],['market','工作流市场',Store],['group','项目',FolderKanban],['clis','智能体',Terminal],['bridge','远程连接',Radio],['settings','设置',Settings2]] as const).map(([key,label,Icon])=>
            <button key={key} title={label} aria-pressed={activeTab===key} onClick={()=>{if(key==='group'){toggleRail();return}switchTab(key)}}><Icon size={18}/></button>)}
        </aside>
      )}
      <aside
        style={{
          width: leftWidth,
          display: rail && !peekOpen ? 'none' : undefined
        }}
        data-compact={leftWidth<250}
        data-sidebar=""
        onMouseEnter={() => {
          if (rail && peekCloseTimer.current) {
            window.clearTimeout(peekCloseTimer.current);
            peekCloseTimer.current = null;
          }
        }}
        onMouseLeave={() => {
          if (rail && !hasActiveOverlay) schedulePeekClose();
        }}
        className={
          rail && peekOpen
            ? 'md-peek-sheet absolute top-0 bottom-2 left-[66px] z-40 flex shrink-0 flex-col overflow-hidden'
            : 'relative flex shrink-0 flex-col'
        }
      >
        {/* Kettu-style Multi-Host Selector ("全部电脑 / 本机 / 远程主机") */}
        <div className="px-2.5 pt-1.5">
          <div className="flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-floating)]/80 px-2 py-1 text-[12px]">
            <Server className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <select
              value={selectedHostFilter}
              onChange={(e) => setSelectedHostFilter(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-[12px] font-medium text-[var(--text-primary)] outline-none"
              title="切换查看本机或远程已配对电脑"
            >
              <option value="all">
                全部电脑{peers.length > 0 ? ` (${peers.filter((p) => p.online).length + 1}/${peers.length + 1})` : ''}
              </option>
              <option value="local">仅本机</option>
              {peers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.online ? '🟢 ' : '⚪ '}
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setPeerModalState({ open: true, tab: peers.length > 0 ? 'list' : 'add' })}
              className="shrink-0 rounded-lg px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--tint)]"
              title="管理多电脑互联与跨机派单"
            >
              {peers.length > 0 ? '管理' : '+ 互联'}
            </button>
          </div>
        </div>

        {/* Top-Left Muse Living Card (always anchored at top-left, collapsible via settings or narrow width) */}
        <div className="px-2.5 pt-2 pb-1.5">
          {showExpandedMuseAvatar ? (
            <div
              onClick={() => switchTab('muse')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') switchTab('muse');
              }}
              className={`group relative flex w-full cursor-pointer items-center gap-3 overflow-hidden rounded-2xl border px-3 py-2.5 transition-all duration-150 ${
                activeTab === 'muse'
                  ? 'border-[var(--accent)]/40 bg-[var(--bg-floating)] shadow-sm'
                  : 'border-[var(--border-default)] bg-[var(--bg-floating)] hover:border-[var(--border-strong)]'
              }`}
              title="点击进入 Muse 总管对话"
            >
              <div className="relative h-11 w-11 shrink-0">
                <div
                  className={`flex h-full w-full items-center justify-center overflow-hidden rounded-full border-2 bg-[var(--bg-subtle)] shadow-sm transition-all ${
                    museLive.hasPendingPermission
                      ? 'border-amber-400 ring-2 ring-amber-400/20'
                      : museLive.isBusy
                        ? 'border-emerald-400 ring-2 ring-emerald-400/20 animate-pulse'
                        : 'border-[var(--border-default)]'
                  }`}
                >
                  {(museLive.avatarUrl || state.muse.avatarUrl) ? (
                    (museLive.avatarKind || state.muse.avatarKind) === 'video' ? (
                      <video
                        key={museLive.avatarUrl || state.muse.avatarUrl}
                        src={museLive.avatarUrl || state.muse.avatarUrl}
                        autoPlay
                        loop
                        muted
                        playsInline
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <img
                        src={museLive.avatarUrl || state.muse.avatarUrl}
                        alt="Muse"
                        className="h-full w-full object-cover"
                      />
                    )
                  ) : (
                    <Sparkles className="h-5 w-5 text-[var(--accent)]" />
                  )}
                </div>
                <button
                  type="button"
                  onClick={(e) => void handleRefreshMuseAvatar(e)}
                  disabled={refreshingAvatar}
                  className="absolute -right-1 -bottom-1 flex h-5 w-5 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--bg-floating)] text-[var(--muted)] opacity-0 shadow-xs transition-opacity hover:text-[var(--ink)] group-hover:opacity-100"
                  title="重新从已登录 Muse 页面读取形象"
                >
                  <RefreshCw className={`h-2.5 w-2.5 ${refreshingAvatar ? 'animate-spin' : ''}`} />
                </button>
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">Muse 总管</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void window.fmc.openPopoutWindow({ kind: 'muse', title: 'Muse 总管 — MuseDeck' });
                    }}
                    className="rounded-md p-1 text-[var(--muted)] opacity-0 transition-opacity hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] group-hover:opacity-100"
                    title="独立窗口打开 Muse 总管"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </button>
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      museLive.hasPendingPermission
                        ? 'animate-pulse bg-amber-500'
                        : museLive.isBusy
                          ? 'animate-pulse bg-emerald-500'
                          : tunnelStatus.state === 'running'
                            ? 'bg-emerald-500'
                            : 'bg-[var(--text-muted)]'
                    }`}
                  />
                  <span className="truncate">
                    {museLive.statusText || (tunnelStatus.state === 'running' ? '在线值守' : '点击对话')}
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => switchTab('muse')}
              className={`flex h-9 w-full items-center justify-between gap-2 rounded-xl border px-2.5 text-[12.5px] transition-all ${
                activeTab === 'muse'
                  ? 'border-[var(--accent)]/40 bg-[var(--bg-floating)] font-semibold text-[var(--text-primary)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-floating)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
              }`}
              title="点击进入 Muse 总管对话"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <span className="truncate">Muse 总管</span>
              </span>
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  museLive.isBusy
                    ? 'animate-pulse bg-emerald-500'
                    : tunnelStatus.state === 'running'
                      ? 'bg-emerald-500'
                      : 'bg-[var(--border-strong)]'
                }`}
              />
            </button>
          )}
        </div>

        {sidebarLayout === 'classic' && (
          <div className="px-2.5 pt-0.5 pb-1 space-y-0.5">
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] aria-pressed:bg-[var(--tint)] aria-pressed:text-[var(--accent)]"
              aria-pressed={activeTab === 'new'}
              onClick={() => openNewSession(null)}
            >
              <SquarePen size={15} />
              <span>新建会话</span>
              <kbd className="ml-auto font-mono text-[10px] text-[var(--text-muted)]">Ctrl+N</kbd>
            </button>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] aria-pressed:bg-[var(--tint)] aria-pressed:text-[var(--accent)]"
              aria-pressed={activeTab === 'inbox'}
              onClick={() => switchTab('inbox')}
            >
              <Inbox size={15} />
              <span>总览 / 收件箱</span>
              <span className="ml-auto flex items-center gap-1 tabular-nums">
                {inbox.queue.length > 0 && (
                  <span
                    className={
                      inbox.signal().waiting
                        ? 'rounded-full bg-orange-400 px-1.5 text-[11px] font-semibold text-orange-950'
                        : 'rounded-full bg-red-500 px-1.5 text-[11px] font-semibold text-white'
                    }
                  >
                    {inbox.queue.length}
                  </span>
                )}
              </span>
            </button>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] aria-pressed:bg-[var(--tint)] aria-pressed:text-[var(--accent)]"
              aria-pressed={activeTab === 'market'}
              onClick={() => switchTab('market')}
            >
              <Store size={15} />
              <span>工作流市场</span>
            </button>
          </div>
        )}
        {/* Optional Quick Search Input */}
        {showSearch && (
          <div className="px-3 pb-2">
            <input
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选项目群、部门或私聊..."
              className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[12px] text-[var(--ink)] placeholder-[#94a3b8] shadow-2xs outline-none focus:border-[var(--line)]"
            />
          </div>
        )}

        {/* Scrollable Middle: Unified 3 Sections — 项目群 / 部门群 / 私聊 */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden px-2.5 pb-3 space-y-4">
          {(() => {
            const allGroups = state.orgGroups || [];
            const allOrgMembers = state.orgMembers || [];
            const orgMessages = state.orgMessages || [];
            const matchesQuery = (g: OrgChatGroup) =>
              !q ||
              g.name.toLowerCase().includes(q) ||
              (g.description || '').toLowerCase().includes(q) ||
              (g.lastMessagePreview || '').toLowerCase().includes(q);

            const activeProject = allGroups.find(g=>g.kind==='project' && g.id===activeOrgGroupId && g.projectId!=='proj-default');
            const gap = activeProject && domains.find(d=>d.match.test([activeProject.name,activeProject.description].join(' ')) &&
              !(state.orgDepartments||[]).some(dept=>dept.name===d.name));
            // 1. Project Groups (hide redundant proj-default / 公司大群 since Muse 总管 is already the global HQ)
            const projectGroups = allGroups
              .filter(
                (g) =>
                  g.kind === 'project' &&
                  g.projectId !== 'proj-default' &&
                  g.id !== 'ogrp-proj-default' &&
                  matchesQuery(g) &&
                  (!!marks[g.projectId || '']?.archive === archived || !!q)
              )
              .sort((a, b) => {
                const rank=(g:OrgChatGroup)=>marks[g.projectId||'']?.pin?2:marks[g.projectId||'']?.star?1:0;
                if(rank(a)!==rank(b))return rank(b)-rank(a);
                return (b.lastMessageAt || '').localeCompare(a.lastMessageAt || '');
              });

            // 3. Direct Messages (ONLY shown if user actually sent/has messages, or currently selected)
            const dmGroups = allGroups
              .filter((g) => {
                if (g.kind !== 'member_dm' || !allOrgMembers.some(m=>m.kind==='cli' && g.memberIds.includes(m.id))) return false;
                if (!matchesQuery(g)) return false;
                const hasMsgs = orgMessages.some((m) => m.groupId === g.id);
                return hasMsgs || (activeTab === 'group' && activeOrgGroupId === g.id);
              })
              .sort((a, b) => (b.lastMessageAt || '').localeCompare(a.lastMessageAt || ''));

            const groupSignal = (grp: OrgChatGroup) => {
              const seen = marks[grp.projectId || '']?.seen;
              const binding = state.muse.threads?.[getProjectMuseThreadId(grp.id)];
              const unread = activeTab === 'group' && activeOrgGroupId === grp.id ? 0 :
                (binding?.unreadCount || Number(Boolean(seen && grp.lastMessageAt > seen)));
              const busy = allOrgMembers.filter(m => grp.memberIds.includes(m.id) && m.kind === 'cli' && m.status === 'busy').length;
              const signal = inbox.signal(grp.id);
              return { ...signal, running: Math.max(signal.running, busy), unread,
                error: signal.error + Number(Boolean(grp.supervision?.attention || binding?.lastError)) };
            };
            const renderGroupRow = (grp: OrgChatGroup) => {
              const isSel = activeTab === 'group' && activeOrgGroupId === grp.id;
              const isHq = grp.projectId === 'proj-default';
              const gMembers = grp.memberIds
                .map((id) => allOrgMembers.find((m) => m.id === id))
                .filter((x): x is OrgMember => Boolean(x));
              const cliMembers = gMembers.filter((m) => m.kind === 'cli');

              const linkedProject = grp.projectId
                ? state.projects.find((p) => p.id === grp.projectId)
                : undefined;
              const accentBar =
                grp.kind === 'department'
                  ? 'bg-violet-600'
                  : grp.kind === 'member_dm'
                    ? 'bg-emerald-600'
                    : 'bg-[#0f172a]';

              return (
                <div
                  key={grp.id}
                  data-glide aria-pressed={isSel}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(
                      'application/x-musedeck-pane',
                      JSON.stringify({ id: `group:${grp.id}`, kind: 'group', groupId: grp.id, label: grp.name })
                    );
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  onContextMenu={(e) => {
                    if (!linkedProject) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setProjectMenu({
                      projectId: linkedProject.id,
                      x: Math.min(e.clientX, window.innerWidth - 210),
                      y: Math.max(4, Math.min(e.clientY, window.innerHeight - 360))
                    });
                  }}
                  className={`group/item relative flex w-full min-w-0 overflow-hidden items-center gap-1.5 rounded-xl px-2 py-2 transition-all duration-150 ${
                    grp.kind === 'project'
                      ? (isSel ? 'font-semibold text-[var(--accent)]' : 'text-[var(--ink)]')
                      : isSel ? 'font-semibold shadow-row' : 'hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  {isSel && (
                    <span className={`absolute top-2 bottom-2 left-0 w-[3px] rounded-r-full ${accentBar}`} />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setActiveOrgGroupId(grp.id);
                      switchTab('group');
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    title={`${grp.name}${grp.description ? `\n${grp.description}` : ''}${
                      grp.lastMessagePreview ? `\n${grp.lastMessagePreview}` : ''
                    }${linkedProject ? '\n（右键可管理项目目录/CLI/导入会话）' : ''}`}
                  >
                    {grp.kind === 'member_dm' ? (
                      <OrgMemberAvatar
                        member={cliMembers[0]}
                        muse={state.muse}
                        clis={clis}
                        size="sm"
                      />
                    ) : (
                        grp.kind==='project' ? <span className="md-project-icon shrink-0" style={{color:['#6559cd','#108578','#ba7728','#3d78c2'][Array.from(grp.id).reduce((n,c)=>n+c.charCodeAt(0),0)%4]}}>{marks[grp.projectId||'']?.icon||<FolderKanban size={17}/>}</span> : <OrgGroupMosaicAvatar members={gMembers} muse={state.muse} clis={clis} size="sm" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-[13.5px] leading-snug">{marks[grp.projectId||'']?.pin?'↟ ':''}{marks[grp.projectId||'']?.star?'★ ':''}{grp.name}</span>
                          <SessionIndicator signals={[groupSignal(grp)]}/>
                        {isHq ? (
                          <span className="shrink-0 rounded-md bg-gradient-to-r from-[#1e293b] to-[#0f172a] px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-200 shadow-2xs">
                            公司大群
                          </span>
                        ) : grp.kind === 'department' ? (
                          <span className="shrink-0 rounded-md bg-violet-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-violet-700 ring-1 ring-violet-200/60 tabular-nums">
                            {cliMembers.length}人
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 truncate text-[10.5px] font-normal text-[var(--muted)]">
                        {grp.lastMessagePreview || `${cliMembers.length} 位 CLI 成员`}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openInSplitPane({
                        id: `group:${grp.id}`,
                        kind: 'group',
                        groupId: grp.id,
                        label: grp.name
                      });
                    }}
                    className="hidden shrink-0 rounded-lg p-1 text-[var(--muted)] transition-all hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] group-hover/item:inline-flex"
                    title="在右侧分屏并排打开（最多 4 窗格）"
                  >
                    <Columns2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openGroupPopoutWindow(grp);
                    }}
                    className="hidden shrink-0 rounded-lg p-1 text-[var(--muted)] transition-all hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] group-hover/item:inline-flex"
                    title="在独立窗口中打开（可多群并排查看联动）"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            };

            return (
              <>
                {/* Section 1: 项目群 */}
                {(selectedHostFilter === 'all' || selectedHostFilter === 'local') && (
                <div className="mt-1">
                  <div className="mb-1.5 flex items-center justify-between px-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[var(--muted)]">
                      <FolderKanban className="h-3 w-3 text-indigo-500" />
                      <button aria-expanded={!projectsFolded} onClick={() => setProjectsFolded(!projectsFolded)}>项目群 {projectsFolded ? '›' : '⌄'}</button>
                      {projectsFolded && <SessionIndicator signals={projectGroups.map(groupSignal)}/>}
                      <span className="rounded bg-[var(--bg-subtle)] px-1 text-[9.5px] font-semibold text-[var(--text-secondary)] tabular-nums">
                        {projectGroups.length}
                      </span>
                    </span>
                    <div className="flex items-center gap-0.5">
                      <button
                        onClick={() => void openScanSessionsModal(undefined)}
                        className="rounded-lg p-1 text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                        title="导入本地项目 / 外部 CLI·GUI 会话并构建完整项目知识库"
                      >
                        <History className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => setShowNewProj(true)}
                        className="rounded-lg p-1 text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                        title="新建项目群"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  {!projectsFolded && <div className="relative grid grid-cols-1 gap-1 min-w-0"><GlideHighlight/>{projectGroups.map(renderGroupRow)}</div>}
                  {(archived||Object.values(marks).some(m=>m.archive)) && <button className="px-3 py-2 text-xs text-[var(--muted)]" onClick={()=>setArchived(!archived)}>{archived?'返回项目列表':'查看已归档项目'}</button>}
                </div>
                )}

                {/* Remote Paired Hosts Section (Kettu multi-computer view) */}
                {peers
                  .filter((p) => selectedHostFilter === 'all' || selectedHostFilter === p.id)
                  .map((peer) => (
                    <section key={peer.id} className="space-y-1">
                      <div className="flex items-center justify-between gap-1.5 px-2">
                        <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              peer.online ? 'bg-emerald-500' : 'bg-[var(--border-strong)]'
                            }`}
                          />
                          <span className="truncate">{peer.name}</span>
                          {peer.online && peer.latencyMs !== undefined && (
                            <span className="shrink-0 text-[9.5px] font-normal text-[var(--text-muted)] tabular-nums">
                              {peer.latencyMs}ms
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setPeerModalState({ open: true, tab: peer.online ? 'dispatch' : 'list', hostId: peer.id })
                          }
                          className="shrink-0 text-[10.5px] font-medium text-[var(--accent)] hover:underline"
                        >
                          {peer.online ? '远程派单' : '离线'}
                        </button>
                      </div>
                      {peer.summary && peer.summary.groups.length > 0 ? (
                        <div className="space-y-0.5">
                          {peer.summary.groups.slice(0, 6).map((rg) => (
                            <button
                              key={rg.id}
                              type="button"
                              onClick={() =>
                                setPeerModalState({
                                  open: true,
                                  tab: 'dispatch',
                                  hostId: peer.id,
                                  groupId: rg.id
                                })
                              }
                              className="flex w-full min-w-0 items-center gap-2 rounded-xl px-2 py-1.5 text-left text-[12px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                              title={`点击向远程电脑「${peer.name}」的项目群《${rg.name}》派发任务`}
                            >
                              <FolderKanban className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                              <span className="min-w-0 flex-1 truncate">{rg.name}</span>
                              <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                                {rg.memberCount}人
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="px-2.5 py-1 text-[11px] text-[var(--text-muted)]">
                          {peer.online
                            ? `已就绪 · ${peer.summary?.clis.map((c) => c.id).join(', ') || '点击远程派单'}`
                            : peer.lastError || '当前离线'}
                        </div>
                      )}
                    </section>
                  ))}

                <section>
                  <div className="flex items-center gap-2 px-2 pb-1 text-xs font-semibold text-slate-500">
                    <Building2 size={14}/> 部门与员工
                    <button className="ml-auto text-indigo-600" onClick={()=>setShowDepartmentModal(true)}>规划与管理</button>
                  </div>
                  {!(state.orgDepartments||[]).length&&<button className="my-1 w-full rounded-xl border border-dashed border-indigo-200 p-2 text-xs text-indigo-600" onClick={()=>setShowDepartmentModal(true)}>让 Muse 建议初始部门</button>}
                  {gap && !!state.orgDepartments?.length && <button
                    className="mb-1 w-full rounded-lg bg-indigo-50 px-2 py-1.5 text-left text-xs text-indigo-700"
                    onClick={()=>setShowDepartmentModal(true)}>项目建议 · 评估增设{gap.name}</button>}
                  <DepartmentTree state={state} query={q} edit={()=>setShowDepartmentModal(true)} chat={async m=>{
                    const r=await window.fmc.orgOpenMemberDm(m.id);setState(r.state);setActiveOrgGroupId(r.group.id);switchTab('group');
                  }}/>
                </section>

                {/* Section 3: 私聊 */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between px-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[var(--muted)]">
                      <MessageSquare className="h-3 w-3 text-emerald-500" />
                      <span>私聊</span>
                      {dmGroups.length > 0 && (
                        <span className="rounded bg-[var(--bg-subtle)] px-1 text-[9.5px] font-semibold text-[var(--text-secondary)] tabular-nums">
                          {dmGroups.length}
                        </span>
                      )}
                    </span>
                  </div>
                  {dmGroups.length === 0 ? (
                    <div className="rounded-xl px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--muted)]">
                      在通讯录点击员工即可私聊
                    </div>
                  ) : (
                    <div className="space-y-1">{dmGroups.map(renderGroupRow)}</div>
                  )}
                </div>
              </>
            );
          })()}
        </div>

        {/* Bottom Compact Utility Bar (only rendered when needed: alerts, keep-awake, or classic icon bar) */}
        {(sidebarLayout === 'classic' || systemHealth?.warningText || systemHealth?.keepAwakeActive) && (
        <div className="space-y-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-desk)] px-2.5 py-2">
          {systemHealth?.warningText && (
            <div
              className="rounded-xl border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2.5 py-1.5 text-[10.5px] font-medium text-[var(--warn-ink)]"
              title="主机资源告警"
            >
              ⚠️ {systemHealth.warningText}
            </div>
          )}

          {sidebarLayout === 'activity' && systemHealth?.keepAwakeActive && (
            <div className="flex items-center justify-between px-0.5 text-[10.5px] text-[var(--text-muted)]">
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                title={systemHealth.keepAwakeReason}
              >
                <ShieldCheck className="h-3 w-3" />
                防休眠值守中
              </span>
            </div>
          )}

          {/* Classic mode: ultra-compact single-row utility icon footer (Activity Bar already has these on the far-left rail!) */}
          {sidebarLayout === 'classic' && (
            <div className="flex items-center justify-between gap-1 px-0.5">
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => switchTab('clis')}
                  className={`rounded-lg p-1.5 transition-colors ${
                    activeTab === 'clis'
                      ? 'bg-[var(--tint)] text-[var(--accent)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                  title={`智能体管理（${enabledClis.length} 个已启用）`}
                >
                  <Terminal className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => switchTab('bridge')}
                  className={`rounded-lg p-1.5 transition-colors ${
                    activeTab === 'bridge'
                      ? 'bg-[var(--tint)] text-[var(--accent)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                  title="手机与远程连接 (/m)"
                >
                  <Radio className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowSystemLogs(true)}
                  className="relative rounded-lg p-1.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                  title="系统运维日志"
                >
                  <ScrollText className="h-4 w-4" />
                  {(state.muse.unreadSystemAlertCount || 0) > 0 && (
                    <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-red-500" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => switchTab('settings')}
                  className={`relative rounded-lg p-1.5 transition-colors ${
                    activeTab === 'settings'
                      ? 'bg-[var(--tint)] text-[var(--accent)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                  title="软件设置（含外观、双栏切换与 Muse 形象）"
                >
                  <Settings className="h-4 w-4" />
                  {availableUpdate?.hasUpdate && (
                    <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  )}
                </button>
              </div>
              {systemHealth?.keepAwakeActive && (
                <span
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-700 dark:text-emerald-300"
                  title={systemHealth.keepAwakeReason}
                >
                  <ShieldCheck className="h-2.5 w-2.5" />
                  防休眠
                </span>
              )}
            </div>
          )}
        </div>
        )}

        {/* Left Sidebar Drag-Resize Handle */}
        <div
          onMouseDown={handleStartResizeLeft}
          onDoubleClick={() => {
            setLeftWidth(256);
            try {
              window.localStorage.setItem('musedeck:left-sidebar-width', '256');
            } catch {
              // ignore
            }
          }}
          className={`absolute top-0 -right-[3px] z-30 h-full w-[6px] cursor-col-resize transition-colors ${
            draggingLeft ? 'bg-[#18181b]/20' : 'hover:bg-[#18181b]/15'
          }`}
          title="左右拖拽调整侧栏宽度（双击恢复默认；拉窄自动收纳 Muse 动态形象）"
        />
      </aside>

      {/* Main Content Area — Desk + Sheet Multi-Pane Workspace (1..4 Panes) */}
      <div
        className="relative flex min-w-0 flex-1 overflow-hidden"
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer?.types || []).includes('application/x-musedeck-pane')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            if (!paneDropHover) setPaneDropHover(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setPaneDropHover(false);
        }}
        onDrop={(e) => {
          const raw = e.dataTransfer?.getData('application/x-musedeck-pane');
          setPaneDropHover(false);
          if (!raw) return;
          e.preventDefault();
          try {
            const parsed = JSON.parse(raw) as { id: string; kind: 'muse' | 'group'; groupId?: string; label: string };
            if (parsed?.id) openInSplitPane(parsed);
          } catch {
            // ignore
          }
        }}
      >
        {paneDropHover && (
          <div className="pointer-events-none absolute inset-1 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-indigo-400 bg-indigo-50/75 backdrop-blur-[1px]">
            <div className="rounded-xl bg-[var(--bg-floating)] px-4 py-2.5 text-[13px] font-semibold text-indigo-950 shadow-sm">
              松开即可并排分屏打开（当前 {splitPanes.length + 1} / 4 窗格）
            </div>
          </div>
        )}
      <main
        style={{flex:paneLayout.widths[0]+' 1 0%'}}
        data-pane-active={focusedPaneIdx===0}
        onFocusCapture={()=>setFocusedPaneIdx(0)}
        onMouseDown={() => setFocusedPaneIdx(0)}
        className={`md-sheet flex min-w-0 flex-1 flex-col overflow-hidden ${
          splitPanes.length > 0 && focusedPaneIdx === 0 ? 'md-sheet-focused' : ''
        }`}
      >
        {(() => {
          const badMembers = (state.orgMembers || []).filter(
            (m) => m.kind === 'cli' && m.availability?.state === 'unavailable'
          );
          const healthSig = badMembers
            .map((m) => `${m.id}:${m.availability?.reasonCode || ''}`)
            .sort()
            .join('|');
          if (badMembers.length === 0 || (healthSig && dismissedHealthSig === healthSig)) return null;
          const disabledMembers = badMembers.filter((m) => m.availability?.reasonCode === 'cli_disabled');
          const allDisabledCli = disabledMembers.length === badMembers.length;
          const autoFixable = badMembers.filter(
            (m) => m.availability?.suggestedCliId && m.availability?.suggestedModel
          );
          return (
            <div
              data-testid="member-health-banner"
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/90 px-4 py-2 text-[12px] text-amber-950"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-slate-500" />
                <span className="truncate">
                  {allDisabledCli ? (
                    <>
                      有 <strong>{disabledMembers.length} 位员工</strong> 绑定的 CLI 已停用（
                      {disabledMembers
                        .slice(0, 3)
                        .map((m) => m.nickname)
                        .join('、')}
                      {disabledMembers.length > 3 ? '等' : ''}），可一键归档移除或换到当前启用的 CLI。
                    </>
                  ) : (
                    <>
                      检测到 <strong>{badMembers.length} 位员工</strong> 绑定模型不可用（
                      {badMembers
                        .slice(0, 3)
                        .map((m) => m.nickname)
                        .join('、')}
                      {badMembers.length > 3 ? '等' : ''}），不再误显为工作红点。
                    </>
                  )}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {disabledMembers.length > 0 && (
                  <button
                    type="button"
                    disabled={repairingModels}
                    onClick={async () => {
                      setRepairingModels(true);
                      try {
                        let latestState = state;
                        const errs: string[] = [];
                        for (const m of disabledMembers) {
                          try {
                            latestState = await window.fmc.archiveEmployee(m.id, false);
                          } catch (e) {
                            errs.push(`${m.nickname}：${e instanceof Error ? e.message : String(e)}`);
                          }
                        }
                        setState(latestState);
                        if (errs.length > 0) window.alert(errs.join('\n'));
                      } finally {
                        setRepairingModels(false);
                      }
                    }}
                    className="rounded-lg border border-rose-200 bg-[var(--bg-floating)] px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                  >
                    归档移除 ({disabledMembers.length})
                  </button>
                )}
                {autoFixable.length > 0 && (
                  <button
                    type="button"
                    disabled={repairingModels}
                    onClick={async () => {
                      setRepairingModels(true);
                      try {
                        const res = await window.fmc.orgApplyMemberModelReplacements(
                          autoFixable.map((m) => ({
                            memberId: m.id,
                            cliId: m.availability!.suggestedCliId,
                            model: m.availability!.suggestedModel!
                          }))
                        );
                        setState(res.state);
                        if (res.errors?.length) {
                          window.alert(`部分员工未能替换：\n${res.errors.join('\n')}`);
                        }
                      } finally {
                        setRepairingModels(false);
                      }
                    }}
                    className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {repairingModels ? '处理中...' : `一键换为推荐模型 (${autoFixable.length})`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowDepartmentModal(true)}
                  className="rounded-lg border border-amber-300 bg-[var(--bg-floating)] px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100/60"
                >
                  逐个调整
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDismissedHealthSig(healthSig);
                    try {
                      window.localStorage.setItem('musedeck:dismissed-health-sig', healthSig);
                    } catch {
                      // ignore
                    }
                  }}
                  className="rounded-lg p-1 text-amber-700 hover:bg-amber-200/50"
                  title="忽略当前提醒（出现新异常时会再次提示）"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })()}
        {activeTab === 'new' && (
          <NewSessionHomeView
            currentPermission={state.permissionLevel}
            orgMembers={state.orgMembers || []}
            projectGroups={(state.orgGroups || []).filter(
              (g) => g.kind === 'project' && g.projectId !== 'proj-default' && g.id !== 'ogrp-proj-default'
            )}
            museLive={museLive}
            museConnected={tunnelStatus.state === 'running' || Boolean(state.muse.avatarUrl)}
            selectedTemplate={selectedMarketTemplate}
            resetSignal={newSessionResetSignal}
            onClearSelectedTemplate={() => setSelectedMarketTemplate(null)}
            onOpenMarket={(action) => {
              setMarketInitialAction(action || null);
              switchTab('market');
            }}
            onStartChat={async ({ prompt, executor, projectGroupId }) => {
              if (executor === 'muse') {
                const targetThreadId = projectGroupId
                  ? getProjectMuseThreadId(projectGroupId)
                  : MAIN_MUSE_THREAD_ID;
                switchTab('muse');
                setMuseThreadView({ id: targetThreadId });
                const sent = await window.fmc.sendMuseChat(prompt, undefined, { threadId: targetThreadId });
                return sent?.ok ? { ok: true } : { ok: false, error: sent?.message || '发送失败' };
              }
              const matchedMember = (state.orgMembers || []).find(
                (m) => m.kind === 'cli' && m.id === executor
              );
              if (!matchedMember) {
                return {
                  ok: false,
                  error: '未找到对应的本地 CLI 员工，已中止发送（绝不静默回退到云端或项目群）。'
                };
              }
              const dm = await window.fmc.orgOpenMemberDm(matchedMember.id);
              setState(dm.state);
              setActiveOrgGroupId(dm.group.id);
              switchTab('group');
              await window.fmc.orgSendGroupMessage({ groupId: dm.group.id, content: prompt });
              return { ok: true };
            }}
            onCreateWorkflowDraft={async ({ prompt, template, projectGroupId, permission }) => {
              // Strictly planOnly: either instantiate explicit template or invoke main-process AI/Template planner
              if (template) {
                const res = await window.fmc?.workflowMarketCreateDraft?.({
                  goal: prompt,
                  yaml: template.yaml,
                  templateId: template.id,
                  projectGroupId,
                  requestedPermission: permission
                });
                if (!res?.ok || !res.draft) {
                  return { ok: false, error: res?.error || '创建工作流草案失败' };
                }
                return { ok: true, draft: res.draft };
              }
              const planned = await window.fmc?.workflowMarketPlanWithAi?.({
                goal: prompt,
                forceAi: false,
                projectGroupId,
                requestedPermission: permission
              });
              if (!planned?.ok || !planned.draft) {
                return { ok: false, error: planned?.error || '智能规划工作流失败' };
              }
              return { ok: true, draft: planned.draft };
            }}
            onApproveWorkflowDraft={async (draft) => {
              const res = await window.fmc?.workflowMarketApproveDraft?.(
                draft.id,
                draft.projectGroupId,
                draft.revision
              );
              if (!res?.ok || !res.projectGroupId) {
                return { ok: false, error: res?.error || '批准启动工作流失败' };
              }
              if (res.state) setState(res.state);
              setActiveOrgGroupId(res.projectGroupId);
              switchTab('group');
              return { ok: true };
            }}
          />
        )}
        {activeTab === 'market' && (
          <WorkflowMarketView
            initialAction={marketInitialAction}
            onInitialActionHandled={() => setMarketInitialAction(null)}
            onOverlayChange={setMarketOverlayOpen}
            onUseTemplate={(tpl) => openNewSession(tpl)}
          />
        )}
        {activeTab === 'inbox' && <OverviewInboxView clis={clis} onState={setState} model={inbox} state={state} overlay={hasActiveOverlay}
          onOpen={id => { if (id) setActiveOrgGroupId(id); switchTab(id ? 'group' : 'muse'); }} />}
        {activeTab === 'muse' && (
          <MuseChatView
            state={state}
            clis={clis}
            tunnelStatus={tunnelStatus}
            workflowStatus={workflowStatus}
            threadId={museThreadView.id}
            initialViewMode={museThreadView.view}
            onBackToMainMuse={() => setMuseThreadView({ id: MAIN_MUSE_THREAD_ID })}
            onOpenSystemLogs={() => setShowSystemLogs(true)}
            onChangePermission={async (level: PermissionLevel) => {
              const next = await window.fmc.setPermissionLevel(level);
              setState(next);
            }}
            onCopyBrief={handleCopyBrief}
            copiedBrief={copiedBrief}
            onNavigateBridge={() => switchTab('bridge')}
            onNavigateClis={() => switchTab('clis')}
            onStateChange={(next) => setState(next)}
            onOpenOrgGroup={(grp: OrgChatGroup) => {
              setActiveOrgGroupId(grp.id);
              switchTab('group');
            }}
            onUseWorkflow={(tpl) => openNewSession(tpl)}
          />
        )}

        {activeTab === 'group' && (
          <GroupChatView
            groupId={activeOrgGroupId}
            state={state}
            clis={clis}
            tunnelStatus={tunnelStatus}
            workflowStatus={workflowStatus}
            onChangePermission={async (level: PermissionLevel) => {
              const next = await window.fmc.setPermissionLevel(level);
              setState(next);
            }}
            onCopyBrief={handleCopyBrief}
            copiedBrief={copiedBrief}
            onNavigateBridge={() => switchTab('bridge')}
            onNavigateClis={() => switchTab('clis')}
            onOpenSystemLogs={() => setShowSystemLogs(true)}
            onBackToMainMuse={() => {
              setMuseThreadView({ id: MAIN_MUSE_THREAD_ID });
              switchTab('muse');
            }}
            onStateChange={(next) => setState(next)}
            onSelectGroup={(grp) => {
              setActiveOrgGroupId(grp.id);
              switchTab('group');
            }}
            onOpenMemberProcess={openMemberProcessWindow}
            onPopoutGroup={openGroupPopoutWindow}
            onOpenDepartments={() => setShowDepartmentModal(true)}
          />
        )}

        {activeTab === 'clis' && (
          <CliManagerView
            clis={clis}
            scanning={scanning}
            userProfile={state.userProfile}
            activePresetId={state.activePresetId}
            cliPresets={state.cliPresets}
            onRescan={() => void rescanClis()}
            onSaveConfig={handleSaveCliConfig}
          />
        )}

        {activeTab === 'bridge' && <BridgeView state={state} />}

        {activeTab === 'settings' && (
          <SettingsView
            state={state}
            availableUpdate={availableUpdate}
            onUpdateDetected={(upd) => setAvailableUpdate(upd.hasUpdate ? upd : null)}
            onShowWhatsNew={async () => {
              const info = await window.fmc.getWhatsNew();
              setWhatsNewModal({ ...info, shouldShow: true });
            }}
            onUpdateSettings={async (patch) => {
              const next = await window.fmc.updateSettings(patch);
              setState(next);
            }}
            onUpdateControlApi={async (patch) => {
              const next = await window.fmc.updateControlApi(patch);
              setState(next);
            }}
            onUpdateWorkflowConfig={async (patch) => {
              const next = await window.fmc.updateWorkflowConfig(patch);
              setState(next);
            }}
          />
        )}
      </main>
      {splitPanes.map((pane, idx) => {
        const paneIdx = idx + 1;
        const isFocused = focusedPaneIdx === paneIdx;
        return (
          <React.Fragment key={pane.id}>
          <PaneDivider layout={paneLayout} index={idx}/>
          <section
            data-pane-active={isFocused}
            style={{flex:paneLayout.widths[paneIdx]+' 1 0%'}}
            onFocusCapture={()=>setFocusedPaneIdx(paneIdx)}
            onMouseDown={() => setFocusedPaneIdx(paneIdx)}
            className={`md-sheet flex min-w-0 flex-1 flex-col overflow-hidden ${
              isFocused ? 'md-sheet-focused' : ''
            }`}
          >
            <div className="flex h-8 shrink-0 items-center justify-between border-b border-[var(--line)] bg-[var(--bg-subtle)] px-3 text-[11.5px]">
              <span className="truncate font-semibold text-[var(--ink)]">
                <span className="mr-1.5 rounded bg-[var(--bg-subtle)] px-1 font-mono text-[10px] text-[var(--text-secondary)]">
                  {paneIdx + 1}
                </span>
                {pane.label}
              </span>
              <button
                type="button"
                onClick={() => closeSplitPane(pane.id)}
                className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                title="关闭此分屏窗格"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              {pane.kind === 'group' && pane.groupId ? (
                <GroupChatView
                  groupId={pane.groupId}
                  state={state}
                  clis={clis}
                  tunnelStatus={tunnelStatus}
                  workflowStatus={workflowStatus}
                  onChangePermission={async (level: PermissionLevel) => {
                    const next = await window.fmc.setPermissionLevel(level);
                    setState(next);
                  }}
                  onCopyBrief={handleCopyBrief}
                  copiedBrief={copiedBrief}
                  onNavigateBridge={() => switchTab('bridge')}
                  onNavigateClis={() => switchTab('clis')}
                  onOpenSystemLogs={() => setShowSystemLogs(true)}
                  onBackToMainMuse={() => {
                    setMuseThreadView({ id: MAIN_MUSE_THREAD_ID });
                    switchTab('muse');
                  }}
                  onStateChange={(next) => setState(next)}
                  onSelectGroup={(grp) => {
                    setActiveOrgGroupId(grp.id);
                    switchTab('group');
                  }}
                  onOpenMemberProcess={openMemberProcessWindow}
                  onPopoutGroup={openGroupPopoutWindow}
                  onOpenDepartments={() => setShowDepartmentModal(true)}
                />
              ) : (
                <MuseChatView
                  state={state}
                  clis={clis}
                  tunnelStatus={tunnelStatus}
                  workflowStatus={workflowStatus}
                  threadId={MAIN_MUSE_THREAD_ID}
                  onOpenSystemLogs={() => setShowSystemLogs(true)}
                  onChangePermission={async (level: PermissionLevel) => {
                    const next = await window.fmc.setPermissionLevel(level);
                    setState(next);
                  }}
                  onCopyBrief={handleCopyBrief}
                  copiedBrief={copiedBrief}
                  onNavigateBridge={() => switchTab('bridge')}
                  onNavigateClis={() => switchTab('clis')}
                  onStateChange={(next) => setState(next)}
                  onOpenOrgGroup={(grp: OrgChatGroup) => {
                    setActiveOrgGroupId(grp.id);
                    switchTab('group');
                  }}
                />
              )}
            </div>
          </section>
          </React.Fragment>
        );
      })}
      </div>
      </div>

      {/* Close Confirmation Modal (Minimize to Tray vs Quit + Remember Choice) */}
      {closeModalNode}

      {/* Post-Upgrade First Open "What's New" Concise Summary Modal */}
      {whatsNewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-[440px] rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-5 shadow-popover">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#18181b] text-white">
                  <Sparkles className="h-3.5 w-3.5" />
                </span>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-[14px] font-semibold text-[var(--ink)]">本次版本更新内容</h3>
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-800">
                      v{whatsNewModal.currentVersion}
                    </span>
                  </div>
                  <p className="text-[11.5px] text-[var(--muted)]">{whatsNewModal.title}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  const next = await window.fmc.ackWhatsNew();
                  setState(next);
                  setWhatsNewModal(null);
                }}
                className="rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <ul className="mt-4 space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] p-3.5 text-[12.5px] leading-relaxed text-[var(--ink)]">
              {whatsNewModal.highlights.map((line, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#18181b]" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={async () => {
                  const next = await window.fmc.ackWhatsNew();
                  setState(next);
                  setWhatsNewModal(null);
                }}
                className="rounded-xl bg-[#18181b] px-4 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#27272a]"
              >
                我知道了
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Startup Auto-Detected New Release Modal */}
      {showUpdateModal && availableUpdate?.hasUpdate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-[450px] rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-5 shadow-popover">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-[14px] font-semibold text-[var(--ink)]">
                    发现新版本 v{availableUpdate.latestVersion}
                  </h3>
                  <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--muted)]">
                    当前 v{availableUpdate.currentVersion}
                  </span>
                </div>
                <p className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                  {availableUpdate.releaseTitle || '已发布最新安装包，支持一键下载并自动覆盖升级'}
                </p>
              </div>
              <button
                type="button"
                disabled={downloadingUpdate}
                onClick={() => setShowUpdateModal(false)}
                className="rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {availableUpdate.highlights.length > 0 && (
              <ul className="mt-3.5 max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] p-3 text-[12px] leading-relaxed text-[var(--ink)]">
                {availableUpdate.highlights.map((h, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-600" />
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
            )}

            {downloadingUpdate && updateProgress && (
              <div className="mt-3.5 space-y-1">
                <div className="flex justify-between font-mono text-[11px] text-[var(--text-secondary)]">
                  <span>正在下载更新包... {updateProgress.percent}%</span>
                  <span>
                    {updateProgress.transferredMB} / {updateProgress.totalMB} MB
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                  <div
                    className="h-full rounded-full bg-[#18181b] transition-all"
                    style={{ width: `${updateProgress.percent}%` }}
                  />
                </div>
              </div>
            )}

            {updateModalErr && (
              <p className="mt-2.5 text-[11.5px] text-red-600">{updateModalErr}</p>
            )}

            <div className="mt-4 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void window.fmc.openExternal(availableUpdate.htmlUrl)}
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--ink)]"
              >
                <ExternalLink className="h-3 w-3" />
                前往 GitHub 查看
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={downloadingUpdate}
                  onClick={() => setShowUpdateModal(false)}
                  className="rounded-xl border border-[var(--line)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-40"
                >
                  稍后提醒
                </button>
                {availableUpdate.downloadUrl && (
                  <button
                    type="button"
                    disabled={downloadingUpdate}
                    onClick={async () => {
                      setDownloadingUpdate(true);
                      setUpdateModalErr('');
                      const res = await window.fmc.downloadAppUpdate({
                        downloadUrl: availableUpdate.downloadUrl!,
                        version: availableUpdate.latestVersion,
                        highlights: availableUpdate.highlights
                      });
                      if (!res.ok) {
                        setDownloadingUpdate(false);
                        setUpdateModalErr(res.message);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#18181b] px-4 py-1.5 text-[12px] font-medium text-white hover:bg-[#27272a] disabled:opacity-50"
                  >
                    {downloadingUpdate ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    {downloadingUpdate ? '正在下载...' : '立即下载并安装'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Right-Click Context Menu for Sidebar Projects */}
      {projectMenu && (() => {
        const targetProj = state.projects.find((p) => p.id === projectMenu.projectId);
        if (!targetProj) return null;
        return (
          <div
            onMouseDown={(e) => e.stopPropagation()}
            style={{ top: projectMenu.y, left: projectMenu.x }}
            className="fixed z-50 w-48 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] p-1.5 text-[12.5px] shadow-popover"
          >
            {(['pin','star','archive'] as const).map((key,i)=><button key={key} className="block w-full rounded-lg px-3 py-2 text-left hover:bg-indigo-50" onClick={()=>{mark(targetProj.id,{[key]:!marks[targetProj.id]?.[key]});setProjectMenu(null)}}>{marks[targetProj.id]?.[key]?['取消置顶','取消收藏','恢复项目'][i]:['置顶项目','收藏项目','归档项目'][i]}</button>)}
            <div className="flex justify-around border-y py-2">{['','📂','🧪','📐','💡','🚀'].map(icon=><button key={icon} title={icon||'默认图标'} onClick={()=>{mark(targetProj.id,{icon});setProjectMenu(null)}}>{icon||'默认'}</button>)}</div>
            <button
              type="button"
              onClick={() => openProjectCliConfig(targetProj)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] transition-colors hover:bg-[var(--bg-subtle)]"
            >
              <Terminal className="h-3.5 w-3.5 text-[var(--muted)]" />
              <span>配置该项目可用 CLI</span>
            </button>
            <button
              type="button"
              onClick={() => void openScanSessionsModal(targetProj)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] transition-colors hover:bg-[var(--bg-subtle)]"
            >
              <History className="h-3.5 w-3.5 text-[var(--muted)]" />
              <span>导入本地 CLI 历史</span>
            </button>
            <button
              type="button"
              onClick={() => openEditProject(targetProj)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] transition-colors hover:bg-[var(--bg-subtle)]"
            >
              <SquarePen className="h-3.5 w-3.5 text-[var(--muted)]" />
              <span>重命名 / 编辑简介</span>
            </button>
            {targetProj.repoPath && (
              <button
                type="button"
                onClick={() => {
                  setProjectMenu(null);
                  void window.fmc.openPath(targetProj.repoPath);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--ink)] transition-colors hover:bg-[var(--bg-subtle)]"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[var(--muted)]" />
                <span>打开项目目录</span>
              </button>
            )}
            {targetProj.id !== 'proj-default' && (
              <>
                <div className="my-1 border-t border-[var(--line)]" />
                <button
                  type="button"
                  onClick={() => void handleDeleteProject(targetProj)}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-red-600 transition-colors hover:bg-red-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>删除项目</span>
                </button>
              </>
            )}
          </div>
        );
      })()}

      {/* Edit Project Info Modal */}
      {editingProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]">
          <form
            onSubmit={(e) => void handleSaveEditProject(e)}
            className="w-full max-w-md rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-5 shadow-popover"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[var(--ink)]">项目信息与简介</h3>
              <button
                type="button"
                onClick={() => setEditingProject(null)}
                className="rounded-lg p-1 text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3.5 text-[12.5px]">
              <div>
                <label className="mb-1.5 block font-medium text-[var(--ink)]">项目名称</label>
                <input
                  required
                  value={editProjName}
                  onChange={(e) => setEditProjName(e.target.value)}
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[var(--ink)] outline-none focus:border-[var(--line)]"
                />
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[var(--ink)]">项目简介</label>
                <textarea
                  rows={3}
                  value={editProjDesc}
                  onChange={(e) => setEditProjDesc(e.target.value)}
                  placeholder="记录项目背景、目标或注意事项，Muse 调度时会参考此简介"
                  className="w-full resize-none rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[var(--ink)] placeholder-[#a1a1aa] outline-none focus:border-[var(--line)]"
                />
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[var(--ink)]">绑定本地代码目录</label>
                <div className="flex gap-2">
                  <input
                    value={editProjPath}
                    onChange={(e) => setEditProjPath(e.target.value)}
                    placeholder="例如 D:\Projects\my-app"
                    className="flex-1 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 font-mono text-[12px] text-[var(--ink)] placeholder-[#a1a1aa] outline-none focus:border-[var(--line)]"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const dir = await window.fmc.pickDirectory();
                      if (dir) setEditProjPath(dir);
                    }}
                    className="rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] px-3 py-2 text-[var(--ink)] transition-colors hover:bg-[var(--bg-subtle)]"
                  >
                    选择
                  </button>
                </div>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingProject(null)}
                className="rounded-xl border border-[var(--line)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)]"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-xl bg-[#18181b] px-4 py-1.5 text-[12.5px] font-medium text-white transition-colors hover:bg-[#27272a]"
              >
                保存修改
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Per-Project Allowed CLIs Configuration Modal */}
      {cliConfigProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-md rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-5 shadow-popover">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--ink)]">
                  配置「{cliConfigProject.name}」可用 CLI
                </h3>
                <p className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                  仅从全局已开启的 CLI 中挑选；保存后侧边栏与 Muse 派单都会严格遵循
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCliConfigProject(null)}
                className="rounded-lg p-1 text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-[12.5px]">
              <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={cliConfigUseGlobal}
                  onChange={(e) => setCliConfigUseGlobal(e.target.checked)}
                  className="accent-[#18181b]"
                />
                <div>
                  <div className="font-medium text-[var(--ink)]">跟随全局全部已启用 CLI（默认）</div>
                  <div className="text-[11px] text-[var(--muted)]">
                    取消勾选后，可为当前项目单独指定允许使用的 CLI 子集
                  </div>
                </div>
              </label>

              {!cliConfigUseGlobal && (
                <div className="max-h-56 space-y-1.5 overflow-y-auto">
                  {enabledClis.length === 0 ? (
                    <p className="py-4 text-center text-[12px] text-[var(--muted)]">
                      当前全局尚未启用任何 CLI，请先前往「智能体管理」开启。
                    </p>
                  ) : (
                    enabledClis.map((cli) => {
                      const checked = cliConfigSelected.includes(cli.id);
                      return (
                        <label
                          key={cli.id}
                          className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 transition-colors ${
                            checked
                              ? 'border-[var(--line)] bg-[var(--bg-subtle)]'
                              : 'border-[var(--line)] bg-[var(--bg-floating)] hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setCliConfigSelected((prev) =>
                                e.target.checked
                                  ? Array.from(new Set([...prev, cli.id]))
                                  : prev.filter((id) => id !== cli.id)
                              );
                            }}
                            className="accent-[#18181b]"
                          />
                          <CliBrandIcon
                            cliId={cli.id}
                            avatarUrl={cli.config.avatarUrl}
                            className="h-4 w-4 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-[var(--ink)]">{cli.name}</div>
                            {cli.config.defaultModel && (
                              <div className="truncate font-mono text-[10.5px] text-[var(--muted)]">
                                {cli.config.defaultModel}
                              </div>
                            )}
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCliConfigProject(null)}
                className="rounded-xl border border-[var(--line)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!cliConfigUseGlobal && cliConfigSelected.length === 0}
                onClick={() => void handleSaveProjectCliConfig()}
                className="rounded-xl bg-[#18181b] px-4 py-1.5 text-[12.5px] font-medium text-white hover:bg-[#27272a] disabled:opacity-40"
              >
                保存配置
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scan & Import Local CLI Sessions Modal */}
      {importModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]">
          <div className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-popover">
            <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--ink)]">
                  {importModal.targetProjectName
                    ? `导入「${importModal.targetProjectName}」本地 CLI 历史对话`
                    : '全局扫描本地 CLI 历史对话（按目录自动归类）'}
                </h3>
                <p className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                  支持 Codex / Claude 保留原 sessionId，导入后可在顶栏切换会话并直接 --resume 接续原上下文
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportModal((prev) => ({ ...prev, open: false }))}
                className="rounded-lg p-1 text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-3.5">
              {importModal.loading ? (
                <div className="py-12 text-center text-[12.5px] text-[var(--muted)]">
                  正在扫描本地 ~/.codex 与 ~/.claude 历史会话...
                </div>
              ) : importModal.items.length === 0 ? (
                <div className="py-12 text-center text-[12.5px] text-[var(--muted)]">
                  {importModal.tip || '未扫描到匹配的本地历史对话'}
                </div>
              ) : (
                <div className="space-y-2">
                  {importModal.items.map((item) => {
                    const checked = Boolean(importModal.selected[item.key]);
                    return (
                      <label
                        key={item.key}
                        className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                          checked
                            ? 'border-[var(--line)] bg-[var(--bg-subtle)]'
                            : 'border-[var(--line)] bg-[var(--bg-floating)] hover:bg-[var(--bg-subtle)]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setImportModal((prev) => ({
                              ...prev,
                              selected: { ...prev.selected, [item.key]: e.target.checked }
                            }))
                          }
                          className="mt-1 accent-[#18181b]"
                        />
                        <CliBrandIcon cliId={item.cliId} className="mt-0.5 h-4 w-4 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[12.5px] font-medium text-[var(--ink)]">
                            {item.title}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
                            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink)]">
                              {item.projectGuessName}
                            </span>
                            <span>{item.messageCount} 条消息</span>
                            <span>{new Date(item.updatedAt).toLocaleString('zh-CN')}</span>
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-[var(--line)] bg-[var(--bg-subtle)] px-5 py-3">
              <span className="text-[11.5px] text-[var(--muted)]">
                已勾选 {Object.values(importModal.selected).filter(Boolean).length} 组对话
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImportModal((prev) => ({ ...prev, open: false }))}
                  className="rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={
                    importModal.importing ||
                    Object.values(importModal.selected).filter(Boolean).length === 0
                  }
                  onClick={() => void handleImportSelectedSessions()}
                  className="rounded-xl bg-[#18181b] px-4 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-[#27272a] disabled:opacity-40"
                >
                  {importModal.importing ? '导入中...' : '导入并续聊'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Enterprise External Project Onboarding & Project Brain Builder Modal */}
      <ExternalProjectOnboardModal
        open={onboardModal.open}
        state={state}
        initialRepoPath={onboardModal.initialRepoPath}
        onClose={() => setOnboardModal({ open: false })}
        onOnboarded={(res) => {
          setState(res.state);
          setActiveOrgGroupId(res.groupId);
          switchTab('group');
        }}
      />

      {/* Global Create Project Modal */}
      {showNewProj && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]">
          <form
            onSubmit={(e) => void handleCreateProjSubmit(e)}
            className="w-full max-w-md rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] p-5 shadow-popover"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[var(--ink)]">新建项目群</h3>
              <button
                type="button"
                onClick={() => setShowNewProj(false)}
                className="rounded-lg p-1 text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3.5 text-[12.5px]">
              <div>
                <label className="mb-1.5 block font-medium text-[var(--ink)]">项目名称</label>
                <input
                  required
                  value={newProjName}
                  onChange={(e) => setNewProjName(e.target.value)}
                  placeholder="例如：shop-app"
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[var(--ink)] outline-none transition-colors focus:border-[var(--line)]"
                />
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[var(--ink)]">项目目录（留空自动创建）</label>
                <div className="flex gap-2">
                  <input
                    value={newProjPath}
                    onChange={(e) => setNewProjPath(e.target.value)}
                    placeholder={(state.settings?.projectRoot||'默认目录')+' / '+(newProjName||'项目名称')}
                    className="flex-1 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[var(--ink)] outline-none transition-colors focus:border-[var(--line)]"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePickFolder()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[var(--ink)] transition-colors hover:bg-[var(--bg-subtle)]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    选择
                  </button>
                </div>
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[var(--ink)]">
                  项目简介（辅助 Muse 自动归类）
                </label>
                <textarea
                  rows={2}
                  value={newProjDesc}
                  onChange={(e) => setNewProjDesc(e.target.value)}
                  placeholder="简要说明技术栈或目标，Muse 看到后会自动把相关任务归入此组"
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg-floating)] px-3 py-2 text-[var(--ink)] outline-none transition-colors focus:border-[var(--line)]"
                />
              </div>
              <div className="space-y-1.5 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] p-3 text-[11.5px]">
                <label className="flex cursor-pointer items-start gap-2 text-[var(--ink)]">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={newProjMuseThread}
                    onChange={(e) => setNewProjMuseThread(e.target.checked)}
                  />
                  <span>
                    <b>为该项目开启独立 Muse 支线对话</b>（推荐，上下文与主对话及其他项目隔离，后台静默创建不阻塞建群）
                  </span>
                </label>
                {newProjMuseThread && (
                  <label className="ml-5 flex cursor-pointer items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      checked={newProjMuseKickoff}
                      onChange={(e) => setNewProjMuseKickoff(e.target.checked)}
                    />
                    首次同步合并发送「项目交接开场白 + 协议握手」
                  </label>
                )}
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewProj(false)}
                className="rounded-xl border border-[var(--line)] px-3.5 py-2 text-[12.5px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)]"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-xl bg-[#18181b] px-4 py-2 text-[12.5px] font-medium text-white transition-colors hover:bg-[#27272a]"
              >
                创建项目群
              </button>
            </div>
          </form>
        </div>
      )}

      <MuseSystemLogsDrawer
        open={showSystemLogs}
        state={state}
        onClose={() => setShowSystemLogs(false)}
        onOpenSystemWeb={() => {
          setMuseThreadView({ id: SYSTEM_MUSE_THREAD_ID, view: 'web' });
          setActiveTab('muse');
        }}
        onStateChange={(next) => setState(next)}
      />

      <DepartmentModal
        open={showDepartmentModal}
        state={state}
        clis={clis}
        onClose={() => setShowDepartmentModal(false)}
        onStateChange={(next) => setState(next)}
        onOpenGroup={(grp) => {
          setActiveOrgGroupId(grp.id);
          switchTab('group');
        }}
      />

      <PeerHostsModal
        open={peerModalState.open}
        peers={peers}
        initialTab={peerModalState.tab}
        initialDispatchHostId={peerModalState.hostId}
        initialDispatchGroupId={peerModalState.groupId}
        onClose={() => setPeerModalState((p) => ({ ...p, open: false }))}
        onPeersChange={setPeers}
      />

      <CommandPalette
        open={showCommandPalette}
        state={state}
        tunnelUrl={tunnelStatus.url}
        onClose={() => setShowCommandPalette(false)}
        onSwitchTab={switchTab}
        onSelectGroup={(grp) => {
          setActiveOrgGroupId(grp.id);
          switchTab('group');
        }}
        onPopoutGroup={openGroupPopoutWindow}
        onOpenDepartments={() => setShowDepartmentModal(true)}
        onRunTriage={() => {
          void window.fmc.runAiTriage();
        }}
      />
    </div>
  );
};

export default App;
