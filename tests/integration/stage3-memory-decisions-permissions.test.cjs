const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { TieredMemoryStore } = require('../../dist-electron/tieredMemory');
const { DecisionCardStore, DECISION_UNDO_GRACE_MS } = require('../../dist-electron/decisionCards');
const {
  PERMISSION_TIERS,
  capWorkflowStepPermission,
  mapPermissionToCliFlags,
  levelToRank
} = require('../../dist-electron/permissionLadder');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage3-test-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('三层提案式记忆：项目层直写+一键Undo，全局层AI写入强制提案审批，注入优先级 project > role > global', () => {
  const dir = path.join(root, 'mem');
  const store1 = new TieredMemoryStore(dir);

  // Project layer direct write + update + undo
  const p1 = store1.upsert({
    layer: 'project',
    projectId: 'proj-1',
    title: '构建规范',
    content: '使用 pnpm build',
    source: 'muse'
  });
  assert.equal(p1.status, 'active');

  const p1Updated = store1.upsert({
    layer: 'project',
    projectId: 'proj-1',
    title: '构建规范',
    content: '改用 npm run build',
    source: 'cli'
  });
  assert.equal(p1Updated.content, '改用 npm run build');
  assert.equal(store1.undoWrite(p1Updated.id), true);
  assert.equal(store1.list({ layer: 'project', projectId: 'proj-1' })[0].content, '使用 pnpm build');

  // Role layer
  store1.upsert({
    layer: 'role',
    memberId: 'mem-codex',
    title: '代码风格',
    content: '优先纯函数与单测',
    source: 'muse'
  });

  // Global layer from Muse MUST stay proposed until approved
  const gProp = store1.upsert({
    layer: 'global',
    title: '回复风格',
    content: '汇报先给结论再给细节',
    source: 'muse'
  });
  assert.equal(gProp.status, 'proposed');
  assert.equal(store1.listPendingProposals().length, 1);
  assert.ok(!store1.buildInjectedMemoryBlock({ projectId: 'proj-1', memberId: 'mem-codex' }).includes('汇报先给结论'));

  store1.approveProposal(gProp.id);
  const block = store1.buildInjectedMemoryBlock({ projectId: 'proj-1', memberId: 'mem-codex' });
  const idxProj = block.indexOf('项目层记忆');
  const idxRole = block.indexOf('员工岗位记忆');
  const idxGlob = block.indexOf('全局偏好记忆');
  assert.ok(idxProj >= 0 && idxRole > idxProj && idxGlob > idxRole);

  // Persistence across reload
  const store2 = new TieredMemoryStore(dir);
  assert.equal(store2.list({ layer: 'global', status: 'active' }).length, 1);
});

test('跨 CLI 四级统一权限阶梯与工作流步骤只降不升安全上限', () => {
  assert.equal(PERMISSION_TIERS.length, 4);
  assert.equal(levelToRank('ask_review'), 1);
  assert.equal(levelToRank('turbo'), 4);

  // Unattended workflow step caps turbo -> auto
  assert.equal(capWorkflowStepPermission('turbo', { unattendedStep: true }), 'auto');
  // Step cap only lowers, never escalates
  assert.equal(capWorkflowStepPermission('default', { stepCap: 'turbo', unattendedStep: false }), 'default');
  assert.equal(capWorkflowStepPermission('auto', { stepCap: 'ask_review', unattendedStep: false }), 'ask_review');

  assert.deepEqual(mapPermissionToCliFlags('claude', 'ask_review'), ['--permission-mode', 'plan']);
  assert.deepEqual(mapPermissionToCliFlags('codex', 'default'), ['--ask-for-approval', 'on-request', '--sandbox', 'workspace-write']);
  assert.deepEqual(mapPermissionToCliFlags('gemini', 'auto'), ['--yolo']);
});

test('Decision Cards 创建校验、拍板决策与持久化', () => {
  const dir = path.join(root, 'dec');
  assert.equal(DECISION_UNDO_GRACE_MS, 1200);
  const store1 = new DecisionCardStore(dir);

  assert.throws(() =>
    store1.create({
      title: '单选项非法',
      prompt: '',
      source: 'muse',
      options: [{ label: '唯一', summary: 's', then: 't' }]
    })
  );

  const card = store1.create({
    title: '数据库选型',
    preview: '选型预览',
    prompt: '请选择本地持久化方案',
    source: 'muse',
    threadId: 'main',
    options: [
      { label: 'SQLite', summary: '单文件零运维', then: '初始化 sqlite schema', badge: '推荐' },
      { label: 'JSON', summary: '极简轻量', then: '写入 state.json' }
    ]
  });
  assert.equal(card.status, 'pending');
  assert.equal(card.options.length, 2);

  const decided = store1.decide(card.id, card.options[0].id);
  assert.ok(decided);
  assert.equal(decided.card.status, 'decided');
  assert.equal(decided.option.label, 'SQLite');

  const store2 = new DecisionCardStore(dir);
  assert.equal(store2.list().find(c=>c.id===card.id).preview,'选型预览');
  assert.equal(store2.list({ status: 'decided' }).length, 1);
});
