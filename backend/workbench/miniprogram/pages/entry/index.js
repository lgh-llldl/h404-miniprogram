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
  denied: { type: 'info', text: '已清除未授权状态，可重新输入账号名称和密码登录。' },
  logged_out: { type: 'info', text: '已退出登录，本地会话已清除。可输入账号名称和密码重新登录或切换账号。' },
  revoked: { type: 'warn', text: '登录已失效或已被服务端撤销，本地会话已清除，请重新登录。' }
};

function describeError(error) {
  if (!error) return '未知错误';
  const code = error.code ? '[' + error.code + '] ' : '';
  return code + (error.message || '请求失败');
}

// 从登录页进入角色首页：优先 redirectTo（只替换当前登录页），不可用时退回 reLaunch。
// 两者都会离开登录页；redirectTo 不会像 reLaunch 那样重建整个页面栈，手机上切换时更不容易闪白。
function replacePage(url, handlers) {
  if (typeof wx === 'undefined') return false;
  const options = Object.assign({ url: url }, handlers || {});
  if (typeof wx.redirectTo === 'function') {
    wx.redirectTo(options);
    return true;
  }
  if (typeof wx.reLaunch === 'function') {
    wx.reLaunch(options);
    return true;
  }
  return false;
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
    noticeType: 'info',
    username: '',
    password: '',
    loginRole: "", loginLabel: "",
    passwordVisible: false,
    passwordSubmitting: false,
    restoring: false
  },

  // 本地存在有效的 30 天记住登录会话时，首屏就不渲染登录表单，避免自动跳转前闪一下登录页。
  hasRestorableSession: function () {
    const current = sessionStore.getSession();
    return !!current && !sessionStore.isSessionExpired(current) && !!guard.routeForRole(current.role);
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
      noticeType: reasonNotice ? reasonNotice.type : 'info',
      restoring: this.hasRestorableSession()
    });
  },

  onShow: function () {
    if (this.data.passwordSubmitting || this.data.submitting) return;
    // 已有有效会话时不再重复展示登录页：先用本地保存的会话，再向服务端校验，
    // 校验通过（或服务端暂时不可达但本地会话未过期）即按服务端会话角色直接进入对应首页。
    const current = sessionStore.getSession();
    if (!current) {
      if (this.data.restoring) this.setData({ restoring: false });
      return;
    }
    if (sessionStore.isSessionExpired(current)) {
      manager.clearLocalSession();
      this.setData({
        restoring: false,
        noticeText: '登录已过期，本地会话与业务缓存已清除，请重新登录。',
        noticeType: 'warn'
      });
      return;
    }
    if (!guard.routeForRole(current.role)) {
      manager.clearLocalSession();
      this.setData({ restoring: false });
      return;
    }
    const self = this;
    const seq = (this._restoreSeq = (this._restoreSeq || 0) + 1);
    this.setData({ restoring: true });
    const stillCurrent = function () {
      const latest = sessionStore.getSession();
      return !self._unloaded && seq === self._restoreSeq && !!latest && latest.token === current.token;
    };
    authApi.currentSession(current.token).then(function (response) {
      if (!stillCurrent()) return;
      const profile = (response && response.data) || {};
      if ((profile.role && profile.role !== current.role) || profile.active === false) {
        manager.clearLocalSession();
        self.setData({
          restoring: false,
          noticeText: '服务端会话角色或状态已变化，本地会话已清除，请重新登录。',
          noticeType: 'warn'
        });
        return;
      }
      // 保持 restoring，登录表单不会在跳转前重新出现闪一下。
      self.enterRole(current);
    }).catch(function (error) {
      if (!stillCurrent()) return;
      const status = error && error.statusCode;
      const code = error && error.code;
      if (status === 401 || status === 403 || code === 'SESSION_EXPIRED' || code === 'FORBIDDEN' ||
          code === 'UNAUTHORIZED' || code === 'ACCOUNT_DISABLED') {
        manager.clearLocalSession();
        self.setData({
          restoring: false,
          noticeText: '登录已失效或已被服务端撤销，本地会话已清除，请重新登录。',
          noticeType: 'warn'
        });
        return;
      }
      // 网络不可达：本地会话仍在有效期内则按“记住登录”直接进入，接口鉴权仍由服务端负责。
      if (!stillCurrent()) return;
      // 保持 restoring，登录表单不会在跳转前重新出现闪一下。
      self.enterRole(current);
    });
  },

  enterRole: function (session) {
    const target = guard.routeForRole(session.role);
    if (!target) return;
    manager.syncAppGlobalData(session);
    const self = this;
    const navigated = replacePage(target, {
      fail: function () {
        // 跳转失败时恢复显示登录表单，避免停在只有“正在恢复上次登录”的空白页。
        self.setData({ restoring: false, noticeText: '自动进入工作台失败，请重新登录。', noticeType: 'error' });
      }
    });
    if (!navigated) this.setData({ restoring: false });
  },

  onInputUsername: function (event) {
    this.setData({ username: (event.detail && event.detail.value) || '' });
  },

  chooseRole(e) {
    if (this.data.loginRole || this.data.restoring || this.data.passwordSubmitting || sessionStore.getSession()) return;
    const role = e.currentTarget.dataset.role;
    const labels = { merchant: '商家', runner: '配送员', admin: '管理员' };
    if (!Object.prototype.hasOwnProperty.call(labels, role)) return;
    this.setData({ loginRole: role, loginLabel: labels[role], noticeText: '', passwordVisible: false, password: '' });
  },
  closeLogin() {
    if (!this.data.passwordSubmitting) this.setData({ loginRole: '', username: '', password: '', passwordVisible: false, noticeText: '' });
  },
  onHide() {
    if (this.data.loginRole) this.setData({ password: '', passwordVisible: false });
  },

  onInputPassword: function (event) {
    this.setData({ password: (event.detail && event.detail.value) || '' });
  },

  onTogglePassword: function () {
    this.setData({ passwordVisible: !this.data.passwordVisible });
  },

  onPasswordLogin: function () {
    if (this.data.passwordSubmitting || this.data.submitting || this.data.restoring) return;
    const username = String(this.data.username || '').trim();
    const password = String(this.data.password || '');
    if (!username) {
      this.setData({ noticeText: '请输入账号名称。', noticeType: 'error' });
      return;
    }
    if (!password) {
      this.setData({ noticeText: '请输入密码。', noticeType: 'error' });
      return;
    }
    const self = this;
    this._restoreSeq = (this._restoreSeq || 0) + 1;
    this.setData({ passwordSubmitting: true, restoring: false, noticeText: '', noticeType: 'info' });
    const chosen = this.data.loginRole;
    const revision = manager.sessionRevision();
    authApi.passwordLogin({ username: username, password: password }).then(function (response) {
      if (self._unloaded || revision !== manager.sessionRevision() || (chosen && response.data?.role !== chosen)) {
        if (response.data?.token && sessionStore.getSession()?.token !== response.data.token) authApi.logout(response.data.token).catch(() => {});
        if (!self._unloaded) self.setData({ passwordSubmitting: false, password: '', passwordVisible: false,
          noticeType: 'error', noticeText: '身份不匹配或登录状态已变化，请重新选择。' });
        return;
      }
      let established;
      try {
        established = manager.establishPasswordSession(response.data);
      } catch (error) {
        self.setData({
          passwordSubmitting: false,
          password: '',
          noticeText: '登录响应校验失败：' + describeError(error),
          noticeType: 'error'
        });
        return;
      }
      const target = guard.routeForRole(established.session.role);
      if (!target) {
        manager.clearLocalSession();
        self.setData({
          passwordSubmitting: false,
          password: '',
          noticeText: '服务端返回的角色没有对应工作台首页，已清除会话。',
          noticeType: 'error'
        });
        return;
      }
      // 登录成功：会话令牌、角色、actorId、显示名与有效期已持久化到本地存储，密码不保存。
      self.setData({ loginRole: '', passwordSubmitting: false, passwordVisible: false, password: '' });
      const navigated = replacePage(target, {
        fail: function (error) {
          self.setData({
            noticeText: '登录成功，但跳转角色首页失败：' + describeError(error),
            noticeType: 'error'
          });
        }
      });
      if (!navigated) {
        self.setData({ noticeText: '当前运行环境不支持页面跳转。', noticeType: 'error' });
      }
    }).catch(function (error) {
      if (self._unloaded) return;
      const status = error && error.statusCode;
      let text;
      if (status === 401) {
        text = '账号名称或密码错误，请重新输入。';
      } else if (status === 403 || (error && error.code === 'FORBIDDEN')) {
        text = '该账号未获工作台授权或已停用。';
      } else if (status === 400) {
        text = '请输入账号名称和密码。';
      } else {
        text = '登录失败：' + describeError(error);
      }
      self.setData({ passwordSubmitting: false, passwordVisible: false, password: '', noticeText: text, noticeType: 'error' });
    });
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
    if (!config.getConfig().allowMockIdentityPicker || this.data.passwordSubmitting || this.data.submitting || this.data.restoring) return;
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
      const navigated = replacePage(target, {
        fail: function (error) {
          self.setData({
            noticeText: '认证成功，但跳转角色首页失败：' + describeError(error),
            noticeType: 'error'
          });
        }
      });
      if (!navigated) {
        self.setData({ noticeText: '当前运行环境不支持页面跳转。', noticeType: 'error' });
      }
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
