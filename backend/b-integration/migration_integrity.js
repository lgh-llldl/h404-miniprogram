'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const MIGRATION_RE = /^(\d{4})_[a-z0-9_]+\.sql$/;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function readBaselineMigrations(root, baselineRef, migrationsRelDir) {
  const relDir = migrationsRelDir.replace(/\/+$/, '');
  const listOut = execFileSync(
    'git',
    ['ls-tree', '-r', '--name-only', baselineRef, '--', relDir],
    { cwd: root, encoding: 'utf8' }
  ).trim();
  if (!listOut) {
    throw makeError('MIGRATION_BASELINE_EMPTY', `No migrations found at ${baselineRef}:${relDir}`);
  }
  const files = new Map();
  let maxNum = 0;
  for (const relPath of listOut.split(/\r?\n/).filter(Boolean)) {
    const prefix = relDir + '/';
    if (!relPath.startsWith(prefix)) continue;
    const name = relPath.slice(prefix.length);
    if (name.includes('/')) {
      throw makeError('MIGRATION_INVALID_NAME', `Unexpected nested baseline path: ${relPath}`);
    }
    const m = MIGRATION_RE.exec(name);
    if (!m) {
      throw makeError('MIGRATION_INVALID_NAME', `Baseline migration filename invalid: ${name}`);
    }
    const num = Number(m[1]);
    const content = execFileSync('git', ['show', `${baselineRef}:${relPath}`], {
      cwd: root,
      encoding: null,
      maxBuffer: 32 * 1024 * 1024,
    });
    files.set(name, { num, hash: sha256(content), relPath });
    if (num > maxNum) maxNum = num;
  }
  return { files, maxNum };
}

/**
 * Verifies that:
 * 1. Every historical migration in baselineRef still exists with the exact filename and SHA-256 content hash.
 * 2. Every file in targetDir matches ^(\d{4})_[a-z0-9_]+\.sql$ and has a unique 4-digit numeric prefix.
 * 3. Any file not in baselineRef is strictly a new incremental migration numbered > baselineMaxNum.
 */
function assertMigrationIntegrity({
  root,
  baselineRef,
  migrationsRelDir = 'backend/db/migrations',
  targetDir = path.join(root, migrationsRelDir),
}) {
  const { files: baseline, maxNum: baselineMaxNum } = readBaselineMigrations(root, baselineRef, migrationsRelDir);

  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const currentNames = new Set();
  for (const entry of entries) {
    if (!entry.isFile()) {
      throw makeError('MIGRATION_INVALID_ENTRY', `Non-file entry in migrations dir: ${entry.name}`);
    }
    currentNames.add(entry.name);
  }

  // 1. Check all baseline files exist and match content hash byte-for-byte
  for (const [name, meta] of baseline.entries()) {
    if (!currentNames.has(name)) {
      throw makeError(
        'MIGRATION_DELETED',
        `Historical migration ${name} (baseline ${baselineRef}) is missing or renamed`
      );
    }
    const currentHash = sha256(fs.readFileSync(path.join(targetDir, name)));
    if (currentHash !== meta.hash) {
      throw makeError(
        'MIGRATION_TAMPERED',
        `Historical migration ${name} (baseline ${baselineRef}) hash mismatch: expected ${meta.hash}, got ${currentHash}`
      );
    }
  }

  // 2. Check naming, unique numbering across all files, and strict incremental ordering for new files
  const seenNumbers = new Map();
  const addedFiles = [];
  for (const name of [...currentNames].sort()) {
    const m = MIGRATION_RE.exec(name);
    if (!m) {
      throw makeError('MIGRATION_INVALID_NAME', `Invalid migration filename: ${name}`);
    }
    const num = Number(m[1]);
    if (seenNumbers.has(num)) {
      throw makeError(
        'MIGRATION_DUPLICATE_NUMBER',
        `Duplicate migration number ${m[1]}: ${seenNumbers.get(num)} and ${name}`
      );
    }
    seenNumbers.set(num, name);

    if (!baseline.has(name)) {
      if (num <= baselineMaxNum) {
        throw makeError(
          'MIGRATION_OUT_OF_ORDER',
          `New migration ${name} must be numbered strictly after baseline max ${String(baselineMaxNum).padStart(4, '0')}`
        );
      }
      const stat = fs.statSync(path.join(targetDir, name));
      if (stat.size === 0) {
        throw makeError('MIGRATION_EMPTY', `New migration ${name} must not be empty`);
      }
      addedFiles.push(name);
    }
  }

  return {
    baselineRef,
    baselineCount: baseline.size,
    baselineMaxNum,
    currentCount: currentNames.size,
    addedFiles,
  };
}

/**
 * Creates a temporary copy of backend/db/migrations for negative testing and removes it afterwards.
 */
function withTempMigrationsCopy(root, fn, migrationsRelDir = 'backend/db/migrations') {
  const srcDir = path.join(root, migrationsRelDir);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'h404-mig-check-'));
  try {
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (entry.isFile()) {
        fs.copyFileSync(path.join(srcDir, entry.name), path.join(tmpDir, entry.name));
      }
    }
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = {
  assertMigrationIntegrity,
  withTempMigrationsCopy,
};
