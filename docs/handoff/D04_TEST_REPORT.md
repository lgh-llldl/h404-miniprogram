# H404 D04 测试报告：跑腿并发上限与多行程计费规则

## 一、结论

在本地隔离分支 `feat/d04-runner-cap-payout`（基线 `feat/d03-admin-workbench` `104314f`）上，**默认 `single_active_trip`** 已落地：同渠道无 `tripId` 领取自动并入活跃行程，按阶梯合并计费（热食 5 单 **450 分**、小卖部 5 单 **350 分**），消除 5×1 单套利；跨行程未完成顾客主单全局上限仍为 **5**；热食/小卖部禁止混行程；管理员可切换 `allow_multi_trip`（必填原因 + 审计）。结算快照在费率变更后保持不变。

**PROD_LOCKED 仍开启**；真实支付/公网/真机/云端均为 **未验证**。建议合并 `main` 前仍由 A 组独立复核跑腿上限与多行程策略。

- **分支**：`feat/d04-runner-cap-payout`（仅本地，未推送远程）
- **基线**：`feat/d03-admin-workbench` `104314f1e7afd69aeba31ccefa7671dcce919763`
- **执行环境**：Grok Bot 云电脑（Linux），Node `v24.24.0`，临时隔离 PostgreSQL **17.12**（`127.0.0.1`，SCRAM-SHA-256，非超级用户 `d04_test`）
- **日期**：2026-12-27 17:49（UTC+8）

## 二、实现摘要

1. **增量迁移** `0024_runner_multi_trip_policy.sql`：种子 `business_config.runner_multi_trip_mode=single_active_trip`（既有 `0001`–`0023` **未改**）。
2. **`pg_delivery.js`**：无 `tripId` 且策略为 `single_active_trip` 时自动并入同渠道 `open` 行程；`forceNewTrip: true` 在该模式下返回 `ACTIVE_TRIP_EXISTS`（409）；全局 `COUNT(DISTINCT order_id)` 上限与渠道隔离保持。
3. **`pg_auth.js` + OpenAPI**：`GET/PATCH /api/v1/admin/config/runner_multi_trip_mode`（必填 `reason` + `expectedRevision`，写 `audit_logs`）。
4. **工作台规则页**：露出多行程策略读写；`admin.js` 增加对应 API。
5. **Mock**：默认同样自动并入同渠道活跃行程，与 PG 行为对齐。
6. **C06 / 基线计数**：C06 加强断言合并为 1 行程 @450 分；部署基线迁移数 23→24（`probes.js` / A11 / A12 / guards / migration 列表）。

## 三、D04 验收套件（真实本地 PG 17.12）

`backend/b-integration/d04-runner-cap-payout.test.js`：**8/8 通过**

| 用例 | 结果 |
|------|------|
| D04-1 热食顺序领取无 tripId → 1 行程 order_count=5 reward=450；第 6 单 `DELIVERY_CAPACITY_EXCEEDED`；跨店子单计 1 主单 | 通过 |
| D04-2 小卖部顺序领取 → 1 行程 @350；第 6 单拒绝 | 通过 |
| D04-3 热食+小卖部不可混行程；未完成主单合计仍上限 5 | 通过 |
| D04-4 `Promise.all` 10 路并发 → 恰 5 成功 / 5 容量拒绝 / 1 活跃行程 | 通过 |
| D04-5 管理员策略必填原因+审计；`allow_multi_trip` 可拆行程；`forceNewTrip` 在默认模式 409 | 通过 |
| D04-6 送达锁定后改阶梯费率，历史 `runner_payable` 不变，新行程用新费率 | 通过 |
| D04-7 工作台规则页加载/保存多行程策略（模拟运行时） | 通过 |
| D04-8 迁移/菜单/`PROD_LOCKED` 完整性 | 通过 |

> 运行注意：b-integration 套件需 `--test-concurrency=1 --test-force-exit`，避免跨 schema 共用 `pg_advisory_xact_lock(runner_claim:…)` 导致挂起。

## 四、全量回归

| 套件 | 环境区分 | 结果 |
|------|----------|------|
| `check:sql` | 真实本地 PG 17.12（0001–0024） | **通过** |
| `check:contracts` | 本地 Node + PyYAML | **通过** |
| `backend/db` `npm test` | 真实本地 PG 17.12 | **294/294 通过** |
| mock contract + membership | 内存 Mock | **通过** |
| `backend/workbench/tests/*.test.js` | 模拟工作台 + Mock（`H404_MOCK_SERVER`） | **15/15 通过** |
| `backend/b-notify/tests/*.test.js` | 模拟通知适配器 | **53/53 通过** |
| `d04-runner-cap-payout.test.js` | 真实本地 PG 17.12 | **8/8 通过** |
| `d03-admin-workbench.test.js` | 真实本地 PG 17.12 | **8/8 通过** |
| `d02-auth-session-env.test.js` | 真实本地 PG 17.12 | **6/6 通过** |
| `d01-customer-orders.test.js` | 真实本地 PG 17.12 | **5/5 通过** |
| `c07-ux-ops.test.js` | 真实本地 PG 17.12 | **11/11 通过** |
| `c04-notify.test.js` | 真实本地 PG 17.12 | **5/5 通过** |
| `c02-integrated.test.js` | 真实本地 PG 17.12 | **5/5 通过** |
| `first-order.test.js` | 真实本地 PG 17.12 | **4/4 通过** |
| **合计** | **真实本地 PG + Mock/模拟运行时** | **416/416 通过（0 失败）** |

## 五、红线与受保护文件

- 既有 SQL 迁移 `0001_init.sql`–`0023_customer_after_sales.sql`：**未修改**（仅新增 `0024_runner_multi_trip_policy.sql`）。
- `data/menu.js`、`AGENTS.md`、`docs/DEVELOPMENT_STANDARD.md`：**未修改**。
- 业务费率：热食 150/260/330/400/450 分、小卖部 120/200/270/320/350 分、默认并发上限 5：**未改默认值**。
- `PROD_LOCKED` / 真实支付结算：保持关闭。
- 临时 PG 集群已停止并删除；GitHub **未推送**。

## 六、明确「未验证」

1. 微信开发者工具 / iOS / Android 真机（待 D07）。
2. 真实云端、TLS、正式 API 地址（待 D06）。
3. 运营正式开启 `allow_multi_trip` 的人员授权与 A 组独立复核（待合并前）。
4. 真实支付/打款/企微/打印/语音硬件（待 D07/D08）。
