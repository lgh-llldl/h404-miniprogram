"use strict";

const env = require("./env");

const SESSION_STORAGE_KEY = "h404_session" + require("./phoneTest").scope;
const OWNER_KEY = "h404_customer_owner";
const CUSTOMER_KEYS = ["h404_address", "h404_user", "h404_profile", "h404_phone", "h404_bed_code",
  "h404_orders", "h404_tickets", "h404_tasks", "h404_claimed", "h404_selected_coupon",
  "h404_lot", "h404_recent_foods", "h404_pack_opts"];
const FALLBACK_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const EXPIRY_SKEW_MS = 30 * 1000;

let inflightLogin = null;
let loginRevision = 0;
let customerRevision = 0;
let activeOwner;

function getWx(wxApi) {
  return wxApi || (typeof wx !== "undefined" ? wx : null);
}

function requestId() {
  return "auth-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
}

function createAuthError(code, message, extra) {
  const err = new Error(message || code);
  err.code = code || "AUTH_ERROR";
  if (extra) Object.assign(err, extra);
  return err;
}

function normalizeSession(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.token !== "string" || !raw.token.trim()) return null;
  if (typeof raw.userId !== "string" || !raw.userId.trim()) return null;
  const expiresAt =
    typeof raw.expiresAt === "string" && raw.expiresAt && !Number.isNaN(Date.parse(raw.expiresAt))
      ? raw.expiresAt
      : new Date(Date.now() + FALLBACK_SESSION_TTL_MS).toISOString();
  return {
    token: raw.token.trim(),
    expiresAt,
    userId: raw.userId.trim(),
    openId: raw.openId || raw.openid || "",
    subject: raw.subject || raw.sub || "",
    role: typeof raw.role === "string" && raw.role ? raw.role : "customer",
    addressId: raw.addressId || null,
    mock: Boolean(raw.mock)
  };
}

function getSession(wxApi) {
  const api = getWx(wxApi);
  if (!api || typeof api.getStorageSync !== "function") return null;
  try {
    return normalizeSession(api.getStorageSync(SESSION_STORAGE_KEY));
  } catch (err) {
    return null;
  }
}

function isSessionExpired(session, now) {
  if (!session || !session.token) return true;
  if (!session.expiresAt) return false;
  const ts = Date.parse(session.expiresAt);
  if (Number.isNaN(ts)) return true;
  const current = typeof now === "number" ? now : Date.now();
  return ts <= current + EXPIRY_SKEW_MS;
}

const listeners = new Set();
function onSessionChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function onCustomerChange(listener) {
  return onSessionChange((id, changed) => { if (changed) listener(); });
}
function invalidateViews(userId, changed) {
  if (changed) customerRevision++;
  for (const listener of [...listeners]) {
    try { listener(userId, changed); } catch (_) { /* A disposed page cannot block logout. */ }
  }
}

function ownerOf(session) {
  return session && JSON.stringify([SESSION_STORAGE_KEY, session.userId, session.openId, session.subject]);
}

function removeKey(api, key) {
  try {
    if (api.removeStorageSync) return api.removeStorageSync(key);
  } catch (_) { /* Try overwriting the value below. */ }
  api.setStorageSync(key, null);
}

function resetCustomer(api) {
  const data = typeof getApp === "function" && getApp()?.globalData;
  if (data) Object.assign(data, { address: null, userInfo: null, profile: null, openSupport: false });
  for (const key of CUSTOMER_KEYS) removeKey(api, key);
}

// Never restore unowned data from an older build, an expired login or another TEST scope.
function restoreCustomerCache(api) {
  const session = getSession(api);
  activeOwner = isSessionExpired(session) ? null : ownerOf(session);
  if (!activeOwner || api.getStorageSync(OWNER_KEY) !== activeOwner) resetCustomer(api);
  api.setStorageSync(OWNER_KEY, activeOwner);
}

function saveSession(raw, wxApi) {
  const session = normalizeSession(raw);
  if (!session) throw createAuthError("INVALID_SESSION", "服务端返回的会话信息无效");
  const api = getWx(wxApi);
  const owner = ownerOf(session);
  const previous = ownerOf(getSession(api)) || activeOwner || api?.getStorageSync?.(OWNER_KEY);
  const changed = !!previous && previous !== owner;
  loginRevision++;
  inflightLogin = null;
  if (api && typeof api.setStorageSync === "function") {
    if (changed) resetCustomer(api);
    api.setStorageSync(OWNER_KEY, owner);
    api.setStorageSync(SESSION_STORAGE_KEY, session);
  }
  activeOwner = owner;
  invalidateViews(session.userId, changed);
  return session;
}

function clearSession(wxApi) {
  loginRevision++;
  inflightLogin = null;
  activeOwner = null;
  const api = getWx(wxApi);
  try {
    if (api) {
      removeKey(api, SESSION_STORAGE_KEY);
      removeKey(api, OWNER_KEY);
      resetCustomer(api);
    }
  } finally {
    invalidateViews(undefined, true);
  }
}

