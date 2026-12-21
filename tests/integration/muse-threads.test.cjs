const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  MAIN_THREAD_ID,
  SYSTEM_THREAD_ID,
  DEFAULT_PROJECT_GROUP_ID,
  MAX_MESSAGES_PER_THREAD,
  projectThreadId,
  parseProjectGroupId,
  isValidThreadId,
  normalizeMuseThreadUrl,
  buildMergedHandshakeMessage,
  classifyMuseSystemMessage,
  MUSE_SIDE_CHAT_SCRIPTS,
  MuseThreadManager
} = require('../../dist-electron/museThreads');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-threads-test-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function makeManager(name, opts = {}) {
  const dir = opts.dir || path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const museCfg = opts.museCfg || { webUrl: 'https://muse.ai', autoBriefSynced: false, threads: {} };
  const groupEvents = [];
  const runtimeEvents = [];
  const logEvents = [];
  const msgEvents = [];
  const mgr = new MuseThreadManager({
    userDataDir: dir,
    allowLocalhost: Boolean(opts.allowLocalhost),
    getMuseConfig: () => museCfg,
    updateMuseConfig: (mutator) => mutator(museCfg),
    onGroupThreadChanged: (gid, tid, wanted) => groupEvents.push({ gid, tid, wanted }),
    onRuntimeStatusChanged: (st) => runtimeEvents.push(st),
    onLogsChanged: (logs, unread) => logEvents.push({ count: logs.length, unread }),
    onMessagesChanged: (tid, msgs) => msgEvents.push({ tid, count: msgs.length })
  });
  mgr.init();
  return { mgr, dir, museCfg, groupEvents, runtimeEvents, logEvents, msgEvents };
}

test('URL 规范化与支线 ID 校验拒绝非法域名、脚本协议及主对话/新建页', () => {
  assert.equal(projectThreadId(DEFAULT_PROJECT_GROUP_ID), MAIN_THREAD_ID);
  assert.equal(projectThreadId('ogrp-alpha'), 'proj:ogrp-alpha');
  assert.equal(parseProjectGroupId('proj:ogrp-alpha'), 'ogrp-alpha');
  assert.equal(parseProjectGroupId('main'), undefined);
  assert.ok(isValidThreadId('main'));
  assert.ok(isValidThreadId('system'));
  assert.ok(isValidThreadId('proj:ogrp-proj_1.a'));
  assert.ok(!isValidThreadId('proj:../escape'));
  assert.ok(!isValidThreadId('other'));

  assert.equal(normalizeMuseThreadUrl('').ok, false);
  assert.equal(normalizeMuseThreadUrl('javascript:alert(1)').ok, false);
  assert.equal(normalizeMuseThreadUrl('https://evil.example/thread/1').ok, false);
  assert.equal(normalizeMuseThreadUrl('http://muse.ai/thread/1').ok, false);
  assert.equal(normalizeMuseThreadUrl('http://127.0.0.1:8080/thread/1').ok, false);
  assert.equal(normalizeMuseThreadUrl('http://127.0.0.1:8080/thread/1', { allowLocalhost: true }).ok, true);

  assert.equal(normalizeMuseThreadUrl('https://muse.ai/', { requireSubPath: true }).ok, false);
  assert.equal(normalizeMuseThreadUrl('https://muse.ai/new', { requireSubPath: true }).ok, false);
  assert.equal(normalizeMuseThreadUrl('https://muse.ai/thread/new', { requireSubPath: true }).ok, false);

  const okA = normalizeMuseThreadUrl('https://www.muse.ai/thread/abc123/', { requireSubPath: true });
  assert.equal(okA.ok, true);
  assert.equal(okA.url, 'https://muse.ai/thread/abc123');
  assert.equal(okA.key, 'muse.ai/thread/abc123');

  const okB = normalizeMuseThreadUrl('https://muse.meta.ai/thread/xyz', { requireSubPath: true });
  assert.equal(okB.ok, true);
  assert.equal(okB.key, 'muse.meta.ai/thread/xyz');
});

