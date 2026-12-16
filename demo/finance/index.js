const api = require("../utils/api");
const { stateInfo, PAYMENT_STATE_LABEL, fenToYuan, shortId } = require("../utils/format");

Page({
  data: {
    token: "finance",
    orders: [],
    pendingCount: 0,
    error: "",
    lastSync: ""
  },
  onShow() {
    this.refresh();
  },
  onPullDownRefresh() {
    this.refresh().finally(() => wx.stopPullDownRefresh());
  },
  refresh() {
    return api.request({ method: "GET", path: "/orders", token: this.data.token }).then((rows) => {
      const list = (Array.isArray(rows) ? rows : []).slice().reverse().map((o) => {
        const info = stateInfo(o.state);
        const payState = (o.payment && o.payment.state) || "unpaid";
        return {
          ...o,
          shortId: shortId(o.id),
          stateLabel: info.label,
          stateTone: info.tone,
          amountYuan: fenToYuan(o.payment && o.payment.amount),
          paymentLabel: PAYMENT_STATE_LABEL[payState] || payState
        };
      });
      list.sort((a, b) => (a.state === "refund_pending" ? -1 : b.state === "refund_pending" ? 1 : 0));
      const now = new Date();
      const pad = (n) => (n < 10 ? "0" + n : String(n));
      this.setData({
        orders: list,
        pendingCount: list.filter((o) => o.state === "refund_pending").length,
        error: "",
        lastSync: `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
      });
    }).catch((err) => {
      this.setData({ error: api.errorMessage(err) });
    });
  },
  refundOrder(e) {
    const id = e.currentTarget.dataset.id;
    const yuan = e.currentTarget.dataset.yuan;
    wx.showModal({
      title: "确认全额模拟退款？",
      content: `将为主单 #${shortId(id)} 执行全额模拟退款 ¥${yuan}（仅本地演示）`,
      confirmText: "确认退款",
      confirmColor: "#e10613",
      success: (res) => {
        if (!res.confirm) return;
        api.request({
          method: "POST",
          path: `/orders/${id}/refund`,
          data: {},
          token: this.data.token
        }).then(() => {
          wx.showToast({ title: "已退款", icon: "success" });
          return this.refresh();
        }).catch((err) => {
          wx.showToast({ title: api.errorMessage(err), icon: "none" });
        });
      }
    });
  },
  goHub() {
    wx.navigateTo({ url: "/demo/hub/index" });
  }
});
