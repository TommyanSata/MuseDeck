const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { installElectronMock, REPO_ROOT } = require('./_electronMock.cjs');

function reqJson(port, method, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : '';
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
            : {})
        }
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(data) });
          } catch (e) {
            reject(new Error(`Bad JSON (${res.statusCode}): ${data}`));
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('artifacts pinnedToSidebar persistence, mobile remote capture, and pin toggle', async () => {
  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-artpin-'));
  installElectronMock(tmpUserData);

  const { MdDocManager, PodcastManager, SpaceManager } = require(path.join(
    REPO_ROOT,
    'dist-electron/spaceManager.js'
  ));
  const { FmcStore } = require(path.join(REPO_ROOT, 'dist-electron/store.js'));
  const { MobileHub } = require(path.join(REPO_ROOT, 'dist-electron/mobileHub.js'));
  const { WorkflowManager } = require(path.join(REPO_ROOT, 'dist-electron/workflowManager.js'));

  const store = new FmcStore(path.join(tmpUserData, 'fmc-data'));
  let hub;
  let srv;
  try {
    const mdMgr = new MdDocManager();
    const docUnpinned = mdMgr.publishMarkdown({
      title: '磁场气孔实验设计一页纸',
      content: '# 磁场气孔实验设计一页纸\n\n- 线圈电流：5A\n- 效果显著',
      source: 'muse_capture',
      pinnedToSidebar: false
    });
    assert.equal(docUnpinned.pinnedToSidebar, false);
    assert.equal(mdMgr.setPinned(docUnpinned.id, true).pinnedToSidebar, true);
    assert.equal(new MdDocManager().getDoc(docUnpinned.id).pinnedToSidebar, true);

    const podMgr = new PodcastManager();
    const podUnpinned = podMgr.publishFromBuffer({
      title: '磁场辅助铝合金气孔抑制音频简报',
      buffer: Buffer.alloc(6000, 1),
      mimeType: 'audio/mpeg',
      source: 'muse_capture',
      pinnedToSidebar: false
    });
    assert.equal(podUnpinned.pinnedToSidebar, false);
    podMgr.setPinned(podUnpinned.id, true);
    assert.equal(new PodcastManager().getPodcast(podUnpinned.id).pinnedToSidebar, true);

    const spMgr = new SpaceManager();
    const spUnpinned = await spMgr.publishHtml({
      title: '磁场气孔交互空间',
      html: '<h1>Hello Space</h1>',
      pinnedToSidebar: false
    });
    assert.equal(spUnpinned.pinnedToSidebar, false);
    spMgr.setPinned(spUnpinned.id, true);
    assert.equal(new SpaceManager().getSpace(spUnpinned.id).pinnedToSidebar, true);

    const wf = new WorkflowManager(store, () => {});
    hub = new MobileHub(store, wf, spMgr, mdMgr, podMgr);
    let capturedMdOpts = null;
    let capturedSpaceOpts = null;
    hub.setHooks({
      getChatMessages: async () => ({ messages: [], hasPendingPermission: false }),
      sendChatMessage: async () => ({ ok: true, message: 'ok' }),
      getMuseLiveState: () => ({ isBusy: false, statusText: '', hasPendingPermission: false }),
      captureSpaceFromMuse: async (opts) => {
        capturedSpaceOpts = opts;
        const sp = await spMgr.publishHtml({
          title: opts?.title || 'Captured Space',
          html: '<div>Interactive</div>',
          pinnedToSidebar: opts?.pinToSidebar
        });
        return { ok: true, space: sp, message: 'ok' };
      },
      captureMdFromMuse: async (opts) => {
        capturedMdOpts = opts;
        const d = mdMgr.publishMarkdown({
          title: opts?.title || 'Captured MD',
          content: '# Captured MD\n\nFull body text here.',
          source: 'muse_capture',
          pinnedToSidebar: opts?.pinToSidebar
        });
        return { ok: true, doc: d, content: '# Captured MD\n\nFull body text here.', message: 'ok' };
      },
      setArtifactPinned: (kind, id, pinned) => {
        if (kind === 'md') return Boolean(mdMgr.setPinned(id, pinned));
        if (kind === 'space') return Boolean(spMgr.setPinned(id, pinned));
        if (kind === 'podcast') return Boolean(podMgr.setPinned(id, pinned));
        return false;
      },
      approveProject: async () => ({}),
      approvePlan: async () => ({}),
      approveWorkflow: async () => ({}),
      sendWorkflowFeedback: async () => ({}),
      resetWorkflow: async () => ({}),
      retryWorkflowQuota: async () => ({}),
      addWorkflowBudget: async () => ({}),
      cancelTask: () => true,
      setPermissionLevel: () => store.getState(),
      mutateOpenQuestion: async () => store.getState(),
      getTunnelUrl: () => '',
      onStateChanged: () => {}
    });

    srv = http.createServer(async (req, res) => {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      if (await hub.handleApiRequest(req, res, parsed)) return;
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;

    const pairInfo = await hub.getPairingInfo();
    const pairResp = await reqJson(port, 'POST', '/api/mobile/pair', { pin: pairInfo.pin });
    assert.equal(pairResp.json.ok, true);
    const tok = pairResp.json.token;

    const mdCap = await reqJson(
      port,
      'POST',
      '/api/mobile/mddocs/capture',
      { domId: 'md-9', title: '磁场实验报告', pinToSidebar: false },
      tok
    );
    assert.equal(mdCap.json.ok, true);
    assert.equal(capturedMdOpts.domId, 'md-9');
    assert.equal(capturedMdOpts.pinToSidebar, false);
    assert.equal(mdCap.json.doc.pinnedToSidebar, false);
    assert.ok(mdCap.json.content.includes('Full body text here.'));

    const spCap = await reqJson(
      port,
      'POST',
      '/api/mobile/spaces/capture',
      { domId: 'sp-3', title: '可视化分析空间', pinToSidebar: false },
      tok
    );
    assert.equal(spCap.json.ok, true);
    assert.equal(capturedSpaceOpts.domId, 'sp-3');
    assert.equal(spCap.json.mobileSpace.pinnedToSidebar, false);

    const pinRes = await reqJson(
      port,
      'POST',
      '/api/mobile/artifacts/pin',
      { kind: 'md', id: mdCap.json.doc.id, pinned: true },
      tok
    );
    assert.equal(pinRes.json.ok, true);
    const updatedDoc = pinRes.json.mdDocs.find((d) => d.id === mdCap.json.doc.id);
    assert.equal(updatedDoc.pinnedToSidebar, true);
  } finally {
    if (hub) hub.stop();
    if (srv) await new Promise((r) => srv.close(r));
    store.close();
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  }
});
