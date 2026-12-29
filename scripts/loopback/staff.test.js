"use strict";
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const assert=require("node:assert/strict"),test=require("node:test"),crypto=require("node:crypto");
test("one-time staff tickets are run and account bound and expire at 30 minutes",t=>{
  const root=process.env.LOCAL_PACKAGE;
  const base=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"staff-check-"));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  let now=Date.now();
  const prepare=vm.runInNewContext(fs.readFileSync(path.join(root,"loopback.js"),"utf8")+"\nprepareStaff",
    {require,process,__dirname:root,module:{},Date:{now:()=>now}});
  const passwords=Object.fromEntries(["qa_shop","qa_shop_b","qa_store","qa_runner","qa_admin"].map(n=>[n,crypto.randomUUID()]));
  function generate(dir){
    fs.cpSync(path.join(root,"templates"),dir,{recursive:true});
    const take=prepare(dir,passwords);
    const entry=path.join(dir,"workbench/miniprogram/pages/entry/index");
    assert.doesNotMatch(fs.readFileSync(entry+".wxml","utf8"),/<input|密码|授权码/);
    const tickets=JSON.parse(fs.readFileSync(entry+".js","utf8").match(/const localTickets=(.*);/)[1]);
    return {take,hash:i=>crypto.createHash("sha256").update(tickets.qa_shop[i]).digest("hex")};
  }
  const {take,hash}=generate(path.join(base,"first"));
  assert.ok(!generate(path.join(base,"second")).take(hash(0),"qa_shop"));
  for(const name of ["qa_shop_b","qa_runner","qa_admin","qa_buyer"])assert.ok(!take(hash(0),name));
  assert.ok(take(hash(0),"qa_shop")?.username==="qa_shop");
  assert.ok(!take(hash(0),"qa_shop"));
  now+=1800000;
  assert.ok(!take(hash(1),"qa_shop"));
});
