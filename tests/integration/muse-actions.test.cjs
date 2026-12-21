const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { installElectronMock } = require('./_electronMock.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-actions-'));
installElectronMock(dir);
const { FmcStore } = require('../../dist-electron/store');
const { GroupOrgManager } = require('../../dist-electron/groupOrgManager');
const { ProjectBrainManager } = require('../../dist-electron/projectBrain');
const { MuseActions } = require('../../dist-electron/museActions');
const { intent, catalog } = require('../../dist-electron/actionCatalog');
const { readLocalCliSessionMessages } = require('../../dist-electron/sessionScanner');

test('Local routing keeps conversation available and understands management requests', () => {
  for (const [text, kind] of Object.entries({
    创建科研写作部: 'department',
    在科研写作部建一个文献调研组: 'team',
    根据画像搭建部门: 'plan',
    '读取本地 Codex 的对话记录': 'import',
    '导入 Antigravity 项目': 'import',
    这个软件支持哪些功能: 'help',
    帮我修改默认模型: 'cli',
    '//修改默认模型': undefined,
    '帮我开发 MuseDeck': undefined,
    不要建项目群: undefined,
    确认: undefined,
  }))
    assert.equal(intent(text), kind, text);
});
test('Muse actions: real store, consent, multi-device claim, settings, staff and scoped import', async () => {
  const store = new FmcStore(path.join(dir, 'data'));
  const state = () => store.getState();
  const repo = path.join(dir, 'demo');
  fs.mkdirSync(repo);
  const file = path.join(dir, 'codex.jsonl');
  const key = 'sk-proj-1234567890abcdef12345678';
  fs.writeFileSync(
    file,
    [
      { type: 'session_meta', payload: { session_id: 'session-one', cwd: repo } },
      { type: 'response_item', payload: { role: 'user', content: '项目细节 ' + key } },
      { type: 'response_item', payload: { role: 'assistant', content: '草稿未公开' } },
    ]
      .map((v) => JSON.stringify({ ...v, timestamp: '2026-12-10T10:02:00Z' }))
      .join('\n') + '\n'
  );
  store.update((s) => {
    s.cliConfigs.codex = {
      enabled: true,
      apiKey: key,
      baseUrl: '',
      defaultModel: 'first',
      scannedModels: ['first', 'second'],
      authMode: 'api_key',
    };
  });
  const org = new GroupOrgManager({
    store,
    runner: {},
    mdDocManager: { publishMarkdown: () => ({ id: 'brief', mdPath: path.join(dir, 'brief.md') }) },
    projectBrain: new ProjectBrainManager(dir),
    onStateChanged: () => {},
    sendToMuseChat: async () => {
      throw Error('unexpected send');
    },
  });
  let scans = 0;
  const service = new MuseActions(
    store,
    org,
    async () => [{ name: 'Codex', id: 'codex', installed: true, config: state().cliConfigs.codex, models: [] }],
    () => ({ digest: '', sources: [] }),
    () => {},
    (_, opts) => {
      scans++;
      assert.deepEqual(opts.providers, ['codex']);
      return [readLocalCliSessionMessages('codex', file, { redact: true }).meta];
    }
  );
  const req = async (r, actor = 'desktop') => {
    const v = await service.request(actor, r);
    assert.equal(v.error, undefined, JSON.stringify(v.error));
    assert.ok(!JSON.stringify(v).includes(key));
    return v;
  };
  const open = async (kind, text) => (await req({ op: 'open', kind, text })).form;
  const submit = (form, values = {}) => req({ op: 'submit', id: form.id, values });
  const confirm = (t, actor) => req({ op: 'confirm', id: t.id }, actor);
  try {
    service.suggest('import', '导入 Codex');
    assert.equal((await req({ op: 'poll' })).suggestion.kind, 'import');
    for (const name of Object.keys(catalog)) assert.ok((await open(name)).title, name);
    assert.equal(scans, 0);
    let form = await open('department', '帮我建立一个科研写作部');
    assert.equal(form.fields[0].value, '科研写作部');
    assert.ok((await service.request('mobile:1', { op: 'submit', id: form.id })).error);
    const { ticket } = await submit(form);
    const count = () => state().orgDepartments.filter((d) => d.name === '科研写作部').length;
    assert.equal(count(), 0);
    await Promise.all([confirm(ticket, 'mobile:1'), confirm(ticket)]);
    assert.equal(count(), 1);
    assert.equal((await confirm(ticket)).ticket.status, 'done');
    const team = (await submit(await open('team', '科研写作部建一个文献调研组'))).ticket;
    await confirm(team);
    assert.ok(state().orgDepartments.some((d) => d.teams?.includes('文献调研组')));
    form = (await submit(await open('hire', '科研写作部'))).form;
    const post = (await submit(form, { name: '检索专员', model: 'second', team: '文献调研组', rank: 'lead' }))
      .ticket;
    assert.equal((await confirm(post)).ticket.status, 'done');
    assert.ok(state().orgMembers.some((m) => m.nickname === '检索专员' && m.model === 'second' && m.isTeamLead));
    const cli = (await submit(await open('cli'))).form;
    assert.ok(
      (await service.request('desktop', { op: 'submit', id: cli.id, values: { model: 'missing' } })).error
    );
    const change = (await submit(cli, { model: 'second', pool: ['second'] })).ticket;
    await confirm(change, 'mobile:1');
    assert.equal(state().cliConfigs.codex.defaultModel, 'second');
    assert.equal(state().cliConfigs.codex.apiKey, key);
    const before={...state().workflow};
    const proposal=(await req({op:'open',kind:'workflow',text:'采用秘书建议'},'mobile:1')).ticket;
    assert.deepEqual(state().workflow,before);
    await confirm(proposal,'mobile:1');
    assert.equal(state().workflow.projectSecretary,'materials');
    assert.equal(state().workflow.modelRoutingMode,'muse_auto');
    assert.equal(state().workflow.tokenBudget,before.tokenBudget);
    const stale = (await submit(await open('workflow'), { rounds: '12' })).ticket;
    const display = (await submit(await open('display'), { size: 'large' })).ticket;
    await confirm(display);
    assert.equal(state().settings.fontSize, 'large');
    assert.equal((await confirm(stale)).ticket.status, 'failed');
    assert.notEqual(state().workflow.maxAutoRounds, 12);
    const cancel = (await submit(await open('workflow'), { rounds: '14' })).ticket;
    await req({ op: 'cancel', id: cancel.id });
    assert.equal((await confirm(cancel)).ticket.status, 'cancelled');
    assert.notEqual(state().workflow.maxAutoRounds, 14);
    form = await open('import', '导入 Codex 项目');
    assert.equal(scans, 0);
    const repos = await submit(form);
    assert.equal(scans, 1);
    const selection = await submit(repos.form);
    const selected = await submit(selection.form, { sessions: ['0'] });
    assert.match(selected.preview, /草稿未公开/);
    assert.ok(!JSON.stringify(await req({ op: 'poll' }, 'mobile:1')).includes('草稿未公开'));
    assert.ok(!state().projects.some((p) => p.repoPath === repo));
    const imported = (await confirm(selected.ticket)).ticket;
    assert.equal(imported.status, 'done', imported.message);
    assert.ok(state().orgGroups.some((g) => g.id === imported.groupId));
    assert.ok(state().projects.some((p) => p.repoPath === repo));
    const expired = (await submit(await open('display'), { size: 'small' })).ticket;
    const now = Date.now;
    try {
      Date.now = () => now() + 610000;
      assert.ok((await service.request('mobile:1', { op: 'confirm', id: expired.id })).error);
    } finally {
      Date.now = now;
    }
    assert.equal(state().settings.fontSize, 'large');
  } finally {
    store.close?.();
  }
});
