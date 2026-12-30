# H404 A02 普通商品订单与模拟支付 PostgreSQL 持久化测试报告

日期：2026-12-25  
分支：`feat/pg-orders-02`  
基线：`origin/main` `322a12acb69d3782accc171d57ed73a528febec7`（PR #28 已合并）  
工作区：`C:\Users\li\Desktop\h404-a02-orders`  
本轮状态：已完成 Antigravity 复核问题修复与回归测试；未 commit、未 push、未创建 PR、未合并。  
环境：WSL2 Ubuntu 24.04，Node.js v22.23.5，npm 10.9.9，PostgreSQL 16.16，`pg` 8.23.1。数据库会话时区 UTC。

## 结论

A02 普通商品订单、商品明细、商家子订单、模拟支付记录、库存预留、幂等键和事务性 outbox 已接入真实 PostgreSQL。Antigravity 提出的 2 条高优先级阻塞项 A02-01、A02-02 均已修复；A02-03 已按“A03 前继续使用原内存会员路径”得到防护；A02-04、A02-05、A02-06 已在不新增迁移、不改变已确认业务规则的前提下补齐；A02-07 逐项核实后保留为后续工作。

本轮 A02 专项测试 11/11 通过；`backend/db` 全套 36/36 通过；迁移检查、Mock、契约、SQL 检查、smoke、会员、购物车和 store 回归全部通过。

测试全部在基线库 `h404_pgtest_a02` 的随机隔离 schema 中执行，结束自动删除该 schema。基线 public schema 最终仍为 46 张表、3 条迁移、0 条订单、0 条支付、0 条 outbox，未向 public 写入测试业务数据。未连接 `h404_test`、`h404_pgtest` 或生产库，未占用 18080，未打印或写入任何凭据。

未新增 `0004_*.sql`。`0001_init.sql`、`0002_combined_membership.sql`、`0003_persistence_guards.sql` 字节未修改。现有表结构已足够支撑本轮修复。

## Antigravity 复核问题处理

### A02-01｜高｜已修复

- 复核结论核实：属实。原实现中两个 webhook 无条件进入 `persistence.callback()`，内存支付单会被 PostgreSQL 侧返回 404。
- 处理方式：`backend/mock/server.js` 在处理 webhook 前检查 `body.paymentId` 是否存在于内存 `state.payments`。存在时回退原 `commerceRoute`，继续由原内存验签、会员开通、合并支付结算逻辑处理；不存在时仍走 PostgreSQL。
- 测试：新增“A02-01 PostgreSQL 模式下内存会员支付回调回退到原内存处理”。测试在 PostgreSQL 模式中分别创建微信小卖部会员购买单和支付宝热食会员购买单，构造已签名回调并调用两个 webhook。
- 实际结果：`memory membership webhooks wechat=200 alipay=200 membershipActive=true`。修复前两个有效内存回调都会因 PostgreSQL 查不到支付单返回 404；修复后均为 200，会员到账且小卖部免费泡面额度为 5。

### A02-02｜高｜已修复

- 复核结论核实：属实。原实现遮蔽全部内存事件，且 `runner` 恒为空；PostgreSQL 事件在 Node 中全表加载后再过滤和切片。
- 处理方式：
  - PostgreSQL 查询按角色下推过滤：管理员无角色限制；商家使用 `WHERE merchant_id = $1`；跑腿使用 `delivery.*` 与 `delivery_tasks.runner_id` 的 SQL 条件。
  - 主分页查询将 `(created_at, event_id)` 游标条件和 `LIMIT` 下推到 SQL，按 `created_at, event_id` 排序。
  - PostgreSQL 游标不能只凭 `event_id` 比较，因为事件 ID 不包含排序时间；先按可见角色定位游标。数据库游标在 SQL 内通过 `event_id` 取得原始 `(created_at, event_id)`，避免 JavaScript 毫秒精度截断 PostgreSQL 微秒时间后重复返回游标行。
  - 服务层将 PostgreSQL 事件与按原 `visible(event, auth)` 过滤的内存事件按 `occurredAt, eventId` 稳定排序，并按 `eventId` 去重后取页。
  - `pageSize` 统一为默认 20、范围 1–50；`afterEventId` 存在于可见事件时仅返回其后事件，不存在时按原接口行为从头返回。
