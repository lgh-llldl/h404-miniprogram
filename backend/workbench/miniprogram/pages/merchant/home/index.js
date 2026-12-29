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
  completed: 'success',
  rejected: 'danger'
};

const pauses = { closed: '已打烊', sold_out: '商品售罄或停售', capacity: '制作容量已满' };
const actions = { accept: '接单并开始制作', reject: '拒单', ready: '确认出餐' };

function describeError(error) {
  const cause = /暂停接单 (closed|sold_out|capacity)/.exec(error.message || '');
  if (cause) return pauses[cause[1]] + '，暂停接单';
  if (error.statusCode === 409) return '状态已变化，请核对最新数据';
  return '未能确认结果，请刷新核对后重试';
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
    let qty = '—';
    if (typeof raw.qty === 'number' && raw.qty > 0) qty = raw.qty;
    else if (typeof raw.quantity === 'number' && raw.quantity > 0) qty = raw.quantity;
    return {
      key: String(raw.itemId || raw.skuId || raw.productId || index) + '-' + index,
      name: String(name),
      spec: typeof raw.spec === 'string' ? raw.spec.trim() : '',
      qtyText: '×' + qty,
      noodles: raw.noodleServiceQty > 0 ? raw.noodleServiceQty : 0,
      remark: raw.remark ? String(raw.remark) : ''
    };
  });
}

function mapOrder(order) {
  const raw = order || {};
  const kitchenStatus = raw.kitchenStatus || '';
  return {
    orderId: raw.orderId || '',
    merchantOrderId: displayValue(raw.merchantOrderId),
    businessDate: raw.businessDate || '', messageNo: raw.displayOrderNo || raw.orderNo || raw.orderId,
    orderNo: displayValue(raw.orderNo || raw.orderId),
    canAccept: kitchenStatus === 'pending',
    canReady: kitchenStatus === 'accepted' || kitchenStatus === 'preparing',
    kitchenStatus: kitchenStatus,
    kitchenStatusLabel: kitchenStatus === 'accepted' ? '已接单 · 制作中' :
      kitchenStatus === 'cancelled' ? '已取消 · 停做' : format.kitchenStatusLabel(kitchenStatus),
    kitchenStatusType: STATUS_TYPES[kitchenStatus] || 'neutral',
    acceptMode: raw.acceptMode || '',
    acceptModeLabel: format.acceptModeLabel(raw.acceptMode),
    items: mapOrderItems(raw.items)
  };
}

