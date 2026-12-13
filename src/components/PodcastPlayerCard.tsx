import React, { useEffect, useId, useRef, useState } from 'react';
import {
  Download,
  Globe,
  Headphones,
  Loader2,
  Maximize2,
  Pause,
  Pin,
  PinOff,
  Play,
  Volume2,
  VolumeX
} from 'lucide-react';

export interface PodcastPlayerCardProps {
  title: string;
  subtitle?: string;
  durationText?: string;
  coverUrl?: string;
  audioUrl?: string;
  compact?: boolean;
  /** Whether this podcast is currently pinned to the right sidebar (only shown when onTogglePin is provided) */
  pinnedToSidebar?: boolean;
  /** Toggle right-sidebar pinning */
  onTogglePin?: () => Promise<void> | void;
  /** Optional open enlarged podcast player modal */
  onExpandModal?: () => void;
  /** Called when audioUrl is not yet resolved and user clicks Play (triggers silent capture from Muse) */
  onCaptureAudio?: () => Promise<{ ok: boolean; audioUrl?: string; coverUrl?: string; message?: string }>;
  /** Optional download / save to disk callback (desktop) */
  onSaveToDisk?: () => Promise<void> | void;
  /** Optional fallback link to jump into Muse Web View */
  onOpenInMuse?: () => void;
}

