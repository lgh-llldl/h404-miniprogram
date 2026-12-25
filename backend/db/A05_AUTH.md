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
- GET /orders/{id} 对本人、管理员、已产生该店子单的绑定商家以及本人承接任务的跑腿返回 address 快照。商家只见本店子单。此处按 A05 明确要求开放绑定商家履约信息，与开发准则第 11 节默认商家限制有差异，仅用于隔离验收，正式启用前需确认隐私规则。
- GET /deliveries/available 和 GET /deliveries/{id} 供跑腿和管理员查询。跑腿只见本校区可领或本人任务，未领取时订单和任务只返回任务及订单标识、状态、频道、校区，address 为空。顾客访问可领列表沿用 404。配送写入不在 A05 内。

## 配置与事件

管理员 PATCH /admin/config/{key} 提交 value 和非空 reason。支持安全整数、布尔、字符串和 null。按全局键串行追加 business_config 版本，同事务写入 audit_logs，返回 key、value、audited、reason。首次写入的前值为 {"exists":false}。liveMerchantFulfillment、liveMembershipBilling、livePayment、liveSettlement、autoVoiceCall、productionPublish 只允许 false，其他值返回 403。此接口仅记录配置，不启动外部服务。

轮询 afterEventId 和 SSE Last-Event-ID 按事件 ID 定位发布序号。任务被其他人领取或取消后仍可续读，后续事件按当前权限过滤。未知 ID 沿用原起始行为。
