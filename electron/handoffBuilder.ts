import { AggregatedMessage, OrgChatMessage } from './store';

export interface PortableHandoffInput {
  groupName?: string;
  targetMemberName: string;
  targetCliId: string;
  newPrompt: string;
  groupMessages?: OrgChatMessage[];
  projectMessages?: AggregatedMessage[];
  /** Token budget for historical context (default 16000, clamped to 1024..64000 like T3 Code) */
  maxHistoryTokens?: number;
}

export interface PortableHandoffResult {
  prefix: string;
  includedTurns: number;
  omittedTurns: number;
  estimatedTokens: number;
}

/**
 * Conservative token estimator: handles mixed CJK + ASCII safely without needing a heavy tokenizer.
 * CJK chars ~1.3 tokens, ASCII ~0.35 tokens.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
  }
  const nonCjk = text.length - cjk;
  return Math.ceil(cjk * 1.35 + nonCjk * 0.35);
}

interface TurnEntry {
  id: string;
  speaker: string;
  role: 'goal' | 'turn' | 'partial';
  text: string;
  createdAt: string;
}

/**
 * Inspired by T3 Code's Portable Handoffs (`docs/user/portable-handoffs.md`):
 * When switching providers/models or handing off a project across CLI employees,
 * packs a token-budgeted selection of conversation history:
 * - Always keeps the original goal + most recent turns (including interrupted partial work)
 * - NEVER truncates the new user prompt
 * - References omitted turn count/IDs so the agent knows full logs live in `.musedeck/handoffs/`
 */
export function buildPortableHandoff(input: PortableHandoffInput): PortableHandoffResult {
  const cap = Math.max(1024, Math.min(64000, input.maxHistoryTokens || 16000));
  const promptTokens = estimateTokens(input.newPrompt);
  // Reserve headroom so history + newPrompt stays well under model limits
  const effectiveBudget = Math.max(1024, cap - Math.min(Math.floor(cap * 0.3), promptTokens));

  const turns: TurnEntry[] = [];

  for (const m of input.groupMessages || []) {
    if (m.kind === 'system' || m.kind === 'ack') continue;
    const text = (m.content || '').trim();
    if (!text) continue;
    turns.push({
      id: m.id,
      speaker: m.senderName || m.senderKind,
      role: 'turn',
      text: text.length > 2600 ? `${text.slice(0, 1500)}\n...（略）...\n${text.slice(-900)}` : text,
      createdAt: m.createdAt
    });
  }

  for (const pm of input.projectMessages || []) {
    if (pm.agentId === input.targetCliId) continue; // Focus on cross-agent context
    const text = (pm.content || '').trim();
    if (!text || text.startsWith('正在启动本地 CLI 进程')) continue;
    const isPartial = pm.status === 'cancelled' || pm.status === 'error';
    turns.push({
      id: pm.id,
      speaker: `${pm.agentId || pm.source}${pm.model ? ` (${pm.model})` : ''}${isPartial ? ' [未完成/中断]' : ''}`,
      role: isPartial ? 'partial' : 'turn',
      text:
        (text.length > 2200 ? `${text.slice(0, 1200)}\n...（略）...\n${text.slice(-800)}` : text) +
        (pm.diffStat ? `\n[Diff Stat]\n${pm.diffStat.slice(0, 500)}` : ''),
      createdAt: pm.createdAt
    });
  }

  if (turns.length === 0) {
    return { prefix: '', includedTurns: 0, omittedTurns: 0, estimatedTokens: 0 };
  }

  turns.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  // Deduplicate near-identical entries
  const deduped: TurnEntry[] = [];
  const seenSig = new Set<string>();
  for (const t of turns) {
    const sig = `${t.speaker}|${t.text.slice(0, 80)}`;
    if (!seenSig.has(sig)) {
      seenSig.add(sig);
      deduped.push(t);
    }
  }

  // Always prioritize the original goal (first turn) + newest turns from the tail
  const selectedIndices = new Set<number>();
  let usedTokens = 0;

  const first = deduped[0];
  const firstTokens = estimateTokens(first.text) + 24;
  if (firstTokens <= effectiveBudget) {
    selectedIndices.add(0);
    usedTokens += firstTokens;
  }

  for (let i = deduped.length - 1; i >= 1; i--) {
    const t = deduped[i];
    const cost = estimateTokens(t.text) + 24;
    if (usedTokens + cost > effectiveBudget) break;
    selectedIndices.add(i);
    usedTokens += cost;
  }

  const ordered = Array.from(selectedIndices)
    .sort((a, b) => a - b)
    .map((idx) => deduped[idx]);
  const omittedTurns = deduped.length - ordered.length;

  const lines: string[] = [
    `【跨 Agent 便携上下文交接（Portable Handoff · 预算 ~${usedTokens} tokens）】`,
    `你正在接力「${input.groupName || '当前项目'}」的协作上下文，请先吸收以下前序成员关键记录（当前最新指令在文末，保持完整无截断）：`,
    ''
  ];

  for (const item of ordered) {
    lines.push(`- **${item.speaker}** (${new Date(item.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}):`);
    lines.push(item.text);
    lines.push('');
  }

  if (omittedTurns > 0) {
    lines.push(
      `> 注：为控制上下文窗口，已省略中间 ${omittedTurns} 条较早记录；完整历史交接报告保存在 \`.musedeck/handoffs/\`，如有需要可按需读取。`
    );
    lines.push('');
  }

  return {
    prefix: lines.join('\n'),
    includedTurns: ordered.length,
    omittedTurns,
    estimatedTokens: usedTokens
  };
}
