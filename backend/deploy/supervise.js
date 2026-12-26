"use strict";
const { fork } = require("node:child_process");
let child,
  timer,
  stopping = false,
  failures = [];
function run() {
  child = fork(require.resolve("./server"), [], {
    stdio: ["inherit", "inherit", "inherit", "ipc"],
  });
  const current = child;
  current.once("message", (msg) => {
    if (!stopping && current === child && msg.event === "listening") {
      current.instanceId = msg.instanceId;
      process.send?.(msg);
    }
  });
  child.once("exit", () => {
    const started = child.instanceId;
    child = null;
    if (stopping) return;
    if (!started && process.connected) {
      process.send({ event: "startup_failed" });
      process.disconnect();
      process.exitCode = 1;
      return;
    }
    const now = Date.now();
    failures = failures.filter((t) => now - t < 60000);
    failures.push(now);
    console.error(JSON.stringify({ event: "child_exit", time: now }));
    if (failures.length >= 6) {
      console.error('{"event":"crash_loop"}');
      process.exitCode = 1;
      return;
    }
    timer = setTimeout(run, 250 * 2 ** (failures.length - 1));
  });
}
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => {
    stopping = true;
    if (process.connected) process.disconnect();
    clearTimeout(timer);
    child?.kill(signal);
  });
if (process.connected)
  process.on("message", (msg) => {
    if (
      msg.event === "kill" &&
      msg.instanceId &&
      msg.instanceId === child?.instanceId
    )
      child.kill("SIGKILL");
  });
run();
