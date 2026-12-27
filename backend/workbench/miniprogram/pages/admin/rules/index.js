const adminApi = require('../../../api/admin');
const guard = require('../../../session/guard');
const { createIdempotencyKey } = require('../../../utils/id');

const ROLE = 'admin';

function describeError(error) {
  if (!error) return '未知错误';
  const code = error.code ? '[' + error.code + '] ' : '';
  return code + (error.message || '请求失败');
}

function extractLatestRates(ratesList, channel) {
  const rows = (Array.isArray(ratesList) ? ratesList : []).filter(function (r) {
    return r.channel === channel;
  });
  if (!rows.length) return { revision: 1, tiers: [150, 260, 330, 400, 450] };
  let maxRev = 0;
  rows.forEach(function (r) {
    if (r.pricing_revision > maxRev) maxRev = r.pricing_revision;
  });
  const latest = rows
    .filter(function (r) { return r.pricing_revision === maxRev; })
    .sort(function (a, b) { return a.order_count - b.order_count; });
  return {
    revision: maxRev,
    tiers: latest.map(function (r) { return Number(r.reward_fen); })
  };
}

Page({
  data: {
    channel: 'hot_food',
    loading: false,
    saving: false,
    loadError: '',
    actionError: '',
    actionSuccess: '',
    pricing: null,
    timeoutMinutesInput: '',
    phoneMinutesInput: '',
    etaMinutesInput: '',
    rateRevision: 1,
    ratesInput: '',
    reasonInput: '',
    auditLogs: []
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

  onSelectChannel: function (event) {
    const channel = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.channel
      : 'hot_food';
    if (channel !== 'hot_food' && channel !== 'convenience') return;
    this.setData({ channel: channel, actionError: '', actionSuccess: '' });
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
    const access = guard.ensurePageAccess(ROLE);
    if (!access.allowed) return;
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    const channel = this.data.channel || 'hot_food';
    this.setData({ loading: true, loadError: '' });

    Promise.all([
      adminApi.getPricing(channel),
      adminApi.getFinanceLedger(),
      adminApi.getAuditLogs()
    ]).then(([pRes, lRes, aRes]) => {
      if (seq !== this._loadSeq) return;
      const current = pRes && pRes.data ? pRes.data.current : null;
      const rateInfo = extractLatestRates(lRes && lRes.data ? lRes.data.rates : [], channel);
      const audits = (aRes && aRes.data && Array.isArray(aRes.data.items) ? aRes.data.items : [])
        .filter(function (a) { return a.action === 'admin.pricing' || a.action === 'finance.rates'; })
        .slice(0, 10);
      this.setData({
        loading: false,
        pricing: current,
        timeoutMinutesInput: current && current.timeoutMinutes != null ? String(current.timeoutMinutes) : '',
        phoneMinutesInput: current && current.phoneMinutes != null ? String(current.phoneMinutes) : '',
        etaMinutesInput: current && current.etaMinutes != null ? String(current.etaMinutes) : '',
        rateRevision: rateInfo.revision,
        ratesInput: rateInfo.tiers.join(','),
        auditLogs: audits
      });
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

  onSavePricing: function (event) {
    if (this._saving) return Promise.resolve();
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请填写配置变更原因（必填）' });
      return Promise.resolve();
    }
    const pricing = this.data.pricing;
    if (!pricing) {
      this.setData({ actionError: '尚未加载当前配置，请先刷新' });
      return Promise.resolve();
    }
    const changes = {};
    const timeoutVal = ds.timeoutMinutes !== undefined ? ds.timeoutMinutes : this.data.timeoutMinutesInput;
    const phoneVal = ds.phoneMinutes !== undefined ? ds.phoneMinutes : this.data.phoneMinutesInput;
    const etaVal = ds.etaMinutes !== undefined ? ds.etaMinutes : this.data.etaMinutesInput;
    if (timeoutVal !== '' && timeoutVal !== undefined) changes.timeoutMinutes = Number(timeoutVal);
    if (phoneVal !== '' && phoneVal !== undefined) changes.phoneMinutes = Number(phoneVal);
    if (etaVal !== '' && etaVal !== undefined) changes.etaMinutes = Number(etaVal);

    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return adminApi.updatePricing({
      channel: this.data.channel,
      expectedRevision: pricing.revision,
      changes: changes,
      reason: reason
    }, ds.idempotencyKey || createIdempotencyKey()).then((res) => {
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '超时/履约规则已更新并写入审计日志' });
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

  onSaveRates: function (event) {
    if (this._saving) return Promise.resolve();
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请填写费率调整原因（必填）' });
      return Promise.resolve();
    }
    const raw = ds.rates !== undefined ? ds.rates : this.data.ratesInput;
    const rates = Array.isArray(raw)
      ? raw.map(Number)
      : String(raw || '').split(',').map(function (s) { return Number(s.trim()); });
    if (rates.length !== 5 || rates.some(function (n) { return !Number.isInteger(n) || n <= 0; })) {
      this.setData({ actionError: '跑腿阶梯费率必须为 5 个正整数（单位：分，逗号分隔）' });
      return Promise.resolve();
    }

    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return adminApi.updateRunnerRates({
      channel: this.data.channel,
      expectedRevision: this.data.rateRevision,
      rates: rates,
      reason: reason
    }, ds.idempotencyKey || createIdempotencyKey()).then((res) => {
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '跑腿阶梯费率已更新并写入审计日志' });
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
