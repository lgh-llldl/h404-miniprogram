"use strict";

const { isDeepStrictEqual } = require("node:util");
const { validateRemark, merchantRemark } = require("../mock/lib/remarks");
const crypto = require("node:crypto");
const { loadCatalog } = require("../mock/lib/catalog");
const { calculate, fail } = require("../mock/lib/quote");
const { receiptFor, verifyReceipt } = require("./payment/mock");
const { guard, serverAdapter } = require("./payment");
const { paymentInput } = require("./payment/shared");
const { lifecycle, record } = require("./payment/records");
const { persistCallbackAudit } = require("./payment/callback_audit");
const { createAfterSales } = require("./pg_after_sales");
const { createMessagesService } = require("./pg_messages");

const authService = require("./pg_auth");
const SESSION_MS = 5 * 60000;
const PAY_CHANNELS = new Set(["wechat_mock", "alipay_mock"]);
const CAMPUS_ID = "campus_demo";
const BUILDING_ID = "building_demo_001";
const CUSTOMER_ID = "usr_customer_demo";
const ADDRESS_ID = "addr_demo_001";

function id(prefix) {
  return prefix + "_" + crypto.randomBytes(6).toString("hex");
}

// Each insert targets only its generated code with ON CONFLICT DO NOTHING.
// A collision returns no row and leaves the surrounding transaction usable.
async function insertWithUniqueCode(insert) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const row = await insert();
    if (row) return row;
  }
  fail("ORDER_STATE_CONFLICT", "编号分配失败，请重试", 409);
}

function iso(value) {
  return new Date(value).toISOString();
}

function sha256(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex");
}

function envelope(code, message, data, requestId) {
  return { code, message, data, requestId };
}

function normalizeNullable(value) {
  return value === undefined ? null : value;
}

function allocateDiscountFen(items, discountFen) {
  if (!Number.isInteger(discountFen) || discountFen < 0) throw new Error("INVALID_DISCOUNT_FEN");
  const subtotalFen = items.reduce((sum, line) => sum + line.lineSubtotalFen, 0);
  if (!subtotalFen) {
    if (discountFen) throw new Error("DISCOUNT_EXCEEDS_SUBTOTAL");
    return items.map(() => 0);
  }
  if (discountFen > subtotalFen) throw new Error("DISCOUNT_EXCEEDS_SUBTOTAL");
  const allocations = items.map(line => Math.floor(discountFen * line.lineSubtotalFen / subtotalFen));
  let remainder = discountFen - allocations.reduce((sum, value) => sum + value, 0);
  for (let index = 0; remainder > 0; index = (index + 1) % items.length) {
    if (allocations[index] >= items[index].lineSubtotalFen) continue;
    allocations[index] += 1;
    remainder -= 1;
  }
  return allocations;
}

