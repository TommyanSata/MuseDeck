const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { installElectronMock, REPO_ROOT } = require('./_electronMock.cjs');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

function httpRequest(port, reqPath, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('PodcastManager archiving, HTTP 200/206 Range streaming, cover art, and cleanup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-pod-int-'));
  installElectronMock(tmpDir);

  const { PodcastManager } = require(path.join(REPO_ROOT, 'dist-electron/spaceManager.js'));
  const { ControlServer } = require(path.join(REPO_ROOT, 'dist-electron/controlServer.js'));

  const podcasts = new PodcastManager();
  const fakeMp3 = Buffer.alloc(16384);
  for (let i = 0; i < fakeMp3.length; i++) fakeMp3[i] = i % 251;
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, ...new Array(160).fill(7)]);

  const pod = podcasts.publishFromBuffer({
    title: '磁场辅助铝合金气孔抑制：会前音频简报',
    subtitle: '播客',
    summary: '五篇精读核心要点会前简报',
    durationText: '6:33',
    buffer: fakeMp3,
    mimeType: 'audio/mpeg',
    coverBuffer: fakePng,
    coverMimeType: 'image/png',
    sourceUrl: 'https://cdn.muse.ai/podcasts/demo-briefing.mp3',
    source: 'muse_capture'
  });

  assert.equal(podcasts.listPodcasts().length, 1);
  assert.equal(podcasts.findByTitle('磁场辅助铝合金气孔抑制')?.id, pod.id);
  assert.equal(podcasts.findBySourceUrl('https://cdn.muse.ai/podcasts/demo-briefing.mp3')?.id, pod.id);

  const testPort = await getFreePort();
  const state = {
    permissionLevel: 'auto',
    controlApi: { port: testPort, allowLanAccess: false, token: 'test-token-123', tunnelUrl: 'https://demo.ts.net' },
    mobile: { preferredMode: 'mobile_web', enabled: true, pairedDevices: [] },
    muse: { webUrl: 'https://muse.ai', autoBriefSynced: true },
    workflow: { reviewMode: 'muse_review', maxAutoRounds: 3, tokenBudget: 150000, stallLimit: 2, autoWakeMuse: true },
    cliConfigs: {},
    projects: [{ id: 'proj-default', name: '默认总控台', description: '', repoPath: tmpDir, createdBy: 'user', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
    messages: []
  };
  const mockStore = { getState: () => state, update: (fn) => { fn(state); return state; } };
  const mockRunner = { listRunning: () => [], dispatch: async () => ({}), cancel: () => false };
  const mockWorkflow = { getStatus: () => ({ id: 'wf', phase: 'idle', goal: '', round: 0, maxRounds: 3, tokensUsed: 0, tokenBudget: 150000, consecutiveStalls: 0, activeTaskIds: [], completedTaskCount: 0, updatedAt: new Date().toISOString() }) };
  const mockBench = { getCache: () => ({ updatedAt: '', sources: [], digest: '' }) };
  const mockQuotas = { getAll: async () => ({}) };

  const srv = new ControlServer(
    mockStore,
    mockRunner,
    mockWorkflow,
    mockBench,
    mockQuotas,
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    podcasts
  );
  await srv.start();

  try {
    const r403 = await httpRequest(testPort, `/p/${pod.id}`);
    assert.equal(r403.status, 403);

    const r200 = await httpRequest(testPort, `/p/${pod.id}?k=${pod.key}`);
    assert.equal(r200.status, 200);
    assert.equal(r200.headers['accept-ranges'], 'bytes');
    assert.equal(r200.body.length, fakeMp3.length);

    const r206 = await httpRequest(testPort, `/p/${pod.id}?k=${pod.key}`, { Range: 'bytes=100-599' });
    assert.equal(r206.status, 206);
    assert.equal(r206.headers['content-range'], `bytes 100-599/${fakeMp3.length}`);
    assert.equal(r206.body.length, 500);
    assert.ok(r206.body.equals(fakeMp3.subarray(100, 600)));

    const rCov = await httpRequest(testPort, `/p/${pod.id}/cover?k=${pod.key}`);
    assert.equal(rCov.status, 200);
    assert.equal(rCov.headers['content-type'], 'image/png');
    assert.equal(rCov.body.length, fakePng.length);

    const rApi = await httpRequest(testPort, '/api/v1/podcasts', { Authorization: 'Bearer test-token-123' });
    assert.equal(rApi.status, 200);
    assert.equal(JSON.parse(rApi.body.toString('utf8')).podcasts.length, 1);
  } finally {
    srv.stop();
    podcasts.deletePodcast(pod.id);
    assert.equal(podcasts.listPodcasts().length, 0);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
