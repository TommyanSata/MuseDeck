import React from 'react';
import { CliQuotaBucket, CliQuotaSnapshot } from '../types';

export function formatShortResetCountdown(iso?: string): string {
  if (!iso) return '';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.round((ts - Date.now()) / 1000);
  if (diffSec <= 0) return '即将刷新';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

function shortGroupLabel(groupName: string): string {
  const lower = groupName.toLowerCase();
  if (lower.includes('gemini')) return 'Gemini';
  if (lower.includes('claude') || lower.includes('gpt') || lower.includes('3p')) return 'Claude/GPT';
  if (lower.includes('codex')) return 'Codex';
  return groupName.slice(0, 12);
}

function windowTag(win: CliQuotaBucket['window']): string {
  if (win === '5h') return '5h';
  if (win === 'weekly') return 'Weekly';
  return '限额';
}

interface QuotaMeterPillsProps {
  quota?: CliQuotaSnapshot | null;
  compact?: boolean;
}

export const QuotaMeterPills: React.FC<QuotaMeterPillsProps> = ({ quota, compact = false }) => {
  if (!quota) return null;

  const buckets: CliQuotaBucket[] = [];
  if (Array.isArray(quota.buckets) && quota.buckets.length > 0) {
    buckets.push(...quota.buckets);
  } else {
    if (quota.window5hRemainingPct !== undefined || quota.window5hUsedPct !== undefined) {
      const rem =
        quota.window5hRemainingPct !== undefined
          ? quota.window5hRemainingPct
          : Math.max(0, 100 - (quota.window5hUsedPct ?? 0));
      buckets.push({
        id: `${quota.cliId}-5h`,
        groupName: quota.cliId === 'codex' ? 'Codex' : quota.cliId,
        window: '5h',
        remainingPct: rem,
        usedPct: 100 - rem,
        resetAt: quota.window5hResetAt
      });
    }
    if (quota.window7dRemainingPct !== undefined || quota.window7dUsedPct !== undefined) {
      const rem =
        quota.window7dRemainingPct !== undefined
          ? quota.window7dRemainingPct
          : Math.max(0, 100 - (quota.window7dUsedPct ?? 0));
      buckets.push({
        id: `${quota.cliId}-weekly`,
        groupName: quota.cliId === 'codex' ? 'Codex' : quota.cliId,
        window: 'weekly',
        remainingPct: rem,
        usedPct: 100 - rem,
        resetAt: quota.window7dResetAt
      });
    }
  }

  if (buckets.length === 0) {
    if (!quota.balanceText) return null;
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-lg border border-[#e5e7ee] bg-[#f8f9fb] px-2 py-0.5 text-[10.5px] font-medium text-[#334155]">
          {quota.balanceText}
        </span>
      </div>
    );
  }

  return (
    <div className={`mt-2 grid gap-1.5 ${compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'}`}>
      {buckets.map((b) => {
        const rem = Math.max(0, Math.min(100, Math.round(b.remainingPct)));
        const barColor =
          rem <= 10
            ? 'bg-rose-500'
            : rem <= 30
              ? 'bg-amber-500'
              : 'bg-emerald-500';
        const pctColor =
          rem <= 10
            ? 'text-rose-600'
            : rem <= 30
              ? 'text-amber-700'
              : 'text-[#0f172a]';
        const resetText = formatShortResetCountdown(b.resetAt);

        return (
          <div
            key={b.id}
            className="min-w-0 rounded-xl border border-[#e7eaf0] bg-[#f8f9fc] px-2.5 py-1.5"
            title={
              b.resetAt
                ? `${b.groupName} (${windowTag(b.window)}) 剩余 ${rem}% · 重置时间：${new Date(b.resetAt).toLocaleString('zh-CN')}`
                : `${b.groupName} (${windowTag(b.window)}) 剩余 ${rem}%`
            }
          >
            <div className="flex items-center justify-between gap-1 text-[10.5px] leading-tight">
              <span className="truncate font-medium text-[#475569]">
                {shortGroupLabel(b.groupName)} · {windowTag(b.window)}
              </span>
              <span className={`shrink-0 font-mono font-bold tabular-nums ${pctColor}`}>
                {rem}%
              </span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#e2e8f0]">
              <div
                className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                style={{ width: `${rem}%` }}
              />
            </div>
            <div className="mt-1 flex items-center justify-between gap-1 text-[9.5px] text-[#64748b] tabular-nums">
              <span className="truncate">
                {resetText ? `重置 ${resetText}` : rem === 100 ? '满额就绪' : '实时监测'}
              </span>
              {quota.planType && b.window === '5h' && (
                <span className="shrink-0 rounded bg-sky-50 px-1 py-0.2 font-mono text-[9px] font-semibold uppercase text-sky-700">
                  {quota.planType}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
