# A04 支付预接入 · 2026-12-25

本版仅供隔离测试。沿用 0001–0004，数据库仍限定 mock=true 和 wechat_mock、alipay_mock。无新迁移、外部请求、真实凭据或新增 HTTP 路由。回退应用代码即可恢复原逻辑，保留历史对账数据。

## 使用边界

- payment/index.js 的 createAdapter() 读取服务端 H404_PAYMENT_PROVIDER，缺省 mock，可选 wechat_v3、alipay，其他值拒绝。describeConfig() 只返回 provider、liveRequested、transportInjected。测试可注入 env、db、transport。HTTP 服务及默认 PG 构造只接受 mock。隔离测试可显式调用 createOrderPersistence({ db, adapter }) 注入离线适配器。
- 通用操作为 prepay、verifyCallback、queryOrder、closeOrder、refund 和 reconcile。前五项均异步调用。paymentInput 将 PG 行映射为 paymentId、paymentNo、amountFen、channel、channelTradeNo 等字段。mock 复用 commerce 的 HMAC 和五分钟窗口。H404_MOCK_SIGNING_KEY 未配置时进程重启会使旧签名失效。模拟成功入口只供隔离环境使用。
- 微信服务端配置统一使用 H404_WECHATPAY_ 前缀，后缀为 MCH_ID、APP_ID、NOTIFY_URL（HTTPS）、MCH_SERIAL_NO、API_V3_KEY（32 字节）、PRIVATE_KEY_PATH（RSA 私钥）、PLATFORM_CERT_PATH（平台证书或公钥 PEM）。裸公钥还需 PLATFORM_SERIAL_NO。密钥至少 2048 位。仅选择微信时读取。禁止记录配置、请求头、支付参数、原始通知和解密明文。
- 微信 builders 提供 prepay、queryOrder、closeOrder、refund、queryRefund。参数包括 paymentNo、amountFen，预支付还用 description 和服务端绑定的 openid，退款用 refundNo、refundFen。paymentParams 生成小程序 RSA 调起参数。注入传输接收 method、path、headers、body，返回 status、headers、原始 UTF-8 字符串 body。仅 H404_LIVE_PAYMENT_ENABLED=1、feature_gates.live_payment 为真且注入传输时才可能调用。现有 CHECK 禁止打开该开关。适配器限制单次传输为 10 秒，注入传输须响应第二参数中的 AbortSignal（signal）以中止请求，超时、通信错误和非 2xx 分别映射 PROVIDER_TIMEOUT、PROVIDER_NETWORK_ERROR 和 PROVIDER_REJECTED。
- verifyResponse 验证平台序列号、五分钟时间窗及 RSA-SHA256。verifyCallback(raw, expected) 额外执行 AES-256-GCM 解密、商户及应用核对，并可按 expected.paymentNo、expected.amountFen 比对。仅处理支付通知。验签结果不会触发真实履约。正式接入还需凭据轮换、退款通知映射和自动查单调度、渠道账单与授权联调。
- alipay 只预留独立服务端接口，检查 H404_ALIPAY_APP_ID 后仍拒绝调用。支付请求明确指定 clientContext 或 X-Client-Context 为 wechat_miniprogram 时拒绝支付宝和 redirectUrl、cashierUrl，返回 ALIPAY_NOT_ALLOWED_IN_WECHAT_MINIPROGRAM。未指定上下文保留 alipay_mock。

## PG 生命周期

现有 /api/v1 下的 orders/{id}/pay 和 membership/purchases/{id}/pay 创建意图。合购从商品订单发起。mock/payments/{id}/{succeed|fail|cancel|pending} 和 webhooks/wechatpay 沿用原状态机。金额异常提交对账记录后报错，迟到成功及异流水重复成功沿用待退款流程。原订单或会员的 refund 路径按原渠道和分项全额退款，忽略客户端 refundFen 和 amountFen，取消和退款重试沿用原退款单。需审核时经 admin/refunds/{id}/approve 完成。支付行锁下复核已退总额，成功退款与退款对账同事务写入。

createOrderPersistence 返回的内部操作仅供受信服务调用。

- queryOrder(paymentId, signedReceipt?) 默认读取 PG 模拟状态，可传独立签名回执模拟主动补单。返回对账时的 result 和处理后 status。非 pending 回执复用 callback。
- closeOrder(paymentId) 复用取消回调释放库存及权益。
- reconcile(id, report, isRefund=false) 比较单条标准化渠道记录的 amountFen、channel、status 和支付 channelTradeNo。返回 matched、amount_mismatch、pending（状态或渠道流水有差异）、missing_provider 或 missing_local。缺渠道记录入库为 pending。缺本地记录因外键限制只报告。该操作不调整资金。当前无独立渠道账单下载或定时任务。

