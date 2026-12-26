const config = require('../../config/index');
const identities = require('../../mock/identities');
const authApi = require('../../api/auth');
const sessionStore = require('../../session/session');
const manager = require('../../session/manager');
const guard = require('../../session/guard');

const MANUAL_ROLES = [
  { value: 'merchant', label: '商家 merchant' },
  { value: 'runner', label: '跑腿员 runner' },
  { value: 'admin', label: '管理员 admin' }
];

const REASON_NOTICES = {
  expired: { type: 'warn', text: '登录已过期，本地会话与业务缓存已清除，请重新认证。' },
  login_required: { type: 'info', text: '请先完成工作台身份认证，登录成功后将严格按服务端返回角色进入首页。' },
  invalid_role: { type: 'error', text: '本地会话角色无效，已清除本地会话，请重新认证。' },
  denied: { type: 'info', text: '已清除未授权状态，可重新选择身份进行认证。' }
};

function describeError(error) {
  if (!error) return '未知错误';
  const code = error.code ? '[' + error.code + '] ' : '';
  return code + (error.message || '请求失败');
}

Page({
  data: {
    envVersion: 'develop',
    envLabel: '开发环境',
    apiBaseUrl: '',
    isDev: false,
    identities: [],
    manualRoles: MANUAL_ROLES,
    manualRole: 'merchant',
    manualActorId: '',
    submitting: false,
    activeIdentityId: '',
    noticeText: '',
    noticeType: 'info'
  },

  onLoad: function (options) {
    const runtime = config.getConfig(undefined, typeof wx !== 'undefined' ? wx : null);
    const isDev = runtime.allowMockIdentityPicker === true;
    const reason = options && options.reason ? decodeURIComponent(options.reason) : '';
    const reasonNotice = REASON_NOTICES[reason] || null;
    this.setData({
      envVersion: runtime.envVersion,
      envLabel: runtime.envLabel,
      apiBaseUrl: runtime.apiBaseUrl || '',
      isDev: isDev,
      identities: isDev ? identities.listDevIdentities() : [],
      noticeText: reasonNotice ? reasonNotice.text : '',
      noticeType: reasonNotice ? reasonNotice.type : 'info'
    });
  },

  onShow: function () {
    // 已有有效会话时不再重复展示登录入口，按服务端会话角色回到对应首页。
    const current = sessionStore.getSession();
    if (!current) return;
    if (sessionStore.isSessionExpired(current)) {
      manager.clearLocalSession();
      this.setData({
        noticeText: '登录已过期，本地会话与业务缓存已清除，请重新认证。',
        noticeType: 'warn'
      });
      return;
    }
    const target = guard.routeForRole(current.role);
    if (!target) return;
    manager.syncAppGlobalData(current);
    if (typeof wx !== 'undefined' && typeof wx.reLaunch === 'function') {
      wx.reLaunch({ url: target });
    }
  },

  onUnload: function () {
    this._unloaded = true;
  },

  onInputActorId: function (event) {
    this.setData({ manualActorId: (event.detail && event.detail.value) || '' });
  },

  onSelectRole: function (event) {
    const role = event.currentTarget.dataset.role;
    if (!role) return;
    this.setData({ manualRole: role });
  },

  onIdentityLogin: function (event) {
    const id = event.currentTarget.dataset.id;
    const identity = identities.findDevIdentity(id);
    if (!identity) {
      this.setData({ noticeText: '未找到该 Mock 身份。', noticeType: 'error' });
      return;
    }
    this.submitIdentity({
      role: identity.role,
      actorId: identity.id
    }, identity.id);
  },

  onManualLogin: function () {
    const role = this.data.manualRole;
    const actorId = String(this.data.manualActorId || '').trim();
    if (!role) {
      this.setData({ noticeText: '请选择提交角色。', noticeType: 'error' });
      return;
    }
    if (!actorId) {
      this.setData({ noticeText: '请输入要验证的 actorId。', noticeType: 'error' });
      return;
    }
    this.submitIdentity({ role: role, actorId: actorId }, '');
  },

  submitIdentity: function (requestIdentity, activeIdentityId) {
    if (!config.getConfig().allowMockIdentityPicker || this.data.submitting) return;
    const self = this;
    this.setData({
      submitting: true,
      activeIdentityId: activeIdentityId || '',
      noticeText: '',
      noticeType: 'info'
    });

    authApi.workbenchLogin(requestIdentity).then(function (response) {
      if (self._unloaded) return;
      let established;
      try {
        established = manager.establishSession(response.data, requestIdentity);
      } catch (error) {
        self.setData({
          submitting: false,
          activeIdentityId: '',
          noticeText: '认证响应校验失败：' + describeError(error),
          noticeType: 'error'
        });
        return;
      }

      // 只信任服务端响应校验后的会话角色，绝不按账号前缀或请求参数猜测。
      const target = guard.routeForRole(established.session.role);
      if (!target) {
        manager.clearLocalSession();
        self.setData({
          submitting: false,
          activeIdentityId: '',
          noticeText: '服务端返回的角色没有对应工作台首页，已清除会话。',
          noticeType: 'error'
        });
        return;
      }

      self.setData({ submitting: false, activeIdentityId: '' });
      if (typeof wx === 'undefined' || typeof wx.reLaunch !== 'function') {
        self.setData({ noticeText: '当前运行环境不支持页面跳转。', noticeType: 'error' });
        return;
      }
      wx.reLaunch({
        url: target,
        fail: function (error) {
          self.setData({
            noticeText: '认证成功，但跳转角色首页失败：' + describeError(error),
            noticeType: 'error'
          });
        }
      });
    }).catch(function (error) {
      if (self._unloaded) return;
      self.setData({ submitting: false, activeIdentityId: '' });
      if (error && (error.statusCode === 403 || error.code === 'FORBIDDEN')) {
        // 负向顾客身份与其他未授权身份走同一服务端 403 通道，不建立任何本地会话。
        guard.redirectToDenied('forbidden', wx, {
          role: requestIdentity.role,
          actorId: requestIdentity.actorId,
          code: error.code,
          message: error.message
        });
        return;
      }
      self.setData({
        noticeText: '认证失败：' + describeError(error),
        noticeType: 'error'
      });
    });
  }
});
