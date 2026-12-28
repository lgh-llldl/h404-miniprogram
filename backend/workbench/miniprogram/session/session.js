const config = require('../config/index');

const SESSION_STORAGE_KEY = 'h404_workbench_session' + require('../phoneTest').scope;
const SESSION_VERSION = 1;
const WORKBENCH_ROLES = ['merchant', 'runner', 'admin'];

function getWx() {
  return typeof wx !== 'undefined' ? wx : null;
}

function isWorkbenchRole(role) {
  return WORKBENCH_ROLES.indexOf(role) !== -1;
}

function parseExpiresAt(value) {
  if (typeof value === 'number' && isFinite(value)) {
    // 兼容秒级与毫秒级时间戳；小于 1e12 视为秒。
    return value < 1000000000000 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const numeric = Number(value);
    if (isFinite(numeric) && numeric > 0) {
      return numeric < 1000000000000 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(value);
    if (isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * 解析服务端明确返回的会话有效期字段：
 * - sessionExpiresAt（绝对时间）
 * - expiresIn（秒）
 *
 * 注意：PG 分支 /auth/workbench 顶层 expiresAt 表示角色授权有效期而不是会话有效期，
 * 因此这里故意不读取顶层 expiresAt，避免把两者混淆。
 * 服务端未返回时，仅用本地 8 小时回退计时并在界面与文档中说明。
 */
function resolveExpiry(payload, now, fallbackTtlMs) {
  const source = payload || {};
  const ttl = typeof fallbackTtlMs === 'number' && fallbackTtlMs > 0
    ? fallbackTtlMs
    : config.SESSION_FALLBACK_TTL_MS;
  if (Object.prototype.hasOwnProperty.call(source, 'sessionExpiresAt')) {
    const parsed = parseExpiresAt(source.sessionExpiresAt);
    if (parsed !== null) {
      return { expiresAt: parsed, expirySource: 'server_session_expires_at' };
    }
  }
  if (Object.prototype.hasOwnProperty.call(source, 'expiresIn')) {
    const seconds = Number(source.expiresIn);
    if (isFinite(seconds) && seconds > 0) {
      return { expiresAt: now + seconds * 1000, expirySource: 'server_expires_in' };
    }
  }
  return { expiresAt: now + ttl, expirySource: 'local_fallback' };
}

function createSession(input, options) {
  const data = input || {};
  const opts = options || {};
  if (!isWorkbenchRole(data.role)) {
    const error = new Error('不支持的工作台角色：' + (data.role || '空'));
    error.code = 'INVALID_ROLE';
    throw error;
  }
  if (typeof data.actorId !== 'string' || data.actorId.trim() === '') {
    const error = new Error('actorId 不能为空');
    error.code = 'INVALID_ACTOR';
    throw error;
  }
  if (typeof data.token !== 'string' || data.token.trim() === '') {
    const error = new Error('服务端未返回有效令牌');
    error.code = 'INVALID_TOKEN';
    throw error;
  }
  const now = typeof opts.now === 'number' ? opts.now : Date.now();
  const expiry = resolveExpiry(data, now, opts.fallbackTtlMs);
  return {
    version: SESSION_VERSION,
    role: data.role,
    actorId: data.actorId,
    merchantId: data.role === 'merchant' ? data.merchantId || data.actorId : '',
    token: data.token,
    mock: data.mock === true,
    username: typeof data.username === 'string' ? data.username : '',
    displayName: typeof data.displayName === 'string' ? data.displayName : '',
    createdAt: now,
    expiresAt: expiry.expiresAt,
    expirySource: expiry.expirySource
  };
}

function isValidSessionShape(session) {
  if (!session || typeof session !== 'object') return false;
  if (session.version !== SESSION_VERSION) return false;
  if (!isWorkbenchRole(session.role)) return false;
  if (typeof session.actorId !== 'string' || session.actorId.trim() === '') return false;
  if (typeof session.token !== 'string' || session.token.trim() === '') return false;
  if (typeof session.expiresAt !== 'number' || !isFinite(session.expiresAt)) return false;
  if (typeof session.createdAt !== 'number' || !isFinite(session.createdAt)) return false;
  if (session.expiresAt <= session.createdAt) return false;
  return true;
}

function parseStoredSession(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch (error) {
      return null;
    }
  }
  return raw;
}

function removeStorage(key) {
  const api = getWx();
  if (!api || typeof api.removeStorageSync !== 'function') return;
  try {
    api.removeStorageSync(key);
  } catch (error) {
    // 存储清理失败不抛出，调用方仍会重置内存态。
  }
}

function getSession() {
  const api = getWx();
  if (!api || typeof api.getStorageSync !== 'function') return null;
  let raw;
  try {
    raw = api.getStorageSync(SESSION_STORAGE_KEY);
  } catch (error) {
    return null;
  }
  const session = parseStoredSession(raw);
  if (!isValidSessionShape(session) || (session.mock === true && !config.getConfig().allowMockIdentityPicker &&
      !(require('../phoneTest').enabled && /^test\.[a-f0-9]{64}$/.test(session.token)))) {
    if (raw) removeStorage(SESSION_STORAGE_KEY);
    return null;
  }
  return {
    version: session.version,
    role: session.role,
    actorId: session.actorId,
    merchantId: session.role === 'merchant' ? session.merchantId || session.actorId : '',
    token: session.token,
    mock: session.mock === true,
    username: typeof session.username === 'string' ? session.username : '',
    displayName: typeof session.displayName === 'string' ? session.displayName : '',
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    expirySource: session.expirySource || 'local_fallback'
  };
}

function saveSession(session) {
  if (!isValidSessionShape(session)) {
    const error = new Error('会话数据不合法，拒绝保存');
    error.code = 'INVALID_SESSION';
    throw error;
  }
  const api = getWx();
  if (!api || typeof api.setStorageSync !== 'function') {
    const error = new Error('当前运行环境不支持本地会话存储');
    error.code = 'STORAGE_UNAVAILABLE';
    throw error;
  }
  const normalized = {
    version: SESSION_VERSION,
    role: session.role,
    actorId: session.actorId,
    merchantId: session.role === 'merchant' ? session.merchantId || session.actorId : '',
    token: session.token,
    mock: session.mock === true,
    username: typeof session.username === 'string' ? session.username : '',
    displayName: typeof session.displayName === 'string' ? session.displayName : '',
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    expirySource: session.expirySource || 'local_fallback'
  };
  api.setStorageSync(SESSION_STORAGE_KEY, normalized);
  return normalized;
}

function clearStoredSession() {
  removeStorage(SESSION_STORAGE_KEY);
}

function isSessionExpired(session, now) {
  if (!isValidSessionShape(session)) return true;
  const current = typeof now === 'number' ? now : Date.now();
  return current >= session.expiresAt;
}

function remainingMs(session, now) {
  if (!isValidSessionShape(session)) return 0;
  const current = typeof now === 'number' ? now : Date.now();
  return Math.max(0, session.expiresAt - current);
}

module.exports = {
  SESSION_STORAGE_KEY,
  SESSION_VERSION,
  WORKBENCH_ROLES,
  isWorkbenchRole,
  parseExpiresAt,
  resolveExpiry,
  createSession,
  isValidSessionShape,
  getSession,
  saveSession,
  clearStoredSession,
  isSessionExpired,
  remainingMs
};
