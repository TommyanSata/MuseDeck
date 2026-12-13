const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '../../electron/staffing.ts'), 'utf8');
const js = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const api = {};
require('node:vm').runInNewContext(js, { exports: api });
test('Department planner combines profile, project, daily capabilities and enabled model pool', () => {
  const cli = {
    id: 'codex',
    installed: true,
    models: ['builtin'],
    config: { enabled: true, defaultModel: 'general', scannedModels: ['general', 'research-pro'] },
  };
  const state = { userProfile: { profession: '博士' }, projects: [{ name: '网站开发' }] };
  const cache = { digest: 'research-pro 文献检索', sources: [] };
  const list = api.suggestPosts(state, [cli], cache);
  assert.equal(list[0].model, 'research-pro');
  assert.ok(list.some((x) => x.department === '软件工程部'));
  assert.equal(api.modelsFor(cli).includes('builtin'), false);
  cli.config.allowedModels = ['general'];
  assert.ok(api.suggestPosts(state, [cli], cache).every((x) => x.model === 'general'));
  const reply = 'TAG' + JSON.stringify([list[0]]) + 'TAG';
  assert.equal(api.parseProposal(reply, 'TAG', [cli]).length, 0);
  cli.config.enabled = false;
  assert.equal(api.suggestPosts(state, [cli], cache).length, 0);
});
