const api = require('../../../api/runner');
const guard = require('../../../session/guard');
const manager = require('../../../session/manager');
const format = require('../../../utils/format');
const config = require('../../../config/index');

const channels = ['hot_food', 'convenience'];
const labels = {
  open: '可追加', locked: '已锁价', exception: '异常审核中', assigned: '待取齐',
  picked_up: '已取齐', delivering: '配送中', delivered: '已送达', cancelled: '已取消'
};
const titles = { depart: '确认出发配送', exception: '上报异常原因' };
const errors = {
  DELIVERY_ALREADY_CLAIMED: '任务已被领取，请重新选择',
  DELIVERY_CAPACITY_EXCEEDED: '已达服务端限制，请减少单数',
  DELIVERY_CHANNEL_MISMATCH: '热食和小卖部请分趟领取',
  DELIVERY_PROOF_REQUIRED: '请拍摄食物+寝室门牌号作为送达凭证',
  ORDER_STATE_CONFLICT: '状态已变化，请核对最新进度',
  VALIDATION_ERROR: '请核对订单号或输入内容后重试'
};

function guessMimeType(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

function chooseProofPhoto() {
  return new Promise((resolve, reject) => {
    if (typeof wx.chooseMedia === 'function') {
      wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['camera', 'album'],
        sizeType: ['compressed'],
        success: res => {
          const file = res && res.tempFiles && res.tempFiles[0];
          if (!file || !file.tempFilePath) return reject(new Error('NO_PHOTO_SELECTED'));
          resolve(file.tempFilePath);
        },
        fail: reject
      });
      return;
    }
    if (typeof wx.chooseImage === 'function') {
      wx.chooseImage({
        count: 1,
        sourceType: ['camera', 'album'],
        sizeType: ['compressed'],
        success: res => {
          const filePath = res && res.tempFilePaths && res.tempFilePaths[0];
          if (!filePath) return reject(new Error('NO_PHOTO_SELECTED'));
          resolve(filePath);
        },
        fail: reject
      });
      return;
    }
    reject(new Error('PHOTO_API_UNAVAILABLE'));
  });
}

function readPhotoBase64(filePath) {
  return new Promise((resolve, reject) => {
    if (typeof wx.getFileSystemManager !== 'function') {
      return reject(new Error('FS_API_UNAVAILABLE'));
    }
    wx.getFileSystemManager().readFile({
      filePath,
      encoding: 'base64',
      success: res => resolve(res.data),
      fail: reject
    });
  });
}

function store(row) {
  return { itemId: row.itemId, merchantOrderId: row.merchantOrderId,
    name: row.merchantName || row.merchantId };
}

function mapTrip(row) {
  if (!channels.includes(row.channel) || !row.tripId) throw new Error('INVALID_TRIP');
  return {
    tripId: row.tripId, channel: row.channel, label: format.channelLabel(row.channel),
    status: row.status, statusLabel: labels[row.status] || '待核实',
    count: row.orderCount, reward: format.formatCurrencyFen(row.rewardFen),
    tasks: row.tasks.map(t => ({
      taskId: t.taskId, orderId: t.orderId, businessDate: t.businessDate || '', messageNo: t.displayOrderNo || t.orderNo || '', orderNo: t.orderNo || '', tripId: row.tripId,
      status: t.status, label: labels[t.status] || '待核实',
      active: ['assigned', 'picked_up', 'delivering'].includes(t.status),
      pickedStores: t.pickedStores.map(store), pendingStores: t.pendingStores.map(store)
    }))
  };
}

function detailFor(task, data) {
  const row = data.task || data;
  if (row.taskId !== task.taskId || row.tripId !== task.tripId || row.orderId !== task.orderId ||
      row.status !== task.status || !task.active) throw new Error('STALE_TASK');
  const ready = data.readyMerchantOrderIds ||
    (data.merchantOrders || []).filter(x => x.kitchenStatus === 'ready').map(x => x.merchantOrderId);
  const a = data.address || {};
  return {
    taskId: task.taskId,
    orderNo: data.orderNo || row.orderNo || task.orderNo || '',
    destination: [a.buildingHint || a.buildingName, a.roomNo, a.bedLabel].filter(Boolean).join(' · '),
    pending: task.pendingStores.map(s => ({ ...s, ready: ready.includes(s.merchantOrderId) })),
    canComplete: ['picked_up', 'delivering'].includes(task.status) &&
      !task.pendingStores.length && task.pickedStores.length > 0,
    pgActions: !data.task
  };
}

