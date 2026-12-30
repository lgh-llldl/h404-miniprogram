const config = require('../../config/index');
const identities = require('../../mock/identities');
const authApi = require('../../api/auth');
const sessionStore = require('../../session/session');
const manager = require('../../session/manager');
const guard = require('../../session/guard');

const ROLES = [
  { role: 'merchant', label: '商家' },
  { role: 'runner', label: '配送员' },
  { role: 'admin', label: '管理员' }
];

// 只代填夹具账号。密码、角色授权与会话仍由 /auth/workbench/login 校验。
const DEMO_CHOICES = [
  { role: 'merchant', label: '商家（热食 A）', username: 'merchant', actorId: 'mer_hot_a' },
  { role: 'merchant', label: '商家（热食 B）', username: 'merchant_b', actorId: 'mer_hot_b' },
  { role: 'merchant', label: '商家（小卖部）', username: 'merchant_conv', actorId: 'mer_conv' },
  { role: 'runner', label: '配送员 1', username: 'runner', actorId: 'run_demo_001' },
  { role: 'runner', label: '配送员 2', username: 'runner2', actorId: 'run_demo_002' },
  { role: 'admin', label: '管理员', username: 'admin', actorId: 'adm_demo' }
];

function localDemoEnabled() {
  const runtime = config.getConfig();
  if (runtime.envVersion !== 'develop' || !runtime.allowMockIdentityPicker) return false;
  try {
    return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/api\/v1$/i.test(config.resolveApiBaseUrl());
  } catch (_) {
    return false;
  }
}

const REASON_NOTICES = {
  expired: { type: 'warn', text: '登录已过期，本地会话与业务缓存已清除，请重新认证。' },
  login_required: { type: 'info', text: '请先完成工作台身份认证，登录成功后将严格按服务端返回角色进入首页。' },
  invalid_role: { type: 'error', text: '本地会话角色无效，已清除本地会话，请重新认证。' },
  denied: { type: 'info', text: '已清除未授权状态，请重新选择身份登录。' },
  logged_out: { type: 'info', text: '已退出登录，本地会话已清除。请选择身份重新登录。' },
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
    demoLogin: false,
    choices: [],
    identities: [],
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
    const demoLogin = localDemoEnabled();
    const reason = options && options.reason ? decodeURIComponent(options.reason) : '';
    const reasonNotice = REASON_NOTICES[reason] || null;
    this.setData({
      envVersion: runtime.envVersion,
      envLabel: runtime.envLabel,
      apiBaseUrl: runtime.apiBaseUrl || '',
      isDev: isDev,
      demoLogin,
      choices: demoLogin ? DEMO_CHOICES : ROLES,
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
    if (!target) {
      manager.clearLocalSession();
      this.setData({ restoring: false, noticeType: 'error', noticeText: '角色无效，请重新登录。' });
      return;
    }
    manager.syncAppGlobalData(session);
    this._retryToken = null;
    this.setData({ restoring: true, noticeText: '' });
    const fail = () => {
      if (this._unloaded || sessionStore.getSession()?.token !== session.token) return;
      this._retryToken = session.token;
      this.setData({
        restoring: false, submitting: false, passwordSubmitting: false, activeIdentityId: '',
        loginRole: '', username: '', password: '', passwordVisible: false,
        noticeType: 'error', noticeText: '进入工作台失败，点击原身份重试，或选择其他身份登录。'
      });
    };
    try {
      if (!replacePage(target, { fail })) fail();
    } catch (_) { fail(); }
  },

  onInputUsername: function (event) {
    this.setData({ username: (event.detail && event.detail.value) || '' });
  },

  chooseRole(e) {
    if (this.data.loginRole || this.data.restoring || this.data.passwordSubmitting || this.data.submitting) return;
    const { role, actorId } = e.currentTarget.dataset;
    const choices = this.data.demoLogin ? DEMO_CHOICES : ROLES;
    const choice = choices.find(item => item.role === role && (!actorId || item.actorId === actorId));
    if (!choice) return;
    const current = sessionStore.getSession();
    if (current) {
      if (current.token !== this._retryToken) return;
      this._retryToken = null;
      if (current.role === role && (!choice.actorId || current.actorId === choice.actorId) &&
          !sessionStore.isSessionExpired(current)) return this.enterRole(current);
      // Switching roles clears local state synchronously before prompting for credentials.
      manager.logout();
    }
    this._demoAccount = this.data.demoLogin ? choice : null;
    this.setData({ loginRole: role, loginLabel: choice.label, noticeText: '', passwordVisible: false, password: '' });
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
    const chosen = this.data.loginRole;
    if (!chosen) return;
    const demo = this._demoAccount;
    if (!!demo !== localDemoEnabled()) {
      this.closeLogin();
      this.setData({ noticeText: '登录环境已变化，请重新打开工作台。', noticeType: 'error' });
      return;
    }
    const username = demo ? demo.username : String(this.data.username || '').trim();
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
    const revision = manager.sessionRevision();
    authApi.passwordLogin({ username: username, password: password }).then(function (response) {
      if (self._unloaded || revision !== manager.sessionRevision() || response.data?.role !== chosen ||
          (demo && (response.data.mock !== true || response.data.actorId !== demo.actorId))) {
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
      self.setData({ loginRole: '', passwordSubmitting: false, passwordVisible: false, password: '' });
      self.enterRole(established.session);
    }).catch(function (error) {
      if (self._unloaded) return;
      const status = error && error.statusCode;
      let text;
      if (status === 401) {
        text = demo ? '密码错误，请重新输入。' : '账号名称或密码错误，请重新输入。';
      } else if (status === 403 || (error && error.code === 'FORBIDDEN')) {
        text = demo ? '该身份暂不可用。' : '该账号未获工作台授权或已停用。';
      } else if (status === 400) {
        text = demo ? '请输入密码。' : '请输入账号名称和密码。';
      } else {
        text = '登录失败：' + describeError(error);
      }
      self.setData({ passwordSubmitting: false, passwordVisible: false, password: '', noticeText: text, noticeType: 'error' });
    });
  },

  onUnload: function () {
    this._unloaded = true;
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
      self.setData({ submitting: false, activeIdentityId: '' });
      self.enterRole(established.session);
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
