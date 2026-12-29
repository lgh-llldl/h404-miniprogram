"use strict";
const {accounts,gateway}=require("./phone-gateway");
const {randomBytes,scryptSync}=require("node:crypto");
const {createDal}=require("../db/dal");

function validate(e) {
  require("../db/runtime").simulationOnly(e);
  require("./config").checkModes(e);
  if (e.APP_ENV!=="test" || e.H404_PHONE_ACCESS!=="PRIVATE_TEST" ||
      e.H404_WORKBENCH_ACCOUNTS!=="database" || e.H404_WECHAT_APP_ID!=="phone-test" ||
      e.DATABASE_URL || e.H404_MOCK_PORT!=="18080" || e.H404_WECHAT_LOGIN_ENABLED!=="0" ||
      !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(e.TEST_PG_IP) ||
      require("node:net").isIPv4(e.TEST_PG_IP)!==true ||
      !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e.TEST_PG_TLS_NAME||"") ||
      !e.TEST_PG_CA?.includes("BEGIN CERTIFICATE") || !(e.TEST_PG_PASSWORD?.length>=24) ||
      !/^[1-9]\d{0,4}$/.test(e.PORT) || +e.PORT>65535 || +e.PORT===18080)
    throw Error("PRIVATE_TEST_CONFIG");
  return accounts(e.TEST_ACCOUNTS);
}

function connect(e) {
  validate(e);
  const {Pool}=require(require.resolve("pg",{paths:[require("node:path").join(__dirname,"../db")]}));
  const pool=new Pool({...require("../db/pool").poolOptions(e), host:e.TEST_PG_IP,port:5432,
    database:"h404_phone_test",user:"h404_phone_test",password:e.TEST_PG_PASSWORD,
    ssl:{ca:e.TEST_PG_CA,servername:e.TEST_PG_TLS_NAME,rejectUnauthorized:true},
    options:"-c timezone=UTC -c search_path=public"});
  pool.on("error",()=>console.error("TEST_POOL_UNAVAILABLE"));
  return pool;
}

// Explicit one-time bootstrap, never part of serving traffic. No upserts or default passwords.
async function provision(pool,rows,passwords) {
  const db=createDal(pool);
  await require("../db/pg_orders").createOrderPersistence({db}).init();
  await db.withTransaction(async tx=>{
    for (const {id,role,scope} of rows) {
      await tx.query("INSERT INTO users(id,status) VALUES($1,'active')",[id]);
      await tx.query("INSERT INTO user_roles(id,user_id,role,scope_id) VALUES($1,$1,$2,$3)",
        [id,role,role==="runner"?"campus_demo":role==="merchant"?scope:null]);
      if (role==="customer") {
        await tx.query("INSERT INTO user_wechat_identities(id,user_id,app_id,openid) VALUES($1,$1,'mock:phone-test',$1)",[id]);
        await tx.query("INSERT INTO addresses(id,user_id,campus_id,building_id,room_no,bed_label,status) VALUES($1,$1,'campus_demo','building_demo_001','312','上铺A','active')",[id]);
        continue;
      }
      if (role==="merchant") await tx.query("INSERT INTO merchant_members(id,user_id,merchant_id,permission_scope) VALUES($1,$1,$2,'operate')",[id,scope]);
      if (role==="runner") await tx.query("INSERT INTO runners(id,user_id,campus_id,status) VALUES($1,$1,'campus_demo','active')",[id]);
      const secret=passwords[id],salt=randomBytes(16);
      if (typeof secret!=="string" || !/^[a-f0-9]{32}$/.test(secret) || new Set(secret).size<10) throw Error("TEST_PASSWORD");
      const verifier=scryptSync(secret,salt,32,{N:32768,r:8,p:3,maxmem:67108864});
      await tx.query("INSERT INTO workbench_accounts(username,role_id,salt,verifier) VALUES($1,$1,$2,$3)",[id,salt,verifier]);
    }
  });
}
async function main() {
  const e=process.env, rows=validate(e);
  if (e.TEST_BOOTSTRAP_PASSWORDS && process.argv[2]!=="init") throw Error("REMOVE_BOOTSTRAP");
  const pool=connect(e);
  if (process.argv[2]==="init") {
    await require("../db/migrate").migrate(pool);
    await provision(pool,rows,JSON.parse(e.TEST_BOOTSTRAP_PASSWORDS));
    return pool.end();
  }
  if (!await require("./probes").check(pool,"/readyz")) throw Error("TEST_SCHEMA");
  const internal=await require("../mock/server").start(18080,{phonePool:pool});
  const persistence=require("../db/pg_orders").createOrderPersistence({db:createDal(pool)});
  const front=gateway({port:18080,persistence,rows,pool});
  front.listen(+e.PORT,"0.0.0.0");
  process.once("SIGTERM",()=>front.close(()=>internal.close()));
}
if (require.main===module) {
  const stop=()=>{console.error("PHONE_TEST_UNAVAILABLE");process.exit(1);};
  process.on("uncaughtException",stop);
  main().catch(stop);
}
module.exports={validate,connect,provision};
