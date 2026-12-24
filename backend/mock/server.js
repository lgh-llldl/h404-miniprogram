"use strict";

const http = require("http");
const crypto = require("crypto");
const { URL } = require("url");
const { loadCatalog } = require("./lib/catalog");

const PORT = Number(process.env.H404_MOCK_PORT || 18080);
const HOST = process.env.H404_MOCK_HOST || "127.0.0.1";

const PRICING = {
  hot_food: {
    minSubtotalFen: 1500,
    deliveryFeeFen: 100,
    memberMinSubtotalFen: 0,
    memberDeliveryFeeFen: 0,
    memberPriceFen: 399,
    memberDurationSeconds: 2592000,
    allowCrossMerchant: true,
    tripFeeFen: { 1: 150, 2: 260, 3: 330, 4: 400, 5: 450 }
  },
  convenience: {
    minSubtotalFen: 750,
    deliveryFeeFen: 50,
    memberMinSubtotalFen: 0,
    memberDeliveryFeeFen: 0,
    memberPriceFen: 399,
    memberDurationSeconds: 2592000,
    allowCrossMerchant: null,
    noodleFreeUsesPerPeriod: 5,
    noodleServiceFeeFen: 100,
    tripFeeFen: { 1: 120, 2: 200, 3: 270, 4: 320, 5: 350 }
  }
};

const CAPABILITIES = {
  liveMerchantFulfillment: false,
  liveMembershipBilling: false,
  livePayment: false,
  liveSettlement: false,
  autoVoiceCall: false,
  productionPublish: false,
  wechatMock: true,
  alipayMock: true,
  printerMock: true,
  notifyMock: true
};

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function id(prefix) {
  return prefix + "_" + crypto.randomBytes(6).toString("hex");
}