const SPEED_STEPS = [0.75, 1, 1.25, 1.5, 2] as const;

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function parseDurationTextToSec(text?: string): number {
  if (!text) return 0;
  const parts = text
    .trim()
    .split(':')
    .map((n) => Number.parseInt(n, 10));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

const SkipIcon: React.FC<{ direction: 'back' | 'forward' }> = ({ direction }) => (
  <svg
    viewBox="0 0 28 28"
    className="h-[22px] w-[22px]"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {direction === 'back' ? (
      <>
        <path d="M9.5 7.5A8.5 8.5 0 1 1 5.6 15.5" />
        <path d="M9.5 3.8v3.9h3.9" />
      </>
    ) : (
      <>
        <path d="M18.5 7.5A8.5 8.5 0 1 0 22.4 15.5" />
        <path d="M18.5 3.8v3.9h-3.9" />
      </>
    )}
    <text
      x="14"
      y="17.8"
      textAnchor="middle"
      fontSize="8.5"
      fontWeight="700"
      fill="currentColor"
      stroke="none"
      fontFamily="system-ui, -apple-system, sans-serif"
    >
      15
    </text>
  </svg>
);

export const PodcastPlayerCard: React.FC<PodcastPlayerCardProps> = ({
  title,
  subtitle = '播客',
  durationText,
  coverUrl,
  audioUrl,
  compact = false,
  pinnedToSidebar,
  onTogglePin,
  onExpandModal,
  onCaptureAudio,
  onSaveToDisk,
  onOpenInMuse
}) => {
  const playerId = useId();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [resolvedUrl, setResolvedUrl] = useState(audioUrl || '');
  const [resolvedCover, setResolvedCover] = useState(coverUrl || '');
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [muted, setMuted] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(1); // 1x default
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(() => parseDurationTextToSec(durationText));
  const [errorTip, setErrorTip] = useState('');
  const [coverFailed, setCoverFailed] = useState(false);

  useEffect(() => {
    if (audioUrl && audioUrl !== resolvedUrl) {
      setResolvedUrl(audioUrl);
      setErrorTip('');
    }
  }, [audioUrl, resolvedUrl]);

  useEffect(() => {
    if (coverUrl && coverUrl !== resolvedCover) {
      setResolvedCover(coverUrl);
      setCoverFailed(false);
    }
  }, [coverUrl, resolvedCover]);

  useEffect(() => {
    const parsed = parseDurationTextToSec(durationText);
    if (parsed > 0 && duration === 0) {
      setDuration(parsed);
    }
  }, [durationText, duration]);

  // Pause automatically if another PodcastPlayerCard starts playing
  useEffect(() => {
    const handler = (ev: Event) => {
      const ce = ev as CustomEvent<string>;
      if (ce.detail !== playerId && audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
    };
    window.addEventListener('musedeck:podcast-play', handler);
    return () => window.removeEventListener('musedeck:podcast-play', handler);
  }, [playerId]);

  const speed = SPEED_STEPS[speedIdx] || 1;

  const updateMediaSession = () => {
    try {
      if (!('mediaSession' in navigator) || !navigator.mediaSession) return;
      if (typeof MediaMetadata !== 'undefined') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title,
          artist: 'Muse 播客',
          album: subtitle || 'MuseDeck',
          artwork: resolvedCover ? [{ src: resolvedCover, sizes: '256x256', type: 'image/png' }] : []
        });
      }
      navigator.mediaSession.setActionHandler('play', () => {
        void audioRef.current?.play();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        audioRef.current?.pause();
      });
      navigator.mediaSession.setActionHandler('seekbackward', () => {
        seekBy(-15);
      });
      navigator.mediaSession.setActionHandler('seekforward', () => {
        seekBy(15);
      });
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (audioRef.current && typeof details.seekTime === 'number') {
          audioRef.current.currentTime = details.seekTime;
          setCurrentTime(details.seekTime);
        }
      });
    } catch {
      // ignore unsupported MediaSession actions
    }
  };

  const seekBy = (delta: number) => {
    const el = audioRef.current;
    if (!el) return;
    const maxDur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration;
    const next = Math.max(0, Math.min(maxDur || Number.MAX_SAFE_INTEGER, el.currentTime + delta));
    el.currentTime = next;
    setCurrentTime(next);
  };

  const handleTogglePlay = async () => {
    setErrorTip('');
    const el = audioRef.current;

    if (playing && el) {
      el.pause();
      return;
    }

    let urlToPlay = resolvedUrl;
    if (!urlToPlay && onCaptureAudio) {
      setLoading(true);
      try {
        const res = await onCaptureAudio();
        if (res.ok && res.audioUrl) {
          urlToPlay = res.audioUrl;
          setResolvedUrl(res.audioUrl);
          if (res.coverUrl) {
            setResolvedCover(res.coverUrl);
            setCoverFailed(false);
          }
        } else {
          setErrorTip(res.message || '暂未能获取播客音频');
          return;
        }
      } catch (err) {
        setErrorTip(err instanceof Error ? err.message : '播客捕获失败');
        return;
      } finally {
        setLoading(false);
      }
    }

    if (!urlToPlay) {
      setErrorTip('暂未捕获到音频流，请稍后再试一次');
      return;
    }

    window.dispatchEvent(new CustomEvent('musedeck:podcast-play', { detail: playerId }));
    setLoading(true);
    try {
      // Wait a tick if src just changed so React attaches it to <audio>
      await new Promise((r) => setTimeout(r, 30));
      const target = audioRef.current;
      if (!target) return;
      if (target.src !== urlToPlay && !target.src.endsWith(urlToPlay)) {
        target.src = urlToPlay;
      }
      target.playbackRate = speed;
      target.muted = muted;
      await target.play();
      updateMediaSession();
    } catch {
      // If proxied URL expired, try onCaptureAudio once automatically
      if (onCaptureAudio) {
        try {
          const cap = await onCaptureAudio();
          if (cap.ok && cap.audioUrl && audioRef.current) {
            setResolvedUrl(cap.audioUrl);
            audioRef.current.src = cap.audioUrl;
            audioRef.current.playbackRate = speed;
            await audioRef.current.play();
            updateMediaSession();
            return;
          }
        } catch {
          // fall through
        }
      }
      setErrorTip('音频加载受阻，请点播放键重试一次');
    } finally {
      setLoading(false);
    }
  };

  const handleCycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % SPEED_STEPS.length;
    setSpeedIdx(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEED_STEPS[nextIdx];
    }
  };

  const handleToggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (audioRef.current) {
      audioRef.current.muted = next;
    }
  };

  const effectiveDuration = duration > 0 ? duration : parseDurationTextToSec(durationText);
  const progressPct =
    effectiveDuration > 0 ? Math.max(0, Math.min(100, (currentTime / effectiveDuration) * 100)) : 0;

  return (
    <div
      className={`w-full overflow-hidden rounded-2xl border border-[#e4e4e7] bg-[#f4f5f7] text-[#111827] shadow-[0_1px_2px_rgba(0,0,0,0.03)] ${
        compact ? 'p-3' : 'max-w-[440px] p-3.5'
      }`}
    >
      <audio
        ref={audioRef}
        src={resolvedUrl || undefined}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(e) => {
          setCurrentTime(e.currentTarget.currentTime);
        }}
        onPlay={() => {
          setPlaying(true);
          setLoading(false);
          updateMediaSession();
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrentTime(0);
        }}
        onWaiting={() => setLoading(true)}
        onCanPlay={() => setLoading(false)}
        onError={() => {
          setPlaying(false);
          setLoading(false);
        }}
      />

      {/* Top Row: Cover + Title + Subtitle + Utility Actions */}
      <div className="flex items-start gap-3">
        <div className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-[#0f2964] via-[#1d4ed8] to-[#0ea5e9] text-white shadow-2xs ring-1 ring-black/5">
          {resolvedCover && !coverFailed ? (
            <img
              src={resolvedCover}
              alt={title}
              onError={() => setCoverFailed(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <Headphones className="h-5 w-5 text-white/95" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 text-[13px] font-semibold leading-snug text-[#111827]">
            {title}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#71717a]">
            <span>{subtitle || '播客'}</span>
            {resolvedUrl && (
              <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700">
                · 可直接播放
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onTogglePin && resolvedUrl && (
            <button
              type="button"
              onClick={() => void onTogglePin()}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-medium transition-colors ${
                pinnedToSidebar !== false
                  ? 'bg-violet-100 text-violet-700 hover:bg-violet-200/70'
                  : 'border border-[#e4e4e7] bg-white text-[#52525b] hover:bg-[#fafafa] hover:text-[#111827]'
              }`}
              title={pinnedToSidebar !== false ? '已常驻右侧播客栏，点击取消常驻' : '加入右侧播客栏常驻'}
            >
              {pinnedToSidebar !== false ? (
                <>
                  <PinOff className="h-3 w-3" />
                  <span>已常驻</span>
                </>
              ) : (
                <>
                  <Pin className="h-3 w-3" />
                  <span>常驻右侧</span>
                </>
              )}
            </button>
          )}
          {onExpandModal && resolvedUrl && (
            <button
              type="button"
              onClick={onExpandModal}
              className="rounded-lg p-1.5 text-[#71717a] transition-colors hover:bg-white/80 hover:text-[#111827]"
              title="大窗播放"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
          {onSaveToDisk && resolvedUrl && (
            <button
              type="button"
              onClick={() => void onSaveToDisk()}
              className="rounded-lg p-1.5 text-[#71717a] transition-colors hover:bg-white/80 hover:text-[#111827]"
              title="另存播客音频文件"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
          )}
          {onOpenInMuse && (
            <button
              type="button"
              onClick={onOpenInMuse}
              className="rounded-lg p-1.5 text-[#71717a] transition-colors hover:bg-white/80 hover:text-[#111827]"
              title="在 Muse 网页视图中定位"
            >
              <Globe className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Progress Track Row */}
      <div className="mt-3 flex items-center gap-2.5">
        <span className="w-9 shrink-0 font-mono text-[11px] tabular-nums text-[#71717a]">
          {formatClock(currentTime)}
        </span>
        <div className="relative flex h-5 flex-1 items-center">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#e4e5e9]">
            <div
              className="h-full rounded-full bg-[#18181b] transition-[width] duration-100"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={effectiveDuration || 100}
            step={0.5}
            value={Math.min(currentTime, effectiveDuration || 100)}
            disabled={!resolvedUrl || effectiveDuration <= 0}
            onChange={(e) => {
              const next = Number.parseFloat(e.target.value);
              if (audioRef.current && Number.isFinite(next)) {
                audioRef.current.currentTime = next;
                setCurrentTime(next);
              }
            }}
            aria-label="播客进度条"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
          />
        </div>
        <span className="w-9 shrink-0 text-right font-mono text-[11px] tabular-nums text-[#71717a]">
          {effectiveDuration > 0 ? formatClock(effectiveDuration) : durationText || '--:--'}
        </span>
      </div>

      {/* 5-Button Playback Controls Row (Mute, -15s, Play/Pause, +15s, Speed) */}
      <div className="mt-2.5 flex items-center justify-between px-3">
        <button
          type="button"
          onClick={handleToggleMute}
          className="flex h-8 w-8 items-center justify-center rounded-full text-[#27272a] transition-colors hover:bg-black/5"
          title={muted ? '取消静音' : '静音'}
        >
          {muted ? <VolumeX className="h-[18px] w-[18px]" /> : <Volume2 className="h-[18px] w-[18px]" />}
        </button>

        <button
          type="button"
          onClick={() => seekBy(-15)}
          disabled={!resolvedUrl}
          className="flex h-8 w-8 items-center justify-center rounded-full text-[#27272a] transition-colors hover:bg-black/5 disabled:opacity-35"
          title="后退 15 秒"
        >
          <SkipIcon direction="back" />
        </button>

        <button
          type="button"
          onClick={() => void handleTogglePlay()}
          disabled={loading}
          className="flex h-10 w-10 items-center justify-center rounded-full text-[#111827] transition-all hover:bg-black/8 active:scale-95 disabled:opacity-60"
          title={playing ? '暂停' : '播放播客'}
        >
          {loading ? (
            <Loader2 className="h-5 w-5 animate-spin text-[#111827]" />
          ) : playing ? (
            <Pause className="h-6 w-6 fill-current" />
          ) : (
            <Play className="ml-0.5 h-6 w-6 fill-current" />
          )}
        </button>

        <button
          type="button"
          onClick={() => seekBy(15)}
          disabled={!resolvedUrl}
          className="flex h-8 w-8 items-center justify-center rounded-full text-[#27272a] transition-colors hover:bg-black/5 disabled:opacity-35"
          title="快进 15 秒"
        >
          <SkipIcon direction="forward" />
        </button>

        <button
          type="button"
          onClick={handleCycleSpeed}
          className="flex h-8 min-w-[36px] items-center justify-center rounded-full px-1.5 font-mono text-[12px] font-semibold text-[#27272a] transition-colors hover:bg-black/5"
          title="切换播放倍速 (0.75x / 1x / 1.25x / 1.5x / 2x)"
        >
          {speed}x
        </button>
      </div>

      {errorTip && (
        <div className="mt-2 rounded-xl bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
          {errorTip}
        </div>
      )}
    </div>
  );
};
