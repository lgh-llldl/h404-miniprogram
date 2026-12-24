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
curl -s -X POST http://127.0.0.1:18080/api/v1/mock/payments/<paymentId>/succeed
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
