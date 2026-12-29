/**
 * 账号级业务缓存。
 *
 * 缓存键带上 role + actorId，便于验证隔离；登录切换、退出、过期时必须全部清除，
 * 避免上一账号的业务快照残留到下一账号页面。
 */

const BUSINESS_CACHE_PREFIX = 'h404_workbench_business_cache_v1';
const BUSINESS_CACHE_KEY_PREFIX = BUSINESS_CACHE_PREFIX + ':';

function getWx() {
  return typeof wx !== 'undefined' ? wx : null;
}

function sessionScope(session) {
  if (!session || typeof session !== 'object') return '';
  if (typeof session.role !== 'string' || typeof session.actorId !== 'string') return '';
  if (!session.role || !session.actorId) return '';
  return encodeURIComponent(session.role) + ':' + encodeURIComponent(session.actorId);
}

function keyForSession(session) {
  const scope = sessionScope(session);
  return scope ? BUSINESS_CACHE_KEY_PREFIX + scope : '';
}

function isBusinessCacheKey(key) {
  return typeof key === 'string' && key.indexOf(BUSINESS_CACHE_KEY_PREFIX) === 0;
}

function saveBusinessCache(session, snapshot) {
  const api = getWx();
  const key = keyForSession(session);
  if (!api || typeof api.setStorageSync !== 'function' || !key) {
    return { saved: false, key: key, reason: 'UNAVAILABLE' };
  }
  const record = {
    version: 1,
    scope: sessionScope(session),
    savedAt: Date.now(),
    snapshot: snapshot
  };
  try {
    api.setStorageSync(key, record);
    return { saved: true, key: key };
  } catch (error) {
    return { saved: false, key: key, reason: 'SET_FAILED' };
  }
}

function getBusinessCache(session) {
  const api = getWx();
  const key = keyForSession(session);
  if (!api || typeof api.getStorageSync !== 'function' || !key) return null;
  let record;
  try {
    record = api.getStorageSync(key);
  } catch (error) {
    return null;
  }
  if (!record || typeof record !== 'object') return null;
  if (record.scope !== sessionScope(session)) return null;
  if (!record.snapshot || typeof record.snapshot !== 'object') return null;
  return record.snapshot;
}

function removeKey(key) {
  const api = getWx();
  if (!api || typeof api.removeStorageSync !== 'function') return false;
  try {
    api.removeStorageSync(key);
    return true;
  } catch (error) {
    return false;
  }
}

function listAllKeys() {
  const api = getWx();
  if (!api || typeof api.getStorageInfoSync !== 'function') return null;
  try {
    const info = api.getStorageInfoSync();
    return info && Array.isArray(info.keys) ? info.keys : [];
  } catch (error) {
    return null;
  }
}

function clearBusinessCache(sessionHint) {
  const keys = listAllKeys();
  const removed = [];
  if (keys) {
    keys.forEach(function (key) {
      if (isBusinessCacheKey(key)) {
        if (removeKey(key)) removed.push(key);
      }
    });
  } else if (sessionHint) {
    const hintKey = keyForSession(sessionHint);
    if (hintKey && removeKey(hintKey)) removed.push(hintKey);
  }
  return removed;
}

module.exports = {
  BUSINESS_CACHE_PREFIX,
  BUSINESS_CACHE_KEY_PREFIX,
  keyForSession,
  isBusinessCacheKey,
  saveBusinessCache,
  getBusinessCache,
  clearBusinessCache
};
