const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { installElectronMock } = require('./_electronMock.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-ledger-'));
installElectronMock(root);

const { classifyEngineFailure, parseResetHint } = require('../../dist-electron/engineErrors');
const { TicketLedger, computeNextRunAt } = require('../../dist-electron/ticketLedger');
const { FmcStore } = require('../../dist-electron/store');
const { GroupOrgManager } = require('../../dist-electron/groupOrgManager');
const { ControlServer } = require('../../dist-electron/controlServer');
const { MuseActions } = require('../../dist-electron/museActions');
const { intent } = require('../../dist-electron/actionCatalog');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('engineErrors classifies real CLI failures accurately and avoids false positives', () => {
  // 1. Quota exhaustion + reset hint (English & Chinese)
  const q1 = classifyEngineFailure("You've reached your 5-hour usage limit. Resets in 2h 30m.", 1, 1_700_000_000_000);
  assert.equal(q1.category, 'engine-quota');
  assert.equal(q1.switchable, true);
  assert.ok(q1.resetAtMs && q1.resetAtMs - 1_700_000_000_000 === 150 * 60_000);

  const q2 = classifyEngineFailure('当前账户额度已用完，预计 30分钟后恢复', 1, 1_700_000_000_000);
  assert.equal(q2.category, 'engine-quota');
  assert.ok(q2.resetAtMs && q2.resetAtMs - 1_700_000_000_000 === 30 * 60_000);

  // 2. MCP startup warning noise (401 on a broken MCP server) must NOT misclassify as engine auth failure
  const mcpNoise = 'Normal compilation failed: syntax error on line 12\n⚠️ MCP startup warnings: server github: 401 Unauthorized';
  const cNoise = classifyEngineFailure(mcpNoise, 1);
  assert.notEqual(cNoise.category, 'auth');

  // 3. Digit-bounded 401 must NOT match token count like "84012 tokens"
  const tokenLog = 'Build exited with code 1 after using 84012 tokens in workspace.';
  assert.notEqual(classifyEngineFailure(tokenLog, 1).category, 'auth');

  // 4. Real auth failure
  const authFail = classifyEngineFailure('Error: Not logged into Antigravity. Please run /login (HTTP 401)', 1);
  assert.equal(authFail.category, 'auth');
  assert.equal(authFail.switchable, true);

  // 5. Rate limit 429 vs Backend 529/Reconnecting
  assert.equal(classifyEngineFailure('API Error: 429 Too Many Requests - rate limit exceeded', 1).category, 'engine-rate-limit');
  assert.equal(classifyEngineFailure('Codex stderr: Reconnecting... 3/5', 1).category, 'engine-backend');
  assert.equal(classifyEngineFailure('API Error: 529 overloaded', 1).category, 'engine-backend');

  // 6. Model settings error & Content policy refusal must NOT auto-switch CLI
  const settingsErr = classifyEngineFailure("The 'gpt-5.3' model is not supported when using Codex with a ChatGPT account.", 1);
  assert.equal(settingsErr.category, 'engine-settings');
  assert.equal(settingsErr.switchable, false);

  const policyErr = classifyEngineFailure('Request rejected: responsibleai policy violation', 1);
  assert.equal(policyErr.category, 'engine-content-policy');
  assert.equal(policyErr.switchable, false);

  // 7. Stale session detection
  const stale = classifyEngineFailure('Error: no conversation found for session id abc-123', 1);
  assert.equal(stale.category, 'session-state');
  assert.equal(stale.isStaleSession, true);

  // 8. Exit code 0 with long prose discussing "rate limit" must NOT false-trigger quota
  const validCode = 'const rateLimitExceeded = "quota exceeded";\n' + 'x'.repeat(600);
  assert.equal(classifyEngineFailure(validCode, 0).category, 'unknown');

  // 9. Clock reset hint parser
  const base = new Date(2026, 11, 15, 14, 0, 0).getTime();
  const at5pm = parseResetHint('resets at 5pm', base);
  assert.equal(new Date(at5pm).getHours(), 17);
  assert.equal(new Date(at5pm).getDate(), 15);
});

