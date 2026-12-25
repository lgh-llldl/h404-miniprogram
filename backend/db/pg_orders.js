"use strict";

const crypto = require("node:crypto");
const { loadCatalog } = require("../mock/lib/catalog");
const { calculate, fail } = require("../mock/lib/quote");
const { signature } = require("../mock/lib/commerce");
const { plans } = require("../../data/vip-config");
const membershipDb = require("./pg_membership");

const SESSION_MS = 5 * 60000;
const PAY_CHANNELS = new Set(["wechat_mock", "alipay_mock"]);
const CAMPUS_ID = "campus_demo";
const BUILDING_ID = "building_demo_001";
const CUSTOMER_ID = "usr_customer_demo";
const ADDRESS_ID = "addr_demo_001";

function id(prefix) {
  return prefix + "_" + crypto.randomBytes(6).toString("hex");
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

function receiptFor(payment, result) {
  const receipt = {
    mock: true,
    paymentId: payment.id,
    orderId: normalizeNullable(payment.order_id),
    membershipPurchaseId: normalizeNullable(payment.membership_purchase_id),
    channel: payment.channel,
    channelTradeNo: payment.channel_trade_no,
    amountFen: payment.amount_fen,
    currency: "CNY",
    timestamp: Date.now(),
    result
  };
  return { ...receipt, signature: signature(receipt) };
}

function verifyReceipt(receipt) {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    fail("INVALID_SIGNATURE", "回调签名或时间无效", 403);
  }
  if (typeof receipt.signature !== "string" || !/^[a-f0-9]{64}$/.test(receipt.signature)
    || !Number.isSafeInteger(receipt.timestamp)
    || Math.abs(Date.now() - receipt.timestamp) > SESSION_MS) {
    fail("INVALID_SIGNATURE", "回调签名或时间无效", 403);
  }
  const expected = signature(receipt);
  if (!crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(receipt.signature, "hex"))) {
    fail("INVALID_SIGNATURE", "回调签名或时间无效", 403);
  }
}

