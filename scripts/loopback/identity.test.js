"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {spawnSync}=require("node:child_process");
function fixture(t){
  const project=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"h404 marker ")));
  t.after(()=>fs.rmSync(project,{recursive:true,force:true}));
  fs.copyFileSync(path.join(__dirname,"loopback.js"),path.join(project,"loopback.js"));
  const run=path.join(project,"H404-LOCAL-abcdef");
  fs.mkdirSync(run);
  const id="123456789abcdef123456789";
  const data={run,id,pid:process.pid,project};
  const active=path.join(project,"active.run"),file=path.join(run,"run.identity");
  const request=path.join(project,"stop-"+id+".request");
  function cli(action){
    return spawnSync(process.execPath,["loopback.js",action],{cwd:project,
      env:{LOCALAPPDATA:project,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot},
      encoding:"utf8",timeout:5000});
  }
  return {project,data,active,file,request,cli};
}
for(const name of ["legacy","empty","bad-json","mismatched","different-project","wrong-directory","dead-process","unconfirmed","symlink"]){
  test("refuse "+name,t=>{
    const {project,data,active,file,cli}=fixture(t);
    if(name==="different-project")data.project=path.join(project,"copy");
    if(name==="dead-process")data.pid=2147483647;
    if(name==="wrong-directory")data.run=path.join(project,"sub","..","H404-LOCAL-abcdef")+path.sep;
    const raw=JSON.stringify(data);
    fs.writeFileSync(active,name==="legacy"?data.run:name==="bad-json"?"invalid-private-value":raw);
    if(name==="symlink"){
      if(process.platform==="win32")return t.skip("no Windows symlink privilege assumed");
      fs.symlinkSync(active,file);
    }else if(name!=="empty")fs.writeFileSync(file,name==="mismatched"?raw+"x":raw);
    if(name==="unconfirmed")fs.writeFileSync(path.join(data.run,"check-stop"),"");
    const before=fs.readFileSync(active,"utf8");
    for(const action of ["stop","diagnose","start"]){
      const r=cli(action);
      assert.equal(r.status,1);
      assert.match(r.stderr,/INVALID_RUN_MARKER/);
      assert.doesNotMatch(r.stdout+r.stderr,/已请求停止|invalid-private-value|123456789abcdef/);
    }
    assert.equal(fs.readFileSync(active,"utf8"),before);
    assert.ok(!fs.readdirSync(project).some(n=>n.endsWith(".request")));
  });
}
test("duplicate stop keeps one request and preserves ownership",t=>{
  const {data,active,file,request,cli}=fixture(t);
  const raw=JSON.stringify(data);
  for(const p of [active,file])fs.writeFileSync(p,raw);
  for(let i=0;i<2;i++)assert.equal(cli("stop").status,0);
  assert.equal(fs.readFileSync(request,"utf8"),"STOP");
  assert.equal(fs.readFileSync(active,"utf8"),raw);
  assert.match(cli("start").stderr,/ACTIVE_RUN_OR_INVALID_COMMAND/);
  fs.writeFileSync(request,"damaged");
  assert.match(cli("stop").stderr,/INVALID_STOP_REQUEST/);
  assert.equal(fs.readFileSync(request,"utf8"),"damaged");
});
