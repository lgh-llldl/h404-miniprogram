# C02 四端全链路联合测试报告

**结论**　在隔离特性分支 `feat/c02-integrated-test` 上，以 A12 `02eafd5` 与 B 组 `b5dea03` 正常本地合并后，真实本地隔离 PostgreSQL 17.12 + Mock 支付/通知/打印环境下，既有 A12/B 回归与新增 C02 四角色联调均通过。未发现需要修改业务代码的 A12+B 接口冲突。真实云端、真机、真实支付/企微/打印/电话均为**未验证**。继续保持 `PROD_LOCKED`。GitHub remote 未推送。

原始输出摘录见 [C02_RESULTS.txt](C02_RESULTS.txt)。联调用例见 [c02-integrated.test.js](../../backend/b-integration/c02-integrated.test.js)。

## 任务目标与基线

- 目标：验证 A12 生产安全加固与 B 组工作台/通知/小票在同一后端 + 同一隔离 PG 上的四角色全链路一致性，输出可复现测试证据，再进入 C03。
- 基线：
  - `main` `bdaad7098e0ce679995a76bf1eef4913a427aa5d`（只读对照，未改动）
  - A12 `feat/a12-prod-readiness` `02eafd567cfde5fbd51df1a11bdeaf3012caa7c5`（保留原分支与 `/workspace/h404/wt-a12`）
  - B 组 `feat/b01-4-merchant-workbench` `b5dea03900a19a321a9c3030b6675059652451d1`（保留原分支与 `/workspace/h404/wt-b`）
- 执行机：Grok Bot 云电脑，Node v24.24.0，`pg` 锁定 8.23.1，PostgreSQL 17.12（Debian 17.12-0+deb13u1，`dpkg-deb -x` 解压，不注册系统服务）。
- 时间：2026-12-27（Asia/Shanghai / UTC+8）。

## 改动文件清单

仅新增联调测试与本报告（无迁移、无顾客 UI、无 `data/menu.js`、无 OpenAPI/业务规则变更）：

| 路径 | 说明 |
| --- | --- |
| `backend/b-integration/c02-integrated.test.js` | C02 四角色联调用例（PROD_LOCKED、buyPass 跨店、小卖部分离、退款账本、管理配置/RBAC/脱敏） |
| `docs/handoff/C02_TEST_REPORT.md` | 本报告 |
| `docs/handoff/C02_RESULTS.txt` | 原始结果摘要 |

合并引入的 B 组路径与交接预演一致（83 文件，工作台/b-notify/b-integration/B 报告），与 A12 无路径交集、无冲突。

## 分支与 commit

| 对象 | 值 |
| --- | --- |
| 分支 | `feat/c02-integrated-test`（本地 only） |
| 合并提交 | `af93aec2d99985e04b0dd05e01f60519b201b67e`（parents: `02eafd5` + `b5dea03`） |
| C02 测试提交 | `12a60bfdfdeb1176b0b427d3df9ec0f49b1a085d` |
| C02 报告提交 | `ff2f0b4802d6631a41d3bca1670cd94968f1934b` |
| 远端 | **未 push**；`origin/main` 仍为 `bdaad70` |

## 实际执行命令（可复现）

```bash
# 1) 隔离分支合并（保留原分支）
cd /workspace/h404/h404-import
git switch -c feat/c02-integrated-test feat/a12-prod-readiness
git merge --no-ff --no-commit feat/b01-4-merchant-workbench
git diff --cached --check
git commit   # -> af93aec...

# 2) 依赖
cd backend/db && npm ci   # pg@8.23.1

# 3) 临时 PG 17.12（仅 127.0.0.1:55493，SCRAM，非超户 c02_test，库外 /tmp/h404-c02-pg）
export PATH="/tmp/h404-c02-pg/extract/usr/lib/postgresql/17/bin:$PATH"
# initdb + pg_ctl start + CREATE ROLE/DATABASE h404_pgtest_c02 / h404_pgtest_b031
# 凭据仅写入 /tmp/h404-c02-pg/env.sh（mode 600，不入库）

# 4) A12 全量
source /tmp/h404-c02-pg/env.sh
cd backend/db && npm test

# 5) B03-1
export H404_PG_TEST_DATABASE_URL="$H404_B031_DATABASE_URL"
node --test backend/b-integration/first-order.test.js

# 6) B 组 Mock/工作台/通知
export H404_MOCK_SERVER=$PWD/backend/mock/server.js
export H404_MOCK_HOST=127.0.0.1 H404_DB_MODE=memory
export H404_PAYMENT_PROVIDER=mock H404_LIVE_PAYMENT_ENABLED=0
node --test backend/workbench/tests/*.test.js
node --test backend/b-notify/tests/flow.test.js backend/b-notify/tests/lease.test.js \
  backend/b-notify/tests/recovery.test.js backend/b-notify/tests/rules.test.js
node --test backend/b-notify/tests/printer.test.js
# OpenAPI YAML 解析需 python3-yaml（本机以 dpkg-deb 解压到 /tmp，不改系统）
node backend/mock/scripts/validate_contracts.js
node backend/mock/tests/contract.test.js
node backend/mock/tests/membership.test.js

# 7) C02 联调
export H404_PG_TEST_DATABASE_URL  # -> .../h404_pgtest_c02
node --test backend/b-integration/c02-integrated.test.js

# 8) 清理
pg_ctl -D /tmp/h404-c02-pg/cluster/data -m fast -w stop
rm -rf /tmp/h404-c02-pg/cluster
```

## 测试通过 / 失败 / 跳过数

