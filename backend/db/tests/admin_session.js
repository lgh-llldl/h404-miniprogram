const { randomUUID, createHash } = require("node:crypto");

module.exports = async function adminSession(db) {
  const token = randomUUID();
  await db.query("INSERT INTO users(id,status) VALUES('adm_demo','active') ON CONFLICT DO NOTHING");
  await db.query("INSERT INTO user_roles(id,user_id,role) VALUES('demo_adm_demo','adm_demo','admin') ON CONFLICT DO NOTHING");
  await db.query(`INSERT INTO sessions(token_hash,role_id,auth_mode,app_id,expires_at)
    VALUES($1,'demo_adm_demo','mock','mock',now()+interval '1 hour')`,
    [createHash("sha256").update(token).digest("hex")]);
  return { userId: "adm_demo", token, auth: await require("../pg_auth").authenticate(db, token) };
};