function hashText(text) {
  return crypto.createHash("sha256").update(String(text)).digest("hex");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createState() {
  const catalog = loadCatalog();
  const merchants = {};
  Object.keys(catalog.merchants).forEach((merchantId) => {
    merchants[merchantId] = Object.assign({
      businessStatus: "open",
      acceptModeVersion: 1,
      version: 1
    }, catalog.merchants[merchantId]);
  });
  return {
    catalog,
    merchants,
    quotes: new Map(),
    orders: new Map(),
    merchantOrders: new Map(),
    payments: new Map(),
    membershipPurchases: new Map(),
    memberships: new Map(),
    entitlements: new Map(),
    tasks: new Map(),
    trips: new Map(),
    refunds: new Map(),
    events: [],
    idempotency: new Map(),
    sseClients: new Set(),
    claimLock: Promise.resolve(),
    seq: 1
  };
}

let state = createState();

function nextSeq() {
  state.seq += 1;
  return state.seq;
}

function envelope(code, message, data, requestId) {
  return { code, message, data, requestId };
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function requestIdOf(req) {
  return req.headers["x-request-id"] || id("req");
}

function parseAuth(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (token === "mock-customer-usr_customer_demo") {
    return { role: "customer", userId: "usr_customer_demo", actorId: "usr_customer_demo" };
  }
  if (token.startsWith("mock-merchant-")) {
    const merchantId = token.slice("mock-merchant-".length);
    if (state.merchants[merchantId]) {
      return { role: "merchant", merchantId, actorId: merchantId, userId: "usr_" + merchantId };
    }
  }
  if (token === "mock-runner-run_demo_001" || token === "mock-runner-run_demo_002") {
    const runnerId = token.slice("mock-runner-".length);
    return { role: "runner", runnerId, actorId: runnerId, userId: "usr_" + runnerId };
  }
  if (token === "mock-admin-adm_demo") {
    return { role: "admin", actorId: "adm_demo", userId: "adm_demo" };
  }
  return null;
}

function requireAuth(req, res, requestId, roles) {
  const auth = parseAuth(req);
  if (!auth) {
    send(res, 401, envelope("UNAUTHORIZED", "未登录", null, requestId));
    return null;
  }
  if (roles && !roles.includes(auth.role)) {
    send(res, 403, envelope("FORBIDDEN", "无权限", null, requestId));
    return null;
  }
  return auth;
}

function emit(event) {
  const record = Object.assign({
    schemaVersion: 1,
    occurredAt: nowIso()
  }, event);
  if (!record.dedupeKey) {
    record.dedupeKey = record.eventType + ":" + record.aggregateId + ":" + record.aggregateVersion + ":default";
  }
  state.events.push(record);
  const frame = "id: " + record.eventId + "\nevent: " + record.eventType + "\ndata: " + JSON.stringify(record) + "\n\n";
  state.sseClients.forEach((client) => {
    try { client.write(frame); } catch (err) { state.sseClients.delete(client); }
  });
  return record;
}

function membershipOf(userId, channel) {
  for (const membership of state.memberships.values()) {
    if (membership.userId === userId && membership.channel === channel && membership.status === "active") {
      if (Date.parse(membership.startAt) <= Date.now() && Date.now() < Date.parse(membership.expiresAt)) {
        return membership;
      }
    }
  }
  return null;
}

function remainingNoodle(membership) {
  if (!membership || membership.channel !== "convenience") return 0;
  const ledger = state.entitlements.get(membership.membershipId) || { granted: 5, reserved: 0, consumed: 0 };
  return Math.max(0, ledger.granted - ledger.reserved - ledger.consumed);
}

function withIdempotency(req, auth, body, requestId, res, handler) {
  const key = req.headers["idempotency-key"];
  if (!key) {
    send(res, 400, envelope("VALIDATION_ERROR", "缺少 Idempotency-Key", null, requestId));
    return;
  }
  const actor = (auth && auth.actorId) || "anon";
  const mapKey = actor + ":" + key;
  const requestHash = hashText(JSON.stringify(body || {}));
  const existing = state.idempotency.get(mapKey);
  if (existing) {
    if (existing.requestHash !== requestHash) {
      send(res, 409, envelope("IDEMPOTENCY_CONFLICT", "同一幂等键对应不同请求", null, requestId));
      return;
    }
    send(res, existing.status, existing.body);
    return;
  }
  const result = handler();
  if (!result) return;
  state.idempotency.set(mapKey, { requestHash, status: result.status, body: result.body });
  send(res, result.status, result.body);
}

function publicOrder(order, auth) {
  const merchantOrders = [...state.merchantOrders.values()].filter((row) => row.orderId === order.orderId);
  const task = [...state.tasks.values()].find((row) => row.orderId === order.orderId && row.status !== "cancelled");
  const view = {
    orderId: order.orderId,
    orderNo: order.orderNo,
    channel: order.channel,
    paymentStatus: order.paymentStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    subtotalFen: order.subtotalFen,
    discountFen: order.discountFen,
    deliveryFeeFen: order.deliveryFeeFen,
    noodleServiceFeeFen: order.noodleServiceFeeFen,
    totalFen: order.totalFen,
    memberActive: order.memberActive,
    items: order.items,
    merchantOrders: merchantOrders.map((row) => ({
      merchantOrderId: row.merchantOrderId,
      merchantId: row.merchantId,
      kitchenStatus: row.kitchenStatus,
      pickupCode: auth && (auth.role === "merchant" || auth.role === "admin" || (auth.role === "runner" && task && task.runnerId === auth.runnerId))
        ? row.pickupCode
        : undefined
    })),
    deliveryTaskId: task ? task.taskId : null,
    deliveryStatus: task ? task.status : null
  };
  if (auth && auth.role === "customer" && auth.userId === order.customerId && order.paymentStatus === "paid") {
    view.deliveryCode = order.deliveryCode;
  }
  if (auth && auth.role === "runner" && task && task.runnerId === auth.runnerId) {
    view.address = { buildingHint: "1号楼", roomNo: "312", bedLabel: "上铺A" };
  }
  return view;
}

function maybeOpenDelivery(order, requestId) {
  const rows = [...state.merchantOrders.values()].filter((row) => row.orderId === order.orderId);
  if (!rows.length) return;
  if (rows.some((row) => row.kitchenStatus === "pending" || row.kitchenStatus === "rejected")) return;
  if ([...state.tasks.values()].some((task) => task.orderId === order.orderId && task.status !== "cancelled")) return;
  const task = {
    taskId: id("tsk"),
    orderId: order.orderId,
    channel: order.channel,
    campusId: "campus_demo",
    buildingHint: "1号楼",
    merchantCount: rows.length,
    status: "unassigned",
    runnerId: null,
    tripId: null,
    version: 1,
    items: rows.map((row) => ({
      itemId: id("dli"),
      merchantOrderId: row.merchantOrderId,
      pickupStatus: "pending",
      dropoffStatus: "pending"
    })),
    createdAt: nowIso()
  };
  state.tasks.set(task.taskId, task);
  emit({
    eventId: id("evt"),
    eventType: "delivery.task_opened",
    aggregateType: "delivery_task",
    aggregateId: task.taskId,
    aggregateVersion: task.version,
    requestId,
    data: {
      taskId: task.taskId,
      orderId: order.orderId,
      channel: order.channel,
      campusId: task.campusId,
      buildingHint: task.buildingHint,
      merchantCount: task.merchantCount,
      quotedRewardFen: PRICING[order.channel].tripFeeFen[1],
      tripOrderCount: 1
    }
  });
}

function acceptMerchantOrder(row, method, actorId, requestId) {
  if (row.kitchenStatus !== "pending") {
    return { ok: false, code: "ORDER_STATE_CONFLICT", message: "当前状态不可接单" };
  }
  row.kitchenStatus = "accepted";
  row.acceptMethod = method;
  row.acceptedBy = actorId;
  row.acceptedAt = nowIso();
  row.version += 1;
  emit({
    eventId: id("evt"),
    eventType: "merchant.accepted",
    aggregateType: "merchant_order",
    aggregateId: row.merchantOrderId,
    aggregateVersion: row.version,
    merchantId: row.merchantId,
    requestId,
    dedupeKey: "merchant.accepted:" + row.merchantOrderId + ":" + row.version + ":print",
    data: {
      merchantOrderId: row.merchantOrderId,
      orderId: row.orderId,
      merchantId: row.merchantId,
      channel: row.channel,
      kitchenStatus: row.kitchenStatus,
      acceptMode: row.acceptMode,
      pickupCode: row.pickupCode,
      ruleVersion: row.acceptRuleVersion
    }
  });
  emit({
    eventId: id("evt"),
    eventType: "print.requested",
    aggregateType: "merchant_order",
    aggregateId: row.merchantOrderId,
    aggregateVersion: row.version,
    merchantId: row.merchantId,
    requestId,
    dedupeKey: "print.requested:" + row.merchantOrderId + ":" + row.version + ":printer_mock",
    data: {
      merchantOrderId: row.merchantOrderId,
      merchantId: row.merchantId,
      pickupCode: row.pickupCode,
      reprint: false,
      mock: true
    }
  });
  const order = state.orders.get(row.orderId);
  if (order) {
    order.fulfillmentStatus = "preparing";
    maybeOpenDelivery(order, requestId);
  }
  return { ok: true, row };
}

function releasePaidOrder(order, payment, requestId) {
  if (order.paymentStatus === "paid") {
    return { duplicated: true };
  }
  order.paymentStatus = "paid";
  order.fulfillmentStatus = "paid";
  order.paidAt = nowIso();
  order.deliveryCode = String(100000 + (nextSeq() % 900000));
  order.version += 1;
  payment.status = "succeeded";
  payment.paidAt = order.paidAt;
  payment.channelTradeNo = payment.channelTradeNo || id("trade");

  emit({
    eventId: id("evt"),
    eventType: "payment.succeeded",
    aggregateType: "order",
    aggregateId: order.orderId,
    aggregateVersion: order.version,
    requestId,
    dedupeKey: "payment.succeeded:" + order.orderId + ":" + order.version + ":admin_notify",
    data: {
      orderId: order.orderId,
      channel: order.channel,
      payChannel: payment.channel,
      amountFen: payment.amountFen,
      mock: true
    }
  });

  const byMerchant = new Map();
  order.items.forEach((item) => {
    if (!byMerchant.has(item.merchantId)) byMerchant.set(item.merchantId, []);
    byMerchant.get(item.merchantId).push(item);
  });
  byMerchant.forEach((items, merchantId) => {
    const merchant = state.merchants[merchantId];
    const row = {
      merchantOrderId: id("mo"),
      orderId: order.orderId,
      merchantId,
      channel: order.channel,
      pickupCode: "P" + String(1000 + nextSeq()),
      kitchenStatus: "pending",
      acceptMode: merchant.acceptMode,
      acceptRuleVersion: merchant.acceptModeVersion,
      items,
      version: 1,
      createdAt: nowIso()
    };
    state.merchantOrders.set(row.merchantOrderId, row);
    emit({
      eventId: id("evt"),
      eventType: "merchant.order_created",
      aggregateType: "merchant_order",
      aggregateId: row.merchantOrderId,
      aggregateVersion: 1,
      merchantId,
      requestId,
      dedupeKey: "merchant.order_created:" + row.merchantOrderId + ":1:workbench",
      data: {
        merchantOrderId: row.merchantOrderId,
        orderId: order.orderId,
        merchantId,
        channel: order.channel,
        kitchenStatus: "pending",
        acceptMode: merchant.acceptMode,
        pickupCode: row.pickupCode,
        ruleVersion: merchant.acceptModeVersion
      }
    });
    if (merchant.acceptMode === "auto" && merchant.businessStatus === "open") {
      acceptMerchantOrder(row, "auto", "system", requestId);
    }
  });
  return { duplicated: false };
}

function activateMembership(purchase, payment, requestId) {
  if (purchase.paymentStatus === "paid") return { duplicated: true };
  const start = new Date();
  const expires = new Date(start.getTime() + 2592000 * 1000);
  purchase.paymentStatus = "paid";
  purchase.membershipStatus = "active";
  purchase.paidAt = start.toISOString().replace(/\.\d{3}Z$/, "Z");
  payment.status = "succeeded";
  payment.paidAt = purchase.paidAt;
  const membership = {
    membershipId: id("mem"),
    userId: purchase.userId,
    channel: purchase.channel,
    purchaseId: purchase.purchaseId,
    status: "active",
    startAt: purchase.paidAt,
    expiresAt: expires.toISOString().replace(/\.\d{3}Z$/, "Z"),
    version: 1
  };
  state.memberships.set(membership.membershipId, membership);
  if (purchase.channel === "convenience") {
    state.entitlements.set(membership.membershipId, { granted: 5, reserved: 0, consumed: 0 });
    emit({
      eventId: id("evt"),
      eventType: "entitlement.updated",
      aggregateType: "membership",
      aggregateId: membership.membershipId,
      aggregateVersion: 1,
      requestId,
      data: { membershipId: membership.membershipId, userId: membership.userId, remainingFreeUses: 5, action: "grant" }
    });
  }
  emit({
    eventId: id("evt"),
    eventType: "payment.succeeded",
    aggregateType: "membership_purchase",
    aggregateId: purchase.purchaseId,
    aggregateVersion: 2,
    requestId,
    data: {
      membershipPurchaseId: purchase.purchaseId,
      channel: purchase.channel,
      payChannel: payment.channel,
      amountFen: 399,
      mock: true
    }
  });
  emit({
    eventId: id("evt"),
    eventType: "membership.activated",
    aggregateType: "membership",
    aggregateId: membership.membershipId,
    aggregateVersion: 1,
    requestId,
    dedupeKey: "membership.activated:" + membership.membershipId + ":1:admin_notify",
    data: {
      membershipId: membership.membershipId,
      userId: membership.userId,
      channel: membership.channel,
      startAt: membership.startAt,
      expiresAt: membership.expiresAt,
      priceFen: 399,
      mock: true
    }
  });
  return { duplicated: false, membership };
}

function quoteFromBody(auth, body, requestId) {
  const channel = body.channel;
  if (channel !== "hot_food" && channel !== "convenience") {
    return { status: 400, body: envelope("CHANNEL_MISMATCH", "业务频道无效", null, requestId) };
  }
  if (!Array.isArray(body.items) || !body.items.length) {
    return { status: 400, body: envelope("VALIDATION_ERROR", "商品不能为空", null, requestId) };
  }
  if (body.addressId !== "addr_demo_001") {
    return { status: 400, body: envelope("VALIDATION_ERROR", "地址无效", null, requestId) };
  }
  const pricing = PRICING[channel];
  const member = membershipOf(auth.userId, channel);
  const lines = [];
  const merchants = new Set();
  let subtotalFen = 0;
  for (const item of body.items) {
    const sku = state.catalog.byId.get(item.skuId);
    const quantity = Number(item.quantity);
    if (!sku || sku.status !== "on_sale" || !Number.isInteger(quantity) || quantity < 1) {
      return { status: 400, body: envelope("OUT_OF_STOCK", "商品不可购买", { skuId: item.skuId }, requestId) };
    }
    if (sku.channel !== channel) {
      return { status: 400, body: envelope("CHANNEL_MISMATCH", "热食与小卖部须分开结算", { skuId: item.skuId }, requestId) };
    }
    const merchant = state.merchants[sku.merchantId];
    if (!merchant || merchant.businessStatus !== "open") {
      return { status: 400, body: envelope("MERCHANT_CLOSED", "门店暂停接单", { merchantId: sku.merchantId }, requestId) };
    }
    merchants.add(sku.merchantId);
    const lineSubtotalFen = sku.salePriceFen * quantity;
    subtotalFen += lineSubtotalFen;
    lines.push({
      skuId: sku.skuId,
      merchantId: sku.merchantId,
      name: sku.name,
      quantity,
      unitPriceFen: sku.salePriceFen,
      lineSubtotalFen
    });
  }
  if (channel === "convenience" && merchants.size > 1) {
    return { status: 400, body: envelope("CHANNEL_MISMATCH", "小卖部跨店尚未确认，测试环境按单店处理", null, requestId) };
  }
  if (channel === "hot_food" && merchants.size > 1 && pricing.allowCrossMerchant !== true) {
    return { status: 400, body: envelope("VALIDATION_ERROR", "当前配置不允许热食跨店", null, requestId) };
  }
  const minimumSubtotalFen = member ? pricing.memberMinSubtotalFen : pricing.minSubtotalFen;
  if (subtotalFen < minimumSubtotalFen) {
    return {
      status: 400,
      body: envelope("MIN_SUBTOTAL_NOT_MET", "未达起送金额", {
        subtotalFen,
        minimumSubtotalFen,
        shortfallFen: minimumSubtotalFen - subtotalFen
      }, requestId)
    };
  }
  let discountFen = 0;
  if (body.couponId === "c2") discountFen = Math.min(200, subtotalFen);
  const deliveryFeeFen = member ? pricing.memberDeliveryFeeFen : pricing.deliveryFeeFen;
  const noodleQty = channel === "convenience" ? Number(body.noodleQty || 0) : 0;
  if (!Number.isInteger(noodleQty) || noodleQty < 0) {
    return { status: 400, body: envelope("VALIDATION_ERROR", "泡面服务数量无效", null, requestId) };
  }
  const freeLeft = member ? remainingNoodle(member) : 0;
  const noodleFreeQty = Math.min(noodleQty, freeLeft);
  const noodlePaidQty = noodleQty - noodleFreeQty;
  const noodleServiceFeeFen = noodlePaidQty * (pricing.noodleServiceFeeFen || 0);
  const totalFen = subtotalFen - discountFen + deliveryFeeFen + noodleServiceFeeFen;
  const quote = {
    quoteId: id("q"),
    userId: auth.userId,
    channel,
    addressId: body.addressId,
    couponId: body.couponId || null,
    items: lines,
    subtotalFen,
    discountFen,
    deliveryFeeFen,
    noodleQty,
    noodleFreeQty,
    noodlePaidQty,
    noodleServiceFeeFen,
    totalFen,
    minimumSubtotalFen,
    memberActive: !!member,
    membershipId: member ? member.membershipId : null,
    merchantCount: merchants.size,
    pricingRevision: 1,
    expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z")
  };
  state.quotes.set(quote.quoteId, quote);
  return {
    status: 200,
    body: envelope("OK", "成功", {
      quoteId: quote.quoteId,
      channel: quote.channel,
      subtotalFen: quote.subtotalFen,
      discountFen: quote.discountFen,
      deliveryFeeFen: quote.deliveryFeeFen,
      noodleServiceFeeFen: quote.noodleServiceFeeFen,
      noodleFreeQty: quote.noodleFreeQty,
      noodlePaidQty: quote.noodlePaidQty,
      totalFen: quote.totalFen,
      minimumSubtotalFen: quote.minimumSubtotalFen,
      memberActive: quote.memberActive,
      merchantCount: quote.merchantCount,
      pricingRevision: quote.pricingRevision,
      expiresAt: quote.expiresAt
    }, requestId)
  };
}

function claimTasks(auth, taskIds, tripId, requestId) {
  if (!Array.isArray(taskIds) || !taskIds.length) {
    return { status: 400, body: envelope("VALIDATION_ERROR", "taskIds 不能为空", null, requestId) };
  }
  if (taskIds.length > 5) {
    return { status: 409, body: envelope("DELIVERY_CAPACITY_EXCEEDED", "每趟最多 5 个顾客主订单", null, requestId) };
  }
  const tasks = taskIds.map((taskId) => state.tasks.get(taskId));
  if (tasks.some((task) => !task)) {
    return { status: 404, body: envelope("NOT_FOUND", "配送任务不存在", null, requestId) };
  }
  const channel = tasks[0].channel;
  if (tasks.some((task) => task.channel !== channel)) {
    return { status: 409, body: envelope("DELIVERY_CHANNEL_MISMATCH", "禁止混合热食与小卖部", null, requestId) };
  }
  if (tasks.some((task) => task.status !== "unassigned")) {
    return { status: 409, body: envelope("DELIVERY_ALREADY_CLAIMED", "该配送任务已被接走", null, requestId) };
  }
  let trip = tripId ? state.trips.get(tripId) : null;
  if (trip) {
    if (trip.runnerId !== auth.runnerId) {
      return { status: 403, body: envelope("FORBIDDEN", "不能操作他人行程", null, requestId) };
    }
    if (trip.channel !== channel) {
      return { status: 409, body: envelope("DELIVERY_CHANNEL_MISMATCH", "禁止混合热食与小卖部", null, requestId) };
    }
    if (trip.orderCount + tasks.length > 5) {
      return { status: 409, body: envelope("DELIVERY_CAPACITY_EXCEEDED", "每趟最多 5 个顾客主订单", null, requestId) };
    }
  } else {
    trip = {
      tripId: id("trp"),
      runnerId: auth.runnerId,
      channel,
      orderCount: 0,
      rewardFen: 0,
      status: "open",
      version: 1
    };
    state.trips.set(trip.tripId, trip);
  }
  tasks.forEach((task) => {
    task.status = "assigned";
    task.runnerId = auth.runnerId;
    task.tripId = trip.tripId;
    task.claimedAt = nowIso();
    task.version += 1;
  });
  trip.orderCount += tasks.length;
  trip.rewardFen = PRICING[channel].tripFeeFen[trip.orderCount];
  trip.version += 1;
  tasks.forEach((task) => {
    emit({
      eventId: id("evt"),
      eventType: "delivery.claimed",
      aggregateType: "delivery_task",
      aggregateId: task.taskId,
      aggregateVersion: task.version,
      requestId,
      data: {
        taskId: task.taskId,
        orderId: task.orderId,
        channel: task.channel,
        runnerId: auth.runnerId,
        tripId: trip.tripId,
        tripOrderCount: trip.orderCount,
        rewardFen: trip.rewardFen
      }
    });
  });
  return {
    status: 200,
    body: envelope("OK", "成功", {
      tripId: trip.tripId,
      channel,
      orderCount: trip.orderCount,
      rewardFen: trip.rewardFen,
      taskIds: tasks.map((task) => task.taskId)
    }, requestId)
  };
}

function withClaimLock(fn) {
  const run = state.claimLock.then(fn, fn);
  state.claimLock = run.then(() => undefined, () => undefined);
  return run;
}

async function handle(req, res) {
  const requestId = requestIdOf(req);
  const url = new URL(req.url, "http://" + (req.headers.host || "127.0.0.1"));
  const path = url.pathname;
  const method = req.method || "GET";

  if (method === "GET" && path === "/api/v1/health") {
    return send(res, 200, envelope("OK", "成功", { status: "ok", mock: true }, requestId));
  }
  if (method === "GET" && path === "/api/v1/meta/capabilities") {
    return send(res, 200, envelope("OK", "成功", CAPABILITIES, requestId));
  }
  if (method === "POST" && path === "/api/v1/mock/reset") {
    state.sseClients.forEach((client) => { try { client.end(); } catch (err) {} });
    state = createState();
    return send(res, 200, envelope("OK", "成功", { reset: true }, requestId));
  }

  let body = {};
  if (method !== "GET" && method !== "HEAD") {
    try {
      body = await readBody(req);
    } catch (err) {
      return send(res, 400, envelope("VALIDATION_ERROR", "JSON 无法解析", null, requestId));
    }
  }

  if (method === "POST" && path === "/api/v1/auth/wechat") {
    if (!body.code) return send(res, 400, envelope("VALIDATION_ERROR", "缺少 code", null, requestId));
    return send(res, 200, envelope("OK", "成功", {
      token: "mock-customer-usr_customer_demo",
      role: "customer",
      userId: "usr_customer_demo",
      addressId: "addr_demo_001",
      mock: true
    }, requestId));
  }

  if (method === "POST" && path === "/api/v1/auth/workbench") {
    const role = body.role;
    const actorId = body.actorId;
    if (role === "merchant" && state.merchants[actorId]) {
      return send(res, 200, envelope("OK", "成功", { token: "mock-merchant-" + actorId, role, actorId, mock: true }, requestId));
    }
    if (role === "runner" && (actorId === "run_demo_001" || actorId === "run_demo_002")) {
      return send(res, 200, envelope("OK", "成功", { token: "mock-runner-" + actorId, role, actorId, mock: true }, requestId));
    }
    if (role === "admin" && actorId === "adm_demo") {
      return send(res, 200, envelope("OK", "成功", { token: "mock-admin-adm_demo", role, actorId, mock: true }, requestId));
    }
    return send(res, 403, envelope("FORBIDDEN", "工作台身份未授权", null, requestId));
  }

  if (method === "GET" && path === "/api/v1/products") {
    const channel = url.searchParams.get("channel");
    if (channel !== "hot_food" && channel !== "convenience") {
      return send(res, 400, envelope("CHANNEL_MISMATCH", "需要 channel=hot_food 或 convenience", null, requestId));
    }
    const items = state.catalog.skus.filter((sku) => sku.channel === channel).map((sku) => ({
      skuId: sku.skuId,
      productId: sku.productId,
      merchantId: sku.merchantId,
      channel: sku.channel,
      categoryId: sku.categoryId,
      categoryName: sku.categoryName,
      name: sku.name,
      specLabel: sku.specLabel,
      salePriceFen: sku.salePriceFen,
      imageRef: sku.imageRef,
      fixture: !!sku.fixture,
      source: sku.source
    }));
    return send(res, 200, envelope("OK", "成功", { channel, items, menuSource: "data/menu.js" }, requestId));
  }

  if (method === "GET" && path === "/api/v1/membership/plans") {
    return send(res, 200, envelope("OK", "成功", {
      plans: [
        { planId: "plan_hot_food", channel: "hot_food", priceFen: 399, durationSeconds: 2592000, autoRenew: false, mockBilling: true },
        { planId: "plan_convenience", channel: "convenience", priceFen: 399, durationSeconds: 2592000, autoRenew: false, noodleFreeUsesPerPeriod: 5, noodleServiceFeeFen: 100, mockBilling: true }
      ]
    }, requestId));
  }

  if (method === "GET" && path === "/api/v1/events/stream") {
    const auth = requireAuth(req, res, requestId, ["admin", "merchant", "runner"]);
    if (!auth) return;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive"
    });
    res.write("event: ready\ndata: {\"mock\":true}\n\n");
    state.events.forEach((event) => {
      res.write("id: " + event.eventId + "\nevent: " + event.eventType + "\ndata: " + JSON.stringify(event) + "\n\n");
    });
    state.sseClients.add(res);
    req.on("close", () => state.sseClients.delete(res));
    return;
  }

  if (method === "GET" && path === "/api/v1/events/outbox") {
    const auth = requireAuth(req, res, requestId, ["admin", "merchant", "runner"]);
    if (!auth) return;
    const after = url.searchParams.get("afterEventId");
    let events = state.events;
    if (after) {
      const idx = events.findIndex((event) => event.eventId === after);
      events = idx >= 0 ? events.slice(idx + 1) : events;
    }
    const pageSize = Math.min(50, Number(url.searchParams.get("pageSize") || 20));
    return send(res, 200, envelope("OK", "成功", { items: events.slice(0, pageSize) }, requestId));
  }

  if (method === "POST" && path === "/api/v1/webhooks/wechatpay") {
    return handleMockCallback(body, "wechat_mock", requestId, res);
  }
  if (method === "POST" && path === "/api/v1/webhooks/alipay") {
    return handleMockCallback(body, "alipay_mock", requestId, res);
  }
  if (method === "POST" && path === "/api/v1/webhooks/printer") {
    return send(res, 200, envelope("OK", "成功", { mock: true, accepted: true }, requestId));
  }

  const succeedMatch = path.match(/^\/api\/v1\/mock\/payments\/([^/]+)\/succeed$/);
  if (method === "POST" && succeedMatch) {
    return completePayment(succeedMatch[1], requestId, res);
  }

  if (method === "GET" && path === "/api/v1/membership/me") {
    const auth = requireAuth(req, res, requestId, ["customer"]);
    if (!auth) return;
    const channels = ["hot_food", "convenience"].map((channel) => {
      const membership = membershipOf(auth.userId, channel);
      return {
        channel,
        active: !!membership,
        membershipId: membership ? membership.membershipId : null,
        startAt: membership ? membership.startAt : null,
        expiresAt: membership ? membership.expiresAt : null,
        remainingFreeNoodleUses: membership && channel === "convenience" ? remainingNoodle(membership) : 0
      };
    });
    return send(res, 200, envelope("OK", "成功", { items: channels }, requestId));
  }

  if (method === "POST" && path === "/api/v1/membership/purchases") {
    const auth = requireAuth(req, res, requestId, ["customer"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const channel = body.channel;
      if (channel !== "hot_food" && channel !== "convenience") {
        return { status: 400, body: envelope("CHANNEL_MISMATCH", "业务频道无效", null, requestId) };
      }
      if (membershipOf(auth.userId, channel)) {
        const current = membershipOf(auth.userId, channel);
        return { status: 409, body: envelope("MEMBER_ALREADY_ACTIVE", "有效期内禁止再次购买", { expiresAt: current.expiresAt }, requestId) };
      }
      const purchase = {
        purchaseId: id("mp"),
        purchaseNo: "M" + Date.now(),
        userId: auth.userId,
        channel,
        priceFen: 399,
        paymentStatus: "unpaid",
        membershipStatus: "pending_payment"
      };
      state.membershipPurchases.set(purchase.purchaseId, purchase);
      return { status: 200, body: envelope("OK", "成功", { purchaseId: purchase.purchaseId, priceFen: 399, paymentStatus: "unpaid", mockBilling: true }, requestId) };
    });
  }

  if (method === "POST" && path === "/api/v1/mock/membership/activate") {
    const auth = requireAuth(req, res, requestId, ["customer"]);
    if (!auth) return;
    const channel = body.channel;
    if (membershipOf(auth.userId, channel)) {
      return send(res, 409, envelope("MEMBER_ALREADY_ACTIVE", "有效期内禁止再次购买", null, requestId));
    }
    const purchase = {
      purchaseId: id("mp"),
      userId: auth.userId,
      channel,
      priceFen: 399,
      paymentStatus: "unpaid",
      membershipStatus: "pending_payment"
    };
    state.membershipPurchases.set(purchase.purchaseId, purchase);
    const payment = {
      paymentId: id("pay"),
      membershipPurchaseId: purchase.purchaseId,
      channel: "wechat_mock",
      amountFen: 399,
      status: "pending",
      mock: true
    };
    state.payments.set(payment.paymentId, payment);
    const activated = activateMembership(purchase, payment, requestId);
    return send(res, 200, envelope("OK", "成功", activated.membership, requestId));
  }

  if (method === "POST" && path === "/api/v1/checkout/quote") {
    const auth = requireAuth(req, res, requestId, ["customer"]);
    if (!auth) return;
    const result = quoteFromBody(auth, body, requestId);
    return send(res, result.status, result.body);
  }

  if (method === "POST" && path === "/api/v1/orders") {
    const auth = requireAuth(req, res, requestId, ["customer"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const quote = state.quotes.get(body.quoteId);
      if (!quote || quote.userId !== auth.userId) {
        return { status: 404, body: envelope("NOT_FOUND", "报价不存在", null, requestId) };
      }
      if (Date.parse(quote.expiresAt) <= Date.now()) {
        return { status: 409, body: envelope("QUOTE_EXPIRED", "报价已过期", null, requestId) };
      }
      const order = {
        orderId: id("ord"),
        orderNo: "H" + Date.now() + nextSeq(),
        customerId: auth.userId,
        channel: quote.channel,
        quoteId: quote.quoteId,
        items: quote.items,
        subtotalFen: quote.subtotalFen,
        discountFen: quote.discountFen,
        deliveryFeeFen: quote.deliveryFeeFen,
        noodleServiceFeeFen: quote.noodleServiceFeeFen,
        noodleFreeQty: quote.noodleFreeQty,
        totalFen: quote.totalFen,
        memberActive: quote.memberActive,
        membershipId: quote.membershipId,
        paymentStatus: "unpaid",
        fulfillmentStatus: "pending_payment",
        remark: body.remark || "",
        version: 1,
        createdAt: nowIso()
      };
      if (quote.membershipId && quote.noodleFreeQty) {
        const ledger = state.entitlements.get(quote.membershipId);
        if (!ledger || remainingNoodle(membershipOf(auth.userId, "convenience")) < quote.noodleFreeQty) {
          return { status: 409, body: envelope("ENTITLEMENT_CHANGED", "泡面免费额度已变化", null, requestId) };
        }
        ledger.reserved += quote.noodleFreeQty;
      }
      state.orders.set(order.orderId, order);
      return { status: 200, body: envelope("OK", "成功", { orderId: order.orderId, paymentStatus: "unpaid", totalFen: order.totalFen }, requestId) };
    });
  }

  if (method === "GET" && path === "/api/v1/orders") {
    const auth = requireAuth(req, res, requestId, ["customer"]);
    if (!auth) return;
    const items = [...state.orders.values()].filter((order) => order.customerId === auth.userId).map((order) => publicOrder(order, auth));
    return send(res, 200, envelope("OK", "成功", { items }, requestId));
  }

  const orderMatch = path.match(/^\/api\/v1\/orders\/([^/]+)$/);
  if (method === "GET" && orderMatch) {
    const auth = requireAuth(req, res, requestId);
    if (!auth) return;
    const order = state.orders.get(orderMatch[1]);
    if (!order) return send(res, 404, envelope("NOT_FOUND", "订单不存在", null, requestId));
    if (auth.role === "customer" && order.customerId !== auth.userId) {
      return send(res, 403, envelope("FORBIDDEN", "不能查看其他顾客订单", null, requestId));
    }
    if (auth.role === "merchant") {
      const mine = [...state.merchantOrders.values()].some((row) => row.orderId === order.orderId && row.merchantId === auth.merchantId);
      if (!mine) return send(res, 403, envelope("FORBIDDEN", "不能查看其他商家订单", null, requestId));
    }
    return send(res, 200, envelope("OK", "成功", publicOrder(order, auth), requestId));
  }

  const payMatch = path.match(/^\/api\/v1\/orders\/([^/]+)\/pay$/);
  if (method === "POST" && payMatch) {
    const auth = requireAuth(req, res, requestId, ["customer"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const order = state.orders.get(payMatch[1]);
      if (!order || order.customerId !== auth.userId) {
        return { status: 404, body: envelope("NOT_FOUND", "订单不存在", null, requestId) };
      }
      if (order.paymentStatus !== "unpaid") {
        return { status: 409, body: envelope("ORDER_STATE_CONFLICT", "订单不可支付", null, requestId) };
      }
      if (body.payChannel !== "wechat_mock" && body.payChannel !== "alipay_mock") {
        return { status: 400, body: envelope("VALIDATION_ERROR", "仅支持模拟支付渠道", null, requestId) };
      }
      const payment = {
        paymentId: id("pay"),
        orderId: order.orderId,
        channel: body.payChannel,
        amountFen: order.totalFen,
        status: "pending",
        mock: true
      };
      state.payments.set(payment.paymentId, payment);
      return {
        status: 200,
        body: envelope("OK", "成功", {
          paymentId: payment.paymentId,
          payChannel: payment.channel,
          amountFen: payment.amountFen,
          mock: true,
          livePayment: false,
          mockSucceedPath: "/api/v1/mock/payments/" + payment.paymentId + "/succeed"
        }, requestId)
      };
    });
  }

  const cancelMatch = path.match(/^\/api\/v1\/orders\/([^/]+)\/cancel$/);
  if (method === "POST" && cancelMatch) {
    const auth = requireAuth(req, res, requestId, ["customer"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const order = state.orders.get(cancelMatch[1]);
      if (!order || order.customerId !== auth.userId) {
        return { status: 404, body: envelope("NOT_FOUND", "订单不存在", null, requestId) };
      }
      const accepted = [...state.merchantOrders.values()].some((row) => row.orderId === order.orderId && row.kitchenStatus !== "pending" && row.kitchenStatus !== "cancelled");
      if (order.paymentStatus === "unpaid") {
        order.paymentStatus = "closed";
        order.fulfillmentStatus = "cancelled";
        return { status: 200, body: envelope("OK", "成功", { orderId: order.orderId, paymentStatus: "closed" }, requestId) };
      }
      if (accepted) {
        const refund = {
          refundId: id("rf"),
          orderId: order.orderId,
          amountFen: order.totalFen,
          status: "pending",
          reason: body.reason || "顾客申请售后",
          mock: true
        };
        state.refunds.set(refund.refundId, refund);
        order.paymentStatus = "refund_pending";
        emit({
          eventId: id("evt"),
          eventType: "refund.updated",
          aggregateType: "refund",
          aggregateId: refund.refundId,
          aggregateVersion: 1,
          requestId,
          data: { refundId: refund.refundId, orderId: order.orderId, status: "pending", mock: true }
        });
        return { status: 200, body: envelope("OK", "成功", { refundId: refund.refundId, status: "pending_review" }, requestId) };
      }
      order.paymentStatus = "refund_pending";
      const refund = {
        refundId: id("rf"),
        orderId: order.orderId,
        amountFen: order.totalFen,
        status: "refund_pending",
        reason: body.reason || "接单前取消",
        mock: true
      };
      state.refunds.set(refund.refundId, refund);
      emit({
        eventId: id("evt"),
        eventType: "order.cancelled",
        aggregateType: "order",
        aggregateId: order.orderId,
        aggregateVersion: order.version + 1,
        requestId,
        data: { orderId: order.orderId, mockRefund: true }
      });
      return { status: 200, body: envelope("OK", "成功", { refundId: refund.refundId, paymentStatus: "refund_pending", mock: true }, requestId) };
    });
  }

  if (method === "GET" && path === "/api/v1/merchant/orders") {
    const auth = requireAuth(req, res, requestId, ["merchant"]);
    if (!auth) return;
    const items = [...state.merchantOrders.values()]
      .filter((row) => row.merchantId === auth.merchantId)
      .map((row) => ({
        merchantOrderId: row.merchantOrderId,
        orderId: row.orderId,
        kitchenStatus: row.kitchenStatus,
        pickupCode: row.pickupCode,
        acceptMode: row.acceptMode,
        items: row.items
      }));
    return send(res, 200, envelope("OK", "成功", { items }, requestId));
  }

  if (method === "GET" && path === "/api/v1/merchant/settings") {
    const auth = requireAuth(req, res, requestId, ["merchant"]);
    if (!auth) return;
    const merchant = state.merchants[auth.merchantId];
    return send(res, 200, envelope("OK", "成功", {
      merchantId: merchant.merchantId,
      acceptMode: merchant.acceptMode,
      acceptModeVersion: merchant.acceptModeVersion,
      businessStatus: merchant.businessStatus
    }, requestId));
  }

  if (method === "PATCH" && path === "/api/v1/merchant/settings/accept-mode") {
    const auth = requireAuth(req, res, requestId, ["merchant", "admin"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const merchantId = auth.role === "merchant" ? auth.merchantId : body.merchantId;
      const merchant = state.merchants[merchantId];
      if (!merchant) return { status: 404, body: envelope("NOT_FOUND", "门店不存在", null, requestId) };
      if (body.acceptMode !== "auto" && body.acceptMode !== "manual") {
        return { status: 400, body: envelope("VALIDATION_ERROR", "acceptMode 无效", null, requestId) };
      }
      merchant.acceptMode = body.acceptMode;
      merchant.acceptModeVersion += 1;
      return { status: 200, body: envelope("OK", "成功", { merchantId, acceptMode: merchant.acceptMode, acceptModeVersion: merchant.acceptModeVersion }, requestId) };
    });
  }

  const merchantAction = path.match(/^\/api\/v1\/merchant\/orders\/([^/]+)\/(accept|reject|ready)$/);
  if (method === "POST" && merchantAction) {
    const auth = requireAuth(req, res, requestId, ["merchant"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const row = state.merchantOrders.get(merchantAction[1]);
      if (!row) return { status: 404, body: envelope("NOT_FOUND", "子单不存在", null, requestId) };
      if (row.merchantId !== auth.merchantId) return { status: 403, body: envelope("FORBIDDEN", "不能操作其他商家订单", null, requestId) };
      if (merchantAction[2] === "accept") {
        const accepted = acceptMerchantOrder(row, "manual", auth.actorId, requestId);
        if (!accepted.ok) return { status: 409, body: envelope(accepted.code, accepted.message, null, requestId) };
        return { status: 200, body: envelope("OK", "成功", { merchantOrderId: row.merchantOrderId, kitchenStatus: row.kitchenStatus }, requestId) };
      }
      if (merchantAction[2] === "reject") {
        if (!body.reason) return { status: 400, body: envelope("VALIDATION_ERROR", "拒单必填原因", null, requestId) };
        if (row.kitchenStatus !== "pending") return { status: 409, body: envelope("ORDER_STATE_CONFLICT", "当前状态不可拒单", null, requestId) };
        row.kitchenStatus = "rejected";
        row.rejectReason = body.reason;
        row.version += 1;
        emit({
          eventId: id("evt"),
          eventType: "merchant.rejected",
          aggregateType: "merchant_order",
          aggregateId: row.merchantOrderId,
          aggregateVersion: row.version,
          merchantId: row.merchantId,
          requestId,
          data: { merchantOrderId: row.merchantOrderId, reason: body.reason }
        });
        return { status: 200, body: envelope("OK", "成功", { merchantOrderId: row.merchantOrderId, kitchenStatus: row.kitchenStatus }, requestId) };
      }
      if (row.kitchenStatus !== "accepted" && row.kitchenStatus !== "preparing") {
        return { status: 409, body: envelope("ORDER_STATE_CONFLICT", "当前状态不可出餐", null, requestId) };
      }
      row.kitchenStatus = "ready";
      row.version += 1;
      emit({
        eventId: id("evt"),
        eventType: "merchant.ready",
        aggregateType: "merchant_order",
        aggregateId: row.merchantOrderId,
        aggregateVersion: row.version,
        merchantId: row.merchantId,
        requestId,
        data: { merchantOrderId: row.merchantOrderId, kitchenStatus: "ready" }
      });
      return { status: 200, body: envelope("OK", "成功", { merchantOrderId: row.merchantOrderId, kitchenStatus: row.kitchenStatus }, requestId) };
    });
  }

  if (method === "GET" && path === "/api/v1/deliveries/available") {
    const auth = requireAuth(req, res, requestId, ["runner"]);
    if (!auth) return;
    const channel = url.searchParams.get("channel");
    const items = [...state.tasks.values()]
      .filter((task) => task.status === "unassigned" && (!channel || task.channel === channel))
      .map((task) => ({
        taskId: task.taskId,
        orderId: task.orderId,
        channel: task.channel,
        campusId: task.campusId,
        buildingHint: task.buildingHint,
        merchantCount: task.merchantCount,
        quotedRewardFen: PRICING[task.channel].tripFeeFen[1],
        status: task.status
      }));
    return send(res, 200, envelope("OK", "成功", { items }, requestId));
  }

  const claimMatch = path.match(/^\/api\/v1\/deliveries\/([^/]+)\/claim$/);
  if (method === "POST" && claimMatch) {
    const auth = requireAuth(req, res, requestId, ["runner"]);
    if (!auth) return;
    const key = req.headers["idempotency-key"];
    if (!key) return send(res, 400, envelope("VALIDATION_ERROR", "缺少 Idempotency-Key", null, requestId));
    const mapKey = auth.actorId + ":" + key;
    const requestHash = hashText(JSON.stringify(body || {}));
    const result = await withClaimLock(() => {
      const existing = state.idempotency.get(mapKey);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          return { status: 409, body: envelope("IDEMPOTENCY_CONFLICT", "同一幂等键对应不同请求", null, requestId) };
        }
        return { status: existing.status, body: existing.body };
      }
      const claimed = claimTasks(auth, [claimMatch[1]], body.tripId, requestId);
      state.idempotency.set(mapKey, { requestHash, status: claimed.status, body: claimed.body });
      return claimed;
    });
    return send(res, result.status, result.body);
  }

  if (method === "POST" && path === "/api/v1/deliveries/trips") {
    const auth = requireAuth(req, res, requestId, ["runner"]);
    if (!auth) return;
    const result = await withClaimLock(() => Promise.resolve(claimTasks(auth, body.taskIds, body.tripId, requestId)));
    return send(res, result.status, result.body);
  }

  const pickupMatch = path.match(/^\/api\/v1\/deliveries\/([^/]+)\/pickup$/);
  if (method === "POST" && pickupMatch) {
    const auth = requireAuth(req, res, requestId, ["runner"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const task = state.tasks.get(pickupMatch[1]);
      if (!task) return { status: 404, body: envelope("NOT_FOUND", "任务不存在", null, requestId) };
      if (task.runnerId !== auth.runnerId) return { status: 403, body: envelope("FORBIDDEN", "不是本人任务", null, requestId) };
      const item = task.items.find((row) => row.merchantOrderId === body.merchantOrderId);
      const merchantOrder = state.merchantOrders.get(body.merchantOrderId);
      if (!item || !merchantOrder || merchantOrder.pickupCode !== body.pickupCode) {
        return { status: 400, body: envelope("VALIDATION_ERROR", "取餐码无效", null, requestId) };
      }
      item.pickupStatus = "picked_up";
      if (task.items.every((row) => row.pickupStatus === "picked_up")) {
        task.status = "picked_up";
        task.version += 1;
        emit({
          eventId: id("evt"),
          eventType: "delivery.picked_up",
          aggregateType: "delivery_task",
          aggregateId: task.taskId,
          aggregateVersion: task.version,
          requestId,
          data: { taskId: task.taskId, orderId: task.orderId }
        });
      }
      return { status: 200, body: envelope("OK", "成功", { taskId: task.taskId, status: task.status }, requestId) };
    });
  }

  const completeMatch = path.match(/^\/api\/v1\/deliveries\/([^/]+)\/items\/([^/]+)\/complete$/);
  if (method === "POST" && completeMatch) {
    const auth = requireAuth(req, res, requestId, ["runner"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const task = state.tasks.get(completeMatch[1]);
      if (!task) return { status: 404, body: envelope("NOT_FOUND", "任务不存在", null, requestId) };
      if (task.runnerId !== auth.runnerId) return { status: 403, body: envelope("FORBIDDEN", "不是本人任务", null, requestId) };
      const item = task.items.find((row) => row.itemId === completeMatch[2]);
      const order = state.orders.get(task.orderId);
      if (!item) return { status: 404, body: envelope("NOT_FOUND", "配送明细不存在", null, requestId) };
      if (!order || body.deliveryCode !== order.deliveryCode) {
        return { status: 400, body: envelope("DELIVERY_CODE_INVALID", "送达码无效", null, requestId) };
      }
      item.dropoffStatus = "delivered";
      emit({
        eventId: id("evt"),
        eventType: "delivery.item_delivered",
        aggregateType: "delivery_item",
        aggregateId: item.itemId,
        aggregateVersion: 1,
        requestId,
        data: { taskId: task.taskId, itemId: item.itemId, orderId: order.orderId }
      });
      if (task.items.every((row) => row.dropoffStatus === "delivered")) {
        task.status = "delivered";
        order.fulfillmentStatus = "delivered";
        task.version += 1;
        emit({
          eventId: id("evt"),
          eventType: "delivery.completed",
          aggregateType: "delivery_task",
          aggregateId: task.taskId,
          aggregateVersion: task.version,
          requestId,
          data: { taskId: task.taskId, orderId: order.orderId, settlement: "recorded_mock" }
        });
      }
      return { status: 200, body: envelope("OK", "成功", { taskId: task.taskId, status: task.status }, requestId) };
    });
  }

  if (method === "GET" && path === "/api/v1/admin/orders") {
    const auth = requireAuth(req, res, requestId, ["admin"]);
    if (!auth) return;
    const items = [...state.orders.values()].map((order) => publicOrder(order, auth));
    return send(res, 200, envelope("OK", "成功", { items }, requestId));
  }

  const configMatch = path.match(/^\/api\/v1\/admin\/config\/([^/]+)$/);
  if (method === "PATCH" && configMatch) {
    const auth = requireAuth(req, res, requestId, ["admin"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const key = decodeURIComponent(configMatch[1]);
      const closed = ["liveMerchantFulfillment", "liveMembershipBilling", "livePayment", "liveSettlement", "autoVoiceCall", "productionPublish"];
      if (closed.includes(key) && body.value === true) {
        return { status: 403, body: envelope("FORBIDDEN", "V1.4 当前必须保持关闭：" + key, null, requestId) };
      }
      return { status: 200, body: envelope("OK", "成功", { key, value: body.value, audited: true, reason: body.reason }, requestId) };
    });
  }

  const refundMatch = path.match(/^\/api\/v1\/admin\/refunds\/([^/]+)\/approve$/);
  if (method === "POST" && refundMatch) {
    const auth = requireAuth(req, res, requestId, ["admin"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const refund = state.refunds.get(refundMatch[1]);
      if (!refund) return { status: 404, body: envelope("NOT_FOUND", "退款单不存在", null, requestId) };
      refund.status = "succeeded";
      const order = refund.orderId ? state.orders.get(refund.orderId) : null;
      if (order) order.paymentStatus = "refunded";
      emit({
        eventId: id("evt"),
        eventType: "refund.updated",
        aggregateType: "refund",
        aggregateId: refund.refundId,
        aggregateVersion: 2,
        requestId,
        data: { refundId: refund.refundId, status: "succeeded", mock: true }
      });
      return { status: 200, body: envelope("OK", "成功", { refundId: refund.refundId, status: refund.status, mock: true }, requestId) };
    });
  }

  send(res, 404, envelope("NOT_FOUND", "接口不存在", null, requestId));
}

