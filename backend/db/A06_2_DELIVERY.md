# A06-2 PostgreSQL 跑腿履约

2026-12-26，基于 PR #38 合入后的 `origin/main` 4f97d0e。本文描述 PostgreSQL 模式的顾客送达码与 `/deliveries/*` 跑腿履约接口；Mock 的跨店送达语义已与本文一致。未修改顾客端 UI。

## HTTP

以下 `/deliveries/*` 路径相对 `/api/v1`。跑腿使用 A05 Bearer 会话，写请求必须携带 `Idempotency-Key`。同一用户同键同请求重放原业务结果，换路径或参数返回 409。身份、校区和容量均由服务端查询。

|方法和路径|请求与结果|
|---|---|
|GET `/deliveries/available`|可选 `channel`。只列本校区未分配且付款有效的任务，含门店数和单单报价，不含地址、取餐码或送达码。|
|GET `/deliveries/trips`|仅跑腿本人，按会话恢复未完成行程和各店取餐进度，不依赖客户端保存的任务 ID。|
|GET `/deliveries/{id}`|本人任务返回 `tripId` 和 `items`，含 `itemId`、`merchantOrderId`、取送状态。仅 `assigned`、`picked_up`、`delivering` 期间向本人返回地址。其他跑腿无权查看已领任务。|
|POST `/deliveries/{id}/claim`|可选 `tripId`；追加到本人同校区、同频道的 open 行程，省略时新建行程。|
|POST `/deliveries/trips`|`taskIds` 为不重复的任务 ID 数组，可传 `tripId`。两种领取均返回 `tripId`、`channel`、`orderCount`、`rewardFen` 和本次 `taskIds`。|
|POST `/deliveries/{id}/pickup`|逐店提交 `merchantOrderId`、`pickupCode`。只接受已出餐且未取的本任务门店，全部取齐才进入 `picked_up`。|
|POST `/deliveries/{id}/depart`|取齐后进入 `delivering`，同步主单。|
|POST `/deliveries/{id}/items/{itemId}/complete`|提交六位字符串 `deliveryCode`。校验明细归属后，用一次正确核验交付该主订单全部明细；跨店订单也只做一次顾客交付，每店各产生一条明细事件。未取齐或已交付返回 409。|
|POST `/deliveries/{id}/exception`|提交 1–300 字符非空 `reason`，记录审计，任务和行程转 `exception`。原因不进入广播。|
|POST `/orders/{id}/delivery-code/rotate`|仅订单所属顾客。生成新六位码并使旧码立即失效，记录 `delivery.rotate` 审计；成功响应只返回一次明文码。该接口目前仅 PostgreSQL 提供。|
|POST `/admin/deliveries/{id}/resume`|仅管理员。要求任务和行程均为 `exception`、任务属于锁价快照，并提交 1–300 字符原因；恢复为可继续取餐或送达的状态并写 `delivery.resume` 审计。|

## 跑腿员重新登录后的行程恢复

2026-12-26 在 `f4f2d37` 上补充 `GET /api/v1/deliveries/trips`，供 B 组工作台在丢失本地缓存后恢复进度。用新会话的 Bearer 令牌直接查询，无需行程号、任务号、身份参数或幂等键。未登录返回 401，顾客、商家和管理员返回 403。没有本人未完成行程时返回 200，信封内的 `data` 为 `{"items":[]}`。

- `data.items[]` 只列本人本校区的 `open`、`locked`、`exception` 行程。每趟返回 `tripId`、`channel`、`status`、`orderCount`、`rewardFen`、`tasks`。跨两店的一个主订单只计一单。
- PR #39 审计 M-01 修复后，`open` 在同一条只读查询中按未取消任务的 `order_id` 去重计数，再取该频道、该单数下 `pricing_revision` 最高的整趟阶梯价，与首次取餐锁价一致。两单 260 分的热食行程在锁价前全退其中一单，重新登录即可看到一单 150 分。费率更新后，未锁价行程立即展示新报价，GET 不回写行程。
- `locked` 和 `exception` 保留冻结的单数及报酬。锁价后全退某单时，行程进入异常审核，已送达任务保留交付记录。即使所有任务都已取消，仍会返回该异常行程及空的 `tasks`。
- `tasks[]` 返回 `taskId`、`orderId`、`status`、`pickedStores` 和 `pendingStores`。任务也须属于该跑腿员、校区和频道。已取消任务不列出，同趟其他任务未完成时保留已送达任务的状态。
- 门店只返回 `itemId`、`merchantOrderId`、`merchantId`、`merchantName`、`pickupStatus`。已取只列 `picked_up`，待取只列 `pending`。缺餐和取消明细不归入这两组。任务和取餐状态与详情接口共用 OpenAPI 的 `DeliveryTaskStatus` 和 `PickupStatus`。两个数组在共用门店结构上分别以 `const` 限定取餐状态。取完第一店时跨店任务仍为 `assigned`。
- PG 优先匹配此 GET，原同路径 POST 继续负责领取和追加。查询用一条参数化 SELECT 读取同一快照，不读取地址、学生资料、取餐码或送达码，不写入业务表、幂等记录、账本或 outbox。Mock 查询不会触发过期清理。跨进程恢复依赖 PostgreSQL。
- 内存 Mock 在领取、追加和锁价前退款时更新当前报价，锁价前全退所有订单会关闭行程。首次有效取餐冻结报价，此后追加返回 409，退款转异常。正常行程全部送达后关闭。Mock 使用既有测试阶梯，动态费率版本由 PG 验证。

