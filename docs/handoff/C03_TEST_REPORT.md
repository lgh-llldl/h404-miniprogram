# C03 支付正式接入准备报告

**结论**　在隔离特性分支 `feat/c03-payment-readiness`（基线 `feat/c02-integrated-test` `c6f9697`）上，完成支付正式接入准备：平台分离适配器（微信 v3 / 支付宝 RSA2）、验签与时间窗重放防护、回调脱敏审计与 callback_id 去重、迟到/重复支付异常退款路径复核、确定性对账 runner、双月卡合并支付整数分规则与 `PROD_LOCKED`/`H404_LIVE_PAYMENT_ENABLED=0` 双开关。全量回归 **289/289**（含新增 C03 8 项）及 B/C02/工作台/通知/打印/Mock 契约均通过。真实商户凭据、真实沙箱扣款/退款、真实云端与真机均为**未验证**。`PROD_LOCKED` 保持开启。GitHub remote **未推送**。

原始输出摘录见 [C03_RESULTS.txt](C03_RESULTS.txt)。C03 用例见 [c03_payment.test.js](../../backend/db/tests/c03_payment.test.js)。

## 任务目标与基线

- 目标：在不触碰真实商户与生产锁的前提下，补齐并验证支付正式接入准备能力，输出可复现证据后进入 C04。
- 基线：
  - `feat/c02-integrated-test` `c6f969751e0f1241b273d8a948684206d38009e9`
  - 上游保留：`main` `bdaad70`、`feat/a12-prod-readiness` `02eafd5`、`feat/b01-4-merchant-workbench` `b5dea03` 及只读 worktree
- 执行机：Grok Bot 云电脑，Node v24.24.0，`pg` 8.23.1，PostgreSQL 17.12（仅 `127.0.0.1:55494`，SCRAM，非超户 `c03_test`）。
- 时间：2026-12-27（Asia/Shanghai / UTC+8）。

## 改动文件清单

| 路径 | 说明 |
| --- | --- |
| `backend/db/migrations/0022_payment_callback_audit.sql` | 新增回调审计表（additive；不改 0001–0021 历史） |
| `backend/db/payment/alipay.js` | 支付宝适配器：RSA2 验签/时间窗；直播发始终 `LIVE_PAYMENT_DISABLED` |
| `backend/db/payment/callback_audit.js` | 回调脱敏、digest、callback_id 去重、时间窗外拒绝 |
| `backend/db/payment/reconcile_runner.js` | 确定性对账 runner（只读，检出漂移） |
| `backend/db/payment/index.js` | 接入 alipay 适配器；导出 runner/audit |
| `backend/db/pg_orders.js` | applyReceipt 写入回调审计（显式 callbackId；legacy 缺表时跳过） |
| `backend/db/tests/c03_payment.test.js` | C03 专项 8 项 |
| `backend/db/tests/migration.test.js` / `a11_deploy.test.js` / `a12_readiness.test.js` / `guards.test.js` / `backend/deploy/probes.js` | 迁移数 21→22 断言对齐 |
| `backend/b-integration/first-order.test.js` / `c02-integrated.test.js` | 放宽隔离 PG 端口钉死（仍强制 127.0.0.1 + `h404_pgtest_*`） |

未改：顾客小程序 UI、`data/menu.js`、已确认业务规则、0001–0021 迁移文件内容。

## 分支与 commit

| 对象 | 值 |
| --- | --- |
| 分支 | `feat/c03-payment-readiness`（本地 only） |
| 基线 | `c6f9697` |
| 代码/测试提交 | `a244d400ab3c95558e40872c95a3568e522e8410` |
| 报告提交 | `fb713299f7b2df7ad207bdb801afb24adc106bf3` |
| 远端 | **未 push**；`origin/main` 仍为 `bdaad70` |

## 实际执行命令（可复现）

```bash
cd /workspace/h404/h404-import
git switch -c feat/c03-payment-readiness feat/c02-integrated-test

# 临时 PG 17.12（仅 127.0.0.1:55494，SCRAM，非超户 c03_test）
# 二进制复用 /tmp/h404-c02-pg/extract；数据目录全新 /tmp/h404-c03-pg/data
source /tmp/h404-c03-pg/env.sh
cd backend/db && node checks/validate_migration.js && npm test

export H404_PG_TEST_DATABASE_URL="$H404_B031_DATABASE_URL"
node --test ../b-integration/first-order.test.js
source /tmp/h404-c03-pg/env.sh
node --test ../b-integration/c02-integrated.test.js

export H404_MOCK_SERVER=$PWD/../mock/server.js H404_DB_MODE=memory H404_MOCK_HOST=127.0.0.1
node --test ../workbench/tests/*.test.js
node --test ../b-notify/tests/flow.test.js ../b-notify/tests/lease.test.js \
  ../b-notify/tests/recovery.test.js ../b-notify/tests/rules.test.js
node --test ../b-notify/tests/printer.test.js
node ../mock/scripts/validate_contracts.js
node ../mock/tests/contract.test.js
node ../mock/tests/membership.test.js
```

## 测试通过 / 失败 / 跳过

| 套件 | 环境 | pass | fail | skipped |
| --- | --- | ---: | ---: | ---: |
| A12 `backend/db` npm test（含 C03 8 项） | 真实本地隔离 PG 17.12 | 289 | 0 | 0 |
| C03 `c03_payment.test.js`（计入上表） | 真实本地隔离 PG 17.12 | 8 | 0 | 0 |
| B03-1 first-order | 真实本地隔离 PG 17.12 | 4 | 0 | 0 |
| C02 integrated | 真实本地隔离 PG 17.12 | 5 | 0 | 0 |
| workbench | Mock 内存 | 13 | 0 | 0 |
| b-notify core | Mock | 33 | 0 | 0 |
| b-notify printer | Mock | 9 | 0 | 0 |
| mock validate/contract/membership | Mock | 通过 | 0 | 0 |

