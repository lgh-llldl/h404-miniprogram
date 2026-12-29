/**
 * H404 独立工作台运行时配置。
 *
 * 约束：
 * - 开发环境（develop）允许展示 Mock 身份选择器，并允许使用本地回环地址或开发态 storage 覆盖。
 * - 体验版 / 正式版（trial / release）必须隐藏且禁用任何前端身份选择入口。
 * - 体验版 / 正式版强制要求已配置合法的 https:// 正式/体验域名；拒绝空地址、http://、localhost、
 *   回环或局域网 IP，且忽略任何本地 storage 覆盖。
 */

const MOCK_API_BASE_URL = 'http://127.0.0.1:18080/api/v1';
const STORAGE_KEY_API_BASE = 'h404_workbench_api_base_url';
const LEGACY_STORAGE_KEY_API_BASE = 'h404_api_base_url';
const SESSION_FALLBACK_TTL_MS = 8 * 60 * 60 * 1000;

const ENV_CONFIGS = {
  develop: {
    envVersion: 'develop',
    envLabel: '开发环境',
    apiBaseUrl: MOCK_API_BASE_URL,
    allowMockIdentityPicker: true,
    allowManualIdentityTest: true,
    sessionFallbackTtlMs: SESSION_FALLBACK_TTL_MS
  },
  trial: {
    envVersion: 'trial',
    envLabel: '体验版',
    // 体验版域名待域名与 HTTPS 审批后配置，禁止回退到 http://127.0.0.1 或局域网地址。
    apiBaseUrl: '',
    allowMockIdentityPicker: false,
    allowManualIdentityTest: false,
    sessionFallbackTtlMs: SESSION_FALLBACK_TTL_MS
  },
  release: {
    envVersion: 'release',
    envLabel: '正式环境',
    // 正式环境 API 地址、微信登录与角色绑定待域名与 HTTPS 审批后配置，不能凭空填写正式域名。
    apiBaseUrl: '',
    allowMockIdentityPicker: false,
    allowManualIdentityTest: false,
    sessionFallbackTtlMs: SESSION_FALLBACK_TTL_MS
  }
};

function createConfigError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function isPrivateIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some(function (n) { return n < 0 || n > 255; })) return true;
  if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  return false;
}

function isLocalOrLanHost(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === '::1' || host === '0:0:0:0:0:0:0:1' || host.indexOf(':') !== -1) return true;
  if (isPrivateIpv4(host)) return true;
  return false;
}

function parseUrlParts(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  const m = /^(https?):\/\/(\[[^\]]+\]|[^/\s:?#]+)(?::(\d{1,5}))?(\/[^\s?#]*)?$/i.exec(trimmed);
  if (!m) return null;
  return {
    scheme: m[1].toLowerCase(),
    host: m[2].toLowerCase(),
    port: m[3] || '',
    path: m[4] || '',
    normalized: trimmed.replace(/\/+$/, '')
  };
}

function validateApiBaseUrl(rawUrl, envVersion) {
  const version = envVersion || 'release';
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw createConfigError(
      'API_BASE_URL_UNCONFIGURED',
      version === 'trial'
        ? '工作台体验版 API 地址尚未配置，请配置正式 HTTPS 域名'
        : '工作台正式环境 API 地址尚未配置，请配置正式 HTTPS 域名'
    );
  }
  const parsed = parseUrlParts(trimmed);
  if (!parsed) {
    throw createConfigError('INSECURE_API_BASE_URL', '工作台 API 地址格式无效');
  }
  if (version !== 'develop') {
    if (parsed.scheme !== 'https') {
      throw createConfigError('INSECURE_API_BASE_URL', '工作台体验版与正式版必须使用 HTTPS API 地址');
    }
    if (isLocalOrLanHost(parsed.host)) {
      throw createConfigError('INSECURE_API_BASE_URL', '工作台体验版与正式版禁止使用 localhost 或局域网地址');
    }
  }
  return parsed.normalized;
}

function detectEnvVersion(wxApi) {
  try {
    const api = wxApi || (typeof wx !== 'undefined' ? wx : null);
    if (api && typeof api.getAccountInfoSync === 'function') {
      const info = api.getAccountInfoSync();
      const version = info && info.miniProgram && info.miniProgram.envVersion;
      if (version === 'develop' || version === 'trial' || version === 'release') return version;
    }
  } catch (error) {
    // 读取环境失败时退回最保守的正式环境配置。
    return 'release';
  }
  return 'release';
}

function readDevStorageBaseUrl(wxApi) {
  const api = wxApi || (typeof wx !== 'undefined' ? wx : null);
  if (!api || typeof api.getStorageSync !== 'function') return '';
  try {
    const primary = api.getStorageSync(STORAGE_KEY_API_BASE);
    if (typeof primary === 'string' && primary.trim()) return primary.trim();
    const legacy = api.getStorageSync(LEGACY_STORAGE_KEY_API_BASE);
    if (typeof legacy === 'string' && legacy.trim()) return legacy.trim();
  } catch (err) {
    return '';
  }
  return '';
}

function getConfig(envVersion, wxApi) {
  const version = envVersion || detectEnvVersion(wxApi);
  const base = ENV_CONFIGS[version] || ENV_CONFIGS.release;
  return Object.assign({}, base, require('../phoneTest').enabled ? {allowMockIdentityPicker:false,apiBaseUrl:require('../phoneTest').base} : {});
}

function resolveApiBaseUrl(envVersion, wxApi, overrideBaseUrl) {
  if (require('../phoneTest').enabled) return require('../phoneTest').base;
  const version = envVersion || detectEnvVersion(wxApi);
  const base = ENV_CONFIGS[version] || ENV_CONFIGS.release;
  if (version === 'develop') {
    const candidate =
      (overrideBaseUrl !== undefined && String(overrideBaseUrl).trim()) ||
      readDevStorageBaseUrl(wxApi) ||
      base.apiBaseUrl ||
      MOCK_API_BASE_URL;
    return validateApiBaseUrl(candidate, 'develop');
  }
  // trial / release 严禁读取 storage 覆盖。
  const candidate = overrideBaseUrl !== undefined ? overrideBaseUrl : base.apiBaseUrl;
  return validateApiBaseUrl(candidate, version);
}

function canShowIdentityPicker(config) {
  const cfg = config || getConfig();
  return cfg.allowMockIdentityPicker === true;
}

module.exports = {
  MOCK_API_BASE_URL,
  STORAGE_KEY_API_BASE,
  LEGACY_STORAGE_KEY_API_BASE,
  SESSION_FALLBACK_TTL_MS,
  ENV_CONFIGS,
  detectEnvVersion,
  isLocalOrLanHost,
  validateApiBaseUrl,
  resolveApiBaseUrl,
  getConfig,
  canShowIdentityPicker
};