## 首轮审计修复

- 微信离线场景保留 wechat_mock 和 mock=true，以 WXTEST 前缀区分支付单。默认 mock 适配器不得确认这类回执。受信测试调用 preparePayment 时提供 description，响应包含 wx.requestPayment 调起字段。HTTP 没有微信真实支付入口。
- 微信 callback 接收 { headers, body }，body 必须是未经重新序列化的原始字符串。验签解密后按 out_trade_no 查找支付单，在原 PG 事务内核对金额。首次成功写入 transaction_id，重复、迟到、合购与模拟支付共用状态机。查单使用已验签响应，关单要求签名有效的空体 204。
- 三个提供方共用 guardRefund。已成功和渠道处理中金额计入累计上限。微信退款核对原支付单号、商户退款单号、退款金额、渠道退款流水和状态。SUCCESS 且对账一致才完成退款。PROCESSING 保留 refund_pending，CLOSED 写 failed，ABNORMAL 保持 refund_pending 并记审计日志。失败及处理中都不会执行成功退款的权益撤销。
- 退款对账要求 paymentNo、refundNo、channelRefundNo、amountFen、channel 和 status。微信普通、异常及后继退款还必须提供 channelTradeNo，Mock 兼容不带该字段的旧报告，不以该字段判定匹配。首次以验签后的响应绑定渠道退款流水，以后必须与已存值相同。独立 reconcile() 对退款金额差异写 amount_mismatch。微信退款 POST 和 GET 实际响应金额不符时，适配器在入账前抛出 PROVIDER_REFUND_MISMATCH，保持冻结，不自动写退款对账行。受 CHECK 限制，渠道、状态或流水不一致时支付对账写 pending，退款对账写 failed。退款处理中写 pending，渠道失败写 failed。缺失记录规则同支付对账。

## 第二轮修复与恢复流程

- 微信预支付按登录用户和配置的 APP_ID 查询 user_wechat_identities，必须仅有一条有效绑定。请求无需 openid，传入时必须一致。忽略请求 notifyUrl，只使用 H404_WECHATPAY_NOTIFY_URL。先提交 pending 支付与幂等键，再调用渠道，最后单独提交响应。超时可用原键和相同请求重试或按支付 ID 查单，沿用 payment_no。验签、应用、商户及单号核验通过后，零金额或金额不符先提交 amount_mismatch 再报错。
- 微信自动退款或人工审批先在支付锁下校验累计上限，提交 refund_pending、业务冻结和事件后再发起退款。未审批的 pending 不调用渠道。相同申请或审批重放返回当前状态。原交易下 succeeded 和 refund_pending 都占用额度。禁止从外层 DAL 事务调用微信支付、退款或查询。
- 普通微信退款只用 payments.channel_trade_no 作为 transaction_id。缺失时进入 pending_review 并记录 refund.missing_trade，补齐并核实前审批也不能发送。普通和异常退款的 POST 与 GET 均校验交易号和商户支付单号。
- 每次退款 POST 前以条件更新递增 refunds.version 并用 clock_timestamp() 写入 updated_at，独立提交。服务端 H404_WECHATPAY_REFUND_LEASE_MS 默认 60000 毫秒，必须为大于 15000 且不超过 2147483647 的整数，各实例使用相同配置。领取 SQL 发起前启动 15 秒总期限，覆盖领取、签名、live_payment 查询、发送前复核与传输。实际调用传输前按退款号复查领取版本、refund_pending、渠道退款号为空，按数据库时钟计算剩余租期并保守扣除复核往返时间。剩余租期和总期限余额均须超过 10 秒传输上限加 500 毫秒余量，否则不发送。超时后迟到的数据库结果不能触发 POST。自动及异常初始版本 1，审核通过时从 1 变为 2，领取后再加 1。领取表示可能已发送。受信服务调用 syncRefund(refundId) 按原 refund_no 恢复。首次异常领取直接发送，其余恢复先查询。已领取的退款在租期内可查询并处理渠道结果，但不可重发。接管必须在查询前和条件更新时均按数据库时间确认租期已过。仅验签通过的 HTTP 404 且 code 为 RESOURCE_NOT_EXISTS、尚无 channel_refund_no、仍为 refund_pending 且版本未变时，允许领取并以原号重发，依赖渠道 out_refund_no 幂等。超时、网络错误、5xx、其他拒绝、验签失败或本地写入失败保持冻结，禁止换号。无后台定时任务。
- 发起和查询共用验签与结果处理。PROCESSING 继续冻结。ABNORMAL 写 refund.abnormal 等待人工核查。SUCCESS 在一个事务内完成退款、业务状态、适用的权益流水与事件，终态重放无副作用。仅经核验的 CLOSED 释放该笔占用，恢复 paid 及原会员状态，保留失败记录。再次申请须用新幂等键，重新审核并生成新 refund_no，每次尝试只使用一个号码。

