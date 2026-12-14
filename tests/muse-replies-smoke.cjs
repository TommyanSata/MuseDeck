// Built-in Electron and synthetic pages only. No login, account data or model calls.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { buildMuseReadScript, buildMuseClickScript } = require('../dist-electron/museReadScript');
const { cleanMuseReply, matchMuseTitle } = require('../dist-electron/museReply');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-replies-'));
app.setPath('userData', temp);
app.disableHardwareAcceleration();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      show: false,
      width: 1440,
      height: 990,
      webPreferences: { backgroundThrottling: false },
    });
    const page = win.webContents;
    page.on('console-message', (_, level, msg) => {
      if (level > 1) console.log(msg);
    });
    const run = (s) => page.executeJavaScript(s);
    const read = async () => (await run(buildMuseReadScript(false))).messages;
    const icon = 'https://muse.ai/_next/static/immutable/media/markdown.hash.png';
    const real = { src: 'https://example.test/figure.png' };
    const toolbar = [{ id: 'reaction', label: '留下心情' }, { id: 'menu', label: '更多选项' }];
    const cached = { role: 'muse', text: '正文中提到更多选项', actions: toolbar };
    assert.equal(cleanMuseReply(cached).actions, undefined);
    assert.equal(cleanMuseReply(cached).text, cached.text);
    const legacy = cleanMuseReply({
      role: 'muse',
      text: '正文\n测试记录\nMD',
      images: [real, { src: '/api/v1/muse-media?url=' + encodeURIComponent(icon) }],
      mdCard: { title: '测试记录' },
    });
    assert.equal(legacy.text, '正文');
    assert.deepEqual(legacy.images, [real]);
    assert.equal(
      matchMuseTitle([{ title: '相似名称前十二个字符相同的文档一' }], '相似名称前十二个字符相同的文档二'),
      undefined
    );
    await win.loadFile(path.join(__dirname, 'fixtures', 'muse-replies.html'));
    const messages = await read();
    assert.ok(!messages.some((m) => m.time === '03:20'), 'Player duration leaked into the message time');
    assert.ok(!messages.some((m) => m.time?.includes('更新于')), 'File update time leaked into message time');
    await run(
      `const flat=document.createElement('article');flat.innerHTML='<p>保留说明</p>原始备忘录<br>MD<img src="/_next/static/immutable/media/markdown.hash.png">';document.querySelector('main').append(flat);true`
    );
    const flatMessages = (await read()).map(cleanMuseReply);
    assert.ok(
      flatMessages.some((m) => m.mdCard?.title === '原始备忘录' && m.text === '保留说明' && !m.images?.length)
    );
    await run(`flat.innerHTML='<p>选择格式</p><button>A 生成表格</button><button>B 暂不生成</button><div role="group"><button aria-label="留下心情" aria-pressed="false"></button><div role="button" aria-label="更多选项"></div></div>';true`);
    const question = (await read()).find((m) => m.text.includes('选择格式'));
    assert.deepEqual(question.actions.map((a) => a.label), ['A 生成表格', 'B 暂不生成']);
    await run(`flat.innerHTML='普通回复<button>留下心情</button><button>更多选项</button>';true`);
    const plain = (await read()).find((m) => m.text.includes('普通回复'));
    assert.equal(plain.text, '普通回复');
    assert.ok(!plain.actions?.length);
    await run('flat.remove()');
    console.log(
      messages.map((m) => [
        m.text.slice(0, 50),
        m.mdCard?.title,
        m.spaceCard?.title,
        m.podcastCard?.title,
        m.actions?.map((a) => a.label),
      ])
    );
    assert.deepEqual(
      messages.filter((m) => m.mdCard).map((m) => m.mdCard.title),
      ['实验记录表', '对照表']
    );
    assert.equal(messages.find((m) => m.spaceCard).spaceCard.title, '结果看板');
    assert.deepEqual(
      messages.flatMap((m) => m.images || []).map((im) => im.alt),
      ['实验图']
    );
    assert.equal(messages.find((m) => m.podcastCard).podcastCard.title, '周报讨论');
    assert.ok(messages.some((m) => m.text.includes('速览')));
    assert.ok(messages.some((m) => m.text.includes('| 项目 | 数量 |')));
    assert.ok(messages.some((m) => m.text.includes('普通说明\nMD')));
    assert.ok(messages.some((m) => m.text.includes('可用存储\n空间')));
    assert.deepEqual(
      messages.flatMap((m) => (m.spaceCard ? [m.spaceCard.title] : [])),
      ['结果看板']
    );
    assert.ok(
      messages.some(
        (m) => m.text.includes('存储单位') && m.text.includes('[表格链接](https://example.test/a%28b%29)')
      )
    );
    const references = messages.find((m) => m.text.includes('参考资料'));
    assert.ok(references.text.includes('[第七项](https://example.test/7)'));
    assert.ok(!references.text.includes('javascript:') && !references.links?.length);
    assert.ok(messages.some((m) => m.hasInteractiveCard && m.text.includes('互动演示')));
    const opts = messages
      .filter((m) => m.actions?.some((a) => ['radio', 'checkbox'].includes(a.kind)))
      .flatMap((m) => m.actions);
    assert.deepEqual(
      opts.map((a) => a.kind),
      ['checkbox', 'checkbox', 'checkbox', 'action', 'radio', 'radio']
    );
    assert.equal(opts[1].checked, true);
    assert.equal(opts[2].disabled, true);
    assert.equal((await run(buildMuseClickScript(opts[0].id))).ok, true);
    assert.equal((await run(buildMuseClickScript(opts[0].id))).ok, false);
    assert.equal((await run(buildMuseClickScript(opts[2].id))).ok, false);
    assert.equal((await read()).flatMap((m) => m.actions || [])[0].checked, true);
    assert.ok(!(await run('window.submitted')));
    assert.equal((await run(buildMuseClickScript(opts[3].id))).ok, true);
    assert.equal(await run('window.submitted'), true);
    assert.equal((await run(buildMuseClickScript(opts[5].id))).ok, true);
    assert.equal((await read()).flatMap((m) => m.actions || []).find((a) => a.label === '英文').checked, true);
    const root = path.resolve(__dirname, '..');
    require('esbuild').buildSync({
      bundle: true,
      jsx: 'automatic',
      outfile: path.join(temp, 'ui.js'),
      define: { 'process.env.NODE_ENV': '"production"' },
      stdin: {
        resolveDir: root,
        loader: 'tsx',
        contents: `
import {createRoot} from 'react-dom/client';
import {MuseChatView} from './src/components/MuseChatView';
import {TextQuestions,prepareTurn} from './src/components/MuseReplyView';
const root=createRoot(document.querySelector('#app'));
window.testTurn=prepareTurn;
window.render=(messages)=>{
 const list=async()=>[];
 window.captured=[];
 window.fmc={captureMuseMd:async x=>{window.captured.push(x.domId);return {ok:false}},captureMuseSpace:async x=>{window.captured.push(x.domId);return {ok:false}},listSpaces:list,listMdDocs:list,listPodcasts:list,getMuseActivity:async()=>null,onEvent:()=>()=>{},readMuseMessages:async()=>({messages}),hideEmbeddedViews:()=>{},museActions:async()=>({queue:[]}),clickMuseAction:async()=>({ok:false,message:'选项过期'})};
 root.render(<MuseChatView state={{muse:{},messages:[],projects:[],controlApi:{},settings:{}}} clis={[]} tunnelStatus={{}}/>)
};
window.choices=()=>root.render(<TextQuestions desktop questions={prepareTurn([{role:'muse',text:'可多选\\nA. 表格\\nB. 图片'}]).questions} send={s=>window.answer=s}/>);
`,
      },
    });
    const assets = path.join(root, 'dist/assets');
    fs.copyFileSync(
      path.join(
        assets,
        fs.readdirSync(assets).find((x) => x.endsWith('.css'))
      ),
      path.join(temp, 'style.css')
    );
    fs.writeFileSync(
      path.join(temp, 'ui.html'),
      '<meta charset="utf-8"><link rel="stylesheet" href="style.css"><div id="app" style="height:100vh"></div><script src="ui.js"></script>'
    );
    await win.loadFile(path.join(temp, 'ui.html'));
    // Exercise the real HTML audio element without playing user audio or contacting a service.
    const pcm = Buffer.alloc(16000 * 4);
    const header = Buffer.from(
      '524946460000000057415645666d74201000000001000100401f0000803e0000020010006461746100000000',
      'hex'
    );
    header.writeUInt32LE(pcm.length + 36, 4);
    header.writeUInt32LE(pcm.length, 40);
    const silence = 'data:audio/wav;base64,' + Buffer.concat([header, pcm]).toString('base64');
    const sample = messages.map((m) => ({
      ...m,
      images: undefined,
      podcastCard: m.podcastCard && { ...m.podcastCard, audioUrl: silence },
    }));
    sample.push(
      { role: 'muse', text: '缓存的普通回复', actions: toolbar },
      { role: 'muse', text: 'Rev #14 已更新' },
      { role: 'muse', text: '', mdCard: { id: 'after-system', title: '独立文档' } },
      { role: 'muse', text: '' },
      { role: 'muse', text: '', spaceCard: { id: 'after-empty', title: '独立空间' } },
      {
        role: 'muse',
        text: '我可以帮你整理这份实验记录。请确认下面两项。\n报告语言：A）中文 B）英文\n附带哪些资料？（多选）\nA、实验图表\nB、原始数据',
      }
    );
    await run('render(' + JSON.stringify(sample) + ')');
    await wait(1100);
    const body = await run('document.body.innerText');
    assert.ok(body.includes('缓存的普通回复'));
    assert.doesNotMatch(body, /留下心情|更多选项/);
    assert.ok(body.includes('在 Muse 网页中查看'));
    assert.equal(await run("document.querySelectorAll('[data-reply-attached]').length"), 4);
    assert.ok(await run("Array.from(document.querySelectorAll('button')).some(b=>b.innerText==='第七项')"));
    assert.equal(body.split('实验记录表').length, 2, body.slice(-300));
    assert.ok(body.includes('周报讨论') && body.includes('结果看板'));
    assert.equal(await run("document.querySelectorAll('[role=checkbox]').length"), 3);
    assert.ok(!body.includes('（多选）'));
    assert.equal(body.split('报告语言').length, 2);
    assert.ok(
      await run(
        `Math.abs(document.querySelector('[data-reply-questions]').getBoundingClientRect().left-document.querySelector('[data-reply-attached] > div').getBoundingClientRect().left)<1`
      )
    );
    if (process.env.FMC_PREVIEW_DIR) {
      await run("document.querySelector('.md-desk .flex-1.overflow-y-auto')?.scrollTo(0,0);true");
      await wait(500);
      await page.capturePage();
      await wait(300);
      fs.writeFileSync(
        path.join(process.env.FMC_PREVIEW_DIR, 'desktop-replies.png'),
        (await page.capturePage()).toPNG()
      );
      await run(`document.querySelector('[data-reply-questions]').scrollIntoView({block:'end'});
        document.querySelectorAll('[data-reply-questions] input').forEach((b,i)=>{if(i!==1)b.click()});true`);
      await wait(450);
      await page.capturePage();
      await wait(250);
      fs.writeFileSync(
        path.join(process.env.FMC_PREVIEW_DIR, 'desktop-choices.png'),
        (await page.capturePage()).toPNG()
      );
    }
    await run(
      `[...document.querySelectorAll('button')].filter(b=>['打开空间','阅读文档'].includes(b.innerText.trim())).forEach(b=>b.click());true`
    );
    assert.deepEqual(
      await run('window.captured'),
      sample.flatMap((m) => (m.mdCard ? [m.mdCard.id] : m.spaceCard ? [m.spaceCard.id] : []))
    );
    await page.executeJavaScript(`document.querySelector('button[title="播放播客"]').click()`, true);
    for (
      let i = 0;
      i < 40 && !(await run("Array.from(document.querySelectorAll('audio')).some(a=>a.currentTime>0)"));
      i++
    )
      await wait(100);
    assert.ok(await run(`Array.from(document.querySelectorAll('audio')).some(a=>!a.paused && a.currentTime>0)`));
    await run(`document.querySelector('button[title="暂停"]').click()`);
    await wait(100);
    assert.ok(await run(`Array.from(document.querySelectorAll('audio')).every(a=>a.paused)`));
    await run("document.querySelector('[role=checkbox]').click()");
    await wait(200);
    assert.ok(await run("document.body.innerText.includes('选项过期')"));
    assert.equal(
      await run("testTurn([{role:'muse',text:'请选择\\n- [ ] 图表\\n- [ ] 数据'}]).questions.length"),
      1
    );
    assert.equal(
      await run("testTurn([{role:'muse',text:'A. 1\\nB. 2'},{role:'user',text:'A'}]).questions.length"),
      0
    );
    const parse = (text) => run('testTurn(' + JSON.stringify([{ role: 'muse', text }]) + ')');
    for (const sep of ['、', ')', '）', '.']) {
      const parsed = await parse('选语言：A' + sep + ' 中文；B' + sep + ' 英文');
      assert.deepEqual(parsed.body, ['选语言：']);
      assert.equal(parsed.questions.length, 1);
      assert.equal(parsed.questions[0].multiple, false);
    }
    const mixed = await parse(
      '单选：A、排版 B、配色\n材料（多选）\nA. 数据\nB. 图片\n选一项（单选）\nA）短\nB）长\n请选择\n- [ ] 附录\n- [ ] 表格\n```\nA. 留下 B. 代码\n```'
    );
    assert.deepEqual(
      mixed.questions.map((q) => q.multiple),
      [false, true, false, true]
    );
    assert.ok(mixed.body[0].includes('A. 留下 B. 代码') && !mixed.body[0].includes('配色'));
    assert.equal((await parse('```js\nA. example B. sample')).questions.length, 0);
    await run('choices()');
    await wait(100);
    await run("document.querySelectorAll('input[type=checkbox]').forEach(b=>b.click())");
    await wait(100);
    assert.ok(!(await run('window.answer')));
    await run(
      "document.querySelector('input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,isComposing:true,bubbles:true}))"
    );
    assert.ok(!(await run('window.answer')));
    await run(
      "document.querySelector('input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}))"
    );
    assert.match(await run('window.answer'), /表格.*图片/);
    await run("window.answer='';document.querySelector('button').click()");
    assert.match(await run('window.answer'), /表格.*图片/);
    console.log(
      'PASS Muse DOM extraction, card scope, media, native inputs, stale controls, desktop chat and multi-select'
    );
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
