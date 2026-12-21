import React, { useId, useMemo } from 'react';
import type {
  ParsedWorkflowSpec,
  WorkflowStepBinding,
  WorkflowStepDef,
  WorkflowStepRun,
  WorkflowStepRunStatus
} from '../../../electron/workflowYaml';

interface WorkflowFlowchartSvgProps {
  spec: ParsedWorkflowSpec;
  stepBindings?: Record<string, WorkflowStepBinding>;
  stepRuns?: Record<string, WorkflowStepRun>;
  selectedStepId?: string | null;
  onSelectStep?: (stepId: string) => void;
}

interface PositionedNode {
  step: WorkflowStepDef;
  index: number;
  col: number;
  row: number;
  x: number;
  y: number;
}

interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  isSendBack: boolean;
}

const NODE_W = 196;
const NODE_H = 74;
const COL_GAP = 56;
const ROW_GAP = 28;
const PAD_X = 24;
const PAD_Y = 24;

const MODE_BADGE: Record<WorkflowStepDef['mode'], { text: string; bg: string; fg: string }> = {
  auto: { text: '自动', bg: 'rgba(16,185,129,0.14)', fg: '#10b981' },
  review: { text: '老板验收', bg: 'rgba(245,158,11,0.16)', fg: '#d97706' },
  collab: { text: '协作', bg: 'rgba(99,102,241,0.16)', fg: '#6366f1' },
  input: { text: '输入', bg: 'rgba(14,165,233,0.16)', fg: '#0284c7' }
};

function statusStroke(status?: WorkflowStepRunStatus, selected?: boolean): string {
  if (selected) return 'var(--accent, #594fd8)';
  if (status === 'running') return '#10b981';
  if (status === 'waiting_review') return '#f59e0b';
  if (status === 'done') return '#22c55e';
  if (status === 'failed') return '#ef4444';
  return 'var(--border-strong, rgba(100,116,139,0.35))';
}

