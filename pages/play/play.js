const taste = require("../../utils/taste");
const { statusText } = require("../../utils/hours");
const { dorms } = require("../../data/dorms");
const { dayKey, alreadyDrawn, drawPrize, lotteryHint } = require("../../utils/lottery");
const { STUDENT_STEPS } = require("../../utils/handoff");
const { shareCard } = require("../../utils/share");
const TASKS = [
  { id: "dorm", title: "任务：请一寝室吃", desc: "完成后发崩溃星期三券（人工核销）", cta: "去卡券", done: false },
  { id: "lid", title: "任务：扫盒盖码复购", desc: "扫盒盖上的码，再来一单", cta: "去点餐", done: false },
  { id: "ugc", title: "任务：开箱真图发群", desc: "拍开箱真图发到寝室群", cta: "领感谢券", done: false },
  { id: "sticker", title: "任务：楼道贴纸扫码", desc: "楼道黄贴纸，扫了进本栋群", cta: "我扫过了", done: false },
  { id: "meme", title: "任务：崩溃星期三段子", desc: "写一句崩溃星期三梗 · 精选发群，每天最多 2 条", cta: "我要投稿", done: false },
  { id: "asset", title: "任务：发盒盖/贴纸素材", desc: "分享盒盖或贴纸图，领取素材包", cta: "领素材包", done: false },
  { id: "captain", title: "招募：本栋楼长", desc: "每栋 1 人 · 真住本栋", cta: "我感兴趣", done: false }
];

Page({
  data: {
    dorms,
    tasks: TASKS,
    lotResult: "",
    drawnToday: false,
    isWed: false,
    hook: taste.hook,
    tasteLine: taste.line,
    hoursText: statusText(),
    wedHint: "",
    steps: STUDENT_STEPS
  },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 2 });
    }
    const doneMap = wx.getStorageSync("h404_tasks") || {};
    const tasks = TASKS.map((t) => ({ ...t, done: !!doneMap[t.id] }));
    const day = dayKey(new Date());
    const lot = wx.getStorageSync("h404_lot") || {};
    const isWed = new Date().getDay() === 3;
    const drawn = alreadyDrawn(lot, day);
    this.setData({
      tasks,
      hoursText: statusText(),
      drawnToday: drawn,
      lotResult: drawn ? (lot.result || "") : "",
      isWed,
      wedHint: lotteryHint(isWed)
    });
  },
  onLoad() {
    this.resizeScene();
  },
  onResize() {
    this.resizeScene();
  },
  resizeScene() {
    const { windowWidth: w, windowHeight: h, screenHeight, safeArea } = wx.getWindowInfo();
    const capsule = wx.getMenuButtonBoundingClientRect();
    const bottom = w * 90 / 750 + Math.max(w * .04, safeArea ? screenHeight - safeArea.bottom : 0);
    const available = h - bottom - capsule.bottom;
    // Leave room for the raised tab icon and the button below the artwork.
    const width = Math.min(w, (available - w * .068) * 850 / 1490);
    this.setData({
      titleTop: capsule.top, titleHeight: capsule.height, stage: h - bottom,
      width, start: capsule.bottom + (available - width * 1490 / 850 - w * .065) / 2
    });
  },
  showPrize() {
    wx.navigateTo({ url: "/pages/coupons/coupons" });
  },
  showRules() {
    wx.showModal({
      title: "活动规则",
      content: "每天可抽 1 次，不扣钱。图中手表和显示器仅为画面装饰，实际奖品为餐饮券，由班长核销。\n" + this.data.wedHint,
      showCancel: false
    });
  },
  drawLot() {
    if (this.data.drawing) return;
    this.setData({ drawing: true });
    try {
      this.resolveDraw();
    } finally {
      this.unlock = setTimeout(() => this.setData({ drawing: false }), 550);
    }
  },
  onUnload() {
    clearTimeout(this.unlock);
  },
  showExhausted(lot) {
    this.setData({ lotResult: lot.result || "", drawnToday: true });
    wx.showToast({ title: "今天已经抽过", icon: "none" });
  },
  resolveDraw() {
    const day = dayKey(new Date());
    const lot = wx.getStorageSync("h404_lot") || {};
    if (alreadyDrawn(lot, day)) {
      this.showExhausted(lot);
      return;
    }
    const prize = drawPrize(Math.random());
    wx.setStorageSync("h404_lot", { day, result: prize.text, prizeId: prize.id });
    this.setData({ lotResult: prize.text, drawnToday: true });
    wx.showModal({ title: "抽奖结果", content: prize.text, showCancel: false });
  },
  doTask(e) {
    const id = e.currentTarget.dataset.id;
    const doneMap = wx.getStorageSync("h404_tasks") || {};
    doneMap[id] = true;
    wx.setStorageSync("h404_tasks", doneMap);
    const tasks = TASKS.map((t) => ({ ...t, done: !!doneMap[t.id] }));
    this.setData({ tasks });
    if (id === "lid" || id === "dorm" || id === "captain") {
      const url = id === "lid" ? "/pages/menu/menu" : id === "dorm" ? "/pages/coupons/coupons" : "/pages/captain/captain";
      wx.navigateTo({ url });
      return;
    }
    wx.showToast({ title: "已记下 · 班长核销", icon: "none" });
  },
  goWed() { wx.navigateTo({ url: "/pages/menu/menu?cat=wed" }); },
  onShareAppMessage() {
    return shareCard("play");
  },
  toastJoin() {
    wx.showToast({ title: "群二维码还没贴，班长贴在楼道后再进", icon: "none" });
  }
});
