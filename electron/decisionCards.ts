import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const DECISION_UNDO_GRACE_MS = 1200;

export interface DecisionCardOption {
  id: string;
  label: string;
  summary: string;
  /** Concrete next action executed when the user picks this option */
  then: string;
  badge?: string;
  pros?: string;
  cons?: string;
}

export interface DecisionCard {
  preview?: string;
  id: string;
  title: string;
  prompt: string;
  source: 'muse' | 'group' | 'cli';
  threadId?: string;
  groupId?: string;
  status: 'pending' | 'decided' | 'dismissed';
  options: DecisionCardOption[];
  selectedOptionId?: string;
  selectedOptionLabel?: string;
  createdAt: string;
  decidedAt?: string;
}

const MAX_DECISION_CARDS = 80;

/**
 * Kettu-inspired Decision Cards store:
 * Renders 2–4 structured options with clear `then` consequences and 1.2s undo grace period
 * across both Desktop and Mobile /m.
 */
export class DecisionCardStore {
  private readonly filePath: string;
  private cards: DecisionCard[] = [];

  constructor(
    userDataDir: string,
    private readonly onChanged?: (cards: DecisionCard[]) => void
  ) {
    this.filePath = path.join(userDataDir, 'decision-cards.json');
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as { cards?: DecisionCard[] };
        if (Array.isArray(parsed.cards)) {
          this.cards = parsed.cards.slice(-MAX_DECISION_CARDS);
        }
      }
    } catch {
      this.cards = [];
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ cards: this.cards.slice(-MAX_DECISION_CARDS) }, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // ignore
    }
    this.onChanged?.(this.list());
  }

  list(filter?: { status?: DecisionCard['status']; threadId?: string; groupId?: string }): DecisionCard[] {
    return this.cards
      .filter((c) => {
        if (filter?.status && c.status !== filter.status) return false;
        if (filter?.threadId && c.threadId !== filter.threadId) return false;
        if (filter?.groupId && c.groupId !== filter.groupId) return false;
        return true;
      })
      .map((c) => ({ ...c, options: c.options.map((o) => ({ ...o })) }));
  }

  create(input: {
    preview?: string;
    title: string;
    prompt: string;
    source: 'muse' | 'group' | 'cli';
    threadId?: string;
    groupId?: string;
    options: Array<Omit<DecisionCardOption, 'id'> & { id?: string }>;
  }): DecisionCard {
    const cleanOpts = (input.options || [])
      .slice(0, 4)
      .filter((o) => (o.label || '').trim())
      .map((o, i) => ({
        id: (o.id || `opt-${i + 1}`).trim(),
        label: o.label.trim().slice(0, 80),
        summary: (o.summary || '').trim().slice(0, 260),
        then: (o.then || '按该方案继续推进').trim().slice(0, 200),
        badge: o.badge?.trim().slice(0, 24),
        pros: o.pros?.trim().slice(0, 140),
        cons: o.cons?.trim().slice(0, 140)
      }));

    if (cleanOpts.length < 2) {
      throw new Error('Decision Card 至少需要 2 个可选方案');
    }

    const card: DecisionCard = {
      id: `dec-${crypto.randomUUID().slice(0, 8)}`,
      title: (input.title || '请拍板方案').trim().slice(0, 100),
      prompt: (input.prompt || '').trim().slice(0, 500),
      preview: input.preview?.trim().slice(0,4000),
      source: input.source,
      threadId: input.threadId,
      groupId: input.groupId,
      status: 'pending',
      options: cleanOpts,
      createdAt: new Date().toISOString()
    };
    this.cards.push(card);
    if (this.cards.length > MAX_DECISION_CARDS) {
      this.cards = this.cards.slice(-MAX_DECISION_CARDS);
    }
    this.save();
    return { ...card, options: card.options.map((o) => ({ ...o })) };
  }

  decide(cardId: string, optionId: string): { card: DecisionCard; option: DecisionCardOption } | null {
    const idx = this.cards.findIndex((c) => c.id === cardId);
    if (idx < 0) return null;
    const card = this.cards[idx];
    const opt = card.options.find((o) => o.id === optionId);
    if (!opt) return null;
    const updated: DecisionCard = {
      ...card,
      status: 'decided',
      selectedOptionId: opt.id,
      selectedOptionLabel: opt.label,
      decidedAt: new Date().toISOString()
    };
    this.cards[idx] = updated;
    this.save();
    return { card: { ...updated }, option: { ...opt } };
  }

  dismiss(cardId: string): boolean {
    const idx = this.cards.findIndex((c) => c.id === cardId);
    if (idx < 0) return false;
    this.cards[idx] = { ...this.cards[idx], status: 'dismissed' };
    this.save();
    return true;
  }
}
