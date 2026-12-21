import React from 'react';

export type Signal = { waiting?: number; error?: number; running?: number; unread?: number };
export function SessionIndicator({ signals }: { signals: Signal[] }) {
  const counts = (['waiting', 'error', 'running', 'unread'] as const).map((key) =>
    signals.reduce((sum, signal) => sum + (signal[key] || 0), 0)
  );
  const index = counts.findIndex(Boolean);
  const title = counts
    .map((n, i) => (n ? ['待处理', '异常', '运行中', '未读'][i] + ' ' + n : ''))
    .filter(Boolean)
    .join(' · ');
  return (
    <span className="md-signal" title={title} aria-label={title}>
      {index >= 0 && (
        <span className={['waiting', 'error', 'running', 'unread'][index]}>
          {index === 0 && (counts[0] > 9 ? '9+' : counts[0])}
        </span>
      )}
    </span>
  );
}
