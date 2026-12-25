# A06-1 商家接单与出餐

仅用于隔离测试。PG 模式通过 pg_orders.js 调用 pg_merchant.js。沿用 0001–0005，未新增表、迁移或正式配置。默认内存 Mock 分支保持独立。

## 接口

以下路径均以 /api/v1 为前缀。A05 根据会话、user_roles 和 merchant_members 确定本店。写操作要求 Idempotency-Key。同一用户、角色和门店下相同请求重放原成功响应，换请求复用键返回 409。重复动作换新键返回 409 ORDER_STATE_CONFLICT。

| 方法及路径 | 权限与数据 |
| --- | --- |
| GET /merchant/settings | 本店查询 merchantId、acceptMode、acceptModeVersion、businessStatus、pauseReason |
| PATCH /merchant/settings/accept-mode | acceptMode 仅 auto 或 manual。商家忽略传入的 merchantId，管理员按 Mock 语义指定 merchantId。返回门店、模式和版本 |
| GET /merchant/orders | 仅本店子单，含厨房状态、接单快照、取餐码和过滤后的商品备注 |
| POST /merchant/orders/{id}/accept | 仅本店，pending → accepted |
| POST /merchant/orders/{id}/reject | 仅本店，pending → rejected，reason 必须是非空字符串 |
| POST /merchant/orders/{id}/ready | 仅本店，accepted 或 preparing → ready |

id 为 merchantOrderId，动作返回 merchantOrderId、kitchenStatus。管理员不能代替门店执行厨房动作。商家响应不包含学生姓名、电话、楼栋、寝室、床位或配送码。沿用 A05 跑腿领取前后的可见性控制。

## 操作与事务

- merchants 默认 auto。切换时锁门店并递增 accept_mode_version。支付释放时读取并保存模式和规则版本。已付款 pending 子单保留原快照，即使切回 auto 仍需人工处理。
- 下单与支付按门店 ID 排序加锁。提交时检查营业状态、商品和 SKU、库存与容量。tracked 库存在预留时已扣除，支付时确认预留，最后一件可受理。自动和人工受理均锁门店并复核产品及 SKU 的 on_sale 状态。capacity_limit 为同店 accepted 和 preparing 子单数上限，NULL 不设上限。出餐释放容量。
- 非 open、停售或售罄、满载分别记为 closed、sold_out、capacity。动态检查只阻止对应门店或商品的新订单，不永久改写营业状态。自动受理失败保留 paid 和 pending，写入 escalation_tasks、历史、审计及暂停事件。恢复前人工接单返回 409。手动模式不自动受理。
- 与退款共用 orders 行锁，随后锁 merchant_orders。仅 paid 且主单为 paid 或 preparing 可执行。任一有效子单开始制作后主单 preparing，无拒单且全部有效子单 ready 后主单 ready。部分拒单后，剩余有效子单均待接单时主单保持 paid，已有接单或出餐时为 preparing，其他门店可继续处理，拒单子单、merchant.rejected 和升级记录标明待协调原因。全部拒单或拒单后仅余取消单时主单为 exception。存在拒单时不开放配送，不自动退款。
- 会员订单 ready 在锁主单前先对顾客行取 FOR KEY SHARE，避免写账本时外键检查与退款反向等待。复用当前事务的 settle 核销该订单尚未核销的泡面预留，账本、事件及出餐状态一起提交或回滚。已出餐后退款不释放已核销额度。
- 全店受理后同一主单只创建一条 delivery_tasks 及每店一条 delivery_items，发送 delivery.task_opened。退款成功后关闭待处理商家提醒和未领取配送任务。
- idempotency_keys、状态、status_history、audit_logs 和 outbox_events 同事务提交。事件沿用 merchant.order_created、merchant.accepted、print.requested、merchant.rejected、merchant.ready、merchant.timeout。受理和模拟打印分别按 merchant.accepted:<mo>:<version>:print 和 print.requested:<mo>:<version>:printer_mock 去重。新增 merchant.accept_paused 和 merchant.accept_mode_changed，详见事件契约。拒单原文仅写子单及历史审计，事件使用固定原因码，避免自由文本泄露个人信息。无外部打印、支付、外呼或结算调用。

## 管理员配置和巡检

由授权管理员通过参数化 SQL 向 business_config 追加版本。参数依次为范围、范围 ID、秒数、递增版本、管理员 ID。global 的 ID 为空字符串，channel 及 merchant 使用对应业务或门店 ID。秒数使用非负整数，NULL 表示该范围停用，0 表示立即到期。无正式默认值。

