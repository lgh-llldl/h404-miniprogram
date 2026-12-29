# H404 D02 阶段测试报告：正式登录、会话与 API 环境配置

- **分支**：`feat/d02-auth-session-env`（基于 `feat/d01-customer-orders-aftersales` `7a88486`）
- **日期**：2026-12-27（北京时间 UTC+8）
- **结论**：本地隔离环境与真实本地 PostgreSQL 17.12 全量验证通过；真实微信公网 `jscode2session`、微信开发者工具、iOS/Android 真机、正式云端域名与 HTTPS 证书、真实支付仍为 **未验证**，`PROD_LOCKED` 保持开启，禁止公网访问与上线。

## 1. D02 改动清单

1. **顾客端与工作台环境配置解析（消除 C07 G2/G4 静态基址与硬编码演示令牌缺口）**
   - 新增 `utils/env.js`：按 `wx.getAccountInfoSync().miniProgram.envVersion`（`develop` / `trial` / `release`，异常或缺失时保守回退 `release`）解析 API 基址。
     - `develop`：支持显式 storage 覆盖（`h404_api_base_url`，兼容 `h404_mock_base_url`），默认回环 `http://127.0.0.1:18080/api/v1`。
     - `trial` / `release`：强制要求合法 `https://` 域名，拒绝空地址（`API_BASE_URL_UNCONFIGURED`）、`http://`、`localhost`、回环及局域网 IP（`INSECURE_API_BASE_URL`），并完全忽略本地 storage 覆盖。
   - 更新 `backend/workbench/miniprogram/config/index.js` 与 `backend/workbench/miniprogram/api/request.js`：工作台 `trial` 与 `release` 默认基址均置空并接入同口径严格 HTTPS/非局域网校验，拒绝不安全地址与 storage 覆盖。
   - `utils/vip.js` 已移除硬编码局域网 IP `http://172.20.10.7:18080/api/v1` 与固定演示令牌 `mock-customer-usr_customer_demo`。

2. **顾客端正式登录、单飞会话与 401 单次无感续期**
   - 新增 `utils/auth.js`：通过 `wx.login()` -> `POST /api/v1/auth/wechat` 获取服务端签发会话（`token`、`expiresAt`、`userId`、`role`、`addressId`）并持久化到 `h404_session`。
   - 实现单飞 `ensureSession()`：并发请求共享同一次登录换票，避免重复调用 `wx.login()` 与 `/auth/wechat`。
   - 实现 `logout()`（清理本地 `h404_session` 并调用 `POST /api/v1/auth/logout` 吊销数据库会话）与 `fetchMe()`（`GET /api/v1/auth/me`）。
   - 更新 `utils/vip.js` `request()`：遇 HTTP 401 时清理本地缓存会话、执行单次重新登录，并以**完全相同的 `Idempotency-Key`**重试一次；若重试仍返回 401 则直接抛出错误，杜绝无限循环。

3. **后端会话签发、登录门禁与契约**
   - `backend/db/pg_auth.js`：`login()` 通过 `INSERT INTO sessions ... RETURNING expires_at` 返回真实 `expiresAt` ISO 时间戳。
   - `backend/db/runtime.js` 与 `backend/deploy/config.js`：`simulationOnly` 拒绝 `H404_WECHAT_LOGIN_ENABLED=1`；新增 `checkWechatLoginProfile()` 离线校验正式微信登录凭据与 HTTPS 公网基址，并保持 `PROD_LOCKED`，本地与测试环境绝不发起公网 `jscode2session` 请求。
   - `backend/mock/server.js`：内存 Mock 模式补充 `expiresAt` 与 `GET /api/v1/auth/me`。
   - `docs/contracts/openapi.yaml` 与 `backend/mock/scripts/validate_contracts.js`：补充 `GET /api/v1/auth/me` 与 `POST /api/v1/auth/logout` 契约定义及校验。

4. **既有迁移与受保护文件完整性**
   - `backend/db/migrations/0001_init.sql` 至 `0023_customer_after_sales.sql` 零修改（本次无需新增 DDL）。
   - `data/menu.js`、`AGENTS.md`、`docs/DEVELOPMENT_STANDARD.md` 零修改；已确认商业规则零修改。

## 2. 验证结果（诚实区分验证环境）

| 套件 | 运行环境 | 结果 | 说明 |
| --- | --- | --- | --- |
| `check:sql` | 真实本地 PostgreSQL 17.12 | 通过 | 0001–0023 迁移全量校验通过 |
| `check:contracts` | 本地 Node + Python PyYAML | 通过 | OpenAPI 3.1.0（含 `/auth/me`、`/auth/logout`）与事件 Schema 通过 |
| `backend/mock/tests/*.test.js` | 本地内存 Mock | 2/2 通过 | 契约与会员逻辑回归通过 |
| `scripts/vip.js` + `scripts/cart-checkout.js` | 模拟 wx 运行时 + 本地回环 Mock | 全通过 | 覆盖会员页、结算页、乱序响应与掉包重试 |
| `backend/workbench/tests/*.test.js` | 模拟 wx 运行时 + 本地回环 Mock | 13/13 通过 | 工作台身份隔离、缓存清理、商户/跑腿流程通过 |
| `backend/b-notify/tests/*.test.js` | 本地模拟通知运行时 | 53/53 通过 | 通知去重、重试、熔断与审计通过 |
| `backend/db` `npm test` | 真实本地 PostgreSQL 17.12 | 294/294 通过 | A 组全量数据库、鉴权、账本、交付与部署校验通过 |
| `first-order.test.js` | 真实本地 PostgreSQL 17.12 | 4/4 通过 | 跨店热食/小卖部首单与异常恢复通过 |
| `c02-integrated.test.js` | 真实本地 PostgreSQL 17.12 | 5/5 通过 | 四角色闭环与权限隔离通过 |
| `c04-notify.test.js` | 真实本地 PostgreSQL 17.12 | 5/5 通过 | 通知编排与超时升级通过 |
| `c07-ux-ops.test.js` | 真实本地 PostgreSQL 17.12 | 11/11 通过 | 已同步更新 G2 断言，验证 401 自动续期恢复与无硬编码 IP/令牌 |
| `d01-customer-orders.test.js` | 真实本地 PostgreSQL 17.12 | 5/5 通过 | 在 `wx.login()` 正式登录流下验证订单持久化、防越权与防重复售后 |
| `d02-auth-session-env.test.js` | 真实本地 PostgreSQL 17.12 + 模拟 wx 运行时 | 6/6 通过 | 验证 `wx.login` 签发与清缓存恢复、5 路并发单飞、401 同幂等键单次重试与防死循环、退出吊销、顾客/工作台环境矩阵、微信登录门禁与完整性 |

## 3. 明确标注「未验证」项

1. **未验证**：真实微信公网 `jscode2session` 联调（需正式 `AppID` / `AppSecret` 及云端 HTTPS 放行，当前严格受 `PROD_LOCKED` 保护）。
2. **未验证**：微信开发者工具与 iOS/Android 真机下的 `wx.login()`、`wx.getAccountInfoSync()` 与弱网实测（留待 D07）。
3. **未验证**：正式云端环境、TLS 证书与域名解析（留待 D06）。
4. **未验证**：真实微信支付 / 支付宝收款、生产发布与上线放行（继续保持关闭）。
