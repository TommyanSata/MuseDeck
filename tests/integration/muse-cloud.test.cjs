const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { installElectronMock } = require('./_electronMock.cjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-cloud-'));
installElectronMock(root);
const { ProjectSupervision } = require('../../dist-electron/projectSupervision');
const { FmcStore } = require('../../dist-electron/store');
const { ControlServer } = require('../../dist-electron/controlServer');
const { MuseCloudJobs } = require('../../dist-electron/museCloudJobs');
const { GroupOrgManager } = require('../../dist-electron/groupOrgManager');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const tick = () => new Promise((r) => setImmediate(r));
const waitFor = async (predicate) => {
  for (let i = 0; i < 120; i++) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail('expected cloud callback');
};
const port = () =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const n = server.address().port;
      server.close(() => resolve(n));
    });
  });
test('云端单次回调需要认证，校验分工并拒绝重复提交', async () => {
  installElectronMock(path.join(root, 'http'));
  const store = new FmcStore();
  const n = await port();
  store.update((s) => {
    s.controlApi.port = n;
    s.controlApi.token = 'fixture-token';
    s.controlApi.allowLanAccess = false;
  });
  const server = new ControlServer(store, {}, {}, {}, {}, () => {});
  let url;
  const jobs = new MuseCloudJobs(async (id) => {
    url = 'http://127.0.0.1:' + n + '/api/v1/muse/jobs/' + id;
    return true;
  }, 5000);
  const watch = new ProjectSupervision(store, {}, jobs, () => {});
  store.update((s) => {
    s.orgGroups = [{ id: 'g', name: '测试', kind: 'project', repoPath: 'local-secret' }];
  });
  watch.configure('g', 30);
  server.setGroupOrg({ cloud: jobs, supervision: watch });
  await server.start();
  try {
    const pending = jobs.request('team', { goal: 'test', candidates: [{ name: 'A' }] });
    await tick();
    assert.equal((await fetch(url)).status, 401);
    const headers = { Authorization: 'Bearer fixture-token', 'Content-Type': 'application/json' };
    const endpoint = 'http://127.0.0.1:' + n + '/api/v1/muse/supervision';
    assert.equal((await fetch(endpoint)).status, 401);
    const { projects } = await (await fetch(endpoint, { headers })).json();
    assert.equal(projects.length, 1);
    assert.ok(!JSON.stringify(projects).includes('local-secret'));
    const review = (version) =>
      fetch(endpoint, {
        headers,
        method: 'POST',
        body: JSON.stringify({ groupId: 'g', version, attention: false, note: '等待新任务' }),
      });
    assert.equal((await review('old')).status, 409);
    assert.equal((await review(projects[0].version)).status, 200);
    assert.equal((await review(projects[0].version)).status, 409);
    const payload = await (await fetch(url, { headers })).json();
    assert.equal(payload.kind, 'team');
    const post = (roles) => fetch(url, { headers, method: 'POST', body: JSON.stringify({ roles }) });
    const role = { index: 0, focus: '核对来源' };
    assert.equal((await post([role, role])).status, 422);
    assert.equal((await post([{ ...role, index: 2 }])).status, 422);
    assert.equal((await post([role])).status, 200);
    assert.deepEqual(await pending, { roles: [role] });
    assert.equal((await post([role])).status, 410);
    assert.equal((await fetch(url, { headers })).status, 410);
  } finally {
    jobs.stop();
    server.stop();
    store.close();
  }
});
test('云端选择分工、首轮汇报、每日选题和提要，反馈影响下一期，暂停撤销未完成选题', async () => {
  installElectronMock(path.join(root, 'org'));
  const store = new FmcStore();
  store.update((s) => {
    s.settings.projectRoot = root;
    s.cliConfigs.codex = { enabled: true, defaultModel: 'fixture' };
  });
  const calls = [],
    tasks = [];
  const cloud = new MuseCloudJobs(async (id, kind) => {
    calls.push({ id, kind });
    return true;
  }, 3000);
  const org = new GroupOrgManager({
    store,
    cloud,
    runner: {
      dispatch: async (req) => {
        const t = {
          ...req,
          taskId: 't' + tasks.length,
          status: 'running',
          answer: '员工初稿 password=secretValue',
          output: 'stderr-only',
        };
        tasks.push(t);
        return t;
      },
      listRunningTasksForRepo: () => [],
    },
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    onStateChanged() {},
  });
  const roles = [
    { nickname: '研究员', persona: '调研', cliId: 'codex', model: 'fixture', taskBrief: '研究', tempId: 'a' },
  ];
  const finish = async (t) => {
    await tick();
    t.status = 'done';
    org.handleTaskFinished(t);
    await tick();
  };
  const next = async (kind) => {
    await waitFor(() => calls.length);
    const call = calls.shift();
    assert.equal(call.kind, kind);
    return call.id;
  };
  try {
    const { proposal: p } = await org.proposeTeam({
      taskPrompt: '帮我调研焊接，每天下午两点发报告',
      customMembers: roles,
    });
    const planned = org.planTeam(p.proposalId, roles);
    const team = await next('team');
    assert.equal(tasks.length, 0);
    cloud.submit(team, { roles: [{ index: 0, focus: '调研焊接资料' }] });
    assert.equal((await planned)[0].focus, '调研焊接资料');
    const { group: g } = await org.confirmRoster({
      proposalId: p.proposalId,
      targetGroupName: '科研组',
      members: roles,
      dailyTime: '14:00',
      cloudDaily: true,
      cloudSummary: true,
    });
    await finish(tasks[0]);
    const summary = await next('summary');
    const data = JSON.stringify(cloud.read(summary));
    assert.ok(!data.includes('stderr-only') && !data.includes('secretValue'));
    cloud.submit(summary, { report: '已核对员工分析，仍需补充原始测量来源。' });
    await tick();
    assert.match(g.secretaryReports[0].summary, /仍需补充原始测量来源/);
    assert.match(g.secretaryReports[0].materials[0].answer, /员工初稿/);
    assert.ok(!JSON.stringify(g.secretaryReports).includes('secretValue'));
    org.setDailyFeedback(g.id, '请先复习昨天的定义');
    org.runDailyReports(new Date(2099, 1, 1, 14, 0));
    const lesson = await next('lesson');
    assert.equal(cloud.read(lesson).data.feedback, '请先复习昨天的定义');
    assert.equal(tasks.length, 1);
    assert.equal(cloud.submit(lesson, { topic: '非法\n主题', objective: 'x' }), 422);
    assert.equal(cloud.submit(lesson, { topic: '熔池视觉', objective: '理解基本概念' }), 200);
    await waitFor(() => tasks.length === 2);
    assert.match(tasks[1].prompt, /熔池视觉/);
    await finish(tasks[1]);
    const review = await next('review');
    assert.ok(!JSON.stringify(cloud.read(review)).includes('secretValue'));
    assert.ok(!g.museReports);
    const report = '今日从熔池视觉开始，先弄清楚图像与传感器的关系。';
    cloud.submit(review, { report });
    await tick();
    assert.equal(g.museReports[0].reviewNote, report);
    assert.match(g.museReports[0].text, /员工初稿/);
    assert.ok(g.museReports[0].reviewed);
    assert.ok(!store.getState().orgMessages.some((m) => m.content.includes(report)));
    org.runDailyReports(new Date(2099, 1, 2, 14, 0));
    const tomorrow = await next('lesson');
    assert.match(cloud.read(tomorrow).data.recent[0], /熔池视觉/);
    org.setDailyReport(g.id, null);
    assert.equal(cloud.submit(tomorrow, { topic: 'a', objective: 'b' }), 410);
    await tick();
    assert.equal(tasks.length, 2);
    assert.equal(g.museReports.length, 1);
    org.setDailyReport(g.id, {
      time: '14:00',
      cloud: true,
      memberId: g.dailyReport.memberId,
      prompt: '继续研究',
    });
    cloud.stop();
    org.runDailyReports(new Date(2099, 1, 3, 14, 1));
    await waitFor(() => tasks.length === 3);
    await finish(tasks[2]);
    assert.equal(g.museReports[0].reviewed, false);
    assert.match(g.museReports[0].text, /员工初稿/);
  } finally {
    org.stop();
    store.close();
  }
});
test('无回调时超时，不接受迟到的稿件', async () => {
  let id;
  const cloud = new MuseCloudJobs(async (key) => {
    id = key;
    return true;
  }, 30);
  assert.equal(await cloud.request('review', {}), null);
  assert.equal(cloud.submit(id, { report: '过期的稿件不可覆盖当前正在发布的内容' }), 410);
  cloud.stop();
});

