const config = require('../../../config/index');
const adminApi = require('../../../api/admin');
const guard = require('../../../session/guard');
const manager = require('../../../session/manager');
const format = require('../../../utils/format');
const dashboard = require('../../../utils/dashboard');

const ROLE = 'admin';

const ADMIN_PANELS = [
  { key: 'identities', title: '身份审核与绑定', desc: '商家/店员/跑腿员启停与绑定', url: '/pages/admin/identities/index' },
  { key: 'rules', title: '超时与费率配置', desc: '超时提醒、电话升级、跑腿阶梯费率', url: '/pages/admin/rules/index' },
  { key: 'after-sales', title: '售后与退款审核', desc: '少餐工单处理与退款人工审批', url: '/pages/admin/after-sales/index' },
  { key: 'settlement', title: '对账与周结报表', desc: '每日汇总、应付核对与周结模拟', url: '/pages/admin/settlement/index' }
];

const PAYMENT_LABELS = {
  unpaid: '待支付',
  paid: '已支付',
  closed: '已关闭',
  refund_pending: '退款中',
  partially_refunded: '部分退款',
  refunded: '已退款'
};

const FULFILLMENT_LABELS = {
  pending_payment: '待支付',
  paid: '已支付',
  preparing: '备餐中',
  ready: '待取餐',
  delivered: '已送达',
  cancelled: '已取消',
  delivering: '配送中'
};

const DELIVERY_LABELS = {
  unassigned: '待领取',
  assigned: '已分配',
  picked_up: '已取餐',
  delivering: '配送中',
  delivered: '已送达',
  cancelled: '已取消'
};

function describeError(error) {
  if (!error) return '未知错误';
  const code = error.code ? '[' + error.code + '] ' : '';
  return code + (error.message || '请求失败');
}

function displayValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

function paymentTagType(status) {
  if (status === 'paid') return 'success';
  if (status === 'refund_pending' || status === 'unpaid' || status === 'partially_refunded') return 'warn';
  if (status === 'refunded' || status === 'closed') return 'muted';
  return 'neutral';
}

function mapKitchenSummary(merchantOrders) {
  const rows = Array.isArray(merchantOrders) ? merchantOrders : [];
  return rows.map(function (row, index) {
    const raw = row || {};
    return {
      key: String(raw.merchantOrderId || index),
      merchantOrderId: displayValue(raw.merchantOrderId),
      merchantId: displayValue(raw.merchantId),
      kitchenStatusLabel: format.kitchenStatusLabel(raw.kitchenStatus),
      pickupCode: displayValue(raw.pickupCode)
    };
  });
}

function mapOrder(order, index) {
  const raw = order || {};
  const merchantOrders = mapKitchenSummary(raw.merchantOrders);
  const hasPending = merchantOrders.some(function (row) {
    return row.kitchenStatusLabel === format.kitchenStatusLabel('pending');
  });
  const deliveryStatus = raw.deliveryStatus || '';
  const fulfillmentStatus = raw.fulfillmentStatus || '';
  let fulfillmentText = FULFILLMENT_LABELS[fulfillmentStatus] || fulfillmentStatus || '—';
  if (deliveryStatus) {
    fulfillmentText = DELIVERY_LABELS[deliveryStatus] || deliveryStatus;
  }
  return {
    key: String(raw.orderId || index),
    orderId: displayValue(raw.orderId),
    orderNo: displayValue(raw.orderNo),
    channelLabel: format.channelLabel(raw.channel),
    totalText: format.formatCurrencyFen(raw.totalFen),
    paymentStatus: raw.paymentStatus || '',
    paymentLabel: PAYMENT_LABELS[raw.paymentStatus] || raw.paymentStatus || '未知支付状态',
    paymentTagType: paymentTagType(raw.paymentStatus),
    fulfillmentStatus: fulfillmentStatus,
    deliveryStatus: deliveryStatus,
    fulfillmentText: fulfillmentText,
    hasPendingKitchen: hasPending,
    addressText: raw.address && typeof raw.address === 'object'
      ? [raw.address.campusName || raw.address.campusId || '', raw.address.building || raw.address.detail || '']
          .filter(Boolean).join(' · ')
      : (raw.address ? String(raw.address) : ''),
    merchantOrders: merchantOrders
  };
}

function optionalFetch(promise) {
  return promise.then(
    function (res) {
      return { ok: true, items: res && res.data && Array.isArray(res.data.items) ? res.data.items : [] };
    },
    function () {
      return { ok: false, items: [] };
    }
  );
}

