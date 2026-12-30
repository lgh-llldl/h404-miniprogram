# A05 身份和权限接口

仅限隔离环境。服务端设置 H404_DB_MODE=postgres、DATABASE_URL，运行 npm run migrate 后启动 backend/mock/server.js。所有路径相对 /api/v1，沿用现有响应信封，以下字段指 data。使用 Authorization: Bearer <token>。凭证失效返回 401，越权返回 403。未启用的 PG 路由返回 404，包括配送状态变更。内存模式沿用原契约。

## 登录与主体

- POST /auth/wechat 提交 code。H404_WECHAT_LOGIN_MODE 默认 mock，customer 对应 usr_customer_demo，其余非空测试码各自持久化。相同 app_id、openid 由事务锁和唯一约束保证唯一。首次创建 users、user_wechat_identities 和顾客 user_roles。返回 token、role、userId、addressId（无地址时为空）、mock 及主体字段。
- wechat 模式只从服务端 H404_WECHAT_APP_ID、H404_WECHAT_APP_SECRET 读取配置。缺少配置返回 503，拒绝演示凭证。预留 code2session 适配器未做真实联调。严禁在共享环境使用演示凭证或测试码。
- POST /auth/workbench 使用本人登录凭证，提交 role，可传 actorId 校验身份。仅在隔离测试中同时使用 mock 模式与 H404_MOCK_FIXTURES=1 时兼容无凭证的固定演示角色，例如 admin 和 adm_demo，需对应预置会话与数据库授权均有效。不能匿名切换至申请人账号。旧 mock token 作为独立测试会话初始化，有效期 30 天，重启不续期。新会话使用 32 字节随机数，有效期 8 小时。以上为隔离测试参数。
- GET /auth/me 返回 userId（主体）、actorId（顾客或管理员为用户，商家为门店，跑腿为配送员）、roleId、role、campusId、merchantId、runnerId、permissionScope、active、validFrom、expiresAt。权限范围为 own、operate/manage、delivery 或 all。当前单校区测试默认 campus_demo。expiresAt 表示角色截止时间，空表示无截止时间。
- POST /auth/logout 撤销当前会话。sessions 保存 token_hash、角色、时间、auth_mode、app_id 和 fixture 标记。模式和 H404_WECHAT_APP_ID 必须与签发时一致，mock 未配置应用时使用 mock。每次鉴权检查会话、用户、角色有效窗口和 merchant_members 或 runners；PG 故障直接报错。SSE 每轮重新鉴权。

H404_MOCK_FIXTURES 默认关闭。PG 默认不预置特权演示会话，静态管理员、商家和跑腿令牌以及由演示会话派生的令牌均返回 401。匿名工作台登录返回 401。mock-customer-usr_customer_demo 和 mock 测试码仍可用于顾客登录。顾客取得有效授权后才能登录对应工作台，缺少授权返回 403。签发与审批均先锁用户再锁角色，签发前重新检查来源会话。测试开关只在隔离测试进程中启用。

## 申请与审批

- 顾客 POST /auth/role-applications 提交 role（merchant 或 runner）。GET /admin/role-applications 返回 items，申请字段含 id、user_id、role、status、role_id、created_at。
- 管理员 POST /admin/role-applications/{id}/approve 或 /reject。均需 reason。批准商家传 merchantId，跑腿传 campusId，必须存在。可选 validFrom、expiresAt 使用 ISO 时间。返回 roleId。审批后顾客用自己的凭证登录工作台。
- 管理员 POST /admin/roles/{roleId}/binding 传 merchantId、reason 换店。POST /admin/roles/{roleId}/disable 或 /revoke 传 reason 停用。当前流程每个主体同类工作台角色使用一个绑定。变更撤销原角色会话，换店后以顾客凭证重新登录。
- 审批、授权、停用、换店及退款审批与 audit_logs 同事务，记录操作者、目标、动作、时间、原因（summary）、请求 ID 和前后摘要。批准及其授权合并为一条审计记录。

