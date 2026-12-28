const sessionStore = require('./session');
const cache = require('./cache');
const authApi = require('../api/auth');

let revision = 0;
const watchers = new Set();
function onSessionChange(fn) {
  watchers.add(fn);
  return () => watchers.delete(fn);
}
function advanceRevision() {
  revision += 1;
  for (const fn of [...watchers]) {
    try { fn(); } catch (_) { /* a detached page must not interrupt logout */ }
  }
}
let expiryTimer;

function sessionRevision() {
  return revision;
}

function makeError(code, message, extra) {
  const error = new Error(message);
  error.code = code;
  if (extra) Object.assign(error, extra);
  return error;
}

function syncAppGlobalData(session) {
  clearTimeout(expiryTimer);
  if (session) {
    expiryTimer = setTimeout(function () {
      const current = sessionStore.getSession();
      if (!current) return;
      if (!sessionStore.isSessionExpired(current)) {
        syncAppGlobalData(current);
        return;
      }
      clearLocalSession();
      const guard = require('./guard');
      guard.redirectToEntry('expired');
    }, Math.min(sessionStore.remainingMs(session), 2147483647));
    if (expiryTimer && typeof expiryTimer.unref === 'function') expiryTimer.unref();
  }
  if (typeof getApp !== 'function') return;
  try {
    const app = getApp();
    if (!app) return;
    app.globalData = app.globalData || {};
    app.globalData.session = session || null;
    app.globalData.role = session ? session.role : '';
    app.globalData.actorId = session ? session.actorId : '';
    app.globalData.token = session ? session.token : '';
    app.globalData.expiresAt = session ? session.expiresAt : 0;
    app.globalData.mock = session ? !!session.mock : false;
  } catch (error) {
    // 全局态同步失败不影响已持久化会话。
  }
}

function validateLoginPayload(payload, requestIdentity) {
  if (!payload || typeof payload !== 'object') {
    throw makeError('INVALID_RESPONSE', '服务端登录响应为空或格式错误');
  }
  if (typeof payload.token !== 'string' || payload.token.trim() === '') {
    throw makeError('INVALID_TOKEN', '服务端未返回有效令牌，拒绝进入工作台');
  }
  if (!sessionStore.isWorkbenchRole(payload.role)) {
    throw makeError('INVALID_ROLE', '服务端返回的角色不在工作台授权范围内：' + (payload.role || '空'));
  }
  if (payload.active === false) {
    throw makeError('ACCOUNT_DISABLED', '该工作台角色已停用');
  }
  if (!requestIdentity || payload.role !== requestIdentity.role) {
    throw makeError('ROLE_MISMATCH', '服务端返回角色与请求身份不一致，拒绝跳转');
  }
  if (typeof payload.actorId !== 'string' || payload.actorId.trim() === '') {
    throw makeError('INVALID_ACTOR', '服务端登录响应缺少 actorId');
  }
  if (payload.actorId !== requestIdentity.actorId) {
    throw makeError('ACTOR_MISMATCH', '服务端返回 actorId 与请求身份不一致，拒绝跳转');
  }
}

/**
 * 账号名称 + 密码登录：角色与 actorId 完全由服务端响应决定，前端不提交也不猜测角色。
 */
function validatePasswordLoginPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw makeError('INVALID_RESPONSE', '服务端登录响应为空或格式错误');
  }
  if (typeof payload.token !== 'string' || payload.token.trim() === '') {
    throw makeError('INVALID_TOKEN', '服务端未返回有效令牌，拒绝进入工作台');
  }
  if (!sessionStore.isWorkbenchRole(payload.role)) {
    throw makeError('INVALID_ROLE', '服务端返回的角色不在工作台授权范围内：' + (payload.role || '空'));
  }
  if (payload.active === false) {
    throw makeError('ACCOUNT_DISABLED', '该工作台角色已停用');
  }
  if (typeof payload.actorId !== 'string' || payload.actorId.trim() === '') {
    throw makeError('INVALID_ACTOR', '服务端登录响应缺少 actorId');
  }
}

