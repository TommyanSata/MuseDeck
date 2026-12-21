const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  PbWriter,
  pbDecode,
  pbGet,
  NoiseXXInitiator,
  NoiseXXResponder,
  MuseChunkAssembler,
  SERVICE_DAEMON,
  SERVICE_SENTINEL,
  encodeMuseRequestFrames
} = require('../../dist-electron/museNoiseProto');

const {
  MuseMediaDiskCache,
  resolveMuseNoiseWsUrl,
  extractSessionIdFromUrl,
  parseApprovalsValue,
  parseHistoryResponseToMessages
} = require('../../dist-electron/museProtocolClient');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-proto-test-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('Protobuf 极简编解码往返一致（含大 varint 与嵌套 bytes）', () => {
  const inner = new PbWriter().string(1, 'content-type').string(2, 'application/json').finish();
  const buf = new PbWriter()
    .uint(1, 123456789)
    .bool(2, true)
    .bytes(3, inner)
    .string(4, '你好 Muse')
    .finish();

  const fields = pbDecode(buf);
  assert.equal(pbGet(fields, 1)?.int, 123456789n);
  assert.equal(pbGet(fields, 2)?.int, 1n);
  assert.deepEqual(pbGet(fields, 3)?.bytes, inner);
  assert.equal(pbGet(fields, 4)?.bytes?.toString('utf8'), '你好 Muse');
});

test('Noise_XX_25519_AESGCM_SHA256 三次握手与双向加密传输，篡改密文必抛错', () => {
  const initiator = new NoiseXXInitiator();
  const responder = new NoiseXXResponder();

  const msg1 = initiator.writeMessage1();
  const p1 = responder.readMessage1(msg1);
  assert.equal(p1.length, 0);

  const msg2 = responder.writeMessage2(Buffer.from('ready-ok', 'utf8'));
  const p2 = initiator.readMessage2(msg2);
  assert.equal(p2.toString('utf8'), 'ready-ok');

  const { message: msg3, transport: initTx } = initiator.writeMessage3();
  const { payload: p3, transport: respTx } = responder.readMessage3(msg3);
  assert.equal(p3.length, 0);

  // Initiator -> Responder
  const ct1 = initTx.encryptMessage(Buffer.from('hello daemon', 'utf8'));
  const pt1 = respTx.decryptMessage(ct1);
  assert.equal(pt1.toString('utf8'), 'hello daemon');

  // Responder -> Initiator
  const ct2 = respTx.encryptMessage(Buffer.from('hello client', 'utf8'));
  const pt2 = initTx.decryptMessage(ct2);
  assert.equal(pt2.toString('utf8'), 'hello client');

  // Tampered ciphertext must fail authentication
  const ct3 = initTx.encryptMessage(Buffer.from('secret', 'utf8'));
  ct3[0] ^= 0xff;
  assert.throws(() => respTx.decryptMessage(ct3));
});

test('Muse RPC 60KB 分片编码与乱序重组、Response/BodyChunk/Reset 帧解码', () => {
  const initiator = new NoiseXXInitiator();
  const responder = new NoiseXXResponder();
  responder.readMessage1(initiator.writeMessage1());
  initiator.readMessage2(responder.writeMessage2());
  const { message: msg3, transport: initTx } = initiator.writeMessage3();
  const { transport: respTx } = responder.readMessage3(msg3);

  // Large body > 60KB -> must split into >= 2 encrypted frames
  const bigBody = Buffer.alloc(130_000, 0x61);
  const frames = encodeMuseRequestFrames(initTx, 7, SERVICE_DAEMON, 'POST', '/fs/write', bigBody);
  assert.ok(frames.length >= 3);

  // Decrypt all frames on responder side & verify chunk indices
  const decrypted = frames.map((f) => respTx.decryptMessage(f));
  const chunkMeta = decrypted.map((plain) => {
    const nf = pbDecode(plain);
    return {
      id: pbGet(nf, 1)?.int,
      idx: Number(pbGet(nf, 2)?.int),
      total: Number(pbGet(nf, 3)?.int)
    };
  });
  assert.equal(chunkMeta[0].total, frames.length);
  assert.deepEqual(
    chunkMeta.map((c) => c.idx),
    Array.from({ length: frames.length }, (_, i) => i)
  );

  // Test assembler on a 2-chunk server Response delivered out-of-order
  const respInner = new PbWriter().uint(1, 200).bytes(3, Buffer.from('{"ok":true}')).bool(4, true).finish();
  const sf = new PbWriter().uint(1, 9).bytes(3, respInner).finish();
  const sr = new PbWriter().bytes(1, sf).finish();
  const half = Math.floor(sr.length / 2);
  const c0 = new PbWriter().uint(1, 42).uint(2, 0).uint(3, 2).bytes(4, sr.subarray(0, half)).finish();
  const c1 = new PbWriter().uint(1, 42).uint(2, 1).uint(3, 2).bytes(4, sr.subarray(half)).finish();

  const assembler = new MuseChunkAssembler();
  assert.equal(assembler.feedPlainFrame(c1), null);
  const ev = assembler.feedPlainFrame(c0);
  assert.ok(ev && ev.kind === 'response');
  assert.equal(ev.streamId, 9);
  assert.equal(ev.status, 200);
  assert.equal(ev.body.toString('utf8'), '{"ok":true}');
  assert.equal(ev.endBody, true);
  assert.equal(SERVICE_SENTINEL, 1);
});

test('URL 解析、会话 ID 提取、Sentinel 审批解析与本地媒体缓存守卫', () => {
  assert.equal(resolveMuseNoiseWsUrl('https://hatch.metaaivm.com'), 'wss://hatch.metaaivm.com/v1/noise');
  assert.equal(resolveMuseNoiseWsUrl('https://evil.example.com'), 'wss://hatch.metaaivm.com/v1/noise');

  assert.equal(extractSessionIdFromUrl('https://muse.ai/thread/sess_abc12345'), 'sess_abc12345');
  assert.equal(extractSessionIdFromUrl('https://muse.ai/thread/new'), undefined);
  assert.equal(extractSessionIdFromUrl('https://muse.ai/?session_id=sid_998877'), 'sid_998877');

  const approvals = parseApprovalsValue({
    result: {
      approvals: [
        { approval_id: 'ap-1', title: '执行删除脚本', summary: 'rm -rf ./tmp', status: 'pending' },
        { approval_id: 'ap-2', title: '已完成项', status: 'approved' }
      ]
    }
  });
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].id, 'ap-1');
  assert.equal(approvals[0].risk, 'high');
  assert.equal(approvals[0].options.length, 3);

  const hist = parseHistoryResponseToMessages(
    {
      result: {
        messages: [
          { role: 'user', text: '你好' },
          { role: 'assistant', text: '收到', options: ['继续', '取消'] }
        ]
      }
    },
    () => ''
  );
  assert.equal(hist.length, 2);
  assert.equal(hist[0].role, 'user');
  assert.equal(hist[1].role, 'muse');
  assert.equal(hist[1].actions?.length, 2);

  const cache = new MuseMediaDiskCache(root);
  const key = cache.put('workspace/out/chart.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]), 'image/png', 'chart.png');
  const hit = cache.get(key);
  assert.ok(hit);
  assert.equal(hit.mime, 'image/png');
  assert.equal(cache.get('../escape'), null);
});
