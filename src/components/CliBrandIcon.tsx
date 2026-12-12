import React from 'react';

interface CliBrandIconProps {
  cliId?: string;
  avatarUrl?: string;
  className?: string;
}

export const CliBrandIcon: React.FC<CliBrandIconProps> = ({
  cliId = 'codex',
  avatarUrl,
  className = 'h-4 w-4'
}) => {
  if (avatarUrl) {
    return (
      <img
        src={avatarUrl}
        alt={cliId}
        className={`${className} rounded-full object-cover ring-1 ring-black/5`}
      />
    );
  }

  if (cliId && cliId.startsWith('acp-')) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <defs>
          <linearGradient id="acp-g" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop stopColor="#0EA5E9" />
            <stop offset="1" stopColor="#6366F1" />
          </linearGradient>
        </defs>
        <rect x="2" y="2" width="20" height="20" rx="6" fill="url(#acp-g)" />
        <circle cx="8.5" cy="12" r="2" fill="#FFFFFF" />
        <circle cx="15.5" cy="8.5" r="1.8" fill="#FFFFFF" fillOpacity="0.92" />
        <circle cx="15.5" cy="15.5" r="1.8" fill="#FFFFFF" fillOpacity="0.92" />
        <path d="M10.3 11.1L13.8 9.3M10.3 12.9L13.8 14.7" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }

  switch (cliId) {
    case 'claude':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="6" fill="#FFF3EC" />
          <g stroke="#D97757" strokeWidth="2" strokeLinecap="round">
            <line x1="12" y1="5" x2="12" y2="9.2" />
            <line x1="12" y1="14.8" x2="12" y2="19" />
            <line x1="5" y1="12" x2="9.2" y2="12" />
            <line x1="14.8" y1="12" x2="19" y2="12" />
            <line x1="7.1" y1="7.1" x2="10" y2="10" />
            <line x1="14" y1="14" x2="16.9" y2="16.9" />
            <line x1="16.9" y1="7.1" x2="14" y2="10" />
            <line x1="10" y1="14" x2="7.1" y2="16.9" />
          </g>
        </svg>
      );

    case 'codex':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="codex-g" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
              <stop stopColor="#18181B" />
              <stop offset="1" stopColor="#065F46" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="20" height="20" rx="6" fill="url(#codex-g)" />
          <circle cx="12" cy="12" r="5.2" stroke="#FFFFFF" strokeWidth="1.9" />
          <path d="M9.7 14.3L14.3 9.7" stroke="#6EE7B7" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );

    case 'muse-code':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="musec-g" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
              <stop stopColor="#1E1B4B" />
              <stop offset="1" stopColor="#0F172A" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="20" height="20" rx="6" fill="url(#musec-g)" />
          <path
            d="M12 5.2C12.5 8.8 15.2 11.5 18.8 12C15.2 12.5 12.5 15.2 12 18.8C11.5 15.2 8.8 12.5 5.2 12C8.8 11.5 11.5 8.8 12 5.2Z"
            fill="#FDE68A"
          />
        </svg>
      );

    case 'pi':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="6" fill="#F5F3FF" />
          <path
            d="M6.5 8H17.5M10 8V16.5M14.5 8V14.8C14.5 15.9 15.2 16.5 16.2 16.5"
            stroke="#7C3AED"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'opencode':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="6" fill="#0F172A" />
          <path d="M6.5 6.5H14V12.5H9.5V17.5H6.5V6.5ZM14 12.5H17.5V17.5H14V12.5Z" fill="#FFFFFF" />
          <rect x="9.5" y="9" width="2.4" height="2" fill="#38BDF8" />
        </svg>
      );

    case 'gemini':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="gem-g" x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
              <stop stopColor="#3B82F6" />
              <stop offset="1" stopColor="#8B5CF6" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="20" height="20" rx="6" fill="#EFF6FF" />
          <path
            d="M12 4.5C12.7 8.8 15.2 11.3 19.5 12C15.2 12.7 12.7 15.2 12 19.5C11.3 15.2 8.8 12.7 4.5 12C8.8 11.3 11.3 8.8 12 4.5Z"
            fill="url(#gem-g)"
          />
        </svg>
      );

    case 'antigravity':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id="agy-g" x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
              <stop stopColor="#06B6D4" />
              <stop offset="1" stopColor="#2563EB" />
            </linearGradient>
          </defs>
          <rect x="2" y="2" width="20" height="20" rx="6" fill="#ECFEFF" />
          <path d="M12 5.2L5.8 17.8H8.9L12 11.3L15.1 17.8H18.2L12 5.2Z" fill="url(#agy-g)" />
          <circle cx="12" cy="16.4" r="1.7" fill="#0E7490" />
        </svg>
      );

    case 'openclaw':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="6" fill="#EF4444" />
          <path d="M8.2 8.2L10.8 15.8M12 7.2V16.8M15.8 8.2L13.2 15.8" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      );

    case 'grok':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="6" fill="#1E293B" />
          <path d="M7.8 16.2L16.2 7.8M9.3 8.3L15.2 15.2" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" />
        </svg>
      );

    case 'kimi':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="6" fill="#2563EB" />
          <path d="M8.5 7.2V16.8M15.5 7.2L9.6 12L15.5 16.8" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'deepseek':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="6" fill="#4F46E5" />
          <path d="M8.5 7.8H12.5C14.8 7.8 16.2 9.4 16.2 12C16.2 14.6 14.8 16.2 12.5 16.2H8.5V7.8Z" stroke="#FFFFFF" strokeWidth="2" strokeLinejoin="round" />
        </svg>
      );

    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="2" y="2" width="20" height="20" rx="6" fill="#334155" />
          <path d="M8 9.2L11.2 12L8 14.8M12.5 14.8H16" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
  }
};
