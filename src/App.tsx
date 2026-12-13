import { PanelLeft, Settings2 } from 'lucide-react';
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
import { DepartmentModal } from './components/DepartmentModal';
import { GroupChatView } from './components/GroupChatView';
import { MemberProcessWindow } from './components/MemberProcessWindow';
import { MuseChatView } from './components/MuseChatView';
import { OnboardingWizard } from './components/OnboardingWizard';
import { OrgGroupMosaicAvatar, OrgMemberAvatar } from './components/OrgAvatar';
import { DEFAULT_APP_SETTINGS, SettingsView } from './components/SettingsView';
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

type NavTab = 'muse' | 'group' | 'clis' | 'bridge' | 'settings';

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
    return {
      kind,
      groupId: sp.get('groupId') || '',
      memberId: sp.get('memberId') || '',
      projectId: sp.get('projectId') || ''
    };
  }, []);

  const [state, setState] = useState<FmcState | null>(null);
  const [clis, setClis] = useState<DetectedCli[]>([]);
  const [scanning, setScanning] = useState(false);
  const [tunnelStatus, setTunnelStatus] = useState<TunnelStatusEvent>({ state: 'stopped' });
  const [workflowStatus, setWorkflowStatus] = useState<WorkflowRunState | null>(null);
  const [museLive, setMuseLive] = useState<MuseLiveStateEvent>({
    isBusy: false,
    statusText: '',
    hasPendingPermission: false
  });
  const [activeTab, setActiveTab] = useState<NavTab>('muse');
  const [activeOrgGroupId, setActiveOrgGroupId] = useState<string>(popoutInfo?.groupId || '');
  const [rail,setRail] = useState(localStorage.getItem('md-rail')==='1');
  const [archived,setArchived] = useState(false);
  const [marks,setMarks] = useState<Record<string,{pin?:boolean;star?:boolean;archive?:boolean;icon?:string;seen?:string}>>(()=>{
    try{return JSON.parse(localStorage.getItem('md-projects')||'{}')}catch{return {}}
  });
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
  const toggleRail=()=>{localStorage.setItem('md-rail',rail?'0':'1');setRail(!rail)};
  const [showDepartmentModal, setShowDepartmentModal] = useState(false);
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

  const openScanSessionsModal = async (proj?: ProjectGroup) => {
    setProjectMenu(null);
    setImportModal({
      open: true,
      targetProjectId: proj?.id,
      targetProjectName: proj?.name,
      loading: true,
      importing: false,
      items: [],
      selected: {},
      tip: ''
    });
    try {
      const items = await window.fmc.scanLocalSessions(proj?.repoPath || undefined);
      const selected: Record<string, boolean> = {};
      items.slice(0, 8).forEach((it) => {
        selected[it.key] = true;
      });
      setImportModal((prev) => ({
        ...prev,
        loading: false,
        items,
        selected,
        tip: items.length === 0 ? '未在该目录扫描到 Codex / Claude 本地历史会话' : ''
      }));
    } catch {
      setImportModal((prev) => ({
        ...prev,
        loading: false,
        tip: '扫描本地 CLI 会话失败'
      }));
    }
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
    if (next !== 'muse' && !popoutInfo) {
      void window.fmc.hideEmbeddedViews();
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
    const proj = await window.fmc.createProject({
      name: newProjName.trim(),
      description: newProjDesc.trim(),
      repoPath: newProjPath.trim(),
      createdBy: 'user'
    });
    setNewProjName('');
    setNewProjDesc('');
    setNewProjPath('');
    setShowNewProj(false);
    const nextSt = await window.fmc.getState();
    setState(nextSt);
    const createdGroup = (nextSt.orgGroups || []).find(
      (g) => g.kind === 'project' && g.projectId === proj.id
    );
    if (createdGroup) {
      setActiveOrgGroupId(createdGroup.id);
      switchTab('group');
    }
  };

  if (!state) {
    return (
      <div className="flex h-screen items-center justify-center bg-white text-[13px] text-[#71717a]">
        正在启动 MuseDeck...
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
        <div className="flex h-screen flex-col overflow-hidden bg-white select-text">
          <MuseChatView
            state={state}
            clis={clis}
            tunnelStatus={tunnelStatus}
            workflowStatus={workflowStatus}
            isPopout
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
        </div>
      );
    }
    return (
      <div className="flex h-screen flex-col overflow-hidden bg-white select-text">
        <GroupChatView
          groupId={activeOrgGroupId || popoutInfo.groupId}
          state={state}
          clis={clis}
          isPopout
          onStateChange={(next) => setState(next)}
          onSelectGroup={(grp) => setActiveOrgGroupId(grp.id)}
          onOpenMemberProcess={openMemberProcessWindow}
          onPopoutGroup={openGroupPopoutWindow}
          onOpenDepartments={() => setShowDepartmentModal(true)}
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
      <div className="w-full max-w-sm rounded-2xl border border-[#e4e4e7] bg-white p-5 shadow-popover">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-[14px] font-semibold text-[#111827]">关闭 MuseDeck</h3>
          <button
            onClick={() => setShowCloseModal(false)}
            className="rounded-lg p-1 text-[#8a8f98] transition-colors hover:bg-[#f4f4f5] hover:text-[#111827]"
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
                ? 'border-[#18181b] bg-[#fafafa]'
                : 'border-[#eaecef] hover:bg-[#fafafa]'
            }`}
          >
            <Minimize2 className="mt-0.5 h-4 w-4 shrink-0 text-[#111827]" />
            <div>
              <div className="font-medium text-[#111827]">最小化到系统托盘</div>
              <p className="mt-0.5 text-[11.5px] text-[#71717a]">
                后台保持本地 API、手机直连 (/m) 与 Tailscale 永久域名在线，随时可从右下角托盘恢复窗口。
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setCloseChoice('quit')}
            className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors ${
              closeChoice === 'quit'
                ? 'border-[#18181b] bg-[#fafafa]'
                : 'border-[#eaecef] hover:bg-[#fafafa]'
            }`}
          >
            <Power className="mt-0.5 h-4 w-4 shrink-0 text-[#52525b]" />
            <div>
              <div className="font-medium text-[#111827]">完全退出程序</div>
              <p className="mt-0.5 text-[11.5px] text-[#71717a]">
                关闭主窗口并彻底停止本地 API、手机直连及内嵌隧道进程。
              </p>
            </div>
          </button>
        </div>

        <label className="mt-4 flex cursor-pointer items-center gap-2 text-[12px] text-[#52525b]">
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
            className="rounded-xl border border-[#e4e4e7] px-3.5 py-1.5 text-[12.5px] font-medium text-[#52525b] transition-colors hover:bg-[#f4f4f5]"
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
  const showExpandedMuseAvatar =
    (state.settings?.museDisplayMode || 'avatar') === 'avatar' && !autoCompactMuse;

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
    <div className="flex h-screen bg-white text-[#0f172a] select-none">
      {/* Resizable Left Sidebar — Alabaster Surface (Linear / Arc / Raycast style) */}
      {rail && <aside className="md-rail">
        <button title="展开侧栏" onClick={toggleRail}><PanelLeft size={18}/></button>
        <button title="搜索" onClick={()=>setShowCommandPalette(true)}><Search size={18}/></button>
        {([['muse','Muse',Sparkles],['group','项目',FolderKanban],['clis','智能体',Terminal],['bridge','远程连接',Radio],['settings','设置',Settings2]] as const).map(([key,label,Icon])=>
          <button key={key} title={label} aria-pressed={activeTab===key} onClick={()=>{if(key==='group'){toggleRail();return}switchTab(key)}}><Icon size={18}/></button>)}
      </aside>}
      <aside
        style={{ width: leftWidth, display:rail?'none':undefined }} data-compact={leftWidth<250} data-sidebar=""
        className="relative flex shrink-0 flex-col border-r border-[#e4e7ee] bg-[#f4f5f7]"
      >
        {/* Top Title & Action Icons */}
        <div className="flex h-12 shrink-0 items-center justify-between px-3.5">
          <div ref={fmcMenuRef} className="relative">
            <button
              onClick={() => setShowFmcMenu((v) => !v)}
              className="flex items-center gap-2 rounded-xl px-1.5 py-1 text-[14.5px] font-bold tracking-tight text-[#0f172a] transition-colors hover:bg-[#e8ecf2]"
              title="切换 Muse 形象展示 / 精简模式"
            >
              <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-gradient-to-br from-[#1e293b] to-[#09090b] text-amber-300 shadow-2xs ring-1 ring-black/10">
                <Sparkles className="h-3.5 w-3.5" />
              </span>
              <span>MuseDeck</span>
              <ChevronDown
                className={`h-3.5 w-3.5 text-[#64748b] transition-transform ${
                  showFmcMenu ? 'rotate-180' : ''
                }`}
              />
            </button>

            {showFmcMenu && (
              <div className="absolute top-full left-0 z-50 mt-1.5 w-52 overflow-hidden rounded-2xl border border-[#e2e5ec] bg-white p-1.5 text-[12.5px] shadow-popover">
                <button
                  onClick={() => void handleToggleMuseDisplayMode()}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[#0f172a] transition-colors hover:bg-[#f4f5f7]"
                >
                  {(state.settings?.museDisplayMode || 'avatar') === 'avatar' ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5 text-[#64748b]" />
                      <span>收回 Muse 形象（精简）</span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5 text-[#64748b]" />
                      <span>展开 Muse 虚拟形象</span>
                    </>
                  )}
                </button>
                <button
                  onClick={() => void handleRefreshMuseAvatar()}
                  disabled={refreshingAvatar}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[#0f172a] transition-colors hover:bg-[#f4f5f7] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 text-[#64748b] ${refreshingAvatar ? 'animate-spin' : ''}`} />
                  <span>{refreshingAvatar ? '正在读取形象...' : '刷新 Muse 账号形象'}</span>
                </button>
                <div className="my-1 border-t border-[#eef0f5]" />
                <button
                  onClick={() => {
                    setShowFmcMenu(false);
                    switchTab('settings');
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[#475569] transition-colors hover:bg-[#f4f5f7] hover:text-[#0f172a]"
                >
                  <Settings className="h-3.5 w-3.5 text-[#64748b]" />
                  <span>软件设置</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={() => setShowCommandPalette(true)}
              className="whitespace-nowrap rounded-lg border border-[#dfe3ec] bg-white px-1 py-0.5 font-mono text-[10px] font-semibold text-[#64748b] shadow-2xs transition-colors hover:border-[#cbd5e1] hover:text-[#0f172a]"
              title="打开全局命令面板 (Ctrl+K)"
            >
              {navigator.platform.includes('Mac')?'⌘K':'Ctrl K'}
            </button>
            <button
              onClick={() => {
                setShowSearch((v) => !v);
                if (showSearch) setSearchQuery('');
              }}
              className={`rounded-lg p-1.5 transition-colors ${
                showSearch
                  ? 'bg-white text-[#0f172a] shadow-2xs ring-1 ring-[#dfe3ec]'
                  : 'text-[#64748b] hover:bg-[#e8ecf2] hover:text-[#0f172a]'
              }`}
              title="搜索项目或 CLI 会话"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
            <button className="rounded-lg p-1.5 hover:bg-indigo-50" title="收起侧栏" onClick={toggleRail}><PanelLeft size={15}/></button>
          </div>
        </div>

        {/* Optional Quick Search Input */}
        {showSearch && (
          <div className="px-3 pb-2">
            <input
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选项目群、部门或私聊..."
              className="w-full rounded-xl border border-[#dfe3ec] bg-white px-2.5 py-1.5 text-[12px] text-[#0f172a] placeholder-[#94a3b8] shadow-2xs outline-none focus:border-[#0f172a]"
            />
          </div>
        )}

        {/* Primary Action: Muse Custom Avatar Hero Card OR Compact Row */}
        <div className="px-3 pb-2.5">
          {showExpandedMuseAvatar ? (
            <div
              onClick={() => switchTab('muse')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') switchTab('muse');
              }}
              className={`group relative flex w-full cursor-pointer flex-col items-center overflow-hidden rounded-2xl border px-3 py-3.5 transition-all duration-150 ${
                activeTab === 'muse'
                  ? 'border-[#cfd6e3] bg-white shadow-card ring-1 ring-slate-900/[0.04]'
                  : 'border-[#e3e6ee] bg-gradient-to-b from-white to-[#f8f9fc] hover:border-[#cfd6e3] hover:bg-white hover:shadow-card'
              }`}
              title="点击进入 Muse 总管对话"
            >
              <div className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-indigo-500/[0.04] to-transparent" />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void window.fmc.openPopoutWindow({ kind: 'muse', title: 'Muse 总管 — MuseDeck' });
                }}
                className="absolute top-2 right-2 rounded-lg p-1 text-[#94a3b8] opacity-0 transition-all hover:bg-[#f1f5f9] hover:text-[#0f172a] group-hover:opacity-100"
                title="独立窗口打开 Muse 总管"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
              <div className="relative h-[68px] w-[68px]">
                <div
                  className={`flex h-full w-full items-center justify-center overflow-hidden rounded-full border-2 bg-[#f8fafc] shadow-sm transition-all ${
                    museLive.hasPendingPermission
                      ? 'border-amber-400 ring-4 ring-amber-400/20'
                      : museLive.isBusy
                        ? 'border-emerald-400 ring-4 ring-emerald-400/20 animate-pulse'
                        : 'border-white ring-1 ring-[#dfe3ec]'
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
                    <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#f1f5f9] to-[#e2e8f0] text-[#475569]">
                      <Sparkles className="h-6 w-6" />
                    </div>
                  )}
                </div>

                {/* Tiny Refresh Badge on bottom-right of avatar circle */}
                <button
                  type="button"
                  onClick={(e) => void handleRefreshMuseAvatar(e)}
                  disabled={refreshingAvatar}
                  className="absolute -right-0.5 -bottom-0.5 flex h-6 w-6 items-center justify-center rounded-full border border-[#e2e5ec] bg-white text-[#64748b] shadow-sm transition-colors hover:bg-[#f8fafc] hover:text-[#0f172a]"
                  title="重新从已登录 Muse 页面读取形象"
                >
                  <RefreshCw className={`h-3 w-3 ${refreshingAvatar ? 'animate-spin' : ''}`} />
                </button>
              </div>

              <div className="mt-2 flex items-center gap-1.5">
                <span className="text-[13.5px] font-bold tracking-tight text-[#0f172a]">Muse 总管</span>
              </div>
              <div
                className={`mt-1 inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                  museLive.hasPendingPermission
                    ? 'bg-amber-50 text-amber-700'
                    : museLive.isBusy
                      ? 'bg-emerald-50 text-emerald-700'
                      : tunnelStatus.state === 'running'
                        ? 'bg-emerald-50/80 text-emerald-700'
                        : 'bg-[#f1f5f9] text-[#64748b]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    museLive.hasPendingPermission
                      ? 'animate-pulse bg-amber-500'
                      : museLive.isBusy
                        ? 'animate-pulse bg-emerald-500'
                        : tunnelStatus.state === 'running'
                          ? 'bg-emerald-500'
                          : 'bg-[#94a3b8]'
                  }`}
                />
                <span className="truncate">
                  {museLive.statusText
                    ? museLive.statusText
                    : tunnelStatus.state === 'running'
                      ? '在线值守'
                      : '点击对话'}
                </span>
              </div>
            </div>
          ) : (
            <div
              className={`group flex h-9 w-full items-center justify-between gap-1 rounded-xl border px-2 text-[12.5px] transition-all ${
                activeTab === 'muse'
                  ? 'border-[#d5dbe6] bg-white font-semibold text-[#0f172a] shadow-row'
                  : 'border-[#e3e6ee] bg-white/80 text-[#334155] hover:bg-white hover:shadow-2xs'
              }`}
              title={
                autoCompactMuse
                  ? '左栏较窄，已自动收纳 Muse 动态形象（拉宽左栏自动展开）'
                  : '点击进入 Muse 总管对话'
              }
            >
              <button
                type="button"
                onClick={() => switchTab('muse')}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                {museLive.avatarUrl || state.muse.avatarUrl ? (
                  <img
                    src={museLive.avatarUrl || state.muse.avatarUrl}
                    alt="Muse"
                    className="h-5 w-5 shrink-0 rounded-full border border-[#e2e5ec] object-cover"
                  />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#475569]" />
                )}
                <span className="truncate">Muse 总管</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void window.fmc.openPopoutWindow({ kind: 'muse', title: 'Muse 总管 — MuseDeck' })
                }
                className="rounded-md p-1 text-[#94a3b8] opacity-0 transition-opacity hover:bg-[#f1f5f9] hover:text-[#0f172a] group-hover:opacity-100"
                title="独立窗口打开 Muse 总管"
              >
                <ExternalLink className="h-3 w-3" />
              </button>
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  museLive.isBusy
                    ? 'animate-pulse bg-emerald-500'
                    : tunnelStatus.state === 'running'
                      ? 'bg-emerald-500'
                      : 'bg-[#cbd5e1]'
                }`}
              />
            </div>
          )}
        </div>

        {/* Scrollable Middle: Unified 3 Sections — 项目群 / 部门群 / 私聊 */}
        <div className="flex-1 overflow-y-auto px-2.5 pb-3 space-y-4">
          {(() => {
            const allGroups = state.orgGroups || [];
            const allOrgMembers = state.orgMembers || [];
            const orgMessages = state.orgMessages || [];
            const matchesQuery = (g: OrgChatGroup) =>
              !q ||
              g.name.toLowerCase().includes(q) ||
              (g.description || '').toLowerCase().includes(q) ||
              (g.lastMessagePreview || '').toLowerCase().includes(q);

            // 1. Project Groups (公司大群 proj-default pinned first!)
            const projectGroups = allGroups
              .filter(g=>g.kind==='project' && matchesQuery(g) && (!!marks[g.projectId||'']?.archive===archived || !!q))
              .sort((a, b) => {
                const rank=(g:OrgChatGroup)=>marks[g.projectId||'']?.pin?2:marks[g.projectId||'']?.star?1:0;
                if(rank(a)!==rank(b))return rank(b)-rank(a);
                if (a.projectId === 'proj-default') return -1;
                if (b.projectId === 'proj-default') return 1;
                return (b.lastMessageAt || '').localeCompare(a.lastMessageAt || '');
              });

            // 2. Department Groups
            const departmentGroups = allGroups
              .filter((g) => g.kind === 'department' && matchesQuery(g))
              .sort((a, b) => (b.lastMessageAt || '').localeCompare(a.lastMessageAt || ''));

            // 3. Direct Messages (ONLY shown if user actually sent/has messages, or currently selected)
            const dmGroups = allGroups
              .filter((g) => {
                if (g.kind !== 'member_dm') return false;
                if (!matchesQuery(g)) return false;
                const hasMsgs = orgMessages.some((m) => m.groupId === g.id);
                return hasMsgs || (activeTab === 'group' && activeOrgGroupId === g.id);
              })
              .sort((a, b) => (b.lastMessageAt || '').localeCompare(a.lastMessageAt || ''));

            const renderGroupRow = (grp: OrgChatGroup) => {
              const isSel = activeTab === 'group' && activeOrgGroupId === grp.id;
              const isHq = grp.projectId === 'proj-default';
              const gMembers = grp.memberIds
                .map((id) => allOrgMembers.find((m) => m.id === id))
                .filter((x): x is OrgMember => Boolean(x));
              const cliMembers = gMembers.filter((m) => m.kind === 'cli');
              const busyCount = cliMembers.filter((m) => m.status === 'busy').length;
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
                  className={`group/item relative flex w-full items-center gap-2 rounded-xl px-2 py-2 transition-all duration-150 ${
                    isSel
                      ? 'bg-white font-semibold text-[#0f172a] shadow-row'
                      : 'text-[#334155] hover:bg-[#e9edf4]/80 hover:text-[#0f172a]'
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
                      linkedProject ? '\n（右键可管理项目目录/CLI/导入会话）' : ''
                    }`}
                  >
                    {grp.kind === 'member_dm' ? (
                      <OrgMemberAvatar
                        member={cliMembers[0]}
                        muse={state.muse}
                        clis={clis}
                        size="sm"
                      />
                    ) : (
                        grp.kind==='project' ? <span className="md-project-icon" style={{color:['#6559cd','#108578','#ba7728','#3d78c2'][Array.from(grp.id).reduce((n,c)=>n+c.charCodeAt(0),0)%4]}}>{marks[grp.projectId||'']?.icon||<FolderKanban size={17}/>}</span> : <OrgGroupMosaicAvatar members={gMembers} muse={state.muse} clis={clis} size="sm" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-[13.5px] leading-snug">{marks[grp.projectId||'']?.pin?'↟ ':''}{marks[grp.projectId||'']?.star?'★ ':''}{grp.name}</span>
                          {!isSel && marks[grp.projectId||'']?.seen && grp.lastMessageAt>marks[grp.projectId||''].seen! && <span title="有新消息" className="h-2 w-2 shrink-0 rounded-full bg-indigo-500"/>}
                        {busyCount > 0 ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-red-600 ring-1 ring-red-200/70">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-indigo-500" />
                            {busyCount}忙
                          </span>
                        ) : grp.status === 'pending_confirm' ? (
                          <span className="shrink-0 rounded-md bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-700 ring-1 ring-amber-200">
                            待确认
                          </span>
                        ) : isHq ? (
                          <span className="shrink-0 rounded-md bg-gradient-to-r from-[#1e293b] to-[#0f172a] px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-200 shadow-2xs">
                            公司大群
                          </span>
                        ) : grp.kind === 'department' ? (
                          <span className="shrink-0 rounded-md bg-violet-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-violet-700 ring-1 ring-violet-200/60 tabular-nums">
                            {cliMembers.length}人
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-0.5 truncate text-[10.5px] font-normal text-[#64748b]">
                        {grp.lastMessagePreview || `${cliMembers.length} 位 CLI 成员`}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openGroupPopoutWindow(grp);
                    }}
                    className="shrink-0 rounded-lg p-1 text-[#94a3b8] opacity-0 transition-all hover:bg-[#e2e8f0] hover:text-[#0f172a] group-hover/item:opacity-100"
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
                <div className="mt-1">
                  <div className="mb-1.5 flex items-center justify-between px-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[#64748b]">
                      <FolderKanban className="h-3 w-3 text-indigo-500" />
                      <span>项目群</span>
                      <span className="rounded bg-[#e6eaf0] px-1 text-[9.5px] font-semibold text-[#475569] tabular-nums">
                        {projectGroups.length}
                      </span>
                    </span>
                    <div className="flex items-center gap-0.5">
                      <button
                        onClick={() => void openScanSessionsModal(undefined)}
                        className="rounded-lg p-1 text-[#64748b] transition-colors hover:bg-[#e6eaf0] hover:text-[#0f172a]"
                        title="扫描导入本地 CLI 历史会话并归入项目群"
                      >
                        <History className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => setShowNewProj(true)}
                        className="rounded-lg p-1 text-[#64748b] transition-colors hover:bg-[#e6eaf0] hover:text-[#0f172a]"
                        title="新建项目群"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1">{projectGroups.map(renderGroupRow)}</div>
                  {(archived||Object.values(marks).some(m=>m.archive)) && <button className="px-3 py-2 text-xs text-[#64748b]" onClick={()=>setArchived(!archived)}>{archived?'返回项目列表':'查看已归档项目'}</button>}
                </div>

                {/* Section 2: 部门群 */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between px-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[#64748b]">
                      <Building2 className="h-3 w-3 text-violet-500" />
                      <span>部门群</span>
                      {departmentGroups.length > 0 && (
                        <span className="rounded bg-[#e6eaf0] px-1 text-[9.5px] font-semibold text-[#475569] tabular-nums">
                          {departmentGroups.length}
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-0.5">
                      <button
                        onClick={() => setShowDepartmentModal(true)}
                        className="rounded-lg p-1 text-[#64748b] transition-colors hover:bg-[#e6eaf0] hover:text-[#0f172a]"
                        title="管理部门、员工与发起私聊"
                      >
                        <Building2 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => setShowDepartmentModal(true)}
                        className="rounded-lg p-1 text-[#64748b] transition-colors hover:bg-[#e6eaf0] hover:text-[#0f172a]"
                        title="新建部门"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  {departmentGroups.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => setShowDepartmentModal(true)}
                      className="flex w-full items-center gap-2 rounded-xl border border-dashed border-[#d5dbe6] bg-white/50 px-3 py-2 text-left text-[11.5px] text-[#64748b] transition-all hover:border-violet-300 hover:bg-white hover:text-[#0f172a]"
                    >
                      <Building2 className="h-3.5 w-3.5 shrink-0 text-violet-500" />
                      <span>创建部门（管理员工与私聊）</span>
                    </button>
                  ) : (
                    <div className="space-y-1">{departmentGroups.map(renderGroupRow)}</div>
                  )}
                </div>

                {/* Section 3: 私聊 */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between px-2">
                    <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[#64748b]">
                      <MessageSquare className="h-3 w-3 text-emerald-500" />
                      <span>私聊</span>
                      {dmGroups.length > 0 && (
                        <span className="rounded bg-[#e6eaf0] px-1 text-[9.5px] font-semibold text-[#475569] tabular-nums">
                          {dmGroups.length}
                        </span>
                      )}
                    </span>
                  </div>
                  {dmGroups.length === 0 ? (
                    <div className="rounded-xl px-2.5 py-1.5 text-[11px] leading-relaxed text-[#94a3b8]">
                      在部门选择员工或成员小窗发消息后将显示于此
                    </div>
                  ) : (
                    <div className="space-y-1">{dmGroups.map(renderGroupRow)}</div>
                  )}
                </div>
              </>
            );
          })()}
        </div>

        {/* Bottom Utility Links & Status Footer */}
        <div className="space-y-0.5 border-t border-[#e4e7ee] bg-[#eff1f5]/70 p-2.5">
          <button
            onClick={() => switchTab('clis')}
            className={`flex h-8 w-full items-center justify-between rounded-xl px-2.5 text-[12.5px] transition-all ${
              activeTab === 'clis'
                ? 'bg-white font-semibold text-[#0f172a] shadow-row'
                : 'text-[#475569] hover:bg-[#e6eaf0]/80 hover:text-[#0f172a]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Terminal className="h-3.5 w-3.5 text-[#64748b]" />
              <span>智能体管理</span>
            </span>
            <span className="rounded-md bg-[#e2e7f0] px-1.5 py-0.2 text-[10.5px] font-semibold text-[#475569] tabular-nums">
              {enabledClis.length}
            </span>
          </button>

          <button
            onClick={() => switchTab('bridge')}
            className={`flex h-8 w-full items-center justify-between rounded-xl px-2.5 text-[12.5px] transition-all ${
              activeTab === 'bridge'
                ? 'bg-white font-semibold text-[#0f172a] shadow-row'
                : 'text-[#475569] hover:bg-[#e6eaf0]/80 hover:text-[#0f172a]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Radio className="h-3.5 w-3.5 text-[#64748b]" />
              <span>手机与远程连接</span>
            </span>

          </button>

          <button
            onClick={() => switchTab('settings')}
            className={`flex h-8 w-full items-center justify-between rounded-xl px-2.5 text-[12.5px] transition-all ${
              activeTab === 'settings'
                ? 'bg-white font-semibold text-[#0f172a] shadow-row'
                : 'text-[#475569] hover:bg-[#e6eaf0]/80 hover:text-[#0f172a]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Settings className="h-3.5 w-3.5 text-[#64748b]" />
              <span>软件设置</span>
            </span>
            {availableUpdate?.hasUpdate && (
              <span className="rounded-full bg-emerald-500 px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
                新版本
              </span>
            )}
          </button>



          {systemHealth?.warningText && (
            <div
              className="mt-1 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[10.5px] font-medium text-amber-900"
              title="主机资源告警"
            >
              ⚠️ {systemHealth.warningText}
            </div>
          )}

          <div className="mt-1.5 flex items-center justify-between gap-1 px-1.5 pt-0.5 text-[10.5px] text-[#64748b]">

            {systemHealth?.keepAwakeActive && (
              <span
                className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-700"
                title={systemHealth.keepAwakeReason}
              >
                <ShieldCheck className="h-2.5 w-2.5" />
                防休眠
              </span>
            )}
          </div>
        </div>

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

      {/* Main Content Area */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-white select-text">
        {activeTab === 'muse' && (
          <MuseChatView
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
            onStateChange={(next) => setState(next)}
            onOpenOrgGroup={(grp: OrgChatGroup) => {
              setActiveOrgGroupId(grp.id);
              switchTab('group');
            }}
          />
        )}

        {activeTab === 'group' && (
          <GroupChatView
            groupId={activeOrgGroupId}
            state={state}
            clis={clis}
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

      {/* Close Confirmation Modal (Minimize to Tray vs Quit + Remember Choice) */}
      {closeModalNode}

      {/* Post-Upgrade First Open "What's New" Concise Summary Modal */}
      {whatsNewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]">
          <div className="w-full max-w-[440px] rounded-2xl border border-[#e4e4e7] bg-white p-5 shadow-popover">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#18181b] text-white">
                  <Sparkles className="h-3.5 w-3.5" />
                </span>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-[14px] font-semibold text-[#111827]">本次版本更新内容</h3>
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-800">
                      v{whatsNewModal.currentVersion}
                    </span>
                  </div>
                  <p className="text-[11.5px] text-[#71717a]">{whatsNewModal.title}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  const next = await window.fmc.ackWhatsNew();
                  setState(next);
                  setWhatsNewModal(null);
                }}
                className="rounded-lg p-1 text-[#8a8f98] hover:bg-[#f4f4f5] hover:text-[#111827]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <ul className="mt-4 space-y-2 rounded-xl border border-[#f1f1f3] bg-[#fafafa] p-3.5 text-[12.5px] leading-relaxed text-[#3f3f46]">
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
          <div className="w-full max-w-[450px] rounded-2xl border border-[#e4e4e7] bg-white p-5 shadow-popover">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-[14px] font-semibold text-[#111827]">
                    发现新版本 v{availableUpdate.latestVersion}
                  </h3>
                  <span className="rounded-md bg-[#f4f4f5] px-1.5 py-0.5 font-mono text-[10.5px] text-[#71717a]">
                    当前 v{availableUpdate.currentVersion}
                  </span>
                </div>
                <p className="mt-0.5 text-[11.5px] text-[#71717a]">
                  {availableUpdate.releaseTitle || '已发布最新安装包，支持一键下载并自动覆盖升级'}
                </p>
              </div>
              <button
                type="button"
                disabled={downloadingUpdate}
                onClick={() => setShowUpdateModal(false)}
                className="rounded-lg p-1 text-[#8a8f98] hover:bg-[#f4f4f5] hover:text-[#111827] disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {availableUpdate.highlights.length > 0 && (
              <ul className="mt-3.5 max-h-48 space-y-1.5 overflow-y-auto rounded-xl border border-[#f1f1f3] bg-[#fafafa] p-3 text-[12px] leading-relaxed text-[#3f3f46]">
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
                <div className="flex justify-between font-mono text-[11px] text-[#52525b]">
                  <span>正在下载更新包... {updateProgress.percent}%</span>
                  <span>
                    {updateProgress.transferredMB} / {updateProgress.totalMB} MB
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[#f1f1f3]">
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
                className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#71717a] hover:text-[#111827]"
              >
                <ExternalLink className="h-3 w-3" />
                前往 GitHub 查看
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={downloadingUpdate}
                  onClick={() => setShowUpdateModal(false)}
                  className="rounded-xl border border-[#e4e4e7] px-3 py-1.5 text-[12px] font-medium text-[#52525b] hover:bg-[#f4f4f5] disabled:opacity-40"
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
            className="fixed z-50 w-48 overflow-hidden rounded-xl border border-[#e4e4e7] bg-white p-1.5 text-[12.5px] shadow-popover"
          >
            {(['pin','star','archive'] as const).map((key,i)=><button key={key} className="block w-full rounded-lg px-3 py-2 text-left hover:bg-indigo-50" onClick={()=>{mark(targetProj.id,{[key]:!marks[targetProj.id]?.[key]});setProjectMenu(null)}}>{marks[targetProj.id]?.[key]?['取消置顶','取消收藏','恢复项目'][i]:['置顶项目','收藏项目','归档项目'][i]}</button>)}
            <div className="flex justify-around border-y py-2">{['','📂','🧪','📐','💡','🚀'].map(icon=><button key={icon} title={icon||'默认图标'} onClick={()=>{mark(targetProj.id,{icon});setProjectMenu(null)}}>{icon||'默认'}</button>)}</div>
            <button
              type="button"
              onClick={() => openProjectCliConfig(targetProj)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#111827] transition-colors hover:bg-[#f4f4f5]"
            >
              <Terminal className="h-3.5 w-3.5 text-[#71717a]" />
              <span>配置该项目可用 CLI</span>
            </button>
            <button
              type="button"
              onClick={() => void openScanSessionsModal(targetProj)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#111827] transition-colors hover:bg-[#f4f4f5]"
            >
              <History className="h-3.5 w-3.5 text-[#71717a]" />
              <span>导入本地 CLI 历史</span>
            </button>
            <button
              type="button"
              onClick={() => openEditProject(targetProj)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#111827] transition-colors hover:bg-[#f4f4f5]"
            >
              <SquarePen className="h-3.5 w-3.5 text-[#71717a]" />
              <span>重命名 / 编辑简介</span>
            </button>
            {targetProj.repoPath && (
              <button
                type="button"
                onClick={() => {
                  setProjectMenu(null);
                  void window.fmc.openPath(targetProj.repoPath);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#111827] transition-colors hover:bg-[#f4f4f5]"
              >
                <FolderOpen className="h-3.5 w-3.5 text-[#71717a]" />
                <span>打开项目目录</span>
              </button>
            )}
            {targetProj.id !== 'proj-default' && (
              <>
                <div className="my-1 border-t border-[#f1f1f3]" />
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
            className="w-full max-w-md rounded-2xl border border-[#e4e4e7] bg-white p-5 shadow-popover"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[#111827]">项目信息与简介</h3>
              <button
                type="button"
                onClick={() => setEditingProject(null)}
                className="rounded-lg p-1 text-[#8a8f98] transition-colors hover:bg-[#f4f4f5] hover:text-[#111827]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3.5 text-[12.5px]">
              <div>
                <label className="mb-1.5 block font-medium text-[#3f3f46]">项目名称</label>
                <input
                  required
                  value={editProjName}
                  onChange={(e) => setEditProjName(e.target.value)}
                  className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[#111827] outline-none focus:border-[#18181b]"
                />
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[#3f3f46]">项目简介</label>
                <textarea
                  rows={3}
                  value={editProjDesc}
                  onChange={(e) => setEditProjDesc(e.target.value)}
                  placeholder="记录项目背景、目标或注意事项，Muse 调度时会参考此简介"
                  className="w-full resize-none rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[#111827] placeholder-[#a1a1aa] outline-none focus:border-[#18181b]"
                />
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[#3f3f46]">绑定本地代码目录</label>
                <div className="flex gap-2">
                  <input
                    value={editProjPath}
                    onChange={(e) => setEditProjPath(e.target.value)}
                    placeholder="例如 D:\Projects\my-app"
                    className="flex-1 rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 font-mono text-[12px] text-[#111827] placeholder-[#a1a1aa] outline-none focus:border-[#18181b]"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const dir = await window.fmc.pickDirectory();
                      if (dir) setEditProjPath(dir);
                    }}
                    className="rounded-xl border border-[#e4e4e7] bg-[#fafafa] px-3 py-2 text-[#3f3f46] transition-colors hover:bg-[#f4f4f5]"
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
                className="rounded-xl border border-[#e4e4e7] px-3.5 py-1.5 text-[12.5px] font-medium text-[#52525b] transition-colors hover:bg-[#f4f4f5]"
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
          <div className="w-full max-w-md rounded-2xl border border-[#e4e4e7] bg-white p-5 shadow-popover">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-[14px] font-semibold text-[#111827]">
                  配置「{cliConfigProject.name}」可用 CLI
                </h3>
                <p className="mt-0.5 text-[11.5px] text-[#71717a]">
                  仅从全局已开启的 CLI 中挑选；保存后侧边栏与 Muse 派单都会严格遵循
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCliConfigProject(null)}
                className="rounded-lg p-1 text-[#8a8f98] transition-colors hover:bg-[#f4f4f5] hover:text-[#111827]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-[12.5px]">
              <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-[#eaecef] bg-[#fafafa] px-3 py-2.5">
                <input
                  type="checkbox"
                  checked={cliConfigUseGlobal}
                  onChange={(e) => setCliConfigUseGlobal(e.target.checked)}
                  className="accent-[#18181b]"
                />
                <div>
                  <div className="font-medium text-[#111827]">跟随全局全部已启用 CLI（默认）</div>
                  <div className="text-[11px] text-[#71717a]">
                    取消勾选后，可为当前项目单独指定允许使用的 CLI 子集
                  </div>
                </div>
              </label>

              {!cliConfigUseGlobal && (
                <div className="max-h-56 space-y-1.5 overflow-y-auto">
                  {enabledClis.length === 0 ? (
                    <p className="py-4 text-center text-[12px] text-[#8a8f98]">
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
                              ? 'border-[#18181b] bg-[#fafafa]'
                              : 'border-[#eaecef] bg-white hover:bg-[#fafafa]'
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
                            <div className="truncate font-medium text-[#111827]">{cli.name}</div>
                            {cli.config.defaultModel && (
                              <div className="truncate font-mono text-[10.5px] text-[#71717a]">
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
                className="rounded-xl border border-[#e4e4e7] px-3.5 py-1.5 text-[12.5px] font-medium text-[#52525b] hover:bg-[#f4f4f5]"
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
          <div className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[#e4e4e7] bg-white shadow-popover">
            <div className="flex items-center justify-between border-b border-[#eaecef] px-5 py-3.5">
              <div>
                <h3 className="text-[14px] font-semibold text-[#111827]">
                  {importModal.targetProjectName
                    ? `导入「${importModal.targetProjectName}」本地 CLI 历史对话`
                    : '全局扫描本地 CLI 历史对话（按目录自动归类）'}
                </h3>
                <p className="mt-0.5 text-[11.5px] text-[#71717a]">
                  支持 Codex / Claude 保留原 sessionId，导入后可在顶栏切换会话并直接 --resume 接续原上下文
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportModal((prev) => ({ ...prev, open: false }))}
                className="rounded-lg p-1 text-[#8a8f98] transition-colors hover:bg-[#f4f4f5] hover:text-[#111827]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-3.5">
              {importModal.loading ? (
                <div className="py-12 text-center text-[12.5px] text-[#71717a]">
                  正在扫描本地 ~/.codex 与 ~/.claude 历史会话...
                </div>
              ) : importModal.items.length === 0 ? (
                <div className="py-12 text-center text-[12.5px] text-[#71717a]">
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
                            ? 'border-[#18181b] bg-[#fafafa]'
                            : 'border-[#eaecef] bg-white hover:bg-[#fafafa]'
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
                          <div className="truncate text-[12.5px] font-medium text-[#111827]">
                            {item.title}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#71717a]">
                            <span className="rounded bg-[#f4f4f5] px-1.5 py-0.5 font-mono text-[10.5px] text-[#3f3f46]">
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

            <div className="flex items-center justify-between border-t border-[#eaecef] bg-[#fafafa] px-5 py-3">
              <span className="text-[11.5px] text-[#71717a]">
                已勾选 {Object.values(importModal.selected).filter(Boolean).length} 组对话
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setImportModal((prev) => ({ ...prev, open: false }))}
                  className="rounded-xl border border-[#e4e4e7] bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#52525b] hover:bg-[#f4f4f5]"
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

      {/* Global Create Project Modal */}
      {showNewProj && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[1px]">
          <form
            onSubmit={(e) => void handleCreateProjSubmit(e)}
            className="w-full max-w-md rounded-2xl border border-[#e4e4e7] bg-white p-5 shadow-popover"
          >
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[#111827]">新建项目群</h3>
              <button
                type="button"
                onClick={() => setShowNewProj(false)}
                className="rounded-lg p-1 text-[#8a8f98] transition-colors hover:bg-[#f4f4f5] hover:text-[#111827]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3.5 text-[12.5px]">
              <div>
                <label className="mb-1.5 block font-medium text-[#3f3f46]">项目名称</label>
                <input
                  required
                  value={newProjName}
                  onChange={(e) => setNewProjName(e.target.value)}
                  placeholder="例如：shop-app"
                  className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[#111827] outline-none transition-colors focus:border-[#18181b]"
                />
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[#3f3f46]">本地代码目录</label>
                <div className="flex gap-2">
                  <input
                    value={newProjPath}
                    onChange={(e) => setNewProjPath(e.target.value)}
                    placeholder="D:\Projects\shop-app"
                    className="flex-1 rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[#111827] outline-none transition-colors focus:border-[#18181b]"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePickFolder()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[#3f3f46] transition-colors hover:bg-[#f4f4f5]"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    选择
                  </button>
                </div>
              </div>
              <div>
                <label className="mb-1.5 block font-medium text-[#3f3f46]">
                  项目简介（辅助 Muse 自动归类）
                </label>
                <textarea
                  rows={2}
                  value={newProjDesc}
                  onChange={(e) => setNewProjDesc(e.target.value)}
                  placeholder="简要说明技术栈或目标，Muse 看到后会自动把相关任务归入此组"
                  className="w-full rounded-xl border border-[#e4e4e7] bg-white px-3 py-2 text-[#111827] outline-none transition-colors focus:border-[#18181b]"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewProj(false)}
                className="rounded-xl border border-[#e4e4e7] px-3.5 py-2 text-[12.5px] font-medium text-[#52525b] transition-colors hover:bg-[#f4f4f5]"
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
