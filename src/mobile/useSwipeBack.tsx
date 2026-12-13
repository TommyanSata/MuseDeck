import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft } from 'lucide-react';

interface SwipeBackState {
  active: boolean;
  progress: number; // 0..1
  ready: boolean;
  y: number;
}

/**
 * Enables silky iOS/WeChat-style left-edge swipe-right back gesture across the mobile shell.
 * Only activates when the touch starts within 36px of the left screen edge and moves predominantly right,
 * so horizontal scroll containers (member strips, code blocks) are never interfered with.
 */
export function useSwipeBack(enabled: boolean, onBack: () => boolean | void): SwipeBackState {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const [state, setState] = useState<SwipeBackState>({
    active: false,
    progress: 0,
    ready: false,
    y: 260
  });

  useEffect(() => {
    let tracking = false;
    let decided = false;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let lastDx = 0;

    const reset = () => {
      tracking = false;
      decided = false;
      lastDx = 0;
      setState((prev) => (prev.active ? { active: false, progress: 0, ready: false, y: prev.y } : prev));
    };

    const onTouchStart = (e: TouchEvent) => {
      if (!enabledRef.current || e.touches.length !== 1) return;
      const t = e.touches[0];
      // Strict left-edge activation zone (<= 38px) so inner horizontal strips never conflict
      if (t.clientX > 38) return;
      tracking = true;
      decided = false;
      startX = t.clientX;
      startY = t.clientY;
      startTime = Date.now();
      lastDx = 0;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!tracking || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;

      if (!decided) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        // Must be clearly rightward (dx > 0 and slope gentler than ~34 deg)
        if (dx <= 0 || dx < Math.abs(dy) * 1.45) {
          reset();
          return;
        }
        decided = true;
      }

      if (dx <= 0) {
        setState((prev) => ({ ...prev, active: false, progress: 0, ready: false }));
        return;
      }

      lastDx = dx;
      const progress = Math.min(1, dx / 76);
      setState({
        active: true,
        progress,
        ready: dx >= 68,
        y: Math.max(96, Math.min(window.innerHeight - 96, t.clientY))
      });
    };

    const onTouchEnd = () => {
      if (!tracking) return;
      const dt = Math.max(1, Date.now() - startTime);
      const velocity = lastDx / dt; // px/ms
      const shouldTrigger = decided && (lastDx >= 68 || (lastDx >= 44 && velocity >= 0.35));
      reset();
      if (shouldTrigger) {
        try {
          navigator.vibrate?.(15);
        } catch {
          // ignore
        }
        onBackRef.current();
      }
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', reset, { passive: true });

    return () => {
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', reset);
    };
  }, []);

  return state;
}

export const SwipeBackIndicator: React.FC<{ state: SwipeBackState }> = ({ state }) => {
  if (!state.active || state.progress <= 0.05) return null;
  const translateX = Math.round(-28 + state.progress * 38);
  return (
    <div
      className="pointer-events-none fixed left-0 z-[80] flex items-center"
      style={{
        top: state.y - 22,
        transform: `translateX(${translateX}px)`,
        opacity: Math.min(1, state.progress * 1.35)
      }}
    >
      <div
        className={`flex h-11 items-center gap-0.5 rounded-r-full pl-2 pr-3 shadow-lg backdrop-blur-md transition-colors ${
          state.ready ? 'bg-[#0f172a] text-white' : 'bg-[#0f172a]/75 text-white/90'
        }`}
      >
        <ChevronLeft className="h-5 w-5" />
        {state.ready && <span className="text-[11.5px] font-semibold">返回</span>}
      </div>
    </div>
  );
};