const cleared = () => ({ openingId: '', tasks: [], trips: [], selected: [], detail: null, busy: false,
  stale: false, loading: false, error: '', notice: '', actorId: '', expiryText: '', mock: false });
// slideReset is intentionally kept out of cleared(): bumping it tells every
// <slide-confirm> on the page to spring back to the left.

Page({
  data: { ...cleared(), channel: 'hot_food', slideReset: 0 },
  onLoad() {
    this._stopSession = manager.onSessionChange(() => { this.hiddenView = null; this.clear(); });
    this.seq = 0;
    this.online = e => { if (e.isConnected && this.visible && !this.data.loading) this.refresh('', undefined, true); };
    if (wx.onNetworkStatusChange) wx.onNetworkStatusChange(this.online);
  },
  onShow() {
    this.visible = true;
    this.restoreHiddenView();
    this.resolveVisibleWaiters();
    // 送达凭证拍照/选图期间页面会隐藏再显示；此时由凭证流程自己在完成后同步，避免中途刷新打断。
    if (this.proofFlow) return;
    return this.refresh('', undefined, true);
  },
  onHide() {
    this.visible = false;
    // 页面隐藏（切后台、打开相机/相册、跳转）时仍清空页面数据，避免地址等详情留在后台页面里；
    // 但先留一份同一会话的快照，回到页面时立即恢复显示，再静默同步，避免先闪一下空列表。
    this.hiddenView = this.snapshotView();
    this.clear();
  },
  onUnload() {
    this._stopSession?.();
    this.unloaded = true;
    this.hiddenView = null;
    this.onHide();
    this.hiddenView = null;
    this.resolveVisibleWaiters();
    if (wx.offNetworkStatusChange) wx.offNetworkStatusChange(this.online);
  },
  clear() {
    this.seq++;
    this.revision = null;
    this.setData(cleared());
  },
  snapshotView() {
    const revision = manager.sessionRevision();
    if (this.revision == null || this.revision !== revision) return null;
    const d = this.data;
    if (!d.trips.length && !d.tasks.length) return null;
    return {
      revision,
      channel: d.channel,
      view: {
        tasks: d.busy ? d.tasks.map(t => ({ ...t, selected: false })) : d.tasks, trips: d.trips, selected: d.busy ? [] : d.selected, detail: null, stale: d.stale,
        notice: d.notice, error: d.error, actorId: d.actorId, mock: d.mock,
        expiryText: d.expiryText, expiryNote: d.expiryNote, envLabel: d.envLabel || ''
      }
    };
  },
  restoreHiddenView() {
    const snap = this.hiddenView;
    this.hiddenView = null;
    if (!snap || snap.revision !== manager.sessionRevision()) return false;
    const access = guard.ensurePageAccess('runner', wx);
    if (!access.allowed) return false;
    this.revision = snap.revision;
    this.setData({ ...snap.view, busy: !!this.proofFlow, loading: false });
    return true;
  },
  // 拍照/选图会让页面触发 onHide → onShow；等页面重新可见后再继续提交，避免凭证流程被中断。
  waitUntilVisible() {
    if (this.visible || this.unloaded) return Promise.resolve();
    return new Promise(resolve => { (this.visibleWaiters = this.visibleWaiters || []).push(resolve); });
  },
  resolveVisibleWaiters() {
    const waiters = this.visibleWaiters || [];
    this.visibleWaiters = [];
    waiters.forEach(resolve => resolve());
  },
  onLogout() {
    if (this._loggingOut) return;
    this._loggingOut = true;
    this.hiddenView = null;
    this.clear();
    manager.logout();
    wx.reLaunch({ url: guard.ENTRY_ROUTE });
  },
  async onPullDownRefresh() {
    try { await this.onRefresh(); } finally { wx.stopPullDownRefresh(); }
  },
  current(seq) {
    return this.visible && seq === this.seq && this.revision === manager.sessionRevision();
  },
  // 同一会话内的写操作：页面因相机/相册暂时隐藏时不视为失效。
  sameSession(revision) {
    return !this.unloaded && revision === manager.sessionRevision();
  },
  available() {
    if (!this.visible || this.data.stale || this.data.busy || this.data.loading) return false;
    if (!this.current(this.seq) || !guard.ensurePageAccess('runner', wx).allowed) {
      this.clear();
      return false;
    }
    return true;
  },
  onRefresh() { return this.refresh(''); },
  async refresh(notice, requestedChannel, automatic = false) {
    if (!this.visible || this.data.busy || this.data.loading) return;
    const access = guard.ensurePageAccess('runner', wx);
    if (!access.allowed) return this.clear();
    if (this.revision !== manager.sessionRevision()) this.clear();
    this.revision = manager.sessionRevision();
    const seq = ++this.seq;
    const session = access.session;
    const channel = requestedChannel || this.data.channel;
    // 刷新、切换热食/小卖部、操作后同步时保留当前列表，等新数据到达后整体替换，避免列表先清空闪一下。
    this.setData({ loading: true, busy: false, error: '', notice, actorId: session.actorId, mock: !!session.mock,
      envLabel: config.getConfig(undefined, wx).envLabel || '',
      expiryText: format.formatDateTime(session.expiresAt), expiryNote: format.expirySourceNote(session.expirySource) });
    try {
      const [pool, mine] = await Promise.all([api.getAvailableTasks({ channel }), api.getTrips()]);
      if (!this.current(seq)) return;
      // 仅在同一会话自动同步时保留整批选择，变价或缺单均要求重新选择。
      const tasks = pool.data.items.filter(t => t.channel === channel && t.status === 'unassigned')
        .map(t => ({ taskId: t.taskId, campus: t.campusId, count: t.merchantCount,
          quote: format.formatCurrencyFen(t.quotedRewardFen), selected: false }));
      const trips = mine.data.items.map(mapTrip);
      const picks = automatic ? this.data.selected : [];
      const keep = picks.every(id => {
        const old = this.data.tasks.find(t => t.taskId === id);
        const next = tasks.find(t => t.taskId === id);
        return old && next && old.quote === next.quote && old.campus === next.campus && old.count === next.count;
      });
      const selected = keep ? picks : [];
      if (selected.length) tasks.forEach(t => { t.selected = selected.includes(t.taskId); });
      this.setData({ channel, stale: false, tasks, trips, selected, detail: null, loading: false,
        notice: keep ? notice : '所选任务有变化，请重新选择' });
    } catch (e) {
      if (!this.current(seq)) return;
      if (guard.handleAuthError(e, wx)) return this.clear();
      this.setData({ loading: false, stale: true, selected: [], detail: null,
        tasks: this.data.tasks.map(t => ({ ...t, selected: false })),
        error: '同步失败，当前列表仅供参考。请刷新后再操作' });
    }
  },
  onChannel(e) {
    const { channel } = e.currentTarget.dataset;
    if (!channels.includes(channel) || !this.available()) return;
    if (channel === this.data.channel) return;
    return this.refresh('', channel);
  },
  onToggle(e) {
    if (!this.available()) return;
    const { id } = e.currentTarget.dataset;
    const tasks = this.data.tasks.map(t => t.taskId === id ? { ...t, selected: !t.selected } : t);
    const selected = tasks.filter(t => t.selected).map(t => t.taskId);
    if (selected.length > 5) return this.setData({ error: '每趟最多 5 单' });
    this.setData({ tasks, selected, error: '', notice: '' });
  },
  resetSlides() {
    this.setData({ slideReset: (this.data.slideReset || 0) + 1 });
  },
  find(id) {
    for (const trip of this.data.trips) {
      const task = trip.tasks.find(t => t.taskId === id);
      if (task) return task;
    }
  },
  async onDetail(e) {
    if (!this.available()) return;
    const task = this.find(e.currentTarget.dataset.id);
    if (!task || !task.active) return;
    if (this.data.detail && this.data.detail.taskId === task.taskId) return this.setData({ detail: null });
    const seq = this.seq;
    // 切换到另一单详情时保留当前已展开的详情，等新详情返回后替换，避免详情区域先收起再展开闪一下。
    this.setData({ busy: true, openingId: task.taskId, error: '', notice: '' });
    try {
      const response = await api.getDetail(task.orderId);
      if (this.current(seq)) {
        this.setData({ busy: false, openingId: '', detail: detailFor(task, response.data) });
      }
    } catch (err) {
      if (this.current(seq)) {
        this.setData({openingId:''});
        return this.recover(err, '详情不可用，请核对任务归属和进度');
      }
    }
  },
  onClaim(e) {
    const { single, trip: requested } = e.currentTarget.dataset;
    const { trips, channel, tasks } = this.data;
    let trip = requested;
    let selected = this.data.selected;
    if (single !== undefined) {
      if (!this.available() || !single || !tasks.some(t => t.taskId === single)) return;
      selected = [single];
      const active = trips.filter(t => ['open', 'locked', 'exception'].includes(t.status));
      if (active.length > 1 || active.some(t => t.status !== 'open' || t.channel !== channel)) {
        return this.setData({ error: '请先完成当前行程' });
      }
      trip = active[0]?.tripId;
    }
    if (!this.available() || !selected.length) return;
    const target = trips.find(t => t.tripId === trip);
    if (trip && (!target || target.channel !== channel || target.status !== 'open')) return;
    if (selected.length + (target ? target.count : 0) > 5) return this.setData({ error: '每趟最多 5 单' });
    this.confirm((trip ? '追加' : '领取') + format.channelLabel(channel) + ' ' + selected.length + ' 单',
      false, () => api.claim(selected, trip));
  },
  onAction(e) {
    if (!this.available()) return;
    const { action, sub } = e.currentTarget.dataset;
    const d = this.data.detail;
    if (!d) return;
    const task = this.find(d.taskId);
    const shop = d.pending.find(s => s.merchantOrderId === sub && s.ready);
    if (!task || !task.active) return;
    const allowed = { pickup: task.status === 'assigned' && !!shop, complete: d.canComplete,
      depart: d.pgActions && task.status === 'picked_up', exception: d.pgActions };
    if (allowed[action] !== true) return;
    if (action === 'complete') return this.completeWithPhoto(task);
    if (action === 'pickup') return this.pickupByOrderNo(task, shop, d);
    this.confirm(titles[action], action !== 'depart', value => api.act(task, action, value, shop), action);
  },
  // Fired by <slide-confirm> once the thumb reaches the right edge.
  onSlideConfirm(e) {
    if (!this.available()) {
      // A duplicate confirm while a request is in flight must not unlock the slider.
      if (!this.data.busy) this.resetSlides();
      return;
    }
    const { action, sub } = e.currentTarget.dataset;
    const d = this.data.detail;
    const task = d && this.find(d.taskId);
    const shop = d && d.pending.find(s => s.merchantOrderId === sub && s.ready);
    if (!task || !task.active) {
      this.resetSlides();
      return;
    }
    if (action === 'pickup' && task.status === 'assigned' && shop) return this.pickupByOrderNo(task, shop, d);
    if (action === 'complete' && d.canComplete) return this.completeWithPhoto(task);
    this.resetSlides();
  },
  // 「我已取餐」: confirm pickup straight away with the order number, no modal.
  async pickupByOrderNo(task, shop, d) {
    const ono = d.orderNo || task.orderNo || '';
    if (!ono) {
      this.resetSlides();
      return this.setData({ error: '订单号不可用，请刷新后重试' });
    }
    const seq = this.seq;
    this.setData({ busy: true, error: '', notice: '' });
    if (!guard.ensurePageAccess('runner', wx).allowed) {
      this.resetSlides();
      return this.clear();
    }
    try {
      const response = await api.act(task, 'pickup', ono, shop);
      if (!this.current(seq)) return;
      this.setData({ busy: false });
      this.resetSlides();
      const allPicked = response.data.status === 'picked_up' && task.pickedStores.length > 0;
      await this.refresh(allPicked ? '本单已取齐，送达时只需拍 1 张照片' :
        '已按订单号 ' + (task.messageNo || ono) + ' 确认取餐');
    } catch (err) {
      if (!this.current(seq)) return;
      this.resetSlides();
      await this.recover(err, '结果未确认，请核对最新行程后重试');
    }
  },
  // 「我已送达」: photo of food + dorm door plate is the delivery proof.
  onProofHint() {
    if (this.available() && this.data.detail?.canComplete) {
      wx.showToast({ title: "拍清餐品和门牌，避开人脸", icon: "none", duration: 2600 });
    }
  },
  async completeWithPhoto(task) {
    const revision = manager.sessionRevision();
    this.proofFlow = true;
    this.setData({ busy: true, error: '', notice: '' });
    if (!guard.ensurePageAccess('runner', wx).allowed) {
      this.proofFlow = false;
      this.resetSlides();
      return this.clear();
    }
    // 打开相机/相册时手机端会触发 onHide（清空页面并作废 seq）再 onShow，
    // 所以这里按会话而不是 seq 判断是否继续，并等页面重新可见后再上传。
    const alive = async () => {
      await this.waitUntilVisible();
      return this.sameSession(revision) && !!guard.ensurePageAccess('runner', wx).allowed;
    };
    let confirming = false;
    try {
      const filePath = await chooseProofPhoto();
      if (!(await alive())) return;
      this.setData({ notice: '正在上传送达照片…' });
      const dataBase64 = await readPhotoBase64(filePath);
      if (!(await alive())) return;
      const uploaded = await api.uploadDeliveryProof(task.taskId, {
        contentType: guessMimeType(filePath),
        dataBase64
      });
      if (!(await alive())) return;
      const proofUrl = uploaded && uploaded.data && uploaded.data.proofPhotoUrl;
      if (!proofUrl) throw new Error('UPLOAD_FAILED');
      confirming = true;
      this.setData({ notice: '照片已上传，正在确认送达…' });
      const response = await api.act(task, 'complete', proofUrl);
      if (!(await alive())) return;
      this.proofFlow = false;
      this.setData({ busy: false });
      this.resetSlides();
      const delivered = response.data.status === 'delivered' &&
        response.data.taskId === task.taskId;
      await this.refresh(delivered ? '送达凭证已上传，订单已送达' : '送达结果未确认，请核对最新行程');
    } catch (err) {
      if (!(await alive())) return;
      this.proofFlow = false;
      this.resetSlides();
      const cancelled = err && ((err.errMsg && /cancel/i.test(err.errMsg)) || err.message === 'NO_PHOTO_SELECTED');
      if (!confirming && cancelled) return this.setData({ busy: false, notice: '已取消拍照，未确认送达' });
      await this.recover(err, confirming ? '送达结果未确认，请核对最新行程' : '送达凭证上传失败，请重新拍照重试');
    } finally {
      this.proofFlow = false;
    }
  },
  confirm(title, editable, submit, action) {
    const seq = this.seq;
    this.setData({ busy: true, error: '', notice: '' });
    wx.showModal({
      title, editable, content: editable ? '' : '提交后将重新同步行程与服务端报价',
      placeholderText: action === 'exception' ? '1–300 字，请勿填写个人信息' : '请现场核验',
      fail: () => { if (this.current(seq)) this.setData({ busy: false, error: '请重新操作' }); },
      success: async result => {
        if (!this.current(seq)) return;
        if (!result.confirm) return this.setData({ busy: false });
        const value = (result.content || '').trim();
        if ((editable && !value) ||
            (action === 'exception' && value.length > 300)) {
          return this.setData({ busy: false, error: '输入不符合要求，请重新填写' });
        }
        if (!guard.ensurePageAccess('runner', wx).allowed) return this.clear();
        try {
          const response = await submit(value);
          if (!this.current(seq)) return;
          this.setData({ busy: false });
          const delivered = action === 'complete' && response.data.status === 'delivered' &&
            response.data.taskId === this.data.detail.taskId;
          await this.refresh(delivered ? '服务端已确认该主单送达' : '');
        } catch (err) {
          if (this.current(seq)) await this.recover(err, '结果未确认，请核对最新行程后重试');
        }
      }
    });
  },
  recover(err, fallback) {
    if (guard.handleAuthError(err, wx)) return this.clear();
    this.setData({ busy: false });
    return this.refresh(errors[err.code] || fallback);
  }
});
