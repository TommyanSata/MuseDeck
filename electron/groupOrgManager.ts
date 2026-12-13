import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { CliRunner, RunningTaskInfo } from './cliRunner';
import { CLI_REGISTRY, DetectedCli, scanLocalClis } from './cliScanner';
import { buildPortableHandoff } from './handoffBuilder';
import { GovernanceRole, ProjectBrainManager, ProjectTakeoverMode } from './projectBrain';
import { formatCountdownZh, QuotaManager } from './quotaManager';
import { normalizeFsPath, readLocalCliSessionMessages } from './sessionScanner';
import { MdDocManager, SpaceManager } from './spaceManager';
import {
  FmcStore,
  OrgChatGroup,
  OrgChatMessage,
  OrgDecisionMode,
  OrgDepartment,
  OrgDepartmentLeadMode,
  OrgHabitRecord,
  OrgMember,
  OrgMemberStatus,
  OrgPendingQuotaResume,
  OrgProposedMember,
  OrgRosterProposal,
  OrgSharedFile,
  ReasoningEffort
} from './store';

export const ORG_USER_ID = 'org-user';
export const ORG_MUSE_ID = 'org-muse';

const MEMBER_COLORS = ['#10b981', '#ea580c', '#06b6d4', '#3b82f6', '#8b5cf6', '#e11d48', '#d97706', '#0f766e'];

const DEFAULT_CLI_ROLE: Record<string, { nickname: string; persona: string }> = {
  codex: { nickname: 'Codex 工程师', persona: '擅长深度编码、代码重构、测试验证与系统实现' },
  claude: { nickname: 'Claude 架构师', persona: '擅长架构设计、深度代码审查、文档与方案拆解' },
  antigravity: { nickname: 'Antigravity 全栈', persona: '擅长端到端工程落地、前端界面与多步自动化' },
  gemini: { nickname: 'Gemini 研究员', persona: '擅长信息综合、长文档分析、方案调研与多模态理解' },
  qwen: { nickname: 'Qwen 工程师', persona: '擅长中文工程开发、脚本编写与需求拆解' },
  opencode: { nickname: 'OpenCode 工程师', persona: '擅长开源工程实现与终端任务协作' },
  copilot: { nickname: 'Copilot 助手', persona: '擅长代码补全、问题定位与日常研发协同' }
};

interface PendingTaskLink {
  taskId: string;
  groupId: string;
  memberId: string;
  upstreamMemberId: string;
  originalPrompt: string;
  sharedFileIds?: string[];
  roundId?: string;
  /** For Department Lead cascade child tasks */
  cascadeBatchId?: string;
  /** When initiated from standalone MemberProcessWindow -> mirrors reply cleanly into member_dm */
  silentDmMirror?: boolean;
  /** Optional project group to also mirror changed files into */
  mirrorProjectGroupId?: string;
  /** External session ID attempted via native resume (for graceful fallback notice) */
  resumedSessionId?: string;
}

function formatResumeClockZh(iso: string): { full: string; short: string } {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return { full: iso, short: iso };
  const now = new Date();
  const hhmm = dt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  if (sameDay) return { full: `今天 ${hhmm}`, short: hhmm };
  const mmdd = `${dt.getMonth() + 1}/${dt.getDate()}`;
  return { full: `${mmdd} ${hhmm}`, short: `${mmdd} ${hhmm}` };
}

interface ActiveRoundTracker {
  roundId: string;
  groupId: string;
  total: number;
  done: number;
  summaries: string[];
}

interface DepartmentCascadeBatch {
  batchId: string;
  projectGroupId: string;
  deptGroupId: string;
  departmentId: string;
  leadMemberId: string;
  upstreamMemberId: string;
  taskPrompt: string;
  totalEmployees: number;
  completedReports: Array<{ memberName: string; output: string; reportPath?: string; status: string }>;
}

export function formatOrgMemberName(m: Pick<OrgMember, 'nickname' | 'model' | 'kind'>): string {
  const nick = (m.nickname || '').trim() || '成员';
  if (m.kind === 'user' || m.kind === 'muse') return nick;
  const mod = (m.model || '').trim();
  if (!mod || nick.includes(mod)) return nick;
  return `${nick} · ${mod}`;
}

function classifyTaskCategory(prompt: string): string {
  const t = (prompt || '').toLowerCase();
  if (/(前端|ui|界面|页面|交互|样式|css|react|vue|tailwind|动画|组件|移动端|设计)/i.test(t)) {
    if (/(后端|数据库|api|服务端|架构|全栈|重构|系统)/i.test(t)) return 'fullstack_project';
    return 'frontend_ui';
  }
  if (/(调研|报告|分析|文献|论文|竞品|方案|总结|文档|markdown|文章|策划)/i.test(t)) return 'research_writing';
  if (/(审阅|评审|测试|debug|排查|修复|bug|安全|性能|优化)/i.test(t)) return 'review_qa';
  if (/(后端|数据库|api|服务端|脚本|cli|部署|爬虫|算法|python|go|rust)/i.test(t)) return 'backend_arch';
  return 'fullstack_project';
}

