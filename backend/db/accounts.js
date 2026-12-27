"use strict";
const {randomBytes, randomUUID, timingSafeEqual, scrypt} = require("node:crypto");
const {promisify} = require("node:util");
const {fail} = require("../mock/lib/quote");
const {normalizeUsername,listDemoAccounts} = require("./workbench_password");
const derive = (password,salt) => promisify(scrypt)(password,salt,32,{N:32768,r:8,p:3,maxmem:67108864});
const enabled = () => process.env.H404_WORKBENCH_ACCOUNTS === "database" &&
  process.env.H404_MOCK_FIXTURES === "0";
const unavailable = () => fail("FORBIDDEN","无权限",403);
function name(value) {
  const n = normalizeUsername(value);
  return listDemoAccounts().some(x => x.username === n) ? "" : n;
}
async function login(db,b,subject,issue) {
  const username = name(b.username);
  const invalid = () => fail("UNAUTHORIZED","账号名称或密码错误",401);
  if (!enabled() || !username || b.password.length>128) invalid();
  const result = await db.withTransaction(async tx => {
    const row = await tx.one(`SELECT *,blocked_until>clock_timestamp() blocked
      FROM workbench_accounts WHERE username=$1 FOR UPDATE`,[username]);
    if (row?.blocked) return {blocked:true};
    const actual = await derive(b.password,row?.salt || randomBytes(16));
    if (!row?.active || !timingSafeEqual(actual,row.verifier)) {
      if (row?.active) await tx.query(`UPDATE workbench_accounts SET
        blocked_until=CASE WHEN failures>=4 THEN clock_timestamp()+interval '15 minutes' END,
        failures=(failures+1)%5 WHERE username=$1`,[username]);
      return null;
    }
    const a = await tx.one(subject+" AND r.id=$1 AND r.role IN ('merchant','runner','admin') FOR SHARE OF r,u",[row.role_id]);
    if (!a) return null;
    await tx.query("UPDATE workbench_accounts SET failures=0,blocked_until=NULL WHERE username=$1",[username]);
    return issue(tx,a,username);
  });
  if (result?.blocked) fail("RATE_LIMITED","请稍后再试",429);
  return result || invalid();
}
async function manage(tx,a,b,requestId) {
  if (!enabled() || a.role!=="admin" || a.fixture || !a.userId ||
      !process.env.H404_ACCOUNT_MANAGERS?.split(",").includes(a.userId)) unavailable();
  const username = name(b.username);
  if (!username || !["create","reset","disable","revoke"].includes(b.action))
    fail("VALIDATION_ERROR","账号参数无效",400);
  let roleId;
  if (b.action==="create") {
    const role = await tx.one(`SELECT r.id FROM user_roles r JOIN users u ON u.id=r.user_id
      WHERE r.id=$1 AND r.role IN ('merchant','runner') AND r.active AND u.status='active'
      AND r.id NOT LIKE 'demo_%' AND r.valid_from<=now() AND (r.expires_at IS NULL OR r.expires_at>now()) FOR SHARE`,[b.roleId]);
    if (!role) unavailable();
    roleId=role.id;
  } else {
    const row=await tx.one("SELECT role_id FROM workbench_accounts WHERE username=$1 FOR UPDATE",[username]);
    if (!row) unavailable();
    roleId=row.role_id;
    if (!(await tx.one("SELECT id FROM user_roles WHERE id=$1 AND role IN ('merchant','runner')",[roleId]))) unavailable();
  }
  if (["create","reset"].includes(b.action)) {
    if (typeof b.password!=="string" || b.password.trim().length<12 || b.password.length>128)
      fail("VALIDATION_ERROR","密码长度须为12至128字符",400);
    const salt=randomBytes(16), verifier=await derive(b.password,salt);
    if (b.action==="create") await tx.query("INSERT INTO workbench_accounts(username,role_id,salt,verifier) VALUES($1,$2,$3,$4)",[username,roleId,salt,verifier]);
    else await tx.query("UPDATE workbench_accounts SET salt=$2,verifier=$3,failures=0,blocked_until=NULL,changed_at=now() WHERE username=$1",[username,salt,verifier]);
  } else if (b.action==="disable") {
    await tx.query("UPDATE workbench_accounts SET active=false,changed_at=now() WHERE username=$1",[username]);
  }
  await tx.query("UPDATE sessions SET revoked_at=now() WHERE role_id=$1 AND revoked_at IS NULL",[roleId]);
  await tx.query("INSERT INTO audit_logs(id,actor_id,action,business_id,summary,request_id) VALUES($1,$2,$3,$4,'工作台账号管理',$5)",
    [randomUUID(),a.userId,"admin.account."+b.action,roleId,requestId]);
  return {roleId,action:b.action};
}
module.exports={enabled,login,manage};
