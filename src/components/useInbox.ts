import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DecisionCard, FmcState, OrgRosterProposal, PendingInteractionItem } from '../types';
import { getProjectMuseThreadId } from '../../electron/museReply';

export interface InboxItem {
  id: string;
  groupId?: string;
  title: string;
  detail: string;
  kind: string;
  time: number;
  error?: boolean;
  done?: boolean;
  card?: DecisionCard;
  interaction?: PendingInteractionItem;
  proposal?: OrgRosterProposal;
  messageId?: string;
  action?: { label: string; run: () => Promise<{ ok: boolean; message: string; state?: FmcState }> };
}

// The ledger sorts open work first and caps each IPC response at 200.
async function listInboxTickets() {
  const tickets = new Map<string, import('../types').DispatchTicketRecord>();
  for (let offset = 0; ; offset += 200) {
    const page = await window.fmc.orgListTickets({ limit: 200, offset });
    const before = tickets.size;
    for (const ticket of page) tickets.set(ticket.id, ticket);
    if (
      tickets.size === before ||
      page.length < 200 ||
      page.some((t) => ['done', 'cancelled'].includes(t.status))
    )
      break;
  }
  return [...tickets.values()];
}

async function snapshot() {
  const api = window.fmc;
  const [live, cards, tickets, schedules, health] = await Promise.all([
    api.orgListGroupLive(),
    api.listDecisionCards?.() ?? [],
    listInboxTickets(),
    api.orgListSchedules(),
    api.orgListEngineHealth()
  ]);
  return { live, cards, tickets, schedules, health };
}

const laterKey = 'musedeck:inbox:laterAt';
const historyKey = 'musedeck:inbox:done';
function readLater() {
  try {
    const raw = JSON.parse(localStorage.getItem(laterKey) || '{}');
    return Object.fromEntries(
      Object.entries(raw as Record<string, number>).filter(([, v]) => Number.isFinite(v) && v > Date.now())
    );
  } catch {
    return {} as Record<string, number>;
  }
}
function readHistory(): InboxItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(historyKey) || '[]');
    if (Array.isArray(raw))
      return raw
        .filter(
          (i) =>
            i &&
            typeof i.id === 'string' &&
            Number.isFinite(i.time) &&
            [i.kind, i.title, i.detail].every((v) => typeof v === 'string')
        )
        .slice(0, 300);
  } catch {
    /* Ignore invalid local data. */
  }
  return [];
}

