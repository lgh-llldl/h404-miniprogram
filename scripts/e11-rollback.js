"use strict";
// Local deployment drill: fail a candidate config, return to the pinned E baseline.
const assert = require("node:assert/strict");
const { fork } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");
async function main() {
  const { port } = require("../backend/deploy/config").testConfig();
  const start = performance.now();
  const candidate = fork(require.resolve("../backend/deploy/server"), [], {
    env: { ...process.env, PG_POOL_MAX: "51" }, silent: true
  });
  let error = "";
  candidate.stderr.on("data", b => {error+=b;});
  try {
    const [code] = await once(candidate, "exit", {signal:AbortSignal.timeout(10000)});
    assert.equal(code,1);
    assert.match(error,/startup_failed/);
  } finally { if (candidate.exitCode === null) candidate.kill(); }
  const baseline = fork(path.join(process.argv[2],"backend/deploy/server.js"), [], {silent:true});
  try {
    const [ready] = await once(baseline,"message",{signal:AbortSignal.timeout(10000)});
    assert.equal(ready.event,"listening");
    for (const route of ["/healthz","/readyz"]) {
      const res = await fetch("http://127.0.0.1:"+port+route,{redirect:"error",signal:AbortSignal.timeout(5000)});
      assert.equal(res.headers.get("x-instance-id"),ready.instanceId);
      assert.equal(res.status,200);
      await res.text();
    }
    console.log("BAD_CONFIG_REJECTED ROLLBACK_9aa10b4 HEALTH_READY_200 ms",Math.round(performance.now()-start));
  } finally {
    if (baseline.exitCode===null) {
      const done=once(baseline,"exit");
      baseline.kill();
      await done;
    }
  }
}
main().catch(()=>{console.error("ROLLBACK_FAILED");process.exitCode=1;});
