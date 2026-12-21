import React, { useState, useRef } from 'react';
import { Copy, Check } from 'lucide-react';
import type { MuseChatMessage, MuseChatAction } from '../types';
import { extractInlineOptions } from './OrgAvatar';
import { cleanMuseReply, isMuseImageOpenLabel, stripMuseImageOpenPrefix } from '../../electron/museReply';

function renderInlineRich(text: string): React.ReactNode[] {
  const tokens = text.split(
    /(\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|\*\*[^*\n]+\*\*|`[^`\n]+`|https?:\/\/[^\s)）》」】]+)/g
  );
  return tokens.map((tok, idx) => {
    if (!tok) return null;
    if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-inherit">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
      return (
        <code key={idx} className="rounded-md bg-black/[0.06] px-1.5 py-0.5 font-mono text-[12px] text-[#18181b]">
          {tok.slice(1, -1)}
        </code>
      );
    }
    const link = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/i);
    const url = link?.[2] || tok;
    if (/^https?:\/\//i.test(url)) {
      return (
        <button
          key={idx}
          type="button"
          onClick={() =>
            window.fmc?.openExternal
              ? void window.fmc.openExternal(url)
              : window.open(url, '_blank', 'noopener,noreferrer')
          }
          className="inline break-all text-sky-600 underline decoration-sky-300 underline-offset-2 hover:text-sky-700"
        >
          {link?.[1] || tok}
        </button>
      );
    }
    return <React.Fragment key={idx}>{tok}</React.Fragment>;
  });
}

export const ChatRichBody: React.FC<{
  text: string;
  isUser?: boolean;
}> = ({ text, isUser = false }) => {
  const [copiedBlock, setCopiedBlock] = useState<number | null>(null);

  if (isUser) {
    return <div data-selectable className="prose-body whitespace-pre-wrap break-words">{text}</div>;
  }

  // Split by fenced code blocks ```lang ... ```
  const segments = text.split(/(```[\s\S]*?```)/g);

  return (
    <div data-selectable className="prose-body min-w-0 max-w-full space-y-2.5 [overflow-wrap:anywhere]">
      {segments.map((seg, sIdx) => {
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const inner = seg.slice(3, -3);
          const firstNewline = inner.indexOf('\n');
          const lang = firstNewline >= 0 && firstNewline < 24 ? inner.slice(0, firstNewline).trim() : '';
          const code = firstNewline >= 0 ? inner.slice(firstNewline + 1) : inner;
          return (
            <div
              key={sIdx}
              className="turn-code overflow-hidden rounded-xl"
            >
              <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--bg-subtle)] px-3 py-1.5 text-[11px] text-[var(--muted)]">
                <span className="font-mono">{lang || 'code'}</span>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(code.replace(/\n$/, ''));
                    setCopiedBlock(sIdx);
                    setTimeout(() => setCopiedBlock(null), 1600);
                  }}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--ink)]"
                >
                  {copiedBlock === sIdx ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      复制代码
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-[var(--ink)]">
                <code>{code.replace(/\n$/, '')}</code>
              </pre>
            </div>
          );
        }

        const lines = seg.split('\n');
        const blocks: React.ReactNode[] = [];
        let idx = 0;

        while (idx < lines.length) {
          const rawLine = lines[idx];
          const trimmed = rawLine.trim();

          if (!trimmed) {
            idx++;
            continue;
          }

          // Heading
          const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
          if (hMatch) {
            const level = hMatch[1].length;
            blocks.push(
              <div
                key={`h-${idx}`}
                className={
                  level === 1
                    ? 'pt-1 text-[15px] font-bold text-[#111827]'
                    : level === 2
                      ? 'pt-1 text-[14px] font-semibold text-[#111827]'
                      : 'pt-0.5 text-[13.5px] font-semibold text-[#18181b]'
                }
              >
                {renderInlineRich(hMatch[2])}
              </div>
            );
            idx++;
            continue;
          }

          if (trimmed.includes('|') && /^\s*\|?\s*:?-{3,}:?\s*\|/.test(lines[idx + 1] || '')) {
            const splitRow = (line: string) =>
              line
                .trim()
                .replace(/^\||\|$/g, '')
                .split('|')
                .map((c) => c.trim());
            const heading = splitRow(trimmed);
            idx += 2;
            const rows: string[][] = [];
            while (idx < lines.length && lines[idx].includes('|')) rows.push(splitRow(lines[idx++]));
            blocks.push(
              <div key={'tbl' + idx} className="max-w-full overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-left text-[13px]">
                  <thead className="bg-slate-50">
                    <tr>
                      {heading.map((h, i) => (
                        <th key={i} className="whitespace-nowrap px-3 py-2">
                          {renderInlineRich(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={i} className="border-t border-slate-100">
                        {r.map((c, j) => (
                          <td key={j} className="min-w-[5rem] px-3 py-2 align-top">
                            {renderInlineRich(c)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
            continue;
          }

          // Blockquote
          if (trimmed.startsWith('> ')) {
            blocks.push(
              <blockquote key={`q-${idx}`} className="border-l-2 border-[#d4d4d8] pl-3 text-[13px] text-[#52525b]">
                {renderInlineRich(trimmed.slice(2))}
              </blockquote>
            );
            idx++;
            continue;
          }

          // Bullet list item
          const ulMatch = trimmed.match(/^[-*•·]\s+(.+)$/);
          if (ulMatch) {
            blocks.push(
              <div key={`ul-${idx}`} className="flex items-start gap-2 pl-1">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#71717a]" />
                <span className="min-w-0 flex-1">{renderInlineRich(ulMatch[1])}</span>
              </div>
            );
            idx++;
            continue;
          }

          // Numbered list item
          const olMatch = trimmed.match(/^(\d+)[.)、]\s+(.+)$/);
          if (olMatch) {
            blocks.push(
              <div key={`ol-${idx}`} className="flex items-start gap-2 pl-0.5">
                <span className="shrink-0 font-mono text-[12px] font-semibold text-[#52525b]">{olMatch[1]}.</span>
                <span className="min-w-0 flex-1">{renderInlineRich(olMatch[2])}</span>
              </div>
            );
            idx++;
            continue;
          }

          // Normal paragraph
          blocks.push(
            <p key={`p-${idx}`} className="whitespace-pre-wrap break-words">
              {renderInlineRich(rawLine)}
            </p>
          );
          idx++;
        }

        return blocks.length > 0 ? (
          <div key={sIdx} className="space-y-1.5">
            {blocks}
          </div>
        ) : null;
      })}
    </div>
  );
};

type ControlsProps = {
  actions: MuseChatAction[];
  click: (id: string) => Promise<{ ok?: boolean; message?: string }>;
  media?: (src: string) => string;
  onPreviewImage?: (img: { src: string; alt?: string }) => void;
  send: (value: string) => unknown;
};
export function ReplyControls({ actions, click, media = (x) => x, onPreviewImage, send }: ControlsProps) {
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const options = actions.filter((a) => a.kind === 'checkbox' || a.kind === 'radio');
  const buttons = actions.filter((a) => !options.includes(a));
  async function run(a: MuseChatAction) {
    if (a.thumb && onPreviewImage && isMuseImageOpenLabel(a.label)) {
      onPreviewImage({ src: media(a.thumb), alt: stripMuseImageOpenPrefix(a.label) || undefined });
      return;
    }
    if (a.disabled || lock.current) return;
    lock.current = true;
    setPending(a.id);
    setError('');
    try {
      if (/^api-opt-\d+$/.test(a.id)) {
        await send(a.label);
        return;
      }
      const result = await click(a.id);
      if (!result.ok) setError(result.message || '选项已失效，请刷新对话');
    } catch {
      setError('未能核对网页状态，请刷新后再操作。');
    } finally {
      setPending('');
      lock.current = false;
    }
  }
  return (
    <div className="mt-2 min-w-0 space-y-2">
      {options.length > 0 && (
        <fieldset className="min-w-0 space-y-1.5">
          <legend className="mb-1 text-xs text-slate-500">
            {options.every((a) => a.disabled)
              ? '历史选择 · 不可操作'
              : options.some((a) => a.kind === 'checkbox')
                ? '可多选 · 同步到 Muse 网页'
                : '单选 · 同步到 Muse 网页'}
          </legend>
          {options.map((a) => (
            <button
              key={a.id}
              type="button"
              role={a.kind}
              aria-checked={a.checked}
              disabled={!!pending || a.disabled}
              onClick={() => void run(a)}
              className={
                'flex w-full items-center gap-2.5 rounded-xl border p-2.5 text-left text-sm disabled:opacity-65 ' +
                (a.checked
                  ? 'border-indigo-400 bg-indigo-50 text-indigo-700'
                  : 'border-slate-200 bg-white text-slate-900')
              }
            >
              <span
                className={
                  'flex h-4 w-4 shrink-0 items-center justify-center border ' +
                  (a.kind === 'radio' ? 'rounded-full ' : 'rounded ') +
                  (a.checked ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300')
                }
              >
                {a.checked && <Check size={12} />}
              </span>
              <span className="min-w-0 [overflow-wrap:anywhere]">{a.label}</span>
            </button>
          ))}
        </fieldset>
      )}
      {buttons.length > 0 && (
        <div className={buttons.some((a) => a.thumb) ? 'grid grid-cols-2 gap-2' : 'flex flex-wrap gap-2'}>
          {buttons.map((a) => (
            <button
              key={a.id}
              type="button"
              data-tone={a.kind === 'danger' ? 'danger' : undefined}
              disabled={
                !(a.thumb && onPreviewImage && isMuseImageOpenLabel(a.label)) && (!!pending || a.disabled)
              }
              onClick={() => void run(a)}
              className={
                'min-w-0 overflow-hidden rounded-xl border px-3 py-2 text-left text-sm disabled:opacity-50 [overflow-wrap:anywhere] ' +
                (a.kind === 'approve'
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : a.kind === 'danger'
                    ? 'border-red-200 text-red-600'
                    : 'border-slate-200 bg-white text-slate-900 hover:bg-indigo-50')
              }
            >
              {a.thumb && (
                <img src={media(a.thumb)} alt="" className="mb-2 max-h-32 w-full rounded-lg object-contain" />
              )}
              {pending === a.id ? '正在同步…' : a.label}
            </button>
          ))}
        </div>
      )}
      {error && (
        <div role="alert" className="text-xs text-red-600">
          {error}
        </div>
      )}
    </div>
  );
}
type Question = { prompt: string; multiple: boolean; options: { key: string; label: string }[] };
// Extract and remove only the exact lines that became controls. A question's
// selection mode is local to its prompt, never inherited from the entire turn.
function parseQuestionBody(text: string, questions: Question[]) {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  const letter = /^(?:[-*•]\s*)?(?:\*{1,2}|【)?([A-F])(?:\*{1,2}|】)?\s*[.、)）：:]\s*(.+)$/;
  const box = /^(?:[-*]\s*)?(?:\[\s?\]|☐|□)\s*(.+)$/;
  let prompt = '';
  const promptLines = new Set<number>();
  let fence = '';
  const initial = questions.length;
  function add(options: Question['options'], boxes = false) {
    const multiple =
      !/单选|只选一|仅选一|select one|single choice/i.test(prompt) &&
      (boxes || /多选|可选多项|可选多个|选取多项|select (?:all|multiple)|choose (?:all|multiple)/i.test(prompt));
    if (prompt && !/[`*\[\]|]/.test(prompt) && prompt.length < 90) {
      let index = kept.length - 1;
      while (index >= 0 && !kept[index].trim()) index--;
      if (index >= 0) promptLines.add(index);
    }
    const title = prompt.replace(/[（(]\s*(?:可多选|多选|单选)\s*[）)]\s*[：:]?$/, '').trim();
    questions.push({ prompt: title || '请选择', multiple, options });
    prompt = '';
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (fence || /^(?:```|~~~)/.test(line)) {
      if (!fence) fence = line.slice(0, 3);
      else if (line.startsWith(fence)) fence = '';
      kept.push(lines[i]);
      prompt = '';
      continue;
    }
    if (!line || line.startsWith('|')) {
      if (line) prompt = '';
      kept.push(lines[i]);
      continue;
    }
    const inline = extractInlineOptions(line);
    if (inline) {
      if (inline.prefix) {
        prompt = inline.prompt;
        kept.push(inline.prefix);
      }
      add(inline.options);
      continue;
    }
    const boxes = box.test(line) && /选|勾|需要哪些|choose|select/i.test(prompt);
    if (boxes || line.match(letter)?.[1] === 'A') {
      const options: Question['options'] = [];
      let end = i;
      for (let j = i; j < lines.length; j++) {
        const value = lines[j].trim();
        if (!value) continue;
        const match = value.match(boxes ? box : letter);
        if (!match || (!boxes && match[1] !== String.fromCharCode(65 + options.length))) break;
        const label = match[boxes ? 1 : 2].replace(/[；;。\s]+$/, '').trim();
        if (!label || (!boxes && /^[A-Z]\./.test(label))) break;
        options.push({ key: boxes ? String(options.length + 1) : match[1], label });
        end = j;
      }
      if (options.length >= 2) {
        add(options, boxes);
        i = end;
        continue;
      }
    }
    kept.push(lines[i]);
    prompt = line;
  }
  if (initial === questions.length) return text;
  // With several prompts the fieldset legends already display each prompt.
  return kept
    .filter((_, i) => questions.length - initial === 1 || !promptLines.has(i))
    .join('\n')
    .trim();
}

export function isCardReply(m: MuseChatMessage) {
  return (
    m.role === 'muse' &&
    Boolean(m.mdCard || m.spaceCard || m.podcastCard) &&
    !m.actions?.length &&
    !m.images?.length &&
    !m.videos?.length &&
    !m.audios?.length &&
    !m.links?.length
  );
}

export function prepareTurn(raw: MuseChatMessage[]) {
  const messages = raw.map(cleanMuseReply);
  const lastUser = messages.reduce((n, m, i) => (m.role === 'user' ? i : n), -1);
  const questions: Question[] = [];
  const body = messages.map((m, i) => {
    if (i <= lastUser || !m.text || m.actions?.length) return m.text;
    return parseQuestionBody(m.text, questions);
  });
  return { messages, body, questions, key: JSON.stringify([lastUser, messages[lastUser]?.text, questions]) };
}
export function TextQuestions({
  desktop = false,
  questions,
  busy,
  send,
}: {
  desktop?: boolean;
  questions: Question[];
  busy: boolean;
  send: (s: string) => unknown;
}) {
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  if (!questions.length) return null;
  const count = Object.values(picked).flat().length;
  const submit = () => {
    const parts = questions.flatMap((q, i) => {
      const choices = q.options
        .filter((o) => picked[i]?.includes(o.key))
        .map((o) => o.key + '（' + o.label + '）');
      return choices.length ? [(questions.length > 1 ? q.prompt + ' → ' : '') + '选 ' + choices.join('、')] : [];
    });
    if (parts.length && !busy) void send(parts.join('\n'));
  };
  return (
    <div
      data-reply-questions=""
      className={
        'min-w-0 space-y-3 rounded-2xl border border-indigo-100 bg-white p-3 text-sm text-slate-900 [overflow-wrap:anywhere] ' +
        (desktop ? 'ml-[42px] max-w-[calc(90%-38px)]' : 'ml-[50px] max-w-[82%]')
      }
      onKeyDown={(e) => {
        if (desktop && e.ctrlKey && e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          submit();
        }
      }}
    >
      {questions.map((q, i) => (
        <fieldset key={i} className="min-w-0 space-y-1.5">
          <legend className="mb-1 font-medium">
            {questions.length > 1 ? (q.prompt !== '请选择' ? q.prompt : '第 ' + (i + 1) + ' 题') : '请选择'}
            <span className="ml-2 text-xs font-normal text-indigo-600">{q.multiple ? '可多选' : '单选'}</span>
          </legend>
          {q.options.map((o) => {
            const selected = picked[i]?.includes(o.key) || false;
            return (
              <label
                key={o.key}
                className={
                  'flex cursor-pointer items-start gap-2 rounded-xl border px-3 py-2 ' +
                  (selected ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-200')
                }
              >
                <input
                  type={q.multiple ? 'checkbox' : 'radio'}
                  name={'reply-' + i}
                  className="mt-1 shrink-0 accent-indigo-600"
                  checked={selected}
                  disabled={busy}
                  onChange={() =>
                    setPicked((prev) => ({
                      ...prev,
                      [i]: !q.multiple
                        ? [o.key]
                        : selected
                          ? prev[i].filter((k) => k !== o.key)
                          : [...(prev[i] || []), o.key],
                    }))
                  }
                />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {o.key} · {o.label}
                </span>
              </label>
            );
          })}
        </fieldset>
      ))}
      <button
        type="button"
        disabled={!count || busy}
        className="rounded-xl bg-indigo-600 px-4 py-2 text-white disabled:opacity-50"
        onClick={submit}
      >
        发送选择{count ? ' · ' + count : ''}
      </button>
      {desktop && <span className="ml-3 text-xs text-slate-500">Ctrl + Enter 发送</span>}
    </div>
  );
}
