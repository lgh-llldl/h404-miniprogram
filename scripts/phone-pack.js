"use strict";
// Emit three clean directories. No cloud login, no upload, no credentials.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const [out,env,service,buyer,staff,owner]=process.argv.slice(2);
assert(out && /^[a-z0-9-]{2,64}$/.test(env||"") && /^[a-z0-9-]{2,63}$/.test(service||""));
assert([buyer,staff,owner].every(x=>/^wx[a-f0-9]{16}$/.test(x)) && buyer!==staff);
const files=require("node:child_process").execFileSync("git",["ls-files","-z"],{encoding:"utf8"}).split("\0");
fs.mkdirSync(out,{mode:0o700});
function emit(name,bytes) {
  const dest=path.join(out,name);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.writeFileSync(dest,bytes,{flag:"wx"});
}
for(const f of files) {
  if(/^(?:backend\/(?:db\/(?:payment\/[^/]+\.js|migrations\/[^/]+\.sql)|mock\/lib\/[^/]+\.js|(?:db|mock|b-notify|deploy)\/[^/]+\.js|(?:mock|db)\/package(?:-lock)?\.json)|docs\/contracts\/schemas\/event-envelope.schema.json|pages\/store\/catalog.js|data\/[^/]+\.js)$/.test(f))
    emit("container/"+f,fs.readFileSync(f));
  const wb=f.startsWith("backend/workbench/");
  const rel=wb?f.slice("backend/workbench/".length):f;
  if (!(wb?/^(miniprogram\/|project\.config\.json$)/:/^(assets\/|components\/|custom-tab-bar\/|data\/|pages\/|styles\/|utils\/|app\.(js|json|wxss)$|sitemap\.json$|project\.config\.json$)/).test(rel)) continue;
  const appId=wb?staff:buyer;
  let content=fs.readFileSync(f);
  if(rel==="project.config.json") content=JSON.stringify({...JSON.parse(content),appid:appId},null,2);
  if(rel.endsWith("/phoneTest.js")) {
    assert(content.includes("const target = null;"));
    content=content.toString().replace("const target = null;","const target = "+
      JSON.stringify({env,service,appId,owner:owner===appId?"":owner})+";");
  }
  emit((wb?"workbench/":"customer/")+rel,content);
}
const docker=fs.readFileSync("backend/deploy/Dockerfile","utf8").replace("backend/deploy/server.js","backend/deploy/phone.js");
assert(docker.includes('CMD ["node","backend/deploy/phone.js"]'));
emit("container/Dockerfile",docker);
emit("container/.dockerignore",fs.readFileSync("backend/deploy/Dockerfile.dockerignore"));