export const WorkflowFlowchartSvg: React.FC<WorkflowFlowchartSvgProps> = ({
  spec,
  stepBindings,
  stepRuns,
  selectedStepId,
  onSelectStep
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const arrowId = `wf-arrow-${uid}`;
  const arrowBackId = `wf-arrow-back-${uid}`;

  const layout = useMemo(() => {
    const steps = spec.steps || [];
    const order = new Map<string, number>();
    steps.forEach((s, i) => order.set(s.id, i));

    const edges: FlowEdge[] = [];
    for (const s of steps) {
      const fromOrd = order.get(s.id) ?? 0;
      if (s.next) {
        const list = Array.isArray(s.next) ? s.next : [s.next];
        for (const t of list) {
          if (order.has(t)) {
            edges.push({ from: s.id, to: t, isSendBack: (order.get(t) ?? 0) <= fromOrd });
          }
        }
      }
      if (s.branches) {
        for (const b of s.branches) {
          if (!b.to) continue;
          const list = Array.isArray(b.to) ? b.to : [b.to];
          for (const t of list) {
            if (order.has(t)) {
              edges.push({
                from: s.id,
                to: t,
                label: b.label,
                isSendBack: (order.get(t) ?? 0) <= fromOrd
              });
            }
          }
        }
      }
    }

    // Topological column assignment ignoring send_back edges
    const colMap = new Map<string, number>();
    steps.forEach((s) => colMap.set(s.id, 0));
    for (let pass = 0; pass < steps.length; pass++) {
      let changed = false;
      for (const e of edges) {
        if (e.isSendBack) continue;
        const cFrom = colMap.get(e.from) ?? 0;
        const cTo = colMap.get(e.to) ?? 0;
        if (cTo <= cFrom) {
          colMap.set(e.to, cFrom + 1);
          changed = true;
        }
      }
      if (!changed) break;
    }

    const byCol = new Map<number, WorkflowStepDef[]>();
    steps.forEach((s) => {
      const c = colMap.get(s.id) ?? 0;
      if (!byCol.has(c)) byCol.set(c, []);
      byCol.get(c)!.push(s);
    });

    const maxCol = Math.max(0, ...Array.from(byCol.keys()));
    const maxRows = Math.max(1, ...Array.from(byCol.values()).map((arr) => arr.length));

    const nodes = new Map<string, PositionedNode>();
    for (let c = 0; c <= maxCol; c++) {
      const colSteps = byCol.get(c) || [];
      const colHeight = colSteps.length * NODE_H + Math.max(0, colSteps.length - 1) * ROW_GAP;
      const totalHeight = maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP;
      const yOffset = PAD_Y + (totalHeight - colHeight) / 2;
      colSteps.forEach((step, row) => {
        nodes.set(step.id, {
          step,
          index: order.get(step.id) ?? 0,
          col: c,
          row,
          x: PAD_X + c * (NODE_W + COL_GAP),
          y: yOffset + row * (NODE_H + ROW_GAP)
        });
      });
    }

    const sendBackCount = edges.filter((e) => e.isSendBack).length;
    const width = PAD_X * 2 + (maxCol + 1) * NODE_W + maxCol * COL_GAP;
    const height =
      PAD_Y * 2 +
      maxRows * NODE_H +
      Math.max(0, maxRows - 1) * ROW_GAP +
      (sendBackCount > 0 ? 22 + sendBackCount * 22 : 0);

    return { nodes, edges, width, height };
  }, [spec]);

  return (
    <div className="w-full overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sheet)] p-2">
      <svg
        width={layout.width}
        height={layout.height}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="block min-w-full"
        role="img"
        aria-label={`${spec.name} 流程图`}
      >
        <defs>
          <marker
            id={arrowId}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--text-muted, #94a3b8)" />
          </marker>
          <marker
            id={arrowBackId}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#f59e0b" />
          </marker>
        </defs>

        {/* Edges */}
        {(() => {
          let backTrack = 0;
          return layout.edges.map((edge, idx) => {
            const from = layout.nodes.get(edge.from);
            const to = layout.nodes.get(edge.to);
            if (!from || !to) return null;
            if (edge.isSendBack) {
              const lane = backTrack++;
              const x1 = from.x + NODE_W / 2 + (from === to ? 14 : 0);
              const y1 = from.y + NODE_H;
              const x2 = to.x + NODE_W / 2 - (from === to ? 14 : 0);
              const y2 = to.y + NODE_H;
              const arcY = Math.max(y1, y2) + 24 + lane * 20;
              const d = `M ${x1} ${y1} C ${x1} ${arcY}, ${x2} ${arcY}, ${x2} ${y2 + 3}`;
              return (
                <g key={`${edge.from}-${edge.to}-${idx}`}>
                  <path
                    d={d}
                    fill="none"
                    stroke="#f59e0b"
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    markerEnd={`url(#${arrowBackId})`}
                  />
                  {edge.label && (
                    <text
                      x={(x1 + x2) / 2}
                      y={arcY - 4}
                      textAnchor="middle"
                      fontSize="10"
                      fill="#d97706"
                    >
                      {edge.label.slice(0, 12)}
                    </text>
                  )}
                </g>
              );
            }

            const x1 = from.x + NODE_W;
            const y1 = from.y + NODE_H / 2;
            const x2 = to.x - 3;
            const y2 = to.y + NODE_H / 2;
            const midX = (x1 + x2) / 2;
            const d = `M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`;
            return (
              <g key={`${edge.from}-${edge.to}-${idx}`}>
                <path
                  d={d}
                  fill="none"
                  stroke="var(--border-strong, #94a3b8)"
                  strokeWidth={1.5}
                  markerEnd={`url(#${arrowId})`}
                />
                {edge.label && (
                  <text
                    x={midX}
                    y={(y1 + y2) / 2 - 5}
                    textAnchor="middle"
                    fontSize="9.5"
                    fill="var(--text-muted, #64748b)"
                  >
                    {edge.label.slice(0, 10)}
                  </text>
                )}
              </g>
            );
          });
        })()}

        {/* Nodes */}
        {Array.from(layout.nodes.values()).map(({ step, index, x, y }) => {
          const binding = stepBindings?.[step.id];
          const run = stepRuns?.[step.id];
          const selected = selectedStepId === step.id;
          const modeStyle = MODE_BADGE[step.mode];
          const memberLabel = binding?.memberName || step.options?.role || '待分配成员';
          const permLabel = binding?.permission || step.options?.permission || 'auto';
          const hasReviewOf = Boolean(step.options?.review_of);
          const stroke = statusStroke(run?.status, selected);

          return (
            <g
              key={step.id}
              transform={`translate(${x}, ${y})`}
              onClick={() => onSelectStep?.(step.id)}
              style={{ cursor: onSelectStep ? 'pointer' : 'default' }}
            >
              <rect
                width={NODE_W}
                height={NODE_H}
                rx={12}
                fill="var(--bg-floating, #ffffff)"
                stroke={stroke}
                strokeWidth={selected || run?.status === 'running' || run?.status === 'waiting_review' ? 2 : 1}
              />
              {/* Step number + title */}
              <circle cx={18} cy={22} r={9} fill="var(--tint, #eeedff)" />
              <text
                x={18}
                y={25.5}
                textAnchor="middle"
                fontSize="10"
                fontWeight="700"
                fill="var(--accent, #594fd8)"
              >
                {index + 1}
              </text>
              <text
                x={33}
                y={25}
                fontSize="12"
                fontWeight="600"
                fill="var(--text-primary, #18181b)"
              >
                {step.name.length > 11 ? `${step.name.slice(0, 10)}…` : step.name}
              </text>

              {/* Mode badge top-right */}
              <rect x={NODE_W - 56} y={11} width={48} height={18} rx={9} fill={modeStyle.bg} />
              <text
                x={NODE_W - 32}
                y={23}
                textAnchor="middle"
                fontSize="9.5"
                fontWeight="600"
                fill={modeStyle.fg}
              >
                {modeStyle.text}
              </text>

              {/* Member / Role subtitle */}
              <text
                x={14}
                y={46}
                fontSize="10.5"
                fill="var(--text-secondary, #475569)"
              >
                {memberLabel.length > 16 ? `${memberLabel.slice(0, 15)}…` : memberLabel}
              </text>

              {/* Footer pills: permission & cross-review / run status */}
              <text x={14} y={63} fontSize="9.5" fill="var(--text-muted, #64748b)">
                {permLabel}
                {hasReviewOf ? ' · 交叉审查' : ''}
              </text>
              {run && (
                <text
                  x={NODE_W - 10}
                  y={63}
                  textAnchor="end"
                  fontSize="9.5"
                  fontWeight="600"
                  fill={
                    run.status === 'done'
                      ? '#16a34a'
                      : run.status === 'running'
                        ? '#10b981'
                        : run.status === 'waiting_review'
                          ? '#d97706'
                          : run.status === 'failed'
                            ? '#ef4444'
                            : 'var(--text-muted, #94a3b8)'
                  }
                >
                  {run.status === 'done'
                    ? '✓ 已完成'
                    : run.status === 'running'
                      ? '● 执行中'
                      : run.status === 'waiting_review'
                        ? '◆ 待验收'
                        : run.status === 'failed'
                          ? '✕ 失败'
                          : '待命'}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};
