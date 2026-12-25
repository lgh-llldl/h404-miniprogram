# H404 Mock 服务（给 B 组 11111）

隔离测试用。零第三方运行时依赖，Node.js 即可启动。  
支付、会员收费、打印、通知、外呼全部为 Mock。真实商家做单、正式会员收费、真实支付、真实结算、自动外呼、正式线上发布保持关闭。

权威热食商品只读加载 `data/menu.js`，小卖部只读加载 `pages/store/catalog.js`。不要修改这两份前端数据。

## 启动

在仓库根目录：

```bash
node backend/mock/server.js
```

默认监听 `http://127.0.0.1:18080`。可用环境变量 `H404_MOCK_PORT` 改端口。

重置夹具：

```bash
curl -s -X POST http://127.0.0.1:18080/api/v1/mock/reset
```

## 测试账号（Mock 令牌）

| 角色 | Authorization |
| --- | --- |
| 顾客 | `Bearer mock-customer-usr_customer_demo` |
| 热食店 A | `Bearer mock-merchant-mer_hot_a` |
| 热食店 B | `Bearer mock-merchant-mer_hot_b` |
| 小卖部 | `Bearer mock-merchant-mer_conv` |
| 跑腿 1 | `Bearer mock-runner-run_demo_001` |
| 跑腿 2 | `Bearer mock-runner-run_demo_002` |
| 管理员 | `Bearer mock-admin-adm_demo` |

顾客默认地址：`addr_demo_001`。

也可先调：

- `POST /api/v1/auth/wechat` `{ "code": "customer" }`
- `POST /api/v1/auth/workbench` `{ "role": "merchant", "actorId": "mer_hot_a" }`

## B 组最小闭环

1. 读契约：`docs/contracts/openapi.yaml`、`docs/contracts/events.md`、`docs/contracts/DB_ER.md`
2. 顾客报价 / 下单 / 模拟支付
3. 商家查看本店子单、切换 `auto` / `manual`、手动接单或出餐
4. 跑腿拉 `GET /api/v1/deliveries/available`，`POST /api/v1/deliveries/{id}/claim` 原子抢单
5. 消费 `GET /api/v1/events/outbox` 或 `GET /api/v1/events/stream`，按 `eventId` 去重
6. 业务状态只通过 A 组 API 变更，不直接改核心表

写操作带 `Idempotency-Key`。

模拟支付成功：

```bash
curl -s -X POST -H "Authorization: Bearer mock-customer-usr_customer_demo" http://127.0.0.1:18080/api/v1/mock/payments/<paymentId>/succeed
```

## 契约测试

```bash
node backend/mock/scripts/validate_contracts.js
node backend/db/checks/validate_migration.js
node backend/mock/tests/contract.test.js
node scripts/smoke.js
```

## 隔离测试 SKU

为覆盖准则 T01/T04 的 14.99/15.00 与 7.49/7.50，Mock 额外提供夹具 SKU（不写入 `data/menu.js`）：

- `sku_hot_test_1499` / `sku_hot_test_1500`
- `sku_conv_test_749` / `sku_conv_test_750`
- 跨店：`sku_hot_a_800` + `sku_hot_b_800`

## 双月卡联调（2026-12-24，契约 1.4.1）

运行 Node 18+。小程序在 `utils/vip.js` 配置回环地址、演示顾客和演示地址 ID，个人地址只保留在本地，服务端不接收真实手机号。请保持回环监听。单进程内存 Mock 重启或 reset 会清空订单和权益，不对应生产库。报价、待付、签名容差各 5 分钟，均为隔离测试值。每次访问交易 API 前处理超时。

- `GET /membership/me` 查询两种状态。`POST /membership/purchases` 传 channel、passId、agreed=true，独立单用 `/membership/purchases/{id}/pay`。
- `POST /checkout/quote` 增加 preview 和 buyPass。仅 preview 允许展示未达起送的普通报价。商品与冲泡数量关联，旧版非 preview 的超量测算不可下单。加购时 `POST /orders` 额外传 agreed=true，`/orders/{id}/pay` 发起一笔支付，不能单付关联月卡。
- 两种 pay 都传 payChannel。顾客通过 `POST /mock/payments/{id}/succeed|fail|cancel|pending` 模拟渠道结果或查询。只有 succeed 通过回调校验后放行。老版匿名 succeed 和直接开卡夹具只在临时端口测试或显式 H404_MOCK_FIXTURES=1 时提供。
- 微信、支付宝的回调测试使用 H404_MOCK_SIGNING_KEY，没有配置时进程随机生成。以 mock、channel、paymentId、orderId、membershipPurchaseId、channelTradeNo、amountFen、currency、result、timestamp 顺序组成数组，缺失用 null，JSON.stringify 后按 UTF-8 做 HMAC-SHA256，十六进制小写写入 signature。模拟密钥不下发到客户端。
- `POST /orders/{id}/cancel` 和 `/membership/purchases/{id}/refund` 只退对应分项。接单后或已使用会员权益返回 pending_review。管理员 `/admin/refunds/{id}/approve` 在 Mock 内模拟审核和原路到账，人工审核必传 reason，不能在权益仍被预留时退卡。同笔实付重放幂等，迟到或额外实付按流水单独走退款核对。正式退款金额细则待确认。
- `GET /admin/membership/purchases` 查看支付、退款和使用明细。事件仅进入隔离 outbox，实际通知由 B 组消费。回归运行 `node backend/mock/tests/membership.test.js`、`node scripts/vip.js` 和 `node scripts/store.js`。