| 套件 | 环境 | pass | fail | skip | 备注 |
| --- | --- | ---: | ---: | ---: | --- |
| A12 `backend/db` `npm test` | 真实本地隔离 PG 17.12 | 281 | 0 | 0 | 含 A12 monitor/readiness |
| B03-1 `first-order.test.js` | 真实本地隔离 PG 17.12 | 4 | 0 | 0 | 复用 B031 库名/端口断言 |
| workbench `*.test.js` | Mock 内存 | 13 | 0 | 0 | 需 `H404_MOCK_SERVER` |
| b-notify flow/lease/recovery/rules | Mock | 33 | 0 | 0 | |
| b-notify printer | Mock | 9 | 0 | 0 | |
| mock validate + contract + membership | Mock / 契约 | OK | 0 | 0 | 契约脚本非 node:test 计数 |
| **C02** `c02-integrated.test.js` | 真实本地隔离 PG 17.12 | **5** | **0** | **0** | 新增 |

**合计（node:test 计数）**：281 + 4 + 13 + 33 + 9 + 5 = **345 / 345** 通过，0 失败，0 跳过。另加 Mock 契约/会员脚本全部 OK。

## 证据与 A12+B 接口差异核对

### 合并核对
- 合并路径 83，`git diff --cached --check` 通过；无 `migrations/`、无 `data/menu.js`、无顾客 `pages/` 变更。
- 迁移目录仍为 `0001`–`0021`（含 `0021_delivery_resume.sql`）。
- `pg` lockfile 仍为 `8.23.1`。

### 联调覆盖（相对 B03-1 增量）
- **buyPass 合并支付**：跨店热食报价配送费 0、月卡 399、合计 1999；两店小票分离；会员仅热食生效；跑腿并发抢单 200/409；清缓存重登 `GET /deliveries/trips` 已取/待取各 1 且无敏感字段；送达幂等；跑腿应付单笔 150 分。
- **小卖部分离**：独立便利店月卡、5 次免费泡面后剩余 0、第 6 次报价 100 分；渠道任务为 `convenience`；跑腿应付 120 分。
- **退款账本**：接单前自动退款成功；接单后 `pending_review` + 管理员批准；无跑腿应付。
- **信封/RBAC/脱敏**：`code/message/data/requestId` 统一；403/401 data=null；错误体无 stack/SQL/密码；`PROD_LOCKED` 与 live 支付/打印/电话/企微开关拒绝仍生效。
- **管理配置**：`GET /admin/config/demo` 可读；`GET /admin/finance/rates` 集合读取为 **404**（费率快照在 `GET /admin/finance/ledger` 的 `rates` 字段，与 A07/A08 一致）；`livePayment` 配置拒绝。

### 发现的差异（均不构成合入阻塞）
1. **环境而非代码**：workbench `mock-http` 测试强制要求 `H404_MOCK_SERVER`（B03-1 报告已写明）；未设置时 1 项失败，设置后 13/13。
2. **字段命名**：商家订单 HTTP 项使用 `noodleServiceQty`；工作台页面把它映射为 `noodles`。联调按 API 真字段断言。
3. **管理费率读取路径**：无独立成功的 `GET /admin/finance/rates` 集合接口；读 ledger 内嵌 `rates`。
4. **工具依赖**：`validate_contracts.js` 需 PyYAML；本机用 `apt-get download` + `dpkg-deb -x` 提供，不写入仓库。

**结论**：A12 错误脱敏/回环 Mock/PROD_LOCKED 与 B 工作台、b-notify、B03 联调语义兼容；无需业务代码修复提交。

## 环境区分

| 类别 | 本次状态 |
| --- | --- |
| 模拟（Mock）支付 / 通知 / 打印 / 电话 | 已用；全部关闭 live |
| 真实本地隔离 PostgreSQL 17.12 | **已验证**（127.0.0.1:55493） |
| 真实云端 TEST/PROD | **未验证** |
| 微信开发者工具 / iOS / Android 真机 | **未验证** |
| 真实微信支付 / 支付宝 / 企微 / 云打印 / 外呼 | **未验证**（禁止） |

## 隐私与安全自检

- 临时 PG 口令运行时随机生成，仅存 `/tmp/h404-c02-pg/env.sh`（600），**未**写入 git。
- 联调断言拒绝商家/跑腿池/行程摘要中的寝室、床位、姓名、电话、送达码等字段泄露。
- 错误响应无堆栈、SQLSTATE、密码材料。
- `PROD_LOCKED`、`H404_LIVE_PAYMENT_ENABLED=0`、mock 支付/打印/企微/外呼保持开启限制。
- 未录入真实顾客 PII；未公网绑定；未采购云资源。
- 提交前 secret 扫描：无 `.env` 凭据、无私钥、无 token 入库。

## 已知限制

- 两家热食商家协议结算价仍未配置（ledger `unconfigured` 仍可见，与 B03-1 一致）。
- 无真机四角色截图；不能用概念图冒充。
- 无真实云备份/TLS 生产验收（仍属 C06 阻塞）。
- 未完成行程分页仍为低优先级既有事项。
- C03 及之后的真实支付沙箱/设备接入需另行授权。

## 可恢复检查点

- 本地分支 `feat/c02-integrated-test` @ 合并 `af93aec` + 本报告/测试提交（见 commit 列表）。
- 原始 `feat/a12-prod-readiness` @ `02eafd5`、`feat/b01-4-merchant-workbench` @ `b5dea03`、`wt-a12`/`wt-b` 工作树未改。
- `main` @ `bdaad70` 未改；GitHub 未推送。
- 临时 PG 数据目录在报告完成后删除。

## 下一任务

**C03 支付正式接入准备**：验签、回调持久化、幂等与重放防护、退款对账、双月卡合并支付账户规则；仅 Mock 或已授权沙箱；真实商户凭据/真实扣款需产品负责人另批。
