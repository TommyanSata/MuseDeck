import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock, Inbox, RotateCcw, Sparkles, X } from 'lucide-react';
import type { DecisionCard } from '../types';
import type { MobileApiFetchFn } from './types';

interface MobileInboxPanelProps {
  apiFetch: MobileApiFetchFn;
  showToast: (msg: string) => void;
  onCountChange?: (count: number) => void;
}

const LATER_KEY = 'musedeck:mobile:inbox:laterAt';

function loadLaterMap(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(LATER_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

export const MobileInboxPanel: React.FC<MobileInboxPanelProps> = ({
  apiFetch,
  showToast,
  onCountChange
}) => {
  const [cards, setCards] = useState<DecisionCard[]>([]);
  const [loading, setLoading] = useState(false);
  const [laterMap, setLaterMap] = useState<Record<string, number>>(loadLaterMap);
  const [pendingUndo, setPendingUndo] = useState<{
    card: DecisionCard;
    optionId: string;
    optionLabel: string;
  } | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  const loadCards = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ ok?: boolean; cards?: DecisionCard[] }>(
        '/api/mobile/decisions?status=pending'
      );
      if (res.ok && Array.isArray(res.cards)) {
        setCards(res.cards);
      }
    } catch {
      // ignore offline
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  useEffect(() => {
    void loadCards();
    return () => {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    };
  }, [loadCards]);

  const now = Date.now();
  const visibleCards = cards.filter((c) => {
    if (pendingUndo?.card.id === c.id) return false;
    const until = laterMap[c.id];
    return !until || until <= now;
  });

  useEffect(() => {
    onCountChange?.(visibleCards.length);
  }, [visibleCards.length, onCountChange]);

  const commitDecision = async (card: DecisionCard, optionId: string, optionLabel: string) => {
    try {
      const res = await apiFetch<{ ok?: boolean; error?: string }>(
        `/api/mobile/decisions/${encodeURIComponent(card.id)}/decide`,
        {
          method: 'POST',
          body: JSON.stringify({ optionId })
        }
      );
      if (res.ok) {
        setCards((prev) => prev.filter((c) => c.id !== card.id));
        showToast(`已拍板：${optionLabel}`);
      } else {
        showToast(res.error || '提交拍板失败');
      }
    } catch {
      showToast('网络波动，请稍后重试');
    }
  };

  const handleChoose = (card: DecisionCard, optionId: string, optionLabel: string) => {
    if (undoTimerRef.current) {
      window.clearTimeout(undoTimerRef.current);
      if (pendingUndo) {
        void commitDecision(pendingUndo.card, pendingUndo.optionId, pendingUndo.optionLabel);
      }
    }
    setPendingUndo({ card, optionId, optionLabel });
    undoTimerRef.current = window.setTimeout(() => {
      setPendingUndo(null);
      undoTimerRef.current = null;
      void commitDecision(card, optionId, optionLabel);
    }, 1200);
  };

  const handleUndo = () => {
    if (undoTimerRef.current) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setPendingUndo(null);
    showToast('已撤回拍板');
  };

  const handleSnooze = (cardId: string) => {
    const next = { ...laterMap, [cardId]: Date.now() + 30 * 60 * 1000 };
    setLaterMap(next);
    try {
      localStorage.setItem(LATER_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    showToast('已延后 30 分钟提醒');
  };

  const handleDismiss = async (cardId: string) => {
    const res = await apiFetch<{ ok?: boolean }>(
      `/api/mobile/decisions/${encodeURIComponent(cardId)}/dismiss`,
      { method: 'POST' }
    );
    if (res.ok) {
      setCards((prev) => prev.filter((c) => c.id !== cardId));
      showToast('已忽略该决策卡');
    }
  };

  if (!loading && visibleCards.length === 0 && !pendingUndo) {
    return (
      <div className="md-mobile-card flex items-center gap-3 px-4 py-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="h-4.5 w-4.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-[var(--text-primary)]">老板收件箱已清空</div>
          <div className="text-[11.5px] text-[var(--text-muted)]">
            目前没有需要拍板的决策卡，Muse 与团队正在后台推进。
          </div>
        </div>
      </div>
    );
  }

  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-secondary)]">
          <Inbox className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>待拍板收件箱</span>
          {visibleCards.length > 0 && (
            <span className="rounded-full bg-[var(--accent)]/15 px-1.5 py-0.5 text-[10.5px] font-bold text-[var(--accent)] tabular-nums">
              {visibleCards.length}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void loadCards()}
          className="text-[11.5px] text-[var(--text-muted)] active:text-[var(--text-primary)]"
        >
          {loading ? '刷新中...' : '刷新'}
        </button>
      </div>

      {pendingUndo && (
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--accent)]/30 bg-[var(--tint)] px-3.5 py-2.5 text-[12.5px]">
          <span className="truncate font-medium text-[var(--text-primary)]">
            即将拍板：{pendingUndo.optionLabel}
          </span>
          <button
            type="button"
            onClick={handleUndo}
            className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--bg-floating)] px-2.5 py-1 text-[12px] font-semibold text-[var(--accent)] shadow-2xs"
          >
            <RotateCcw className="h-3 w-3" />
            撤回
          </button>
        </div>
      )}

      {visibleCards.map((card) => (
        <div key={card.id} className="md-mobile-card overflow-hidden p-3.5 shadow-2xs">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                <h4 className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                  {card.title}
                </h4>
              </div>
              {card.prompt && (
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  {card.prompt}
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => handleSnooze(card.id)}
                title="稍后提醒"
                className="rounded-lg p-1.5 text-[var(--text-muted)] active:bg-[var(--bg-subtle)]"
              >
                <Clock className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleDismiss(card.id)}
                title="忽略"
                className="rounded-lg p-1.5 text-[var(--text-muted)] active:bg-[var(--bg-subtle)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-3 space-y-1.5">
            {(card.options || []).map((opt, idx) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleChoose(card, opt.id, opt.label)}
                className={`md-touch-btn flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[12.5px] transition-colors active:scale-[0.99] ${
                  opt.badge
                    ? 'border-[var(--accent)]/40 bg-[var(--tint)] font-semibold text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-primary)]'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--bg-floating)] text-[11px] font-bold text-[var(--text-secondary)]">
                      {String.fromCharCode(65 + idx)}
                    </span>
                    <span className="truncate">{opt.label}</span>
                  </div>
                  {opt.summary && (
                    <div className="mt-0.5 pl-6 text-[11px] font-normal text-[var(--text-muted)]">
                      {opt.summary}
                    </div>
                  )}
                </div>
                {opt.badge && (
                  <span className="shrink-0 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] font-semibold text-white">
                    {opt.badge}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
};