## 第三轮修复与受信调用入口

- 微信迟到、异流水重复成功的回调先提交异常对账、refund_pending 和 refund.updated。refunds.payment_id 指向原支付，退款 ID 为 `exc:<payment_reconciliations.id>[:重试摘要]`，第二段定位实际收款的 channel_trade_no。Mock 双渠道保留原 rf_ 退款 ID，内部 refund_no 使用 `exc:<payment_reconciliations.id>`，同样关联原支付。普通退款额度、查重和会员历史排除两种异常标记。
- Mock 首次异常响应为 refund_pending。syncRefund 按异常流水在退款行锁内本地执行，完成后重复调用或回调返回实际退款 ID 和状态，不改变原单或会员。旧版空关联待退款需先重放有效签名回调，匹配原退款 ID、退款号、渠道及金额后补关联，不批量改写历史。
- 回调提交后，受信服务取返回值或事件中的 refundId 调用 `syncRefund(refundId)`。首次以 version=1 条件更新并提交领取，事务外按 transaction_id 和实际收款全额发起退款。此后按上述原号恢复策略处理。验签后同时核对 transaction_id、out_trade_no、退款号和金额。重复异常回调沿失败记录查找后继，返回最新退款 ID 和状态。缺少原退款时报 REFUND_INCONSISTENT。没有自动轮询。
- 单独事务锁定退款处理结果。PROCESSING 保持处理中，ABNORMAL 写审计待人工核查，SUCCESS 仅一次写成功对账、审计和事件，CLOSED 留存失败记录。补偿不改变业务支付状态、履约和权益。仅确认 CLOSED 后可由受信服务调用 `retryExceptionRefund(失败退款ID)`，从前一次 ID 确定性派生唯一后继及新退款号，重复调用复用后继。未知结果禁止换号。
- 微信预支付用未完成幂等记录的 response_code 保存 60 秒领取期限及随机令牌。提交后以同样的 15 秒上限约束发送，开关检查后、传输前重新锁定用户、业务单及支付单，复核可支付状态、关联、金额、令牌和剩余时间。事务提交后才发送，仍保留返回时复核。同键并发返回 PAYMENT_PENDING，调用失败释放令牌，进程退出后可超时接管。返回时核对令牌，按用户、业务单、支付单重新加锁，复核时效、状态、关联与金额。状态变化返回 ORDER_STATE_CONFLICT。微信已存响应重放也检查可支付状态。持久化入口仅允许 mock 和 wechat_v3，支付宝等其他适配器直接返回 ORDER_STATE_CONFLICT。共享幂等缓存返回支付或退款数据前检查原支付，WXTEST 前缀仅允许 wechat_v3 且渠道必须是 wechat_mock，其余支付仅允许 mock，跨模式返回 ORDER_STATE_CONFLICT（409）。退款重放、终态读取和独立对账同样校验适配器。
- 普通退款 CLOSED 时按数据库时钟判断会员是否过期，同步购买单并沿用 expiry 操作键清零剩余额度。购买历史仅取非失败优先、创建时间及 ID 降序的首条业务退款，审计保留全部尝试。

### 微信退款对账

微信普通、异常及后继退款对账必须提供 channelTradeNo，Mock 允许省略且不比较该字段。退款 POST 和 GET 将 transaction_id 保留为 channelTradeNo。独立对账及结果入账使用相同的原交易校验。普通退款取 payments.channel_trade_no，异常退款及后继按异常标记中的核对记录 ID、支付 ID、渠道、金额和 late/duplicate 结果查 payment_reconciliations.channel_trade_no。微信任一侧流水缺失或不一致均不可 matched。独立对账不改变权益和资金状态。

## 过期清理与请求失败

预支付、报价、下单、会员及售后操作和支付回调在用户锁内检查过期。检查结束后如业务校验返回 4xx，回滚请求保存点，撤销本次新增的幂等键及业务写入，保留原有幂等记录。外层事务重新加锁，仅执行过期清理，提交后抛出原错误。过期首次预支付和同键重试均返回 HTTP 409、ORDER_STATE_CONFLICT、订单不可支付。数据库故障仍整体回滚。
