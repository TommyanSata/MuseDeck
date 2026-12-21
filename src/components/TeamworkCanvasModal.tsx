import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  GitBranch,
  LayoutGrid,
  Link2,
  Loader2,
  Lock,
  Play,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Workflow,
  X
} from 'lucide-react';
import type {
  OrgChatGroup,
  OrgMember,
  TeamworkEdgeItem,
  TeamworkEdgeRelation,
  TeamworkGateOperator,
  TeamworkKvRecord,
  TeamworkNodeItem,
  TeamworkOutputFieldType,
  TeamworkRunRecord,
  TeamworkTemplateId,
  TeamworkWorkflowConfig,
  TeamworkWorkflowRecord
} from '../types';
import { formatOrgMemberDisplay } from './OrgAvatar';

const NODE_W = 212;
const NODE_H = 104;

const TEMPLATES: Array<{ id: TeamworkTemplateId; label: string; tag: string }> = [
  { id: 'autoresearch_sota_loop', label: '科研 AutoResearch 闭环', tag: 'wiki · dual review · continuous' },
  { id: 'engineering_wiki_dual_review', label: '工程 Wiki 双盲审', tag: 'wiki · dual review' },
  { id: 'dev_review_loop', label: '方案→编码→评审闭环', tag: 'review_loop' },
  { id: 'parallel_research_merge', label: '并行调研→汇总落地', tag: 'broadcast + merge' },
  { id: 'three_stage_pipeline', label: '三段接力流水线', tag: 'handoff' },
  { id: 'dual_audit_finalize', label: '初稿→双审→定稿', tag: 'broadcast + merge' }
];

function effectiveRelation(edge: TeamworkEdgeItem, allEdges: TeamworkEdgeItem[]): TeamworkEdgeRelation {
  if (edge.relation === 'review_loop') return 'review_loop';
  let incoming = 0;
  let outgoing = 0;
  for (const e of allEdges) {
    if (e.relation === 'review_loop' && e.id !== edge.id) continue;
    if (e.toNodeId === edge.toNodeId) incoming += 1;
    if (e.fromNodeId === edge.fromNodeId) outgoing += 1;
  }
  if (incoming > 1) return 'merge';
  if (outgoing > 1) return 'broadcast';
  return 'handoff';
}

function relationBadge(rel: TeamworkEdgeRelation, edge: TeamworkEdgeItem): { text: string; color: string } {
  if (rel === 'review_loop') return { text: `评审回环 ≤${edge.maxRounds}轮`, color: '#d97706' };
  if (rel === 'merge') return { text: `汇聚(${edge.mergePolicy === 'any' ? '任一' : '全部'})`, color: '#7c3aed' };
  if (rel === 'broadcast') return { text: '并行广播', color: '#0284c7' };
  return { text: '顺序交接', color: '#4f46e5' };
}

function autoLayoutNodes(
  preset: 'horizontal' | 'vertical',
  nodes: TeamworkNodeItem[],
  edges: TeamworkEdgeItem[]
): TeamworkNodeItem[] {
  if (nodes.length === 0) return [];
  const forwardIn = new Map(nodes.map((n) => [n.id, 0]));
  const forwardOut = new Map(nodes.map((n) => [n.id, [] as string[]]));
  for (const e of edges) {
    if (e.relation === 'review_loop') continue;
    forwardIn.set(e.toNodeId, (forwardIn.get(e.toNodeId) || 0) + 1);
    forwardOut.get(e.fromNodeId)?.push(e.toNodeId);
  }
  const layer = new Map<string, number>();
  const q = nodes.filter((n) => (forwardIn.get(n.id) || 0) === 0).map((n) => n.id);
  if (q.length === 0) q.push(nodes[0]!.id);
  for (const id of q) layer.set(id, 0);
  while (q.length > 0) {
    const cur = q.shift()!;
    const d = layer.get(cur) || 0;
    for (const nxt of forwardOut.get(cur) || []) {
      if ((layer.get(nxt) ?? -1) < d + 1 && d + 1 <= nodes.length) {
        layer.set(nxt, d + 1);
        q.push(nxt);
      }
    }
  }
  const byLayer = new Map<number, TeamworkNodeItem[]>();
  for (const n of nodes) {
    const d = layer.get(n.id) ?? 0;
    const arr = byLayer.get(d) || [];
    arr.push(n);
    byLayer.set(d, arr);
  }
  const posMap = new Map<string, { x: number; y: number }>();
  for (const [d, list] of byLayer.entries()) {
    list.forEach((n, idx) => {
      posMap.set(
        n.id,
        preset === 'horizontal'
          ? { x: 44 + d * 268, y: 48 + idx * 150 }
          : { x: 56 + idx * 252, y: 40 + d * 165 }
      );
    });
  }
  return nodes.map((n) => ({ ...n, ...(posMap.get(n.id) || {}) }));
}

interface TeamworkCanvasModalProps {
  group: OrgChatGroup;
  members: OrgMember[];
  workflows: TeamworkWorkflowRecord[];
  onRefresh: () => Promise<void>;
  onClose: () => void;
}

