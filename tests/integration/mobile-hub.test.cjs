const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { installElectronMock, REPO_ROOT } = require('./_electronMock.cjs');

function reqOnce(port, opts, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, ...opts }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const dec = res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(raw) : raw;
        resolve({
          status: res.statusCode,
          headers: res.headers,
          rawLen: raw.length,
          text: dec.toString('utf8')
        });
      });
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

test('MobileHub pairing, static PWA serving, SSE push, revocation and direct-access disable', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-mobhub-'));
  installElectronMock(tmpDir);
  const { MobileHub, sanitizeMediaUrlForMobile } = require(path.join(REPO_ROOT, 'dist-electron/mobileHub.js'));
  const { resolveTrustedMobileApkUrl } = require(path.join(REPO_ROOT, 'dist-electron/appUpdater.js'));

  assert.equal(
    sanitizeMediaUrlForMobile(
      'http://127.0.0.1:18787/api/v1/muse-media?token=master-tok&url=https%3A%2F%2Fscontent.fbcdn.net%2Fa.png'
    ),
    '/api/v1/muse-media?url=https%3A%2F%2Fscontent.fbcdn.net%2Fa.png'
  );
  assert.equal(
    sanitizeMediaUrlForMobile('https://scontent.fbcdn.net/photo.webp'),
    '/api/v1/muse-media?url=https%3A%2F%2Fscontent.fbcdn.net%2Fphoto.webp'
  );
  assert.equal(
    sanitizeMediaUrlForMobile('http://localhost:18787/p/pod1/cover?k=abc'),
    '/p/pod1/cover?k=abc'
  );
  assert.equal(
    sanitizeMediaUrlForMobile('data:image/png;base64,AAA='),
    'data:image/png;base64,AAA='
  );
  assert.equal(resolveTrustedMobileApkUrl('../evil'), null);
  assert.equal(resolveTrustedMobileApkUrl(''), null);
  assert.deepEqual(resolveTrustedMobileApkUrl('1.3.2'), {
    url: 'https://github.com/TommyanSata/MuseDeck/releases/download/v1.3.2/MuseDeck-1.3.2-Android.apk',
    fileName: 'MuseDeck-1.3.2-Android.apk'
  });

  const state = {
    permissionLevel: 'auto',
    muse: {
      avatarUrl:
        'http://127.0.0.1:18787/api/v1/muse-media?token=master-tok&url=https%3A%2F%2Fscontent.fbcdn.net%2Fmuse-avatar.mp4',
      avatarKind: 'video'
    },
    mobile: { preferredMode: 'mobile_web', enabled: true, customPasscode: 'my-fixed-888', pairedDevices: [] },
    controlApi: { port: 18787, allowLanAccess: true, token: 'master-tok', tunnelUrl: 'https://demo.ts.net' },
    cliConfigs: { codex: { enabled: true, defaultModel: 'gpt-5' } },
    cliPresets: [{ id: 'preset-smart-default', name: 'Muse 智能决策组' }],
    activePresetId: 'preset-smart-default',
    projects: [{ id: 'proj-default', name: '默认总控台', description: '', repoPath: tmpDir, updatedAt: new Date().toISOString() }],
    openQuestions: [],
    messages: []
  };
  const mockStore = {
    getState: () => state,
    update: (fn) => {
      fn(state);
      return state;
    }
  };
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

  const hub = new MobileHub(mockStore, mockWorkflow);
  hub.setHooks({
    getChatMessages: async () => ({
      messages: [{ role: 'muse', text: '你好，手机端连接成功！\nA. 开始测试\nB. 查看空间' }],
      hasPendingPermission: false
    }),
    sendChatMessage: async (t) => ({ ok: true, message: 'sent:' + t }),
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
    setPermissionLevel: (l) => {
      state.permissionLevel = l;
      return state;
    },
    mutateOpenQuestion: async () => state,
    getTunnelUrl: () => 'https://demo.ts.net',
    onStateChanged: () => {}
  });

  const srv = http.createServer(async (req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    if (await hub.handleStaticRequest(req, res, parsed)) return;
    if (await hub.handleApiRequest(req, res, parsed)) return;
    res.writeHead(404);
    res.end('404');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;

  try {
    const pairInfo = await hub.getPairingInfo();
    assert.equal(pairInfo.ok, true);
    assert.equal(pairInfo.pin.length, 6);
    assert.ok(pairInfo.qrSvgDataUrl.startsWith('data:image/svg+xml'));

    const rRedir = await reqOnce(port, { path: '/m', method: 'GET' });
    assert.equal(rRedir.status, 302);
    assert.equal(rRedir.headers.location, '/m/');

    const rHtml = await reqOnce(port, { path: '/m/', method: 'GET', headers: { 'Accept-Encoding': 'gzip' } });
    assert.equal(rHtml.status, 200);
    assert.equal(rHtml.headers['content-encoding'], 'gzip');

    const assetMatch = rHtml.text.match(/\.\/assets\/[a-zA-Z0-9._-]+/g) || [];
    assert.ok(assetMatch.length >= 2, 'Expected built mobile assets');
    for (const a of assetMatch) {
      const ra = await reqOnce(port, { path: '/m/' + a.slice(2), method: 'GET', headers: { 'Accept-Encoding': 'gzip' } });
      assert.equal(ra.status, 200);
      assert.ok(String(ra.headers['cache-control']).includes('immutable'));
    }

    const rMan = await reqOnce(port, { path: '/m/manifest.webmanifest', method: 'GET' });
    const rSw = await reqOnce(port, { path: '/m/sw.js', method: 'GET' });
    const rIcon = await reqOnce(port, { path: '/m/icon.png', method: 'GET' });
    assert.equal(rMan.status, 200);
    assert.equal(rSw.status, 200);
    assert.equal(rIcon.status, 200);
    assert.ok(rIcon.rawLen > 1000);

    const rUnauth = await reqOnce(port, { path: '/api/mobile/bootstrap', method: 'GET' });
    assert.equal(rUnauth.status, 401);

    const rBad = await reqOnce(
      port,
      { path: '/api/mobile/pair', method: 'POST', headers: { 'Content-Type': 'application/json' } },
      JSON.stringify({ pin: 'wrong-code' })
    );
    assert.equal(rBad.status, 401);

    const rFixed = await reqOnce(
      port,
      { path: '/api/mobile/pair', method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Android Chrome' } },
      JSON.stringify({ pin: 'my-fixed-888' })
    );
    assert.equal(rFixed.status, 200);
    assert.equal(JSON.parse(rFixed.text).ok, true);

    const rPair = await reqOnce(
      port,
      { path: '/api/mobile/pair', method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'iPhone Safari' } },
      JSON.stringify({ pin: pairInfo.pin })
    );
    const pairJson = JSON.parse(rPair.text);
    assert.equal(rPair.status, 200);
    assert.equal(pairJson.ok, true);
    assert.ok(rPair.headers['set-cookie']);

    const rBoot = await reqOnce(port, {
      path: '/api/mobile/bootstrap',
      method: 'GET',
      headers: { Authorization: 'Bearer ' + pairJson.token, 'Accept-Encoding': 'gzip' }
    });
    assert.equal(rBoot.status, 200);
    const bootJson = JSON.parse(rBoot.text);
    assert.equal(bootJson.messages.length, 1);
    assert.ok(typeof bootJson.desktopVersion === 'string' && bootJson.desktopVersion.length > 0);
    assert.equal(
      bootJson.museAvatarUrl,
      '/api/v1/muse-media?url=https%3A%2F%2Fscontent.fbcdn.net%2Fmuse-avatar.mp4'
    );
    assert.equal(bootJson.museAvatarKind, 'video');
    assert.ok(!bootJson.museAvatarUrl.includes('127.0.0.1'));
    assert.ok(!bootJson.museAvatarUrl.includes('master-tok'));

    // Mobile APK update download guard: reject unauthenticated & unsafe version strings
    const rUnauthApk = await reqOnce(port, {
      path: '/api/mobile/app-update/download?version=1.3.2',
      method: 'GET'
    });
    assert.equal(rUnauthApk.status, 401);
    const rBadVerApk = await reqOnce(port, {
      path: '/api/mobile/app-update/download?version=..%2Fevil&mtoken=' + encodeURIComponent(pairJson.token),
      method: 'GET'
    });
    assert.equal(rBadVerApk.status, 502);

    // Live SSE push check
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SSE timeout')), 5000);
      const sseReq = http.request(
        { host: '127.0.0.1', port, path: '/api/mobile/stream?mtoken=' + pairJson.token, method: 'GET' },
        (res) => {
          let buf = '';
          res.on('data', (c) => {
            buf += c.toString('utf8');
            if (buf.includes('event: connected') && !buf.includes('event: pingtest')) {
              hub.pushEvent('pingtest', { hello: 'world' });
            }
            if (buf.includes('event: pingtest')) {
              clearTimeout(timer);
              sseReq.destroy();
              resolve();
            }
          });
        }
      );
      sseReq.on('error', () => {});
      sseReq.end();
    });

    // Disabling mobile access blocks paired devices immediately (403 Forbidden)
    state.mobile.enabled = false;
    hub.refreshAccess();
    const rDisabled = await reqOnce(port, {
      path: '/api/mobile/bootstrap',
      method: 'GET',
      headers: { Authorization: 'Bearer ' + pairJson.token }
    });
    assert.equal(rDisabled.status, 403);
  } finally {
    hub.stop();
    await new Promise((r) => srv.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
