const adminApi = require('../../../api/admin');
const panel = require('../panel-state');
const format = require('../../../utils/format');
const { createIdempotencyKey } = require('../../../utils/id');


function describeError(error) {
  if (!error) return '未知错误';
  const code = error.code ? '[' + error.code + '] ' : '';
  return code + (error.message || '请求失败');
}

function beijingToday() {
  const shifted = new Date(Date.now() + 8 * 3600 * 1000);
  return shifted.toISOString().slice(0, 10);
}

Page({
  data: {
    date: beijingToday(),
    reportDate: '',
    weekInput: '',
    reasonInput: '',
    ready: false,
    loading: false,
    saving: false,
    loadError: '',
    actionError: '',
    actionSuccess: '',
    dailyItems: [],
    counterparties: [],
    sheets: [],
    reconcile: {
      missingPayables: 0,
      unconfigured: 0,
      exceptions: 0,
      ledgerCount: 0
    }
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

  onFieldInput: function (event) {
    const field = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.field
      : '';
    if (!field) return;
    const patch = {};
    patch[field] = event && event.detail ? String(event.detail.value || '') : '';
    this.setData(patch);
  },

  loadData: function () {
    if (!panel.canRead(this)) return;
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    const targetDate = this.data.date || beijingToday();
    this.setData({ loading: true, loadError: '' });

    return Promise.all([
      adminApi.getFinanceDaily(targetDate),
      adminApi.getFinanceLedger(),
      adminApi.getFinanceSheets()
    ]).then(([dRes, lRes, sRes]) => {
      if (!panel.current(this, seq)) return;
      const dailyItems = (dRes && dRes.data && Array.isArray(dRes.data.items) ? dRes.data.items : []).map(function (row) {
        return Object.assign({}, row, { amountText: format.formatCurrencyFen(Number(row.amount_fen || 0)) });
      });
      const counterparties = (dRes && dRes.data && Array.isArray(dRes.data.counterparties) ? dRes.data.counterparties : []).map(function (row) {
        return Object.assign({}, row, { amountText: format.formatCurrencyFen(Number(row.amount_fen || 0)) });
      });
      const ledger = (lRes && lRes.data) || {};
      const sheets = (sRes && sRes.data && Array.isArray(sRes.data.items) ? sRes.data.items : []).map(function (s) {
        return Object.assign({}, s, { totalText: format.formatCurrencyFen(Number(s.total_fen || 0)) });
      });
      this.setData({
        ready: true, loading: false,
        reportDate: targetDate,
        dailyItems: dailyItems,
        counterparties: counterparties,
        sheets: sheets,
        reconcile: {
          missingPayables: Array.isArray(ledger.missingPayables) ? ledger.missingPayables.length : 0,
          unconfigured: Array.isArray(ledger.unconfigured) ? ledger.unconfigured.length : 0,
          exceptions: Array.isArray(ledger.exceptions) ? ledger.exceptions.length : 0,
          ledgerCount: Array.isArray(ledger.items) ? ledger.items.length : 0
        }
      });
    }).catch((error) => {
      if (!panel.current(this, seq)) return;
      this.setData({ loading: false });
      if (panel.authHandled(this, error)) return;
      this.setData({ loadError: describeError(error) });
    });
  },

  onGenerateSheets: function (event) {
    if (!panel.canWrite(this)) return Promise.resolve();
    const seq = this._loadSeq;
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const week = String(ds.week !== undefined ? ds.week : this.data.weekInput || '').trim();
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!week || !reason) {
      this.setData({ actionError: '请填写周一日期（YYYY-MM-DD）及操作原因' });
      return Promise.resolve();
    }
    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return adminApi.generateFinanceSheets(
      { week: week, reason: reason },
      ds.idempotencyKey || createIdempotencyKey()
    ).then((res) => {
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '周结单已生成（模拟核对态，不触发真实打款）' });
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

  onReviewSheet: function (event) {
    if (!panel.canWrite(this)) return Promise.resolve();
    const seq = this._loadSeq;
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请填写审核原因（必填）' });
      return Promise.resolve();
    }
    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return adminApi.reviewFinanceSheet(
      { sheetId: ds.sheetId, status: ds.status, reason: reason },
      ds.idempotencyKey || createIdempotencyKey()
    ).then((res) => {
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '结算单状态已更新为 ' + ds.status + '（模拟态）' });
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
