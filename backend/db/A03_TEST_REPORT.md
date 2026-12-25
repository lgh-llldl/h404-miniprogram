# A03 双月卡与合并模拟支付复验

2026-12-25 10:25 UTC，分支 `feat/pg-memberships-03`，基线 `770dffc49f78a64f8c09f12168bb40c5dec0946c`，含未提交的 A03 修改。Node.js v24.24.0，PostgreSQL 17.12，隔离库 `127.0.0.1:5433/h404_pgtest_a03_box`。两个数据库环境变量均指向该库。集成测试另建随机 schema，结束后清理。

## 复现与结果

以下重建命令仅用于上述可丢弃的本机隔离库，连接凭据沿用环境变量。

```bash
set -e
cd /workspace/h404-a03-box/backend/db
psql "${DATABASE_URL%/*}/postgres" -v ON_ERROR_STOP=1 -c 'DROP DATABASE h404_pgtest_a03_box' -c 'CREATE DATABASE h404_pgtest_a03_box'
npm run migrate && npm test
cd /workspace/h404-a03-box/backend/mock
npm run check:sql && npm run check:contracts && PORT=18082 npm test
cd /workspace/h404-a03-box
node scripts/smoke.js && node scripts/vip.js && node scripts/cart-checkout.js && node scripts/store.js
git diff --check
```

| 项目 | 实测结果 |
| --- | --- |
| 空库迁移 | 4/4，0001–0004 全部 migrated |
| 数据库 | 50/50，含 A03 14/14，失败、取消、跳过、待办均为 0，6023.345 ms |
| SQL 与契约检查 | 2/2，实库应用四版迁移，OpenAPI YAML 解析与契约文件检查通过 |
| 内存 Mock | 1/1 脚本，输出 contract tests ok，脚本未单列用例数 |
| 前端 | 4/4 脚本，smoke ok，VIP 5 组、购物车 9 项、小卖部 8 项 PASS |
| Git | diff --check 通过 |

## PG 模式能力矩阵

下表省略前缀 `/api/v1`。未迁移的业务路由返回 HTTP 404 和 `NOT_FOUND`，不回退到内存交易。

| 阶段 | 路由 | 数据与边界 |
| --- | --- | --- |
| A01–A03 | POST /checkout/quote、POST /orders、GET /orders、GET /orders/:id、GET /admin/orders、GET /merchant/orders | PG 保存报价快照、订单、库存预留、门店子单和幂等结果。商家只读 |
| A01–A03 | GET /membership/plans、GET /memberships/plans、GET /membership/me、GET/POST /membership/purchases、GET /admin/membership/purchases | PG 查询启用方案、购买记录、周期与权益账本。展示文案与配送规则沿用共享配置 |
| A01–A03 | POST /orders/:id/pay、/membership/purchases/:id/pay、/mock/payments/:id/{succeed,fail,cancel,pending}、/webhooks/{wechatpay,alipay} | PG 模拟支付、合购开通、回调去重与事件同事务提交 |
| A01–A03 | POST /orders/:id/{cancel,refund}、/membership/purchases/:id/{cancel,refund}、/admin/refunds/:id/approve | PG 保存退款和审核结果。人工审核沿用数据库 pending、接口 pending_review 和 review=true |
| A01–A03 | GET /events/outbox、GET /events/stream | PG 角色过滤与发布序号分页。afterEventId 和 SSE Last-Event-ID 通过事件 ID 查找 published_seq |
| A06-1 待接入 | /merchant/settings、/merchant/settings/accept-mode、/merchant/orders/:id/{accept,reject,ready} | 404，待接入商家履约及泡面核销、取消释放 |
| A06-2 待接入 | /deliveries/available、/deliveries/:id/claim、/deliveries/trips、/deliveries/:id/pickup、/deliveries/:id/items/:itemId/complete | 404，待接入抢单、合送、取餐和送达 |
| 测试辅助 | 健康、能力、模拟认证、商品展示、POST /mock/reset | 前四项使用 Mock 配置或夹具，PG 禁止内存重置并返回 409 |

## 关键证据与限制

- 隔离方案改为 7 次后，停用时激活被拒，重新启用后发放 7 次。0004 将账本触发器固定 5 次的检查改为校验关联方案。
- 到期清零后释放已付预留，可用余额从 0 回到 1，退款审批使用独立操作键，余额归零。

- 小卖部商品 800 分加一次冲泡，普通报价 950 分，合购 1199 分。已有月卡提交后及付款后、合购付款后均为可用 4、预留 1、已核销 0。服务完成才核销，未制作取消释放，重复操作不重复记账。周期过期清除可用余额，已付预留仍能核销。最后一次由 16 个报价竞争，1 单成功。
- 两次并发首次购买仅一笔成功。测试进程生成临时签名密钥，子进程重启后原样重放同一签名回调，仅发放一次。6 次并发预支付共用一笔付款，10 次成功回调仅生效一次。故障注入预期出现 SQLSTATE 23514，激活、付款和事件一起回滚。
- 退款与待付会员订单付款并发时，检查已付保留预留或关单释放并处理迟到付款。已有预留、已享权益或过期未使用均进入人工审核。过期清理由交易或会员查询触发。
- 关闭方案后两个列表立即隐藏该方案，旧合购报价失效。停券、变更折扣或下架父商品均阻止提交。拒绝绑定 0.0.0.0。商家设置和可抢任务两个代表接口验证了 404 分支。
- 新迁移 0004 增加报价快照、发布序列、唯一序号和未分配索引。发布事务用事务级咨询锁串行分配，以防多个轮询器逆序提交。实库双连接先插入 A，再提交 B，读取 B 后提交 A，使用 B 游标仍取得 A。该用例通过 HTTP 分页验证，SSE 共用查询，未单独做长连接压测。
- 0001–0003 未改动。跑腿事件可见性使用 SQL 夹具，未验证真实抢单。真实做单、正式会员收费、真实支付、真实结算、自动外呼及正式发布均关闭。
