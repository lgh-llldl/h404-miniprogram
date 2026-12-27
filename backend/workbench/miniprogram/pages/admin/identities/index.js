const adminApi = require('../../../api/admin');
const guard = require('../../../session/guard');
const { createIdempotencyKey } = require('../../../utils/id');

const ROLE = 'admin';

function describeError(error) {
  if (!error) return '未知错误';
  const code = error.code ? '[' + error.code + '] ' : '';
  return code + (error.message || '请求失败');
}

Page({
  data: {
    loading: false,
    saving: false,
    loadError: '',
    actionError: '',
    actionSuccess: '',
    reasonInput: '',
    merchants: [],
    staff: [],
    runners: []
  },

  onLoad: function () {
    this._loadSeq = 0;
    this._saving = false;
  },

  onShow: function () {
    this.loadData();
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

  onReasonInput: function (event) {
    this.setData({ reasonInput: event && event.detail ? String(event.detail.value || '') : '' });
  },

  loadData: function (fromPullDown) {
    const access = guard.ensurePageAccess(ROLE);
    if (!access.allowed) return;
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    this.setData({ loading: true, loadError: '' });

    Promise.all([
      adminApi.getMerchants(),
      adminApi.getStaff(),
      adminApi.getRunners()
    ]).then(([mRes, sRes, rRes]) => {
      if (seq !== this._loadSeq) return;
      this.setData({
        loading: false,
        merchants: mRes && mRes.data && Array.isArray(mRes.data.items) ? mRes.data.items : [],
        staff: sRes && sRes.data && Array.isArray(sRes.data.items) ? sRes.data.items : [],
        runners: rRes && rRes.data && Array.isArray(rRes.data.items) ? rRes.data.items : []
      });
    }).catch((error) => {
      if (seq !== this._loadSeq) return;
      this.setData({ loading: false });
      if (!error || error.code !== 'ADMIN_SCOPE_DENIED') {
        const handled = guard.handleAuthError(error, ROLE);
        if (handled && handled.handled) return;
      }
      this.setData({ loadError: describeError(error) });
    }).finally(() => {
      if (fromPullDown && typeof wx !== 'undefined' && typeof wx.stopPullDownRefresh === 'function') {
        wx.stopPullDownRefresh();
      }
    });
  },

  _runMutation: function (fn, successMsg) {
    if (this._saving) return Promise.resolve();
    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return fn()
      .then((res) => {
        this._saving = false;
        this.setData({ saving: false, actionSuccess: successMsg });
        this.loadData(false);
        return res;
      })
      .catch((error) => {
        this._saving = false;
        this.setData({ saving: false });
        if (!error || error.code !== 'ADMIN_SCOPE_DENIED') {
          const handled = guard.handleAuthError(error, ROLE);
          if (handled && handled.handled) return;
        }
        this.setData({ actionError: describeError(error) });
      });
  },

  onUpdateMerchant: function (event) {
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请先填写操作原因（必填，写入审计日志）' });
      return Promise.resolve();
    }
    const payload = {
      id: ds.id,
      expectedVersion: Number(ds.version),
      reason: reason
    };
    if (ds.businessStatus) payload.businessStatus = ds.businessStatus;
    if (ds.acceptMode) payload.acceptMode = ds.acceptMode;
    return this._runMutation(
      () => adminApi.updateMerchant(payload, ds.idempotencyKey || createIdempotencyKey()),
      '商家状态已更新并写入审计日志'
    );
  },

  onUpdateStaff: function (event) {
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请先填写操作原因（必填，写入审计日志）' });
      return Promise.resolve();
    }
    const payload = {
      id: ds.id,
      expectedVersion: Number(ds.version),
      reason: reason
    };
    if (ds.unbind === true || ds.unbind === 'true') {
      payload.unbind = true;
    } else {
      if (ds.enabled !== undefined) payload.enabled = ds.enabled === true || ds.enabled === 'true';
      if (ds.merchantId) payload.merchantId = ds.merchantId;
    }
    return this._runMutation(
      () => adminApi.updateStaff(payload, ds.idempotencyKey || createIdempotencyKey()),
      '店员身份绑定已更新并写入审计日志'
    );
  },

  onUpdateRunner: function (event) {
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请先填写操作原因（必填，写入审计日志）' });
      return Promise.resolve();
    }
    const payload = {
      id: ds.roleId || ds.id,
      expectedVersion: Number(ds.version),
      reason: reason
    };
    if (ds.enabled !== undefined) payload.enabled = ds.enabled === true || ds.enabled === 'true';
    if (ds.orderCap !== undefined) payload.orderCap = Number(ds.orderCap);
    return this._runMutation(
      () => adminApi.updateRunner(payload, ds.idempotencyKey || createIdempotencyKey()),
      '跑腿员身份状态已更新并写入审计日志'
    );
  }
});