function wxLoginCode(wxApi) {
  const api = getWx(wxApi);
  if (!api || typeof api.login !== "function") {
    return Promise.reject(createAuthError("WX_LOGIN_UNAVAILABLE", "当前环境不支持 wx.login"));
  }
  return new Promise((resolve, reject) => {
    api.login({
      success(res) {
        if (res && typeof res.code === "string" && res.code.trim()) {
          resolve(res.code.trim());
        } else {
          reject(createAuthError("WX_LOGIN_FAILED", "微信登录未返回有效 code"));
        }
      },
      fail(err) {
        reject(
          createAuthError(
            "WX_LOGIN_FAILED",
            (err && (err.errMsg || err.message)) || "微信登录失败，请重试"
          )
        );
      }
    });
  });
}

function rawRequest(wxApi, opts) {
  const api = getWx(wxApi);
  if (!api || typeof api.request !== "function") {
    return Promise.reject(createAuthError("WX_REQUEST_UNAVAILABLE", "当前环境不支持 wx.request"));
  }
  return new Promise((resolve, reject) => {
    require("./phoneTest").request(api, {
      url: opts.url,
      method: opts.method || "GET",
      data: opts.data,
      header: opts.header || {},
      timeout: opts.timeout || 6000,
      success(res) {
        resolve(res);
      },
      fail(err) {
        reject(
          createAuthError(
            "NETWORK_ERROR",
            opts.networkMessage || "未连接模拟服务，请检查连接后重试",
            { detail: err }
          )
        );
      }
    });
  });
}

async function loginWithWechat(options) {
  const revision = loginRevision;
  const opts = options || {};
  const wxApi = getWx(opts.wx);
  const envVersion = opts.envVersion || env.detectEnvVersion(wxApi);
  const baseURL = env.resolveApiBaseUrl(Object.assign({}, opts, { wx: wxApi, envVersion }));
  const code = require("./phoneTest").enabled ? "private-test" : await wxLoginCode(wxApi);
  const networkMessage =
    envVersion === "develop" ? "未连接模拟服务，请检查连接后重试" : "网络连接失败，请检查网络后重试";
  const res = await rawRequest(wxApi, {
    url: baseURL + "/auth/wechat",
    method: "POST",
    data: { code },
    header: {
      "content-type": "application/json",
      "X-Request-Id": requestId()
    },
    timeout: 6000,
    networkMessage
  });
  const body = (res && res.data) || {};
  if (res && res.statusCode === 200 && body.code === "OK" && body.data && body.data.token) {
    if (revision !== loginRevision) throw createAuthError("SESSION_CHANGED", "会话已变更");
    return saveSession(body.data, wxApi);
  }
  throw createAuthError(
    body.code || "LOGIN_FAILED",
    body.message || "登录失败，请重试",
    { statusCode: res ? res.statusCode : 0 }
  );
}

function ensureSession(options) {
  const opts = options || {};
  const wxApi = getWx(opts.wx);
  if (!opts.forceRefresh) {
    const cached = getSession(wxApi);
    if (cached && !isSessionExpired(cached)) {
      return Promise.resolve(cached);
    }
  }
  if (inflightLogin) return inflightLogin;
  const p = loginWithWechat(opts)
    .finally(() => {
      if (inflightLogin === p) inflightLogin = null;
    });
  inflightLogin = p;
  return p;
}

async function logout(options) {
  const opts = options || {};
  const wxApi = getWx(opts.wx);
  const current = getSession(wxApi);
  clearSession(wxApi);
  if (!current || !current.token) {
    return { cleared: true, serverRevoked: false };
  }
  let baseURL;
  try {
    baseURL = env.resolveApiBaseUrl(Object.assign({}, opts, { wx: wxApi }));
  } catch (err) {
    return { cleared: true, serverRevoked: false, error: err };
  }
  try {
    const res = await rawRequest(wxApi, {
      url: baseURL + "/auth/logout",
      method: "POST",
      data: {},
      header: {
        "content-type": "application/json",
        Authorization: "Bearer " + current.token,
        "X-Request-Id": requestId()
      },
      timeout: 6000
    });
    const body = (res && res.data) || {};
    return {
      cleared: true,
      serverRevoked: Boolean(res && res.statusCode === 200 && body.code === "OK" && body.data && body.data.revoked)
    };
  } catch (err) {
    return { cleared: true, serverRevoked: false, error: err };
  }
}

async function fetchMe(options) {
  const opts = options || {};
  const wxApi = getWx(opts.wx);
  const session = await ensureSession(opts);
  const baseURL = env.resolveApiBaseUrl(Object.assign({}, opts, { wx: wxApi }));
  const res = await rawRequest(wxApi, {
    url: baseURL + "/auth/me",
    method: "GET",
    header: {
      Authorization: "Bearer " + session.token,
      "X-Request-Id": requestId()
    },
    timeout: 6000
  });
  const body = (res && res.data) || {};
  if (res && res.statusCode === 200 && body.code === "OK" && body.data) {
    return body.data;
  }
  throw createAuthError(
    body.code || "UNAUTHORIZED",
    body.message || "获取登录状态失败",
    { statusCode: res ? res.statusCode : 0 }
  );
}

function resetInflight() {
  inflightLogin = null;
}

module.exports = {
  SESSION_STORAGE_KEY,
  FALLBACK_SESSION_TTL_MS,
  getSession,
  isSessionExpired,
  onSessionChange,
  onCustomerChange,
  restoreCustomerCache,
  customerRevision: () => customerRevision,
  saveSession,
  clearSession,
  ensureSession,
  loginWithWechat,
  logout,
  fetchMe,
  resetInflight
};
