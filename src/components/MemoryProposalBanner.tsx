import React from 'react';
import { BookMarked, Check, RotateCcw, X } from 'lucide-react';
import type { TieredMemoryEntry } from '../types';

interface Props {
  proposals: TieredMemoryEntry[];
  recentProjectWrites?: TieredMemoryEntry[];
  onApprove: (id: string) => Promise<void>;
  onDismiss: (id: string) => Promise<void>;
  onUndoProjectWrite?: (id: string) => Promise<void>;
}

export const MemoryProposalBanner: React.FC<Props> = ({
  proposals,
  recentProjectWrites = [],
  onApprove,
  onDismiss,
  onUndoProjectWrite
}) => {
  if (proposals.length === 0 && recentProjectWrites.length === 0) return null;

  return (
    <div className="space-y-1.5">
      {proposals.slice(0, 2).map((p) => (
        <div
          key={p.id}
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/70 px-3.5 py-2 text-[11.5px] text-indigo-950"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <BookMarked className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
            <span className="truncate">
              <strong>全局记忆提案：</strong>
              {p.title} — {p.content}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void onApprove(p.id)}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-700"
            >
              <Check className="h-3 w-3" />
              记住
            </button>
            <button
              type="button"
              onClick={() => void onDismiss(p.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[11px] font-medium text-indigo-900 hover:bg-indigo-100"
            >
              <X className="h-3 w-3" />
              忽略
            </button>
          </div>
        </div>
      ))}

      {recentProjectWrites.slice(0, 1).map((w) => (
        <div
          key={w.id}
          className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-3.5 py-1.5 text-[11px] text-emerald-950"
        >
          <span className="truncate">
            已沉淀到项目记忆：<strong>{w.title}</strong>
          </span>
          {onUndoProjectWrite && (
            <button
              type="button"
              onClick={() => void onUndoProjectWrite(w.id)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-300 bg-white px-2 py-0.5 text-[10.5px] font-medium text-emerald-800 hover:bg-emerald-100"
            >
              <RotateCcw className="h-3 w-3" />
              撤回
            </button>
          )}
        </div>
      ))}
    </div>
  );
};