export const TeamworkCanvasModal: React.FC<TeamworkCanvasModalProps> = ({
  group,
  members,
  workflows,
  onRefresh,
  onClose
}) => {
  const cliMembers = useMemo(
    () => members.filter((m) => m.kind === 'cli'),
    [members]
  );

  const [selectedWfId, setSelectedWfId] = useState<string>(workflows[0]?.id || '');
  const [config, setConfig] = useState<TeamworkWorkflowConfig>(() => {
    const first = workflows[0];
    if (first) {
      return {
        name: first.name,
        description: first.description,
        questionPolicy: first.questionPolicy,
        layoutPreset: first.layoutPreset,
        nodes: first.nodes,
        edges: first.edges,
        draftGoal: first.draftGoal,
        wikiDir: first.wikiDir,
        kickoffTemplate: first.kickoffTemplate,
        stopCondition: first.stopCondition,
        continuousMode: first.continuousMode
      };
    }
    return {
      name: `${group.name} · 编排工作流`,
      description: '',
      questionPolicy: 'auto_resolve',
      layoutPreset: 'horizontal',
      nodes: [],
      edges: [],
      draftGoal: ''
    };
  });

  const [draftPrompt, setDraftPrompt] = useState('');
  const [runGoal, setRunGoal] = useState(workflows[0]?.draftGoal || '');
  const [selectedNodeId, setSelectedNodeId] = useState<string>('');
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>('');
  const [connectingFromId, setConnectingFromId] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [runningAction, setRunningAction] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [metrics, setMetrics] = useState<TeamworkKvRecord[]>([]);
  const [publishingSpace, setPublishingSpace] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const list = await window.fmc.orgListTeamworkMetrics?.(group.id, selectedWfId || undefined);
        if (alive && Array.isArray(list)) setMetrics(list);
      } catch {
        // ignore in mock/test environments
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [group.id, selectedWfId, workflows]);

  const dragRef = useRef<{ nodeId: string; startX: number; startY: number; origX: number; origY: number } | null>(null);

  const selectedWorkflow = useMemo(
    () => workflows.find((w) => w.id === selectedWfId),
    [workflows, selectedWfId]
  );
  const activeRun: TeamworkRunRecord | undefined = selectedWorkflow?.latestRun;

  useEffect(() => {
    if (!selectedWfId && workflows.length > 0) {
      const first = workflows[0]!;
      setSelectedWfId(first.id);
      setConfig({
        name: first.name,
        description: first.description,
        questionPolicy: first.questionPolicy,
        layoutPreset: first.layoutPreset,
        nodes: first.nodes,
        edges: first.edges,
        draftGoal: first.draftGoal,
        wikiDir: first.wikiDir,
        kickoffTemplate: first.kickoffTemplate,
        stopCondition: first.stopCondition,
        continuousMode: first.continuousMode
      });
      setRunGoal(first.draftGoal || first.kickoffTemplate || '');
    }
  }, [workflows, selectedWfId]);

  const loadWorkflowIntoEditor = (wf: TeamworkWorkflowRecord) => {
    setSelectedWfId(wf.id);
    setConfig({
      name: wf.name,
      description: wf.description,
      questionPolicy: wf.questionPolicy,
      layoutPreset: wf.layoutPreset,
      nodes: wf.nodes,
      edges: wf.edges,
      draftGoal: wf.draftGoal,
      wikiDir: wf.wikiDir,
      kickoffTemplate: wf.kickoffTemplate,
      stopCondition: wf.stopCondition,
      continuousMode: wf.continuousMode
    });
    setRunGoal(wf.draftGoal || wf.kickoffTemplate || '');
    setSelectedNodeId('');
    setSelectedEdgeId('');
    setConnectingFromId('');
    setNotice(null);
  };

  const handleMuseDraft = async (templateId?: TeamworkTemplateId) => {
    setDrafting(true);
    setNotice(null);
    try {
      const res = await window.fmc.orgDraftTeamworkWorkflow({
        groupId: group.id,
        prompt: draftPrompt.trim() || (templateId ? '' : '先设计再编码，最后评审最多打回 2 轮'),
        templateId,
        save: false,
        createdBy: 'muse'
      });
      if (!res.ok || !res.config) {
        setNotice({ ok: false, text: res.error || '起草失败' });
        return;
      }
      setSelectedWfId('');
      setConfig(res.config);
      if (res.config.kickoffTemplate) setRunGoal(res.config.kickoffTemplate);
      else if (draftPrompt.trim()) setRunGoal(draftPrompt.trim());
      setSelectedNodeId('');
      setSelectedEdgeId('');
      setNotice({
        ok: true,
        text: `✨ Muse 已起草「${res.config.name}」（${res.config.nodes.length} 节点 / ${res.config.edges.length} 连线），可直接拖拽微调后保存运行`
      });
    } finally {
      setDrafting(false);
    }
  };

  const handleSave = async (): Promise<TeamworkWorkflowRecord | null> => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await window.fmc.orgSaveTeamworkWorkflow({
        id: selectedWfId || undefined,
        groupId: group.id,
        config: { ...config, draftGoal: runGoal.trim() || config.draftGoal }
      });
      if (!res.ok || !res.workflow) {
        setNotice({ ok: false, text: res.error || '保存失败' });
        return null;
      }
      setSelectedWfId(res.workflow.id);
      await onRefresh();
      setNotice({ ok: true, text: `已保存工作流「${res.workflow.name}」(v${res.workflow.revision})` });
      return res.workflow;
    } finally {
      setSaving(false);
    }
  };

  const handleRun = async (continueFromRunId?: string) => {
    setRunningAction(true);
    setNotice(null);
    try {
      const saved = await handleSave();
      if (!saved) return;
      const started = await window.fmc.orgStartTeamworkRun({
        workflowId: saved.id,
        goal: runGoal.trim() || saved.draftGoal || saved.kickoffTemplate || saved.name,
        continueFromRunId
      });
      if (!started.ok) {
        setNotice({ ok: false, text: started.error || '启动失败' });
        return;
      }
      await onRefresh();
      setNotice({
        ok: true,
        text: continueFromRunId
          ? `▶ 已继承上轮成果启动下一 Epoch（${started.run?.id}），关闭此画布仍持续运行`
          : `▶ 工作流已在后台启动（${started.run?.id}），关闭此画布仍持续运行`
      });
    } finally {
      setRunningAction(false);
    }
  };

  const handleStop = async () => {
    if (!activeRun || activeRun.status !== 'running') return;
    setRunningAction(true);
    try {
      await window.fmc.orgStopTeamworkRun(activeRun.id);
      await onRefresh();
      setNotice({ ok: true, text: '已停止当前工作流运行' });
    } finally {
      setRunningAction(false);
    }
  };

  const handleResume = async () => {
    if (!activeRun || activeRun.status === 'running') return;
    setRunningAction(true);
    setNotice(null);
    try {
      const res = await window.fmc.orgResumeTeamworkRun(activeRun.id);
      if (!res.ok) {
        setNotice({ ok: false, text: res.error || '断点续跑失败' });
        return;
      }
      await onRefresh();
      setNotice({ ok: true, text: `🔁 已从断点续跑工作流（跳过已完成节点）` });
    } finally {
      setRunningAction(false);
    }
  };

  const handlePublishMetricsSpace = async () => {
    if (!selectedWfId) return;
    setPublishingSpace(true);
    setNotice(null);
    try {
      const res = await window.fmc.orgPublishTeamworkMetricsSpace(group.id, selectedWfId);
      setNotice(
        res.ok
          ? { ok: true, text: `📊 已发布「${res.title || '指标看板'}」至交互空间，桌面端与手机 /m 均可直接查看` }
          : { ok: false, text: res.error || '发布指标看板失败' }
      );
    } finally {
      setPublishingSpace(false);
    }
  };

  const handleAddScriptNode = () => {
    const id = `n_script_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const nextNode: TeamworkNodeItem = {
      id,
      nodeKind: 'script',
      memberId: '__script__',
      memberName: '评测脚本',
      cliId: 'script',
      phaseLabel: '评测门禁',
      role: '运行本机评测/单测命令并输出 JSON 指标',
      scriptCommand: 'echo \'{"metric": 0}\'',
      scriptTimeoutSec: 300,
      scriptRequiresApproval: true,
      metricKey: 'sota_metric',
      metricDirection: 'higher_is_better',
      x: 52 + (config.nodes.length % 4) * 250,
      y: 52 + Math.floor(config.nodes.length / 4) * 148
    };
    setConfig((prev) => ({ ...prev, nodes: [...prev.nodes, nextNode] }));
    setSelectedNodeId(id);
    setSelectedEdgeId('');
  };

  const handleAddNode = () => {
    const firstMember = cliMembers[0];
    if (!firstMember) {
      setNotice({ ok: false, text: '请先在项目群里拉入至少 1 名 CLI 成员' });
      return;
    }
    const id = `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const nextNode: TeamworkNodeItem = {
      id,
      memberId: firstMember.id,
      memberName: formatOrgMemberDisplay(firstMember),
      cliId: firstMember.cliId || 'codex',
      model: firstMember.model,
      role: firstMember.persona || '执行本步骤任务并输出可验收结论',
      x: 52 + (config.nodes.length % 4) * 250,
      y: 52 + Math.floor(config.nodes.length / 4) * 148
    };
    setConfig((prev) => ({ ...prev, nodes: [...prev.nodes, nextNode] }));
    setSelectedNodeId(id);
    setSelectedEdgeId('');
  };

  const handleCompleteConnect = (targetNodeId: string) => {
    if (!connectingFromId || connectingFromId === targetNodeId) {
      setConnectingFromId('');
      return;
    }
    const exists = config.edges.some(
      (e) => e.fromNodeId === connectingFromId && e.toNodeId === targetNodeId
    );
    if (exists) {
      setNotice({ ok: false, text: '这两个节点之间已存在同方向连线' });
      setConnectingFromId('');
      return;
    }
    // Check if reverse path exists -> default to review_loop!
    const reverseExists = config.edges.some(
      (e) => e.fromNodeId === targetNodeId && e.toNodeId === connectingFromId
    );
    const id = `e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const newEdge: TeamworkEdgeItem = {
      id,
      fromNodeId: connectingFromId,
      toNodeId: targetNodeId,
      relation: reverseExists ? 'review_loop' : 'handoff',
      taskPrompt: reverseExists ? '根据评审问题清单修改并重提验收' : '承接上游产物完成下一步',
      mergePolicy: 'all',
      maxRounds: 2,
      payloadMode: 'full_reply'
    };
    setConfig((prev) => ({ ...prev, edges: [...prev.edges, newEdge] }));
    setSelectedEdgeId(id);
    setSelectedNodeId('');
    setConnectingFromId('');
  };

  const selectedNode = config.nodes.find((n) => n.id === selectedNodeId);
  const selectedEdge = config.edges.find((e) => e.id === selectedEdgeId);

  const canvasWidth = Math.max(
    860,
    ...config.nodes.map((n) => n.x + NODE_W + 90)
  );
  const canvasHeight = Math.max(
    460,
    ...config.nodes.map((n) => n.y + NODE_H + 90)
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 backdrop-blur-xs"
      data-testid="teamwork-canvas-modal"
    >
      <div className="flex h-[88vh] w-[94vw] max-w-[1440px] flex-col overflow-hidden rounded-2xl border border-[#dce0e8] bg-white shadow-2xl">
        {/* Top Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#eaedf2] bg-[#fafbfc] px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <Workflow className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[13.5px] font-bold text-[#0f172a]">团队编排 DAG 画布</span>
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10.5px] font-medium text-indigo-700">
                  {group.name}
                </span>
                {activeRun?.status === 'running' && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    后台运行中
                  </span>
                )}
              </div>
              <div className="text-[11px] text-[#64748b]">
                支持顺序交接 · 并行广播 · 结果汇聚 · 有界评审回环 · 一句话让 Muse 起草工作流
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleAddNode}
              className="inline-flex items-center gap-1 rounded-xl border border-[#dce0e8] bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-[#0f172a] hover:bg-[#f4f5f7]"
            >
              <Plus className="h-3.5 w-3.5" />
              AI 节点
            </button>
            <button
              type="button"
              onClick={handleAddScriptNode}
              className="inline-flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11.5px] font-medium text-emerald-800 hover:bg-emerald-100"
              title="添加本机可执行评测/单测脚本节点（支持原生审批与指标记录）"
            >
              <Terminal className="h-3.5 w-3.5" />
              脚本节点
            </button>
            <button
              type="button"
              onClick={() =>
                setConfig((prev) => ({
                  ...prev,
                  layoutPreset: 'horizontal',
                  nodes: autoLayoutNodes('horizontal', prev.nodes, prev.edges)
                }))
              }
              className="inline-flex items-center gap-1 rounded-xl border border-[#dce0e8] bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-[#475569] hover:bg-[#f4f5f7]"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              自动横排
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-[11.5px] font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              保存草图
            </button>
            {activeRun?.status === 'running' ? (
              <button
                type="button"
                disabled={runningAction}
                onClick={() => void handleStop()}
                className="inline-flex items-center gap-1 rounded-xl bg-rose-600 px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                <Square className="h-3 w-3 fill-current" />
                停止运行
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                {activeRun && (activeRun.status === 'stopped' || activeRun.status === 'failed') && (
                  <button
                    type="button"
                    disabled={runningAction}
                    onClick={() => void handleResume()}
                    className="inline-flex items-center gap-1 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11.5px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                    title="从中断/失败处断点续跑，自动跳过已完成节点"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    断点续跑
                  </button>
                )}
                {config.continuousMode && activeRun && activeRun.status === 'completed' && (
                  <button
                    type="button"
                    disabled={runningAction || config.nodes.length === 0}
                    onClick={() => void handleRun(activeRun.id)}
                    className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    title="继承上一 Epoch 阶段产出与指标结论，开启下一轮持续迭代"
                  >
                    <Play className="h-3.5 w-3.5" />
                    继续下一 Epoch
                  </button>
                )}
                <button
                  type="button"
                  disabled={runningAction || config.nodes.length === 0}
                  onClick={() => void handleRun()}
                  className="inline-flex items-center gap-1 rounded-xl bg-[#0f172a] px-3.5 py-1.5 text-[11.5px] font-semibold text-white hover:bg-[#1e293b] disabled:opacity-50"
                >
                  {runningAction ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  保存并后台运行
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl p-1.5 text-[#64748b] hover:bg-[#eef0f5] hover:text-[#0f172a]"
              title="关闭画布"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Muse One-Sentence Draft Bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[#eaedf2] bg-indigo-50/45 px-4 py-2">
          <Sparkles className="h-4 w-4 shrink-0 text-indigo-600" />
          <input
            type="text"
            value={draftPrompt}
            onChange={(e) => setDraftPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleMuseDraft();
              }
            }}
            placeholder="一句话让 Muse 起草工作流，如：先并行调研认证方案，汇总后由主程编码，最后评审最多打回 2 轮..."
            className="min-w-[260px] flex-1 rounded-xl border border-indigo-200 bg-white px-3 py-1.5 text-[12px] text-[#0f172a] placeholder:text-[#94a3b8] focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="button"
            disabled={drafting}
            onClick={() => void handleMuseDraft()}
            className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-indigo-600 px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {drafting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            Muse 起草
          </button>
          <div className="flex flex-wrap items-center gap-1">
            {TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                disabled={drafting}
                onClick={() => void handleMuseDraft(tpl.id)}
                className="rounded-lg border border-indigo-200/80 bg-white px-2 py-1 text-[10.5px] font-medium text-indigo-700 hover:bg-indigo-50"
              >
                {tpl.label}
              </button>
            ))}
          </div>
        </div>

        {notice && (
          <div
            className={`flex items-center justify-between border-b px-4 py-1.5 text-[11.5px] font-medium ${
              notice.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-700'
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Main 3-Column Body */}
        <div className="flex min-h-0 flex-1">
          {/* Left: Saved Workflows */}
          <aside className="flex w-52 shrink-0 flex-col border-r border-[#eaedf2] bg-[#fafbfc] p-2.5">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-[11px] font-semibold text-[#64748b]">
                本群工作流 ({workflows.length})
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedWfId('');
                  setConfig({
                    name: `${group.name} · 新编排`,
                    description: '',
                    questionPolicy: 'auto_resolve',
                    layoutPreset: 'horizontal',
                    nodes: [],
                    edges: [],
                    draftGoal: ''
                  });
                  setRunGoal('');
                  setSelectedNodeId('');
                  setSelectedEdgeId('');
                }}
                className="rounded-lg px-1.5 py-0.5 text-[10.5px] font-medium text-indigo-600 hover:bg-indigo-50"
              >
                + 新建
              </button>
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto">
              {workflows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[#d4d8e2] p-3 text-[11px] text-[#94a3b8]">
                  还没有保存的工作流。可在上方一句话让 Muse 自动起草！
                </div>
              ) : (
                workflows.map((wf) => {
                  const isSel = wf.id === selectedWfId;
                  const st = wf.latestRun?.status;
                  return (
                    <button
                      key={wf.id}
                      type="button"
                      onClick={() => loadWorkflowIntoEditor(wf)}
                      className={`w-full rounded-xl border p-2 text-left transition-colors ${
                        isSel
                          ? 'border-indigo-500 bg-indigo-50/70 text-[#0f172a]'
                          : 'border-[#e5e7ee] bg-white text-[#475569] hover:bg-[#f4f5f7]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[11.5px] font-semibold">{wf.name}</span>
                        {st === 'running' && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-emerald-600" />}
                        {st === 'completed' && <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />}
                        {st === 'failed' && <AlertCircle className="h-3 w-3 shrink-0 text-rose-500" />}
                      </div>
                      <div className="mt-0.5 text-[10px] text-[#94a3b8]">
                        {wf.nodes.length} 节点 · {wf.edges.length} 连线
                        {wf.createdBy === 'muse' ? ' · ✨Muse' : ''}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Center: Interactive DAG Canvas */}
          <div className="relative flex min-w-0 flex-1 flex-col bg-[#f6f8fb]">
            {/* Goal bar */}
            <div className="flex items-center gap-2 border-b border-[#e5e7ee] bg-white px-3.5 py-2">
              <span className="shrink-0 text-[11px] font-semibold text-[#475569]">本次执行总目标</span>
              <input
                type="text"
                value={runGoal}
                onChange={(e) => setRunGoal(e.target.value)}
                placeholder="输入本次启动工作流要交付的具体目标（留空则使用工作流默认说明）..."
                className="min-w-0 flex-1 rounded-lg border border-[#dce0e8] bg-[#f8fafc] px-2.5 py-1 text-[12px] text-[#0f172a] focus:border-indigo-500 focus:bg-white focus:outline-none"
              />
              {connectingFromId && (
                <button
                  type="button"
                  onClick={() => setConnectingFromId('')}
                  className="rounded-lg bg-amber-100 px-2.5 py-1 text-[11px] font-semibold text-amber-900"
                >
                  连线中：请点选目标节点（点此取消）
                </button>
              )}
            </div>

            <div
              className="relative flex-1 overflow-auto"
              style={{
                backgroundImage: 'radial-gradient(#cbd5e1 1px, transparent 1px)',
                backgroundSize: '20px 20px'
              }}
              onMouseMove={(e) => {
                const drag = dragRef.current;
                if (!drag) return;
                const dx = e.clientX - drag.startX;
                const dy = e.clientY - drag.startY;
                setConfig((prev) => ({
                  ...prev,
                  layoutPreset: 'free',
                  nodes: prev.nodes.map((n) =>
                    n.id === drag.nodeId
                      ? { ...n, x: Math.max(16, Math.round(drag.origX + dx)), y: Math.max(16, Math.round(drag.origY + dy)) }
                      : n
                  )
                }));
              }}
              onMouseUp={() => {
                dragRef.current = null;
              }}
              onClick={() => {
                setSelectedNodeId('');
                setSelectedEdgeId('');
              }}
            >
              {config.nodes.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-[#64748b]">
                  <Workflow className="h-10 w-10 text-indigo-300" />
                  <div className="text-[13px] font-semibold text-[#0f172a]">画布为空</div>
                  <div className="max-w-md text-[12px]">
                    在上方输入一句话点击「Muse 起草」或任选一套模板，即可毫秒生成可拖拽、可连线、支持并行广播/汇聚/评审回环的多 Agent 编排工作流。
                  </div>
                </div>
              ) : (
                <div className="relative" style={{ width: canvasWidth, height: canvasHeight }}>
                  {/* SVG Edges Layer */}
                  <svg
                    width={canvasWidth}
                    height={canvasHeight}
                    className="pointer-events-none absolute inset-0"
                  >
                    <defs>
                      <marker id="tw-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="#6366f1" />
                      </marker>
                      <marker id="tw-arrow-rev" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                        <path d="M 0 1 L 10 5 L 0 9 z" fill="#d97706" />
                      </marker>
                    </defs>
                    {config.edges.map((edge) => {
                      const from = config.nodes.find((n) => n.id === edge.fromNodeId);
                      const to = config.nodes.find((n) => n.id === edge.toNodeId);
                      if (!from || !to) return null;
                      const rel = effectiveRelation(edge, config.edges);
                      const isRev = rel === 'review_loop';
                      const badge = relationBadge(rel, edge);
                      const est = activeRun?.edgeStates?.[edge.id];
                      const isSel = edge.id === selectedEdgeId;

                      const x1 = isRev ? from.x + NODE_W / 2 : from.x + NODE_W;
                      const y1 = isRev ? from.y + NODE_H : from.y + NODE_H / 2;
                      const x2 = isRev ? to.x + NODE_W / 2 : to.x;
                      const y2 = isRev ? to.y + NODE_H : to.y + NODE_H / 2;

                      let pathD = '';
                      let midX = (x1 + x2) / 2;
                      let midY = (y1 + y2) / 2;
                      if (isRev) {
                        const drop = Math.max(y1, y2) + 56;
                        pathD = `M ${x1} ${y1} C ${x1} ${drop}, ${x2} ${drop}, ${x2} ${y2}`;
                        midY = drop - 10;
                      } else {
                        const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);
                        pathD = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
                      }

                      const strokeColor =
                        est?.status === 'failed'
                          ? '#e11d48'
                          : est?.status === 'completed'
                            ? '#10b981'
                            : isSel
                              ? '#0f172a'
                              : badge.color;

                      return (
                        <g
                          key={edge.id}
                          className="pointer-events-auto cursor-pointer"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            setSelectedEdgeId(edge.id);
                            setSelectedNodeId('');
                          }}
                        >
                          <path d={pathD} fill="none" stroke="transparent" strokeWidth={14} />
                          <path
                            d={pathD}
                            fill="none"
                            stroke={strokeColor}
                            strokeWidth={isSel ? 3 : 2}
                            strokeDasharray={isRev ? '6 4' : est?.status === 'running' ? '5 4' : undefined}
                            markerEnd={isRev ? 'url(#tw-arrow-rev)' : 'url(#tw-arrow)'}
                          />
                          <g transform={`translate(${midX}, ${midY})`}>
                            <rect
                              x={-44}
                              y={-11}
                              width={88}
                              height={22}
                              rx={11}
                              fill={isSel ? '#0f172a' : '#ffffff'}
                              stroke={strokeColor}
                              strokeWidth={1.2}
                            />
                            <text
                              textAnchor="middle"
                              dominantBaseline="central"
                              fontSize={10}
                              fontWeight={600}
                              fill={isSel ? '#ffffff' : strokeColor}
                            >
                              {badge.text}
                            </text>
                          </g>
                        </g>
                      );
                    })}
                  </svg>

                  {/* HTML Interactive Nodes Layer */}
                  {config.nodes.map((node) => {
                    const nst = activeRun?.nodeStates?.[node.id];
                    const isSel = node.id === selectedNodeId;
                    const isConnectSrc = node.id === connectingFromId;
                    const statusBorder =
                      nst?.status === 'running'
                        ? 'border-indigo-500 ring-2 ring-indigo-200'
                        : nst?.status === 'blocked'
                          ? 'border-amber-500 ring-2 ring-amber-200'
                          : nst?.status === 'completed'
                            ? 'border-emerald-400'
                            : nst?.status === 'failed'
                              ? 'border-rose-400'
                              : isSel
                                ? 'border-[#0f172a] ring-2 ring-slate-200'
                                : 'border-[#dce0e8]';

                    return (
                      <div
                        key={node.id}
                        data-testid={`teamwork-node-${node.id}`}
                        style={{ left: node.x, top: node.y, width: NODE_W, height: NODE_H }}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (connectingFromId && connectingFromId !== node.id) {
                            handleCompleteConnect(node.id);
                            return;
                          }
                          setSelectedNodeId(node.id);
                          setSelectedEdgeId('');
                        }}
                        className={`absolute flex flex-col justify-between rounded-2xl border bg-white p-2.5 shadow-sm transition-shadow select-none hover:shadow-md ${statusBorder}`}
                      >
                        <div
                          onMouseDown={(ev) => {
                            if (connectingFromId) return;
                            ev.stopPropagation();
                            dragRef.current = {
                              nodeId: node.id,
                              startX: ev.clientX,
                              startY: ev.clientY,
                              origX: node.x,
                              origY: node.y
                            };
                          }}
                          className="flex cursor-grab items-center justify-between gap-1.5 active:cursor-grabbing"
                        >
                          <span className="truncate text-[12px] font-bold text-[#0f172a]">
                            {node.nodeKind === 'script' ? '⚡ ' : ''}
                            {node.memberName}
                          </span>
                          <span className="shrink-0 rounded-full bg-[#f1f5f9] px-1.5 py-0.5 text-[9.5px] font-semibold text-[#475569]">
                            {nst?.status === 'running'
                              ? '运行中'
                              : nst?.status === 'queued'
                                ? '排队锁'
                                : nst?.status === 'blocked'
                                  ? '待确认'
                                  : nst?.status === 'completed'
                                    ? `完成${nst.roundsCompleted > 1 ? `×${nst.roundsCompleted}` : ''}`
                                    : nst?.status === 'failed'
                                      ? '失败'
                                      : node.nodeKind === 'script'
                                        ? '脚本'
                                        : node.cliId}
                          </span>
                        </div>

                        <div className="line-clamp-2 text-[11px] leading-snug text-[#64748b]">
                          {node.phaseLabel && (
                            <span className="mr-1 rounded bg-indigo-50 px-1 py-0.2 text-[9.5px] font-semibold text-indigo-700">
                              {node.phaseLabel}
                            </span>
                          )}
                          {node.workspaceMode === 'worktree' && (
                            <span className="mr-1 rounded bg-violet-50 px-1 py-0.2 text-[9.5px] font-semibold text-violet-700">
                              worktree
                            </span>
                          )}
                          {node.resourcePool && (
                            <span className="mr-1 rounded bg-sky-50 px-1 py-0.2 text-[9.5px] font-semibold text-sky-700">
                              锁:{node.resourcePool}
                            </span>
                          )}
                          {node.outputSchema && node.outputSchema.length > 0 && (
                            <span className="mr-1 rounded bg-teal-50 px-1 py-0.2 text-[9.5px] font-semibold text-teal-700">
                              JSON
                            </span>
                          )}
                          {node.accessMode === 'read_only' && (
                            <span className="mr-1 rounded bg-amber-50 px-1 py-0.2 text-[9.5px] font-semibold text-amber-700">
                              只读
                            </span>
                          )}
                          {node.role || '点击右侧编辑该节点职责'}
                        </div>

                        <div className="flex items-center justify-between text-[10px] text-[#94a3b8]">
                          <span className="truncate font-mono">
                            {nst?.metricRecorded
                              ? `${nst.metricRecorded.improved ? '🏆 ' : ''}${nst.metricRecorded.key}=${nst.metricRecorded.value}`
                              : nst?.queueReason || (node.nodeKind === 'script' ? node.scriptCommand : node.model || node.cliId)}
                          </span>
                          <button
                            type="button"
                            title="从此节点拉出连线"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setConnectingFromId(isConnectSrc ? '' : node.id);
                            }}
                            className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                              isConnectSrc
                                ? 'bg-amber-500 text-white'
                                : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                            }`}
                          >
                            <Link2 className="h-2.5 w-2.5" />
                            连线
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Right: Inspector Panel */}
          <aside className="flex w-72 shrink-0 flex-col overflow-y-auto border-l border-[#eaedf2] bg-white p-3.5">
            {selectedNode ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-bold text-[#0f172a]">节点属性</span>
                  <button
                    type="button"
                    onClick={() => {
                      setConfig((prev) => ({
                        ...prev,
                        nodes: prev.nodes.filter((n) => n.id !== selectedNode.id),
                        edges: prev.edges.filter(
                          (e) => e.fromNodeId !== selectedNode.id && e.toNodeId !== selectedNode.id
                        )
                      }));
                      setSelectedNodeId('');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    删除
                  </button>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">节点类型</label>
                  <select
                    value={selectedNode.nodeKind || 'agent'}
                    onChange={(e) => {
                      const nextKind = e.target.value as 'agent' | 'script';
                      const first = cliMembers[0];
                      setConfig((prev) => ({
                        ...prev,
                        nodes: prev.nodes.map((n) =>
                          n.id === selectedNode.id
                            ? nextKind === 'script'
                              ? {
                                  ...n,
                                  nodeKind: 'script',
                                  memberId: '__script__',
                                  memberName: n.memberName || '评测脚本',
                                  cliId: 'script',
                                  model: undefined,
                                  scriptCommand: n.scriptCommand || 'echo \'{"metric": 0}\'',
                                  scriptTimeoutSec: n.scriptTimeoutSec || 300,
                                  scriptRequiresApproval: n.scriptRequiresApproval !== false
                                }
                              : {
                                  ...n,
                                  nodeKind: 'agent',
                                  memberId: first?.id || n.memberId,
                                  memberName: first ? formatOrgMemberDisplay(first) : n.memberName,
                                  cliId: first?.cliId || 'codex',
                                  model: first?.model
                                }
                            : n
                        )
                      }));
                    }}
                    className="w-full rounded-xl border border-[#dce0e8] bg-white px-2.5 py-1.5 text-[12px]"
                  >
                    <option value="agent">AI 员工节点</option>
                    <option value="script">本机评测/命令脚本节点</option>
                  </select>
                </div>

                {selectedNode.nodeKind === 'script' ? (
                  <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/40 p-2.5">
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-emerald-900">显示名称</label>
                      <input
                        type="text"
                        value={selectedNode.memberName}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            nodes: prev.nodes.map((n) =>
                              n.id === selectedNode.id ? { ...n, memberName: e.target.value } : n
                            )
                          }))
                        }
                        className="w-full rounded-lg border border-emerald-200 bg-white px-2 py-1 text-[11.5px]"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-semibold text-emerald-900">
                        执行命令（在项目目录或上游 worktree 中运行）
                      </label>
                      <textarea
                        rows={2}
                        placeholder="如：python eval.py --json 或 npm test"
                        value={selectedNode.scriptCommand || ''}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            nodes: prev.nodes.map((n) =>
                              n.id === selectedNode.id ? { ...n, scriptCommand: e.target.value } : n
                            )
                          }))
                        }
                        className="w-full rounded-lg border border-emerald-200 bg-white p-1.5 font-mono text-[11px]"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5 text-[11px] text-emerald-950">
                        <input
                          type="checkbox"
                          checked={selectedNode.scriptRequiresApproval !== false}
                          onChange={(e) =>
                            setConfig((prev) => ({
                              ...prev,
                              nodes: prev.nodes.map((n) =>
                                n.id === selectedNode.id ? { ...n, scriptRequiresApproval: e.target.checked } : n
                              )
                            }))
                          }
                        />
                        <span>运行前需老板审批</span>
                      </label>
                      <input
                        type="number"
                        min={5}
                        max={3600}
                        title="超时时间（秒）"
                        value={selectedNode.scriptTimeoutSec || 300}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            nodes: prev.nodes.map((n) =>
                              n.id === selectedNode.id
                                ? { ...n, scriptTimeoutSec: Math.min(3600, Math.max(5, Number(e.target.value) || 300)) }
                                : n
                            )
                          }))
                        }
                        className="w-16 rounded-lg border border-emerald-200 bg-white px-1.5 py-1 text-[11px]"
                      />
                    </div>
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">执行成员</label>
                    <select
                      value={selectedNode.memberId}
                      onChange={(e) => {
                        const m = cliMembers.find((x) => x.id === e.target.value);
                        if (!m) return;
                        setConfig((prev) => ({
                          ...prev,
                          nodes: prev.nodes.map((n) =>
                            n.id === selectedNode.id
                              ? {
                                  ...n,
                                  memberId: m.id,
                                  memberName: formatOrgMemberDisplay(m),
                                  cliId: m.cliId || 'codex',
                                  model: m.model
                                }
                              : n
                          )
                        }));
                      }}
                      className="w-full rounded-xl border border-[#dce0e8] bg-white px-2.5 py-1.5 text-[12px]"
                    >
                      {cliMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          {formatOrgMemberDisplay(m)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">节点职责说明 (DO)</label>
                  <textarea
                    rows={3}
                    value={selectedNode.role}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        nodes: prev.nodes.map((n) =>
                          n.id === selectedNode.id ? { ...n, role: e.target.value } : n
                        )
                      }))
                    }
                    className="w-full rounded-xl border border-[#dce0e8] bg-[#f8fafc] p-2 text-[12px] focus:border-indigo-500 focus:bg-white focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">阶段标签</label>
                    <input
                      type="text"
                      placeholder="如 Phase 1 · 探索"
                      value={selectedNode.phaseLabel || ''}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          nodes: prev.nodes.map((n) =>
                            n.id === selectedNode.id ? { ...n, phaseLabel: e.target.value || undefined } : n
                          )
                        }))
                      }
                      className="w-full rounded-xl border border-[#dce0e8] bg-white px-2 py-1.5 text-[11.5px]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">角色权限边界</label>
                    <select
                      value={selectedNode.accessMode || 'read_write'}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          nodes: prev.nodes.map((n) =>
                            n.id === selectedNode.id
                              ? { ...n, accessMode: e.target.value as 'read_only' | 'read_write' }
                              : n
                          )
                        }))
                      }
                      className="w-full rounded-xl border border-[#dce0e8] bg-white px-2 py-1.5 text-[11.5px]"
                    >
                      <option value="read_write">读写执行</option>
                      <option value="read_only">只读审阅/统筹</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">
                    防越界禁令 (DO NOT · 严禁大包大揽)
                  </label>
                  <textarea
                    rows={2}
                    placeholder="如：严禁直接修改实验代码，只输出审稿意见与改进清单"
                    value={selectedNode.doNot || ''}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        nodes: prev.nodes.map((n) =>
                          n.id === selectedNode.id ? { ...n, doNot: e.target.value || undefined } : n
                        )
                      }))
                    }
                    className="w-full rounded-xl border border-[#dce0e8] bg-amber-50/40 p-2 text-[11.5px] focus:border-amber-500 focus:bg-white focus:outline-none"
                  />
                </div>

                <div className="space-y-2 rounded-xl border border-[#e5e7ee] bg-[#fafbfc] p-2.5">
                  <div className="flex items-center gap-1 text-[11px] font-semibold text-[#0f172a]">
                    <Lock className="h-3 w-3 text-sky-600" />
                    隔离、并发锁与指标追踪
                  </div>
                  {selectedNode.nodeKind !== 'script' && (
                    <div>
                      <label className="mb-0.5 block text-[10.5px] text-[#64748b]">工作区隔离</label>
                      <select
                        value={selectedNode.workspaceMode || 'shared'}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            nodes: prev.nodes.map((n) =>
                              n.id === selectedNode.id
                                ? { ...n, workspaceMode: e.target.value as 'shared' | 'worktree' }
                                : n
                            )
                          }))
                        }
                        className="w-full rounded-lg border border-[#dce0e8] bg-white px-2 py-1 text-[11px]"
                      >
                        <option value="shared">共享项目目录</option>
                        <option value="worktree">独立 Git Worktree（防并行冲突）</option>
                      </select>
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-1.5">
                    <div className="col-span-2">
                      <label className="mb-0.5 block text-[10.5px] text-[#64748b]">资源锁池名</label>
                      <input
                        type="text"
                        placeholder="如 gpu / build"
                        value={selectedNode.resourcePool || ''}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            nodes: prev.nodes.map((n) =>
                              n.id === selectedNode.id ? { ...n, resourcePool: e.target.value || undefined } : n
                            )
                          }))
                        }
                        className="w-full rounded-lg border border-[#dce0e8] bg-white px-2 py-1 text-[11px]"
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10.5px] text-[#64748b]">上限</label>
                      <input
                        type="number"
                        min={1}
                        max={32}
                        value={selectedNode.resourceLimit || 1}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            nodes: prev.nodes.map((n) =>
                              n.id === selectedNode.id
                                ? { ...n, resourceLimit: Math.min(32, Math.max(1, Number(e.target.value) || 1)) }
                                : n
                            )
                          }))
                        }
                        className="w-full rounded-lg border border-[#dce0e8] bg-white px-1.5 py-1 text-[11px]"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <label className="mb-0.5 block text-[10.5px] text-[#64748b]">记录指标键 (KV)</label>
                      <input
                        type="text"
                        placeholder="如 sota_metric"
                        value={selectedNode.metricKey || ''}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            nodes: prev.nodes.map((n) =>
                              n.id === selectedNode.id ? { ...n, metricKey: e.target.value || undefined } : n
                            )
                          }))
                        }
                        className="w-full rounded-lg border border-[#dce0e8] bg-white px-2 py-1 text-[11px]"
                      />
                    </div>
                    <div>
                      <label className="mb-0.5 block text-[10.5px] text-[#64748b]">优化方向</label>
                      <select
                        value={selectedNode.metricDirection || 'higher_is_better'}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            nodes: prev.nodes.map((n) =>
                              n.id === selectedNode.id
                                ? { ...n, metricDirection: e.target.value as 'higher_is_better' | 'lower_is_better' }
                                : n
                            )
                          }))
                        }
                        className="w-full rounded-lg border border-[#dce0e8] bg-white px-1.5 py-1 text-[11px]"
                      >
                        <option value="higher_is_better">越高越好 ↑</option>
                        <option value="lower_is_better">越低越好 ↓</option>
                      </select>
                    </div>
                  </div>
                  {selectedNode.nodeKind !== 'script' && (
                    <div className="pt-1">
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-[10.5px] font-semibold text-[#475569]">
                          结构化 JSON Schema ({selectedNode.outputSchema?.length || 0})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              nodes: prev.nodes.map((n) =>
                                n.id === selectedNode.id
                                  ? {
                                      ...n,
                                      outputSchema: [
                                        ...(n.outputSchema || []),
                                        { key: 'approved', type: 'boolean', required: true }
                                      ]
                                    }
                                  : n
                              )
                            }))
                          }
                          className="text-[10px] font-medium text-indigo-600 hover:underline"
                        >
                          + 字段
                        </button>
                      </div>
                      <div className="space-y-1">
                        {(selectedNode.outputSchema || []).map((f, idx) => (
                          <div key={idx} className="flex items-center gap-1">
                            <input
                              type="text"
                              value={f.key}
                              placeholder="字段名"
                              onChange={(e) =>
                                setConfig((prev) => ({
                                  ...prev,
                                  nodes: prev.nodes.map((n) =>
                                    n.id === selectedNode.id
                                      ? {
                                          ...n,
                                          outputSchema: (n.outputSchema || []).map((x, i) =>
                                            i === idx ? { ...x, key: e.target.value } : x
                                          )
                                        }
                                      : n
                                  )
                                }))
                              }
                              className="min-w-0 flex-1 rounded border border-[#dce0e8] bg-white px-1.5 py-0.5 font-mono text-[10.5px]"
                            />
                            <select
                              value={f.type}
                              onChange={(e) =>
                                setConfig((prev) => ({
                                  ...prev,
                                  nodes: prev.nodes.map((n) =>
                                    n.id === selectedNode.id
                                      ? {
                                          ...n,
                                          outputSchema: (n.outputSchema || []).map((x, i) =>
                                            i === idx ? { ...x, type: e.target.value as TeamworkOutputFieldType } : x
                                          )
                                        }
                                      : n
                                  )
                                }))
                              }
                              className="rounded border border-[#dce0e8] bg-white px-1 py-0.5 text-[10px]"
                            >
                              <option value="number">number</option>
                              <option value="boolean">boolean</option>
                              <option value="string">string</option>
                              <option value="string_array">string[]</option>
                            </select>
                            <button
                              type="button"
                              onClick={() =>
                                setConfig((prev) => ({
                                  ...prev,
                                  nodes: prev.nodes.map((n) =>
                                    n.id === selectedNode.id
                                      ? {
                                          ...n,
                                          outputSchema: (n.outputSchema || []).filter((_, i) => i !== idx)
                                        }
                                      : n
                                  )
                                }))
                              }
                              className="text-rose-500 hover:text-rose-700"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {activeRun?.nodeStates?.[selectedNode.id] && (
                  <div className="rounded-xl border border-[#e5e7ee] bg-[#fafbfc] p-2.5 text-[11px]">
                    <div className="mb-1 flex items-center justify-between font-semibold text-[#0f172a]">
                      <span>最新运行产出</span>
                      {activeRun.nodeStates[selectedNode.id].exitCode !== undefined && (
                        <span className="font-mono text-[10px] text-[#64748b]">
                          exit={activeRun.nodeStates[selectedNode.id].exitCode}
                        </span>
                      )}
                    </div>
                    {activeRun.nodeStates[selectedNode.id].metricRecorded && (
                      <div className="mb-1 rounded-lg bg-emerald-50 px-2 py-1 font-mono text-[10.5px] text-emerald-800">
                        {activeRun.nodeStates[selectedNode.id].metricRecorded!.improved ? '🏆 突破 ' : ''}
                        {activeRun.nodeStates[selectedNode.id].metricRecorded!.key} ={' '}
                        {activeRun.nodeStates[selectedNode.id].metricRecorded!.value}（最佳{' '}
                        {activeRun.nodeStates[selectedNode.id].metricRecorded!.best}）
                      </div>
                    )}
                    {activeRun.nodeStates[selectedNode.id].structuredOutput && (
                      <pre className="mb-1 overflow-x-auto rounded-lg bg-white p-1.5 font-mono text-[10px] text-indigo-800 ring-1 ring-indigo-100">
                        {JSON.stringify(activeRun.nodeStates[selectedNode.id].structuredOutput, null, 2)}
                      </pre>
                    )}
                    {activeRun.nodeStates[selectedNode.id].error && (
                      <div className="mb-1 text-rose-600">
                        错误：{activeRun.nodeStates[selectedNode.id].error}
                      </div>
                    )}
                    <div className="max-h-48 overflow-y-auto whitespace-pre-wrap text-[#475569]">
                      {activeRun.nodeStates[selectedNode.id].fullOutput ||
                        activeRun.nodeStates[selectedNode.id].outputExcerpt ||
                        '暂无输出'}
                    </div>
                  </div>
                )}
              </div>
            ) : selectedEdge ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-bold text-[#0f172a]">连线属性</span>
                  <button
                    type="button"
                    onClick={() => {
                      setConfig((prev) => ({
                        ...prev,
                        edges: prev.edges.filter((e) => e.id !== selectedEdge.id)
                      }));
                      setSelectedEdgeId('');
                    }}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    删除
                  </button>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">连线语义</label>
                  <select
                    value={selectedEdge.relation}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        edges: prev.edges.map((ed) =>
                          ed.id === selectedEdge.id
                            ? { ...ed, relation: e.target.value as TeamworkEdgeRelation }
                            : ed
                        )
                      }))
                    }
                    className="w-full rounded-xl border border-[#dce0e8] bg-white px-2.5 py-1.5 text-[12px]"
                  >
                    <option value="handoff">顺序交接 (handoff)</option>
                    <option value="broadcast">并行广播 (broadcast)</option>
                    <option value="merge">结果汇聚 (merge)</option>
                    <option value="review_loop">评审回环 (review_loop)</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">汇聚等待</label>
                    <select
                      value={selectedEdge.mergePolicy}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          edges: prev.edges.map((ed) =>
                            ed.id === selectedEdge.id
                              ? { ...ed, mergePolicy: e.target.value as 'all' | 'any' }
                              : ed
                          )
                        }))
                      }
                      className="w-full rounded-xl border border-[#dce0e8] bg-white px-2 py-1.5 text-[11.5px]"
                    >
                      <option value="all">全部到齐 (all)</option>
                      <option value="any">任一先到 (any)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">最多回环轮数 (1~20)</label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={selectedEdge.maxRounds}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          edges: prev.edges.map((ed) =>
                            ed.id === selectedEdge.id
                              ? { ...ed, maxRounds: Math.min(20, Math.max(1, Number(e.target.value) || 2)) }
                              : ed
                          )
                        }))
                      }
                      className="w-full rounded-xl border border-[#dce0e8] bg-white px-2 py-1.5 text-[11.5px]"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">传递模式</label>
                  <select
                    value={selectedEdge.payloadMode}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        edges: prev.edges.map((ed) =>
                          ed.id === selectedEdge.id
                            ? { ...ed, payloadMode: e.target.value as 'full_reply' | 'summary' }
                            : ed
                        )
                      }))
                    }
                    className="w-full rounded-xl border border-[#dce0e8] bg-white px-2.5 py-1.5 text-[12px]"
                  >
                    <option value="full_reply">完整传递上游产出</option>
                    <option value="summary">仅传递核心摘要 (≤2400字)</option>
                  </select>
                </div>

                {selectedEdge.relation === 'review_loop' && (
                  <div className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50/40 p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-amber-950">
                        精确门禁规则 (AND · 支持 $best / $kv.xxx)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setConfig((prev) => ({
                            ...prev,
                            edges: prev.edges.map((ed) =>
                              ed.id === selectedEdge.id
                                ? {
                                    ...ed,
                                    gateRules: [...(ed.gateRules || []), { field: 'metric', op: 'gt', value: '$best' }]
                                  }
                                : ed
                            )
                          }))
                        }
                        className="text-[10.5px] font-medium text-indigo-600 hover:underline"
                      >
                        + 规则
                      </button>
                    </div>
                    {(selectedEdge.gateRules || []).length === 0 ? (
                      <div className="text-[10.5px] text-amber-800/80">
                        未配置规则时按文本「审核通过 / LGTM」判定。
                      </div>
                    ) : (
                      (selectedEdge.gateRules || []).map((rule, idx) => (
                        <div key={idx} className="flex items-center gap-1">
                          <input
                            type="text"
                            value={rule.field}
                            placeholder="字段"
                            onChange={(e) =>
                              setConfig((prev) => ({
                                ...prev,
                                edges: prev.edges.map((ed) =>
                                  ed.id === selectedEdge.id
                                    ? {
                                        ...ed,
                                        gateRules: (ed.gateRules || []).map((r, i) =>
                                          i === idx ? { ...r, field: e.target.value } : r
                                        )
                                      }
                                    : ed
                                )
                              }))
                            }
                            className="w-16 rounded border border-amber-200 bg-white px-1 py-0.5 font-mono text-[10px]"
                          />
                          <select
                            value={rule.op}
                            onChange={(e) =>
                              setConfig((prev) => ({
                                ...prev,
                                edges: prev.edges.map((ed) =>
                                  ed.id === selectedEdge.id
                                    ? {
                                        ...ed,
                                        gateRules: (ed.gateRules || []).map((r, i) =>
                                          i === idx ? { ...r, op: e.target.value as TeamworkGateOperator } : r
                                        )
                                      }
                                    : ed
                                )
                              }))
                            }
                            className="rounded border border-amber-200 bg-white px-1 py-0.5 text-[10px]"
                          >
                            <option value="eq">=</option>
                            <option value="neq">!=</option>
                            <option value="gt">&gt;</option>
                            <option value="gte">&gt;=</option>
                            <option value="lt">&lt;</option>
                            <option value="lte">&lt;=</option>
                          </select>
                          <input
                            type="text"
                            value={String(rule.value)}
                            placeholder="值/$best"
                            onChange={(e) => {
                              const raw = e.target.value;
                              const parsedVal =
                                raw === 'true'
                                  ? true
                                  : raw === 'false'
                                    ? false
                                    : raw !== '' && !Number.isNaN(Number(raw))
                                      ? Number(raw)
                                      : raw;
                              setConfig((prev) => ({
                                ...prev,
                                edges: prev.edges.map((ed) =>
                                  ed.id === selectedEdge.id
                                    ? {
                                        ...ed,
                                        gateRules: (ed.gateRules || []).map((r, i) =>
                                          i === idx ? { ...r, value: parsedVal } : r
                                        )
                                      }
                                    : ed
                                )
                              }));
                            }}
                            className="min-w-0 flex-1 rounded border border-amber-200 bg-white px-1 py-0.5 font-mono text-[10px]"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setConfig((prev) => ({
                                ...prev,
                                edges: prev.edges.map((ed) =>
                                  ed.id === selectedEdge.id
                                    ? { ...ed, gateRules: (ed.gateRules || []).filter((_, i) => i !== idx) }
                                    : ed
                                )
                              }))
                            }
                            className="text-rose-500"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">交接任务指令</label>
                  <textarea
                    rows={3}
                    value={selectedEdge.taskPrompt}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        edges: prev.edges.map((ed) =>
                          ed.id === selectedEdge.id ? { ...ed, taskPrompt: e.target.value } : ed
                        )
                      }))
                    }
                    className="w-full rounded-xl border border-[#dce0e8] bg-[#f8fafc] p-2 text-[12px]"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-bold text-[#0f172a]">工作流配置</span>
                  {selectedWfId && (
                    <button
                      type="button"
                      onClick={async () => {
                        await window.fmc.orgDeleteTeamworkWorkflow(selectedWfId);
                        setSelectedWfId('');
                        setConfig((prev) => ({ ...prev, nodes: [], edges: [] }));
                        await onRefresh();
                      }}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      删除
                    </button>
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">名称</label>
                  <input
                    type="text"
                    value={config.name}
                    onChange={(e) => setConfig((prev) => ({ ...prev, name: e.target.value }))}
                    className="w-full rounded-xl border border-[#dce0e8] px-2.5 py-1.5 text-[12px]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">说明</label>
                  <textarea
                    rows={2}
                    value={config.description}
                    onChange={(e) => setConfig((prev) => ({ ...prev, description: e.target.value }))}
                    className="w-full rounded-xl border border-[#dce0e8] px-2.5 py-1.5 text-[12px]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">遇提问卡策略</label>
                  <select
                    value={config.questionPolicy}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        questionPolicy: e.target.value as 'auto_resolve' | 'pause_branch'
                      }))
                    }
                    className="w-full rounded-xl border border-[#dce0e8] bg-white px-2.5 py-1.5 text-[12px]"
                  >
                    <option value="auto_resolve">常规细节自动推进，高风险必停等老板</option>
                    <option value="pause_branch">遇提问卡即暂停该分支等老板拍板</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">共享 Wiki 目录（可选）</label>
                  <input
                    type="text"
                    placeholder="如 knowledgebase/"
                    value={config.wikiDir || ''}
                    onChange={(e) => setConfig((prev) => ({ ...prev, wikiDir: e.target.value || undefined }))}
                    className="w-full rounded-xl border border-[#dce0e8] px-2.5 py-1.5 text-[12px]"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#52525b]">客观门禁 / 停止条件</label>
                  <textarea
                    rows={2}
                    placeholder="如：在核心指标上击败 SOTA 且双盲审稿人均写出「审核通过」"
                    value={config.stopCondition || ''}
                    onChange={(e) => setConfig((prev) => ({ ...prev, stopCondition: e.target.value || undefined }))}
                    className="w-full rounded-xl border border-[#dce0e8] px-2.5 py-1.5 text-[11.5px]"
                  />
                </div>

                <label className="flex items-center gap-2 rounded-xl border border-[#e5e7ee] bg-[#fafbfc] px-2.5 py-2 text-[11.5px] text-[#334155]">
                  <input
                    type="checkbox"
                    checked={Boolean(config.continuousMode)}
                    onChange={(e) => setConfig((prev) => ({ ...prev, continuousMode: e.target.checked }))}
                  />
                  <span>持续多 Epoch 模式（跑满轮次不判失败，可继承成果续跑）</span>
                </label>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-[11px] font-semibold text-[#52525b]">开炼 Prompt 模板</label>
                    {config.kickoffTemplate && (
                      <button
                        type="button"
                        onClick={() => setRunGoal(config.kickoffTemplate || '')}
                        className="text-[10.5px] font-medium text-indigo-600 hover:underline"
                      >
                        载入到运行目标
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={4}
                    placeholder="粘贴你的粗糙 Idea 与启动 Prompt，点击顶部「保存并后台运行」直接开炼..."
                    value={runGoal}
                    onChange={(e) => setRunGoal(e.target.value)}
                    className="w-full rounded-xl border border-[#dce0e8] bg-[#f8fafc] p-2 font-mono text-[11px] focus:border-indigo-500 focus:bg-white focus:outline-none"
                  />
                </div>

                {selectedWfId && (
                  <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-2.5 text-[11px]">
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="inline-flex items-center gap-1 font-semibold text-indigo-950">
                        <BarChart3 className="h-3.5 w-3.5 text-indigo-600" />
                        指标账本 ({metrics.length})
                      </span>
                      <button
                        type="button"
                        disabled={publishingSpace}
                        onClick={() => void handlePublishMetricsSpace()}
                        className="rounded-lg bg-indigo-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        {publishingSpace ? '发布中...' : '发布看板空间'}
                      </button>
                    </div>
                    {metrics.length === 0 ? (
                      <div className="text-[10.5px] text-slate-500">
                        为节点配置 `metricKey` 后，每轮数值与 SOTA 最佳记录将持久保存在此。
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {metrics.slice(0, 6).map((m) => (
                          <div
                            key={m.id}
                            className="flex items-center justify-between rounded-lg bg-white px-2 py-1 text-[10.5px]"
                          >
                            <span className="truncate font-mono font-semibold text-slate-700">{m.key}</span>
                            <span className="shrink-0 font-mono text-emerald-700">
                              最佳 {String(m.bestValue ?? m.numericValue ?? m.value)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {activeRun?.summary && (
                  <div className="rounded-xl border border-[#e5e7ee] bg-[#fafbfc] p-2.5 text-[11px]">
                    <div className="mb-1 flex items-center gap-1 font-semibold text-[#0f172a]">
                      <GitBranch className="h-3 w-3 text-indigo-600" />
                      最近一次执行汇报
                    </div>
                    <div className="max-h-56 overflow-y-auto whitespace-pre-wrap text-[#475569]">
                      {activeRun.summary}
                    </div>
                  </div>
                )}
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
};