function completePayment(paymentId, requestId, res) {
  const payment = state.payments.get(paymentId);
  if (!payment) return send(res, 404, envelope("NOT_FOUND", "支付单不存在", null, requestId));
  if (payment.orderId) {
    const order = state.orders.get(payment.orderId);
    const result = releasePaidOrder(order, payment, requestId);
    return send(res, 200, envelope("OK", "成功", { paymentId, duplicated: result.duplicated, mock: true, orderId: order.orderId }, requestId));
  }
  const purchase = state.membershipPurchases.get(payment.membershipPurchaseId);
  const result = activateMembership(purchase, payment, requestId);
  return send(res, 200, envelope("OK", "成功", { paymentId, duplicated: result.duplicated, mock: true, membership: result.membership || null }, requestId));
}

function handleMockCallback(body, channel, requestId, res) {
  if (body.mock !== true) {
    return send(res, 400, envelope("VALIDATION_ERROR", "仅接受明确标注的 Mock 回调", null, requestId));
  }
  const payment = state.payments.get(body.paymentId);
  if (!payment) return send(res, 404, envelope("NOT_FOUND", "支付单不存在", null, requestId));
  if (payment.channel !== channel) {
    return send(res, 400, envelope("VALIDATION_ERROR", "支付渠道不匹配", null, requestId));
  }
  if (Number(body.amountFen) !== payment.amountFen) {
    return send(res, 409, envelope("PAYMENT_AMOUNT_MISMATCH", "回调金额不符，不放行履约", null, requestId));
  }
  return completePayment(payment.paymentId, requestId, res);
}

function start(port) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      send(res, 500, envelope("INTERNAL", "服务异常", null, requestIdOf(req)));
      console.error(err);
    });
  });
  return new Promise((resolve) => {
    server.listen(port || PORT, HOST, () => resolve(server));
  });
}

if (require.main === module) {
  start(PORT).then(() => {
    console.log("H404 mock listening on http://" + HOST + ":" + PORT);
    console.log("Mock only: live payment / membership billing / settlement / voice / publish are closed.");
  });
}

module.exports = { start, PORT, HOST };
