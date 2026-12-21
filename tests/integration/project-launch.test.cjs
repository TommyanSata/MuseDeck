const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { installElectronMock } = require('./_electronMock.cjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-launch-'));
installElectronMock(root);
const { FmcStore } = require('../../dist-electron/store');
const { GroupOrgManager } = require('../../dist-electron/groupOrgManager');
const { isProjectRequest } = require('../../dist-electron/actionCatalog');
const { dailyTime, projectTitle, projectDirectory } = require('../../dist-electron/projectLaunch');
const { CliRunner, modelTestResult, resolveWindowsCmdTarget } = require('../../dist-electron/cliRunner');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const prompt =
  '帮我新建一个项目群，帮我调研具身智能焊接技术与装备方向，我此前从未接触过这个方向，明年9月读博将对这个方向进行研究，帮我根据文献进行调研，每天下午两点发一份学习报告给我，可以适当进行批判分析，为我的研究方向提供灵感，报告不要太难理解，最好一次就讲一个小方向，这算是一个长期学习的过程';

test('项目请求保留意图，提取标题、中文日报时刻，拒绝目录覆盖', () => {
  assert.equal(isProjectRequest(prompt), true);
  assert.equal(isProjectRequest(prompt.repeat(5)), true);
  assert.equal(isProjectRequest('//' + prompt), false);
  assert.equal(isProjectRequest('不要创建项目群'), false);
  assert.equal(isProjectRequest('怎么建项目群？'), false);
  assert.equal(isProjectRequest('如何新建一个新项目？'), false);
  assert.equal(isProjectRequest('今天建了一个新项目，帮我聊聊思路'), false);
  assert.equal(isProjectRequest('帮我新建一个项目群，调研XX，这个方向靠谱吗？'), true);
  assert.equal(projectTitle(prompt), '具身智能焊接技术与装备');
  assert.equal(dailyTime(prompt), '14:00');
  assert.equal(dailyTime('每天上午九点半'), '09:30');
  assert.equal(dailyTime('每日 17:45'), '17:45');
  assert.equal(dailyTime('每天 25:90'), undefined);
  assert.equal(dailyTime('每天中午11点半'), '11:30');
  assert.equal(dailyTime('每天中午12点'), '12:00');
  assert.equal(dailyTime('每天中午1点半'), '13:30');
  assert.equal(dailyTime('每天晚上12点'), '00:00');
  assert.equal(dailyTime('每天晚上八点十五分'), '20:15');
  assert.equal(dailyTime('每天早上九点零五分'), '09:05');
  assert.equal(dailyTime('每天下午两点一刻'), '14:15');
  assert.equal(dailyTime('每天下午两点一起学习'), '14:00');
  assert.equal(dailyTime('每天一二点'), undefined);
  const s = { settings: { projectRoot: root }, projects: [] };
  assert.throws(() => projectDirectory(s, '..'));
  assert.throws(() => projectDirectory(s, 'CON'));
  assert.equal(path.dirname(projectDirectory(s, '../项目')), root);
  assert.throws(() => projectDirectory(s, '../项目'));
  assert.throws(() => projectDirectory({ ...s, projects: [{ name: '同名' }] }, '同名', root));
});

test('真实进程测试协议只接受正确的随机口令，区分账号限制与 MCP 警告', async () => {
  const failed = modelTestResult(
    {
      code: 1,
      err: 'rmcp error: closed\nThe model is not supported when using Codex with a ChatGPT account.',
      out: '',
    },
    'OK'
  );
  assert.match(failed.message, /ChatGPT/);
  assert.equal(modelTestResult({ code: 0, out: 'Reply with only OK', err: '' }, 'OK').ok, false);
  assert.equal(modelTestResult({ code: 0, out: 'OK\n', err: 'rmcp error: closed' }, 'OK').ok, true);
  const scanner = require('../../dist-electron/cliScanner');
  const saved = scanner.locateCommand;
  scanner.locateCommand = async () => process.execPath;
  const runner = new CliRunner(
    { getState: () => ({ cliConfigs: { codex: { enabled: true, allowedModels: ['fixture'] } } }) },
    () => {}
  );
  runner.buildCommand = () => ({
    cmd: 'codex',
    args: ['-e', "process.stdin.on('data',b=>console.log(String(b).match(/MDOK[a-f0-9]+/)[0]))"],
  });
  try {
    assert.equal((await runner.testModel({ cliId: 'codex', model: 'wrong' })).ok, false);
    assert.equal((await runner.testModel({ cliId: 'codex', model: 'fixture' })).ok, true);
    assert.equal(runner.modelStatus('codex', 'fixture'), 'passed');
    runner.buildCommand = () => ({
      cmd: 'codex',
      args: [
        '-e',
        "console.error('model is not supported when using Codex with a ChatGPT account');process.exit(1)",
      ],
    });
    assert.equal((await runner.testModel({ cliId: 'codex', model: 'fixture' })).ok, false);
    assert.equal(runner.modelStatus('codex', 'fixture'), 'unsupported');
    if (process.platform === 'win32') {
      const shimDir = path.join(root, 'npm-shim');
      const scriptFile = path.join(shimDir, 'node_modules', 'demo', 'cli.js');
      fs.mkdirSync(path.dirname(scriptFile), { recursive: true });
      fs.writeFileSync(scriptFile, 'console.log(process.argv.slice(2).join("|"));', 'utf8');
      const cmdFile = path.join(shimDir, 'demo.cmd');
      fs.writeFileSync(
        cmdFile,
        '@ECHO off\r\nSET dp0=%~dp0\r\n"%_prog%" "%dp0%\\node_modules\\demo\\cli.js" %*\r\n',
        'utf8'
      );
      const unwrapped = await resolveWindowsCmdTarget(cmdFile, async () => process.execPath);
      assert.equal(unwrapped.shell, false);
      assert.equal(unwrapped.command, process.execPath);
      assert.deepEqual(unwrapped.prefixArgs, [scriptFile]);
    }
  } finally {
    scanner.locateCommand = saved;
  }
});

