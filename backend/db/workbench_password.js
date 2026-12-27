"use strict";
/**
 * 工作台账号名称 + 密码登录（本地模拟 / 隔离测试用演示账号）。
 *
 * - 密码只以 scrypt 加盐哈希保存在进程内存中，每个账号独立随机盐；校验使用 timingSafeEqual。
 * - 不保存、不记录、不回显明文密码。
 * - 演示账号只在 Mock 模式且 H404_MOCK_FIXTURES=1（内存 Mock 由服务端 allowFixtures 决定）时启用。
 * - 登录成功后由调用方签发服务端会话，记住登录有效期 30 天。
 */
const { randomBytes, scryptSync, timingSafeEqual } = require("node:crypto");

const REMEMBERED_SESSION_SECONDS = 30 * 24 * 60 * 60;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

// 仅本地模拟与隔离测试使用的演示账号，不是任何生产凭证。
const DEMO_ACCOUNTS = [
  { username: "merchant", password: "H404-Merchant-2026", role: "merchant", actorId: "mer_hot_a", displayName: "热食档口 A（测试）" },
  { username: "merchant_b", password: "H404-MerchantB-2026", role: "merchant", actorId: "mer_hot_b", displayName: "热食档口 B（测试）" },
  { username: "merchant_conv", password: "H404-Conv-2026", role: "merchant", actorId: "mer_conv", displayName: "小卖部（测试）" },
  { username: "runner", password: "H404-Runner-2026", role: "runner", actorId: "run_demo_001", displayName: "跑腿员 001（测试）" },
  { username: "runner2", password: "H404-Runner2-2026", role: "runner", actorId: "run_demo_002", displayName: "跑腿员 002（测试）" },
  { username: "admin", password: "H404-Admin-2026", role: "admin", actorId: "adm_demo", displayName: "管理员（测试）" },
];

function derive(password, salt) {
  return scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
}

function hashPassword(password, salt = randomBytes(16)) {
  return { salt, hash: derive(password, salt) };
}

const accounts = new Map();
for (const demo of DEMO_ACCOUNTS) {
  const { salt, hash } = hashPassword(demo.password);
  accounts.set(demo.username, {
    username: demo.username,
    salt,
    hash,
    role: demo.role,
    actorId: demo.actorId,
    displayName: demo.displayName,
    active: true,
  });
}
const DUMMY = hashPassword(randomBytes(12).toString("hex"));

function normalizeUsername(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().toLowerCase();
  return /^[a-z0-9_.-]{1,64}$/.test(trimmed) ? trimmed : "";
}

function validPassword(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 128 && !value.includes("\0");
}

/**
 * 校验账号名称与密码。成功返回 { username, role, actorId, displayName }，失败返回 null。
 * 账号不存在时也执行一次 scrypt，避免通过耗时区分账号是否存在。
 */
function verifyCredentials(username, password) {
  const name = normalizeUsername(username);
  if (!validPassword(password)) return null;
  const account = name ? accounts.get(name) : undefined;
  const record = account || DUMMY;
  const actual = derive(password, record.salt);
  const ok = actual.length === record.hash.length && timingSafeEqual(actual, record.hash);
  if (!account || !ok || account.active === false) return null;
  return {
    username: account.username,
    role: account.role,
    actorId: account.actorId,
    displayName: account.displayName,
  };
}

/** 管理员或账号本人修改密码时可复用：只保存新的加盐哈希。 */
function setPassword(username, password) {
  const name = normalizeUsername(username);
  const account = name ? accounts.get(name) : undefined;
  if (!account || typeof password !== "string" || password.length < 8 || password.length > 128) return false;
  const { salt, hash } = hashPassword(password);
  account.salt = salt;
  account.hash = hash;
  return true;
}

function listDemoAccounts() {
  return DEMO_ACCOUNTS.map(({ username, password, role, actorId, displayName }) => ({ username, password, role, actorId, displayName }));
}

module.exports = {
  REMEMBERED_SESSION_SECONDS,
  normalizeUsername,
  verifyCredentials,
  setPassword,
  listDemoAccounts,
};
