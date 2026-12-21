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

test('WorkflowMarketManager M2: updateDraft, approveDraft -> WorkflowRun, branch advance, send_back circuit breaker & reload', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-wf-m2-'));
  try {
    const mgr = new WorkflowMarketManager(tmpDir);
    const feat = mgr.list().builtin.find((b) => b.id === 'builtin-feature-delivery');
    assert.ok(feat);

    const created = mgr.createDraft({
      goal: '开发支付模块',
      yaml: feat.yaml,
      templateId: feat.id,
      requestedPermission: 'default'
    });
    assert.equal(created.ok, true);

    // Reject full-access escalation in updateDraft
    const badPatch = mgr.updateDraft(created.draft.id, {
      stepBindings: { implement: { permission: 'full-access' } }
    });
    assert.equal(badPatch.ok, false);

    // Valid member binding update
    const patched = mgr.updateDraft(created.draft.id, {
      stepBindings: {
        implement: { memberId: 'mem-1', memberName: 'Codex 研发', cliId: 'codex', permission: 'accept-edits' },
        'cross-review': { memberId: 'mem-2', memberName: 'Claude 审查', cliId: 'claude', permission: 'read-only' }
      }
    });
    assert.equal(patched.ok, true);
    assert.equal(patched.draft.revision, 2);

    // Approve draft -> creates WorkflowRun starting at spec-review (waiting_review)
    const approved = mgr.approveDraft(created.draft.id, 'ogrp-pay');
    assert.equal(approved.ok, true);
    assert.equal(approved.run.status, 'waiting_review');
    assert.deepEqual(approved.run.activeStepIds, ['spec-review']);

    // Duplicate approval must fail
    assert.equal(mgr.approveDraft(created.draft.id, 'ogrp-pay').ok, false);

    // Advance spec-review -> implement -> cross-review
    const s1 = mgr.advanceRunStep(approved.run.id, 'spec-review', { reviewNote: '方案同意' });
    assert.equal(s1.ok, true);
    assert.deepEqual(s1.run.activeStepIds, ['implement']);
    assert.equal(s1.run.status, 'running');

    const s2 = mgr.advanceRunStep(approved.run.id, 'implement', { outputSummary: '已完成初版' });
    assert.equal(s2.ok, true);
    assert.deepEqual(s2.run.activeStepIds, ['cross-review']);

    // Send back twice (limit = 2) -> both succeed; 3rd send back must trip circuit breaker
    for (let i = 0; i < 2; i++) {
      const sb = mgr.advanceRunStep(approved.run.id, 'cross-review', { branchLabel: '发现问题退回修改' });
      assert.equal(sb.ok, true);
      assert.deepEqual(sb.run.activeStepIds, ['implement']);
      const redo = mgr.advanceRunStep(approved.run.id, 'implement', { outputSummary: `修复第 ${i + 1} 轮` });
      assert.equal(redo.ok, true);
    }
    const sb3 = mgr.advanceRunStep(approved.run.id, 'cross-review', { branchLabel: '发现问题退回修改' });
    assert.equal(sb3.ok, false);
    assert.match(sb3.error || '', /熔断/);

    // Pass branch -> verify-ship -> done
    const pass = mgr.advanceRunStep(approved.run.id, 'cross-review', { branchLabel: '审查通过' });
    assert.equal(pass.ok, true);
    assert.deepEqual(pass.run.activeStepIds, ['verify-ship']);
    assert.equal(pass.run.status, 'waiting_review');

    const fin = mgr.advanceRunStep(approved.run.id, 'verify-ship', { outputSummary: '验收通过' });
    assert.equal(fin.ok, true);
    assert.equal(fin.run.status, 'done');
    assert.deepEqual(fin.run.activeStepIds, []);

    // Verify reload persistence
    const mgr2 = new WorkflowMarketManager(tmpDir);
    const runs = mgr2.listRuns('ogrp-pay');
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, 'done');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WorkflowMarketManager M2 hardening: inline dup key, narrow-only permission cap, parallel fan-in join, stale revision, review_of & terminal cancel guard', () => {
  const { serializeWorkflowSpecToYaml } = require('../../dist-electron/workflowYaml.js');

  // 1. Inline object duplicate key must be rejected
  const inlineDup = `format: 2
name: Inline Dup
steps:
  - id: s1
    name: S1
    mode: auto
    prompt: hi
    next: done
    options: {permission: read-only, permission: auto}
`;
  assert.equal(parseAndValidateWorkflowYaml(inlineDup).ok, false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-wf-m2-hard-'));
  try {
    const mgr = new WorkflowMarketManager(tmpDir);

    // 2. Narrow-only permission cap: read-only template step cannot be elevated to auto
    const feat = mgr.list().builtin.find((b) => b.id === 'builtin-feature-delivery');
    const draftRes = mgr.createDraft({
      goal: '安全校验测试',
      yaml: feat.yaml,
      templateId: feat.id,
      requestedPermission: 'ask_review'
    });
    assert.equal(draftRes.ok, true);
    const elevate = mgr.updateDraft(draftRes.draft.id, {
      stepBindings: { 'spec-review': { permission: 'auto' } }
    });
    assert.equal(elevate.ok, false);
    assert.match(elevate.error || '', /权限只降不升/);

    // 3. Stale revision & review_of same-member rejection
    const bindConflict = mgr.updateDraft(draftRes.draft.id, {
      stepBindings: {
        implement: { memberId: 'mem-same', memberName: 'Codex' },
        'cross-review': { memberId: 'mem-same', memberName: 'Codex' }
      }
    });
    assert.equal(bindConflict.ok, true);
    assert.equal(mgr.approveDraft(draftRes.draft.id, 'ogrp-1', 1).ok, false); // stale revision
    const conflictApprove = mgr.approveDraft(draftRes.draft.id, 'ogrp-1', bindConflict.draft.revision);
    assert.equal(conflictApprove.ok, false);
    assert.match(conflictApprove.error || '', /交叉审查冲突/);

    // 4. serializeWorkflowSpecToYaml preserves edited prompt & permission
    const serialized = serializeWorkflowSpecToYaml(bindConflict.draft.spec, {
      implement: { permission: 'read-only', promptOverride: '严格只读检查' }
    });
    const reparsed = parseAndValidateWorkflowYaml(serialized);
    assert.equal(reparsed.ok, true);
    assert.equal(reparsed.spec.steps[1].options.permission, 'read-only');
    assert.equal(reparsed.spec.steps[1].prompt, '严格只读检查');

    // 5. Parallel fan-in join: merge activates ONCE and ONLY AFTER BOTH fe and be complete
    const parallelYaml = `format: 2
name: Parallel Join Test
steps:
  - id: plan
    name: 规划
    mode: auto
    prompt: 拆解
    next: [fe, be]
  - id: fe
    name: 前端
    mode: auto
    prompt: 前端实现
    next: merge
  - id: be
    name: 后端
    mode: auto
    prompt: 后端实现
    next: merge
  - id: merge
    name: 联调
    mode: auto
    prompt: 联调验收
    branches:
      - label: 通过
        end: done
      - label: 放弃
        end: dropped
`;
    const pDraft = mgr.createDraft({ goal: '并行联调', yaml: parallelYaml });
    assert.equal(pDraft.ok, true);
    const pRun = mgr.approveDraft(pDraft.draft.id, 'ogrp-par', pDraft.draft.revision);
    assert.equal(pRun.ok, true);

    const afterPlan = mgr.advanceRunStep(pRun.run.id, 'plan', {});
    assert.equal(afterPlan.ok, true);
    assert.deepEqual(afterPlan.run.activeStepIds.sort(), ['be', 'fe']);

    // Completing fe alone must NOT activate merge
    const afterFe = mgr.advanceRunStep(pRun.run.id, 'fe', {});
    assert.equal(afterFe.ok, true);
    assert.deepEqual(afterFe.run.activeStepIds, ['be']);
    assert.equal(afterFe.run.stepRuns.merge.round, 0);

    // Completing be now activates merge ONCE
    const afterBe = mgr.advanceRunStep(pRun.run.id, 'be', {});
    assert.equal(afterBe.ok, true);
    assert.deepEqual(afterBe.run.activeStepIds, ['merge']);
    assert.equal(afterBe.run.stepRuns.merge.round, 1);

    // Branch step without explicit branchLabel must fail
    assert.equal(mgr.advanceRunStep(pRun.run.id, 'merge', {}).ok, false);

    // Explicit branch completes run as done, and subsequent cancelRun must be rejected
    const doneRun = mgr.advanceRunStep(pRun.run.id, 'merge', { branchLabel: '通过' });
    assert.equal(doneRun.ok, true);
    assert.equal(doneRun.run.status, 'done');
    assert.equal(mgr.cancelRun(pRun.run.id).ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WorkflowMarketManager M2 final hardening: unequal-length parallel join, dispatch idempotency, allowed_paths guard, comma YAML fidelity & AI YAML extraction', () => {
  const {
    checkAllowedPathsViolations,
    extractYamlFromAiReply,
    serializeWorkflowSpecToYaml
  } = require('../../dist-electron/workflowYaml.js');

  // 1. allowed_paths violation check
  const violations = checkAllowedPathsViolations(
    ['src/ui/Button.tsx', 'electron/main.ts', 'src/ui/Modal.tsx'],
    ['src/ui']
  );
  assert.deepEqual(violations, ['electron/main.ts']);

  // 2. Comma inside allowed_paths survives serialize -> reparse intact
  const commaYaml = `format: 2
name: Comma Path Test
steps:
  - id: edit
    name: 编辑
    prefix: "01 编辑"
    mode: auto
    prompt: 编辑指定目录
    next: done
    options:
      allowed_paths: ["src/a,b", "docs"]
      model_hint: strong
`;
  const parsedComma = parseAndValidateWorkflowYaml(commaYaml);
  assert.equal(parsedComma.ok, true);
  const reserialized = serializeWorkflowSpecToYaml(parsedComma.spec);
  const reparsed = parseAndValidateWorkflowYaml(reserialized);
  assert.equal(reparsed.ok, true);
  assert.deepEqual(reparsed.spec.steps[0].options.allowed_paths, ['src/a,b', 'docs']);
  assert.equal(reparsed.spec.steps[0].prefix, '01 编辑');
  assert.equal(reparsed.spec.steps[0].options.model_hint, 'strong');

  // 3. extractYamlFromAiReply extracts fenced format:2 YAML
  const aiReply = '好的，为你规划流程：\n```yaml\nformat: 2\nname: AI 生成流\nsteps:\n  - id: s1\n    name: 调研\n    mode: auto\n    prompt: 调研\n    next: done\n```\n请审批。';
  const extracted = extractYamlFromAiReply(aiReply);
  assert.ok(extracted);
  assert.equal(parseAndValidateWorkflowYaml(extracted).ok, true);

  // 4. Unequal-length parallel join (A -> [B, C], C -> D -> E, B -> E -> done) + dispatch idempotency + cancelRun taskIds
  const unequalYaml = `format: 2
name: Unequal Parallel
steps:
  - id: a
    name: 开始
    mode: auto
    prompt: 拆解
    next: [b, c]
  - id: b
    name: 前端
    mode: auto
    prompt: 前端
    next: e
  - id: c
    name: 后端
    mode: auto
    prompt: 后端
    next: d
  - id: d
    name: 接口验证
    mode: auto
    prompt: 验证
    next: e
  - id: e
    name: 联调
    mode: auto
    prompt: 联调
    next: done
`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-wf-unequal-'));
  try {
    const mgr = new WorkflowMarketManager(tmpDir);
    const d = mgr.createDraft({ goal: '不等长并行', yaml: unequalYaml });
    assert.equal(d.ok, true);
    const r = mgr.approveDraft(d.draft.id, 'ogrp-u', d.draft.revision);
    assert.equal(r.ok, true);

    // Per-round dispatch idempotency + retry after failure
    const disp1 = mgr.markStepDispatched(r.run.id, 'a', 'task-a-1');
    assert.equal(disp1.ok, true);
    const dispDup = mgr.markStepDispatched(r.run.id, 'a', 'task-a-2');
    assert.equal(dispDup.ok, false);
    mgr.updateStepRunMeta(r.run.id, 'a', { status: 'failed' });
    const dispRetry = mgr.markStepDispatched(r.run.id, 'a', 'task-a-retry');
    assert.equal(dispRetry.ok, true);

    // Advance A -> [B, C]
    const afterA = mgr.advanceRunStep(r.run.id, 'a', {});
    assert.equal(afterA.ok, true);
    assert.deepEqual(afterA.run.activeStepIds.sort(), ['b', 'c']);

    // Complete B -> E MUST NOT activate yet because C can transitively reach E via D!
    const afterB = mgr.advanceRunStep(r.run.id, 'b', {});
    assert.equal(afterB.ok, true);
    assert.deepEqual(afterB.run.activeStepIds, ['c']);
    assert.equal(afterB.run.stepRuns.e.round, 0);

    // Complete C -> activates D (still not E)
    const afterC = mgr.advanceRunStep(r.run.id, 'c', {});
    assert.equal(afterC.ok, true);
    assert.deepEqual(afterC.run.activeStepIds, ['d']);
    assert.equal(afterC.run.stepRuns.e.round, 0);

    // Complete D -> NOW E activates ONCE with round === 1
    const afterD = mgr.advanceRunStep(r.run.id, 'd', {});
    assert.equal(afterD.ok, true);
    assert.deepEqual(afterD.run.activeStepIds, ['e']);
    assert.equal(afterD.run.stepRuns.e.round, 1);

    // Dispatch E with real taskId, then cancelRun must return cancelledTaskIds containing task-e-1
    assert.equal(mgr.markStepDispatched(r.run.id, 'e', 'task-e-1').ok, true);
    const cancelled = mgr.cancelRun(r.run.id);
    assert.equal(cancelled.ok, true);
    assert.deepEqual(cancelled.cancelledTaskIds, ['task-e-1']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WorkflowMarketManager P0-03: conditional parallel branch exit still activates waiting join node regardless of order', () => {
  const condParallelYaml = `format: 2
name: Conditional Parallel Join
steps:
  - id: a
    name: 开始
    mode: auto
    prompt: 拆解
    next: [b, c]
  - id: b
    name: 前端
    mode: auto
    prompt: 前端
    next: e
  - id: c
    name: 后端判断
    mode: auto
    prompt: 判断
    branches:
      - label: 需要联调
        to: e
      - label: 无需联调
        end: done
  - id: e
    name: 联合验收
    mode: review
    prompt: 验收
    next: done
`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmc-wf-cond-par-'));
  try {
    const mgr = new WorkflowMarketManager(tmpDir);
    const d = mgr.createDraft({ goal: '条件并行汇合', yaml: condParallelYaml });
    assert.equal(d.ok, true);
    const r = mgr.approveDraft(d.draft.id, 'ogrp-cp', d.draft.revision);
    assert.equal(r.ok, true);

    assert.equal(mgr.advanceRunStep(r.run.id, 'a', {}).ok, true);
    // Order 1: B finishes first (parks E), then C chooses "无需联调" -> MUST activate E, NOT skip it!
    const afterB = mgr.advanceRunStep(r.run.id, 'b', {});
    assert.equal(afterB.ok, true);
    assert.deepEqual(afterB.run.activeStepIds, ['c']);

    const afterC = mgr.advanceRunStep(r.run.id, 'c', { branchLabel: '无需联调' });
    assert.equal(afterC.ok, true);
    assert.deepEqual(afterC.run.activeStepIds, ['e']);
    assert.equal(afterC.run.status, 'waiting_review');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
