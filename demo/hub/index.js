const api = require("../utils/api");
const { copyText } = require("../utils/format");

Page({
  data: {
    baseUrl: api.getBaseUrl(),
    statusText: "未检测",
    online: false,
    storesCount: 0,
    productsCount: 0,
    staffList: [],
    tokens: [
      { role: "顾客", token: "customer", desc: "单店顾客（与 customer2 隔离）" },
      { role: "顾客2", token: "customer2", desc: "单店顾客 2" },
      { role: "跨店模拟", token: "simulator", desc: "允许下单多店（simulation=true）" },
      { role: "商户1", token: "merchant1", desc: "s1 炸鸡店" },
      { role: "商户2", token: "merchant2", desc: "s2 披萨店" },
      { role: "商户3", token: "merchant3", desc: "s3 小吃店" },
      { role: "调度管理", token: "admin", desc: "全店配置、调度、售后与审计" },
      { role: "骑手", token: "runner", desc: "配送取餐与送达（同 ID 指派）" },
      { role: "骑手2", token: "runner2", desc: "备选骑手" },
      { role: "财务", token: "finance", desc: "独立退款授权（仅主单支付记录）" }
    ]
  },
  onShow() {
    this.setData({
      baseUrl: api.getBaseUrl(),
      staffList: api.getStaffList()
    });
    this.ping();
  },
  onBaseInput(e) {
    this.setData({ baseUrl: e.detail.value });
  },
  saveBase() {
    const saved = api.setBaseUrl(this.data.baseUrl);
    this.setData({ baseUrl: saved });
    wx.showToast({ title: "服务地址已保存", icon: "none" });
    this.ping();
  },
  resetBase() {
    const saved = api.setBaseUrl(api.DEFAULT_BASE);
    this.setData({ baseUrl: saved });
    this.ping();
  },
  ping() {
    this.setData({ statusText: "检测中..." });
    api.request({ method: "GET", path: "/catalog", token: "admin" })
      .then((res) => {
        const stores = (res && res.stores) || [];
        const products = (res && res.products) || [];
        this.setData({
          online: true,
          statusText: `已连接 · ${stores.length} 店 / ${products.length} 商品`,
          storesCount: stores.length,
          productsCount: products.length
        });
      })
      .catch((err) => {
        this.setData({
          online: false,
          statusText: api.errorMessage(err)
        });
      });
  },
  openPage(e) {
    const url = e.currentTarget.dataset.url;
    if (!url) return;
    wx.navigateTo({ url });
  },
  openTab(e) {
    const url = e.currentTarget.dataset.url;
    if (!url) return;
    wx.switchTab({ url });
  },
  copyToken(e) {
    copyText(e.currentTarget.dataset.token, "Token");
  }
});
