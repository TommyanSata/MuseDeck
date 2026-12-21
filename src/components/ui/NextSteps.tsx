import React from 'react';

// Only a trailing comment outside a matching Markdown fence is metadata.
export function splitNext(text: string) {
  const plain = { body: text, suggestions: [] as string[] };
  const start = text.lastIndexOf('<!--muse-next:');
  if (
    start < 0 ||
    !text.trimEnd().endsWith('-->') ||
    text.indexOf('-->', start) !== text.trimEnd().length - 3
  )
    return plain;
  let fence = '';
  for (const line of text.slice(0, start).split(/\r?\n/)) {
    const token = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!token) continue;
    if (!fence) fence = token[1];
    else if (token[1][0] === fence[0] && token[1].length >= fence.length && !token[2].trim()) fence = '';
  }
  if (fence) return plain;
  const raw = text.slice(start + '<!--muse-next:'.length, text.lastIndexOf('-->')).trim();
  let values: unknown = raw.split(/[|｜;；\n]/);
  try {
    values = JSON.parse(raw);
  } catch {
    /* plain list */
  }
  const suggestions = (Array.isArray(values) ? values : [values])
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter((v) => v.length > 0 && v.length <= 180)
    .slice(0, 3);
  return { body: text.slice(0, start).trimEnd(), suggestions };
}

export function NextSteps({
  suggestions,
  context,
  fill
}: {
  suggestions: string[];
  context: string;
  fill: (text: string) => void;
}) {
  const defaults = /失败|阻塞|报错|中断|blocked|error/i.test(context)
    ? ['分析失败原因', '给出修复方案']
    : /diff|改动|代码|验收|needs_review/i.test(context)
      ? ['检查本次改动', '补充回归测试']
      : ['总结关键结论', '列出下一步行动'];
  const choices = [...new Set([...suggestions, ...defaults])].slice(0, Math.max(2, suggestions.length));
  return (
    <div className="next-steps">
      {choices.map((text) => (
        <button type="button" key={text} title={'填入输入框 · ' + text} onClick={() => fill(text)}>
          {text}
        </button>
      ))}
    </div>
  );
}
