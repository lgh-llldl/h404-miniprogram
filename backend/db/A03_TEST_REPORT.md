# H404 A03 双月卡与合并支付 PostgreSQL 持久化测试报告

日期：2026-12-25  
分支：`cursor/a03-pg-membership-816e`  
基线：`origin/main` `770dffc49f78a64f8c09f12168bb40c5dec0946c`（A01 PR #28、A02 PR #29 已合并）  
环境：Ubuntu 24.04.5，Node.js v22.24.0，PostgreSQL 16.16，`pg` 8.23.1。数据库会话时区 UTC。  
测试库：本机隔离库 `h404_pgtest_a03`，每例随机 schema。未连接生产库，未写入 `.env`，报告不含连接串或口令。

## 结论

PostgreSQL 模式下，会员、订单、支付和免费泡面次数均端到端落库。A02 为活跃会员、合购月卡和免费泡面订单保留的内存回退已拆除。默认无 PostgreSQL 注入的内存 Mock 保持兼容。

本轮 `backend/db` 全套 45/45 通过；迁移检查、Mock 契约、SQL 检查、smoke、会员页、购物车和 store 回归全部通过。默认内存 Mock 的 `membership.test.js` 亦通过。

未修改已合并迁移 `0001_init.sql`、`0002_combined_membership.sql`、`0003_persistence_guards.sql`。因契约要求持久化人工审核状态 `pending_review`，新增 `0004_membership_refund_review.sql`。未改前端 UI、`data/menu.js` 或权威商品数据。真实支付、真实会员收费、真实结算、自动外呼和正式发布保持关闭。

## 实现说明

- `backend/db/pg_membership.js`：会员有效期、泡面账本、过期关闭、用量标记和退款辅助。
- `backend/db/pg_orders.js`：报价、独立购卡、合购、支付回调、退款审核、出餐核销全部走 PostgreSQL 事务。
- `backend/mock/server.js`：注入 persistence 后，会员/报价/下单/支付/回调/退款不再回退内存。
- 会员开通、合购支付与普通支付在同一事务写入 `memberships`、`entitlement_ledger`、`payments`、`orders` 和 `outbox_events`。
- 同一用户同一业务使用 `pg_advisory_xact_lock` 加行锁，防止重复开通、重复扣款和超额核销免费次数。
- 会员有效期起点使用事务 `now()`，与 `check_noodle_posting` 触发器时钟一致。

固定业务规则按确认值执行：两张月卡均为 399 分、30 天、无起送、免配送；热食 0 次免费泡面，小卖部每周期 5 次，超出 100 分/次；有效期内不可再购，不自动续费。

## 验收标准与实测

专项命令：

```bash
cd backend/db
# 进程环境注入本机隔离测试库，报告不记录连接值
node --test tests/a03_membership.test.js
```

实际结果：

```text
1..9
# tests 9
# pass 9
# fail 0
```

| 验收标准 | 实际输出/断言结果 |
| --- | --- |
| 两张月卡独立购买，权益不交叉 | `independent passes hot=active shop=active remaining=5`；仅热食会员时小卖部仍按普通价 800 分 |
| 小卖部 8 元商品 + 1 次泡面 | 普通用户 `950`；勾选月卡 `1199`，支付后剩余免费次数 `4` |
| 取消勾选月卡恢复普通报价 | `unchecked.totalFen=950`，`memberActive=false` |
| 重复支付回调只开通一次 | `duplicate callbacks activated=1 reserved=1 remaining=4`；`membership.activated` 与 `payment.succeeded` 各 1 条 |
| 最后一次免费泡面并发不可双核销 | 真实并发下单 `winner=1 reserved=5 remaining=0`，失败方 `ENTITLEMENT_CHANGED` |
| 会员状态变化后旧报价失效 | `stale quote after membership activation=QUOTE_CHANGED` |
| 未使用退款与已使用人工审核 | 未使用 `refund_pending` 后批准并撤销；已使用 `pending_review`，缺原因 400，在途预留 409，出餐后批准成功 |
| PostgreSQL 模式零内存回退 | `zero memory fallback memberships=0 orders=0 payments=0 entitlements=0` |
| 独立 Node 进程重启后仍可查询 | `restart preserved membership remaining=4 combined payment=1199 pending outbox=8`；有效期差 `2592000000` ms |
| 合购与独立购买并发只成功一笔 | `combined vs standalone race winner=1 PAYMENT_PENDING` |

