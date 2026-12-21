const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { installElectronMock } = require('./_electronMock.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-disc-'));
installElectronMock(root);

const { splitGroupDiscussionOutput, participantAgreesWithProposal } = require('../../dist-electron/groupDiscussion');
const { TicketLedger } = require('../../dist-electron/ticketLedger');
const { FmcStore } = require('../../dist-electron/store');
const { GroupOrgManager } = require('../../dist-electron/groupOrgManager');
const { ControlServer } = require('../../dist-electron/controlServer');
const { MuseActions } = require('../../dist-electron/museActions');
const { intent } = require('../../dist-electron/actionCatalog');

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('splitGroupDiscussionOutput strips group-stance cleanly while preserving code fences and nested examples', () => {
  const raw = [
    '我建议采用 SQLite 账本方案，示例代码如下：',
    '```ts',
    'const x = "keep this code block";',
    '```',
    '```group-stance',
    '{"stance":"propose","proposal":"使用 SQLite 存储状态机","summary":"重启不丢状态"}',
    '```'
  ].join('\n');
  const parsed = splitGroupDiscussionOutput(raw);
  assert.match(parsed.text, /const x = "keep this code block"/);
  assert.ok(!parsed.text.includes('group-stance'));
  assert.equal(parsed.stance.stance, 'propose');
  assert.equal(parsed.stance.proposal, '使用 SQLite 存储状态机');

  // Invalid propose without proposal text must be ignored
  const bad = splitGroupDiscussionOutput('正文\n```group-stance\n{"stance":"propose"}\n```');
  assert.equal(bad.text, '正文');
  assert.equal(bad.stance, undefined);

  // Strict seenProposalId guard: blind/unseen proposalId never counts as agreement
  const proposal = { id: 'P1', memberId: 'm1', memberName: 'A', text: '方案1', turnId: 't1' };
  assert.equal(
    participantAgreesWithProposal(
      { id: 't2', stance: { stance: 'agree', proposalId: 'P1' }, seenProposalId: undefined },
      proposal
    ),
    false
  );
  assert.equal(
    participantAgreesWithProposal(
      { id: 't2', stance: { stance: 'agree', proposalId: 'P1' }, seenProposalId: 'P1' },
      proposal
    ),
    true
  );
});

test('Independent blind review seals Round 1, reveals deterministically, and reaches early unanimous consensus', async () => {
  const dir = path.join(root, 'blind-consensus');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const store = new FmcStore();
  const repoDir = path.join(root, 'blind-repo');
  fs.mkdirSync(repoDir, { recursive: true });

  const calls = [];
  const tasks = new Map();
  let org;
  const fakeRunner = {
    listTasks: () => [...tasks.values()],
    getTask: (id) => tasks.get(id),
    listRunningTasksForRepo: () => [],
    modelStatus: () => 'passed',
    async dispatch(req) {
      const idx = calls.length;
      const taskId = `dt-${idx + 1}`;
      calls.push({ taskId, ...req });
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
      tasks.set(taskId, info);

      // Settle asynchronously so Round-1 blind turns overlap like real CLIs
      setTimeout(() => {
        if (idx === 0) {
          info.output =
            '独立分析A：SECRET_BLIND_A 建议方案 A\n```group-stance\n{"stance":"propose","proposal":"方案A：轻量SQLite","summary":"支持方案A"}\n```';
        } else if (idx === 1) {
          info.output =
            '独立分析B：SECRET_BLIND_B 建议方案 B\n```group-stance\n{"stance":"propose","proposal":"方案B：SQLite+事件日志","summary":"支持方案B"}\n```';
        } else {
          // Round 2 speaker A sees P2 (方案B) and agrees -> unanimous consensus!
          info.output =
            '看过 B 的方案后我赞同 P2。\n```group-stance\n{"stance":"agree","proposalId":"P2","summary":"同意方案B"}\n```';
        }
        info.answer = info.output;
        info.status = 'done';
        info.exitCode = 0;
        info.finishedAt = new Date().toISOString();
        org.handleTaskFinished(info);
      }, 15);
      return info;
    },
    cancel: () => true
  };

  store.update((s) => {
    s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5', allowedModels: ['gpt-5'] };
    s.cliConfigs.claude = { enabled: true, defaultModel: 'claude-sonnet', allowedModels: ['claude-sonnet'] };
  });

  org = new GroupOrgManager({
    store,
    runner: fakeRunner,
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    ledgerDir: dir,
    onStateChanged: () => {}
  });
  org.stop();

  try {
    const group = org.createProjectGroup({ name: '盲审共识项目', repoPath: repoDir });
    const mA = org.addMemberToGroup(group.id, { cliId: 'codex', nickname: '评委A', model: 'gpt-5' }).member;
    const mB = org.addMemberToGroup(group.id, { cliId: 'claude', nickname: '评委B', model: 'claude-sonnet' }).member;

    org.saveGroupDiscussionSettings(group.id, { mode: 'independent', maxRounds: 3, memberOrder: [mA.id, mB.id] });
    // Sending a plain message in 'independent' mode automatically starts a blind-review discussion!
    await org.sendGroupMessage({ groupId: group.id, content: '评估状态持久化选型' });

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const latest = org.listGroupDiscussions(group.id, 1)[0];
      if (latest && latest.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }

    assert.equal(calls.length, 3);
    // Strict Round-1 sealing proof: neither Round-1 prompt contains the other's secret blind answer!
    assert.ok(!calls[0].prompt.includes('SECRET_BLIND_B'));
    assert.ok(!calls[1].prompt.includes('SECRET_BLIND_A'));
    // Round 2 prompt MUST contain revealed Round-1 answers and proposal P2!
    assert.ok(calls[2].prompt.includes('SECRET_BLIND_B'));
    assert.ok(calls[2].prompt.includes('P2'));

    const finished = org.listGroupDiscussions(group.id, 1)[0];
    assert.equal(finished.status, 'completed');
    assert.equal(finished.outcome, 'consensus');
    assert.equal(finished.proposal.id, 'P2');
    assert.match(finished.summary, /已达成一致共识/);
  } finally {
    org.dispose();
    store.close();
  }
});

