"use strict";

const { plans, noodleIds } = require("../../../data/vip-config");

function fail(code, message, status = 409) {
  throw Object.assign(new Error(message), { code, status });
}

// Validate SKU and merchant facts again when the customer submits a quote.
function calculate(state, userId, body, member, available, plan = plans[body.channel], couponFen = body.couponId === "c2" ? 200 : 0, verifiedAddress = "addr_demo_001") {
  const { channel, addressId, couponId = null, noodleQty = 0, buyPass = false } = body;
  if (!Object.hasOwn(plans, channel) || typeof channel !== "string") fail("CHANNEL_MISMATCH", "业务频道无效", 400);
  if (addressId !== verifiedAddress || !Array.isArray(body.items) || !body.items.length || body.items.length > 200 ||
      typeof buyPass !== "boolean" || (body.passId && body.passId !== plan.passId)) {
    fail("VALIDATION_ERROR", "地址、商品或月卡无效", 400);
  }
  if (buyPass && member) fail("MEMBER_ALREADY_ACTIVE", "已有有效月卡，请重新报价");
  const merchants = new Set();
  let subtotalFen = 0;
  let cups = 0;
  const items = body.items.map(item => {
    const sku = item && state.catalog.byId.get(item.skuId);
    if (!sku || sku.status !== "on_sale" || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) {
      fail("OUT_OF_STOCK", "商品或数量不可购买", 400);
    }
    if (sku.channel !== channel) fail("CHANNEL_MISMATCH", "热食与小卖部须分开结算", 400);
    const merchant = state.merchants[sku.merchantId];
    if (!merchant || merchant.businessStatus !== "open") fail("MERCHANT_CLOSED", "门店暂停接单", 400);
    merchants.add(sku.merchantId);
    const lineSubtotalFen = sku.salePriceFen * item.quantity;
    subtotalFen += lineSubtotalFen;
    if (noodleIds.includes(sku.productId)) cups += item.quantity;
    return {
      skuId: sku.skuId, merchantId: sku.merchantId, name: sku.name,
      quantity: item.quantity, unitPriceFen: sku.salePriceFen, lineSubtotalFen
    };
  });
  if (merchants.size > 1 && !plan.allowCrossMerchant) fail("CHANNEL_MISMATCH", "该业务暂不支持跨店", 400);
  // Legacy quote clients can simulate arbitrary service counts. Never submit such a quote.
  if (!Number.isInteger(noodleQty) || noodleQty < 0 || noodleQty > 19800 ||
      (noodleQty && channel !== "convenience") || ((body.preview || buyPass) && noodleQty > cups)) {
    fail("VALIDATION_ERROR", "泡面服务数量无效", 400);
  }
  let left = noodleQty;
  for (const line of items) {
    if (!noodleIds.includes(state.catalog.byId.get(line.skuId).productId)) continue;
    line.noodleServiceQty = Math.min(left, line.quantity);
    left -= line.noodleServiceQty;
  }
  const benefit = !!member || buyPass;
  const minimumSubtotalFen = benefit ? plan.memberMinSubtotalFen : plan.minSubtotalFen;
  const shortfallFen = Math.max(0, minimumSubtotalFen - subtotalFen);
  const discountFen = Math.min(couponFen, subtotalFen);
  const deliveryFeeFen = benefit ? plan.memberDeliveryFeeFen : plan.deliveryFeeFen;
  const unit = plan.noodleServiceFeeFen || 0;
  const normalUnit = plan.normalNoodleFeeFen ?? unit;
  const memberFree = unit > 0
    ? Math.min(noodleQty, member ? available : plan.noodleFreeUsesPerPeriod || 0)
    : 0;
  const noodleFreeQty = benefit ? memberFree : 0;
  const noodlePaidQty = noodleQty - noodleFreeQty;
  const noodleServiceFeeFen = noodlePaidQty * unit;
  const normalTotalFen = subtotalFen - discountFen + plan.deliveryFeeFen + noodleQty * normalUnit;
  const memberTotalFen = subtotalFen - discountFen + plan.memberDeliveryFeeFen + (noodleQty - memberFree) * unit;
  const passFen = buyPass ? plan.priceFen : 0;
  const goodsTotalFen = benefit ? memberTotalFen : normalTotalFen;
  return {
    userId, channel, addressId, couponId, items, subtotalFen, discountFen,
    deliveryFeeFen, noodleQty, noodleFreeQty, noodlePaidQty, noodleServiceFeeFen,
    minimumSubtotalFen, shortfallFen, eligible: !shortfallFen && !left,
    memberActive: !!member, membershipId: member ? member.membershipId : null,
    remainingFreeNoodleUses: available, merchantCount: merchants.size, pricingRevision: plan.ruleVersion ?? 1,
    passId: plan.passId, buyPass, passPriceFen: plan.priceFen, passFen,
    deliverySavingFen: plan.deliveryFeeFen - deliveryFeeFen, noodleSavingFen: noodleQty * normalUnit - noodleServiceFeeFen,
    normalTotalFen, memberTotalFen, goodsTotalFen, totalFen: goodsTotalFen + passFen
  };
}

module.exports = { calculate, fail };
