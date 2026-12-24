# H404 PostgreSQL ER 草案（V1.4 / 阶段 0–1）

基线：`docs/DEVELOPMENT_STANDARD.md` V1.4。  
迁移：`backend/db/migrations/0001_init.sql`。  
金额一律整数分（`INTEGER`/`BIGINT` 的 `*_fen` 列）。禁止单表 JSON snapshot。  
`JSONB` 仅用于 outbox payload、幂等响应回放和审计 diff。

未确认事项保持占位，不写成正式经营规则：

- 小卖部是否跨店：`channel_pricing.allow_cross_merchant` 对 `convenience` 为 `NULL`
- 会员退款具体金额、配送异常补偿：走人工审核状态，不自动计算正式赔付
- 真实支付 / 正式会员收费 / 真实结算 / 自动外呼 / 正式发布：`feature_gates` 强制关闭

## 1. 逻辑关系

```text
campuses 1──* buildings
users 1──* user_wechat_identities
users 1──* user_roles
users 1──* addresses *──1 buildings
users 1──* memberships *──1 membership_purchases *──1 membership_plans
memberships 1──* entitlement_ledger

merchants *──1 campuses
merchants 1──* merchant_members *──1 users
merchants 1──* products 1──* skus
runners *──1 users
runners *──1 campuses

quotes 1──* quote_items
orders *──1 users
orders 1──* order_items
orders 1──* merchant_orders          -- 热食跨店按 merchant_id 拆子单
merchant_orders 1──* order_items
order_items 1──0..1 inventory_reservations

orders 1──* payments                -- 商品订单
membership_purchases 1──* payments  -- 会员购买单，与商品订单分开对账
payments 1──* payment_reconciliations
orders / membership_purchases 1──* refunds
refunds 1──* refund_reconciliations

orders 1──0..1 delivery_tasks       -- 一个顾客主订单对应一个有效配送任务
delivery_tasks 1──* delivery_items *──1 merchant_orders
runner_trips 1──* delivery_tasks    -- 同业务 1–5 个顾客主订单
delivery_groups 1──* delivery_groups_members   -- 内部顺路批送，不阻塞制作

业务事务 ──写入──> outbox_events ──B 组消费──> notification_jobs
```

## 2. 表清单与准则映射

| 本迁移表名 | V1.4 第 04 节逻辑名 | 用途 |
| --- | --- | --- |
| `users` / `user_wechat_identities` / `user_roles` | users / user_roles | 身份按 appid+openid 区分；角色授权 |
| `campuses` / `buildings` / `addresses` | campuses / buildings / addresses | 校区、楼栋、寝室床位 |
| `merchants` / `merchant_members` | merchants / merchant_members | 含 `accept_mode` 默认 `auto` |
| `runners` | runners | 跑腿授权 |
| `products` / `skus` / `inventory_reservations` | products / skus / inventory_reservations | SKU 售价整数分；库存预留 |
| `channel_pricing` / `runner_trip_fee_tiers` | channel_pricing | 双业务起送/配送费与 1–5 单报酬 |
| `membership_plans` / `membership_purchases` / `memberships` | 同名 | 两类 ¥3.99 / 30 天、不自动续费 |
| `entitlement_ledger` | entitlement_ledger | 泡面免费次数 grant/reserve/consume/release |
| `quotes` / `quote_items` | （报价快照） | 服务端 quote，客户端不得自报总价 |
| `orders` / `order_items` / `merchant_orders` | orders / order_items / merchant_orders | 主订单、明细快照、门店履约子单 |
| `payments` / `payment_reconciliations` | payments | 微信/支付宝模拟支付与对账 |
| `refunds` / `refund_reconciliations` | refunds | 模拟退款与对账 |
| `delivery_groups` / `delivery_groups_members` | groups / group_members | 内部批送，旧拼单仅历史兼容 |
| `runner_trips` / `delivery_tasks` / `delivery_items` | delivery_tasks / delivery_items | 原子抢单、按趟计酬 |
| `settlement_entries` | settlement_entries | 只记账，`live_payout=false` |
| `outbox_events` | outbox_events | 事务性 outbox |
| `idempotency_keys` | （第 07 节） | 写操作幂等 |
| `notification_jobs` 等 | 第 04 节通知表 | B 组消费侧；迁移由 A 组统一合并 |
| `feature_gates` | 第 19 / 25 节 | 当前必须关闭的能力 |

