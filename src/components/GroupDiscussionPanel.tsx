import React, { useEffect, useState } from 'react';
import {
  Hash,
  Lock,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Square,
  Users
} from 'lucide-react';
import type {
  DiscussionRunRecord,
  GroupDiscussionMode,
  GroupDiscussionSettings,
  GroupTopicRecord,
  OrgMember
} from '../types';

export const DISCUSSION_MODE_META: Record<
  GroupDiscussionMode,
  { short: string; label: string; desc: string }
> = {
  mentions: {
    short: '普通 @',
    label: '普通 @ 群聊',
    desc: '点名 @ 谁谁执行，未点名走 Muse 协调或自动组队'
  },
  parallel: {
    short: '并行回复',
    label: '并行各自回答',
    desc: '无需 @，全体成员并发独立作答（不自动多轮互看）'
  },
  sequential: {
    short: '圆桌接力',
    label: '圆桌接力讨论',
    desc: '按设定顺序轮流发言，前序观点与提案自动传递给下一位'
  },
  independent: {
    short: '独立盲审',
    label: '独立盲审评议',
    desc: '第 1 轮严格互不可见并发作答，交齐后统一揭晓并公开交锋收敛共识'
  }
};

export const GroupTopicBar: React.FC<{
  topics: GroupTopicRecord[];
  activeTopicId: string;
  mode: GroupDiscussionMode;
  onSelectTopic: (topicId: string) => void;
  onCreateTopic: (title: string) => Promise<void>;
  onOpenSettings?: () => void;
}> = ({ topics, activeTopicId, mode, onSelectTopic, onCreateTopic, onOpenSettings }) => {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const clean = title.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      await onCreateTopic(clean);
      setTitle('');
      setAdding(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5e7ee] bg-[#f8f9fb] px-4 py-1.5 text-[11px]">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => onSelectTopic('')}
          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 font-medium transition-colors ${
            !activeTopicId
              ? 'bg-[#0f172a] text-white'
              : 'bg-white text-[#475569] border border-[#e2e5ec] hover:text-[#0f172a]'
          }`}
        >
          <MessageSquare className="h-3 w-3" /> 主群
        </button>
        {topics.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onSelectTopic(t.id)}
            className={`inline-flex max-w-[160px] items-center gap-1 truncate rounded-lg px-2 py-1 font-medium transition-colors ${
              activeTopicId === t.id
                ? 'bg-[#0f172a] text-white'
                : 'bg-white text-[#475569] border border-[#e2e5ec] hover:text-[#0f172a]'
            }`}
            title={t.title}
          >
            <Hash className="h-3 w-3 shrink-0" />
            <span className="truncate">{t.title}</span>
          </button>
        ))}
        {adding ? (
          <div className="inline-flex items-center gap-1">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit();
                if (e.key === 'Escape') setAdding(false);
              }}
              placeholder="子话题名称..."
              className="w-32 rounded-lg border border-[#cbd5e1] bg-white px-2 py-0.5 text-[11px] focus:outline-none"
              autoFocus
            />
            <button
              type="button"
              disabled={busy || !title.trim()}
              onClick={() => void submit()}
              className="rounded-lg bg-[#0f172a] px-2 py-0.5 text-[10.5px] font-semibold text-white disabled:opacity-40"
            >
              建
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="inline-flex items-center gap-0.5 rounded-lg border border-dashed border-[#cbd5e1] px-2 py-1 text-[#64748b] hover:border-[#94a3b8] hover:text-[#0f172a]"
          >
            <Plus className="h-3 w-3" /> 话题
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={onOpenSettings}
        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold ${
          mode === 'independent'
            ? 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200/70'
            : mode === 'sequential'
              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70'
              : mode === 'parallel'
                ? 'bg-amber-50 text-amber-700 ring-1 ring-amber-200/70'
                : 'bg-white text-[#64748b] ring-1 ring-[#e2e5ec]'
        }`}
        title="点击切换群聊讨论模式（普通 / 并行 / 圆桌 / 独立盲审）"
      >
        {mode === 'independent' ? <Lock className="h-3 w-3" /> : <Users className="h-3 w-3" />}
        模式：{DISCUSSION_MODE_META[mode].short}
      </button>
    </div>
  );
};

