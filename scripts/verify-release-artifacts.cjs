#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Verifies version metadata consistency, release notes presence, and all 7 expected
 * multi-platform release artifacts before any GitHub Release mutation occurs.
 */
function verifyReleaseArtifacts(opts) {
  const rootDir = path.resolve(opts.rootDir || path.join(__dirname, '..'));
  const artifactsDir = path.resolve(opts.artifactsDir);
  const tag = String(opts.tag || '').trim();
  const errors = [];

  if (!/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
    errors.push(`Invalid release tag format: "${tag}" (expected vX.Y.Z)`);
  }

  const pkgPath = path.join(rootDir, 'package.json');
  const lockPath = path.join(rootDir, 'package-lock.json');
  if (!fs.existsSync(pkgPath)) {
    errors.push(`Missing package.json at ${pkgPath}`);
    return { ok: false, errors, matched: [] };
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const version = String(pkg.version || '').trim();
  if (!version) {
    errors.push('package.json is missing version');
  }

  if (tag && version && tag !== `v${version}`) {
    errors.push(`Release tag "${tag}" does not match package.json version "${version}" (expected "v${version}")`);
  }

  if (!fs.existsSync(lockPath)) {
    errors.push(`Missing package-lock.json at ${lockPath}`);
  } else {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (lock.version !== version) {
      errors.push(`package-lock.json root version "${lock.version}" != package.json version "${version}"`);
    }
    const rootPkgVer = lock.packages && lock.packages[''] ? lock.packages[''].version : undefined;
    if (rootPkgVer !== version) {
      errors.push(`package-lock.json packages[""].version "${rootPkgVer}" != package.json version "${version}"`);
    }
  }

  const notesFile = path.join(rootDir, `release-notes-${tag}.md`);
  if (!fs.existsSync(notesFile)) {
    errors.push(`Missing release notes file: release-notes-${tag}.md`);
  } else if (fs.readFileSync(notesFile, 'utf8').trim().length < 20) {
    errors.push(`Release notes file is empty or too short: release-notes-${tag}.md`);
  }

  if (!fs.existsSync(artifactsDir) || !fs.statSync(artifactsDir).isDirectory()) {
    errors.push(`Artifacts directory not found: ${artifactsDir}`);
    return { ok: false, errors, matched: [] };
  }

  const files = fs
    .readdirSync(artifactsDir)
    .filter((f) => fs.statSync(path.join(artifactsDir, f)).isFile());

  const vEsc = escapeRegExp(version);
  const expectedSpecs = [
    {
      label: 'Windows x64 installer (.exe)',
      pattern: new RegExp(`^MuseDeck-Setup-${vEsc}\\.exe$`, 'i')
    },
    {
      label: 'macOS arm64 (.dmg)',
      pattern: new RegExp(`^MuseDeck-${vEsc}-(?:mac-)?arm64\\.dmg$`, 'i')
    },
    {
      label: 'macOS x64 (.dmg)',
      pattern: new RegExp(`^MuseDeck-${vEsc}-(?:mac-)?x64\\.dmg$`, 'i')
    },
    {
      label: 'Linux x64 (.AppImage)',
      pattern: new RegExp(`^MuseDeck-${vEsc}-(?:x86_64|linux-x64|amd64)\\.AppImage$`, 'i')
    },
    {
      label: 'Linux x64 (.deb)',
      pattern: new RegExp(`^MuseDeck-${vEsc}-(?:amd64|x64|linux-x64)\\.deb$`, 'i')
    },
    {
      label: 'Android signed (.apk)',
      pattern: new RegExp(`^MuseDeck-${vEsc}-Android\\.apk$`, 'i')
    },
    {
      label: 'iOS unsigned (.ipa)',
      pattern: new RegExp(`^MuseDeck-${vEsc}-iOS-unsigned\\.ipa$`, 'i')
    }
  ];

  const matched = [];
  for (const spec of expectedSpecs) {
    const hit = files.find((f) => spec.pattern.test(f));
    if (!hit) {
      errors.push(`Missing required artifact: ${spec.label} (expected pattern ${spec.pattern})`);
      continue;
    }
    const full = path.join(artifactsDir, hit);
    const size = fs.statSync(full).size;
    if (size <= 0) {
      errors.push(`Empty artifact (0 bytes): ${hit} [${spec.label}]`);
      continue;
    }
    matched.push({ label: spec.label, file: hit, size });
  }

  return {
    ok: errors.length === 0,
    version,
    tag,
    notesFile,
    matched,
    errors
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let tag = '';
  let artifactsDir = 'all-artifacts';
  let rootDir = path.join(__dirname, '..');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tag' && args[i + 1]) tag = args[++i];
    else if (args[i] === '--dir' && args[i + 1]) artifactsDir = args[++i];
    else if (args[i] === '--root' && args[i + 1]) rootDir = args[++i];
  }
  const result = verifyReleaseArtifacts({ tag, artifactsDir, rootDir });
  if (!result.ok) {
    console.error('[verify-release-artifacts] FAILED:');
    for (const err of result.errors) console.error('  - ' + err);
    process.exit(1);
  }
  console.log(`[verify-release-artifacts] OK (${result.tag}, ${result.matched.length}/7 artifacts verified):`);
  for (const item of result.matched) {
    console.log(`  ✓ ${item.label}: ${item.file} (${item.size} bytes)`);
  }
}

module.exports = { verifyReleaseArtifacts };
