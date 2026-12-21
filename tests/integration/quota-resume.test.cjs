const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { installElectronMock, REPO_ROOT } = require('./_electronMock.cjs');

test('Group chat quota exhaustion -> @Muse总管 schedule -> duplicate guard -> auto-resume & cancel', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-quota-int-'));
  installElectronMock(tmpDir);

  const { FmcStore } = require(path.join(REPO_ROOT, 'dist-electron/store.js'));
  const { GroupOrgManager } = require(path.join(REPO_ROOT, 'dist-electron/groupOrgManager.js'));

  const store = new FmcStore(path.join(tmpDir, 'fmc-data'));
  let org;
  try {
    store.update((s) => {
      s.settings.projectRoot = tmpDir;
      s.cliConfigs.antigravity = {
        ...(s.cliConfigs.antigravity || {}),
        enabled: true,
        authMode: 'oauth',
        apiProtocol: 'openai',
        apiKey: '',
        baseUrl: '',
        defaultModel: 'gemini-3.1-pro',
        extraArgs: ''
      };
      s.cliConfigs.codex = {
        ...(s.cliConfigs.codex || {}),
        enabled: true,
        authMode: 'oauth',
        apiProtocol: 'openai',
        apiKey: '',
        baseUrl: '',
        defaultModel: 'gpt-5.4',
        extraArgs: ''
      };
    });

    // Pure deterministic mock QuotaManager (no external CLI login required on CI)
    const futureReset = new Date(Date.now() + 30 * 60_000).toISOString();
    let mockRemaining = 0;
    const cooldowns = new Map();
    const mockQuotas = {
      async getRecoveryEstimate(cliId, model) {
        const snap = await this.getQuota(cliId);
        return {
          cliId,
          bucketLabel: cliId === 'antigravity' ? `Gemini (${model || 'default'}) · 5h 限额` : 'Codex · 5h 限额',
          remainingPct: mockRemaining,
          resetAt: futureReset,
          source: 'mock-quota',
          snapshot: {
            ...snap,
            health: mockRemaining > 0 ? 'healthy' : 'exhausted'
          }
        };
      },
      async getQuota(cliId) {
        const cd = cooldowns.get(cliId);
        return {
          cliId,
          source: 'mock-quota',
          window5hRemainingPct: cd && cd.until > Date.now() ? 0 : mockRemaining,
          window5hResetAt: cd && cd.until > Date.now() ? new Date(cd.until).toISOString() : futureReset,
          window7dRemainingPct: 80,
          runtimeExhaustedUntil: cd && cd.until > Date.now() ? new Date(cd.until).toISOString() : undefined,
          runtimeExhaustedReason: cd ? cd.reason : undefined
        };
      },
      markRuntimeExhausted(cliId, reason, durationMs) {
        cooldowns.set(cliId, { reason, until: Date.now() + durationMs });
      },
      isRuntimeExhausted(cliId) {
        const cd = cooldowns.get(cliId);
        if (!cd || cd.until <= Date.now()) {
          cooldowns.delete(cliId);
          return false;
        }
        return true;
      },
      getRuntimeExhausted(cliId) {
        const cd = cooldowns.get(cliId);
        if (!cd || cd.until <= Date.now()) return null;
        return { until: new Date(cd.until).toISOString(), reason: cd.reason };
      },
      clearRuntimeExhausted(cliId) {
        cooldowns.delete(cliId);
      }
    };

    const dispatchedTasks = [];
    const wokeMuseTexts = [];
    const fakeRunner = {
      async dispatch(req) {
        const info = {
          taskId: `task-sim-${dispatchedTasks.length + 1}`,
          projectId: req.projectId,
          agentId: req.agentId,
          model: req.model || 'default',
          status: 'running',
          output: '',
          startedAt: new Date().toISOString()
        };
        dispatchedTasks.push({ req, info });
        return info;
      },
      listTasks: () => dispatchedTasks.map((x) => x.info)
    };

    org = new GroupOrgManager({
      store,
      runner: fakeRunner,
      spaceManager: { listSpaces: () => [] },
      mdDocManager: { listDocs: () => [] },
      quotaManager: mockQuotas,
      onStateChanged: () => {},
      onWakeMuse: async (text) => {
        wokeMuseTexts.push(text);
      }
    });

    const grp = org.createProjectGroup({ name: '限额自动续跑测试群' });
    const { member } = org.addMemberToGroup(grp.id, {
      cliId: 'antigravity',
      nickname: 'Antigravity 全栈',
      model: 'gemini-3.1-pro'
    });

    await org.dispatchToMember({
      groupId: grp.id,
      memberId: member.id,
      upstreamMemberId: 'org-muse',
      prompt: '请实现新的数据可视化看板并输出单测'
    });
    assert.equal(dispatchedTasks.length, 1);

    // Exhaust quota -> triggers @Muse总管 & persists waiting resume record
    org.handleTaskFinished({
      ...dispatchedTasks[0].info,
      status: 'error',
      output: 'Error 429: 5-hour quota limit exceeded',
      quotaExhausted: true,
      quotaReason: 'Antigravity 5h 限额耗尽',
      finishedAt: new Date().toISOString(),
      exitCode: 1
    });

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && (store.getState().orgPendingQuotaResumes || []).length === 0) {
      await new Promise((r) => setTimeout(r, 40));
    }
    const resumes = store.getState().orgPendingQuotaResumes || [];
    assert.equal(resumes.length, 1);
    const rec = resumes[0];
    assert.equal(rec.status, 'waiting');
    assert.equal(rec.cliId, 'antigravity');
    assert.ok(wokeMuseTexts.length >= 1);

    // Quota recovered -> auto-resume succeeds once
    mockRemaining = 90;
    const resumeResult = await org.executePendingQuotaResume(rec.id, false);
    assert.equal(resumeResult.ok, true);
    assert.equal(dispatchedTasks.length, 2);
    assert.ok(dispatchedTasks[1].req.prompt.includes('额度恢复自动续跑通知'));

    // Duplicate trigger on already-resumed record must NOT dispatch a 3rd time
    const dupResult = await org.executePendingQuotaResume(rec.id, false);
    assert.equal(dupResult.ok, false);
    assert.equal(dispatchedTasks.length, 2);

    // Proactive pre-check during cooldown + cancel flow
    mockQuotas.markRuntimeExhausted('codex', '模拟 Codex 5h 冷却', 10 * 60_000);
    const { member: codexMember } = org.addMemberToGroup(grp.id, {
      cliId: 'codex',
      nickname: 'Codex 工程师',
      model: 'gpt-5.4'
    });
    await org.dispatchToMember({
      groupId: grp.id,
      memberId: codexMember.id,
      upstreamMemberId: 'org-muse',
      prompt: '补充后端接口测试'
    });
    const waitingCodex = (store.getState().orgPendingQuotaResumes || []).find(
      (r) => r.memberId === codexMember.id && r.status === 'waiting'
    );
    assert.ok(waitingCodex);
    const cancelRes = org.cancelQuotaResume(waitingCodex.id);
    assert.equal(cancelRes.ok, true);
  } finally {
    if (org) org.stop();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
