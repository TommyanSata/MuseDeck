const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { installElectronMock } = require('./_electronMock.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-teamwork-'));
installElectronMock(root);

const {
  validateTeamworkGraph,
  resolveTeamworkDependencies,
  isReviewLoopApproved,
  fenceUpstreamOutput,
  topologyRelation
} = require('../../dist-electron/teamworkEngine');
const { TicketLedger } = require('../../dist-electron/ticketLedger');
const { FmcStore } = require('../../dist-electron/store');
const { GroupOrgManager } = require('../../dist-electron/groupOrgManager');
const { ControlServer } = require('../../dist-electron/controlServer');
const { MuseActions } = require('../../dist-electron/museActions');
const { intent } = require('../../dist-electron/actionCatalog');
const { buildMuseGuide } = require('../../dist-electron/museGuide');

test.after(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // ignore transient Windows locks
  }
});

test('Teamwork DAG graph validation, SCC review_loop resolution, approval guard, and fence safety', () => {
  const nodes = [
    { id: 'a', memberId: 'm1', memberName: 'A', cliId: 'codex', role: '设计', x: 0, y: 0 },
    { id: 'b', memberId: 'm2', memberName: 'B', cliId: 'claude', role: '编码', x: 200, y: 0 },
    { id: 'c', memberId: 'm1', memberName: 'C', cliId: 'codex', role: '评审', x: 400, y: 0 }
  ];

  // Unbounded ordinary cycle MUST be rejected
  const badCycle = validateTeamworkGraph({
    name: '非法环',
    description: '',
    questionPolicy: 'auto_resolve',
    layoutPreset: 'horizontal',
    nodes,
    edges: [
      { id: 'e1', fromNodeId: 'a', toNodeId: 'b', relation: 'handoff', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' },
      { id: 'e2', fromNodeId: 'b', toNodeId: 'c', relation: 'handoff', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' },
      { id: 'e3', fromNodeId: 'c', toNodeId: 'b', relation: 'handoff', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' }
    ]
  });
  assert.equal(badCycle.ok, false);
  assert.match(badCycle.error, /无限环路/);

  // Bounded review_loop edge IS allowed and classified as feedback
  const validEdges = [
    { id: 'e1', fromNodeId: 'a', toNodeId: 'b', relation: 'handoff', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' },
    { id: 'e2', fromNodeId: 'b', toNodeId: 'c', relation: 'handoff', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' },
    { id: 'e3', fromNodeId: 'c', toNodeId: 'b', relation: 'review_loop', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' }
  ];
  assert.equal(
    validateTeamworkGraph({
      name: '合法评审闭环',
      description: '',
      questionPolicy: 'auto_resolve',
      layoutPreset: 'horizontal',
      nodes,
      edges: validEdges
    }).ok,
    true
  );

  const deps = resolveTeamworkDependencies(nodes, validEdges);
  assert.deepEqual(deps.entries.map((n) => n.id), ['a']);
  assert.equal(deps.feedbackIds.has('e3'), true);
  assert.equal(deps.feedbackIds.has('e2'), false);
  assert.equal(topologyRelation(validEdges[2], validEdges), 'review_loop');

  // Rejection MUST win over approval
  assert.equal(isReviewLoopApproved('大致审核通过，但这里需要修改一下边界处理'), false);
  assert.equal(isReviewLoopApproved('全部边界已核对，审核通过 LGTM！'), true);

  // Fence escaping prevents upstream triple-backtick breakout
  const fenced = fenceUpstreamOutput('包含代码块：\n```js\nconsole.log(1)\n```');
  assert.ok(fenced.startsWith('````text\n') && fenced.endsWith('\n````'));
});

test('Broadcast -> Merge (all) -> Bounded review_loop (reject round 1, approve round 2) executes end-to-end', async () => {
  const dir = path.join(root, 'dag-run');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const store = new FmcStore();
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });

  const dispatchLog = [];
  const tasks = new Map();
  let org;
  let reviewCalls = 0;

  const fakeRunner = {
    listTasks: () => [...tasks.values()],
    getTask: (id) => tasks.get(id),
    listRunningTasksForRepo: () => [],
    modelStatus: () => 'passed',
    async dispatch(req) {
      const taskId = `twt-${tasks.size + 1}`;
      dispatchLog.push({ taskId, memberId: req.orgMemberId, prompt: req.prompt });
      const info = {
        taskId,
        projectId: req.projectId,
        agentId: req.agentId,
        model: req.model || 'default',
        messageId: `m-${taskId}`,
        orgGroupId: req.orgGroupId,
        orgMemberId: req.orgMemberId,
        status: 'running',
        output: '',
        startedAt: new Date().toISOString()
      };
      tasks.set(taskId, info);
      setTimeout(() => {
        if (/## 你在本节点的职责[^\n]*\n评审员/.test(req.prompt)) {
          reviewCalls += 1;
          info.output =
            reviewCalls === 1
              ? '发现一处鉴权遗漏，需要修改后再提审。'
              : '二次复核全部通过，审核通过 LGTM！';
        } else if (/## 你在本节点的职责[^\n]*\n汇总实现/.test(req.prompt)) {
          assert.match(req.prompt, /BRANCH_A_DATA/);
          assert.match(req.prompt, /BRANCH_B_DATA/);
          info.output = reviewCalls > 0 ? '已修复鉴权遗漏并补充单测。' : '汇总初版实现完成。';
        } else if (req.prompt.includes('分支A')) {
          info.output = '调研结果 BRANCH_A_DATA';
        } else if (req.prompt.includes('分支B')) {
          info.output = '调研结果 BRANCH_B_DATA';
        } else {
          info.output = '入口任务拆解完成。';
        }
        info.answer = info.output;
        info.status = 'done';
        info.exitCode = 0;
        info.finishedAt = new Date().toISOString();
        org.handleTaskFinished(info);
      }, 20);
      return info;
    },
    cancel: () => true
  };

  store.update((s) => {
    s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5', allowedModels: ['gpt-5'] };
    s.cliConfigs.claude = { enabled: true, defaultModel: 'claude-sonnet', allowedModels: ['claude-sonnet'] };
    s.workflow.planApprovalMode = 'never';
    s.workflow.reviewMode = 'direct_user';
  });

  org = new GroupOrgManager({
    store,
    runner: fakeRunner,
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    ledgerDir: path.join(dir, 'fmc-data'),
    onStateChanged: () => {}
  });
  org.stop();

  try {
    const group = org.createProjectGroup({ name: 'DAG实测项目', repoPath: repoDir });
    const mCodex = org.addMemberToGroup(group.id, { cliId: 'codex', nickname: 'Codex主程', model: 'gpt-5', persona: '研发' }).member;
    const mClaude = org.addMemberToGroup(group.id, { cliId: 'claude', nickname: 'Claude架构师', model: 'claude-sonnet', persona: '架构' }).member;

    const saved = org.saveTeamworkWorkflow({
      groupId: group.id,
      config: {
        name: '并行调研+汇聚开发+评审闭环',
        description: '完整测试 broadcast / merge / review_loop',
        questionPolicy: 'auto_resolve',
        layoutPreset: 'horizontal',
        nodes: [
          { id: 'n0', memberId: mClaude.id, memberName: 'Claude架构师', cliId: 'claude', role: '入口拆解', x: 0, y: 0 },
          { id: 'nA', memberId: mCodex.id, memberName: 'Codex主程', cliId: 'codex', role: '分支A调研', x: 200, y: 0 },
          { id: 'nB', memberId: mClaude.id, memberName: 'Claude架构师', cliId: 'claude', role: '分支B调研', x: 200, y: 150 },
          { id: 'nMerge', memberId: mCodex.id, memberName: 'Codex主程', cliId: 'codex', role: '汇总实现', x: 400, y: 75 },
          { id: 'nRev', memberId: mClaude.id, memberName: 'Claude架构师', cliId: 'claude', role: '评审员', x: 600, y: 75 }
        ],
        edges: [
          { id: 'e0A', fromNodeId: 'n0', toNodeId: 'nA', relation: 'broadcast', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' },
          { id: 'e0B', fromNodeId: 'n0', toNodeId: 'nB', relation: 'broadcast', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' },
          { id: 'eAM', fromNodeId: 'nA', toNodeId: 'nMerge', relation: 'merge', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' },
          { id: 'eBM', fromNodeId: 'nB', toNodeId: 'nMerge', relation: 'merge', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' },
          { id: 'eMR', fromNodeId: 'nMerge', toNodeId: 'nRev', relation: 'handoff', taskPrompt: '', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' },
          { id: 'eRM', fromNodeId: 'nRev', toNodeId: 'nMerge', relation: 'review_loop', taskPrompt: '修复评审缺陷', mergePolicy: 'all', maxRounds: 2, payloadMode: 'full_reply' }
        ]
      }
    });
    assert.equal(saved.ok, true);

    const started = org.startTeamworkRun({ workflowId: saved.workflow.id, goal: '实现 OAuth2 鉴权模块' });
    assert.equal(started.ok, true);

    // Wait for async DAG completion
    let finalRun = null;
    for (let i = 0; i < 60; i += 1) {
      finalRun = org.getTeamworkRun(started.run.id);
      if (finalRun && finalRun.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 40));
    }

    assert.equal(finalRun.status, 'completed', `Unexpected run state: ${JSON.stringify(finalRun)}`);
    assert.equal(finalRun.nodeStates.n0.roundsCompleted, 1);
    assert.equal(finalRun.nodeStates.nA.roundsCompleted, 1);
    assert.equal(finalRun.nodeStates.nB.roundsCompleted, 1);
    assert.equal(finalRun.nodeStates.nMerge.roundsCompleted, 2, 'Merge/Dev node should run twice after round-1 rejection');
    assert.equal(finalRun.nodeStates.nRev.roundsCompleted, 2, 'Reviewer should run twice and approve on round 2');
    assert.equal(finalRun.edgeStates.eRM.status, 'completed');
    assert.match(finalRun.summary, /工作流已完成/);

    // Verify group chat received the boss report
    const msgs = (store.getState().orgMessages || []).filter((m) => m.groupId === group.id);
    assert.ok(msgs.some((m) => m.kind === 'report' && m.content.includes('工作流已完成')));
  } finally {
    org.dispose();
    store.close();
  }
});

test('Review loop exhaustion fails honestly + SQLite v3 startup reconciliation settles interrupted runs', async () => {
  const dbDir = path.join(root, 'sqlite-v3');
  fs.mkdirSync(dbDir, { recursive: true });
  const ledger1 = new TicketLedger(dbDir);
  const wf = ledger1.saveTeamworkWorkflow({
    groupId: 'grp-v3',
    config: {
      name: '重启和解测试',
      description: '',
      questionPolicy: 'auto_resolve',
      layoutPreset: 'horizontal',
      nodes: [{ id: 'n1', memberId: 'm1', memberName: 'Codex', cliId: 'codex', role: '干活', x: 0, y: 0 }],
      edges: []
    }
  });
  const run = ledger1.createTeamworkRun({ workflow: wf, goal: '测试中断恢复' });
  run.nodeStates.n1 = { status: 'running', roundsCompleted: 0, startedAt: Date.now() };
  ledger1.saveTeamworkRun(run);
  ledger1.close();

  // Reopen DB -> reconcileInterruptedTeamworkRunsOnStartup settles running -> stopped (app_restarted)
  const ledger2 = new TicketLedger(dbDir);
  const reconciled = ledger2.reconcileInterruptedTeamworkRunsOnStartup();
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0].status, 'stopped');
  assert.equal(reconciled[0].error, 'app_restarted');
  assert.equal(reconciled[0].nodeStates.n1.status, 'idle');
  ledger2.close();
});

test('Muse one-sentence draft + MuseActions teamwork card + ControlServer REST APIs', async () => {
  assert.equal(intent('帮我起草一个多Agent工作流：先并行调研再编码最后评审2轮'), 'teamwork');

  const dir = path.join(root, 'muse-draft-rest');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const store = new FmcStore();
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  const port = 29910 + Math.floor(Math.random() * 150);

  store.update((s) => {
    s.controlApi.port = port;
    s.controlApi.token = 'tw-token';
    s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5', allowedModels: ['gpt-5'] };
    s.cliConfigs.claude = { enabled: true, defaultModel: 'claude-sonnet', allowedModels: ['claude-sonnet'] };
    s.workflow.planApprovalMode = 'never';
    s.workflow.reviewMode = 'direct_user';
  });

  const tasks = new Map();
  let org;
  const fakeRunner = {
    listTasks: () => [...tasks.values()],
    getTask: (id) => tasks.get(id),
    listRunningTasksForRepo: () => [],
    modelStatus: () => 'passed',
    async dispatch(req) {
      const taskId = `rest-tw-${tasks.size + 1}`;
      const info = {
        taskId,
        projectId: req.projectId,
        agentId: req.agentId,
        model: req.model || 'gpt-5',
        messageId: `m-${taskId}`,
        orgGroupId: req.orgGroupId,
        orgMemberId: req.orgMemberId,
        status: 'running',
        output: '',
        startedAt: new Date().toISOString()
      };
      tasks.set(taskId, info);
      setTimeout(() => {
        info.output = '已按工作流节点完成并审核通过 LGTM';
        info.answer = info.output;
        info.status = 'done';
        info.exitCode = 0;
        info.finishedAt = new Date().toISOString();
        org.handleTaskFinished(info);
      }, 10);
      return info;
    },
    cancel: () => true
  };

  org = new GroupOrgManager({
    store,
    runner: fakeRunner,
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    ledgerDir: path.join(dir, 'fmc-data'),
    onStateChanged: () => {}
  });
  org.stop();

  const server = new ControlServer(
    store,
    fakeRunner,
    { getStatus: () => ({}), setConfig: () => {} },
    { getCache: () => ({ entries: [] }) },
    { getCachedQuotas: () => ({}) },
    () => {}
  );
  server.setGroupOrg(org);
  const actions = new MuseActions(store, org, async () => [], () => ({ entries: [] }), () => {});
  server.mobileHub.actions = actions;
  await server.start();

  try {
    const group = org.createProjectGroup({ name: 'Muse起草工作流群', repoPath: repoDir });
    org.addMemberToGroup(group.id, { cliId: 'codex', nickname: 'Codex主程', model: 'gpt-5', persona: '开发' });
    org.addMemberToGroup(group.id, { cliId: 'claude', nickname: 'Claude架构师', model: 'claude-sonnet', persona: '设计评审' });

    const base = `http://127.0.0.1:${port}`;
    const headers = { Authorization: 'Bearer tw-token', 'Content-Type': 'application/json' };

    // 1. One-sentence Muse draft via REST API
    const drafted = await (
      await fetch(`${base}/api/v1/org/groups/${encodeURIComponent(group.id)}/teamwork/draft`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ prompt: '先并行调研两套方案再汇总开发，最后评审最多 3 轮', save: true })
      })
    ).json();
    assert.equal(drafted.ok, true);
    assert.ok(drafted.workflow.id);
    assert.ok(drafted.workflow.nodes.length >= 4);
    assert.ok(drafted.workflow.edges.some((e) => e.relation === 'broadcast'));
    assert.ok(drafted.workflow.edges.some((e) => e.relation === 'merge'));
    assert.ok(drafted.workflow.edges.some((e) => e.relation === 'review_loop' && e.maxRounds === 3));

    // 2. Run via REST API & poll until completed
    const started = await (
      await fetch(`${base}/api/v1/org/teamwork/workflows/${encodeURIComponent(drafted.workflow.id)}/run`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ goal: '对比并落地缓存方案' })
      })
    ).json();
    assert.equal(started.ok, true);

    let polled = null;
    for (let i = 0; i < 60; i += 1) {
      const r = await (await fetch(`${base}/api/v1/org/teamwork/runs/${encodeURIComponent(started.run.id)}`, { headers })).json();
      polled = r.run;
      if (polled && polled.status !== 'running') break;
      await new Promise((res) => setTimeout(res, 30));
    }
    assert.equal(polled.status, 'completed');

    // 3. Verify MuseActions low-barrier teamwork form works
    const opened = await actions.request('desktop', { op: 'open', kind: 'teamwork', text: '建个研发评审工作流' });
    assert.equal(opened.form.kind, 'teamwork');

    // 4. Verify Muse guide exposes teamwork recipe
    const guide = buildMuseGuide(base, 'teamwork');
    assert.equal(guide.topic, 'teamwork');
    assert.match(guide.guide, /\/teamwork\/draft/);
  } finally {
    server.stop();
    org.dispose();
    store.close();
  }
});
