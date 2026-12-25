"use strict";

const path = require("node:path");
const fs = require("node:fs/promises");
const { promisify } = require("node:util");
const execFile = promisify(require("node:child_process").execFile);
const { createTestSchema } = require("../checks/isolated_schema");
const { migrate } = require("../migrate");

async function isolated(t, { empty = false } = {}) {
  const { db, pool, schema, close } = await createTestSchema();
  t.after(close);
  if (!empty) await migrate(pool);
  return { db, pool, schema };
}

async function temporaryFiles(t) {
  const dir = await fs.mkdtemp(path.join(__dirname, "pg01-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.copyFile(path.join(__dirname, "../migrations/0001_init.sql"), path.join(dir, "0001_init.sql"));
  return dir;
}

async function runChild(action, schema, ...args) {
  const { stdout } = await execFile(process.execPath,
    [path.join(__dirname, "process.js"), action, schema, ...args], { timeout: 20000 });
  return JSON.parse(stdout);
}

module.exports = { isolated, temporaryFiles, runChild };
