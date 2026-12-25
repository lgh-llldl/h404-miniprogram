# A07 隔离验收记录

分支 feat/pg-ledger-07，基线 9fe225ad3542317d6532a07203f8fdbc6d44ca80。每次执行前均导出 DATABASE_URL 和 H404_PG_TEST_DATABASE_URL，均指向 127.0.0.1:5437/h404_pgtest_a07_fresh。数据库套件使用隔离 schema，未使用线上服务。

|目录|执行命令|实际结果|
|---|---|---|
|backend/db|npm run migrate && npm test|0001–0010 已应用，171 tests，171 pass，0 fail，0 skipped，0 cancelled，51950.57 ms|
|backend/mock|npm run check:sql && npm run check:contracts && npm test|sql migration check ok，openapi yaml parse ok，contract files ok，contract tests ok|
|backend/mock|node tests/membership.test.js|5 组 PASS，membership tests ok|
|仓库根|node scripts/smoke.js && node scripts/vip.js && node scripts/cart-checkout.js && node scripts/store.js|全部通过，VIP 5 组、购物车 9 组、门店 8 组 PASS|
|仓库根|git diff --check|无输出|
|仓库根|git diff --exit-code origin/main -- backend/db/migrations/0001_init.sql backend/db/migrations/0002_combined_membership.sql backend/db/migrations/0003_persistence_guards.sql backend/db/migrations/0004_quote_snapshot.sql backend/db/migrations/0005_auth.sql|退出码 0，无差异|

原 139 项全部通过。tests/migration.test.js 的固定版本列表和 tests/guards.test.js 的迁移失败后 pending 数组随新增五版更新。首次回归暴露后者仍按五版断言，已补齐。未修改原业务测试断言。

tests/a07_ledger.test.js 共 26 项，全套回归中 26 项通过，另有 guards.test.js 的 A07 历史引用测试通过。

1. 跨店支付并发回调、缺价补录、跨店计一次、日报、并发生成与审核、重复登记、SIGKILL 子服务重启后读回流水、价格和结算单、越权与停用、审计字段。
2. 双业务月卡分别入账及退款。
3. 优惠订单、注入 CHECK 失败后支付和账本同时回滚、重试、全退冲销、禁止删除流水。注入时预期 HTTP 500 和 PostgreSQL 23514。
4. 直接写隔离退款夹具验证部分退款冻结、超额拒绝、累计全额冲销。
5. 两业务各一至五单费率、并发重复完成、改版后新旧快照和流水数量。
6. 人工冻结阻止审批、解冻、模拟结算、调整原因及幂等、结算后退款。
7. 空批异常隔离、默认内存 Mock 未开放财务路由。
8. 合购支付分拆，付费泡面、会员和商品流水合计对齐支付金额。

行程、任务及送达状态由 PostgreSQL 测试夹具驱动。重启测试仅终止并重启 Node 服务，PostgreSQL 持续运行。没有进行真实支付、转账、上线或生产数据回填。

## 独立审计第一轮修复

指定隔离库原 public 已应用旧版 0006 和 0007，订单及账本均为零行。保留为 a07_before_round1，新 public 从 0001 迁移并复跑校验。查询 feature_gates 确认 live_settlement=false。首次定向测试缺少 runners.status，已修正夹具。首次全量回归发现默认审批审计结构变化，已限定仅显式指定金额时追加金额字段。顶部表格记录第四轮最终结果。

|项|实际验证|
|---|---|
|B1、B2|三单锁后费率从 330 改到 280 仍入账 330。取消一单保留三单 330 及版本 1，进入异常且无应付。|
|B3|两笔合计 1228，一笔全退，旧单拒批后审计作废，重出 614 并模拟结算，旧明细保留，已结算不可作废。|
|B4|迟到、重复实际收款各自重放并同步退款，异常收入各一次，净额分别为 0、1700。|
|M1|HTTP 申请及审批先退 100，再退 1600，部分转全退，仅一次冲销。|
|M2|申请后补价，模拟渠道 CLOSED 经服务恢复 paid，自动补记 614。|
|M3|单价 1500000000 × 2 确认支付并入账 3000000000。|
|M4|日报断言商品、会员、异常退款分项。|
|M5|真实执行 0001–0005 后插入历史行，未知行程触发明确失败，修正引用后迁移成功。第二轮补充其他来源夹具。|
|L1、L2|财务响应增加简要 OpenAPI schema，通过解析和契约检查。并发出单按主体核对 614、802、150 及明细归属和合计。|

