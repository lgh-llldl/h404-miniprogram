# A09 PostgreSQL 事件源与 B 组联调

2026-12-26 · 仅隔离环境。先执行 `npm run migrate`。0018 新增投递表、索引及配送任务/明细触发器，0019 在领取时固化行程信息并记录行程异常处理。0020 替换领取快照触发逻辑并补充取货异常。沿用 `outbox_events`、唯一 `dedupe_key` 和发布游标。业务写入与事件共用事务，写事件失败会回滚业务。事务内不访问外部通知服务。

## 事件覆盖

|业务|事件|PG 入口与边界|
|---|---|---|
|订单、会员付款|payment.succeeded、membership.activated、entitlement.updated|支付回调及模拟成功，合并付款共用交易。已成功回调重放不重复拆单|
|异常付款、关闭|payment.exception、order.cancelled|失败、迟到、异流水重复、金额不符等已持久化异常。未付款订单关闭时取消。未通过认证且无业务写入的请求不产生业务事件|
|热食、小卖部|merchant.order_created、merchant.accepted、print.requested、merchant.ready、merchant.rejected|支付拆单、自动或手动接单、出餐及拒单。打印仅为请求|
|超时与配置|merchant.timeout、merchant.accept_paused、merchant.accept_mode_changed|商家超时扫描、暂停与模式变更|
|配送|delivery.task_opened、delivery.claimed、delivery.picked_up、delivery.item_delivered、delivery.completed|出餐流程释放任务。分配、取货、明细送达、任务送达由 SQL 触发器按实际写入状态记录，直接跳至送达不虚构中间领取|
|配送异常|delivery.task_updated|任务异常、配送中、取消、明细异常及行程异常、处理完成。行程级事件仅管理员可见|
|售后|refund.updated、order.cancelled|申请、审核、退款结果。全额退款逐店通知停止制作|
|管理员干预|admin.exception_updated|POST /api/v1/admin/exceptions 的 mark、note、resolve。只含订单 ID、动作和状态|

领取快照沿用 A07 迁移 0008 的计价口径。AFTER ROW 触发器能看到本条 SQL 绑定的全部任务。open 行程按未取消任务的去重订单数和同频道最新费率档计算整趟报酬，锁定后读取行程冻结值。缺少有效档位时沿用 delivery.task_updated。分次扩单只为新增领取写快照，例如先领一单再加两单，三条事件的订单数依次为 1、3、3。历史事件不回填。

PG 现有跑腿查询不包含 A06-2 抢单、取货和送达写接口。测试在隔离 schema 中直接修改配送表。A06-2 应在状态改变时递增 version，沿用触发器，避免再次发同一事件。有行程时领取快照带 tripId、tripOrderCount、rewardFen。无行程分配仅发 delivery.task_updated（assigned）。处于 assigned 时补绑匹配的有效行程才发 delivery.claimed，同一任务和行程只发一次。明细取货 missing 和送达 exception 可同时产生 delivery.task_updated，以 stage 的 pickup、dropoff 区分。当前没有配送超时判定或持久化路径，delivery.timeout 仍为保留事件，普通 exception 不推断为超时。

付款查单金额不符在对账后直接返回错误。payment.exception 对账事件按支付单、异常类型及流水号、金额、币种、结果的规范化摘要去重。原始回执摘要单独保留。管理员专属 refund.exception 按退款尝试 ID 和 code（abnormal、amount_mismatch、failed）去重，携带 refundId、paymentId、关联订单或会员购买单 ID，status 等于 code。重复同步保留对账记录，退款状态未变化也能收到异常。

## 调用顺序

使用 A05 Bearer 凭证和 JSON。以下均为 POST，路径前缀 `/api/v1/events/outbox`，仅 PostgreSQL 模式提供。返回沿用 code、message、data、requestId。

|路径|请求体|成功时的 data|
|---|---|---|
|/claim|{} 或 {"pageSize":20}，1–50|items 数组，每项含 event、attempts、leaseToken、leaseUntil。暂无可领事件时为空|
|/ack|{"eventId":"evt_demo_001","leaseToken":"领取返回的 UUID"}|state 为 acked，另含 attempts、nextAttemptAt|
|/nack|同 ack|state 为 retry 或 dead，另含 attempts、nextAttemptAt|

1. 按 created_at、event_id 选择可见事件，FOR UPDATE SKIP LOCKED 跳过竞争行。并发、退避及权限变化可能改变到达顺序。首次消费覆盖该身份有权读取的历史事件。旧 GET 游标与 SSE 独立，不改变租约。
2. 领取即计一次，租约 30 秒。以数据库时钟为准。处理成功才 ack。B 组应按消费身份与 eventId 持久化去重，并对下游操作使用 dedupeKey。业务操作成功后、ack 前崩溃可能重投，属于至少一次投递。
3. nack 后第 1–4 次分别等待 1、2、4、8 秒。nextAttemptAt 仅 retry 时非空。过期租约在下一次领取时直接换令牌，过期次数计入上限。第 5 次 nack 立即转 dead，第 5 次超时在该身份下次轮询时转 dead。acked、dead 均停止投递。进程重启无需重建内存。死信由 A 组核查 outbox_deliveries 的 consumer、event_id、attempts 及原事件，B 组无直接改库权限。
4. 400 检查参数，401 重新认证，403 检查角色。409 表示无有效租约，包括过期、重复确认、跨身份、任务已失去权限。丢弃旧令牌并重新轮询。网络超时后先核对本地去重记录，勿盲目重复下游操作。

## 范围与字段

|A05 身份|可见范围及消费键|
|---|---|
|merchant|按门店共享进度，仅本店 merchant_id。白名单保留子单、厨房状态、取餐码等，不含姓名、房间、床位、电话和送达码|
|runner|按跑腿员，同校区本人任务或可领取任务。未领取仅开放任务摘要，无地址、电话、床位和送达码。已取消任务不可见|
|admin|按管理员账号，全部事件，包括付款与异常|
|customer、无效或已撤销账号|禁止消费|

claim、ack、nack 均在事务内锁定用户、角色、商家成员或跑腿记录及会话，重新认证后才操作租约。服务端取 role 和 actorId。确认时再次检查事件范围、消费键、令牌和有效期。商家与跑腿的 requestId 由事件 ID 派生，避免回显用户输入。

claim 的 ClaimedEvent 在 v1 上要求 businessType、parentOrderId、subOrderId、status 四字段。合购会员退款按 membershipPurchaseId 回查父订单，直接携带的 orderId 优先，业务类型仍为 membership。event_id、event_type、occurred_at、version 分别对应 eventId、eventType、occurredAt、aggregateVersion。schemaVersion 是格式版本。新增 businessType 取 hot_food、convenience、membership，非订单配置可取聚合类型。parentOrderId 对应父订单，subOrderId 对应商家子单，无对应关系为 null。status 优先取 data.status、kitchenStatus，缺省取事件名后半段，表示发生时的业务状态或动作。投递进度单独存储。data 仍按 A05 裁剪。

联调时分别向两家门店提供 [样例 A](../../docs/contracts/samples/merchant.split.a.json) 和 [样例 B](../../docs/contracts/samples/merchant.split.b.json)。两者共享 ord_split_09，各自只有一个门店的子单。接口定义见 [OpenAPI](../../docs/contracts/openapi.yaml)。
