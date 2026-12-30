# A05 隔离验收结果

## PR #31 最新完整复验（第二轮修改后）

协调方在端口 5434 的全新空库 h404_pgtest_a05_fresh 执行迁移 0001–0005，重跑均为 applied。backend/db 的 npm test 112/112 通过，失败 0，跳过 0。check:sql、check:contracts、Mock 合约、会员测试、smoke、vip、cart-checkout、store 均通过，git diff --check 无输出。

第三轮修改覆盖括号姓名、分段地址及备餐说明保留。仍需协调方在全新空库重跑并更新计数。

## 历史记录（上述复验前的沙箱运行）

Mock 与 PG 共用脱敏，新增标签识别，单字符按独立值或床位等上下文匹配，保留“套餐A，少辣”。两端列表、详情及轮询、SSE 增加断言，Mock 管理员详情补齐地址快照。

本轮脱敏单测 2/2、契约文件检查和 smoke 通过。临时进程内 HTTP 适配下，Mock 合约、会员 5/5、VIP 5/5、购物车 9/9、门店 8/8 通过。沙箱 TCP 返回 EPERM，迁移、SQL 检查及真实监听未通过验证。DB 标准测试按文件计 1/9 通过，8 个文件失败，未确认 PG 集成结果。

## 上轮隔离库基线

分支 feat/pg-auth-05。使用本机 PostgreSQL 17 隔离库 h404_pgtest_a05_fresh，端口 5434。每组命令前已导出 DATABASE_URL 与 H404_PG_TEST_DATABASE_URL，均指向该库。凭证不入库。测试使用独立 schema。

| 目录 | 命令 | 实测结果 |
| --- | --- | --- |
| backend/db | npm run migrate && npm test | 空库执行 0001–0005，重跑全部 applied。108/108 通过，失败、跳过均为 0 |
| backend/mock | npm run check:sql && npm run check:contracts && PORT=18085 npm test && node tests/membership.test.js | 5 个迁移、OpenAPI 和现有样例、Mock 合约测试和 5 组会员测试均通过 |
| 仓库根 | node scripts/smoke.js && node scripts/vip.js && node scripts/cart-checkout.js && node scripts/store.js | 4/4 脚本通过 |
| 仓库根 | git diff origin/main -- backend/db/migrations/0001_init.sql backend/db/migrations/0002_combined_membership.sql backend/db/migrations/0003_persistence_guards.sql backend/db/migrations/0004_quote_snapshot.sql | 无输出 |

合并 A04 支付适配器后保留 A01–A04 测试。迁移清单及回滚后的 pending 数增加一项。A02 配送夹具复用 A05 初始化的 run_demo_001，原事件断言保留。A03 顾客访问配送列表仍返回 404。

另有 1 组历史订单升级测试，验证 migration_backfill 标识及不可修改。以下按场景汇总 HTTP 与 PostgreSQL 集成测试。子进程对内存业务状态设置抛错 getter，使用 SIGKILL 后在相同 schema 重启。

1. 六次并发首次登录、身份隔离、会话唯一性和重启、登出、过期、用户禁用、真实模式无配置拒绝。
2. 非管理员拒绝、无效店铺、审批与换店、跑腿驳回再批准、过期和停用、重启后审计和绑定。故意增加审计表拒写约束，预期 23514 和 HTTP 500，解除后同一申请可成功批准，验证回滚。
3. 地址默认值、跨用户地址/订单/会员拒绝、编辑和归档后快照不变、拒绝 SQL 改写快照、跨店拒绝、可领任务脱敏及领取后权限。任务由 SQL 测试夹具创建及分派。

未调用真实微信、真实支付或外部配送服务。未部署。现有样例通过契约校验。

4. 特权夹具默认拒绝、关闭后派生令牌失效、无授权顾客越权拒绝、mock 与 wechat 双向切换、应用 ID 切换。微信响应由子进程本地桩提供。
5. 配置权限、必填原因、六项关闭限制、审计拒写回滚、重启后核验版本及前后值。
6. 登录与换店、撤销并发，未来生效时间拒绝，重新批准后旧会话仍失效。SIGKILL 后核验顾客、会话、角色、申请、门店绑定和审计关联，地址由第 3 组重启核验。
7. 退款审批审计失败后退款和订单保持待审状态，重试核验操作者、时间、原因、请求及前后状态。
8. 跑腿任务被他人领取及取消后，轮询与 SSE 均跳过已读事件及无权事件。

本次复验使用两家热食店跨店订单，便利店与热食不能混合结算。商家列表和详情仅见本店商品、数量、备注、取餐码及厨房状态等信息，便利店访问返回 403。向商家事件注入地址和电话后轮询仍无隐私字段。未领取任务的列表、任务详情、订单详情及轮询和 SSE 摘要均无楼栋或联系信息。领取后承接人可读完整快照，其他跑腿返回 403。纯 Mock 合约覆盖商家列表、可领任务和事件。模拟支付另测他人支付单 403 和缺失支付单 404。

0001–0004 与 origin/main 字节一致，0005 与合并前 HEAD 一致。
