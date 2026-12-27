const config = require('../../../config/index');
const adminApi = require('../../../api/admin');
const guard = require('../../../session/guard');
const manager = require('../../../session/manager');
const format = require('../../../utils/format');
const dashboard = require('../../../utils/dashboard');

const ROLE = 'admin';

const PAYMENT_LABELS = {
  unpaid: '待支付',
  paid: '已支付',
  closed: '已关闭',
  refund_pending: '退款中',
  refunded: '已退款'
};

const FULFILLMENT_LABELS = {
  pending_payment: '待支付',
  paid: '已支付',
  preparing: '备餐中',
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
  if (status === 'refund_pending' || status === 'unpaid') return 'warn';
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

Page({
  data: {
    envLabel: '',
    roleLabel: '管理员',
    actorId: '',
    mock: false,
    expiryText: '—',
    expiryNote: '',

    loading: false,
    loadError: '',
    lastLoadedAt: '',
    orders: [],
    summary: {
      total: 0,
      paid: 0,
      pending: 0,
      delivering: 0,
      closedOrCancelled: 0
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
    this.loadData(false).then(function () {
      if (typeof wx !== 'undefined' && typeof wx.stopPullDownRefresh === 'function') {
        wx.stopPullDownRefresh();
      }
    });
  },

  onRefresh: function () {
    this.loadData(false);
  },

  applySession: function (session) {
    const runtime = config.getConfig(undefined, wx);
    this.setData({
      envLabel: runtime.envLabel || runtime.envVersion || '',
      roleLabel: format.roleLabel(session.role),
      actorId: session.actorId,
      mock: !!session.mock,
      expiryText: format.formatDateTime(session.expiresAt),
      expiryNote: format.expirySourceNote(session.expirySource)
    });
  },

  resetAccountData: function () {
    this._loadSeq += 1;
    this.setData({
      envLabel: '',
      actorId: '',
      mock: false,
      expiryText: '—',
      expiryNote: '',
      loading: false,
      loadError: '',
      lastLoadedAt: '',
      orders: [],
      summary: {
        total: 0,
        paid: 0,
        pending: 0,
        delivering: 0,
        closedOrCancelled: 0
      }
    });
  },

  loadData: function (silent) {
    const self = this;
    const access = guard.ensurePageAccess(ROLE, wx);
    if (!access.allowed) {
      this.resetAccountData();
      return Promise.resolve();
    }
    const session = access.session;
    const revision = manager.sessionRevision();
    if (this._sessionKey !== revision) this.resetAccountData();
    this._sessionKey = revision;
    this.applySession(session);
    const seq = ++this._loadSeq;
    if (!silent) this.setData({ loading: true, loadError: '' });

    return adminApi.getOrders().then(function (response) {
      if (seq !== self._loadSeq || revision !== manager.sessionRevision()) return;
      const payload = (response && response.data) || {};
      const rawList = Array.isArray(payload.items) ? payload.items : [];
      const summary = dashboard.summarizeAdminOrders(rawList);
      self.setData({
        loading: false,
        loadError: '',
        lastLoadedAt: format.formatDateTime(Date.now()),
        orders: rawList.map(mapOrder),
        summary: {
          total: summary.total,
          paid: summary.paid,
          pending: summary.pending,
          delivering: summary.delivering,
          closedOrCancelled: summary.closedOrCancelled
        }
      });
    }).catch(function (error) {
      if (seq !== self._loadSeq || revision !== manager.sessionRevision()) return;
      if (guard.handleAuthError(error, wx)) {
        self.resetAccountData();
        return;
      }
      self.setData({
        loading: false,
        loadError: '加载运营数据失败：' + describeError(error)
      });
    });
  },

  onLogout: function () {
    if (this._loggingOut) return;
    this._loggingOut = true;
    this.resetAccountData();
    manager.logout();
    wx.reLaunch({ url: guard.ENTRY_ROUTE });
  }
});
