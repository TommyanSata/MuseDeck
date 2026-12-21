const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { installElectronMock } = require('./_electronMock.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-phase3-'));
installElectronMock(root);

const { StreamingAdapterRegistry } = require('../../dist-electron/cliStreamingAdapters');
const { runAcpPrompt } = require('../../dist-electron/acpAdapter');
const { CliRunner } = require('../../dist-electron/cliRunner');
const { FmcStore } = require('../../dist-electron/store');
const { GroupOrgManager } = require('../../dist-electron/groupOrgManager');
const { ControlServer } = require('../../dist-electron/controlServer');
const { buildMuseGuide } = require('../../dist-electron/museGuide');

test.after(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // ignore transient Windows locks
  }
});

function writeMockScript(name, jsSource) {
  const filePath = path.join(root, name);
  fs.writeFileSync(filePath, jsSource, 'utf8');
  return filePath;
}

test('Codex app-server persistent streaming: handshake, approval, AskUserQuestion, mid-turn steer, warm thread reuse', async () => {
  const spawnCounterFile = path.join(root, 'codex-spawns.txt');
  const scriptPath = writeMockScript(
    'mock-codex-app-server.cjs',
    `
const fs = require('fs');
const readline = require('readline');
fs.appendFileSync(${JSON.stringify(spawnCounterFile)}, 'spawn\\n');
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');

let turnSeq = 0;
let activeTurnId = null;
let activeThreadId = 'thread-codex-1';
let steeredTexts = [];
let approvalDecision = null;
let userAnswers = null;
let turn2Ready = false;

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);

  // Responses to our server->client requests
  if (msg.id && !msg.method) {
    if (msg.id === 'srv-approve-1') {
      approvalDecision = msg.result?.decision;
      // Now ask user a structured question
      send({
        id: 'srv-ask-1',
        method: 'item/tool/requestUserInput',
        params: {
          threadId: activeThreadId,
          turnId: activeTurnId,
          itemId: 'item-ask-1',
          questions: [
            {
              id: 'storage',
              header: '存储选型',
              question: '优先使用哪种本地账本？',
              options: [
                { label: 'SQLite', description: '零依赖持久化' },
                { label: 'JSON', description: '纯文本' }
              ]
            }
          ]
        }
      });
      return;
    }
    if (msg.id === 'srv-ask-1') {
      userAnswers = msg.result?.answers;
      // Wait for mid-turn steer before completing turn 1
      send({
        method: 'item/agentMessage/delta',
        params: { threadId: activeThreadId, turnId: activeTurnId, delta: '已收到决策：' + JSON.stringify(userAnswers) + '；' }
      });
      return;
    }
    return;
  }

  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { userAgent: 'mock-codex/0.167.1' } });
    return;
  }
  if (msg.method === 'initialized') return;

  if (msg.method === 'thread/start') {
    send({ id: msg.id, result: { thread: { id: activeThreadId } } });
    return;
  }
  if (msg.method === 'thread/resume') {
    send({ id: msg.id, result: { thread: { id: msg.params.threadId || activeThreadId } } });
    return;
  }
  if (msg.method === 'turn/start') {
    turnSeq += 1;
    activeTurnId = 'turn-' + turnSeq;
    send({ id: msg.id, result: { turn: { id: activeTurnId } } });
    send({ method: 'turn/started', params: { threadId: activeThreadId, turn: { id: activeTurnId } } });

    if (turnSeq === 1) {
      send({ method: 'item/reasoning/delta', params: { threadId: activeThreadId, turnId: activeTurnId, delta: '分析鉴权架构中...' } });
      send({ method: 'item/started', params: { threadId: activeThreadId, turnId: activeTurnId, item: { id: 'cmd-1', type: 'commandExecution', command: 'npm test' } } });
      send({
        id: 'srv-approve-1',
        method: 'item/commandExecution/requestApproval',
        params: { threadId: activeThreadId, turnId: activeTurnId, itemId: 'cmd-1', command: 'npm test', cwd: process.cwd() }
      });
    } else {
      turn2Ready = true;
      send({ method: 'item/agentMessage/delta', params: { threadId: activeThreadId, turnId: activeTurnId, delta: '暖进程复用成功:' + activeThreadId } });
      send({ method: 'turn/completed', params: { threadId: activeThreadId, turn: { id: activeTurnId, status: 'completed', items: [] } } });
      activeTurnId = null;
    }
    return;
  }
  if (msg.method === 'turn/steer') {
    if (!activeTurnId || msg.params.expectedTurnId !== activeTurnId) {
      send({ id: msg.id, error: { code: -32600, message: 'no active turn to steer' } });
      return;
    }
    const txt = (msg.params.input || []).map((i) => i.text || '').join(' ');
    steeredTexts.push(txt);
    send({ id: msg.id, result: { ok: true } });
    send({
      method: 'item/agentMessage/delta',
      params: {
        threadId: activeThreadId,
        turnId: activeTurnId,
        delta: '已采纳途中纠偏:' + txt + '|审批=' + approvalDecision
      }
    });
    send({ method: 'turn/completed', params: { threadId: activeThreadId, turn: { id: activeTurnId, status: 'completed', items: [] } } });
    activeTurnId = null;
    return;
  }
});
`
  );

  const registry = new StreamingAdapterRegistry();
  const events = [];
  let handle = null;
  let sawApproval = false;
  let sawQuestion = false;

  try {
    const turn1Promise = registry.runBuiltinStreaming('codex-app-server', {
      taskId: 't-codex-1',
      agentId: 'codex',
      executable: scriptPath,
      launch: { command: process.execPath, prefixArgs: [scriptPath], shell: false },
      cwd: root,
      env: process.env,
      prompt: '检查测试并设计账本',
      model: 'gpt-5',
      permissionLevel: 'default',
      threadScopeKey: 'org:grp1:m1',
      onDelta: () => {},
      onStreamEvent: (ev) => events.push(ev),
      onHandle: (h) => {
        handle = h;
      },
      onInteractionRequest: async (req) => {
        if (req.kind === 'approval') {
          sawApproval = true;
          assert.equal(req.command, 'npm test');
          return { behavior: 'allow', scope: 'session' };
        }
        sawQuestion = true;
        assert.equal(req.questions.length, 1);
        assert.equal(req.questions[0].id, 'storage');
        // After answering question, send mid-turn steer shortly after
        setTimeout(async () => {
          const sr = await handle.steer('补充加上边界单测');
          assert.equal(sr.ok, true, `Steer failed: ${JSON.stringify(sr)}`);
          assert.equal(sr.protocol, 'codex-app-server');
        }, 40);
        return { behavior: 'allow', scope: 'once', answers: { storage: 'SQLite' } };
      }
    });

    const res1 = await turn1Promise;
    assert.equal(res1.exitCode, 0);
    assert.equal(res1.protocol, 'codex-app-server');
    assert.equal(res1.nativeSessionId, 'thread-codex-1');
    assert.equal(sawApproval, true);
    assert.equal(sawQuestion, true);
    assert.match(res1.output, /SQLite/);
    assert.match(res1.output, /已采纳途中纠偏:补充加上边界单测/);
    assert.match(res1.output, /审批=acceptForSession/);
    assert.ok(events.some((e) => e.type === 'thinking'));
    assert.ok(events.some((e) => e.type === 'tool_use' && e.toolName === 'Bash'));
    assert.ok(events.some((e) => e.type === 'steer_applied' && e.status === 'applied'));

    // Steer after turn ended MUST report stale honestly
    const staleSteer = await handle.steer('晚到指令');
    assert.equal(staleSteer.ok, false);
    assert.equal(staleSteer.outcome, 'stale');

    // Second turn on same scope MUST reuse the warm codex app-server child process (only 1 spawn!)
    const res2 = await registry.runBuiltinStreaming('codex-app-server', {
      taskId: 't-codex-2',
      agentId: 'codex',
      executable: scriptPath,
      launch: { command: process.execPath, prefixArgs: [scriptPath], shell: false },
      cwd: root,
      env: process.env,
      prompt: '继续第二步',
      model: 'gpt-5',
      permissionLevel: 'default',
      threadScopeKey: 'org:grp1:m1',
      onDelta: () => {},
      onStreamEvent: () => {},
      onHandle: () => {},
      onInteractionRequest: async () => ({ behavior: 'deny' })
    });
    assert.equal(res2.exitCode, 0);
    assert.match(res2.output, /暖进程复用成功:thread-codex-1/);
    const spawns = fs.readFileSync(spawnCounterFile, 'utf8').trim().split(/\r?\n/);
    assert.equal(spawns.length, 1, 'Expected warm Codex app-server process reuse (single spawn)');
  } finally {
    registry.dispose();
  }
});

