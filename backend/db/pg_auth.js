"use strict";
const { randomUUID, randomBytes, createHash } = require("node:crypto");
const { fail } = require("../mock/lib/quote");
const { listTrips, deliveryRequest } = require("./pg_delivery");
const hash = (token) => createHash("sha256").update(token).digest("hex");
const mock = () => (process.env.H404_WECHAT_LOGIN_MODE || "mock") === "mock";
const accounts = require("./accounts");
const fixtures = () => !process.env.H404_WORKBENCH_ACCOUNTS && mock() && process.env.H404_MOCK_FIXTURES === "1";
const mockAppId = () => {
  const app = process.env.H404_WECHAT_APP_ID;
  return !app || app === "mock" ? "mock" : "mock:" + app;
};
const environment = () => [
  process.env.H404_WECHAT_LOGIN_MODE || "mock",
  mock() ? mockAppId() : process.env.H404_WECHAT_APP_ID || "",
];
const invalid = () => fail("VALIDATION_ERROR", "参数无效", 400);
const denied = () => fail("FORBIDDEN", "无权限", 403);
const missing = () => fail("NOT_FOUND", "记录不存在", 404);
const required = (v) =>
  typeof v === "string" && v.trim() && v.length <= 128 && !v.includes("\0") ? v.trim() : invalid();

async function identity(code, loginTransport) {
  if (mock()) return [mockAppId(), code];
  const {
    H404_WECHAT_LOGIN_MODE: mode,
    H404_WECHAT_APP_ID: appid,
  } = process.env;
  if (mode !== "wechat" || !appid || !loginTransport || appid === "mock" || appid.startsWith("mock:"))
    fail("LOGIN_DISABLED", "微信登录未配置", 503);
  // 仅供隔离测试注入身份响应，不向测试适配器传入任何应用密钥。
  const res = await loginTransport({ appid, code });
  const data = await res.json();
  if (!res.ok || data.errcode || !data.openid) fail("UNAUTHORIZED", "微信登录失败", 401);
  return [appid, data.openid];
}

async function bind(tx, role, user, scope, runner = randomUUID()) {
  if (role === "merchant") {
    await tx.query("UPDATE merchant_members SET active=false WHERE user_id=$1", [user]);
    await tx.query(
      `INSERT INTO merchant_members(id,user_id,merchant_id,permission_scope)
      VALUES($1,$2,$3,'operate') ON CONFLICT(merchant_id,user_id) DO UPDATE SET active=true`,
      [randomUUID(), user, scope],
    );
  } else if (role === "runner") {
    await tx.query(
      `INSERT INTO runners(id,user_id,campus_id,status) VALUES($1,$2,$3,'active')
      ON CONFLICT(user_id) DO UPDATE SET status='active',campus_id=excluded.campus_id,version=runners.version+1,updated_at=now()`,
      [runner, user, scope],
    );
  }
}

async function seed(tx, merchants) {
  if (!mock()) return;
  // The fixed identity ID keeps the demo account in its first mock namespace across restarts.
  await tx.query(
    `INSERT INTO user_wechat_identities(id,user_id,app_id,openid)
    VALUES('demo','usr_customer_demo',$1,'customer') ON CONFLICT DO NOTHING`,
    [mockAppId()],
  );
  for (const [role, actor] of [
    ["customer", "usr_customer_demo"],
    ["admin", "adm_demo"],
    ["runner", "run_demo_001"],
    ["runner", "run_demo_002"],
    ...merchants.map((m) => ["merchant", m]),
  ]) {
    if (role !== "customer" && !fixtures()) continue;
    const user = ["merchant", "runner"].includes(role) ? "usr_" + actor : actor;
    const rid = role === "customer" ? "role_customer_demo" : "demo_" + actor;
    const scope = role === "merchant" ? actor : role === "runner" ? "campus_demo" : null;
    await tx.query("INSERT INTO users(id,status) VALUES($1,'active') ON CONFLICT DO NOTHING", [user]);
    const added = await tx.one(
      `INSERT INTO user_roles(id,user_id,role,scope_id) VALUES($1,$2,$3,$4)
      ON CONFLICT DO NOTHING RETURNING id`,
      [rid, user, role, scope],
    );
    if (added) await bind(tx, role, user, scope, actor);
    await tx.query(
      `INSERT INTO sessions(token_hash,role_id,auth_mode,app_id,fixture,expires_at)
      SELECT $1,$2,$3,$4,$5,now()+interval '30 days'
      WHERE $5::boolean OR EXISTS (
        SELECT 1 FROM user_wechat_identities
        WHERE id='demo' AND user_id='usr_customer_demo' AND app_id=$4
      )
      ON CONFLICT DO NOTHING`,
      [hash("mock-" + role + "-" + actor), rid, ...environment(), role !== "customer"],
    );
  }
}

