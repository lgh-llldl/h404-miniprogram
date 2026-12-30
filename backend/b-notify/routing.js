"use strict";

const { check, id, labels, storeSummary, orderNoOf, dormSummary } = require("./facts");

const alerts = new Set([
  "payment.exception", "refund.exception", "merchant.rejected", "merchant.timeout",
  "merchant.accept_paused", "delivery.timeout", "print.failed", "notification.failed",
  "admin.exception_updated"
]);
const adminPush = new Set(["payment.succeeded", "membership.activated"]);
const ordinary = new Set(["print.requested", "entitlement.updated", "merchant.order_created",
  "merchant.accept_mode_changed", "delivery.task_opened", "delivery.item_delivered"]);

function eligible(person, order, offer = false) {
  return person.active === true && person.role === "runner" && person.onDuty === true &&
    person.campusId === order.campusId && !!order.campusId &&
    Array.isArray(person.channels) && person.channels.includes(order.channel) &&
    person.canDeliver === true && (!offer || (Number.isInteger(person.load) && person.load >= 0 &&
      person.load < 5 && (!person.load || person.tripChannel === order.channel)));
}

// Session handles and bindings are supplied by the server, never by an event or a client.
function actor(directory, handle) {
  const person = directory.sessions.get(handle);
  check(person?.active === true && typeof handle === "object" && handle !== null, "FORBIDDEN");
  return person;
}

function reference(person) {
  return id(person.role) + ":" + id(person.id);
}

function customerFor(directory, event) {
  const customerId = event.orderId && directory.customers.get(event.orderId);
  const memberId = event.membershipPurchaseId && directory.customers.get(event.membershipPurchaseId);
  if (customerId && memberId) check(customerId === memberId, "CUSTOMER_MISMATCH");
  const owner = customerId || memberId;
  if (owner && event.userId) check(owner === event.userId, "CUSTOMER_MISMATCH");
  return owner || (["membership.activated", "entitlement.updated"].includes(event.eventType) && event.userId);
}

function canView(person, msg, order, directory) {
  if (msg.recipientRef !== reference(person)) return false;
  if (person.role === "merchant") return !!person.merchantId && person.merchantId === msg.merchantId;
  if (person.role === "customer") {
    const target = msg.orderId || msg.membershipPurchaseId;
    return !target || directory.customers.get(target) === person.id;
  }
  if (person.role !== "runner") return true;
  if (!order || msg.taskId !== order.taskId || !eligible(person, order)) return false;
  return msg.purpose === "available" ? order.offered && eligible(person, order, true) :
    order.runnerId === person.id;
}

