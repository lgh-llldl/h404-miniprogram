const config = require('../../../config/index');
const identities = require('../../../mock/identities');
const merchantApi = require('../../../api/merchant');
const guard = require('../../../session/guard');
const manager = require('../../../session/manager');
const format = require('../../../utils/format');
const idUtil = require('../../../utils/id');
const dashboard = require('../../../utils/dashboard');

const ROLE = 'merchant';
const STATUS_TYPES = {
  pending: 'warn',
  accepted: 'brand',
  preparing: 'brand',
  ready: 'success',
  rejected: 'danger'
};

function describeError(error) {
  if (!error) return '未知错误';
  const code = error.code ? '[' + error.code + '] ' : '';
  return code + (error.message || '请求失败');
}

function displayValue(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback || '—';
  return String(value);
}

function mapOrderItems(items) {
  if (!Array.isArray(items)) return [];
  return items.map(function (item, index) {
    const raw = item || {};
    const name = raw.name || raw.productName || raw.title || raw.itemName || raw.skuName || '商品明细';
    let qty = 1;
    if (typeof raw.qty === 'number' && raw.qty > 0) qty = raw.qty;
    else if (typeof raw.quantity === 'number' && raw.quantity > 0) qty = raw.quantity;
    return {
      key: String(raw.itemId || raw.skuId || raw.productId || index) + '-' + index,
      name: String(name),
      qtyText: '×' + qty,
      remark: raw.remark ? String(raw.remark) : ''
    };
  });
}

function mapOrder(order) {
  const raw = order || {};
  const kitchenStatus = raw.kitchenStatus || '';
  return {
    merchantOrderId: displayValue(raw.merchantOrderId),
    orderId: displayValue(raw.orderId),
    pickupCode: displayValue(raw.pickupCode),
    kitchenStatus: kitchenStatus,
    kitchenStatusLabel: format.kitchenStatusLabel(kitchenStatus),
    kitchenStatusType: STATUS_TYPES[kitchenStatus] || 'neutral',
    acceptMode: raw.acceptMode || '',
    acceptModeLabel: format.acceptModeLabel(raw.acceptMode),
    items: mapOrderItems(raw.items)
  };
}

