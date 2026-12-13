import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ChevronRight, Sparkles, X, History } from 'lucide-react';
import {
  catalog,
  intent,
  type Input,
  type Kind,
  type Reply,
  type Request,
  type Ticket,
} from '../../electron/actionCatalog';

type Props = { request: (r: Request) => Promise<Reply>; openGroup: (id: string) => void; settings?: boolean };
export type ActionHandle = { route: (message: string) => boolean | 'busy' };
const labels = { pending: '等待确认', running: '执行中', done: '已完成', cancelled: '已取消', failed: '执行失败' };
const primary = 'rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50';
const muted = 'rounded-xl border border-slate-200 px-3 py-2 text-xs hover:bg-indigo-50';
const input =
  'mt-1 w-full min-w-0 rounded-xl border border-slate-200 bg-transparent px-3 py-2 text-sm outline-none focus:border-indigo-500';
const sections: [string, Kind[]][] = [
  ['设置', ['cli', 'profile', 'workflow', 'reminders', 'display']],
  ['项目', ['overview', 'import', 'project', 'sync', 'invite', 'task', 'review']],
  ['部门与岗位', ['plan', 'department', 'team', 'hire', 'edit', 'archive']],
];

export const MuseActions = forwardRef<ActionHandle, Props>(function MuseActions(
  { request, openGroup, settings },
  ref
) {
  const [view, setView] = useState<Reply>({});
  const [values, setValues] = useState<Input>({});
  const [queue, setQueue] = useState<Ticket[]>([]);
  const [suggestion, suggest] = useState<Reply['suggestion']>();
  const [history, showHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [prompt, setPrompt] = useState('');
  const [offline, setOffline] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const api = useRef(request);
  api.current = request;
  const active = useRef(false);
  const form = view.form,
    ticket = view.ticket;
  const pending = queue.filter((t) => t.status === 'pending').length;
  const upsert = (t: Ticket) => setQueue((q) => [t, ...q.filter((x) => x.id !== t.id)]);
  useEffect(() => {
    let stopped = false,
      fetching = false;
    const poll = async () => {
      if (document.hidden || active.current || fetching || !api.current) return;
      fetching = true;
      const initial = generation.current;
      try {
        const r = await api.current({ op: 'poll' });
        if (stopped || active.current || initial !== generation.current) return;
        if (r.error) throw Error(r.error);
        setOffline(false);
        setQueue(r.queue || []);
        suggest(r.suggestion);
        setView((v) => {
          if (!v.ticket) return v;
          const current = r.queue?.find((t) => t.id === v.ticket?.id);
          if (!current && v.ticket.status === 'pending')
            return {
              ticket: { ...v.ticket, status: 'failed', message: '确认卡已过期或电脑已重启，请先核对实际状态。' },
            };
          return current && current.status !== v.ticket.status ? { ...v, ticket: current } : v;
        });
      } catch {
        if (!stopped) setOffline(true);
      } finally {
        fetching = false;
      }
    };
    void poll();
    const timer = setInterval(poll, 4500);
    document.addEventListener('visibilitychange', poll);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, []);
  const top = () =>
    requestAnimationFrame(() => {
      if (panel.current) panel.current.scrollTop = 0;
    });
  const close = () => {
    setView({});
    showHistory(false);
    setError('');
    setPrompt('');
  };
  async function send(r: Request) {
    if (active.current) return;
    generation.current++;
    active.current = true;
    setBusy(true);
    setError('');
    if (r.op === 'open') {
      setPrompt(r.text || '');
      showHistory(false);
      setView({});
    }
    try {
      const result = await api.current(r);
      if (result.error) throw Error(result.error);
      if (!result.form && !result.ticket) throw Error('请将电脑端升级到支持操作卡的版本');
      if (r.op === 'open' && r.id) suggest(undefined);
      if (result.form) setValues(Object.fromEntries(result.form.fields.map((f) => [f.key, f.value])));
      if (result.ticket) upsert(result.ticket);
      setView(result);
      setOffline(false);
      top();
    } catch (e) {
      setError(e instanceof Error ? e.message : '连接中断，请核对操作记录');
      top();
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  const open = (kind: Kind, text = '', id?: string) => void send({ op: 'open', kind, text, id });
  useImperativeHandle(ref, () => ({
    route(message) {
      const kind = intent(message);
      if (!kind || !api.current) return false;
      if (active.current) {
        setError('请等待当前操作结束');
        return 'busy' as const;
      }
      open(kind, message);
      return true;
    },
  }));
  const record = () => {
    close();
    showHistory(true);
    top();
  };
  const expanded = history || !!form || !!ticket || busy || !!error;
  const launch = (kind: Kind, full = false) => (
    <button
      type="button"
      key={kind}
      disabled={busy}
      className={
        full
          ? 'flex w-full items-center justify-between gap-2 border-b border-slate-100 py-2.5 text-left hover:text-indigo-600'
          : muted
      }
      onClick={() => open(kind)}
    >
      <span>
        {catalog[kind][0]}
        {full && <span className="mt-0.5 block text-xs font-normal text-slate-500">{catalog[kind][1]}</span>}
      </span>
      {full && <ChevronRight size={15} className="shrink-0" />}
    </button>
  );
  return (
    <section
      className={
        'min-w-0 shrink-0 text-sm text-slate-900 ' +
        (settings ? 'mx-3 rounded-2xl bg-white p-3' : 'mx-auto w-full max-w-[800px] px-3')
      }
      aria-label="Muse 操作中心"
    >
      <div className="flex items-center gap-2 py-1">
        <button
          type="button"
          className="flex items-center gap-1 rounded-full bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700"
          disabled={busy}
          onClick={() => open('help')}
        >
          <Sparkles size={14} />
          {settings ? '全部管理功能' : 'Muse 能做什么'}
        </button>
        {suggestion && (
          <button
            type="button"
            disabled={busy}
            className="min-w-0 truncate text-xs text-indigo-600"
            onClick={() => open(suggestion.kind, suggestion.text, suggestion.id)}
          >
            建议 · {catalog[suggestion.kind][0]}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          className="ml-auto flex shrink-0 items-center gap-1 py-1.5 text-xs"
          onClick={record}
        >
          <History size={14} />
          {pending ? '待确认 ' + pending : offline ? '检查连接' : '操作记录'}
        </button>
        {expanded && (
          <button type="button" aria-label="收起操作卡" disabled={busy} onClick={close} className="p-1">
            <X size={17} />
          </button>
        )}
      </div>
      {settings &&
        !expanded &&
        sections.map(([title, kinds]) => (
          <div key={title} className="mt-2">
            <p className="mb-1.5 text-xs text-slate-500">{title}</p>
            <div className="flex flex-wrap gap-1.5">{kinds.map((k) => launch(k))}</div>
          </div>
        ))}
      {expanded && (
        <div
          ref={panel}
          className={
            'mb-2 overflow-y-auto overscroll-contain rounded-2xl border border-indigo-100 bg-white p-3 shadow-sm [overflow-wrap:anywhere] ' +
            (settings ? 'max-h-[65dvh]' : 'max-h-[46dvh]')
          }
        >
          {prompt && <div className="mb-2 text-xs text-slate-500">你 · {prompt}</div>}
          <div className="mb-1 flex items-center justify-between gap-2 font-semibold">
            <span>{history ? '最近 10 分钟' : form?.title || ticket?.title || 'Muse 助手'}</span>
            <span role="status" className="text-xs font-normal text-indigo-600">
              {busy ? '处理中…' : ticket ? labels[ticket.status] : '电脑端处理'}
            </span>
          </div>
          {error && (
            <p role="alert" className="my-2 text-red-600">
              {error}{' '}
              <button
                type="button"
                onClick={() => open(form?.kind || ticket?.kind || 'help', prompt)}
                className="underline"
              >
                重新打开
              </button>
            </p>
          )}
          {history && (
            <>
              {offline && <p>无法连接主机，请恢复连接后核对结果。</p>}
              {!queue.length && <p>这里显示电脑和配对手机的确认卡。暂时没有记录。</p>}
              {queue.map((t) => (
                <button
                  type="button"
                  key={t.id}
                  className="block w-full border-b border-slate-100 py-2 text-left"
                  onClick={() => {
                    showHistory(false);
                    setView({ ticket: t });
                    top();
                  }}
                >
                  {t.title} · {labels[t.status]}
                  <span className="block truncate text-xs text-slate-500">{t.message || t.summary}</span>
                </button>
              ))}
            </>
          )}
          {form && (
            <>
              <p className="whitespace-pre-wrap text-xs leading-5 text-slate-500">{form.detail}</p>
              {form.links?.map((k) => launch(k, true))}
              {form.fields.map((f) => {
                const val = values[f.key] ?? f.value;
                const change = (x: string | string[]) => setValues((old) => ({ ...old, [f.key]: x }));
                if (f.type === 'bool')
                  return (
                    <label key={f.key} className="flex justify-between py-2.5">
                      {f.label}
                      <input
                        className="size-5 accent-indigo-600"
                        type="checkbox"
                        checked={val === '1'}
                        onChange={(e) => change(e.currentTarget.checked ? '1' : '0')}
                      />
                    </label>
                  );
                if (f.type === 'many')
                  return (
                    <fieldset className="mt-3 min-w-0" key={f.key}>
                      <legend>
                        {f.label} · {val.length}
                      </legend>
                      <div className="mt-1 max-h-44 overflow-y-auto rounded-xl bg-slate-50 px-2">
                        {f.options?.map((o) => (
                          <label className="flex items-start gap-2 py-2" key={o.id}>
                            <input
                              type="checkbox"
                              className="mt-0.5 size-4 shrink-0 accent-indigo-600"
                              checked={val.includes(o.id)}
                              onChange={(e) =>
                                change(
                                  e.target.checked ? [...val, o.id] : (val as string[]).filter((x) => x !== o.id)
                                )
                              }
                            />
                            <span>
                              {o.label}
                              <span className="block text-xs text-slate-500">{o.hint}</span>
                            </span>
                          </label>
                        ))}
                        {!f.options?.length && <p className="py-2 text-xs">暂无可选项</p>}
                      </div>
                    </fieldset>
                  );
                return (
                  <label className="mt-3 block" key={f.key}>
                    {f.label}
                    {f.optional ? '（选填）' : ''}
                    {f.type === 'select' ? (
                      <>
                        <select className={input} value={val} onChange={(e) => change(e.target.value)}>
                          {f.options?.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                        <span className="text-xs text-slate-500">
                          {f.options?.find((o) => o.id === val)?.hint}
                        </span>
                      </>
                    ) : f.type === 'long' ? (
                      <textarea rows={3} className={input} value={val} onChange={(e) => change(e.target.value)} />
                    ) : (
                      <input
                        type={f.type}
                        className={input}
                        value={val}
                        onChange={(e) => change(e.target.value)}
                      />
                    )}
                  </label>
                );
              })}
              {form.next && (
                <button
                  type="button"
                  disabled={busy}
                  className={primary + ' mt-3 w-full'}
                  onClick={() => void send({ op: 'submit', id: form.id, values })}
                >
                  {form.next}
                </button>
              )}
            </>
          )}
          {ticket && (
            <>
              <p className="whitespace-pre-wrap text-sm leading-6">{ticket.summary}</p>
              {view.preview && (
                <details className="mt-2 text-xs">
                  <summary>查看脱敏会话片段 · 仅本次预览</summary>
                  <p className="whitespace-pre-wrap py-2">{view.preview}</p>
                </details>
              )}
              {ticket.status === 'pending' && (
                <>
                  <p className="my-2 text-xs text-slate-500">确认卡由电脑和配对手机共享，10 分钟内有效。</p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      className={primary}
                      onClick={() => void send({ op: 'confirm', id: ticket.id })}
                    >
                      确认执行
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className={muted}
                      onClick={() => void send({ op: 'cancel', id: ticket.id })}
                    >
                      取消操作
                    </button>
                  </div>
                </>
              )}
              {ticket.message && (
                <div className="my-2 rounded-xl bg-indigo-50 p-2 text-sm text-indigo-700">{ticket.message}</div>
              )}
              {ticket.groupId && (
                <button type="button" className={primary} onClick={() => openGroup(ticket.groupId!)}>
                  进入项目群
                </button>
              )}
              {ticket.status === 'done' && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {(ticket.kind === 'department'
                    ? ['team', 'hire']
                    : ticket.kind === 'team'
                      ? ['hire']
                      : ticket.kind === 'import' || ticket.kind === 'project'
                        ? ['plan', 'invite', 'task']
                        : ['help']
                  ).map((k) => launch(k as Kind))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
});
