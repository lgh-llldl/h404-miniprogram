const {execFileSync}=require("node:child_process");
const assert=require("node:assert/strict");
const nested="require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},1200)'],{stdio:'inherit'}).unref()";
for(const mode of ["pipe","ignore"]){
 const begin=Date.now();
 execFileSync(process.execPath,["-e",nested],{stdio:["ignore",mode,mode]});
 const ms=Date.now()-begin;
 console.log("live descendant inherits",mode,ms,"ms");
 assert.ok(mode==="pipe"?ms>=1200:ms<1100);
}
