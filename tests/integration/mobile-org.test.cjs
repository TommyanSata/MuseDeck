const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { installElectronMock, REPO_ROOT } = require('./_electronMock.cjs');

function callApi(port, method, p, token, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: p,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          'Accept-Encoding': 'gzip'
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          const dec = res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(raw) : raw;
          resolve({ status: res.statusCode, json: JSON.parse(dec.toString('utf8')) });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('Mobile org groups, departments, roster confirmation, @dispatch, shared files, and guest link', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-moborg-'));
  installElectronMock(tmpDir);

  const { FmcStore } = require(path.join(REPO_ROOT, 'dist-electron/store.js'));
  const { GroupOrgManager } = require(path.join(REPO_ROOT, 'dist-electron/groupOrgManager.js'));
  const { CheckpointManager } = require(path.join(REPO_ROOT, 'dist-electron/checkpointManager.js'));
  const { GuestShareManager } = require(path.join(REPO_ROOT, 'dist-electron/guestShareManager.js'));
  const { MobileHub } = require(path.join(REPO_ROOT, 'dist-electron/mobileHub.js'));

  const store = new FmcStore(path.join(tmpDir, 'fmc-data'));
  let hub;
  let srv;
  let groupOrg;
  try {
    store.update((s) => {
      s.settings.projectRoot = tmpDir;
      s.mobile = { preferredMode: 'mobile_web', enabled: true, customPasscode: 'mob1100', pairedDevices: [] };
      s.cliConfigs.codex = {
        enabled: true,
        authMode: 'oauth',
        apiKey: '',
        baseUrl: '',
        defaultModel: 'gpt-5.3-codex',
        extraArgs: ''
      };
      s.controlApi.tunnelUrl = 'https://musedeck-demo.ts.net';
    });

    const dispatched = [];
    const mockRunner = {
      testModel: async ({cliId,model})=>({ok:cliId==='codex'&&model==='fixture',message:'fixture'}),
      dispatch: async (req) => {
        const task = {
          groupId:req.orgGroupId,memberId:req.orgMemberId,cwd:req.repoPath,
          taskId: `task-${dispatched.length + 1}`,
          projectId: req.projectId,
          agentId: req.agentId,
          model: req.model || 'gpt-5.3-codex',
          prompt: req.prompt,
          status: 'running',
          startedAt: new Date().toISOString(),
          output: ''
        };
        dispatched.push(task);
        return task;
      }
    };

    groupOrg = new GroupOrgManager({
      store,
      runner: mockRunner,
      spaceManager: { listSpaces: () => [] },
      mdDocManager: { listDocs: () => [], readDocContent: () => null },
      onStateChanged: () => {},
      sendToMuseChat: async () => ({ ok: true })
    });
    groupOrg.ensureSeeded();

    const checkpoints = new CheckpointManager();
    const guestShare = new GuestShareManager();
    const mockWorkflow = {
      getStatus: () => ({
        id: 'wf1',
        phase: 'idle',
        goal: '',
        round: 0,
        maxRounds: 3,
        tokensUsed: 0,
        tokenBudget: 150000,
        consecutiveStalls: 0,
        activeTaskIds: [],
        completedTaskCount: 0,
        updatedAt: new Date().toISOString()
      })
    };

    hub = new MobileHub(store, mockWorkflow);
    hub.setGroupOrg(groupOrg);
    const { MuseActions } = require(path.join(REPO_ROOT, 'dist-electron/museActions.js'));
    hub.actions = new MuseActions(store, groupOrg, async()=>[], ()=>({digest:'',sources:[]}), ()=>{});
    hub.setCheckpoints(checkpoints);
    hub.setGuestShare(guestShare);
    hub.setHooks({
      getChatMessages: async () => ({ messages: [], hasPendingPermission: false }),
      sendChatMessage: async (t) => ({ ok: true, message: t }),
      getMuseLiveState: () => ({ isBusy: false, statusText: '', hasPendingPermission: false }),
      captureSpaceFromMuse: async () => ({ ok: false, message: 'none' }),
      approveProject: async () => mockWorkflow.getStatus(),
      approvePlan: async () => mockWorkflow.getStatus(),
      approveWorkflow: async () => mockWorkflow.getStatus(),
      sendWorkflowFeedback: async () => mockWorkflow.getStatus(),
      resetWorkflow: async () => mockWorkflow.getStatus(),
      retryWorkflowQuota: async () => mockWorkflow.getStatus(),
      addWorkflowBudget: async () => mockWorkflow.getStatus(),
      cancelTask: () => true,
      setPermissionLevel: (l) => store.update((s) => { s.permissionLevel = l; }),
      setAutonomousThinking: async (enabled) => {
        store.update((s) => { s.workflow.autonomousThinkingEnabled = enabled; });
        return { ok: true, enabled };
      },
      getSystemHealth: () => ({
        keepAwakeActive: true,
        keepAwakeReason: 'tunnel',
        activeTasks: 0,
        freeMemMb: 8192,
        totalMemMb: 16384,
        freeDiskGb: 120,
        updatedAt: new Date().toISOString()
      }),
      mutateOpenQuestion: async () => store.getState(),
      getTunnelUrl: () => 'https://musedeck-demo.ts.net',
      onStateChanged: () => {}
    });

    srv = http.createServer(async (req, res) => {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      if (await hub.handleStaticRequest(req, res, parsed)) return;
      if (await hub.handleApiRequest(req, res, parsed)) return;
      res.writeHead(404);
      res.end('404');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;

    const pair = await callApi(port, 'POST', '/api/mobile/pair', '', { pin: 'mob1100', deviceName: 'iPad Pro' });
    assert.equal(pair.status, 200);
    assert.equal(pair.json.ok, true);
    const token = pair.json.token;
    const actions = (body, auth=token) => callApi(port,'POST','/api/mobile/actions',auth,body);
    assert.equal((await actions({op:'poll'},'')).status,401);
    const profile = (await actions({op:'open',kind:'profile'})).json.form;
    const proposal = (await actions({op:'submit',id:profile.id,values:{profession:'移动端研发'}})).json.ticket;
    assert.notEqual(store.getState().userProfile?.profession,'移动端研发');
    assert.equal((await actions({op:'confirm',id:proposal.id},'')).status,401);
    assert.equal((await actions({op:'confirm',id:proposal.id})).json.ticket.status,'done');
    assert.equal(store.getState().userProfile.profession,'移动端研发');
    assert.equal((await hub.actions.request('desktop',{op:'poll'})).queue[0].status,'done');

    const boot = await callApi(port, 'GET', '/api/mobile/bootstrap', token);
    assert.equal(boot.status, 200);
    assert.ok(Array.isArray(boot.json.orgGroups) && boot.json.orgGroups.length >= 1);
    assert.equal(boot.json.systemHealth.keepAwakeActive, true);

    const tog = await callApi(port, 'POST', '/api/mobile/muse/autonomous', token, { enabled: false });
    assert.equal(tog.json.ok, true);
    assert.equal(tog.json.enabled, false);

    const dept = await callApi(port, 'POST', '/api/mobile/org/departments/create', token, {
      name: '移动研发部',
      description: '移动端与跨平台协作',
      leadMode: 'cli_lead',
      leadCliId: 'codex',
      leadModel: 'gpt-5.3-codex',
      employees: [{ nickname: 'PWA专员', cliId: 'codex', model: 'gpt-5.3-codex', persona: '前端实现' }]
    });
    assert.equal(dept.json.ok, true);

    const prop = await callApi(port, 'POST', '/api/mobile/org/propose', token, {
      taskPrompt: '优化移动端群聊交互并增加平板双栏'
    });
    assert.equal(prop.json.ok, true);

    const confirmed = await callApi(port, 'POST', '/api/mobile/org/confirm-roster', token, {
      proposalId: prop.json.proposal.proposalId,
      groupAction: 'create_new',
      targetGroupName: '移动端升级项目群',
      members: prop.json.proposal.members
    });
    assert.equal(confirmed.json.ok, true);
    const grpId = confirmed.json.group.id;
    const cliMember = confirmed.json.members.find((m) => m.kind === 'cli');
    assert.ok(cliMember);

    const probe=await callApi(port,'POST','/api/mobile/org/test-model',token,{cliId:'codex',model:'fixture'});
    assert.equal(probe.json.result.ok,true);
    const schedule = {groupId:grpId,time:'14:00',prompt:'给我每日学习报告',memberId:cliMember.id};
    const watch=await callApi(port,'POST','/api/mobile/org/supervision',token,{id:grpId,minutes:15,share:true});
    assert.equal(watch.json.orgGroups.find(g=>g.id===grpId).supervision.shareMaterials,true);
    const off=await callApi(port,'POST','/api/mobile/org/supervision',token,{id:grpId,minutes:0});
    assert.ok(!off.json.orgGroups.find(g=>g.id===grpId).supervision);
    const saved = await callApi(port,'POST','/api/mobile/org/daily-report',token,schedule);
    assert.equal(saved.json.orgGroups.find(g=>g.id===grpId).dailyReport.time,'14:00');
    assert.equal(store.getState().orgGroups.find(g=>g.id===grpId).dailyReport.enabled,true);
    const paused = await callApi(port,'POST','/api/mobile/org/daily-report',token,{groupId:grpId,enabled:false});
    assert.equal(paused.json.orgGroups.find(g=>g.id===grpId).dailyReport.enabled,false);
    assert.equal(store.getState().orgGroups.find(g=>g.id===grpId).dailyReport.enabled,false);
    const strict = await callApi(port, 'POST', '/api/mobile/org/group-policy', token, {
      groupId: grpId,
      policyOverride: {
        importance: 'critical',
        planApprovalMode: 'always',
        reviewMode: 'auto_sprint',
        projectSecretary: 'materials',
        maxAutoRounds: 5,
        tokenBudget: 500000
      }
    });
    assert.equal(strict.status, 200);
    const strictGrp = strict.json.orgGroups.find((g) => g.id === grpId);
    assert.equal(strictGrp.policyOverride.tokenBudget, 500000);
    assert.equal(strictGrp.policyOverride.planApprovalMode, 'always');
    assert.equal(strictGrp.supervision.shareMaterials, true);
    const resetPolicy = await callApi(port, 'POST', '/api/mobile/org/group-policy', token, {
      groupId: grpId,
      policyOverride: null
    });
    assert.equal(resetPolicy.status, 200);
    assert.equal(resetPolicy.json.orgGroups.find((g) => g.id === grpId).policyOverride, undefined);

    const invited = await callApi(port, 'POST', '/api/mobile/org/groups/add-member', token, {
      groupId: grpId,
      cliId: 'claude',
      nickname: '审阅专家'
    });
    assert.equal(invited.json.ok, true);

    const sent = await callApi(port, 'POST', '/api/mobile/org/groups/message', token, {
      groupId: grpId,
      content: `@${cliMember.nickname} 请检查移动端样式`
    });
    assert.equal(sent.json.ok, true);
    assert.ok(dispatched.length >= 2);

    const procMsg = await callApi(port, 'POST', '/api/mobile/org/members/process-message', token, {
      memberId: cliMember.id,
      groupId: grpId,
      content: '请输出简要总结'
    });
    assert.ok(!procMsg.json.dmGroup, 'project actions never create a private thread');
    const dm = await callApi(port, 'POST', '/api/mobile/org/members/process-message', token, {
      memberId: cliMember.id, content: '单独交流'
    });
    assert.equal(dm.json.dmGroup.kind, 'member_dm');

    const division=groupOrg.createDepartment({name:'科研',leadMode:'muse_direct',employees:[
      {nickname:'文献组长',cliId:'codex',model:'a',persona:'审查证据'},
      {nickname:'检索员',cliId:'codex',model:'b',persona:'注明出处'},
      {nickname:'写作员',cliId:'codex',model:'c',persona:'写作'}
    ]}).department;
    const [lead,peer,other]=division.memberIds;
    for(const id of division.memberIds){
      groupOrg.updateMember(id,{teamName:id===other?'写作':'文献',isTeamLead:id===lead});
      groupOrg.addMemberToGroup(grpId,{memberId:id});
    }
    const count=dispatched.length;
    await groupOrg.sendGroupMessage({groupId:grpId,content:'@文献组长 核查引用'});
    assert.equal(dispatched.length,count+1);
    const last=dispatched.at(-1);
    assert.equal(last.groupId,grpId);
    assert.equal(last.projectId,confirmed.json.group.projectId);
    assert.equal(last.memberId,peer);
    assert.match(last.prompt,/注明出处/);
    assert.ok(!last.prompt.includes('单独交流'));
    groupOrg.archiveEmployee(other);
    assert.ok(!store.getState().orgMembers.some(m=>m.id===other));
    assert.ok(!store.getState().orgGroups.find(g=>g.id===grpId).memberIds.includes(other));
    groupOrg.archiveEmployee(other,true);
    assert.ok(store.getState().orgMembers.find(m=>m.id===other && !m.departmentId));
    const sampleFile = path.join(tmpDir, 'mobile-spec.md');
    fs.writeFileSync(sampleFile, '# 规范\n双栏适配', 'utf8');
    const shared = groupOrg.shareFileToGroup({
      groupId: grpId,
      title: '移动端设计规范.md',
      kind: 'markdown',
      filePath: sampleFile,
      summary: '移动端双栏适配规范'
    });
    const readFileRes = await callApi(port, 'GET', `/api/mobile/org/files/${encodeURIComponent(shared.id)}`, token);
    assert.equal(readFileRes.status, 200);
    assert.ok(readFileRes.json.content.includes('双栏适配'));

    const shareRes = await callApi(port, 'POST', '/api/mobile/org/guest-share', token, { groupId: grpId });
    assert.equal(shareRes.json.ok, true);
    assert.ok(shareRes.json.url.startsWith('https://musedeck-demo.ts.net/g/'));

    const tempGrp = await callApi(port, 'POST', '/api/mobile/org/groups/create', token, { name: '临时解散测试群' });
    const delRes = await callApi(port, 'POST', '/api/mobile/org/groups/delete', token, { groupId: tempGrp.json.group.id });
    assert.equal(delRes.json.ok, true);
    assert.ok(!delRes.json.orgGroups.some((g) => g.id === tempGrp.json.group.id));
  } finally {
    if (groupOrg) groupOrg.stop();
    if (hub) hub.stop();
    if (srv) await new Promise((r) => srv.close(r));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
