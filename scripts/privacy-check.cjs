#!/usr/bin/env node
/**
 * Upload Privacy Gate (inspired by TaroBird's `privacy:staged` check).
 * Scans tracked or staged repository files for accidental personal paths, secrets,
 * or internal-only docs before committing/releasing.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const mode = process.argv.includes('--staged') ? 'staged' : 'tracked';
const root = path.resolve(__dirname, '..');

function listFiles() {
  const args = mode === 'staged'
    ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR']
    : ['ls-files'];
  const out = execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const FORBIDDEN_PATHS = [
  /^docs\/MuseDeck-.*\.md$/i,
  /^docs\/ui-preview\//i,
  /\.keystore$/i,
  /\.jks$/i,
  /\.env(\.local)?$/i
];

const FORBIDDEN_PATTERNS = [
  { name: 'Windows personal home path', re: /[A-Za-z]:\\Users\\(?!<|your|user|runner|admin)[A-Za-z0-9._-]{2,}\\/ },
  { name: 'Local VibeCoding path', re: /[A-Za-z]:[\\/]VibeCoding[\\/]/i },
  { name: 'OpenAI/Anthropic secret key', re: /\b(?:sk-ant-api03-|sk-proj-)[A-Za-z0-9_-]{20,}\b/ },
  { name: 'GitHub PAT token', re: /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { name: 'Private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ }
];

const TEXT_EXTS = new Set(['.ts', '.tsx', '.js', '.cjs', '.mjs', '.json', '.md', '.css', '.html', '.yml', '.yaml', '.sh', '.ps1']);

const files = listFiles();
const findings = [];

for (const rel of files) {
  if (rel === 'scripts/privacy-check.cjs') continue;
  for (const fp of FORBIDDEN_PATHS) {
    if (fp.test(rel)) {
      findings.push(`${rel}: forbidden internal/secret file path`);
    }
  }
  const ext = path.extname(rel).toLowerCase();
  if (!TEXT_EXTS.has(ext)) continue;
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) continue;
  const stat = fs.statSync(full);
  if (stat.size > 2 * 1024 * 1024) continue;
  const text = fs.readFileSync(full, 'utf8');
  for (const { name, re } of FORBIDDEN_PATTERNS) {
    const match = text.match(re);
    if (match) {
      if (rel.startsWith('tests/') && /1234567890abcdef|fixture|example|dummy/i.test(match[0])) continue;
      findings.push(`${rel}: matched ${name}`);
    }
  }
}

if (findings.length > 0) {
  console.error(`[privacy-check:${mode}] FAILED (${findings.length} issue(s)):`);
  for (const f of findings) console.error('  -', f);
  process.exit(1);
}

console.log(`[privacy-check:${mode}] OK (${files.length} files scanned, 0 leaks)`);