Page({
  data: {
    envLabel: '',
    roleLabel: '商家',
    actorId: '',
    mock: false,
    expiryText: '—',
    expiryNote: '',

    storeName: '—',
    storeNamePlaceholder: true,
    storeNameNote: '',
    merchantId: '',
    businessStatus: '',
    businessStatusLabel: '—',
    businessStatusNote: '仅读取；营业状态变更接口待 A 组联调。',

    acceptMode: '',
    acceptModeLabel: '—',
    acceptModeVersion: '',
    acceptModeSaving: false,
    actionNotice: '',
    actionError: '',

    loading: false,
    loadError: '',
    lastLoadedAt: '',
    orders: [],
    summary: {
      total: 0,
      pending: 0,
      making: 0,
      pickup: 0,
      rejected: 0
    }
  },

  onLoad: function () {
    this._loadSeq = 0;
    this._sessionKey = '';
    this._pendingAcceptAttempt = null;
    this._loggingOut = false;
  },

  onShow: function () {
    this.loadData(false);
  },

  onUnload: function () {
    this._loadSeq += 1;
    this._pendingAcceptAttempt = null;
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
    this._pendingAcceptAttempt = null;
    this.setData({
      envLabel: '',
      actorId: '',
      mock: false,
      expiryText: '—',
      expiryNote: '',
      storeName: '—',
      storeNamePlaceholder: true,
      storeNameNote: '',
      merchantId: '',
      businessStatus: '',
      businessStatusLabel: '—',
      acceptMode: '',
      acceptModeLabel: '—',
      acceptModeVersion: '',
      acceptModeSaving: false,
      actionNotice: '',
      actionError: '',
      loading: false,
      loadError: '',
      lastLoadedAt: '',
      orders: [],
      summary: {
        total: 0,
        pending: 0,
        making: 0,
        pickup: 0,
        rejected: 0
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
    const showLoading = !silent;
    if (showLoading) {
      this.setData({ loading: true, loadError: '' });
    }
    return Promise.all([merchantApi.getSettings(), merchantApi.getOrders()]).then(function (results) {
      if (seq !== self._loadSeq || revision !== manager.sessionRevision()) return;
      const settingsResponse = results[0] || {};
      const ordersResponse = results[1] || {};
      const settings = settingsResponse.data || {};
      const ordersPayload = ordersResponse.data || {};
      const serverMerchantId = settings.merchantId ? String(settings.merchantId) : '';
      if (serverMerchantId && serverMerchantId !== session.merchantId) {
        throw {
          code: 'IDENTITY_MISMATCH',
          message: '服务端返回的门店身份与当前会话不一致，已拒绝展示该门店数据'
        };
      }
      const fixtureName = identities.STORE_NAME_FIXTURES[session.merchantId] || '';
      const rawList = Array.isArray(ordersPayload.items) ? ordersPayload.items : [];
      const orders = rawList.map(mapOrder);
      const summary = dashboard.summarizeMerchantOrders(rawList);
      const acceptMode = settings.acceptMode || '';
      self.setData({
        loading: false,
        loadError: '',
        lastLoadedAt: format.formatDateTime(Date.now()),
        storeName: fixtureName || '未配置夹具门店名',
        storeNamePlaceholder: true,
        storeNameNote: 'GET /merchant/settings 不返回门店名称，当前为 Mock 夹具名称（测试占位）',
        merchantId: serverMerchantId || session.merchantId,
        businessStatus: settings.businessStatus || '',
        businessStatusLabel: format.businessStatusLabel(settings.businessStatus),
        acceptMode: acceptMode,
        acceptModeLabel: format.acceptModeLabel(acceptMode),
        acceptModeVersion: typeof settings.acceptModeVersion === 'number' ? settings.acceptModeVersion : '',
        orders: orders,
        summary: {
          total: summary.total,
          pending: summary.pending,
          making: summary.making,
          pickup: summary.pickup,
          rejected: summary.rejected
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
        loadError: '加载商家数据失败：' + describeError(error)
      });
    });
  },

  onSelectAcceptMode: function (event) {
    const targetMode = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.mode
      : '';
    if (targetMode !== 'auto' && targetMode !== 'manual') return;
    if (this.data.acceptModeSaving) return;
    if (!this.data.acceptMode || this.data.acceptMode === targetMode) return;
    if (this.data.loadError) return;

    const self = this;
    const nextLabel = format.acceptModeLabel(targetMode);
    const revision = manager.sessionRevision();
    const content = targetMode === 'auto'
      ? '切换后新订单由服务端按自动接单规则处理；当前仅更新本门店接单模式。'
      : '切换后新订单需要商家手动处理；当前仅更新本门店接单模式。';
    if (typeof wx !== 'undefined' && typeof wx.showModal === 'function') {
      wx.showModal({
        title: '确认切换为' + nextLabel,
        content: content,
        confirmText: '确认切换',
        confirmColor: '#e10613',
        cancelText: '取消',
        success: function (result) {
          if (result && result.confirm && revision === manager.sessionRevision()) {
            self.changeAcceptMode(targetMode);
          }
        }
      });
    } else {
      this.changeAcceptMode(targetMode);
    }
  },

  changeAcceptMode: function (targetMode) {
    if (this.data.acceptModeSaving) return;
    const self = this;
    const revision = manager.sessionRevision();
    const expectedVersion = typeof this.data.acceptModeVersion === 'number'
      ? this.data.acceptModeVersion
      : undefined;
    let attempt = this._pendingAcceptAttempt;
    if (!attempt || attempt.mode !== targetMode || attempt.expectedVersion !== expectedVersion) {
      // 相同目标与版本的失败重试复用同一个幂等键，避免网络抖动导致重复副作用。
      attempt = {
        mode: targetMode,
        expectedVersion: expectedVersion,
        key: idUtil.createIdempotencyKey()
      };
      this._pendingAcceptAttempt = attempt;
    }
    this.setData({
      acceptModeSaving: true,
      actionNotice: '',
      actionError: ''
    });

    merchantApi.updateAcceptMode({
      acceptMode: targetMode,
      expectedVersion: expectedVersion,
      idempotencyKey: attempt.key
    }).then(function (response) {
      if (revision !== manager.sessionRevision() || self._pendingAcceptAttempt !== attempt) return;
      self._pendingAcceptAttempt = null;
      const data = (response && response.data) || {};
      const appliedMode = data.acceptMode === 'manual' ? 'manual' : 'auto';
      self.setData({
        acceptModeSaving: false,
        acceptMode: appliedMode,
        acceptModeLabel: format.acceptModeLabel(appliedMode),
        acceptModeVersion: typeof data.acceptModeVersion === 'number'
          ? data.acceptModeVersion
          : expectedVersion,
        actionNotice: '服务端已确认接单模式：' + format.acceptModeLabel(appliedMode) +
          (typeof data.acceptModeVersion === 'number' ? '（acceptModeVersion ' + data.acceptModeVersion + '）' : '')
      });
      self.loadData(true);
    }).catch(function (error) {
      if (revision !== manager.sessionRevision() || self._pendingAcceptAttempt !== attempt) return;
      if (guard.handleAuthError(error, wx)) {
        self.setData({ acceptModeSaving: false });
        self.resetAccountData();
        return;
      }
      const retryable = error && error.code === 'NETWORK_ERROR';
      if (!retryable) self._pendingAcceptAttempt = null;
      self.setData({
        acceptModeSaving: false,
        actionError: '切换接单模式失败：' + describeError(error) +
          (retryable ? '；可重试，重试将复用同一幂等键' : '')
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
