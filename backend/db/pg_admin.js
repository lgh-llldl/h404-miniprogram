"use strict";
const { fail } = require("../mock/lib/quote");
const { randomUUID } = require("node:crypto");
const valid = (ok) => {
  if (!ok) fail("VALIDATION_ERROR", "管理参数无效", 400);
};
const str = (x) =>
  typeof x === "string" && x.trim() && x.length <= 256 && !x.includes("\0");
const num = (x, min = 0, max = 10000000) =>
  Number.isInteger(x) && x >= min && x <= max;
function keys(o, list) {
  valid(
    o &&
      typeof o === "object" &&
      !Array.isArray(o) &&
      Object.keys(o).every((k) => list.includes(k)),
  );
}
const channels = ["hot_food", "convenience"];
const fields = {
  minSubtotalFen: "min_subtotal_fen",
  deliveryFeeFen: "delivery_fee_fen",
  memberPriceFen: "member_price_fen",
  memberDurationDays: "member_duration_seconds",
  memberMinSubtotalFen: "member_min_subtotal_fen",
  memberDeliveryFeeFen: "member_delivery_fee_fen",
  noodleFreeUsesPerPeriod: "noodle_free_uses_per_period",
  noodleServiceFeeFen: "noodle_service_fee_fen",
  etaMinutes: "eta_minutes",
  timeoutMinutes: "timeout_minutes",
  phoneMinutes: "phone_minutes",
};
function view(row) {
  const data = {
    channel: row.channel,
    revision: row.revision,
    effectiveAt: row.effective_at,
    changedBy: row.changed_by,
  };
  for (const [k, col] of Object.entries(fields)) data[k] = row[col] ?? null;
  data.memberDurationDays /= 86400;
  return data;
}
async function active(tx, channel) {
  return tx.one(
    "SELECT * FROM channel_pricing WHERE channel=$1 AND (revision=1 OR effective_at<=statement_timestamp()) ORDER BY revision DESC LIMIT 1",
    [channel],
  );
}
async function plan(tx, row, snapshot) {
  const c = snapshot ?? await active(tx, row.channel);
  if (!snapshot && c.revision === 1)
    c.noodle_free_uses_per_period = row.noodle_free_uses_per_period;
  return {
    ...row,
    price_fen: c.member_price_fen,
    duration_seconds: c.member_duration_seconds,
    rule_version: c.revision,
    noodle_free_uses_per_period: c.noodle_free_uses_per_period,
    config: c,
  };
}
async function config(tx, b, actor) {
  keys(b, [
    "channel",
    "expectedRevision",
    "changes",
    "revertRevision",
    "effectiveAt",
    "reason",
  ]);
  valid(channels.includes(b.channel) && num(b.expectedRevision, 1));
  await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    "pricing:" + b.channel,
  ]);
  const head = await tx.one(
    "SELECT * FROM channel_pricing WHERE channel=$1 ORDER BY revision DESC LIMIT 1",
    [b.channel],
  );
  if (head.revision !== b.expectedRevision)
    fail("VERSION_CONFLICT", "配置版本冲突");
  const before = await active(tx, b.channel);
  let base = before;
  if ("revertRevision" in b) {
    valid(num(b.revertRevision, 1) && !("changes" in b));
    base = await tx.one(
      "SELECT * FROM channel_pricing WHERE channel=$1 AND revision=$2",
      [b.channel, b.revertRevision],
    );
    valid(base);
  } else {
    keys(b.changes, Object.keys(fields));
    valid(Object.keys(b.changes).length);
  }
  const v = { ...view(base), ...b.changes };
  for (const k of Object.keys(fields)) {
    if (k.endsWith("Minutes")) valid(v[k] === null || num(v[k], 1, 10080));
    else if (k.startsWith("noodle") && b.channel === "hot_food")
      valid(v[k] === null);
    else valid(num(v[k]));
  }
  valid(
    num(v.memberDurationDays, 1, 3650) &&
      v.memberPriceFen > 0 &&
      v.memberMinSubtotalFen <= v.minSubtotalFen &&
      v.memberDeliveryFeeFen <= v.deliveryFeeFen,
  );
  valid(
    v.phoneMinutes === null ||
      (v.timeoutMinutes !== null && v.phoneMinutes >= v.timeoutMinutes),
  );
  if ("effectiveAt" in b) {
    const s = b.effectiveAt;
    valid(
      str(s) &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(s) &&
        Date.parse(s) > Date.now() &&
        new Date(s).toISOString().slice(0, 19) === s.slice(0, 19),
    );
  }
  v.memberDurationDays *= 86400;
  const after = await tx.one(
    `INSERT INTO channel_pricing(id,channel,revision,effective_at,changed_by,allow_cross_merchant,max_customer_orders_per_trip,${Object.values(fields)})
 VALUES($1,$2,$3,coalesce($4,statement_timestamp()),$5,$6,5,${Object.keys(fields).map((_, i) => "$" + (7 + i))}) RETURNING *`,
    [
      randomUUID(),
      b.channel,
      head.revision + 1,
      b.effectiveAt,
      actor,
      base.allow_cross_merchant,
      ...Object.keys(fields).map((k) => v[k]),
    ],
  );
  return [b.channel, view(before), view(after)];
}
const productQuery = (
  extra = "",
) => `SELECT ${extra}p.id AS "productId",s.id AS "skuId",p.name,p.channel,p.category_id AS "categoryId",p.category_name AS "categoryName",
 p.merchant_id AS "merchantId",p.image_ref AS "imageRef",s.spec_label AS "specLabel",s.sale_price_fen AS "priceFen",s.stock_qty AS inventory,s.status,p.status AS "productStatus",p.version,s.version AS "skuVersion"
 FROM products p JOIN skus s ON s.product_id=p.id`;