const subject = `SELECT r.id "roleId",r.user_id "userId",r.role,r.active,r.valid_from "validFrom",r.expires_at "expiresAt",
 CASE r.role WHEN 'merchant' THEN r.scope_id WHEN 'runner' THEN d.id ELSE r.user_id END "actorId",
 m.merchant_id "merchantId",d.id "runnerId",coalesce(s.campus_id,d.campus_id,'campus_demo') "campusId",
 coalesce(m.permission_scope, CASE r.role WHEN 'admin' THEN 'all' WHEN 'runner' THEN 'delivery' ELSE 'own' END) "permissionScope"
 FROM user_roles r JOIN users u ON u.id=r.user_id
 LEFT JOIN merchant_members m ON r.role='merchant' AND m.user_id=u.id AND m.merchant_id=r.scope_id AND m.active
 LEFT JOIN merchants s ON s.id=m.merchant_id
 LEFT JOIN runners d ON r.role='runner' AND d.user_id=u.id AND d.status='active' AND d.campus_id=r.scope_id
 WHERE u.status='active' AND r.active AND r.valid_from<=clock_timestamp() AND (r.expires_at IS NULL OR r.expires_at>clock_timestamp())
 AND (r.role IN ('customer','admin') OR m.id IS NOT NULL OR d.id IS NOT NULL)`;

async function authenticate(db, token) {
  if (!token || (!mock() && !token.startsWith("wx."))) return null;
  if (!fixtures() && /^mock-(admin|merchant|runner)-/.test(token)) return null;
  return db.one(
    `SELECT principal.*, ss.fixture FROM (${subject}) principal
     JOIN sessions ss ON ss.role_id=principal."roleId"
     WHERE ss.token_hash=$1 AND ss.auth_mode=$2 AND ss.app_id=$3 AND (NOT ss.fixture OR $4)
     AND ss.revoked_at IS NULL AND ss.expires_at>clock_timestamp()`,
    [hash(token), ...environment(), fixtures()],
  );
}

// Match review() lock order. Check validity in a fresh statement after any lock waits.
async function lockMerchantActor(tx, auth, token) {
  await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [auth.userId]);
  await tx.query("SELECT id FROM user_roles WHERE id=$1 FOR SHARE", [auth.roleId]);
  if (auth.role === "merchant") {
    if (!await tx.one("SELECT id FROM merchant_members WHERE user_id=$1 AND merchant_id=$2 AND active FOR SHARE",
      [auth.userId, auth.merchantId])) denied();
  }
  if (auth.role === "runner")
    await tx.query("SELECT id FROM runners WHERE id=$1 FOR SHARE", [auth.runnerId]);
  if (!token || !await tx.one("SELECT role_id FROM sessions WHERE token_hash=$1 AND role_id=$2 FOR SHARE",
    [hash(token), auth.roleId])) denied();
  const current = await authenticate(tx, token);
  if (!current || current.roleId !== auth.roleId || current.userId !== auth.userId ||
      current.role !== auth.role || current.merchantId !== auth.merchantId ||
      current.actorId !== auth.actorId || current.campusId !== auth.campusId) denied();
  return current;
}