test('唯一绑定校验：拒绝重复绑定同一支线或绑定主对话重定向地址，解绑仅删本地', () => {
  const { mgr, groupEvents } = makeManager('unique-bind');
  mgr.recordMainResolvedUrl('https://muse.ai/thread/main-root');

  const mainAttempt = mgr.bindThread('proj:g1', 'https://muse.ai/thread/main-root', {
    kind: 'project',
    groupId: 'g1',
    title: '项目一'
  });
  assert.equal(mainAttempt.ok, false);

  const b1 = mgr.bindThread('proj:g1', 'https://muse.ai/thread/side-1?foo=1', {
    kind: 'project',
    groupId: 'g1',
    title: '项目一'
  });
  assert.equal(b1.ok, true);
  assert.equal(mgr.resolveTargetThreadForGroup('g1').threadId, 'proj:g1');
  assert.equal(mgr.resolveTargetThreadForGroup('g1').isBound, true);

  const dup = mgr.bindThread('proj:g2', 'https://www.muse.ai/thread/SIDE-1/', {
    kind: 'project',
    groupId: 'g2',
    title: '项目二'
  });
  assert.equal(dup.ok, false);

  const unbound = mgr.resolveTargetThreadForGroup('g2');
  assert.equal(unbound.threadId, MAIN_THREAD_ID);
  assert.equal(unbound.isBound, false);
  assert.equal(unbound.fallbackToMain, true);

  assert.equal(mgr.unbindGroup(DEFAULT_PROJECT_GROUP_ID), false);
  assert.equal(mgr.unbindGroup('g1'), true);
  assert.equal(mgr.getBinding('proj:g1'), undefined);
  assert.equal(groupEvents[groupEvents.length - 1].tid, undefined);
  mgr.dispose();
});

test('旧历史无损迁移到 main.json，分线程 120 条隔离持久化，转发标记跨重启保留', () => {
  const dir = path.join(root, 'migrate');
  fs.mkdirSync(dir, { recursive: true });
  const legacy = [
    { role: 'user', text: '旧对话第一句' },
    { role: 'muse', text: '旧回复包含待转发内容' }
  ];
  fs.writeFileSync(path.join(dir, 'muse-chat-history.json'), JSON.stringify(legacy), 'utf8');

  const first = makeManager('migrate-1', { dir });
  assert.equal(first.mgr.getHistory(MAIN_THREAD_ID).length, 2);
  assert.ok(fs.existsSync(path.join(dir, 'muse-threads', 'main.json')));

  const many = Array.from({ length: 140 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'muse', text: `msg-${i}` }));
  first.mgr.setHistory('proj:g-big', many, true);
  assert.equal(first.mgr.getHistory('proj:g-big').length, MAX_MESSAGES_PER_THREAD);
  assert.equal(first.mgr.getHistory('proj:g-big')[0].text, 'msg-20');
  assert.equal(first.mgr.getHistory(MAIN_THREAD_ID).length, 2);

  first.mgr.markMessageForwarded({ role: 'muse', text: '旧回复包含待转发内容' }, 'g-big', '大项目');
  first.mgr.dispose();

  const second = makeManager('migrate-2', { dir, museCfg: first.museCfg });
  const mainMsgs = second.mgr.getHistory(MAIN_THREAD_ID);
  assert.equal(mainMsgs[1].forwardedTo?.groupName, '大项目');
  const freshMarked = second.mgr.applyForwardedMarker({ role: 'muse', text: '旧回复包含待转发内容' });
  assert.equal(freshMarked.forwardedTo?.groupId, 'g-big');
  assert.equal(second.mgr.getHistory('proj:g-big').length, MAX_MESSAGES_PER_THREAD);
  second.mgr.dispose();
});

test('URL 漂移检测与归位清除、未读隔离（系统频道默认静默）', () => {
  const { mgr } = makeManager('drift');
  mgr.bindThread('proj:g1', 'https://muse.ai/thread/t1', { kind: 'project', groupId: 'g1', title: 'P1' });
  mgr.bindThread(SYSTEM_THREAD_ID, 'https://muse.ai/thread/sys', { kind: 'system', title: '系统运维' });

  mgr.setActiveWebViewThread('proj:g1');
  mgr.setObservedUrl('https://muse.ai/thread/t1');
  assert.equal(mgr.getUrlDrift(), null);

  mgr.setObservedUrl('https://muse.ai/thread/unknown-99');
  const drift = mgr.getUrlDrift();
  assert.ok(drift);
  assert.equal(drift.expectedThreadId, 'proj:g1');
  assert.equal(drift.matchedThreadId, null);

  mgr.setObservedUrl('https://muse.ai/thread/sys');
  assert.equal(mgr.getUrlDrift()?.matchedThreadId, SYSTEM_THREAD_ID);

  mgr.setObservedUrl('https://muse.ai/thread/t1');
  assert.equal(mgr.getUrlDrift(), null);

  mgr.incrementUnread('proj:g1', '新进展');
  mgr.incrementUnread(SYSTEM_THREAD_ID, '静默消息');
  assert.equal(mgr.getBinding('proj:g1')?.unreadCount, 1);
  assert.equal(mgr.getBinding(SYSTEM_THREAD_ID)?.unreadCount || 0, 0);
  mgr.setFocusedThread('proj:g1');
  assert.equal(mgr.getBinding('proj:g1')?.unreadCount, 0);
  mgr.dispose();
});

