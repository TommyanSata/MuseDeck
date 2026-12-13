const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { installElectronMock, REPO_ROOT } = require('./_electronMock.cjs');

test('ProjectBrain 9-doc synthesis, secret redaction, multi-session bindings, incremental external sync & review promotion', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-brain-'));
  installElectronMock(tmpDir);
  try {
    const { ProjectBrainManager } = require(path.join(REPO_ROOT, 'dist-electron/projectBrain.js'));
    const { redactSensitiveText, readLocalCliSessionMessages } = require(path.join(
      REPO_ROOT,
      'dist-electron/sessionScanner.js'
    ));

    // 1. Secret redaction check
    const red = redactSensitiveText(
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abcdef and key sk-proj-1234567890abcdef12345678'
    );
    assert.ok(red.redactedCount >= 2);
    assert.ok(!red.text.includes('sk-proj-1234567890abcdef12345678'));
    assert.ok(!red.text.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'));

    // 2. Build disposable git repo + synthetic Codex JSONL session
    const repoDir = path.join(tmpDir, 'sample-repo');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, 'package.json'),
      JSON.stringify({ name: 'sample-app', version: '0.1.0', dependencies: { react: '^18.0.0', typescript: '^5.0.0' } })
    );
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Sample App\nA research assistant app.\n');
    execFileSync('git', ['init', '-q'], { cwd: repoDir });
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync(
      'git',
      ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init repo'],
      { cwd: repoDir }
    );

    const codexLog = path.join(tmpDir, 'codex-session.jsonl');
    const initialEntries = [
      { type: 'session_meta', timestamp: '2026-12-10T10:00:00Z', payload: { session_id: 'codex-sess-001', cwd: repoDir } },
      {
        type: 'response_item',
        timestamp: '2026-12-10T10:01:00Z',
        payload: { role: 'user', content: '原始需求：构建文献管理平台，禁止修改旧数据表结构，API key 是 sk-1234567890abcdefghij' }
      },
      {
        type: 'response_item',
        timestamp: '2026-12-10T10:02:00Z',
        payload: { role: 'assistant', content: '采用 React + SQLite 架构分层方案。已完成初始化；待办：补充移动端适配。' }
      }
    ];
    fs.writeFileSync(codexLog, initialEntries.map((x) => JSON.stringify(x)).join('\n') + '\n');

    // Verify full read + redaction
    const parsed = readLocalCliSessionMessages('codex', codexLog, { redact: true });
    assert.equal(parsed.totalMessages, 2);
    assert.ok(parsed.redactedCount >= 1);
    assert.ok(!parsed.messages[0].content.includes('sk-1234567890abcdefghij'));

    // 3. Onboard into ProjectBrain (stored ONLY in tmpDir AppData, never polluting repoDir!)
    const brain = new ProjectBrainManager(tmpDir);
    const built = brain.initializeFromOnboarding({
      projectId: 'proj-sample',
      projectName: 'Sample App',
      repoPath: repoDir,
      takeoverMode: 'readonly',
      redactSecrets: true,
      sessions: [
        {
          cliId: 'codex',
          externalSessionId: 'codex-sess-001',
          filePath: codexLog,
          cwd: repoDir,
          title: '文献管理初始开发'
        }
      ]
    });

    assert.equal(Object.keys(built.docs).length, 9);
    assert.ok(built.docs.requirements.includes('文献管理平台'));
    assert.ok(built.docs.conventions.includes('禁止修改旧数据表结构'));
    assert.ok(!built.docs.requirements.includes('sk-1234567890abcdefghij'));
    assert.equal(fs.existsSync(path.join(repoDir, '.musedeck')), false, 'Must not pollute repo directory');

    // Verify readonly governance blocks employee code modifications
    assert.equal(brain.checkCanModifyCode('proj-sample', 'employee').allowed, false);
    brain.updateGovernance({ id: 'proj-sample', name: 'Sample App', repoPath: repoDir }, { takeoverMode: 'multi_cli' });
    assert.equal(brain.checkCanModifyCode('proj-sample', 'employee').allowed, true);

    // Verify primary resume binding lookup
    const binding = brain.getPrimaryResumeBinding('proj-sample', 'codex');
    assert.ok(binding && binding.externalSessionId === 'codex-sess-001' && binding.resumeSupported);

    // 4. Simulate new external turns appended in Codex official GUI -> detect & incrementally sync
    fs.appendFileSync(
      codexLog,
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-12-10T12:00:00Z',
        payload: { role: 'user', content: '在 Codex 官方客户端又补充了 PDF 解析功能' }
      }) + '\n'
    );
    const proj = { id: 'proj-sample', name: 'Sample App', repoPath: repoDir };
    const delta = brain.detectExternalDelta(proj);
    assert.equal(delta.hasChanges, true);
    assert.equal(delta.updatedSessions.length, 1);
    assert.equal(delta.updatedSessions[0].newMessages, 1);

    const synced = brain.syncExternalDelta(proj, { includeNewSessions: false });
    assert.equal(synced.syncedMessages, 1);
    assert.ok(synced.snapshot.docs.progress.includes('外部进度增量同步'));

    // 5. Record task completion & accept review -> automatically promotes to progress.md
    const rev = brain.recordTaskCompletion({
      project: proj,
      taskId: 't-100',
      memberName: 'Claude 架构师',
      cliId: 'claude',
      summary: '已完成数据库索引优化并补全 12 项单元测试',
      changedFiles: ['src/db.ts'],
      succeeded: true
    });
    assert.equal(rev.status, 'pending_review');
    const afterReview = brain.reviewTaskRecord(proj, rev.id, 'accepted', '老板', 'LGTM');
    assert.ok(afterReview.docs.progress.includes('已完成数据库索引优化并补全 12 项单元测试'));

    const repeated = brain.reviewTaskRecord(proj, rev.id, 'accepted', '另一端');
    assert.equal(repeated.docs.progress,afterReview.docs.progress);
    assert.throws(()=>brain.reviewTaskRecord(proj,rev.id,'rejected','手机'),/已经处理/);
    assert.equal(brain.getSnapshot(proj).meta.governance.reviews[0].status,'accepted');
    brain.setPrimaryBinding(proj.id,binding.id,'engineer-a');
    assert.equal(brain.getPrimaryResumeBinding(proj.id,'codex','engineer-a').id,binding.id);
    assert.equal(brain.getPrimaryResumeBinding(proj.id,'codex','engineer-b'),null);
    brain.updateDoc(proj,'progress','manual edit');
    const [version] = brain.revisions(proj.id,'progress');
    assert.equal(brain.revisions(proj.id,'progress',version.id)[0].body,afterReview.docs.progress);
    const onboardAgain=brain.initializeFromOnboarding({projectId:proj.id,projectName:proj.name,repoPath:repoDir,
      takeoverMode:'multi_cli',redactSecrets:true,sessions:[]});
    assert.equal(onboardAgain.docs.progress,'manual edit');
    assert.equal(brain.getSnapshot(proj).docs.progress,'manual edit');

    // 6. Export Markdown on demand -> creates 12 files (9 docs + 3 archive files)
    const exportDir = path.join(tmpDir, 'exported-brain');
    const exp = brain.exportBrainToMarkdown(proj, exportDir);
    assert.equal(exp.ok, true);
    assert.equal(exp.fileCount, 12);
    assert.ok(fs.existsSync(path.join(exportDir, 'overview.md')));
    assert.ok(fs.existsSync(path.join(exportDir, 'EXTERNAL_SESSIONS.md')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CliRunner strict worktree isolation aborts dispatch instead of falling back to main repo when worktree fails', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-wt-'));
  installElectronMock(tmpDir);
  try {
    const { CliRunner } = require(path.join(REPO_ROOT, 'dist-electron/cliRunner.js'));
    const nonGitDir = path.join(tmpDir, 'not-a-git-repo');
    fs.mkdirSync(nonGitDir, { recursive: true });
    const addedMessages = [];
    const mockStore = {
      getState: () => ({
        projects: [{ id: 'p1', name: 'Test', repoPath: nonGitDir }],
        cliConfigs: { codex: { enabled: true, defaultModel: 'gpt-5' } },
        sessions: []
      }),
      addMessage: (m) => {
        const msg = { id: 'm-' + addedMessages.length, ...m };
        addedMessages.push(msg);
        return msg;
      },
      updateMessage: () => {}
    };
    const runner = new CliRunner(mockStore, () => {});
    const info = await runner.dispatch({
      projectId: 'p1',
      agentId: 'codex',
      prompt: 'edit file',
      source: 'user',
      repoPath: nonGitDir,
      useWorktree: true
    });
    assert.equal(info.status, 'error');
    assert.ok(info.output.includes('隔离工作树创建失败，已中止派单以保护原目录'));
    assert.equal(fs.existsSync(path.join(nonGitDir, '.fmc-worktrees')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Codex uses parent command options before resume and read-only policy blocks unverified providers', async ()=>{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'fmc-policy-'));
  installElectronMock(tmp);
  try {
    const {CliRunner} = require('../../dist-electron/cliRunner.js');
    const {ProjectBrainManager} = require('../../dist-electron/projectBrain.js');
    const project={id:'x',name:'x',repoPath:tmp};
    const store={getState:()=>({projects:[project],cliConfigs:{},permissionLevel:'turbo'})};
    const runner=new CliRunner(store,()=>{});
    runner.projectBrain=new ProjectBrainManager(tmp);
    runner.projectBrain.updateGovernance(project,{takeoverMode:'readonly'});
    const blocked=await runner.dispatch({projectId:'x',agentId:'claude',source:'user',prompt:'edit'});
    assert.equal(blocked.status,'error');
    assert.match(blocked.output,/只读/);
    const {args}=runner.buildCommand('codex','question','', '',undefined,'ask_review',undefined,'thread');
    assert.ok(args.indexOf('--sandbox')>=0 && args.indexOf('--sandbox')<args.indexOf('resume'));
    assert.equal(args[args.indexOf('--sandbox')+1],'read-only');
    assert.deepEqual(args.slice(-3),['resume','thread','-']);
    assert.ok(!runner.buildCommand('codex','question','','').args.includes('--full-auto'));
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
});
