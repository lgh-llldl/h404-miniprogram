"use strict";

const SENSITIVE_KEY_RE = /^(authorization|cookie|set-cookie|token|access[_-]?token|refresh[_-]?token|session[_-]?token|password|passwd|secret|api[_-]?key|private[_-]?key|room[_-]?no|bed[_-]?label|contact[_-]?phone|contact[_-]?name|phone|mobile|delivery[_-]?code|pickup[_-]?code|raw[_-]?callback|address[_-]?snapshot|pgpassword|database[_-]?url)$/i;

const PHONE_RE = /(?<!\d)(1[3-9]\d)(\d{4})(\d{4})(?!\d)/g;
const BEARER_RE = /(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi;
const PG_URL_RE = /(postgres(?:ql)?:\/\/[^:\s/@]+:)([^@\s]+)(@)/gi;
const PEM_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

function maskPhone(value) {
  if (typeof value !== "string") return value;
  return value.replace(PHONE_RE, "$1****$3");
}

function redactText(text) {
  if (typeof text !== "string") return text;
  return maskPhone(
    text
      .replace(PEM_KEY_RE, "[REDACTED_PRIVATE_KEY]")
      .replace(BEARER_RE, "$1[REDACTED]")
      .replace(PG_URL_RE, "$1[REDACTED]$3")
  );
}

function redactObject(input, depth = 0) {
  if (input === null || input === undefined) return input;
  if (depth > 8) return "[TRUNCATED]";
  if (typeof input === "string") return redactText(input);
  if (typeof input !== "object") return input;
  if (Array.isArray(input)) return input.map((item) => redactObject(item, depth + 1));
  const out = {};
  for (const [key, val] of Object.entries(input)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      if (/phone|mobile/i.test(key) && typeof val === "string") {
        out[key] = maskPhone(val);
      } else {
        out[key] = "[REDACTED]";
      }
    } else {
      out[key] = redactObject(val, depth + 1);
    }
  }
  return out;
}

function containsSensitiveLeak(text) {
  if (typeof text !== "string") return false;
  return (
    PHONE_RE.test(text) ||
    /Bearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{6,}/i.test(text) ||
    /postgres(?:ql)?:\/\/[^:\s/@]+:(?!\[REDACTED\])[^@\s]+@/i.test(text) ||
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text)
  );
}

module.exports = { maskPhone, redactText, redactObject, containsSensitiveLeak, SENSITIVE_KEY_RE };
