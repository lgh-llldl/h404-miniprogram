# A08 管理接口（PostgreSQL）

仅在 PostgreSQL 模式加载。路径前缀为 `/api/v1/admin`。A05 Bearer 会话必须对应有效的管理员角色和用户。缺失、注销、停用返回 401，其他角色返回 403。写入需要非空 reason 和 Idempotency-Key（建议 UUID，新增写接口至少 8 字符）。同一用户、角色、请求与键重试返回已存响应，换请求复用键返回 409。事务内重新鉴权，业务变更、audit_logs 与幂等响应一起提交。审计记录操作者、时间、原因、业务 ID、前后值和请求 ID。

## 接口

以下资源支持 GET 列表及 POST 修改，字段详见 OpenAPI。

| 资源 | 写入语义 |
| --- | --- |
| products | create=true 新建商品和唯一 SKU，默认下架。必填 productId、skuId、name、categoryId、categoryName、merchantId、channel、priceFen、inventory。编辑按 skuId，status 取 on_sale 或 off_sale。规格、库存、价格和上下架按 SKU，分类、图片、名称和同频道门店绑定属于商品，影响其全部规格。库存是当前可售数量。 |
| merchants | id 为门店 ID。name、businessStatus、capacity、businessHours、acceptMode 可分次提交。营业时间为上海时间同日单段 [开始,结束)，两端 HH:mm，开始早于结束，null 清空。产能为正整数或 null。auto/manual 变化递增模式版本并发出 A06 事件。原 PATCH /api/v1/merchant/settings/accept-mode 管理员也须提供原因。 |
| staff | id 为 A05 商家角色 ID。merchantId 换绑，enabled 启停，unbind=true 解除并停用。换绑或停用撤销旧会话。首次授权走 A05 审核。 |
| runners | id 使用列表中的 role_id。enabled 启停，orderCap 为 1–5，默认 5。A07 锁定行程时按实际订单数检查上限并保留同频道校验。 |
| pricing | GET 传 channel，单条 SQL 从同一快照返回 current 和按修订号降序的 history。定时版本尚未生效时，current.revision 可低于 history[0].revision，写入使用后者。POST 规则见下。 |
| exceptions | id 为订单 ID。mark 标记、note 记录协调备注、resolve 解决已打开的异常。admin_cases 只保存当前标记和最近说明，完整过程查审计。不改变履约、支付、退款、价格及结算状态。 |

只读 GET orders、payments、refunds、memberships、membership/purchases、deliveries、exceptions 用于平台查询。新增列表不返回电话、寝室、地址快照和取餐码。GET audit 查询 admin.* 操作。审核和财务沿用各自的 audit_logs 动作名称。

入驻沿用 GET role-applications 和 POST role-applications/{id}/approve 或 reject，跑腿批准传 campusId，商家批准传 merchantId，均须 reason。POST finance/rates 使用 channel、expectedRevision 和五档正整数分 rates，GET finance/ledger 与 finance/sheets 查账。费率另按 A07 立即追加修订，已锁定行程不重算。

## 频道配置与快照

示例仅用于隔离测试，POST pricing 请求如下。

```json
{"channel":"convenience","expectedRevision":1,"changes":{"etaMinutes":20,"timeoutMinutes":8,"phoneMinutes":12},"reason":"隔离测试"}
```

按频道加事务锁。expectedRevision 对应 history 首项，冲突返回 409。changes 从当前生效版合并，或改传 revertRevision 复制历史版，均追加完整新版本。省略 effectiveAt 立即生效，指定未来 UTC ISO 时间（Z）定时生效。管理端 GET、取得频道锁后的写入、报价及会员方案均以 PostgreSQL statement_timestamp() 判断生效时间，读取选择已到期的最高修订号，初始版兜底。新即时版本会覆盖尚未生效的低版本计划。回退不删除历史。商品和账户操作即时生效。

初始热食起送/配送为 1500/100 分，小卖部为 750/50 分。两频道会员 399 分、30 天，会员起送和配送均为 0。仅小卖部有泡面权益，5 次后每次 100 分。跑腿 1–5 单分别为热食 150/260/330/400/450 分、小卖部 120/200/270/320/350 分。未改动初始化数据。

管理员提交的金额和库存接受 0–10000000 的整数。释放预留可能使库存超过此上限，编辑时省略 inventory 将保留原库存。imageRef 传 null 清除图片，字符串不得全为空白或包含 NUL，最长 256 个 UTF-16 代码单元。会员售价须为正，期限 1–3650 天。会员门槛和配送费不能高于普通值。时间字段允许 null 表示未配置，或 1–10080 分钟。电话时机不得早于超时提醒，且需先配置提醒。ETA 随报价返回，接单超时由 A06 扫描器按报价快照读取，所有版本未配置时均沿用 business_config。电话时间仅存储，未接入外呼。通用 PATCH config/{key} 保留 demo 和关闭开关，不能开启真实能力。

