const taste = require("../../utils/taste");
const { statusText, isOpen } = require("../../utils/hours");
const { dorms } = require("../../data/dorms");
const { shareCard } = require("../../utils/share");

function localDay() {
  const d = new Date();
  const pad = (x) => (x < 10 ? "0" + x : "" + x);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
const TASKS = [
  { id: "dorm", title: "任务：请一寝室吃", desc: "完成后发崩溃星期三券（人工核销）", cta: "去卡券", done: false },
  { id: "lid", title: "任务：扫盒盖码复购", desc: "扫盒盖上的码，再来一单", cta: "去点餐", done: false },
  { id: "ugc", title: "任务：开箱真图发群", desc: "拍开箱真图发到寝室群", cta: "领感谢券", done: false },
  { id: "sticker", title: "任务：楼道贴纸扫码", desc: "黄贴纸拉群", cta: "看投放点", done: false },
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
    wedHint: ""
  },
  onShow() {
    if (typeof this.getTabBar === "function" && this.getTabBar()) {
      this.getTabBar().setData({ selected: 1 });
    }
    const doneMap = wx.getStorageSync("h404_tasks") || {};
    const tasks = TASKS.map((t) => ({ ...t, done: !!doneMap[t.id] }));
    const day = localDay();
    const lot = wx.getStorageSync("h404_lot") || {};
    const isWed = new Date().getDay() === 3;
    this.setData({
      tasks,
      drawnToday: lot.day === day,
      lotResult: lot.day === day ? lot.result : "",
      isWed,
      wedHint: isWed ? "今天就是崩溃星期三 · 抽签+点桶更应景" : "周三开放主推节奏 · 也可先抽签攒券"
    });
  },
  drawLot() {
    const day = localDay();
    const lot = wx.getStorageSync("h404_lot") || {};
    if (lot.day === day) {
      this.setData({ lotResult: lot.result, drawnToday: true });
      wx.showToast({ title: "今日已抽过", icon: "none" });
      return;
    }
    const pool = [
      "未中签 · 明天再来，先去点个独行盒",
      "小奖：多酱两包券（人工核销）",
      "中签！崩溃四人桶 39.9 券（人工核销）",
      "未中签 · 转发寝室群再攒人品",
      "小奖：薯条分装券"
    ];
    // soft pity: ~18% big prize
    let result;
    if (Math.random() < 0.18) result = pool[2];
    else result = pool[Math.floor(Math.random() * pool.length)];
    wx.setStorageSync("h404_lot", { day, result });
    this.setData({ lotResult: result, drawnToday: true });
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
    wx.showToast({ title: "班长建群后贴码", icon: "none" });
  }
});
