import React, { useLayoutEffect, useRef } from 'react';

// Direct siblings opt in with data-glide. Hover temporarily overrides selection.
export function GlideHighlight({ hover = true }: { hover?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const host = el.parentElement!;
    const sync = () => {
      const find = (suffix: string) => host.querySelector<HTMLElement>(':scope > [data-glide]' + suffix);
      const target = (hover && find(':hover')) || find('[aria-pressed=true]');
      el.hidden = !target;
      if (!target) return;
      el.style.width = target.offsetWidth + 'px';
      el.style.height = target.offsetHeight + 'px';
      el.style.transform = `translate3d(${target.offsetLeft}px,${target.offsetTop}px,0)`;
    };
    const resize = new ResizeObserver(sync);
    for (const child of [host, ...Array.from(host.children)]) resize.observe(child);
    host.addEventListener('pointerover', sync);
    host.addEventListener('pointerleave', sync);
    sync();
    return () => {
      resize.disconnect();
      host.removeEventListener('pointerover', sync);
      host.removeEventListener('pointerleave', sync);
    };
  });
  return <span ref={ref} aria-hidden className="md-glide" />;
}
