# H404 Outbox 事件契约（V1.4）

A 组在业务事务内写入 `outbox_events`，提交成功后才允许投递。  
B 组只消费事件，通过 A 组 API 变更业务状态，不直接改核心订单/资金表。  
同一 `eventId` 重复投递必须去重；乱序时按 `aggregateVersion` 与当前业务状态丢弃旧事件。

Schema：`docs/contracts/schemas/event-envelope.schema.json`  
样例：`docs/contracts/samples/`  
Mock 拉取：`GET /api/v1/events/outbox`  
Mock 流：`GET /api/v1/events/stream`（SSE）

## 1. 信封

与准则第 08 节一致，并补充消费去重字段：

```json
{
  "eventId": "evt_demo_001",
  "eventType": "merchant.order_created",
  "schemaVersion": 1,
  "occurredAt": "2026-12-23T10:00:00Z",
  "aggregateType": "merchant_order",
  "aggregateId": "mo_demo_001",
  "aggregateVersion": 3,
  "merchantId": "mer_demo_001",
  "requestId": "req_demo_001",
  "dedupeKey": "merchant.order_created:mo_demo_001:3:workbench",
  "data": { "channel": "hot_food", "ruleVersion": 2 }
}
```

| 字段 | 说明 |
| --- | --- |
| `eventId` | 全局唯一，消费者主去重键之一 |
| `eventType` | 小写点分领域事件名 |
| `schemaVersion` | 当前为 `1` |
| `occurredAt` | ISO 8601 UTC |
| `aggregateType` / `aggregateId` / `aggregateVersion` | 聚合根与版本，用于防乱序覆盖 |
| `merchantId` | 门店相关事件必填，否则省略 |
| `requestId` | 贯穿 API / DB / Worker |
| `dedupeKey` | `eventType + aggregateId + aggregateVersion + purpose` |
| `data` | 最小必要字段与引用，不含完整手机号、寝室、支付凭证、送达码 |

B 组作业去重键建议：`eventId + channel + recipientRef + purpose`。

## 2. 核心事件

| eventType | 聚合 | B 组动作 | 顾客可见 |
| --- | --- | --- | --- |
| `payment.succeeded` | order / membership_purchase | 管理员每单立即通知 | 更新订单/会员 |
| `merchant.order_created` | merchant_order | 商家工作台；进入接单，不等待成团 | 否 |
| `merchant.accepted` | merchant_order | 排本店模拟小票；开放配送领取 | 进度 |
| `merchant.rejected` | merchant_order | 通知管理员 | 进度 |
| `merchant.ready` | merchant_order | 已领取任务的跑腿 | 进度 |
| `merchant.timeout` | merchant_order | 值班催促 / 升级管理员 | 否 |
| `merchant.accept_paused` | merchant_order | 门店及管理员协调，reason 为 closed、sold_out 或 capacity | 否 |
| `merchant.accept_mode_changed` | merchant | 工作台刷新 merchantId、acceptMode、acceptModeVersion | 否 |
| `delivery.task_opened` | delivery_task | 跑腿可领取列表 | 否 |
| `delivery.claimed` | delivery_task | 后台、相关商家、顾客进度 | 是 |
| `delivery.picked_up` | delivery_task | 顾客进度 | 是 |
| `delivery.item_delivered` | delivery_item | 顾客送达订阅消息 | 是 |
| `delivery.completed` | delivery_task | 触发结算检查（只记账） | 是 |
| `delivery.timeout` | delivery_task | 跑腿催促 / 管理员 | 否 |
| `delivery.task_updated` | delivery_task | 内部批送变更；不重复打印 | 否 |
| `membership.activated` | membership | 管理员立即通知；用户权益 | 是 |
| `entitlement.updated` | membership | 仅后台可查普通额度变化 | 用户本人 |
| `order.cancelled` | order | 顾客、管理员、受影响商家/跑腿 | 是 |
| `refund.updated` | refund | 对应顾客与管理员 | 是 |
| `print.requested` | merchant_order | 模拟打印队列；接单成功后一次 | 否 |
| `print.failed` | merchant_order | 管理员及门店 | 否 |
| `notification.failed` | notification_job | 管理员 / 运维 | 否 |

会员购买单不产生厨房票，不创建配送任务。

## 3. payload 最小字段

### `payment.succeeded`

