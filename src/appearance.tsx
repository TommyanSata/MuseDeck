import React, { useEffect, useState } from 'react';
import { applyThemeMode, type ThemeMode } from './lib/theme';

type AndroidThemeBridge = {
  setDark?: (isDark: boolean) => void;
};

const system = matchMedia('(prefers-color-scheme: dark)');

export function getSavedThemeMode(): ThemeMode {
  const raw = localStorage.getItem('md-theme') || 'system';
  return raw === 'dark' || raw === 'light' || raw === 'system' ? raw : 'system';
}

export function setSavedThemeMode(mode: ThemeMode, animate = true): boolean {
  localStorage.setItem('md-theme', mode);
  const dark = syncResolvedTheme(animate);
  window.dispatchEvent(new CustomEvent('musedeck:theme-changed', { detail: { mode, dark } }));
  return dark;
}

export function syncResolvedTheme(animate = false): boolean {
  const mode = getSavedThemeMode();
  const reduceMotion = localStorage.getItem('md-reduce-motion') === '1';
  const dark = applyThemeMode(mode, { animate, reduceMotion });
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? '#0e0e10' : '#f4f5f7');
  try {
    const nativeBridge = (window as Window & { MuseDeckAndroidTheme?: AndroidThemeBridge })
      .MuseDeckAndroidTheme;
    nativeBridge?.setDark?.(dark);
  } catch {
    // ignore outside Android WebView shell
  }
  return dark;
}

system.addEventListener('change', () => syncResolvedTheme(false));
window.addEventListener('storage', () => syncResolvedTheme(false));
window.addEventListener('focus', () => syncResolvedTheme(false));
window.addEventListener('pageshow', () => syncResolvedTheme(false));
window.addEventListener('musedeck:native-resume', () => syncResolvedTheme(false));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) syncResolvedTheme(false);
});
syncResolvedTheme(false);

export function ThemeSelector() {
  const [mode, set] = useState<ThemeMode>(getSavedThemeMode);
  useEffect(() => {
    const sync = () => set(getSavedThemeMode());
    window.addEventListener('musedeck:theme-changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('musedeck:theme-changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 bg-white px-5 py-3.5 text-sm">
      <div>
        <div className="font-medium text-[#111827]">界面外观（支持原子无闪烁换肤）</div>
        <div className="mt-0.5 text-[11.5px] text-[#71717a]">
          同步切换 Desk+Sheet 暗/亮表面、中文字重与无边框标题栏按钮颜色
        </div>
      </div>
      <div className="flex rounded-xl bg-[#f4f4f5] p-1">
        {(['system', 'light', 'dark'] as const).map((key, i) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            className={
              'rounded-lg px-3 py-1.5 text-xs transition-colors ' +
              (mode === key ? 'bg-white font-semibold text-indigo-600 shadow-sm' : 'text-[#71717a]')
            }
            onClick={() => {
              set(key);
              setSavedThemeMode(key, true);
              void window.fmc?.updateSettings?.({ themeMode: key });
            }}
          >
            {['跟随系统', '浅色', '深色'][i]}
          </button>
        ))}
      </div>
    </div>
  );
}