test('督办按状态变化去重，屏蔽私聊和原始输出，识别静默、额度、确认和重启中断', async () => {
  installElectronMock(path.join(root, 'watch'));
  const store = new FmcStore();
  const calls = [],
    alerts = [];
  const task = {
    taskId: 'private-task-id',
    status: 'running',
    startedAt: new Date(Date.now() - 17 * 60000).toISOString(),
    output: 'private-log',
  };
  const g = { kind: 'project', id: 'g', name: '科研组', status: 'busy' };
  store.update((s) => {
    s.orgGroups = [g, { kind: 'member_dm', id: 'dm' }];
  });
  let running = task;
  const watch = new ProjectSupervision(
    store,
    { getTask: () => running },
    {
      request: async (kind, v) => {
        assert.equal(kind, 'supervise');
        calls.push(v);
        return v.reason === 'interrupted' ? null : { attention: true, note: '请跟进负责人' };
      },
    },
    () => {},
    (msg) => alerts.push(msg)
  );
  try {
    assert.throws(() => watch.configure('dm', 15));
    assert.throws(() => watch.configure('g', 1));
    watch.configure('g', 15);
    watch.tick();
    assert.equal(calls.length, 0);
    watch.track('g', '员工', task, 'a');
    const v = watch.list()[0];
    assert.equal(v.reason, 'quiet');
    assert.ok(!JSON.stringify(v).includes('private-'));
    watch.tick();
    await tick();
    watch.tick();
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(alerts.length, 1);
    task.lastOutputAt = new Date().toISOString();
    watch.tick();
    await tick();
    assert.equal(calls.at(-1).reason, 'running');
    assert.equal(alerts.length, 1);
    assert.equal(g.supervision.attention, false);
    running = undefined;
    watch.tick();
    await tick();
    assert.equal(g.supervision.source, 'local');
    assert.equal(alerts.length, 2);
    store.update((s) => {
      s.orgPendingQuotaResumes = [{ groupId: 'g', status: 'waiting', resumeAt: '14:00' }];
    });
    assert.equal(watch.list()[0].reason, 'quota');
    store.update((s) => {
      g.status = 'pending_confirm';
      s.orgMessages = [{ groupId: 'g', rosterProposal: { status: 'pending' } }];
    });
    assert.equal(watch.list()[0].reason, 'approval');
    store.update((s) => {
      s.workflow.autonomousThinkingEnabled = false;
    });
    assert.deepEqual(watch.list(), []);
    watch.configure('g', 0);
    assert.ok(!g.supervision);
  } finally {
    store.close();
  }
});
test('审批、模型和审阅三项策略协同，手动选择优先', () => {
  const { projectPolicy, defaultTeam, reviewInstruction } = require('../../dist-electron/projectPolicy');
  const w = { planApprovalMode: 'never', modelRoutingMode: 'muse_ask', reviewMode: 'direct_user' };
  assert.ok(projectPolicy(w, '整理笔记', 1).needsApproval);
  w.modelRoutingMode = 'user_default';
  assert.ok(!projectPolicy(w, '整理笔记', 1).needsApproval);
  assert.ok(projectPolicy(w, '先问我', 1).needsApproval);
  assert.match(reviewInstruction(w), /直接交给老板/);
  w.planApprovalMode = 'adaptive';
  assert.ok(projectPolicy(w, '架构迁移', 1).needsApproval);
  assert.ok(projectPolicy(w, '整理笔记', 2).needsApproval);
  assert.ok(!projectPolicy(w, '整理笔记', 1).needsApproval);
  const rows = [{ existingMemberId: 'a', cliId: 'codex', model: 'special' }];
  const [row] = defaultTeam(
    { cliConfigs: { codex: { defaultModel: 'default', reasoningEffort: 'low' } } },
    rows
  );
  assert.equal(row.model, 'default');
  assert.equal(row.existingMemberId, undefined);
  assert.equal(rows[0].model, 'special');
});

