"use strict";

/**
 * H404 顾客端小程序 API 环境配置解析器。
 *
 * 规则：
 * - develop: 允许显式 storage 覆盖（h404_api_base_url / 兼容旧键 h404_mock_base_url）或默认回环地址。
 * - trial / release: 强制要求已配置 https:// 正式/体验域名；拒绝空地址、http://、localhost、回环或局域网 IP，
 *   并忽略任何本地 storage 覆盖。
 */

const DEFAULT_DEV_API_BASE_URL = "http://127.0.0.1:18080/api/v1";
const STORAGE_KEY_API_BASE = "h404_api_base_url";
const LEGACY_STORAGE_KEY_API_BASE = "h404_mock_base_url";

// 正式版与体验版域名须待域名/ICP/HTTPS 审批完成后再配置，禁止在此硬编码局域网 IP 或临时地址。
const ENV_API_BASE_URLS = {
  develop: DEFAULT_DEV_API_BASE_URL,
  trial: "",
  release: ""
};

function createEnvError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function getWx(wxApi) {
  return wxApi || (typeof wx !== "undefined" ? wx : null);
}

function detectEnvVersion(wxApi) {
  const api = getWx(wxApi);
  try {
    if (api && typeof api.getAccountInfoSync === "function") {
      const info = api.getAccountInfoSync();
      const version = info && info.miniProgram && info.miniProgram.envVersion;
      if (version === "develop" || version === "trial" || version === "release") {
        return version;
      }
    }
  } catch (err) {
    return "release";
  }
  return "release";
}

function isPrivateIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((n) => n < 0 || n > 255)) return true;
  if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  return false;
}

function isLocalOrLanHost(rawHost) {
  const host = String(rawHost || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1" || host.includes(":")) return true;
  if (isPrivateIpv4(host)) return true;
  return false;
}

function parseUrlParts(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  const m = /^(https?):\/\/(\[[^\]]+\]|[^/\s:?#]+)(?::(\d{1,5}))?(\/[^\s?#]*)?$/i.exec(trimmed);
  if (!m) return null;
  return {
    scheme: m[1].toLowerCase(),
    host: m[2].toLowerCase(),
    port: m[3] || "",
    path: m[4] || "",
    normalized: trimmed.replace(/\/+$/, "")
  };
}

function validateApiBaseUrl(rawUrl, envVersion) {
  const version = envVersion || "release";
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    throw createEnvError(
      "API_BASE_URL_UNCONFIGURED",
      version === "trial"
        ? "体验版 API 地址尚未配置，请配置正式 HTTPS 域名"
        : "正式环境 API 地址尚未配置，请配置正式 HTTPS 域名"
    );
  }
  const parsed = parseUrlParts(trimmed);
  if (!parsed) {
    throw createEnvError("INSECURE_API_BASE_URL", "API 地址格式无效，仅允许合法的 URL");
  }
  if (version !== "develop") {
    if (parsed.scheme !== "https") {
      throw createEnvError("INSECURE_API_BASE_URL", "体验版与正式版必须使用 HTTPS API 地址");
    }
    if (isLocalOrLanHost(parsed.host)) {
      throw createEnvError("INSECURE_API_BASE_URL", "体验版与正式版禁止使用 localhost 或局域网地址");
    }
  }
  return parsed.normalized;
}

function readDevStorageBaseUrl(wxApi) {
  const api = getWx(wxApi);
  if (!api || typeof api.getStorageSync !== "function") return "";
  try {
    const primary = api.getStorageSync(STORAGE_KEY_API_BASE);
    if (typeof primary === "string" && primary.trim()) return primary.trim();
    const legacy = api.getStorageSync(LEGACY_STORAGE_KEY_API_BASE);
    if (typeof legacy === "string" && legacy.trim()) return legacy.trim();
  } catch (err) {
    return "";
  }
  return "";
}

function resolveApiBaseUrl(options) {
  if (require("./phoneTest").enabled) return require("./phoneTest").base;
  const opts = options || {};
  const wxApi = getWx(opts.wx);
  const envVersion = opts.envVersion || detectEnvVersion(wxApi);
  if (envVersion === "develop") {
    const candidate =
      (typeof opts.overrideBaseUrl === "string" && opts.overrideBaseUrl.trim()) ||
      readDevStorageBaseUrl(wxApi) ||
      ENV_API_BASE_URLS.develop ||
      DEFAULT_DEV_API_BASE_URL;
    return validateApiBaseUrl(candidate, "develop");
  }
  // trial / release: 严格禁止 storage 覆盖，只允许构建期/显式注入的受控配置并执行 HTTPS 与非局域网校验。
  const candidate =
    opts.configuredBaseUrl !== undefined
      ? opts.configuredBaseUrl
      : (ENV_API_BASE_URLS[envVersion] || "");
  return validateApiBaseUrl(candidate, envVersion);
}

function getEnvConfig(options) {
  const opts = options || {};
  const wxApi = getWx(opts.wx);
  const envVersion = opts.envVersion || detectEnvVersion(wxApi);
  return {
    envVersion,
    apiBaseUrl: resolveApiBaseUrl(Object.assign({}, opts, { wx: wxApi, envVersion }))
  };
}

module.exports = {
  DEFAULT_DEV_API_BASE_URL,
  STORAGE_KEY_API_BASE,
  LEGACY_STORAGE_KEY_API_BASE,
  ENV_API_BASE_URLS,
  detectEnvVersion,
  isLocalOrLanHost,
  validateApiBaseUrl,
  resolveApiBaseUrl,
  getEnvConfig
};
