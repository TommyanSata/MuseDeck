import React, { useEffect, useState } from 'react';

export type TurnStep = { id: string; label: string; detail?: React.ReactNode; status?: string };
export function TurnStepsGroup({
  steps,
  running,
  elapsed
}: {
  steps: TurnStep[];
  running: boolean;
  elapsed?: number;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [running]);
  if (!steps.length) return null;
  const last = steps[steps.length - 1];
  return (
    <div className="turn-steps">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {running && <i className="animate-pulse" />}
        <span className="truncate">{running ? last.label : `${steps.length} 个步骤 · ${last.label}`}</span>
        {elapsed !== undefined && <small>{elapsed}s</small>}
        <span aria-hidden>{open ? '⌃' : '⌄'}</span>
      </button>
      {open && (
        <ol>
          {steps.map((step) => (
            <li key={step.id} data-status={step.status}>
              <div data-selectable>{step.label}</div>
              {step.detail && <div className="mt-1">{step.detail}</div>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// Subscribe only to tasks belonging to this group. Retain the last completed run
// until the next one starts, without rendering assistant text twice.
export function TaskSteps({ tasks }: { tasks: import('../../types').ActiveStreamingTaskItem[] }) {
  const [events, setEvents] = useState<TurnStep[]>([]);
  const taskKey = tasks
    .map((t) => t.taskId)
    .sort()
    .join(',');
  useEffect(() => {
    if (!taskKey) return;
    let disposed = false;
    const live: Record<string, import('../../types').TaskStreamEventRecord[]> = {};
    const publish = () => {
      if (disposed) return;
      const steps: TurnStep[] = [];
      for (const task of tasks) {
        for (const ev of live[task.taskId] || []) {
          if (
            !['tool_use', 'tool_result', 'thinking', 'plan_update', 'steer_sent', 'steer_applied'].includes(
              ev.type
            )
          )
            continue;
          const label =
            ev.type === 'thinking'
              ? '思考中'
              : ev.type === 'plan_update'
                ? '更新子任务'
                : ev.type.startsWith('steer')
                  ? '途中纠偏'
                  : (ev.toolName || '工具') + (ev.type === 'tool_result' ? ' · 返回' : ' · 调用');
          const detail =
            ev.steps?.map((s) => s.step + ' · ' + s.status).join(' / ') || ev.summary || ev.output || ev.text;
          steps.push({
            id: task.taskId + ':' + steps.length,
            label: (task.memberName || task.agentId) + ' · ' + label,
            detail: detail?.slice(0, 1000),
            status: ev.isError ? 'warn' : undefined
          });
        }
      }
      setEvents(steps.slice(-60));
    };
    setEvents([]);
    for (const task of tasks) {
      const id = task.taskId;
      live[id] = [];
      void window.fmc
        .cliGetTaskEvents?.(id)
        .then((list) => {
          if (!disposed && !live[id].length) {
            live[id] = list.slice(-80);
            publish();
          }
        })
        .catch(() => {});
    }
    const off = window.fmc.onEvent?.('task:stream', (payload) => {
      const { taskId, event } = payload as {
        taskId: string;
        event?: import('../../types').TaskStreamEventRecord;
      };
      if (!event || !Object.hasOwn(live, taskId) || event.type === 'assistant_text') return;
      live[taskId] = [...live[taskId].slice(-79), event];
      publish();
    });
    return () => {
      disposed = true;
      off?.();
    };
  }, [taskKey]);
  const current = tasks.map((t) => ({
    id: t.taskId,
    label: (t.memberName || t.agentId) + ' · ' + (t.liveActivity || '执行中'),
    detail: t.model
  }));
  return <TurnStepsGroup running={tasks.length > 0} steps={[...events, ...current]} />;
}