`orderId` 或 `membershipPurchaseId`、`channel`（`hot_food`/`convenience`）、`payChannel`（`wechat_mock`/`alipay_mock`）、`amountFen`、`mock=true`

### `merchant.order_created` / `merchant.accepted` / `merchant.ready`

PG 跑腿端按当前任务归属过滤 `merchant.ready`，分配不会重发旧事件。分配后和重连时读取 `GET /deliveries/{taskId}` 的 `readyMerchantOrderIds`，与游标增量按子单 ID 合并去重。详见 [A06-1 恢复流程](../../backend/db/A06_1_MERCHANT.md)。

`merchantOrderId`、`orderId`、`merchantId`、`channel`、`kitchenStatus`、`acceptMode`、`pickupCode`（仅商家/内部）、`ruleVersion`

### `delivery.task_opened`

必填字段为 `taskId`、`orderId`、`channel`、`campusId`、`merchantCount`、`quotedRewardFen`、`tripOrderCount`。任务开放时按单单档报价，`tripOrderCount` 为 1，`quotedRewardFen` 单位为分。

当前 PG 和 Mock 均不发送可选的 `buildingHint`（仅限楼栋）。未领取事件不得包含寝室号、床位、手机号、送达码。

### `delivery.claimed`

v1 必填字段为 `taskId`、`orderId`、`channel`、`runnerId`、`tripId`、`tripOrderCount`、`rewardFen`。PG 还发送可选的 `status`（`assigned`）。

`tripOrderCount` 是领取时的行程订单数，`rewardFen` 是该次领取时整趟行程的报酬（分）。同一批送的多条领取事件不能累加报酬。后续扩单不改写此前的领取事件。

### `membership.activated`

`membershipId`、`userId`、`channel`、`startAt`、`expiresAt`、`priceFen=399`、`mock=true`

### `entitlement.updated`

`membershipId`、`userId`、`remainingFreeUses`、`action`

## 4. 可靠性

- 业务与 outbox 同事务提交
- 消费者按 `eventId` 去重，按 `aggregateVersion` 防回退
- 打印成功不等于制作开始；通知成功不等于订单完成
- 当前全部通知、打印、电话均为 Mock，禁止真实外呼与真实支付回调入账

## 5. 双月卡增量（1.4.1，2026-12-24）

- 合并交易只有一条 payment.succeeded，携带 paymentId、orderId、membershipPurchaseId、goodsTotalFen、passFen 和两项之和 amountFen。独立开卡不生成商品子单。membership.activated 附加 passId、membershipPurchaseId、paymentId。管理员按 eventId 去重后分别通知付款及开通。
- entitlement.updated 按周期递增版本。grant 发放、reserve 预留、consume 服务完成、release 释放未冲泡份数，apply 记录配送与门槛减免，expire 和 revoke 关闭周期。remainingFreeUses 不含预留数。
- payment.exception 仅管理员可见，data.code 记录验签、金额或订单错误。refund.updated 的 paymentId 关联原交易，amountFen 为本次退款分项，pending_review 须人工核对。
- Mock 的 outbox 与 SSE 同样过滤收件权限。商家只见本店子单事件，跑腿仅见可领取和本人任务事件。真实通知、制作与打印保持关闭。

### PG 退款停做通知

订单退款成功时，每个转为 cancelled 的商家子单在同一事务写入一条 `order.cancelled`。聚合为主订单，使用退款后的订单版本。信封按 merchantId 隔离，data 包含 orderId、merchantOrderId、merchantId 和 kitchenStatus（cancelled）。工作台按 eventId 或 dedupeKey 去重，按 merchantOrderId 定位已有小票并提示停做。跨店事件共享订单版本，不能仅按主订单和版本去重。原 refund.updated 保留。

### A09 PostgreSQL 消费

B 组可通过 POST /api/v1/events/outbox/claim、/ack、/nack 独立消费，详见 [租约、重试和权限](../../backend/db/A09_OUTBOX.md)。claim 在 v1 事件上增加 businessType、parentOrderId、subOrderId、status。跨店示例见 merchant.split.a.json 与 merchant.split.b.json。admin.exception_updated 为管理员专属。无行程分配发 delivery.task_updated（assigned），补绑有效行程后按任务与行程发一次完整 delivery.claimed。明细异常在 delivery.task_updated 中用 stage 区分 pickup、dropoff。新增管理员事件 refund.exception，按 refundId 和 code 去重，code 可为 abnormal、amount_mismatch、failed。
