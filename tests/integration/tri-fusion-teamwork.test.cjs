const assert = require('assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { installElectronMock } = require('./_electronMock.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-trifusion-'));
installElectronMock(root);

const {
  extractAndValidateStructuredOutput,
  evaluateReviewGate,
  renderMetricsDashboardHtml,
  ResourcePoolSemaphore,
  validateTeamworkGraph,
  TEAMWORK_SCRIPT_MEMBER_ID
} = require('../../dist-electron/teamworkEngine');
const { TicketLedger } = require('../../dist-electron/ticketLedger');
const { FmcStore } = require('../../dist-electron/store');
const { GroupOrgManager } = require('../../dist-electron/groupOrgManager');
const { ControlServer } = require('../../dist-electron/controlServer');

test.after(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // ignore transient Windows locks
  }
});

test('Tri-fusion engine primitives: JSON Schema extraction, declarative gateRules, FIFO semaphore, script validation, and XSS-safe SVG dashboard', async () => {
  const schema = [
    { key: 'approved', type: 'boolean', required: true },
    { key: 'metric', type: 'number', required: true },
    { key: 'flaws', type: 'string_array', required: true },
    { key: 'note', type: 'string', required: false }
  ];

  // Missing JSON block -> rejected
  assert.equal(extractAndValidateStructuredOutput('我写完了，没有 JSON', schema).ok, false);
  // Wrong types -> exact field error list
  const bad = extractAndValidateStructuredOutput('```json\n{"approved":"yes","metric":"92","flaws":"none"}\n```', schema);
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 3);
  // Multiple blocks -> last valid JSON block wins
  const good = extractAndValidateStructuredOutput(
    '示例：\n```json\n{"bad":1}\n```\n最终：\n```json\n{"approved":true,"metric":93.5,"flaws":[]}\n```',
    schema
  );
  assert.equal(good.ok, true);
  assert.deepEqual(good.data, { approved: true, metric: 93.5, flaws: [] });

  // Declarative gateRules with $best / $kv reference
  const kvMap = new Map([
    ['sota_acc', { key: 'sota_acc', numericValue: 91.2, bestValue: 91.2, value: 91.2, history: [] }]
  ]);
  const gatePass = evaluateReviewGate({
    output: '',
    structuredOutput: { approved: true, metric: 93.5 },
    gateRules: [
      { field: 'approved', op: 'eq', value: true },
      { field: 'metric', op: 'gt', value: '$best' }
    ],
    kvLookup: (k) => kvMap.get(k),
    defaultMetricKey: 'sota_acc'
  });
  assert.equal(gatePass.approved, true);

  const gateFail = evaluateReviewGate({
    output: 'LGTM', // gateRules MUST override loose LGTM text!
    structuredOutput: { approved: true, metric: 90.1 },
    gateRules: [{ field: 'metric', op: 'gt', value: '$best.sota_acc' }],
    kvLookup: (k) => kvMap.get(k)
  });
  assert.equal(gateFail.approved, false);

  // Script node validation
  assert.equal(
    validateTeamworkGraph({
      name: '空命令脚本',
      description: '',
      questionPolicy: 'auto_resolve',
      layoutPreset: 'horizontal',
      nodes: [{ id: 's1', nodeKind: 'script', memberId: TEAMWORK_SCRIPT_MEMBER_ID, memberName: 'Eval', cliId: 'script', role: 'eval', scriptCommand: '', x: 0, y: 0 }],
      edges: []
    }).ok,
    false
  );

  // FIFO ResourcePoolSemaphore exclusivity (gpu: 1) + abort release
  const sem = new ResourcePoolSemaphore();
  let active = 0;
  let maxActive = 0;
  const order = [];
  const worker = async (id, ms) => {
    const rel = await sem.acquire('gpu', 1);
    try {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push(`start:${id}`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`end:${id}`);
    } finally {
      active -= 1;
      rel();
    }
  };
  await Promise.all([worker('A', 40), worker('B', 20), worker('C', 10)]);
  assert.equal(maxActive, 1);
  assert.deepEqual(order, ['start:A', 'end:A', 'start:B', 'end:B', 'start:C', 'end:C']);

  // HTML dashboard rendering escapes HTML tags safely
  const html = renderMetricsDashboardHtml({
    groupName: '科研<script>alert(1)</script>',
    workflowName: 'AutoResearch',
    metrics: [
      {
        id: 'kv1',
        groupId: 'g1',
        key: 'sota_acc',
        value: 93.5,
        numericValue: 93.5,
        bestValue: 93.5,
        direction: 'higher_is_better',
        history: [
          { round: 1, runId: 'r1', value: 91.2, at: Date.now() - 1000, improved: true },
          { round: 2, runId: 'r1', value: 93.5, at: Date.now(), improved: true }
        ],
        updatedAt: Date.now()
      }
    ]
  });
  assert.match(html, /<svg/);
  assert.match(html, /sota_acc/);
  assert.match(html, /93\.5/);
  assert.equal(html.includes('<script>alert(1)</script>'), false);
});