async function login(db, path, b, auth, sourceToken, loginTransport) {
  const wx = path === "/auth/wechat" ? await identity(required(b.code), loginTransport) : null;
  return db.withTransaction(async (tx) => {
    let user = auth?.userId,
      role = b.role;
    if (wx) {
      role = "customer";
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [JSON.stringify(wx)]);
      user = (await tx.one("SELECT user_id FROM user_wechat_identities WHERE app_id=$1 AND openid=$2", wx))
        ?.user_id;
      if (!user) {
        user = "usr_" + randomUUID();
        await tx.query("INSERT INTO users(id,status) VALUES($1,'active')", [user]);
        await tx.query("INSERT INTO user_wechat_identities(id,user_id,app_id,openid) VALUES($1,$2,$3,$4)", [
          randomUUID(),
          user,
          ...wx,
        ]);
        await tx.query("INSERT INTO user_roles(id,user_id,role) VALUES($1,$2,'customer')", [
          randomUUID(),
          user,
        ]);
      }
    } else {
      if (!["admin", "runner", "merchant"].includes(role)) denied();
      if (!auth && !fixtures()) fail("UNAUTHORIZED", "未登录", 401);
      if (!auth) {
        sourceToken = "mock-" + role + "-" + required(b.actorId);
        const demo = await authenticate(tx, sourceToken);
        user = demo?.userId;
      }
    }
    await tx.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [user]);
    await tx.query("SELECT id FROM user_roles WHERE user_id=$1 AND role=$2 FOR SHARE", [user, role]);
    if (!wx && !(await authenticate(tx, sourceToken))) denied();
    const a = await tx.one(subject + " AND r.user_id=$1 AND r.role=$2", [user, role]);
    if (!a || (!wx && b.actorId && ![user, a.actorId].includes(b.actorId))) denied();
    const token = (mock() ? "test." : "wx.") + randomBytes(32).toString("hex");
    const sess = await tx.one(
      "INSERT INTO sessions(token_hash,role_id,auth_mode,app_id,fixture,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '8 hours') RETURNING expires_at",
      [hash(token), a.roleId, ...environment(), !wx && (!auth || auth.fixture)],
    );
    const address = await tx.one(
      "SELECT id FROM addresses WHERE user_id=$1 AND status='active' ORDER BY is_default DESC,created_at LIMIT 1",
      [user],
    );
    const expiresAt = sess?.expires_at ? new Date(sess.expires_at).toISOString() : null;
    return { ...a, token, expiresAt, addressId: address?.id || null, mock: mock() };
  });
}

async function passwordLogin(db, b) {
  const passwords = require("./workbench_password");
  if (!b || typeof b !== "object" || Array.isArray(b)) invalid();
  if (typeof b.username !== "string" || typeof b.password !== "string" || !b.username.trim() || !b.password) invalid();
  if (process.env.H404_WORKBENCH_ACCOUNTS) {
    return accounts.login(db,b,subject,async (tx,a,username)=>{
      const token=(mock()?"test.":"wx.")+randomBytes(32).toString("hex");
      const row=await tx.one(`INSERT INTO sessions(token_hash,role_id,auth_mode,app_id,fixture,expires_at)
        VALUES($1,$2,$3,$4,false,clock_timestamp()+interval '720 hours') RETURNING expires_at`,
        [hash(token),a.roleId,...environment()]);
      return {...a,token,username,displayName:username,sessionExpiresAt:new Date(row.expires_at).toISOString(),
        expiresIn:passwords.REMEMBERED_SESSION_SECONDS,remembered:true,mock:mock()};
    });
  }
  // 演示账号只在隔离测试开关（mock 模式 + H404_MOCK_FIXTURES=1）下可用。
  const account = fixtures() ? passwords.verifyCredentials(b.username, b.password) : null;
  if (!account) fail("UNAUTHORIZED", "账号名称或密码错误", 401);
  return db.withTransaction(async (tx) => {
    const user = ["merchant", "runner"].includes(account.role) ? "usr_" + account.actorId : account.actorId;
    const a = await tx.one(subject + " AND r.user_id=$1 AND r.role=$2", [user, account.role]);
    if (!a || ![user, a.actorId].includes(account.actorId)) denied();
    const issued = (mock() ? "test." : "wx.") + randomBytes(32).toString("hex");
    const sess = await tx.one(
      "INSERT INTO sessions(token_hash,role_id,auth_mode,app_id,fixture,expires_at) VALUES($1,$2,$3,$4,true,now()+interval '30 days') RETURNING expires_at",
      [hash(issued), a.roleId, ...environment()],
    );
    const sessionExpiresAt = new Date(sess.expires_at).toISOString();
    return {
      ...a,
      token: issued,
      username: account.username,
      displayName: account.displayName,
      sessionExpiresAt,
      expiresIn: passwords.REMEMBERED_SESSION_SECONDS,
      remembered: true,
      mock: mock(),
    };
  });
}

