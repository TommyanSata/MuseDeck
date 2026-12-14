import React, { useEffect, useState } from 'react';
import { Crown, Sparkles } from 'lucide-react';
import { CliBrandIcon } from './CliBrandIcon';
import { DetectedCli, MuseConfig, OrgMember } from '../types';

export function formatOrgMemberDisplay(m: Pick<OrgMember, 'nickname' | 'model' | 'kind'>): string {
  const nick = (m.nickname || '').trim() || '成员';
  if (m.kind === 'user' || m.kind === 'muse') return nick;
  const mod = (m.model || '').trim();
  if (!mod || nick.includes(mod)) return nick;
  return `${nick} · ${mod}`;
}

export interface ParsedChoiceQuestion {
  id: string;
  prompt: string;
  options: Array<{ key: string; label: string }>;
}

/**
 * Parses BOTH inline ("请选一个：A. ...；B. ...；C. ...") AND multiline ("A. ...\nB. ...")
 * A/B/C/D options cleanly while ignoring fenced code blocks and abbreviations like "A.I.".
 */
export function parseInlineAndMultilineOptions(rawText: string): ParsedChoiceQuestion[] {
  const text = (rawText || '').trim();
  if (!text) return [];
  const cleaned = text.replace(/```[\s\S]*?```/g, '\n');
  const results: ParsedChoiceQuestion[] = [];
  const lines = cleaned.split(/\r?\n/);

  let curPrompt = '';
  let curOpts: Array<{ key: string; label: string }> = [];

  const flush = () => {
    if (curOpts.length >= 2) {
      results.push({
        id: `q-${results.length + 1}`,
        prompt: curPrompt.trim() || '请选择',
        options: curOpts
      });
    }
    curOpts = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flush();
      continue;
    }

    // Inline option check (e.g., "预设怎么定，请选一个：A. ...；B. ...；C. ...")
    const inline = extractInlineOptions(line);
    if (inline) {
      flush();
      results.push({ id: `q-${results.length + 1}`, prompt: inline.prompt, options: inline.options });
      curPrompt = '';
      continue;
    }

    const m = line.match(/^(?:[-*•]\s*)?(?:\*{1,2}|【)?([A-F])(?:\*{1,2}|】)?\s*[\.、\)）：:]\s*(.+)$/);
    if (m) {
      const key = m[1].toUpperCase();
      const label = m[2].replace(/[；;。\s]+$/, '').trim();
      if (label && !/^[A-Z]\./.test(label)) {
        const expected = String.fromCharCode(65 + curOpts.length);
        if (key === expected || (curOpts.length === 0 && key === 'A')) {
          curOpts.push({ key, label });
          continue;
        }
      }
    }

    if (curOpts.length >= 2) flush();
    else curOpts = [];
    curPrompt = line;
  }
  flush();
  return results;
}

export function extractInlineOptions(
  line: string
): { prefix: string; prompt: string; options: Array<{ key: string; label: string }> } | null {
  const re = /(?:^|[\s：:；;，,（(])([A-F])\s*[\.、\)）]\s*/g;
  const matches: Array<{ key: string; markerStart: number; labelStart: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    const key = m[1].toUpperCase();
    const labelStart = m.index + m[0].length;
    if (/^[A-Z]\./.test(line.slice(labelStart))) continue;
    matches.push({ key, markerStart: m.index, labelStart });
  }
  if (matches.length < 2) return null;
  const startIdx = matches.findIndex((x) => x.key === 'A');
  if (startIdx < 0) return null;

  const seq = [matches[startIdx]];
  for (let i = startIdx + 1; i < matches.length; i++) {
    const expected = String.fromCharCode(65 + seq.length);
    if (matches[i].key === expected) seq.push(matches[i]);
    else if (matches[i].key === 'A') break;
  }
  if (seq.length < 2) return null;

  const prefix = line.slice(0, line.indexOf('A', seq[0].markerStart)).trimEnd();
  const prompt = prefix.replace(/[：:\s]+$/, '').trim();
  const options: Array<{ key: string; label: string }> = [];
  for (let i = 0; i < seq.length; i++) {
    const cur = seq[i];
    const next = seq[i + 1];
    const raw = next ? line.slice(cur.labelStart, next.markerStart) : line.slice(cur.labelStart);
    const label = raw.replace(/^[：:\s]+|[；;。\s]+$/g, '').trim();
    if (!label) return null;
    options.push({ key: cur.key, label });
  }
  return { prefix, prompt: prompt || '请选择一项', options };
}

