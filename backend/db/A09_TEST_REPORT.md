# A09 联调验收记录

2026-12-26，feat/pg-outbox-09，基线 07cc76079d1461e5c95ae713d9362fb49349667b。PostgreSQL 17.12，127.0.0.1:5439/h404_pgtest_a09_fresh。每次运行前导出 DATABASE_URL、H404_PG_TEST_DATABASE_URL 指向同一隔离库。测试按现有工具创建独立 schema。

|目录|实跑命令|最终结果|
|---|---|---|
|backend/db|npm run migrate && npm test|0018、0019、0020 已应用，重跑校验通过。235 项通过，失败、跳过、取消均为 0。含原 219 项和新增 16 项|
|backend/db|node --test tests/a09_outbox.test.js|14/14|
|backend/mock|npm run check:sql && npm run check:contracts && npm test && node tests/membership.test.js|全新 schema 应用 0001–0020，SQL、OpenAPI YAML、事件样例、Mock 契约和会员 5 组场景均通过|
|仓库根|node scripts/smoke.js && node scripts/vip.js && node scripts/cart-checkout.js && node scripts/store.js|4 个脚本全部通过|
|仓库根|git diff --check|退出码 0|
|仓库根|git status --short -- backend/db/migrations|只有新增 0018_outbox.sql 、0019_trip_events.sql 和 0020_delivery_transitions.sql|

新增用例验证跨店分单和重复支付、配送及行程快照、商家和跑腿隔离、撤权、敏感字段过滤、并发领取与重复确认、过期令牌、退避与死信、会员开通、事务回滚、管理干预、退款、失败支付、商家超时和拒单。原 A02、A03、A06 等继续覆盖迟到回调、事务注入失败及退款停单。

重启测试使用 workbench_server 的 SIGKILL 终止 Node 子进程，以相同 schema 重启并消费未领取事件。在数据库中把租约时间调至过去，验证重新领取和旧令牌失效。退避测试校验实际返回的时间，再推进数据库到期条件。没有重启 PostgreSQL 实例或等待真实 30 秒。跑腿写入经隔离 SQL 覆盖，未测试尚不存在的 A06-2 写接口或配送超时判定。没有调用外部服务。

首轮旧回归有两项预期不符。guards.test.js 和 migration.test.js 同步迁移数量和文件清单。A06 游标用例在 SQL 分配后改为断言仅出现 delivery.task_updated，仍禁止重放游标之前的 merchant.ready。最终全量回归通过。

## 第一轮审计回归

- B1 签名正确的错额主动查询重复两次，保留两条对账记录和一条异常事件。
- B2 HTTP ack 等待商家撤权提交后返回 403，原租约保持 leased。另验证撤权、换绑后旧身份不能领取、确认或退回，以及管理员和跑腿会话撤销。
- B3 无行程分配、同版本补绑、解绑再绑只产生一条符合原 v1 schema 的领取事件。
- M1 合购后单独退款，审核和完成事件均核对父订单、会员购买单、业务类型和空子单。
- M2 离线适配器依次返回 PROCESSING、ABNORMAL、ABNORMAL，已保存渠道退款号，状态保持 refund_pending，仅一条 refund.exception。
- M3 同次写入取货 missing 与送达 exception，核对两个阶段、任务、父订单和商家子单。
- L1 检查 OpenAPI 的批次引用和四项必填声明。通用 v1 envelope 保持兼容。

隔离库已有 0018 和 0019 校验记录，使用 0020 前向迁移。未改写历史事件。若需重测旧版本，可用原版本迁移在新隔离 schema 重建。

## 第二轮审计回归

- B4 在 tests/a07_ledger.test.js 复用已付订单夹具。初始 1 单 1 分的行程一次绑定三单，三条事件均与锁定值 3 单 330 分一致。初始 1 单 150 分的行程分次领取，首条保持 1 单 150 分，新增两条均与锁定值 3 单 330 分一致。两种场景均核对三笔订单各有一条领取事件。专项 2/2 通过，已计入全量结果。
- L2 对照 PG、Mock 发送字段和 delivery.claimed v1 Schema 拆分事件文档。契约检查通过，未改动两类事件的结构。
- 本轮修改未合并的 0020。指定隔离库已有旧版 0020，在同一事务内重放更新后的函数定义并按原校验值匹配更新迁移记录。随后 migrate 校验通过，测试独立 schema 从头执行迁移。未修改 0001–0017。
