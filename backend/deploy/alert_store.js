"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_APPEND, O_NOFOLLOW, O_NONBLOCK } = fs.constants;

function check(stat, directory = false) {
  if (stat.uid !== process.getuid() || (stat.mode & 0o077) ||
      (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1))
    throw Error("UNSAFE_ALERT");
}

function inspect(file) {
  const dir = path.dirname(file);
  if (fs.realpathSync(dir) !== dir) throw Error("UNSAFE_ALERT");
  check(fs.lstatSync(dir), true);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat) check(stat);
  return stat;
}

function access(file, flags, work) {
  const fd = fs.openSync(file, flags | O_NOFOLLOW | O_NONBLOCK, 0o600);
  try {
    check(fs.fstatSync(fd));
    return work(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// 每个私有告警目标独立保存采样进度。先追加告警，成功后才原子替换进度。
function alertStore(target) {
  const sink = path.resolve(target);
  const state = sink + ".state";
  inspect(sink);
  const previous = inspect(state)
    ? access(state, O_RDONLY, fd => JSON.parse(fs.readFileSync(fd, "utf8")))
    : {};
  return {
    previous,
    save(result, next) {
      if (result.alerts.length) {
        const exists = inspect(sink);
        access(sink, O_WRONLY | O_APPEND | (exists ? 0 : O_CREAT | O_EXCL),
          fd => fs.writeFileSync(fd, JSON.stringify(result) + "\n"));
      }
      if (!next) return;
      inspect(state);
      const tmp = state + "." + randomUUID();
      access(tmp, O_WRONLY | O_CREAT | O_EXCL, fd => fs.writeFileSync(fd, JSON.stringify(next)));
      fs.renameSync(tmp, state);
    },
  };
}
module.exports = { alertStore };
