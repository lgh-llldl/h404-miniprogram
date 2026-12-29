'use strict';
// Offline intake only. No authority to authenticate the issuer or approve a release.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const ids = ['build', 'banner', 'messages', 'moderation', 'report', 'printer'];

function check(dir, head) {
  const manifest = JSON.parse(fs.readFileSync(dir + '/manifest.json', 'utf8'));
  const seen = new Set();
  for (const id of ids) {
    const row = manifest?.[id];
    if (!row || row.commit !== head || row.source !== 'official-device' || row.result !== 'pass') return false;
    const file = dir + '/' + id + '.pdf';
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !stat.size) return false;
    const bytes = fs.readFileSync(file);
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) || hash !== row.sha256 || seen.has(hash)) return false;
    seen.add(hash);
  }
  return true;
}

if (require.main === module) {
  let ready = false;
  try {
    const git = (...args) => execFileSync('git', args, { cwd: __dirname, encoding: 'utf8' }).trim();
    ready = !!process.argv[2] && !git('status', '--porcelain') && check(process.argv[2], git('rev-parse', 'HEAD'));
  } catch { /* Missing or unreadable evidence blocks review. */ }
  console.log(ready ? 'NO-GO: independent review required' : 'NO-GO: evidence rejected');
  process.exitCode = ready ? 2 : 1;
}