test('实际工作流中项目归属确认后按审批与模型偏好决定是否继续询问', async () => {
  const { WorkflowManager } = require('../../dist-electron/workflowManager');
  installElectronMock(path.join(root, 'approvals'));
  const store = new FmcStore();
  const manager = new WorkflowManager(
    store,
    () => {},
    async () => ({ ok: true, message: 'ok' }),
    async () => true
  );
  try {
    for (const [approval, routing, goal, allowed] of [
      ['always', 'muse_auto', '整理笔记', false],
      ['never', 'muse_ask', '整理笔记', false],
      ['adaptive', 'muse_auto', '整理笔记', true],
      ['adaptive', 'muse_auto', '架构重构', false],
      ['never', 'user_default', '整理反馈', true],
    ]) {
      store.update((s) =>
        Object.assign(s.workflow, { planApprovalMode: approval, modelRoutingMode: routing })
      );
      manager.startNewGoal(goal);
      assert.equal(manager.checkCanDispatch().allowed, false);
      await manager.approveProject(undefined, true);
      assert.equal(manager.checkCanDispatch().allowed, allowed);
    }
    assert.equal(manager.isDynamicModelAllowed(), false);
  } finally {
    store.close();
  }
});
test('群内分工自动汇总，关闭材料共享时不上传，云端建议不能跳过审批', async () => {
  installElectronMock(path.join(root, 'handoff'));
  const store = new FmcStore();
  const calls = [],
    tasks = [];
  store.update((s) => {
    s.settings.projectRoot = root;
    s.cliConfigs.codex = { enabled: true, defaultModel: 'fixture' };
    Object.assign(s.workflow, {
      modelRoutingMode: 'muse_auto',
      planApprovalMode: 'always',
      projectSecretary: 'status',
    });
  });
  const runner = {
    dispatch: async (req) => {
      const t = {
        ...req,
        taskId: 'id-' + tasks.length,
        startedAt: new Date().toISOString(),
        status: 'running',
        answer: '答复与证据',
        output: 'private-log',
      };
      tasks.push(t);
      return t;
    },
    listRunningTasksForRepo: () => [],
    getTask: (id) => tasks.find((t) => t.taskId === id),
  };
  const org = new GroupOrgManager({
    store,
    runner,
    cloud: {
      stop() {},
      request: async (kind, data) => {
        calls.push({ kind, data });
        return kind === 'summary' ? { report: '已收齐两位员工的答复，请查看验证证据。' } : null;
      },
    },
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    onStateChanged() {},
  });
  const roles = ['研究员', '核查员'].map((nickname, i) => ({
    nickname,
    cliId: 'codex',
    model: 'fixture',
    persona: '调研',
    tempId: String(i),
  }));
  try {
    const { proposal: p } = await org.proposeTeam({ taskPrompt: '研究和核查', customMembers: roles });
    assert.equal(p.policy.secretary, 'status');
    const { group: g, members } = await org.confirmRoster({
      proposalId: p.proposalId,
      targetGroupName: '工作流测试',
      members: roles,
      watchMinutes: 30,
    });
    await tick();
    const finish = (t, status) => {
      t.status = status;
      org.handleTaskFinished(t);
    };
    finish(tasks[0], 'done');
    finish(tasks[1], 'error');
    await tick();
    assert.equal(g.secretaryReports[0].cloud, false);
    assert.match(g.secretaryReports[0].summary, /未完成/);
    assert.equal(calls.length, 0);
    org.setSupervision(g.id, 15, true);
    await tick();
    await org.sendGroupMessage({ groupId: g.id, content: '@研究员 @核查员 整理笔记' });
    await tick();
    assert.equal(tasks.length, 4);
    finish(tasks[2], 'done');
    finish(tasks[3], 'done');
    await tick();
    assert.equal(g.secretaryReports.length, 2);
    assert.equal(g.secretaryReports[0].materials.length, 2);
    assert.equal(g.secretaryReports[0].cloud, true);
    assert.equal(calls.filter((c) => c.kind === 'summary').length, 1);
    assert.ok(!JSON.stringify(calls).includes('private-log'));
    assert.equal(await org.requestCloudDispatch(g.id, members[0].id, '整理反馈'), false);
    assert.equal(tasks.length, 4);
    assert.equal(g.status, 'pending_confirm');
    // user_default with empty member.model should inherit cfg.defaultModel and not falsely block
    store.update((s) => {
      Object.assign(s.workflow, { planApprovalMode: 'never', modelRoutingMode: 'user_default' });
      const target = s.orgMembers.find((m) => m.id === members[0].id);
      if (target) target.model = '';
    });
    assert.equal(await org.requestCloudDispatch(g.id, members[0].id, '整理反馈'), true);
    assert.equal(tasks.length, 5);
    finish(tasks[4], 'done');
  } finally {
    org.stop();
    store.close();
  }
});

