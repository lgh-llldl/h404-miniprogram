# H404 D01 顾客订单与售后反馈持久化 — 测试报告

**结论**：D01 本地目标已完成。顾客订单列表、订单详情与少餐/售后反馈已接入正式 `/api/v1` 与本地隔离 PostgreSQL；演示按钮「看看下一步」已移除；清缓存 / 重新登录 / 后端重启后数据可从服务端恢复。`PROD_LOCKED` 保持生效。本次**没有**上线、没有公网、没有真实支付、没有推送 GitHub。

- 分支：`feat/d01-customer-orders-aftersales`（本地）
- 基线：`feat/c08-launch-acceptance` / tag `checkpoint/c02-c08-complete`（`5567f09`）
- 环境：Grok Bot 云电脑，Node v24，临时 PostgreSQL **17.12**（`127.0.0.1:55519`，TLS + SCRAM，非超管 `d01_test`）
- 证据：`docs/handoff/D01_RESULTS.txt`

## 1. C02–C08 检查点

| 项 | 结果 |
| --- | --- |
| annotated tag | `checkpoint/c02-c08-complete` → `5567f09feea4f06b8e2a42fcc06d1cb4225532c9` |
| bundle | `/workspace/h404/checkpoints/h404-c02-c08-complete.bundle` |
| `git bundle verify` | **通过**（完整历史，含 C02–C08 本地分支） |

## 2. 本次改动摘要

| 路径 | 说明 |
| --- | --- |
| `backend/db/migrations/0023_customer_after_sales.sql` | **新增**售后表 `after_sales_tickets` + 进行中唯一索引 |
| `backend/db/pg_after_sales.js` | **新增**创建/列表/摘要/状态历史；幂等 + 事务内防重复 |
| `backend/db/pg_orders.js` | 顾客列表/详情 enrichment |
| `backend/mock/server.js` | PG 路由：`GET/POST /api/v1/orders/{id}/after-sales` |
| `docs/contracts/openapi.yaml` | 契约：售后端点 + `AFTER_SALES_EXISTS` |
| `utils/orderApi.js` | **新增**顾客端订单/售后 API 适配 |
| `pages/orders/orders.js` | 列表改为服务端，不再读 `h404_orders` |
| `pages/order-detail/*` | 详情与售后接后端；**移除「看看下一步」** |
| `backend/b-integration/d01-customer-orders.test.js` | **新增** D01 验收套件 |
| `backend/b-integration/c07-ux-ops.test.js` | G1 缺口断言改为已修复 |
| probes / migration tests | 基线迁移数 22→23 |

**未改**：`0001`–`0022` 迁移、`data/menu.js`、真实支付、公网、`PROD_LOCKED`。

## 3. 验证矩阵

| 项 | 环境类型 | 结果 |
| --- | --- | --- |
| 热食跨店 + 小卖部订单列表/详情 PG 持久化 | 真实本地 PG 17.12 | **通过** |
| 少餐/售后提交持久化 | 真实本地 PG 17.12 | **通过** |
| 清缓存后列表恢复 | 模拟小程序运行时 + 真实 PG | **通过** |
| 重新登录后恢复 | 真实本地 PG | **通过** |
| 后端进程重启后恢复 | 真实本地 PG + fork 重启 | **通过** |
| 禁止越权查询 | 真实本地 PG | **通过** |
| 禁止重复售后（幂等 + 串行 + 并发） | 真实本地 PG | **通过** |
| 演示按钮移除 | 源码 + 页面 | **通过** |
| check:contracts / check:sql | 本地 | **通过** |
| 全量回归 | 真实本地 PG / Mock | **通过** |
| 微信开发者工具 / iOS / Android 真机 | 真机 | **未验证** |
| 真实云端 PostgreSQL / 公网 TLS | 云端 | **未验证** |
| 正式微信登录与 API 环境（D02） | — | **未验证** |
| 真实支付 / 收款 | — | **未验证** |

## 4. 关键说明

1. `utils/vip.js` 仍使用演示 token / 固定 API 基址（D02 范围）。
2. checkout 仍可能写本地缓存；列表与详情权威数据源已是服务端。
3. 售后防重：`Idempotency-Key` 重放同一票；事务 `FOR UPDATE` + 部分唯一索引；并发 8 路仅 1 成功。

## 5. 下一步（需负责人确认，本次不做）

D02 正式登录与 API 环境 → D03 管理员工作台 → D04–D08。
