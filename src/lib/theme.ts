/**
 * Kettu-inspired atomic theme switcher:
 * 1. Freezes ordinary CSS transitions via `data-switching-theme` so all surfaces flip on one frame.
 * 2. Uses `document.startViewTransition` when available for silky cross-fade.
 * 3. Synchronizes Electron native titleBarOverlay & window background color with main process.
 */

export type ThemeMode = 'system' | 'light' | 'dark';

export function resolveIsDark(mode: ThemeMode): boolean {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return false;
}

export function applyThemeMode(mode: ThemeMode, opts?: { animate?: boolean; reduceMotion?: boolean }): boolean {
  if (typeof document === 'undefined') return false;
  const isDark = resolveIsDark(mode);
  const root = document.documentElement;
  const prevDark = root.getAttribute('data-theme') === 'dark';

  const commit = () => {
    root.setAttribute('data-theme', isDark ? 'dark' : 'light');
    root.style.colorScheme = isDark ? 'dark' : 'light';
    if (opts?.reduceMotion !== undefined) {
      root.setAttribute('data-reduce-motion', opts.reduceMotion ? 'true' : 'false');
    }
  };

  const syncHost = () => {
    try {
      void window.fmc?.syncWindowTheme?.(mode, isDark);
    } catch {
      // ignore in web/mobile builds
    }
  };

  const docAny = document as Document & {
    startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> };
  };

  if (opts?.animate && prevDark !== isDark && !opts?.reduceMotion && !document.hidden && typeof docAny.startViewTransition === 'function') {
    root.setAttribute('data-switching-theme', 'true');
    let committed = false;
    let synced = false;
    const ensureCommitted = () => {
      if (!committed) {
        committed = true;
        commit();
      }
    };
    const fallbackTimer = window.setTimeout(() => {
      ensureCommitted();
      root.removeAttribute('data-switching-theme');
      if (!synced) {
        synced = true;
        syncHost();
      }
    }, 60);
    try {
      const vt = docAny.startViewTransition(() => {
        ensureCommitted();
      });
      vt.ready
        .then(() => {
          ensureCommitted();
          if (!synced) {
            synced = true;
            window.clearTimeout(fallbackTimer);
            syncHost();
          }
        })
        .catch(() => {
          ensureCommitted();
          syncHost();
        });
      vt.finished
        .finally(() => {
          ensureCommitted();
          window.clearTimeout(fallbackTimer);
          root.removeAttribute('data-switching-theme');
        });
    } catch {
      window.clearTimeout(fallbackTimer);
      root.removeAttribute('data-switching-theme');
      ensureCommitted();
      syncHost();
    }
  } else {
    commit();
    syncHost();
  }

  return isDark;
}