export const ActiveDiscussionBanner: React.FC<{
  run: DiscussionRunRecord;
  onControl: (action: 'pause' | 'resume' | 'retry' | 'end') => Promise<void>;
}> = ({ run, onControl }) => {
  const [busy, setBusy] = useState('');
  const turns = run.turns || [];
  const hasFailedUnack = turns.some((t) => t.state === 'settled' && t.result !== 'answered' && !t.acknowledged);
  const blindDone = turns.filter((t) => t.blind && t.state === 'settled' && t.result === 'answered').length;
  const activeSpeaker = turns.find((t) => t.state === 'active');

  const trigger = async (action: 'pause' | 'resume' | 'retry' | 'end') => {
    setBusy(action);
    try {
      await onControl(action);
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200/80 bg-indigo-50/70 px-4 py-2 text-[11.5px] text-indigo-900">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5 font-semibold">
          <span>{DISCUSSION_MODE_META[run.mode].label}</span>
          <span className="rounded-full bg-white/80 px-2 py-0.5 text-[10px]">
            {run.status === 'paused'
              ? '已暂停'
              : run.status === 'pausing'
                ? '待本轮结束暂停'
                : run.stage === 'blind'
                  ? `🔒 第 1 轮盲审 (${blindDone}/${run.participants.length})`
                  : `第 ${run.round}/${run.maxRounds} 轮${activeSpeaker ? ` · ${activeSpeaker.memberName} 发言中` : ''}`}
          </span>
          {run.proposal && (
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] text-emerald-700">
              当前提案 {run.proposal.id}
            </span>
          )}
        </div>
        <div className="truncate text-[10.5px] opacity-80">
          议题：{run.topic}（直接发送消息可追加老板补充说明）
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {run.status === 'running' && (
          <button
            type="button"
            disabled={!!busy}
            onClick={() => void trigger('pause')}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[10.5px] font-medium text-[#0f172a] hover:bg-indigo-50 disabled:opacity-40"
          >
            <Pause className="h-3 w-3" /> 暂停
          </button>
        )}
        {run.status === 'paused' && hasFailedUnack && (
          <button
            type="button"
            disabled={!!busy}
            onClick={() => void trigger('retry')}
            className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-amber-700 disabled:opacity-40"
          >
            <RotateCcw className="h-3 w-3" /> 重试失败发言
          </button>
        )}
        {run.status === 'paused' && (
          <button
            type="button"
            disabled={!!busy}
            onClick={() => void trigger('resume')}
            className="inline-flex items-center gap-1 rounded-lg bg-[#0f172a] px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-[#1e293b] disabled:opacity-40"
          >
            <Play className="h-3 w-3" /> {hasFailedUnack ? '跳过并继续' : '继续'}
          </button>
        )}
        <button
          type="button"
          disabled={!!busy}
          onClick={() => void trigger('end')}
          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-1 text-[10.5px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40"
        >
          <Square className="h-3 w-3" /> 结束
        </button>
      </div>
    </div>
  );
};

export const GroupDiscussionSettingsCard: React.FC<{
  groupId: string;
  members: OrgMember[];
  settings: GroupDiscussionSettings;
  activeRun: DiscussionRunRecord | null;
  activeTopicId?: string;
  onSave: (patch: { mode: GroupDiscussionMode; maxRounds: number; memberOrder: string[] }) => Promise<void>;
  onStart?: (input: { topic: string; mode: 'sequential' | 'independent'; maxRounds: number; topicId?: string }) => Promise<void>;
  onControl?: (discussionId: string, action: 'pause' | 'resume' | 'retry' | 'end') => Promise<void>;
}> = ({ members, settings, activeRun, activeTopicId, onSave, onStart, onControl }) => {
  const [mode, setMode] = useState<GroupDiscussionMode>(settings.mode);
  const [maxRounds, setMaxRounds] = useState<number>(settings.maxRounds || 3);
  const [quickTopic, setQuickTopic] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [savedTip, setSavedTip] = useState('');

  useEffect(() => {
    setMode(settings.mode);
    setMaxRounds(settings.maxRounds || 3);
  }, [settings.groupId, settings.mode, settings.maxRounds, settings.updatedAt]);

  const cliMembers = members.filter((m) => m.kind === 'cli');
  const memberOrder = settings.memberOrder.length
    ? settings.memberOrder.filter((id) => cliMembers.some((m) => m.id === id))
    : cliMembers.map((m) => m.id);

  const handleSave = async (nextMode = mode, nextRounds = maxRounds) => {
    setBusy(true);
    setError('');
    setSavedTip('');
    try {
      await onSave({ mode: nextMode, maxRounds: nextRounds, memberOrder });
      setSavedTip('已保存群讨论模式');
      setTimeout(() => setSavedTip(''), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickStart = async () => {
    if (!onStart || !quickTopic.trim()) return;
    if (mode !== 'sequential' && mode !== 'independent') {
      setError('请先选择「圆桌接力」或「独立盲审」模式再发起讨论');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave({ mode, maxRounds, memberOrder });
      await onStart({ topic: quickTopic.trim(), mode, maxRounds, topicId: activeTopicId || undefined });
      setQuickTopic('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '发起讨论失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[#eaecef] bg-white p-3.5 space-y-2.5 text-[11.5px]">
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-semibold text-[#0f172a]">群聊讨论模式（4 模式）</span>
        <span className="text-[10.5px] text-[#64748b]">{cliMembers.length} 名 CLI 成员</span>
      </div>
      <p className="text-[10.5px] leading-4 text-[#71717a]">
        {DISCUSSION_MODE_META[mode].desc}
      </p>

      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
        {(['mentions', 'parallel', 'sequential', 'independent'] as GroupDiscussionMode[]).map((m) => (
          <button
            key={m}
            type="button"
            disabled={busy}
            onClick={() => {
              setMode(m);
              void handleSave(m, maxRounds);
            }}
            className={`rounded-xl border px-2 py-1.5 text-left font-medium transition-colors ${
              mode === m
                ? 'border-[#18181b] bg-[#18181b] text-white'
                : 'border-[#e4e4e7] bg-white text-[#52525b] hover:bg-[#fafafa]'
            }`}
          >
            {DISCUSSION_MODE_META[m].short}
          </button>
        ))}
      </div>

      {(mode === 'sequential' || mode === 'independent') && (
        <div className="space-y-2 rounded-xl bg-[#f8f9fb] p-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[#475569]">最多收敛轮数</span>
            <select
              value={maxRounds}
              onChange={(e) => {
                const n = Number(e.target.value);
                setMaxRounds(n);
                void handleSave(mode, n);
              }}
              className="rounded-lg border border-[#e4e4e7] bg-white px-2 py-0.5 text-[11px]"
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n} 轮
                </option>
              ))}
            </select>
          </div>
          {onStart && !activeRun && (
            <div className="space-y-1.5">
              <textarea
                rows={2}
                value={quickTopic}
                onChange={(e) => setQuickTopic(e.target.value)}
                placeholder="输入议题立即发起结构化讨论（或在主输入框直接发送）..."
                className="w-full rounded-lg border border-[#e4e4e7] bg-white px-2 py-1.5 text-[11px]"
              />
              <button
                type="button"
                disabled={busy || !quickTopic.trim() || cliMembers.length < 2}
                onClick={() => void handleQuickStart()}
                className="w-full rounded-lg bg-[#0f172a] py-1.5 text-[11px] font-semibold text-white hover:bg-[#1e293b] disabled:opacity-40"
              >
                {cliMembers.length < 2 ? '至少需要 2 名 CLI 成员' : `发起${DISCUSSION_MODE_META[mode].short}`}
              </button>
            </div>
          )}
        </div>
      )}

      {activeRun && onControl && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-2.5 space-y-1.5 text-[11px] text-indigo-900">
          <div className="font-semibold">
            进行中：{DISCUSSION_MODE_META[activeRun.mode].short}（{activeRun.status}）
          </div>
          <div className="truncate opacity-80">{activeRun.topic}</div>
          <div className="flex flex-wrap gap-1.5">
            {activeRun.status === 'running' && (
              <button
                type="button"
                onClick={() => void onControl(activeRun.id, 'pause')}
                className="rounded-lg border border-indigo-200 bg-white px-2 py-0.5 text-[10.5px] text-[#0f172a]"
              >
                暂停
              </button>
            )}
            {activeRun.status === 'paused' && (
              <button
                type="button"
                onClick={() => void onControl(activeRun.id, 'resume')}
                className="rounded-lg bg-[#0f172a] px-2 py-0.5 text-[10.5px] text-white"
              >
                继续
              </button>
            )}
            <button
              type="button"
              onClick={() => void onControl(activeRun.id, 'end')}
              className="rounded-lg border border-rose-200 bg-white px-2 py-0.5 text-[10.5px] text-rose-600"
            >
              结束讨论
            </button>
          </div>
        </div>
      )}

      {savedTip && <div className="text-[10.5px] text-emerald-600">{savedTip}</div>}
      {error && <div className="text-[10.5px] text-rose-600">{error}</div>}
    </section>
  );
};
