"use strict";
const displayFields = require("./lib/display").fields;

const http = require("http");
const crypto = require("crypto");
const { URL } = require("url");
const { loadCatalog } = require("./lib/catalog");
const { PHOTO_ID_RE, makePhotoId, validateProofUpload, extractProofPhotoUrl } = require("./lib/proof");

const PORT = Number(process.env.H404_MOCK_PORT || 18080);
const HOST = process.env.H404_MOCK_HOST || "127.0.0.1";

const { plans } = require("../../data/vip-config");
const { commerce } = require("./lib/commerce");
const { fail } = require("./lib/quote");
const PRICING = {
  hot_food: { tripFeeFen: { 1: 150, 2: 260, 3: 330, 4: 400, 5: 450 } },
  convenience: { tripFeeFen: { 1: 120, 2: 200, 3: 270, 4: 320, 5: 350 } }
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
  const merchants = Object.create(null);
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
    dailyCounters: new Map(),
    merchantOrders: new Map(),
    payments: new Map(),
    membershipPurchases: new Map(),
    memberships: new Map(),
    entitlements: new Map(),
    tasks: new Map(),
    trips: new Map(),
    refunds: new Map(),
    deliveryProofs: new Map(),
    customerMessages: new Map(),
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
    let bytes = 0;
    req.on("data", chunk => {
      bytes += chunk.length;
      if (bytes > 7 * 1024 * 1024) {
        chunks.length = 0;
        reject(Error("PAYLOAD_TOO_LARGE"));
      } else chunks.push(chunk);
    });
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
  return req.serverRequestId ??= id("req");
}

function parseAuth(req) {
  if (req.socket.server.h404Persistence) return req.pgAuth;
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
  if (state.staged) return state.staged.push(event);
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
    if (!visible(record, client.auth)) return;
    try { client.write(frame); } catch (err) { state.sseClients.delete(client); }
  });
  return record;
}

// Mock writes run synchronously. Stage the outbox until auto-accept and all other writes succeed.
function transaction(fn) {
  const before = {};
  for (const key of ["dailyCounters", "quotes", "orders", "payments", "memberships", "membershipPurchases",
    "entitlements", "merchantOrders", "tasks", "trips", "refunds"]) before[key] = state[key];
  Object.assign(state, structuredClone(before));
  state.staged = [];
  try {
    const result = fn();
    const events = state.staged;
    delete state.staged;
    events.forEach(emit);
    return result;
  } catch (err) {
    delete state.staged;
    Object.assign(state, before);
    throw err;
  }
}

function visible(event, auth) {
  if (auth.role === "admin") return true;
  if (auth.role === "merchant") return event.merchantId === auth.merchantId;
  return event.eventType.startsWith("delivery.") &&
    (event.eventType === "delivery.task_opened" || state.tasks.get(event.data.taskId)?.runnerId === auth.runnerId);
}

function withIdempotency(req, auth, body, requestId, res, handler) {
  const key = req.headers["idempotency-key"];
  if (!key) {
    send(res, 400, envelope("VALIDATION_ERROR", "缺少 Idempotency-Key", null, requestId));
    return;
  }
  const actor = (auth && auth.actorId) || "anon";
  const mapKey = actor + ":" + key;
  const requestHash = hashText(JSON.stringify([req.method, req.url, body]));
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
  state.idempotency.set(mapKey, { requestHash, status: result.status, body: clone(result.body) });
  send(res, result.status, result.body);
}

function publicOrder(order, auth) {
  const merchantOrders = [...state.merchantOrders.values()].filter((row) => row.orderId === order.orderId);
  const task = [...state.tasks.values()].find((row) => row.orderId === order.orderId && row.status !== "cancelled");
  const view = {
    orderId: order.orderId,
    ...displayFields(order),
    orderNo: order.orderNo,
    channel: order.channel,
    paymentStatus: order.paymentStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    subtotalFen: order.subtotalFen,
    discountFen: order.discountFen,
    deliveryFeeFen: order.deliveryFeeFen,
    noodleServiceFeeFen: order.noodleServiceFeeFen,
    totalFen: order.totalFen,
    goodsTotalFen: order.goodsTotalFen,
    passFen: order.passFen,
    membershipPurchaseId: order.membershipPurchaseId,
    paymentId: order.paymentId,
    noodleFreeQty: order.noodleFreeQty,
    noodlePaidQty: order.noodlePaidQty,
    memberActive: order.memberActive,
    items: order.items.map(item => ({ ...item, remark: order.remark })),
    merchantOrders: merchantOrders.map((row) => ({
      merchantOrderId: row.merchantOrderId,
      merchantId: row.merchantId,
      kitchenStatus: row.kitchenStatus,
      pickupCode: auth && (auth.role === "merchant" || auth.role === "admin" || (auth.role === "runner" && task && task.runnerId === auth.runnerId))
        ? row.pickupCode
        : undefined
    })),
    deliveryTaskId: task ? task.taskId : null,
    deliveryStatus: task ? task.status : null,
    deliveryProofUrl: order.deliveryProofUrl || null,
    deliveryProofUploadedAt: order.deliveryProofUploadedAt || null
  };
  if (auth?.role === "admin") view.address = order.addressSnapshot;
  if (auth && auth.role === "runner" && task && task.runnerId === auth.runnerId) {
    const { buildingHint, roomNo, bedLabel } = order.addressSnapshot;
    view.address = { buildingHint, roomNo, bedLabel };
  }
  return view;
}

