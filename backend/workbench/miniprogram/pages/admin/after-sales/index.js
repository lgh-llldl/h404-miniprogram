const adminApi = require('../../../api/admin');
const panel = require('../panel-state');
const format = require('../../../utils/format');
const { createIdempotencyKey } = require('../../../utils/id');


function describeError(error) {
  if (!error) return '未知错误';
  const code = error.code ? '[' + error.code + '] ' : '';
  return code + (error.message || '请求失败');
}

Page({
  data: {
    ready: false,
    loading: false,
    saving: false,
    loadError: '',
    actionError: '',
    actionSuccess: '',
    reasonInput: '',
    tickets: [],
    refunds: []
  },

  onLoad: function () {
    panel.init(this);
  },

  onShow: function () {
    this.loadData();
  },

  onUnload: function () {
    this._closed = true;
    this._loadSeq += 1;
  },

  onRefresh: function () {
    this.loadData();
  },

  onReasonInput: function (event) {
    this.setData({ reasonInput: event && event.detail ? String(event.detail.value || '') : '' });
  },

  loadData: function () {
    if (!panel.canRead(this)) return;
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    this.setData({ loading: true, loadError: '' });

    return Promise.all([
      adminApi.getAfterSales(),
      adminApi.getRefunds()
    ]).then(([aRes, rRes]) => {
      if (!panel.current(this, seq)) return;
      const tickets = (aRes && aRes.data && Array.isArray(aRes.data.items) ? aRes.data.items : []).map(function (t) {
        return Object.assign({}, t, {
          totalText: t.totalFen != null ? format.formatCurrencyFen(t.totalFen) : '—',
          canDecide: t.status === 'open' || t.status === 'in_review'
        });
      });
      const refunds = (rRes && rRes.data && Array.isArray(rRes.data.items) ? rRes.data.items : []).map(function (r) {
        return Object.assign({}, r, {
          amountText: format.formatCurrencyFen(r.amount_fen),
          canReview: r.status === 'pending'
        });
      });
      this.setData({ ready: true, loading: false, tickets: tickets, refunds: refunds });
    }).catch((error) => {
      if (!panel.current(this, seq)) return;
      this.setData({ loading: false });
      if (panel.authHandled(this, error)) return;
      this.setData({ loadError: describeError(error) });
    });
  },

  onDecideAfterSale: function (event) {
    if (!panel.canWrite(this)) return Promise.resolve();
    const seq = this._loadSeq;
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请填写售后处理说明（必填）' });
      return Promise.resolve();
    }
    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return adminApi.decideAfterSale(
      ds.ticketId,
      { status: ds.status, reason: reason },
      ds.idempotencyKey || createIdempotencyKey()
    ).then((res) => {
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '售后工单状态已更新为 ' + ds.status });
      this.loadData();
      return res;
    }).catch((error) => {
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false });
      if (panel.authHandled(this, error)) return;
      this.setData({ actionError: describeError(error) });
    });
  },

  confirmRefund: async function (ds, reason, approve) {
    const seq = this._loadSeq;
    const row = this.data.refunds.find(r => r.id === ds.refundId && r.canReview);
    if (!row || this._confirming || !wx.showModal) return false;
    const amount = approve && ds.refundFen != null && ds.refundFen !== ''
      ? Number(ds.refundFen) : Number(row.amount_fen);
    if (row.amount_fen == null || !Number.isSafeInteger(amount)) return false;
    this._confirming = true;
    try {
      const confirmed = await new Promise(resolve => wx.showModal({
        title: approve ? '确认批准退款？' : '确认驳回退款？',
        content: '退款单 ' + row.id + '\n金额 ' + format.formatCurrencyFen(amount) + '\n原因 ' + reason,
        confirmText: approve ? '批准退款' : '驳回退款',
        success: res => resolve(res.confirm === true),
        fail: () => resolve(false)
      }));
      return confirmed && panel.current(this, seq) && panel.canWrite(this) &&
        this.data.refunds.includes(row) && row.canReview && this.data.reasonInput.trim() === reason;
    } finally {
      this._confirming = false;
    }
  },

  onApproveRefund: async function (event) {
    if (!panel.canWrite(this)) return Promise.resolve();
    const seq = this._loadSeq;
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请填写退款审批原因（必填）' });
      return Promise.resolve();
    }
    const payload = { reason: reason };
    if (ds.refundFen !== undefined && ds.refundFen !== '') payload.refundFen = Number(ds.refundFen);
    if (!await this.confirmRefund(ds, reason, true) || !panel.current(this, seq) || !panel.canWrite(this)) return;
    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return adminApi.approveRefund(
      ds.refundId,
      payload,
      ds.idempotencyKey || createIdempotencyKey()
    ).then((res) => {
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '退款单已审核通过并记账' });
      this.loadData();
      return res;
    }).catch((error) => {
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false });
      if (panel.authHandled(this, error)) return;
      this.setData({ actionError: describeError(error) });
    });
  },

  onRejectRefund: async function (event) {
    if (!panel.canWrite(this)) return Promise.resolve();
    const seq = this._loadSeq;
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请填写退款驳回原因（必填）' });
      return Promise.resolve();
    }
    if (!await this.confirmRefund(ds, reason, false) || !panel.current(this, seq) || !panel.canWrite(this)) return;
    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return adminApi.rejectRefund(
      ds.refundId,
      { reason: reason },
      ds.idempotencyKey || createIdempotencyKey()
    ).then((res) => {
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '退款单已驳回并恢复原单状态' });
      this.loadData();
      return res;
    }).catch((error) => {
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false });
      if (panel.authHandled(this, error)) return;
      this.setData({ actionError: describeError(error) });
    });
  }
});