test('TicketLedger persists across SQLite reopen, reconciles interrupted work, enforces health monotonicity and schedule idempotency', () => {
  const dbDir = path.join(root, 'ledger-persist-test');
  const ledger1 = new TicketLedger(dbDir);
  try {
    // Idempotent ticket creation
    const c1 = ledger1.createTicket({ groupId: 'g1', requestId: 'req-001', title: '修复登录', request: '修复登录逻辑' });
    const c2 = ledger1.createTicket({ groupId: 'g1', requestId: 'req-001', title: '修复登录', request: '修复登录逻辑' });
    assert.equal(c1.duplicate, false);
    assert.equal(c2.duplicate, true);
    assert.equal(c1.ticket.id, c2.ticket.id);

    ledger1.recordAttemptStart(c1.ticket.id, {
      taskId: 'task-crash-1',
      memberId: 'm1',
      memberName: 'Codex',
      cliId: 'codex',
      model: 'gpt-5',
      effort: 'high',
      startedAt: 1000
    });
    assert.equal(ledger1.getTicket(c1.ticket.id).status, 'working');

    // Engine health strict monotonicity: older start (t=900) must NOT clear failure recorded at t=1000
    ledger1.recordEngineFailure('codex', { state: 'cooldown', category: 'engine-rate-limit', reason: '429', untilMs: 5000, now: 1000 });
    assert.equal(ledger1.recordEngineSuccess('codex', 900, 1100).state, 'cooldown');
    assert.equal(ledger1.recordEngineSuccess('codex', 1000, 1100).state, 'cooldown');
    // Strictly newer start (t=1050 > 1000) DOES clear cooldown
    assert.equal(ledger1.recordEngineSuccess('codex', 1050, 1200).state, 'healthy');

    // Cooldown auto-expires on read
    ledger1.recordEngineFailure('claude', { state: 'cooldown', category: 'engine-backend', reason: '529', untilMs: 2000, now: 1000 });
    assert.equal(ledger1.isEngineHealthy('claude', 1500), false);
    assert.equal(ledger1.isEngineHealthy('claude', 2001), true);

    // Schedule creation & idempotent claim
    const sched = ledger1.createSchedule(
      { groupId: 'g1', title: '每10分钟巡检', prompt: '检查状态', scheduleKind: 'interval', scheduleExpr: '10m', deliveryMode: 'notify' },
      { now: 10_000, minIntervalMs: 60_000 }
    );
    assert.equal(sched.nextRunAt, 10_000 + 600_000);
    assert.equal(ledger1.claimDueSchedules(10_000 + 599_000, { minIntervalMs: 60_000 }).length, 0);
    const claimed = ledger1.claimDueSchedules(10_000 + 600_000, { minIntervalMs: 60_000 });
    assert.equal(claimed.length, 1);
    // Same timestamp second tick must NOT double-fire
    assert.equal(ledger1.claimDueSchedules(10_000 + 600_000, { minIntervalMs: 60_000 }).length, 0);
  } finally {
    ledger1.close();
  }

  // Reopen from disk -> simulate app restart reconciliation!
  const ledger2 = new TicketLedger(dbDir);
  try {
    const interrupted = ledger2.reconcileInterruptedOnStartup(new Set());
    assert.equal(interrupted.length, 1);
    assert.equal(interrupted[0].status, 'blocked');
    assert.equal(interrupted[0].attempts[0].status, 'interrupted');
    assert.match(interrupted[0].note, /未自动重跑/);
    assert.equal(ledger2.listSchedules('g1').length, 1);
  } finally {
    ledger2.close();
  }

  // Weekly & daily schedule nextRunAt sanity
  const tueNoon = new Date(2026, 11, 15, 12, 0, 0).getTime(); // 2026-12-15 is Tuesday
  const nextDaily = computeNextRunAt('daily', '08:30', tueNoon);
  assert.equal(new Date(nextDaily).getDate(), 16);
  const nextWeekly = computeNextRunAt('weekly', 'fri@09:00', tueNoon);
  assert.equal(new Date(nextWeekly).getDay(), 5);
});

