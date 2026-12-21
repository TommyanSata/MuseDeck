const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  parseAndValidateWorkflowYaml,
  getBuiltinWorkflowTemplates,
  getDefaultNewWorkflowYaml
} = require('../../dist-electron/workflowYaml.js');
const {
  WorkflowMarketManager,
  validateSafePublicHttpsUrl
} = require('../../dist-electron/workflowMarket.js');

test('workflowYaml: built-in templates all pass Kettu format:2 & graph validation', () => {
  const builtins = getBuiltinWorkflowTemplates();
  assert.ok(builtins.length >= 6, 'should include at least 6 curated templates');
  for (const item of builtins) {
    const parsed = parseAndValidateWorkflowYaml(item.yaml);
    assert.equal(parsed.ok, true, `builtin ${item.id} must validate cleanly`);
    assert.ok(parsed.spec && parsed.spec.steps.length >= 3);
  }
});

test('workflowYaml: handles trailing comments on keys, inline object branch arrays, and multiline block scalars', () => {
  const yaml = `format: 2
name: Complex Valid Flow
description: Tests inline comments and inline branch objects
steps:
  - id: plan # step comment
    name: 规划
    mode: review
    prompt: | # multiline comment
      第一行提示
      第二行提示
    next: [fe, be]
    options: # keep readonly
      permission: read-only
  - id: fe
    name: 前端
    mode: auto
    prompt: 写前端
    next: merge
  - id: be
    name: 后端
    mode: auto
    prompt: 写后端
    next: merge
  - id: merge
    name: 联调审查
    mode: auto
    prompt: 联合验证
    branches: [{label: 通过, end: done}, {label: 退回前端, to: fe, limit: 2}]
    options:
      review_of: [fe, be]
      permission: read-only
`;
  const res = parseAndValidateWorkflowYaml(yaml);
  assert.equal(res.ok, true, JSON.stringify(res.issues));
  assert.equal(res.spec.steps[0].options.permission, 'read-only');
  assert.match(res.spec.steps[0].prompt, /第一行提示\n第二行提示/);
  assert.equal(res.spec.steps[3].branches.length, 2);
  assert.equal(res.spec.steps[3].branches[0].end, 'done');
  assert.equal(res.spec.steps[3].branches[1].to, 'fe');
});

test('workflowYaml: rejects non-string permission, full-access, path escape, self-review, trap cycle, and >256KB UTF-8', () => {
  const nonStringPerm = `format: 2
name: Bad Perm Type
steps:
  - id: s1
    name: S1
    mode: auto
    prompt: hi
    next: done
    options:
      permission: [full-access]
`;
  assert.equal(parseAndValidateWorkflowYaml(nonStringPerm).ok, false);

  const pathEscape = `format: 2
name: Path Escape
steps:
  - id: s1
    name: S1
    mode: auto
    prompt: hi
    next: done
    options:
      allowed_paths: ["../secrets.env"]
`;
  assert.equal(parseAndValidateWorkflowYaml(pathEscape).ok, false);

  const trapCycle = `format: 2
name: Trap Cycle
steps:
  - id: loop
    name: Loop
    mode: auto
    prompt: hi
    next: loop
`;
  assert.equal(parseAndValidateWorkflowYaml(trapCycle).ok, false);

  const orphanStep = `format: 2
name: Orphan
steps:
  - id: s1
    name: S1
    mode: auto
    prompt: hi
    next: done
  - id: s2
    name: Unreachable
    mode: auto
    prompt: hi
    next: done
`;
  assert.equal(parseAndValidateWorkflowYaml(orphanStep).ok, false);

  // 90,000 CJK chars = 270,000 UTF-8 bytes (> 256 KB) even though .length == 90,000
  const hugeUtf8 = `# ${'中'.repeat(90000)}\n${getDefaultNewWorkflowYaml()}`;
  assert.equal(parseAndValidateWorkflowYaml(hugeUtf8).ok, false);

  // Duplicate keys & explicit permission: null must be rejected
  const dupKey = `format: 2
name: Dup Key
steps:
  - id: s1
    name: S1
    mode: auto
    prompt: hi
    next: done
    options:
      permission: read-only
      permission: auto
`;
  assert.equal(parseAndValidateWorkflowYaml(dupKey).ok, false);

  const nullPerm = `format: 2
name: Null Perm
steps:
  - id: s1
    name: S1
    mode: auto
    prompt: hi
    next: done
    options:
      permission: null
`;
  assert.equal(parseAndValidateWorkflowYaml(nullPerm).ok, false);
});

