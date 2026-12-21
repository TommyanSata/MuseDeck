// Real Electron Desktop + Mobile Product E2E Audit
// Exercises real built UI, real SQLite TicketLedger, real ControlServer + MobileHub HTTP,
// and asserts ZERO runtime console/page errors and full interactive round-trips.
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-e2e-'));
app.setPath('userData', dir);
app.disableHardwareAcceleration();
// Keep Electron alive between closing Desktop window and launching Mobile window
app.on('window-all-closed', (e) => e.preventDefault());

app
  .whenReady()
  .then(async () => {
    const root = path.resolve(__dirname, '..');
    const esbuild = require('esbuild');
    const { FmcStore } = require('../dist-electron/store');
    const { GroupOrgManager } = require('../dist-electron/groupOrgManager');
    const { ControlServer } = require('../dist-electron/controlServer');
    const { MuseActions } = require('../dist-electron/museActions');

    const store = new FmcStore();
    const repoDir = path.join(dir, 'demo-project');
    fs.mkdirSync(repoDir, { recursive: true });
    const port = 29200 + Math.floor(Math.random() * 500);
    store.update((s) => {
      s.controlApi.port = port;
      s.controlApi.token = 'e2e-control-token';
      s.cliConfigs.codex = { enabled: true, defaultModel: 'gpt-5', allowedModels: ['gpt-5'] };
      s.cliConfigs.claude = { enabled: true, defaultModel: 'claude-sonnet', allowedModels: ['claude-sonnet'] };
      s.workflow.planApprovalMode = 'never';
      s.workflow.reviewMode = 'direct_user';
      s.mobile = {
        ...(s.mobile || {}),
        enabled: true
      };
    });

    let failCodexOnce = true;
    const runnerTasks = new Map();
    const pendingInteractions = new Map();
    const steeredLog = [];
    const fakeRunner = {
      listTasks: () => [...runnerTasks.values()],
      listActiveTasks: (filter) =>
        [...runnerTasks.values()].filter(
          (t) =>
            t.status === 'running' &&
            (!filter?.groupId || t.orgGroupId === filter.groupId) &&
            (!filter?.memberId || t.orgMemberId === filter.memberId)
        ),
      getTask: (id) => runnerTasks.get(id),
      listRunningTasksForRepo: () => [],
      modelStatus: () => 'passed',
      listPendingInteractions: (filter) =>
        [...pendingInteractions.values()].filter(
          (i) =>
            i.status === 'pending' &&
            (!filter?.groupId || i.groupId === filter.groupId) &&
            (!filter?.taskId || i.taskId === filter.taskId)
        ),
      respondInteraction: (id, resolution) => {
        const item = pendingInteractions.get(id);
        if (!item || item.status !== 'pending') return { ok: false, error: 'not found' };
        item.status = 'resolved';
        item.resolutionSummary = resolution.behavior === 'allow' ? '已允许本次执行' : '已拒绝执行';
        pendingInteractions.delete(id);
        return { ok: true, interaction: item };
      },
      steerTask: async (taskId, text) => {
        const info = runnerTasks.get(taskId);
        if (!info || info.status !== 'running') return { ok: false, outcome: 'stale', reason: 'not running' };
        steeredLog.push({ taskId, text });
        info.steerHistory = [...(info.steerHistory || []), { id: `st-${steeredLog.length}`, text, at: new Date().toISOString(), outcome: 'accepted' }];
        return { ok: true, outcome: 'accepted', protocol: 'codex-app-server', steerId: `st-${steeredLog.length}` };
      },
      async dispatch(req) {
        const taskId = `e2e-task-${runnerTasks.size + 1}`;
        const info = {
          taskId,
          projectId: req.projectId,
          agentId: req.agentId,
          model: req.model || 'default',
          messageId: `msg-${taskId}`,
          orgGroupId: req.orgGroupId,
          orgMemberId: req.orgMemberId,
          status: 'done',
          exitCode: 0,
          output: `Verified output from ${req.agentId}`,
          answer: `Verified output from ${req.agentId}`,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString()
        };
        if (req.agentId === 'codex' && failCodexOnce) {
          failCodexOnce = false;
          info.status = 'error';
          info.exitCode = 1;
          info.output = "You've reached your 5-hour usage limit. Resets in 2h.";
          info.quotaExhausted = true;
          info.quotaReason = info.output;
          info.failureCategory = 'engine-quota';
        }
        runnerTasks.set(taskId, info);
        return info;
      },
      cancel(taskId) {
        const info = runnerTasks.get(taskId);
        if (!info) return false;
        info.status = 'cancelled';
        info.finishedAt = new Date().toISOString();
        org.handleTaskFinished(info);
        return true;
      }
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
      { getCache: () => ({ entries: [] }) },
      { getCachedQuotas: () => ({}) },
      () => {}
    );
    server.setGroupOrg(org);
    const actions = new MuseActions(store, org, async () => [], () => ({ entries: [] }), () => {});
    server.mobileHub.actions = actions;
    await server.start();

    try {
      // Seed real project group + 2 CLIs + trigger real Chief-of-Staff auto-reassignment!
      const group = org.createProjectGroup({ name: '实操审计项目', repoPath: repoDir });
      const codexM = org.addMemberToGroup(group.id, {
        cliId: 'codex',
        nickname: 'Codex工程师',
        model: 'gpt-5',
        persona: '深度编码'
      }).member;
      org.addMemberToGroup(group.id, {
        cliId: 'claude',
        nickname: 'Claude架构师',
        model: 'claude-sonnet',
        persona: '架构与接力'
      });

      const created = await org.createAndDispatchTicket({
        groupId: group.id,
        title: '重构鉴权中间件',
        request: '实现并验证鉴权中间件单测',
        memberId: codexM.id,
        requestId: 'e2e-ticket-1'
      });
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(org.getTicket(created.ticket.id).status, 'needs_review');
      assert.equal(org.listEngineHealth().find((h) => h.cliId === 'codex').state, 'cooldown');

      // ---- Part 1: Real Desktop UI (GroupChatView + TicketLedgerPanel) ----
      esbuild.buildSync({
        bundle: true,
        jsx: 'automatic',
        outfile: path.join(dir, 'desktop-e2e.js'),
        define: { 'process.env.NODE_ENV': '"production"' },
        stdin: {
          loader: 'tsx',
          resolveDir: root,
          contents: `
            import React, { useState } from 'react';
            import { createRoot } from 'react-dom/client';
            import { GroupChatView } from './src/components/GroupChatView';
            import { useInbox } from './src/components/useInbox';
            import { OverviewInboxView } from './src/components/OverviewInboxView';
            import { PaneDivider, usePaneRatios } from './src/components/ui/PaneDivider';
            function SplitTest(){
              const layout=usePaneRatios(2);
              return <div style={{width:1008,display:'flex',height:100}}>
                <div id="first" style={{flex:layout.widths[0]+' 1 0%'}}/>
                <PaneDivider layout={layout} index={0}/>
                <div style={{flex:layout.widths[1]+' 1 0%'}}/>
              </div>;
            }
            function Host() {
              const [state, setState] = useState(window.__INIT_STATE__);
              const [inbox, setInbox] = useState(true);
              const model = useInbox(state, inbox);
              if (inbox) return <div className="h-screen flex">
                <OverviewInboxView state={state} model={model} clis={window.__CLIS__}
                  onState={setState} onOpen={()=>setInbox(false)} overlay={false}/>
              </div>;
              return (
                <div className="h-screen w-screen flex">
                  <GroupChatView
                    state={state}
                    groupId={window.__GROUP_ID__}
                    clis={window.__CLIS__}
                    onStateChange={setState}
                    onOpenPopout={() => {}}
                  />
                </div>
              );
            }
            const appRoot=createRoot(document.querySelector('#root'));
            window.renderSplit=(id)=>appRoot.render(<SplitTest key={id}/>);
            appRoot.render(<Host />);
          `
        }
      });

      const assetsDir = path.join(root, 'dist', 'assets');
      const cssFile = fs.readdirSync(assetsDir).find((f) => f.endsWith('.css'));
      fs.copyFileSync(path.join(assetsDir, cssFile), path.join(dir, 'style.css'));
      fs.writeFileSync(
        path.join(dir, 'desktop.html'),
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><div id="root"></div><script src="desktop-e2e.js"></script>'
      );

      ipcMain.handle('e2e:listTickets', (_, f) => org.listTickets(f));
      ipcMain.handle('e2e:ticketAction', (_, id, a, o) => org.performTicketAction(id, a, o));
      ipcMain.handle('e2e:listEngineHealth', () => org.listEngineHealth());
      ipcMain.handle('e2e:resetEngineHealth', (_, c) => org.resetEngineHealth(c));
      ipcMain.handle('e2e:listSchedules', (_, g) => org.listSchedules(g));
      ipcMain.handle('e2e:createSchedule', (_, inp) => org.createSchedule(inp));
      ipcMain.handle('e2e:toggleSchedule', (_, id, en) => org.toggleSchedule(id, en));
      ipcMain.handle('e2e:runScheduleNow', (_, id) => org.runScheduleNow(id));
      ipcMain.handle('e2e:deleteSchedule', (_, id) => org.deleteSchedule(id));
      ipcMain.handle('e2e:setGroupPolicy', (_, g, p) => {
        org.setGroupPolicy(g, p);
        return store.getState();
      });
      ipcMain.handle('e2e:listTopics', (_, g) => org.listGroupTopics(g));
      ipcMain.handle('e2e:createTopic', (_, g, t) => org.createGroupTopic(g, t));
      ipcMain.handle('e2e:getDiscussionSettings', (_, g) => org.getGroupDiscussionSettings(g));
      ipcMain.handle('e2e:saveDiscussionSettings', (_, g, p) => org.saveGroupDiscussionSettings(g, p));
      ipcMain.handle('e2e:getActiveDiscussion', (_, g) => org.getActiveGroupDiscussion(g) || null);
      ipcMain.handle('e2e:startDiscussion', (_, inp) => org.startGroupDiscussion(inp));
      ipcMain.handle('e2e:controlDiscussion', (_, id, a) => org.controlGroupDiscussion(id, a));
      ipcMain.handle('e2e:listGroupLive', (_, g) => ({
        activeTasks: org.listGroupActiveTasks(g),
        pendingInteractions: org.listPendingInteractions({ groupId: g })
      }));
      ipcMain.handle('e2e:respondInteraction', (_, id, r) => org.respondInteraction(id, r));
      ipcMain.handle('e2e:steerMember', (_, p) => org.steerMemberTask(p));
      ipcMain.handle('e2e:listTeamworkWorkflows', (_, g) => org.listTeamworkWorkflows(g));
      ipcMain.handle('e2e:draftTeamworkWorkflow', (_, p) => org.draftTeamworkWorkflow(p));
      ipcMain.handle('e2e:saveTeamworkWorkflow', (_, inp) => org.saveTeamworkWorkflow(inp));
      ipcMain.handle('e2e:deleteTeamworkWorkflow', (_, id) => org.deleteTeamworkWorkflow(id));
      ipcMain.handle('e2e:startTeamworkRun', (_, p) => org.startTeamworkRun(p));
      ipcMain.handle('e2e:stopTeamworkRun', (_, id) => org.stopTeamworkRun(id));

      // Seed one live streaming task + pending approval card for Desktop Phase 3 verification
      runnerTasks.set('live-desk-1', {
        taskId: 'live-desk-1',
        projectId: group.projectId,
        agentId: 'codex',
        model: 'gpt-5',
        messageId: 'msg-live-desk-1',
        orgGroupId: group.id,
        orgMemberId: codexM.id,
        protocol: 'codex-app-server',
        supportsSteer: true,
        liveActivity: '执行工具 · Bash (npm test)',
        status: 'running',
        output: '',
        startedAt: new Date().toISOString()
      });
      pendingInteractions.set('int-desk-1', {
        id: 'int-desk-1',
        taskId: 'live-desk-1',
        agentId: 'codex',
        projectId: group.projectId,
        groupId: group.id,
        memberId: codexM.id,
        memberName: 'Codex工程师 (gpt-5)',
        kind: 'approval',
        toolName: 'Codex 命令执行审批',
        title: 'Codex 命令执行审批',
        command: 'npm run test:integration',
        allowSessionScope: true,
        createdAt: new Date().toISOString(),
        status: 'pending'
      });

      const reviews = [];
      const choices = [];
      const revisions = [];
      ipcMain.handle('e2e:revise', (_, data)=>{revisions.push(data);return {state:store.getState()} });
      ipcMain.handle('e2e:review', (_, payload) => { reviews.push(payload); return {state:store.getState()}; });
      ipcMain.handle('e2e:choose', (_, id) => { choices.push(id); return {ok:true}; });
      const preloadPath = path.join(dir, 'e2e-preload.cjs');
      fs.writeFileSync(
        preloadPath,
        `const { contextBridge, ipcRenderer } = require('electron');
         contextBridge.exposeInMainWorld('__INIT_STATE__', ${JSON.stringify(store.getState())});
         contextBridge.exposeInMainWorld('__GROUP_ID__', ${JSON.stringify(group.id)});
         contextBridge.exposeInMainWorld('__CLIS__', ${JSON.stringify([
           { id: 'codex', name: 'Codex', installed: true, models: ['gpt-5'], config: { enabled: true, defaultModel: 'gpt-5', allowedModels: ['gpt-5'] } },
           { id: 'claude', name: 'Claude', installed: true, models: ['claude-sonnet'], config: { enabled: true, defaultModel: 'claude-sonnet', allowedModels: ['claude-sonnet'] } }
         ])});
         contextBridge.exposeInMainWorld('fmc', {
           listCheckpoints: async () => [],
           getCheckpointDiff: async () => ({ok:true, files:[{path:'demo.ts',status:'modified',additions:1,
             deletions:0,lines:[{type:'add',newLine:12,text:'const a = 1;'}]}]}),
           orgSendMemberProcessMessage: payload=>ipcRenderer.invoke('e2e:review',payload),
           orgSendGroupMessage: data=>ipcRenderer.invoke('e2e:revise',data),
           dismissDecisionCard: async ()=>true,
           listDecisionCards: async () => [{preview:'测试预览',id:'d1',title:'测试决策',prompt:'确认方案',status:'pending',
             groupId:${JSON.stringify(group.id)},createdAt:new Date().toISOString(),options:[{id:'a',label:'方案甲'}]}],
           decideDecisionCard: (_,id)=>ipcRenderer.invoke('e2e:choose',id),
           getProjectBrain: async () => null,
           detectProjectExternalDelta: async () => null,
           orgListTickets: (f) => ipcRenderer.invoke('e2e:listTickets', f),
           orgTicketAction: (id, a, o) => ipcRenderer.invoke('e2e:ticketAction', id, a, o),
           orgListEngineHealth: () => ipcRenderer.invoke('e2e:listEngineHealth'),
           orgResetEngineHealth: (c) => ipcRenderer.invoke('e2e:resetEngineHealth', c),
           orgListSchedules: (g) => ipcRenderer.invoke('e2e:listSchedules', g),
           orgCreateSchedule: (inp) => ipcRenderer.invoke('e2e:createSchedule', inp),
           orgToggleSchedule: (id, en) => ipcRenderer.invoke('e2e:toggleSchedule', id, en),
           orgRunScheduleNow: (id) => ipcRenderer.invoke('e2e:runScheduleNow', id),
           orgDeleteSchedule: (id) => ipcRenderer.invoke('e2e:deleteSchedule', id),
           orgSetGroupPolicy: (g, p) => ipcRenderer.invoke('e2e:setGroupPolicy', g, p),
           orgListTopics: (g) => ipcRenderer.invoke('e2e:listTopics', g),
           orgCreateTopic: (g, t) => ipcRenderer.invoke('e2e:createTopic', g, t),
           orgGetDiscussionSettings: (g) => ipcRenderer.invoke('e2e:getDiscussionSettings', g),
           orgSaveDiscussionSettings: (g, p) => ipcRenderer.invoke('e2e:saveDiscussionSettings', g, p),
           orgGetActiveDiscussion: (g) => ipcRenderer.invoke('e2e:getActiveDiscussion', g),
           orgStartDiscussion: (inp) => ipcRenderer.invoke('e2e:startDiscussion', inp),
           orgControlDiscussion: (id, a) => ipcRenderer.invoke('e2e:controlDiscussion', id, a),
           orgListGroupLive: (g) => ipcRenderer.invoke('e2e:listGroupLive', g),
           cliRespondInteraction: (id, r) => ipcRenderer.invoke('e2e:respondInteraction', id, r),
           orgSteerMember: (p) => ipcRenderer.invoke('e2e:steerMember', p),
           orgListTeamworkWorkflows: (g) => ipcRenderer.invoke('e2e:listTeamworkWorkflows', g),
           orgDraftTeamworkWorkflow: (p) => ipcRenderer.invoke('e2e:draftTeamworkWorkflow', p),
           orgSaveTeamworkWorkflow: (inp) => ipcRenderer.invoke('e2e:saveTeamworkWorkflow', inp),
           orgDeleteTeamworkWorkflow: (id) => ipcRenderer.invoke('e2e:deleteTeamworkWorkflow', id),
           orgStartTeamworkRun: (p) => ipcRenderer.invoke('e2e:startTeamworkRun', p),
           orgStopTeamworkRun: (id) => ipcRenderer.invoke('e2e:stopTeamworkRun', id),
           cancelTask: async () => true
         });`
      );

      const deskWin = new BrowserWindow({
        show: false,
        width: 1366,
        height: 860,
        webPreferences: { preload: preloadPath, backgroundThrottling: false }
      });
      const deskErrors = [];
      deskWin.webContents.on('console-message', (_e, level, message) => {
        if (level >= 2 && !/Electron Security Warning/i.test(message)) {
          deskErrors.push(message);
        }
      });
      deskWin.webContents.on('render-process-gone', (_e, d) => deskErrors.push(`crash:${d.reason}`));

      await deskWin.loadFile(path.join(dir, 'desktop.html'));
      const wait = (ms = 260) => new Promise((r) => setTimeout(r, ms));
      const dRun = (js) => deskWin.webContents.executeJavaScript(js);
      await wait(400);

      const clickDesktop = async text => {
        await dRun(`[...document.querySelectorAll('button')].find(b=>b.textContent.includes(${JSON.stringify(text)})).click()`);
        await wait(100);
      };
      assert.match(await dRun('document.body.innerText'), /Codex 命令执行审批/);
      const selectedRow = () => dRun('document.querySelector(".inbox-row[aria-current=true]").innerText');
      const firstRow = await selectedRow();
      await dRun("window.dispatchEvent(new KeyboardEvent('keydown',{key:'j'}))");
      await wait(80);
      assert.notEqual(await selectedRow(),firstRow);
      await dRun("window.dispatchEvent(new KeyboardEvent('keydown',{key:'k'}))");
      await wait(80);
      assert.equal(await selectedRow(),firstRow);
      await clickDesktop('测试决策');
      await dRun("window.dispatchEvent(new KeyboardEvent('keydown',{key:'1'}))");
      await wait(80);
      assert.match(await dRun('document.querySelector("[data-decision] [aria-pressed=true]").innerText'),/方案甲/);
      await dRun("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true}))");
      await wait(80);
      await clickDesktop('撤回');
      await wait(1250);
      assert.deepEqual(choices, []);
      await clickDesktop('方案甲');
      await wait(1250);
      assert.deepEqual(choices, ['a']);
      await clickDesktop('稍后提醒');
      assert.ok(await dRun("JSON.parse(localStorage.getItem('musedeck:inbox:laterAt'))['decision:d1']>Date.now()"));
      assert.doesNotMatch(await dRun('document.body.innerText'), /测试决策/);
      await clickDesktop('全局动态');
      assert.match(await dRun('document.body.innerText'), /最近交付/);
      await clickDesktop('已处理');
      await clickDesktop('待拍板');
      await clickDesktop('进入项目群');
      await wait(400);
      const panelWidth = () => dRun('document.querySelector(".md-workbench").offsetWidth');
      assert.equal(await panelWidth(),380);
      await clickDesktop('Diff');
      assert.equal(await panelWidth(),600);
      await dRun(`(() => {
        const handle = document.querySelector('.md-workbench').previousElementSibling;
        handle.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,clientX:600}));
        window.dispatchEvent(new MouseEvent('mousemove',{clientX:565}));
        window.dispatchEvent(new MouseEvent('mouseup'));
      })()`);
      await wait(100);
      assert.equal(await panelWidth(),635);
      await dRun(`document.querySelector('[title="针对这一行添加行内审阅批注"]').click()`);
      await wait(100);
      await dRun(`(() => {
        const input=document.querySelector('.md-workbench input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'改用常量名');
        input.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      await clickDesktop('添加批注');
      await clickDesktop('打包发送');
      assert.equal(reviews.length,1);
      assert.equal(reviews[0].groupId,group.id);
      assert.equal(reviews[0].memberId,await dRun('document.querySelector(".md-workbench select").value'));
      assert.match(reviews[0].content,/demo.ts:12[\s\S]*改用常量名/);

      // Switch to 账本 tab
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('账本'));
        if (!btn) throw new Error('Missing 账本 tab');
        btn.click();
      })()`);
      await wait(350);

      assert.equal(await panelWidth(),380);
      const ledgerText = await dRun('document.body.innerText');
      assert.match(ledgerText, /幕僚长工单账本/);
      assert.match(ledgerText, /重构鉴权中间件/);
      assert.match(ledgerText, /已自动改派 1 次/);
      assert.match(ledgerText, /冷却至/);

      // Click 验收完成 button -> verifies ticket transitions to 'done'
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('验收完成'));
        if (!btn) throw new Error('Missing 验收完成 button');
        btn.click();
      })()`);
      await wait(300);
      assert.equal(org.getTicket(created.ticket.id).status, 'done');

      // Click 重置 on degraded Codex engine -> verifies health restored
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '重置');
        if (!btn) throw new Error('Missing engine 重置 button');
        btn.click();
      })()`);
      await wait(250);
      assert.equal(org.listEngineHealth().find((h) => h.cliId === 'codex').state, 'healthy');

      // Create a scheduled task from the Desktop UI & test 试跑
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('新增定时'));
        if (!btn) throw new Error('Missing 新增定时 button');
        btn.click();
      })()`);
      await wait(200);
      await dRun(`(() => {
        const setVal = (el, val) => {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, val);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const titleIn = document.querySelector('input[placeholder*="每日代码巡检"]');
        const promptIn = document.querySelector('textarea[placeholder*="到期后要执行"]');
        setVal(titleIn, '桌面端实操巡检');
        setVal(promptIn, '检查鉴权中间件覆盖率');
      })()`);
      await wait(150);
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '保存定时任务');
        if (!btn) throw new Error('Missing 保存定时任务 button');
        btn.click();
      })()`);
      await wait(300);
      assert.equal(org.listSchedules(group.id).length, 1);
      assert.equal(org.listSchedules(group.id)[0].title, '桌面端实操巡检');

      // Switch to 组织 tab, switch discussion mode to 独立盲审, and create a sub-topic from GroupTopicBar!
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '组织');
        if (!btn) throw new Error('Missing 组织 tab');
        btn.click();
      })()`);
      await wait(250);
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '独立盲审');
        if (!btn) throw new Error('Missing 独立盲审 mode button');
        btn.click();
      })()`);
      await wait(250);
      assert.equal(org.getGroupDiscussionSettings(group.id).mode, 'independent');

      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('话题') && b.textContent.trim().length <= 6);
        if (!btn) throw new Error('Missing + 话题 button');
        btn.click();
      })()`);
      await wait(150);
      await dRun(`(() => {
        const inp = document.querySelector('input[placeholder*="子话题名称"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, '架构盲审');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await wait(120);
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '建');
        if (!btn) throw new Error('Missing 建 topic button');
        btn.click();
      })()`);
      await wait(250);
      assert.equal(org.listGroupTopics(group.id).length, 1);
      assert.equal(org.listGroupTopics(group.id)[0].title, '架构盲审');

      // Phase 3 Desktop check: verify live approval card + mid-turn steer bar render & round-trip cleanly!
      const deskLiveText = await dRun('document.body.innerText');
      assert.match(deskLiveText, /Codex 命令执行审批/);
      assert.match(deskLiveText, /npm run test:integration/);
      assert.match(deskLiveText, /Codex 流式/);
      assert.match(deskLiveText, /途中插话纠偏/);

      // Click 允许本次 on Desktop approval card
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '允许本次');
        if (!btn) throw new Error('Missing 允许本次 button');
        btn.click();
      })()`);
      await wait(250);
      assert.equal(org.listPendingInteractions({ groupId: group.id }).length, 0);

      // Expand 途中插话纠偏 and inject a live steer instruction
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('途中插话纠偏'));
        if (!btn) throw new Error('Missing 途中插话纠偏 button');
        btn.click();
      })()`);
      await wait(150);
      await dRun(`(() => {
        const inp = document.querySelector('input[placeholder*="插话纠偏"]');
        if (!inp) throw new Error('Missing steer input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, '顺便补齐超时单测');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await wait(120);
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '注入');
        if (!btn) throw new Error('Missing 注入 button');
        btn.click();
      })()`);
      await wait(250);
      assert.equal(steeredLog.length, 1);
      assert.equal(steeredLog[0].text, '顺便补齐超时单测');

      // Main composer queues the exact target, undo restores it and Send Now uses Steer.
      const groupInput = 'textarea[placeholder*="在群里发消息"]';
      await dRun(`(() => {
        const field=document.querySelector('${groupInput}');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'@codex 请检查边界');
        field.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      await wait(100);
      const enterGroup = ctrlKey=>dRun(`document.querySelector('${groupInput}').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:${ctrlKey},bubbles:true}))`);
      await enterGroup(false);
      await wait(120);
      assert.match(await dRun('document.querySelector(".composer-queue").innerText'),/检查边界/);
      await dRun('document.querySelector(".composer-queue button:last-child").click()');
      await wait(80);
      await clickDesktop('撤销');
      await enterGroup(true);
      await wait(200);
      assert.ok(steeredLog.some(s=>s.taskId==='live-desk-1' && s.text.includes('检查边界')));
      assert.equal(await dRun('document.querySelector(".composer-queue")===null'),true);

      assert.match(await dRun('document.querySelector("[data-decision]").innerText'),/测试预览/);
      await clickDesktop('打回重出');
      await dRun(`(() => {
        const field=document.querySelector('[data-decision] textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,'请加入工期评估');
        field.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      await wait(100);
      await clickDesktop('提交反馈');
      assert.equal(revisions.length,1);
      assert.equal(revisions[0].groupId,group.id);
      assert.match(revisions[0].content,/请加入工期评估/);
      // Phase 4 Desktop check: open 编排画布 modal, trigger Muse one-sentence draft & save into SQLite v3!
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('编排画布'));
        if (!btn) throw new Error('Missing 编排画布 button');
        btn.click();
      })()`);
      await wait(250);
      const canvasText = await dRun('document.body.innerText');
      assert.match(canvasText, /团队编排 DAG 画布/);
      await dRun(`(() => {
        const inp = document.querySelector('input[placeholder*="一句话让 Muse 起草工作流"]');
        if (!inp) throw new Error('Missing Muse draft input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, '先并行调研再编码实现，最后评审打回 2 轮');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await wait(120);
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Muse 起草');
        if (!btn) throw new Error('Missing Muse 起草 button');
        btn.click();
      })()`);
      await wait(250);
      await dRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '保存草图');
        if (!btn) throw new Error('Missing 保存草图 button');
        btn.click();
      })()`);
      await wait(250);
      assert.equal(org.listTeamworkWorkflows(group.id).length, 1, 'Expected Desktop DAG canvas save to persist in SQLite v3');
      await dRun(`(() => {
        const btn = document.querySelector('button[title="关闭画布"]');
        if (btn) btn.click();
      })()`);
      await wait(150);

      // Verify Dark Mode renders cleanly with zero JS errors
      await dRun(`document.documentElement.dataset.theme = 'dark'; true`);
      await wait(150);
      await dRun('window.renderSplit(1)');
      await wait(150);
      const firstWidth=()=>dRun("document.querySelector('#first').offsetWidth");
      assert.equal(await firstWidth(),500);
      deskWin.webContents.debugger.attach();
      const mouse=(type,x,buttons)=>deskWin.webContents.debugger.sendCommand('Input.dispatchMouseEvent',
        {type,x,y:50,button:'left',buttons,clickCount:1});
      await mouse('mousePressed',504,1);
      await mouse('mouseMoved',604,1);
      await mouse('mouseReleased',604,0);
      deskWin.webContents.debugger.detach();
      await wait(100);
      assert.equal(await firstWidth(),600);
      await dRun('window.renderSplit(2)');
      await wait(100);
      assert.equal(await firstWidth(),600);
      await dRun("document.querySelector('.pane-divider').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
      await wait(100);
      assert.equal(await firstWidth(),500);
      assert.equal(deskErrors.length, 0, `Desktop console errors: ${deskErrors.join(' | ')}`);
      console.log('PASS Part 1: Desktop GroupChatView + TicketLedger + Discussion + Approval/Steer + DAG Canvas + Dark Mode');
      deskWin.destroy();

      // Seed a fresh pending approval card for Mobile Phase 3 live round-trip!
      pendingInteractions.set('int-mob-1', {
        id: 'int-mob-1',
        taskId: 'live-desk-1',
        agentId: 'codex',
        projectId: group.projectId,
        groupId: group.id,
        memberId: codexM.id,
        memberName: 'Codex工程师 (gpt-5)',
        kind: 'approval',
        toolName: 'Codex 文件修改审批',
        title: 'Codex 文件修改审批',
        summary: '修改 electron/cliRunner.ts',
        allowSessionScope: true,
        createdAt: new Date().toISOString(),
        status: 'pending'
      });

      // ---- Part 2: Real Mobile PWA UI (/m served from live ControlServer + MobileHub) ----
      const base = `http://127.0.0.1:${port}`;
      const pairInfo = await server.mobileHub.getPairingInfo({ regenerate: true });
      const pairRes = await (
        await fetch(`${base}/api/mobile/pair`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin: pairInfo.pin, deviceName: 'E2E-Phone' })
        })
      ).json();
      assert.equal(pairRes.ok, true, `Pair failed: ${JSON.stringify(pairRes)}`);
      assert.ok(pairRes.token);

      // Verify Mobile bootstrap payload carries live tickets, engineHealth, schedules
      const boot = await (
        await fetch(`${base}/api/mobile/bootstrap`, {
          headers: { Authorization: `Bearer ${pairRes.token}` }
        })
      ).json();
      assert.equal(boot.ok, true, `Bootstrap failed: ${JSON.stringify(boot)}`);
      assert.ok(Array.isArray(boot.orgTickets) && boot.orgTickets.length >= 1);
      assert.ok(Array.isArray(boot.orgSchedules) && boot.orgSchedules.length === 1);
      assert.ok(Array.isArray(boot.engineHealth) && boot.engineHealth.length >= 2);

      // Load real dist/mobile.html over HTTP in phone viewport & inspect MobileGroupInfoSheet
      const mobWin = new BrowserWindow({
        show: false,
        width: 393,
        height: 852,
        webPreferences: { backgroundThrottling: false }
      });
      const mobErrors = [];
      mobWin.webContents.on('console-message', (_e, level, message) => {
        if (level >= 2 && !/Electron Security Warning/i.test(message)) {
          mobErrors.push(message);
          console.error('[mob console]', message);
        }
      });
      await mobWin.loadURL(`${base}/m`);
      const mRun = (js) => mobWin.webContents.executeJavaScript(js);
      await mRun(
        `localStorage.setItem('musedeck:mobile:token', ${JSON.stringify(pairRes.token)});
         localStorage.setItem('musedeck:mobile:device', 'E2E-Phone');
         localStorage.setItem('md-mobile-tab', 'groups');
         location.reload();`
      );
      await wait(1200);

      // Enter the project group chat ("实操审计项目") and open top-right Group Info Sheet ("聊天信息")
      const step1 = await mRun(`(() => {
        const target = [...document.querySelectorAll('button')].find(
          el => el.textContent && el.textContent.includes('实操审计项目')
        );
        if (!target) return 'NOT_FOUND:' + document.body.innerText.slice(0, 300);
        target.click();
        return 'CLICKED';
      })()`);
      assert.equal(step1, 'CLICKED', `Mobile group click failed: ${step1}`);
      await wait(500);

      // Phase 3 Mobile check: verify approval card & steer bar render inside mobile group chat & round-trip via live HTTP!
      const mobChatText = await mRun('document.body.innerText');
      assert.match(mobChatText, /Codex 文件修改审批/);
      assert.match(mobChatText, /途中插话纠偏/);

      await mRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '允许本次');
        if (!btn) throw new Error('Missing mobile 允许本次 button');
        btn.click();
      })()`);
      await wait(350);
      assert.equal(org.listPendingInteractions({ groupId: group.id }).length, 0, 'Mobile approval should resolve interaction');

      await mRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('途中插话纠偏'));
        if (!btn) throw new Error('Missing mobile 途中插话纠偏 button');
        btn.click();
      })()`);
      await wait(150);
      await mRun(`(() => {
        const inp = document.querySelector('input[placeholder*="插话纠偏"]');
        if (!inp) throw new Error('Missing mobile steer input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, '手机端途中纠偏测试');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await wait(120);
      await mRun(`(() => {
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '注入');
        if (!btn) throw new Error('Missing mobile 注入 button');
        btn.click();
      })()`);
      await wait(350);
      assert.ok(steeredLog.some((s) => s.text === '手机端途中纠偏测试'), 'Mobile steer should hit GroupOrgManager');

      const step2 = await mRun(`(() => {
        const infoBtn = document.querySelector('button[title="聊天信息"], button[aria-label="聊天信息"]');
        if (!infoBtn) return 'NO_INFO_BTN:' + document.body.innerText.slice(0, 300);
        infoBtn.click();
        return 'OPENED';
      })()`);
      assert.equal(step2, 'OPENED', `Mobile info sheet open failed: ${step2}`);
      await wait(500);

      const mobBody = await mRun('document.body.innerText');
      assert.match(mobBody, /实操审计项目/);
      assert.match(mobBody, /团队编排工作流 \(1\)/);
      assert.match(mobBody, /群聊讨论模式（4 模式）/);
      assert.match(mobBody, /幕僚长工单账本/);
      assert.match(mobBody, /通用定时任务 \(1\)/);
      assert.match(mobBody, /桌面端实操巡检/);
      assert.match(mobBody, /引擎健康表/);

      // Trigger "试跑" from the REAL Mobile UI -> verifies live HTTP round-trip creates a new SQLite ticket!
      const beforeTickets = org.listTickets({ groupId: group.id }).length;
      const runInfo = await mRun(`(() => {
        const btns = [...document.querySelectorAll('button')].map(b => b.textContent.trim());
        const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '试跑');
        if (!btn) return { ok: false, btns: btns.slice(-25), schedText: document.body.innerText.slice(document.body.innerText.indexOf('通用定时任务')) };
        btn.click();
        return { ok: true };
      })()`);
      assert.equal(runInfo.ok, true, `Mobile 试跑 missing: ${JSON.stringify(runInfo)}`);
      await wait(500);
      const afterTickets = org.listTickets({ groupId: group.id });
      assert.equal(afterTickets.length, beforeTickets + 1, 'Expected Mobile 试跑 to create a new SQLite ticket');
      assert.match(afterTickets[0].title, /桌面端实操巡检/);
      assert.equal(mobErrors.length, 0, `Mobile console errors: ${mobErrors.join(' | ')}`);
      console.log('PASS Part 2: Mobile /m PWA + MobileGroupInfoSheet + TicketLedgerPanel + live schedule run-now -> Desktop SQLite');
      mobWin.destroy();
    } finally {
      server.stop();
      org.dispose();
      store.close();
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows Electron holds Local Storage/leveldb until process exit
      }
    }
  })
  .then(() => app.exit(0))
  .catch((err) => {
    console.error(err);
    app.exit(1);
  });
