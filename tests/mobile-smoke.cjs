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
        if (url.endsWith('/mobile/actions')) {
          const result=await window.handleAction(JSON.parse(opts.body));
          return new Response(JSON.stringify({...result,ok:!result.error}));
        }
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
    assert.equal(await run("document.documentElement.dataset.theme"), 'dark');
    await wait(100);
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