test('取消组队卡立即释放云端槽位，普通目录排队中成员移出不卡死本轮汇总', async () => {
  installElectronMock(path.join(root, 'stale-and-queue'));
  const store = new FmcStore();
  store.update((s) => {
    s.settings.projectRoot = root;
    s.cliConfigs.codex = { enabled: true, defaultModel: 'fixture' };
  });
  const calls = [];
  const tasks = [];
  const cloud = new MuseCloudJobs(async (id, kind) => {
    calls.push({ id, kind });
    return true;
  }, 5000);
  const runner = {
    listRunningTasksForRepo: (p) => tasks.filter((t) => t.repoPath === p && t.status === 'running'),
    dispatch: async (req) => {
      const t = {
        ...req,
        taskId: 'q-' + tasks.length,
        startedAt: new Date().toISOString(),
        status: 'running',
        answer: '已完成材料',
        output: '已完成材料',
      };
      tasks.push(t);
      return t;
    },
    getTask: (id) => tasks.find((t) => t.taskId === id),
  };
  const org = new GroupOrgManager({
    store,
    runner,
    cloud,
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    onStateChanged() {},
  });
  const roles = ['一员', '二员'].map((nickname, i) => ({
    nickname,
    cliId: 'codex',
    model: 'fixture',
    persona: '调研',
    tempId: 'r' + i,
  }));
  try {
    // 1. Cancel pending proposal -> stale team job released immediately for the next proposal
    const { proposal: p1 } = await org.proposeTeam({ taskPrompt: '第一个方案', customMembers: roles });
    const firstPlan = org.planTeam(p1.proposalId, roles).catch(() => null);
    await waitFor(() => calls.length === 1);
    org.cancelPendingMuseProposal();
    assert.equal(await firstPlan, null);
    assert.equal(cloud.isActive(), false);
    const { proposal: p2 } = await org.proposeTeam({ taskPrompt: '第二个方案', customMembers: roles });
    const secondPlan = org.planTeam(p2.proposalId, roles);
    await waitFor(() => calls.length === 2);
    assert.equal(cloud.submit(calls[1].id, { roles: [{ index: 0, focus: '负责初稿' }] }), 200);
    assert.equal((await secondPlan)[0].focus, '负责初稿');

    // 2. Ordinary-folder queued member removed mid-wait -> round still finishes cleanly
    const { group: g, members } = await org.confirmRoster({
      proposalId: p2.proposalId,
      targetGroupName: '队列收尾测试',
      members: roles,
      watchMinutes: 30,
    });
    assert.equal(tasks.length, 1);
    store.update((s) => {
      const grp = s.orgGroups.find((x) => x.id === g.id);
      grp.memberIds = grp.memberIds.filter((id) => id !== members[1].id);
    });
    await new Promise((r) => setTimeout(r, 620));
    tasks[0].status = 'done';
    org.handleTaskFinished(tasks[0]);
    await tick();
    assert.equal(g.status, 'idle');
    assert.equal(g.secretaryReports.length, 1);
  } finally {
    org.stop();
    store.close();
  }
});

