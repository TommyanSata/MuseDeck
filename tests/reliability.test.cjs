const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const ts = require('typescript');
const { execFileSync } = require('node:child_process');

// Run production classes against disposable userData without launching Electron.
function fixture(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = fs.readFileSync(path.join(__dirname, '../electron', name + '.ts'), 'utf8');
  const js = ts.transpile(source, {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true
  });
  const app = { getPath: () => dir, getVersion: () => 'test' };
  const exports = {};
  const localCache = new Map();
  const loadLocal = (modPath) => {
    const clean = modPath.replace(/^\.\//, '');
    if (localCache.has(clean)) return localCache.get(clean);
    const tsFile = path.join(__dirname, '../electron', `${clean}.ts`);
    if (!fs.existsSync(tsFile)) return require(modPath);
    const modExports = {};
    localCache.set(clean, modExports);
    const modJs = ts.transpile(fs.readFileSync(tsFile, 'utf8'), {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true
    });
    new Function('require', 'exports', modJs)(customRequire, modExports);
    return modExports;
  };
  const customRequire = (id) => {
    if (id === 'electron') return { app };
    if (id === './cliScanner') return { CLI_REGISTRY: [] };
    if (id === './appUpdater') {
      return {
        checkMobileAppUpdate: async () => ({ ok: false, latestVersion: 'test', hasUpdate: false, highlights: [] }),
        fetchTrustedMobileApk: async () => ({ ok: false, error: 'stub' })
      };
    }
    if (id.startsWith('./')) return loadLocal(id);
    return require(id);
  };
  new Function('require', 'exports', js)(customRequire, exports);
  return { dir, ...exports };
}

test('rollback protects staging, later edits and incomplete snapshots', async t => {
  const { dir, CheckpointManager } = fixture(t, 'checkpointManager');
  const cwd = path.join(dir, 'repo');
  fs.mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const file = name => path.join(cwd, name);
  const write = (name, content) => fs.writeFileSync(file(name), content);
  const read = name => fs.readFileSync(file(name), 'utf8');
  git('init', '-q');
  git('config', 'core.quotePath', 'true');
  write('a', 'base');
  write('中文 文件', 'before');
  write('old', 'rename');
  write('deleted', 'deleted');
  git('add', '.');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'initial');
  write('a', 'staged');
  git('add', 'a');
  write('a', 'unstaged');
  const cp = new CheckpointManager(dir);
  const taskId = 'test';
  assert.ok(await cp.capturePreTurn({ cwd, taskId, agentId: 'cli' }));
  write('a', 'task');
  write('中文 文件', 'after');
  write('new [1]', 'new');
  fs.renameSync(file('old'), file('renamed'));
  fs.unlinkSync(file('deleted'));
  const revert = () => cp.revertCheckpoint(taskId);
  assert.equal((await revert()).ok, false);
  assert.equal(read('a'), 'task');
  assert.ok((await cp.capturePostTurn(taskId)).endRef);
  cp.writeHiddenSnapshot = async () => null;
  assert.equal((await revert()).ok, false);
  assert.ok(fs.existsSync(file('new [1]')));
  delete cp.writeHiddenSnapshot;
  write('a', 'later');
  assert.equal((await revert()).ok, false);
  assert.equal(read('a'), 'later');
  write('a', 'task');
  write('unrelated', 'keep');
  // Simulate a partial restore followed by a Git error, then check compensation.
  const realGit = cp.git.bind(cp);
  let failOnce = true;
  cp.git = async (dir, args, ...rest) => {
    if (args[0] === 'restore' && failOnce) {
      failOnce = false;
      write('a', 'unstaged');
      fs.unlinkSync(file('new [1]'));
      throw new Error('simulated partial restore');
    }
    return realGit(dir, args, ...rest);
  };
  assert.equal((await revert()).ok, false);
  assert.equal(read('a'), 'task');
  assert.equal(read('new [1]'), 'new');
  assert.equal(git('show', ':a'), 'staged');
  const result = await revert();
  assert.ok(result.ok, result.message);
  assert.equal(read('a'), 'unstaged');
  assert.equal(git('show', ':a'), 'staged');
  assert.equal(read('中文 文件'), 'before');
  assert.equal(read('old'), 'rename');
  assert.equal(read('deleted'), 'deleted');
  assert.equal(read('unrelated'), 'keep');
  assert.ok(!fs.existsSync(file('new [1]')));
  assert.ok(!fs.existsSync(file('renamed')));
  assert.equal((await revert()).ok, false);
});

test('corrupt state survives failed startup and recovers from backup', t => {
  const { dir, FmcStore } = fixture(t, 'store');
  const store = new FmcStore();
  const file = path.join(dir, 'fmc-data', 'state.json');
  const original = fs.readFileSync(file);
  store.close();
  fs.rmSync(file + '.bak', { force: true });
  fs.writeFileSync(file, '{"projects":');
  assert.throws(() => new FmcStore());
  assert.equal(fs.readFileSync(file, 'utf8'), '{"projects":');
  fs.writeFileSync(file, original);
  const second = new FmcStore();
  second.addProject({ name: 'test', createdBy: 'user' });
  second.close();
  const third = new FmcStore();
  third.update(() => {});
  third.close();
  fs.writeFileSync(file, '{}');
  const recovered = new FmcStore();
  recovered.close();
  assert.ok(recovered.recoveryNotice);
  assert.ok(recovered.getState().projects.some(p => p.name === 'test'));
  assert.ok(fs.readdirSync(path.dirname(file)).some(f => f.includes('.corrupt-')));
});