function maybeOpenDelivery(order, requestId) {
  const expected = new Set(order.items.map((item) => item.merchantId));
  const rows = [...state.merchantOrders.values()].filter((row) => row.orderId === order.orderId);
  if (!expected.size || rows.length < expected.size ||
      [...expected].some((merchantId) => !rows.some((row) => row.merchantId === merchantId))) return;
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
  if (row.channel === "hot_food") emit({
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
  order.paidAt = payment.paidAt;
  order.deliveryCode = String(crypto.randomInt(1000, 10000));
  order.version += 1;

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
      items: items.map(item => ({
        ...item, spec: state.catalog.byId.get(item.skuId)?.specLabel || "",
        remark: require("./lib/remarks").merchantRemark(order.remark, order.addressSnapshot)
      })),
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

function activeTripTasks(trip) {
  return [...state.tasks.values()].filter(task => task.tripId === trip.tripId && task.status !== "cancelled");
}

function quoteOpenTrip(trip) {
  const tasks = activeTripTasks(trip);
  trip.orderCount = new Set(tasks.map(task => task.orderId)).size;
  if (trip.orderCount) trip.rewardFen = PRICING[trip.channel].tripFeeFen[trip.orderCount];
  else trip.status = "cancelled";
}

function refundDelivery(task) {
  // A completed handoff stays visible while the rest of a locked trip is under review.
  if (task.status !== "delivered") task.status = "cancelled";
  const trip = state.trips.get(task.tripId);
  if (!trip || !["open", "locked"].includes(trip.status)) return;
  if (trip.status === "open") quoteOpenTrip(trip);
  else trip.status = "exception";
  trip.version += 1;
}

function listRunnerTrips(runnerId) {
  const trips = new Map();
  for (const { tripId, runnerId: owner, channel, status, orderCount, rewardFen } of state.trips.values()) {
    if (owner === runnerId && ["open", "locked", "exception"].includes(status)) {
      trips.set(tripId, { tripId, channel, status, orderCount, rewardFen, tasks: [] });
    }
  }
  for (const { tripId, runnerId: owner, taskId, orderId, status, items } of state.tasks.values()) {
    const trip = trips.get(tripId);
    if (!trip || owner !== runnerId || status === "cancelled") continue;
    const orderNo = state.orders.get(orderId)?.orderNo || null;
    const task = { ...displayFields(state.orders.get(orderId)), taskId, orderId, orderNo, status, pickedStores: [], pendingStores: [] };
    for (const { itemId, merchantOrderId, pickupStatus } of items) {
      if (!["picked_up", "pending"].includes(pickupStatus)) continue;
      const { merchantId } = state.merchantOrders.get(merchantOrderId);
      const merchantName = state.merchants[merchantId].name;
      const stores = pickupStatus === "picked_up" ? task.pickedStores : task.pendingStores;
      stores.push({ itemId, merchantOrderId, merchantId, merchantName, pickupStatus });
    }
    trip.tasks.push(task);
  }
  return { items: [...trips.values()] };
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
  // D04 default: auto-attach same-channel open trip when tripId omitted (single_active_trip).
  if (!trip && !tripId) {
    for (const candidate of state.trips.values()) {
      if (
        candidate.runnerId === auth.runnerId &&
        candidate.channel === channel &&
        candidate.status === "open"
      ) {
        trip = candidate;
        break;
      }
    }
  }
  if (trip) {
    if (trip.runnerId !== auth.runnerId) {
      return { status: 403, body: envelope("FORBIDDEN", "不能操作他人行程", null, requestId) };
    }
    if (trip.status !== "open") {
      return { status: 409, body: envelope("ORDER_STATE_CONFLICT", "行程不可追加", null, requestId) };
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
  quoteOpenTrip(trip);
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

async function handle(req, res, reviewGate) {
  const requestId = requestIdOf(req);
  const url = new URL(req.url, "http://" + (req.headers.host || "127.0.0.1"));
  const path = url.pathname;
  const method = req.method || "GET";
  const persistence = req.socket.server.h404Persistence;

  const proofGetMatch = path.match(/^\/api\/v1\/delivery-proofs\/([^/]+)$/);
  if (method === "GET" && proofGetMatch) {
    const photoId = proofGetMatch[1];
    if (!PHOTO_ID_RE.test(photoId)) {
      return send(res, 404, envelope("NOT_FOUND", "送达凭证照片不存在", null, requestId));
    }
    if (persistence) req.pgAuth = await persistence.authenticate(/^Bearer (.+)$/.exec(req.headers.authorization)?.[1]);
    const viewer = parseAuth(req);
    if (!viewer) return send(res,401,envelope("UNAUTHORIZED","未登录",null,requestId));
    if (persistence) {
      try {
        const proof = await persistence.getDeliveryProof(photoId, viewer);
        res.writeHead(200, {
          "Content-Type": proof.contentType,
          "Content-Length": proof.buffer.length,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff"
        });
        return res.end(proof.buffer);
      } catch (err) {
        if (persistenceFailure(res, requestId, err)) return;
        throw err;
      }
    }
    const proof = state.deliveryProofs.get(photoId);
    const order = proof && state.orders.get(proof.orderId);
    const task = proof && state.tasks.get(proof.taskId);
    const owns = viewer.role === "customer" && order?.customerId === viewer.userId && order.deliveryProofUrl === path;
    const active = viewer.role === "runner" && task?.runnerId === viewer.runnerId &&
      proof?.runnerId === viewer.runnerId && !["cancelled","delivered"].includes(task.status);
    if (!proof || !(owns || active)) {
      return send(res, 404, envelope("NOT_FOUND", "送达凭证照片不存在", null, requestId));
    }
    res.writeHead(200, {
      "Content-Type": proof.contentType,
      "Content-Length": proof.buffer.length,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff"
    });
    return res.end(proof.buffer);
  }

  if (method === "GET" && path === "/api/v1/health") {
    return send(res, 200, envelope("OK", "成功", { status: "ok", mock: true }, requestId));
  }
  if (method === "GET" && path === "/api/v1/meta/capabilities") {
    return send(res, 200, envelope("OK", "成功", CAPABILITIES, requestId));
  }
  if (method === "POST" && path === "/api/v1/mock/reset") {
    if (persistence) {
      return send(res, 409, envelope("MOCK_RESET_DISABLED", "PostgreSQL 模式请在隔离库重建测试数据", null, requestId));
    }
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

  if (persistence) {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization)?.[1];
    req.pgAuth = await persistence.authenticate(token);
    if (token && !req.pgAuth) return send(res,401,envelope("UNAUTHORIZED","凭证无效",null,requestId));
    if (!body || typeof body !== "object" || Array.isArray(body))
      return send(res,400,envelope("VALIDATION_ERROR","需要 JSON 对象",null,requestId));
    const user = url.searchParams.get("userId") ?? body.userId;
    if (req.pgAuth?.role === "customer" && user != null && user !== req.pgAuth.userId)
      return send(res,403,envelope("FORBIDDEN","无权限",null,requestId));
    if (path.startsWith("/api/v1/")) {
      try {
        const data = await persistence.authRoute(method,path.slice(7),body,req.pgAuth,token,requestId,
          req.headers["idempotency-key"],hashText(JSON.stringify([method,req.url,body])),url.searchParams.get("channel"));
        if (data !== undefined) return send(res,200,envelope("OK","成功",data,requestId));
      } catch (err) {
        if (persistenceFailure(res,requestId,err)) return;
        throw err;
      }
    }
  }
  const threads=require("./lib/threads");
  const threadRoute=threads.route(method,path);
  if (threadRoute) {
    const a=requireAuth(req,res,requestId,["customer","merchant","runner","admin"]);
    if(!a)return;
    try {
      require("../db/runtime").simulationOnly();
      if ((process.env.H404_WECHAT_LOGIN_MODE||"mock")!=="mock")
        return send(res,503,envelope("REVIEW_UNAVAILABLE","审核暂不可用",null,requestId));
      const r={...threadRoute,reviewGate,body,query:url.searchParams,key:req.headers["idempotency-key"]};
      const token=/^Bearer (.+)$/.exec(req.headers.authorization)?.[1];
      const data=persistence?await persistence.orderThreads(a,r,token):await threads.memory(state,a,r);
      return send(res,200,envelope("OK","成功",data,requestId));
    } catch(err) {
      if(persistenceFailure(res,requestId,err))return;
      throw err;
    }
  }
  if (method === "POST" && path.endsWith("/pay")) {
    try {
      require("../db/payment").guard(body || {}, req.headers["x-client-context"]);
    } catch (err) {
      return send(res, err.status, envelope(err.code, err.message, null, requestId));
    }
  }

  if (!persistence && method === "POST" && path === "/api/v1/auth/wechat") {
    if (!body.code) return send(res, 400, envelope("VALIDATION_ERROR", "缺少 code", null, requestId));
    return send(res, 200, envelope("OK", "成功", {
      token: "mock-customer-usr_customer_demo",
      expiresAt: new Date(Date.now() + 8 * 3600000).toISOString(),
      role: "customer",
      userId: "usr_customer_demo",
      addressId: "addr_demo_001",
      mock: true
    }, requestId));
  }

  if (!persistence && method === "GET" && path === "/api/v1/auth/me") {
    const auth = requireAuth(req, res, requestId);
    if (!auth) return;
    return send(res, 200, envelope("OK", "成功", auth, requestId));
  }


  if (!persistence && method === "POST" && path === "/api/v1/auth/workbench/login") {
    // 账号名称 + 密码登录。密码只与内存中的 scrypt 加盐哈希比对，响应不包含密码。
    const passwords = require("../db/workbench_password");
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return send(res, 400, envelope("VALIDATION_ERROR", "需要 JSON 对象", null, requestId));
    }
    if (typeof body.username !== "string" || typeof body.password !== "string" || !body.username.trim() || !body.password) {
      return send(res, 400, envelope("VALIDATION_ERROR", "请输入账号名称和密码", null, requestId));
    }
    const account = req.socket.server.allowFixtures ? passwords.verifyCredentials(body.username, body.password) : null;
    if (!account) {
      return send(res, 401, envelope("UNAUTHORIZED", "账号名称或密码错误", null, requestId));
    }
    const { role, actorId } = account;
    const known = role === "merchant" ? !!state.merchants[actorId]
      : role === "runner" ? (actorId === "run_demo_001" || actorId === "run_demo_002")
      : role === "admin" && actorId === "adm_demo";
    if (!known) return send(res, 403, envelope("FORBIDDEN", "工作台身份未授权", null, requestId));
    const expiresAt = new Date(Date.now() + passwords.REMEMBERED_SESSION_SECONDS * 1000).toISOString();
    return send(res, 200, envelope("OK", "成功", {
      token: "mock-" + role + "-" + actorId,
      role,
      actorId,
      merchantId: role === "merchant" ? actorId : undefined,
      username: account.username,
      displayName: account.displayName,
      sessionExpiresAt: expiresAt,
      expiresIn: passwords.REMEMBERED_SESSION_SECONDS,
      remembered: true,
      mock: true
    }, requestId));
  }

  if (!persistence && method === "POST" && path === "/api/v1/auth/workbench") {
    const role = body.role;
    const actorId = body.actorId;
    if (role === "merchant" && typeof actorId === "string" && state.merchants[actorId]) {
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
    if (persistence) return send(res, 200, envelope("OK", "成功", {
      channel, items: await persistence.listProducts(channel), menuSource: "postgres"
    }, requestId));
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

  if (method === "GET" && ["/api/v1/membership/plans", "/api/v1/memberships/plans"].includes(path)) {
    return send(res, 200, envelope("OK", "成功", {
      plans: persistence ? await persistence.listPlans() : Object.values(plans)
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
    res.auth = auth;
    if (persistence) {
      let cursor = req.headers["last-event-id"];
      while (!res.destroyed) {
        const current = await persistence.authenticate(req.headers.authorization.slice(7));
        if (!current || current.actorId !== auth.actorId) return res.end();
        const { items } = await persistence.listOutboxEvents(auth, { afterEventId: cursor, pageSize: 50 });
        for (const event of items) {
          cursor = event.eventId;
          res.write("id: " + cursor + "\nevent: " + event.eventType + "\ndata: " + JSON.stringify(event) + "\n\n");
        }
        if (items.length < 50) await new Promise(resolve => setTimeout(resolve, 1000));
      }
      return;
    }
    state.events.filter(event => visible(event, auth)).forEach((event) => {
      res.write("id: " + event.eventId + "\nevent: " + event.eventType + "\ndata: " + JSON.stringify(event) + "\n\n");
    });
    state.sseClients.add(res);
    req.on("close", () => state.sseClients.delete(res));
    return;
  }

  const delivery = /^\/api\/v1\/events\/outbox\/(claim|ack|nack)$/.exec(path);
  if (persistence && method === "POST" && delivery) {
    const auth = requireAuth(req, res, requestId, ["admin", "merchant", "runner"]);
    if (!auth) return;
    const valid = delivery[1] === "claim"
      ? body.pageSize === undefined || (Number.isInteger(body.pageSize) && body.pageSize >= 1 && body.pageSize <= 50)
      : [body.eventId, body.leaseToken].every(v => typeof v === "string" && v.length > 0);
    if (!valid) return send(res, 400, envelope("VALIDATION_ERROR", "参数无效", null, requestId));
    let result;
    try {
      const token = /^Bearer (.+)$/.exec(req.headers.authorization)?.[1];
      result = await persistence.consumeOutbox(auth, delivery[1], body, token);
    } catch (err) {
      if (persistenceFailure(res, requestId, err)) return;
      throw err;
    }
    if (!result) return send(res, 409, envelope("ORDER_STATE_CONFLICT", "租约无效", null, requestId));
    return send(res, 200, envelope("OK", "成功", result, requestId));
  }

  if (method === "GET" && path === "/api/v1/events/outbox") {
    if (persistence) {
      const handled = await persistenceOutbox(req, res, requestId, url, persistence);
      if (handled) return;
    }
    const auth = requireAuth(req, res, requestId, ["admin", "merchant", "runner"]);
    if (!auth) return;
    const after = url.searchParams.get("afterEventId");
    let events = state.events.filter(event => visible(event, auth));
    if (after) {
      const idx = events.findIndex((event) => event.eventId === after);
      events = idx >= 0 ? events.slice(idx + 1) : events;
    }
    const pageSize = normalizePageSize(url.searchParams.get("pageSize"));
    return send(res, 200, envelope("OK", "成功", { items: events.slice(0, pageSize) }, requestId));
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return send(res, 400, envelope("VALIDATION_ERROR", "需要 JSON 对象", null, requestId));
  }
  if (persistence) {
    if (await persistenceRoute(req, res, requestId, url, body)) return;
    return send(res, 404, envelope("NOT_FOUND", "PostgreSQL 模式未开放该接口", null, requestId));
  }
  if (method === "GET" && path === "/api/v1/deliveries/trips") {
    const auth = requireAuth(req, res, requestId, ["runner"]);
    if (!auth) return;
    return send(res, 200, envelope("OK", "成功", listRunnerTrips(auth.runnerId), requestId));
  }
  const service = commerce(state, { id, emit, releasePaidOrder, refundDelivery, requestId });
  service.expire();
  if (commerceRoute(req, res, requestId, url, body, service)) return;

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
      const mine = [...state.merchantOrders.values()].find((row) => row.orderId === order.orderId && row.merchantId === auth.merchantId);
      if (!mine) return send(res, 403, envelope("FORBIDDEN", "不能查看其他商家订单", null, requestId));
      return send(res, 200, envelope("OK", "成功", { ...mine, ...displayFields(order), orderNo: order.orderNo }, requestId));
    }
    if (auth.role === "runner") {
      const task = [...state.tasks.values()].find(x => x.orderId === order.orderId && x.runnerId === auth.runnerId);
      if (!task) return send(res, 403, envelope("FORBIDDEN", "未领取该任务", null, requestId));
      const { merchantOrders, address } = publicOrder(order, auth);
      return send(res, 200, envelope("OK", "成功", { task, ...displayFields(order), orderNo: order.orderNo, merchantOrders, address }, requestId));
    }
    return send(res, 200, envelope("OK", "成功", publicOrder(order, auth), requestId));
  }

  if (method === "GET" && path === "/api/v1/merchant/orders") {
    const auth = requireAuth(req, res, requestId, ["merchant"]);
    if (!auth) return;
    const items = [...state.merchantOrders.values()]
      .filter((row) => row.merchantId === auth.merchantId)
      .map((row) => ({
        merchantOrderId: row.merchantOrderId,
        orderId: row.orderId,
        ...displayFields(state.orders.get(row.orderId)),
        orderNo: state.orders.get(row.orderId)?.orderNo || null,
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
      service.noodles(state.orders.get(row.orderId), "consume");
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
        ...displayFields(state.orders.get(task.orderId)),
        orderNo: state.orders.get(task.orderId)?.orderNo || null,
        channel: task.channel,
        campusId: task.campusId,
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
    const requestHash = hashText(JSON.stringify([req.method, req.url, body]));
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

  const proofUploadItemMatch = path.match(/^\/api\/v1\/(?:deliveries|delivery-tasks)\/([^/]+)\/items\/([^/]+)\/proof-photo$/);
  if (method === "POST" && (path === "/api/v1/uploads/delivery-proof" || proofUploadItemMatch)) {
    const auth = requireAuth(req, res, requestId, ["runner"]);
    if (!auth) return;
    const taskId = proofUploadItemMatch ? proofUploadItemMatch[1] : (typeof body.taskId === "string" ? body.taskId.trim() : "");
    if (!taskId) return send(res, 400, envelope("VALIDATION_ERROR", "缺少配送任务 ID", null, requestId));
    const task = state.tasks.get(taskId);
    if (!task) return send(res, 404, envelope("NOT_FOUND", "配送任务不存在", null, requestId));
    if (task.runnerId !== auth.runnerId) return send(res, 403, envelope("FORBIDDEN", "无权上传该任务的送达凭证", null, requestId));
    if (["cancelled", "delivered"].includes(task.status)) {
      return send(res, 409, envelope("ORDER_STATE_CONFLICT", "当前任务状态不可上传送达凭证", null, requestId));
    }
    const parsed = await validateProofUpload(body);
    if (parsed.error) return send(res, 400, envelope("VALIDATION_ERROR", parsed.error, null, requestId));
    const prior = [...state.deliveryProofs.values()].filter(p => p.taskId === taskId && p.runnerId === auth.runnerId);
    const duplicate = prior.find(p => p.buffer.equals(parsed.buffer));
    if (!duplicate && prior.length >= 10)
      return send(res, 429, envelope("RATE_LIMITED", "凭证数量已达上限，请联系管理员", null, requestId));
    const photoId = duplicate?.photoId || makePhotoId();
    state.deliveryProofs.set(photoId, {
      photoId,
      taskId: task.taskId,
      orderId: task.orderId,
      runnerId: auth.runnerId,
      contentType: parsed.contentType,
      byteSize: parsed.byteSize,
      buffer: parsed.buffer,
      createdAt: nowIso()
    });
    return send(res, 200, envelope("OK", "成功", {
      photoId,
      proofPhotoUrl: "/api/v1/delivery-proofs/" + photoId,
      contentType: parsed.contentType,
      byteSize: parsed.byteSize
    }, requestId));
  }

  if (method === "GET" && path === "/api/v1/messages") {
    const auth = requireAuth(req, res, requestId, ["customer"]);
    if (!auth) return;
    const items = [...state.customerMessages.values()]
      .filter((m) => m.customerId === auth.userId)
      .sort((a, b) => (b.createdAt.localeCompare(a.createdAt)) || b.messageId.localeCompare(a.messageId))
      .map(({ customerId, ...view }) => ({ ...view, ...displayFields(state.orders.get(view.orderId)) }));
    const unreadCount = items.reduce((sum, m) => sum + (m.readAt ? 0 : 1), 0);
    return send(res, 200, envelope("OK", "成功", { items, unreadCount }, requestId));
  }

  const msgReadMatch = path.match(/^\/api\/v1\/messages\/([^/]+)\/read$/);
  if (method === "POST" && msgReadMatch) {
    const auth = requireAuth(req, res, requestId, ["customer"]);
    if (!auth) return;
    const msg = state.customerMessages.get(msgReadMatch[1]);
    if (!msg) return send(res, 404, envelope("NOT_FOUND", "消息不存在", null, requestId));
    if (msg.customerId !== auth.userId) return send(res, 403, envelope("FORBIDDEN", "无权操作其他顾客的消息", null, requestId));
    if (!msg.readAt) msg.readAt = nowIso();
    const unreadCount = [...state.customerMessages.values()]
      .filter((m) => m.customerId === auth.userId && !m.readAt).length;
    return send(res, 200, envelope("OK", "成功", { messageId: msg.messageId, readAt: msg.readAt, unreadCount }, requestId));
  }

  const pickupMatch = path.match(/^\/api\/v1\/(?:deliveries|delivery-tasks)\/([^/]+)(?:\/items\/([^/]+))?\/pickup$/);
  if (method === "POST" && pickupMatch) {
    const auth = requireAuth(req, res, requestId, ["runner"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const task = state.tasks.get(pickupMatch[1]);
      if (!task) return { status: 404, body: envelope("NOT_FOUND", "任务不存在", null, requestId) };
      if (task.status === "cancelled") return { status: 409, body: envelope("ORDER_STATE_CONFLICT", "已取消", null, requestId) };
      if (task.runnerId !== auth.runnerId) return { status: 403, body: envelope("FORBIDDEN", "不是本人任务", null, requestId) };
      const order = state.orders.get(task.orderId);
      const itemIdFilter = pickupMatch[2] || null;
      const item = task.items.find((row) => row.merchantOrderId === body.merchantOrderId && (!itemIdFilter || row.itemId === itemIdFilter));
      const merchantOrder = state.merchantOrders.get(body.merchantOrderId);
      const orderNo = typeof body.orderNo === "string" ? body.orderNo.trim() : "";
      if (!item || !merchantOrder || !order || !orderNo || order.orderNo !== orderNo) {
        return { status: 400, body: envelope("VALIDATION_ERROR", "订单号不匹配或无效", null, requestId) };
      }
      if (task.status !== "assigned" || item.pickupStatus !== "pending" || merchantOrder.kitchenStatus !== "ready") {
        return { status: 409, body: envelope("ORDER_STATE_CONFLICT", "当前状态不可取餐", null, requestId) };
      }
      const trip = state.trips.get(task.tripId);
      if (trip.status === "open") {
        quoteOpenTrip(trip);
        trip.status = "locked";
        trip.version += 1;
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

  // Legacy item URLs identify the same handoff and must still belong to this task.
  const completeMatch = path.match(/^\/api\/v1\/(?:deliveries|delivery-tasks)\/([^/]+)(?:\/items\/([^/]+))?\/complete$/);
  if (method === "POST" && completeMatch) {
    const auth = requireAuth(req, res, requestId, ["runner"]);
    if (!auth) return;
    return withIdempotency(req, auth, body, requestId, res, () => {
      const task = state.tasks.get(completeMatch[1]);
      if (!task) return { status: 404, body: envelope("NOT_FOUND", "任务不存在", null, requestId) };
      if (task.status === "cancelled") return { status: 409, body: envelope("ORDER_STATE_CONFLICT", "已取消", null, requestId) };
      if (task.runnerId !== auth.runnerId) return { status: 403, body: envelope("FORBIDDEN", "不是本人任务", null, requestId) };
      const itemId = completeMatch[2];
      const order = state.orders.get(task.orderId);
      if (itemId && !task.items.some(row => row.itemId === itemId))
        return { status: 404, body: envelope("NOT_FOUND", "配送明细不存在", null, requestId) };
      if (!task.items.length || !["picked_up","delivering"].includes(task.status) ||
          task.items.some(row => row.pickupStatus !== "picked_up" || row.dropoffStatus !== "pending"))
        return { status: 409, body: envelope("ORDER_STATE_CONFLICT", "尚未取齐或已交付", null, requestId) };
      const proof = extractProofPhotoUrl(body);
      if (!order || !proof) {
        return { status: 400, body: envelope("DELIVERY_PROOF_REQUIRED", "请上传送达凭证照片（食物+寝室门牌号）", null, requestId) };
      }
      if (proof.photoId) {
        const stored = state.deliveryProofs.get(proof.photoId);
        if (!stored || stored.orderId !== order.orderId || stored.taskId !== task.taskId || stored.runnerId !== auth.runnerId) {
          return { status: 400, body: envelope("DELIVERY_PROOF_REQUIRED", "送达凭证照片不存在，请重新上传", null, requestId) };
        }
      }
      const uploadedAt = nowIso();
      for (const row of task.items) {
        row.dropoffStatus = "delivered";
        row.deliveryProofUrl = proof.url;
        row.deliveryProofUploadedAt = uploadedAt;
        emit({
          eventId: id("evt"),
          eventType: "delivery.item_delivered",
          aggregateType: "delivery_item",
          aggregateId: row.itemId,
          aggregateVersion: 1,
          requestId,
          data: { taskId: task.taskId, itemId: row.itemId, orderId: order.orderId }
        });
      }
      let messageId = null;
      if (task.items.every((row) => row.dropoffStatus === "delivered")) {
        task.status = "delivered";
        const trip = state.trips.get(task.tripId);
        if (trip.status === "locked" && activeTripTasks(trip).every(row => row.status === "delivered")) {
          trip.status = "completed";
          trip.version += 1;
        }
        service.noodles(order, "consume");
        order.fulfillmentStatus = "delivered";
        order.deliveryProofUrl = proof.url;
        order.deliveryProofUploadedAt = uploadedAt;
        for (const mo of state.merchantOrders.values()) {
          if (mo.orderId === order.orderId && !["cancelled", "rejected", "completed"].includes(mo.kitchenStatus)) {
            mo.kitchenStatus = "completed";
            mo.completedAt = uploadedAt;
            mo.version += 1;
          }
        }
        messageId = id("msg");
        state.customerMessages.set(messageId, {
          messageId,
          customerId: order.customerId,
          orderId: order.orderId,
          orderNo: order.orderNo,
          type: "order_delivered",
          title: "跑腿配送通知",
          content: "订单已送达（订单号 " + order.orderNo + "）",
          photoUrl: proof.url,
          createdAt: uploadedAt,
          readAt: null
        });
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
      return {
        status: 200,
        body: envelope("OK", "成功", {
          taskId: task.taskId,
          status: task.status,
          deliveryProofUrl: proof.url,
          merchantOrdersCompleted: true,
          messageId
        }, requestId)
      };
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

  send(res, 404, envelope("NOT_FOUND", "接口不存在", null, requestId));
}

function normalizePageSize(value) {
  const requested = Number(value || 20);
  return Math.max(1, Math.min(50, Number.isFinite(requested) ? requested : 20));
}

function persistenceFailure(res, requestId, err) {
  if (!err) return false;
  if (err.status) {
    send(res, err.status, envelope(err.code, err.message, err.data || null, requestId));
    return true;
  }
  if (err.code === "23505") {
    const code = err.constraint === "payments_one_order_charge"
      ? "PAYMENT_PENDING" : "ORDER_STATE_CONFLICT";
    const message = err.constraint === "quotes_pkey"
      ? "该报价已提交" : "数据库唯一约束拒绝了重复写入";
    send(res, 409, envelope(code, message, null, requestId));
    return true;
  }
  return false;
}

async function persistenceOutbox(req, res, requestId, url, persistence) {
  const auth = requireAuth(req, res, requestId, ["admin", "merchant", "runner"]);
  if (!auth) return true;
  const after = url.searchParams.get("afterEventId");
  const pageSize = normalizePageSize(url.searchParams.get("pageSize"));
  const { items } = await persistence.listOutboxEvents(auth, { afterEventId: after, pageSize });
  send(res, 200, envelope("OK", "成功", { items }, requestId));
  return true;
}

async function persistenceRoute(req, res, requestId, url, body) {
  const persistence = req.socket.server.h404Persistence;
  if (!persistence) return false;
  const method = req.method || "GET";
  const path = url.pathname;
  const requestHash = () => hashText(JSON.stringify([req.method, req.url, body]));
  const idempotencyKey = () => req.headers["idempotency-key"];

  try {
    const post = method === "POST";
    const read = method === "GET";
    const route = path.slice("/api/v1".length);
    const management = path.match(/^\/api\/v1\/admin\/(pricing|products|merchants|staff|runners|exceptions|payments|refunds|memberships|deliveries|audit)$/);
    if (management && (read || (post && ["pricing","products","merchants","staff","runners","exceptions"].includes(management[1])))) {
      const auth = requireAuth(req,res,requestId,["admin"]);
      if (!auth) return true;
      const result = await persistence.management(auth, /^Bearer (.+)$/.exec(req.headers.authorization)?.[1],
        management[1],url.searchParams,body,idempotencyKey(),requestHash(),requestId,post);
      send(res,result.status,result.body);
      return true;
    }
    const finance = route.match(/^\/(admin\/finance|merchant|runner)\/([a-z]+)$/);
    if (finance && path.startsWith("/api/v1/")) {
      const role = finance[1].split("/")[0];
      const action = finance[2];
      const allowed = role === "admin" ? (post ? ["price", "rates", "generate", "review", "hold", "adjust", "resolve"] : ["daily", "ledger", "sheets"])
        : post ? [] : [role === "merchant" ? "bills" : "earnings"];
      if ((post || read) && allowed.includes(action)) {
        const auth = requireAuth(req, res, requestId, [role]);
        if (!auth) return true;
        const result = await persistence.finance(auth, /^Bearer (.+)$/.exec(req.headers.authorization)?.[1],
          action, url.searchParams, body, idempotencyKey(), requestHash(), requestId, post);
        send(res, result.status, result.body);
        return true;
      }
    }
    const merchant = post && path.match(/^\/api\/v1\/merchant\/orders\/([^/]+)\/(accept|reject|ready)$/);
    const mode = method === "PATCH" && path === "/api/v1/merchant/settings/accept-mode";
    if (merchant || mode || (read && path === "/api/v1/merchant/settings")) {
      const auth = requireAuth(req, res, requestId, mode ? ["merchant", "admin"] : ["merchant"]);
      if (!auth) return true;
      const result = await persistence.merchantRequest(auth, merchant ? merchant[2] : mode ? "mode" : "settings",
        merchant && merchant[1], body, idempotencyKey(), requestHash(), requestId,
        /^Bearer (.+)$/.exec(req.headers.authorization)?.[1]);
      send(res, result.status, result.body);
      return true;
    }
    const admin = route.startsWith("/admin/");
    const cancel = route.match(/^\/(orders|membership\/purchases)\/([^/]+)\/(cancel|refund)$/);
    const approve = route.match(/^\/admin\/refunds\/([^/]+)\/approve$/);
    const rejectRefund = route.match(/^\/admin\/refunds\/([^/]+)\/reject$/);
    const fixture = post && route === "/mock/membership/activate";
    const purchase = post && route === "/membership/purchases";
    const history = read && ["/membership/purchases", "/admin/membership/purchases"].includes(route);
    const quote = post && route === "/checkout/quote";
    if (path.startsWith("/api/v1/") && (quote || fixture || purchase || history ||
        (read && route === "/membership/me") || (post && (cancel || approve || rejectRefund)))) {
      const auth = requireAuth(req, res, requestId, [admin ? "admin" : "customer"]);
      if (!auth) return true;
      const user = auth.userId;
      const key = post && !quote && !fixture ? idempotencyKey() : null;
      if (post && !quote && !fixture && !key) fail("VALIDATION_ERROR", "缺少 Idempotency-Key", 400);
      const op = (...args) => persistence.operation({ userId: user, key, hash: requestHash(), requestId, refundFen: body?.refundFen, auth, token: /^Bearer (.+)$/.exec(req.headers.authorization)?.[1] }, ...args);
      let result;
      if (quote) {
        const data = await persistence.quote(user, body, requestId);
        result = { status: 200, body: envelope("OK", "成功", data, requestId) };
      } else if (fixture) {
        if (!req.socket.server.allowFixtures) fail("FORBIDDEN", "测试夹具未启用", 403);
        const p = await op("purchase", user, { ...body, agreed: true }, null);
        const pay = await persistence.preparePayment({ userId: user, purchaseId: p.body.data.purchaseId,
          payChannel: "wechat_mock", idempotencyKey: id("fixture"), requestHash: requestHash(), requestId });
        result = await persistence.simulate({ userId: user, paymentId: pay.body.data.paymentId, result: "succeeded", requestId });
        result.body.data = result.body.data.membership;
      } else if (purchase) result = await op("purchase", user, body, null);
      else if (history) result = await op("history", admin ? null : user, normalizePageSize(url.searchParams.get("pageSize")),
        Math.max(0, Number(url.searchParams.get("offset")) || 0));
      else if (approve) result = await op("approve", approve[1], body.reason, user);
      else if (rejectRefund) result = await op("reject", rejectRefund[1], body.reason, user);
      else if (cancel) result = await op("refund", user, cancel[2], cancel[1] !== "orders",
        cancel[1] !== "orders" && cancel[3] === "cancel", body.reason);
      else result = await op("me", user);
      send(res, result.status, result.body);
      return true;
    }
    if (method === "POST" && path === "/api/v1/orders") {
      const auth = requireAuth(req, res, requestId, ["customer"]);
      if (!auth) return true;
      const key = idempotencyKey();
      if (!key) {
        send(res, 400, envelope("VALIDATION_ERROR", "缺少 Idempotency-Key", null, requestId));
        return true;
      }
      const result = await persistence.createOrder({
        userId: auth.userId,
        quoteId: body.quoteId,
        agreed: body.agreed,
        remark: body.remark,
        idempotencyKey: key,
        requestHash: requestHash(),
        requestId
      });
      send(res, result.status, result.body);
      return true;
    }

    const pay = path.match(/^\/api\/v1\/(orders|membership\/purchases)\/([^/]+)\/pay$/);
    if (method === "POST" && pay) {
      const auth = requireAuth(req, res, requestId, ["customer"]);
      if (!auth) return true;
      const key = idempotencyKey();
      if (!key) {
        send(res, 400, envelope("VALIDATION_ERROR", "缺少 Idempotency-Key", null, requestId));
        return true;
      }
      const result = await persistence.preparePayment({
        userId: auth.userId,
        orderId: pay[1] === "orders" ? pay[2] : null,
        purchaseId: pay[1] === "orders" ? null : pay[2],
        payChannel: body.payChannel,
        idempotencyKey: key,
        requestHash: requestHash(),
        requestId
      });
      send(res, result.status, result.body);
      return true;
    }

    const simulate = path.match(/^\/api\/v1\/mock\/payments\/([^/]+)\/(succeed|fail|cancel|pending)$/);
    if (method === "POST" && simulate) {
      const auth = requireAuth(req, res, requestId, ["customer"]);
      if (!auth) return true;
      const outcomes = { succeed: "succeeded", fail: "failed", cancel: "cancelled", pending: "pending" };
      const result = await persistence.simulate({
        userId: auth.userId,
        paymentId: simulate[1],
        result: outcomes[simulate[2]],
        requestId
      });
      send(res, result.status, result.body);
      return true;
    }

    const webhook = path.match(/^\/api\/v1\/webhooks\/(wechatpay|alipay)$/);
    if (method === "POST" && webhook) {
      const result = await persistence.callback(
        body,
        webhook[1] === "wechatpay" ? "wechat_mock" : "alipay_mock",
        requestId
      );
      send(res, result.status, result.body);
      return true;
    }

    const afterSalesMatch = path.match(/^\/api\/v1\/orders\/([^/]+)\/after-sales$/);
    if (method === "GET" && afterSalesMatch) {
      const auth = requireAuth(req, res, requestId, ["customer"]);
      if (!auth) return true;
      const data = await persistence.listAfterSales(afterSalesMatch[1], auth);
      send(res, 200, envelope("OK", "成功", data, requestId));
      return true;
    }
    if (method === "POST" && afterSalesMatch) {
      const auth = requireAuth(req, res, requestId, ["customer"]);
      if (!auth) return true;
      const key = idempotencyKey();
      if (!key) {
        send(res, 400, envelope("VALIDATION_ERROR", "缺少 Idempotency-Key", null, requestId));
        return true;
      }
      const result = await persistence.createAfterSale({
        userId: auth.userId,
        orderId: afterSalesMatch[1],
        description: body.description || body.text,
        kind: body.kind || "missing_item",
        key,
        hash: requestHash(),
        requestId
      });
      send(res, result.status, result.body);
      return true;
    }

    if (method === "GET" && path === "/api/v1/orders") {
      const auth = requireAuth(req, res, requestId, ["customer"]);
      if (!auth) return true;
      const data = await persistence.listOrdersForCustomer(auth.userId, auth);
      send(res, 200, envelope("OK", "成功", data, requestId));
      return true;
    }

    const orderMatch = path.match(/^\/api\/v1\/orders\/([^/]+)$/);
    if (method === "GET" && orderMatch) {
      const auth = requireAuth(req, res, requestId);
      if (!auth) return true;
      const data = await persistence.getOrder(orderMatch[1], auth);
      send(res, 200, envelope("OK", "成功", data, requestId));
      return true;
    }

    if (method === "GET" && path === "/api/v1/merchant/orders") {
      const auth = requireAuth(req, res, requestId, ["merchant"]);
      if (!auth) return true;
      const data = await persistence.listMerchantOrders(auth.merchantId);
      send(res, 200, envelope("OK", "成功", data, requestId));
      return true;
    }

    if (method === "GET" && path === "/api/v1/admin/after-sales") {
      const auth = requireAuth(req, res, requestId, ["admin"]);
      if (!auth) return true;
      const data = await persistence.listAdminAfterSales(auth, {
        status: url.searchParams.get("status") || "",
        orderId: url.searchParams.get("orderId") || "",
        requestId
      });
      send(res, 200, envelope("OK", "成功", data, requestId));
      return true;
    }

    const adminAfterSaleDecision = path.match(/^\/api\/v1\/admin\/after-sales\/([^/]+)\/decision$/);
    if (method === "POST" && adminAfterSaleDecision) {
      const auth = requireAuth(req, res, requestId, ["admin"]);
      if (!auth) return true;
      const result = await persistence.decideAfterSale({
        auth,
        ticketId: adminAfterSaleDecision[1],
        status: body.status,
        reason: body.reason,
        key: idempotencyKey(),
        hash: requestHash(),
        requestId
      });
      send(res, result.status, result.body);
      return true;
    }

    const pgProofItemMatch = path.match(/^\/api\/v1\/(?:deliveries|delivery-tasks)\/([^/]+)\/items\/([^/]+)\/proof-photo$/);
    if (method === "POST" && (path === "/api/v1/uploads/delivery-proof" || pgProofItemMatch)) {
      const auth = requireAuth(req, res, requestId, ["runner"]);
      if (!auth) return true;
      const payload = pgProofItemMatch ? { ...body, taskId: pgProofItemMatch[1] } : body;
      const data = await persistence.uploadDeliveryProof(auth, payload);
      send(res, 200, envelope("OK", "成功", data, requestId));
      return true;
    }

    if (method === "GET" && path === "/api/v1/messages") {
      const auth = requireAuth(req, res, requestId, ["customer"]);
      if (!auth) return true;
      const data = await persistence.listMessages(auth);
      send(res, 200, envelope("OK", "成功", data, requestId));
      return true;
    }

    const pgMsgReadMatch = path.match(/^\/api\/v1\/messages\/([^/]+)\/read$/);
    if (method === "POST" && pgMsgReadMatch) {
      const auth = requireAuth(req, res, requestId, ["customer"]);
      if (!auth) return true;
      const data = await persistence.markMessageRead(auth, pgMsgReadMatch[1]);
      send(res, 200, envelope("OK", "成功", data, requestId));
      return true;
    }

    if (method === "GET" && path === "/api/v1/admin/orders") {
      const auth = requireAuth(req, res, requestId, ["admin"]);
      if (!auth) return true;
      const data = await persistence.listOrdersForAdmin(auth);
      send(res, 200, envelope("OK", "成功", data, requestId));
      return true;
    }
  } catch (err) {
    if (persistenceFailure(res, requestId, err)) return true;
    throw err;
  }
  return false;
}
async function start(port, options = {}) {
  if (process.env.H404_WORKBENCH_ACCOUNTS && (process.env.H404_DB_MODE !== "postgres" || process.env.H404_MOCK_FIXTURES !== "0" || process.env.H404_WORKBENCH_ACCOUNTS !== "database")) throw Error("INVALID_ACCOUNT_MODE");
  require("../db/payment").serverAdapter();
  // Only isolated, ephemeral TEST instances accept injected simulations.
  if(options.threadReview!==undefined&&port!==0)throw Error("INVALID_THREAD_REVIEW_CONFIG");
  const reviewGate=require("./lib/thread_review").createGate(
    options.threadReview===undefined?{simulate:()=>"allow"}:options.threadReview);
  if (!["127.0.0.1", "localhost", "::1"].includes(HOST))
    throw new Error("Mock requires loopback H404_MOCK_HOST");
  if (options.phonePool) require("../deploy/phone").validate(process.env);
  else if (process.env.APP_ENV && !options.testSchema)
    require("../deploy/config").validate();
  let persistence = options.persistence || null;
  let pool;
  if (!persistence && process.env.H404_DB_MODE === "postgres") {
    pool = options.phonePool || require("../db/pool").createPool(options.testSchema
      ? { test: true, schema: options.testSchema } : {});
    persistence = require("../db/pg_orders").createOrderPersistence({
      db: require("../db/dal").createDal(pool),
      loginTransport: options.testSchema ? options.loginTransport : undefined,
    });
  }
  if (port === 0) state = createState();
  if (!options.lazyInit && persistence && typeof persistence.init === "function") await persistence.init();
  // PG mock binds to loopback only. Ignore forwarded IP headers.
  const limit = Number(process.env.H404_PG_REQUESTS_PER_MINUTE ?? 60000);
  if (pool && (!Number.isSafeInteger(limit) || limit < 1)) throw Error("INVALID_RATE_LIMIT");
  const probes = pool && require("../deploy/probes");
  let initialized;
  async function dispatch(req, res) {
    if (pool && options.lazyInit && req.url.split("?")[0] !== "/api/v1/health") {
      initialized ??= persistence.init().catch(error => {
        initialized = undefined;
        throw error;
      });
      await initialized;
    }
    return handle(req, res, reviewGate);
  }
  const windows = new Map();
  const server = http.createServer((req, res) => {
    if (pool) {
      if (options.instanceId) res.setHeader("X-Instance-Id", options.instanceId);
      if (options.logging) probes.log(res, pool);
      if (req.method === "GET" && ["/healthz", "/readyz"].includes(req.url)) {
        return probes.check(pool, req.url).then(ok => send(res, ok ? 200 : 503, { ok }));
      }
      const ip = req.socket.remoteAddress;
      const now = performance.now();
      let bucket = windows.get(ip);
      if (!bucket || now >= bucket.until) {
        for (const [key, value] of windows) if (now >= value.until) windows.delete(key);
        bucket = { count: 0, until: now + 60000 };
        windows.set(ip, bucket);
      }
      if (++bucket.count > limit) {
        res.setHeader("Retry-After", Math.ceil((bucket.until - now) / 1000));
        return send(res, 429, envelope("RATE_LIMITED", "请求过于频繁", null, requestIdOf(req)));
      }
    }
    dispatch(req, res).catch((err) => {
      if (res.headersSent) res.destroy();
      else if (pool && probes.unavailable(err))
        send(res, 503, envelope("DB_UNAVAILABLE", "数据库暂不可用", null, requestIdOf(req)));
      else send(res, 500, envelope("INTERNAL", "服务异常", null, requestIdOf(req)));
      if (persistence) console.error(JSON.stringify({ event: "PG_REQUEST_FAILED" }));
      else console.error(JSON.stringify({ event: "MOCK_REQUEST_FAILED" }));
    });
  });
  if (pool) server.once("close", () => { server.drained = pool.end(); });
  server.h404Persistence = persistence;
  Object.defineProperty(server, "h404State", { get: () => state, enumerable: false });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.allowFixtures = port === 0 || process.env.H404_MOCK_FIXTURES === "1";
    server.listen(port ?? PORT, HOST, () => { server.off("error", reject); resolve(server); });
  });
}

if (require.main === module) {
  start(PORT).then(() => {
    console.log("H404 mock listening on http://" + HOST + ":" + PORT);
    console.log("Mock only: live payment / membership billing / settlement / voice / publish are closed.");
  }).catch((error) => {
    console.error(error.message === "Mock requires loopback H404_MOCK_HOST"
      ? "Mock requires loopback H404_MOCK_HOST" : "MOCK_START_FAILED");
    process.exitCode = 1;
  });
}

module.exports = { start, PORT, HOST };

function commerceRoute(req, res, requestId, url, body, service) {
  const path = url.pathname.slice("/api/v1".length);
  if (!url.pathname.startsWith("/api/v1/")) return false;
  const read = req.method === "GET";
  const post = req.method === "POST";
  const simulate = path.match(/^\/mock\/payments\/([^/]+)\/(succeed|fail|cancel|pending)$/);
  const webhook = path.match(/^\/webhooks\/(wechatpay|alipay)$/);
  const pay = path.match(/^\/(orders|membership\/purchases)\/([^/]+)\/pay$/);
  const cancel = path.match(/^\/(orders|membership\/purchases)\/([^/]+)\/(cancel|refund)$/);
  const approve = path.match(/^\/admin\/refunds\/([^/]+)\/approve$/);
  const admin = path.startsWith("/admin/");
  const limit = Math.max(1, Math.min(50, Number(url.searchParams.get("pageSize")) || 20));
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  let run;
  if (read && path === "/membership/me") run = user => service.me(user);
  if (read && ["/membership/purchases", "/admin/membership/purchases"].includes(path)) {
    run = user => service.history(admin ? null : user, limit, offset);
  }
  if (post && path === "/membership/purchases") run = user => service.purchase(user, body);
  if (post && path === "/orders") run = user => service.createOrder(user, body);
  const quote = post && path === "/checkout/quote";
  if (quote) run = user => service.quote(user, body);
  if (post && pay) run = user => service.prepare(user, pay[2], pay[1] !== "orders", body.payChannel);
  if (post && cancel && (cancel[1] !== "orders" || cancel[3] === "cancel")) {
    const standalone = cancel[1] !== "orders";
    run = user => service.refund(user, cancel[2], standalone, body.reason, standalone && cancel[3] === "cancel");
  }
  if (post && approve) run = user => service.approve(approve[1], user, body.reason);
  if (post && webhook) run = () => service.callback(body, webhook[1] === "wechatpay" ? "wechat_mock" : "alipay_mock");
  if (post && path === "/webhooks/printer") {
    send(res, 200, envelope("OK", "成功", { mock: true, accepted: true }, requestId));
    return true;
  }
  if (post && simulate) {
    const outcomes = { succeed: "succeeded", fail: "failed", cancel: "cancelled", pending: "pending" };
    run = user => service.simulate(user, simulate[1], outcomes[simulate[2]]);
  }
  // Retain the legacy fixture only for isolated contract tests, using the same receipt verifier.
  const fixture = post && path === "/mock/membership/activate";
  if (fixture) run = user => {
    if (!req.socket.server.allowFixtures) fail("FORBIDDEN", "测试夹具未启用", 403);
    const p = service.purchase(user, { ...body, agreed: true });
    const pay = service.prepare(user, p.purchaseId, true, "wechat_mock");
    return service.simulate(user, pay.paymentId, "succeeded").membership;
  };
  if (!run) return false;
  const legacy = simulate && simulate[2] === "succeed" && !req.headers.authorization && req.socket.server.allowFixtures;
  const auth = webhook || legacy ? { userId: "usr_customer_demo" } :
    requireAuth(req, res, requestId, [admin ? "admin" : "customer"]);
  if (!auth) return true;
  const handle = () => {
    const data = read || quote ? run(auth.userId) : transaction(() => run(auth.userId));
    return { status: 200, body: envelope("OK", "成功", data, requestId) };
  };
  try {
    if (read || quote || webhook || simulate || fixture) send(res, 200, handle().body);
    else withIdempotency(req, auth, body, requestId, res, handle);
  } catch (err) {
    if (err.verified) {
      const result = transaction(() => service.compensate(err.verified));
      send(res, 200, envelope("OK", "已转退款核对", result, requestId));
      return true;
    }
    if (!err.status) throw err;
    if (webhook) emit({
      eventId: id("evt"), eventType: "payment.exception", aggregateType: "payment",
      aggregateId: state.payments.has(body.paymentId) ? body.paymentId : id("unknown"),
      aggregateVersion: nextSeq(), requestId, data: { code: err.code, mock: true }
    });
    send(res, err.status, envelope(err.code, err.message, err.data || null, requestId));
  }
  return true;
}