- 测试：新增 PostgreSQL + 内存混合 outbox 用例，实际生成 PostgreSQL 热食跨店订单事件、内存会员事件、内存小卖部订单事件及跑腿领取事件，并分别验证管理员、商家、跑腿可见性、排序、去重、普通分页、数据库游标、内存游标和未知游标。
- 实际结果：`merged outbox admin=18 byType merchant=3 runner=2`。管理员同时看到 `membership.activated`、`entitlement.updated`、`payment.succeeded`、商家订单、打印和 `delivery.*` 事件；跑腿不再为空，能看到 `delivery.task_opened` 与 `delivery.claimed`；数据库游标不会重复返回游标行。

### A02-03｜中｜已修复

- 复核结论核实：属实。活跃内存会员的普通订单进入 PostgreSQL 后，会员 ID 无法映射到数据库会员表，免费泡面额度也未扣减。
- 处理方式：`POST /api/v1/orders` 在 PostgreSQL 模式中先检查报价。报价为合并购买月卡、`memberActive=true` 或包含免费泡面次数时回退原内存订单路径，确保 A03 前会员计价、免配送费、免起送、免费泡面预留及账本扣减继续使用同一套现有内存语义。未把内存会员静默写成 `membership_id = NULL`，也未提前开发 A03。
- 测试：连续使用同一份已开通的 5 次免费额度，每次报价 2 份泡面并创建普通订单 4 次，检查免费/付费数量、服务费、剩余额度和 PostgreSQL 订单数。
- 实际结果：`member noodle freeQty=2,2,1,0 paidQty=0,0,1,2 remaining=0 pgOrders=0`。额度按 `2→2→1→0` 正常耗尽，后两次分别产生 1 份、2 份付费泡面服务，不再无限免费；这些会员订单均保留在内存路径，没有写入 PostgreSQL 订单表。

### A02-04｜中｜已修复

- 复核结论核实：属实。失败/取消后到达的已验签成功回调返回 409 且无对账记录；成功支付收到不同渠道流水号的已验签成功回调也无记录。
- 处理方式：在订单与支付行锁内，对迟到成功回调写入 `payment_reconciliations(result='late')`，并创建 `refunds(status='refund_pending')`；对成功支付的异流水成功回调写入 `payment_reconciliations(result='duplicate')`，并创建待退款记录。两者在同一事务内写一条 `refund.updated` pending outbox。确定性 ID 使重复回调只返回已有结果，不重复写对账、退款或事件。
- 测试：先失败支付再发送已签成功回调；再对另一笔成功支付构造不同 `channelTradeNo` 的已签成功回调；两者均重复发送一次。
- 实际结果：`late success=200 refund_pending; duplicate trade=200 refund_pending repeated without duplicates`。迟到和异流水重复回调各留下 1 条对账和 1 条待退款记录，重复回调返回 `duplicated: true` 且数量不增加。

### A02-05｜中｜已修复

- 复核结论核实：属实。订单级优惠已记录，但明细 `discount_alloc_fen` 固定为 0。
- 处理方式：按商品行小计采用整数分比例分摊，按明细顺序分配尾差，保证 `SUM(order_items.discount_alloc_fen) = orders.discount_fen`。该规则来自《开发准则》第 20.1 节“整数分、确定性顺序处理尾差，分摊总额必须等于原单金额”。
- 测试：使用 `c2` 优惠券创建两门店热食订单。
- 实际结果：`coupon discount=200 item allocations=100,100 sum=200`。

### A02-06｜低｜已修复

- 复核结论核实：属实。报价复算仍读取进程内商品与营业状态快照。
- 处理方式：下单事务锁定 SKU 时同时读取 PostgreSQL 当前 `skus.sale_price_fen`、`skus.status`、所属商家 `merchants.business_status`。价格变化返回 `QUOTE_CHANGED`，停业返回 `MERCHANT_CLOSED`；任一步失败整笔订单与库存写入回滚。该处理依据《开发准则》第 05、20.1 节的服务端实时校验要求，不需要新迁移。
- 测试：报价后分别修改数据库 SKU 价格和商家营业状态，再提交同一报价。
- 实际结果：`live sku price mismatch=QUOTE_CHANGED paused merchant=MERCHANT_CLOSED orders=0`。