test('组队确认后仅派单一次，普通目录排队，日报跨重启去重，Muse 独立收件', async () => {
  const data = path.join(root, 'data');
  const store = new FmcStore(data);
  store.update((s) => {
    s.settings.projectRoot = root;
    s.cliConfigs.codex = { enabled: true, defaultModel: 'fixture' };
  });
  const tasks = [];
  const runner = {
    listRunningTasksForRepo: (p) => tasks.filter((t) => t.repoPath === p && t.status === 'running'),
    dispatch: async (req) => {
      const task = {
        ...req,
        taskId: 't' + tasks.length,
        status: 'running',
        output: 'diagnostic log',
        answer: '报告正文',
      };
      tasks.push(task);
      return task;
    },
  };
  const org = new GroupOrgManager({
    store,
    runner,
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    onStateChanged() {},
  });
  org.stop();
  const members = ['调研员', '核查员'].map((nickname, i) => ({
    nickname,
    tempId: String(i),
    cliId: 'codex',
    model: 'fixture',
    taskBrief: '岗位' + i,
  }));
  const finish = async (task) => {
    await new Promise((r) => setImmediate(r));
    task.status = 'done';
    org.handleTaskFinished(task);
  };
  try {
    const { proposal: p } = await org.proposeTeam({ taskPrompt: prompt, customMembers: members });
    assert.equal(tasks.length, 0);
    const request = {
      proposalId: p.proposalId,
      targetGroupName: p.targetGroupName,
      members,
      dailyTime: p.dailyTime,
    };
    const { group: g } = await org.confirmRoster(request);
    assert.equal(g.repoPath, path.join(root, '具身智能焊接技术与装备'));
    assert.equal(fs.existsSync(g.repoPath), true);
    assert.equal(fs.existsSync(path.join(g.repoPath, '.git')), false);
    await assert.rejects(org.confirmRoster(request), /已处理/);
    assert.equal(tasks.length, 1);
    assert.ok(tasks[0].prompt.includes(prompt));
    await finish(tasks[0]);
    await new Promise((r) => setTimeout(r, 650));
    assert.equal(tasks.length, 2);
    assert.equal(tasks[1].useWorktree, false);
    assert.ok(tasks[1].prompt.includes(prompt));
    await finish(tasks[1]);
    org.runDailyReports(new Date(2099, 1, 1, 13, 59));
    assert.equal(tasks.length, 2);
    org.runDailyReports(new Date(2099, 1, 1, 14, 0));
    assert.equal(tasks.length, 3);
    await finish(tasks[2]);
    org.runDailyReports(new Date(2099, 1, 1, 14, 10));
    assert.equal(tasks.length, 3);
    assert.equal(g.museReports[0].text, '报告正文');
    assert.ok(!store.getState().orgMessages.some((m) => m.content.includes('报告正文')));
    assert.equal(g.dailyReport.lastDate, '2099-02-01');
    org.setDailyReport(g.id, null);
    org.runDailyReports(new Date(2099, 1, 2, 15, 0));
    assert.equal(tasks.length, 3);
    const { proposal: bare } = await org.proposeTeam({ taskPrompt: '新建项目群', customMembers: members });
    await org.confirmRoster({
      proposalId: bare.proposalId,
      targetGroupName: '空群',
      createOnly: true,
      members: [],
    });
    assert.equal(tasks.length, 3);
  } finally {
    org.stop();
    store.close();
  }
  const reopened = new FmcStore(data);
  try {
    const restored = reopened.getState().orgGroups.find((g) => g.name === '具身智能焊接技术与装备');
    assert.equal(restored.dailyReport.lastDate, '2099-02-01');
    assert.equal(restored.museReports[0].text, '报告正文');
  } finally {
    reopened.close();
  }
});
