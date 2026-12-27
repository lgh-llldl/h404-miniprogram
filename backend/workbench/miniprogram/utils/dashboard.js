/**
 * 首页指标派生逻辑。
 *
 * 所有派生只使用接口真实返回字段；无法从现有契约/接口可靠得到的指标由页面显示“测试占位”。
 */

const MERCHANT_COUNT_KEYS = ['pending', 'accepted', 'preparing', 'ready', 'rejected'];

function normalizeArray(value) {
  return Array.isArray(value) ? value : [];
}

function summarizeMerchantOrders(items) {
  const list = normalizeArray(items);
  const raw = {
    pending: 0,
    accepted: 0,
    preparing: 0,
    ready: 0,
    rejected: 0
  };
  list.forEach(function (order) {
    const status = order && order.kitchenStatus;
    if (Object.prototype.hasOwnProperty.call(raw, status)) {
      raw[status] += 1;
    }
  });
  return {
    total: list.length,
    pending: raw.pending,
    making: raw.accepted + raw.preparing,
    pickup: raw.ready,
    rejected: raw.rejected,
    raw: raw,
    definitions: {
      pending: 'kitchenStatus = pending',
      making: 'kitchenStatus = accepted 或 preparing',
      pickup: 'kitchenStatus = ready'
    }
  };
}

function hasPendingKitchen(order) {
  const merchantOrders = normalizeArray(order && order.merchantOrders);
  return merchantOrders.some(function (item) {
    return item && item.kitchenStatus === 'pending';
  });
}

function isDelivering(order) {
  const deliveryStatus = order && order.deliveryStatus;
  const fulfillmentStatus = order && order.fulfillmentStatus;
  return (
    deliveryStatus === 'assigned' ||
    deliveryStatus === 'picked_up' ||
    deliveryStatus === 'delivering' ||
    fulfillmentStatus === 'delivering'
  );
}

function summarizeAdminOrders(items) {
  const list = normalizeArray(items);
  let paid = 0;
  let pending = 0;
  let delivering = 0;
  let closedOrCancelled = 0;
  list.forEach(function (order) {
    if (!order) return;
    if (order.paymentStatus === 'paid') paid += 1;
    if (hasPendingKitchen(order)) pending += 1;
    if (isDelivering(order)) delivering += 1;
    if (order.fulfillmentStatus === 'cancelled' || order.paymentStatus === 'closed') {
      closedOrCancelled += 1;
    }
  });
  return {
    total: list.length,
    paid: paid,
    pending: pending,
    delivering: delivering,
    closedOrCancelled: closedOrCancelled,
    // Mock 返回的订单没有 createdAt，不能按“今日”可靠筛选。
    todayPlaceholder: true,
    exceptionPlaceholder: true,
    onlineMerchantsPlaceholder: true,
    onlineRunnersPlaceholder: true,
    definitions: {
      paid: 'paymentStatus = paid（全量 Mock 订单）',
      pending: '任一 merchantOrders[].kitchenStatus = pending',
      delivering: 'deliveryStatus ∈ {assigned, picked_up, delivering} 或 fulfillmentStatus = delivering（口径待 A 组联调确认）'
    }
  };
}

function summarizeRunnerTasks(items) {
  const list = normalizeArray(items);
  const available = list.filter(function (task) {
    return task && task.status === 'unassigned';
  });
  let quotedRewardFenTotal = 0;
  available.forEach(function (task) {
    if (typeof task.quotedRewardFen === 'number' && isFinite(task.quotedRewardFen)) {
      quotedRewardFenTotal += task.quotedRewardFen;
    }
  });
  return {
    totalReturned: list.length,
    available: available.length,
    quotedRewardFenTotal: quotedRewardFenTotal,
    items: available,
    // 以下字段在现有 OpenAPI/Mock 中没有对应读接口，不能伪造。
    workStatusPlaceholder: true,
    deliveringPlaceholder: true,
    todayCompletedPlaceholder: true,
    todayIncomePlaceholder: true
  };
}

module.exports = {
  MERCHANT_COUNT_KEYS,
  summarizeMerchantOrders,
  summarizeAdminOrders,
  summarizeRunnerTasks,
  hasPendingKitchen,
  isDelivering
};