### A02-07｜低｜逐项核实，本轮不实施

1. 三个列表接口的 N+1 查询与分页：属实。但订单列表分页策略、默认页大小及 A08 管理/顾客接口的最终契约尚未在本轮确认，直接改变返回集合或截断列表会影响现有调用方，故保留后续接口与性能任务处理。
2. 取餐码唯一冲突重试：风险属实。当前方案依赖 `UNIQUE (merchant_id, pickup_code)` 兜底；改用序列或有限重试需要确认取餐码格式与 A06 接单/打印契约，而且该小概率路径缺少无需改动业务表即可稳定触发的测试，故本轮不擅自改变。
3. 已成功订单收到失败/取消回调：当前返回 `succeeded` 且 `duplicated: true`，与 `commerce.js` 既有语义一致。是否改写应答字段属于契约变更，本轮保持兼容，不改核心状态。

## 实现说明

- 新增 `backend/db/pg_orders.js`：基于现有 DAL 与 `withTransaction` 的 PostgreSQL 订单存储层，复用 `backend/mock/lib/catalog.js`、`quote.js`、`commerce.js` 的 SKU、计价和模拟回调签名规则。
- `backend/mock/server.js` 增加可选 persistence 注入。只有显式传入 `persistence` 时，普通订单创建、支付准备、模拟回调、订单/商家订单查询才走 PostgreSQL；默认启动保持原内存 Mock 行为。会员相关普通订单、合并购买月卡订单和内存会员支付 webhook 继续回退原内存路径。
- 订单创建在同一事务内完成：幂等键占位与重放、报价重新校验、实时价格/营业状态复核、`quotes/quote_items` 快照、`orders/order_items`、优惠分摊、`inventory_reservations`、tracked SKU 库存扣减。任一步失败整笔回滚。
- 支付准备好后只允许一笔未关闭支付；支付金额来自服务端订单，不使用客户端提交金额。
- 支付回调先验签，再按“主订单行锁 -> 支付行锁”顺序串行化。正常首次成功回调确认库存、拆商家子单并写 outbox；重复回调幂等。迟到和异流水重复成功回调进入对账与待退款，原始资金事实不丢失。
- 商家子单、自动接单、打印事件和 `payment.succeeded` 行为保持原 Mock 语义；事件 payload 不含送达码、手机号、寝室或支付凭证。
- 测试入口在端口 0 启动时会重置内存 Mock 状态，确保每个随机 schema 的测试互不污染；该重置仅用于隔离测试启动，不影响正式 Mock 入口。
- PostgreSQL 模式下 `POST /api/v1/mock/reset` 返回 `MOCK_RESET_DISABLED`，避免内存重置与数据库历史分离。

## 文件清单

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| `backend/db/pg_orders.js` | 新增 | PostgreSQL 订单/支付/子单/库存/幂等/outbox/对账存储层 |
| `backend/db/tests/a02_orders.test.js` | 新增 | 11 项真实 PostgreSQL HTTP 集成测试 |
| `backend/db/tests/a02_process.js` | 新增 | 独立 Node 进程写入/重启读取子进程 |
| `backend/mock/server.js` | 修改 | persistence 路由注入、内存事件与 PostgreSQL outbox 合并、会员/回调回退 |
| `backend/db/A02_TEST_REPORT.md` | 新增 | 本测试报告 |

没有修改前端 UI、`data/menu.js`、权威商品数据、会员/购物车页面或历史迁移文件。

## A02-01/A02-02/A02-03 复现步骤与修复后实际结果

### A02-01

1. 在 `h404_pgtest_a02` 随机 schema 启动带 `persistence` 的服务。
2. 通过内存路径创建小卖部会员购买单并准备微信模拟支付。
3. 使用内存支付记录构造已签名成功回调，分别调用 `POST /api/v1/webhooks/wechatpay` 与 `POST /api/v1/webhooks/alipay`。
4. 查询 `/api/v1/membership/me`。

