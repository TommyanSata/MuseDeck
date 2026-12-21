export type GroupDiscussionMode = 'mentions' | 'parallel' | 'sequential' | 'independent';
export type GroupStanceKind = 'propose' | 'agree' | 'disagree' | 'abstain';

export interface GroupStance {
  stance: GroupStanceKind;
  proposalId?: string;
  proposal?: string;
  summary?: string;
}

export interface GroupDiscussionSettings {
  groupId: string;
  mode: GroupDiscussionMode;
  memberOrder: string[];
  maxRounds: number;
  updatedAt: number;
}

export interface GroupTopicRecord {
  id: string;
  groupId: string;
  title: string;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface DiscussionParticipant {
  memberId: string;
  memberName: string;
  cliId: string;
}

export interface DiscussionProposal {
  id: string;
  memberId: string;
  memberName: string;
  text: string;
  turnId: string;
}

export interface DiscussionUserNote {
  id: string;
  text: string;
  createdAt: number;
}

export type DiscussionRunStatus = 'running' | 'pausing' | 'paused' | 'ending' | 'completed' | 'ended' | 'failed';
export type DiscussionOutcome = 'consensus' | 'different_views' | 'stopped' | 'participants_insufficient';
export type DiscussionTurnResult = 'answered' | 'failed' | 'cancelled' | 'interrupted' | 'no_reply';

export interface DiscussionTurnRecord {
  id: string;
  discussionId: string;
  seq: number;
  round: number;
  position: number;
  attempt: number;
  memberId: string;
  memberName: string;
  cliId: string;
  blind: boolean;
  seenProposalId?: string;
  taskId?: string;
  state: 'active' | 'settled';
  result?: DiscussionTurnResult;
  replyText?: string;
  stance?: GroupStance;
  acknowledged: boolean;
  createdAt: number;
  settledAt?: number;
}

export interface DiscussionRunRecord {
  id: string;
  groupId: string;
  topicId?: string;
  mode: 'sequential' | 'independent';
  topic: string;
  participants: DiscussionParticipant[];
  maxRounds: number;
  stage: 'blind' | 'discussion';
  round: number;
  status: DiscussionRunStatus;
  pauseReason?: string;
  outcome?: DiscussionOutcome;
  proposal?: DiscussionProposal;
  proposalSeq: number;
  notes: DiscussionUserNote[];
  summary?: string;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  turns?: DiscussionTurnRecord[];
}

export const GROUP_DISCUSSION_MIN_MEMBERS = 2;
export const GROUP_DISCUSSION_MAX_MEMBERS = 8;
export const GROUP_DISCUSSION_MAX_ROUNDS = 5;
export const GROUP_DISCUSSION_MAX_STEPS = 48;
export const GROUP_PROPOSAL_LIMIT = 4000;
export const GROUP_STANCE_SUMMARY_LIMIT = 500;
export const GROUP_REPLY_LIMIT = 24000;

export const DISCUSSION_MODE_LABELS: Record<GroupDiscussionMode, string> = {
  mentions: '普通 @ 群聊',
  parallel: '并行各自回答',
  sequential: '圆桌接力讨论',
  independent: '独立盲审评议'
};

export const STANCE_LABELS: Record<GroupStanceKind | 'none', string> = {
  propose: '提出提案',
  agree: '同意',
  disagree: '不同意',
  abstain: '弃权',
  none: '未表态'
};

type Fence = { marker: string; length: number };

function openingFence(line: string): (Fence & { control: boolean }) | undefined {
  const m = /^[ \t]*(`{3,}|~{3,})([^\r\n]*)\r?$/u.exec(line);
  if (!m || (m[1][0] === '`' && m[2].includes('`'))) return undefined;
  const info = m[2].trim();
  return {
    marker: m[1][0],
    length: m[1].length,
    control: /^(?:json[ \t]+)?group[_-]stance(?:[ \t]|$)/iu.test(info)
  };
}

function closesFence(line: string, fence: Fence): boolean {
  const m = /^[ \t]*(`{3,}|~{3,})[ \t]*\r?$/u.exec(line);
  return Boolean(m && m[1][0] === fence.marker && m[1].length >= fence.length);
}

/**
 * Splits a CLI discussion reply into clean visible text + extracted `group-stance` control blocks.
 * Directly modeled on TaroBird's `splitGroupDiscussionOutput`: ordinary fenced code blocks and
 * nested fences survive untouched, while internal control blocks are stripped from the user bubble.
 */
export function splitGroupDiscussionOutput(output: string): { text: string; stance?: GroupStance } {
  const raw = String(output || '');
  const visible: string[] = [];
  const controlBodies: string[] = [];
  let fence: (Fence & { control: boolean }) | undefined;
  let currentControl = '';

  const chunks = raw.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  for (const chunk of chunks) {
    const line = chunk.endsWith('\n') ? chunk.slice(0, -1) : chunk;
    if (fence) {
      if (closesFence(line, fence)) {
        if (fence.control) {
          controlBodies.push(currentControl);
          currentControl = '';
        } else {
          visible.push(chunk);
        }
        fence = undefined;
      } else if (fence.control) {
        currentControl += chunk;
      } else {
        visible.push(chunk);
      }
    } else {
      const next = openingFence(line);
      if (next) {
        fence = next;
        if (next.control) {
          currentControl = '';
        } else {
          visible.push(chunk);
        }
      } else {
        visible.push(chunk);
      }
    }
  }

  let parsedStance: GroupStance | undefined;
  for (let i = controlBodies.length - 1; i >= 0; i -= 1) {
    const candidate = parseStanceJson(controlBodies[i]);
    if (candidate) {
      parsedStance = candidate;
      break;
    }
  }

  return {
    text: controlBodies.length > 0 ? visible.join('').trim() : raw.trim(),
    stance: parsedStance
  };
}

export function parseStanceJson(body: string): GroupStance | undefined {
  const trimmed = String(body || '').trim();
  if (!trimmed) return undefined;
  try {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return undefined;
    const rawStance = String(obj.stance || '').trim().toLowerCase();
    if (!['propose', 'agree', 'disagree', 'abstain'].includes(rawStance)) return undefined;
    const stance = rawStance as GroupStanceKind;
    const proposalId = typeof obj.proposalId === 'string' && obj.proposalId.trim() ? obj.proposalId.trim().slice(0, 32) : undefined;
    const proposal = typeof obj.proposal === 'string' && obj.proposal.trim() ? obj.proposal.trim().slice(0, GROUP_PROPOSAL_LIMIT) : undefined;
    const summary = typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim().slice(0, GROUP_STANCE_SUMMARY_LIMIT) : undefined;
    if (stance === 'propose' && !proposal) return undefined;
    return { stance, proposalId, proposal, summary };
  } catch {
    return undefined;
  }
}

/**
 * Latest settled position per participant (never inferred from prose).
 * Blind Round-1 turns are withheld until the run enters `stage === 'discussion'`.
 */
export function latestDiscussionPositions(
  run: DiscussionRunRecord,
  turns: DiscussionTurnRecord[]
): Map<string, DiscussionTurnRecord> {
  const map = new Map<string, DiscussionTurnRecord>();
  for (const t of turns) {
    if (t.state !== 'settled' || t.result !== 'answered') continue;
    if (t.blind && run.stage === 'blind') continue;
    map.set(t.memberId, t);
  }
  return map;
}

/**
 * TaroBird consensus rule: agreement counts ONLY for the exact proposal ID frozen into
 * that participant's turn context (`seenProposalId`). A guessed or unseen blind-round ID never counts.
 */
export function participantAgreesWithProposal(
  turn: DiscussionTurnRecord | undefined,
  proposal: DiscussionProposal
): boolean {
  if (!turn?.stance) return false;
  if (turn.stance.stance === 'propose') {
    return turn.id === proposal.turnId;
  }
  return (
    turn.stance.stance === 'agree' &&
    turn.stance.proposalId === proposal.id &&
    turn.seenProposalId === proposal.id
  );
}

export function hasUnanimousConsensus(
  run: DiscussionRunRecord,
  turns: DiscussionTurnRecord[]
): boolean {
  if (!run.proposal || run.participants.length < GROUP_DISCUSSION_MIN_MEMBERS) return false;
  const positions = latestDiscussionPositions(run, turns);
  return run.participants.every((p) => participantAgreesWithProposal(positions.get(p.memberId), run.proposal!));
}

export function buildDiscussionTurnPrompt(params: {
  run: DiscussionRunRecord;
  speaker: DiscussionParticipant;
  round: number;
  blind: boolean;
  priorTurns: DiscussionTurnRecord[];
}): string {
  const { run, speaker, round, blind, priorTurns } = params;
  const header = blind
    ? [
        `【项目群独立盲审 · 第 1 轮（首轮互不可见）】`,
        `你是本轮盲审评委之一：**${speaker.memberName}**。`,
        `规则：请独立给出你的专业分析与明确方案建议。本轮为盲审隔离轮，其他成员的观点尚未公开，请勿编造或引用未见过的他人结论；严禁自行调用其他 CLI 或修改群设置。`
      ]
    : [
        `【项目群${run.mode === 'independent' ? '独立盲审 → 公开交锋' : '圆桌接力讨论'} · 第 ${round}/${run.maxRounds} 轮】`,
        `当前发言人：**${speaker.memberName}**。`,
        `规则：请结合下方其他成员已公开的观点、当前最新提案以及老板补充说明，直接回应分歧点并给出明确立场（同意现有提案 / 提出改进新提案 / 不同意并说明关键论据 / 弃权）。`
      ];

  const blocks: string[] = [header.join('\n'), `### 讨论议题\n${run.topic}`];

  if (!blind && run.proposal) {
    blocks.push(
      `### 当前最新提案（${run.proposal.id}，由 ${run.proposal.memberName} 提出）\n${run.proposal.text}`
    );
  }

  if (!blind && priorTurns.length > 0) {
    const visiblePrior = priorTurns
      .filter((t) => t.state === 'settled' && t.result === 'answered' && t.replyText)
      .slice(-12);
    if (visiblePrior.length > 0) {
      let budget = 32000;
      const lines: string[] = ['### 已公开的前序发言'];
      for (const t of visiblePrior) {
        const stanceLabel = t.stance ? STANCE_LABELS[t.stance.stance] : '未表态';
        const excerpt = (t.replyText || '').slice(0, Math.min(4000, Math.max(400, budget)));
        budget -= excerpt.length;
        lines.push(
          `#### [第 ${t.round} 轮 · ${t.memberName} · 立场：${stanceLabel}${t.stance?.proposalId ? ` (${t.stance.proposalId})` : ''}]\n${excerpt}`
        );
        if (budget <= 0) break;
      }
      blocks.push(lines.join('\n\n'));
    }
  }

  if (!blind && run.notes.length > 0) {
    const recentNotes = run.notes.slice(-10);
    blocks.push(
      `### 老板补充说明（务必纳入考量）\n${recentNotes.map((n, i) => `${i + 1}. ${n.text.slice(0, 1200)}`).join('\n')}`
    );
  }

  const stanceContract = blind
    ? [
        '### 必须附带的结构化立场块（放于回复末尾）',
        '请在你正常回答结束后，附加一段标准 `group-stance` JSON 块，便于系统客观统计提案与共识（用户聊天气泡会自动隐藏该代码块）：',
        '```group-stance',
        '{"stance":"propose","proposal":"用简洁清晰的条目概括你的核心方案","summary":"一句话核心立场"}',
        '```'
      ].join('\n')
    : [
        '### 必须附带的结构化立场块（放于回复末尾）',
        run.proposal
          ? `若你完全赞同当前提案 ${run.proposal.id}，请填 \`"stance":"agree","proposalId":"${run.proposal.id}"\`；若需修订或提出更优方案，请填 \`"stance":"propose","proposal":"完整新提案"\`；若反对，请填 \`"stance":"disagree","proposalId":"${run.proposal.id}"\`。`
          : '若尚无提案，请填 `"stance":"propose","proposal":"你的核心方案"`。',
        '```group-stance',
        run.proposal
          ? `{"stance":"agree","proposalId":"${run.proposal.id}","summary":"一句话说明同意或分歧核心"}`
          : '{"stance":"propose","proposal":"用简洁清晰的条目概括你的核心方案","summary":"一句话核心立场"}',
        '```'
      ].join('\n');

  blocks.push(stanceContract);
  return blocks.join('\n\n');
}

export function formatDiscussionSummary(
  run: DiscussionRunRecord,
  turns: DiscussionTurnRecord[]
): string {
  const outcomeTitle =
    run.outcome === 'consensus'
      ? `✅ 已达成一致共识（提案 ${run.proposal?.id || ''}）`
      : run.outcome === 'stopped'
        ? '🛑 讨论已由老板手动结束（保留已发言记录）'
        : run.outcome === 'participants_insufficient'
          ? '⚠️ 可用参与成员不足 2 人，讨论提前结束'
          : `⚖️ 已完成 ${run.round}/${run.maxRounds} 轮讨论，成员仍存在分歧（以下如实列出各自最终立场，待老板拍板）`;

  const positions = latestDiscussionPositions(run, turns);
  const memberLines = run.participants.map((p) => {
    const t = positions.get(p.memberId);
    const st = t?.stance;
    const label = st ? STANCE_LABELS[st.stance] : '未明确表态';
    const detail = st?.summary || (t?.replyText ? t.replyText.replace(/\s+/g, ' ').slice(0, 120) : '本轮无有效回复');
    return `- **${p.memberName}**：【${label}${st?.proposalId ? ` · ${st.proposalId}` : ''}】${detail}`;
  });

  const parts = [
    `### ${DISCUSSION_MODE_LABELS[run.mode]}结论简报`,
    outcomeTitle,
    run.proposal ? `\n**当前最新提案（${run.proposal.id} · 提出者 ${run.proposal.memberName}）**：\n${run.proposal.text.slice(0, 900)}` : '',
    `\n**各方最终立场**：\n${memberLines.join('\n')}`
  ].filter(Boolean);

  return parts.join('\n');
}
