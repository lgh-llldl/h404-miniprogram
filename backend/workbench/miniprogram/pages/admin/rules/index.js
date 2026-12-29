const adminApi = require('../../../api/admin');
const panel = require('../panel-state');
const { createIdempotencyKey } = require('../../../utils/id');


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
    ready: false,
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
    multiTripMode: 'single_active_trip',
    multiTripRevision: 0,
    multiTripModeInput: 'single_active_trip',
    reasonInput: '',
    auditLogs: []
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

  onSelectChannel: function (event) {
    const channel = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.channel
      : 'hot_food';
    if (channel !== 'hot_food' && channel !== 'convenience') return;
    if (this._saving || (channel === this.data.channel && !this.data.loadError)) return;
    // A failed switch must never leave editable values from the previous channel.
    this.setData({ ...this._initial, channel });
    this.loadData();
  },

  onFieldInput: function (event) {
    if (this.data.loading || this._saving) return;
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
    const channel = this.data.channel || 'hot_food';
    this.setData({ loading: true, loadError: '' });

    return Promise.all([
      adminApi.getPricing(channel),
      adminApi.getFinanceLedger(),
      adminApi.getAuditLogs(),
      adminApi.getMultiTripMode()
    ]).then(([pRes, lRes, aRes, mRes]) => {
      if (!panel.current(this, seq)) return;
      const current = pRes && pRes.data ? pRes.data.current : null;
      const rateInfo = extractLatestRates(lRes && lRes.data ? lRes.data.rates : [], channel);
      const multi = mRes && mRes.data ? mRes.data : {};
      const audits = (aRes && aRes.data && Array.isArray(aRes.data.items) ? aRes.data.items : [])
        .filter(function (a) { return a.action === 'admin.pricing' || a.action === 'finance.rates' || a.action === 'config.patch'; })
        .slice(0, 10);
      this.setData({
        ready: true, loading: false,
        pricing: current,
        timeoutMinutesInput: current && current.timeoutMinutes != null ? String(current.timeoutMinutes) : '',
        phoneMinutesInput: current && current.phoneMinutes != null ? String(current.phoneMinutes) : '',
        etaMinutesInput: current && current.etaMinutes != null ? String(current.etaMinutes) : '',
        rateRevision: rateInfo.revision,
        ratesInput: rateInfo.tiers.join(','),
        multiTripMode: multi.value || 'single_active_trip',
        multiTripRevision: multi.revision || 0,
        multiTripModeInput: multi.value || 'single_active_trip',
        auditLogs: audits
      });
    }).catch((error) => {
      if (!panel.current(this, seq)) return;
      this.setData({ loading: false });
      if (panel.authHandled(this, error)) return;
      this.setData({ loadError: describeError(error) });
    });
  },

  onSavePricing: function (event) {
    if (!panel.canWrite(this)) return Promise.resolve();
    const seq = this._loadSeq;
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
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '超时/履约规则已更新并写入审计日志' });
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

  onSelectMultiTripMode: function (event) {
    if (this.data.loading || this._saving) return;
    const mode = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.mode
      : 'single_active_trip';
    if (mode !== 'single_active_trip' && mode !== 'allow_multi_trip') return;
    this.setData({ multiTripModeInput: mode, actionError: '', actionSuccess: '' });
  },

  onSaveMultiTripMode: function (event) {
    if (!panel.canWrite(this)) return Promise.resolve();
    const seq = this._loadSeq;
    const ds = (event && event.currentTarget && event.currentTarget.dataset) || {};
    const reason = String(ds.reason !== undefined ? ds.reason : this.data.reasonInput || '').trim();
    if (!reason) {
      this.setData({ actionError: '请填写多行程策略变更原因（必填）' });
      return Promise.resolve();
    }
    const value = ds.mode || this.data.multiTripModeInput || 'single_active_trip';
    if (value !== 'single_active_trip' && value !== 'allow_multi_trip') {
      this.setData({ actionError: '多行程策略仅支持 single_active_trip 或 allow_multi_trip' });
      return Promise.resolve();
    }

    this._saving = true;
    this.setData({ saving: true, actionError: '', actionSuccess: '' });
    return adminApi.updateMultiTripMode({
      value: value,
      reason: reason,
      expectedRevision: this.data.multiTripRevision
    }, ds.idempotencyKey || createIdempotencyKey()).then((res) => {
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '多行程策略已更新并写入审计日志' });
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

  onSaveRates: function (event) {
    if (!panel.canWrite(this)) return Promise.resolve();
    const seq = this._loadSeq;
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
      if (!panel.current(this, seq)) return;
      this._saving = false;
      this.setData({ saving: false, actionSuccess: '跑腿阶梯费率已更新并写入审计日志' });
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
