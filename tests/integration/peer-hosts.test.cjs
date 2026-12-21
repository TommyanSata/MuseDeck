const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const {
  PeerHostManager,
  encodePeerInvite,
  decodePeerInvite
} = require('../../dist-electron/peerHostManager');

function startMockPeerServer(expectedToken) {
  const dispatched = [];
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/peer/summary') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          summary: {
            hostName: 'Lab-GPU-Rig',
            platform: 'linux',
            version: '1.6.0',
            runningTasks: 1,
            pendingDecisions: 2,
            clis: [{ id: 'codex', name: 'codex', defaultModel: 'gpt-6.3-astra' }],
            groups: [{ id: 'grp-lab-1', name: '具身智能焊接科研群', projectId: 'proj-lab', memberCount: 4 }]
          }
        })
      );
      return;
    }
    if (req.method === 'POST' && req.url === '/api/v1/peer/dispatch') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        dispatched.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            taskId: `remote-task-${dispatched.length}`,
            hostName: 'Lab-GPU-Rig',
            agentId: body.agentId
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        dispatched,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

test('PeerHostManager: invite encode/decode, pairing, auth check, persistence & cross-machine dispatch', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-peers-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const token = 'peer-secret-token-12345';
  const mockPeer = await startMockPeerServer(token);
  t.after(() => mockPeer.close());

  const mgr = new PeerHostManager(tmpDir);

  // 1. Invite encode/decode round-trip
  const inviteCode = encodePeerInvite({
    v: 1,
    name: 'Lab-GPU-Rig',
    platform: 'linux',
    lanUrl: mockPeer.url,
    token
  });
  assert.ok(inviteCode.startsWith('musedeck-peer://v1/'));
  const decoded = decodePeerInvite(inviteCode);
  assert.equal(decoded.name, 'Lab-GPU-Rig');
  assert.equal(decoded.lanUrl, mockPeer.url);
  assert.equal(decoded.token, token);

  // 2. Bad token is rejected during pairing
  const badRes = await mgr.addHost({
    name: 'Bad',
    lanUrl: mockPeer.url,
    token: 'wrong-token'
  });
  assert.equal(badRes.ok, false);
  assert.match(badRes.error || '', /鉴权失败/);

  // 3. Valid invite pairs & probes summary
  const addRes = await mgr.addHost({ inviteCode });
  assert.equal(addRes.ok, true);
  assert.equal(addRes.host.online, true);
  assert.equal(addRes.host.name, 'Lab-GPU-Rig');
  assert.equal(addRes.host.summary.clis[0].id, 'codex');
  assert.equal(addRes.host.summary.groups[0].name, '具身智能焊接科研群');

  // 4. Cross-machine remote dispatch
  const disp = await mgr.dispatchRemote({
    hostId: addRes.host.id,
    agentId: 'codex',
    prompt: '在实验室机器上跑一轮消融实验',
    groupId: 'grp-lab-1',
    permissionLevel: 'default'
  });
  assert.equal(disp.ok, true);
  assert.equal(disp.taskId, 'remote-task-1');
  assert.equal(mockPeer.dispatched.length, 1);
  assert.equal(mockPeer.dispatched[0].agentId, 'codex');

  // 5. Persistence across reload & token is never exposed in public list()
  const mgr2 = new PeerHostManager(tmpDir);
  const reloaded = await mgr2.refreshAll();
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].online, true);
  assert.equal('token' in reloaded[0], false);

  // 6. Remove host
  mgr2.removeHost(reloaded[0].id);
  assert.equal(mgr2.list().length, 0);
});