Page({
  data: {
    expandedId: '',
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

    busy: false,
    orderError: '', actionOrderId: '', pendingAction: '',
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
    this._stopSession = manager.onSessionChange(() => this.resetAccountData());
    this._loadSeq = 0;
    this._sessionKey = '';
    this._attempts = new Map();
    this._pendingAcceptAttempt = null;
    this._loggingOut = false;
    this._online = event => {
      if (event.isConnected && this._visible) this.onRefresh();
    };
    if (wx.onNetworkStatusChange) wx.onNetworkStatusChange(this._online);
  },

  onHide: function () { this._visible = false; },

  onShow: function () {
    this._visible = true;
    this.loadData();
  },

  onUnload: function () {
    this._stopSession?.();
    this._visible = false;
    if (wx.offNetworkStatusChange) wx.offNetworkStatusChange(this._online);
    this._sessionKey = null;
    this._loadSeq += 1;
    this._attempts = new Map();
    this._pendingAcceptAttempt = null;
  },

  onPullDownRefresh: function () {
    this.loadData().then(function () {
      if (typeof wx !== 'undefined' && typeof wx.stopPullDownRefresh === 'function') {
        wx.stopPullDownRefresh();
      }
    });
  },

  onRefresh: function () {
    this.loadData();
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
    this._sessionKey = null;
    this._loadSeq += 1;
    this._attempts = new Map();
    this._pendingAcceptAttempt = null;
    this.setData({
      envLabel: '',
      actorId: '', expandedId: '',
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
      busy: false,
      orderError: '', actionOrderId: '', pendingAction: '',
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

  loadData: function () {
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
    if (this.data.busy || this.data.loading || this.data.acceptModeSaving) return Promise.resolve();
    this.applySession(session);
    const seq = ++this._loadSeq;

    this.setData({ loading: true, loadError: '' });
    return Promise.all([merchantApi.getSettings(), merchantApi.getOrders()]).then(function (results) {
      if (seq !== self._loadSeq || revision !== manager.sessionRevision()) return;
      const settingsResponse = results[0] || {};
      const ordersResponse = results[1] || {};
      const settings = settingsResponse.data || {};
      const ordersPayload = ordersResponse.data || {};
      const serverMerchantId = settings.merchantId ? String(settings.merchantId) : '';
      if (!serverMerchantId || serverMerchantId !== session.merchantId) {
        throw {
          code: 'IDENTITY_MISMATCH',
          message: '服务端返回的门店身份与当前会话不一致，已拒绝展示该门店数据'
        };
      }
      const fixtureName = session.mock && identities.STORE_NAME_FIXTURES[session.merchantId];
      const rawList = ordersPayload.items;
      // Mock omits the row merchantId. Its lines still carry the store identity.
      if (!Array.isArray(rawList) || rawList.some(row =>
        !row.merchantOrderId || (row.merchantId && row.merchantId !== serverMerchantId) ||
        !Array.isArray(row.items) || (!row.merchantId && !row.items.length) ||
        row.items.some(line => (line.merchantId || row.merchantId) !== serverMerchantId)
      )) throw new Error('Invalid store response');
      // Keep server order within each group. Actionable cards come before history.
      const mapped = rawList.map(mapOrder);
      const actionable = row => row.canAccept || row.canReady;
      const orders = mapped.filter(actionable).concat(mapped.filter(row => !actionable(row)));
      const summary = dashboard.summarizeMerchantOrders(rawList);
      const acceptMode = settings.acceptMode || '';
      self.setData({
        loading: false,
        loadError: '',
        lastLoadedAt: format.formatDateTime(Date.now()),
        storeName: fixtureName || serverMerchantId,
        storeNamePlaceholder: true,
        storeNameNote: 'GET /merchant/settings 不返回门店名称，当前为 Mock 夹具名称（测试占位）',
        merchantId: serverMerchantId || session.merchantId,
        businessStatus: settings.businessStatus || '',
        businessStatusLabel: pauses[settings.pauseReason] || pauses[settings.businessStatus] ||
          format.businessStatusLabel(settings.businessStatus),
        businessStatusNote: settings.pauseReason ? '暂停接单，已接订单请继续处理' : '以服务端受理结果为准',
        acceptMode: acceptMode,
        acceptModeLabel: format.acceptModeLabel(acceptMode),
        acceptModeVersion: typeof settings.acceptModeVersion === 'number' ? settings.acceptModeVersion : '',
        orders: orders,
        actionOrderId: orders.some(row => row.merchantOrderId === self.data.actionOrderId)
          ? self.data.actionOrderId : '',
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
      if (error.code === 'NETWORK_ERROR' && self.data.orders.length) {
        self.setData({ loading: false, loadError: '连接中断，以下为上次同步的订单，暂不可操作' });
        return;
      }
      self.setData({
        loading: false,
        businessStatusNote: '状态待刷新',
        orders: [], actionOrderId: '', summary: dashboard.summarizeMerchantOrders([]),
        acceptMode: '', acceptModeLabel: '—', businessStatusLabel: '—',
        loadError: '加载商家数据失败：' + describeError(error)
      });
    });
  },

  toggleOrder(event) {
    const id = event.currentTarget.dataset.id;
    this.setData({ expandedId: this.data.expandedId === id ? '' : id });
  },

  onOrderAction: function (event) {
    const { id, action } = event.currentTarget.dataset;
    if (this.data.busy || this.data.loading || this.data.acceptModeSaving || this.data.loadError) return;
    const order = this.data.orders.find(row => row.merchantOrderId === id);
    if (!order || !['accept', 'reject', 'ready'].includes(action) ||
        !(action === 'ready' ? order.canReady : order.canAccept)) return;
    const revision = this._sessionKey;
    const current = () => revision === this._sessionKey && revision === manager.sessionRevision();
    if (!current() || !guard.ensurePageAccess(ROLE, wx).allowed) return this.resetAccountData();
    this.setData({ busy: true, orderError: '', actionOrderId: id });
    wx.showModal({
      title: actions[action],
      content: action === 'reject' ? '' : '订单号 ' + order.messageNo + ' ' + order.businessDate,
      editable: action === 'reject',
      placeholderText: '请输入拒单原因，勿填个人信息',
      fail: () => { if (current()) this.setData({ busy: false, orderError: '请重新操作' }); },
      success: async result => {
        if (!current()) return;
        if (!result.confirm) return this.setData({ busy: false });
        const reason = action === 'reject' ? (result.content || '').trim() : '';
        if (action === 'reject' && !reason) {
          return this.setData({ busy: false, orderError: '拒单原因必填，请重新拒单' });
        }
        if (!guard.ensurePageAccess(ROLE, wx).allowed) return this.resetAccountData();
        const signature = JSON.stringify([id, action, reason]);
        const key = this._attempts.get(signature) || idUtil.createIdempotencyKey();
        this._attempts.set(signature, key);
        this.setData({ pendingAction: action });
        let orderError = '';
        try {
          const response = await merchantApi.submitOrder(id, action, reason, key);
          if (!current()) return;
          if (!response.data || response.data.merchantOrderId !== id ||
              response.data.kitchenStatus !== { accept: 'accepted', reject: 'rejected', ready: 'ready' }[action]) {
            throw new Error('Invalid result');
          }
          this._attempts.delete(signature);
        } catch (error) {
          if (!current()) return;
          if (guard.handleAuthError(error, wx)) return this.resetAccountData();
          if (error.statusCode >= 400 && error.statusCode < 500) this._attempts.delete(signature);
          orderError = actions[action] + '：' + describeError(error);
        }
        this.setData({ busy: false, pendingAction: '', orderError });
        await this.loadData();
      }
    });
  },

  onSelectAcceptMode: function (event) {
    const targetMode = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.mode
      : '';
    if (targetMode !== 'auto' && targetMode !== 'manual') return;
    if (this.data.busy || this.data.loading || this.data.acceptModeSaving) return;
    if (!this.data.acceptMode || this.data.acceptMode === targetMode) return;
    if (this.data.loadError) return;

    if (this._sessionKey !== manager.sessionRevision() || !guard.ensurePageAccess(ROLE, wx).allowed) return this.resetAccountData();
    const self = this;
    const nextLabel = format.acceptModeLabel(targetMode);
    const revision = manager.sessionRevision();
    const content = targetMode === 'auto'
      ? '切换后新订单由服务端按自动接单规则处理；当前仅更新本门店接单模式。'
      : '切换后新订单需要商家手动处理；当前仅更新本门店接单模式。';
    if (typeof wx.showModal === 'function') {
      this.setData({ busy: true });
      wx.showModal({
        title: '确认切换为' + nextLabel,
        content: content,
        confirmText: '确认切换',
        confirmColor: '#e10613',
        cancelText: '取消',
        fail: () => { if (this._sessionKey === revision) this.setData({ busy: false }); },
        success: function (result) {
          if (self._sessionKey !== revision) return;
          self.setData({ busy: false });
          if (result && result.confirm && revision === manager.sessionRevision()) {
            if (!guard.ensurePageAccess(ROLE, wx).allowed) return self.resetAccountData();
            self.changeAcceptMode(targetMode);
          }
        }
      });
    }
  },

  changeAcceptMode: function (targetMode) {
    if (this.data.busy || this.data.loading || this.data.acceptModeSaving) return;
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
      const data = (response && response.data) || {};
      if (data.acceptMode !== targetMode || data.merchantId !== self.data.merchantId) throw new Error('Invalid mode');
      self._pendingAcceptAttempt = null;
      const appliedMode = data.acceptMode;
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
      self.loadData();
    }).catch(function (error) {
      if (revision !== manager.sessionRevision() || self._pendingAcceptAttempt !== attempt) return;
      if (guard.handleAuthError(error, wx)) {
        self.setData({ acceptModeSaving: false });
        self.resetAccountData();
        return;
      }
      const retryable = !error.statusCode || error.statusCode >= 500;
      if (!retryable) self._pendingAcceptAttempt = null;
      self.setData({
        acceptModeSaving: false,
        actionError: '切换接单模式失败：' + describeError(error) +
          (retryable ? '，请先核对当前模式' : '')
      });
      self.loadData();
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
