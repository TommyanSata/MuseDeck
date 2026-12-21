import React, { useRef, useState } from 'react';

const storage = 'musedeck:pane-ratios:';
export function usePaneRatios(count: number) {
  const [saved, setSaved] = useState<Record<number, number[]>>(() => {
    const result: Record<number, number[]> = {};
    for (let n = 2; n <= 4; n++) {
      try {
        const value = JSON.parse(localStorage.getItem(storage + n) || 'null');
        if (
          Array.isArray(value) &&
          value.length === n &&
          value.every((v) => Number.isFinite(v) && v > 0 && v <= 1) &&
          Math.abs(value.reduce((a, b) => a + b, 0) - 1) < 0.001
        )
          result[n] = value;
      } catch {
        /* corrupted or disabled storage */
      }
    }
    return result;
  });
  const equal = Array(count).fill(1 / count) as number[];
  const widths = saved[count] || equal;
  const commit = (values: number[], persist: boolean) => {
    setSaved((prev) => ({ ...prev, [count]: values }));
    if (persist)
      try {
        localStorage.setItem(storage + count, JSON.stringify(values));
      } catch {
        /* session only */
      }
  };
  return { widths, commit, reset: () => commit(equal, true) };
}
export function PaneDivider({ layout, index }: { layout: ReturnType<typeof usePaneRatios>; index: number }) {
  const drag = useRef<{ start: number; total: number; base: number[]; next: number[] } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="调整窗格宽度"
      title="拖动调整窗格宽度，双击均分"
      className="pane-divider md-no-drag"
      onDoubleClick={layout.reset}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const host = e.currentTarget.parentElement!;
        const total = host.clientWidth - 8 * (layout.widths.length - 1);
        if (total <= 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { start: e.clientX, total, base: layout.widths, next: layout.widths };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const combined = d.base[index] + d.base[index + 1];
        const min = Math.min(240 / d.total, combined * 0.35);
        const left = Math.max(min, Math.min(combined - min, d.base[index] + (e.clientX - d.start) / d.total));
        d.next = d.base.slice();
        d.next[index] = left;
        d.next[index + 1] = combined - left;
        layout.commit(d.next, false);
      }}
      onLostPointerCapture={() => {
        if (drag.current) layout.commit(drag.current.next, true);
        drag.current = null;
      }}
    />
  );
}
