const config = require('../config/index');
const sessionStore = require('../session/session');

function createApiError(code, message, extra) {
  const error = new Error(message || code);
  error.code = code || 'UNKNOWN_ERROR';
  if (extra) Object.assign(error, extra);
  return error;
}

function getWx() {
  return typeof wx !== 'undefined' ? wx : null;
}

function buildUrl(baseUrl, path, query) {
  const normalizedBase = String(baseUrl || '').replace(/\/+$/, '');
  const normalizedPath = String(path || '').replace(/^\/+/, '');
  let url = normalizedBase + '/' + normalizedPath;
  if (query && typeof query === 'object') {
    const pairs = [];
    Object.keys(query).forEach(function (key) {
      const value = query[key];
      if (value !== undefined && value !== null && value !== '') {
        pairs.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)));
      }
    });
    if (pairs.length) url += '?' + pairs.join('&');
  }
  return url;
}

function normalizeHeaderKey(headers, name) {
  const target = String(name || '').toLowerCase();
  const keys = Object.keys(headers || {});
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i].toLowerCase() === target) {
      return { key: keys[i], value: headers[keys[i]] };
    }
  }
  return null;
}

function parseResponseBody(data) {
  if (typeof data === 'string') {
    try {
      return JSON.parse(data);
    } catch (error) {
      return { __raw: data };
    }
  }
  return data;
}

function parseEnvelope(body) {
  if (!body || typeof body !== 'object') return null;
  const keys = ['code', 'message', 'data', 'requestId'];
  const result = {};
  keys.forEach(function (key) {
    if (Object.prototype.hasOwnProperty.call(body, key)) result[key] = body[key];
  });
  if (typeof result.code !== 'string') return null;
  return result;
}

function mapHttpError(statusCode, env, responseText) {
  const serverCode = env && typeof env.code === 'string' ? env.code : '';
  const serverMessage = env && typeof env.message === 'string' ? env.message : '';
  const requestId = env && env.requestId ? env.requestId : '';
  let code = serverCode || 'HTTP_' + statusCode;
  let message = serverMessage || '服务端返回错误（HTTP ' + statusCode + '）';
  if (statusCode === 401 && serverCode !== 'ACCOUNT_DISABLED' && serverCode !== 'USER_DISABLED' && serverCode !== 'DISABLED') {
    code = 'SESSION_EXPIRED';
    message = serverMessage || '登录已失效，请重新认证';
  }
  return createApiError(code, message, {
    statusCode: statusCode,
    requestId: requestId,
    serverCode: serverCode,
    responseText: responseText
  });
}

/**
 * 统一 wx.request 封装。
 * options:
 * - method, url（相对 /api/v1），data, query, headers, timeout
 * - auth: 默认 true；false 表示匿名请求（如工作台登录）
 * - token: 显式令牌（用于退出登录时本地会话已清理但仍需通知服务端）
 * - envVersion / baseUrl: 测试时可覆盖
 */
function request(options) {
  return new Promise(function (resolve, reject) {
    const opts = options || {};
    const runtimeConfig = config.getConfig(opts.envVersion, getWx());
    let baseUrl = '';
    try {
      baseUrl = config.resolveApiBaseUrl(opts.envVersion, getWx(), opts.baseUrl);
    } catch (cfgErr) {
      reject(
        createApiError(
          (cfgErr && cfgErr.code) || 'API_BASE_URL_UNCONFIGURED',
          (cfgErr && cfgErr.message) || '正式环境 API 地址尚未配置'
        )
      );
      return;
    }

    let token = '';
    if (typeof opts.token === 'string' && opts.token.trim() !== '') {
      token = opts.token;
    } else if (opts.auth !== false) {
      const current = sessionStore.getSession();
      if (!current) {
        reject(createApiError('AUTH_REQUIRED', '尚未登录，请先完成工作台身份认证', { statusCode: 401 }));
        return;
      }
      if (sessionStore.isSessionExpired(current)) {
        reject(createApiError('SESSION_EXPIRED', '登录已过期，请重新认证', { statusCode: 401 }));
        return;
      }
      token = current.token;
    }

    const header = {
      'content-type': 'application/json'
    };
    if (opts.headers && typeof opts.headers === 'object') {
      Object.keys(opts.headers).forEach(function (key) {
        header[key] = opts.headers[key];
      });
    }
    if (token) {
      const existing = normalizeHeaderKey(header, 'Authorization');
      if (existing) delete header[existing.key];
      header.Authorization = 'Bearer ' + token;
    }

    const api = getWx();
    if (!api || typeof api.request !== 'function') {
      reject(createApiError('WX_REQUEST_UNAVAILABLE', '当前运行环境不支持 wx.request'));
      return;
    }

    const url = buildUrl(baseUrl, opts.url, opts.query);
    const timeout = typeof opts.timeout === 'number' && opts.timeout > 0
      ? opts.timeout
      : runtimeConfig.requestTimeoutMs || 8000;
    let settled = false;

    function finishResolve(value) {
      if (settled) return;
      settled = true;
      resolve(value);
    }

    function finishReject(error) {
      if (settled) return;
      settled = true;
      reject(error);
    }

    try {
      require('../phoneTest').request(api, {
        url: url,
        method: String(opts.method || 'GET').toUpperCase(),
        data: opts.data,
        header: header,
        timeout: timeout,
        success: function (res) {
          const statusCode = res && typeof res.statusCode === 'number' ? res.statusCode : 0;
          const rawBody = res ? res.data : undefined;
          const body = parseResponseBody(rawBody);
          const env = parseEnvelope(body);
          if (statusCode < 200 || statusCode >= 300) {
            const responseText = typeof rawBody === 'string' ? rawBody : '';
            finishReject(mapHttpError(statusCode, env, responseText));
            return;
          }
          if (!env || env.code !== 'OK') {
            finishReject(
              createApiError('INVALID_RESPONSE', '服务端响应不符合 {code,message,data,requestId} 契约', {
                statusCode: statusCode,
                requestId: env ? env.requestId : ''
              })
            );
            return;
          }
          finishResolve({
            code: env.code,
            message: env.message || '',
            data: env.data,
            requestId: env.requestId || '',
            statusCode: statusCode
          });
        },
        fail: function (err) {
          const errMsg = err && (err.errMsg || err.message) ? err.errMsg || err.message : '网络请求失败';
          finishReject(
            createApiError(
              'NETWORK_ERROR',
              '无法连接工作台服务，请确认本地 Mock 已启动：' + errMsg,
              { detail: errMsg, url: url }
            )
          );
        }
      });
    } catch (error) {
      finishReject(
        createApiError(
          'NETWORK_ERROR',
          '发起 wx.request 失败：' + (error && error.message ? error.message : '未知错误'),
          { url: url }
        )
      );
    }
  });
}

module.exports = {
  request: request,
  buildUrl: buildUrl,
  mapHttpError: mapHttpError,
  parseResponseBody: parseResponseBody,
  parseEnvelope: parseEnvelope,
  createApiError: createApiError
};