0016_admin 扩展 channel_pricing、merchants、runners、membership_purchases，增加 admin_cases 和行程上限触发器，调整固定价与期限约束。0017_snapshot_grants 使泡面赠送数量按购买快照校验，兼容无快照旧记录。新报价读取 PostgreSQL 商品和生效规则。提交时复核，变化须重新报价，原 quotes 不重写。订单保留金额、商品行和 pricing_revision，已购会员按购买快照激活并保留权益。销售价格与 A07 约定结算单价独立。

## 首轮审计修复与兼容

PG 的 GET /api/v1/products 按频道查询已上架商品及 SKU，保留原商品字段，menuSource 为 postgres。会员方案的数值、benefits 和 summary 共用当前生效配置。报价按 SKU 合并数量检查跟踪库存，提交时再次锁行校验并扣减。新报价在 pricing_snapshot 外层写 schemaVersion=2。无版本且缺少 configSnapshot 的旧报价，复核时只忽略新增配置对象与行规格字段，仍严格比较原字段并复核库存、价格和会员状态。

老会员跨版本计价的确切规则待产品负责人书面确认。以下仅为隔离测试的临时保护，正式会员收费保持关闭。会员不会比普通用户多付，优惠不为负。起送门槛、配送费、泡面服务单价各取购买快照与当前普通值中的较低值，不追改已购周期、已赠次数或历史订单。timeoutMinutes 为 null 表示继承，扫描时按门店、频道、全局顺序读取生效的 A06 秒数策略，未配置则不提醒。非空值使用报价时保存的分钟数。

编辑 products、merchants、staff、runners、exceptions 已有记录时必须回传列表 version 作为 expectedVersion。编辑库存必须同时回传 skuVersion 作为 expectedSkuVersion，以捕获预留和释放导致的库存变化。员工和异常的版本来自 PostgreSQL 行 xmin，仅用于近期相等性比较，不可排序或跨库使用。行锁内校验，过期返回 409 VERSION_CONFLICT，不写业务和审计。新建商品或首次登记异常可省略版本，编辑缺少必填版本返回 400。A05 停用及重新授权跑腿也递增跑腿版本。先前成功的相同幂等请求仍可重放。

本轮未更改迁移。配置回退通过 revertRevision 追加历史配置。应用回退时恢复本轮前的后端与契约，保留数据库与历史记录，不删除已应用迁移。

会员付款时按订单 pricing_revision 比较实付配送费与普通配送费、商品小计与普通起送门槛，严格低于才记录对应减免。泡面免费次数在实际核销时标记使用。未释放的预留、已核销权益、已付订单实际减免（含付费泡面差价）仍触发退款审核。仅关联无优惠的已付订单不会触发审核。默认热食和小卖部会员配送费均为 0 分，分别低于普通 100 和 50 分，仍按已享受权益处理。

## PG 旧接口并发保护

以下路径相对 /api/v1。缺少必填版本返回 400，过期返回 409 VERSION_CONFLICT。冲突后重新读取并核对变更，再用新幂等键提交。不同资源的版本不可互换。

| 写接口 | 版本来源 |
| --- | --- |
| PATCH merchant/settings/accept-mode | 管理员回传 admin/merchants 的 version 为 expectedVersion，不能用 acceptModeVersion。商家端保持原请求格式。 |
| POST admin/roles/{id}/{binding,disable,revoke} | expectedVersion 取 admin/staff 的 version 或 admin/runners 中 role_id 对应的 version。重新申请审批仍受 pending 状态保护。 |
| POST admin/finance/rates | expectedRevision 取 admin/finance/ledger 的 rates 中本频道最大 pricing_revision，初始为 1。 |
| POST admin/finance/price | expectedRevision 取同一账本 prices 中本 SKU 最大 revision，尚未配置时传 0。 |
| POST admin/finance/hold | expectedVersion 取同一账本 items 的 hold_version，未设置时为 0。该值来自行 xmin，仅用于近期相等性比较。 |
| GET admin/config/demo | 仅 PG 管理员可读，返回 key、value、revision。未写入时 value 为 null、revision 为 0。 |
| PATCH admin/config/demo | expectedRevision 取 GET 返回的 revision。409 后重新读取并核对值再提交。六个关闭开关仍仅接受 false。 |

泡面服务按当前普通单价乘以服务数量计算普通对照金额，noodleSavingFen 为该金额减实收服务费。会员适用单价为 0 时保留服务数量和履约记录，noodleFreeQty 为 0，不预留或核销次数。noodlePaidQty 表示未用额度抵扣的数量，实收可为 0。普通价也为 0 时无服务差价，若购买快照保护产生实际价差，仍按已有退款规则审核。默认单价保持 100 分。