test('Schema auto-retry (correction turn), gpu:1 semaphore serialization across parallel branches, and git worktree isolation pass-through', async () => {
  const dir = path.join(root, 'schema-sem-wt');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const repoDir = path.join(dir, 'git-repo');
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });

  const store = new FmcStore();
  store.update((s) => {
    s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5.4', allowedModels: ['gpt-5.4'] };
    s.cliConfigs.claude = { enabled: true, defaultModel: 'claude-sonnet', allowedModels: ['claude-sonnet'] };
    s.workflow.planApprovalMode = 'never';
    s.workflow.reviewMode = 'direct_user';
  });

  const tasks = new Map();
  let org;
  let gpuActive = 0;
  let gpuMax = 0;
  let schemaAttempts = 0;
  const worktreeFlags = [];

  const fakeRunner = {
    listTasks: () => [...tasks.values()],
    getTask: (id) => tasks.get(id),
    listRunningTasksForRepo: () => [],
    modelStatus: () => 'passed',
    async dispatch(req) {
      const taskId = `tf-${tasks.size + 1}`;
      worktreeFlags.push(Boolean(req.useWorktree));
      const isGpu = req.prompt.includes('GPU_BRANCH');
      if (isGpu) {
        gpuActive += 1;
        gpuMax = Math.max(gpuMax, gpuActive);
      }
      const info = {
        taskId,
        projectId: req.projectId,
        agentId: req.agentId,
        model: req.model || 'gpt-5.4',
        messageId: `m-${taskId}`,
        orgGroupId: req.orgGroupId,
        orgMemberId: req.orgMemberId,
        status: 'running',
        output: '',
        startedAt: new Date().toISOString()
      };
      tasks.set(taskId, info);
      setTimeout(() => {
        if (req.prompt.includes('SCHEMA_NODE') || req.prompt.includes('格式自动纠错')) {
          schemaAttempts += 1;
          info.output =
            schemaAttempts === 1
              ? '先汇报一下：分数大概 94.1（故意漏掉 JSON 触发纠错）'
              : '补齐 JSON：\n```json\n{"score": 94.1, "passed": true}\n```';
        } else {
          info.output = '并行 GPU 分支实验完成';
        }
        info.answer = info.output;
        info.status = 'done';
        info.exitCode = 0;
        info.finishedAt = new Date().toISOString();
        if (isGpu) gpuActive -= 1;
        org.handleTaskFinished(info);
      }, isGpu ? 60 : 15);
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

  try {
    const group = org.createProjectGroup({ name: '三合一隔离群', repoPath: repoDir });
    const m1 = org.addMemberToGroup(group.id, { cliId: 'codex', nickname: 'Codex', model: 'gpt-5.4', persona: '实验' }).member;
    const m2 = org.addMemberToGroup(group.id, { cliId: 'claude', nickname: 'Claude', model: 'claude-sonnet', persona: '评审' }).member;

    const saved = org.saveTeamworkWorkflow({
      groupId: group.id,
      config: {
        name: '并发锁+Worktree+Schema重试',
        description: '',
        questionPolicy: 'auto_resolve',
        layoutPreset: 'horizontal',
        nodes: [
          { id: 'root', memberId: m2.id, memberName: 'Claude', cliId: 'claude', role: '入口', x: 0, y: 0 },
          { id: 'gA', memberId: m1.id, memberName: 'Codex', cliId: 'codex', role: 'GPU_BRANCH_A', workspaceMode: 'worktree', resourcePool: 'gpu', resourceLimit: 1, x: 200, y: 0 },
          { id: 'gB', memberId: m2.id, memberName: 'Claude', cliId: 'claude', role: 'GPU_BRANCH_B', workspaceMode: 'worktree', resourcePool: 'gpu', resourceLimit: 1, x: 200, y: 120 },
          {
            id: 'judge',
            memberId: m2.id,
            memberName: 'Claude',
            cliId: 'claude',
            role: 'SCHEMA_NODE',
            outputSchema: [
              { key: 'score', type: 'number', required: true },
              { key: 'passed', type: 'boolean', required: true }
            ],
            x: 400,
            y: 60
          }
        ],
        edges: [
          { id: 'e1', fromNodeId: 'root', toNodeId: 'gA', relation: 'broadcast', taskPrompt: '', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' },
          { id: 'e2', fromNodeId: 'root', toNodeId: 'gB', relation: 'broadcast', taskPrompt: '', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' },
          { id: 'e3', fromNodeId: 'gA', toNodeId: 'judge', relation: 'merge', taskPrompt: '', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' },
          { id: 'e4', fromNodeId: 'gB', toNodeId: 'judge', relation: 'merge', taskPrompt: '', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' }
        ]
      }
    });
    assert.equal(saved.ok, true);
    const started = org.startTeamworkRun({ workflowId: saved.workflow.id, goal: '测试隔离与校验' });
    assert.equal(started.ok, true);

    let finalRun = null;
    for (let i = 0; i < 100; i += 1) {
      finalRun = org.getTeamworkRun(started.run.id);
      if (finalRun && finalRun.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(finalRun.status, 'completed', JSON.stringify(finalRun));
    assert.equal(gpuMax, 1, 'gpu:1 semaphore must strictly serialize concurrent branches');
    assert.equal(schemaAttempts, 2, 'Schema validator should trigger 1 automatic correction retry');
    assert.equal(finalRun.nodeStates.judge.schemaRetries, 1);
    assert.deepEqual(finalRun.nodeStates.judge.structuredOutput, { score: 94.1, passed: true });
    assert.ok(worktreeFlags.filter(Boolean).length >= 2, 'Both worktree nodes must pass useWorktree=true');
  } finally {
    org.dispose();
    store.close();
  }
});

test('Script node approval + session scope, gateRules ($best), SQLite v5 KV breakthrough + auto HTML Space, and durable checkpoint resume', async () => {
  const dir = path.join(root, 'script-kv-resume');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });

  // Write a tiny local Node eval script that scores 88.5 on call 1 (below SOTA 90.0), then 93.2 on call 2 (beats SOTA!)
  const counterFile = path.join(repoDir, 'round.txt');
  const evalScript = path.join(repoDir, 'eval.js');
  fs.writeFileSync(
    evalScript,
    `const fs = require('fs');
const p = ${JSON.stringify(counterFile)};
const n = fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) + 1 : 1;
fs.writeFileSync(p, String(n));
const metric = n === 1 ? 88.5 : 93.2;
console.log(JSON.stringify({ round: n, metric }));
`
  );

  const port = 30260 + Math.floor(Math.random() * 120);
  const store = new FmcStore();
  store.update((s) => {
    s.controlApi.port = port;
    s.controlApi.token = 'tf-token';
    s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5.4', allowedModels: ['gpt-5.4'] };
    s.workflow.planApprovalMode = 'never';
    s.workflow.reviewMode = 'direct_user';
  });

  const tasks = new Map();
  let org;
  let wikiRuns = 0;
  let step2Runs = 0;
  let failStep2Once = true;
  const attentionLogs = [];
  const publishedSpaces = [];

  const fakeRunner = {
    listTasks: () => [...tasks.values()],
    getTask: (id) => tasks.get(id),
    listRunningTasksForRepo: () => [],
    modelStatus: () => 'passed',
    async dispatch(req) {
      const taskId = `sr-${tasks.size + 1}`;
      const info = {
        taskId,
        projectId: req.projectId,
        agentId: req.agentId,
        model: 'gpt-5.4',
        messageId: `m-${taskId}`,
        orgGroupId: req.orgGroupId,
        orgMemberId: req.orgMemberId,
        status: 'running',
        output: '',
        startedAt: new Date().toISOString()
      };
      tasks.set(taskId, info);
      setTimeout(() => {
        if (req.prompt.includes('RESUME_STEP_1')) {
          wikiRuns += 1;
          info.output = 'WIKI_DONE_DATA';
          info.status = 'done';
        } else if (req.prompt.includes('RESUME_STEP_2')) {
          step2Runs += 1;
          if (failStep2Once) {
            failStep2Once = false;
            info.status = 'error';
            info.failureSummary = '模拟断点中断';
            info.output = 'crash';
          } else {
            assert.match(req.prompt, /WIKI_DONE_DATA/, 'Resumed step must receive cached upstream output');
            info.output = 'STEP_2_RECOVERED';
            info.status = 'done';
          }
        } else {
          info.output = 'WIKI_OK';
          info.status = 'done';
        }
        info.answer = info.output;
        info.exitCode = info.status === 'done' ? 0 : 1;
        info.finishedAt = new Date().toISOString();
        org.handleTaskFinished(info);
      }, 15);
      return info;
    },
    cancel: () => true
  };

  org = new GroupOrgManager({
    store,
    runner: fakeRunner,
    spaceManager: {
      listSpaces: () => publishedSpaces,
      getSpace: (id) => publishedSpaces.find((x) => x.id === id),
      async publishHtml(input) {
        const sp = { id: `sp-${publishedSpaces.length + 1}`, title: input.title, html: input.html };
        publishedSpaces.push(sp);
        return sp;
      }
    },
    mdDocManager: { listDocs: () => [] },
    ledgerDir: path.join(dir, 'fmc-data'),
    onAttention: (text) => attentionLogs.push(text),
    onStateChanged: () => {}
  });
  org.stop();

  const server = new ControlServer(
    store,
    fakeRunner,
    { getStatus: () => ({}), setConfig: () => {} },
    { getCache: () => ({ digest: '', sources: [] }), needsCloudRefresh: () => false },
    { getCachedQuotas: () => ({}) },
    () => {}
  );
  server.setGroupOrg(org);
  await server.start();

  try {
    const group = org.createProjectGroup({ name: 'SOTA脚本群', repoPath: repoDir });
    const m1 = org.addMemberToGroup(group.id, { cliId: 'codex', nickname: 'Codex', model: 'gpt-5.4', persona: '建库' }).member;

    const saved = org.saveTeamworkWorkflow({
      groupId: group.id,
      createdBy: 'muse',
      config: {
        name: '脚本SOTA闭环',
        description: '',
        questionPolicy: 'auto_resolve',
        layoutPreset: 'horizontal',
        nodes: [
          { id: 'prep', memberId: m1.id, memberName: 'Codex', cliId: 'codex', role: '准备实验', x: 0, y: 0 },
          {
            id: 'eval',
            nodeKind: 'script',
            memberId: TEAMWORK_SCRIPT_MEMBER_ID,
            memberName: 'Eval脚本',
            cliId: 'script',
            role: '运行 eval.js',
            scriptCommand: `node ${JSON.stringify(evalScript)}`,
            scriptRequiresApproval: true,
            metricKey: 'sota_metric',
            metricDirection: 'higher_is_better',
            x: 240,
            y: 0
          }
        ],
        edges: [
          { id: 'e_pe', fromNodeId: 'prep', toNodeId: 'eval', relation: 'handoff', taskPrompt: '', mergePolicy: 'all', maxRounds: 3, payloadMode: 'full_reply' },
          {
            id: 'e_ep',
            fromNodeId: 'eval',
            toNodeId: 'prep',
            relation: 'review_loop',
            taskPrompt: '未击败 SOTA，继续迭代',
            mergePolicy: 'all',
            maxRounds: 3,
            payloadMode: 'full_reply',
            gateRules: [
              { field: 'exitCode', op: 'eq', value: 0 },
              { field: 'metric', op: 'gt', value: '$best' }
            ]
          }
        ]
      }
    });
    assert.equal(saved.ok, true);

    // Seed baseline SOTA = 90.0 via REST KV endpoint
    const base = `http://127.0.0.1:${port}`;
    const headers = { Authorization: 'Bearer tf-token', 'Content-Type': 'application/json' };
    const seedRes = await (
      await fetch(`${base}/api/v1/org/groups/${encodeURIComponent(group.id)}/teamwork/metrics`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ workflowId: saved.workflow.id, key: 'sota_metric', value: 90.0, direction: 'higher_is_better' })
      })
    ).json();
    assert.equal(seedRes.ok, true);
    assert.equal(seedRes.record.bestValue, 90.0);

    const started = org.startTeamworkRun({ workflowId: saved.workflow.id, goal: '击败 90.0' });
    assert.equal(started.ok, true);

    // Wait for native script approval PendingInteraction
    let pending = [];
    for (let i = 0; i < 60; i += 1) {
      pending = org.listPendingInteractions({ groupId: group.id });
      if (pending.length > 0) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(pending.length, 1, 'Muse-created script node MUST ask for boss approval before executing');
    assert.equal(pending[0].toolName, 'teamwork_script');

    // Approve with scope='session' so Round 2 runs automatically without nagging again!
    const approved = org.respondInteraction(pending[0].id, { behavior: 'allow', scope: 'session' });
    assert.equal(approved.ok, true);

    let runDone = null;
    for (let i = 0; i < 120; i += 1) {
      runDone = org.getTeamworkRun(started.run.id);
      if (runDone && runDone.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(runDone.status, 'completed', JSON.stringify(runDone));
    assert.equal(runDone.nodeStates.eval.roundsCompleted, 2, 'Round 1 (88.5) loops; Round 2 (93.2) beats 90.0 and exits!');
    assert.equal(runDone.nodeStates.eval.structuredOutput.metric, 93.2);
    assert.equal(org.listPendingInteractions({ groupId: group.id }).length, 0);

    // Verify breakthrough alert + auto-published HTML Space dashboard + REST GET metrics
    assert.ok(attentionLogs.some((t) => t.includes('指标突破') && t.includes('93.2')));
    assert.ok(publishedSpaces.length >= 1, 'SOTA breakthrough should auto-publish interactive HTML Space dashboard');
    assert.match(publishedSpaces[0].html, /93\.2/);

    const metricsRes = await (
      await fetch(`${base}/api/v1/org/groups/${encodeURIComponent(group.id)}/teamwork/metrics?workflowId=${encodeURIComponent(saved.workflow.id)}`, { headers })
    ).json();
    assert.equal(metricsRes.metrics[0].bestValue, 93.2);

    // Verify SQLite v5 persistence across reopen
    const reopened = new TicketLedger(path.join(dir, 'fmc-data'));
    const rec = reopened.getTeamworkKv(group.id, 'sota_metric', saved.workflow.id);
    assert.equal(rec.bestValue, 93.2);
    assert.equal(rec.history.length, 2);
    reopened.close();

    // Test Durable Checkpoint Resume: Step 1 succeeds once, Step 2 fails, resume skips Step 1!
    const wf2 = org.saveTeamworkWorkflow({
      groupId: group.id,
      config: {
        name: '断点续跑测试',
        description: '',
        questionPolicy: 'auto_resolve',
        layoutPreset: 'horizontal',
        nodes: [
          { id: 's1', memberId: m1.id, memberName: 'Codex', cliId: 'codex', role: 'RESUME_STEP_1', x: 0, y: 0 },
          { id: 's2', memberId: m1.id, memberName: 'Codex', cliId: 'codex', role: 'RESUME_STEP_2', x: 200, y: 0 }
        ],
        edges: [
          { id: 'es', fromNodeId: 's1', toNodeId: 's2', relation: 'handoff', taskPrompt: '', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' }
        ]
      }
    });
    const rStart = org.startTeamworkRun({ workflowId: wf2.workflow.id, goal: '测试断点续跑' });
    let rFailed = null;
    for (let i = 0; i < 60; i += 1) {
      rFailed = org.getTeamworkRun(rStart.run.id);
      if (rFailed && rFailed.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(rFailed.status, 'failed');
    assert.equal(wikiRuns, 1);
    assert.equal(step2Runs, 1);

    const resumed = org.resumeTeamworkRun(rStart.run.id);
    assert.equal(resumed.ok, true);
    let rRecovered = null;
    for (let i = 0; i < 60; i += 1) {
      rRecovered = org.getTeamworkRun(rStart.run.id);
      if (rRecovered && rRecovered.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(rRecovered.status, 'completed', JSON.stringify(rRecovered));
    assert.equal(wikiRuns, 1, 'Durable resume MUST skip already-completed Step 1!');
    assert.equal(step2Runs, 2, 'Durable resume runs Step 2 from checkpoint');
  } finally {
    server.stop();
    org.dispose();
    store.close();
  }
});