export function useInbox(state: FmcState | null, enabled: boolean) {
  const [data, setData] = useState<Awaited<ReturnType<typeof snapshot>>>();
  const [offline, setOffline] = useState(false);
  const [later, setLater] = useState<Record<string, number>>(readLater);
  const [history, setHistory] = useState<InboxItem[]>(readHistory);
  useEffect(() => {
    if (enabled)
      try {
        localStorage.setItem(laterKey, JSON.stringify(later));
      } catch {
        /* session only */
      }
  }, [enabled, later]);
  useEffect(() => {
    if (enabled)
      try {
        // Never persist interaction payloads, command input or callbacks.
        localStorage.setItem(
          historyKey,
          JSON.stringify(
            history
              .slice(0, 300)
              .map(({ id, title, kind, time, groupId }) => ({
                id,
                title,
                kind,
                time,
                groupId,
                done: true,
                detail: ''
              }))
          )
        );
      } catch {
        /* session only */
      }
  }, [enabled, history]);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const next = await snapshot();
      if (request === generation.current) {
        setData(next);
        setOffline(false);
      }
    } catch {
      if (request === generation.current) setOffline(true);
    }
  }, []);
  useEffect(() => {
    const next = Math.min(...Object.values(later));
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(
      () => {
        setLater((prev) =>
          Object.fromEntries(Object.entries(prev).filter(([, until]) => until > Date.now()))
        );
      },
      Math.max(0, next - Date.now())
    );
    return () => clearTimeout(timer);
  }, [later]);
  const ready = enabled && !!state;
  useEffect(() => {
    if (!ready) return;
    void refresh();
    let interval: number;
    let stopped = false;
    const poll = async () => {
      await refresh();
      if (!stopped) interval = window.setTimeout(poll, 4000);
    };
    interval = window.setTimeout(poll, 4000);
    const stop = window.fmc.onDecisionCardsChanged?.(() => void refresh());
    return () => {
      stopped = true;
      generation.current++;
      clearTimeout(interval);
      stop?.();
    };
  }, [ready, refresh]);

  return useMemo(() => {
    const groups = state?.orgGroups || [];
    const projectGroup = (id: string) => groups.find((g) => g.kind === 'project' && g.projectId === id)?.id;
    const items: InboxItem[] = [];
    for (const card of data?.cards || []) {
      const groupId =
        card.groupId ||
        groups.find(
          (g) =>
            card.threadId &&
            (g.museThreadId === card.threadId ||
              (g.kind === 'project' &&
                g.id !== 'ogrp-proj-default' &&
                getProjectMuseThreadId(g.id) === card.threadId))
        )?.id;
      items.push({
        id: 'decision:' + card.id,
        groupId,
        title: card.title,
        kind: '决策',
        detail: card.selectedOptionLabel || card.prompt,
        time: Date.parse(card.decidedAt || card.createdAt),
        done: card.status !== 'pending',
        card
      });
    }
    for (const interaction of data?.live.pendingInteractions || []) {
      if (interaction.status !== 'pending') continue;
      items.push({
        id: 'interaction:' + interaction.id,
        groupId: interaction.groupId || projectGroup(interaction.projectId),
        title: interaction.title,
        detail: interaction.memberName || interaction.agentId,
        interaction,
        kind: interaction.kind === 'approval' ? '审批' : '回答',
        time: Date.parse(interaction.createdAt)
      });
    }
    const proposals = new Set<string>();
    function roster(proposal: OrgRosterProposal, groupId?: string, messageId?: string) {
      if (proposals.has(proposal.proposalId)) return;
      proposals.add(proposal.proposalId);
      items.push({
        id: 'team:' + proposal.proposalId,
        groupId,
        title: proposal.taskTitle,
        kind: '组队',
        proposal,
        messageId,
        detail: proposal.taskPrompt,
        done: proposal.status !== 'pending',
        time: Date.parse(proposal.confirmedAt || proposal.createdAt)
      });
    }
    for (const msg of state?.orgMessages || []) {
      if (msg.rosterProposal) roster(msg.rosterProposal, msg.groupId, msg.id);
    }
    if (state?.pendingMuseProposal)
      roster(state.pendingMuseProposal, state.pendingMuseProposal.targetGroupId);
    for (const g of groups) {
      if (
        g.status === 'pending_confirm' &&
        !items.some((i) => !i.done && i.proposal && (i.groupId === g.id || i.proposal.targetGroupId === g.id))
      )
        items.push({
          id: 'group:' + g.id,
          groupId: g.id,
          title: g.name,
          kind: '组队',
          detail: g.lastMessagePreview,
          time: Date.parse(g.updatedAt)
        });
    }
    for (const t of data?.tickets || []) {
      const last = t.attempts.at(-1);
      const failed = last?.status === 'failed' || last?.status === 'interrupted';
      const done = t.status === 'done' || t.status === 'cancelled';
      const error = t.status === 'blocked' || (failed && !done && t.status !== 'working');
      if (!done && !error && !['needs_answer', 'needs_review'].includes(t.status)) continue;
      const accept = t.status === 'needs_review';
      items.push({
        id: 'ticket:' + t.id,
        groupId: t.groupId,
        title: t.title,
        time: t.updatedAt,
        done,
        error,
        kind: done ? (t.status === 'done' ? '交付' : '取消') : error ? '阻塞' : accept ? '验收' : '回答',
        detail: [t.request, t.resultExcerpt, t.note, last?.failureReason].filter(Boolean).join('\n\n'),
        action:
          accept || error
            ? {
                label: accept ? '验收通过' : '恢复工单',
                run: () => window.fmc.orgTicketAction(t.id, accept ? 'accept' : 'resume')
              }
            : undefined
      });
    }
    for (const q of state?.orgPendingQuotaResumes || []) {
      items.push({
        id: 'quota:' + q.id,
        groupId: q.groupId,
        title: q.memberName + ' · ' + q.bucketLabel,
        detail: q.reason + ' · ' + new Date(q.resumeAt).toLocaleString(),
        kind: '额度恢复',
        time: Date.parse(q.resumedAt || q.createdAt),
        done: ['resumed', 'cancelled'].includes(q.status),
        error: q.status === 'waiting',
        action:
          q.status === 'waiting'
            ? { label: '立即恢复', run: () => window.fmc.orgRunQuotaResumeNow(q.id) }
            : undefined
      });
    }
    for (const job of data?.schedules || []) {
      if (job.lastStatus === 'failed')
        items.push({
          id: 'schedule:' + job.id,
          groupId: job.groupId,
          kind: '定时失败',
          title: job.title,
          detail: job.lastSummary || job.prompt,
          time: job.updatedAt,
          error: true,
          action: { label: '重新运行', run: () => window.fmc.orgRunScheduleNow(job.id) }
        });
    }
    const ticketTasks = new Set(data?.tickets.flatMap((t) => t.attempts.map((a) => a.taskId)));
    for (const msg of state?.messages || []) {
      if (msg.status !== 'error' && msg.status !== 'cancelled' && msg.role !== 'error') continue;
      if (msg.taskId && ticketTasks.has(msg.taskId)) continue;
      items.push({
        id: 'alert:' + msg.id,
        groupId: projectGroup(msg.projectId),
        title: msg.title || msg.agentId || '任务异常',
        kind: msg.status === 'cancelled' ? '中断' : '失败',
        detail: msg.content,
        time: Date.parse(msg.createdAt),
        error: true
      });
    }
    const newest = (a: InboxItem, b: InboxItem) => b.time - a.time;
    const done = [...history, ...items.filter((i) => i.done)].sort(newest);
    const queue = items
      .filter((i) => !i.done && !history.some((h) => h.id === i.id) && !(later[i.id] > Date.now()))
      .sort((a, b) => Number(!!a.error) - Number(!!b.error) || newest(a, b));
    const tasks = data?.live.activeTasks || [];
    const signal = (id?: string) => {
      const rows = id ? queue.filter((i) => i.groupId === id || i.proposal?.targetGroupId === id) : queue;
      const error = rows.filter((i) => i.error).length;
      return {
        waiting: rows.length - error,
        error,
        running: tasks.filter((t) => !id || t.groupId === id).length
      };
    };
    return {
      queue,
      done,
      tasks,
      signal,
      refresh,
      offline,
      schedules: data?.schedules || [],
      health: data?.health.filter((h) => h.enabled && h.state !== 'healthy') || [],
      snooze: (item: InboxItem) => setLater((prev) => ({ ...prev, [item.id]: Date.now() + 3600000 })),
      record: (item: InboxItem) => setHistory((prev) => [{ ...item, done: true, time: Date.now() }, ...prev])
    };
  }, [state, data, history, later, offline, refresh]);
}
