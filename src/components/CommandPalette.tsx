import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Copy,
  ExternalLink,
  MessageSquare,
  Radio,
  Search,
  Settings,
  Sparkles,
  Stethoscope,
  Terminal,
  Users,
  X
} from 'lucide-react';
import { FmcState, OrgChatGroup } from '../types';

interface CommandItem {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  icon: React.ReactNode;
  onSelect: () => void;
  onPopout?: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  state: FmcState;
  tunnelUrl?: string;
  onClose: () => void;
  onSwitchTab: (tab: 'muse' | 'group' | 'clis' | 'bridge' | 'settings') => void;
  onSelectGroup: (grp: OrgChatGroup) => void;
  onPopoutGroup: (grp: OrgChatGroup) => void;
  onOpenDepartments: () => void;
  onRunTriage: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  state,
  tunnelUrl,
  onClose,
  onSwitchTab,
  onSelectGroup,
  onPopoutGroup,
  onOpenDepartments,
  onRunTriage
}) => {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [toast, setToast] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIdx(0);
      setToast('');
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo<CommandItem[]>(() => {
    const base = (tunnelUrl || state.controlApi.tunnelUrl || `http://127.0.0.1:${state.controlApi.port || 18787}`)
      .trim()
      .replace(/\/+$/, '');
    const mcpUrl = `${base}/mcp`;

    const actions: CommandItem[] = [
      {
        id: 'act-muse',
        group: '快捷导航与工具',
        label: '切换到 Muse 总管',
        subtitle: '回到老板专属总管对话窗',
        icon: <Sparkles className="h-4 w-4 text-amber-500" />,
        onSelect: () => {
          onSwitchTab('muse');
          onClose();
        },
        onPopout: () => {
          void window.fmc.openPopoutWindow({ kind: 'muse', title: 'Muse 总管 — MuseDeck' });
          onClose();
        }
      },
      {
        id: 'act-triage',
        group: '快捷导航与工具',
        label: '一键 AI 排障自检 (Triage)',
        subtitle: '收集脱敏运行日志与状态，唤起本地 CLI 自动诊断问题',
        icon: <Stethoscope className="h-4 w-4 text-emerald-600" />,
        onSelect: () => {
          onRunTriage();
          onClose();
        }
      },
      {
        id: 'act-mcp',
        group: '快捷导航与工具',
        label: '复制外部 Agent MCP 接入地址 (/mcp)',
        subtitle: mcpUrl,
        icon: <Copy className="h-4 w-4 text-indigo-600" />,
        onSelect: () => {
          const snippet = `URL: ${mcpUrl}\nHeader: Authorization: Bearer ${state.controlApi.token}`;
          void navigator.clipboard.writeText(snippet);
          setToast('已复制 MCP 地址与鉴权头');
          setTimeout(() => onClose(), 650);
        }
      },
      {
        id: 'act-depts',
        group: '快捷导航与工具',
        label: '管理部门与员工私聊',
        subtitle: '配置部门主管级联带队或选择员工发起私聊',
        icon: <Building2 className="h-4 w-4 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onOpenDepartments();
          onClose();
        }
      },
      {
        id: 'act-clis',
        group: '快捷导航与工具',
        label: '应用 / CLI 雷达（含自定义 ACP Agent）',
        subtitle: '管理 Codex / Claude / Antigravity / Muse Code / ACP',
        icon: <Terminal className="h-4 w-4 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onSwitchTab('clis');
          onClose();
        }
      },
      {
        id: 'act-bridge',
        group: '快捷导航与工具',
        label: '手机直连 & 公网隧道',
        subtitle: '查看 Tailscale 443 / 手机扫码配对 / 固定配对码',
        icon: <Radio className="h-4 w-4 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onSwitchTab('bridge');
          onClose();
        }
      },
      {
        id: 'act-settings',
        group: '快捷导航与工具',
        label: '软件设置',
        subtitle: '权限模式 / 防休眠 / Muse 自主榜单 / MCP / 更新',
        icon: <Settings className="h-4 w-4 text-[var(--text-secondary)]" />,
        onSelect: () => {
          onSwitchTab('settings');
          onClose();
        }
      }
    ];

    const groups = (state.orgGroups || [])
      .filter((g) => g.projectId !== 'proj-default' && g.id !== 'ogrp-proj-default')
      .map<CommandItem>((g) => ({
      id: `grp-${g.id}`,
      group:
        g.kind === 'department' ? '部门群' : g.kind === 'member_dm' ? '私聊' : '项目群',
      label: g.name,
      subtitle: g.lastMessagePreview || g.description || `${g.memberIds.length} 人`,
      icon:
        g.kind === 'department' ? (
          <Building2 className="h-4 w-4 text-indigo-600" />
        ) : g.kind === 'member_dm' ? (
          <MessageSquare className="h-4 w-4 text-emerald-600" />
        ) : (
          <Users className="h-4 w-4 text-[var(--ink)]" />
        ),
      onSelect: () => {
        onSelectGroup(g);
        onClose();
      },
      onPopout: () => {
        onPopoutGroup(g);
        onClose();
      }
    }));

    const all = [...groups, ...actions];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        (it.subtitle || '').toLowerCase().includes(q) ||
        it.group.toLowerCase().includes(q)
    );
  }, [state, tunnelUrl, query, onClose, onOpenDepartments, onPopoutGroup, onRunTriage, onSelectGroup, onSwitchTab]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  return (
    <div
      onMouseDown={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/35 px-4 pt-[12vh] backdrop-blur-[3px]"
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-[68vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-floating)] shadow-popover"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--line)] bg-[var(--bg-floating)] px-4 py-3.5">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
            <Search className="h-3.5 w-3.5" />
          </div>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIdx((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && items[activeIdx]) {
                e.preventDefault();
                items[activeIdx].onSelect();
              }
            }}
            placeholder="搜索项目群、部门群、私聊，或执行快捷命令（如：排障 / MCP / 独立窗口）..."
            className="flex-1 bg-transparent text-[13.5px] text-[var(--ink)] placeholder-[#94a3b8] outline-none"
          />
          <kbd className="rounded-md border border-[var(--line)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[var(--muted)] shadow-2xs">
            ESC
          </kbd>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--muted)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {toast && (
          <div className="border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-[11.5px] font-medium text-emerald-800">
            {toast}
          </div>
        )}

        <div className="flex-1 overflow-y-auto bg-[var(--bg-subtle)] p-2">
          {items.length === 0 ? (
            <div className="py-10 text-center text-[12.5px] text-[var(--muted)]">未找到匹配的群聊或快捷指令</div>
          ) : (
            <div className="space-y-1">
              {items.map((item, idx) => {
                const selected = idx === activeIdx;
                return (
                  <div
                    key={item.id}
                    onMouseEnter={() => setActiveIdx(idx)}
                    className={`relative flex items-center justify-between gap-2 rounded-xl px-3 py-2 transition-all ${
                      selected
                        ? 'bg-[var(--bg-floating)] shadow-row ring-1 ring-[var(--line)]'
                        : 'hover:bg-[var(--bg-floating)]'
                    }`}
                  >
                    {selected && (
                      <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[#0f172a]" />
                    )}
                    <button
                      type="button"
                      onClick={item.onSelect}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    >
                      <span
                        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                          selected
                            ? 'border-[var(--line)] bg-[var(--bg-subtle)]'
                            : 'border-transparent bg-[var(--bg-subtle)]'
                        }`}
                      >
                        {item.icon}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-semibold text-[var(--ink)]">{item.label}</span>
                          <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--muted)]">
                            {item.group}
                          </span>
                        </div>
                        {item.subtitle && (
                          <div className="truncate text-[11px] text-[var(--muted)]">{item.subtitle}</div>
                        )}
                      </div>
                    </button>

                    {item.onPopout && (
                      <button
                        type="button"
                        onClick={item.onPopout}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--bg-floating)] px-2 py-1 text-[10.5px] font-medium text-[var(--text-secondary)] shadow-2xs transition-colors hover:border-[var(--line)] hover:bg-[#0f172a] hover:text-white"
                        title="直接以独立窗口打开"
                      >
                        <ExternalLink className="h-3 w-3" />
                        独立窗
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--line)] bg-[var(--bg-floating)] px-4 py-2 text-[11px] text-[var(--muted)]">
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rounded border border-[var(--line)] bg-[var(--bg-subtle)] px-1 py-0.2 font-mono text-[10px]">↑↓</kbd>
            移动
            <kbd className="ml-1 rounded border border-[var(--line)] bg-[var(--bg-subtle)] px-1 py-0.2 font-mono text-[10px]">↵</kbd>
            执行
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="rounded border border-[var(--line)] bg-[var(--bg-subtle)] px-1.5 py-0.2 font-mono text-[10px]">Ctrl+K</kbd>
            随时呼出命令面板
          </span>
        </div>
      </div>
    </div>
  );
};
