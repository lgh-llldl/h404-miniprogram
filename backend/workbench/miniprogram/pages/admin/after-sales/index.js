const adminApi = require('../../../api/admin');
const guard = require('../../../session/guard');
const format = require('../../../utils/format');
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
    tickets: [],
    refunds: []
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

  onRefresh: function () {
    this.loadData();
  },

  onReasonInput: function (event) {
    this.setData({ reasonInput: event && event.detail ? String(event.detail.value || '') : '' });
  },

  loadData: function () {
    const access = guard.ensurePageAccess(ROLE);
    if (!access.allowed) return;
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    this.setData({ loading: true, loadError: '' });

    Promise.all([
      adminApi.getAfterSales(),
      adminApi.getRefunds()
    ]).then(([aRes, rRes]) => {
      if (seq !== this._loadSeq) return;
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
      this.setData({ loading: false, tickets: tickets, refunds: refunds });
    }).catch((error) => {
      if (seq !== this._loadSeq) return;
      this.setData({ loading: false });
      if (!error || error.code !== 'ADMIN_SCOPE_DENIED') {
        const handled = guard.handleAuthError(error, ROLE);
        if (handled && handled.handled) return;
      }
      this.setData({ loadError: describeError(error) });
    });
  },

  onDecideAfterSale: function (event) {
    if (this._saving) return Promise.resolve();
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
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '售后工单状态已更新为 ' + ds.status });
      this.loadData();
      return res;
    }).catch((error) => {
      this._saving = false;
      this.setData({ saving: false });
      if (!error || error.code !== 'ADMIN_SCOPE_DENIED') {
        const handled = guard.handleAuthError(error, ROLE);
        if (handled && handled.handled) return;
      }
      this.setData({ actionError: describeError(error) });
    });
  },

  onApproveRefund: function (event) {
    if (this._saving) return Promise.resolve();
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请填写退款审批原因（必填）' });
      return Promise.resolve();
    }
    const payload = { reason: reason };
    if (ds.refundFen !== undefined && ds.refundFen !== '') payload.refundFen = Number(ds.refundFen);
    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return adminApi.approveRefund(
      ds.refundId,
      payload,
      ds.idempotencyKey || createIdempotencyKey()
    ).then((res) => {
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '退款单已审核通过并记账' });
      this.loadData();
      return res;
    }).catch((error) => {
      this._saving = false;
      this.setData({ saving: false });
      if (!error || error.code !== 'ADMIN_SCOPE_DENIED') {
        const handled = guard.handleAuthError(error, ROLE);
        if (handled && handled.handled) return;
      }
      this.setData({ actionError: describeError(error) });
    });
  },

  onRejectRefund: function (event) {
    if (this._saving) return Promise.resolve();
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请填写退款驳回原因（必填）' });
      return Promise.resolve();
    }
    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return adminApi.rejectRefund(
      ds.refundId,
      { reason: reason },
      ds.idempotencyKey || createIdempotencyKey()
    ).then((res) => {
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '退款单已驳回并恢复原单状态' });
      this.loadData();
      return res;
    }).catch((error) => {
      this._saving = false;
      this.setData({ saving: false });
      if (!error || error.code !== 'ADMIN_SCOPE_DENIED') {
        const handled = guard.handleAuthError(error, ROLE);
        if (handled && handled.handled) return;
      }
      this.setData({ actionError: describeError(error) });
    });
  }
});
