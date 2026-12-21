const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { installElectronMock } = require('./_electronMock.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-blueprint-health-'));
installElectronMock(root);

const { FmcStore } = require('../../dist-electron/store');
const { GroupOrgManager } = require('../../dist-electron/groupOrgManager');
const { ControlServer } = require('../../dist-electron/controlServer');
const { MuseActions } = require('../../dist-electron/museActions');
const { intent } = require('../../dist-electron/actionCatalog');
const { buildMuseGuide } = require('../../dist-electron/museGuide');
const { computeFeedbackResetEdges, resolveTeamworkDependencies } = require('../../dist-electron/teamworkEngine');

test.after(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // ignore transient Windows locks
  }
});

test('Stuck-red bug fix: failed tasks & restarts never leave status=error; startup model audit detects unavailable models & batch replaces them', async () => {
  const dir = path.join(root, 'member-health');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const store = new FmcStore();
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });

  // Seed legacy stuck 'error' member + member with removed model + member on disabled CLI
  store.update((s) => {
    s.cliConfigs.codex = {
      enabled: true,
      defaultModel: 'gpt-5.4',
      allowedModels: ['gpt-5.4', 'gpt-5.4-mini']
    };
    s.cliConfigs.claude = {
      enabled: false,
      defaultModel: 'claude-sonnet-4',
      allowedModels: ['claude-sonnet-4']
    };
    s.orgMembers = [
      {
        id: 'omem-stuck-red',
        kind: 'cli',
        nickname: '深度调研员',
        cliId: 'codex',
        model: 'gpt-legacy-removed',
        persona: '深度调研',
        avatarColor: '#10b981',
        status: 'error',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      },
      {
        id: 'omem-disabled-cli',
        kind: 'cli',
        nickname: '事实核查员',
        cliId: 'claude',
        model: 'claude-sonnet-4',
        persona: '事实核查',
        avatarColor: '#3b82f6',
        status: 'error',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      },
      {
        id: 'omem-healthy',
        kind: 'cli',
        nickname: 'Codex 工程师',
        cliId: 'codex',
        model: 'gpt-5.4',
        persona: '工程开发',
        avatarColor: '#8b5cf6',
        status: 'idle',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
    ];
  });

  const tasks = new Map();
  let org;
  const fakeRunner = {
    listTasks: () => [...tasks.values()],
    getTask: (id) => tasks.get(id),
    listRunningTasksForRepo: () => [],
    modelStatus: (_cli, m) => (m === 'gpt-bad-unsupported' ? 'unsupported' : 'passed'),
    async dispatch(req) {
      const taskId = `fail-${tasks.size + 1}`;
      const info = {
        taskId,
        projectId: req.projectId,
        agentId: req.agentId,
        model: req.model || 'gpt-5.4',
        messageId: `msg-${taskId}`,
        orgGroupId: req.orgGroupId,
        orgMemberId: req.orgMemberId,
        status: 'running',
        output: '',
        startedAt: new Date().toISOString()
      };
      tasks.set(taskId, info);
      setTimeout(() => {
        info.status = 'error';
        info.exitCode = 1;
        info.output = 'Simulated non-model runtime error';
        info.failureSummary = '模拟执行报错';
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
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    ledgerDir: path.join(dir, 'fmc-data'),
    onStateChanged: () => {}
  });
  org.stop();

  const port = 29960 + Math.floor(Math.random() * 120);
  store.update((s) => {
    s.controlApi.port = port;
    s.controlApi.token = 'health-token';
  });
  const server = new ControlServer(
    store,
    fakeRunner,
    { getStatus: () => ({}), setConfig: () => {} },
    { getCache: () => ({ digest: '', sources: [] }), needsCloudRefresh: () => false },
    { getCachedQuotas: () => ({}) },
    () => {}
  );
  server.setGroupOrg(org);
  const actions = new MuseActions(
    store,
    org,
    async () => [
      {
        id: 'codex',
        name: 'Codex',
        installed: true,
        models: ['gpt-5.4', 'gpt-5.4-mini'],
        config: store.getState().cliConfigs.codex
      },
      {
        id: 'claude',
        name: 'Claude Code',
        installed: true,
        models: ['claude-sonnet-4'],
        config: store.getState().cliConfigs.claude
      }
    ],
    () => ({ digest: '', sources: [] }),
    () => {}
  );
  server.mobileHub.actions = actions;
  await server.start();

  try {
    // 1. Legacy 'error' statuses MUST be cleared to 'idle' on startup!
    const membersAfterBoot = store.getState().orgMembers;
    assert.equal(membersAfterBoot.find((m) => m.id === 'omem-stuck-red').status, 'idle');
    assert.equal(membersAfterBoot.find((m) => m.id === 'omem-disabled-cli').status, 'idle');

    // 2. Startup availability audit flags both bad members with concrete suggestions
    const audit = org.auditMembersAvailability();
    assert.equal(audit.unavailableCount, 2);
    const bad1 = audit.issues.find((i) => i.memberId === 'omem-stuck-red');
    const bad2 = audit.issues.find((i) => i.memberId === 'omem-disabled-cli');
    assert.equal(bad1.availability.reasonCode, 'model_not_in_pool');
    assert.equal(bad1.availability.suggestedCliId, 'codex');
    assert.equal(bad1.availability.suggestedModel, 'gpt-5.4');
    assert.equal(bad2.availability.reasonCode, 'cli_disabled');
    assert.equal(bad2.availability.suggestedCliId, 'codex');
    assert.equal(bad2.availability.suggestedModel, 'gpt-5.4');

    // 3. Running a task that FAILS returns healthy member to status='idle' (NOT 'error'!)
    const grp = org.createProjectGroup({ name: '状态测试群', repoPath: repoDir, memberIds: ['omem-healthy'] });
    await org.dispatchToMember({
      groupId: grp.id,
      memberId: 'omem-healthy',
      upstreamMemberId: 'org-user',
      prompt: '触发一次失败任务验证不卡红',
      directOnly: true,
      allowAutoFallback: false
    });
    await new Promise((r) => setTimeout(r, 80));
    const afterFail = store.getState().orgMembers.find((m) => m.id === 'omem-healthy');
    assert.equal(afterFail.status, 'idle', 'Failed task MUST release working red status back to idle');
    assert.equal(afterFail.availability?.state, 'available', 'One-off task error must not break model availability');

    // 4. REST health endpoint + MuseActions repair_models flow fixes both bad members cleanly
    assert.equal(intent('帮我修复不可用员工模型'), 'repair_models');
    const base = `http://127.0.0.1:${port}`;
    const headers = { Authorization: 'Bearer health-token', 'Content-Type': 'application/json' };
    const healthRes = await (await fetch(`${base}/api/v1/org/members/health`, { headers })).json();
    assert.equal(healthRes.ok, true);
    assert.equal(healthRes.audit.unavailableCount, 2);

    const opened = await actions.request('desktop', { op: 'open', kind: 'repair_models', text: '修复不可用员工模型' });
    assert.equal(opened.form.kind, 'repair_models');
    const submitted = await actions.request('desktop', {
      op: 'submit',
      id: opened.form.id,
      values: { members: ['omem-stuck-red', 'omem-disabled-cli'] }
    });
    assert.equal(submitted.ticket.status, 'pending');
    const confirmed = await actions.request('desktop', { op: 'confirm', id: submitted.ticket.id });
    assert.equal(confirmed.ticket.status, 'done');

    const postAudit = org.auditMembersAvailability();
    assert.equal(postAudit.unavailableCount, 0);
    assert.equal(store.getState().orgMembers.find((m) => m.id === 'omem-stuck-red').model, 'gpt-5.4');
    assert.equal(store.getState().orgMembers.find((m) => m.id === 'omem-disabled-cli').cliId, 'codex');
  } finally {
    server.stop();
    org.dispose();
    store.close();
  }
});

test('One-step Blueprint assembly via POST /api/v1/org/propose (customMembers + teamworkBlueprint) -> confirmRoster builds group, roles, DAG & Kickoff without wasting quota', async () => {
  const dir = path.join(root, 'blueprint-assembly');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const store = new FmcStore();
  const repoDir = path.join(dir, 'ar-repo');
  fs.mkdirSync(repoDir, { recursive: true });
  const port = 30100 + Math.floor(Math.random() * 120);

  store.update((s) => {
    s.controlApi.port = port;
    s.controlApi.token = 'bp-token';
    s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5.4', allowedModels: ['gpt-5.4', 'gpt-5.4-codex'] };
    s.cliConfigs.antigravity = { enabled: true, defaultModel: 'gemini-3-pro', allowedModels: ['gemini-3-pro'] };
    s.workflow.planApprovalMode = 'adaptive';
    s.workflow.reviewMode = 'direct_user';
  });

  let dispatchedCount = 0;
  const fakeRunner = {
    listTasks: () => [],
    getTask: () => undefined,
    listRunningTasksForRepo: () => [],
    modelStatus: () => 'passed',
    async dispatch() {
      dispatchedCount += 1;
      throw new Error('Should NOT dispatch premature ad-hoc tasks when Kickoff Template awaits boss Idea');
    },
    cancel: () => true
  };

  const org = new GroupOrgManager({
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
    { getCache: () => ({ digest: '', sources: [] }), needsCloudRefresh: () => false },
    { getCachedQuotas: () => ({}) },
    () => {}
  );
  server.setGroupOrg(org);
  await server.start();

  try {
    const base = `http://127.0.0.1:${port}`;
    const headers = { Authorization: 'Bearer bp-token', 'Content-Type': 'application/json' };

    // Verify blueprints guide & standing brief instructions exist
    const bpGuide = buildMuseGuide(base, 'blueprints');
    assert.equal(bpGuide.topic, 'blueprints');
    assert.match(bpGuide.guide, /customMembers/);
    assert.match(bpGuide.guide, /teamworkBlueprint/);

    const proposeRes = await (
      await fetch(`${base}/api/v1/org/propose`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          groupAction: 'create_new',
          targetGroupName: 'AutoResearch 科研攻关',
          repoPath: repoDir,
          taskPrompt: '先建领域 Knowledgebase Wiki，再由 Leader 并行探索、代码实验、双模型独立 Review 持续击败 SOTA',
          customMembers: [
            {
              tempId: 'wiki',
              nickname: '领域 Wiki 建库员',
              cliId: 'codex',
              model: 'gpt-5.4',
              reasoningEffort: 'high',
              persona: '构建领域知识库',
              roleBoundary: '只建 Wiki 与基线表，不改实验代码',
              taskBrief: '建立 knowledgebase/INDEX.md',
              reason: 'Codex 擅长资料检索与结构化建库'
            },
            {
              tempId: 'leader',
              nickname: 'Research Leader',
              cliId: 'antigravity',
              model: 'gemini-4-neon-unopened', // Intentionally un-opened -> must auto-map safely to gemini-3-pro!
              reasoningEffort: 'xhigh',
              persona: '科研统筹与多方向探索',
              roleBoundary: '严禁自己写实验代码',
              taskBrief: '规划多方向探索并裁决 SOTA 门禁',
              reason: '统筹推理'
            },
            {
              tempId: 'coder',
              nickname: '代码实验员',
              cliId: 'codex',
              model: 'gpt-5.4-codex',
              reasoningEffort: 'high',
              persona: '代码实现与量化实验',
              roleBoundary: '不得篡改评测脚本',
              taskBrief: '实现算法并跑对比实验',
              reason: '代码与实验专精'
            },
            {
              tempId: 'revA',
              nickname: '独立审稿人 A',
              cliId: 'codex',
              model: 'gpt-5.4',
              reasoningEffort: 'high',
              persona: '方法与统计审稿',
              roleBoundary: '只读审阅，严禁改代码',
              taskBrief: '独立评审方法严谨性',
              reason: '独立审稿视角 A'
            },
            {
              tempId: 'revB',
              nickname: '独立审稿人 B',
              cliId: 'antigravity',
              model: 'gemini-3-pro',
              reasoningEffort: 'high',
              persona: '可复现性与顶会门槛审稿',
              roleBoundary: '只读审阅，严禁改代码',
              taskBrief: '独立评审可复现性',
              reason: '跨模型独立审稿视角 B'
            }
          ],
          teamworkBlueprint: {
            name: 'AutoResearch SOTA 持续闭环',
            wikiDir: 'knowledgebase/',
            continuousMode: true,
            stopCondition: '击败 SOTA 且双盲审均通过',
            kickoffTemplate: '# AutoResearch 开炼\n{{填入粗糙 Idea}}',
            nodes: [
              { id: 'n_wiki', memberTempId: 'wiki', role: '建立领域 Wiki', accessMode: 'read_write', phaseLabel: 'Phase 0' },
              { id: 'n_lead', memberTempId: 'leader', role: '统筹探索', doNot: '严禁改代码', accessMode: 'read_only', phaseLabel: 'Phase 1' },
              { id: 'n_code', memberTempId: 'coder', role: '实现与实验', accessMode: 'read_write', phaseLabel: 'Phase 2' },
              { id: 'n_revA', memberTempId: 'revA', role: '独立审稿 A', doNot: '只读审阅', accessMode: 'read_only', phaseLabel: 'Phase 3A' },
              { id: 'n_revB', memberTempId: 'revB', role: '独立审稿 B', doNot: '只读审阅', accessMode: 'read_only', phaseLabel: 'Phase 3B' },
              { id: 'n_gate', memberTempId: 'leader', role: 'SOTA 门禁裁决', doNot: '不改代码', accessMode: 'read_only', phaseLabel: 'Phase 4' }
            ],
            edges: [
              { fromNodeId: 'n_wiki', toNodeId: 'n_lead', relation: 'handoff', maxRounds: 1 },
              { fromNodeId: 'n_lead', toNodeId: 'n_code', relation: 'handoff', maxRounds: 10 },
              { fromNodeId: 'n_code', toNodeId: 'n_revA', relation: 'broadcast', maxRounds: 10 },
              { fromNodeId: 'n_code', toNodeId: 'n_revB', relation: 'broadcast', maxRounds: 10 },
              { fromNodeId: 'n_revA', toNodeId: 'n_gate', relation: 'merge', mergePolicy: 'all', maxRounds: 10 },
              { fromNodeId: 'n_revB', toNodeId: 'n_gate', relation: 'merge', mergePolicy: 'all', maxRounds: 10 },
              { fromNodeId: 'n_gate', toNodeId: 'n_lead', relation: 'review_loop', maxRounds: 10 }
            ]
          }
        })
      })
    ).json();

    assert.equal(proposeRes.ok, true);
    assert.equal(proposeRes.proposal.members.length, 5);
    const mappedLeader = proposeRes.proposal.members.find((m) => m.tempId === 'leader');
    assert.equal(mappedLeader.model, 'gemini-3-pro', 'Un-opened model MUST safely map to user open model pool');
    assert.match(mappedLeader.reason, /自动映射为 gemini-3-pro/);

    // Boss clicks Confirm once -> creates group + 5 role members + saves DAG + posts Kickoff template
    const confirmed = await org.confirmRoster({
      proposalId: proposeRes.proposal.proposalId,
      groupAction: 'create_new',
      targetGroupName: proposeRes.proposal.targetGroupName,
      repoPath: repoDir,
      members: proposeRes.proposal.members
    });

    assert.equal(confirmed.members.length, 5);
    assert.ok(confirmed.workflow, 'Blueprint workflow must be materialized & saved into SQLite');
    assert.equal(confirmed.workflow.nodes.length, 6);
    assert.equal(confirmed.workflow.wikiDir, 'knowledgebase/');
    assert.equal(confirmed.workflow.continuousMode, true);
    assert.match(confirmed.workflow.kickoffTemplate, /填入粗糙 Idea/);
    assert.equal(dispatchedCount, 0, 'Must NOT prematurely dispatch CLI tasks before boss fills Kickoff Idea');

    // Verify SQLite persistence round-trip preserves v4 metadata
    const reloaded = org.getTeamworkWorkflow(confirmed.workflow.id);
    assert.equal(reloaded.wikiDir, 'knowledgebase/');
    assert.equal(reloaded.stopCondition, '击败 SOTA 且双盲审均通过');
    assert.equal(reloaded.continuousMode, true);
  } finally {
    server.stop();
    org.dispose();
    store.close();
  }
});

