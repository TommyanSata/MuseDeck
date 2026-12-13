#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const NOTICE_START = '<!-- MUSEDECK_MIGRATION_NOTICE_START -->';
const NOTICE_END = '<!-- MUSEDECK_MIGRATION_NOTICE_END -->';

function extractNoticeBlock(notesText) {
  const startIdx = notesText.indexOf(NOTICE_START);
  const endIdx = notesText.indexOf(NOTICE_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    return notesText.slice(startIdx, endIdx + NOTICE_END.length).trim();
  }
  return '';
}

/**
 * Prepares the final GitHub Release body:
 * - New release (no existing body): returns the handwritten release-notes-<tag>.md verbatim.
 * - Existing release (non-empty existing body): ensures the top migration notice block is
 *   inserted or updated idempotently without losing manual edits or duplicating notices.
 */
function prepareReleaseNotes(opts) {
  const rootDir = path.resolve(opts.rootDir || path.join(__dirname, '..'));
  const tag = String(opts.tag || '').trim();
  if (!tag) throw new Error('Missing --tag');

  const notesPath = path.join(rootDir, `release-notes-${tag}.md`);
  if (!fs.existsSync(notesPath)) {
    throw new Error(`Release notes file not found: ${notesPath}`);
  }
  const handwritten = fs.readFileSync(notesPath, 'utf8').trim();
  if (!handwritten) {
    throw new Error(`Release notes file is empty: ${notesPath}`);
  }

  const existing = String(opts.existingBody || '').trim();
  if (!existing) {
    return handwritten + '\n';
  }

  const noticeBlock = extractNoticeBlock(handwritten);
  if (!noticeBlock) {
    return existing + '\n';
  }

  const startIdx = existing.indexOf(NOTICE_START);
  const endIdx = existing.indexOf(NOTICE_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx).trimEnd();
    const after = existing.slice(endIdx + NOTICE_END.length).trimStart();
    const parts = [before, noticeBlock, after].filter(Boolean);
    return parts.join('\n\n') + '\n';
  }

  return `${noticeBlock}\n\n${existing}\n`;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let tag = '';
  let existingFile = '';
  let outFile = '';
  let rootDir = path.join(__dirname, '..');
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tag' && args[i + 1]) tag = args[++i];
    else if (args[i] === '--existing-body-file' && args[i + 1]) existingFile = args[++i];
    else if (args[i] === '--out' && args[i + 1]) outFile = args[++i];
    else if (args[i] === '--root' && args[i + 1]) rootDir = args[++i];
  }
  const existingBody =
    existingFile && fs.existsSync(existingFile) ? fs.readFileSync(existingFile, 'utf8') : '';
  const body = prepareReleaseNotes({ tag, existingBody, rootDir });
  if (outFile) {
    fs.writeFileSync(outFile, body, 'utf8');
    console.log(`[prepare-release-notes] Wrote ${body.length} bytes to ${outFile}`);
  } else {
    process.stdout.write(body);
  }
}

module.exports = { prepareReleaseNotes, NOTICE_START, NOTICE_END };