重启验证使用两个独立 Node 进程，而不是只重启 HTTP server 对象。

## 全部回归命令与结果

| 目录 | 命令 | 实际输出 |
| --- | --- | --- |
| `backend/db` | `npm test` | `tests 45`、`pass 45`、`fail 0`、`cancelled 0`、`skipped 0`、`duration_ms 7935.021019` |
| `backend/db` | `node checks/validate_migration.js` | `PostgreSQL applied 0001_init, 0002_combined_membership, 0003_persistence_guards, 0004_membership_refund_review`；`sql migration check ok` |
| `backend/mock` | `H404_MOCK_PORT=18081 npm test` | `contract tests ok` |
| `backend/mock` | `npm run check:contracts` | `openapi yaml parse ok`；`contract files ok` |
| `backend/mock` | `npm run check:sql` | `PostgreSQL applied 0001_init, 0002_combined_membership, 0003_persistence_guards, 0004_membership_refund_review`；`sql migration check ok` |
| 仓库根目录 | `node scripts/smoke.js` | `smoke ok` |
| 仓库根目录 | `node scripts/vip.js` | 5 组 `PASS`；末行 `vip pages ok` |
| 仓库根目录 | `node scripts/cart-checkout.js` | PASS 1–9；末行 `cart checkout acceptance ok` |
| 仓库根目录 | `node scripts/store.js` | 8 组 `PASS`；末行 `store ok` |
| `backend/mock` | `node tests/membership.test.js` | 5 组 `PASS`；末行 `membership tests ok` |

完整数据库套件包含 A01 迁移/DAL/守卫、A02 订单支付和本轮 A03 专项，无失败。

## 独立审计

审计范围：会员生命周期、合购支付事务、报价失效、并发扣次、退款和数据一致性。

已修复：

1. 会员 `start_at` 若取 JS 当前时间，会晚于事务 `now()`，账本触发器报 `inactive membership`。改为 SQL `now()`。
2. 下单预留免费次数时误读 `orders.noodle_free_qty`（该列不在订单主表），导致额度不扣减。改为使用报价/明细汇总数量。
3. 同一业务并发独立购卡与合购在无待支付行可锁时可能双插入。增加按用户+业务的事务咨询锁，并把相关唯一冲突映射为 `PAYMENT_PENDING` / `MEMBER_ALREADY_ACTIVE`。
4. 剩余次数有效期改为数据库时钟判断，避免 JS 与 PostgreSQL 毫秒偏差。

未发现仍会在 PostgreSQL 模式下把会员、订单、支付或免费次数静默写回内存的路径。默认无 persistence 注入时，原内存 Mock 仍独立工作。

## 遗留与边界

- 报价会话仍保存在进程内。服务在“已报价、未下单”之间重启会丢失报价，需要重新报价；已完成的会员、订单、支付、账本和 pending outbox 不受影响。
- 配送任务、跑腿领取、商家手动接单/拒单仍主要是内存实现。PostgreSQL 已付款订单会拆商家子单并自动接单；出餐核销已接入 PostgreSQL。
- 顾客订单详情仍不返回明文送达码，与 A02 一致。
- A02-02 的 outbox 游标断言改为校验不重复返回游标行且保持排序。原因是同一事务内多条事件的 `clock_timestamp()` 微秒差在 JS 毫秒排序中可能与 SQL 顺序不完全一致。
- 未连接云数据库、真实支付、真实结算、通知、打印、外呼或生产发布；未做容量压测、备份恢复或真机验证。
- 会员退款具体金额细则仍待产品负责人确认；当前隔离环境沿用 Mock 的未使用可退、已使用人工审核流程。

## 回滚

回滚本 PR 即可恢复 A02 行为。`0004` 仅扩展 `refunds.status` 允许 `pending_review`。若库中已有该状态行，回滚前需先处理这些退款单。不要改写已合并的 0001–0003 文件或迁移校验和。
