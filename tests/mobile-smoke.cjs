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
    webPreferences: { partition: 'test-' + width, backgroundThrottling: false } });
  const page = win.webContents;
  const run = js => page.executeJavaScript(js);
  try {
    await win.loadFile(path.join(__dirname, '../dist/mobile.html'));
    await run(`localStorage.setItem('musedeck:mobile:token','fixture')`);
    await win.loadFile(path.join(__dirname, '../dist/mobile.html'));
    await run(`
      window.requests = [];
      window.fetch = async (url, opts) => {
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
    await run("clickText('深色')");
    assert.equal(await run("document.documentElement.dataset.theme"), 'dark');
    await wait(100);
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
  await exercise(360, 800);
  await exercise(393, 852);
}).then(() => app.exit(0), e => { console.error(e); app.exit(1); });
setTimeout(() => app.exit(2), 90000).unref();
