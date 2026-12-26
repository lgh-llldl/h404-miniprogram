# A06-2 本地验收记录

2026-12-26，分支 feat/pg-a06-2-deliveries，基线 origin/main 4f97d0e（PR #38）。仅本地 TEST，真实资金及外呼均关闭。

## 环境与复测方式

- PostgreSQL 17，Node 24.24.0。pool.js 只允许 h404_pgtest 系列测试库并检查连接串密码非空。在 127.0.0.1 的 5442 端口创建空库 h404_pgtest_a062，本地 trust 下仅通过环境传入非凭据占位值。DATABASE_URL 与 H404_PG_TEST_DATABASE_URL 指向同一测试库。
- backend/db 先执行两次 node cli.js migrate。首轮 0001–0020 共 20 个 migrated，次轮 20 个 applied，版本和校验和一致。npm test 使用独立随机 schema，用后清理。
- 默认套件仅重启 API 子进程。另在独占实例手动复测，用临时测试副本在两处 await restart() 前执行 pg_ctl restart -m fast，待数据库就绪后恢复 API，避免普通测试重启共享实例。
- A11_LIVE_E2E 专库验收按部署配置另起本地 5441 临时 PostgreSQL 集群，使用 test.env.example 的隔离配置和独立日志，迁移后执行 node --test --test-name-pattern=一次性 tests/a11_deploy.test.js。验收结束停止临时集群。

## 场景与故障复核

1. 两名跑腿重叠领取五单与两单，整批仅一方成功。检查可接列表频道、地址脱敏、本人详情、越权、追加、混批、第六单及事件数量。
2. 跨两店拒绝提前取餐和未取齐送达。重启后并发同键交付，另一明细换键重放被拒，只有一笔 150 分测试应付和两条明细事件。
3. 相同错误请求重放只记一次。五次错误后重启，正确码也被拒，异常上报不计费。
4. 配送中申请退款及全退后均拒绝交付。并发提交送达和退款曾触发死锁，按退款顺序先锁顾客再锁订单后连续 5 轮通过。验证付款待审时的交付、应付和事件数量一致。
5. 两主单按整趟计价。临时约束阻止写入 delivery.completed，确认末单和应付回滚，移除约束后原键重试成功。
6. A10 和 A11 共用夹具已去除直接 SQL 代办行程和预期 404。通过 HTTP 领取、逐店取餐、出发、核验、重放，再核对模拟账单。A11 另验证 outbox 领取确认、进程恢复及备份。曾因地址过滤参数类型不明确返回 500，显式指定 text 后复测通过。

## 验收结果

|项目|通过情况|
|---|---|
|backend/db npm test|254/254，失败 0，跳过 0|
|其中 A06-2|6/6|
|其中 a10_acceptance、a11_deploy 两个文件|5/5、6/6|
|A11 本机专库一次性 E2E|1/1，监督器重启、监控及告警通过|
|实际重启 PostgreSQL 和 API|2/2，跨店取送和错码耗尽|
|mock check:sql、check:contracts|各 1/1，20 个迁移和契约校验通过|
|mock npm test、node tests/membership.test.js|契约套件 1/1，会员 5 组通过|
|根目录 smoke、cart-checkout、store、vip|4/4|
|git diff --check|通过|

未进行真实商家、真实支付、实付结算、电话或公网部署验证。首次下单响应中的送达码需由顾客保存，限次参数及异常处理边界见 [接口说明](A06_2_DELIVERY.md)。