合计 node:test 主回归：**289 + 4 + 5 + 13 + 33 + 9 = 353** 通过，0 失败（C03 8 项已含于 289）。

## 证据：C03 能力验证摘要

1. **平台分离与合规**：微信小程序上下文选择支付宝/`redirectUrl`/`cashierUrl` → `ALIPAY_NOT_ALLOWED_IN_WECHAT_MINIPROGRAM`（零跳转 URL）；支付宝适配器独立模块，直播发关闭。
2. **验签与重放**：Mock HMAC `timingSafeEqual`；微信 v3 既有 RSA-SHA256 + 300s 窗（A04）；支付宝 RSA2 + `SESSION_MS` 时间窗；篡改签名/过期时间戳拒绝。
3. **回调持久化与幂等**：`payment_callback_audits` 存脱敏 JSONB + digest；`UNIQUE(provider, callback_id)` 去重；并发 8 次回调仅 1 次履约、1 条 `payment.succeeded`。
4. **迟到/重复支付**：关单后成功回调 → `late` 对账 + `refund_pending`，不激活会员、不置订单 paid；金额不一致 → `PAYMENT_AMOUNT_MISMATCH` + `amount_mismatch` 对账。
5. **退款与对账 runner**：`runReconciliation` 检出 `PAID_ORDER_WITHOUT_PAYMENT` / `AMOUNT_MISMATCH_RECONCILIATION` 等；异常迟到路径有对应退款记录时不误报 `EXCEPTION_WITHOUT_REFUND`。
6. **双月卡**：热食/小卖部独立开通；有效期内重买 `MEMBER_ALREADY_ACTIVE`；未使用退款可建单；金额均为整数分。
7. **生产锁**：`APP_ENV/NODE_ENV=production` → `PROD_LOCKED`；`serverAdapter` 拒绝 `LIVE_PAYMENT_ENABLED=1`；微信/支付宝 live 调度错误体不含密钥/路径/堆栈敏感片段。

## 资金与安全独立复核（A 组关键改动）

| 检查项 | 结论 |
| --- | --- |
| 整数分算术 | 支付/退款/会员价均 `INTEGER`/`Number.isSafeInteger`；无浮点金额列（validate_migration 仍拒绝 FLOAT/MONEY） |
| 事务与锁 | 回调在用户锁 + 支付行 `FOR UPDATE` 内；异常流水 advisory lock；审计插入同事务 |
| 时序安全验签 | Mock 使用 `timingSafeEqual`；微信/支付宝 RSA `crypto.verify` |
| 重放防护 | 时间窗 + callback_id 唯一 + 业务层 duplicated / late 分支 |
| 密钥脱敏 | 审计 `[REDACTED]`；错误不回显 PEM/API key/文件路径 |
| `PROD_LOCKED` | runtime `localOnly`/`simulationOnly` 保持；live_payment feature gate 默认关 |
| 硬编码凭据 | 工作区扫描无真实商户密钥/`.env`；测试密钥运行时生成 |
| 迁移安全 | 仅 additive `0022`；0001–0021 字节未改；legacy 升级夹具缺表时审计跳过 |

## 环境区分

| 类别 | 状态 |
| --- | --- |
| Mock 支付/通知/打印 | 已验证 |
| 真实本地隔离 PostgreSQL 17.12 | 已验证 |
| 真实微信/支付宝商户沙箱与生产扣款退款 | **未验证** |
| 真实云端 / 真机 / 微信开发者工具 | **未验证** |

## 隐私与安全自检

- `PROD_LOCKED` 完好；`H404_LIVE_PAYMENT_ENABLED=0`；`H404_PAYMENT_PROVIDER=mock`。
- 无真实商户号/APIv3 证书/支付宝应用私钥入库；临时 PG 凭据仅 `/tmp/h404-c03-pg/env.sh` mode 600。
- 回调审计脱敏生效；错误体抽检无 password/stack/SQLSTATE/私钥片段。

## 已知限制与待产品负责人确认

1. 微信支付商户号、APIv3 证书、平台证书、`NOTIFY_URL` 与主体资质未取得。
2. 支付宝合法平台范围、应用公钥/私钥与签约产品未取得；微信小程序内不得跳转支付宝（已在代码强制）。
3. 真实沙箱联调、真实扣款/退款/对账需单独授权。
4. 两家商家协议结算价仍待配置（B03-1 已知限制延续）。
5. 对账 runner 为只读检出，不自动纠账；运营审批分权属 C06。
6. 正式上线仍受 C06 三阻塞约束（TLS、异地备份恢复、资金审批分权）。

## 可恢复检查点

- 分支 `feat/c03-payment-readiness`；保留 `feat/c02-integrated-test` 与 A12/B worktree。
- 报告与结果：`docs/handoff/C03_TEST_REPORT.md`、`docs/handoff/C03_RESULTS.txt`。
- 临时 PG 目录 `/tmp/h404-c03-pg` 在交付后停止并删除。

## 下一任务

**C04 消息、打印、电话与设备接入准备**（企业微信/订阅消息/云打印/电话适配、队列退避、幂等、死信与审计；真实发送前需获批测试对象与成本）。