test('Claude stream-json bidirectional streaming: control_request approval + session memory + AskUserQuestion + mid-turn steer', async () => {
  const scriptPath = writeMockScript(
    'mock-claude-stream.cjs',
    `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let phase = 0;
let bashApprovals = 0;
let answerReceived = null;

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);

  if (msg.type === 'user') {
    const txt = (msg.message?.content || []).map((c) => c.text || '').join('');
    if (phase === 0) {
      phase = 1;
      send({ type: 'system', subtype: 'init', session_id: 'claude-sess-99' });
      send({
        type: 'stream_event',
        session_id: 'claude-sess-99',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '检查项目配置...' } }
      });
      // Request Bash approval #1
      send({
        type: 'control_request',
        request_id: 'creq-bash-1',
        request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm run lint' } }
      });
    } else if (msg.origin?.kind === 'human') {
      // Mid-turn steer received!
      send({
        type: 'stream_event',
        session_id: 'claude-sess-99',
        event: {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text: 'Claude收到纠偏:' + txt + '|bash次数=' + bashApprovals + '|答复=' + JSON.stringify(answerReceived) }
        }
      });
      send({ type: 'result', session_id: 'claude-sess-99', is_error: false, result: '' });
    }
    return;
  }

  if (msg.type === 'control_response') {
    const resp = msg.response || {};
    if (resp.request_id === 'creq-bash-1') {
      if (resp.response?.behavior === 'allow') bashApprovals += 1;
      // Send identical Bash approval #2 -> should auto-allow via sessionApprovedKeys without prompting user again!
      send({
        type: 'control_request',
        request_id: 'creq-bash-2',
        request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm run lint' } }
      });
      return;
    }
    if (resp.request_id === 'creq-bash-2') {
      if (resp.response?.behavior === 'allow') bashApprovals += 1;
      // Now send AskUserQuestion
      send({
        type: 'control_request',
        request_id: 'creq-ask-1',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'AskUserQuestion',
          input: {
            questions: [
              { header: '发布策略', question: '是否开启灰度发布？', options: [{ label: '开启' }, { label: '暂不' }] }
            ]
          }
        }
      });
      return;
    }
    if (resp.request_id === 'creq-ask-1') {
      answerReceived = resp.response?.updatedInput?.answers || null;
      send({
        type: 'stream_event',
        session_id: 'claude-sess-99',
        event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '已确认策略；' } }
      });
    }
  }
});
`
  );

  const registry = new StreamingAdapterRegistry();
  let handle = null;
  let approvalPrompts = 0;
  let questionPrompts = 0;

  try {
    const res = await registry.runBuiltinStreaming('claude-stream-json', {
      taskId: 't-claude-1',
      agentId: 'claude',
      executable: scriptPath,
      launch: { command: process.execPath, prefixArgs: [scriptPath], shell: false },
      cwd: root,
      env: process.env,
      prompt: '审查接口',
      model: 'claude-sonnet',
      permissionLevel: 'default',
      threadScopeKey: 'org:grp1:m2',
      onDelta: () => {},
      onStreamEvent: () => {},
      onHandle: (h) => {
        handle = h;
      },
      onInteractionRequest: async (req) => {
        if (req.kind === 'approval') {
          approvalPrompts += 1;
          return { behavior: 'allow', scope: 'session' };
        }
        questionPrompts += 1;
        setTimeout(async () => {
          const sr = await handle.steer('顺便补上错误码说明');
          assert.equal(sr.ok, true);
          assert.equal(sr.protocol, 'claude-stream-json');
        }, 40);
        return { behavior: 'allow', scope: 'once', answers: { '是否开启灰度发布？': '开启' } };
      }
    });

    assert.equal(res.exitCode, 0);
    assert.equal(res.nativeSessionId, 'claude-sess-99');
    assert.equal(approvalPrompts, 1, 'Second identical Bash approval should reuse session grant');
    assert.equal(questionPrompts, 1);
    assert.match(res.output, /Claude收到纠偏:顺便补上错误码说明/);
    assert.match(res.output, /bash次数=2/);
    assert.match(res.output, /开启/);
  } finally {
    registry.dispose();
  }
});