function createOrderPersistence({ db }) {
  if (!db || typeof db.withTransaction !== "function") {
    throw new Error("PG_ORDER_DB_REQUIRED");
  }

  const catalog = loadCatalog();
  const merchants = {};
  for (const [merchantId, merchant] of Object.entries(catalog.merchants)) {
    merchants[merchantId] = {
      ...merchant,
      businessStatus: "open",
      acceptModeVersion: 1
    };
  }
  const pricingState = { catalog, merchants };
  const quotes = new Map();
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

  async function beginIdempotency(tx, actorId, key, requestHash) {
    const inserted = await tx.query(
      `INSERT INTO idempotency_keys (actor_id, idempotency_key, request_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (actor_id, idempotency_key) DO NOTHING
       RETURNING actor_id`,
      [actorId, key, requestHash]
    );
    if (inserted.rowCount) return null;
    const existing = await tx.one(
      `SELECT request_hash, http_status, response_body
       FROM idempotency_keys WHERE actor_id = $1 AND idempotency_key = $2`,
      [actorId, key]
    );
    if (!existing || existing.request_hash !== requestHash) {
      fail("IDEMPOTENCY_CONFLICT", "同一幂等键对应不同请求", 409);
    }
    if (!existing.response_body) fail("ORDER_STATE_CONFLICT", "原请求尚未完成，请重试", 409);
    return { status: existing.http_status || 200, body: existing.response_body, replayed: true };
  }

  async function finishIdempotency(tx, actorId, key, status, body) {
    await tx.query(
      `UPDATE idempotency_keys SET http_status = $3, response_code = $4, response_body = $5
       WHERE actor_id = $1 AND idempotency_key = $2`,
      [actorId, key, status, body.code, body]
    );
  }

  async function reserveInventory(tx, orderId, orderItemId, skuId, quantity, unitPriceFen, expiresAt) {
    const sku = await tx.one(
      `SELECT s.id, s.inventory_mode, s.stock_qty, s.status, s.sale_price_fen,
        p.merchant_id, m.business_status
       FROM skus s
       JOIN products p ON p.id = s.product_id
       JOIN merchants m ON m.id = p.merchant_id
       WHERE s.id = $1
       FOR UPDATE OF s`,
      [skuId]
    );
    if (!sku || sku.status !== "on_sale") fail("OUT_OF_STOCK", "商品或数量不可购买", 400);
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
       ORDER BY ir.id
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

  function helpers(requestId) {
    return {
      id,
      requestId,
      insertOutbox,
      releaseReservations,
      releaseNoodles: (tx, order) => membershipDb.releaseNoodles(tx, order, insertOutbox, requestId, id)
    };
  }

  async function withExpiry(fn) {
    return db.withTransaction(async tx => {
      await membershipDb.expireDue(tx, helpers("expire"));
      return fn(tx);
    });
  }

  async function currentMember(tx, userId, channel, lock) {
    const membership = await membershipDb.loadActiveMembership(tx, userId, channel, { lock });
    const remaining = await membershipDb.remainingUses(tx, membership);
    return { membership, remaining, context: membershipDb.memberContext(membership, remaining) };
  }

  async function quote({ userId, input, requestId }) {
    return withExpiry(async tx => {
      for (const [key, stored] of quotes) {
        if (Date.parse(stored.expiresAt) + SESSION_MS <= Date.now()) quotes.delete(key);
      }
      const current = await currentMember(tx, userId, input.channel, false);
      const pricing = calculate(
        pricingState, userId, input, current.context.member, current.remaining
      );
      if (pricing.shortfallFen && input.preview !== true) {
        const { shortfallFen, subtotalFen, minimumSubtotalFen } = pricing;
        throw Object.assign(new Error("未达起送金额"), {
          code: "MIN_SUBTOTAL_NOT_MET", status: 400,
          data: { shortfallFen, subtotalFen, minimumSubtotalFen }
        });
      }
      const quoteId = id("q");
      const expiresAt = iso(Date.now() + SESSION_MS);
      quotes.set(quoteId, { pricing, input, expiresAt, userId });
      const { userId: owner, membershipId, ...view } = pricing;
      return { status: 200, body: envelope("OK", "成功", { ...view, quoteId, expiresAt }, requestId) };
    });
  }

  async function me(userId, requestId) {
    return withExpiry(async tx => {
      const data = await membershipDb.membershipView(tx, userId);
      return { status: 200, body: envelope("OK", "成功", data, requestId) };
    });
  }

  async function purchaseView(tx, purchase) {
    const pay = await tx.one(
      `SELECT * FROM payments WHERE membership_purchase_id = $1
       ORDER BY (status = 'succeeded') DESC, created_at DESC LIMIT 1`,
      [purchase.id]
    );
    const membership = await tx.one("SELECT * FROM memberships WHERE purchase_id = $1", [purchase.id]);
    const remaining = await membershipDb.remainingUses(tx, membership && membership.status === "active" ? membership : null);
    const refunded = pay
      ? await tx.one(
        `SELECT COALESCE(sum(amount_fen), 0)::int AS refunded FROM refunds
         WHERE payment_id = $1 AND status = 'succeeded'`,
        [pay.id]
      )
      : { refunded: 0 };
    const usage = membership
      ? await tx.many(
        `SELECT action, quantity, order_id, created_at FROM entitlement_ledger
         WHERE membership_id = $1 ORDER BY created_at, id`,
        [membership.id]
      )
      : [];
    const plan = plans[purchase.channel];
    return {
      purchaseId: purchase.id,
      purchaseNo: purchase.purchase_no,
      userId: purchase.user_id,
      channel: purchase.channel,
      orderId: purchase.order_id,
      passId: plan.passId,
      planId: purchase.plan_id,
      priceFen: purchase.price_fen,
      durationSeconds: plan.durationSeconds,
      freeUses: plan.noodleFreeUsesPerPeriod || 0,
      paymentStatus: purchase.payment_status,
      membershipStatus: purchase.membership_status,
      membershipId: membership ? membership.id : null,
      paymentId: pay ? pay.id : null,
      createdAt: iso(purchase.created_at),
      paidAt: purchase.paid_at ? iso(purchase.paid_at) : null,
      expiresAt: membership && membership.expires_at ? iso(membership.expires_at) : null,
      mockBilling: true,
      remainingFreeNoodleUses: remaining,
      usage: usage.map(row => ({
        action: row.action,
        orderId: row.order_id,
        quantity: row.quantity,
        occurredAt: iso(row.created_at)
      })),
      payChannel: pay ? pay.channel : undefined,
      amountFen: pay ? pay.amount_fen : purchase.price_fen,
      refundedFen: refunded.refunded,
      refundStatus: pay && refunded.refunded
        ? (refunded.refunded === pay.amount_fen ? "refunded" : "partially_refunded")
        : undefined
    };
  }

  async function createPurchase(tx, userId, body, orderId) {
    const { channel, passId } = body;
    if (typeof channel !== "string" || !Object.hasOwn(plans, channel) || (passId && passId !== plans[channel].passId)) {
      fail("CHANNEL_MISMATCH", "月卡与业务不符", 400);
    }
    if (body.agreed !== true) fail("AGREEMENT_REQUIRED", "请先阅读并同意会员服务协议", 400);
    await membershipDb.lockChannelMembership(tx, userId, channel);
    const active = await membershipDb.loadActiveMembership(tx, userId, channel, { lock: true });
    if (active) fail("MEMBER_ALREADY_ACTIVE", "有效期内禁止重复购买");
    const busy = await tx.one(
      `SELECT id FROM membership_purchases
       WHERE user_id = $1 AND channel = $2 AND payment_status IN ('unpaid', 'refund_pending')
       FOR UPDATE`,
      [userId, channel]
    );
    if (busy) fail("PAYMENT_PENDING", "同一月卡已有待付款或售后申请");
    const plan = plans[channel];
    const purchaseId = id("mp");
    const purchase = await tx.one(
      `INSERT INTO membership_purchases (id, purchase_no, user_id, plan_id, channel, price_fen,
        payment_status, membership_status, rule_version, order_id, agreed_at)
       VALUES ($1, $2, $3, $4, $5, 399, 'unpaid', 'pending_payment', 1, $6, now())
       RETURNING *`,
      [purchaseId, "M" + crypto.randomBytes(7).toString("hex").toUpperCase(), userId,
        plan.planId, channel, orderId || null]
    );
    return purchase;
  }

  async function purchase({ userId, body, idempotencyKey, requestHash, requestId }) {
    if (!idempotencyKey) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    return withExpiry(async tx => {
      const replay = await beginIdempotency(tx, userId, idempotencyKey, requestHash);
      if (replay) return replay;
      const created = await createPurchase(tx, userId, body, null);
      const data = await purchaseView(tx, created);
      const response = envelope("OK", "成功", data, requestId);
      await finishIdempotency(tx, userId, idempotencyKey, 200, response);
      return { status: 200, body: response };
    });
  }

  async function history({ userId, admin, limit, offset, requestId }) {
    return withExpiry(async tx => {
      const rows = admin
        ? await tx.many("SELECT * FROM membership_purchases ORDER BY created_at DESC, id DESC")
        : await tx.many(
          "SELECT * FROM membership_purchases WHERE user_id = $1 ORDER BY created_at DESC, id DESC",
          [userId]
        );
      const items = [];
      for (const row of rows.slice(offset, offset + limit)) {
        items.push(await purchaseView(tx, row));
      }
      return { status: 200, body: envelope("OK", "成功", { items, total: rows.length }, requestId) };
    });
  }

  async function createOrder(input) {
    const {
      userId, quoteId, remark, agreed,
      idempotencyKey, requestHash, requestId
    } = input;
    if (!idempotencyKey) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);

    const result = await withExpiry(async tx => {
      const replay = await beginIdempotency(tx, userId, idempotencyKey, requestHash);
      if (replay) return replay;

      const quote = quotes.get(quoteId);
      if (!quote || quote.pricing.userId !== userId) fail("NOT_FOUND", "报价不存在", 404);
      if (Date.parse(quote.expiresAt) <= Date.now()) fail("QUOTE_EXPIRED", "报价已过期，请重新确认");
      if (quote.orderId) fail("ORDER_STATE_CONFLICT", "该报价已提交");

      await membershipDb.lockChannelMembership(tx, userId, quote.input.channel);
      const current = await currentMember(tx, userId, quote.input.channel, true);
      const fresh = calculate(
        pricingState, userId, { ...quote.input, preview: true },
        current.context.member, current.remaining
      );
      if (fresh.noodleFreeQty !== quote.pricing.noodleFreeQty) {
        fail("ENTITLEMENT_CHANGED", "泡面额度变化，请重新确认");
      }
      if (JSON.stringify(fresh) !== JSON.stringify(quote.pricing)) {
        fail("QUOTE_CHANGED", "报价已变更，请重新确认");
      }
      if (!fresh.eligible) fail("MIN_SUBTOTAL_NOT_MET", "未达起送金额", 400);
      if (fresh.buyPass && agreed !== true) fail("AGREEMENT_REQUIRED", "请先阅读并同意会员服务协议", 400);

      const orderId = id("ord");
      const orderNo = "H" + crypto.randomBytes(7).toString("hex").toUpperCase();
      const deliveryCode = String(crypto.randomInt(100000, 1000000));
      const expiresAt = quote.expiresAt;
      const plan = plans[fresh.channel];

      await tx.query(
        `INSERT INTO quotes (id, user_id, channel, address_id, coupon_id, subtotal_fen,
          discount_fen, delivery_fee_fen, noodle_service_fee_fen, total_fen,
          minimum_subtotal_fen, member_active, merchant_count, pricing_revision,
          noodle_qty, noodle_free_qty, noodle_paid_qty, expires_at, add_on_plan_id, pass_fen)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
        [quoteId, userId, fresh.channel, fresh.addressId, fresh.couponId || null,
          fresh.subtotalFen, fresh.discountFen, fresh.deliveryFeeFen,
          fresh.noodleServiceFeeFen, fresh.goodsTotalFen, fresh.minimumSubtotalFen,
          fresh.memberActive, fresh.merchantCount, fresh.pricingRevision, fresh.noodleQty,
          fresh.noodleFreeQty, fresh.noodlePaidQty, expiresAt,
          fresh.buyPass ? plan.planId : null, fresh.passFen]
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

      const membershipId = current.membership ? current.membership.id : null;
      await tx.query(
        `INSERT INTO orders (id, order_no, customer_id, campus_id, address_id, channel,
          quote_id, coupon_id, subtotal_fen, discount_fen, delivery_fee_fen,
          noodle_service_fee_fen, total_fen, pricing_revision, membership_id,
          member_active_snapshot, payment_status, fulfillment_status,
          delivery_code_hash, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
          'unpaid', 'pending_payment', $17, now())`,
        [orderId, orderNo, userId, CAMPUS_ID, fresh.addressId, fresh.channel,
          quoteId, fresh.couponId || null, fresh.subtotalFen, fresh.discountFen,
          fresh.deliveryFeeFen, fresh.noodleServiceFeeFen, fresh.goodsTotalFen,
          fresh.pricingRevision, membershipId, fresh.memberActive || fresh.buyPass,
          sha256(deliveryCode + ":" + orderId)]
      );

      const discountAllocations = allocateDiscountFen(fresh.items, fresh.discountFen);
      let freeLeft = fresh.noodleFreeQty;
      for (const [lineIndex, line] of fresh.items.entries()) {
        const itemId = id("oi");
        const serviceQty = line.noodleServiceQty || 0;
        const freeQty = Math.min(freeLeft, serviceQty);
        freeLeft -= freeQty;
        const paidQty = serviceQty - freeQty;
        const sku = catalog.byId.get(line.skuId);
        await tx.query(
          `INSERT INTO order_items (id, order_id, merchant_order_id, merchant_id, sku_id,
            product_name_snapshot, spec_snapshot, unit_price_fen, quantity, line_subtotal_fen,
            discount_alloc_fen, remark, noodle_service_qty, noodle_free_qty, noodle_paid_qty)
           VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [itemId, orderId, line.merchantId, line.skuId, line.name,
            sku ? sku.specLabel : "", line.unitPriceFen, line.quantity,
            line.lineSubtotalFen, discountAllocations[lineIndex], remark || null,
            serviceQty, freeQty, paidQty]
        );
        await reserveInventory(tx, orderId, itemId, line.skuId, line.quantity, line.unitPriceFen, expiresAt);
      }

      let membershipPurchaseId;
      if (fresh.buyPass) {
        const created = await createPurchase(tx, userId, { ...fresh, agreed: true }, orderId);
        membershipPurchaseId = created.id;
      } else if (membershipId && fresh.noodleFreeQty > 0) {
        const order = await tx.one("SELECT * FROM orders WHERE id = $1", [orderId]);
        order.noodle_free_qty = fresh.noodleFreeQty;
        await membershipDb.reserveNoodles(tx, order, current.membership, insertOutbox, requestId, id);
      }

      const data = {
        orderId,
        membershipPurchaseId,
        paymentStatus: "unpaid",
        totalFen: fresh.totalFen,
        passFen: fresh.passFen,
        goodsTotalFen: fresh.goodsTotalFen
      };
      const body = envelope("OK", "成功", data, requestId);
      await finishIdempotency(tx, userId, idempotencyKey, 200, body);
      return { status: 200, body, replayed: false, quoteId };
    });
    if (!result.replayed && result.quoteId) {
      const stored = quotes.get(result.quoteId);
      if (stored) stored.orderId = result.body.data.orderId;
    }
    return result;
  }

  async function preparePayment(input) {
    const { userId, orderId, purchaseId, payChannel, idempotencyKey, requestHash, requestId } = input;
    if (!idempotencyKey) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    if (!PAY_CHANNELS.has(payChannel)) fail("VALIDATION_ERROR", "仅支持模拟支付", 400);

    return withExpiry(async tx => {
      const replay = await beginIdempotency(tx, userId, idempotencyKey, requestHash);
      if (replay) return replay;

      let order = null;
      let purchase = null;
      if (orderId) {
        order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
        if (!order || order.customer_id !== userId) fail("NOT_FOUND", "订单不存在", 404);
        if (order.payment_status !== "unpaid") fail("ORDER_STATE_CONFLICT", "订单不可支付");
        purchase = await tx.one("SELECT * FROM membership_purchases WHERE order_id = $1 FOR UPDATE", [orderId]);
      } else {
        purchase = await tx.one("SELECT * FROM membership_purchases WHERE id = $1 FOR UPDATE", [purchaseId]);
        if (!purchase || purchase.user_id !== userId) fail("NOT_FOUND", "订单不存在", 404);
        if (purchase.payment_status !== "unpaid" || purchase.order_id) {
          fail("ORDER_STATE_CONFLICT", "订单不可单独支付");
        }
      }

      let payment = order
        ? await tx.one(
          `SELECT * FROM payments
           WHERE order_id = $1 AND status IN ('created', 'pending', 'succeeded')
           FOR UPDATE`,
          [order.id]
        )
        : await tx.one(
          `SELECT * FROM payments
           WHERE membership_purchase_id = $1 AND status IN ('created', 'pending', 'succeeded')
           FOR UPDATE`,
          [purchase.id]
        );
      if (payment && payment.channel !== payChannel) {
        fail("PAYMENT_PENDING", "请先结束上一笔模拟付款");
      }
      if (!payment) {
        const paymentId = id("pay");
        const paymentNo = "PAY" + crypto.randomBytes(7).toString("hex").toUpperCase();
        const channelTradeNo = id("trade");
        const amountFen = (order ? order.total_fen : 0) + (purchase ? purchase.price_fen : 0);
        payment = await tx.one(
          `INSERT INTO payments (id, payment_no, order_id, membership_purchase_id, channel,
            channel_trade_no, amount_fen, currency, status, mock)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'CNY', 'pending', TRUE)
           RETURNING *`,
          [paymentId, paymentNo, order ? order.id : null, purchase ? purchase.id : null,
            payChannel, channelTradeNo, amountFen]
        );
      }
      const data = {
        paymentId: payment.id,
        payChannel,
        amountFen: payment.amount_fen,
        mock: true,
        livePayment: false,
        mockSucceedPath: "/api/v1/mock/payments/" + payment.id + "/succeed"
      };
      const body = envelope("OK", "成功", data, requestId);
      await finishIdempotency(tx, userId, idempotencyKey, 200, body);
      return { status: 200, body };
    });
  }

  async function closePayment(tx, order, purchase, payment, result, requestId) {
    const paymentStatus = result === "failed" ? "failed" : "closed";
    await tx.query(
      `UPDATE payments SET status = $2, updated_at = now(), version = version + 1
       WHERE id = $1`,
      [payment.id, paymentStatus]
    );
    if (order && order.payment_status === "unpaid") {
      await membershipDb.releaseNoodles(tx, order, insertOutbox, requestId, id);
      await tx.query(
        `UPDATE orders SET payment_status = 'closed', fulfillment_status = 'cancelled',
          updated_at = now(), version = version + 1 WHERE id = $1`,
        [order.id]
      );
      await releaseReservations(tx, order.id);
    }
    if (purchase && purchase.payment_status === "unpaid") {
      await tx.query(
        `UPDATE membership_purchases SET payment_status = 'closed', updated_at = now(), version = version + 1
         WHERE id = $1`,
        [purchase.id]
      );
    }
  }

  async function createMerchantOrders(tx, order, requestId) {
    const rows = await tx.many(
      "SELECT * FROM order_items WHERE order_id = $1 ORDER BY created_at, id",
      [order.id]
    );
    const byMerchant = new Map();
    for (const row of rows) {
      if (!byMerchant.has(row.merchant_id)) byMerchant.set(row.merchant_id, []);
      byMerchant.get(row.merchant_id).push(row);
    }
    let preparing = false;
    for (const [merchantId, items] of byMerchant) {
      const merchant = await tx.one("SELECT * FROM merchants WHERE id = $1", [merchantId]);
      if (!merchant) fail("ORDER_STATE_CONFLICT", "门店不存在");
      const merchantOrderId = id("mo");
      const pickupCode = "P" + crypto.randomInt(100000, 1000000);
      const snapshot = merchant.accept_mode;
      const ruleVersion = merchant.accept_mode_version;
      await tx.query(
        `INSERT INTO merchant_orders (id, order_id, merchant_id, channel, pickup_code,
          kitchen_status, accept_mode_snapshot, accept_rule_version, version)
         VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, 1)`,
        [merchantOrderId, order.id, merchantId, order.channel, pickupCode, snapshot, ruleVersion]
      );
      await tx.query(
        "UPDATE order_items SET merchant_order_id = $3 WHERE order_id = $1 AND merchant_id = $2",
        [order.id, merchantId, merchantOrderId]
      );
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
          pickupCode,
          ruleVersion
        }
      });
      if (merchant.accept_mode === "auto" && merchant.business_status === "open") {
        await tx.query(
          `UPDATE merchant_orders SET kitchen_status = 'accepted', accepted_at = now(),
            accepted_by = 'system', accept_method = 'auto', updated_at = now(), version = 2
           WHERE id = $1`,
          [merchantOrderId]
        );
        preparing = true;
        await insertOutbox(tx, {
          eventType: "merchant.accepted",
          aggregateType: "merchant_order",
          aggregateId: merchantOrderId,
          aggregateVersion: 2,
          merchantId,
          requestId,
          dedupeKey: "merchant.accepted:" + merchantOrderId + ":2:print",
          data: {
            merchantOrderId,
            orderId: order.id,
            merchantId,
            channel: order.channel,
            kitchenStatus: "accepted",
            acceptMode: snapshot,
            pickupCode,
            ruleVersion
          }
        });
        await insertOutbox(tx, {
          eventType: "print.requested",
          aggregateType: "merchant_order",
          aggregateId: merchantOrderId,
          aggregateVersion: 2,
          merchantId,
          requestId,
          dedupeKey: "print.requested:" + merchantOrderId + ":2:printer_mock",
          data: { merchantOrderId, merchantId, pickupCode, reprint: false, mock: true }
        });
      }
    }
    if (preparing) {
      await tx.query(
        "UPDATE orders SET fulfillment_status = 'preparing', updated_at = now() WHERE id = $1 AND fulfillment_status = 'paid'",
        [order.id]
      );
    }
  }

  function receiptDigest(receipt) {
    const { signature, ...fields } = receipt;
    return sha256(JSON.stringify(fields));
  }

  function reconciliationKey(paymentId, tradeNo, result) {
    return "recon_" + sha256(paymentId + ":" + tradeNo + ":" + result).slice(0, 24);
  }

  async function recordPaymentException(tx, order, purchase, payment, receipt, result, requestId) {
    const reconciliationId = reconciliationKey(payment.id, receipt.channelTradeNo, result);
    const existing = await tx.one(
      "SELECT id FROM payment_reconciliations WHERE id = $1",
      [reconciliationId]
    );
    const refundId = "rf_" + sha256(payment.id + ":" + receipt.channelTradeNo).slice(0, 24);
    if (existing) {
      const refund = await tx.one("SELECT id, status FROM refunds WHERE id = $1", [refundId]);
      return { duplicated: true, refundId: refund ? refund.id : refundId, status: "refund_pending" };
    }
    await tx.query(
      `INSERT INTO payment_reconciliations (id, payment_id, channel, channel_trade_no,
        expected_amount_fen, reported_amount_fen, result, raw_callback_digest)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [reconciliationId, payment.id, payment.channel, receipt.channelTradeNo,
        payment.amount_fen, receipt.amountFen, result, receiptDigest(receipt)]
    );
    const reason = result === "late" ? "迟到支付核对" : "重复支付核对";
    const insertedRefund = await tx.query(
      `INSERT INTO refunds (id, refund_no, order_id, membership_purchase_id, payment_id, amount_fen,
        reason, channel, status, mock)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'refund_pending', TRUE)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [refundId, "R" + sha256(payment.id + ":" + receipt.channelTradeNo).toUpperCase().slice(0, 24),
        order ? order.id : null, order ? null : purchase.id, payment.id, payment.amount_fen, reason, payment.channel]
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
          orderId: order ? order.id : null,
          membershipPurchaseId: purchase ? purchase.id : null,
          amountFen: payment.amount_fen,
          status: "refund_pending",
          review: false,
          mock: true
        }
      });
    }
    return { duplicated: false, refundId, status: "refund_pending" };
  }

  async function activateMembership(tx, purchase, payment, requestId) {
    const existing = await tx.one("SELECT * FROM memberships WHERE purchase_id = $1", [purchase.id]);
    if (existing) return existing;
    // 账本触发器用事务 now() 判断有效期。start_at 必须取同一事务时钟，不能用更晚的 JS 时间。
    const membership = await tx.one(
      `INSERT INTO memberships (id, user_id, channel, purchase_id, status, start_at, expires_at)
       VALUES ($1, $2, $3, $4, 'active', now(), now() + interval '2592000 seconds')
       RETURNING *`,
      [id("mem"), purchase.user_id, purchase.channel, purchase.id]
    );
    await tx.query(
      `UPDATE membership_purchases SET payment_status = 'paid', membership_status = 'active',
        paid_at = $2, updated_at = now(), version = version + 1 WHERE id = $1`,
      [purchase.id, membership.start_at]
    );
    const plan = plans[purchase.channel];
    await insertOutbox(tx, {
      eventType: "membership.activated",
      aggregateType: "membership",
      aggregateId: membership.id,
      aggregateVersion: 1,
      requestId,
      data: {
        membershipId: membership.id,
        membershipPurchaseId: purchase.id,
        paymentId: payment.id,
        passId: plan.passId,
        userId: membership.user_id,
        channel: membership.channel,
        startAt: iso(membership.start_at),
        expiresAt: iso(membership.expires_at),
        priceFen: purchase.price_fen,
        mock: true
      }
    });
    if (plan.noodleFreeUsesPerPeriod) {
      await membershipDb.grantNoodles(
        tx, membership, plan.noodleFreeUsesPerPeriod, insertOutbox, requestId, id
      );
    }
    return membership;
  }

  async function callback(receipt, channel, requestId) {
    verifyReceipt(receipt);
    const head = await db.one(
      "SELECT order_id, membership_purchase_id FROM payments WHERE id = $1",
      [receipt.paymentId]
    );
    if (!head) fail("NOT_FOUND", "支付单不存在", 404);

    return withExpiry(async tx => {
      let order = null;
      let purchase = null;
      if (head.order_id) {
        order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [head.order_id]);
      }
      if (head.membership_purchase_id) {
        purchase = await tx.one(
          "SELECT * FROM membership_purchases WHERE id = $1 FOR UPDATE",
          [head.membership_purchase_id]
        );
      }
      const payment = await tx.one("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [receipt.paymentId]);
      if (!payment || (!order && !purchase)) fail("NOT_FOUND", "支付单不存在", 404);
      const commonMatch = receipt.mock === true && receipt.currency === "CNY"
        && receipt.channel === channel && payment.channel === channel
        && normalizeNullable(receipt.orderId) === payment.order_id
        && normalizeNullable(receipt.membershipPurchaseId) === payment.membership_purchase_id
        && typeof receipt.channelTradeNo === "string";
      if (!commonMatch) fail("ORDER_STATE_CONFLICT", "交易信息不匹配");
      const expectedAmount = (order ? order.total_fen : 0) + (purchase ? purchase.price_fen : 0);
      if (receipt.amountFen !== payment.amount_fen || payment.amount_fen !== expectedAmount) {
        fail("PAYMENT_AMOUNT_MISMATCH", "回调金额不符");
      }
      const tradeMatches = receipt.channelTradeNo === payment.channel_trade_no;
      const base = {
        paymentId: payment.id,
        orderId: payment.order_id,
        membershipPurchaseId: payment.membership_purchase_id,
        amountFen: payment.amount_fen,
        mock: true
      };
      if (payment.status === "succeeded" && receipt.result === "succeeded" && !tradeMatches) {
        const foreign = await tx.one(
          "SELECT id FROM payments WHERE channel_trade_no = $1 AND id <> $2",
          [receipt.channelTradeNo, payment.id]
        );
        if (foreign) fail("ORDER_STATE_CONFLICT", "渠道流水已关联其他支付");
        const exception = await recordPaymentException(
          tx, order, purchase, payment, receipt, "duplicate", requestId
        );
        return { status: 200, body: envelope("OK", "成功", {
          ...base, status: exception.status, duplicated: exception.duplicated,
          refundId: exception.refundId
        }, requestId) };
      }
      if (!tradeMatches) fail("ORDER_STATE_CONFLICT", "交易信息不匹配");
      if (payment.status === "succeeded") {
        return { status: 200, body: envelope("OK", "成功", {
          ...base, status: "succeeded", duplicated: true
        }, requestId) };
      }
      if (receipt.result === "failed" || receipt.result === "cancelled") {
        if (payment.status === "pending") await closePayment(tx, order, purchase, payment, receipt.result, requestId);
        return { status: 200, body: envelope("OK", "成功", {
          ...base, status: payment.status === "pending"
            ? (receipt.result === "failed" ? "failed" : "closed")
            : payment.status
        }, requestId) };
      }
      if (receipt.result !== "succeeded") fail("VALIDATION_ERROR", "模拟回调状态无效", 400);

      const unpaidOk = payment.status === "pending"
        && (!order || order.payment_status === "unpaid")
        && (!purchase || purchase.payment_status === "unpaid");
      if (!unpaidOk) {
        if ((payment.status === "failed" || payment.status === "closed")
          && (!order || order.payment_status === "closed" || order.payment_status === "cancelled")
          && (!purchase || purchase.payment_status === "closed")) {
          const exception = await recordPaymentException(tx, order, purchase, payment, receipt, "late", requestId);
          return { status: 200, body: envelope("OK", "成功", {
            ...base, status: exception.status, duplicated: exception.duplicated,
            refundId: exception.refundId
          }, requestId) };
        }
        fail("ORDER_STATE_CONFLICT", "订单状态不可确认支付");
      }

      const channelName = (order || purchase).channel;
      const userId = order ? order.customer_id : purchase.user_id;
      await membershipDb.lockChannelMembership(tx, userId, channelName);
      const active = await membershipDb.loadActiveMembership(tx, userId, channelName, { lock: true });
      if (purchase && active) {
        await closePayment(tx, order, purchase, payment, "conflict", requestId);
        const exception = await recordPaymentException(tx, order, purchase, payment, receipt, "late", requestId);
        return { status: 200, body: envelope("OK", "成功", {
          ...base, status: "refund_pending", duplicated: exception.duplicated, refundId: exception.refundId
        }, requestId) };
      }
      if (order && order.membership_id && (!active || active.id !== order.membership_id)) {
        await closePayment(tx, order, purchase, payment, "conflict", requestId);
        const exception = await recordPaymentException(tx, order, purchase, payment, receipt, "late", requestId);
        return { status: 200, body: envelope("OK", "成功", {
          ...base, status: "refund_pending", duplicated: exception.duplicated, refundId: exception.refundId
        }, requestId) };
      }

      const paidPayment = await tx.one(
        `UPDATE payments SET status = 'succeeded', paid_at = now(), updated_at = now(),
          version = version + 1 WHERE id = $1 RETURNING *`,
        [payment.id]
      );

      let membership = active;
      if (purchase) {
        membership = await activateMembership(tx, purchase, paidPayment, requestId);
      }

      if (order) {
        if (membership) {
          await tx.query(
            `UPDATE orders SET membership_id = $2, member_active_snapshot = TRUE, updated_at = now()
             WHERE id = $1`,
            [order.id, membership.id]
          );
          order.membership_id = membership.id;
        }
        const updatedOrder = await tx.one(
          `UPDATE orders SET payment_status = 'paid', fulfillment_status = 'paid',
            paid_at = now(), updated_at = now(), version = version + 1
           WHERE id = $1 RETURNING *`,
          [order.id]
        );
        const noodleQty = await tx.one(
          "SELECT COALESCE(sum(noodle_free_qty), 0)::int AS qty FROM order_items WHERE order_id = $1",
          [order.id]
        );
        updatedOrder.noodle_free_qty = noodleQty.qty;
        if (membership && noodleQty.qty > 0) {
          await membershipDb.reserveNoodles(tx, updatedOrder, membership, insertOutbox, requestId, id);
        }
        if (membership) {
          await membershipDb.markMembershipUsage(tx, updatedOrder, membership, insertOutbox, requestId);
        }
        await confirmReservations(tx, order.id);
        const paymentEvent = {
          paymentId: payment.id,
          orderId: order.id,
          amountFen: payment.amount_fen,
          channel: order.channel,
          payChannel: payment.channel,
          goodsTotalFen: order.total_fen,
          passFen: purchase ? purchase.price_fen : 0,
          mock: true
        };
        if (payment.membership_purchase_id) {
          paymentEvent.membershipPurchaseId = payment.membership_purchase_id;
        }
        await insertOutbox(tx, {
          eventType: "payment.succeeded",
          aggregateType: "order",
          aggregateId: order.id,
          aggregateVersion: updatedOrder.version,
          requestId,
          data: paymentEvent
        });
        await createMerchantOrders(tx, updatedOrder, requestId);
      } else {
        await insertOutbox(tx, {
          eventType: "payment.succeeded",
          aggregateType: "membership_purchase",
          aggregateId: purchase.id,
          aggregateVersion: 2,
          requestId,
          data: {
            paymentId: payment.id,
            membershipPurchaseId: purchase.id,
            amountFen: payment.amount_fen,
            channel: purchase.channel,
            payChannel: payment.channel,
            goodsTotalFen: 0,
            passFen: purchase.price_fen,
            mock: true
          }
        });
      }

      return { status: 200, body: envelope("OK", "成功", {
        ...base, status: "succeeded", duplicated: false,
        membership: membership ? {
          membershipId: membership.id,
          userId: membership.user_id,
          channel: membership.channel,
          startAt: iso(membership.start_at),
          expiresAt: iso(membership.expires_at)
        } : null
      }, requestId) };
    });
  }

  async function simulate({ userId, paymentId, result, requestId }) {
    const payment = await db.one(
      `SELECT p.*, COALESCE(o.customer_id, mp.user_id) AS customer_id
       FROM payments p
       LEFT JOIN orders o ON o.id = p.order_id
       LEFT JOIN membership_purchases mp ON mp.id = p.membership_purchase_id
       WHERE p.id = $1`,
      [paymentId]
    );
    if (!payment || payment.customer_id !== userId) fail("NOT_FOUND", "支付单不存在", 404);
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

  async function refundTarget({ userId, targetId, standalone, reason, onlyClose, idempotencyKey, requestHash, requestId }) {
    if (!idempotencyKey) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    return withExpiry(async tx => {
      const replay = await beginIdempotency(tx, userId, idempotencyKey, requestHash);
      if (replay) return replay;

      let order = null;
      let purchase = null;
      if (standalone) {
        purchase = await tx.one("SELECT * FROM membership_purchases WHERE id = $1 FOR UPDATE", [targetId]);
        if (!purchase || purchase.user_id !== userId) fail("NOT_FOUND", "订单不存在", 404);
        if (purchase.order_id) {
          order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [purchase.order_id]);
        }
      } else {
        order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [targetId]);
        if (!order || order.customer_id !== userId) fail("NOT_FOUND", "订单不存在", 404);
        purchase = await tx.one("SELECT * FROM membership_purchases WHERE order_id = $1 FOR UPDATE", [order.id]);
      }

      const paymentStatus = standalone ? purchase.payment_status : order.payment_status;
      if (paymentStatus === "unpaid") {
        const payment = await tx.one(
          `SELECT * FROM payments WHERE ${standalone ? "membership_purchase_id" : "order_id"} = $1
           AND status IN ('created','pending') FOR UPDATE`,
          [standalone ? purchase.id : order.id]
        );
        if (payment) await closePayment(tx, order, purchase, payment, "cancelled", requestId);
        else if (order) {
          await membershipDb.releaseNoodles(tx, order, insertOutbox, requestId, id);
          await releaseReservations(tx, order.id);
          await tx.query(
            `UPDATE orders SET payment_status = 'closed', fulfillment_status = 'cancelled',
              updated_at = now(), version = version + 1 WHERE id = $1`,
            [order.id]
          );
          if (purchase && purchase.payment_status === "unpaid") {
            await tx.query(
              `UPDATE membership_purchases SET payment_status = 'closed', updated_at = now() WHERE id = $1`,
              [purchase.id]
            );
          }
        } else if (purchase) {
          await tx.query(
            `UPDATE membership_purchases SET payment_status = 'closed', updated_at = now() WHERE id = $1`,
            [purchase.id]
          );
        }
        const body = envelope("OK", "成功", { paymentStatus: "closed" }, requestId);
        await finishIdempotency(tx, userId, idempotencyKey, 200, body);
        return { status: 200, body };
      }
      if (onlyClose) fail("ORDER_STATE_CONFLICT", "支付状态已更新，请核对订单");
      if (paymentStatus !== "paid") fail("ORDER_STATE_CONFLICT", "订单不可退款");

      const existing = await tx.one(
        `SELECT * FROM refunds WHERE ${standalone ? "membership_purchase_id" : "order_id"} = $1
         AND status <> 'failed' ORDER BY created_at DESC LIMIT 1`,
        [standalone ? purchase.id : order.id]
      );
      if (existing) {
        const body = envelope("OK", "成功", {
          refundId: existing.id,
          paymentId: existing.payment_id,
          orderId: existing.order_id,
          membershipPurchaseId: existing.membership_purchase_id,
          amountFen: existing.amount_fen,
          status: existing.status,
          review: existing.status === "pending_review",
          mock: true
        }, requestId);
        await finishIdempotency(tx, userId, idempotencyKey, 200, body);
        return { status: 200, body };
      }

      const payment = await tx.one(
        `SELECT * FROM payments WHERE ${standalone ? "membership_purchase_id" : "order_id"} = $1
         AND status = 'succeeded' FOR UPDATE`,
        [standalone ? purchase.id : order.id]
      );
      if (!payment) fail("ORDER_STATE_CONFLICT", "订单不可退款");

      let review = false;
      let amountFen;
      if (standalone) {
        const membership = await tx.one("SELECT * FROM memberships WHERE purchase_id = $1 FOR UPDATE", [purchase.id]);
        review = await membershipDb.membershipUsed(tx, membership);
        const unpaid = await tx.many(
          `SELECT * FROM orders WHERE membership_id = $1 AND payment_status = 'unpaid' FOR UPDATE`,
          [membership.id]
        );
        for (const pending of unpaid) {
          const pendingPay = await tx.one(
            `SELECT * FROM payments WHERE order_id = $1 AND status IN ('created','pending') FOR UPDATE`,
            [pending.id]
          );
          if (pendingPay) await closePayment(tx, pending, null, pendingPay, "cancelled", requestId);
          else {
            await membershipDb.releaseNoodles(tx, pending, insertOutbox, requestId, id);
            await releaseReservations(tx, pending.id);
            await tx.query(
              `UPDATE orders SET payment_status = 'closed', fulfillment_status = 'cancelled',
                updated_at = now() WHERE id = $1`,
              [pending.id]
            );
          }
        }
        await tx.query(
          `UPDATE memberships SET status = 'refund_pending', updated_at = now(), version = version + 1 WHERE id = $1`,
          [membership.id]
        );
        await tx.query(
          `UPDATE membership_purchases SET payment_status = 'refund_pending', membership_status = 'refund_pending',
            updated_at = now(), version = version + 1 WHERE id = $1`,
          [purchase.id]
        );
        amountFen = purchase.price_fen;
      } else {
        const kitchens = await tx.many(
          "SELECT kitchen_status FROM merchant_orders WHERE order_id = $1",
          [order.id]
        );
        review = kitchens.some(row => ["accepted", "preparing", "ready"].includes(row.kitchen_status));
        if (!review) {
          await membershipDb.releaseNoodles(tx, order, insertOutbox, requestId, id);
          await tx.query(
            `UPDATE merchant_orders SET kitchen_status = 'cancelled', updated_at = now()
             WHERE order_id = $1 AND kitchen_status <> 'ready'`,
            [order.id]
          );
          await tx.query(
            `UPDATE orders SET fulfillment_status = 'cancelled', updated_at = now() WHERE id = $1`,
            [order.id]
          );
        }
        await tx.query(
          `UPDATE orders SET payment_status = 'refund_pending', updated_at = now(), version = version + 1 WHERE id = $1`,
          [order.id]
        );
        amountFen = order.total_fen;
      }

      const refundId = id("rf");
      const status = review ? "pending_review" : "refund_pending";
      await tx.query(
        `INSERT INTO refunds (id, refund_no, order_id, membership_purchase_id, payment_id, amount_fen,
          reason, channel, status, mock)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE)`,
        [refundId, "R" + crypto.randomBytes(7).toString("hex").toUpperCase(),
          standalone ? null : order.id, standalone ? purchase.id : null,
          payment.id, amountFen, reason || "顾客申请售后", payment.channel, status]
      );
      await insertOutbox(tx, {
        eventType: "refund.updated",
        aggregateType: "refund",
        aggregateId: refundId,
        aggregateVersion: 1,
        requestId,
        data: {
          refundId,
          paymentId: payment.id,
          orderId: standalone ? null : order.id,
          membershipPurchaseId: standalone ? purchase.id : null,
          amountFen,
          status,
          review,
          mock: true
        }
      });
      const data = {
        refundId, paymentId: payment.id,
        orderId: standalone ? null : order.id,
        membershipPurchaseId: standalone ? purchase.id : null,
        amountFen, status, review, mock: true
      };
      const body = envelope("OK", "成功", data, requestId);
      await finishIdempotency(tx, userId, idempotencyKey, 200, body);
      return { status: 200, body };
    });
  }

  async function approve({ refundId, actorId, reason, idempotencyKey, requestHash, requestId }) {
    if (!idempotencyKey) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    return withExpiry(async tx => {
      const replay = await beginIdempotency(tx, actorId, idempotencyKey, requestHash);
      if (replay) return replay;
      const refund = await tx.one("SELECT * FROM refunds WHERE id = $1 FOR UPDATE", [refundId]);
      if (!refund) fail("NOT_FOUND", "退款单不存在", 404);
      if (refund.status === "succeeded") {
        const body = envelope("OK", "成功", {
          refundId: refund.id, status: refund.status, amountFen: refund.amount_fen, mock: true
        }, requestId);
        await finishIdempotency(tx, actorId, idempotencyKey, 200, body);
        return { status: 200, body };
      }
      if (refund.status === "pending_review" && (typeof reason !== "string" || !reason.trim())) {
        fail("VALIDATION_ERROR", "人工审核须注明原因", 400);
      }
      const payment = await tx.one("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [refund.payment_id]);
      const refunded = await tx.one(
        `SELECT COALESCE(sum(amount_fen), 0)::int AS n FROM refunds
         WHERE payment_id = $1 AND status = 'succeeded'`,
        [payment.id]
      );
      if (refunded.n + refund.amount_fen > payment.amount_fen) {
        fail("ORDER_STATE_CONFLICT", "超过原实付金额");
      }

      if (refund.membership_purchase_id) {
        const purchase = await tx.one(
          "SELECT * FROM membership_purchases WHERE id = $1 FOR UPDATE",
          [refund.membership_purchase_id]
        );
        const membership = await tx.one(
          "SELECT * FROM memberships WHERE purchase_id = $1 FOR UPDATE",
          [purchase.id]
        );
        const balance = membership ? await membershipDb.ledgerBalance(tx, membership.id) : { reserved: 0 };
        if (balance.reserved) fail("ORDER_STATE_CONFLICT", "请先核实在途泡面服务");
        if (membership) {
          await membershipDb.expireRemaining(tx, membership, insertOutbox, requestId, id, "revoke");
          await tx.query(
            `UPDATE memberships SET status = 'refunded', updated_at = now(), version = version + 1 WHERE id = $1`,
            [membership.id]
          );
        }
        await tx.query(
          `UPDATE membership_purchases SET payment_status = 'refunded', membership_status = 'refunded',
            updated_at = now(), version = version + 1 WHERE id = $1`,
          [purchase.id]
        );
      } else if (refund.order_id) {
        const order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [refund.order_id]);
        await membershipDb.releaseNoodles(tx, order, insertOutbox, requestId, id);
        await tx.query(
          `UPDATE orders SET payment_status = 'refunded', fulfillment_status = CASE
             WHEN fulfillment_status = 'delivered' THEN fulfillment_status ELSE 'cancelled' END,
            updated_at = now(), version = version + 1 WHERE id = $1`,
          [order.id]
        );
      }

      await tx.query(
        `UPDATE refunds SET status = 'succeeded', updated_at = now(), version = version + 1 WHERE id = $1`,
        [refund.id]
      );
      await insertOutbox(tx, {
        eventType: "refund.updated",
        aggregateType: "refund",
        aggregateId: refund.id,
        aggregateVersion: 2,
        requestId,
        data: {
          refundId: refund.id,
          paymentId: payment.id,
          orderId: refund.order_id,
          membershipPurchaseId: refund.membership_purchase_id,
          amountFen: refund.amount_fen,
          status: "succeeded",
          review: refund.status === "pending_review",
          mock: true
        }
      });
      const body = envelope("OK", "成功", {
        refundId: refund.id,
        paymentId: payment.id,
        orderId: refund.order_id,
        membershipPurchaseId: refund.membership_purchase_id,
        amountFen: refund.amount_fen,
        status: "succeeded",
        mock: true
      }, requestId);
      await finishIdempotency(tx, actorId, idempotencyKey, 200, body);
      return { status: 200, body };
    });
  }

  async function merchantReady({ merchantId, merchantOrderId, idempotencyKey, requestHash, requestId }) {
    if (!idempotencyKey) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    return withExpiry(async tx => {
      const replay = await beginIdempotency(tx, merchantId, idempotencyKey, requestHash);
      if (replay) return replay;
      const row = await tx.one("SELECT * FROM merchant_orders WHERE id = $1 FOR UPDATE", [merchantOrderId]);
      if (!row) return null;
      if (row.merchant_id !== merchantId) fail("FORBIDDEN", "不能操作其他商家订单", 403);
      if (row.kitchen_status !== "accepted" && row.kitchen_status !== "preparing") {
        fail("ORDER_STATE_CONFLICT", "当前状态不可出餐");
      }
      const order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [row.order_id]);
      await membershipDb.consumeNoodles(tx, order, insertOutbox, requestId, id);
      const updated = await tx.one(
        `UPDATE merchant_orders SET kitchen_status = 'ready', ready_at = now(),
          updated_at = now(), version = version + 1 WHERE id = $1 RETURNING *`,
        [row.id]
      );
      await insertOutbox(tx, {
        eventType: "merchant.ready",
        aggregateType: "merchant_order",
        aggregateId: row.id,
        aggregateVersion: updated.version,
        merchantId,
        requestId,
        data: { merchantOrderId: row.id, kitchenStatus: "ready" }
      });
      const body = envelope("OK", "成功", {
        merchantOrderId: row.id, kitchenStatus: "ready"
      }, requestId);
      await finishIdempotency(tx, merchantId, idempotencyKey, 200, body);
      return { status: 200, body };
    });
  }

  async function activateFixture({ userId, channel, requestId }) {
    const created = await purchase({
      userId,
      body: { channel, agreed: true },
      idempotencyKey: "fixture-purchase-" + channel + "-" + Date.now() + "-" + Math.random(),
      requestHash: sha256("fixture-purchase-" + channel + "-" + Math.random()),
      requestId
    });
    const purchaseId = created.body.data.purchaseId;
    const paid = await preparePayment({
      userId,
      purchaseId,
      payChannel: "wechat_mock",
      idempotencyKey: "fixture-pay-" + purchaseId,
      requestHash: sha256("fixture-pay-" + purchaseId),
      requestId
    });
    const settled = await simulate({
      userId, paymentId: paid.body.data.paymentId, result: "succeeded", requestId
    });
    return { status: 200, body: envelope("OK", "成功", settled.body.data.membership, requestId) };
  }

  async function loadOrder(orderId) {
    const order = await db.one("SELECT * FROM orders WHERE id = $1", [orderId]);
    if (!order) return null;
    const items = await db.many("SELECT * FROM order_items WHERE order_id = $1 ORDER BY created_at, id", [orderId]);
    const merchantOrders = await db.many(
      "SELECT * FROM merchant_orders WHERE order_id = $1 ORDER BY created_at, id",
      [orderId]
    );
    const payment = await db.one(
      `SELECT * FROM payments WHERE order_id = $1
       ORDER BY (status = 'succeeded') DESC, created_at DESC LIMIT 1`,
      [orderId]
    );
    const purchase = await db.one("SELECT * FROM membership_purchases WHERE order_id = $1", [orderId]);
    const quote = order.quote_id ? await db.one("SELECT pass_fen FROM quotes WHERE id = $1", [order.quote_id]) : null;
    return { order, items, merchantOrders, payment, purchase, quote };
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
    const { order, items, merchantOrders, payment, purchase, quote } = record;
    const canSeePickup = auth.role === "merchant" || auth.role === "admin";
    const passFen = quote ? quote.pass_fen : (purchase ? purchase.price_fen : 0);
    return {
      orderId: order.id,
      orderNo: order.order_no,
      channel: order.channel,
      paymentStatus: order.payment_status,
      fulfillmentStatus: order.fulfillment_status,
      subtotalFen: order.subtotal_fen,
      discountFen: order.discount_fen,
      deliveryFeeFen: order.delivery_fee_fen,
      noodleServiceFeeFen: order.noodle_service_fee_fen,
      totalFen: order.total_fen + passFen,
      goodsTotalFen: order.total_fen,
      passFen,
      membershipPurchaseId: purchase ? purchase.id : null,
      paymentId: payment ? payment.id : null,
      noodleFreeQty: items.reduce((sum, row) => sum + row.noodle_free_qty, 0),
      noodlePaidQty: items.reduce((sum, row) => sum + row.noodle_paid_qty, 0),
      memberActive: order.member_active_snapshot,
      items: items.map(itemView),
      merchantOrders: merchantOrders.map(row => ({
        merchantOrderId: row.id,
        merchantId: row.merchant_id,
        kitchenStatus: row.kitchen_status,
        pickupCode: canSeePickup ? row.pickup_code : undefined
      })),
      deliveryTaskId: null,
      deliveryStatus: null
    };
  }

  function merchantOrderView(row, items) {
    return {
      merchantOrderId: row.id,
      orderId: row.order_id,
      merchantId: row.merchant_id,
      channel: row.channel,
      pickupCode: row.pickup_code,
      kitchenStatus: row.kitchen_status,
      acceptMode: row.accept_mode_snapshot,
      acceptRuleVersion: row.accept_rule_version,
      items: items.map(itemView),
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
      return merchantOrderView(mine, items);
    }
    if (auth.role === "runner") fail("FORBIDDEN", "未领取该任务", 403);
    return publicOrder(record, auth);
  }

  async function listOrdersForCustomer(userId, auth) {
    const rows = await db.many(
      "SELECT id FROM orders WHERE customer_id = $1 ORDER BY created_at DESC, id DESC",
      [userId]
    );
    const items = [];
    for (const row of rows) {
      const record = await loadOrder(row.id);
      if (record) items.push(publicOrder(record, auth));
    }
    return { items };
  }

  async function listOrdersForAdmin(auth) {
    const rows = await db.many("SELECT id FROM orders ORDER BY created_at DESC, id DESC");
    const items = [];
    for (const row of rows) {
      const record = await loadOrder(row.id);
      if (record) items.push(publicOrder(record, auth));
    }
    return { items };
  }

  async function listMerchantOrders(merchantId) {
    const rows = await db.many(
      `SELECT * FROM merchant_orders WHERE merchant_id = $1
       ORDER BY created_at DESC, id DESC`,
      [merchantId]
    );
    const items = [];
    for (const row of rows) {
      const rowItems = await db.many(
        "SELECT * FROM order_items WHERE merchant_order_id = $1 ORDER BY created_at, id",
        [row.id]
      );
      items.push({
        merchantOrderId: row.id,
        orderId: row.order_id,
        kitchenStatus: row.kitchen_status,
        pickupCode: row.pickup_code,
        acceptMode: row.accept_mode_snapshot,
        items: rowItems.map(itemView)
      });
    }
    return { items };
  }

  function eventEnvelope(row) {
    const event = {
      eventId: row.event_id,
      eventType: row.event_type,
      schemaVersion: row.schema_version,
      occurredAt: iso(row.created_at),
      aggregateType: row.aggregate_type,
      aggregateId: row.aggregate_id,
      aggregateVersion: row.aggregate_version,
      requestId: row.request_id,
      dedupeKey: row.dedupe_key,
      data: row.payload
    };
    if (row.merchant_id) event.merchantId = row.merchant_id;
    return event;
  }

  function outboxScope(auth) {
    if (auth.role === "admin") return { clause: "TRUE", params: [] };
    if (auth.role === "merchant") {
      return { clause: "oe.merchant_id = $1", params: [auth.merchantId] };
    }
    return {
      clause: `oe.event_type LIKE 'delivery.%' AND (
        oe.event_type = 'delivery.task_opened'
        OR EXISTS (
          SELECT 1 FROM delivery_tasks dt
          WHERE dt.id = oe.payload->>'taskId' AND dt.runner_id = $1
        )
      )`,
      params: [auth.runnerId]
    };
  }

  async function listOutboxEvents(auth, options = {}) {
    const afterEventId = options.afterEventId || null;
    const pageSize = options.pageSize || 20;
    const scope = outboxScope(auth);
    let cursor = options.afterCursor || null;
    if (afterEventId && !cursor) {
      const row = await db.one(
        `SELECT oe.created_at, oe.event_id
         FROM outbox_events oe
         WHERE ${scope.clause} AND oe.event_id = $${scope.params.length + 1}`,
        [...scope.params, afterEventId]
      );
      if (row) {
        cursor = {
          occurredAt: iso(row.created_at),
          eventId: row.event_id,
          fromDatabase: true
        };
      }
    }
    const params = [...scope.params];
    const conditions = [scope.clause];
    if (cursor && cursor.fromDatabase) {
      params.push(cursor.eventId);
      conditions.push(`(oe.created_at, oe.event_id) > (
        SELECT c.created_at, c.event_id FROM outbox_events c WHERE c.event_id = $${params.length}
      )`);
    } else if (cursor) {
      params.push(cursor.occurredAt, cursor.eventId);
      conditions.push(`(oe.created_at, oe.event_id) > ($${params.length - 1}, $${params.length})`);
    }
    params.push(pageSize);
    const rows = await db.many(
      `SELECT oe.* FROM outbox_events oe
       WHERE ${conditions.join(" AND ")}
       ORDER BY oe.created_at, oe.event_id
       LIMIT $${params.length}`,
      params
    );
    return {
      items: rows.map(eventEnvelope),
      cursorFound: !!cursor,
      cursor
    };
  }

  async function hasMerchantOrder(merchantOrderId) {
    const row = await db.one("SELECT id FROM merchant_orders WHERE id = $1", [merchantOrderId]);
    return !!row;
  }

  return {
    init,
    quote,
    me,
    purchase,
    history,
    createOrder,
    preparePayment,
    simulate,
    callback,
    refundTarget,
    approve,
    merchantReady,
    activateFixture,
    getOrder,
    listOrdersForCustomer,
    listOrdersForAdmin,
    listMerchantOrders,
    listOutboxEvents,
    loadOrder,
    hasMerchantOrder
  };
}

module.exports = { createOrderPersistence, receiptFor, verifyReceipt };
