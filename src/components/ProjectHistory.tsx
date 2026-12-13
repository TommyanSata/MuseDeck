import React, { useEffect, useState } from 'react';
import type { FmcState } from '../types';

export function ProjectHistory({ projects }: { projects: FmcState['projects'] }) {
  const [project, select] = useState('');
  const [pages, setPages] = useState<number[]>([]);
  const [result, setResult] = useState<Awaited<ReturnType<typeof window.fmc.historyPage>>>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const current = projects.some(p => p.id === project) ? project : '';
  useEffect(() => {
    let active = true;
    setError('');
    setResult(undefined);
    if (current) window.fmc.historyPage(current, pages.at(-1))
      .then(data => { if (active) setResult(data); })
      .catch(err => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, [current, pages]);

  const button = 'rounded-lg border bg-white px-3 py-2 text-xs disabled:opacity-40';
  return <section className="space-y-3 px-5 py-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <div className="font-medium text-zinc-900">项目聚合消息</div>
        <p className="text-xs text-zinc-500">按时间从新到旧浏览，每页 50 条。导出包含全部历史。</p>
      </div>
      <div className="flex gap-2">
        <select aria-label="浏览消息的项目" className="max-w-52 rounded-lg border p-2 text-xs"
          value={current} onChange={e => { select(e.target.value); setPages([]); setNotice(''); }}>
          <option value="">选择项目</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button className={button} disabled={!current} onClick={async () => {
          try { setNotice(await window.fmc.exportHistory(current)); }
          catch (err) { setNotice(String(err)); }
        }}>导出 JSONL</button>
      </div>
    </div>
    {notice && <p role="status" className="text-xs">{notice}</p>}
    {current && <div key={current + pages.length} className="rounded-xl border p-3 text-xs">
      <div className="flex items-center gap-2">
        <button className={button} onClick={() => setPages([])}>刷新最新</button>
        <button className={button} disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>上一页</button>
        <span>第 {pages.length + 1} 页</span>
        <button className={button} disabled={!result?.next} onClick={() => {
          if (result?.next) setPages([...pages, result.next]);
        }}>下一页</button>
      </div>
      <div className="mt-2 max-h-80 divide-y overflow-auto">
        {error || (!result ? '读取中…' : !result.items.length ? '暂无消息' : result.items.map(m =>
          <details key={m.id} className="py-2">
            <summary className="cursor-pointer truncate text-zinc-600">
              {new Date(m.createdAt).toLocaleString()} · {m.agentId || m.source} · {m.title || m.content?.slice(0, 90)}
            </summary>
            <pre className="mt-2 whitespace-pre-wrap break-all text-zinc-900">{m.content}</pre>
          </details>))}
      </div>
    </div>}
  </section>;
}