继续履约时，取餐使用待取项的 `merchantOrderId`，送达使用恢复的 `taskId` 和 `itemId`。取餐码由门店提供，送达码由顾客提供。正确送达后，整趟完成即从列表消失。查询不触发结算，仍由既有账本按行程唯一键记应付。

## 送达码与恢复

顾客首次 `POST /api/v1/orders` 成功响应含 `deliveryCode`。数据库只保存按订单 ID 加盐的 SHA-256 摘要，幂等缓存、订单详情、日志、事件和审计均不保存或回显明文码。

首次下单响应丢失时，顾客可调用重生成接口取得新码。重生成成功响应本身若丢失，用同一幂等键重放不会再次返回明文；顾客应以新的幂等键再次重生成。旧码始终立即失效，因此不会出现两个有效码。测试会扫描 `idempotency_keys`、`outbox_events`、`orders` 与 `audit_logs`，确认新明文码未落入这些表。

错码在主订单行锁内计为 `delivery.invalid_code` 审计；同键重放不重复累计。达到 5 次后返回 409 `DELIVERY_CODE_LOCKED`，正确码也不再接受。跑腿应上报异常，管理员处理后，恢复审计中的 `codeReset=true` 开启新计数窗口，顾客再重生成新码。没有自动解锁、赔偿或强制送达。

## 事务、退款与异常闭环

- 复用 A05 事务内重鉴权。取送先获取顾客外键共享锁，与退款保持同序；按主单 ID 排序加锁，再锁目标行程，最后以单条条件更新绑定任务。命中数不足整笔回滚。
- 每趟同校区、同频道，按主单去重，最多 5 单并受 `runners.order_cap` 限制；不同 `tripId` 分别计价。open 行程按当前阶梯报价，首次取餐或上报异常时由 A07 触发器锁定有效任务、费率版本和整趟报酬。锁价后禁止追加。
- 完成判定与锁价使用同一有效任务集合：`delivered` 与锁价前已 `cancelled` 均不阻塞完成。锁价前部分退款时，剩余订单按实际有效单数计价并只入账一次；全部任务在锁价前取消时，open 行程自动关闭且不产生跑腿应付。锁价后退款仍转异常审核。
- 异常恢复只处理原始锁价任务，按原任务已取餐状态恢复为 `assigned` 或 `picked_up`；订单已在配送中时恢复为 `delivering`。所有异常任务逐一恢复后行程回到 `locked`。该操作不覆盖退款结论、不修改冻结费率、不产生补偿，也不强制送达。已取消或已完成任务不可恢复。
- A09 的 0018–0020 触发器随任务、消息和账本版本写入 outbox；事务失败时业务状态、幂等结果和事件一并回滚。

## 迁移与重启验收

`0021_delivery_resume.sql` 保留在仓库。它只替换既有 `price_trip()` 触发器函数，使管理员审计恢复能把异常行程重新置为 `locked`，同时保留原锁价、归属、冻结任务、完成状态及唯一 `runner_payable` 校验；没有建表、加列或修改 0001–0020。

`backend/db/checks/pg_restart.js` 保留为默认不执行的可选验收。只有同时设置 `H404_PG_RESTART_CHECK=1` 和真实的 `H404_PG_RESTART_CMD`，且连接的是独占 `h404_pgtest*` 数据库时才会重启 PostgreSQL。`npm test` 不调用它，避免普通测试误重启共享实例。验收覆盖重启前后任务、错码计数、幂等记录、outbox 和账本。另用独立 schema 在同一次数据库重启前只取完第一店，核对 PostgreSQL 启动时间变化后，复用 `tests/trip_recovery.js` 重启后端、重新登录并从列表恢复配送。

## 边界

**已知限制 L-03**　恢复列表一次返回本人全部未完成行程。长期积累异常行程会增大响应。为避免漏单，本次不分页、不截断。后续需与 B 组确认按完整行程分页、游标和客户端遍历方案。

真实支付、真实结算打款、真实商家做单、自动电话、公网 PROD 和顾客端 UI 接入均保持关闭。异常补偿金额、部分履约责任和强制送达规则未获书面确认，不在此实现。