```sql
INSERT INTO business_config
  (config_key, scope_type, scope_id, value_type, value_int, revision, effective_at, changed_by)
VALUES
  ('merchant_accept_timeout_seconds', $1, $2,
   CASE WHEN $3::bigint IS NULL THEN 'null' ELSE 'int' END, $3, $4, now(), $5);
```

在 PG 服务中调用 await persistence.sweepMerchantAcceptTimeouts()，返回本次新增超时数。调用方负责调度，未启用定时任务。按 merchant、channel、global 顺序选择已生效的最高版本，未配置则跳过。按子单释放时间 created_at 加秒数计算 due_at，当前配置适用于存量待接单。巡检跳过被锁行，下次重查。escalation_tasks.unique_key 按子单和阶段去重，超时只提醒一次，不改变支付状态。接受或拒绝后撤销未处理的暂停和超时提醒。


## 首轮审计修复

- 商家操作及管理员切换模式在事务内依次对 users、user_roles、商家的 merchant_members、sessions 加共享行锁，与管理员审核的顺序一致。等待结束后按数据库实时时钟复核会话、角色、用户和门店，之后才允许幂等重放。先获得锁的有效请求可先完成，后续撤权或换绑等待其提交。
- PG 跑腿轮询和 SSE 按 delivery_items 关联 merchant.ready。仅同校区、当前持有 assigned、picked_up 或 delivering 任务的跑腿可见。data 仅含 merchantOrderId、orderId、merchantId、channel、kitchenStatus。未领取、已取消或其他跑腿均不可见。
- delivery.task_opened 的 quotedRewardFen 和 tripOrderCount 读取订单频道和 pricing_revision 对应的 runner_trip_fee_tiers 单笔档。缺档时报错并回滚，不使用默认金额。
- 顾客和管理员订单查询优先返回未取消任务的 deliveryTaskId、deliveryStatus，仅有取消记录时返回最近取消任务，无任务时均为 null。商家继续使用独立脱敏视图。
- 无新增迁移。回滚时恢复本轮前的服务代码，保留已有任务和事件。历史事件不回填。

## 二轮审计修复与 B 组恢复流程

- 顾客与商家写请求先占用同一用户的幂等键，再锁用户。商家在读取缓存结果前仍须通过事务内权限复核。不同角色复用同一键且请求不同，返回 HTTP 409、IDEMPOTENCY_CONFLICT。
- 检测到过期待付订单时，先回滚本次尝试的临时幂等键，按 SKU ID 顺序锁定整批库存，单独提交清理，再重新执行请求。清理结果独立于后续请求成败。提交订单和支付释放子单都先按门店 ID 锁齐门店，再按 SKU ID 加锁。人工接单只涉及单店，先门店后 SKU。
- PG 尚无抢单接口。B 组获知分配或重连时，应保持增量订阅并读取 GET /deliveries/{taskId} 或 GET /orders/{orderId}。当前任务跑腿在 assigned、picked_up、delivering 阶段可读 readyMerchantOrderIds，数组仅含本任务已出餐子单 ID，无已出餐子单时返回空数组。其他跑腿及未领取列表不返回该字段。
- 领取前发布的 merchant.ready 保留原发布序号，可能早于当前游标。将快照与同一任务的增量事件按 merchantOrderId 合并去重，勿用旧快照覆盖刚收到的出餐事件。读取失败时重试，失去任务权限后清除本地任务状态。无需回退游标。

### 退款停做与商家备注

PG 普通订单退款成功时，对每个尚未取消的子单记录原厨房状态和 cancelled，并由 status_history.event_id 关联该店的 order.cancelled。同一事务还为每个取消的子单写入一条 merchant_order.cancelled 审计，business_id 为子单 ID，before_diff 和 after_diff 记录厨房状态变化，after_diff 另含 refundId，request_id 关联本次请求。审计失败时退款、子单、历史和事件一起回滚。商家通过原 outbox 接口读取本店事件，字段及去重方式见 docs/contracts/events.md。实际停做提示由工作台消费事件后展示。

PG 与内存 Mock 共用备注过滤器。按字素簇做 NFKC 归一化并记录原文位置，使用归一化后的标签、地址值和快照字段匹配，遮盖波浪号等常见分隔符连接的七位以上数字串和快照电话匹配。长数字串可能包括非电话编号。过滤结果仅用于商家视图。
