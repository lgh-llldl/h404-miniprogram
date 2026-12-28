"use strict";
// One fixed JSON endpoint. Never forward arbitrary hosts, paths or inbound headers.
const http = require("node:http");
const {createHash, randomUUID} = require("node:crypto");
const sha = value => createHash("sha256").update(value).digest("hex");
const route = /^\/api\/v1\/(?:uploads\/delivery-proof|auth\/(?:wechat|workbench\/login|me|logout)|mock\/payments\/[\w-]+\/(?:succeed|fail|cancel|pending)|(?:checkout|orders|payments|membership|memberships|coupons|addresses|messages|thread-reports|order-threads|delivery-proofs|deliveries|merchant|runner|admin|after-sales|refunds|products|catalog|store|me)(?:\/[\w-]+)*)$/;
function accounts(raw) {
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || !rows.length || rows.length > 50) throw Error("TEST_ACCOUNTS");
  for (const a of rows) {
    if (typeof a?.id!=="string" || typeof a.digest!=="string" || !/^qa_[a-z0-9_]{2,28}$/.test(a.id) || !["merchant","runner","customer","admin"].includes(a.role) ||
        !/^[a-f0-9]{64}$/.test(a.digest) || new Set(a.digest).size < 10 ||
        (a.role === "merchant" && !/^mer_[a-z0-9_]+$/.test(a.scope)) ||
        rows.some(b => b !== a && (b.id === a.id || b.digest === a.digest))) throw Error("TEST_ACCOUNT");
  }
  return rows;
}
function gateway({port, persistence, rows, pool}) {
  const origin = "http://127.0.0.1:" + port;
  let windowEnd = 0, attempts = 0;
  return http.createServer({requestTimeout:15000},async (req,res) => {
    const reply = (statusCode,data) => {
      res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
      res.end(JSON.stringify({statusCode,data}));
    };
    const reject = (status=403) => reply(status,{code:status===401?"UNAUTHORIZED":"FORBIDDEN",
      message:"TEST 请求未通过，请检查授权与配置",requestId:randomUUID(),data:null});
    try {
      if (req.method==="GET" && ["/healthz","/readyz"].includes(req.url)) {
        res.statusCode = await require("./probes").check(pool,req.url) ? 200 : 503;
        return res.end();
      }
      if (req.method!=="POST" || req.url!=="/private-test" ||
          !/^application\/json\b/i.test(req.headers["content-type"]||"")) return reject();
      if (Date.now()>=windowEnd) { windowEnd=Date.now()+60000; attempts=0; }
      if (++attempts>1200) return reject(429);
      const chunks=[];
      let bytes=0;
      for await(const chunk of req) {
        if ((bytes+=chunk.length)>7200000) return reject(413);
        chunks.push(chunk);
      }
      const {path,method,body,invite,authorization,key}=JSON.parse(Buffer.concat(chunks).toString());
      if (typeof path!=="string" || path.length>4096 || /[\s#\\]/.test(path) ||
          !["GET","POST","PATCH","DELETE","PUT"].includes(method)) return reject();
      const base=path.split("?")[0];
      if (!route.test(base) || /^\/api\/v1\/admin\/(workbench|roles|role-applications|config|staff)(\/|$)/.test(base)) return reject();
      const headers={"content-type":"application/json"};
      let input=body;
      const login=["/api/v1/auth/wechat","/api/v1/auth/workbench/login"].includes(base);
      let account;
      if (login) {
        if (method!=="POST" || path!==base || typeof invite!=="string" || !/^[0-9a-f]{64}$/.test(invite) ||
            new Set(invite).size<10) return reject();
        account=rows.find(a=>a.digest===sha(invite));
        if (!account || (account.role==="customer")!==base.endsWith("/wechat")) return reject();
        if (account.role==="customer") input={code:account.id};
        else {
          if (body?.username!==account.id || typeof body.password!=="string" || body.password.length<16) return reject();
          input={username:account.id,password:body.password};
        }
      } else {
        if (typeof authorization!=="string" || !/^Bearer test\.[a-f0-9]{64}$/.test(authorization)) return reject(401);
        const actor=await persistence.authenticate(authorization.slice(7));
        if (!actor || actor.fixture || !rows.some(a=>a.id===actor.roleId && a.role===actor.role &&
          (a.role!=="merchant" || actor.merchantId===a.scope))) return reject(401);
        headers.authorization=authorization;
        if (key) {
          if (typeof key!=="string" || key.length>256 || /[\r\n]/.test(key)) return reject();
          headers["idempotency-key"]=key;
        }
      }
      const upstream=await fetch(origin+path,{method,headers,redirect:"error",signal:AbortSignal.timeout(12000),
        body:method==="GET"?undefined:JSON.stringify(input||{})});
      if (upstream.ok && base.startsWith("/api/v1/delivery-proofs/") && method==="GET") {
        const type=upstream.headers.get("content-type");
        if (!/^image\/(jpeg|png|webp)$/.test(type)) return reject();
        return reply(200,{type,base64:Buffer.from(await upstream.arrayBuffer()).toString("base64")});
      }
      const result=await upstream.json();
      if (login && upstream.ok && (result.data?.roleId!==account.id || result.data.role!==account.role ||
          (account.role==="merchant" && result.data.merchantId!==account.scope))) return reject();
      reply(upstream.status,result);
    } catch { reject(503); }
  });
}
module.exports={accounts,gateway};
