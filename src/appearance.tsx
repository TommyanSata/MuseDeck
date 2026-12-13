import React, { useState } from 'react';

type AndroidThemeBridge = {
  setDark?: (isDark: boolean) => void;
};

const system = matchMedia('(prefers-color-scheme: dark)');

export function syncResolvedTheme(): boolean {
  const mode = localStorage.getItem('md-theme') || 'system';
  const dark = mode === 'system' ? system.matches : mode === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? '#151720' : '#f4f5fa');
  try {
    const nativeBridge = (window as Window & { MuseDeckAndroidTheme?: AndroidThemeBridge })
      .MuseDeckAndroidTheme;
    nativeBridge?.setDark?.(dark);
  } catch {
    // ignore outside Android WebView shell
  }
  return dark;
}

system.addEventListener('change', syncResolvedTheme);
window.addEventListener('storage', syncResolvedTheme);
window.addEventListener('focus', syncResolvedTheme);
window.addEventListener('pageshow', syncResolvedTheme);
window.addEventListener('musedeck:native-resume', syncResolvedTheme);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) syncResolvedTheme();
});
syncResolvedTheme();

export function ThemeSelector() {
  const [mode, set] = useState(localStorage.getItem('md-theme') || 'system');
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 bg-white px-4 py-3 text-sm">
      <span>外观</span>
      <div className="flex rounded-xl bg-[#f4f4f5] p-1">
        {(['system', 'light', 'dark'] as const).map((key, i) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            className={
              'rounded-lg px-3 py-1.5 text-xs ' +
              (mode === key ? 'bg-white font-semibold text-indigo-600 shadow-sm' : 'text-[#71717a]')
            }
            onClick={() => {
              localStorage.setItem('md-theme', key);
              set(key);
              syncResolvedTheme();
            }}
          >
            {['跟随系统', '浅色', '深色'][i]}
          </button>
        ))}
      </div>
    </div>
  );
}
