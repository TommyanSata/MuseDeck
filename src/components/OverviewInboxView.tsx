import { DecisionCardDeck, reviseDecision } from './DecisionCardDeck';
import React, { useEffect, useRef, useState } from 'react';
import type { DetectedCli, FmcState } from '../types';
import { PendingInteractionCards } from './LiveTaskControlBar';
import { RosterConfirmCard } from './RosterConfirmCard';
import { SegmentedControl } from './ui/SegmentedControl';
import type { InboxItem, useInbox } from './useInbox';

type Tab = 'review' | 'panorama' | 'done';
export function OverviewInboxView({
  model,
  state,
  clis,
  onState,
  onOpen,
  overlay
}: {
  model: ReturnType<typeof useInbox>;
  state: FmcState;
  clis: DetectedCli[];
  onState: (state: FmcState) => void;
  onOpen: (id?: string) => void;
  overlay: boolean;
}) {
  const { queue, done, tasks, schedules, health, offline, refresh } = model;
  const [tab, setTab] = useState<Tab>('review');
  const [selected, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = queue.find((i) => i.id === selected) || queue[0];
  useEffect(() => {
    if (current) select(current.id);
  }, [current?.id]);
  const name = (id?: string) => state.orgGroups?.find((g) => g.id === id)?.name || 'Muse 总管';
  const open = (id?: string) => onOpen(state.orgGroups?.find((g) => g.id === id)?.id);
  const day = (time: number) => new Date(time).toLocaleDateString();
  const date = (time: number) => new Date(time).toLocaleString();
  useEffect(() => {
    if (tab !== 'review' || overlay || !current) return;
    const key = (e: KeyboardEvent) => {
      if (
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        e.isComposing ||
        (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable]'))
      )
        return;
      const delta = e.key.toLowerCase() === 'j' ? 1 : e.key.toLowerCase() === 'k' ? -1 : 0;
      if (!delta) return;
      e.preventDefault();
      select(queue[Math.max(0, Math.min(queue.length - 1, queue.indexOf(current) + delta))].id);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [current, queue, overlay, tab]);
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => row.current?.scrollIntoView({ block: 'nearest' }), [current?.id, tab]);

  async function run(action: NonNullable<InboxItem['action']>['run']) {
    setBusy(true);
    setError('');
    try {
      const result = await action();
      if (!result.ok) throw new Error(result.message);
      if (result.state) onState(result.state);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const alerts = queue.filter((i) => i.error);
  const warning = [
    offline && '同步失败，正在重试',
    health.map((h) => h.name + ' · ' + (h.reason || h.state)).join('、'),
    alerts.length > 0 && alerts.length + ' 项异常待处理'
  ]
    .filter(Boolean)
    .join('　');
  const deliveries = [
    ...done.filter((i) => i.kind === '交付'),
    ...(state.orgMessages || [])
      .filter((m) => m.kind === 'report' || m.kind === 'file_share')
      .map((m) => ({
        id: m.id,
        title: m.senderName,
        detail: m.content,
        groupId: m.groupId,
        time: Date.parse(m.createdAt)
      }))
  ]
    .sort((a, b) => b.time - a.time)
    .slice(0, 12);
  const staff = (state.orgMembers || []).filter(
    (m) => m.kind === 'cli' && m.status === 'busy' && !tasks.some((t) => t.memberId === m.id)
  );
  return (
    <section className="md-inbox flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
        <h2 className="text-base font-semibold">老板总览</h2>
        <SegmentedControl<Tab>
          label="收件箱视图"
          value={tab}
          onChange={setTab}
          options={[
            ['review', '待拍板 ' + queue.length],
            ['panorama', '全局动态'],
            ['done', '已处理']
          ]}
        />
      </header>
      {warning && (
        <button
          className="h-9 shrink-0 truncate bg-[var(--warn-bg)] px-5 text-left text-[var(--warn-ink)]"
          title={warning}
          onClick={() => {
            setTab('review');
            select(alerts[0]?.id || '');
          }}
        >
          {warning}
        </button>
      )}
      {error && (
        <button role="alert" onClick={() => setError('')} className="p-2 text-[var(--danger-ink)]">
          {error} ×
        </button>
      )}
      {tab === 'review' &&
        (current ? (
          <div className="flex min-h-0 flex-1 border-t border-[var(--line)]">
            <nav className="w-[34%] max-w-72 shrink-0 overflow-auto border-r border-[var(--line)] p-2">
              <small className="block px-3 py-2">待处理 · J / K 切换</small>
              {queue.map((item) => (
                <button
                  key={item.id}
                  ref={item === current ? row : undefined}
                  aria-current={item === current}
                  className="inbox-row"
                  onClick={() => select(item.id)}
                >
                  <small className="block truncate">
                    {item.kind} · {name(item.groupId)}
                  </small>
                  <strong className="block truncate">{item.title}</strong>
                </button>
              ))}
            </nav>
            <article
              key={current.id}
              className="mx-auto w-full min-w-0 max-w-[var(--thread-column)] overflow-auto p-5"
            >
              <small>
                {name(current.groupId)}　{date(current.time)}
              </small>
              <h2 className="my-3 break-words text-lg font-semibold">{current.title}</h2>
              <p data-selectable className="prose-body mb-5 whitespace-pre-wrap break-words">
                {current.detail}
              </p>
              {current.card && (
                <DecisionCardDeck
                  inline
                  cards={[current.card]}
                  onRevise={async (card, feedback) => {
                    await reviseDecision(card, feedback);
                    await refresh();
                  }}
                  onDecide={async (id, option) => run(() => window.fmc.decideDecisionCard!(id, option))}
                  onDismiss={async (id) => {
                    await window.fmc.dismissDecisionCard?.(id);
                    await refresh();
                  }}
                />
              )}
              {current.interaction && (
                <PendingInteractionCards
                  interactions={[current.interaction]}
                  onRespond={async (id, resolution) => {
                    const result = await window.fmc.cliRespondInteraction(id, resolution);
                    if (result.ok) model.record(current);
                    await refresh();
                    return result;
                  }}
                />
              )}
              {current.proposal && (
                <RosterConfirmCard
                  proposal={current.proposal}
                  state={state}
                  clis={clis}
                  sourceGroupId={current.messageId ? current.groupId : undefined}
                  messageId={current.messageId}
                  onCancelled={onState}
                  onConfirmed={(group, next) => {
                    onState(next);
                    onOpen(group.id);
                  }}
                />
              )}
              <footer className="sticky bottom-0 mt-4 flex flex-wrap gap-2 bg-[var(--canvas)] py-3">
                {current.action && (
                  <button disabled={busy} onClick={() => void run(current.action!.run)}>
                    {current.action.label}
                  </button>
                )}
                {current.id.startsWith('alert:') && (
                  <button onClick={() => model.record(current)}>已知悉</button>
                )}
                <button onClick={() => open(current.groupId)}>
                  {current.groupId ? '进入项目群' : '打开总管'}
                </button>
                <button onClick={() => model.snooze(current)}>稍后提醒 (1h)</button>
              </footer>
            </article>
          </div>
        ) : (
          <p className="m-auto text-[var(--muted)]">暂无待拍板事项</p>
        ))}
      {tab === 'panorama' && (
        <div className="overflow-auto px-5 pb-5">
          <h3>运行中的 CLI · {tasks.length + staff.length}</h3>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-2">
            {tasks.map((t) => (
              <button key={t.taskId} className="inbox-card" onClick={() => open(t.groupId)}>
                <strong>
                  {t.memberName || t.agentId} · {name(t.groupId)}
                </strong>
                <p>{t.liveActivity || t.model}</p>
              </button>
            ))}
            {staff.map((m) => (
              <div key={m.id} className="inbox-card">
                {m.nickname} · {m.cliId}
              </div>
            ))}
          </div>
          <h3>最近交付 · {deliveries.length}</h3>
          {deliveries.map((d) => (
            <button className="inbox-row" key={d.id} onClick={() => open(d.groupId)}>
              {d.title} · {name(d.groupId)}　<small>{date(d.time)}</small>
              <p className="truncate">{d.detail}</p>
            </button>
          ))}
          <h3>定时任务 · {schedules.length}</h3>
          {schedules.map((j) => (
            <button key={j.id} className="inbox-row" onClick={() => open(j.groupId)}>
              {j.title} · {name(j.groupId)}　
              <small>{!j.enabled ? '已暂停' : j.nextRunAt ? date(j.nextRunAt) : j.scheduleExpr}</small>
            </button>
          ))}
        </div>
      )}
      {tab === 'done' && (
        <div className="overflow-auto px-5 pb-5">
          {!done.length && <p>暂无已处理记录</p>}
          {done.map((item, i) => (
            <React.Fragment key={item.id}>
              {(!i || day(done[i - 1].time) !== day(item.time)) && <h3>{day(item.time)}</h3>}
              <button className="inbox-row" onClick={() => open(item.groupId)}>
                <small>
                  {item.kind} · {name(item.groupId)}
                </small>
                　{item.title}
                <p className="truncate">{item.detail}</p>
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
    </section>
  );
}
