"use strict";

const crypto = require("node:crypto");
const { loadCatalog } = require("../mock/lib/catalog");
const { calculate, fail } = require("../mock/lib/quote");
const { signature } = require("../mock/lib/commerce");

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

  async function createOrder(input) {
    const {
      userId, quoteId, quote, remark, membership,
      idempotencyKey, requestHash, requestId
    } = input;
    if (!idempotencyKey) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    if (!quote || quote.pricing.userId !== userId) fail("NOT_FOUND", "报价不存在", 404);

    const result = await db.withTransaction(async tx => {
      const replay = await beginIdempotency(tx, userId, idempotencyKey, requestHash);
      if (replay) return replay;

      if (Date.parse(quote.expiresAt) <= Date.now()) fail("QUOTE_EXPIRED", "报价已过期，请重新确认");
      if (quote.orderId) fail("ORDER_STATE_CONFLICT", "该报价已提交");

      const member = membership && membership.membershipId
        ? { membershipId: membership.membershipId, channel: quote.input.channel }
        : null;
      const available = membership ? membership.remainingFreeUses : 0;
      const fresh = calculate(pricingState, userId, { ...quote.input, preview: true }, member, available);
      if (fresh.noodleFreeQty !== quote.pricing.noodleFreeQty) {
        fail("ENTITLEMENT_CHANGED", "泡面额度变化，请重新确认");
      }
      if (JSON.stringify(fresh) !== JSON.stringify(quote.pricing)) {
        fail("QUOTE_CHANGED", "报价已变更，请重新确认");
      }
      if (!fresh.eligible) fail("MIN_SUBTOTAL_NOT_MET", "未达起送金额", 400);
      if (fresh.buyPass || fresh.passFen) {
        fail("ORDER_STATE_CONFLICT", "A02 普通订单不处理合购月卡", 409);
      }

      const orderId = id("ord");
      const orderNo = "H" + crypto.randomBytes(7).toString("hex").toUpperCase();
      const deliveryCode = String(crypto.randomInt(100000, 1000000));
      const expiresAt = quote.expiresAt;

      await tx.query(
        `INSERT INTO quotes (id, user_id, channel, address_id, coupon_id, subtotal_fen,
          discount_fen, delivery_fee_fen, noodle_service_fee_fen, total_fen,
          minimum_subtotal_fen, member_active, merchant_count, pricing_revision,
          noodle_qty, noodle_free_qty, noodle_paid_qty, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
        [quoteId, userId, fresh.channel, fresh.addressId, fresh.couponId || null,
          fresh.subtotalFen, fresh.discountFen, fresh.deliveryFeeFen,
          fresh.noodleServiceFeeFen, fresh.goodsTotalFen, fresh.minimumSubtotalFen,
          fresh.memberActive, fresh.merchantCount, fresh.pricingRevision, fresh.noodleQty,
          fresh.noodleFreeQty, fresh.noodlePaidQty, expiresAt]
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

      let membershipId = null;
      if (fresh.membershipId) {
        const stored = await tx.one("SELECT id FROM memberships WHERE id = $1", [fresh.membershipId]);
        membershipId = stored ? stored.id : null;
      }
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
          fresh.pricingRevision, membershipId, fresh.memberActive,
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

      const data = {
        orderId,
        membershipPurchaseId: undefined,
        paymentStatus: "unpaid",
        totalFen: fresh.totalFen,
        passFen: fresh.passFen,
        goodsTotalFen: fresh.goodsTotalFen
      };
      const body = envelope("OK", "成功", data, requestId);
      await finishIdempotency(tx, userId, idempotencyKey, 200, body);
      return { status: 200, body, replayed: false };
    });
    if (!result.replayed) quote.orderId = result.body.data.orderId;
    return result;
  }

  async function preparePayment(input) {
    const { userId, orderId, payChannel, idempotencyKey, requestHash, requestId } = input;
    if (!idempotencyKey) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
    if (!PAY_CHANNELS.has(payChannel)) fail("VALIDATION_ERROR", "仅支持模拟支付", 400);

    return db.withTransaction(async tx => {
      const replay = await beginIdempotency(tx, userId, idempotencyKey, requestHash);
      if (replay) return replay;

      const order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
      if (!order || order.customer_id !== userId) fail("NOT_FOUND", "订单不存在", 404);
      if (order.payment_status !== "unpaid") fail("ORDER_STATE_CONFLICT", "订单不可支付");

      let payment = await tx.one(
        `SELECT * FROM payments
         WHERE order_id = $1 AND status IN ('created', 'pending', 'succeeded')
         FOR UPDATE`,
        [orderId]
      );
      if (payment && payment.channel !== payChannel) {
        fail("PAYMENT_PENDING", "请先结束上一笔模拟付款");
      }
      if (!payment) {
        const paymentId = id("pay");
        const paymentNo = "PAY" + crypto.randomBytes(7).toString("hex").toUpperCase();
        const channelTradeNo = id("trade");
        payment = await tx.one(
          `INSERT INTO payments (id, payment_no, order_id, membership_purchase_id, channel,
            channel_trade_no, amount_fen, currency, status, mock)
           VALUES ($1, $2, $3, NULL, $4, $5, $6, 'CNY', 'pending', TRUE)
           RETURNING *`,
          [paymentId, paymentNo, orderId, payChannel, channelTradeNo, order.total_fen]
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

  async function closePayment(tx, order, payment, result) {
    const paymentStatus = result === "failed" ? "failed" : "closed";
    await tx.query(
      `UPDATE payments SET status = $2, updated_at = now(), version = version + 1
       WHERE id = $1`,
      [payment.id, paymentStatus]
    );
    if (order && order.payment_status === "unpaid") {
      await tx.query(
        `UPDATE orders SET payment_status = 'closed', fulfillment_status = 'cancelled',
          updated_at = now(), version = version + 1 WHERE id = $1`,
        [order.id]
      );
      await releaseReservations(tx, order.id);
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

  async function recordPaymentException(tx, order, payment, receipt, result, requestId) {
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
      `INSERT INTO refunds (id, refund_no, order_id, membership_purchase_id, amount_fen,
        reason, channel, status, mock)
       VALUES ($1, $2, $3, NULL, $4, $5, $6, 'refund_pending', TRUE)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [refundId, "R" + sha256(payment.id + ":" + receipt.channelTradeNo).toUpperCase().slice(0, 24),
        order.id, payment.amount_fen, reason, payment.channel]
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
          orderId: order.id,
          membershipPurchaseId: null,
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
    verifyReceipt(receipt);
    const head = await db.one("SELECT order_id FROM payments WHERE id = $1", [receipt.paymentId]);
    if (!head) fail("NOT_FOUND", "支付单不存在", 404);
    if (!head.order_id) fail("ORDER_STATE_CONFLICT", "A02 仅处理普通订单支付");

    return db.withTransaction(async tx => {
      const order = await tx.one("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [head.order_id]);
      const payment = await tx.one("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [receipt.paymentId]);
      if (!order || !payment) fail("NOT_FOUND", "支付单不存在", 404);
      const commonMatch = receipt.mock === true && receipt.currency === "CNY"
        && receipt.channel === channel && payment.channel === channel
        && normalizeNullable(receipt.orderId) === payment.order_id
        && normalizeNullable(receipt.membershipPurchaseId) === payment.membership_purchase_id
        && typeof receipt.channelTradeNo === "string";
      if (!commonMatch) fail("ORDER_STATE_CONFLICT", "交易信息不匹配");
      if (receipt.amountFen !== payment.amount_fen || payment.amount_fen !== order.total_fen) {
        fail("PAYMENT_AMOUNT_MISMATCH", "回调金额不符");
      }
      const tradeMatches = receipt.channelTradeNo === payment.channel_trade_no;
      const base = {
        paymentId: payment.id,
        orderId: order.id,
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
          tx, order, payment, receipt, "duplicate", requestId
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
        if (payment.status === "pending") await closePayment(tx, order, payment, receipt.result);
        return { status: 200, body: envelope("OK", "成功", {
          ...base, status: payment.status === "pending"
            ? (receipt.result === "failed" ? "failed" : "closed")
            : payment.status
        }, requestId) };
      }
      if (receipt.result !== "succeeded") fail("VALIDATION_ERROR", "模拟回调状态无效", 400);
      if (payment.status !== "pending" || order.payment_status !== "unpaid") {
        if ((payment.status === "failed" || payment.status === "closed")
          && (order.payment_status === "closed" || order.payment_status === "cancelled")) {
          const exception = await recordPaymentException(tx, order, payment, receipt, "late", requestId);
          return { status: 200, body: envelope("OK", "成功", {
            ...base, status: exception.status, duplicated: exception.duplicated,
            refundId: exception.refundId
          }, requestId) };
        }
        fail("ORDER_STATE_CONFLICT", "订单状态不可确认支付");
      }

      const paidAt = new Date();
      await tx.query(
        `UPDATE payments SET status = 'succeeded', paid_at = $2, updated_at = now(),
          version = version + 1 WHERE id = $1`,
        [payment.id, paidAt]
      );
      const updatedOrder = await tx.one(
        `UPDATE orders SET payment_status = 'paid', fulfillment_status = 'paid',
          paid_at = $2, updated_at = now(), version = version + 1
         WHERE id = $1 RETURNING *`,
        [order.id, paidAt]
      );
      await confirmReservations(tx, order.id);
      const paymentEvent = {
        paymentId: payment.id,
        orderId: order.id,
        amountFen: payment.amount_fen,
        channel: order.channel,
        payChannel: payment.channel,
        goodsTotalFen: order.total_fen,
        passFen: 0,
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
      return { status: 200, body: envelope("OK", "成功", {
        ...base, status: "succeeded", duplicated: false
      }, requestId) };
    });
  }

  async function simulate({ userId, paymentId, result, requestId }) {
    const payment = await db.one(
      `SELECT p.*, o.customer_id
       FROM payments p JOIN orders o ON o.id = p.order_id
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
    return { order, items, merchantOrders, payment };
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
      channel: order.channel,
      paymentStatus: order.payment_status,
      fulfillmentStatus: order.fulfillment_status,
      subtotalFen: order.subtotal_fen,
      discountFen: order.discount_fen,
      deliveryFeeFen: order.delivery_fee_fen,
      noodleServiceFeeFen: order.noodle_service_fee_fen,
      totalFen: order.total_fen,
      goodsTotalFen: order.total_fen,
      passFen: 0,
      membershipPurchaseId: null,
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
      // JS Date truncates PostgreSQL microseconds. Resolve the sort tuple in SQL
      // so the cursor row itself can never be returned after a timestamp round trip.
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

  return {
    init,
    createOrder,
    preparePayment,
    simulate,
    callback,
    getOrder,
    listOrdersForCustomer,
    listOrdersForAdmin,
    listMerchantOrders,
    listOutboxEvents,
    loadOrder
  };
}

module.exports = { createOrderPersistence, receiptFor, verifyReceipt };