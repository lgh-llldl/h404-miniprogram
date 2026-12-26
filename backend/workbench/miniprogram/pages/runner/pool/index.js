const config = require('../../../config/index');
const runnerApi = require('../../../api/runner');
const guard = require('../../../session/guard');
const manager = require('../../../session/manager');
const format = require('../../../utils/format');
const dashboard = require('../../../utils/dashboard');

const ROLE = 'runner';
const CHANNELS = [
  { value: '', label: '全部' },
  { value: 'hot_food', label: '热食' },
  { value: 'convenience', label: '小卖部' },
  { value: 'noodle', label: '面食' }
];

function describeError(error) {
  if (!error) return '未知错误';
  const code = error.code ? '[' + error.code + '] ' : '';
  return code + (error.message || '请求失败');
}

function displayValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

function mapTask(task) {
  const raw = task || {};
  const channel = raw.channel || '';
  const quoted = raw.quotedRewardFen;
  return {
    taskId: displayValue(raw.taskId),
    orderId: displayValue(raw.orderId),
    channel: channel,
    channelLabel: format.channelLabel(channel),
    campusId: displayValue(raw.campusId),
    merchantCount: typeof raw.merchantCount === 'number' ? raw.merchantCount : '—',
    status: raw.status || '',
    quotedRewardText: format.formatCurrencyFen(quoted),
    quotedRewardNote: typeof quoted === 'number'
      ? 'quotedRewardFen 为服务端计价示例（渠道首档行程费口径），非本单实际结算'
      : '服务端未返回 quotedRewardFen'
  };
}

Page({
  data: {
    envLabel: '',
    roleLabel: '跑腿员',
    actorId: '',
    mock: false,
    expiryText: '—',
    expiryNote: '',

    channels: CHANNELS,
    activeChannel: '',
    loading: false,
    loadError: '',
    lastLoadedAt: '',

    availableCount: 0,
    quotedRewardTotalText: '¥0.00',
    tasks: [],
    summary: {
      workStatusPlaceholder: true,
      deliveringPlaceholder: true,
      todayCompletedPlaceholder: true,
      todayIncomePlaceholder: true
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

  onSelectChannel: function (event) {
    const channel = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.channel
      : '';
    if (channel === this.data.activeChannel) return;
    if (channel !== '' && channel !== 'hot_food' && channel !== 'convenience' && channel !== 'noodle') return;
    this.setData({
      activeChannel: channel,
      tasks: [],
      availableCount: 0,
      quotedRewardTotalText: '¥0.00'
    });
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
      activeChannel: '',
      availableCount: 0,
      quotedRewardTotalText: '¥0.00',
      tasks: []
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
    const channel = this.data.activeChannel;

    return runnerApi.getAvailableTasks(channel ? { channel: channel } : {}).then(function (response) {
      if (seq !== self._loadSeq || revision !== manager.sessionRevision()) return;
      const payload = (response && response.data) || {};
      const rawList = Array.isArray(payload.items) ? payload.items : [];
      const summary = dashboard.summarizeRunnerTasks(rawList);
      const tasks = summary.items.map(mapTask);
      self.setData({
        loading: false,
        loadError: '',
        lastLoadedAt: format.formatDateTime(Date.now()),
        availableCount: summary.available,
        quotedRewardTotalText: format.formatCurrencyFen(summary.quotedRewardFenTotal),
        tasks: tasks
      });
    }).catch(function (error) {
      if (seq !== self._loadSeq || revision !== manager.sessionRevision()) return;
      if (guard.handleAuthError(error, wx)) {
        self.resetAccountData();
        return;
      }
      self.setData({
        loading: false,
        loadError: '加载可领取任务失败：' + describeError(error)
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