## 3. 状态机字段

| 维度 | 列 | 枚举 |
| --- | --- | --- |
| 支付 | `orders.payment_status` / `membership_purchases.payment_status` | `unpaid, paid, refund_pending, partially_refunded, refunded, closed` |
| 会员 | `memberships.status` | `pending_payment, active, expired, refund_pending, refunded` |
| 商家制作 | `merchant_orders.kitchen_status` | `pending, accepted, preparing, ready, rejected, cancelled` |
| 配送 | `delivery_tasks.status` | `unassigned, assigned, picked_up, delivering, delivered, cancelled, exception` |
| 内部批次 | `delivery_groups.status` | `open, sealed, cancelled` |
| 消息 | `notification_jobs.status` | `pending, processing, sent, failed_retryable, failed_final, cancelled` |

付款成功不等于商家接单。总订单展示状态由子状态推导。

## 4. 关键约束

- 金额列：`*_fen`，`CHECK (..._fen >= 0)`；禁止 `REAL`/`DOUBLE PRECISION`/`MONEY`
- 会员周期：`duration_seconds = 2592000`（30×24 小时）；`auto_renew = FALSE`
- 同一用户同一频道仅一条未结束会员：`memberships_one_open_per_channel`
- 同一主订单同一商家仅一条子单：`UNIQUE (order_id, merchant_id)`
- 同一主订单仅一条有效配送任务：`delivery_tasks_one_active_per_order`
- 渠道交易号、退款号、结算键、权益操作键、outbox `dedupe_key` 唯一
- 支付渠道本阶段仅 `wechat_mock` / `alipay_mock`，且 `payments.mock = TRUE`
- 抢单：`UPDATE delivery_tasks SET status='assigned', runner_id=$1, version=version+1 WHERE id=$2 AND status='unassigned'`

## 5. 已确认计价种子（revision 1）

| 频道 | 普通起送 | 普通配送 | 会员起送/配送 | 会员价 | 跑腿 1–5 单报酬 |
| --- | --- | --- | --- | --- | --- |
| `hot_food` | 1500 | 100 | 0 / 0 | 399 / 30 天 | 150 / 260 / 330 / 400 / 450 |
| `convenience` | 750 | 50 | 0 / 0 | 399 / 30 天；每周期 5 次免费泡面，超出 100/次 | 120 / 200 / 270 / 320 / 350 |

起送按优惠前商品小计，不含配送费与泡面服务费。热食跨店整单只收一次配送费。顾客配送费与跑腿报酬独立。

## 6. 回滚

`0001_init.sql` 为基线建库脚本。回滚方式：在隔离测试库 `DROP` 本迁移创建的对象后重建。不得对已付款订单数据做破坏性回滚。正式环境迁移须另开评审。

## 1.4.1 合并付款增量（2026-12-24）

在隔离库依次执行 0001 和 0002_combined_membership.sql。迁移复用两种 plan 主键，分别映射 hot_food_pass、dorm_store_pass。quotes.add_on_plan_id、pass_fen 固定加购选择，quotes.total_fen 和 orders.total_fen 继续只记商品分项（API 的 goodsTotalFen）。会员购买通过可空的唯一 order_id 关联商品主单。payments 至少关联一项，合并时两项都关联，触发器核对同用户、同业务、报价及金额之和。refunds 仍按单个分项记账，并可关联 payment_id。

entitlement_ledger 追加记录时，noodle_balance 通过更新所属会员行串行校验同周期余额和每单预留、核销、释放上限。会员与商品订单关联写入后才能追加预留。过期或退款后的周期不可新增预留，旧周期余额不得跨周期使用。

迁移前检查同用户同业务的重复待付单及每个订单的重复未关闭支付，存在时由负责人先核对。应用回滚应先停新加购、保留两项关联和历史流水，继续用兼容读取逻辑，已写入合并交易时禁止恢复旧互斥约束。Mock 无 PostgreSQL 驱动，内存事务验证不代替真实迁移及并发演练。
