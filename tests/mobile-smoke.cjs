// Run the built mobile bundle with an isolated Electron profile and mock transport.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-ui-'));
app.setPath('userData', temp);
app.disableHardwareAcceleration();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function exercise(width, height) {
  const win = new BrowserWindow({ width, height, useContentSize: true, show: false,
    webPreferences: { preload:path.join(temp,'test-preload.cjs'), partition: 'test-' + width, backgroundThrottling: false } });
  const page = win.webContents;
  const run = js => page.executeJavaScript(js);
  try {
    await win.loadFile(path.join(__dirname, '../dist/mobile.html'));
    await run(`localStorage.setItem('musedeck:mobile:token','fixture')`);
    await win.loadFile(path.join(__dirname, '../dist/mobile.html'));
    await run(`
      window.requests = [];
      window.fetch = async (url, opts) => {
        if(url.endsWith('/org/cloud-team'))return new Response(JSON.stringify({ok:true,roles:[{index:0,focus:'逐项核实文献'}]}));
        if (url.endsWith('/org/propose')) {
          window.proposalText=JSON.parse(opts.body).taskPrompt;
          return new Response(JSON.stringify({ok:true,pendingMuseProposal:{
            proposalId:'test-1',targetGroupName:'焊接调研',groupAction:'create_new',taskPrompt:proposalText,dailyTime:'14:00',
            members:[{tempId:'r',nickname:'调研员',cliId:'codex',model:'fixture',reasoningEffort:'medium'}]}}));
        }
        if (url.endsWith('/org/cancel-proposal')) return new Response(JSON.stringify({ok:true,pendingMuseProposal:null}));
        if (url.endsWith('/mobile/actions')) {
          const result=await window.handleAction(JSON.parse(opts.body));
          return new Response(JSON.stringify({...result,ok:!result.error}));
        }
        if (url.includes('/mobile/bootstrap') && window.richMessages)
          return new Response(JSON.stringify({ok:true,messages:window.richMessages}));
        if (url.endsWith('/chat/action')) return new Response(JSON.stringify({ok:false,message:'选项已过期'}));
        if (url.endsWith('/chat/send')) {
          requests.push(JSON.parse(opts.body));
          if (requests.length === 1) throw new TypeError('offline');
          await new Promise(r => setTimeout(r, 300));
        }
        return new Response(JSON.stringify({ok:true}));
      };
      window.clickText = label => Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === label).click();
      window.input = value => {
        const el = document.querySelector('textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      window.send = () => document.querySelector('button[aria-label="发送"]').click();
      true;
    `);
    await wait(300);
    await run("clickText('Muse')");
    await wait(100);
    const capture = async name => {
      if (!process.env.FMC_PREVIEW_DIR || width!==393) return;
      await wait(1800);
      // A hidden Electron window can retain the previous frame until a copy is requested.
      await page.capturePage(undefined,{stayHidden:true,stayAwake:true});
      page.invalidate();
      await wait(350);
      fs.writeFileSync(path.join(process.env.FMC_PREVIEW_DIR, name+'.png'), (await page.capturePage()).toPNG());
    };
    const task='帮我新建一个项目群，调研焊接，每天下午两点发报告';
    await run("input('"+task+"')");
    await wait(100);
    // Q14=B: explicit '一键建群组队' opens local proposal card (draft stays until confirmed)
    for (const go of ["clickText('一键建群组队')"]) {
      await run(go);
      await wait(180);
      assert.equal(await run('window.proposalText'),task);
      assert.equal(await run("document.querySelector('textarea').value"),task);
      assert.equal(await run("document.querySelector('input[type=time]').value"),'14:00');
      assert.ok(await run("document.body.innerText.includes('本地推荐')"));
      await run("clickText('请云端 Muse 选人并分工')");
      await wait(110);
      assert.ok(await run("document.body.innerText.includes('逐项核实文献')"));
      await run("clickText('采用这份分工')");
      await wait(90);
      assert.ok(await run("document.body.innerText.includes('已采用云端分工')"));
      await run("Array.from(document.querySelectorAll('label')).find(l=>l.innerText.includes('开启 Muse 项目督办')).click()");
      await wait(90);
      assert.ok(await run("document.body.innerText.includes('允许云端 Muse 整理本群') && document.body.innerText.includes('测试模型')"));
      await run("clickText('我自己选')");
      await wait(80);
      assert.ok(!(await run("document.body.innerText.includes('测试模型')")));
      await run("document.querySelector('[aria-label=关闭建议卡]').click()");
      await wait(120);
      assert.equal(await run("localStorage.getItem('musedeck:mobile:draft')"),task);
    }
    await run("input('帮我建一个科研写作部')");
    await wait(100);
    await run("send()");
    await wait(200);
    assert.equal(await run('requests.length'),0);
    await run("clickText('预览并核对')");
    await wait(220);
    await capture('phone-muse');
    await run("clickText('取消操作')");
    await wait(150);
    assert.ok(await run("document.body.innerText.includes('已取消，未执行')"));
    await run("document.querySelector('[aria-label=收起操作卡]').click()");
    await wait(120);
    await run(`
      window.richMessages=[
        {role:'muse',text:'下面是这次整理的资料。\\n实验记录表\\nMD',mdCard:{id:'doc1',title:'实验记录表'},images:[{src:'https://muse.ai/_next/static/immutable/media/markdown.hash.png'}]},
        {role:'muse',text:'',hasInteractiveCard:true,spaceCard:{id:'s',title:'实验数据看板'}},
        {role:'muse',text:'',podcastCard:{id:'pod',title:'本周研究速览',durationText:'03:20'}},
        {role:'muse',text:'要分享哪些内容？',actions:[{id:'a',kind:'checkbox',label:'数据图表',checked:true},{id:'b',kind:'checkbox',label:'实验方法',checked:false},{id:'c',kind:'action',label:'提交'},
          {id:'d',kind:'action',label:'留下心情'},{id:'e',kind:'action',label:'更多选项'}]}
      ];
      document.querySelector('[aria-label=刷新同步]').click();true`);
    await wait(600);
    const rich=await run('document.body.innerText');
    assert.doesNotMatch(rich, /留下心情|更多选项/);
    assert.ok(rich.includes('提交') && rich.includes('实验方法'));
    assert.ok(!rich.includes('在 Muse 网页中查看'));
    assert.equal(rich.split('实验记录表').length,2);
    assert.ok(rich.includes('实验数据看板')&&rich.includes('本周研究速览'));
    assert.equal(await run("document.querySelectorAll('img[src*=markdown]').length"),0);
    assert.ok(await run('document.documentElement.scrollWidth<=window.innerWidth'));
    assert.equal(await run("document.querySelectorAll('[data-reply-attached]').length"),2);
    assert.equal(await run("document.querySelectorAll('[data-reply-attached] .md-mobile-avatar,[data-reply-attached] .rotate-45').length"),0);
    await capture('phone-replies');
    await run("document.querySelector('[role=checkbox]').click()");
    await wait(250);
    assert.ok(await run("document.body.innerText.includes('选项已过期')"));
    assert.equal(await run("requests.length"),0);
    await run(`window.richMessages=[{role:'muse',text:'互动演示',hasInteractiveCard:true},
      {role:'muse',text:'请确认实验记录的整理方式。\\n报告样式：A）普通 B）精简\\n附带哪些资料？（多选）\\nA、原始数据\\nB、实验图片'}];
      document.querySelector('[aria-label=刷新同步]').click()`);
    await wait(500);
    assert.equal(await run("document.querySelectorAll('[data-reply-questions] input[type=radio]').length"),2);
    assert.equal(await run("document.querySelectorAll('[data-reply-questions] input[type=checkbox]').length"),2);
    assert.equal(await run("document.body.innerText.split('精简').length"),2);
    assert.ok(await run("document.querySelector('a[href^=\"https://muse.ai\"]')?.innerText.includes('在 Muse 网页中查看')"));
    assert.ok(await run('document.documentElement.scrollWidth<=window.innerWidth'));
    assert.ok(await run(`Math.abs(document.querySelector('[data-reply-questions]').getBoundingClientRect().left-document.querySelector('.rotate-45').parentElement.getBoundingClientRect().left)<1`));
    await run(`document.querySelectorAll('[data-reply-questions] input').forEach((b,i)=>{if(i!==0)b.click()});true`);
    await capture('phone-choices');
    assert.equal(await run("requests.length"),0);
    await run("window.richMessages=[]; document.querySelector('[aria-label=刷新同步]').click()");
    await wait(180);
    await run("input('弱网草稿')");
    await wait(50);
    await run('send()');
    await wait(100);
    const value = () => run("document.querySelector('textarea').value");
    assert.equal(await value(), '弱网草稿');
    await run('send()');
    await wait(60);
    await run("input('新草稿')");
    await wait(400);
    assert.equal(await value(), '新草稿');
    const ids = await run('requests.map(r => r.requestId)');
    assert.ok(ids[0] && ids[0] === ids[1]);
    await run('send()');
    await wait(450);
    assert.equal(await value(), '');
    // Q14=B: sending a project-creation sentence directly goes to cloud /chat/send instead of silent local interception
    await run("window.proposalText=''; input('帮我新建一个项目群，研究焊接');");
    await wait(60);
    await run('send()');
    await wait(450);
    assert.equal(await run('window.proposalText'), '');
    assert.equal(await run('requests[requests.length-1].text'), '帮我新建一个项目群，研究焊接');
    await run("input('退出前草稿')");
    await wait(60);
    await run("document.querySelectorAll('nav button')[2].click()");
    await wait(120);
    await run("clickText('异常')");
    assert.ok(await run("document.body.innerText.includes('任务概览')"));
    await run("document.querySelectorAll('nav button')[3].click()");
    await wait(120);
    await run("clickText('空间')");
    await wait(120);
    assert.ok(await run("document.body.innerText.includes('交互式 HTML 空间')"));
    await run("clickText('我的')");
    await wait(100);
    await capture('phone-admin');
    await run("clickText('通知与自动化')");
    await wait(150);
    assert.ok(await run("document.body.innerText.includes('每日更新模型评测')"));
    await run("clickText('深色')");
    await wait(120);
    assert.equal(await run("document.documentElement.dataset.theme"), 'dark');
    await capture('phone-notifications');
    await run("clickText('退出登录（重新配对）')");
    await wait(100);
    assert.equal(await run("localStorage.getItem('musedeck:mobile:draft')"), null);
    assert.equal(await run("localStorage.getItem('musedeck:mobile:token')"), null);
    console.log('PASS mobile transport and logout', width, height);
  } finally { win.destroy(); }
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const { MessageHistory } = require('../dist-electron/messageHistory');
  const history = new MessageHistory(temp, { projects: [], messages: [] }, () => '');
  history.put({ id: 'test', projectId: 'fixture', content: '中文' });
  assert.equal(history.page('fixture').items[0].content, '中文');
  history.close();
  console.log('PASS Electron SQLite');
  const { FmcStore } = require('../dist-electron/store');
  const { GroupOrgManager } = require('../dist-electron/groupOrgManager');
  const { MuseActions } = require('../dist-electron/museActions');
  const store=new FmcStore();
  const org=new GroupOrgManager({store,runner:{},onStateChanged:()=>{}});
  const actions=new MuseActions(store,org,async()=>[],()=>({digest:'',sources:[]}),()=>{});
  fs.writeFileSync(path.join(temp,'test-preload.cjs'), "const {ipcRenderer,contextBridge}=require('electron');contextBridge.exposeInMainWorld('handleAction',r=>ipcRenderer.invoke('test:actions',r))");
  require('electron').ipcMain.handle('test:actions',(_,r)=>actions.request('mobile:test',r));
  await exercise(360, 800);
  await exercise(393, 852);
}).then(() => app.exit(0), e => { console.error(e); app.exit(1); });
setTimeout(() => app.exit(2), 90000).unref();
