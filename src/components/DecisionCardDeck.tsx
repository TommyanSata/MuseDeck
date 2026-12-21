import React, { useEffect, useRef, useState } from 'react';
import { Check, RotateCcw, Sparkles, X } from 'lucide-react';
import type { DecisionCard } from '../types';

export function useDecisionCards() {
  const [cards, setCards] = useState<DecisionCard[]>([]);
  useEffect(() => {
    let waiting = true;
    const stop = window.fmc.onDecisionCardsChanged?.((next) => {
      waiting = false;
      setCards(next || []);
    });
    void window.fmc
      .listDecisionCards?.({ status: 'pending' })
      .then((next) => {
        if (waiting && Array.isArray(next)) setCards(next);
      })
      .catch(() => {});
    return () => {
      waiting = false;
      stop?.();
    };
  }, []);
  return cards.filter((card) => card.status === 'pending');
}

export async function reviseDecision(card: DecisionCard, feedback: string) {
  const text = [
    '请打回并重新给出一张决策卡，暂不执行原方案。',
    card.title,
    card.prompt,
    ...card.options.map((o) => o.label + '：' + o.summary),
    '老板反馈：' + feedback
  ].join('\n');
  if (card.groupId && !card.threadId) {
    await window.fmc.orgSendGroupMessage({ groupId: card.groupId, content: '@Muse总管 ' + text.replace(/@/g,'＠') });
  } else {
    const result = await window.fmc.sendMuseChat(text, undefined, { threadId: card.threadId });
    if (!result.ok) throw new Error(result.message);
  }
  await window.fmc.dismissDecisionCard?.(card.id);
}

const UNDO_GRACE_MS = 1200;

interface Props {
  cards: DecisionCard[];
  onDecide: (cardId: string, optionId: string) => Promise<void>;
  onDismiss: (cardId: string) => Promise<void>;
  compact?: boolean;
  onRevise?: (card: DecisionCard, feedback: string) => Promise<void>;
  inline?: boolean;
}

