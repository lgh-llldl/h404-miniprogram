const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),vm=require('node:vm');
const {randomBytes}=require('node:crypto');
test('generated masked login: all roles, cancel, wrong PIN, replay, duplicate submit and device isolation',async t=>{
 const root=path.resolve(process.env.LOCAL_PACKAGE);
 const {pin}=JSON.parse(fs.readFileSync(path.join(root,'staff-test.json')));
 const {prepare,prepareStaff}=vm.runInNewContext(fs.readFileSync(path.join(root,'loopback.js'),'utf8')+'\n({prepare,prepareStaff})',{require,process,__dirname:root,module:{}});
 const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pin-'));
 t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const work=path.join(tmp,"view");
 const appId='wx1111111111111111';
 prepare(work,'127.0.0.1',appId,'test-run');
 const rows=['qa_shop','qa_shop_b','qa_store','qa_runner','qa_admin'].map((id,i)=>({id,role:['merchant','merchant','merchant','runner','admin'][i],scope:'shop'+i}));
 const hex=()=>randomBytes(32).toString('hex');
 const passwords=Object.fromEntries(rows.map(r=>[r.id,hex()]));
 let upstream=0,direct=0;
 const fake=http.createServer(async(req,res)=>{
  let s='';for await(const c of req)s+=c;
  const body=JSON.parse(s),r=rows.find(row=>row.id===body.username);
  assert.ok(r&&body.password===passwords[r.id]&&!body.localPin);
  upstream++;
  res.end(JSON.stringify({code:'OK',data:{role:r.role,actorId:r.id,roleId:r.id,merchantId:r.scope,token:'test.'+hex(),mock:true,expiresAt:Date.now()+600000}}));
 });
 const listen=s=>new Promise(resolve=>{s.listen(0,'127.0.0.1',resolve);t.after(()=>s.close());});
 await listen(fake);
 const gateway=require(path.join(root,'container/backend/deploy/phone-gateway')).gateway({loopbackKey:hex(),port:fake.address().port,rows,takeStaff:prepareStaff(work,passwords)});
 await listen(gateway);
 const rpc=async body=>(await fetch('http://127.0.0.1:'+gateway.address().port+'/private-test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).json();
 for(const folder of ['workbench/miniprogram','dual/staff']){
  const wb=path.join(work,folder),storage=new Map();
  let platform='devtools',envVersion='develop',entry,last;
  global.wx={getAccountInfoSync:()=>({miniProgram:{appId,envVersion}}),getDeviceInfo:()=>({platform}),
   getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),removeStorageSync:k=>storage.delete(k),
   redirectTo:()=>{},request:o=>{direct++;last=o.data;rpc(last).then(data=>o.success({statusCode:200,data}),o.fail)}};
  global.Page=p=>entry=p;
  require(wb+'/pages/entry/index');
  assert.match(fs.readFileSync(wb+'/pages/entry/index.wxml','utf8'),/password="{{true}}"/);
  const manager=require(wb+'/session/manager'),store=require(wb+'/session/session');
  const page=()=>{const p={...entry,data:{...entry.data},setData(d){Object.assign(this.data,d)}};p.onLoad({});p.onShow();return p;};
  const tap=id=>({currentTarget:{dataset:{id,label:id}}});
  for(const {id} of rows){
   const p=page(),n=direct,u=upstream;
   p.choose(tap(id));p.editPin({detail:{value:pin}});p.cancelPin();await p.confirmPin();
   p.choose(tap(id));p.choose(tap('qa_other'));await p.confirmPin();
   assert.ok(p.data.pinError);assert.equal(direct,n);
   p.editPin({detail:{value:'wrong'}});await p.confirmPin();
   assert.equal(upstream,u);assert.equal(store.getSession(),null);assert.match(p.data.pinError,/密码/);
   p.editPin({detail:{value:pin}});await Promise.all([p.confirmPin(),p.confirmPin()]);
   assert.equal(upstream,u+1);assert.equal(direct,n+2);assert.equal(store.getSession()?.actorId,id);
   assert.equal((await rpc(last)).statusCode,403);
   manager.clearLocalSession();
  }
  const n=direct;
  for([platform,envVersion] of [['android','develop'],['devtools','release'],['devtools','trial']]){
   const p=page();p.choose(tap('qa_admin'));p.editPin({detail:{value:pin}});await p.confirmPin();
  }
  assert.equal(direct,n);
 }
 console.log('10 role logins, upstream accepted:',upstream);
});
