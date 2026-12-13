const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { installElectronMock, REPO_ROOT } = require('./_electronMock.cjs');

const { verifyReleaseArtifacts } = require(path.join(REPO_ROOT, 'scripts/verify-release-artifacts.cjs'));
const { prepareReleaseNotes, NOTICE_START, NOTICE_END } = require(path.join(
  REPO_ROOT,
  'scripts/prepare-release-notes.cjs'
));

function createMockReleaseWorkspace(version = '1.3.0', lockRootVer = version, lockPkgVer = version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-relguard-'));
  const artDir = path.join(dir, 'all-artifacts');
  fs.mkdirSync(artDir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'test', version }, null, 2));
  fs.writeFileSync(
    path.join(dir, 'package-lock.json'),
    JSON.stringify({ name: 'test', version: lockRootVer, packages: { '': { version: lockPkgVer } } }, null, 2)
  );
  fs.writeFileSync(
    path.join(dir, `release-notes-v${version}.md`),
    `${NOTICE_START}\n> **升级前请先完全退出 MuseDeck 并备份 fmc-data。**\n${NOTICE_END}\n\n# MuseDeck v${version}\n\n- 完整发布说明\n`
  );
  const files = [
    `MuseDeck-Setup-${version}.exe`,
    `MuseDeck-${version}-arm64.dmg`,
    `MuseDeck-${version}-x64.dmg`,
    `MuseDeck-${version}-x86_64.AppImage`,
    `MuseDeck-${version}-amd64.deb`,
    `MuseDeck-${version}-Android.apk`,
    `MuseDeck-${version}-iOS-unsigned.ipa`
  ];
  for (const f of files) {
    fs.writeFileSync(path.join(artDir, f), Buffer.alloc(64, 1));
  }
  return { dir, artDir, files };
}

test('verifyReleaseArtifacts passes on complete 7-platform set and blocks every failure mode', () => {
  const ws = createMockReleaseWorkspace('1.3.0');
  try {
    // 1. Happy path: all 7 artifacts + matching versions + notes
    const ok = verifyReleaseArtifacts({ rootDir: ws.dir, artifactsDir: ws.artDir, tag: 'v1.3.0' });
    assert.equal(ok.ok, true, ok.errors.join('; '));
    assert.equal(ok.matched.length, 7);

    // 2. Tag version mismatch
    const badTag = verifyReleaseArtifacts({ rootDir: ws.dir, artifactsDir: ws.artDir, tag: 'v1.2.9' });
    assert.equal(badTag.ok, false);
    assert.ok(badTag.errors.some((e) => e.includes('does not match')));

    // 3. Missing one architecture (macOS x64)
    fs.unlinkSync(path.join(ws.artDir, 'MuseDeck-1.3.0-x64.dmg'));
    const missingArch = verifyReleaseArtifacts({ rootDir: ws.dir, artifactsDir: ws.artDir, tag: 'v1.3.0' });
    assert.equal(missingArch.ok, false);
    assert.ok(missingArch.errors.some((e) => e.includes('macOS x64')));

    // Restore x64, truncate Android APK to 0 bytes
    fs.writeFileSync(path.join(ws.artDir, 'MuseDeck-1.3.0-x64.dmg'), Buffer.alloc(64, 1));
    fs.writeFileSync(path.join(ws.artDir, 'MuseDeck-1.3.0-Android.apk'), Buffer.alloc(0));
    const emptyFile = verifyReleaseArtifacts({ rootDir: ws.dir, artifactsDir: ws.artDir, tag: 'v1.3.0' });
    assert.equal(emptyFile.ok, false);
    assert.ok(emptyFile.errors.some((e) => e.includes('Empty artifact')));

    // 4. Lockfile version mismatch
    const badLockWs = createMockReleaseWorkspace('1.3.0', '1.2.3', '1.2.3');
    try {
      const badLock = verifyReleaseArtifacts({
        rootDir: badLockWs.dir,
        artifactsDir: badLockWs.artDir,
        tag: 'v1.3.0'
      });
      assert.equal(badLock.ok, false);
      assert.ok(badLock.errors.some((e) => e.includes('package-lock.json')));
    } finally {
      fs.rmSync(badLockWs.dir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

test('prepareReleaseNotes handles new release, existing manual body, and idempotent re-runs', () => {
  const ws = createMockReleaseWorkspace('1.3.0');
  try {
    // 1. New release (empty existing body) -> full handwritten notes with notice at top
    const fresh = prepareReleaseNotes({ rootDir: ws.dir, tag: 'v1.3.0', existingBody: '' });
    assert.ok(fresh.startsWith(NOTICE_START));
    assert.ok(fresh.includes('# MuseDeck v1.3.0'));

    // 2. Existing manual release body -> prepends notice while preserving manual edits
    const manualBody = '## 人工补充说明\n\n这是发布后手动加的备注内容。';
    const mergedOnce = prepareReleaseNotes({ rootDir: ws.dir, tag: 'v1.3.0', existingBody: manualBody });
    assert.ok(mergedOnce.startsWith(NOTICE_START));
    assert.ok(mergedOnce.includes('这是发布后手动加的备注内容。'));
    assert.equal(mergedOnce.split(NOTICE_START).length - 1, 1);

    // 3. Repeated run on already-merged body -> strictly idempotent, never duplicates
    const mergedTwice = prepareReleaseNotes({ rootDir: ws.dir, tag: 'v1.3.0', existingBody: mergedOnce });
    assert.equal(mergedTwice, mergedOnce);
    assert.equal(mergedTwice.split(NOTICE_START).length - 1, 1);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

test('FmcStore saveState survives missing state.json during runtime backup window', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'musedeck-store-missing-'));
  installElectronMock(tmpDir);
  const { FmcStore } = require(path.join(REPO_ROOT, 'dist-electron/store.js'));
  const store = new FmcStore();
  try {
    const stateFile = path.join(tmpDir, 'fmc-data', 'state.json');
    assert.ok(fs.existsSync(stateFile));
    // Simulate state.json vanishing externally and backup interval elapsed
    fs.unlinkSync(stateFile);
    store.lastBackup = 0;
    store.update((s) => {
      s.permissionLevel = 'ask_review';
    });
    assert.ok(fs.existsSync(stateFile));
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(parsed.permissionLevel, 'ask_review');
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