Page({
  data: {
    envLabel: '',
    roleLabel: '管理员',
    actorId: '',
    mock: false,
    expiryText: '—',
    expiryNote: '',

    panels: ADMIN_PANELS,
    loading: false,
    // 首次成功加载后，再次刷新或从子页面返回时指标卡保留上次数值，不再先变成“…”闪一下。
    loadedOnce: false,
    loadError: '',
    lastLoadedAt: '',
    orders: [],
    summary: {
      total: 0,
      paid: 0,
      pending: 0,
      delivering: 0,
      closedOrCancelled: 0
    },
    ops: {
      loaded: false,
      openAfterSales: 0,
      pendingRefunds: 0,
      openExceptions: 0,
      activeMerchants: 0,
      activeRunners: 0
    }
  },

  onLoad: function () {
    this._loadSeq = 0;
    this._sessionKey = '';
    this._loggingOut = false;
  },

  onShow: function () {
    this.loadData(false);
  },

  onUnload: function () {
    this._loadSeq += 1;
  },

  onPullDownRefresh: function () {
    this.loadData(true);
  },

  onRefresh: function () {
    this.loadData(false);
  },

  onNavigate: function (event) {
    const url = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.url
      : '';
    if (!url || typeof wx === 'undefined') return;
    if (typeof wx.navigateTo === 'function') {
      wx.navigateTo({
        url: url,
        fail: function () {
          if (typeof wx.reLaunch === 'function') wx.reLaunch({ url: url });
        }
      });
    } else if (typeof wx.reLaunch === 'function') {
      wx.reLaunch({ url: url });
    }
  },

  onLogout: function () {
    if (this._loggingOut) return;
    this._loggingOut = true;
    this._loadSeq += 1;
    this._sessionKey = '';
    this.setData({
      orders: [],
      loadError: '',
      loading: false,
      loadedOnce: false,
      summary: { total: 0, paid: 0, pending: 0, delivering: 0, closedOrCancelled: 0 },
      ops: { loaded: false, openAfterSales: 0, pendingRefunds: 0, openExceptions: 0, activeMerchants: 0, activeRunners: 0 }
    });
    manager.logout().finally(() => {
      this._loggingOut = false;
      guard.redirectToEntry('logged_out');
    });
  },

  applySessionView: function (session) {
    const runtime = config.getConfig();
    const expiryText = format.formatDateTime(session.expiresAt);
    const expiryNote = format.expirySourceNote(session.expirySource);
    const key = [session.token, session.role, session.actorId].join('|');
    const changed = this._sessionKey && this._sessionKey !== key;
    this._sessionKey = key;
    const patch = {
      envLabel: runtime.label,
      roleLabel: format.roleLabel(session.role),
      actorId: session.actorId || '—',
      mock: Boolean(session.mock),
      expiryText: expiryText,
      expiryNote: expiryNote
    };
    if (changed) {
      patch.orders = [];
      patch.loadedOnce = false;
      patch.loadError = '';
      patch.summary = { total: 0, paid: 0, pending: 0, delivering: 0, closedOrCancelled: 0 };
    }
    this.setData(patch);
  },

  loadData: function (fromPullDown) {
    const access = guard.ensurePageAccess(ROLE);
    if (!access.allowed) {
      if (fromPullDown && typeof wx !== 'undefined' && typeof wx.stopPullDownRefresh === 'function') {
        wx.stopPullDownRefresh();
      }
      return;
    }

    const session = access.session;
    this.applySessionView(session);

    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    this.setData({ loading: true, loadError: '' });

    Promise.all([
      adminApi.getOrders(),
      optionalFetch(adminApi.getAfterSales()),
      optionalFetch(adminApi.getRefunds()),
      optionalFetch(adminApi.getExceptions()),
      optionalFetch(adminApi.getMerchants()),
      optionalFetch(adminApi.getRunners())
    ]).then(([ordersRes, afterSalesRes, refundsRes, exceptionsRes, merchantsRes, runnersRes]) => {
      if (seq !== this._loadSeq) return;
      const rawOrders = ordersRes && ordersRes.data && Array.isArray(ordersRes.data.items)
        ? ordersRes.data.items
        : [];
      const summary = dashboard.summarizeAdminOrders(rawOrders);
      const opsLoaded = afterSalesRes.ok || refundsRes.ok || exceptionsRes.ok || merchantsRes.ok || runnersRes.ok;
      const ops = {
        loaded: opsLoaded,
        openAfterSales: afterSalesRes.items.filter(function (t) {
          return t.status === 'open' || t.status === 'in_review';
        }).length,
        pendingRefunds: refundsRes.items.filter(function (r) {
          return r.status === 'pending' || r.status === 'pending_review';
        }).length,
        openExceptions: exceptionsRes.items.filter(function (e) {
          return e.status === 'open';
        }).length,
        activeMerchants: merchantsRes.items.filter(function (m) {
          return m.business_status === 'open';
        }).length,
        activeRunners: runnersRes.items.filter(function (r) {
          return r.status === 'active';
        }).length
      };
      this.setData({
        loading: false,
        loadedOnce: true,
        orders: rawOrders.map(mapOrder),
        summary: summary,
        ops: ops,
        lastLoadedAt: format.formatDateTime(Date.now())
      });
    }).catch((error) => {
      if (seq !== this._loadSeq) return;
      this.setData({ loading: false });
      const handled = guard.handleAuthError(error, ROLE);
      if (handled && handled.handled) return;
      this.setData({ loadError: describeError(error) });
    }).finally(() => {
      if (fromPullDown && typeof wx !== 'undefined' && typeof wx.stopPullDownRefresh === 'function') {
        wx.stopPullDownRefresh();
      }
    });
  }
});