test('GroupOrgManager auto-reassigns failed CLI ticket to healthy peer CLI, handles cancel cleanly, and exposes REST/MuseActions', async () => {
  const dir = path.join(root, 'org-e2e-data');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const store = new FmcStore();
  const repoDir = path.join(root, 'sample-repo');
  fs.mkdirSync(repoDir, { recursive: true });

  const dispatched = [];
  let failNextCodexWith = null;
  let holdNextTask = false;
  const fakeRunner = {
    tasks: new Map(),
    listTasks() { return [...this.tasks.values()]; },
    getTask(id) { return this.tasks.get(id); },
    listRunningTasksForRepo() { return []; },
    modelStatus() { return 'passed'; },
    async dispatch(req) {
      const taskId = `t-${dispatched.length + 1}`;
      dispatched.push({ taskId, ...req });
      const info = {
        taskId,
        projectId: req.projectId,
        agentId: req.agentId,
        model: req.model || 'default',
        messageId: `m-${taskId}`,
        status: 'running',
        output: '',
        startedAt: new Date().toISOString()
      };
      this.tasks.set(taskId, info);
      if (holdNextTask) {
        holdNextTask = false;
        return info;
      }
      if (req.agentId === 'codex' && failNextCodexWith) {
        const mode = failNextCodexWith;
        failNextCodexWith = null;
        info.status = 'error';
        info.exitCode = 1;
        info.output = mode === 'quota'
          ? "You've reached your 5-hour usage limit. Resets in 2h."
          : 'Error: Not logged in (401 Unauthorized)';
        info.quotaExhausted = mode === 'quota';
        info.quotaReason = info.output;
        info.failureCategory = mode === 'quota' ? 'engine-quota' : 'auth';
        info.finishedAt = new Date().toISOString();
        return info;
      }
      info.status = 'done';
      info.exitCode = 0;
      info.output = `Done by ${req.agentId}: verified output`;
      info.answer = info.output;
      info.finishedAt = new Date().toISOString();
      return info;
    },
    cancel(taskId) {
      const info = this.tasks.get(taskId);
      if (!info) return false;
      info.status = 'cancelled';
      info.finishedAt = new Date().toISOString();
      org.handleTaskFinished(info);
      return true;
    }
  };

  store.update((s) => {
    s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5', allowedModels: ['gpt-5'] };
    s.cliConfigs.claude = { enabled: true, defaultModel: 'claude-sonnet', allowedModels: ['claude-sonnet'] };
    s.workflow.planApprovalMode = 'never';
    s.workflow.reviewMode = 'direct_user';
  });

  const org = new GroupOrgManager({
    store,
    runner: fakeRunner,
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    ledgerDir: dir,
    onStateChanged: () => {}
  });
  org.stop();

  try {
    const group = org.createProjectGroup({ name: '多引擎实战项目', repoPath: repoDir });
    const mCodex = org.addMemberToGroup(group.id, { cliId: 'codex', nickname: 'Codex工程师', model: 'gpt-5', persona: '编码' }).member;
    const mClaude = org.addMemberToGroup(group.id, { cliId: 'claude', nickname: 'Claude架构师', model: 'claude-sonnet', persona: '审阅与编码' }).member;

    // 1. Codex hits quota -> Chief-of-Staff automatically reassigns ticket to Claude!
    failNextCodexWith = 'quota';
    const created = await org.createAndDispatchTicket({
      groupId: group.id,
      title: '实现认证模块',
      request: '请补全 JWT 校验并运行测试',
      memberId: mCodex.id,
      requestId: 'req-handoff-1'
    });
    // Wait a tick for async handoff dispatch inside handleTaskFinished
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(dispatched.length, 2);
    assert.equal(dispatched[0].agentId, 'codex');
    assert.equal(dispatched[1].agentId, 'claude');
    assert.match(dispatched[1].prompt, /幕僚长自动改派接力/);

    const finalTicket = org.getTicket(created.ticket.id);
    assert.equal(finalTicket.status, 'needs_review');
    assert.equal(finalTicket.assignedCliId, 'claude');
    assert.equal(finalTicket.attempts.length, 2);
    assert.equal(finalTicket.attempts[0].status, 'reassigned');
    assert.equal(finalTicket.attempts[1].status, 'done');
    assert.equal(finalTicket.attempts[1].handoffFromCliId, 'codex');

    // Codex is now recorded in cooldown; next dispatch to Codex proactively detours straight to Claude!
    const health = org.listEngineHealth();
    assert.equal(health.find((h) => h.cliId === 'codex').state, 'cooldown');
    assert.equal(health.find((h) => h.cliId === 'claude').state, 'healthy');

    const detour = await org.createAndDispatchTicket({
      groupId: group.id,
      title: '顺带补单测',
      request: '补充边界单测',
      memberId: mCodex.id
    });
    assert.equal(dispatched.length, 3);
    assert.equal(dispatched[2].agentId, 'claude'); // skipped cooling codex proactively!
    assert.equal(org.getTicket(detour.ticket.id).status, 'needs_review');

    // Owner accepts ticket -> transitions cleanly to 'done'
    const accepted = await org.performTicketAction(created.ticket.id, 'accept', { note: '验收通过' });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.ticket.status, 'done');

    // Reset codex health -> codex is healthy again
    org.resetEngineHealth('codex');
    assert.equal(org.listEngineHealth().find((h) => h.cliId === 'codex').state, 'healthy');

    // 2. Cancel running task -> immediately frees member status & marks ticket paused/queued or cancelled
    holdNextTask = true;
    const pausedFlow = await org.createAndDispatchTicket({
      groupId: group.id,
      title: '长任务测试取消',
      request: '执行长耗时扫描',
      memberId: mCodex.id
    });
    assert.equal(org.getTicket(pausedFlow.ticket.id).status, 'working');
    assert.equal(org.getMember(mCodex.id).status, 'busy');
    const pauseRes = await org.performTicketAction(pausedFlow.ticket.id, 'pause');
    assert.equal(pauseRes.ok, true);
    assert.equal(org.getMember(mCodex.id).status, 'idle');
    assert.equal(org.getTicket(pausedFlow.ticket.id).status, 'queued');
    assert.equal(org.getTicket(pausedFlow.ticket.id).paused, true);

    // 3. General Scheduled Tasks: notify + ticket + ControlServer REST + MuseActions
    const sNotify = org.createSchedule(
      { groupId: group.id, title: '每日晨会提醒', prompt: '检查今日任务清单', scheduleKind: 'interval', scheduleExpr: '5m', deliveryMode: 'notify' },
      { now: 100_000, minIntervalMs: 60_000 }
    );
    const firedCount = await org.runDueSchedules(100_000 + 300_000, { minIntervalMs: 60_000 });
    assert.equal(firedCount, 1);
    assert.equal(org.listSchedules(group.id).find((x) => x.id === sNotify.id).lastStatus, 'ok');

    // 4. ControlServer REST endpoints: /api/v1/muse/guide, /api/v1/org/tickets, /api/v1/org/engines/health, /api/v1/org/schedules
    const port = 28900 + Math.floor(Math.random() * 600);
    store.update((s) => { s.controlApi.port = port; s.controlApi.token = 'ledger-test-tok'; });
    const server = new ControlServer(
      store,
      fakeRunner,
      { getStatus: () => ({}), setConfig: () => {} },
      { getCache: () => ({ entries: [] }) },
      { getCachedQuotas: () => ({}) },
      () => {}
    );
    server.setGroupOrg(org);
    await server.start();
    try {
      const headers = { Authorization: 'Bearer ledger-test-tok', 'Content-Type': 'application/json' };
      const base = `http://127.0.0.1:${port}`;
      const guideRes = await (await fetch(`${base}/api/v1/muse/guide?topic=tickets`, { headers })).json();
      assert.equal(guideRes.topic, 'tickets');
      assert.match(guideRes.guide, /\/api\/v1\/org\/tickets/);

      const tListRes = await (await fetch(`${base}/api/v1/org/tickets?groupId=${encodeURIComponent(group.id)}`, { headers })).json();
      assert.ok(tListRes.tickets.length >= 3);

      const hRes = await (await fetch(`${base}/api/v1/org/engines/health`, { headers })).json();
      assert.ok(hRes.engines.some((e) => e.cliId === 'codex'));

      const scRes = await (await fetch(`${base}/api/v1/org/schedules`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          groupId: group.id,
          title: '每天09:00代码巡检',
          prompt: '检查昨日改动并输出摘要',
          scheduleKind: 'daily',
          scheduleExpr: '09:00',
          deliveryMode: 'muse_report'
        })
      })).json();
      assert.equal(scRes.ok, true);
      assert.equal(scRes.schedule.deliveryMode, 'muse_report');
    } finally {
      server.stop();
    }

    // 5. MuseActions low-barrier natural language intent for schedule & tickets
    assert.equal(intent('每天早上8点半帮我巡检代码并汇报'), 'schedule');
    assert.equal(intent('看看幕僚长工单进度和CLI冷却状态'), 'tickets');
    const actions = new MuseActions(store, org, async () => [], () => ({ entries: [] }), () => {});
    const tReply = await actions.request('desktop', { op: 'open', kind: 'tickets', text: '查看工单' });
    assert.match(tReply.form.detail, /当前未结工单/);
    const sReply = await actions.request('desktop', { op: 'open', kind: 'schedule', text: '每天早上8点半巡检代码并出简报' });
    assert.equal(sReply.form.fields.find((f) => f.key === 'scheduleExpr').value, '08:30');
    assert.equal(sReply.form.fields.find((f) => f.key === 'deliveryMode').value, 'muse_report');
  } finally {
    org.dispose();
    store.close();
  }
});

test('Inbox can page through open tickets across projects without duplicates', () => {
  const ledger = new TicketLedger(path.join(root, 'inbox-pages'));
  try {
    for (let i = 0; i < 5; i++) {
      ledger.createTicket({groupId:'g'+i, requestId:'r'+i, title:'test', request:'test'});
    }
    const ids = [0,2,4].flatMap(offset => ledger.listTickets({openOnly:true, limit:2, offset}).map(t=>t.id));
    assert.deepEqual(ids, ledger.listTickets().map(t=>t.id));
    assert.equal(new Set(ids).size,5);
  } finally { ledger.close(); }
});
