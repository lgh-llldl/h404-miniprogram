/**
 * 前端路由守卫（仅体验层）。
 *
 * 作用：本地会话存在性/过期检查、按服务端会话角色自动跳转、统一处理 401/403。
 * 真正的权限边界仍以服务端接口鉴权为准；服务端会话过期与停用细分待 A 组联调。
 */

const sessionStore = require('./session');
const manager = require('./manager');

const ROLE_ROUTES = {
  merchant: '/pages/merchant/home/index',
  runner: '/pages/runner/pool/index',
  admin: '/pages/admin/overview/index'
};

const ENTRY_ROUTE = '/pages/entry/index';
const DENIED_ROUTE = '/pages/denied/index';

function routeForRole(role) {
  return ROLE_ROUTES[role] || '';
}

function getWx(wxApi) {
  return wxApi || (typeof wx !== 'undefined' ? wx : null);
}

function navigate(url, wxApi, method) {
  const api = getWx(wxApi);
  const fn = method || 'reLaunch';
  if (!api || typeof api[fn] !== 'function') {
    return { navigated: false, url: url, error: 'WX_NAVIGATION_UNAVAILABLE' };
  }
  try {
    api[fn]({
      url: url,
      fail: function () {
        // 页面跳转失败时不再递归跳转，由调用方保留错误提示。
      }
    });
    return { navigated: true, url: url };
  } catch (error) {
    return { navigated: false, url: url, error: error && error.message ? error.message : 'NAVIGATION_ERROR' };
  }
}

function redirectToEntry(reason, wxApi) {
  const query = reason ? '?reason=' + encodeURIComponent(reason) : '';
  return navigate(ENTRY_ROUTE + query, wxApi, 'reLaunch');
}

function redirectToDenied(reason, wxApi, extraQuery) {
  const parts = [];
  if (reason) parts.push('reason=' + encodeURIComponent(reason));
  if (extraQuery) {
    Object.keys(extraQuery).forEach(function (key) {
      const value = extraQuery[key];
      if (value !== undefined && value !== null && value !== '') {
        parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)));
      }
    });
  }
  const query = parts.length ? '?' + parts.join('&') : '';
  return navigate(DENIED_ROUTE + query, wxApi, 'reLaunch');
}

/**
 * 页面访问守卫：
 * - 无会话：回登录页 reason=login_required；
 * - 会话过期：清会话+缓存，回登录页 reason=expired；
 * - 角色不匹配：按会话角色跳到对应角色首页（前端体验层自动路由）；
 * - 角色合法且匹配：返回会话供页面读取。
 */
function ensurePageAccess(requiredRole, wxApi, now) {
  const current = sessionStore.getSession();
  if (!current) {
    const nav = redirectToEntry('login_required', wxApi);
    return {
      allowed: false,
      reason: 'NO_SESSION',
      redirect: nav.url,
      navigated: nav.navigated
    };
  }
  if (sessionStore.isSessionExpired(current, now)) {
    manager.clearLocalSession();
    const nav = redirectToEntry('expired', wxApi);
    return {
      allowed: false,
      reason: 'SESSION_EXPIRED',
      redirect: nav.url,
      navigated: nav.navigated
    };
  }
  if (!sessionStore.isWorkbenchRole(current.role)) {
    manager.clearLocalSession();
    const nav = redirectToEntry('invalid_role', wxApi);
    return {
      allowed: false,
      reason: 'INVALID_ROLE',
      redirect: nav.url,
      navigated: nav.navigated
    };
  }
  if (requiredRole && current.role !== requiredRole) {
    const target = routeForRole(current.role);
    if (!target) {
      manager.clearLocalSession();
      const nav = redirectToEntry('invalid_role', wxApi);
      return {
        allowed: false,
        reason: 'INVALID_ROLE',
        redirect: nav.url,
        navigated: nav.navigated
      };
    }
    const nav = navigate(target, wxApi, 'reLaunch');
    return {
      allowed: false,
      reason: 'ROLE_REDIRECT',
      redirect: target,
      navigated: nav.navigated,
      session: current
    };
  }
  manager.syncAppGlobalData(current);
  return {
    allowed: true,
    session: current
  };
}

/**
 * 统一处理页面接口的 401/403。
 * 登录页的 403 需要区分负向顾客示例与普通未授权，不经过此函数。
 */
function handleAuthError(error, wxApi) {
  if (!error) return false;
  const code = error.code || '';
  const status = error.statusCode || 0;
  if (code === 'ACCOUNT_DISABLED' || code === 'USER_DISABLED' || code === 'DISABLED') {
    manager.clearLocalSession();
    redirectToDenied('disabled', wxApi, { code: code });
    return true;
  }
  if (status === 401 || code === 'SESSION_EXPIRED') {
    manager.clearLocalSession();
    redirectToEntry('expired', wxApi);
    return true;
  }
  if (status === 403 || code === 'FORBIDDEN') {
    manager.clearLocalSession();
    redirectToDenied('forbidden', wxApi, { code: code });
    return true;
  }
  return false;
}

module.exports = {
  ROLE_ROUTES,
  ENTRY_ROUTE,
  DENIED_ROUTE,
  routeForRole,
  redirectToEntry,
  redirectToDenied,
  ensurePageAccess,
  handleAuthError
};
