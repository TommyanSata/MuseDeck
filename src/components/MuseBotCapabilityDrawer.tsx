import React, { useEffect, useState } from 'react';
import {
  Brain,
  Clock,
  FolderKanban,
  Sparkles,
  Store,
  Workflow,
  X
} from 'lucide-react';
import type { WorkflowMarketItem } from '../../electron/workflowYaml';
import type { FmcState, OrgChatGroup, TieredMemoryEntry } from '../types';

interface MuseBotCapabilityDrawerProps {
  botId?: string;
  state: FmcState;
  onClose: () => void;
  onOpenOrgGroup?: (group: OrgChatGroup) => void;
  onUseWorkflow?: (template: WorkflowMarketItem) => void;
}

export const MuseBotCapabilityDrawer: React.FC<MuseBotCapabilityDrawerProps> = ({
  botId = 'muse-hq',
  state,
  onClose,
  onOpenOrgGroup,
  onUseWorkflow
}) => {
  const [memories, setMemories] = useState<TieredMemoryEntry[]>([]);
  const [templates, setTemplates] = useState<WorkflowMarketItem[]>([]);

  useEffect(() => {
    void window.fmc?.listTieredMemory?.().then((list) => {
      if (Array.isArray(list)) setMemories(list);
    });
    void window.fmc?.workflowMarketList?.().then((res) => {
      if (res) {
        setTemplates([...(res.library || []), ...(res.builtin || []).slice(0, 3)].slice(0, 5));
      }
    });
  }, [botId]);

  const projectGroups = (state.orgGroups || []).filter(
    (g) => g.kind === 'project' && g.projectId !== 'proj-default' && g.id !== 'ogrp-proj-default'
  );
  const proposedCount = memories.filter((m) => m.status === 'proposed').length;
  const globalMemories = memories.filter((m) => m.layer === 'global' && m.status === 'active');

  return (
    <aside
      data-inspector=""
      className="flex w-[320px] shrink-0 flex-col overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--bg-floating)]"
    >
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--tint)] text-[var(--accent)]">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <div className="text-[13px] font-semibold text-[var(--text-primary)]">Muse 总管 · Bot 能力台</div>
            <div className="font-mono text-[10px] text-[var(--text-muted)]">botId: {botId}</div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        {/* 1. Three-tier memory overview */}
        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sheet)] p-3">
          <div className="flex items-center justify-between text-[12px] font-semibold text-[var(--text-primary)]">
            <span className="inline-flex items-center gap-1.5">
              <Brain className="h-3.5 w-3.5 text-[var(--accent)]" />
              长期记忆与提案
            </span>
            {proposedCount > 0 && (
              <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] text-amber-600 dark:text-amber-300">
                {proposedCount} 待审批
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            已生效全局偏好 {globalMemories.length} 条 · 总记忆 {memories.length} 条
          </p>
          {globalMemories.slice(0, 3).map((m) => (
            <div
              key={m.id}
              className="mt-1.5 truncate rounded-lg bg-[var(--bg-subtle)]/70 px-2 py-1 text-[11px] text-[var(--text-secondary)]"
            >
              {m.title}
            </div>
          ))}
        </section>

        {/* 2. Always-on cloud supervision */}
        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sheet)] p-3">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
            <Clock className="h-3.5 w-3.5 text-emerald-500" />
            全天候云端巡检与代审
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
            Muse 底层持续在线，优先处理基础问答、定时巡检与交付初审；只在关键方案拍板与高危审批时叫老板介入。
          </p>
        </section>

        {/* 3. Managed projects */}
        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sheet)] p-3">
          <div className="mb-2 flex items-center justify-between text-[12px] font-semibold text-[var(--text-primary)]">
            <span className="inline-flex items-center gap-1.5">
              <FolderKanban className="h-3.5 w-3.5 text-[var(--accent)]" />
              管辖项目群 ({projectGroups.length})
            </span>
          </div>
          <div className="space-y-1">
            {projectGroups.slice(0, 6).map((grp) => (
              <button
                key={grp.id}
                type="button"
                onClick={() => onOpenOrgGroup?.(grp)}
                className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              >
                <span className="truncate">{grp.name}</span>
                <span className="text-[10.5px] text-[var(--text-muted)]">{grp.memberIds.length} 人</span>
              </button>
            ))}
            {projectGroups.length === 0 && (
              <div className="text-[11px] text-[var(--text-muted)]">暂无项目群</div>
            )}
          </div>
        </section>

        {/* 4. Quick Workflows */}
        <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sheet)] p-3">
          <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
            <Workflow className="h-3.5 w-3.5 text-[var(--accent)]" />
            可调度工作流模板
          </div>
          <div className="space-y-1.5">
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => onUseWorkflow?.(tpl)}
                className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-left text-[11.5px] hover:border-[var(--accent)]"
              >
                <span className="truncate font-medium text-[var(--text-primary)]">{tpl.name}</span>
                <span className="inline-flex shrink-0 items-center gap-0.5 text-[10.5px] text-[var(--text-muted)]">
                  <Store className="h-3 w-3" />
                  {tpl.spec.steps.length} 步
                </span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </aside>
  );
};
