import React, { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';

type Draft = { text: string };
type Entry<T> = { draft: T; error?: string; removedUntil?: number };
type Handlers<T> = {
  busy: (draft: T) => Promise<boolean>;
  deliver: (draft: T, immediate: boolean) => Promise<void>;
  edit: (draft: T) => void;
};
type Snapshot<T> = { items: Entry<T>[]; sending?: Entry<T> };

// One owner for ordering and in-flight exclusion even when two panes show the same conversation.
class Queue<T extends Draft> {
  listeners = new Set<() => void>();
  handlers = new Map<symbol, Handlers<T>>();
  state: Snapshot<T> = { items: [] };
  private timer?: number;
  private checking = false;
  private fallback?: Handlers<T>;
  constructor(readonly key: string) {}
  snapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  update(items: Entry<T>[], sending = this.state.sending) {
    this.state = { items, sending };
    this.listeners.forEach((f) => f());
  }
  schedule(delay = 0) {
    clearTimeout(this.timer);
    if (!this.state.items.length) {
      this.fallback = undefined;
      if (!this.handlers.size && queues.get(this.key) === this) queues.delete(this.key);
      return;
    }
    this.timer = window.setTimeout(() => void this.drain(), delay);
  }
  add(draft: T, handlers: Handlers<T>) {
    this.fallback = handlers;
    this.update([...this.state.items, { draft }]);
    this.schedule();
  }
  get head() {
    return this.state.items.find((i) => !i.removedUntil);
  }
  get api() {
    return this.handlers.values().next().value || this.fallback;
  }
  async drain() {
    const item = this.head;
    if (!item || item.error || this.checking || this.state.sending || !this.api) return;
    this.checking = true;
    try {
      const busy = await this.api.busy(item.draft);
      if (!busy && this.head === item && !this.state.sending) await this.send(item, false);
      else this.schedule(700);
    } catch (e) {
      if (this.head === item) {
        item.error = String(e);
        this.update(this.state.items);
      } else this.schedule();
    } finally {
      this.checking = false;
    }
  }
  send = async (item = this.head, now = true) => {
    const api = this.api;
    if (!item || item.removedUntil || !this.state.items.includes(item) || this.state.sending || !api) return;
    this.update(this.state.items, item);
    try {
      await api.deliver(item.draft, now);
      this.state = { items: this.state.items.filter((row) => row !== item) };
    } catch (e) {
      item.error = String(e);
      this.state = { items: this.state.items };
    }
    this.update(this.state.items);
    this.schedule(650);
  };
  edit(item: Entry<T>, api: Handlers<T>) {
    if (this.state.sending === item) return;
    api.edit(item.draft);
    this.drop(item);
  }
  drop(item: Entry<T>) {
    this.update(this.state.items.filter((row) => row !== item));
    this.schedule();
  }
  toggle(item: Entry<T>) {
    if (this.state.sending === item) return;
    if (item.removedUntil) delete item.removedUntil;
    else {
      const until = Date.now() + 3000;
      item.removedUntil = until;
      window.setTimeout(() => {
        if (item.removedUntil === until) this.drop(item);
      }, 3000);
    }
    this.update(this.state.items);
    this.schedule();
  }
}
const queues = new Map<string, unknown>();
export function useComposerQueue<T extends Draft>(key: string, api: Handlers<T>) {
  const q = useMemo(() => {
    if (!queues.has(key)) queues.set(key, new Queue<Draft>(key));
    return queues.get(key) as Queue<T>;
  }, [key]);
  const owner = useMemo(() => Symbol(), []);
  useLayoutEffect(() => {
    q.handlers.set(owner, api);
    return () => {
      q.handlers.delete(owner);
    };
  });
  useLayoutEffect(
    () => () => {
      queueMicrotask(() => {
        if (!q.handlers.size && !q.state.items.length) q.schedule();
      });
    },
    [q]
  );

  const state = useSyncExternalStore(q.subscribe, q.snapshot);
  return {
    state,
    add: (draft: T) => q.add(draft, api),
    send: q.send,
    edit: (item: Entry<T>) => q.edit(item, api),
    toggle: (item: Entry<T>) => q.toggle(item)
  };
}
export function ComposerQueueStack<T extends Draft>({
  queue
}: {
  queue: ReturnType<typeof useComposerQueue<T>>;
}) {
  const { items, sending } = queue.state;
  if (!items.length) return null;
  return (
    <div className="composer-queue" aria-label="排队消息">
      {items.map((item, i) => (
        <div key={i}>
          {item.removedUntil ? (
            <>
              <span>消息已删除</span>
              <button type="button" onClick={() => queue.toggle(item)}>
                撤销
              </button>
            </>
          ) : (
            <>
              <span title={item.error || item.draft.text}>
                {item.error ? '发送失败 · ' + item.error + ' · ' : ''}
                {item.draft.text || '附件'}
              </span>
              <button type="button" disabled={!!sending} onClick={() => void queue.send(item)}>
                {sending === item ? '发送中' : '立即纠偏 / 发送'}
              </button>
              <button type="button" disabled={sending === item} onClick={() => queue.edit(item)}>
                编辑
              </button>
              <button type="button" disabled={sending === item} onClick={() => queue.toggle(item)}>
                删除
              </button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