test('全局默认与单项目独立策略覆写、自动闭环冲刺、动态卡片与协议一致性', async () => {
  const { projectPolicy } = require('../../dist-electron/projectPolicy');
  const { buildMuseBrief } = require('../../dist-electron/controlServer');
  installElectronMock(path.join(root, 'policy-override'));
  const store = new FmcStore();
  const tasks = [];
  const cloudCalls = [];
  store.update((s) => {
    s.settings.projectRoot = root;
    s.cliConfigs.codex = { enabled: true, defaultModel: 'fixture', allowedModels: ['fixture'] };
    Object.assign(s.workflow, {
      planApprovalMode: 'never',
      modelRoutingMode: 'muse_auto',
      reviewMode: 'direct_user',
      projectSecretary: 'off',
      maxAutoRounds: 2,
      tokenBudget: 150000,
    });
  });

  // 1. adaptive habit-learning + compactCard dynamic UI flag
  const adaptiveWf = {
    planApprovalMode: 'adaptive',
    modelRoutingMode: 'muse_auto',
    reviewMode: 'muse_review',
    projectSecretary: 'materials',
    maxAutoRounds: 3,
    tokenBudget: 150000,
  };
  assert.equal(projectPolicy(adaptiveWf, '调研焊接进展', 2, { habitMatched: true }).needsApproval, false);
  assert.equal(projectPolicy(adaptiveWf, '调研焊接进展', 2, { habitMatched: true }).compactCard, true);
  assert.equal(projectPolicy({ ...adaptiveWf, planApprovalMode: 'always' }, '整理笔记', 1).compactCard, false);

  // 2. buildMuseBrief must match current policy with no self-contradictory A/B/C mandate
  const brief = buildMuseBrief(store.getState(), []);
  assert.ok(!brief.includes('三选一铁律'));
  assert.ok(brief.includes('policyOverride'));

  const runner = {
    listRunningTasksForRepo: () => [],
    dispatch: async (req) => {
      const t = {
        ...req,
        taskId: 'po-' + tasks.length,
        startedAt: new Date().toISOString(),
        status: 'running',
        answer: '员工交付',
        output: '员工交付',
      };
      tasks.push(t);
      return t;
    },
    getTask: (id) => tasks.find((t) => t.taskId === id),
  };
  const org = new GroupOrgManager({
    store,
    runner,
    cloud: {
      stop() {},
      request: async (kind, data) => {
        cloudCalls.push({ kind, data });
        return kind === 'summary' ? { report: '云端秘书已整理核心项目最终交付。' } : null;
      },
    },
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    onStateChanged() {},
  });
  try {
    const role = [{ nickname: '主程', cliId: 'codex', model: 'fixture', persona: '工程', tempId: 'm0' }];
    // Group A inherits global (never + direct_user + off)
    const { proposal: pA } = await org.proposeTeam({ taskPrompt: '常规日常任务', customMembers: role });
    const { group: gA, members: mA } = await org.confirmRoster({
      proposalId: pA.proposalId,
      targetGroupName: '常规项目A',
      createOnly: true,
      members: role,
    });
    // Group B overrides as critical project (always + auto_sprint + materials + 500k budget)
    const { proposal: pB } = await org.proposeTeam({ taskPrompt: '核心严控任务', customMembers: role });
    const { group: gB, members: mB } = await org.confirmRoster({
      proposalId: pB.proposalId,
      targetGroupName: '核心项目B',
      createOnly: true,
      policyOverride: {
        importance: 'critical',
        planApprovalMode: 'always',
        reviewMode: 'auto_sprint',
        projectSecretary: 'materials',
        maxAutoRounds: 3,
        tokenBudget: 500000,
      },
      members: role,
    });
    assert.equal(gB.policyOverride.tokenBudget, 500000);
    assert.equal(gB.supervision.shareMaterials, true);

    // Group A inherits never -> auto-dispatches directly, direct_user skips cloud summary
    assert.equal(await org.requestCloudDispatch(gA.id, mA[0].id, '补齐表格'), true);
    assert.equal(tasks.length, 1);
    tasks[0].status = 'done';
    org.handleTaskFinished(tasks[0]);
    await tick();
    assert.equal(cloudCalls.length, 0);

    // Group B overrides to always -> blocks cloud auto-dispatch & holds for confirmation
    assert.equal(await org.requestCloudDispatch(gB.id, mB[0].id, '补齐核心方案'), false);
    assert.equal(gB.status, 'pending_confirm');
    assert.equal(tasks.length, 1);

    // Confirm Group B's pending proposal -> triggers auto_sprint retry on Round 1 error, then cloud summary on Round 2 success
    const msgB = store.getState().orgMessages.find((m) => m.groupId === gB.id && m.rosterProposal?.status === 'pending');
    assert.ok(msgB);
    assert.equal(msgB.rosterProposal.policy.overridden, true);
    assert.equal(msgB.rosterProposal.policy.compactCard, false);
    await org.confirmRoster({
      proposalId: msgB.rosterProposal.proposalId,
      messageId: msgB.id,
      sourceGroupId: gB.id,
      groupAction: 'use_existing',
      targetGroupId: gB.id,
      targetGroupName: gB.name,
      members: msgB.rosterProposal.members,
    });
    assert.equal(tasks.length, 2);
    tasks[1].status = 'error';
    tasks[1].output = 'unit test failed: assertion mismatch';
    org.handleTaskFinished(tasks[1]);
    await waitFor(() => tasks.length === 3);
    assert.match(tasks[2].prompt, /第 2\/3 轮自查修复/);
    tasks[2].status = 'done';
    tasks[2].answer = '已修复测试并通过验证';
    org.handleTaskFinished(tasks[2]);
    await waitFor(() => (gB.secretaryReports || []).length === 1);
    assert.equal(gB.status, 'idle');
    assert.equal(gB.secretaryReports[0].cloud, true);
    assert.match(gB.secretaryReports[0].summary, /云端秘书已整理核心项目最终交付/);
  } finally {
    org.stop();
    store.close();
  }
});