修复后结果：微信与支付宝 webhook 均返回 `200`，`status=succeeded`，两业务会员均 `active=true`，小卖部剩余免费泡面 5 次。测试诊断：`memory membership webhooks wechat=200 alipay=200 membershipActive=true`。

### A02-02

1. PostgreSQL 路径创建并支付热食跨店单，形成 7 条数据库 outbox。
2. 内存路径开通小卖部会员、创建并支付含免费泡面的普通订单。
3. 跑腿领取该订单配送任务。
4. 管理员、商家和跑腿分别调用 `/api/v1/events/outbox`。
5. 分别用普通分页、数据库事件游标、内存事件游标和未知游标验证返回顺序。

修复后结果：管理员看到 18 条去重且按时间与事件 ID 排序的混合事件；商家只看到本店 3 条；跑腿看到 2 条 `delivery.*` 事件。数据库与内存游标均返回游标后的正确四条，未知游标从头返回。测试诊断：`merged outbox admin=18 byType merchant=3 runner=2`。

### A02-03

1. 内存路径开通小卖部会员，获得 5 次免费泡面额度。
2. 连续 4 次报价同一普通桶泡面 2 份并创建订单。
3. 每次检查 `noodleFreeQty`、`noodlePaidQty`、`noodleServiceFeeFen`。
4. 最后查询会员剩余额度和 PostgreSQL 订单数。

修复后结果：免费数量为 `2,2,1,0`，付费数量为 `0,0,1,2`，泡面服务费为 `0,0,100,200` 分，剩余免费次数为 0，PostgreSQL 订单数为 0（会员权益订单继续走内存路径）。测试诊断：`member noodle freeQty=2,2,1,0 paidQty=0,0,1,2 remaining=0 pgOrders=0`。

## 验收标准与实测

A02 专项测试入口：

```bash
cd backend/db
# 按工作区约定在子 shell 注入私有 PostgreSQL 环境，报告不记录连接值
set -a; . <私有环境文件>; set +a
node --test tests/a02_orders.test.js
```

实际结果：

```text
1..11
# tests 11
# suites 0
# pass 11
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 7595.830189
```

| 验收标准 | 实际输出/断言结果 |
| --- | --- |
| 普通热食及小卖部订单创建、模拟付款、查询 | 热食跨店 `total=1700`；小卖部 `total=800`；付款、商家子单、顾客详情均从 PostgreSQL 读回 |
| 服务端金额权威、客户端篡改无效 | `tamper body totalFen=1 amountFen=1 -> order/payment amount=1700` |
| 并发重复回调只结算一次 | `concurrent callbacks=5 settled=1 duplicated=4 stock=999 merchantOrders=1 events=4` |
| 同幂等键及同报价并发 | `same key concurrent orders=1`；`same quote different keys statuses=200,409` |
| 独立进程重启恢复 | `restart child processes: order and payment read back; pending outbox=4` |
| 内存会员 webhook 回退 | `memory membership webhooks wechat=200 alipay=200 membershipActive=true` |
| PostgreSQL 与内存 outbox 合并 | `merged outbox admin=18 byType merchant=3 runner=2`，数据库/内存/未知游标均通过 |
| 免费泡面额度扣减 | `member noodle freeQty=2,2,1,0 paidQty=0,0,1,2 remaining=0 pgOrders=0` |
| 迟到和异流水成功回调对账 | `late success=200 refund_pending; duplicate trade=200 refund_pending repeated without duplicates` |
| 优惠分摊 | `coupon discount=200 item allocations=100,100 sum=200` |
| 实时价格与营业状态复核 | `live sku price mismatch=QUOTE_CHANGED paused merchant=MERCHANT_CLOSED orders=0` |

## 全部回归命令与结果