function createOrderPersistence({ db, adapter = serverAdapter(), loginTransport }) {
  if (!db || typeof db.withTransaction !== "function") {
    throw new Error("PG_ORDER_DB_REQUIRED");
  }

  require("./payment/shared").requireProvider(adapter);
  const wx = adapter.provider === "wechat_v3";
  const catalog = loadCatalog();
  const admin = require("./pg_admin");
  let initialized = false;

  async function seedReferenceData(tx) {
    await tx.query(
      `INSERT INTO campuses (id, name, status) VALUES ($1, $2, 'open')
       ON CONFLICT (id) DO NOTHING`,
      [CAMPUS_ID, "H404 A02 隔离测试校区"]
    );
    await tx.query(
      `INSERT INTO buildings (id, campus_id, name, status) VALUES ($1, $2, $3, 'open')
       ON CONFLICT DO NOTHING`,
      [BUILDING_ID, CAMPUS_ID, "1号楼"]
    );
    await tx.query(
      `INSERT INTO users (id, status, display_name) VALUES ($1, 'active', $2)
       ON CONFLICT (id) DO NOTHING`,
      [CUSTOMER_ID, "H404 演示顾客"]
    );
    await tx.query(
      `INSERT INTO user_roles (id, user_id, role, active) VALUES ($1, $2, 'customer', TRUE)
       ON CONFLICT DO NOTHING`,
      ["role_customer_demo", CUSTOMER_ID]
    );
    await tx.query(
      `INSERT INTO addresses (id, user_id, campus_id, building_id, room_no, bed_label, status)
       VALUES ($1, $2, $3, $4, '312', '上铺A', 'active')
       ON CONFLICT (id) DO NOTHING`,
      [ADDRESS_ID, CUSTOMER_ID, CAMPUS_ID, BUILDING_ID]
    );

    for (const merchant of Object.values(catalog.merchants)) {
      await tx.query(
        `INSERT INTO merchants (id, campus_id, name, channel, business_status, accept_mode,
          accept_mode_version, version)
         VALUES ($1, $2, $3, $4, 'open', $5, 1, 1)
         ON CONFLICT (id) DO NOTHING`,
        [merchant.merchantId, CAMPUS_ID, merchant.name, merchant.channel, merchant.acceptMode || "auto"]
      );
    }

    await authService.seed(tx, Object.keys(catalog.merchants));
    const productIds = new Set();
    for (const sku of catalog.skus) {
      if (!productIds.has(sku.productId)) {
        productIds.add(sku.productId);
        await tx.query(
          `INSERT INTO products (id, merchant_id, channel, category_id, category_name,
            name, image_ref, status, source_menu_id, version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'on_sale', $8, 1)
           ON CONFLICT (id) DO NOTHING`,
          [sku.productId, sku.merchantId, sku.channel, sku.categoryId, sku.categoryName,
            sku.name, sku.imageRef || null, sku.skuId]
        );
      }
      await tx.query(
        `INSERT INTO skus (id, product_id, spec_label, sale_price_fen, inventory_mode,
          stock_qty, status, version)
         VALUES ($1, $2, $3, $4, 'tracked', 1000, $5, 1)
         ON CONFLICT (id) DO NOTHING`,
        [sku.skuId, sku.productId, sku.specLabel || "", sku.salePriceFen, sku.status || "on_sale"]
      );
    }

    const coupons = [
      ["c1", "崩溃星期三四人桶券", 0],
      ["c2", "新客独行盒减 2 元", 200],
      ["c3", "多酱两包", 0],
      ["c4", "室友裂变券", 0]
    ];
    for (const [couponId, title, discountFen] of coupons) {
      await tx.query(
        `INSERT INTO coupons (id, title, discount_fen, status) VALUES ($1, $2, $3, 'active')
         ON CONFLICT (id) DO NOTHING`,
        [couponId, title, discountFen]
      );
    }
  }

  async function init() {
    if (initialized) return;
    await db.withTransaction(seedReferenceData);
    initialized = true;
  }

  async function beginIdempotency(tx, actorId, key, requestHash, resume = false, authorize) {
    const inserted = await tx.query(
      `INSERT INTO idempotency_keys (actor_id, idempotency_key, request_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (actor_id, idempotency_key) DO NOTHING
       RETURNING actor_id`,
      [actorId, key, requestHash]
    );
    if (inserted.rowCount) {
      if (authorize) await authorize();
      return null;
    }
    const existing = await tx.one(
      `SELECT request_hash, http_status, response_body
       FROM idempotency_keys WHERE actor_id = $1 AND idempotency_key = $2 FOR UPDATE`,
      [actorId, key]
    );
    if (authorize) await authorize();
    if (!existing || existing.request_hash !== requestHash) {
      fail("IDEMPOTENCY_CONFLICT", "同一幂等键对应不同请求", 409);
    }
    if (resume && !existing.response_body) return null;
    if (!existing.response_body) fail("ORDER_STATE_CONFLICT", "原请求尚未完成，请重试", 409);
    // All consumers share this key space, including non-payment operations.
    const data = existing.response_body.data;
    if (data?.paymentId) paymentInput(await tx.one("SELECT * FROM payments WHERE id=$1", [data.paymentId]), adapter);
    if (data?.refundId) {
      const current = await passes.currentRefund(data.refundId);
      // A lost application response may be retried after an independent review.
      // Refresh only refund views, never a payment exception carrying a refundId.
      if (wx || (data.status === "pending_review" && data.review === true))
        existing.response_body.data = current;
    }
    return { status: existing.http_status || 200, body: existing.response_body, replayed: true };
  }

  async function finishIdempotency(tx, actorId, key, status, body) {
    await tx.query(
      `UPDATE idempotency_keys SET http_status = $3, response_code = $4, response_body = $5
       WHERE actor_id = $1 AND idempotency_key = $2`,
      [actorId, key, status, body.code, body]
    );
  }


  const messages = createMessagesService(db);
  const afterSales = createAfterSales({ db, beginIdempotency, finishIdempotency, envelope });

  function customerItems(items) {
    return items.map(row => ({
      ...itemView(row),
      remark: row.remark || null,
      spec: row.spec_snapshot || ""
    }));
  }

  function mapStudentStatus(order, deliveryStatus) {
    const pay = order.payment_status;
    const ful = order.fulfillment_status;
    const del = deliveryStatus || null;
    if (pay === "unpaid" || ful === "pending_payment") return { status: "unpaid", statusText: "待支付" };
    if (ful === "cancelled" || pay === "closed") return { status: "cancelled", statusText: "已取消" };
    if (ful === "delivered" || del === "delivered") return { status: "delivered", statusText: "已交到床位" };
    if (del === "picked_up" || del === "delivering") return { status: "picked", statusText: "骑手已取，在路上" };
    if (del === "assigned" || ful === "ready") return { status: "ready", statusText: "待骑手取餐" };
    if (ful === "delivering") return { status: "picked", statusText: "骑手已取，在路上" };
    if (ful === "preparing") return { status: "cooking", statusText: "正在做，还没出楼" };
    if (pay === "refund_pending") return { status: "paid", statusText: "售后中" };
    if (ful === "paid" || pay === "paid" || pay === "partially_refunded" || pay === "refunded") {
      return { status: "paid", statusText: pay === "refunded" ? "已退款" : pay === "partially_refunded" ? "部分退款" : "已付款，等出餐" };
    }
    return { status: ful || "paid", statusText: "处理中" };
  }

  function customerOrderListItem(record, auth, tickets) {
    const base = publicOrder(record, auth);
    const student = mapStudentStatus(record.order, record.order.delivery_status);
    return {
      ...base,
      items: customerItems(record.items),
      createdAt: iso(record.order.created_at),
      updatedAt: iso(record.order.updated_at),
      address: record.order.address_snapshot,
      studentStatus: student.status,
      studentStatusText: student.statusText,
      afterSalesSummary: afterSales.summaryOf(tickets)
    };
  }

  async function customerOrderDetail(record, auth) {
    const tickets = await afterSales.listForOrder(record.order.id);
    const history = await afterSales.statusHistory(record.order.id);
    const base = customerOrderListItem(record, auth, tickets);
    return {
      ...base,
      afterSales: tickets,
      statusHistory: history
    };
  }

  async function reserveInventory(tx, orderId, orderItemId, skuId, quantity, unitPriceFen, expiresAt) {
    const sku = await tx.one(
      `SELECT s.id, s.inventory_mode, s.stock_qty, s.status, s.sale_price_fen,
        p.merchant_id, p.status AS product_status, m.business_status
       FROM skus s
       JOIN products p ON p.id = s.product_id
       JOIN merchants m ON m.id = p.merchant_id
       WHERE s.id = $1
       FOR UPDATE OF s FOR SHARE OF p, m`,
      [skuId]
    );
    if (!sku || sku.product_status !== "on_sale" || sku.status !== "on_sale") fail("OUT_OF_STOCK", "商品或数量不可购买", 400);
    if (sku.business_status !== "open") fail("MERCHANT_CLOSED", "门店暂停接单", 400);
    if (sku.sale_price_fen !== unitPriceFen) fail("QUOTE_CHANGED", "商品价格已变化，请重新确认");
    if (sku.inventory_mode === "tracked") {
      if (sku.stock_qty === null || sku.stock_qty < quantity) {
        fail("OUT_OF_STOCK", "库存不足", 400);
      }
      await tx.query(
        "UPDATE skus SET stock_qty = stock_qty - $2, version = version + 1, updated_at = now() WHERE id = $1",
        [skuId, quantity]
      );
    }
    await tx.query(
      `INSERT INTO inventory_reservations (id, sku_id, order_item_id, quantity, status, expires_at)
       VALUES ($1, $2, $3, $4, 'reserved', $5)`,
      [id("inv"), skuId, orderItemId, quantity, expiresAt]
    );
    return orderId;
  }

  async function releaseReservations(tx, orderId) {
    const rows = await tx.many(
      `SELECT ir.id, ir.sku_id, ir.quantity, ir.status, s.inventory_mode
       FROM inventory_reservations ir
       JOIN order_items oi ON oi.id = ir.order_item_id
       JOIN skus s ON s.id = ir.sku_id
       WHERE oi.order_id = $1 AND ir.status = 'reserved'
       ORDER BY s.id, ir.id
       FOR UPDATE OF ir, s`,
      [orderId]
    );
    for (const row of rows) {
      await tx.query(
        "UPDATE inventory_reservations SET status = 'released', updated_at = now() WHERE id = $1",
        [row.id]
      );
      if (row.inventory_mode === "tracked") {
        await tx.query(
          "UPDATE skus SET stock_qty = stock_qty + $2, version = version + 1, updated_at = now() WHERE id = $1",
          [row.sku_id, row.quantity]
        );
      }
    }
  }

  async function confirmReservations(tx, orderId) {
    await tx.query(
      `UPDATE inventory_reservations ir
       SET status = 'confirmed', updated_at = now()
       FROM order_items oi
       WHERE oi.id = ir.order_item_id AND oi.order_id = $1 AND ir.status = 'reserved'`,
      [orderId]
    );
  }

  async function insertOutbox(tx, event) {
    const eventId = id("evt");
    const dedupeKey = event.dedupeKey
      || event.eventType + ":" + event.aggregateId + ":" + event.aggregateVersion + ":default";
    await tx.query(
      `INSERT INTO outbox_events (event_id, event_type, schema_version, aggregate_type,
        aggregate_id, aggregate_version, merchant_id, request_id, payload, dedupe_key,
        status, created_at)
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, 'pending', clock_timestamp())`,
      [eventId, event.eventType, event.aggregateType, event.aggregateId,
        event.aggregateVersion, event.merchantId || null, event.requestId,
        event.data, dedupeKey]
    );
    return eventId;
  }

  const { plans } = require("../../data/vip-config");
  const passes = require("./pg_memberships").memberships({ adapter, db, id, insertOutbox, releaseReservations });

  // Roll back the provisional key before sweeping expired orders. Commit the
  // sweep alone so no SKU lock survives into checkout, refund or fulfillment.
  async function withExpiryCleanup(requestId, work) {
    const retry = Symbol("expiry");
    async function attempt() {
      return db.withTransaction(async outer => {
        let owner;
        try {
          return await outer.withTransaction(tx => work(tx, async user => {
            owner = user;
            await passes.lock(tx, user, requestId, () => { throw retry; });
          }));
        } catch (error) {
          if (!owner || (error !== retry && !(error.status >= 400 && error.status < 500))) throw error;
          await passes.lock(outer, owner, requestId);
          return error === retry ? retry : { rejection: error };
        }
      });
    }
    let result = await attempt();
    while (result === retry) result = await attempt();
    if (result?.rejection) throw result.rejection;
    return result;
  }

  async function operation({ userId, key, hash, requestId, refundFen, auth, token }, action, ...args) {
    require("./payment/shared").requireOutsideTransaction(db, adapter);
    let response;
    try {
      response = await withExpiryCleanup(requestId, async (tx, lock) => {
      const authorize = (action === "approve" || action === "reject") ? async () => {
        if (auth?.role !== "admin" || auth.userId !== userId || args[2] !== userId)
          fail("FORBIDDEN", "无审批权限", 403);
        await authService.lockMerchantActor(tx, auth, token);
        require("./admin_rbac").enforceAdminSeparation({
          auth,
          actionKey: action === "reject" ? "refund:reject" : "refund:approve",
          businessId: args[0],
          requestId,
        });
      } : null;
      if (key) {
        const replay = await beginIdempotency(tx, userId, key, hash, false, authorize);
        if (replay) return replay;
      } else if (authorize) await authorize();
      if (action === "approve" || action === "reject" || action === "refund")
        await tx.query("SELECT pg_advisory_xact_lock_shared(404,708)");
      let owner = args[0];
      if (action === "approve" || action === "reject") {
        const target = await tx.one(`SELECT coalesce(o.customer_id,p.user_id) AS owner FROM refunds r
          LEFT JOIN orders o ON o.id=r.order_id LEFT JOIN membership_purchases p ON p.id=r.membership_purchase_id
          WHERE r.id=$1`, [args[0]]);
        owner = target?.owner;
      }
      if (owner) await lock(owner);
      const outcome = action === "purchase"
        ? await passes.purchase(tx, ...args)
        : await passes[action](tx, ...args, requestId, refundFen);
      const data = outcome.dispatch ? outcome.data : outcome;
      const body = envelope("OK", "成功", data, requestId);
      if (key) await finishIdempotency(tx, userId, key, 200, body);
      return outcome.dispatch ? { dispatch: outcome.dispatch } : { status: 200, body };
      });
    } catch (err) {
      await require("./admin_rbac").recordDeniedAudit(db, err);
      throw err;
    }
    if (!response.dispatch) return response;
    const data = await passes.dispatchRefund(response.dispatch, requestId);
    return { status: 200, body: envelope("OK", "成功", data, requestId) };
  }

  function planView(row) {
    const c = row.config;
    const benefits = [
      { icon:"bag", title:c.member_min_subtotal_fen ? "会员起送" : "免起送", text:c.member_min_subtotal_fen / 100 + "元起送" },
      { icon:"ride", title:c.member_delivery_fee_fen ? "会员配送" : "免配送", text:"配送费" + c.member_delivery_fee_fen / 100 + "元" }
    ];
    if (row.channel === "convenience") benefits.push({ icon:"cup", title:"泡面服务",
      text:"每周期赠送" + row.noodle_free_uses_per_period + "次，超出后" + c.noodle_service_fee_fen / 100 + "元/次" });
    const summary = benefits.map(b => b.title.startsWith("免") ? b.title : b.text).join(" · ");
    return { ...plans[row.channel], benefits, summary, minSubtotalFen:c.min_subtotal_fen, deliveryFeeFen:c.delivery_fee_fen,
      memberMinSubtotalFen:c.member_min_subtotal_fen, memberDeliveryFeeFen:c.member_delivery_fee_fen,
      noodleServiceFeeFen:c.noodle_service_fee_fen, planId: row.id, ruleVersion: row.rule_version, priceFen: row.price_fen,
      price: (row.price_fen / 100).toFixed(2), durationSeconds: row.duration_seconds,
      days: row.duration_seconds / 86400, autoRenew: row.auto_renew,
      noodleFreeUsesPerPeriod: row.noodle_free_uses_per_period ?? undefined };
  }

  async function listProducts(channel) {
    const rows = await db.many(admin.productQuery() +
      " JOIN merchants m ON m.id=p.merchant_id WHERE p.channel=$1 AND p.status='on_sale' AND s.status='on_sale' ORDER BY s.id", [channel]);
    return rows.map(({skuId, productId, merchantId, categoryId, categoryName, name, specLabel, priceFen, imageRef}) =>
      ({skuId, productId, merchantId, channel, categoryId, categoryName, name, specLabel, salePriceFen:priceFen, imageRef,
        fixture:!!catalog.byId.get(skuId)?.fixture, source:catalog.byId.get(skuId)?.source || "postgres"}));
  }

  async function listPlans() {
    return Promise.all((await db.many("SELECT * FROM membership_plans WHERE enabled ORDER BY channel DESC")).map(async row=>planView(await admin.plan(db,row))));
  }

  async function price(tx, user, input, member, available, submitting = false) {
    const row = await tx.one("SELECT * FROM membership_plans WHERE channel=$1 FOR SHARE", [input.channel]);
    if (!row) fail("CHANNEL_MISMATCH", "业务频道无效", 400);
    if (input.buyPass && !row.enabled) fail("QUOTE_CHANGED", "月卡不可购买");
    let couponFen = 0;
    if (input.couponId != null) {
      const coupon = await tx.one("SELECT * FROM coupons WHERE id=$1 AND status='active' FOR SHARE", [input.couponId]);
      if (!coupon || (coupon.channel && coupon.channel !== input.channel))
        fail(submitting ? "QUOTE_CHANGED" : "VALIDATION_ERROR", "优惠券无效", submitting ? 409 : 400);
      couponFen = coupon.discount_fen;
    }
    const address = await tx.one("SELECT * FROM addresses WHERE id=$1 AND status='active' FOR SHARE",[input.addressId]);
    if (!address) fail("VALIDATION_ERROR","地址无效",400);
    if (address.user_id !== user) fail("FORBIDDEN","无权限",403);
    if (submitting && input.buyPass)
      await tx.query("SELECT pg_advisory_xact_lock_shared(hashtext($1))", ["pricing:" + input.channel]);
    // Only submission receives trusted pricing from the locked quote.
    const live = await admin.plan(tx, row, submitting && input.buyPass ? input.configSnapshot : undefined);
    const plan = planView(live);
    plan.normalNoodleFeeFen = plan.noodleServiceFeeFen ?? 0;
    if (member) {
      const snapshot = (await tx.one("SELECT to_jsonb(p)->'benefit_snapshot' AS benefit FROM membership_purchases p JOIN memberships m ON m.purchase_id=p.id WHERE m.id=$1",[member.membershipId]))?.benefit;
      if(snapshot) {
        plan.memberMinSubtotalFen = Math.min(snapshot.member_min_subtotal_fen, live.config.min_subtotal_fen);
        plan.memberDeliveryFeeFen = Math.min(snapshot.member_delivery_fee_fen, live.config.delivery_fee_fen);
        plan.noodleServiceFeeFen = Math.min(snapshot.noodle_service_fee_fen, live.config.noodle_service_fee_fen);
      }
    }
    const ids = Array.isArray(input.items) ? input.items.map(i=>i?.skuId).filter(id=>typeof id==="string") : [];
    const byId = new Map(), merchants = Object.create(null);
    if (submitting) await tx.query(`SELECT id FROM merchants WHERE id IN
      (SELECT merchant_id FROM products p JOIN skus s ON s.product_id=p.id WHERE s.id=ANY($1))
      ORDER BY id FOR NO KEY UPDATE`,[ids]);
    const rows = await tx.many(admin.productQuery("s.inventory_mode, m.business_status, to_jsonb(m)->'business_hours' hours, to_char(now() AT TIME ZONE 'Asia/Shanghai','HH24:MI') local_time, ")+
      " JOIN merchants m ON m.id=p.merchant_id WHERE s.id=ANY($1) ORDER BY s.id"+(submitting?" FOR UPDATE OF s FOR SHARE OF p,m":""),[ids]);
    for (const sku of rows) {
      const open = !sku.hours || (sku.hours[0]<=sku.local_time && sku.local_time<sku.hours[1]);
      merchants[sku.merchantId]={businessStatus:open?sku.business_status:"closed"};
      if(sku.productStatus==="on_sale") byId.set(sku.skuId,{...sku,salePriceFen:sku.priceFen});
    }
    const fresh = calculate({catalog:{byId},merchants}, user, input, member, available, plan, couponFen, address.id);
    const requested = new Map();
    for (const {skuId, quantity} of fresh.items) {
      const sku = byId.get(skuId);
      const total = (requested.get(skuId) || 0) + quantity;
      if (sku.inventory_mode === "tracked" && total > sku.inventory) fail("OUT_OF_STOCK", "库存不足", 400);
      requested.set(skuId, total);
    }
    if(fresh.totalFen>2147483647 || fresh.subtotalFen>2147483647) fail("VALIDATION_ERROR","金额超限",400);
    fresh.configSnapshot=JSON.parse(JSON.stringify(live.config));
    for(const line of fresh.items) line.specLabel=byId.get(line.skuId).specLabel;
    return { fresh, planId: row.id, couponFen };
  }

  async function quote(userId, input, requestId) {
    return withExpiryCleanup(requestId, async (tx, lock) => {
      await lock(userId);
      const { member, available, revision } = await passes.context(tx, userId, input.channel);
      const { fresh, planId, couponFen } = await price(tx, userId, input, member, available);
      const { shortfallFen, subtotalFen, minimumSubtotalFen } = fresh;
      if (shortfallFen && input.preview !== true) {
        throw Object.assign(new Error("未达起送金额"), { code: "MIN_SUBTOTAL_NOT_MET", status: 400,
          data: { shortfallFen, subtotalFen, minimumSubtotalFen } });
      }
      const quoteId = id("q");
      const expiresAt = new Date(Date.now() + SESSION_MS).toISOString();
      await tx.query(
        `INSERT INTO quotes (id, user_id, channel, address_id, coupon_id, subtotal_fen,
          discount_fen, delivery_fee_fen, noodle_service_fee_fen, total_fen,
          minimum_subtotal_fen, member_active, merchant_count, pricing_revision,
          noodle_qty, noodle_free_qty, noodle_paid_qty, expires_at, add_on_plan_id, pass_fen, pricing_snapshot)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,$19,$20,$21)`,
        [quoteId, userId, fresh.channel, fresh.addressId, fresh.couponId || null,
          fresh.subtotalFen, fresh.discountFen, fresh.deliveryFeeFen,
          fresh.noodleServiceFeeFen, fresh.goodsTotalFen, fresh.minimumSubtotalFen,
          fresh.memberActive, fresh.merchantCount, fresh.pricingRevision, fresh.noodleQty,
          fresh.noodleFreeQty, fresh.noodlePaidQty, expiresAt, fresh.buyPass ? planId : null, fresh.passFen, { schemaVersion: 2, pricing: fresh, revision, couponFen }]
      );
      for (const line of fresh.items) {
        await tx.query(
          `INSERT INTO quote_items (id, quote_id, merchant_id, sku_id, quantity,
            unit_price_fen, line_subtotal_fen)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id("qi"), quoteId, line.merchantId, line.skuId, line.quantity,
            line.unitPriceFen, line.lineSubtotalFen]
        );
      }

      const { userId: owner, membershipId, configSnapshot, ...view } = fresh;
      view.etaMinutes = configSnapshot.eta_minutes ?? null;
      return { ...view, quoteId, expiresAt };
    });
  }

  async function createOrder(input) {
    const {
      userId, quoteId, agreed, remark,
      idempotencyKey, requestHash, requestId
    } = input;
    validateRemark(remark, fail);
    if (!idempotencyKey) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    const result = await withExpiryCleanup(requestId, async (tx, lock) => {
      const replay = await beginIdempotency(tx, userId, idempotencyKey, requestHash);
      if (replay) return replay;

      await lock(userId);
      const q = await tx.one("SELECT * FROM quotes WHERE id=$1 AND user_id=$2 FOR UPDATE", [quoteId, userId]);
      if (!q && await tx.one("SELECT id FROM quotes WHERE id=$1 AND user_id<>$2",[quoteId,userId]))
        fail("FORBIDDEN","无权限",403);
      if (!q?.pricing_snapshot) fail("NOT_FOUND", "报价不存在", 404);
      if (q.expires_at <= new Date()) fail("QUOTE_EXPIRED", "报价已过期，请重新确认");
      if (await tx.one("SELECT id FROM orders WHERE quote_id=$1 LIMIT 1", [quoteId]))
        fail("ORDER_STATE_CONFLICT", "该报价已提交");
      const { member, available, revision } = await passes.context(tx, userId, q.channel);
      const { pricing } = q.pricing_snapshot;
      if (revision !== q.pricing_snapshot.revision || !!member !== pricing.memberActive)
        fail("QUOTE_CHANGED", "会员权益变化，请重新确认");
      const { fresh, couponFen } = await price(tx, userId, { ...pricing, preview: true }, member, available, true);
      let comparable = fresh;
      if (q.pricing_snapshot.schemaVersion === undefined && !Object.hasOwn(pricing, "configSnapshot")) {
        const { configSnapshot, items, ...legacy } = fresh;
        comparable = { ...legacy, items: items.map(({specLabel, ...line}) => line) };
      }
      if (couponFen !== q.pricing_snapshot.couponFen || !isDeepStrictEqual(comparable, pricing)) fail("QUOTE_CHANGED", "报价变化，请重新确认");
      if (!fresh.eligible) fail("MIN_SUBTOTAL_NOT_MET", "未达起送金额", 400);
      const orderId = id("ord");
      const deliveryCode = String(crypto.randomInt(1000, 10000));
      const expiresAt = q.expires_at;

      const membershipId = fresh.membershipId;
      const display = await require("./display")(tx, fresh.channel);
      await insertWithUniqueCode(() => {
        const orderNo = "H" + crypto.randomBytes(7).toString("hex").toUpperCase();
        return tx.one(
          `INSERT INTO orders (id, order_no, customer_id, campus_id, address_id, channel,
            quote_id, coupon_id, subtotal_fen, discount_fen, delivery_fee_fen,
            noodle_service_fee_fen, total_fen, pricing_revision, membership_id,
            member_active_snapshot, payment_status, fulfillment_status,
            delivery_code_hash, submitted_at, business_date, display_order_no)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
            'unpaid', 'pending_payment', $17, now(), $18, $19)
           ON CONFLICT (order_no) DO NOTHING RETURNING id`,
          [orderId, orderNo, userId, CAMPUS_ID, fresh.addressId, fresh.channel,
            quoteId, fresh.couponId || null, fresh.subtotalFen, fresh.discountFen,
            fresh.deliveryFeeFen, fresh.noodleServiceFeeFen, fresh.goodsTotalFen,
            fresh.pricingRevision, membershipId, fresh.memberActive,
            sha256(deliveryCode + ":" + orderId), display.businessDate, display.displayOrderNo]
        );
      });

      await kitchen.checkSubmission(tx, fresh.items);
      await tx.query("SELECT id FROM skus WHERE id=ANY($1) ORDER BY id FOR UPDATE",
        [fresh.items.map(item => item.skuId)]);
      const discountAllocations = allocateDiscountFen(fresh.items, fresh.discountFen);
      let freeLeft = fresh.noodleFreeQty;
      for (const [lineIndex, line] of fresh.items.entries()) {
        const itemId = id("oi");
        const serviceQty = line.noodleServiceQty || 0;
        const freeQty = Math.min(freeLeft, serviceQty);
        freeLeft -= freeQty;
        const paidQty = serviceQty - freeQty;

        await tx.query(
          `INSERT INTO order_items (id, order_id, merchant_order_id, merchant_id, sku_id,
            product_name_snapshot, spec_snapshot, unit_price_fen, quantity, line_subtotal_fen,
            discount_alloc_fen, remark, noodle_service_qty, noodle_free_qty, noodle_paid_qty)
           VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [itemId, orderId, line.merchantId, line.skuId, line.name,
            line.specLabel, line.unitPriceFen, line.quantity,
            line.lineSubtotalFen, discountAllocations[lineIndex], remark || null,
            serviceQty, freeQty, paidQty]
        );
        await reserveInventory(tx, orderId, itemId, line.skuId, line.quantity, line.unitPriceFen, expiresAt);
      }

      const purchase = fresh.buyPass ? await passes.purchase(tx, userId, { ...fresh, agreed }, orderId, pricing.configSnapshot) : null;
      if (membershipId) await passes.post(tx, membershipId, "reserve", fresh.noodleFreeQty, orderId, requestId);
      const data = {
        orderId,
        ...display,
        membershipPurchaseId: purchase?.purchaseId,
        paymentStatus: "unpaid",
        totalFen: fresh.totalFen,
        passFen: fresh.passFen,
        goodsTotalFen: fresh.goodsTotalFen
      };
      const body = envelope("OK", "成功", data, requestId);
      await finishIdempotency(tx, userId, idempotencyKey, 200, body);
      // Keep the one-time handoff secret out of the durable replay cache.
      data.deliveryCode = deliveryCode;
      return { status: 200, body, replayed: false };
    });

    return result;
  }

  async function preparePayment(input) {
    require("./payment/shared").requireOutsideTransaction(db, adapter);
    guard(input);
    const { userId, orderId, payChannel, idempotencyKey, requestHash, requestId } = input;
    if (!idempotencyKey) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    if (!PAY_CHANNELS.has(payChannel) || (wx && payChannel !== "wechat_mock")) fail("VALIDATION_ERROR", "仅支持模拟支付", 400);

    async function payable(tx, details) {
      await passes.lock(tx, userId, requestId);
      const order = await tx.one("SELECT * FROM orders WHERE id=$1 AND customer_id=$2 FOR UPDATE", [orderId, userId]);
      const pass = await tx.one(`SELECT * FROM membership_purchases WHERE user_id=$1 AND
        (order_id=$2 OR (id=$3 AND order_id IS NULL)) FOR UPDATE`, [userId, orderId, input.purchaseId]);
      const p = await tx.one("SELECT * FROM payments WHERE id=$1 FOR UPDATE", [details.paymentId]);
      return p?.status === "pending" && p.channel === payChannel && p.currency === "CNY" &&
        (!details.paymentNo || p.payment_no === details.paymentNo) &&
        (orderId ? !!order : !!pass) &&
        (!order || (order.payment_status === "unpaid" && order.fulfillment_status === "pending_payment")) &&
        (!pass || (pass.payment_status === "unpaid" && pass.membership_status === "pending_payment")) &&
        p.order_id === (order?.id ?? null) && p.membership_purchase_id === (pass?.id ?? null) &&
        (!details.paymentNo || (p.order_id === details.orderId && p.membership_purchase_id === details.membershipPurchaseId)) &&
        p.amount_fen === details.amountFen && p.amount_fen === (order?.total_fen || 0) + (pass?.price_fen || 0);
    }

    const intent = await withExpiryCleanup(requestId, async (tx, lock) => {
      const replay = await beginIdempotency(tx, userId, idempotencyKey, requestHash, wx);
      if (replay) {
        const details = replay.body.data;
        if (!details?.paymentId) fail("ORDER_STATE_CONFLICT", "预支付记录缺失", 409);
        return !wx || await payable(tx, details) ? replay : null;
      }

      await lock(userId);
      const order = orderId && await tx.one("SELECT * FROM orders WHERE id=$1 AND customer_id=$2 FOR UPDATE", [orderId,userId]);
      const pass = await tx.one(`SELECT * FROM membership_purchases WHERE user_id=$1 AND
        (order_id=$2 OR (id=$3 AND order_id IS NULL)) FOR UPDATE`, [userId, orderId, input.purchaseId]);
      const target = orderId ? order : pass;
      if (!target && await tx.one(orderId ? "SELECT id FROM orders WHERE id=$1" :
        "SELECT id FROM membership_purchases WHERE id=$1 AND user_id<>$2",orderId?[orderId]:[input.purchaseId,userId]))
        fail("FORBIDDEN","无权限",403);
      if (!target) fail("NOT_FOUND", "订单不存在", 404);
      if (target.payment_status !== "unpaid") fail("ORDER_STATE_CONFLICT", "订单不可支付");
      let payment = await tx.one(`SELECT * FROM payments WHERE (order_id=$1 OR membership_purchase_id=$2)
        AND status IN ('created','pending','succeeded') FOR UPDATE`, [orderId, pass?.id]);
      if (payment && payment.channel !== payChannel) {
        fail("PAYMENT_PENDING", "请先结束上一笔模拟付款");
      }
      if (!payment) {
        const paymentId = id("pay");
        const channelTradeNo = wx ? null : id("trade");
        payment = await insertWithUniqueCode(() => {
          const paymentNo = (wx ? "WXTEST" : "PAY") + crypto.randomBytes(7).toString("hex").toUpperCase();
          return tx.one(
            `INSERT INTO payments (id, payment_no, order_id, membership_purchase_id, channel,
              channel_trade_no, amount_fen, currency, status, mock)
             VALUES ($1, $2, $3, $7, $4, $5, $6, 'CNY', 'pending', TRUE)
             ON CONFLICT (payment_no) DO NOTHING RETURNING *`,
            [paymentId, paymentNo, orderId, payChannel, channelTradeNo, (order?.total_fen || 0) + (pass?.price_fen || 0), pass?.id]
          );
        });
      }
      const details = paymentInput(payment, adapter);
      if (wx) {
        const identities = await tx.many("SELECT openid FROM user_wechat_identities WHERE user_id=$1 AND app_id=$2", [userId, adapter.appid]);
        const openid = identities[0]?.openid;
        if (identities.length !== 1 || !openid?.trim() || (input.openid !== undefined && input.openid !== openid))
          fail("VALIDATION_ERROR", "微信身份未绑定或不匹配", 400);
        // Fence cross-instance resumes, allowing takeover after a crashed caller.
        const claim = await tx.one(`UPDATE idempotency_keys SET response_code='prepay:' ||
          (extract(epoch from clock_timestamp()) + 60)::text || ':' || $3
          WHERE actor_id=$1 AND idempotency_key=$2 AND (response_code IS NULL OR
            split_part(response_code,':',2)::numeric <= extract(epoch from clock_timestamp()))
          RETURNING response_code`, [userId, idempotencyKey, crypto.randomUUID()]);
        if (!claim) fail("PAYMENT_PENDING", "预支付处理中", 409);
        return { details, openid, token: claim.response_code };
      }
      const body = envelope("OK", "成功", await adapter.prepay(details), requestId);
      await finishIdempotency(tx, userId, idempotencyKey, 200, body);
      return { status: 200, body };
    });
    if (!intent) fail("ORDER_STATE_CONFLICT", "订单不可支付", 409);
    if (!intent.details) return intent;
    const key = [userId, idempotencyKey, intent.token];
    try {
      const params = await require("./payment/shared").boundedSend(claim => adapter.prepay({
        ...intent.details, description: input.description, openid: intent.openid,
        sendClaim: { ...claim, verify: () => db.withTransaction(async tx => {
          if (!await payable(tx, intent.details)) return null;
          return tx.one(`SELECT
          (split_part(response_code,':',2)::numeric - extract(epoch FROM clock_timestamp())) * 1000 AS remaining
          FROM idempotency_keys WHERE actor_id=$1 AND idempotency_key=$2
            AND response_code=$3 AND response_body IS NULL`, key);
        }) },
      }));
      const result = await db.withTransaction(async tx => {
        const owned = await tx.one(`SELECT 1 FROM idempotency_keys WHERE actor_id=$1 AND idempotency_key=$2
          AND response_code=$3 AND response_body IS NULL FOR UPDATE`, key);
        if (!owned || !await payable(tx, intent.details)) return null;
        const body = envelope("OK", "成功", { paymentId: intent.details.paymentId,
          amountFen: intent.details.amountFen, payChannel, mock: true, livePayment: false, ...params }, requestId);
        await finishIdempotency(tx, userId, idempotencyKey, 200, body);
        return { status: 200, body };
      });
      // Commit any timeout closures performed by passes.lock before returning conflict.
      if (!result) fail("ORDER_STATE_CONFLICT", "支付状态已变化", 409);
      return result;
    } catch (error) {
      await db.query(`UPDATE idempotency_keys SET response_code=NULL WHERE actor_id=$1
        AND idempotency_key=$2 AND response_code=$3`, key);
      throw error;
    }
  }

  const kitchen = require("./pg_merchant").merchantService({ settle: passes.settle, db, id, insertOutbox, beginIdempotency, finishIdempotency, envelope });

  async function createMerchantOrders(tx, order, requestId) {
    const stores = await tx.many("SELECT DISTINCT merchant_id FROM order_items WHERE order_id=$1", [order.id]);
    // Acquire every store before the first automatic acceptance. SKU order
    // is global across stores, matching checkout and batch release.
    const locked = [];
    for (const mid of stores.map(row => row.merchant_id).sort()) {
      locked.push(await kitchen.lockStore(tx, mid));
    }
    const automatic = locked.filter(m => m.accept_mode === "auto").map(m => m.id);
    if (automatic.length > 1) {
      await tx.query(`SELECT id FROM skus WHERE id IN
        (SELECT sku_id FROM order_items WHERE order_id=$1 AND merchant_id=ANY($2))
        ORDER BY id FOR SHARE`, [order.id, automatic]);
    }
    for (const merchant of locked) {
      const merchantId = merchant.id;
      const merchantOrderId = id("mo");
      const snapshot = merchant.accept_mode;
      const ruleVersion = merchant.accept_mode_version;
      const row = await insertWithUniqueCode(() => {
        const pickupCode = "P" + crypto.randomInt(100000, 1000000);
        return tx.one(
          `INSERT INTO merchant_orders (id, order_id, merchant_id, channel, pickup_code,
            kitchen_status, accept_mode_snapshot, accept_rule_version, version, created_at)
           VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, 1, clock_timestamp())
           ON CONFLICT (merchant_id, pickup_code) DO NOTHING RETURNING *`,
          [merchantOrderId, order.id, merchantId, order.channel, pickupCode, snapshot, ruleVersion]
        );
      });
      await tx.query(
        "UPDATE order_items SET merchant_order_id = $3 WHERE order_id = $1 AND merchant_id = $2",
        [order.id, merchantId, merchantOrderId]
      );
      await tx.query("SELECT price_store($1)", [merchantOrderId]);
      await insertOutbox(tx, {
        eventType: "merchant.order_created",
        aggregateType: "merchant_order",
        aggregateId: merchantOrderId,
        aggregateVersion: 1,
        merchantId,
        requestId,
        dedupeKey: "merchant.order_created:" + merchantOrderId + ":1:workbench",
        data: {
          merchantOrderId,
          orderId: order.id,
          merchantId,
          channel: order.channel,
          kitchenStatus: "pending",
          acceptMode: snapshot,
          pickupCode: row.pickup_code,
          ruleVersion
        }
      });
      if (snapshot === "auto") {
        await kitchen.transition(tx, row, "accepted", "system", requestId, null, merchant);
      }
    }
    await kitchen.aggregate(tx, order, requestId);
  }

  function receiptDigest(receipt) {
    const { signature, ...fields } = receipt;
    return sha256(JSON.stringify(fields));
  }

  function reconciliationKey(paymentId, tradeNo, result) {
    return "recon_" + sha256(paymentId + ":" + tradeNo + ":" + result).slice(0, 24);
  }

  async function recordPaymentException(tx, order, payment, receipt, result, requestId) {
    const reconciliationId = reconciliationKey(payment.id, receipt.channelTradeNo, result);
    const existing = await tx.one(
      "SELECT id FROM payment_reconciliations WHERE id = $1",
      [reconciliationId]
    );
    // Keep the public Mock refund ID stable. Its internal refund number carries the marker.
    const digest = sha256(payment.id + ":" + receipt.channelTradeNo).slice(0, 24);
    const refundId = wx ? "exc:" + reconciliationId : "rf_" + digest;
    const refundNo = wx ? "R" + digest.toUpperCase() : "exc:" + reconciliationId;
    await tx.query(`SELECT book('exception_receipt','reconciliation',$1,
      coalesce($2,(SELECT channel FROM membership_purchases WHERE id=$3)),$4)`,
      [reconciliationId, order?.channel, payment.membership_purchase_id, receipt.amountFen]);
    if (existing) {
      const lookup = id => tx.one("SELECT id,status FROM refunds WHERE id=$1 AND payment_id=$2", [id, payment.id]);
      let refund = await lookup(refundId);
      if (!refund && !wx) {
        // Repair a legacy pending Mock row only on a verified replay of its exact receipt.
        refund = await tx.one(`UPDATE refunds SET payment_id=$2,refund_no=$3
          WHERE id=$1 AND payment_id IS NULL AND refund_no=$4 AND channel=$5
            AND amount_fen=$6 AND status='refund_pending' AND mock RETURNING id,status`,
          [refundId, payment.id, refundNo, "R" + digest.toUpperCase(), payment.channel, payment.amount_fen]);
      }
      if (!refund) fail("REFUND_INCONSISTENT", "异常收款缺少退款记录", 500);
      while (wx && refund.status === "failed") {
        const next = await lookup(require("./payment/shared").exceptionSuccessor(refund.id));
        if (!next) break;
        refund = next;
      }
      return { duplicated: true, refundId: refund.id, status: refund.status };
    }
    await tx.query(
      `INSERT INTO payment_reconciliations (id, payment_id, channel, channel_trade_no,
        expected_amount_fen, reported_amount_fen, result, raw_callback_digest)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [reconciliationId, payment.id, payment.channel, receipt.channelTradeNo,
        payment.amount_fen, receipt.amountFen, result, receiptDigest(receipt)]
    );
    await insertOutbox(tx, {
      eventType: "payment.exception", aggregateType: "reconciliation", aggregateId: reconciliationId,
      aggregateVersion: 1, requestId,
      data: { paymentId: payment.id, orderId: payment.order_id, membershipPurchaseId: payment.membership_purchase_id, status: result, code: result }
    });
    const reason = result === "late" ? "迟到支付核对" : "重复支付核对";
    const insertedRefund = await tx.query(
      `INSERT INTO refunds (id, refund_no, order_id, membership_purchase_id, amount_fen,
        reason, channel, status, mock, payment_id)
       VALUES ($1, $2, $3, $7, $4, $5, $6, 'refund_pending', TRUE, $8)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [refundId, refundNo,
        payment.order_id, payment.amount_fen, reason, payment.channel, order ? null : payment.membership_purchase_id, payment.id]
    );
    if (insertedRefund.rowCount) {
      await insertOutbox(tx, {
        eventType: "refund.updated",
        aggregateType: "refund",
        aggregateId: refundId,
        aggregateVersion: 1,
        requestId,
        dedupeKey: "refund.updated:" + refundId + ":1:payment_exception",
        data: {
          refundId,
          paymentId: payment.id,
          orderId: payment.order_id,
          membershipPurchaseId: order ? null : payment.membership_purchase_id,
          amountFen: payment.amount_fen,
          status: "refund_pending",
          review: false,
          mock: true
        }
      });
    }
    return { duplicated: false, refundId, status: "refund_pending" };
  }

  async function callback(receipt, channel, requestId) {
    return applyReceipt(await adapter.verifyCallback(receipt), channel, requestId);
  }

  async function applyReceipt(receipt, channel, requestId) {
    if (wx) {
      const row = await db.one("SELECT * FROM payments WHERE payment_no=$1", [receipt.paymentNo]);
      if (!row) fail("NOT_FOUND", "支付单不存在", 404);
      receipt = { ...paymentInput(row, adapter), ...receipt };
    }
    if (!["failed","cancelled","succeeded"].includes(receipt.result))
      fail("ORDER_STATE_CONFLICT","回调状态无效");
    const head = await db.one(`SELECT p.order_id,p.membership_purchase_id,coalesce(o.customer_id,m.user_id) user_id
      FROM payments p LEFT JOIN orders o ON o.id=p.order_id
      LEFT JOIN membership_purchases m ON m.id=p.membership_purchase_id WHERE p.id=$1`, [receipt.paymentId]);
    if (!head) fail("NOT_FOUND", "支付单不存在", 404);

    const outcome = await withExpiryCleanup(requestId, async (tx, lock) => {
      await tx.query("SELECT pg_advisory_xact_lock_shared(404,708)");
      await lock(head.user_id);
      const pass = await tx.one("SELECT * FROM membership_purchases WHERE id=$1 FOR UPDATE", [head.membership_purchase_id]);
      const order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [head.order_id]);
      const payment = await tx.one("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [receipt.paymentId]);
      if ((!order && !pass) || !payment) fail("NOT_FOUND", "支付单不存在", 404);
      paymentInput(payment, adapter);
      const auditProvider = receipt.notifyId ? "alipay" : (wx ? "wechat_v3" : "mock");
      const auditTs = Number.isSafeInteger(receipt.timestamp)
        ? receipt.timestamp
        : (receipt.notifyTime || Date.now());
      const auditCallbackId = [
        auditProvider,
        payment.id,
        receipt.channelTradeNo || "none",
        receipt.result || "unknown",
        String(auditTs),
        receipt.signature || receipt.notifyId || "nosig",
      ].join(":");
      await persistCallbackAudit(tx, {
        provider: auditProvider,
        channel: payment.channel,
        paymentId: payment.id,
        raw: receipt,
        result: "accepted",
        callbackId: auditCallbackId,
        headerTimestamp: new Date(auditTs),
      });
      const commonMatch = receipt.currency === "CNY"
        && receipt.channel === channel && payment.channel === channel
        && normalizeNullable(receipt.orderId) === payment.order_id
        && normalizeNullable(receipt.membershipPurchaseId) === payment.membership_purchase_id
        && ((wx && receipt.result !== "succeeded") || typeof receipt.channelTradeNo === "string");
      if (!commonMatch) fail("ORDER_STATE_CONFLICT", "交易信息不匹配");
      if (receipt.amountFen !== payment.amount_fen || payment.amount_fen !== (order?.total_fen || 0) + (pass?.price_fen || 0)) {
        await record(tx, payment, receipt, "amount_mismatch");
        return null;
      }
      if (receipt.result === "succeeded" && (wx || payment.status === "succeeded")) {
        // Exceptional receipts live outside the unique payments trade index.
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [receipt.channelTradeNo]);
        const conflict = await tx.one(`SELECT 1 FROM payments WHERE channel_trade_no=$1 AND id<>$2
          UNION ALL SELECT 1 FROM payment_reconciliations WHERE channel_trade_no=$1 AND payment_id<>$2
            AND result IN ('duplicate','late') LIMIT 1`, [receipt.channelTradeNo, payment.id]);
        if (conflict) fail("ORDER_STATE_CONFLICT", "渠道流水已关联其他支付");
      }
      const tradeMatches = receipt.channelTradeNo === payment.channel_trade_no ||
        (wx && (payment.channel_trade_no === null || receipt.result !== "succeeded"));
      const base = {
        paymentId: payment.id,
        orderId: payment.order_id,
        membershipPurchaseId: payment.membership_purchase_id,
        amountFen: payment.amount_fen,
        mock: true
      };
      if (payment.status === "succeeded" && receipt.result === "succeeded" && !tradeMatches) {
        const exception = await recordPaymentException(
          tx, order, payment, receipt, "duplicate", requestId
        );
        return { status: 200, body: envelope("OK", "成功", {
          ...base, status: exception.status, duplicated: exception.duplicated,
          refundId: exception.refundId
        }, requestId) };
      }
      if (!tradeMatches && !(wx && ["closed","failed"].includes(payment.status))) fail("ORDER_STATE_CONFLICT", "交易信息不匹配");
      if (payment.status === "succeeded") {
        return { status: 200, body: envelope("OK", "成功", {
          ...base, status: "succeeded", duplicated: true
        }, requestId) };
      }
      if (receipt.result === "failed" || receipt.result === "cancelled") {
        if (payment.status === "pending") await passes.close(tx, payment.order_id, pass?.id, requestId, receipt.result === "failed");
        return { status: 200, body: envelope("OK", "成功", {
          ...base, status: payment.status === "pending"
            ? (receipt.result === "failed" ? "failed" : "closed")
            : payment.status
        }, requestId) };
      }
      if (receipt.result !== "succeeded") fail("VALIDATION_ERROR", "模拟回调状态无效", 400);
      if (payment.status !== "pending" || (order || pass).payment_status !== "unpaid") {
        if ((payment.status === "failed" || payment.status === "closed")
          && (order || pass).payment_status === "closed") {
          const exception = await recordPaymentException(tx, order, payment, receipt, "late", requestId);
          return { status: 200, body: envelope("OK", "成功", {
            ...base, status: exception.status, duplicated: exception.duplicated,
            refundId: exception.refundId
          }, requestId) };
        }
        fail("ORDER_STATE_CONFLICT", "订单状态不可确认支付");
      }

      // 0002 checks grant validity against transaction time, including during lock contention.
      const paidAt = (await tx.one("SELECT date_trunc('milliseconds', now()) AS paid")).paid;
      await tx.query(
        `UPDATE payments SET status = 'succeeded', channel_trade_no = $3, paid_at = $2, updated_at = now(),
          version = version + 1 WHERE id = $1`,
        [payment.id, paidAt, receipt.channelTradeNo]
      );
      const membership = pass ? await passes.activate(tx, pass, payment, paidAt, requestId) : undefined;
      const updatedOrder = order && await tx.one(
        `UPDATE orders SET payment_status = 'paid', fulfillment_status = 'paid',
          membership_id=coalesce($3,membership_id),member_active_snapshot=member_active_snapshot OR $3 IS NOT NULL,
          paid_at = $2, updated_at = now(), version = version + 1
         WHERE id = $1 RETURNING *`,
        [order.id, paidAt, membership?.membershipId]
      );
      if (order) {
        await confirmReservations(tx, order.id);
        await passes.apply(tx, updatedOrder, !!pass, requestId);
      }
      const paymentEvent = {
        paymentId: payment.id,
        orderId: payment.order_id || undefined,
        amountFen: payment.amount_fen,
        channel: (order || pass).channel,
        payChannel: payment.channel,
        goodsTotalFen: order?.total_fen || 0,
        passFen: pass?.price_fen || 0,
        mock: true
      };
      if (payment.membership_purchase_id) {
        paymentEvent.membershipPurchaseId = payment.membership_purchase_id;
      }
      await insertOutbox(tx, {
        eventType: "payment.succeeded",
        aggregateType: order ? "order" : "membership_purchase",
        aggregateId: (order || pass).id,
        aggregateVersion: updatedOrder?.version || 2,
        requestId,
        data: paymentEvent
      });
      if (order) await createMerchantOrders(tx, updatedOrder, requestId);
      return { status: 200, body: envelope("OK", "成功", {
        ...base, membership, status: "succeeded", duplicated: false
      }, requestId) };
    });
    if (!outcome) fail("PAYMENT_AMOUNT_MISMATCH", "回调金额不符");
    return outcome;
  }

  async function simulate({ userId, paymentId, result, requestId }) {
    const payment = await db.one(
      `SELECT p.*, coalesce(o.customer_id,m.user_id) customer_id
       FROM payments p LEFT JOIN orders o ON o.id = p.order_id
       LEFT JOIN membership_purchases m ON m.id=p.membership_purchase_id
       WHERE p.id = $1`,
      [paymentId]
    );
    if (payment && payment.customer_id !== userId) fail("FORBIDDEN","无权限",403);
    if (!payment) fail("NOT_FOUND", "支付单不存在", 404);
    paymentInput(payment, adapter);
    if (result === "pending") {
      return { status: 200, body: envelope("OK", "成功", {
        paymentId: payment.id,
        status: payment.status,
        amountFen: payment.amount_fen,
        mock: true,
        orderId: payment.order_id,
        membershipPurchaseId: payment.membership_purchase_id
      }, requestId) };
    }
    const receipt = receiptFor(payment, result);
    return callback(receipt, payment.channel, requestId);
  }

  // One statement snapshot per read. Keep the owner predicate on the parent;
  // never join child collections to each other (that would multiply lines).
  const lines = `SELECT i.sku_id,i.merchant_id,i.product_name_snapshot,i.quantity,i.unit_price_fen,
    i.line_subtotal_fen,i.noodle_service_qty,i.noodle_free_qty,i.noodle_paid_qty,
    i.remark,i.spec_snapshot FROM order_items i`;
  async function readOrders(scope, id) {
    const list = scope === "customer";
    const where = scope === "admin" ? "" : list ? "WHERE o.customer_id=$1" : "WHERE o.id=$1";
    const rows = await db.many(`SELECT o.*, o.business_date::text business_day,
      dt.id delivery_task_id, dt.status delivery_status, b.name building_name,
      p.id purchase_id,coalesce(p.price_fen,0) pass_fen,
      (SELECT id FROM payments WHERE order_id=o.id
        ORDER BY (status='succeeded') DESC, created_at DESC LIMIT 1) AS selected_payment,
      ARRAY(SELECT row_to_json(line) FROM (${lines} WHERE i.order_id=o.id ORDER BY i.created_at,i.id) line) AS line_rows,
      ARRAY(SELECT json_build_object('id',m.id,'order_id',m.order_id,'merchant_id',m.merchant_id,'channel',m.channel,
        'kitchen_status',m.kitchen_status,'pickup_code',m.pickup_code,'accept_mode_snapshot',m.accept_mode_snapshot,
        'accept_rule_version',m.accept_rule_version,'version',m.version,'created_at',m.created_at)
        FROM merchant_orders m WHERE m.order_id=o.id ORDER BY m.created_at,m.id) AS store_rows
      ${list ? `,ARRAY(SELECT json_build_object('ticketId',a.id,'status',a.status)
        FROM after_sales_tickets a WHERE a.order_id=o.id ORDER BY a.created_at DESC,a.id DESC) AS ticket_rows` : ""}
      FROM orders o LEFT JOIN buildings b ON b.id=o.address_snapshot->>'buildingId'
      LEFT JOIN LATERAL (
        SELECT id,status FROM delivery_tasks WHERE order_id=o.id
        ORDER BY (status='cancelled'), created_at DESC, id DESC LIMIT 1
      ) dt ON true
      LEFT JOIN membership_purchases p ON p.order_id=o.id ${where}
      ORDER BY o.created_at DESC,o.id DESC`, scope === "admin" ? [] : [id]);
    return rows.map(({line_rows, store_rows, selected_payment, ticket_rows, ...order}) => ({
      order, items:line_rows, merchantOrders:store_rows, tickets:ticket_rows,
      payment:selected_payment ? {id:selected_payment} : null
    }));
  }

  async function loadOrder(orderId) {
    return (await readOrders("detail", orderId))[0] || null;
  }

  function itemView(row) {
    return {
      skuId: row.sku_id,
      merchantId: row.merchant_id,
      name: row.product_name_snapshot,
      quantity: row.quantity,
      unitPriceFen: row.unit_price_fen,
      lineSubtotalFen: row.line_subtotal_fen,
      noodleServiceQty: row.noodle_service_qty,
      noodleFreeQty: row.noodle_free_qty,
      noodlePaidQty: row.noodle_paid_qty
    };
  }

  function publicOrder(record, auth) {
    const { order, items, merchantOrders, payment } = record;
    const canSeePickup = auth.role === "merchant" || auth.role === "admin";
    return {
      orderId: order.id,
      orderNo: order.order_no,
      displayOrderNo: order.display_order_no, businessDate: order.business_day,
      channel: order.channel,
      paymentStatus: order.payment_status,
      fulfillmentStatus: order.fulfillment_status,
      subtotalFen: order.subtotal_fen,
      discountFen: order.discount_fen,
      deliveryFeeFen: order.delivery_fee_fen,
      noodleServiceFeeFen: order.noodle_service_fee_fen,
      totalFen: order.total_fen + order.pass_fen,
      goodsTotalFen: order.total_fen,
      passFen: order.pass_fen,
      membershipPurchaseId: order.purchase_id,
      paymentId: payment ? payment.id : null,
      noodleFreeQty: items.reduce((sum, row) => sum + row.noodle_free_qty, 0),
      noodlePaidQty: items.reduce((sum, row) => sum + row.noodle_paid_qty, 0),
      memberActive: order.member_active_snapshot,
      items: items.map(item => ({ ...itemView(item), remark: item.remark })),
      merchantOrders: merchantOrders.map(row => ({
        merchantOrderId: row.id,
        merchantId: row.merchant_id,
        kitchenStatus: row.kitchen_status,
        pickupCode: canSeePickup ? row.pickup_code : undefined
      })),
      deliveryTaskId: order.delivery_task_id,
      deliveryStatus: order.delivery_status,
      deliveryProofUrl: order.delivery_proof_url || null,
      deliveryProofUploadedAt: iso(order.delivery_proof_uploaded_at)
    };
  }

  function merchantItemView(item, order) {
    return {
      ...itemView(item),
      spec: item.spec_snapshot || "",
      remark: merchantRemark(item.remark, order.address_snapshot, order.building_name)
    };
  }

  function merchantOrderView(row, items, order) {
    return {
      merchantOrderId: row.id,
      orderId: row.order_id,
      orderNo: order.order_no,
      displayOrderNo: order.display_order_no, businessDate: order.business_day,
      merchantId: row.merchant_id,
      channel: row.channel,
      pickupCode: row.pickup_code,
      kitchenStatus: row.kitchen_status,
      acceptMode: row.accept_mode_snapshot,
      acceptRuleVersion: row.accept_rule_version,
      items: items.map(item => merchantItemView(item, order)),
      version: row.version,
      createdAt: iso(row.created_at)
    };
  }

  async function getOrder(orderId, auth) {
    const record = await loadOrder(orderId);
    if (!record) fail("NOT_FOUND", "订单不存在", 404);
    if (auth.role === "customer" && record.order.customer_id !== auth.userId) {
      fail("FORBIDDEN", "不能查看其他顾客订单", 403);
    }
    if (auth.role === "merchant") {
      const mine = record.merchantOrders.find(row => row.merchant_id === auth.merchantId);
      if (!mine) fail("FORBIDDEN", "不能查看其他商家订单", 403);
      const items = record.items.filter(row => row.merchant_id === auth.merchantId);
      return merchantOrderView(mine, items, record.order);
    }
    if (auth.role === "runner") return authService.delivery(db,auth,null,orderId);
    if (auth.role === "customer") return customerOrderDetail(record, auth);
    return {...publicOrder(record, auth),address:record.order.address_snapshot};
  }

  async function listOrdersForCustomer(userId, auth) {
    const records = await readOrders("customer", userId);
    return { items: records.map(record => customerOrderListItem(record, auth, record.tickets)) };
  }

  async function listOrdersForAdmin(auth) {
    const records = await readOrders("admin");
    return { items: records.map(record => publicOrder(record, auth)) };
  }

  async function listMerchantOrders(merchantId) {
    const rows = await db.many(
      `SELECT m.*, o.order_no, o.display_order_no, o.business_date::text business_day, o.address_snapshot, b.name building_name,
       ARRAY(SELECT row_to_json(line) FROM (${lines} WHERE i.merchant_order_id=m.id ORDER BY i.created_at,i.id) line) AS line_rows
       FROM merchant_orders m JOIN orders o ON o.id=m.order_id LEFT JOIN buildings b ON b.id=o.address_snapshot->>'buildingId'
       WHERE m.merchant_id = $1 ORDER BY m.created_at DESC, m.id DESC`,
      [merchantId]
    );
    const items = [];
    for (const row of rows) {
      const rowItems = row.line_rows;
      items.push({
        merchantOrderId: row.id,
        orderId: row.order_id,
        orderNo: row.order_no,
        displayOrderNo: row.display_order_no, businessDate: row.business_day,
        kitchenStatus: row.kitchen_status,
        pickupCode: row.pickup_code,
        acceptMode: row.accept_mode_snapshot,
        items: rowItems.map(item => merchantItemView(item, row))
      });
    }
    return { items };
  }

  function eventEnvelope(row, auth) {
    const event = {
      eventId: row.event_id,
      eventType: row.event_type,
      schemaVersion: row.schema_version,
      occurredAt: iso(row.created_at),
      aggregateType: row.aggregate_type,
      aggregateId: row.aggregate_id,
      aggregateVersion: row.aggregate_version,
      requestId: auth.role === "admin" ? row.request_id : "req_" + row.event_id,
      dedupeKey: row.dedupe_key,
      data: row.payload
    };
    if (auth.role === "merchant") {
      const fields = ["merchantOrderId", "orderId", "merchantId", "channel", "kitchenStatus",
        "acceptMode", "pickupCode", "ruleVersion", "reprint", "mock"];
      if (row.event_type === "merchant.accept_mode_changed") fields.push("acceptModeVersion");
      if (row.event_type === "merchant.accept_paused" && ["closed", "sold_out", "capacity"].includes(row.payload.reason))
        fields.push("reason");
      event.data = Object.fromEntries(fields.filter(key =>
        ["string", "number", "boolean"].includes(typeof row.payload[key])
      ).map(key => [key, row.payload[key]]));
    } else if (auth.role === "runner" && row.event_type === "merchant.ready") {
      const fields = ["merchantOrderId", "orderId", "merchantId", "channel", "kitchenStatus"];
      event.data = Object.fromEntries(fields.filter(key => typeof row.payload[key] === "string")
        .map(key => [key, row.payload[key]]));
    } else if (row.unassigned) {
      const fields = ["taskId", "orderId", "channel", "campusId",
        "merchantCount", "quotedRewardFen", "tripOrderCount"];
      event.data = Object.fromEntries(fields
        .filter(key => ["string", "number"].includes(typeof row.payload[key]))
        .map(key => [key, row.payload[key]]));
    }
    if (row.merchant_id) event.merchantId = row.merchant_id;
    return event;
  }

  function outboxScope(auth) {
    if (auth.role === "admin") return { clause: "TRUE", params: [] };
    if (auth.role === "merchant") {
      return { clause: "oe.merchant_id = $1", params: [auth.merchantId] };
    }
    return {
      join: `LEFT JOIN delivery_items di ON oe.event_type='merchant.ready'
        AND di.merchant_order_id=oe.aggregate_id AND di.order_id=oe.payload->>'orderId'
        JOIN delivery_tasks dt ON dt.id=CASE WHEN oe.event_type='merchant.ready'
          THEN di.task_id ELSE oe.payload->>'taskId' END`,
      select: ", dt.runner_id IS NULL AS unassigned",
      clause: `(oe.event_type LIKE 'delivery.%' OR (oe.event_type='merchant.ready'
        AND dt.order_id=di.order_id AND dt.status IN ('assigned','picked_up','delivering'))) AND dt.campus_id=$2 AND dt.status<>'cancelled'
        AND (oe.payload->>'runnerId' IS NULL OR oe.payload->>'runnerId'=$1)
        AND (dt.runner_id=$1 OR (oe.event_type='delivery.task_opened'
          AND dt.runner_id IS NULL AND dt.status='unassigned'))`,
      params: [auth.runnerId, auth.campusId]
    };
  }

  async function listOutboxEvents(auth, options = {}) {
    const afterEventId = options.afterEventId || null;
    const pageSize = options.pageSize || 20;
    const scope = outboxScope(auth);
    // Serialize publishers through commit. Writers never take this lock.
    await db.withTransaction(async tx => {
      await tx.query("SELECT pg_advisory_xact_lock('outbox_events'::regclass::oid::bigint)");
      await tx.query(`WITH candidates AS MATERIALIZED (
        SELECT event_id FROM outbox_events WHERE published_seq IS NULL
        ORDER BY created_at, event_id FOR UPDATE SKIP LOCKED
      ), numbered AS MATERIALIZED (
        SELECT event_id, nextval('outbox_publish_seq') AS seq FROM candidates
      )
      UPDATE outbox_events e SET published_seq=n.seq FROM numbered n WHERE e.event_id=n.event_id`);
    });
    // The public event ID remains an opaque handle for its immutable publication sequence.
    const params = [...scope.params];
    const conditions = [scope.clause, "oe.published_seq IS NOT NULL"];
    const cursor = afterEventId && await db.one(
      "SELECT published_seq FROM outbox_events WHERE event_id=$1", [afterEventId]);
    if (cursor) {
      params.push(cursor.published_seq);
      conditions.push(`oe.published_seq > $${params.length}`);
    }
    params.push(pageSize);
    const rows = await db.many(
      `SELECT oe.*${scope.select || ""} FROM outbox_events oe ${scope.join || ""}
       WHERE ${conditions.join(" AND ")}
       ORDER BY oe.published_seq
       LIMIT $${params.length}`,
      params
    );
    return {
      items: rows.map(row => eventEnvelope(row, auth)),
      cursorFound: !!cursor,
      cursor
    };
  }

  return {
    orderThreads: (a,r,token)=>require("./pg_threads")(db,a,r,token),
    authenticate: token => authService.authenticate(db,token),
    authRoute: (method,path,b,a,token,requestId,key,hash,channel) =>
      authService.route(db,method,path,b,a,token,requestId,write => db.withTransaction(async tx => {
        if (!key) fail("VALIDATION_ERROR","缺少 Idempotency-Key",400);
        const replay = await beginIdempotency(tx,a.userId,key,hash+":"+a.roleId,false,
          () => authService.lockMerchantActor(tx,a,token));
        if (replay) {
          if (replay.status >= 400) fail(replay.body.code, replay.body.message, replay.status);
          return replay.body.data;
        }
        const data = await write(tx);
        if ((path.startsWith("/deliveries/") || path.startsWith("/delivery-tasks/")) && data?.error) {
          const {code, message, status} = data.error;
          await finishIdempotency(tx,a.userId,key,status,envelope(code,message,null,requestId));
          return data;
        }
        const cached = path.endsWith("/delivery-code/rotate") ? {orderId:data.orderId,rotated:true} : data;
        await finishIdempotency(tx,a.userId,key,200,envelope("OK","成功",cached,requestId));
        return data;
      }), channel, loginTransport),
    ...lifecycle(db, adapter, applyReceipt),
    syncRefund: passes.syncRefund,
    retryExceptionRefund: passes.retryExceptionRefund,
    init, quote, operation, listPlans, listProducts,
    management: require("./pg_ledger")({ db, beginIdempotency, finishIdempotency, envelope, handler: admin.handle.bind(null, insertOutbox) }),
    finance: require("./pg_ledger")({ db, beginIdempotency, finishIdempotency, envelope }),
    merchantRequest: kitchen.merchantRequest,
    sweepMerchantAcceptTimeouts: kitchen.sweepMerchantAcceptTimeouts,
    consumeNoodleEntitlement: passes.consumeNoodleEntitlement,
    releaseNoodleEntitlement: passes.releaseNoodleEntitlement,
    createOrder,
    preparePayment,
    simulate,
    callback,
    getOrder,
    listOrdersForCustomer,
    listOrdersForAdmin,
    createAfterSale: afterSales.createTicket,
    listAfterSales: afterSales.listTickets,
    listAdminAfterSales: afterSales.listAllTickets,
    decideAfterSale: afterSales.decideTicket,
    listMerchantOrders,
    uploadDeliveryProof: messages.uploadDeliveryProof,
    getDeliveryProof: messages.getDeliveryProof,
    listMessages: messages.listMessages,
    markMessageRead: messages.markMessageRead,
    listOutboxEvents,
    consumeOutbox: require("./pg_outbox")(db, outboxScope, eventEnvelope),
    loadOrder
  };
}

module.exports = { createOrderPersistence, receiptFor, verifyReceipt };
