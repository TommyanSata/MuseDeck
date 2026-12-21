import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Code2,
  Download,
  FileUp,
  GitBranch,
  Globe,
  Layers,
  Play,
  Plus,
  Search,
  Shield,
  Sparkles,
  Store,
  Trash2,
  Users,
  X
} from 'lucide-react';
import {
  getDefaultNewWorkflowYaml,
  MAX_WORKFLOW_YAML_BYTES,
  parseAndValidateWorkflowYaml,
  type WorkflowMarketItem,
  type WorkflowStepDef
} from '../../electron/workflowYaml';
import { SegmentedControl } from './ui/SegmentedControl';

interface WorkflowMarketViewProps {
  onUseTemplate: (item: WorkflowMarketItem) => void;
  onOverlayChange?: (open: boolean) => void;
  initialAction?: 'new' | null;
  onInitialActionHandled?: () => void;
}

const MODE_LABELS: Record<WorkflowStepDef['mode'], { label: string; tone: string }> = {
  auto: { label: '自动执行', tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' },
  review: { label: '老板验收', tone: 'bg-amber-500/10 text-amber-600 dark:text-amber-300' },
  collab: { label: '多轮协作', tone: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300' },
  input: { label: '等待输入', tone: 'bg-sky-500/10 text-sky-600 dark:text-sky-300' }
};

export const WorkflowMarketView: React.FC<WorkflowMarketViewProps> = ({
  onUseTemplate,
  onOverlayChange,
  initialAction,
  onInitialActionHandled
}) => {
  const [tab, setTab] = useState<'discover' | 'library'>('discover');
  const [builtin, setBuiltin] = useState<WorkflowMarketItem[]>([]);
  const [library, setLibrary] = useState<WorkflowMarketItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('全部');
  const [selected, setSelected] = useState<WorkflowMarketItem | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Import URL modal
  const [importOpen, setImportOpen] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importing, setImporting] = useState(false);

  // YAML Editor modal (create or edit)
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [editorYaml, setEditorYaml] = useState('');
  const [saving, setSaving] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadMarket = async () => {
    setLoading(true);
    try {
      const res = await window.fmc?.workflowMarketList?.();
      if (res) {
        setBuiltin(res.builtin || []);
        setLibrary(res.library || []);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMarket();
  }, []);

  useEffect(() => {
    onOverlayChange?.(importOpen || editorOpen);
    return () => {
      onOverlayChange?.(false);
    };
  }, [importOpen, editorOpen, onOverlayChange]);

  useEffect(() => {
    if (initialAction === 'new') {
      setEditingId(undefined);
      setEditorYaml(getDefaultNewWorkflowYaml());
      setEditorOpen(true);
      onInitialActionHandled?.();
    }
  }, [initialAction, onInitialActionHandled]);

  const flash = (kind: 'ok' | 'err', text: string) => {
    setNotice({ kind, text });
    window.setTimeout(() => setNotice((prev) => (prev?.text === text ? null : prev)), 3600);
  };

  const activeList = tab === 'discover' ? builtin : library;

  const categories = useMemo(() => {
    const set = new Set<string>(['全部']);
    activeList.forEach((item) => {
      if (item.category) set.add(item.category);
    });
    return Array.from(set);
  }, [activeList]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activeList.filter((item) => {
      if (category !== '全部' && item.category !== category) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        (item.when || '').toLowerCase().includes(q) ||
        item.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [activeList, category, query]);

  const editorValidation = useMemo(() => parseAndValidateWorkflowYaml(editorYaml), [editorYaml]);

  const handleInstall = async (item: WorkflowMarketItem) => {
    const res = await window.fmc?.workflowMarketInstall?.(item.id);
    if (res?.ok) {
      flash('ok', `已安装「${item.name}」到我的模板库`);
      await loadMarket();
    } else {
      flash('err', res?.error || '安装失败');
    }
  };

  const handleDelete = async (item: WorkflowMarketItem) => {
    if (!window.confirm(`确定要从「我的模板库」中移除「${item.name}」吗？`)) return;
    const res = await window.fmc?.workflowMarketDelete?.(item.id);
    if (res?.ok) {
      flash('ok', `已移除「${item.name}」`);
      if (selected?.id === item.id) setSelected(null);
      await loadMarket();
    } else {
      flash('err', res?.error || '移除失败');
    }
  };

  const handleExportYaml = (item: WorkflowMarketItem) => {
    const blob = new Blob([item.yaml], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${item.shortName || item.id}.workflow.yaml`;
    a.click();
    URL.revokeObjectURL(url);
    flash('ok', `已导出 ${a.download}`);
  };

  const handleLocalFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_WORKFLOW_YAML_BYTES) {
      flash('err', `文件过大（${Math.round(file.size / 1024)} KB），工作流 YAML 上限为 256 KB`);
      return;
    }
    const text = await file.text();
    const res = await window.fmc?.workflowMarketSave?.({
      yaml: text,
      source: 'imported',
      tags: ['本地导入']
    });
    if (res?.ok && res.item) {
      flash('ok', `已导入工作流「${res.item.name}」`);
      setTab('library');
      setQuery('');
      setCategory('全部');
      setSelected(res.item);
      await loadMarket();
    } else {
      flash('err', res?.error || 'YAML 校验失败，请检查格式');
    }
  };

  const handleUrlImport = async () => {
    if (!importUrl.trim()) return;
    setImporting(true);
    try {
      const res = await window.fmc?.workflowMarketImportUrl?.(importUrl.trim(), true);
      if (res?.ok && res.item) {
        flash('ok', `已从链接导入「${res.item.name}」`);
        setImportOpen(false);
        setImportUrl('');
        setTab('library');
        setQuery('');
        setCategory('全部');
        setSelected(res.item);
        await loadMarket();
      } else {
        flash('err', res?.error || '远端 YAML 导入失败');
      }
    } finally {
      setImporting(false);
    }
  };

  const openNewEditor = () => {
    setEditingId(undefined);
    setEditorYaml(getDefaultNewWorkflowYaml());
    setEditorOpen(true);
  };

  const openEditEditor = (item: WorkflowMarketItem) => {
    setEditingId(item.source === 'builtin' ? undefined : item.id);
    setEditorYaml(item.yaml);
    setEditorOpen(true);
  };

  const handleSaveEditor = async () => {
    if (!editorValidation.ok) return;
    setSaving(true);
    try {
      const res = await window.fmc?.workflowMarketSave?.({
        id: editingId,
        yaml: editorYaml,
        source: 'library'
      });
      if (res?.ok && res.item) {
        flash('ok', editingId ? `已更新「${res.item.name}」` : `已保存「${res.item.name}」到模板库`);
        setEditorOpen(false);
        setTab('library');
        setSelected(res.item);
        await loadMarket();
      } else {
        flash('err', res?.error || '保存失败');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-sheet)] text-[var(--text-primary)]">
      {/* Header */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--tint)] text-[var(--accent)]">
            <Store className="h-4.5 w-4.5" />
          </div>
          <div>
            <h1 className="text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
              工作流模板市场
            </h1>
            <p className="text-[12px] text-[var(--text-muted)]">
              兼容 Kettu <code className="rounded bg-[var(--bg-subtle)] px-1 text-[11px]">format: 2</code> YAML · 每个步骤自动映射为项目群内一位专属成员
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <SegmentedControl
            label="工作流市场视图"
            value={tab}
            options={[
              ['discover', `发现市场 (${builtin.length})`],
              ['library', `我的模板库 (${library.length})`]
            ]}
            onChange={(next) => {
              setTab(next);
              setCategory('全部');
            }}
          />
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            <Globe className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            URL 导入
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-floating)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            <FileUp className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            本地 YAML
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".yaml,.yml,text/yaml,text/plain"
            className="hidden"
            onChange={(e) => void handleLocalFileImport(e)}
          />
          <button
            type="button"
            data-tone="primary"
            onClick={openNewEditor}
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            新建工作流
          </button>
        </div>
      </header>

      {notice && (
        <div
          className={`mx-6 mt-3 flex items-center gap-2 rounded-xl border px-3 py-2 text-[12px] ${
            notice.kind === 'ok'
              ? 'border-[var(--ok-border)] bg-[var(--ok-bg)] text-[var(--ok-ink)]'
              : 'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-ink)]'
          }`}
        >
          {notice.kind === 'ok' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertCircle className="h-4 w-4 shrink-0" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Filter bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-6 pt-4 pb-2">
        <div className="relative min-w-[220px] flex-1 max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索模板名、适用场景或标签..."
            className="w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-floating)] py-1.5 pr-3 pl-8 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                category === cat
                  ? 'bg-[var(--tint)] text-[var(--accent)]'
                  : 'bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Main content + optional detail inspector */}
      <div className="flex min-h-0 flex-1 overflow-hidden px-6 pb-5 pt-2 gap-4">
        <div className="flex-1 overflow-y-auto pr-1">
          {loading ? (
            <div className="py-16 text-center text-[13px] text-[var(--text-muted)]">正在加载工作流市场...</div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-default)] py-16 text-center">
              <Layers className="mb-2 h-8 w-8 text-[var(--text-muted)] opacity-60" />
              <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                {tab === 'library' ? '我的模板库还是空的' : '没有匹配的工作流模板'}
              </div>
              <p className="mt-1 text-[12px] text-[var(--text-muted)]">
                {tab === 'library'
                  ? '去「发现市场」一键安装精选模板，或直接导入 Kettu format:2 YAML 文件。'
                  : '换个关键词试试，或点击右上角新建自定义工作流。'}
              </p>
              {tab === 'library' && (
                <button
                  type="button"
                  onClick={() => setTab('discover')}
                  className="mt-4 rounded-xl bg-[var(--tint)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent)]"
                >
                  浏览精选市场
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {filtered.map((item) => {
                const isSelected = selected?.id === item.id;
                const hasCrossReview = item.spec.steps.some((s) => Boolean(s.options?.review_of));
                return (
                  <div
                    key={item.id}
                    onClick={() => setSelected(item)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') setSelected(item);
                    }}
                    className={`group flex cursor-pointer flex-col justify-between rounded-2xl border p-4 transition-all ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--bg-floating)] shadow-sm ring-1 ring-[var(--accent)]/25'
                        : 'border-[var(--border-default)] bg-[var(--bg-floating)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                              {item.name}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                            <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5">
                              <Users className="h-3 w-3" />
                              {item.spec.steps.length} 位成员步骤
                            </span>
                            {hasCrossReview && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-amber-600 dark:text-amber-300">
                                <Shield className="h-3 w-3" />
                                交叉审查
                              </span>
                            )}
                            <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5">
                              {item.category}
                            </span>
                          </div>
                        </div>
                        {item.source === 'builtin' && item.installed && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-600 dark:text-emerald-300">
                            <Check className="h-3 w-3" />
                            已安装
                          </span>
                        )}
                      </div>

                      <p className="mt-2.5 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                        {item.description}
                      </p>

                      {/* Mini step flow preview */}
                      <div className="mt-3 flex flex-wrap items-center gap-1 text-[11px] text-[var(--text-muted)]">
                        {item.spec.steps.slice(0, 4).map((step, idx) => (
                          <React.Fragment key={step.id}>
                            <span className="max-w-[110px] truncate rounded-md border border-[var(--border-subtle)] bg-[var(--bg-sheet)] px-1.5 py-0.5 text-[var(--text-primary)]">
                              {idx + 1}. {step.options?.role || step.name}
                            </span>
                            {idx < Math.min(item.spec.steps.length, 4) - 1 && (
                              <ArrowRight className="h-3 w-3 shrink-0 opacity-50" />
                            )}
                          </React.Fragment>
                        ))}
                        {item.spec.steps.length > 4 && (
                          <span className="text-[10.5px]">+{item.spec.steps.length - 4}</span>
                        )}
                      </div>
                    </div>

                    <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onUseTemplate(item);
                        }}
                        data-tone="primary"
                        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium"
                      >
                        <Play className="h-3 w-3" />
                        立即使用
                      </button>

                      <div className="flex items-center gap-1">
                        {item.source === 'builtin' ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleInstall(item);
                            }}
                            className="rounded-lg border border-[var(--border-default)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                          >
                            {item.installed ? '更新副本' : '安装到库'}
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEditEditor(item);
                              }}
                              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                              title="编辑 YAML"
                            >
                              <Code2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDelete(item);
                              }}
                              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger-ink)]"
                              title="从模板库移除"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleExportYaml(item);
                          }}
                          className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                          title="导出 Kettu format:2 YAML"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Detail Inspector */}
        {selected && (
          <aside className="flex w-[380px] shrink-0 flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-floating)]">
            <div className="flex items-start justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3.5">
              <div className="min-w-0">
                <div className="truncate text-[14.5px] font-semibold text-[var(--text-primary)]">
                  {selected.name}
                </div>
                {selected.when && (
                  <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">适用：{selected.when}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              <div className="text-[11.5px] font-medium text-[var(--text-muted)]">
                成员即步骤流程预览（{selected.spec.steps.length} 步）
              </div>
              <ol className="space-y-2.5">
                {selected.spec.steps.map((step, idx) => {
                  const modeMeta = MODE_LABELS[step.mode];
                  return (
                    <li
                      key={step.id}
                      className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sheet)] p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--tint)] text-[11px] font-semibold text-[var(--accent)]">
                            {idx + 1}
                          </span>
                          <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                            {step.name}
                          </span>
                        </div>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${modeMeta.tone}`}>
                          {modeMeta.label}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                        {step.options?.role && (
                          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5">
                            角色：{step.options.role}
                          </span>
                        )}
                        {step.options?.permission && (
                          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5">
                            权限上限：{step.options.permission}
                          </span>
                        )}
                        {step.options?.review_of && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-600 dark:text-amber-300">
                            <GitBranch className="h-3 w-3" />
                            交叉审查：{Array.isArray(step.options.review_of) ? step.options.review_of.join(', ') : step.options.review_of}
                          </span>
                        )}
                      </div>
                      {step.prompt && (
                        <p className="mt-2 line-clamp-3 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                          {step.prompt}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>

            <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] p-3">
              <button
                type="button"
                data-tone="primary"
                onClick={() => onUseTemplate(selected)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2 text-[12.5px] font-medium"
              >
                <Sparkles className="h-3.5 w-3.5" />
                用此流程新建任务
              </button>
              <button
                type="button"
                onClick={() => openEditEditor(selected)}
                className="rounded-xl border border-[var(--border-default)] px-3 py-2 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                查看 / 改写 YAML
              </button>
            </div>
          </aside>
        )}
      </div>

      {/* URL Import Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-lg rounded-2xl border border-[var(--border-default)] bg-[var(--bg-floating)] p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold">从 GitHub / HTTPS 链接导入工作流</h3>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1.5 text-[12px] text-[var(--text-muted)]">
              支持标准 GitHub blob 链接或任意 Raw HTTPS <code className="rounded bg-[var(--bg-subtle)] px-1">workflow.yaml</code> 链接，导入前会自动执行 Kettu format:2 安全与权限上限校验。
            </p>
            <input
              autoFocus
              value={importUrl}
              onChange={(e) => setImportUrl(e.target.value)}
              placeholder="https://github.com/owner/repo/blob/main/workflow.yaml"
              className="mt-3 w-full rounded-xl border border-[var(--border-default)] bg-[var(--bg-sheet)] px-3 py-2 text-[12.5px] outline-none focus:border-[var(--accent)]"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-xl border border-[var(--border-default)] px-3.5 py-1.5 text-[12px]"
              >
                取消
              </button>
              <button
                type="button"
                data-tone="primary"
                disabled={importing || !importUrl.trim()}
                onClick={() => void handleUrlImport()}
                className="rounded-xl px-4 py-1.5 text-[12px] font-medium"
              >
                {importing ? '拉取并校验中...' : '校验并安装'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* YAML Editor Modal */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]">
          <div className="flex h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-floating)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
              <div>
                <h3 className="text-[15px] font-semibold">
                  {editingId ? '编辑工作流 YAML' : '新建 / 另存工作流模板 (format: 2)'}
                </h3>
                <p className="text-[11.5px] text-[var(--text-muted)]">
                  权限上限仅允许 read-only / ask / accept-edits / auto，严禁 full-access
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-3">
              <div className="flex flex-col border-r border-[var(--border-subtle)] md:col-span-2">
                <textarea
                  value={editorYaml}
                  onChange={(e) => setEditorYaml(e.target.value)}
                  spellCheck={false}
                  className="h-full w-full resize-none bg-[var(--bg-sheet)] p-4 font-mono text-[12.5px] leading-relaxed text-[var(--text-primary)] outline-none"
                />
              </div>
              <div className="flex flex-col overflow-y-auto p-4 space-y-3">
                <div className="text-[12px] font-semibold">实时校验结果</div>
                {editorValidation.ok ? (
                  <div className="rounded-xl border border-[var(--ok-border)] bg-[var(--ok-bg)] p-3 text-[12px] text-[var(--ok-ink)]">
                    <div className="font-semibold">校验通过 ✓</div>
                    <div className="mt-1">
                      共 {editorValidation.spec?.steps.length || 0} 个成员步骤
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {editorValidation.issues.map((issue, idx) => (
                      <div
                        key={idx}
                        className={`rounded-lg border p-2 text-[11.5px] ${
                          issue.severity === 'error'
                            ? 'border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-ink)]'
                            : 'border-[var(--warn-border)] bg-[var(--warn-bg)] text-[var(--warn-ink)]'
                        }`}
                      >
                        <div className="font-mono text-[10.5px] opacity-80">{issue.path}</div>
                        <div>{issue.message}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="rounded-xl border border-[var(--border-default)] px-3.5 py-1.5 text-[12px]"
              >
                取消
              </button>
              <button
                type="button"
                data-tone="primary"
                disabled={saving || !editorValidation.ok}
                onClick={() => void handleSaveEditor()}
                className="rounded-xl px-4 py-1.5 text-[12px] font-medium"
              >
                {saving ? '保存中...' : '保存到我的模板库'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