interface OrgMemberAvatarProps {
  member?: OrgMember;
  muse?: MuseConfig;
  clis?: DetectedCli[];
  size?: 'xs' | 'sm' | 'md' | 'lg';
  showStatusDot?: boolean;
  onDoubleClick?: () => void;
  onClick?: () => void;
}

const SIZE_CLS = {
  xs: 'h-6 w-6 text-[10px]',
  sm: 'h-8 w-8 text-[11px]',
  md: 'h-9 w-9 text-[12px]',
  lg: 'h-11 w-11 text-[13px]'
};

const DOT_CLS = {
  xs: 'h-2 w-2',
  sm: 'h-2.5 w-2.5',
  md: 'h-2.5 w-2.5',
  lg: 'h-3 w-3'
};

export const OrgMemberAvatar: React.FC<OrgMemberAvatarProps> = ({
  member,
  muse,
  clis = [],
  size = 'sm',
  showStatusDot = true,
  onDoubleClick,
  onClick
}) => {
  const kind = member?.kind || 'cli';
  const status = member?.status || 'idle';
  const cliInfo = member?.cliId ? clis.find((c) => c.id === member.cliId) : undefined;
  const [museImgBroken, setMuseImgBroken] = useState(false);

  useEffect(() => {
    setMuseImgBroken(false);
  }, [muse?.avatarUrl, muse?.avatarKind]);

  const isBusy = status === 'busy';
  const dotColor =
    isBusy
      ? 'bg-red-500'
      : status === 'error'
        ? 'bg-rose-600'
        : 'bg-emerald-500';

  const tooltip = member
    ? `${formatOrgMemberDisplay(member)}（${isBusy ? '🔴 繁忙中' : '🟢 休闲待命'}）· 双击查看任务工作流与角色设置`
    : undefined;

  return (
    <div
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      title={tooltip}
      className={`relative shrink-0 rounded-full flex items-center justify-center font-semibold select-none transition-all duration-150 ${
        onDoubleClick || onClick ? 'cursor-pointer hover:scale-[1.05]' : ''
      } ${SIZE_CLS[size]} ${
        kind === 'user'
          ? 'bg-gradient-to-br from-[#27272a] to-[#09090b] text-white shadow-2xs ring-1 ring-black/10'
          : kind === 'muse'
            ? 'bg-white ring-1 ring-[#e2e5ec] text-[#475569] shadow-2xs overflow-visible'
            : 'bg-white ring-1 ring-[#e2e5ec] text-[#0f172a] shadow-2xs'
      }`}
    >
      {kind === 'muse' ? (
        <div className="h-full w-full overflow-hidden rounded-full flex items-center justify-center">
          {muse?.avatarUrl && !museImgBroken ? (
            muse.avatarKind === 'video' ? (
              <video
                src={muse.avatarUrl}
                autoPlay
                loop
                muted
                playsInline
                onError={() => setMuseImgBroken(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <img
                src={muse.avatarUrl}
                alt="Muse"
                onError={() => setMuseImgBroken(true)}
                className="h-full w-full object-cover"
              />
            )
          ) : (
            <Sparkles className="h-4 w-4 text-[#475569]" />
          )}
        </div>
      ) : kind === 'user' ? (
        <span>你</span>
      ) : member?.cliId ? (
        <CliBrandIcon
          cliId={member.cliId}
          avatarUrl={cliInfo?.config.avatarUrl}
          className={size === 'xs' ? 'h-4 w-4' : size === 'lg' ? 'h-7 w-7' : 'h-5 w-5'}
        />
      ) : (
        <div
          className="h-full w-full rounded-full flex items-center justify-center text-white"
          style={{ backgroundColor: member?.avatarColor || '#334155' }}
        >
          {(member?.nickname || '?').slice(0, 2)}
        </div>
      )}

      {member?.isDepartmentLead && (
        <span
          title="部门主管"
          className="absolute -top-1 -left-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-gradient-to-br from-amber-300 to-amber-500 text-[#18181b] ring-2 ring-white shadow-2xs"
        >
          <Crown className="h-2.5 w-2.5" />
        </span>
      )}

      {showStatusDot && kind !== 'user' && (
        <span className={`absolute -bottom-0.5 -right-0.5 flex items-center justify-center ${DOT_CLS[size]}`}>
          {isBusy && (
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
          )}
          <span className={`relative inline-flex h-full w-full rounded-full ring-2 ring-white ${dotColor}`} />
        </span>
      )}
    </div>
  );
};

interface OrgGroupMosaicAvatarProps {
  members: OrgMember[];
  muse?: MuseConfig;
  clis?: DetectedCli[];
  size?: 'sm' | 'md';
}

export const OrgGroupMosaicAvatar: React.FC<OrgGroupMosaicAvatarProps> = ({
  members,
  muse,
  clis = [],
  size = 'sm'
}) => {
  const tiles = members.slice(0, 4);
  const boxCls = size === 'sm' ? 'h-8 w-8 p-[2.5px] rounded-[10px]' : 'h-9 w-9 p-[3px] rounded-xl';
  const gridCls = tiles.length <= 2 ? 'grid-cols-2 grid-rows-1 items-center' : 'grid-cols-2 grid-rows-2';
  const [mosaicMuseBroken, setMosaicMuseBroken] = useState(false);

  useEffect(() => {
    setMosaicMuseBroken(false);
  }, [muse?.avatarUrl, muse?.avatarKind]);

  return (
    <div
      className={`${boxCls} ${gridCls} grid shrink-0 gap-[2px] overflow-hidden bg-[#e8ecf2] ring-1 ring-black/[0.06] shadow-2xs`}
    >
      {tiles.map((m) => (
        <div
          key={m.id}
          className="flex h-full w-full items-center justify-center overflow-hidden rounded-[4px] bg-white"
          style={
            m.kind === 'user'
              ? { background: 'linear-gradient(135deg, #27272a, #09090b)', color: '#fff' }
              : m.kind === 'cli' && !m.cliId
                ? { backgroundColor: m.avatarColor || '#334155', color: '#fff' }
                : undefined
          }
        >
          {m.kind === 'user' ? (
            <span className="text-[7.5px] font-bold leading-none">你</span>
          ) : m.kind === 'muse' ? (
            muse?.avatarUrl && !mosaicMuseBroken ? (
              muse.avatarKind === 'video' ? (
                <video
                  src={muse.avatarUrl}
                  autoPlay
                  loop
                  muted
                  playsInline
                  onError={() => setMosaicMuseBroken(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <img
                  src={muse.avatarUrl}
                  alt="M"
                  onError={() => setMosaicMuseBroken(true)}
                  className="h-full w-full object-cover"
                />
              )
            ) : (
              <span className="text-[7.5px] font-bold text-[#0f172a]">M</span>
            )
          ) : m.cliId ? (
            <CliBrandIcon
              cliId={m.cliId}
              avatarUrl={clis.find((c) => c.id === m.cliId)?.config.avatarUrl}
              className={tiles.length <= 2 ? 'h-3.5 w-3.5' : 'h-3 w-3'}
            />
          ) : (
            <span className="text-[7.5px] font-bold leading-none">{m.nickname.slice(0, 1)}</span>
          )}
        </div>
      ))}
    </div>
  );
};
