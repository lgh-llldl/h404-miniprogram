const taste = require("../../utils/taste");
Page({
  data: {
    faqs: [
      { q: "送到哪里？", a: "只送宿舍床位。" + taste.line + "。" },
      { q: "为什么不进柜？", a: "当面交少被偷，热食更稳；禁挂车把手。" },
      { q: "崩溃星期三是什么？", a: taste.hook + "主推四人桶 " + taste.priceHook + "，可先抽签再点。" },
      { q: "少了餐怎么办？", a: "订单详情里提交少餐退补，班长跟进。" },
      { q: "分装为什么重要？", a: taste.pack + "，到床更脆，酱不渗。" },
      { q: "营业时间？", a: "演示时间约 10:00 到次日 01:00，打烊时不能下单。" },
      { q: "券什么时候减价？", a: "满减和星期三条件写在卡上。不够、不是周三、或者袋子里没有对应餐，就不减价。" },
      { q: "床位码给谁看？", a: "骑手到门口出示。核对寝室和床位后当面交，不进柜。" }
    ]
  },
  goMenu(){ wx.navigateTo({ url: "/pages/menu/menu" }); },
  goPackaging(){ wx.navigateTo({ url: "/pages/packaging/packaging" }); }
});
