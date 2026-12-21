import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  CheckCircle2,
  FolderKanban,
  MessageSquare,
  Plus,
  Shield,
  Sparkles,
  Store,
  Users,
  Workflow,
  X
} from 'lucide-react';
import type { WorkflowDraft, WorkflowMarketItem } from '../../electron/workflowYaml';
import type { MuseLiveStateEvent, OrgChatGroup, OrgMember, PermissionLevel } from '../types';
import { SegmentedControl } from './ui/SegmentedControl';

interface NewSessionHomeViewProps {
  currentPermission: PermissionLevel;
  orgMembers: OrgMember[];
  projectGroups: OrgChatGroup[];
  museLive: MuseLiveStateEvent;
  museConnected?: boolean;
  initialMode?: 'chat' | 'workflow';
  selectedTemplate?: WorkflowMarketItem | null;
  resetSignal?: number;
  onClearSelectedTemplate?: () => void;
  onOpenMarket: (action?: 'new') => void;
  onStartChat: (params: {
    prompt: string;
    executor: 'muse' | string; // 'muse' or memberId
    projectGroupId?: string;
    permission: PermissionLevel;
  }) => Promise<{ ok: boolean; error?: string }>;
  onCreateWorkflowDraft: (params: {
    prompt: string;
    template: WorkflowMarketItem | null;
    projectGroupId?: string;
    permission: PermissionLevel;
  }) => Promise<{ ok: boolean; draft?: WorkflowDraft; error?: string }>;
}

const PERMISSION_OPTIONS: Array<{ value: PermissionLevel; label: string }> = [
  { value: 'ask_review', label: '只读询问' },
  { value: 'default', label: '允许改文件' },
  { value: 'auto', label: '自动执行' },
  { value: 'turbo', label: '全权放行' }
];

function getGreeting(): string {
  const h = new Date().getHours();
  if (h < 6) return '夜深了';
  if (h < 12) return '早上好';
  if (h < 14) return '中午好';
  if (h < 18) return '下午好';
  return '晚上好';
}