test('Roundtable pause/retry/supplemental note, parallel mode, sub-topics, restart reconciliation, REST and MuseActions', async () => {
  const dir = path.join(root, 'roundtable-e2e');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const store = new FmcStore();
  const repoDir = path.join(root, 'rt-repo');
  fs.mkdirSync(repoDir, { recursive: true });

  const calls = [];
  let failTurnOnce = true;
  let org;
  const fakeRunner = {
    listTasks: () => [],
    getTask: () => undefined,
    listRunningTasksForRepo: () => [],
    modelStatus: () => 'passed',
    async dispatch(req) {
      const idx = calls.length;
      const taskId = `rt-${idx + 1}`;
      calls.push({ taskId, ...req });
      const info = {
        taskId,
        projectId: req.projectId,
        agentId: req.agentId,
        model: req.model || 'default',
        messageId: `m-${taskId}`,
        status: 'done',
        exitCode: 0,
        output: '',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString()
      };
      if (req.prompt.includes('圆桌接力讨论')) {
        if (idx === 0) {
          info.output = '我的提案如下\n```group-stance\n{"stance":"propose","proposal":"提案1","summary":"先做A"}\n```';
        } else if (failTurnOnce) {
          failTurnOnce = false;
          info.status = 'error';
          info.exitCode = 1;
          info.output = 'Transient failure during speaker 2';
        } else {
          info.output = '我保留不同意见\n```group-stance\n{"stance":"disagree","proposalId":"P1","summary":"建议先做B"}\n```';
        }
      } else {
        info.output = `Parallel reply by ${req.agentId}`;
      }
      info.answer = info.output;
      return info;
    },
    cancel: () => true
  };

  store.update((s) => {
    s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5', allowedModels: ['gpt-5'] };
    s.cliConfigs.claude = { enabled: true, defaultModel: 'claude-sonnet', allowedModels: ['claude-sonnet'] };
  });

  org = new GroupOrgManager({
    store,
    runner: fakeRunner,
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    ledgerDir: dir,
    onStateChanged: () => {}
  });
  org.stop();

  try {
    const group = org.createProjectGroup({ name: '圆桌与话题测试群', repoPath: repoDir });
    const mA = org.addMemberToGroup(group.id, { cliId: 'codex', nickname: '成员甲', model: 'gpt-5' }).member;
    const mB = org.addMemberToGroup(group.id, { cliId: 'claude', nickname: '成员乙', model: 'claude-sonnet' }).member;

    // 1. Sub-topics creation & scoping
    const subTopic = org.createGroupTopic(group.id, '架构选型');
    assert.equal(org.listGroupTopics(group.id).length, 1);

    // 2. Roundtable mode: Speaker 2 fails -> discussion pauses -> boss sends supplemental note -> retry only Speaker 2 -> ends as different_views!
    org.saveGroupDiscussionSettings(group.id, { mode: 'sequential', maxRounds: 1, memberOrder: [mA.id, mB.id] });
    const started = await org.startGroupDiscussion({
      groupId: group.id,
      topicId: subTopic.id,
      topic: '是否拆分微服务',
      mode: 'sequential',
      maxRounds: 1
    });
    await new Promise((r) => setTimeout(r, 40));

    const paused = org.getActiveGroupDiscussion(group.id);
    assert.equal(paused.id, started.id);
    assert.equal(paused.status, 'paused');

    // Boss sends a plain message inside the active discussion topic -> captured as supplemental note!
    await org.sendGroupMessage({ groupId: group.id, topicId: subTopic.id, content: '补充约束：团队只有 2 个人' });
    const retryRes = await org.controlGroupDiscussion(started.id, 'retry');
    assert.equal(retryRes.ok, true);
    await new Promise((r) => setTimeout(r, 40));

    // Speaker 2 retry prompt MUST contain the boss's supplemental note!
    assert.ok(calls[2].prompt.includes('团队只有 2 个人'));
    const doneRun = org.listGroupDiscussions(group.id, 1)[0];
    assert.equal(doneRun.status, 'completed');
    assert.equal(doneRun.outcome, 'different_views');
    assert.match(doneRun.summary, /仍存在分歧/);

    // 3. Parallel mode: plain message dispatches concurrently to both members
    org.saveGroupDiscussionSettings(group.id, { mode: 'parallel', memberOrder: [mA.id, mB.id] });
    const beforeCalls = calls.length;
    await org.sendGroupMessage({ groupId: group.id, content: '各自列出 3 个性能瓶颈' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(calls.length, beforeCalls + 2);

    // 4. ControlServer REST endpoints & MuseGuide topic=discussions + MuseActions intent
    const port = 29700 + Math.floor(Math.random() * 400);
    store.update((s) => { s.controlApi.port = port; s.controlApi.token = 'disc-tok'; });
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
      const headers = { Authorization: 'Bearer disc-tok', 'Content-Type': 'application/json' };
      const base = `http://127.0.0.1:${port}`;
      const gRes = await (await fetch(`${base}/api/v1/muse/guide?topic=discussions`, { headers })).json();
      assert.equal(gRes.topic, 'discussions');
      assert.match(gRes.guide, /独立盲审/);

      const tRes = await (await fetch(`${base}/api/v1/org/groups/${encodeURIComponent(group.id)}/topics`, { headers })).json();
      assert.equal(tRes.topics.length, 1);

      const dRes = await (await fetch(`${base}/api/v1/org/groups/${encodeURIComponent(group.id)}/discussion`, { headers })).json();
      assert.equal(dRes.settings.mode, 'parallel');
      assert.ok(dRes.history.length >= 1);
    } finally {
      server.stop();
    }

    assert.equal(intent('帮我在这个项目群开个独立盲审讨论'), 'discussion');
    const actions = new MuseActions(store, org, async () => [], () => ({ entries: [] }), () => {});
    const rep = await actions.request('desktop', { op: 'open', kind: 'discussion', text: '开个独立盲审讨论' });
    assert.equal(rep.form.fields.find((f) => f.key === 'mode').value, 'independent');

    // 5. Startup restart reconciliation on SQLite ledger for interrupted discussion
    const stuckRun = org.ledger.createDiscussion({
      groupId: group.id,
      mode: 'independent',
      topic: '中断恢复测试',
      participants: [
        { memberId: mA.id, memberName: '成员甲', cliId: 'codex' },
        { memberId: mB.id, memberName: '成员乙', cliId: 'claude' }
      ],
      maxRounds: 2
    });
    org.ledger.createDiscussionTurn({
      discussionId: stuckRun.id,
      round: 1,
      position: 0,
      attempt: 1,
      memberId: mA.id,
      memberName: '成员甲',
      cliId: 'codex',
      blind: true,
      taskId: 'dead-task-999'
    });
  } finally {
    org.dispose();
    store.close();
  }

  // Reopen ledger directly from disk -> verify running discussion reconciles cleanly to paused!
  const reopened = new TicketLedger(dir);
  try {
    const rec = reopened.reconcileInterruptedDiscussionsOnStartup(new Set());
    assert.equal(rec.length, 1);
    assert.equal(rec[0].status, 'paused');
    assert.equal(rec[0].pauseReason, 'restarted');
    assert.equal(rec[0].turns[0].result, 'interrupted');
  } finally {
    reopened.close();
  }
});
