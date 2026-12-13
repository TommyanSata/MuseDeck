// Run after npm run build. Only fixture data, no model calls or network.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const assert = require('node:assert/strict');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'staffing-ui-'));
app.setPath('userData', dir);
app.disableHardwareAcceleration();
app
  .whenReady()
  .then(async () => {
    const root = path.resolve(__dirname, '..');
    const esbuild = require('esbuild');
    esbuild.buildSync({
      bundle: true,
      jsx: 'automatic',
      outfile: path.join(dir, 'ui.js'),
      define: { 'process.env.NODE_ENV': '"production"' },
      stdin: {
        loader: 'tsx',
        resolveDir: root,
        contents: `
    import {MuseActions} from './src/components/MuseActions';
    import {createRef} from 'react';
    import {createRoot} from 'react-dom/client';
    import {DepartmentModal} from './src/components/DepartmentModal';
    import {GroupChatView} from './src/components/GroupChatView';
    const cli={id:'codex',name:'Codex',installed:true,models:['builtin'],config:{enabled:true,defaultModel:'model-a',allowedModels:['model-a','model-b']}};
    const members=[{kind:'muse',id:'muse',nickname:'Muse 总管'},...['林晨','周岚','叶青'].map((nickname,i)=>({
      nickname,id:'employee'+i,status:'idle',kind:'cli',cliId:'codex',model:'model-a',departmentId:'D',isDepartmentLead:i===0,
      teamName:i?'文献调研组':'',isTeamLead:i===1,persona:'整理并复核文献证据'}))];
    const group={id:'G',kind:'project',name:'研究方案',projectId:'P',memberIds:members.map(m=>m.id)};
    const state={orgMembers:members,orgDepartments:[{id:'D',name:'科研写作部'}],orgGroups:[group],projects:[{id:'P',name:'科研项目'}],muse:{},userProfile:{profession:'研究员'},messages:[],cliConfigs:{codex:cli.config}};
    window.fmc={getBenchmarks:async()=>({digest:'model-b 写作 文献检索',sources:[]}),getProjectBrain:async()=>null,detectProjectExternalDelta:async()=>null};
    const root=createRoot(document.querySelector('main'));
    const actions=createRef();
    window.command=(s)=>actions.current.route(s);
    window.actions=(settings)=>root.render(<MuseActions ref={actions} settings={settings} request={window.callAction} openGroup={()=>{}}/>);
    window.render=()=>root.render(<GroupChatView state={state} groupId="G" clis={[cli]}/>);
    window.fmc.orgAddMemberToGroup=async (_,fields)=>{window.selectedPost=fields;return {member:{id:'new'},state}};
    window.fmc.orgUpdateMember=async (_,fields)=>{window.selectedTeam=fields.teamName;return {state}};
    root.render(<DepartmentModal state={state} open clis={[cli]} onStateChange={()=>{}}/>);
  `,
      },
    });
    const assets = path.join(root, 'dist/assets');
    fs.copyFileSync(
      path.join(
        assets,
        fs.readdirSync(assets).find((f) => f.endsWith('.css'))
      ),
      path.join(dir, 'style.css')
    );
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      '<meta charset="utf-8"><link rel="stylesheet" href="style.css"><main style="height:100vh;display:flex;flex-direction:column"></main><script src="ui.js"></script>'
    );
    const { FmcStore } = require('../dist-electron/store');
    const { GroupOrgManager } = require('../dist-electron/groupOrgManager');
    const { MuseActions } = require('../dist-electron/museActions');
    const store = new FmcStore();
    const org = new GroupOrgManager({ store, runner: {}, onStateChanged: () => {} });
    const service = new MuseActions(
      store,
      org,
      async () => [],
      () => ({ sources: [], digest: '' }),
      () => {}
    );
    require('electron').ipcMain.handle('fixture:action', (_, r) => service.request('fixture', r));
    const preload = path.join(dir, 'preload.cjs');
    fs.writeFileSync(
      preload,
      "const {ipcRenderer,contextBridge}=require('electron');contextBridge.exposeInMainWorld('callAction',r=>ipcRenderer.invoke('fixture:action',r))"
    );
    const win = new BrowserWindow({
      show: false,
      width: 1366,
      height: 880,
      webPreferences: { preload, backgroundThrottling: false },
    });
    const page = win.webContents;
    page.on('console-message', (_e, _level, msg) => console.log(msg));
    await win.loadFile(path.join(dir, 'index.html'));
    const run = (js) => page.executeJavaScript(js);
    const wait = () => new Promise((r) => setTimeout(r, 250));
    const click = async (label) => {
      await run(
        `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`
      );
      await wait();
    };
    const capture = async (name) => {
      if (process.env.FMC_PREVIEW_DIR)
        fs.writeFileSync(
          path.join(process.env.FMC_PREVIEW_DIR, name + '.png'),
          (await page.capturePage()).toPNG()
        );
    };
    await wait();
    assert.match(await run('document.body.innerText'), /科研写作部/);
    await capture('directory');
    await run(`window.confirm=()=>true;
      window.fmc.sendMuseChat=async text=>{
        const token=text.match(/PLAN[a-f0-9]{8}/)[0];
        window.reply=token+JSON.stringify([{department:'科研写作部',team:'方法审查组',nickname:'方法复核员',cliId:'codex',model:'model-b',persona:'核查对照实验',reason:'审查能力'}])+token;
        return {ok:true}
      };
      window.fmc.readMuseMessages=async()=>({messages:[{role:'muse',text:window.reply}]});true`);
    await click('请 Muse 规划');
    await new Promise((r) => setTimeout(r, 2200));
    assert.match(await run('document.body.innerText'), /方法审查组/);
    await click('选择主责岗位');
    assert.match(await run('document.body.innerText'), /确认创建 · 1/);
    await click('确认创建 · 1');
    assert.equal(await run('window.selectedPost.model'), 'model-b');
    assert.equal(await run('window.selectedTeam'), '方法审查组');
    await click('新增岗位');
    assert.deepEqual(await run('Array.from(document.querySelectorAll("select")[2].options,o=>o.value)'), [
      'model-a',
      'model-b',
    ]);
    await run('window.render()');
    await wait();
    await click('组员 1');
    await capture('project');
    await run(`document.querySelector('button[title="在群内提及"]').click()`);
    await wait();
    assert.match(await run('document.querySelector("textarea").value'), /@Muse/);
    assert.equal(await run('document.body.innerText.includes("成员快捷私聊")'), false);
    await click('拉员工进群');
    assert.deepEqual(
      await run(
        'Array.from([...document.querySelectorAll("select")].find(s=>s.value==="model-a").options,o=>o.value)'
      ),
      ['model-a', 'model-b']
    );
    await capture('invite');
    console.log('PASS departments, nested team, private chat separation and CLI model picker');
    await run('window.actions(false)');
    await wait();
    assert.equal(await run("window.command('帮我建立一个科研写作部')"), true);
    await wait();
    assert.equal(await run("document.querySelector('input').value"), '科研写作部');
    await click('预览并核对');
    await click('确认执行');
    assert.match(await run('document.body.innerText'), /部门已创建/);
    assert.ok(store.getState().orgDepartments.some((d) => d.name === '科研写作部'));
    await run("window.command('怎么导入 Codex 项目')");
    await wait();
    assert.match(await run('document.body.innerText'), /需要我帮你办理/);
    await run("document.querySelector('[aria-label=收起操作卡]').click();window.actions(true)");
    win.setContentSize(390, 810);
    await wait();
    assert.equal(await run('document.documentElement.scrollWidth<=innerWidth'), true);
    await capture('mobile-settings');
    await click('协作与预算');
    await capture('mobile-workflow');
    await run(
      "document.querySelector('select').value='habit';document.querySelector('select').dispatchEvent(new Event('change',{bubbles:true}))"
    );
    await wait();
    await click('预览并核对');
    await click('确认执行');
    assert.equal(store.getState().orgDecisionMode, 'habit');
    console.log('PASS Muse chat and phone-sized settings, previews and approvals');
    win.destroy();
  })
  .then(
    () => app.exit(0),
    (e) => {
      console.error(e);
      app.exit(1);
    }
  );
setTimeout(() => app.exit(2), 30000).unref();