test('Upgraded ACP adapter: permission pass-through, elicitation form, concurrent steer takeover & graceful cancel', async () => {
  const scriptPath = writeMockScript(
    'mock-acp-agent.cjs',
    `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
let prompt1Id = null;
let permChoice = null;
let elicitContent = null;

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.id && !msg.method) {
    if (msg.id === 'acp-perm-1') {
      permChoice = msg.result?.outcome?.optionId;
      send({
        id: 'acp-elicit-1',
        method: 'elicitation/create',
        params: {
          message: '请选择部署目标',
          requestedSchema: {
            type: 'object',
            properties: {
              env: { type: 'string', title: '环境', enum: ['staging', 'prod'] }
            }
          }
        }
      });
      return;
    }
    if (msg.id === 'acp-elicit-1') {
      elicitContent = msg.result?.content;
      send({
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'ACP已获批:' + permChoice + '|环境=' + elicitContent?.env + ';' } } }
      });
      return;
    }
    return;
  }

  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ id: msg.id, result: { sessionId: 'acp-sess-7' } });
  } else if (msg.method === 'session/prompt') {
    if (!prompt1Id) {
      prompt1Id = msg.id;
      send({ method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { text: 'ACP思考中' } } } });
      send({
        id: 'acp-perm-1',
        method: 'session/request_permission',
        params: {
          toolCall: { name: 'Shell', title: '运行部署脚本', rawInput: { command: 'deploy.sh' } },
          options: [
            { optionId: 'opt-allow', kind: 'allow_once', name: '允许' },
            { optionId: 'opt-deny', kind: 'reject_once', name: '拒绝' }
          ]
        }
      });
    } else {
      // Concurrent steer prompt! Settle prompt 1 first, then finish steer prompt
      const txt = (msg.params?.prompt || []).map((b) => b.text || '').join('');
      send({ id: prompt1Id, result: { output: '' } });
      send({
        method: 'session/update',
        params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'ACP途中纠偏完成:' + txt } } }
      });
      send({ id: msg.id, result: { output: '' } });
    }
  }
});
`
  );

  let acpHandle = null;
  const streamEvents = [];
  const res = await runAcpPrompt({
    command: process.execPath,
    args: [scriptPath],
    cwd: root,
    env: process.env,
    prompt: '准备发布',
    permissionLevel: 'default',
    onDelta: () => {},
    onStreamEvent: (ev) => streamEvents.push(ev),
    onHandle: (h) => {
      acpHandle = h;
    },
    onInteractionRequest: async (req) => {
      if (req.kind === 'approval') {
        assert.equal(req.command, 'deploy.sh');
        return { behavior: 'allow', scope: 'once' };
      }
      assert.equal(req.kind, 'question');
      setTimeout(async () => {
        const sr = await acpHandle.steer('改发预发环境并跳过通知');
        assert.equal(sr.ok, true);
        assert.equal(sr.protocol, 'acp');
      }, 40);
      return { behavior: 'allow', scope: 'once', answers: { env: 'staging' } };
    }
  });

  assert.equal(res.exitCode, 0);
  assert.equal(res.sessionId, 'acp-sess-7');
  assert.match(res.output, /ACP已获批:opt-allow\|环境=staging/);
  assert.match(res.output, /ACP途中纠偏完成:改发预发环境并跳过通知/);
  assert.ok(streamEvents.some((e) => e.type === 'thinking'));
});

