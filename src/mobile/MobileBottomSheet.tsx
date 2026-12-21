import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

interface MobileBottomSheetProps {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

export const MobileBottomSheet: React.FC<MobileBottomSheetProps> = ({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer
}) => {
  const [dragY, setDragY] = useState(0);
  const startYRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      setDragY(0);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="md-bottom-sheet flex max-h-[86dvh] w-full max-w-lg flex-col overflow-hidden"
        style={{
          transform: dragY > 0 ? `translateY(${dragY}px)` : undefined,
          transition: startYRef.current !== null ? 'none' : 'transform 180ms ease-out',
          paddingBottom: 'max(12px, env(safe-area-inset-bottom))'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag Handle */}
        <div
          className="flex cursor-grab flex-col items-center pt-2.5 pb-1 active:cursor-grabbing"
          onTouchStart={(e) => {
            startYRef.current = e.touches[0]?.clientY ?? null;
          }}
          onTouchMove={(e) => {
            if (startYRef.current === null) return;
            const dy = (e.touches[0]?.clientY ?? 0) - startYRef.current;
            setDragY(dy > 0 ? dy : 0);
          }}
          onTouchEnd={() => {
            if (dragY > 88) {
              onClose();
            }
            startYRef.current = null;
            setDragY(0);
          }}
        >
          <span className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
        </div>

        {/* Header */}
        <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] px-4 pb-3 pt-1">
          <div className="min-w-0">
            <h3 className="truncate text-[15px] font-semibold text-[var(--text-primary)]">{title}</h3>
            {subtitle && (
              <p className="mt-0.5 truncate text-[12px] text-[var(--text-muted)]">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭抽屉"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] active:opacity-75"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">{children}</div>

        {/* Optional Footer */}
        {footer && (
          <div className="shrink-0 border-t border-[var(--border-subtle)] px-4 pt-3">{footer}</div>
        )}
      </div>
    </div>
  );
};