async function review(tx, a, match, b, requestId) {
  const [, kind, id, action] = match;
  const reason = required(b.reason);
  const application = kind === "role-applications";
  if (application !== ["approve", "reject"].includes(action)) invalid();
  const table = application ? "role_applications" : "user_roles";
  await tx.query(`SELECT id FROM users WHERE id=(SELECT user_id FROM ${table} WHERE id=$1) FOR UPDATE`, [id]);
  const before = await tx.one(
    application
      ? "SELECT * FROM role_applications WHERE id=$1 FOR UPDATE"
      : "SELECT *,xmin::text::bigint::float8 AS edit_version FROM user_roles WHERE id=$1 FOR UPDATE",
    [id],
  );
  if (!before) missing();
  const { user_id: user, role } = before;
  if (!application) {
    const version = role === "runner"
      ? (await tx.one("SELECT version FROM runners WHERE user_id=$1 FOR UPDATE", [user]))?.version
      : before.edit_version;
    require("./pg_admin").checkVersion(b.expectedVersion, version ?? before.edit_version);
    delete before.edit_version;
  }
  if (application && before.status !== "pending") fail("ORDER_STATE_CONFLICT", "已处理");
  let assignment = application ? null : before;
  const previous = application
    ? await tx.one("SELECT * FROM user_roles WHERE user_id=$1 AND role=$2 FOR UPDATE", [user, role])
    : before;
  if (action === "approve" || action === "binding") {
    if (action === "binding" && (role !== "merchant" || !before.active)) invalid();
    if (application && previous?.active && (!previous.expires_at || previous.expires_at > new Date()))
      fail("ORDER_STATE_CONFLICT", "已有授权");
    const store = role === "merchant";
    const scope = required(store ? b.merchantId : b.campusId);
    if (
      !(await tx.one(store ? "SELECT id FROM merchants WHERE id=$1" : "SELECT id FROM campuses WHERE id=$1", [
        scope,
      ]))
    )
      invalid();
    const from = action === "binding" ? before.valid_from : new Date(b.validFrom ?? Date.now());
    const until =
      action === "binding" ? before.expires_at : b.expiresAt == null ? null : new Date(b.expiresAt);
    if (!Number.isFinite(+from) || (until && !(until > from))) invalid();
    assignment = await tx.one(
      `INSERT INTO user_roles(id,user_id,role,scope_id,valid_from,expires_at)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET active=true,scope_id=$4,
      valid_from=$5,expires_at=$6,updated_at=now() RETURNING *`,
      [previous?.id || randomUUID(), user, role, scope, from, until],
    );
    await bind(tx, role, user, scope);
  } else if (!application) {
    assignment = await tx.one("UPDATE user_roles SET active=false,updated_at=now() WHERE id=$1 RETURNING *", [
      id,
    ]);
    if (role === "merchant")
      await tx.query("UPDATE merchant_members SET active=false WHERE user_id=$1", [user]);
    if (role === "runner") await tx.query("UPDATE runners SET status='suspended',version=version+1,updated_at=now() WHERE user_id=$1", [user]);
  }
  if (assignment)
    await tx.query("UPDATE sessions SET revoked_at=now() WHERE role_id=$1 AND revoked_at IS NULL", [
      assignment.id,
    ]);
  const after = application
    ? await tx.one(`UPDATE role_applications SET status=$2,role_id=$3 WHERE id=$1 RETURNING *`, [
        id,
        action === "approve" ? "approved" : "rejected",
        assignment?.id,
      ])
    : assignment;
  await tx.query(
    `INSERT INTO audit_logs(id,actor_id,action,business_id,summary,before_diff,after_diff,request_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      randomUUID(),
      a.actorId,
      kind + "." + action,
      id,
      reason,
      { before, previous },
      { after, assignment },
      requestId,
    ],
  );
  return { ...after, roleId: assignment?.id };
}

async function addresses(tx, user, match, method, b) {
  const [, id, setDefault] = match;
  await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user]);
  const row =
    id &&
    (await tx.one(
      "SELECT user_id,address_view(a) data FROM addresses a WHERE id=$1 AND status='active' FOR UPDATE",
      [id],
    ));
  if (id && !row) missing();
  if (row && row.user_id !== user) denied();
  if (setDefault) {
    if (method !== "POST") invalid();
    await tx.query("UPDATE addresses SET is_default=false WHERE user_id=$1 AND is_default", [user]);
    return (
      await tx.one("UPDATE addresses AS a SET is_default=true WHERE id=$1 RETURNING address_view(a) data", [
        id,
      ])
    ).data;
  }
  if (method === "GET")
    return id
      ? row.data
      : {
          items: (
            await tx.many(
              "SELECT address_view(a) data FROM addresses a WHERE user_id=$1 AND status='active' ORDER BY is_default DESC,created_at",
              [user],
            )
          ).map((r) => r.data),
        };
  if (id && method === "DELETE") {
    await tx.query("UPDATE addresses SET status='archived',is_default=false WHERE id=$1", [id]);
    return { addressId: id, archived: true };
  }
  if (id ? !["PATCH", "PUT"].includes(method) : method !== "POST") invalid();
  const v = { ...row?.data, ...b };
  if (v.isDefault !== undefined && typeof v.isDefault !== "boolean") invalid();
  if (v.isDefault)
    await tx.query("UPDATE addresses SET is_default=false WHERE user_id=$1 AND is_default", [user]);
  const building = required(v.buildingId);
  if (!(await tx.one("SELECT id FROM buildings WHERE id=$1 AND campus_id='campus_demo'", [building])))
    invalid();
  if (!/^\d{3,4}$/.test(required(v.roomNo))) invalid();
  if (!/^\d{7,15}$/.test(required(v.contactPhone))) invalid();
  const params = [
    id || randomUUID(),
    user,
    building,
    required(v.roomNo),
    required(v.bedLabel),
    required(v.contactName),
    required(v.contactPhone),
    v.isDefault ?? false,
  ];
  const result = await tx.one(
    `INSERT INTO addresses AS a(id,user_id,campus_id,building_id,room_no,bed_label,contact_name,contact_phone,is_default,status)
    VALUES($1,$2,'campus_demo',$3,$4,$5,$6,$7,$8,'active')
    ON CONFLICT(id) DO UPDATE SET building_id=$3,room_no=$4,bed_label=$5,contact_name=$6,contact_phone=$7,
    is_default=$8,updated_at=now(),version=a.version+1 WHERE a.user_id=$2 RETURNING address_view(a) data`,
    params,
  );
  return result.data;
}

async function delivery(db, a, taskId, orderId, channel) {
  const rows = await db.many(
    `SELECT t.id "taskId",t.order_id "orderId",o.order_no "orderNo",o.business_date::text "businessDate",o.display_order_no "displayOrderNo",t.status,t.channel,t.campus_id "campusId",
    (SELECT count(*)::int FROM delivery_items WHERE task_id=t.id) "merchantCount",
    t.quoted_reward_fen "quotedRewardFen",
    CASE WHEN t.runner_id=$1 THEN t.trip_id END "tripId",
    CASE WHEN t.runner_id=$1 THEN (SELECT jsonb_agg(jsonb_build_object(
      'itemId',i.id,'merchantOrderId',i.merchant_order_id,'pickupStatus',i.pickup_status,
      'dropoffStatus',i.dropoff_status) ORDER BY i.id) FROM delivery_items i WHERE i.task_id=t.id) END items,
    CASE WHEN (t.runner_id=$1 AND t.status IN ('assigned','picked_up','delivering')) OR ($5 AND $3::text IS NOT NULL) THEN o.address_snapshot END address,
    CASE WHEN t.runner_id=$1 AND t.status IN ('assigned','picked_up','delivering') THEN ARRAY(
      SELECT m.id FROM delivery_items di JOIN merchant_orders m ON m.id=di.merchant_order_id
      WHERE di.task_id=t.id AND di.order_id=t.order_id AND m.order_id=t.order_id
        AND m.kitchen_status='ready' ORDER BY m.id
    ) END "readyMerchantOrderIds"
    FROM delivery_tasks t JOIN orders o ON o.id=t.order_id
    WHERE ($5 OR (t.campus_id=$2 AND ((t.runner_id=$1 AND t.status<>'cancelled') OR
      (t.runner_id IS NULL AND t.status='unassigned'))))
    AND ($3::text IS NULL OR t.id=$3) AND ($4::text IS NULL OR t.order_id=$4)
    AND ($3 IS NOT NULL OR $4 IS NOT NULL OR (t.status='unassigned' AND o.payment_status IN ('paid','partially_refunded')))
    AND ($6::text IS NULL OR t.channel=$6) ORDER BY t.created_at DESC`,
    [a.runnerId, a.campusId, taskId, orderId, a.role === "admin", channel],
  );
  for (const row of rows) {
    if (row.items == null) delete row.items;
    if (row.tripId == null) delete row.tripId;
    if (row.address == null) delete row.address;
    if (row.readyMerchantOrderIds == null) delete row.readyMerchantOrderIds;
  }
  return taskId || orderId ? rows[0] || denied() : { items: rows };
}

async function route(db, method, path, b, a, token, requestId, authorizedWrite, channel, loginTransport) {
  const post = method === "POST",
    read = method === "GET";
  if (post && path === "/admin/workbench/accounts") {
    if (!a || a.role!=="admin") denied();
    return authorizedWrite(tx=>accounts.manage(tx,a,b,requestId));
  }
  if (post && path === "/auth/workbench" && process.env.H404_WORKBENCH_ACCOUNTS) denied();
  if (post && path === "/auth/workbench/login") return passwordLogin(db, b);
  if (post && ["/auth/wechat", "/auth/workbench"].includes(path)) return login(db, path, b, a, token, loginTransport);
  if (read && path === "/deliveries/trips") {
    if (!a) fail("UNAUTHORIZED", "未登录", 401);
    if (a.role !== "runner") denied();
    return listTrips(db, a);
  }
  if (post && (path.startsWith("/deliveries/") || path.startsWith("/delivery-tasks/") ||
      /^\/(orders\/[^/]+\/delivery-code\/rotate|admin\/deliveries\/[^/]+\/resume)$/.test(path)))
    return deliveryRequest(path, b, a, requestId, authorizedWrite);
  const config = path.match(/^\/admin\/config\/([^/]+)$/);
  if ((read || method === "PATCH") && config) {
    if (!a) fail("UNAUTHORIZED", "未登录", 401);
    if (a.role !== "admin") denied();
    const key = required(decodeURIComponent(config[1]));
    if (read) {
      if (key !== "demo" && key !== "runner_multi_trip_mode") invalid();
      const row = await latestConfig(db, key);
      const value = row?.value_type === "int"
        ? Number(row.value_int)
        : row?.value_type === "text"
          ? row.value_text
          : row?.value_bool ?? row?.value_text ?? null;
      return { key, value, revision: row?.revision ?? 0 };
    }
    return authorizedWrite((tx) => changeConfig(tx, a, key, b, requestId));
  }
  const addr = path.match(/^\/addresses(?:\/([^/]+)(\/default)?)?$/);
  const task = path.match(/^\/deliveries\/([^/]+)$/);
  const reviewPath = path.match(
    /^\/admin\/(role-applications|roles)\/([^/]+)\/(approve|reject|binding|disable|revoke)$/,
  );
  if (
    !addr &&
    !reviewPath &&
    !(task && read) &&
    !["/auth/me", "/auth/logout", "/auth/role-applications", "/admin/role-applications"].includes(path)
  )
    return;
  if (!a) fail("UNAUTHORIZED", "未登录", 401);
  if (read && path === "/auth/me") {
    const { fixture, ...profile } = a;
    return profile;
  }
  if (post && path === "/auth/logout") {
    await db.query("UPDATE sessions SET revoked_at=now() WHERE token_hash=$1", [hash(token)]);
    return { revoked: true };
  }
  if (path.startsWith("/admin/")) {
    if (a.role !== "admin") denied();
    if (read && !reviewPath)
      return { items: await db.many("SELECT * FROM role_applications ORDER BY created_at DESC") };
    if (post && reviewPath) return authorizedWrite((tx) => review(tx, a, reviewPath, b, requestId));
    missing();
  }
  if (task) {
    if (a.role === "customer" && task[1] === "available") missing();
    if (!["runner", "admin"].includes(a.role)) denied();
    return delivery(db, a, task[1] === "available" ? null : task[1], null, task[1] === "available" ? channel : null);
  }
  if (a.role !== "customer") denied();
  if (addr) return db.withTransaction((tx) => addresses(tx, a.userId, addr, method, b));
  if (post && path === "/auth/role-applications") {
    if (!["runner", "merchant"].includes(b.role)) invalid();
    return db.one("INSERT INTO role_applications(id,user_id,role) VALUES($1,$2,$3) RETURNING *", [
      randomUUID(),
      a.userId,
      b.role,
    ]);
  }
  missing();
}
module.exports = { bind, seed, authenticate, lockMerchantActor, route, delivery };

const closed = new Set([
  "liveMerchantFulfillment",
  "liveMembershipBilling",
  "livePayment",
  "liveSettlement",
  "autoVoiceCall",
  "productionPublish",
]);

function latestConfig(tx, key) {
  return tx.one(
    `SELECT * FROM business_config WHERE config_key=$1
    AND scope_type='global' AND scope_id='' ORDER BY revision DESC LIMIT 1`,
    [key],
  );
}
async function changeConfig(tx, actor, key, { value, reason, expectedRevision }, requestId) {
  if (closed.has(key) && value !== false) denied();
  if (!closed.has(key) && key !== "demo" && key !== "runner_multi_trip_mode") invalid();
  reason = required(reason);
  if (key === "runner_multi_trip_mode") {
    if (value !== "single_active_trip" && value !== "allow_multi_trip") invalid();
  }
  const type =
    value === null
      ? "null"
      : Number.isSafeInteger(value)
        ? "int"
        : typeof value === "boolean"
          ? "bool"
          : typeof value === "string"
            ? "text"
            : invalid();
  await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["config:" + key]);
  const before = await latestConfig(tx, key);
  if (key === "demo" || key === "runner_multi_trip_mode") {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) invalid();
    if (expectedRevision !== (before?.revision ?? 0)) fail("VERSION_CONFLICT", "配置已更新，请刷新");
  }
  const after = await tx.one(
    `INSERT INTO business_config(config_key,scope_type,value_type,
    value_int,value_bool,value_text,revision,effective_at,changed_by)
    VALUES($1,'global',$2,$3,$4,$5,$6,now(),$7) RETURNING *`,
    [
      key,
      type,
      type === "int" ? value : null,
      type === "bool" ? value : null,
      type === "text" ? value : null,
      (before?.revision || 0) + 1,
      actor.actorId,
    ],
  );
  await tx.query(
    `INSERT INTO audit_logs(id,actor_id,action,business_id,summary,before_diff,after_diff,request_id)
    VALUES($1,$2,'config.patch',$3,$4,$5,$6,$7)`,
    [randomUUID(), actor.actorId, key, reason, before || { exists: false }, after, requestId],
  );
  return { key, value, audited: true, reason, revision: after.revision };
}