test('Pre-commit graceful fallback on legacy CLI + GroupOrgManager / ControlServer live steer, approval & ticket needs_answer integration', async () => {
  // 1. Legacy Codex binary rejecting `app-server` cleanly signals preCommitFallback
  const legacyScript = writeMockScript(
    'mock-legacy-codex.cjs',
    `
process.stderr.write("error: unrecognized subcommand 'app-server'\\n");
process.exit(2);
`
  );
  const registry = new StreamingAdapterRegistry();
  const fallbackRes = await registry.runBuiltinStreaming('codex-app-server', {
    taskId: 't-legacy-1',
    agentId: 'codex',
    executable: legacyScript,
    launch: { command: process.execPath, prefixArgs: [legacyScript], shell: false },
    cwd: root,
    env: process.env,
    prompt: 'hello',
    permissionLevel: 'auto',
    onDelta: () => {},
    onStreamEvent: () => {},
    onHandle: () => {},
    onInteractionRequest: async () => ({ behavior: 'deny' })
  });
  assert.equal(fallbackRes.preCommitFallback, true);
  registry.dispose();

  // 2. End-to-end GroupOrgManager + ControlServer + TicketLedger needs_answer <-> working transition
  const dir = path.join(root, 'org-phase3');
  fs.mkdirSync(dir, { recursive: true });
  installElectronMock(dir);
  const store = new FmcStore();
  const repoDir = path.join(dir, 'repo');
  fs.mkdirSync(repoDir, { recursive: true });
  const port = 29700 + Math.floor(Math.random() * 200);
  store.update((s) => {
    s.controlApi.port = port;
    s.controlApi.token = 'phase3-token';
    s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5', allowedModels: ['gpt-5'] };
    s.workflow.planApprovalMode = 'never';
    s.workflow.reviewMode = 'direct_user';
  });

  // In-memory live runner verifying GroupOrgManager + ControlServer + TicketLedger round-trip
  let activeInteraction = null;
  let steerLog = [];
  const tasks = new Map();
  let org;
  const mockLiveRunner = {
    listTasks: () => [...tasks.values()],
    listActiveTasks: (filter) =>
      [...tasks.values()].filter(
        (t) =>
          t.status === 'running' &&
          (!filter?.groupId || t.orgGroupId === filter.groupId) &&
          (!filter?.memberId || t.orgMemberId === filter.memberId)
      ),
    getTask: (id) => tasks.get(id),
    listRunningTasksForRepo: () => [],
    modelStatus: () => 'passed',
    getTaskEvents: () => [{ type: 'tool_use', at: new Date().toISOString(), toolName: 'Bash', summary: 'npm test' }],
    listPendingInteractions: (filter) =>
      activeInteraction &&
      activeInteraction.status === 'pending' &&
      (!filter?.groupId || activeInteraction.groupId === filter.groupId) &&
      (!filter?.taskId || activeInteraction.taskId === filter.taskId)
        ? [activeInteraction]
        : [],
    respondInteraction: (id, res) => {
      if (!activeInteraction || activeInteraction.id !== id) return { ok: false, error: 'not found' };
      activeInteraction.status = 'resolved';
      activeInteraction.resolutionSummary = res.behavior === 'allow' ? '已允许本次执行' : '已拒绝执行';
      return { ok: true, interaction: activeInteraction };
    },
    steerTask: async (taskId, text) => {
      const t = tasks.get(taskId);
      if (!t || t.status !== 'running') return { ok: false, outcome: 'stale', reason: 'not running' };
      steerLog.push({ taskId, text });
      t.steerHistory = [...(t.steerHistory || []), { id: 'st-1', text, at: new Date().toISOString(), outcome: 'accepted' }];
      return { ok: true, outcome: 'accepted', protocol: 'codex-app-server', steerId: 'st-1' };
    },
    async dispatch(req) {
      const taskId = `live-t-${tasks.size + 1}`;
      const info = {
        taskId,
        projectId: req.projectId,
        agentId: req.agentId,
        model: req.model || 'gpt-5',
        messageId: `msg-${taskId}`,
        status: 'running',
        output: '',
        orgGroupId: req.orgGroupId,
        orgMemberId: req.orgMemberId,
        protocol: 'codex-app-server',
        supportsSteer: true,
        liveActivity: '执行工具 · Bash',
        startedAt: new Date().toISOString()
      };
      tasks.set(taskId, info);
      return info;
    },
    cancel: () => true
  };

  org = new GroupOrgManager({
    store,
    runner: mockLiveRunner,
    spaceManager: { listSpaces: () => [] },
    mdDocManager: { listDocs: () => [] },
    ledgerDir: path.join(dir, 'fmc-data'),
    onStateChanged: () => {}
  });
  org.stop();

  const server = new ControlServer(
    store,
    mockLiveRunner,
    { getStatus: () => ({}), setConfig: () => {} },
    { getCache: () => ({ entries: [] }) },
    { getCachedQuotas: () => ({}) },
    () => {}
  );
  server.setGroupOrg(org);
  await server.start();

  try {
    const group = org.createProjectGroup({ name: '流式协同测试群', repoPath: repoDir });
    const member = org.addMemberToGroup(group.id, {
      cliId: 'codex',
      nickname: 'Codex主程',
      model: 'gpt-5',
      persona: '核心开发'
    }).member;

    const ticketRes = await org.createAndDispatchTicket({
      groupId: group.id,
      title: '流式审批闭环测试',
      request: '运行测试并修复失败用例',
      memberId: member.id,
      requestId: 'phase3-ticket-1'
    });
    assert.equal(ticketRes.dispatched, true);
    const activeList = org.listGroupActiveTasks(group.id);
    assert.equal(activeList.length, 1);
    const taskId = activeList[0].taskId;

    // Trigger native approval -> ticket transitions to needs_answer
    activeInteraction = {
      id: 'int-e2e-1',
      taskId,
      agentId: 'codex',
      projectId: group.projectId,
      groupId: group.id,
      memberId: member.id,
      memberName: 'Codex主程 (gpt-5)',
      kind: 'approval',
      toolName: 'Codex 命令执行审批',
      title: 'Codex 命令执行审批',
      command: 'npm test',
      allowSessionScope: true,
      createdAt: new Date().toISOString(),
      status: 'pending'
    };
    org.handleInteractionRequested(activeInteraction);
    assert.equal(org.getTicket(ticketRes.ticket.id).status, 'needs_answer');

    // Verify REST API endpoints
    const base = `http://127.0.0.1:${port}`;
    const headers = { Authorization: 'Bearer phase3-token', 'Content-Type': 'application/json' };

    const liveRes = await (await fetch(`${base}/api/v1/org/groups/${encodeURIComponent(group.id)}/live`, { headers })).json();
    assert.equal(liveRes.activeTasks.length, 1);
    assert.equal(liveRes.pendingInteractions.length, 1);
    assert.equal(liveRes.pendingInteractions[0].id, 'int-e2e-1');

    // Approve via REST API -> ticket returns to working & group records system receipt!
    const approveRes = await (
      await fetch(`${base}/api/v1/interactions/int-e2e-1/respond`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ behavior: 'allow', scope: 'once' })
      })
    ).json();
    assert.equal(approveRes.ok, true);
    assert.equal(org.getTicket(ticketRes.ticket.id).status, 'working');

    // Mid-turn steer via REST API -> group records steer bubble & mock runner records steer!
    const steerRes = await (
      await fetch(`${base}/api/v1/tasks/${encodeURIComponent(taskId)}/steer`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: '把超时阈值放宽到 15 秒', groupId: group.id })
      })
    ).json();
    assert.equal(steerRes.ok, true);
    assert.equal(steerLog.length, 1);
    assert.equal(steerLog[0].text, '把超时阈值放宽到 15 秒');

    const groupMsgs = (store.getState().orgMessages || []).filter((m) => m.groupId === group.id);
    assert.ok(groupMsgs.some((m) => m.content.includes('已处理审批')));
    assert.ok(groupMsgs.some((m) => m.content.includes('途中纠偏')));

    // Verify Muse guide exposes the new streaming topic
    const guide = buildMuseGuide(base, 'streaming');
    assert.equal(guide.topic, 'streaming');
    assert.match(guide.guide, /\/api\/v1\/tasks\/:taskId\/steer/);
    assert.match(guide.guide, /\/api\/v1\/interactions/);
  } finally {
    server.stop();
    org.dispose();
    store.close();
  }
});