## 地址与履约信息

- GET /addresses 返回 items。POST /addresses 传 buildingId（演示 building_demo_001）、roomNo（3–4 位数字字符串）、bedLabel、contactName、contactPhone（7–15 位数字字符串）、可选 isDefault。返回 addressId 等字段。GET、PUT、PATCH、DELETE /addresses/{id} 查询、更新或归档。POST /addresses/{id}/default 仅切换默认标志，忽略其他字段，该子路径拒绝其他方法。同一用户最多一个有效默认地址。
- 报价和提交订单均核对地址有效性和所有者。0005_auth 为历史订单按迁移时地址回填 orders.address_snapshot；标记 snapshotSource=migration_backfill，此前已丢失的信息无法还原。新订单由触发器写入快照并限制修改，标记 snapshotSource=order_created。所有获准读取快照的接口均在 address 中返回该字段。联系人及电话以明文保存在隔离库，仅使用虚构数据。
- GET /orders/{id} 向订单本人和授权管理员返回完整地址及联系方式。现有 audit_logs 记录审批和配置等写操作，尚无管理员订单读取审计，后续应记录操作者、目标、时间和请求 ID，避免复制地址原文。
- 商家 GET /merchant/orders 和 GET /orders/{id} 只返回绑定门店子单、商品、数量、备注 remark、取餐码和厨房状态等信息。其他门店访问详情返回 403。轮询与 SSE 仅返回本店事件，PG 按字段白名单输出。商家接口不提供宿舍楼、房间、床位、学生姓名和电话。
- 跑腿 GET /deliveries/available、GET /deliveries/{id} 和 GET /orders/{id} 仅可访问本校区可领任务或本人任务。未领取时省略 address，轮询和 SSE 的可领事件也省略 buildingHint。领取后仅承接人可从任务和订单详情读取地址及联系方式，其他跑腿返回 403。管理员保留完整访问权限。顾客访问可领列表沿用 404。配送写入不在 A05 内。

## 配置与事件

管理员 PATCH /admin/config/{key} 提交 value 和非空 reason。支持安全整数、布尔、字符串和 null。按全局键串行追加 business_config 版本，同事务写入 audit_logs，返回 key、value、audited、reason。首次写入的前值为 {"exists":false}。liveMerchantFulfillment、liveMembershipBilling、livePayment、liveSettlement、autoVoiceCall、productionPublish 只允许 false，其他值返回 403。此接口仅记录配置，不启动外部服务。

轮询 afterEventId 和 SSE Last-Event-ID 按事件 ID 定位发布序号。任务被其他人领取或取消后仍可续读，后续事件按当前权限过滤。未知 ID 沿用原起始行为。

### 备注与事件隐私边界

- 下单可省略 remark。传入时须为字符串，最多 500 个 UTF-16 代码单元，否则返回 400 VALIDATION_ERROR。顾客本人和管理员可在订单商品中查看原文。
- 商家列表和详情将连续至少 7 位数字（可夹空白或半角短横线）以及订单地址快照中的房号、床位、联系人、电话和楼栋 ID 替换为 `***`，保留其余备餐说明。PG 用快照的楼栋 ID 查当前楼名，Mock 使用下单时的演示地址。商家事件不传备注。
- 精确匹配可能误遮与房号等相同的备餐数字，也无法识别任意别名、谐音、楼栋旧名、其他人的姓名或刻意变形的联系方式。请勿在备注中填写个人信息。
- 服务端为每个 HTTP 请求生成 requestId，忽略客户端 X-Request-ID。PG 对商家和跑腿还使用基于事件 ID 的替代值，避免轮询和 SSE 暴露历史事件的请求头。跨端核对事件使用 eventId。
- 退款审批审计记录同一事务内审批后的数据库状态。渠道后续异步结果不回写该审批记录。