test('FIFO 互斥队列严格串行化且异常不阻塞后续任务', async () => {
  const { mgr } = makeManager('mutex');
  const order = [];
  let active = 0;
  let maxActive = 0;

  const task = (id, delay, fail = false) =>
    mgr.runExclusive(id, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push(`start:${id}`);
      await new Promise((r) => setTimeout(r, delay));
      order.push(`end:${id}`);
      active -= 1;
      if (fail) throw new Error(`boom:${id}`);
      return id;
    });

  const p1 = task('a', 30);
  const p2 = task('b', 10, true).catch((e) => e.message);
  const p3 = task('c', 5);
  const results = await Promise.all([p1, p2, p3]);
  assert.deepEqual(results, ['a', 'boom:b', 'c']);
  assert.equal(maxActive, 1);
  assert.deepEqual(order, ['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
  mgr.dispose();
});

test('网页视图可见时暂停后台切页并排队，隐藏或手动立即执行后放行', async () => {
  const { mgr } = makeManager('webview-guard');
  mgr.setActiveWebViewThread(MAIN_THREAD_ID);
  mgr.setWebViewVisible(true);

  let released = false;
  const waiter = mgr.waitIfWebViewProtected('proj:g1', '发送项目消息').then(() => {
    released = true;
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(released, false);
  assert.equal(mgr.getRuntimeStatus().pendingSwitchCount, 1);

  mgr.flushWebViewSwitchWaiters();
  await waiter;
  assert.equal(released, true);
  assert.equal(mgr.getRuntimeStatus().pendingSwitchCount, 0);

  let released2 = false;
  const waiter2 = mgr.waitIfWebViewProtected('proj:g2', '后台巡检').then(() => {
    released2 = true;
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(released2, false);
  mgr.setWebViewVisible(false);
  await waiter2;
  assert.equal(released2, true);
  mgr.dispose();
});

test('8 秒轮询跳过当前焦点线程与网页可见状态，按最久未查顺序轮转', () => {
  const { mgr } = makeManager('rr');
  mgr.setFocusedThread(MAIN_THREAD_ID);
  mgr.markWaitingReply(MAIN_THREAD_ID, 1000);
  mgr.markWaitingReply('proj:g1', 1000);
  mgr.markWaitingReply('proj:g2', 2000);

  assert.equal(mgr.pickNextRoundRobinThread(5000, 8000), null);
  assert.equal(mgr.pickNextRoundRobinThread(9000, 8000), 'proj:g1');
  assert.equal(mgr.pickNextRoundRobinThread(10000, 8000), 'proj:g2');

  mgr.setWebViewVisible(true);
  assert.equal(mgr.pickNextRoundRobinThread(20000, 8000), null);
  mgr.setWebViewVisible(false);
  assert.equal(mgr.pickNextRoundRobinThread(20000, 8000), 'proj:g1');
  mgr.dispose();
});

test('按线程懒同步签名与合并交接握手消息包含项目归属锚点', () => {
  const { mgr } = makeManager('sync');
  mgr.bindThread('proj:g1', 'https://muse.ai/thread/t1', { kind: 'project', groupId: 'g1', title: '焊接' });
  mgr.bindThread('proj:g2', 'https://muse.ai/thread/t2', { kind: 'project', groupId: 'g2', title: '英语' });

  const sig1 = 'https://a.ts.net|tok1';
  const sig2 = 'https://b.ts.net|tok2';
  assert.equal(mgr.needsSync('proj:g1', sig1), true);
  assert.equal(mgr.needsSync('proj:g2', sig1), true);
  mgr.markSynced('proj:g1', sig1, 'hash1', 5, true);
  assert.equal(mgr.needsSync('proj:g1', sig1), false);
  assert.equal(mgr.needsSync('proj:g2', sig1), true);
  assert.equal(mgr.needsSync('proj:g1', sig2), true);

  const merged = buildMergedHandshakeMessage({
    threadKind: 'project',
    briefRevision: 5,
    briefBody: 'BODY',
    groupName: '焊接',
    groupId: 'g1',
    description: '激光焊接研究',
    brainSummary: '核心目标摘要',
    includeKickoff: true
  });
  assert.ok(merged.includes('【项目：焊接】'));
  assert.ok(merged.includes('"use_existing"'));
  assert.ok(merged.includes('"g1"'));
  assert.ok(merged.includes('激光焊接研究'));
  assert.ok(merged.includes('核心目标摘要'));
  assert.ok(merged.includes('Rev #5'));
  assert.ok(merged.includes('BODY'));
  assert.ok(classifyMuseSystemMessage({ role: 'user', text: merged })?.isSystem);
  assert.equal(classifyMuseSystemMessage({ role: 'muse', text: '普通回复正文' }), null);
  assert.ok(classifyMuseSystemMessage({ role: 'muse', text: 'Rev #14 已更新' })?.isSystem);
  mgr.dispose();
});

test('系统运维日志仅对 warn/error 累加红点，支持筛选、已读、清空与持久化', () => {
  const first = makeManager('logs');
  first.mgr.appendLog({ category: 'protocol', threadId: 'main', status: 'ok', title: '握手', summary: '成功' });
  first.mgr.appendLog({ category: 'benchmark', threadId: 'system', status: 'warn', title: '榜单', summary: '延迟' });
  first.mgr.appendLog({ category: 'thread', threadId: 'proj:g1', status: 'error', title: '建支线', summary: '超时' });
  assert.equal(first.mgr.getUnreadAlertCount(), 2);
  assert.equal(first.museCfg.unreadSystemAlertCount, 2);
  assert.equal(first.mgr.listLogs({ category: 'failed' }).length, 2);
  assert.equal(first.mgr.listLogs({ category: 'protocol' }).length, 1);

  first.mgr.markAllLogsRead();
  assert.equal(first.mgr.getUnreadAlertCount(), 0);
  first.mgr.dispose();

  const second = makeManager('logs-reload', { dir: first.dir, museCfg: first.museCfg });
  assert.equal(second.mgr.listLogs().length, 3);
  second.mgr.clearLogs();
  assert.equal(second.mgr.listLogs().length, 0);
  second.mgr.dispose();
});

test('MUSE_SIDE_CHAT_SCRIPTS 所有注入脚本语法合法', () => {
  for (const [name, src] of Object.entries(MUSE_SIDE_CHAT_SCRIPTS)) {
    assert.doesNotThrow(() => new Function(src), `Script ${name} must be syntactically valid JS`);
  }
});

test('程序主动切换线程期间抑制 urlDrift 误报且不污染主对话 URL', () => {
  const { mgr, runtimeEvents } = makeManager('prog-nav');
  mgr.bindThread('proj:g1', 'https://muse.ai/thread/side-a', { kind: 'project', groupId: 'g1', title: 'P1' });
  mgr.setActiveWebViewThread(MAIN_THREAD_ID);
  mgr.setObservedUrl('https://muse.ai');
  runtimeEvents.length = 0;

  mgr.beginProgrammaticNavigation('proj:g1');
  assert.equal(mgr.getUrlDrift(), null);
  mgr.setObservedUrl('https://muse.ai/loading');
  assert.equal(mgr.getUrlDrift(), null);
  mgr.setObservedUrl('https://muse.ai/thread/side-a');
  assert.equal(mgr.getUrlDrift(), null);
  mgr.endProgrammaticNavigation('https://muse.ai/thread/side-a');
  assert.equal(mgr.getUrlDrift(), null);
  assert.equal(mgr.getBinding(MAIN_THREAD_ID)?.resolvedMainUrl, 'https://muse.ai');
  assert.ok(runtimeEvents.every((ev) => ev.urlDrift === null));

  // After navigation completes, manual drift still triggers properly.
  mgr.setObservedUrl('https://muse.ai/thread/other-manual');
  assert.equal(mgr.getUrlDrift()?.expectedThreadId, 'proj:g1');
  mgr.dispose();
});