export const DecisionCardDeck: React.FC<Props> = ({
  cards,
  onDecide,
  onDismiss,
  compact,
  onRevise,
  inline
}) => {
  const pendingCards = cards.filter((c) => c.status === 'pending');
  const [grace, setGrace] = useState<{ cardId: string; optionId: string; label: string } | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const root = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<{ card: string; option: string }>();
  const [revision, setRevision] = useState<{ id: string; text: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const commit = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
      setRevision(undefined);
      setSelected(undefined);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const startPick = (cardId: string, optionId: string, label: string) => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    setGrace({ cardId, optionId, label });
    timerRef.current = window.setTimeout(() => {
      setGrace(null);
      timerRef.current = null;
      void commit(() => onDecide(cardId, optionId));
    }, UNDO_GRACE_MS);
  };

  const cancelPick = () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setGrace(null);
  };

  useEffect(() => {
    if (!pendingCards.length || compact || busy || grace || revision) return;
    const key = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.altKey ||
        event.isComposing ||
        event.shiftKey ||
        document.documentElement.dataset.overlayOpen === 'true' ||
        [event.target, document.activeElement].some(
          (el) => el instanceof Element && el.closest('input,textarea,select,[contenteditable]')
        ) ||
        root.current?.closest('[data-pane-active="false"]')
      )
        return;
      const focused = document.activeElement?.closest<HTMLElement>('[data-decision]')?.dataset.decision;
      const card = pendingCards.find((c) => c.id === focused) || pendingCards[0];
      if (!event.ctrlKey && !event.metaKey && /^[1-4]$/.test(event.key)) {
        const option = card.options[Number(event.key) - 1];
        if (!option) return;
        event.preventDefault();
        setSelected({ card: card.id, option: option.id });
        root.current
          ?.querySelectorAll('[data-decision]')
          [pendingCards.indexOf(card)]?.scrollIntoView({ block: 'nearest' });
      } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && selected?.card === card.id) {
        const option = card.options.find((o) => o.id === selected.option);
        if (option) {
          event.preventDefault();
          startPick(card.id, option.id, option.label);
        }
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  useEffect(() => {
    if (grace && !pendingCards.some((c) => c.id === grace.cardId)) cancelPick();
    if (revision && !pendingCards.some((c) => c.id === revision.id)) setRevision(undefined);
  }, [cards, grace, revision]);
  if (!pendingCards.length) return null;
  return (
    <div ref={root} className="space-y-2.5">
      {error && (
        <p role="alert" className="text-[var(--danger-ink)]">
          {error}
        </p>
      )}
      {pendingCards.map((card) => {
        const cardGrace = grace && grace.cardId === card.id ? grace : null;
        return (
          <div
            key={card.id}
            data-decision={card.id}
            className="md-sheet overflow-hidden border-indigo-200/80 bg-[var(--bg-floating)] p-3.5 shadow-2xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0" hidden={inline}>
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--ink)]">
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                  <span className="truncate">{card.title}</span>
                  <span className="rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                    决策卡
                  </span>
                </div>
                {card.prompt && (
                  <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--muted)]">{card.prompt}</p>
                )}
              </div>
              <button
                type="button"
                disabled={busy || !!grace}
                onClick={() => void commit(() => onDismiss(card.id))}
                className="rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
                title="暂不处理"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {card.preview && (
              <pre
                data-selectable
                className="turn-code my-2 max-h-44 overflow-auto whitespace-pre-wrap rounded-lg p-3"
              >
                {card.preview}
              </pre>
            )}
            {onRevise && !cardGrace && (
              <div className="mt-2 text-xs">
                {revision?.id === card.id ? (
                  <div className="space-y-2">
                    <textarea
                      autoFocus
                      placeholder="说明需要修改的部分"
                      value={revision.text}
                      onChange={(e) => setRevision({ id: card.id, text: e.target.value })}
                      className="w-full rounded-lg border border-[var(--line)] bg-[var(--canvas)] p-2"
                    />
                    <button
                      type="button"
                      disabled={!revision.text.trim() || busy}
                      className="mr-3 text-[var(--accent)]"
                      onClick={() => void commit(() => onRevise(card, revision.text.trim()))}
                    >
                      提交反馈
                    </button>
                    <button type="button" disabled={busy} onClick={() => setRevision(undefined)}>
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={!!grace || busy || !!revision}
                    className="text-[var(--accent)]"
                    onClick={() => setRevision({ id: card.id, text: '' })}
                  >
                    打回重出
                  </button>
                )}
              </div>
            )}
            {cardGrace ? (
              <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/80 px-3 py-2 text-[12px] text-indigo-950">
                <span className="flex items-center gap-1.5 font-medium">
                  <Check className="h-3.5 w-3.5 text-indigo-600" />
                  已选择「{cardGrace.label}」，1.2 秒后自动派发执行…
                </span>
                <button
                  type="button"
                  onClick={cancelPick}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-[var(--bg-floating)] px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  撤回
                </button>
              </div>
            ) : (
              <div
                className={`mt-3 grid gap-2 ${
                  compact
                    ? 'grid-cols-1'
                    : card.options.length === 2
                      ? 'grid-cols-1 sm:grid-cols-2'
                      : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
                }`}
              >
                {card.options.map((opt, index) => (
                  <button
                    key={opt.id}
                    disabled={busy || !!revision || !!grace}
                    aria-pressed={selected?.card === card.id && selected.option === opt.id}
                    type="button"
                    onClick={() => startPick(card.id, opt.id, opt.label)}
                    className="group flex flex-col items-start rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] p-3 text-left transition-all hover:border-indigo-400 hover:bg-[var(--bg-floating)] hover:shadow-2xs"
                  >
                    <div className="flex w-full items-center justify-between gap-1.5">
                      <span className="text-[12.5px] font-semibold text-[var(--ink)] group-hover:text-indigo-700">
                        {!compact && index + 1 + '. '}
                        {opt.label}
                      </span>
                      {opt.badge && (
                        <span className="shrink-0 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-indigo-700">
                          {opt.badge}
                        </span>
                      )}
                    </div>
                    {opt.summary && (
                      <p className="mt-1 text-[11.5px] leading-snug text-[var(--text-secondary)]">
                        {opt.summary}
                      </p>
                    )}
                    {(opt.pros || opt.cons) && (
                      <div className="mt-1.5 space-y-0.5 text-[10.5px]">
                        {opt.pros && <div className="text-emerald-700">+ {opt.pros}</div>}
                        {opt.cons && <div className="text-amber-700">- {opt.cons}</div>}
                      </div>
                    )}
                    <div className="mt-2 w-full border-t border-[var(--line)] pt-1.5 text-[10.5px] text-[var(--muted)]">
                      <span className="font-semibold text-[var(--ink)]">选后动作：</span>
                      {opt.then}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
