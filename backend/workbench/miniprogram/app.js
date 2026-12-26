const sessionStore = require('./session/session');
const manager = require('./session/manager');

App({
  globalData: {
    session: null,
    role: null,
    actorId: null,
    token: null,
    expiresAt: 0,
    mock: false
  },

  onLaunch: function () {
    this.restoreSession();
  },

  onShow: function () {
    this.restoreSession();
  },

  restoreSession: function () {
    const current = sessionStore.getSession();
    if (!current) {
      manager.syncAppGlobalData(null);
      return null;
    }
    if (sessionStore.isSessionExpired(current)) {
      manager.clearLocalSession();
      return null;
    }
    manager.syncAppGlobalData(current);
    return current;
  }
});