test('project history is isolated and running messages remain active', async t => {
  const { dir, FmcStore } = fixture(t, 'store');
  const store = new FmcStore();
  const state = store.getState();
  store.close();
  state.projects.push({ id: 'b', name: 'Second' });
  state.messages.push({ id: 'busy', projectId: 'b', status: 'running' });
  for (let i = 1; i < 800; i++) state.messages.push({ id: String(i), projectId: 'b' });
  const file = path.join(dir, 'fmc-data', 'state.json');
  fs.rmSync(path.join(dir, 'fmc-data', 'messages.sqlite'));
  fs.writeFileSync(file, JSON.stringify(state));
  const archive = store.historyPath('b');
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  fs.writeFileSync(archive, '{"id":"0","projectId":"b"}\n');
  const migrated = new FmcStore();
  migrated.addMessage({ projectId: 'b', content: 'next', status: 'done' });
  migrated.close();
  const reopened = new FmcStore();
  const remaining = reopened.getState().messages;
  const page = reopened.historyPage('b');
  assert.equal(page.items.length, 50);
  assert.equal(page.items[0].content, 'next');
  assert.equal(reopened.historyPage('b', page.next).items[0].id, '750');
  assert.equal(JSON.parse(fs.readFileSync(file)).messages.length, 0);
  assert.ok(remaining.some(m => m.id === 'busy'));
  assert.ok(remaining.some(m => m.projectId === 'proj-default'));
  const output = path.join(dir, 'history.jsonl');
  await reopened.exportHistory('b', output);
  const exported = fs.readFileSync(output, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(exported.length, 802);
  assert.equal(exported[0].id, '0');
  assert.ok(exported.every(m => m.projectId === 'b'));
  await assert.rejects(reopened.exportHistory('b', output), { code: 'EEXIST' });
  reopened.deleteProject('b');
  reopened.close();
  assert.equal(fs.existsSync(store.historyPath('b')), false);
});

test('mobile retries share one in-flight send per device', async t => {
  const { MobileHub } = fixture(t, 'mobileHub');
  const hub = Object.create(MobileHub.prototype);
  hub.chatRequests = new Map();
  let count = 0;
  hub.hooks = { sendChatMessage: async () => ({ ok: true, message: String(++count) }) };
  const send = device => hub.sendChatOnce(device, 'a'.repeat(32), 'hello');
  await Promise.all([send('one'), send('one'), send('two')]);
  assert.equal(count, 2);
});

test('migration rolls back a malformed archive and refuses missing database after migration', t => {
  const { dir, FmcStore } = fixture(t, 'store');
  const data = path.join(dir, 'fmc-data');
  fs.mkdirSync(path.join(data, 'message-history'), { recursive: true });
  const archive = path.join(data, 'message-history', require('node:crypto').createHash('sha256').update('b').digest('hex') + '.jsonl');
  const file = path.join(data, 'state.json');
  const original = JSON.stringify({ projects: [{ id: 'b' }], messages: [{ id: 'new', projectId: 'b' }] });
  fs.writeFileSync(file, original);
  const row = '{"id":"old","projectId":"b"}\n';
  fs.writeFileSync(archive, row + '{"broken"');
  assert.throws(() => new FmcStore());
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  fs.writeFileSync(archive, row);
  const store = new FmcStore();
  assert.deepEqual(store.historyPage('b').items.map(m => m.id), ['new', 'old']);
  store.updateMessage('new', { content: 'confirmed' });
  store.close();
  const reopened = new FmcStore();
  assert.equal(reopened.historyPage('b').items[0].content, 'confirmed');
  reopened.close();
  assert.equal(fs.readFileSync(file + '.before-sqlite', 'utf8'), original);
  fs.renameSync(path.join(data, 'messages.sqlite'), path.join(data, 'offline.sqlite'));
  assert.throws(() => new FmcStore());
  assert.equal(fs.existsSync(path.join(data, 'messages.sqlite')), false);
});

test('disabled access, revocation and desktop permission limit apply to paired devices', async t => {
  const { MobileHub } = fixture(t, 'mobileHub');
  const state = { mobile: { enabled: true, pairedDevices: [{ id: 'device', token: 'sample' }] },
    permissionLevel: 'default', controlApi: { token: 'control' } };
  const hub = new MobileHub({ getState: () => state, update: fn => fn(state) }, {});
  t.after(() => hub.stop());
  hub.setHooks({ setPermissionLevel: level => { state.permissionLevel = level; } });
  const url = new URL('https://fixture.invalid/api/mobile/permission');
  const check = async level => {
    let status;
    hub.readJsonBody = async () => ({ level });
    hub.sendMobileJson = (req, res, code) => { status = code; };
    await hub.handleApiRequest({ headers: { authorization: 'Bearer sample' }, method: 'POST' }, {}, url);
    return status;
  };
  assert.equal(await check('turbo'), 403);
  assert.equal(state.permissionLevel, 'default');
  assert.equal(await check('ask_review'), 200);
  assert.equal(state.permissionLevel, 'ask_review');
  hub.checkpoints = { revertCheckpoint: () => assert.fail('read-only mode cannot change files') };
  url.pathname = '/api/mobile/checkpoints/revert';
  assert.equal(await check('ask_review'), 403);
  url.pathname = '/api/mobile/permission';
  let disconnected = false;
  hub.sseClients.set('one', { deviceId: 'device', res: { end() { disconnected = true; } } });
  state.mobile.enabled = false;
  hub.refreshAccess();
  assert.ok(disconnected);
  assert.equal(hub.getOnlineClientCount(), 0);
  assert.equal(await check('default'), 403);
  state.mobile.enabled = true;
  state.mobile.pairedDevices = [];
  assert.equal(await check('ask_review'), 401);
  assert.equal(hub.allowsMobileToken('control'), false);
});