| 目录 | 命令 | 实际输出 |
| --- | --- | --- |
| `backend/db` | `npm test` | `tests 36`、`pass 36`、`fail 0`、`cancelled 0`、`skipped 0`、`duration_ms 11490.367518` |
| `backend/db` | `node checks/validate_migration.js` | `PostgreSQL applied 0001_init, 0002_combined_membership, 0003_persistence_guards`；`sql migration check ok` |
| `backend/mock` | `H404_MOCK_PORT=18081 npm test` | `contract tests ok` |
| `backend/mock` | `npm run check:contracts` | `openapi yaml parse ok`；`contract files ok` |
| `backend/mock` | `npm run check:sql`（注入私有环境） | `PostgreSQL applied 0001_init, 0002_combined_membership, 0003_persistence_guards`；`sql migration check ok` |
| 仓库根目录 | `node scripts/smoke.js` | `smoke ok` |
| 仓库根目录 | `node scripts/vip.js` | 5 组 `PASS`；末行 `vip pages ok` |
| 仓库根目录 | `node scripts/cart-checkout.js` | PASS 1–9；末行 `cart checkout acceptance ok` |
| 仓库根目录 | `node scripts/store.js` | 8 组 `PASS`；末行 `store ok` |

完整数据库套件同时保留 A01 的迁移、seed、DAL、事务、保存点、索引、守卫和跨进程持久化测试。A02 新增的 11 项测试与既有 25 项合为 36 项，无失败。

基线库只读核对实际输出：

```json
{"tables":46,"migrations":3,"orders":0,"payments":0,"outbox":0}
```

工作区 `git diff --check` 无输出；`git status` 仅有 `backend/mock/server.js` 修改及 `backend/db/pg_orders.js`、`backend/db/tests/a02_orders.test.js`、`backend/db/tests/a02_process.js`、`backend/db/A02_TEST_REPORT.md` 新增，`core.filemode=false` 下无权限变更。未执行 `git add`、commit、push 或 PR 操作。

## 事件与可恢复性

- 已付款订单在 `outbox_events` 写入 pending 事件，B 组可按 `eventId` 去重、按 `aggregateVersion` 防回退拉取。
- 普通单至少包含 `payment.succeeded` 和每个商家一条 `merchant.order_created`；默认 auto 门店还会生成 `merchant.accepted` 与 `print.requested`。
- 迟到或异流水重复成功付款会生成 `refund.updated` pending 事件，工作台可看到待退款事实。
- PostgreSQL outbox 查询按角色过滤，主查询带游标谓词与 `LIMIT`；不会再把全库事件一次性载入 Node。
- 支付记录保存 `channel_trade_no`、金额、状态、mock 标记和 `paid_at`；独立进程重启后读取结果一致。
- 重启验证使用两个独立 Node 进程，而不是仅重启 HTTP server 对象；未重启 PostgreSQL 服务或主机。

## 遗留问题

- 双月卡、合并支付和会员购买的数据库迁移属于 A03，本轮未重复开发。会员相关普通订单及会员支付回调在 A03 前继续走内存路径。
- A02-07 的订单列表批量查询与分页、取餐码冲突重试、已成功单失败回调应答语义按上文理由保留后续任务，本轮未改变契约。
- 报价会话仍保存在内存。服务在“已报价、未创建订单”之间重启会丢失报价，需要重新报价；已完成订单、支付和 outbox 不受影响。
- A02 未实现配送任务、商家接单/拒单/出餐、退款 API、结算的 PostgreSQL 操作接口。已付款订单提供 outbox；对账和退款记录已落库，正式退款 API 仍属后续范围。
- 数据库只保存 `delivery_code_hash`，PostgreSQL 模式的顾客订单详情暂不返回可展示的送达码；未新增明文送达码列或新迁移。
- PostgreSQL 模式下商家接单模式使用测试种子 `auto`，现有商家设置接口仍是内存实现，未纳入 A02。
- PG01-02、PG01-05、PG01-07、PG01-10 等暂缓事项未在本轮擅自补充业务规则。
- 未连接云数据库、真实支付、真实结算、通知、打印、外呼或生产发布；未做容量压测、备份恢复或真机验证。

## 敏感信息与隔离

测试报告不包含连接串、用户名、密码、`.env` 内容或 token。测试只使用进程环境注入的本机隔离测试库与随机 schema；未修改 `h404_test`、`h404_pgtest` 的 schema 或历史，未读取后输出私有环境文件内容，未连接生产数据库。未占用 18080。