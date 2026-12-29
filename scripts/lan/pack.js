"use strict";
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const out=path.resolve(process.argv[2]);
execFileSync(process.execPath,["scripts/phone-pack.js",out,"lan-local","lan","wx1111111111111111","wx2222222222222222","wx1111111111111111"]);
const root=out+"/templates";
fs.mkdirSync(root);
for(const dir of ["customer","workbench"])fs.renameSync(out+"/"+dir,root+"/"+dir);
const read=p=>fs.readFileSync(p,"utf8"),write=(p,v)=>fs.writeFileSync(p,v);
const json=p=>JSON.parse(read(p)),save=(p,v)=>write(p,JSON.stringify(v,null,2));
for(const project of ["customer","workbench"]){
  const cfg=root+"/"+project+"/project.config.json";
  const c=json(cfg);
  c.appid="__APPID__";c.projectname="h404-lan-"+project;
  save(cfg,c);
  const p=root+"/"+(project==="customer"?"customer/utils":"workbench/miniprogram")+"/phoneTest.js";
  const src=read(p);
  const start=src.indexOf("const target"),end=src.indexOf("function credential");
  const a=src.indexOf("  const c=await client"),b=src.indexOf("  const path=",a);
  const i=src.indexOf("  let timer;"),j=src.indexOf("function request",i);
  assert(start>0&&end>start&&a>end&&b>a&&i>b&&j>i);
  write(p,src.slice(0,start)+`const target={appId:"__APPID__",url:"http://__LAN_IP__:18111/private-test"};
const base="https://private-test.invalid/api/v1";
const scope=":lan:__RUN__";
`+src.slice(end,a)+`  const app=api.getAccountInfoSync().miniProgram;
  if(app.envVersion!=="develop"||app.appId!==target.appId)throw Error("TEST_DISABLED");
`+src.slice(b,i)+`  return new Promise((resolve,reject)=>api.request({
    url:target.url,method:"POST",data,header:{"content-type":"application/json"},timeout:15000,
    success(r){
      if(r.statusCode!==200||!Number.isInteger(r.data?.statusCode)||!r.data.data)return reject(Error("LAN_RESPONSE"));
      resolve(r.data);
    },fail:reject
  }));
}
`+src.slice(j));
}
const dual=root+"/dual",staff=dual+"/staff";
fs.cpSync(root+"/customer",dual,{recursive:true});
fs.cpSync(root+"/workbench/miniprogram",staff,{recursive:true});
const app=json(dual+"/app.json"),wb=json(staff+"/app.json");
app.pages.unshift("lan/start");
app.subPackages.push({root:"staff",pages:wb.pages});
save(dual+"/app.json",app);
save(dual+"/project.config.json",{...json(dual+"/project.config.json"),projectname:"h404-lan-dual"});
fs.mkdirSync(dual+"/lan");
write(dual+"/lan/start.json",'{"navigationBarTitleText":"H404 · LAN TEST"}');
write(dual+"/lan/start.js",`Page({
  buy(){wx.switchTab({url:"/pages/index/index"})},
  work(){wx.reLaunch({url:"/staff/pages/entry/index"})}
});`);
write(dual+"/lan/start.wxml",'<view style="padding:120rpx 48rpx"><view style="font-size:46rpx;font-weight:bold">H404 私网联调</view><view style="margin:32rpx 0 80rpx">仅限合成数据 · 模拟支付</view><button bindtap="buy" style="background:#db1326;color:white">顾客下单</button><button bindtap="work" style="margin-top:32rpx">工作台登录</button></view>');
for(const rel of fs.readdirSync(staff,{recursive:true})) {
  if(!/\.(js|json|wxml|wxss)$/.test(rel))continue;
  const f=staff+"/"+rel;
  write(f,read(f).replace(/(["'`])\/pages\/(?!order-detail\/)/g,"$1/staff/pages/").replace(/"\/components\//g,'"/staff/components/'));
}
for(const page of wb.pages) {
  const f=staff+"/"+page;
  const c=fs.existsSync(f+".json")?json(f+".json"):{};
  c.usingComponents={...json(staff+"/app.json").usingComponents,...c.usingComponents};
  save(f+".json",c);
  const css=f+".wxss";
  write(css,'@import "'+path.relative(path.dirname(css),staff+"/app.wxss").split(path.sep).join("/")+'";\n'+(fs.existsSync(css)?read(css):""));
}
for(const f of ["app.js","app.json","sitemap.json"])fs.unlinkSync(staff+"/"+f);
for(const f of ["lan.js","start.cmd","stop.cmd","diagnose.cmd"])fs.copyFileSync("scripts/lan/"+f,out+"/"+f);
fs.copyFileSync("backend/deploy/phone.env.example",out+"/test.env");
