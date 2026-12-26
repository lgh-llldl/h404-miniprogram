# A06-2 PostgreSQL 跑腿履约

2026-12-26，基于 PR #38 的 4f97d0e。A10、A11 原报告中配送写请求返回 404 的结论只适用于当时的版本。新回归见 [测试报告](A06_2_TEST_REPORT.md)。

## HTTP

以下路径相对 /api/v1/deliveries。跑腿使用 A05 Bearer 会话，写请求必须携带 Idempotency-Key。同一用户同键同请求重放原业务结果，换路径或参数返回 409。身份、校区和容量均由服务端查询。

|方法和路径|请求与结果|
|---|---|
|GET /available|可选 channel。只列本校区未分配且付款有效的任务，含门店数和单单报价，不含地址、取餐码或送达码。|
|GET /{id}|本人任务返回 tripId 和 items，含 itemId、merchantOrderId、取送状态。仅 assigned、picked_up、delivering 期间向本人返回地址。其他跑腿无权查看已领任务。|
|POST /{id}/claim|可传 tripId 追加，省略则新建行程。|
|POST /trips|taskIds 为不重复的任务 ID 数组，可传 tripId。两种领取均返回 tripId、channel、orderCount、rewardFen 和本次 taskIds。|
|POST /{id}/pickup|逐店提交 merchantOrderId、pickupCode。只接受已出餐且未取的本任务门店，全部取齐才进入 picked_up。|
|POST /{id}/depart|取齐后进入 delivering，同步主单。|
|POST /{id}/items/{itemId}/complete|提交字符串 deliveryCode。兼容直接从 picked_up 核验，自动记录配送中。校验明细归属后一次交付该主单全部明细，每店产生一条明细事件。|
|POST /{id}/exception|提交 1–300 字符非空 reason，记录审计，任务和行程转 exception。原因不进入广播。|

顾客首次 POST /api/v1/orders 成功响应含六位 deliveryCode。沿用 A02 的按订单加盐摘要，幂等缓存、详情、日志和事件不保存或回显明文码。顾客需保留首次响应，既有订单和丢失首次响应的订单暂无补发接口。未修改顾客 UI。

隔离测试采用每主单最多 5 次错码的安全阈值。错码返回 400 DELIVERY_CODE_INVALID，在主单锁内记录 audit_logs，重复同键不累加。耗尽后即使正确也返回 409 DELIVERY_CODE_LOCKED，可上报异常。成功后换键重放返回 409。没有自动解锁、赔偿或强制送达。

## 事务与恢复

- 复用 A05 事务内重鉴权。取送先获取顾客外键共享锁，与退款保持同序。按主单 ID 排序加锁，再锁目标行程，单条条件更新批量绑定任务。命中数不足整笔回滚。每趟同校区同频道，按主单去重，最多 5 单并受 runners.order_cap 限制。不同 tripId 分别计价。
- open 行程按当前阶梯报价，首次取餐或上报异常时由 A07 触发器锁定有效任务、费率版本和整趟报酬。锁定后禁止追加。只在最后一个主单交付后完成正常行程，由既有唯一结算键记录 runner_payable。A09 的 0018–0020 触发器随版本更新写 outbox，失败则业务和幂等结果一并回滚。
- 退款共用主单锁。refund_pending 冻结操作，部分退款沿用 A07 允许履约，累计全退取消未完成任务，锁价后转行程异常。异常行程其余有效任务仍可交付。异常任务需人工协调，现有 A07 裁决要求所有任务已送达或已取消。未新增异常改单、补偿或实付规则。
- 无迁移。回退应用前应先暂停新领取并核对未完行程和应付，保留既有审计、事件及账本。真实支付、结算、商家做单、自动电话和生产发布均保持关闭。
