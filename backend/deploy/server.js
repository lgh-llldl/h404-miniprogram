"use strict";
async function main() {
  const { port } = require("./config").testConfig();
  const instanceId = require("node:crypto").randomUUID();
  const server = await require("../mock/server").start(port, {
    instanceId,
    lazyInit: true,
    logging: true,
  });
  function stop() {
    setTimeout(() => process.exit(1), 15000).unref();
    server.close(async () => {
      await server.drained;
      process.exit(0);
    });
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.send?.({ event: "listening", pid: process.pid, instanceId });
  console.log(JSON.stringify({ event: "started", pid: process.pid, port }));
}
process.on("uncaughtException", () => {
  console.error(JSON.stringify({ time: Date.now(), event: "fatal" }));
  process.exit(1);
});
main().catch(() => {
  console.error(JSON.stringify({ time: Date.now(), event: "startup_failed" }));
  process.exit(1);
});
