# A05 隔离验收结果

分支 feat/pg-auth-05。使用本机 PostgreSQL 17 隔离库 h404_pgtest_a05_box，端口 5434。每组命令前已导出 DATABASE_URL 与 H404_PG_TEST_DATABASE_URL，均指向该库。凭证不入库。测试使用独立 schema。

| 目录 | 命令 | 实测结果 |
| --- | --- | --- |
| backend/db | npm run migrate && npm test | 0005 重跑 applied。59/59 通过，失败、跳过均为 0 |
| backend/mock | npm run check:sql && npm run check:contracts && PORT=18085 npm test | 5 个迁移、OpenAPI 和现有样例、Mock 合约测试均通过 |
| 仓库根 | node scripts/smoke.js && node scripts/vip.js && node scripts/cart-checkout.js && node scripts/store.js | 4/4 脚本通过 |
| 仓库根 | git diff origin/main -- backend/db/migrations/0001_init.sql backend/db/migrations/0002_combined_membership.sql backend/db/migrations/0003_persistence_guards.sql backend/db/migrations/0004_quote_snapshot.sql | 无输出 |

原 50 项保留。迁移清单及回滚后的 pending 数增加一项。A02 配送夹具复用 A05 初始化的 run_demo_001，原事件断言保留。A03 顾客访问配送列表仍返回 404。

另有 1 组历史订单升级测试，验证 migration_backfill 标识及不可修改。新增 8 组真实 HTTP 与 PostgreSQL 集成测试。子进程对内存业务状态设置抛错 getter，使用 SIGKILL 后在相同 schema 重启。

1. 六次并发首次登录、身份隔离、会话唯一性和重启、登出、过期、用户禁用、真实模式无配置拒绝。
2. 非管理员拒绝、无效店铺、审批与换店、跑腿驳回再批准、过期和停用、重启后审计和绑定。故意增加审计表拒写约束，预期 23514 和 HTTP 500，解除后同一申请可成功批准，验证回滚。
3. 地址默认值、跨用户地址/订单/会员拒绝、编辑和归档后快照不变、拒绝 SQL 改写快照、跨店拒绝、可领任务脱敏及领取后权限。任务由 SQL 测试夹具创建及分派。

未调用真实微信、真实支付或外部配送服务。未部署。未添加可选跨店样例，现有样例通过契约校验。

4. 特权夹具默认拒绝、关闭后派生令牌失效、无授权顾客越权拒绝、mock 与 wechat 双向切换、应用 ID 切换。微信响应由子进程本地桩提供。
5. 配置权限、必填原因、六项关闭限制、审计拒写回滚、重启后核验版本及前后值。
6. 登录与换店、撤销并发，未来生效时间拒绝，重新批准后旧会话仍失效。SIGKILL 后核验顾客、会话、角色、申请、门店绑定和审计关联，地址由第 3 组重启核验。
7. 退款审批审计失败后退款和订单保持待审状态，重试核验操作者、时间、原因、请求及前后状态。
8. 跑腿任务被他人领取及取消后，轮询与 SSE 均跳过已读事件及无权事件。

本机隔离库已应用旧版未合并 0005。确认 sessions、orders 均为空后，在同一事务追加会话列、替换快照函数并同步该版校验和。独立测试 schema 通过迁移运行器验证全新安装和历史升级。未改动迁移运行器或 0001–0004。
