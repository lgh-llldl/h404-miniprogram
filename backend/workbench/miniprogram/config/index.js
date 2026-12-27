/**
 * H404 独立工作台运行时配置。
 *
 * 约束：
 * - 开发环境（develop）允许展示 Mock 身份选择器，便于联调 B 组服务端 Mock。
 * - 体验版 / 正式版（trial / release）必须隐藏且禁用任何前端身份选择入口。
 * - 正式环境的 API 地址与正式微信登录均待 A 组联调，不能在前端猜角色或造令牌。
 */

const MOCK_API_BASE_URL = 'http://127.0.0.1:18080/api/v1';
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
    apiBaseUrl: MOCK_API_BASE_URL,
    allowMockIdentityPicker: false,
    allowManualIdentityTest: false,
    sessionFallbackTtlMs: SESSION_FALLBACK_TTL_MS
  },
  release: {
    envVersion: 'release',
    envLabel: '正式环境',
    // 正式环境 API 地址、微信登录与角色绑定待 A 组联调，不能凭空填写正式域名。
    apiBaseUrl: '',
    allowMockIdentityPicker: false,
    allowManualIdentityTest: false,
    sessionFallbackTtlMs: SESSION_FALLBACK_TTL_MS
  }
};

function detectEnvVersion(wxApi) {
  try {
    const api = wxApi || (typeof wx !== 'undefined' ? wx : null);
    if (api && typeof api.getAccountInfoSync === 'function') {
      const info = api.getAccountInfoSync();
      const version = info && info.miniProgram && info.miniProgram.envVersion;
      if (version) return version;
    }
  } catch (error) {
    // 读取环境失败时退回最保守的正式环境配置。
    return 'release';
  }
  return 'release';
}

function getConfig(envVersion, wxApi) {
  const version = envVersion || detectEnvVersion(wxApi);
  const base = ENV_CONFIGS[version] || ENV_CONFIGS.release;
  return Object.assign({}, base);
}

function canShowIdentityPicker(config) {
  const cfg = config || getConfig();
  return cfg.allowMockIdentityPicker === true;
}

module.exports = {
  MOCK_API_BASE_URL,
  SESSION_FALLBACK_TTL_MS,
  ENV_CONFIGS,
  detectEnvVersion,
  getConfig,
  canShowIdentityPicker
};