export const NewSessionHomeView: React.FC<NewSessionHomeViewProps> = ({
  currentPermission,
  orgMembers,
  projectGroups,
  museLive,
  museConnected = false,
  initialMode = 'chat',
  selectedTemplate,
  resetSignal = 0,
  onClearSelectedTemplate,
  onOpenMarket,
  onStartChat,
  onCreateWorkflowDraft
}) => {
  const [mode, setMode] = useState<'chat' | 'workflow'>(selectedTemplate ? 'workflow' : initialMode);
  const [prompt, setPrompt] = useState('');
  const [permission, setPermission] = useState<PermissionLevel>(currentPermission);
  const [executor, setExecutor] = useState<string>('muse');
  const [projectGroupId, setProjectGroupId] = useState<string>('');
  const [activeTemplate, setActiveTemplate] = useState<WorkflowMarketItem | null>(selectedTemplate || null);
  const [marketTemplates, setMarketTemplates] = useState<WorkflowMarketItem[]>([]);
  const [pendingDraft, setPendingDraft] = useState<WorkflowDraft | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setPermission(currentPermission);
  }, [currentPermission]);

  useEffect(() => {
    setActiveTemplate(selectedTemplate || null);
    if (selectedTemplate) {
      setMode('workflow');
    }
  }, [selectedTemplate, resetSignal]);

  useEffect(() => {
    void window.fmc?.workflowMarketList?.().then((res) => {
      if (!res) return;
      const merged = [...(res.library || []), ...(res.builtin || []).filter((b) => !b.installed)];
      setMarketTemplates(merged.slice(0, 4));
    });
  }, []);

  // Only list local CLI members that can genuinely open a direct DM (never silent fallback to cloud!)
  const directCliMembers = useMemo(
    () =>
      orgMembers.filter(
        (m) => m.kind === 'cli' && m.availability?.state !== 'unavailable'
      ),
    [orgMembers]
  );

  const canSubmit = useMemo(() => {
    if (submitting) return false;
    if (mode === 'chat') return prompt.trim().length > 0;
    return prompt.trim().length > 0 || Boolean(activeTemplate);
  }, [submitting, mode, prompt, activeTemplate]);

  const handleSubmit = async () => {
    if (!canSubmit) return;
    const trimmed = prompt.trim();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      if (mode === 'chat') {
        const res = await onStartChat({
          prompt: trimmed,
          executor,
          projectGroupId: projectGroupId || undefined,
          permission
        });
        if (!res.ok) {
          setErrorMsg(res.error || '发送失败');
          return;
        }
        setPrompt('');
      } else {
        const res = await onCreateWorkflowDraft({
          prompt: trimmed || `按模板「${activeTemplate?.name}」启动协作流程`,
          template: activeTemplate,
          projectGroupId: projectGroupId || undefined,
          permission
        });
        if (!res.ok || !res.draft) {
          setErrorMsg(res.error || '生成工作流草案失败');
          return;
        }
        setPendingDraft(res.draft);
        setPrompt('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const museStatusText = museLive.isBusy
    ? '执行中'
    : museConnected
      ? '在线值守'
      : '待连接（可先本地规划）';

  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center overflow-y-auto bg-[var(--bg-sheet)] px-6 py-10">
      <div className="w-full max-w-[720px]">
        {/* Editorial Greeting + Muse Secretary Presence */}
        <div className="mb-7 text-center">
          <div className="mb-2.5 inline-flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-floating)] px-3 py-1 text-[11.5px] text-[var(--text-secondary)]">
            <span
              className={`h-2 w-2 rounded-full ${
                museLive.isBusy
                  ? 'animate-pulse bg-emerald-500'
                  : museConnected
                    ? 'bg-[var(--accent)]'
                    : 'bg-[var(--text-muted)]'
              }`}
            />
            <span>Muse 云端秘书{museStatusText} · 基础任务与流程规划默认由 Muse 打理</span>
          </div>
          <h1 className="text-[28px] font-semibold tracking-tight text-[var(--text-primary)]">
            {getGreeting()}，老板
          </h1>
        </div>

        {errorMsg && (
          <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2 text-[12px] text-[var(--danger-ink)]">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            <button type="button" onClick={() => setErrorMsg(null)} className="p-0.5">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Structured WorkflowDraft preview card (strictly planOnly — zero premature dispatch) */}
        {pendingDraft && (
          <div className="mb-4 rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-floating)] p-4 shadow-[var(--elevation-card)]">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-600 dark:text-amber-300">
                    待老板审批 · 尚未派单
                  </span>
                  <span className="text-[14px] font-semibold text-[var(--text-primary)]">
                    {pendingDraft.spec.name}
                  </span>
                </div>
                <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
                  目标：{pendingDraft.goal}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingDraft(null)}
                className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
                title="收起草案"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11.5px]">
              {pendingDraft.spec.steps.map((step, i) => (
                <span
                  key={step.id}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sheet)] px-2 py-1 text-[var(--text-primary)]"
                >
                  <span className="font-semibold text-[var(--accent)]">{i + 1}.</span>
                  <span>{step.name}</span>
                  <span className="text-[10px] text-[var(--text-muted)]">({step.mode})</span>
                </span>
              ))}
            </div>

            <div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11.5px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1 text-[var(--ok-ink)]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                结构化草案已通过 Kettu format:2 校验并持久化保存（ID: {pendingDraft.id}），不会偷跑派单
              </span>
              <button
                type="button"
                onClick={async () => {
                  await window.fmc?.workflowMarketDeleteDraft?.(pendingDraft.id);
                  setPendingDraft(null);
                }}
                className="rounded-lg border border-[var(--border-default)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                撤销草案
              </button>
            </div>
          </div>
        )}

        {/* Elevated Kettu-style Composer Card */}
        <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-floating)] shadow-[var(--elevation-card)] transition-shadow focus-within:border-[var(--accent)]">
          {mode === 'workflow' && activeTemplate && (
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--tint)]/50 px-4 py-2 text-[12px]">
              <div className="flex items-center gap-2 text-[var(--accent)]">
                <Workflow className="h-3.5 w-3.5" />
                <span className="font-medium">已选模板：{activeTemplate.name}</span>
                <span className="text-[11px] opacity-80">（{activeTemplate.spec.steps.length} 位成员步骤）</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActiveTemplate(null);
                  onClearSelectedTemplate?.();
                }}
                className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                取消模板
              </button>
            </div>
          )}

          <div className="px-4 pt-3.5 pb-2">
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              rows={3}
              placeholder={
                mode === 'workflow'
                  ? '描述你的需求，或从下方选一条工作流快速开始（仅生成待审批草案，绝不提前派单）...'
                  : '向 Muse 云端秘书随口交代任务，或直接挑选本地 CLI 员工开始编码...'
              }
              className="w-full resize-none bg-transparent text-[14.5px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
            />
          </div>

          {/* Composer control row */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 pb-3 pt-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {/* Permission selector only editable in workflow mode (persisted into WorkflowDraft); read-only global badge in chat mode */}
              {mode === 'workflow' ? (
                <label
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sheet)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)]"
                  title="本次工作流草案期望权限上限（不会修改全局默认权限）"
                >
                  <Shield className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <select
                    value={permission}
                    onChange={(e) => setPermission(e.target.value as PermissionLevel)}
                    className="bg-transparent text-[11.5px] outline-none"
                  >
                    {PERMISSION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <span
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sheet)] px-2 py-1 text-[11.5px] text-[var(--text-muted)]"
                  title="普通对话沿用当前全局权限策略"
                >
                  <Shield className="h-3.5 w-3.5" />
                  {PERMISSION_OPTIONS.find((o) => o.value === currentPermission)?.label || currentPermission}
                </span>
              )}

              {/* Executor / Agent picker */}
              {mode === 'chat' && (
                <label className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-sheet)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)]">
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <select
                    value={executor}
                    onChange={(e) => setExecutor(e.target.value)}
                    className="bg-transparent text-[11.5px] outline-none"
                  >
                    <option value="muse">Muse 总管（云端秘书 · 默认）</option>
                    {directCliMembers.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.nickname}（{member.cliId} 本地直聊）
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            <button
              type="button"
              data-tone="primary"
              disabled={!canSubmit}
              onClick={() => void handleSubmit()}
              className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-[12.5px] font-medium"
            >
              {mode === 'workflow' ? (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  {activeTemplate ? '生成审批草案' : '生成流程图'}
                </>
              ) : (
                <>
                  <ArrowUp className="h-3.5 w-3.5" />
                  发送
                </>
              )}
            </button>
          </div>

          {/* Bottom bar: Target Project + 对话 | 工作流 Segmented toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-2xl border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 px-3.5 py-2">
            <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
              <FolderKanban className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <select
                value={projectGroupId}
                onChange={(e) => setProjectGroupId(e.target.value)}
                className="max-w-[240px] truncate bg-transparent text-[12px] font-medium text-[var(--text-primary)] outline-none"
              >
                <option value="">自动匹配 / 新建项目群</option>
                {projectGroups.map((grp) => (
                  <option key={grp.id} value={grp.id}>
                    {grp.name}
                  </option>
                ))}
              </select>
            </label>

            <SegmentedControl
              label="新建模式切换"
              value={mode}
              options={[
                ['chat', '对话'],
                ['workflow', '工作流']
              ]}
              onChange={(next) => setMode(next)}
            />
          </div>
        </div>

        {/* Contextual cards below composer */}
        {mode === 'workflow' ? (
          <div className="mt-6">
            <div className="mb-2.5 flex items-center justify-between text-[12px] text-[var(--text-muted)]">
              <span className="font-medium">开始使用工作流</span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => onOpenMarket()}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                >
                  <Store className="h-3.5 w-3.5" />
                  市场
                </button>
                <button
                  type="button"
                  onClick={() => onOpenMarket('new')}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => {
                  setActiveTemplate(null);
                  onClearSelectedTemplate?.();
                }}
                className={`flex items-start gap-3 rounded-2xl border p-3.5 text-left transition-all ${
                  !activeTemplate
                    ? 'border-[var(--accent)] bg-[var(--bg-floating)] ring-1 ring-[var(--accent)]/20'
                    : 'border-[var(--border-default)] bg-[var(--bg-floating)] hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--tint)] text-[var(--accent)]">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      按需求自动规划流程
                    </span>
                    <span className="rounded bg-[var(--tint)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                      AI
                    </span>
                  </div>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                    优先匹配最贴合的模板生成待审批草案，绝不未经确认自动派单
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onOpenMarket()}
                className="flex items-start gap-3 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-floating)] p-3.5 text-left transition-all hover:border-[var(--border-strong)]"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <Store className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                    去市场添加一个工作流
                  </div>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                    浏览精选多成员工作流，或导入 Kettu format:2 YAML 模板...
                  </p>
                </div>
              </button>
            </div>

            {marketTemplates.length > 0 && (
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {marketTemplates.map((tpl) => {
                  const picked = activeTemplate?.id === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => setActiveTemplate(picked ? null : tpl)}
                      className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[12px] transition-colors ${
                        picked
                          ? 'border-[var(--accent)] bg-[var(--tint)]/60 text-[var(--accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-floating)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className="truncate font-medium text-[var(--text-primary)]">{tpl.name}</span>
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-[var(--text-muted)]">
                        <Users className="h-3 w-3" />
                        {tpl.spec.steps.length} 步
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {[
              {
                title: '让 Muse 拆解需求',
                desc: '先把想法理清再决定派给谁',
                text: '帮我梳理一下这个需求的实现思路和风险边界：',
                exec: 'muse'
              },
              {
                title: '单 CLI 快速编码',
                desc: '小改动直接找本地 CLI 搞定',
                text: '帮我检查当前项目里这处逻辑并给出最小修复：',
                exec: directCliMembers[0]?.id || 'muse'
              },
              {
                title: 'Muse 巡检汇报',
                desc: '汇总当前所有项目进展与阻塞',
                text: '请帮我汇总所有项目当前进展、待拍板事项和风险点。',
                exec: 'muse'
              }
            ].map((card) => (
              <button
                key={card.title}
                type="button"
                onClick={() => {
                  setExecutor(card.exec);
                  setPrompt(card.text);
                }}
                className="flex flex-col items-start rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-floating)] p-3 text-left transition-all hover:border-[var(--border-strong)]"
              >
                <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)]">
                  <MessageSquare className="h-3.5 w-3.5 text-[var(--accent)]" />
                  {card.title}
                </div>
                <span className="mt-1 text-[11px] text-[var(--text-muted)]">{card.desc}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