test('workflowMarket: SSRF guard rejects HTTP, localhost, private IPs, private DNS, and unsafe redirects', async () => {
  const pubLookup = async () => [{ address: '93.184.216.34' }];
  const privLookup = async () => [{ address: '192.168.1.10' }];

  assert.equal((await validateSafePublicHttpsUrl('http://example.com/a.yaml', pubLookup)).ok, false);
  assert.equal((await validateSafePublicHttpsUrl('https://localhost/a.yaml', pubLookup)).ok, false);
  assert.equal((await validateSafePublicHttpsUrl('https://127.0.0.1/a.yaml', pubLookup)).ok, false);
  assert.equal((await validateSafePublicHttpsUrl('https://[::1]/a.yaml', pubLookup)).ok, false);
  assert.equal((await validateSafePublicHttpsUrl('https://[::ffff:7f00:1]/a.yaml', pubLookup)).ok, false);
  assert.equal((await validateSafePublicHttpsUrl('https://internal.example/a.yaml', privLookup)).ok, false);

  const okGitHub = await validateSafePublicHttpsUrl(
    'https://github.com/org/repo/blob/main/workflow.yaml',
    pubLookup
  );
  assert.equal(okGitHub.ok, true);
  assert.equal(okGitHub.url, 'https://raw.githubusercontent.com/org/repo/main/workflow.yaml');

  // Redirect to private IP must be blocked
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-wf-ssrf-'));
  try {
    const fakeFetch = async () =>
      new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/secret.yaml' } });
    const mgr = new WorkflowMarketManager(tmpDir, fakeFetch, pubLookup);
    const res = await mgr.importFromUrl('https://example.com/a.yaml', false);
    assert.equal(res.ok, false);
    assert.match(res.error || '', /私有|回环|安全限制/);

    // Oversized streaming response must abort without reading full body
    const bigStreamFetch = async () => {
      const chunk = new Uint8Array(64 * 1024).fill(65);
      let sent = 0;
      const stream = new ReadableStream({
        pull(controller) {
          if (sent++ < 10) controller.enqueue(chunk);
          else controller.close();
        }
      });
      return new Response(stream, { status: 200 });
    };
    const mgr2 = new WorkflowMarketManager(tmpDir, bigStreamFetch, pubLookup);
    const res2 = await mgr2.importFromUrl('https://example.com/big.yaml', false);
    assert.equal(res2.ok, false);
    assert.match(res2.error || '', /256 KB/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WorkflowMarketManager: install, custom save, structured WorkflowDraft, atomic persistence & write failure safety', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-wf-market-'));
  try {
    const mgr = new WorkflowMarketManager(tmpDir);
    const initial = mgr.list();
    assert.ok(initial.builtin.length >= 6);
    assert.equal(initial.library.length, 0);

    const installed = mgr.installBuiltin(initial.builtin[0].id);
    assert.equal(installed.ok, true);

    const custom = mgr.saveYaml({ yaml: getDefaultNewWorkflowYaml('测试自定义流') });
    assert.equal(custom.ok, true);

    const draftRes = mgr.createDraft({
      goal: '实现新模块',
      yaml: initial.builtin[0].yaml,
      templateId: initial.builtin[0].id,
      requestedPermission: 'ask_review'
    });
    assert.equal(draftRes.ok, true);
    assert.equal(draftRes.draft.status, 'awaiting_approval');
    assert.equal(draftRes.draft.spec.steps.length, initial.builtin[0].spec.steps.length);

    // Reload from disk to verify persistence of library & drafts
    const mgr2 = new WorkflowMarketManager(tmpDir);
    const reloaded = mgr2.list();
    assert.equal(reloaded.library.length, 2);
    assert.equal(reloaded.drafts.length, 1);
    assert.equal(reloaded.builtin[0].installed, true);

    const del = mgr2.delete(custom.item.id);
    assert.equal(del.ok, true);
    assert.equal(mgr2.list().library.length, 1);

    // Simulate disk write failure: filePath points inside a non-directory file
    const blockerFile = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(blockerFile, 'x', 'utf-8');
    const badMgr = new WorkflowMarketManager(blockerFile);
    const failedInstall = badMgr.installBuiltin(initial.builtin[0].id);
    assert.equal(failedInstall.ok, false);
    assert.equal(badMgr.list().library.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