test('Multi-branch Round-2 merge waits for BOTH fresh blind reviews (no stale Round-1 leak), preserves Phase-0 Wiki, injects DO NOT rules, and supports continuous Epoch continuation', async () => {
  const dir = path.join(root, 'round2-merge-epoch');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const store = new FmcStore();
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });

  store.update((s) => {
    s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5.4', allowedModels: ['gpt-5.4'] };
    s.cliConfigs.claude = { enabled: true, defaultModel: 'claude-sonnet', allowedModels: ['claude-sonnet'] };
    s.workflow.planApprovalMode = 'never';
    s.workflow.reviewMode = 'direct_user';
  });

  const tasks = new Map();
  let org;
  let wikiCalls = 0;
  let leaderCalls = 0;
  let revACalls = 0;
  let revBCalls = 0;
  let gateCalls = 0;
  const capturedPrompts = [];

  const fakeRunner = {
    listTasks: () => [...tasks.values()],
    getTask: (id) => tasks.get(id),
    listRunningTasksForRepo: () => [],
    modelStatus: () => 'passed',
    async dispatch(req) {
      const taskId = `r2t-${tasks.size + 1}`;
      capturedPrompts.push(req.prompt);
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

      // Deliberately make RevB MUCH SLOWER in Round 2 (130ms vs 15ms) to prove Gate waits for RevB Round 2!
      let delayMs = 15;
      let out = '';
      if (req.prompt.includes('Phase 0 · Wiki')) {
        wikiCalls += 1;
        assert.match(req.prompt, /knowledgebase\/INDEX\.md/);
        out = 'WIKI_BASELINE_SOTA_91.2';
      } else if (req.prompt.includes('Phase 1 · Leader')) {
        leaderCalls += 1;
        assert.match(req.prompt, /WIKI_BASELINE_SOTA_91\.2/, 'Leader must keep Phase-0 Wiki context on every round');
        assert.match(req.prompt, /严禁自己改实验代码/);
        assert.match(req.prompt, /只读评审\/统筹/);
        out = `LEADER_PLAN_R${leaderCalls}`;
      } else if (req.prompt.includes('Phase 2A · RevA')) {
        revACalls += 1;
        out = `REV_A_R${revACalls}`;
      } else if (req.prompt.includes('Phase 2B · RevB')) {
        revBCalls += 1;
        if (revBCalls === 2) delayMs = 130;
        out = `REV_B_R${revBCalls}`;
      } else if (req.prompt.includes('Phase 3 · Gate')) {
        gateCalls += 1;
        if (gateCalls === 1) {
          assert.match(req.prompt, /REV_A_R1/);
          assert.match(req.prompt, /REV_B_R1/);
          out = '第 1 轮尚未击败 SOTA，需要修改并开启第 2 轮。';
        } else {
          // CRITICAL ASSERTION: Round 2 Gate MUST receive BOTH REV_A_R2 AND REV_B_R2!
          assert.match(req.prompt, /REV_A_R2/, 'Gate Round 2 missing RevA Round 2');
          assert.match(req.prompt, /REV_B_R2/, 'Gate Round 2 fired early with stale RevB Round 1!');
          out = '仍差 0.3% 击败 SOTA，需要修改（用于验证持续模式 Epoch 优雅收敛）。';
        }
      }

      setTimeout(() => {
        info.output = out;
        info.answer = out;
        info.status = 'done';
        info.exitCode = 0;
        info.finishedAt = new Date().toISOString();
        org.handleTaskFinished(info);
      }, delayMs);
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
    const group = org.createProjectGroup({ name: '多轮盲审回归群', repoPath: repoDir });
    const m1 = org.addMemberToGroup(group.id, { cliId: 'codex', nickname: 'Codex', model: 'gpt-5.4', persona: '干活' }).member;
    const m2 = org.addMemberToGroup(group.id, { cliId: 'claude', nickname: 'Claude', model: 'claude-sonnet', persona: '审稿' }).member;

    const nodes = [
      { id: 'wiki', memberId: m1.id, memberName: 'Codex', cliId: 'codex', role: '建 Wiki', phaseLabel: 'Phase 0 · Wiki', accessMode: 'read_write', x: 0, y: 0 },
      { id: 'lead', memberId: m2.id, memberName: 'Claude', cliId: 'claude', role: '统筹探索', phaseLabel: 'Phase 1 · Leader', accessMode: 'read_only', doNot: '严禁自己改实验代码', x: 200, y: 0 },
      { id: 'revA', memberId: m1.id, memberName: 'Codex', cliId: 'codex', role: '盲审 A', phaseLabel: 'Phase 2A · RevA', accessMode: 'read_only', x: 400, y: 0 },
      { id: 'revB', memberId: m2.id, memberName: 'Claude', cliId: 'claude', role: '盲审 B', phaseLabel: 'Phase 2B · RevB', accessMode: 'read_only', x: 400, y: 150 },
      { id: 'gate', memberId: m2.id, memberName: 'Claude', cliId: 'claude', role: 'SOTA 门禁', phaseLabel: 'Phase 3 · Gate', accessMode: 'read_only', x: 600, y: 75 }
    ];
    const edges = [
      { id: 'e_wl', fromNodeId: 'wiki', toNodeId: 'lead', relation: 'handoff', taskPrompt: '', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' },
      { id: 'e_la', fromNodeId: 'lead', toNodeId: 'revA', relation: 'broadcast', taskPrompt: '', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' },
      { id: 'e_lb', fromNodeId: 'lead', toNodeId: 'revB', relation: 'broadcast', taskPrompt: '', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' },
      { id: 'e_ag', fromNodeId: 'revA', toNodeId: 'gate', relation: 'merge', taskPrompt: '', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' },
      { id: 'e_bg', fromNodeId: 'revB', toNodeId: 'gate', relation: 'merge', taskPrompt: '', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' },
      { id: 'e_gl', fromNodeId: 'gate', toNodeId: 'lead', relation: 'review_loop', taskPrompt: '进入下一轮', mergePolicy: 'all', maxRounds: 1, payloadMode: 'full_reply' }
    ];

    // Unit-check computeFeedbackResetEdges directly: keeps e_wl, resets e_la/e_lb/e_ag/e_bg!
    const deps = resolveTeamworkDependencies(nodes, edges);
    const resetIds = computeFeedbackResetEdges(nodes, edges, deps.feedbackIds, edges[5]);
    assert.equal(resetIds.has('e_wl'), false, 'External Phase-0 Wiki edge MUST NOT be reset');
    assert.equal(resetIds.has('e_ag'), true);
    assert.equal(resetIds.has('e_bg'), true);

    const saved = org.saveTeamworkWorkflow({
      groupId: group.id,
      config: {
        name: '双盲审多轮回归',
        description: '',
        questionPolicy: 'auto_resolve',
        layoutPreset: 'horizontal',
        wikiDir: 'knowledgebase/',
        stopCondition: '击败 92% SOTA',
        continuousMode: true,
        nodes,
        edges
      }
    });
    assert.equal(saved.ok, true);

    const started = org.startTeamworkRun({ workflowId: saved.workflow.id, goal: '冲击 SOTA 92%' });
    assert.equal(started.ok, true);

    let run1 = null;
    for (let i = 0; i < 80; i += 1) {
      run1 = org.getTeamworkRun(started.run.id);
      if (run1 && run1.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 30));
    }

    assert.equal(wikiCalls, 1, 'Phase 0 Wiki must execute ONCE and NOT re-run in Round 2');
    assert.equal(leaderCalls, 2);
    assert.equal(revACalls, 2);
    assert.equal(revBCalls, 2);
    assert.equal(gateCalls, 2);
    assert.equal(run1.status, 'completed', 'Continuous mode epoch completion settles cleanly as completed');
    assert.match(run1.error || '', /Epoch/);

    // Verify Epoch #2 continuation carries forward Epoch #1 summary
    const epoch2 = org.startTeamworkRun({
      workflowId: saved.workflow.id,
      goal: '冲击 SOTA 92%',
      continueFromRunId: run1.id
    });
    assert.equal(epoch2.ok, true);
    assert.match(epoch2.run.goal, /上一 Epoch 阶段成果/);
    org.stopTeamworkRun(epoch2.run.id);
  } finally {
    org.dispose();
    store.close();
  }
});