function establishPasswordSession(payload, options) {
  validatePasswordLoginPayload(payload);
  return establishSession(payload, { role: payload.role, actorId: payload.actorId }, options);
}

/**
 * 只有真实 /auth/workbench 成功响应且字段校验通过才建立会话。
 * 切换账号时无论旧缓存是否存在，都先清空所有账号业务缓存。
 */
function establishSession(payload, requestIdentity, options) {
  validateLoginPayload(payload, requestIdentity);
  const opts = options || {};
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const next = sessionStore.createSession(payload, {
    now: now,
    fallbackTtlMs: opts.fallbackTtlMs
  });
  if (sessionStore.isSessionExpired(next, now)) {
    throw makeError('SESSION_EXPIRED_RESPONSE', '服务端返回的会话已过期，拒绝进入工作台');
  }
  const previous = sessionStore.getSession();
  const switched = !!previous && (previous.role !== next.role || previous.actorId !== next.actorId);
  // 先清理旧账号业务缓存，再写入新会话，避免任何跨账号快照残留。
  const removedCacheKeys = cache.clearBusinessCache(previous || next);
  const saved = sessionStore.saveSession(next);
  advanceRevision();
  syncAppGlobalData(saved);
  return {
    session: saved,
    switched: switched,
    previousRole: previous ? previous.role : '',
    previousActorId: previous ? previous.actorId : '',
    removedCacheKeys: removedCacheKeys
  };
}

function clearLocalSession() {
  const previous = sessionStore.getSession();
  advanceRevision();
  sessionStore.clearStoredSession();
  const removedCacheKeys = cache.clearBusinessCache(previous);
  syncAppGlobalData(null);
  return {
    hadSession: !!previous,
    previousRole: previous ? previous.role : '',
    previousActorId: previous ? previous.actorId : '',
    removedCacheKeys: removedCacheKeys,
    localCleared: true
  };
}

/**
 * 退出登录：
 * 1. 先清理本地会话与业务缓存（确保立即生效）；
 * 2. 若本地存在有效令牌，再尽力通知服务端 /auth/logout（PG 分支存在，内存 Mock 为 404）；
 * 3. 无论服务端是否支持/可达，本地都不保留任何凭证或业务数据。
 */
async function logout(options) {
  const opts = options || {};
  const previous = sessionStore.getSession();
  if (!previous) {
    const cleared = clearLocalSession();
    return Object.assign(cleared, {
      serverLogout: {
        attempted: false,
        revoked: false,
        supported: false,
        reason: 'NO_LOCAL_SESSION'
      }
    });
  }

  const expired = sessionStore.isSessionExpired(previous, opts.now);
  const previousToken = previous.token;
  const cleared = clearLocalSession();

  let serverLogout;
  if (expired) {
    serverLogout = {
      attempted: false,
      revoked: false,
      supported: false,
      reason: 'LOCAL_SESSION_ALREADY_EXPIRED'
    };
  } else {
    try {
      const response = await authApi.logout(previousToken);
      serverLogout = {
        attempted: true,
        revoked: !!(response && response.data && response.data.revoked === true),
        supported: true,
        reason: ''
      };
    } catch (error) {
      if (error && (error.statusCode === 401 || error.code === 'SESSION_EXPIRED')) {
        serverLogout = {
          attempted: true,
          revoked: false,
          supported: true,
          reason: 'SERVER_SESSION_ALREADY_INVALID'
        };
      } else if (error && (error.statusCode === 404 || error.code === 'NOT_FOUND')) {
        serverLogout = {
          attempted: true,
          revoked: false,
          supported: false,
          reason: 'SERVER_LOGOUT_NOT_AVAILABLE'
        };
      } else {
        serverLogout = {
          attempted: true,
          revoked: false,
          supported: false,
          reason: (error && error.code) || 'LOGOUT_REQUEST_FAILED'
        };
      }
    }
  }

  return Object.assign(cleared, {
    serverLogout: serverLogout
  });
}

module.exports = {
  sessionRevision, onSessionChange,
  syncAppGlobalData,
  validateLoginPayload,
  validatePasswordLoginPayload,
  establishSession,
  establishPasswordSession,
  clearLocalSession,
  logout
};