const products = productQuery();
const reads = {
  products,
  merchants: "SELECT * FROM merchants",
  runners:
    "SELECT d.*,r.id AS role_id FROM runners d JOIN user_roles r ON r.user_id=d.user_id AND r.role='runner'",
  staff:
    "SELECT r.xmin::text::bigint::float8 AS version,r.id,r.user_id,r.scope_id,r.active,m.permission_scope FROM user_roles r LEFT JOIN merchant_members m ON m.user_id=r.user_id AND m.merchant_id=r.scope_id WHERE r.role='merchant'",
  payments:
    "SELECT id,order_id,membership_purchase_id,amount_fen,status,created_at FROM payments",
  refunds:
    "SELECT id,order_id,membership_purchase_id,amount_fen,status,created_at FROM refunds",
  memberships:
    "SELECT id,user_id,channel,status,start_at,expires_at FROM memberships",
  deliveries: "SELECT id,order_id,status,runner_id,channel FROM delivery_tasks",
  exceptions: "SELECT *,xmin::text::bigint::float8 AS version FROM admin_cases",
  audit:
    "SELECT * FROM audit_logs WHERE action LIKE 'admin.%' ORDER BY created_at DESC",
};
function checkVersion(expected, actual) {
  if (actual === undefined && expected === undefined) return;
  valid(Number.isSafeInteger(expected) && expected > 0);
  if (expected !== actual) fail("VERSION_CONFLICT", "数据已更新，请刷新");
}
async function product(tx, b) {
  keys(b, [
    "reason",
    "skuId",
    "productId",
    "name",
    "categoryId",
    "categoryName",
    "channel",
    "merchantId",
    "priceFen",
    "inventory",
    "status",
    "specLabel",
    "imageRef",
    "create",
    "expectedVersion",
    "expectedSkuVersion",
  ]);
  valid(
    Object.keys(b).filter((k) => !k.startsWith("expected")).length > 2 &&
      str(b.skuId) &&
      (!("create" in b) || typeof b.create === "boolean"),
  );
  const get = () =>
    tx.one(products + " WHERE s.id=$1 FOR UPDATE OF s,p", [b.skuId]);
  const old = await get();
  if (!!old === !!b.create) fail("VERSION_CONFLICT", "SKU 已存在或不存在");
  checkVersion(b.expectedVersion, old?.version);
  if ("inventory" in b || "expectedSkuVersion" in b) checkVersion(b.expectedSkuVersion, old?.skuVersion);
  const v = { specLabel: "", status: "off_sale", ...old, ...b };
  valid(
    [v.name, v.categoryId, v.categoryName, v.productId, v.merchantId].every(
      str,
    ) &&
      channels.includes(v.channel) &&
      num(v.priceFen) &&
      ((old && !("inventory" in b)) || num(v.inventory)) &&
      ["on_sale", "off_sale"].includes(v.status) &&
      (v.specLabel === "" || str(v.specLabel)) &&
      (v.imageRef == null || str(v.imageRef)),
  );
  valid(!old || (old.productId === v.productId && old.channel === v.channel));
  valid(
    await tx.one(
      "SELECT id FROM merchants WHERE id=$1 AND channel=$2 FOR KEY SHARE",
      [v.merchantId, v.channel],
    ),
  );
  const args = [
    v.productId,
    v.merchantId,
    v.channel,
    v.categoryId,
    v.categoryName,
    v.name,
    v.imageRef,
  ];
  if (old)
    await tx.query(
      "UPDATE products SET merchant_id=$2,channel=$3,category_id=$4,category_name=$5,name=$6,image_ref=$7,status='on_sale',version=version+1,updated_at=now() WHERE id=$1",
      args,
    );
  else
    valid(
      await tx.one(
        "INSERT INTO products(id,merchant_id,channel,category_id,category_name,name,image_ref,status) VALUES($1,$2,$3,$4,$5,$6,$7,'on_sale') ON CONFLICT DO NOTHING RETURNING id",
        args,
      ),
    );
  await tx.query(
    `INSERT INTO skus(id,product_id,spec_label,sale_price_fen,inventory_mode,stock_qty,status)
 VALUES($1,$2,$3,$4,'tracked',$5,$6) ON CONFLICT(id) DO UPDATE SET spec_label=$3,sale_price_fen=$4,inventory_mode='tracked',stock_qty=$5,status=$6,version=skus.version+1,updated_at=now()`,
    [v.skuId, v.productId, v.specLabel, v.priceFen, v.inventory, v.status],
  );
  return [v.skuId, old, await get()];
}
async function edit(tx, type, b, actor) {
  if (type === "pricing") return config(tx, b, actor);
  if (type === "products") {
    valid(str(b.skuId));
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      "sku:" + b.skuId,
    ]);
    return product(tx, b);
  }
  valid(
    str(b.id) &&
      Object.keys(b).filter((k) => !k.startsWith("expected")).length > 2,
  );
  if (type === "merchants") {
    keys(b, [
      "id",
      "reason",
      "name",
      "expectedVersion",
      "businessHours",
      "capacity",
      "acceptMode",
      "businessStatus",
    ]);
    const old = await tx.one("SELECT * FROM merchants WHERE id=$1 FOR UPDATE", [
      b.id,
    ]);
    valid(old);
    checkVersion(b.expectedVersion, old.version);
    const {
      name = old.name,
      businessHours: h = old.business_hours,
      capacity = old.capacity_limit,
      acceptMode = old.accept_mode,
      businessStatus = old.business_status,
    } = b;
    const time = (x) =>
      typeof x === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(x);
    valid(
      str(name) &&
        (capacity === null || num(capacity, 1)) &&
        ["auto", "manual"].includes(acceptMode) &&
        ["open", "paused", "closed"].includes(businessStatus),
    );
    valid(
      h === null ||
        (Array.isArray(h) && h.length === 2 && h.every(time) && h[0] < h[1]),
    );
    return [
      b.id,
      old,
      await tx.one(
        `UPDATE merchants SET name=$2,business_hours=$3,capacity_limit=$4,accept_mode=$5,business_status=$6,
 accept_mode_version=accept_mode_version+(accept_mode<>$5)::int,version=version+1,updated_at=now() WHERE id=$1 RETURNING *`,
        [
          b.id,
          name,
          h ? JSON.stringify(h) : null,
          capacity,
          acceptMode,
          businessStatus,
        ],
      ),
    ];
  }
  if (type === "runners" || type === "staff") {
    const staff = type === "staff";
    keys(
      b,
      staff
        ? ["id", "reason", "expectedVersion", "merchantId", "enabled", "unbind"]
        : ["id", "reason", "expectedVersion", "enabled", "orderCap"],
    );
    const role = staff ? "merchant" : "runner";
    const r = await tx.one(
      "SELECT *,xmin::text::bigint::float8 AS version FROM user_roles WHERE role=$1 AND id=$2 FOR UPDATE",
      [role, b.id],
    );
    valid(r);
    const enabled =
      b.unbind === true
        ? false
        : b.enabled === undefined
          ? r.active
          : b.enabled;
    valid(
      typeof enabled === "boolean" &&
        (!("unbind" in b) ||
          (b.unbind === true && !("enabled" in b) && !("merchantId" in b))),
    );
    let scope = r.scope_id,
      prior,
      next;
    if (staff) {
      checkVersion(b.expectedVersion, r.version);
      prior = await tx.many(
        "SELECT * FROM merchant_members WHERE user_id=$1 FOR UPDATE",
        [r.user_id],
      );
      if ("merchantId" in b) scope = b.merchantId;
      if (b.unbind) scope = null;
      else
        valid(
          str(scope) &&
            (await tx.one("SELECT id FROM merchants WHERE id=$1", [scope])),
        );
      await tx.query(
        "UPDATE merchant_members SET active=false WHERE user_id=$1",
        [r.user_id],
      );
      if (enabled) await require("./pg_auth").bind(tx, role, r.user_id, scope);
      next = await tx.many("SELECT * FROM merchant_members WHERE user_id=$1", [
        r.user_id,
      ]);
    } else {
      prior = await tx.one(
        "SELECT * FROM runners WHERE user_id=$1 FOR UPDATE",
        [r.user_id],
      );
      valid(prior);
      checkVersion(b.expectedVersion, prior.version);
      const cap = "orderCap" in b ? b.orderCap : prior.order_cap;
      valid(num(cap, 1, 5));
      next = await tx.one(
        "UPDATE runners SET order_cap=$2,status=$3,version=version+1,updated_at=now() WHERE user_id=$1 RETURNING *",
        [r.user_id, cap, enabled ? "active" : "suspended"],
      );
    }
    const after = await tx.one(
      "UPDATE user_roles SET active=$2,scope_id=$3,updated_at=now() WHERE id=$1 RETURNING *,xmin::text::bigint::float8 AS version",
      [b.id, enabled, scope],
    );
    if (!enabled || scope !== r.scope_id)
      await tx.query(
        "UPDATE sessions SET revoked_at=now() WHERE role_id=$1 AND revoked_at IS NULL",
        [b.id],
      );
    return [
      b.id,
      { role: r, prior },
      { role: after, next, version: staff ? after.version : next.version },
    ];
  }
  keys(b, ["id", "action", "reason", "expectedVersion"]);
  valid(
    ["mark", "resolve", "note"].includes(b.action) &&
      (await tx.one("SELECT id FROM orders WHERE id=$1 FOR UPDATE", [b.id])),
  );
  const old = await tx.one(
    "SELECT *,xmin::text::bigint::float8 AS version FROM admin_cases WHERE order_id=$1",
    [b.id],
  );
  checkVersion(b.expectedVersion, old?.version);
  if (b.action === "resolve" && old?.status !== "open")
    fail("ORDER_STATE_CONFLICT", "无待处理异常");
  const status =
    b.action === "mark"
      ? "open"
      : b.action === "resolve"
        ? "resolved"
        : old?.status || "note";
  return [
    b.id,
    old,
    await tx.one(
      "INSERT INTO admin_cases VALUES($1,$2,$3,now()) ON CONFLICT(order_id) DO UPDATE SET status=$2,note=$3,updated_at=now() RETURNING *,xmin::text::bigint::float8 AS version",
      [b.id, status, b.reason],
    ),
  ];
}
async function handle(insertOutbox, tx, auth, type, q, b, requestId, post) {
  if (auth.role !== "admin") fail("FORBIDDEN", "无权限", 403);
  if (!post) {
    if (type === "pricing") {
      const channel = q.get("channel");
      valid(channels.includes(channel));
      // Keep the active contents and optimistic lock token on one statement snapshot.
      const rows = await tx.many(
        `SELECT *, (revision=1 OR effective_at<=statement_timestamp()) AS effective
         FROM channel_pricing WHERE channel=$1 ORDER BY revision DESC`,
        [channel],
      );
      return { current: view(rows.find((row) => row.effective)), history: rows.map(view) };
    }
    return { items: await tx.many(reads[type]) };
  }
  valid(str(b.reason));
  const [id, before, after] = await edit(tx, type, b, auth.actorId);
  if (type === "exceptions") {
    await insertOutbox(tx, {
      eventType: "admin.exception_updated", aggregateType: "admin_case", aggregateId: id,
      aggregateVersion: after.version, requestId,
      data: { orderId: id, action: b.action, status: after.status }
    });
  }
  if (type === "merchants" && before.accept_mode !== after.accept_mode) {
    await insertOutbox(tx, {
      eventType: "merchant.accept_mode_changed",
      aggregateType: "merchant",
      aggregateId: id,
      aggregateVersion: after.accept_mode_version,
      merchantId: id,
      requestId,
      data: {
        merchantId: id,
        acceptMode: after.accept_mode,
        acceptModeVersion: after.accept_mode_version,
      },
    });
  }
  await tx.query(
    "INSERT INTO audit_logs(id,actor_id,action,business_id,summary,before_diff,after_diff,request_id) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,$7)",
    [
      auth.actorId,
      "admin." + type,
      id,
      b.reason,
      before || {},
      after,
      requestId,
    ],
  );
  return after;
}
module.exports = { handle, plan, productQuery, checkVersion };
