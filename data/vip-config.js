// 两端共用展示与 Mock 定价配置。实际应付、额度和有效期以服务端响应为准。
const common = {
  priceFen: 399, days: 30, autoRenew: false, mockBilling: true,
  memberMinSubtotalFen: 0, memberDeliveryFeeFen: 0
};

function yuan(fen) {
  return (fen / 100).toFixed(2);
}

function plan(fields) {
  const p = { ...common, ...fields };
  const free = p.noodleFreeUsesPerPeriod;
  const benefits = [
    { icon: "bag", title: "免起送", text: "不受" + p.minSubtotalFen / 100 + "元起送金额限制" },
    { icon: "ride", title: "免配送", text: "有效期内免" + p.business + "配送费" }
  ];
  if (free) benefits.push({
    icon: "cup", title: "泡面服务",
    text: "每周期赠送" + free + "次，超出后" + p.noodleServiceFeeFen / 100 + "元/次"
  });
  return {
    ...p, durationSeconds: p.days * 86400, price: yuan(p.priceFen), benefits,
    name: p.business + "月卡",
    summary: free ? "免起送 · 免配送 · 免费泡面" + free + "次" : "免起送门槛 · 免配送费"
  };
}

const plans = {
  hot_food: plan({
    planId: "plan_hot_food", passId: "hot_food_pass", channel: "hot_food",
    business: "热食直达", english: "HOT FOOD PASS", icon: "box",
    minSubtotalFen: 1500, deliveryFeeFen: 100, allowCrossMerchant: true
  }),
  convenience: plan({
    planId: "plan_convenience", passId: "dorm_store_pass", channel: "convenience",
    business: "小卖部", english: "DORM STORE PASS", icon: "cup",
    minSubtotalFen: 750, deliveryFeeFen: 50, allowCrossMerchant: null,
    noodleFreeUsesPerPeriod: 5, noodleServiceFeeFen: 100
  })
};

const noodleIds = ["shop-noodles", "shop-05-qiehuang-noodles", "shop-06-tongyi-noodles"];

module.exports = { plans, yuan, noodleIds };