## 独立审计第二轮修复

指定 public 从 0007 增量迁移到 0008，再执行 npm run migrate 全部显示 applied。首次全量测试暴露未指定退款金额时旧审计断言不兼容及 0001 夹具引用后续版本字段，已保留默认审计结构并修正夹具。最终结果见顶部表格。结束时仅有 public 和系统 schema。

|项|实测范围|
|---|---|
|B1、M4|跨店 A 自动接单，退款待审时 B 接单返回 409，批准 100 分后 B 接单，两店出餐，行程完成。核对审批前后金额及差额。接单、审批及出餐走 HTTP，送达走 PostgreSQL 夹具。|
|B2|历史 paid_mock、void、pending_review、approved 均不可用，仅 recorded 进入候选。|
|B3|上周两笔 614，本周冲销一笔，作废重开上周仅 614，本周两行合计零，均通过审批。|
|M1、M2|锁定后跑腿、频道、校区修改均被拒绝。原报价 330，管理员裁决 301，同键并发仅一笔，换键 409，跑腿 403，非整数 400。|
|M3|核对管理日报跑腿主体及裁决应付 301。未单独断言每类冲销和补偿的主体汇总。|
|L1、L2|OpenAPI 解析及契约检查通过。新增上述组合和订单、会员购买、两种支付来源及退款历史频道回填。|

## 独立审计第三轮修复

指定 public 由 0001–0008 增量升级至 0009，查询 feature_gates 确认 live_settlement=false。隔离测试还覆盖全新迁移。首轮试跑发现旧测试仍期待 open 行程可以结算，已改为分别验证有效与冻结行程。重放测试按 JSON 序列化后的响应和 replayed 标志核验。A04 直接调用审批服务的测试改用隔离管理员会话。完整结果见顶部表格。

|项|实测范围|
|---|---|
|B1|0008 库插入任意旧键后升级。单笔补价后出单 614 分，重复两笔冻结不出单。两种场景经 HTTP 全退并重复调用冲销，各仅追加一笔，净额均为零。0005 历史跑腿旧键升级后重复记账仍仅一笔。|
|B2|连接一持有补价排他锁，连接二发起 HTTP 部分审批。通过 pg_locks 确认等待后，连接一用 FOR UPDATE NOWAIT 锁订单、写价并调用 price_store。提交后审批成功 100 分，订单 partially_refunded，仅一笔 614 分。无 40P01。补价侧使用 SQL 控制交错。|
|M1|调价前任务保留版本 1 和 150 分。新任务、事件与完成行程一致，版本 2 报酬 180 分。|
|M2|平台和跑腿日报均排除 330 分 void，仅计 150 分。|
|M3|裁决后拒绝更改任务关联、锁定任务、金额及删除行程。|
|M4|角色撤销未提交时启动部分审批，确认锁等待后提交撤权，审批返回 403，退款仍 pending 且原额不变。另验证正常重放及会话撤销后禁止重放。|
|L1、L2|完成且锁定时间、费率和金额一致的历史行程可结算，未完成且存在多条流水的行程冻结。账本说明和本报告统一至 0009。|

仅验证隔离环境，无真实支付、转账、结算或发布。未执行生产数据迁移或新一轮独立审计。

## 独立审计第四轮修复

指定库已应用 0009，增量应用 0010 后重跑 migrate 全部显示 applied。查询 feature_gates 确认 live_settlement=false。完整结果见顶部表格。另跑 node --test --test-name-pattern='legacy|assigned order' tests/a07_ledger.test.js，7 项全过，已包含在全量计数中。

|发现|回归结果|
|---|---|
|B1、M1|重复商家两条逐笔解冻均返回 409。单条未完成、单条金额不符、已完成重复跑腿分别验证。清除冻结行后仍不能出单。普通人工冻结和解冻通过。|
|B2|三笔 assigned 订单锁价 330 分，顾客申请、管理审批后进入异常列表，报价和任务快照不变，裁决 301 分可结算。|
|M2|历史 paid_mock 商家应付 614 分，全退后仅冲销 −614 分入单，重复生成返回同一单。|
|M3|省略 refundFen，审批金额审计为申请 1700、批准 1700、差额 0 分，原状态断言通过。|
|L1、L2|统一任务开放及锁定报价说明，历史跑腿异常分场景测试。|

仅隔离模拟验证，未进行真实资金操作、发布或独立复审。