function deriveGroupName(prompt: string): string {
  const cleaned = (prompt || '')
    .replace(/@\S+/g, '')
    .replace(/^(请帮我|帮我|麻烦|我想|我们需要|我要|请|给我|能不能)\s*/i, '')
    .replace(/[\r?\n]+/g, ' ')
    .trim();
  const clause = cleaned.split(/[，。！？；,.!?;]/)[0]?.trim() || cleaned;
  const short = clause.slice(0, 18).trim();
  return short ? `${short}群` : `协同项目群 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
}

export class GroupOrgManager {
  private readonly store: FmcStore;
  private readonly runner: CliRunner;
  private readonly spaceManager: SpaceManager;
  private readonly mdDocManager: MdDocManager;
  private readonly quotaManager?: QuotaManager;
  private projectBrain?: ProjectBrainManager;
  private readonly onStateChanged: () => void;
  private readonly onWakeMuse?: (text: string) => Promise<void>;

  private readonly taskLinks = new Map<string, PendingTaskLink>();
  private readonly rounds = new Map<string, ActiveRoundTracker>();
  private readonly cascadeBatches = new Map<string, DepartmentCascadeBatch>();
  private readonly resumingIds = new Set<string>();
  private quotaResumeTimer: NodeJS.Timeout | null = null;

  constructor(params: {
    store: FmcStore;
    runner: CliRunner;
    spaceManager: SpaceManager;
    mdDocManager: MdDocManager;
    quotaManager?: QuotaManager;
    projectBrain?: ProjectBrainManager;
    onStateChanged: () => void;
    onWakeMuse?: (text: string) => Promise<void>;
  }) {
    this.store = params.store;
    this.runner = params.runner;
    this.spaceManager = params.spaceManager;
    this.mdDocManager = params.mdDocManager;
    this.quotaManager = params.quotaManager;
    this.projectBrain = params.projectBrain;
    this.onStateChanged = params.onStateChanged;
    this.onWakeMuse = params.onWakeMuse;
    this.ensureSeeded();
    this.startQuotaResumeWatcher();
  }

  setProjectBrain(brain: ProjectBrainManager): void {
    this.projectBrain = brain;
  }

  getProjectBrain(): ProjectBrainManager | undefined {
    return this.projectBrain;
  }

  stop(): void {
    if (this.quotaResumeTimer) {
      clearInterval(this.quotaResumeTimer);
      this.quotaResumeTimer = null;
    }
  }

  private startQuotaResumeWatcher(): void {
    if (this.quotaResumeTimer) clearInterval(this.quotaResumeTimer);
    this.quotaResumeTimer = setInterval(() => {
      const now = Date.now();
      const pending = (this.store.getState().orgPendingQuotaResumes || []).filter(
        (r) => r.status === 'waiting' && new Date(r.resumeAt).getTime() <= now
      );
      for (const rec of pending) {
        if (!this.resumingIds.has(rec.id)) {
          void this.executePendingQuotaResume(rec.id, false);
        }
      }
    }, 20_000);
    this.quotaResumeTimer.unref?.();
  }

  /**
   * Ensures Boss, Muse Secretary, Company HQ (proj-default), all Project Groups, and CLI members stay cleanly synced.
   */
  ensureSeeded(): void {
    const now = new Date().toISOString();
    let dirty = false;
    this.store.update((s) => {
      if (!s.orgDecisionMode) {
        s.orgDecisionMode = 'smart';
        dirty = true;
      }
      if (!Array.isArray(s.orgMembers)) s.orgMembers = [];
      if (!Array.isArray(s.orgDepartments)) s.orgDepartments = [];
      if (!Array.isArray(s.orgGroups)) s.orgGroups = [];
      if (!Array.isArray(s.orgMessages)) s.orgMessages = [];
      if (!Array.isArray(s.orgSharedFiles)) s.orgSharedFiles = [];
      if (!Array.isArray(s.orgHabits)) s.orgHabits = [];
      if (!Array.isArray(s.orgPendingQuotaResumes)) s.orgPendingQuotaResumes = [];

      if (!s.orgMembers.some((m) => m.id === ORG_USER_ID)) {
        s.orgMembers.push({
          id: ORG_USER_ID,
          kind: 'user',
          nickname: '老板',
          persona: '最高决策者，向 Muse 秘书下达任务，也可在项目群或私聊里直接 @任意员工。',
          avatarColor: '#18181b',
          status: 'idle',
          createdAt: now,
          updatedAt: now
        });
        dirty = true;
      }
      if (!s.orgMembers.some((m) => m.id === ORG_MUSE_ID)) {
        s.orgMembers.push({
          id: ORG_MUSE_ID,
          kind: 'muse',
          nickname: 'Muse总管',
          reasoningEffort: 'high',
          persona: '老板的专属总管秘书，负责建群组队、@分派任务、督办部门主管、整理群共享文件与汇报验收。',
          avatarColor: '#111827',
          status: 'idle',
          createdAt: now,
          updatedAt: now
        });
        dirty = true;
      }

      // Reset any stuck 'busy' members from a previous crash
      for (const m of s.orgMembers) {
        if (m.status === 'busy') {
          m.status = 'idle';
          m.currentTaskSummary = undefined;
          dirty = true;
        }
      }
    });
    const synced = this.syncProjectsAndMembers(true);
    if (dirty || synced) this.onStateChanged();
  }

  /**
   * Synchronizes v0.9 Projects <-> Project Groups (including proj-default as Company HQ)
   * and folds per-project CLI conversation history / enabled CLIs into group member rosters.
   */
  syncProjectsAndMembers(silent = false): boolean {
    const now = new Date().toISOString();
    let dirty = false;

    this.store.update((s) => {
      if (!Array.isArray(s.orgMembers)) s.orgMembers = [];
      if (!Array.isArray(s.orgGroups)) s.orgGroups = [];
      const orgMembers = s.orgMembers;

      const ensureDefaultCliMember = (cliId: string): OrgMember => {
        const existing =
          orgMembers.find((m) => m.kind === 'cli' && m.cliId === cliId && !m.departmentId) ||
          orgMembers.find((m) => m.kind === 'cli' && m.cliId === cliId);
        const cfg = s.cliConfigs?.[cliId];
        if (existing) {
          if (!existing.model && cfg?.defaultModel) {
            existing.model = cfg.defaultModel;
            existing.updatedAt = now;
            dirty = true;
          }
          return existing;
        }
        const def = CLI_REGISTRY.find((c) => c.id === cliId);
        const rolePreset = DEFAULT_CLI_ROLE[cliId];
        const created: OrgMember = {
          id: `omem-cli-${cliId}`,
          kind: 'cli',
          nickname: rolePreset?.nickname || `${def?.name || cliId} 专员`,
          cliId,
          model: cfg?.defaultModel || def?.models[0] || '',
          reasoningEffort: cfg?.reasoningEffort || 'default',
          persona: rolePreset?.persona || `${def?.name || cliId} 专属 CLI 协同员工`,
          avatarColor: MEMBER_COLORS[orgMembers.length % MEMBER_COLORS.length],
          status: 'idle',
          createdAt: now,
          updatedAt: now
        };
        orgMembers.push(created);
        dirty = true;
        return created;
      };

      const enabledCliIds = Object.entries(s.cliConfigs || {})
        .filter(([, cfg]) => Boolean(cfg?.enabled))
        .map(([id]) => id);

      const validProjectIds = new Set((s.projects || []).map((p) => p.id));

      // Remove orphan project groups whose underlying project was deleted
      const beforeGroupCount = s.orgGroups.length;
      s.orgGroups = s.orgGroups.filter(
        (g) => !(g.kind === 'project' && g.projectId && g.projectId !== 'proj-default' && !validProjectIds.has(g.projectId))
      );
      if (s.orgGroups.length !== beforeGroupCount) dirty = true;

      for (const proj of s.projects || []) {
        const isHq = proj.id === 'proj-default';
        const cliIdsForProj = new Set<string>();

        // Include every CLI that has historical messages or sessions in this project
        for (const msg of s.messages || []) {
          if (!msg.sessionId?.startsWith('org:') && msg.projectId === proj.id && msg.agentId && msg.agentId !== 'muse' && msg.agentId !== 'system') {
            cliIdsForProj.add(msg.agentId);
          }
        }
        for (const sess of s.sessions || []) {
          if (sess.projectId === proj.id && sess.cliId) {
            cliIdsForProj.add(sess.cliId);
          }
        }
        // For Company HQ (默认总控台), also include all currently enabled CLIs
        if (isHq) {
          for (const cid of enabledCliIds) cliIdsForProj.add(cid);
        }

        const ensuredMembers = Array.from(cliIdsForProj).map((cid) => ensureDefaultCliMember(cid));
        let group = s.orgGroups.find((g) => g.kind === 'project' && g.projectId === proj.id);

        if (!group) {
          group = {
            id: isHq ? 'ogrp-proj-default' : `ogrp-${proj.id}`,
            kind: 'project',
            name: proj.name || (isHq ? '默认总控台' : '未命名项目'),
            description: proj.description || (isHq ? '公司大群 · 默认总控台与全员协作大厅' : ''),
            projectId: proj.id,
            repoPath: proj.repoPath || '',
            memberIds: Array.from(new Set([ORG_USER_ID, ORG_MUSE_ID, ...ensuredMembers.map((m) => m.id)])),
            status: 'idle',
            lastMessagePreview: isHq
              ? '公司大群已就绪 · 全体常用 CLI 员工待命，双击成员可独立小窗查看分析过程'
              : '项目群聊已就绪 · 可 @Muse总管 组队或双击右侧成员查看具体分析过程',
            lastMessageAt: proj.updatedAt || now,
            createdAt: proj.createdAt || now,
            updatedAt: now
          };
          if (isHq) {
            s.orgGroups.unshift(group);
          } else {
            s.orgGroups.push(group);
          }
          dirty = true;
        } else {
          // Keep group metadata synced with ProjectGroup
          if (proj.name && group.name !== proj.name) {
            group.name = proj.name;
            dirty = true;
          }
          if (proj.repoPath !== undefined && group.repoPath !== (proj.repoPath || '')) {
            group.repoPath = proj.repoPath || '';
            dirty = true;
          }
          if (proj.description && group.description !== proj.description) {
            group.description = proj.description;
            dirty = true;
          }
          if (!group.memberIds.includes(ORG_USER_ID)) {
            group.memberIds.unshift(ORG_USER_ID);
            dirty = true;
          }
          if (!group.memberIds.includes(ORG_MUSE_ID)) {
            group.memberIds.splice(1, 0, ORG_MUSE_ID);
            dirty = true;
          }

          // Fold CLI members into the group unless explicitly excluded by the user
          const excluded = new Set(group.excludedMemberIds || []);
          const existingCliIds = new Set(
            group.memberIds
              .map((mid) => orgMembers.find((m) => m.id === mid))
              .filter((m): m is OrgMember => Boolean(m && m.kind === 'cli' && m.cliId))
              .map((m) => m.cliId!)
          );
          for (const em of ensuredMembers) {
            if (em.cliId && !existingCliIds.has(em.cliId) && !excluded.has(em.id)) {
              group.memberIds.push(em.id);
              existingCliIds.add(em.cliId);
              dirty = true;
            }
          }
        }
      }
    });

    if (dirty && !silent) this.onStateChanged();
    return dirty;
  }

  private getMember(id: string): OrgMember | undefined {
    return (this.store.getState().orgMembers || []).find((m) => m.id === id);
  }

  private getGroup(id: string): OrgChatGroup | undefined {
    return (this.store.getState().orgGroups || []).find((g) => g.id === id);
  }

  private setMemberStatus(memberId: string, status: OrgMemberStatus, summary?: string): void {
    this.store.update((s) => {
      const m = (s.orgMembers || []).find((x) => x.id === memberId);
      if (m) {
        m.status = status;
        if (summary !== undefined) {
          m.currentTaskSummary = summary || undefined;
        } else if (status !== 'busy') {
          m.currentTaskSummary = undefined;
        }
        m.updatedAt = new Date().toISOString();
      }
    });
    this.onStateChanged();
  }

  private appendMessage(params: {
    groupId: string;
    sender: OrgMember;
    kind: OrgChatMessage['kind'];
    content: string;
    replyToMessageId?: string;
    mentions?: Array<{ memberId: string; displayName: string }>;
    rosterProposal?: OrgRosterProposal;
    taskId?: string;
    sharedFileIds?: string[];
  }): OrgChatMessage {
    const now = new Date().toISOString();
    const state = this.store.getState();
    const replyTarget = params.replyToMessageId
      ? (state.orgMessages || []).find((m) => m.id === params.replyToMessageId)
      : undefined;

    const msg: OrgChatMessage = {
      id: `omsg-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      groupId: params.groupId,
      senderId: params.sender.id,
      senderName: formatOrgMemberName(params.sender),
      senderKind: params.sender.kind,
      kind: params.kind,
      content: params.content,
      replyToMessageId: params.replyToMessageId,
      replyToSenderName: replyTarget?.senderName,
      replyToSnippet: replyTarget?.content.replace(/\s+/g, ' ').slice(0, 90),
      mentions: params.mentions || [],
      rosterProposal: params.rosterProposal,
      taskId: params.taskId,
      sharedFileIds: params.sharedFileIds,
      createdAt: now
    };

    this.store.update((s) => {
      s.orgMessages = [...(s.orgMessages || []), msg].slice(-1200);
      const grp = (s.orgGroups || []).find((g) => g.id === params.groupId);
      if (grp) {
        grp.lastMessagePreview = `${msg.senderName}: ${msg.content.replace(/\s+/g, ' ').slice(0, 80)}`;
        grp.lastMessageAt = now;
        grp.updatedAt = now;
      }
    });
    this.onStateChanged();
    return msg;
  }

  private parseMentions(text: string, members: OrgMember[]): Array<{ memberId: string; displayName: string }> {
    if (!text.includes('@')) return [];
    const found: Array<{ memberId: string; displayName: string }> = [];
    const seen = new Set<string>();
    const candidates: Array<{ member: OrgMember; tok: string; displayName: string }> = [];

    for (const m of members) {
      const displayName = formatOrgMemberName(m);
      const toks = new Set<string>([displayName, m.nickname]);
      if (m.kind === 'muse') {
        toks.add('Muse');
        toks.add('Muse总管');
        toks.add('muse');
        toks.add('muse总管');
      }
      if (m.cliId && members.filter(other=>other.cliId===m.cliId).length===1) toks.add(m.cliId);
      for (const tok of toks) {
        if (tok.trim()) candidates.push({ member: m, tok: tok.trim(), displayName });
      }
    }
    candidates.sort((a, b) => b.tok.length - a.tok.length);

    const lower = text.toLowerCase();
    for (const c of candidates) {
      if (seen.has(c.member.id)) continue;
      const needle = `@${c.tok.toLowerCase()}`;
      const idx = lower.indexOf(needle);
      if (idx !== -1) {
        const after = lower[idx + needle.length] || '';
        if (!after || /[\s,，。；;：:！!？?\)）\]】\n]/.test(after)) {
          seen.add(c.member.id);
          found.push({ memberId: c.member.id, displayName: c.displayName });
        }
      }
    }
    return found;
  }

  private learnHabits(taskPrompt: string, members: OrgProposedMember[]): void {
    const category = classifyTaskCategory(taskPrompt);
    const now = new Date().toISOString();
    this.store.update((s) => {
      const habits = s.orgHabits || [];
      for (const m of members) {
        const hit = habits.find(
          (h) => h.taskCategory === category && h.preferredCliId === m.cliId && h.preferredNickname === m.nickname
        );
        if (hit) {
          hit.preferredModel = m.model || hit.preferredModel;
          hit.preferredEffort = m.reasoningEffort || hit.preferredEffort;
          hit.departmentId = m.departmentId ?? hit.departmentId;
          hit.weight += 1;
          hit.updatedAt = now;
        } else {
          habits.push({
            id: `ohab-${crypto.randomBytes(4).toString('hex')}`,
            taskCategory: category,
            preferredCliId: m.cliId,
            preferredModel: m.model || '',
            preferredNickname: m.nickname,
            preferredEffort: m.reasoningEffort || 'default',
            departmentId: m.departmentId,
            weight: 1,
            updatedAt: now
          });
        }
      }
      s.orgHabits = habits.slice(-80);
    });
  }

  private async recommendMembers(
    taskPrompt: string,
    mode: OrgDecisionMode
  ): Promise<{ members: OrgProposedMember[]; habitHint?: string }> {
    const state = this.store.getState();
    const clis: DetectedCli[] = await scanLocalClis(state);
    const enabled = clis.filter((c) => c.installed && c.config.enabled);
    const pool = enabled.length > 0 ? enabled : clis.slice(0, 3);
    const category = classifyTaskCategory(taskPrompt);

    const pickCli = (preferred: string[], idxFallback = 0): DetectedCli => {
      for (const id of preferred) {
        const hit = pool.find((c) => c.id === id);
        if (hit) return hit;
      }
      return pool[idxFallback % Math.max(1, pool.length)] || clis[0];
    };

    // Check matching Department first
    const departments = state.orgDepartments || [];
    const matchedDepts = departments.filter((d) => {
      const kw = `${d.name} ${d.description}`.toLowerCase();
      return (
        taskPrompt.toLowerCase().includes(d.name.toLowerCase()) ||
        (category === 'frontend_ui' && /(前端|设计|产品|ui)/i.test(kw)) ||
        (category === 'backend_arch' && /(研发|后端|架构|工程)/i.test(kw)) ||
        (category === 'research_writing' && /(调研|研究|内容|分析)/i.test(kw)) ||
        (category === 'review_qa' && /(测试|质量|审阅|qa)/i.test(kw))
      );
    });

    // Mode 2: User Habit Decision
    if (mode === 'habit') {
      const learned = (state.orgHabits || [])
        .filter((h) => h.taskCategory === category)
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 3);
      if (learned.length > 0) {
        return {
          habitHint: `已按「用户习惯决策」匹配到 ${learned.length} 条同类历史分派习惯（可直接微调或确认）。`,
          members: learned.map((h, i) => {
            const cli = pickCli([h.preferredCliId], i);
            return {
              tempId: `prop-${i + 1}`,
              nickname: h.preferredNickname,
              cliId: cli.id,
              model: h.preferredModel || cli.config.defaultModel || cli.models[0] || '',
              reasoningEffort: h.preferredEffort || 'default',
              persona: `依据老板历史习惯安排的「${h.preferredNickname}」`,
              departmentId: h.departmentId,
              taskBrief: taskPrompt,
              reason: `历史同类任务曾选用 ${h.weight} 次`
            };
          })
        };
      }
    }

    // Reuse specialists before proposing another employee for the same model.
    const tokens = taskPrompt.toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fa5]+/g) || [];
    const terms = new Set(tokens.flatMap(t=>t.length<=2?[t]:[t,...Array.from({length:t.length-1},(_,i)=>t.slice(i,i+2))]));
    const specialists = (state.orgMembers||[]).filter(m=>{
      if(!m.departmentId || !m.model || m.kind!=='cli' || m.status==='busy') return false;
      const c=enabled.find(c=>c.id===m.cliId);
      return !!c && (!c.config.allowedModels?.length || c.config.allowedModels.includes(m.model));
    }).map(m=>{
      const profile=state.modelProfiles?.[m.model!];
      const label=(m.nickname+' '+(m.teamName||'')).toLowerCase();
      const skills=[m.persona,profile?.summary,...(profile?.strengths||[])].join(' ').toLowerCase();
      const score=[...terms].reduce((n,t)=>n+(t.length<2?0:label.includes(t)?4:skills.includes(t)?1:0),0);
      return {m,score};
    }).filter(x=>x.score>=3).sort((a,b)=>b.score-a.score);
    if(specialists.length && mode!=='custom'){
      const chosen=specialists[0].m;
      return {members:[{tempId:'post-'+chosen.id, existingMemberId:chosen.id, nickname:chosen.nickname,
        cliId:chosen.cliId!, model:chosen.model!, reasoningEffort:chosen.reasoningEffort||'default',
        persona:chosen.persona, departmentId:chosen.departmentId,isDepartmentLead:chosen.isDepartmentLead,
        taskBrief:taskPrompt,reason:'复用现有岗位 · '+(chosen.teamName||chosen.nickname)}]};
    }

    // Pull matched Department Lead(s) when applicable
    if (matchedDepts.length > 0) {
      const deptProposals: OrgProposedMember[] = [];
      for (const dept of matchedDepts.slice(0, 2)) {
        const lead = dept.leadMemberId ? this.getMember(dept.leadMemberId) : undefined;
        const fallbackCli = pickCli(['codex', 'claude', 'antigravity']);
        if (!lead) {
          const staff = dept.memberIds.map(id=>this.getMember(id)).find(m=>m && m.status!=='busy' && enabled.some(c=>c.id===m.cliId));
          if (staff) {
            deptProposals.push({tempId:'post-'+staff.id,existingMemberId:staff.id,nickname:staff.nickname,cliId:staff.cliId!,
              model:staff.model||'',reasoningEffort:staff.reasoningEffort||'default',persona:staff.persona,departmentId:dept.id,
              taskBrief:taskPrompt,reason:'Muse 直管 · '+dept.name});
            continue;
          }
        }
        deptProposals.push({
          tempId: `prop-dept-${dept.id}`,
          existingMemberId: lead?.id,
          nickname: lead?.nickname || `${dept.name}主管`,
          cliId: lead?.cliId || fallbackCli.id,
          model: lead?.model || fallbackCli.config.defaultModel || fallbackCli.models[0] || '',
          reasoningEffort: lead?.reasoningEffort || 'high',
          persona: lead?.persona || `统筹「${dept.name}」部门群员工并行执行并汇报`,
          departmentId: dept.id,
          isDepartmentLead: true,
          taskBrief: taskPrompt,
          reason: `匹配部门「${dept.name}」（${dept.leadMode === 'cli_lead' ? '主管并行带队' : 'Muse直管'}）`
        });
      }
      return {
        members: deptProposals,
        habitHint: mode === 'custom' ? '当前为「用户自主决策」，可自由增删成员或修改模型。' : undefined
      };
    }

    const templates: Record<string, Array<{ nickname: string; preferred: string[]; persona: string; reason: string }>> = {
      frontend_ui: [
        { nickname: '前端主程', preferred: ['antigravity', 'claude', 'codex', 'gemini'], persona: '资深前端与交互工程师', reason: '负责核心界面与交互实现' },
        { nickname: '体验审阅官', preferred: ['codex', 'claude', 'gemini'], persona: '前端边界与性能审阅专家', reason: '负责代码审查与交互细节回归' }
      ],
      backend_arch: [
        { nickname: '架构工程师', preferred: ['codex', 'claude', 'deepseek'], persona: '系统与后端架构专家', reason: '负责核心逻辑与数据层落地' }
      ],
      research_writing: [
        { nickname: '深度调研员', preferred: ['claude', 'gemini', 'kimi', 'codex'], persona: '行业与技术研究专家', reason: '负责资料汇总与结构化分析报告' },
        { nickname: '事实核查员', preferred: ['codex', 'deepseek', 'antigravity'], persona: '数据核验与逻辑校对专家', reason: '负责数据交叉验证与结论打磨' }
      ],
      review_qa: [
        { nickname: '代码审计师', preferred: ['codex', 'claude', 'deepseek'], persona: '根因定位与回归测试专家', reason: '负责缺陷排查与修复验证' }
      ],
      fullstack_project: [
        { nickname: '主程架构师', preferred: ['codex', 'claude', 'antigravity'], persona: '全栈核心架构与代码落地专家', reason: '负责主体工程与核心功能实现' },
        { nickname: '产品与交付官', preferred: ['antigravity', 'claude', 'gemini', 'kimi'], persona: '交互打磨、测试与文档交付专家', reason: '负责体验完善与文档沉淀' }
      ]
    };

    const chosen = templates[category] || templates.fullstack_project;
    const usedCliIds = new Set<string>();
    const members: OrgProposedMember[] = chosen.map((tpl, idx) => {
      let cli = pickCli(tpl.preferred, idx);
      if (usedCliIds.has(cli.id) && pool.length > 1) {
        const alt = pool.find((c) => !usedCliIds.has(c.id));
        if (alt) cli = alt;
      }
      usedCliIds.add(cli.id);
      return {
        tempId: `prop-${idx + 1}`,
        nickname: tpl.nickname,
        cliId: cli.id,
        model: cli.config.allowedModels?.[0] || cli.config.defaultModel || cli.config.scannedModels?.[0] || cli.models[0] || '',
        reasoningEffort: idx === 0 ? 'high' : 'medium',
        persona: tpl.persona,
        taskBrief: `${taskPrompt}\n\n[本岗位分工] ${tpl.reason}`,
        reason: tpl.reason
      };
    });

    return {
      members,
      habitHint:
        mode === 'habit'
          ? '该任务类别尚无历史习惯样本，先按智能策略推荐；本次确认后将自动沉淀为你的习惯。'
          : mode === 'custom'
            ? '当前为「用户自主决策」，请自由增删成员、切换模型与思考强度后再派发。'
            : undefined
    };
  }

  /**
   * Steps 1 & 2: Muse proposes whether to create a new Project Group & which team members/models to assign.
   */
  async proposeTeam(params: {
    taskPrompt: string;
    sourceGroupId?: string;
    groupAction?: 'create_new' | 'use_existing';
    targetGroupName?: string;
    targetGroupId?: string;
    repoPath?: string;
    customMembers?: OrgProposedMember[];
  }): Promise<{ proposal: OrgRosterProposal; groupMessage?: OrgChatMessage }> {
    const state = this.store.getState();
    const mode: OrgDecisionMode = state.orgDecisionMode || 'smart';
    const rec =
      params.customMembers && params.customMembers.length > 0
        ? { members: params.customMembers, habitHint: undefined }
        : await this.recommendMembers(params.taskPrompt, mode);

    const existingGroup = params.targetGroupId ? this.getGroup(params.targetGroupId) : undefined;
    const groupAction = params.groupAction || (existingGroup ? 'use_existing' : 'create_new');
    const targetGroupName = (params.targetGroupName || existingGroup?.name || deriveGroupName(params.taskPrompt)).trim();

    const proposal: OrgRosterProposal = {
      proposalId: `oprop-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      taskTitle: targetGroupName.replace(/群$/, ''),
      taskPrompt: params.taskPrompt,
      decisionMode: mode,
      groupAction,
      targetGroupName,
      targetGroupId: existingGroup?.id,
      repoPath: params.repoPath || existingGroup?.repoPath || state.projects[0]?.repoPath || process.cwd(),
      members: rec.members,
      status: 'pending',
      habitHint: rec.habitHint,
      createdAt: new Date().toISOString()
    };

    if (params.sourceGroupId && this.getGroup(params.sourceGroupId)) {
      const muse = this.getMember(ORG_MUSE_ID)!;
      this.store.update((s) => {
        const g = (s.orgGroups || []).find((x) => x.id === params.sourceGroupId);
        if (g) g.status = 'pending_confirm';
      });
      const msg = this.appendMessage({
        groupId: params.sourceGroupId,
        sender: muse,
        kind: 'roster_proposal',
        content: `已评估本轮任务（${groupAction === 'create_new' ? `建议新建项目群「${targetGroupName}」` : `在当前群推进`}），拟安排 ${proposal.members.length} 位成员。请确认或增删成员/更换模型后派发：`,
        rosterProposal: proposal
      });
      return { proposal, groupMessage: msg };
    }

    // Originated from top-left Muse 1v1 DM: store pending proposal so MuseChatView renders the confirmation card inline!
    this.store.update((s) => {
      s.pendingMuseProposal = proposal;
    });
    this.onStateChanged();
    return { proposal };
  }

  /**
   * Confirms Step 1 & 2 Roster Proposal -> creates/updates Project Group & Member profiles -> runs Step 3 @dispatches!
   */
  async confirmRoster(input: {
    proposalId: string;
    sourceGroupId?: string;
    messageId?: string;
    groupAction?: 'create_new' | 'use_existing';
    targetGroupName: string;
    targetGroupId?: string;
    repoPath?: string;
    members: OrgProposedMember[];
  }): Promise<{ group: OrgChatGroup; members: OrgMember[] }> {
    const state = this.store.getState();
    const msgProposal = input.messageId
      ? (state.orgMessages || []).find((m) => m.id === input.messageId)?.rosterProposal
      : undefined;
    const baseProposal = msgProposal || state.pendingMuseProposal;
    const taskPrompt = baseProposal?.taskPrompt || input.members[0]?.taskBrief || input.targetGroupName;
    const now = new Date().toISOString();

    this.learnHabits(taskPrompt, input.members);

    // Resolve or create CLI members
    const resolvedMembers: OrgMember[] = [];
    this.store.update((s) => {
      const list = s.orgMembers || [];
      input.members.forEach((spec, idx) => {
        let existing = spec.existingMemberId ? list.find((m) => m.id === spec.existingMemberId) : undefined;
        if (existing) {
          existing.nickname = spec.nickname.trim();
          existing.cliId = spec.cliId;
          existing.model = spec.model;
          existing.reasoningEffort = spec.reasoningEffort || 'default';
          existing.persona = spec.persona || existing.persona;
          existing.updatedAt = now;
          resolvedMembers.push({ ...existing });
        } else {
          const created: OrgMember = {
            id: `omem-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
            kind: 'cli',
            nickname: spec.nickname.trim(),
            cliId: spec.cliId,
            model: spec.model,
            reasoningEffort: spec.reasoningEffort || 'default',
            persona: spec.persona || '',
            avatarColor: MEMBER_COLORS[(list.length + idx) % MEMBER_COLORS.length],
            departmentId: spec.departmentId,
            isDepartmentLead: Boolean(spec.isDepartmentLead),
            status: 'idle',
            createdAt: now,
            updatedAt: now
          };
          const dept = s.orgDepartments?.find(d=>d.id===created.departmentId);
          if(dept){
            dept.memberIds.push(created.id);
            s.orgGroups?.find(g=>g.id===dept.groupId)?.memberIds.push(created.id);
            if (created.isDepartmentLead && !dept.leadMemberId) {
              dept.leadMemberId=created.id;dept.leadMode='cli_lead';
            } else created.isDepartmentLead=false;
          }
          list.push(created);
          resolvedMembers.push(created);
        }
      });
      s.orgMembers = list;
    });

    // Create new Project Group OR reuse existing group
    const action = input.groupAction || baseProposal?.groupAction || 'create_new';
    let targetGroup: OrgChatGroup;
    const finalName = input.targetGroupName.trim() || deriveGroupName(taskPrompt);
    const repoPath = input.repoPath || baseProposal?.repoPath || state.projects[0]?.repoPath || process.cwd();

    if (action === 'use_existing' && (input.targetGroupId || baseProposal?.targetGroupId || input.sourceGroupId)) {
      const gid = input.targetGroupId || baseProposal?.targetGroupId || input.sourceGroupId!;
      this.store.update((s) => {
        const g = (s.orgGroups || []).find((x) => x.id === gid);
        if (g) {
          g.name = finalName || g.name;
          g.repoPath = repoPath || g.repoPath;
          g.memberIds = Array.from(new Set([...g.memberIds, ...resolvedMembers.map((m) => m.id)]));
          g.status = 'active';
          g.updatedAt = now;
        }
      });
      targetGroup = this.getGroup(gid)!;
    } else {
      // Also create a real v0.9 ProjectGroup so CliRunner/Spaces/MDs stay 100% unified!
      const v09Proj = this.store.addProject({
        name: finalName,
        description: taskPrompt.slice(0, 180),
        repoPath,
        createdBy: 'muse'
      });
      const gid = `ogrp-${v09Proj.id}`;
      const newGroup: OrgChatGroup = {
        id: gid,
        kind: 'project',
        name: finalName,
        description: taskPrompt.slice(0, 180),
        projectId: v09Proj.id,
        repoPath: v09Proj.repoPath,
        memberIds: Array.from(new Set([ORG_USER_ID, ORG_MUSE_ID, ...resolvedMembers.map((m) => m.id)])),
        status: 'active',
        lastMessagePreview: `项目群「${finalName}」已创建`,
        lastMessageAt: now,
        createdAt: now,
        updatedAt: now
      };
      this.store.update((s) => {
        s.orgGroups = [newGroup, ...(s.orgGroups || []).filter((g) => g.id !== gid)];
      });
      targetGroup = newGroup;

      // Mirror Boss's original task as the opening bubble with @Muse总管 inside the new Project Group!
      const boss = this.getMember(ORG_USER_ID)!;
      const muse = this.getMember(ORG_MUSE_ID)!;
      this.appendMessage({
        groupId: targetGroup.id,
        sender: boss,
        kind: 'chat',
        content: `@${muse.nickname} ${taskPrompt}`,
        mentions: [{ memberId: muse.id, displayName: muse.nickname }]
      });
    }

    // Mark proposal confirmed
    this.store.update((s) => {
      if (s.pendingMuseProposal?.proposalId === input.proposalId) {
        s.pendingMuseProposal = null;
      }
      if (input.messageId) {
        const msg = (s.orgMessages || []).find((m) => m.id === input.messageId);
        if (msg?.rosterProposal) {
          msg.rosterProposal = {
            ...msg.rosterProposal,
            targetGroupId: targetGroup.id,
            targetGroupName: targetGroup.name,
            members: input.members,
            status: 'confirmed',
            confirmedAt: now
          };
        }
      }
    });
    this.onStateChanged();

    // Step 3: Dispatch to every confirmed member in parallel with round tracking!
    const muse = this.getMember(ORG_MUSE_ID)!;
    const roundId = `rnd-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
    this.rounds.set(roundId, {
      roundId,
      groupId: targetGroup.id,
      total: resolvedMembers.length,
      done: 0,
      summaries: []
    });

    for (let i = 0; i < resolvedMembers.length; i++) {
      const m = resolvedMembers[i];
      const brief = input.members[i]?.taskBrief || taskPrompt;
      void this.dispatchToMember({
        groupId: targetGroup.id,
        memberId: m.id,
        upstreamMemberId: muse.id,
        prompt: brief,
        roundId
      });
    }

    return { group: targetGroup, members: resolvedMembers };
  }

  cancelPendingMuseProposal(): void {
    this.store.update((s) => {
      s.pendingMuseProposal = null;
    });
    this.onStateChanged();
  }

  /**
   * Sends a user message inside any Project Group / Department Group / Employee DM.
   * - If user @mentions CLI employee(s): direct Boss-to-Employee dispatch (Muse monitors!)
   * - If member_dm: direct dispatch to that employee!
   * - If @Muse总管 or general task in project group: triggers Step 2 Roster Proposal inside group!
   */
  async sendGroupMessage(params: {
    groupId: string;
    content: string;
    replyToMessageId?: string;
    sharedFileIds?: string[];
  }): Promise<{ message: OrgChatMessage }> {
    const group = this.getGroup(params.groupId);
    if (!group) throw new Error('Group not found');
    const boss = this.getMember(ORG_USER_ID)!;
    const allMembers = this.store.getState().orgMembers || [];
    const groupMembers = allMembers.filter((m) => group.memberIds.includes(m.id));
    const mentions = this.parseMentions(params.content,groupMembers);

    if(group.kind==='member_dm' && !groupMembers.some(m=>m.kind==='cli')) throw new Error('该岗位已归档，请先恢复');
    const msg = this.appendMessage({
      groupId: group.id,
      sender: boss,
      kind: 'chat',
      content: params.content,
      replyToMessageId: params.replyToMessageId,
      mentions,
      sharedFileIds: params.sharedFileIds
    });

    // Direct @CLI employee dispatch by Boss
    const mentionedClis = mentions
      .map((m) => this.getMember(m.memberId))
      .filter((m): m is OrgMember => Boolean(m && m.kind === 'cli'));

    if (mentionedClis.length > 0) {
      for (const target of mentionedClis) {
        void this.dispatchToMember({
          groupId: group.id,
          memberId: target.id,
          directOnly: mentionedClis.length>1,
          upstreamMemberId: boss.id,
          prompt: params.content,
          sharedFileIds: params.sharedFileIds,
          skipDispatchBubble: true
        });
      }
      return { message: msg };
    }

    // Employee 1v1 DM
    if (group.kind === 'member_dm') {
      const emp = groupMembers.find((m) => m.kind === 'cli');
      if (emp) {
        void this.dispatchToMember({
          groupId: group.id,
          memberId: emp.id,
          upstreamMemberId: boss.id,
          prompt: params.content,
          sharedFileIds: params.sharedFileIds,
          skipDispatchBubble: true
        });
      }
      return { message: msg };
    }

    // Department Group direct Boss instruction -> dispatch to Department Lead or Muse
    if (group.kind === 'department' && group.departmentId) {
      const dept = (this.store.getState().orgDepartments || []).find((d) => d.id === group.departmentId);
      if (dept?.leadMemberId) {
        void this.dispatchToMember({
          groupId: group.id,
          memberId: dept.leadMemberId,
          upstreamMemberId: boss.id,
          prompt: params.content,
          sharedFileIds: params.sharedFileIds,
          skipDispatchBubble: true
        });
        return { message: msg };
      }
    }

    // General or @Muse总管 message in Project Group -> propose team / dispatch!
    if (params.content.trim().length >= 4) {
      await this.proposeTeam({
        taskPrompt: params.content,
        sourceGroupId: group.id,
        groupAction: 'use_existing',
        targetGroupId: group.id,
        targetGroupName: group.name
      });
    }

    return { message: msg };
  }

  /**
   * Zero-Loss Context Bus: packs Group Shared Files (Spaces, MDs, prior CLI handoffs) into `<cwd>/.musedeck/context/`
   */
  private packGroupContext(cwd: string, group: OrgChatGroup, explicitFileIds?: string[]): string {
    const targetRoot = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
    const ctxDir = path.join(targetRoot, '.musedeck', 'context');
    try {
      fs.mkdirSync(ctxDir, { recursive: true });
    } catch {
      return '';
    }

    const state = this.store.getState();
    const groupFiles = (state.orgSharedFiles || []).filter((f) => f.groupId === group.id);
    const selected: OrgSharedFile[] = [];
    const seen = new Set<string>();
    for (const id of explicitFileIds || []) {
      const f = groupFiles.find((x) => x.id === id);
      if (f && !seen.has(f.id)) {
        seen.add(f.id);
        selected.push(f);
      }
    }
    for (const f of groupFiles) {
      if (selected.length >= 10) break;
      if (!seen.has(f.id)) {
        seen.add(f.id);
        selected.push(f);
      }
    }

    // Also include recent Spaces & MD docs linked to this projectId!
    const staged: Array<{ title: string; kind: string; path: string }> = [];
    for (const f of selected) {
      if (!f.filePath || !fs.existsSync(f.filePath)) continue;
      try {
        const safe = f.title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 48) || f.id;
        const ext = path.extname(f.filePath) || '.md';
        const dest = path.join(ctxDir, `${f.id}-${safe}${ext}`);
        fs.copyFileSync(f.filePath, dest);
        staged.push({ title: f.title, kind: f.kind, path: dest });
      } catch {
        // ignore unreadable
      }
    }

    if (group.projectId) {
      for (const sp of this.spaceManager.listSpaces().filter((s) => s.projectId === group.projectId).slice(0, 3)) {
        if (fs.existsSync(sp.htmlPath)) {
          const dest = path.join(ctxDir, `${sp.id}.html`);
          try {
            fs.copyFileSync(sp.htmlPath, dest);
            staged.push({ title: sp.title, kind: 'space', path: dest });
          } catch {
            // ignore
          }
        }
      }
      for (const doc of this.mdDocManager.listDocs().filter((d) => d.projectId === group.projectId).slice(0, 4)) {
        if (fs.existsSync(doc.mdPath)) {
          const dest = path.join(ctxDir, `${doc.id}.md`);
          try {
            fs.copyFileSync(doc.mdPath, dest);
            staged.push({ title: doc.title, kind: 'markdown', path: dest });
          } catch {
            // ignore
          }
        }
      }
    }

    if (staged.length === 0) return '';
    return [
      `【群共享文件零丢失数据包 · 「${group.name}」】`,
      '执行任务前请先读取以下上游共享资料（含交互空间 / 调研文档 / 前序成员完整交接报告），严禁遗漏：',
      ...staged.map((s, i) => `${i + 1}. [${s.kind}] ${s.title} → \`${s.path}\``),
      ''
    ].join('\n');
  }

  /**
   * Steps 3 -> 4 -> 5: Dispatches task to a CLI member (or triggers Hybrid Department Cascade for a Department Lead!)
   */
  async dispatchToMember(params: {
    groupId: string;
    memberId: string;
    upstreamMemberId: string;
    prompt: string;
    sharedFileIds?: string[];
    directOnly?:boolean;
    skipDispatchBubble?: boolean;
    skipQuotaPrecheck?: boolean;
    roundId?: string;
    cascadeBatchId?: string;
  }): Promise<void> {
    const group = this.getGroup(params.groupId);
    const member = this.getMember(params.memberId);
    const upstream = this.getMember(params.upstreamMemberId) || this.getMember(ORG_MUSE_ID)!;
    if (!group || !member || member.kind !== 'cli') return;

    if (group.kind==='member_dm' && !group.memberIds.includes(member.id)) return;
    const memberDisp = formatOrgMemberName(member);
    const upstreamDisp = formatOrgMemberName(upstream);

    if (!params.skipDispatchBubble) {
      this.appendMessage({
        groupId: group.id,
        sender: upstream,
        kind: 'dispatch',
        content: `@${memberDisp}\n${params.prompt}`,
        mentions: [{ memberId: member.id, displayName: memberDisp }],
        sharedFileIds: params.sharedFileIds
      });
    }

    // Check if member is a Department Lead being dispatched from a Project Group -> Hybrid Department Cascade!
    if (!params.directOnly && !params.roundId && group.kind === 'project' && (member.isDepartmentLead || (member.isTeamLead && member.teamName)) && member.departmentId && !params.cascadeBatchId) {
      const dept = (this.store.getState().orgDepartments || []).find((d) => d.id === member.departmentId);
      const deptGroup = dept ? this.getGroup(dept.groupId) : undefined;
      const employees = dept
        ? dept.memberIds
            .map((id) => this.getMember(id))
            .filter((m): m is OrgMember => Boolean(m && m.kind === 'cli' && m.id !== member.id && group.memberIds.includes(m.id) && (member.isDepartmentLead || m.teamName === member.teamName)))
        : [];

      if (dept && deptGroup && employees.length > 0) {
        this.setMemberStatus(member.id, 'busy', `统筹「${dept.name}」${employees.length} 名成员并行执行`);
        this.appendMessage({
          groupId: group.id,
          sender: member,
          kind: 'ack',
          content: `收到 @${upstreamDisp} ，已在本项目按「${member.isDepartmentLead ? dept.name : member.teamName}」分派给 ${employees.length} 名成员并行执行，收齐后统一汇总汇报。`,
          mentions: [{ memberId: upstream.id, displayName: upstreamDisp }]
        });

        const coordinator = !member.isTeamLead && dept.leadMode === 'muse_direct' ? this.getMember(ORG_MUSE_ID)! : member;
        const coordDisp = formatOrgMemberName(coordinator);
        const empMentions = employees.map((e) => ({ memberId: e.id, displayName: formatOrgMemberName(e) }));
        this.appendMessage({
          groupId: group.id,
          sender: coordinator,
          kind: 'dispatch',
          content: `${empMentions.map((x) => `@${x.displayName}`).join(' ')}\n\n来自项目群「${group.name}」的协同任务，请各位按岗位职责并行执行并 @${coordDisp} 汇总：\n\n${params.prompt}`,
          mentions: empMentions
        });

        const batchId = `casc-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
        this.cascadeBatches.set(batchId, {
          batchId,
          projectGroupId: group.id,
          deptGroupId: deptGroup.id,
          departmentId: dept.id,
          leadMemberId: member.id,
          upstreamMemberId: upstream.id,
          taskPrompt: params.prompt,
          totalEmployees: employees.length,
          completedReports: []
        });

        for (const emp of employees) {
          void this.dispatchToMember({
            groupId: group.id,
            memberId: emp.id,
            upstreamMemberId: coordinator.id,
            prompt: `[项目群：${group.name} / 部门：${dept.name}]\n[你的岗位职责] ${emp.persona || emp.nickname}\n\n${params.prompt}`,
            skipDispatchBubble: true,
            cascadeBatchId: batchId
          });
        }
        return;
      }
    }

    // Proactive pre-check: if this CLI is already known to be in runtime quota cooldown, report immediately & schedule resume!
    const targetCliId = member.cliId || 'codex';
    if (!params.skipQuotaPrecheck && this.quotaManager?.isRuntimeExhausted(targetCliId)) {
      await this.handleMemberQuotaExhausted({
        link: {
          taskId: `precheck-${Date.now().toString(36)}`,
          groupId: group.id,
          memberId: member.id,
          upstreamMemberId: upstream.id,
          originalPrompt: params.prompt,
          sharedFileIds: params.sharedFileIds,
          roundId: params.roundId,
          cascadeBatchId: params.cascadeBatchId
        },
        group,
        member,
        upstream,
        reason: '当前 5h/周限额冷却中',
        fallbackRetryAfterMs: undefined
      });
      return;
    }

    const projectId = group.projectId || 'proj-default';
    const curState = this.store.getState();
    const projectObj =
      (curState.projects || []).find((p) => p.id === projectId) || {
        id: projectId,
        name: group.name,
        repoPath: group.repoPath || curState.projects[0]?.repoPath || process.cwd()
      };
    const cwd = group.repoPath || projectObj.repoPath || process.cwd();

    const actorRole: GovernanceRole = member.isDepartmentLead ? 'dept_lead' : 'employee';
    const modifyCheck = this.projectBrain?.checkCanModifyCode(projectId, actorRole);
    const readonlyModeNotice =
      modifyCheck && !modifyCheck.allowed
        ? `【企业治理 · 只读入驻约束】${modifyCheck.reason}\n本次仅允许只读阅读代码、分析问题与输出建议报告，严禁修改、创建或删除工作区中的任何文件！`
        : '';

    // Look up member's primary bound external session for native resume (Codex / Claude)
    const privateChat = group.kind === 'member_dm';
    const preferred = !privateChat && group.kind==="project" && this.projectBrain?.getPrimaryResumeBinding(projectId, targetCliId, member.id) || null;
    const primaryResume = preferred && preferred.environmentId === 'local-host' &&
      normalizeFsPath(preferred.workspacePath)===normalizeFsPath(cwd) ? preferred : null;
    const runningInRepo =
      typeof this.runner.listRunningTasksForRepo === 'function'
        ? this.runner.listRunningTasksForRepo(cwd)
        : [];
    const brainSnapMeta = !privateChat && this.projectBrain?.hasBrain(projectId)
      ? this.projectBrain.getSnapshot(projectObj, runningInRepo).meta
      : null;
    const shouldIsolateWorktree = Boolean(
      modifyCheck?.allowed !== false &&
        runningInRepo.length > 0 &&
        (brainSnapMeta?.governance.requireWorktreeForParallel ?? false)
    );

    // Step 4: Member acknowledges ("收到 @上游") & turns status dot RED (busy)
    const summaryText = params.prompt.replace(/\s+/g, ' ').slice(0, 60);
    this.setMemberStatus(member.id, 'busy', summaryText);
    const modeTags: string[] = [];
    if (primaryResume) modeTags.push('原生 resume 续聊');
    if (brainSnapMeta) modeTags.push('已载入项目知识库');
    if (shouldIsolateWorktree) modeTags.push('隔离 Worktree 并行');
    if (readonlyModeNotice) modeTags.push('只读保护');
    this.appendMessage({
      groupId: group.id,
      sender: member,
      kind: 'ack',
      content: `收到 @${upstreamDisp} ，正在全力执行${modeTags.length > 0 ? `（${modeTags.join(' · ')}）` : ''}...`,
      mentions: [{ memberId: upstream.id, displayName: upstreamDisp }]
    });

    const brainContext = !privateChat && this.projectBrain?.buildBrainPromptContext(projectObj, actorRole) || '';
    const ctxPrefix = privateChat ? '' : this.packGroupContext(cwd, group, params.sharedFileIds);
    const handoff = buildPortableHandoff({
      groupName: group.name,
      targetMemberName: memberDisp,
      targetCliId: member.cliId || 'codex',
      newPrompt: params.prompt,
      groupMessages: (curState.orgMessages || []).filter((m) => m.groupId === group.id).slice(-24),
      projectMessages: (curState.messages || [])
        .filter((m) => m.projectId === projectId && m.sessionId === `org:${group.id}:${member.id}`)
        .slice(-24)
    });
    const feedback = privateChat ? [] : (brainSnapMeta?.governance.reviews || [])
      .filter(r=>r.memberId === member.id && r.reviewNote && r.reviewedAt)
      .slice(0,3).map(r=>`${r.status==='accepted'?'验收通过':'需改进'}：${r.reviewNote?.slice(0,320)}`);
    const fullPrompt = [
      readonlyModeNotice,
      feedback.length ? '[本岗位在当前项目的验收反馈，仅供参考]\n'+feedback.join('\n') : '',
      brainContext,
      ctxPrefix,
      handoff.prefix,
      `[群聊角色] ${memberDisp}`,
      member.teamName ? `[小组] ${member.teamName} · ${member.isTeamLead ? '组长，核对组员结果与缺口' : '组员'}` : '',
      member.persona ? `[岗位职责] ${member.persona}` : '',
      params.prompt
    ]
      .filter(Boolean)
      .join('\n\n');

    const taskInfo = await this.runner.dispatch({
      orgMemberId: member.id, orgGroupId: group.id,
      projectId,
      agentId: targetCliId,
      externalSessionId: primaryResume?.externalSessionId,
      prompt: fullPrompt,
      source: upstream.kind === 'muse' ? 'muse' : 'user',
      model: member.model || undefined,
      reasoningEffort: member.reasoningEffort,
      repoPath: cwd,
      useWorktree: shouldIsolateWorktree
    });

    this.taskLinks.set(taskInfo.taskId, {
      taskId: taskInfo.taskId,
      groupId: group.id,
      memberId: member.id,
      upstreamMemberId: upstream.id,
      originalPrompt: params.prompt,
      sharedFileIds: params.sharedFileIds,
      roundId: params.roundId,
      cascadeBatchId: params.cascadeBatchId,
      silentDmMirror: privateChat,
      resumedSessionId: primaryResume?.externalSessionId
    });
    if (taskInfo.status !== 'running') this.handleTaskFinished(taskInfo);
  }

  /**
   * Hooked from main.ts whenever ANY CliRunner task finishes -> drives Step 5 reporting,
   * Group Shared Files archiving, green idle status reset, and Department Cascade aggregation!
   */
  handleTaskFinished(task: RunningTaskInfo): void {
    const link = this.taskLinks.get(task.taskId);
    if (!link) return;
    this.taskLinks.delete(task.taskId);

    const group = this.getGroup(link.groupId);
    const member = this.getMember(link.memberId);
    const upstream = this.getMember(link.upstreamMemberId) || this.getMember(ORG_MUSE_ID)!;
    if (!group || !member) return;

    const memberDisp = formatOrgMemberName(member);
    const upstreamDisp = formatOrgMemberName(upstream);
    const now = new Date().toISOString();

    // Archive handoff report & changed files into Group Shared Files
    const addedIds: string[] = [];
    this.store.update((s) => {
      const files = s.orgSharedFiles || [];
      if (task.reportPath) {
        const fid = `ofile-${crypto.randomBytes(4).toString('hex')}`;
        files.unshift({
          id: fid,
          groupId: group.id,
          kind: 'handoff',
          title: `${member.nickname} 完整交接报告 (${task.agentId})`,
          summary: (task.output || '').slice(0, 120),
          filePath: task.reportPath,
          sizeBytes: Buffer.byteLength(task.output || '', 'utf-8'),
          sourceMemberId: member.id,
          sourceMemberName: memberDisp,
          createdAt: now
        });
        addedIds.push(fid);
      }
      for (const cf of (task.changedFiles || []).slice(0, 8)) {
        const fid = `ofile-${crypto.randomBytes(4).toString('hex')}`;
        files.unshift({
          id: fid,
          groupId: group.id,
          kind: cf.kind === 'markdown' ? 'markdown' : cf.kind === 'html' ? 'space' : 'artifact',
          title: cf.relPath,
          filePath: cf.path,
          relPath: cf.relPath,
          sizeBytes: cf.sizeBytes,
          sourceMemberId: member.id,
          sourceMemberName: memberDisp,
          createdAt: now
        });
        addedIds.push(fid);
        if (link.mirrorProjectGroupId && link.mirrorProjectGroupId !== group.id) {
          files.unshift({
            id: `ofile-${crypto.randomBytes(4).toString('hex')}`,
            groupId: link.mirrorProjectGroupId,
            kind: cf.kind === 'markdown' ? 'markdown' : cf.kind === 'html' ? 'space' : 'artifact',
            title: cf.relPath,
            filePath: cf.path,
            relPath: cf.relPath,
            sizeBytes: cf.sizeBytes,
            sourceMemberId: member.id,
            sourceMemberName: memberDisp,
            createdAt: now
          });
        }
      }
      s.orgSharedFiles = files.slice(0, 400);
    });

    // Proactive Quota-Exhausted Closed Loop:
    // CLI reports "@Muse总管 我的限额用完了" -> Muse reads live 5h/weekly reset time -> schedules auto-resume!
    if (task.quotaExhausted) {
      void this.handleMemberQuotaExhausted({
        link,
        task,
        group,
        member,
        upstream,
        addedIds,
        reason: task.quotaReason || '额度或限流已耗尽',
        fallbackRetryAfterMs: task.quotaRetryAfterMs
      });
      return;
    }

    // Flip member status dot back to GREEN (idle) or error
    this.setMemberStatus(member.id, task.status === 'error' ? 'error' : 'idle');

    // Record task output into Project Brain governance review queue & handoff timeline
    if (this.projectBrain && group.projectId) {
      const proj = (this.store.getState().projects || []).find((p) => p.id === group.projectId);
      if (proj || group.repoPath) {
        this.projectBrain.recordTaskCompletion({
          project: proj || { id: group.projectId, name: group.name, repoPath: group.repoPath },
          taskId: task.taskId,
          memberId: member.id,
          memberName: memberDisp,
          cliId: member.cliId,
          summary: (task.output || '').trim().slice(0, 1000) || `任务状态：${task.status}`,
          changedFiles: (task.changedFiles || []).map((f) => f.relPath),
          diffStat: task.diffStat,
          succeeded: task.status === 'done'
        });
      }
    }

    // If native session resume failed, warn cleanly instead of silently dropping context
    if (task.status === 'error' && link.resumedSessionId) {
      this.appendMessage({
        groupId: group.id,
        sender: this.getMember(ORG_MUSE_ID) || member,
        kind: 'system',
        content: `⚠️ 「${memberDisp}」尝试原生续聊（${link.resumedSessionId.slice(0, 12)}...）失败。你可以在「项目知识库 → 外部会话档案」中取消主会话绑定，改为基于完整项目知识库开启新会话接力，避免丢失背景。`
      });
    }

    // Step 5: Member posts Head+Tail lossless result & tags @upstream
    const rawOut = (task.output || '').trim();
    const digest =
      rawOut.length <= 2400
        ? rawOut
        : `${rawOut.slice(0, 1400)}\n\n...（完整输出已自动存入群共享文件）...\n\n${rawOut.slice(-800)}`;

    if (link.silentDmMirror) {
      this.appendMessage({
        groupId: group.id,
        sender: member,
        kind: 'chat',
        content: task.status === 'done' ? digest || '（已完成执行）' : `执行遇到异常：\n\n${digest}`,
        mentions: [],
        taskId: task.taskId,
        sharedFileIds: addedIds
      });
      return;
    }

    this.appendMessage({
      groupId: group.id,
      sender: member,
      kind: 'report',
      content: `${task.status === 'done' ? `@${upstreamDisp} 任务已完成，请验收：` : `@${upstreamDisp} 执行遇到异常，请查看：`}\n\n${digest}`,
      mentions: [{ memberId: upstream.id, displayName: upstreamDisp }],
      taskId: task.taskId,
      sharedFileIds: addedIds
    });

    // Check Department Cascade aggregation
    if (link.cascadeBatchId) {
      const batch = this.cascadeBatches.get(link.cascadeBatchId);
      if (batch) {
        batch.completedReports.push({
          memberName: memberDisp,
          output: rawOut.slice(0, 1800),
          reportPath: task.reportPath,
          status: task.status
        });
        if (batch.completedReports.length >= batch.totalEmployees) {
          this.cascadeBatches.delete(batch.batchId);
          void this.finalizeDepartmentBatch(batch);
        }
      }
      return;
    }

    // Check Project Round completion -> Muse Secretary posts summary!
    if (link.roundId) {
      const round = this.rounds.get(link.roundId);
      if (round) {
        round.done += 1;
        round.summaries.push(`- **${memberDisp}**：${task.status === 'done' ? '已完成' : '异常'}`);
        if (round.done >= round.total) {
          this.rounds.delete(round.roundId);
          const muse = this.getMember(ORG_MUSE_ID)!;
          const boss = this.getMember(ORG_USER_ID)!;
          this.appendMessage({
            groupId: round.groupId,
            sender: muse,
            kind: 'report',
            content: `@${boss.nickname} 本轮 ${round.total} 位群成员已全部回传，所有完整交接报告与改动文件均已归档至右侧「群共享文件」：\n${round.summaries.join('\n')}\n\n你可以直接在群里 \`@任意成员\` 追改，或双击成员头像审查其完整任务流。`,
            mentions: [{ memberId: boss.id, displayName: boss.nickname }]
          });
          this.store.update((s) => {
            const g = (s.orgGroups || []).find((x) => x.id === round.groupId);
            if (g) g.status = 'idle';
          });
          this.onStateChanged();
          if (this.onWakeMuse && this.store.getState().workflow.autonomousThinkingEnabled !== false) {
            void this.onWakeMuse(
              `【项目群「${group.name}」协同完成】共 ${round.total} 名成员已交付并归档至群共享文件，请综合审阅并向老板给出下一步建议。`
            );
          }
        }
      }
    }
  }

  private async handleMemberQuotaExhausted(params: {
    link: PendingTaskLink;
    task?: RunningTaskInfo;
    group: OrgChatGroup;
    member: OrgMember;
    upstream: OrgMember;
    addedIds?: string[];
    reason: string;
    fallbackRetryAfterMs?: number;
  }): Promise<void> {
    const { link, task, group, member, upstream, addedIds, reason, fallbackRetryAfterMs } = params;
    const muse = this.getMember(ORG_MUSE_ID);
    const cliId = member.cliId || task?.agentId || 'codex';
    const memberDisp = formatOrgMemberName(member);
    const museDisp = muse ? formatOrgMemberName(muse) : 'Muse总管';

    // 1. CLI Member posts explicit @Muse总管 quota-exhausted alert in the group chat!
    const mentions: Array<{ memberId: string; displayName: string }> = [];
    if (muse) mentions.push({ memberId: muse.id, displayName: museDisp });
    if (upstream.id !== ORG_MUSE_ID) {
      mentions.push({ memberId: upstream.id, displayName: formatOrgMemberName(upstream) });
    }
    this.appendMessage({
      groupId: group.id,
      sender: member,
      kind: 'report',
      content: `@${museDisp} 我的限额已用完（${reason}），当前任务被迫暂停，待额度恢复后请再安排我继续执行。`,
      mentions,
      taskId: task?.taskId,
      sharedFileIds: addedIds && addedIds.length > 0 ? addedIds : undefined
    });

    // 2. Muse proactively reads live official 5h / weekly quota & exact recovery timestamp!
    let resetAt: string;
    let waitMs: number;
    let bucketLabel = `${cliId} 5h 限额`;
    let remainingPct: number | undefined;
    if (this.quotaManager) {
      const est = await this.quotaManager.getRecoveryEstimate(cliId, member.model, fallbackRetryAfterMs);
      resetAt = est.resetAt;
      waitMs = est.waitMs;
      bucketLabel = est.bucketLabel;
      remainingPct = est.remainingPct;
      this.quotaManager.markRuntimeExhausted(cliId, reason, waitMs);
    } else {
      waitMs = Math.max(60_000, fallbackRetryAfterMs || 30 * 60_000);
      resetAt = new Date(Date.now() + waitMs).toISOString();
    }

    const clock = formatResumeClockZh(resetAt);
    const countdown = formatCountdownZh(waitMs);
    const nowIso = new Date().toISOString();
    const partialOut = (task?.output || '').trim().slice(-1500) || undefined;

    // 3. Persist auto-resume schedule so even across app restarts Muse remembers to resume!
    const record: OrgPendingQuotaResume = {
      id: `qres-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
      groupId: group.id,
      groupName: group.name,
      memberId: member.id,
      memberName: memberDisp,
      cliId,
      model: member.model || undefined,
      upstreamMemberId: upstream.id,
      originalPrompt: link.originalPrompt,
      partialOutput: partialOut,
      sharedFileIds: link.sharedFileIds,
      roundId: link.roundId,
      cascadeBatchId: link.cascadeBatchId,
      reason,
      bucketLabel,
      remainingPct,
      resumeAt: resetAt,
      createdAt: nowIso,
      status: 'waiting',
      retryCount: 0
    };

    this.store.update((s) => {
      const list = (s.orgPendingQuotaResumes || []).filter(
        (r) => !(r.status === 'waiting' && r.groupId === group.id && r.memberId === member.id && r.originalPrompt === link.originalPrompt)
      );
      s.orgPendingQuotaResumes = [record, ...list].slice(0, 60);
    });

    // Update member subtitle to clearly show scheduled resume time while freeing busy red dot
    this.setMemberStatus(member.id, 'idle', `⏳ 等额度恢复 · ${clock.short} 自动续跑`);

    // 4. Muse总管 replies in group tagging @member with exact recovery time & auto-resume promise!
    if (muse) {
      const remPart = remainingPct !== undefined ? `（当前剩余 ${remainingPct}%）` : '';
      this.appendMessage({
        groupId: group.id,
        sender: muse,
        kind: 'chat',
        content: `@${memberDisp} 收到！我已实时读取官方限额【${bucketLabel}】${remPart}，预计将于 **${clock.full}**（约 ${countdown} 后）恢复。\n\n我已记入自动续跑日程，到点后会自动核验额度余量并再次 @你 接续完成剩余任务，无需人工值守（也可在输入框上方点击「立即续跑」或「取消」）。`,
        mentions: [{ memberId: member.id, displayName: memberDisp }]
      });
    }

    // 5. Notify cloud Muse secretary when autonomous thinking is enabled
    if (this.onWakeMuse && this.store.getState().workflow.autonomousThinkingEnabled !== false) {
      void this.onWakeMuse(
        `【群聊限额自动续跑已排程】项目群「${group.name}」成员 ${memberDisp} 因「${reason}」额度耗尽并已向你报备。系统已实时读取【${bucketLabel}】将于 ${clock.full}（约 ${countdown} 后）恢复，并已自动排程到点核验并续跑（scheduleId=${record.id}）。`
      );
    }
  }

  /**
   * Lists scheduled / historical group quota-resume records.
   */
  listPendingQuotaResumes(groupId?: string): OrgPendingQuotaResume[] {
    const all = this.store.getState().orgPendingQuotaResumes || [];
    return groupId ? all.filter((r) => r.groupId === groupId) : all;
  }

  /**
   * Automatically (on timer) or manually (user clicks "立即续跑") verifies quota recovery & resumes the interrupted group task!
   */
  async executePendingQuotaResume(
    resumeId: string,
    forceNow = false
  ): Promise<{ ok: boolean; message: string; record?: OrgPendingQuotaResume }> {
    if (this.resumingIds.has(resumeId)) {
      return { ok: false, message: '该续跑任务正在执行中' };
    }
    const rec = (this.store.getState().orgPendingQuotaResumes || []).find((r) => r.id === resumeId);
    if (!rec || rec.status !== 'waiting') {
      return { ok: false, message: '未找到待续跑日程' };
    }

    const group = this.getGroup(rec.groupId);
    const member = this.getMember(rec.memberId);
    const muse = this.getMember(ORG_MUSE_ID);
    if (!group || !member) {
      this.store.update((s) => {
        const hit = (s.orgPendingQuotaResumes || []).find((r) => r.id === resumeId);
        if (hit) hit.status = 'cancelled';
      });
      this.onStateChanged();
      return { ok: false, message: '关联群聊或成员已不存在，已取消日程' };
    }

    this.resumingIds.add(resumeId);
    try {
      const memberDisp = formatOrgMemberName(member);

      // Verify live official quota when triggered by scheduled timer (skip when user forces "立即续跑")
      if (!forceNow && this.quotaManager) {
        this.quotaManager.clearRuntimeExhausted(rec.cliId);
        const est = await this.quotaManager.getRecoveryEstimate(rec.cliId, member.model);
        const snap = est.snapshot;
        const stillZero =
          (est.remainingPct !== undefined && est.remainingPct <= 0) ||
          snap.health === 'exhausted';
        if (stillZero && (rec.retryCount || 0) < 3) {
          const nextResumeMs = Math.max(Date.now() + 2 * 60_000, new Date(est.resetAt).getTime());
          const nextResumeIso = new Date(nextResumeMs).toISOString();
          const nextClock = formatResumeClockZh(nextResumeIso);
          this.store.update((s) => {
            const hit = (s.orgPendingQuotaResumes || []).find((r) => r.id === resumeId);
            if (hit) {
              hit.resumeAt = nextResumeIso;
              hit.remainingPct = est.remainingPct;
              hit.retryCount = (hit.retryCount || 0) + 1;
            }
          });
          this.setMemberStatus(member.id, 'idle', `⏳ 额度未刷新 · ${nextClock.short} 重试`);
          if (muse) {
            this.appendMessage({
              groupId: group.id,
              sender: muse,
              kind: 'chat',
              content: `@${memberDisp} 刚到点核验官方限额【${est.bucketLabel}】暂未完全刷新，已顺延至 **${nextClock.full}** 再次自动核验续跑。`,
              mentions: [{ memberId: member.id, displayName: memberDisp }]
            });
          }
          return { ok: false, message: `官方额度尚未刷新，已顺延至 ${nextClock.full}` };
        }
      }

      // Quota recovered (or forced immediately)! Mark resumed & re-dispatch cleanly!
      const nowIso = new Date().toISOString();
      this.quotaManager?.clearRuntimeExhausted(rec.cliId);
      let updatedRec: OrgPendingQuotaResume | undefined;
      this.store.update((s) => {
        const hit = (s.orgPendingQuotaResumes || []).find((r) => r.id === resumeId);
        if (hit) {
          hit.status = 'resumed';
          hit.resumedAt = nowIso;
          updatedRec = { ...hit };
        }
      });
      this.onStateChanged();

      if (muse) {
        this.appendMessage({
          groupId: group.id,
          sender: muse,
          kind: 'dispatch',
          content: `@${memberDisp} ${forceNow ? '老板已触发提前续跑' : `官方限额【${rec.bucketLabel || rec.cliId}】已恢复`}！请立即接续此前暂停的任务并交付完整结果：\n\n${rec.originalPrompt}`,
          mentions: [{ memberId: member.id, displayName: memberDisp }],
          sharedFileIds: rec.sharedFileIds
        });
      }

      const continuationPrompt = [
        `[Muse总管 · 额度恢复自动续跑通知]`,
        `此前该任务因「${rec.reason}」被迫暂停，现额度已恢复，请直接在当前工作区检查已有进度并继续完成全部要求（不要重复已完成部分）：`,
        rec.partialOutput ? `\n【上次中断前末尾输出片段】\n${rec.partialOutput.slice(-1000)}\n` : '',
        `【原始任务要求】\n${rec.originalPrompt}`
      ]
        .filter(Boolean)
        .join('\n');

      await this.dispatchToMember({
        groupId: group.id,
        memberId: member.id,
        upstreamMemberId: rec.upstreamMemberId || ORG_MUSE_ID,
        prompt: continuationPrompt,
        sharedFileIds: rec.sharedFileIds,
        skipDispatchBubble: true,
        skipQuotaPrecheck: true,
        roundId: rec.roundId,
        cascadeBatchId: rec.cascadeBatchId
      });

      return { ok: true, message: `已通知 ${memberDisp} 继续执行任务`, record: updatedRec };
    } finally {
      this.resumingIds.delete(resumeId);
    }
  }

  /**
   * Cancels a scheduled group quota-resume record.
   */
  cancelQuotaResume(resumeId: string): { ok: boolean; message: string } {
    const rec = (this.store.getState().orgPendingQuotaResumes || []).find((r) => r.id === resumeId);
    if (!rec || rec.status !== 'waiting') {
      return { ok: false, message: '未找到待取消的续跑日程' };
    }
    this.store.update((s) => {
      const hit = (s.orgPendingQuotaResumes || []).find((r) => r.id === resumeId);
      if (hit) hit.status = 'cancelled';
    });
    const stillWaitingForMember = (this.store.getState().orgPendingQuotaResumes || []).some(
      (r) => r.status === 'waiting' && r.memberId === rec.memberId
    );
    if (!stillWaitingForMember) {
      this.setMemberStatus(rec.memberId, 'idle', '');
    }
    const boss = this.getMember(ORG_USER_ID);
    if (boss && this.getGroup(rec.groupId)) {
      this.appendMessage({
        groupId: rec.groupId,
        sender: boss,
        kind: 'system',
        content: `已取消 ${rec.memberName} 的限额自动续跑日程`
      });
    } else {
      this.onStateChanged();
    }
    return { ok: true, message: '已取消自动续跑日程' };
  }

  private async finalizeDepartmentBatch(batch: DepartmentCascadeBatch): Promise<void> {
    const dept = (this.store.getState().orgDepartments || []).find((d) => d.id === batch.departmentId);
    const lead = this.getMember(batch.leadMemberId);
    const upstream = this.getMember(batch.upstreamMemberId) || this.getMember(ORG_MUSE_ID)!;
    if (!dept || !lead) return;

    const upstreamDisp = formatOrgMemberName(upstream);
    const digest = batch.completedReports
      .map((r) => `### ${r.memberName} (${r.status})\n${r.output}`)
      .join('\n\n');

    this.setMemberStatus(lead.id, 'idle');
    this.appendMessage({
      groupId: batch.projectGroupId,
      sender: !lead.isTeamLead && dept.leadMode === 'muse_direct' ? this.getMember(ORG_MUSE_ID)! : lead,
      kind: 'report',
      content: `@${upstreamDisp} 「${dept.name}」共 ${batch.completedReports.length} 名成员已协同完成，全部文件已同步至本项目群共享文件：\n\n${digest.slice(0, 3200)}`,
      mentions: [{ memberId: upstream.id, displayName: upstreamDisp }]
    });
  }

  // ---- Department & Member & Shared File CRUD ----
  createDepartment(input: {
    name: string;
    description: string;
    leadMode: OrgDepartmentLeadMode;
    leadCliId?: string;
    leadModel?: string;
    leadNickname?: string;
    employees: Array<{
      nickname: string;
      cliId: string;
      model: string;
      persona: string;
      reasoningEffort?: ReasoningEffort;
    }>;
  }): { department: OrgDepartment; group: OrgChatGroup } {
    const now = new Date().toISOString();
    const deptId = `odept-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const groupId = `ogrp-dept-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const createdMembers: OrgMember[] = [];
    let leadMemberId: string | undefined;

    if (input.leadMode === 'cli_lead') {
      const cliId = input.leadCliId || 'codex';
      const def = CLI_REGISTRY.find((c) => c.id === cliId);
      const lead: OrgMember = {
        id: `omem-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
        kind: 'cli',
        nickname: (input.leadNickname || `${input.name}主管`).trim(),
        cliId,
        model: input.leadModel || this.store.getState().cliConfigs[cliId]?.defaultModel || def?.models[0] || '',
        reasoningEffort: 'high',
        persona: `「${input.name}」部门主管，负责在部门群拆解任务给下属员工并行执行并汇总汇报。`,
        avatarColor: MEMBER_COLORS[0],
        departmentId: deptId,
        isDepartmentLead: true,
        status: 'idle',
        createdAt: now,
        updatedAt: now
      };
      createdMembers.push(lead);
      leadMemberId = lead.id;
    }

    input.employees.forEach((emp, i) => {
      const def = CLI_REGISTRY.find((c) => c.id === emp.cliId);
      createdMembers.push({
        id: `omem-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
        kind: 'cli',
        nickname: emp.nickname.trim(),
        cliId: emp.cliId,
        model: emp.model || this.store.getState().cliConfigs[emp.cliId]?.defaultModel || def?.models[0] || '',
        reasoningEffort: emp.reasoningEffort || 'default',
        persona: emp.persona || `「${input.name}」成员`,
        avatarColor: MEMBER_COLORS[(i + 1) % MEMBER_COLORS.length],
        departmentId: deptId,
        isDepartmentLead: false,
        status: 'idle',
        createdAt: now,
        updatedAt: now
      });
    });

    const group: OrgChatGroup = {
      id: groupId,
      kind: 'department',
      name: `${input.name.trim()}（部门群）`,
      description: input.description || `${input.name}内部协同群`,
      repoPath: this.store.getState().projects[0]?.repoPath || process.cwd(),
      departmentId: deptId,
      memberIds: [ORG_USER_ID, ORG_MUSE_ID, ...createdMembers.map((m) => m.id)],
      status: 'idle',
      lastMessagePreview:
        input.leadMode === 'cli_lead'
          ? `部门群已建立（CLI 主管并行带队 · ${createdMembers.length} 人）`
          : `部门群已建立（Muse 直接代管 · ${createdMembers.length} 人）`,
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now
    };

    const department: OrgDepartment = {
      id: deptId,
      name: input.name.trim(),
      description: input.description || '',
      leadMode: input.leadMode,
      leadMemberId,
      groupId,
      memberIds: createdMembers.map((m) => m.id),
      createdAt: now,
      updatedAt: now
    };

    this.store.update((s) => {
      s.orgMembers = [...(s.orgMembers || []), ...createdMembers];
      s.orgGroups = [group, ...(s.orgGroups || [])];
      s.orgDepartments = [...(s.orgDepartments || []), department];
    });
    this.onStateChanged();
    return { department, group };
  }

  archiveEmployee(id: string, restore=false): void {
    const state=this.store.getState();
    const m=(restore?state.archivedEmployees:state.orgMembers)?.find(x=>x.id===id);
    if(!m || m.kind!=='cli' || id.startsWith('omem-cli-')) throw new Error('默认员工请在 CLI 管理中停用');
    if(m.status==='busy' || state.orgPendingQuotaResumes?.some(r=>r.memberId===id && r.status==='waiting'))
      throw new Error('请先完成或取消该岗位的任务');
    if(restore && state.orgMembers?.some(x=>x.nickname===m.nickname)) throw new Error('已有同名员工，请先重命名');
    this.store.update(s=>{
      if(restore){
        s.archivedEmployees=s.archivedEmployees?.filter(x=>x.id!==id);
        s.orgMembers=[...(s.orgMembers||[]),m];
      } else {
        for(const d of s.orgDepartments||[]){
          d.memberIds=d.memberIds.filter(mid=>mid!==id);
          if(d.leadMemberId===id){d.leadMemberId=undefined;d.leadMode='muse_direct'}
        }
        for(const g of s.orgGroups||[]) if(g.kind!=='member_dm') g.memberIds=g.memberIds.filter(mid=>mid!==id);
        s.orgMembers=s.orgMembers?.filter(x=>x.id!==id);
        s.archivedEmployees=[...(s.archivedEmployees||[]),{...m,departmentId:undefined,isDepartmentLead:false,teamName:undefined,isTeamLead:false}];
      }
    });
    this.onStateChanged();
  }

  deleteDepartment(deptId: string): void {
    this.store.update((s) => {
      const dept = (s.orgDepartments || []).find((d) => d.id === deptId);
      if (dept) {
        for (const m of s.orgMembers || []) if(m.departmentId===dept.id) {
          m.departmentId=undefined;m.teamName=undefined;m.isTeamLead=false;m.isDepartmentLead=false;
        }
        s.orgGroups = (s.orgGroups || []).filter((g) => g.id !== dept.groupId);
      }
      s.orgDepartments = (s.orgDepartments || []).filter((d) => d.id !== deptId);
    });
    this.onStateChanged();
  }

  createProjectGroup(input: { name: string; description?: string; repoPath?: string; memberIds?: string[] }): OrgChatGroup {
    const now = new Date().toISOString();
    const proj = this.store.addProject({
      name: input.name.trim(),
      description: input.description || '',
      repoPath: input.repoPath || this.store.getState().projects[0]?.repoPath || process.cwd(),
      createdBy: 'user'
    });
    const group: OrgChatGroup = {
      id: `ogrp-${proj.id}`,
      kind: 'project',
      name: proj.name,
      description: proj.description,
      projectId: proj.id,
      repoPath: proj.repoPath,
      memberIds: Array.from(new Set([ORG_USER_ID, ORG_MUSE_ID, ...(input.memberIds || [])])),
      status: 'idle',
      lastMessagePreview: '项目群已创建，可 @Muse总管 或直接 @成员 下达任务',
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now
    };
    this.store.update((s) => {
      s.orgGroups = [group, ...(s.orgGroups || []).filter((g) => g.id !== group.id)];
    });
    this.onStateChanged();
    return group;
  }

  updateGroup(
    groupId: string,
    patch: { name?: string; description?: string; repoPath?: string }
  ): OrgChatGroup | null {
    const existing = this.getGroup(groupId);
    if (!existing) return null;
    const now = new Date().toISOString();
    let updated: OrgChatGroup | null = null;
    this.store.update((s) => {
      const g = (s.orgGroups || []).find((x) => x.id === groupId);
      if (!g) return;
      if (patch.name !== undefined && g.projectId !== 'proj-default' && g.kind !== 'member_dm') {
        const cleanName = patch.name.trim();
        if (cleanName) g.name = cleanName;
      }
      if (patch.description !== undefined) {
        g.description = patch.description.trim();
      }
      if (patch.repoPath !== undefined) {
        g.repoPath = patch.repoPath.trim();
      }
      g.updatedAt = now;
      if (g.projectId) {
        const p = (s.projects || []).find((x) => x.id === g.projectId);
        if (p) {
          if (patch.name !== undefined && g.projectId !== 'proj-default' && patch.name.trim()) {
            p.name = patch.name.trim();
          }
          if (patch.description !== undefined) p.description = patch.description.trim();
          if (patch.repoPath !== undefined && patch.repoPath.trim()) p.repoPath = patch.repoPath.trim();
          p.updatedAt = now;
        }
      }
      if (g.departmentId) {
        const d = (s.orgDepartments || []).find((x) => x.id === g.departmentId);
        if (d) {
          if (patch.name !== undefined && patch.name.trim()) d.name = patch.name.trim().replace(/群$/, '');
          if (patch.description !== undefined) d.description = patch.description.trim();
          d.updatedAt = now;
        }
      }
      updated = { ...g };
    });
    if (updated) this.onStateChanged();
    return updated;
  }

  deleteGroup(groupId: string): void {
    if (groupId === 'ogrp-proj-default') return;
    const target = this.getGroup(groupId);
    if (target?.kind === 'project' && target.projectId && target.projectId !== 'proj-default') {
      this.store.deleteProject(target.projectId);
    }
    this.store.update((s) => {
      s.orgGroups = (s.orgGroups || []).filter((g) => g.id !== groupId);
      s.orgMessages = (s.orgMessages || []).filter((m) => m.groupId !== groupId);
      s.orgSharedFiles = (s.orgSharedFiles || []).filter((f) => f.groupId !== groupId);
    });
    this.onStateChanged();
  }

  /**
   * Invites an existing employee/department lead OR instantiates a new CLI employee into a Project or Department group.
   */
  addMemberToGroup(
    groupId: string,
    params: {
      memberId?: string;
      cliId?: string;
      nickname?: string;
      model?: string;
      reasoningEffort?: ReasoningEffort;
      persona?: string;
      makeDepartmentLead?: boolean;
    }
  ): { group: OrgChatGroup; member: OrgMember } {
    const group = this.getGroup(groupId);
    if (!group || group.kind === 'member_dm') {
      throw new Error('仅支持在项目群或部门群中邀请成员');
    }

    const existingMember = params.memberId && this.getMember(params.memberId);
    if (group.kind === 'department' && existingMember && existingMember.departmentId && existingMember.departmentId!==group.departmentId)
      throw new Error('请在通讯录调整员工归属');
    if(params.memberId && !existingMember) throw new Error('员工已移除，请刷新后重试');
    const now = new Date().toISOString();
    let targetMember: OrgMember | undefined;

    this.store.update((s) => {
      const g = (s.orgGroups || []).find((x) => x.id === groupId);
      if (!g) return;

      if (params.memberId) {
        targetMember = (s.orgMembers || []).find((m) => m.id === params.memberId);
      }
      if (!targetMember) {
        const cliId = params.cliId || 'codex';
        const def = CLI_REGISTRY.find((c) => c.id === cliId);
        const cfg = s.cliConfigs?.[cliId];
        const rolePreset = DEFAULT_CLI_ROLE[cliId];
        const created: OrgMember = {
          id: `omem-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
          kind: 'cli',
          nickname: (params.nickname || rolePreset?.nickname || `${def?.name || cliId} 专员`).trim(),
          cliId,
          model: (params.model || cfg?.defaultModel || def?.models[0] || '').trim(),
          reasoningEffort: params.reasoningEffort || cfg?.reasoningEffort || 'default',
          persona: (params.persona || rolePreset?.persona || `${def?.name || cliId} 协同成员`).trim(),
          avatarColor: MEMBER_COLORS[(s.orgMembers || []).length % MEMBER_COLORS.length],
          departmentId: g.kind === 'department' ? g.departmentId : undefined,
          isDepartmentLead: Boolean(params.makeDepartmentLead && g.kind === 'department'),
          status: 'idle',
          createdAt: now,
          updatedAt: now
        };
        s.orgMembers = [...(s.orgMembers || []), created];
        targetMember = created;
      }

      if (!g.memberIds.includes(targetMember.id)) {
        g.memberIds.push(targetMember.id);
      }
      if (Array.isArray(g.excludedMemberIds)) {
        g.excludedMemberIds = g.excludedMemberIds.filter((id) => id !== targetMember!.id);
      }
      g.updatedAt = now;

      // Sync department membership if inviting into a department group
      if (g.kind === 'department' && g.departmentId) {
        const dept = (s.orgDepartments || []).find((d) => d.id === g.departmentId);
        if (dept) {
          if (!dept.memberIds.includes(targetMember.id)) {
            dept.memberIds.push(targetMember.id);
          }
          if (!targetMember.departmentId) {
            targetMember.departmentId = dept.id;
          }
          if (params.makeDepartmentLead) {
            for(const peer of s.orgMembers || []) if(peer.departmentId===dept.id) peer.isDepartmentLead=false;
            targetMember.isDepartmentLead = true;
            dept.leadMemberId = targetMember.id;
            dept.leadMode = 'cli_lead';
          }
          dept.updatedAt = now;
        }
      }
    });

    if (!targetMember) throw new Error('未能找到或创建目标成员');

    const boss = this.getMember(ORG_USER_ID)!;
    this.appendMessage({
      groupId,
      sender: boss,
      kind: 'system',
      content: `已邀请 ${formatOrgMemberName(targetMember)} 加入「${group.name}」`
    });

    return { group: this.getGroup(groupId)!, member: targetMember };
  }

  /**
   * Removes a CLI employee from a Project or Department group (cannot remove Boss or Muse).
   */
  removeMemberFromGroup(groupId: string, memberId: string): OrgChatGroup {
    if (memberId === ORG_USER_ID || memberId === ORG_MUSE_ID) {
      throw new Error('不能移出老板或 Muse总管');
    }
    const group = this.getGroup(groupId);
    const member = this.getMember(memberId);
    if (!group || !member) throw new Error('群聊或成员不存在');

    const now = new Date().toISOString();
    this.store.update((s) => {
      const g = (s.orgGroups || []).find((x) => x.id === groupId);
      if (!g) return;
      g.memberIds = g.memberIds.filter((id) => id !== memberId);
      g.excludedMemberIds = Array.from(new Set([...(g.excludedMemberIds || []), memberId]));
      g.updatedAt = now;

      if (g.kind === 'department' && g.departmentId) {
        const dept = (s.orgDepartments || []).find((d) => d.id === g.departmentId);
        if (dept) {
          dept.memberIds = dept.memberIds.filter((id) => id !== memberId);
          if (dept.leadMemberId === memberId) dept.leadMemberId = undefined;
          dept.updatedAt = now;
        }
        const m = (s.orgMembers || []).find((x) => x.id === memberId);
        if (m && m.departmentId === g.departmentId) {
          m.departmentId = undefined;
          m.teamName=undefined;m.isTeamLead=false;
          m.isDepartmentLead = false;
          m.updatedAt = now;
        }
      }
    });

    const boss = this.getMember(ORG_USER_ID)!;
    this.appendMessage({
      groupId,
      sender: boss,
      kind: 'system',
      content: `已将 ${formatOrgMemberName(member)} 移出本群`
    });
    return this.getGroup(groupId)!;
  }

  /**
   * Called ONLY when the user actively sends a message inside a member's standalone Process Window.
   * Dispatches to the member's CLI under the project's conversation stream AND promotes/mirrors
   * the exchange into that member's DM (`member_dm`) so it now appears under left「私聊」!
   */
  async sendMemberProcessMessage(params: {
    memberId: string;
    projectId?: string;
    groupId?: string;
    sessionId?: string;
    content: string;
    useWorktree?: boolean;
  }): Promise<{ task: RunningTaskInfo; dmGroup: OrgChatGroup }> {
    const member = this.getMember(params.memberId);
    if (!member || member.kind !== 'cli') {
      throw new Error('仅支持向 CLI 成员发送指令');
    }
    const text = (params.content || '').trim();
    if (!text) throw new Error('消息内容不能为空');

    const state = this.store.getState();
    const sourceGroup = params.groupId ? this.getGroup(params.groupId) : undefined;
    if (params.groupId && (!sourceGroup || sourceGroup.kind !== 'member_dm' || !sourceGroup.memberIds.includes(member.id))) {
      throw new Error('请在项目群 @ 员工，或从通讯录单独发起私聊');
    }
    const projectId = params.projectId || sourceGroup?.projectId || 'proj-default';
    const project = state.projects.find((p) => p.id === projectId) || state.projects[0];
    const cwd = project?.repoPath || sourceGroup?.repoPath || process.cwd();

    // 1. Promote to DM (`member_dm`) and append user message so this member now appears in left「私聊」
    const dmGroup = this.openMemberDm(member.id);
    const boss = this.getMember(ORG_USER_ID)!;
    const dmBody =
      project && project.id !== 'proj-default' ? `[${project.name}]\n${text}` : text;
    this.appendMessage({
      groupId: dmGroup.id,
      sender: boss,
      kind: 'chat',
      content: dmBody
    });

    // 2. Flip status dot RED (busy) and run directly on the project's CLI stream
    this.setMemberStatus(member.id, 'busy', text.replace(/\s+/g, ' ').slice(0, 60));

    const taskInfo = await this.runner.dispatch({
      projectId: project?.id || 'proj-default',
      orgMemberId: member.id, orgGroupId: dmGroup.id,
      agentId: member.cliId || 'codex',
      prompt: text,
      source: 'user',
      model: member.model || undefined,
      reasoningEffort: member.reasoningEffort,
      repoPath: cwd,
      useWorktree: params.useWorktree
    });

    // 3. Link completion -> flips dot green & mirrors result back to member_dm
    this.taskLinks.set(taskInfo.taskId, {
      taskId: taskInfo.taskId,
      groupId: dmGroup.id,
      memberId: member.id,
      upstreamMemberId: ORG_USER_ID,
      originalPrompt: text,
      silentDmMirror: true
    });
    if (taskInfo.status !== 'running') this.handleTaskFinished(taskInfo);

    this.syncProjectsAndMembers();
    return { task: taskInfo, dmGroup: this.getGroup(dmGroup.id)! };
  }

  updateMember(
    memberId: string,
    patch: Partial<Pick<OrgMember, 'nickname' | 'cliId' | 'model' | 'reasoningEffort' | 'persona' | 'departmentId' | 'isDepartmentLead' | 'teamName' | 'isTeamLead'>>
  ): OrgMember | null {
    let updated: OrgMember | null = null;
    this.store.update((s) => {
      const m = (s.orgMembers || []).find((x) => x.id === memberId);
      if (!m) return;
      if (patch.nickname !== undefined) m.nickname = patch.nickname.trim() || m.nickname;
      if (patch.cliId !== undefined) m.cliId = patch.cliId;
      if (patch.model !== undefined) m.model = patch.model;
      if (patch.reasoningEffort !== undefined) m.reasoningEffort = patch.reasoningEffort;
      if (patch.persona !== undefined) m.persona = patch.persona;
      if (patch.departmentId !== undefined && (patch.departmentId || undefined) !== m.departmentId) {
        for (const d of s.orgDepartments || []) {
          d.memberIds = d.memberIds.filter(id=>id!==m.id);
          if (d.leadMemberId === m.id) {d.leadMemberId=undefined;d.leadMode='muse_direct';}
          const chat = s.orgGroups?.find(g=>g.id===d.groupId);
          if (chat) chat.memberIds = chat.memberIds.filter(id=>id!==m.id);
          if (d.id === patch.departmentId) { d.memberIds.push(m.id); chat?.memberIds.push(m.id); }
        }
        m.departmentId = patch.departmentId || undefined;
        m.teamName = undefined; m.isTeamLead = false; m.isDepartmentLead = false;
      }
      if (patch.teamName !== undefined) m.teamName = patch.teamName.trim() || undefined;
      if (patch.isTeamLead !== undefined) m.isTeamLead = Boolean(m.teamName && patch.isTeamLead);
      if (!m.teamName) m.isTeamLead = false;
      if (patch.isDepartmentLead !== undefined) m.isDepartmentLead = !!m.departmentId && patch.isDepartmentLead;
      const department = s.orgDepartments?.find(d=>d.id===m.departmentId);
      if (department) {
        if (m.isDepartmentLead) {
          department.leadMemberId=m.id; department.leadMode='cli_lead';
          m.teamName=undefined; m.isTeamLead=false;
        } else if (department.leadMemberId===m.id) {department.leadMemberId=undefined; department.leadMode='muse_direct';}
        for (const peer of s.orgMembers || []) {
          if (peer.id===m.id || peer.departmentId!==department.id) continue;
          if (m.isTeamLead && peer.teamName===m.teamName) peer.isTeamLead=false;
          if (m.isDepartmentLead) peer.isDepartmentLead=false;
        }
      }
      m.updatedAt = new Date().toISOString();
      updated = { ...m };
    });
    if (updated) this.onStateChanged();
    return updated;
  }

  openMemberDm(memberId: string): OrgChatGroup {
    const member = this.getMember(memberId);
    if (!member) throw new Error('Member not found');
    const dmId = `ogrp-dm-${member.id}`;
    const existing = this.getGroup(dmId);
    if (existing) return existing;
    const now = new Date().toISOString();
    const dm: OrgChatGroup = {
      id: dmId,
      kind: 'member_dm',
      name: formatOrgMemberName(member),
      description: `老板与「${member.nickname}」单独沟通窗口（Muse 秘书监督知晓）`,
      repoPath: this.store.getState().projects[0]?.repoPath || process.cwd(),
      memberIds: [ORG_USER_ID, member.id],
      status: 'idle',
      lastMessagePreview: `已开启与 ${member.nickname} 的私聊`,
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now
    };
    this.store.update((s) => {
      s.orgGroups = [dm, ...(s.orgGroups || [])];
    });
    this.onStateChanged();
    return dm;
  }

  setDecisionMode(mode: OrgDecisionMode): void {
    this.store.update((s) => {
      s.orgDecisionMode = mode;
    });
    this.onStateChanged();
  }

  shareFileToGroup(params: {
    groupId: string;
    kind: OrgSharedFile['kind'];
    title: string;
    filePath: string;
    summary?: string;
    spaceId?: string;
    docId?: string;
  }): OrgSharedFile {
    const sizeBytes = fs.existsSync(params.filePath) ? fs.statSync(params.filePath).size : 0;
    const boss = this.getMember(ORG_USER_ID)!;
    const f: OrgSharedFile = {
      id: `ofile-${crypto.randomBytes(4).toString('hex')}`,
      groupId: params.groupId,
      kind: params.kind,
      title: params.title,
      summary: params.summary,
      filePath: params.filePath,
      spaceId: params.spaceId,
      docId: params.docId,
      sizeBytes,
      sourceMemberId: boss.id,
      sourceMemberName: boss.nickname,
      createdAt: new Date().toISOString()
    };
    this.store.update((s) => {
      s.orgSharedFiles = [f, ...(s.orgSharedFiles || [])].slice(0, 400);
    });
    this.onStateChanged();
    return f;
  }

  readSharedFile(fileId: string): { ok: boolean; content?: string; file?: OrgSharedFile } {
    const f = (this.store.getState().orgSharedFiles || []).find((x) => x.id === fileId);
    if (!f || !fs.existsSync(f.filePath)) return { ok: false };
    return { ok: true, file: f, content: fs.readFileSync(f.filePath, 'utf-8').slice(0, 120000) };
  }

  getMemberTasks(memberId: string): RunningTaskInfo[] {
    const msgs = (this.store.getState().orgMessages || []).filter(
      (m) => m.senderId === memberId && Boolean(m.taskId)
    );
    const taskIds = new Set(msgs.map((m) => m.taskId!));
    const allTasks = this.runner.listTasks();
    return allTasks.filter(t => taskIds.has(t.taskId) || this.taskLinks.get(t.taskId)?.memberId === memberId);
  }

  /**
   * One-click Enterprise Onboarding for any existing local CLI/GUI project:
   * - Creates/attaches Project + Project Group
   * - Initializes complete 9-document Project Brain + multi-session bindings + governance rules
   * - Redacts sensitive tokens, shares Onboarding Brief into Group Shared Files (AppData, never pollutes repo)
   * - Assigns original CLI as Project Lead + adds requested collaborating members / departments
   * - Posts Muse onboarding briefing into the Project Group & optionally notifies Muse cloud
   */
  async onboardExternalProject(input: {
    projectName: string;
    repoPath: string;
    takeoverMode: ProjectTakeoverMode;
    redactSecrets?: boolean;
    notifyMuse?: boolean;
    extraMemberIds?: string[];
    departmentId?: string;
    sessions: Array<{
      cliId: string;
      externalSessionId: string;
      filePath: string;
      cwd: string;
      title: string;
      purpose?: string;
      isPrimary?: boolean;
    }>;
  }): Promise<{
    ok: boolean;
    projectId: string;
    groupId: string;
    importedSessions: number;
    importedMessages: number;
    redactedCount: number;
    onboardingBrief: string;
  }> {
    const cleanRepo = (input.repoPath || '').trim();
    const normRepo = normalizeFsPath(cleanRepo);
    const name = (input.projectName || '').trim() || (cleanRepo ? path.basename(cleanRepo) : '外部导入项目');

    // 1. Reuse existing project if repoPath matches, else create new Project
    let project = normRepo
      ? (this.store.getState().projects || []).find((p) => normalizeFsPath(p.repoPath) === normRepo)
      : undefined;
    if (!project) {
      project = this.store.addProject({
        name,
        description: `外部项目入驻（接管模式：${input.takeoverMode}）`,
        repoPath: cleanRepo,
        createdBy: 'user'
      });
    }

    this.syncProjectsAndMembers(true);
    let group = (this.store.getState().orgGroups || []).find(
      (g) => g.kind === 'project' && g.projectId === project!.id
    );
    if (!group) {
      group = this.createProjectGroup({
        name: project.name,
        description: project.description,
        repoPath: project.repoPath
      });
    }

    // 2. Resolve OrgMembers for each imported provider & add collaborators / department lead
    const stateNow = this.store.getState();
    const memberByCli = new Map<string, OrgMember>();
    for (const m of stateNow.orgMembers || []) {
      if (m.kind === 'cli' && m.cliId && !memberByCli.has(m.cliId)) {
        memberByCli.set(m.cliId, m);
      }
    }

    let leadMemberId: string | undefined;
    const groupMemberAdditions = new Set<string>(input.extraMemberIds || []);
    const enrichedSessions = (input.sessions || []).map((s) => {
      const matched = stateNow.orgMembers?.find(m=>m.cliId===s.cliId && groupMemberAdditions.has(m.id)) || memberByCli.get(s.cliId);
      if (matched) {
        groupMemberAdditions.add(matched.id);
        if (!leadMemberId) leadMemberId = matched.id;
      }
      return { ...s, memberId: matched?.id };
    });

    if (input.departmentId) {
      const dept = (stateNow.orgDepartments || []).find((d) => d.id === input.departmentId);
      if (dept) {
        if (dept.leadMemberId) groupMemberAdditions.add(dept.leadMemberId);
        for (const mid of dept.memberIds || []) groupMemberAdditions.add(mid);
      }
    }

    if (groupMemberAdditions.size > 0) {
      this.store.update((s) => {
        const g = (s.orgGroups || []).find((x) => x.id === group!.id);
        if (!g) return;
        for (const mid of groupMemberAdditions) {
          if (!g.memberIds.includes(mid)) g.memberIds.push(mid);
          if (g.excludedMemberIds) {
            g.excludedMemberIds = g.excludedMemberIds.filter((x) => x !== mid);
          }
        }
        g.updatedAt = new Date().toISOString();
      });
    }

    // 3. Build complete 9-doc Project Brain + multi-session bindings + governance
    const redactSecrets = input.redactSecrets !== false;
    let redactedCount = 0;
    let importedMessages = 0;
    let onboardingBrief = '';

    if (this.projectBrain) {
      const built = this.projectBrain.initializeFromOnboarding({
        projectId: project.id,
        projectName: project.name,
        repoPath: project.repoPath,
        takeoverMode: input.takeoverMode,
        redactSecrets,
        leadMemberId,
        leadDepartmentId: input.departmentId,
        sessions: enrichedSessions
      });
      redactedCount = built.redactedTotal;
      importedMessages = built.totalImportedMessages;
      onboardingBrief = built.onboardingBrief;
    }

    // 4. Register sessions into store.sessions (for MemberProcessWindow & legacy views) + redacted recent turns
    const now = new Date().toISOString();
    let importedSessions = 0;
    for (const s of enrichedSessions) {
      const parsed = readLocalCliSessionMessages(s.cliId, s.filePath, { redact: redactSecrets });
      if (!parsed.meta) continue;
      importedSessions += 1;
      const already = (this.store.getState().sessions || []).find(
        (x) => x.projectId === project!.id && x.cliId === s.cliId && x.externalSessionId === s.externalSessionId
      );
      if (already) continue;
      const sessId = `sess-${crypto.randomBytes(4).toString('hex')}`;
      this.store.update((st) => {
        if (!Array.isArray(st.sessions)) st.sessions = [];
        st.sessions.unshift({
          id: sessId,
          projectId: project!.id,
          cliId: s.cliId,
          title: s.title || parsed.meta!.title,
          externalSessionId: s.externalSessionId,
          source: 'imported',
          createdAt: parsed.messages[0]?.timestamp || now,
          updatedAt: parsed.meta!.updatedAt || now
        });
      });
      // Keep recent 40 turns in SQLite message feed while FULL early+late context lives in Project Brain!
      for (const msg of parsed.messages.slice(-40)) {
        this.store.addMessage({
          projectId: project.id,
          sessionId: sessId,
          source: msg.role === 'user' ? 'user' : 'cli',
          agentId: s.cliId,
          role: msg.role === 'user' ? 'directive' : 'output',
          title: msg.role === 'user' ? '外部历史提问（已入驻）' : `${s.cliId} 历史回复`,
          content: msg.content,
          status: 'done'
        });
      }
    }

    // 5. Save Onboarding Brief in MuseDeck AppData (NOT polluting user repo!) and share to Group Files
    const muse = this.getMember(ORG_MUSE_ID)!;
    if (onboardingBrief) {
      const mdSaved = this.mdDocManager.publishMarkdown({
        title: `《${project.name}》项目入驻接管简报`,
        content: onboardingBrief,
        projectId: project.id,
        source: 'import',
        pinnedToSidebar: false
      });
      this.store.update((st) => {
        const fid = `ofile-${crypto.randomBytes(4).toString('hex')}`;
        const sharedItem: OrgSharedFile = {
          id: fid,
          groupId: group!.id,
          kind: 'handoff',
          title: `《${project.name}》项目入驻接管简报.md`,
          summary: `已构建 9 份完整项目知识库文档 · 纳入 ${importedSessions} 条外部会话（${importedMessages} 条记录）`,
          filePath: mdSaved.mdPath,
          docId: mdSaved.id,
          sizeBytes: Buffer.byteLength(onboardingBrief, 'utf-8'),
          sourceMemberId: muse.id,
          sourceMemberName: muse.nickname,
          createdAt: now
        };
        st.orgSharedFiles = [sharedItem, ...(st.orgSharedFiles || [])].slice(0, 400);
      });
    }

    // 6. Post Muse 总管 structured onboarding announcement inside Project Group
    const modeLabelMap: Record<ProjectTakeoverMode, string> = {
      readonly: '只读入驻（仅整理档案与审阅，不改动代码）',
      original_resume: '原员工续写（优先沿用原 CLI 原生 resume）',
      multi_cli: '多员工协作（项目知识库 + 多 CLI 分工协同）',
      department_lead: '部门接管（由指定部门主管统筹推进）',
      full_managed: '全权托管（Muse 总管在授权范围内自动组织研发与汇报）'
    };
    const leadMember = leadMemberId ? this.getMember(leadMemberId) : undefined;
    const providerSummary = enrichedSessions.length
      ? enrichedSessions
          .map(
            (s) =>
              `- ${s.cliId} · ${s.title}（${s.cliId === 'codex' || s.cliId === 'claude' ? '🟢 原生续聊就绪' : '🟡 知识库交接就绪'}）`
          )
          .join('\n')
      : '- 纯代码库直接建档（已读取 Git 记录、技术栈与 README）';

    const welcomeMsg = [
      `🏢 **项目已正式入驻企业管理体系：《${project.name}》**`,
      `- **目录**：\`${project.repoPath || '未指定'}\``,
      `- **接管模式**：${modeLabelMap[input.takeoverMode]}`,
      leadMember ? `- **原项目负责人**：@${formatOrgMemberName(leadMember)}` : '',
      `- **项目知识库**：已自动生成 9 份核心档案（总览 / 原始需求 / 架构 / 规范 / 决策 / 已知问题 / 进度 / 待办 / 接口表），默认存放在 MuseDeck 独立档案库，不污染你的代码仓库。`,
      redactedCount > 0 ? `- **安全脱敏**：已自动遮蔽 ${redactedCount} 处疑似 Token/密钥。` : '',
      '',
      '**已纳管外部会话**：',
      providerSummary,
      '',
      '👉 老板可点击右上角 **「项目知识库」** 随时查阅/编辑 9 份档案，或直接在群里 `@任意成员` / `@Muse总管` 下达下一阶段任务！'
    ]
      .filter(Boolean)
      .join('\n');

    this.appendMessage({
      groupId: group.id,
      sender: muse,
      kind: 'chat',
      content: welcomeMsg
    });

    if (input.notifyMuse !== false && this.onWakeMuse) {
      void this.onWakeMuse(
        `【企业项目入驻建档通知】老板已将本地已有项目《${project.name}》（目录：${project.repoPath}）正式导入 MuseDeck（接管模式：${input.takeoverMode}），已构建完整 9 份项目知识库并纳入 ${importedSessions} 条外部会话（${importedMessages} 条历史记录）。请知悉建档，后续老板在本群下达指示时可结合知识库统筹分工，无需重复询问项目背景。`
      ).catch(() => {});
    }

    this.onStateChanged();
    return {
      ok: true,
      projectId: project.id,
      groupId: group.id,
      importedSessions,
      importedMessages,
      redactedCount,
      onboardingBrief
    };
  }

  /**
   * Enterprise Employee Transfer / Quota Offboarding Handoff:
   * Hands a member's responsibility & distilled context cleanly to a successor CLI.
   */
  async transferProjectResponsibility(input: {
    groupId: string;
    fromMemberId: string;
    toMemberId: string;
    reason: string;
    taskPrompt?: string;
    autoDispatch?: boolean;
  }): Promise<{ ok: boolean; message: string }> {
    const group = this.getGroup(input.groupId);
    const fromMember = this.getMember(input.fromMemberId);
    const toMember = this.getMember(input.toMemberId);
    const muse = this.getMember(ORG_MUSE_ID);
    if (!group || !fromMember || !toMember || !muse) {
      return { ok: false, message: '未找到目标群聊或交接成员' };
    }

    // Ensure successor is in the group
    if (!group.memberIds.includes(toMember.id)) {
      this.store.update((s) => {
        const g = (s.orgGroups || []).find((x) => x.id === group.id);
        if (g && !g.memberIds.includes(toMember.id)) {
          g.memberIds.push(toMember.id);
        }
      });
    }

    const fromName = formatOrgMemberName(fromMember);
    const toName = formatOrgMemberName(toMember);
    const projectId = group.projectId || 'proj-default';
    const proj = (this.store.getState().projects || []).find((p) => p.id === projectId) || {
      id: projectId,
      name: group.name,
      repoPath: group.repoPath
    };

    const brief = this.projectBrain?.buildBrainPromptContext(proj, 'dept_lead', 3200) || '';
    this.projectBrain?.recordHandoff(proj, {
      kind: 'quota_transfer',
      title: `员工交接：${fromName} → ${toName}`,
      fromActor: fromName,
      toActor: toName,
      summary: input.reason || '临时接管未完成任务',
      details: `${input.reason}\n\n${input.taskPrompt ? `待接力任务：${input.taskPrompt}` : ''}\n\n${brief.slice(0, 1500)}`
    });

    this.appendMessage({
      groupId: group.id,
      sender: muse,
      kind: 'dispatch',
      content: `🤝 【企业岗位临时交接】@${toName} ，由于「${fromName}」${input.reason || '当前暂不可用'}，现正式由你接管「${group.name}」的后续任务。\n已将完整项目知识库、前序决策与最新改动同步给你${input.taskPrompt ? `。\n\n**接力任务**：${input.taskPrompt}` : '，可随时开工！'}`,
      mentions: [
        { memberId: toMember.id, displayName: toName },
        { memberId: fromMember.id, displayName: fromName }
      ]
    });

    if (input.autoDispatch && input.taskPrompt?.trim()) {
      await this.dispatchToMember({
        groupId: group.id,
        memberId: toMember.id,
        upstreamMemberId: muse.id,
        prompt: `[岗位交接接力 · 原负责人：${fromName} · 原因：${input.reason}]\n\n${input.taskPrompt.trim()}`,
        skipDispatchBubble: true
      });
    }

    this.onStateChanged();
    return { ok: true, message: `已完成 ${fromName} → ${toName} 的项目交接` };
  }
}