function routes(event, order, view, directory) {
  const type = event.eventType;
  const result = [];
  const people = [...directory.sessions.values()].filter(p => p.active === true);
  const kind = event.aggregateType;
  const customer = customerFor(directory, event);
  const sub = order?.stores.find(s => s.id === event.merchantOrderId);
  const delivery = type.startsWith("delivery.");
  const changed = type === "delivery.task_updated";
  const cancelled = type === "order.cancelled";
  const issue = alerts.has(type) || ["exception", "missing", "abnormal", "failed", "pending_review"].includes(event.status);
  const message = labels[type] + (changed || type === "refund.updated" ? "（" + event.status + "）" : "");
  const internal = kind === "runner_trip" || type === "admin.exception_updated" ||
    type === "refund.exception" || type === "payment.exception" || type === "notification.failed";
  const terminal = order?.cancelled || ["cancelled", "delivered"].includes(order?.delivery);
  const staleTask = delivery && event.taskId && order?.taskId !== event.taskId;
  const linkedTask = event.taskId || order?.taskId || null;

  function emit(person, channel, purpose, summary, store = sub, once = null) {
    const merchantId = store?.merchantId ?? event.merchantId ?? null;
    result.push({
      recipientRef: reference(person), channel, purpose, summary, once,
      merchantOrderId: store?.id ?? null, merchantId, taskId: linkedTask
    });
  }
  function staff(summary, purpose, includeAdmin) {
    for (const p of people) {
      if (p.role === "owner" || (includeAdmin && p.role === "admin")) {
        emit(p, "mock_staff", purpose, summary);
      }
    }
  }
  function merchants(stores, purpose, summary) {
    for (const store of stores) {
      for (const p of people) {
        if (p.role === "merchant" && p.merchantId === store.merchantId && p.onDuty === true) {
          emit(p, "mock_merchant", purpose, summary, store);
        }
      }
    }
  }
  function progress(summary, purpose = "progress") {
    for (const p of people) {
      if (p.role === "customer" && p.id === customer) emit(p, "mock_page", purpose, summary);
    }
  }
  const obsolete = terminal && ["merchant.accepted", "merchant.ready", "delivery.claimed", "delivery.picked_up"].includes(type);
  if (!ordinary.has(type) && !staleTask && !obsolete) staff(message, "notice", issue || adminPush.has(type));
  if (internal || staleTask) return result;
  if (type === "payment.succeeded" || type === "membership.activated" || type === "entitlement.updated") {
    progress(message, type === "payment.succeeded" ? "paid" : "membership");
    return result;
  }
  if (type === "merchant.accept_mode_changed") {
    if (event.merchantId) merchants([{ merchantId: event.merchantId }], "settings", message);
    return result;
  }
  if (!order) {
    if (type === "refund.updated") progress(message);
    return result;
  }

  const affected = sub ? [sub] : order.stores;
  const assigned = ["assigned", "picked_up", "delivering"].includes(order.delivery);
  if (type === "delivery.task_opened") {
    order.campusId = event.campusId;
    const valid = order.stores.length === event.merchantCount &&
      order.stores.every(s => ["accepted", "preparing", "ready"].includes(s.status));
    order.blocked = !valid;
    order.offered = valid && !order.cancelled && order.paymentStatus === "paid" && order.delivery === "unassigned";
    if (!valid && !terminal) staff("取餐点与门店子单不一致，暂停展示并核对", "incomplete_task", true);
    if (order.offered) {
      const ono = orderNoOf(view);
      const dorm = dormSummary(view);
      const runnerText = [ono ? "订单号 " + ono : "", dorm, message].filter(Boolean).join(" · ");
      for (const p of people) if (eligible(p, order, true)) emit(p, "mock_runner", "available", runnerText);
    }
  }

  if (cancelled) {
    // PG emits per store. The in-memory Mock emits a single parent cancellation.
    merchants(affected.filter(s => s.status === "cancelled" || order.cancelled), "stop", "订单取消，请停止制作");
    if (!sub || order.stores.every(s => s.status === "cancelled")) order.cancelled = true;
    order.offered = false;
    progress(sub ? "门店子单已取消" : message);
  } else if (type === "refund.updated") {
    progress(message);
    if (!event.membershipPurchaseId) {
      merchants(affected, "refund", message);
    }
  } else if (type === "merchant.order_created" && order.paymentStatus === "paid" && !terminal &&
      !["rejected", "cancelled"].includes(sub.status)) {
    const ono = orderNoOf(view);
    const merchantText = (ono ? "订单号 " + ono + " · " : "") + "本店订单 · " + storeSummary(view, sub);
    merchants([sub], "new_order", merchantText);
  } else if (type === "merchant.accepted" && !terminal) {
    progress("门店已接单");
  } else if (type === "merchant.ready" && !terminal && sub.status === "ready") {
    progress(order.stores.every(s => s.status === "ready") ? "全部门店已出餐" : "部分门店已出餐");
  } else if (type === "merchant.rejected") {
    progress(message);
  }
  if (issue && (type.startsWith("merchant.") || type === "print.failed" || delivery)) {
    merchants(affected, "exception", message);
  }

  // There is no merchant.preparing event in v1. Notify on an observed sub-order
  // transition only. A parent's preparing status cannot establish which shop started.
  for (const store of order.stores) {
    if (!terminal && store.status === "preparing") {
      for (const p of people) if (p.role === "owner") emit(p, "mock_staff", "preparing",
        "门店制作中（子单状态）", store, "preparing:" + store.id);
    }
  }
  if (type === "delivery.claimed" || (changed && event.status === "assigned")) {
    order.offered = false;
    if (assigned && !order.blocked) {
      order.runnerId = event.runnerId;
      if (type === "delivery.claimed") {
        merchants(order.stores.filter(s => !["rejected", "cancelled"].includes(s.status)), "claimed", message);
        progress(message);
      }
    }
  }
  if (type === "delivery.picked_up" && !terminal) progress(message);
  if (changed) {
    order.offered = false;
    if (event.status === "cancelled") merchants(affected, "task_cancelled", "配送任务已取消，请核对");
    if (!issue && event.status !== "assigned") progress(message);
  }
  if (type === "delivery.completed") {
    order.offered = false;
    check(order.delivery === "delivered" && !order.cancelled, "DELIVERY_NOT_CONFIRMED");
    progress(message);
    // A grant is bound to an account AND an order. No push on a partial drop-off.
    const grant = directory.grants.get(order.orderId);
    if (grant?.userId === customer && grant.authorized === true && grant.grantId) {
      for (const p of people) if (p.role === "customer" && p.id === customer) {
        emit(p, "mock_subscription", "delivered", message, null, "grant:" + id(grant.grantId));
      }
    }
  }
  const runner = people.find(p => p.role === "runner" && p.id === order.runnerId && eligible(p, order));
  if (runner && !order.blocked) {
    if (cancelled || changed || type === "delivery.timeout" || type === "merchant.rejected" ||
        (type === "refund.updated" && !event.membershipPurchaseId && !terminal)) {
      emit(runner, "mock_runner", "change", message);
    }
    if (!terminal && order.delivery === "assigned" &&
        ["merchant.ready", "delivery.claimed", "delivery.task_updated"].includes(type)) {
      // Snapshot + incremental merge also handles ready-before-claim and reconnect.
      for (const store of type === "merchant.ready" ? [sub] : order.stores) if (store.status === "ready") {
        emit(runner, "mock_runner", "ready", "本任务有门店已出餐", store,
          ["ready", order.taskId, store.id, runner.id].join(":"));
      }
    }
  }
  return result;
}

module.exports = { routes, actor, eligible, canView };
