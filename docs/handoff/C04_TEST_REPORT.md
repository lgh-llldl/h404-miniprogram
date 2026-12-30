# C04 消息、打印、电话与设备接入准备报告

**结论**　在隔离特性分支 `feat/c04-notification-readiness`（基线 `feat/c03-payment-readiness` `4d59fb29f5ad52f9736071f824596f005f26a267`）上，基于 B02-1 事件消费与 B04-1 模拟打印，新增模拟外部投递层：企业微信自建应用、顾客订阅消息、云打印、电话提醒四类适配器（全部 mock），持久化出站队列、指数退避、幂等、回执未知先查单、死信与管理员受控补发、失败告警去重、审计追溯、补打授权，以及按管理员「门店 × 业务 × 北京时间时段」配置的超时提醒/电话计划（无任何硬编码默认时长）。全量回归 **289/289**、B03-1 **4/4**、C02 **5/5**、工作台 **13/13**、通知 **33/33**、打印 **9/9**、Mock 契约与会员通过；新增 C04 Mock **11/11**、C04 真实本地隔离 PG **5/5**。真实企微、真实订阅消息、真实打印机、真实电话、真实云端与真机均为**未验证**。`PROD_LOCKED` 保持开启。GitHub **未推送**。

原始输出摘要见 [C04_RESULTS.txt](C04_RESULTS.txt)。

## 任务目标与基线

- 目标：在不触碰真实供应商、设备和生产锁的前提下，为消息、打印、电话与设备接入做好模拟准备，并验证去重、重试、审计、死信、补打权限与可配置超时。
- 基线：`feat/c03-payment-readiness` `4d59fb29f5ad52f9736071f824596f005f26a267`。
- 保留未改：`main` `bdaad70`、`feat/a12-prod-readiness` `02eafd5`、`feat/b01-4-merchant-workbench` `b5dea03`、`feat/c02-integrated-test` `c6f9697`、`feat/c03-payment-readiness` `4d59fb2`。
- 开工前已阅读：`AGENTS.md`、`docs/DEVELOPMENT_STANDARD.md`（重点第 08、09 节）、B02-1、B04-1、B03-1、C02、C03 报告。
- 执行机：Grok Bot 云电脑，Node v24.24.0，`pg` 8.23.1，PostgreSQL 17.12（Debian 17.12-0+deb13u1），仅 `127.0.0.1:55495`，SCRAM-SHA-256，非超户 `c04_test`（rolsuper=f，rolcreatedb=f）。
- 时间：2026-12-27（UTC+8）。

## 改动文件清单

| 路径 | 说明 |
| --- | --- |
| `backend/b-notify/adapters.js` | 四类模拟适配器与载荷构造：企微定向到成员（拒绝 @all/广播）、订阅消息须有授权 grant、云打印按 merchantId 绑定设备、电话固定话术不含学生信息；敏感字段/手机号过滤；`PROD_LOCKED` 与 live 模式拒绝 |
| `backend/b-notify/dispatch.js` | 单写本地 JSON 出站队列（原子 rename）：幂等键去重、发送前持久化 unknown、指数退避（策略必须显式给出）、有限次数后死信、回执未知先 query、失败告警按 job 去重、管理员审计查看与受控补发（confirm+原因+requestId 幂等） |
| `backend/b-notify/reminders.js` | 超时提醒/电话计划：管理员配置规则按 subject（商家/跑腿）、门店、业务、时段（支持跨午夜）匹配；节点顺序校验；电话须显式冷却与每小时上限；未配置则 `unconfigured` 不排程；执行前重读当前状态，已接单/已取消则取消未执行节点 |
| `backend/b-notify/reprint.js` | 补打授权层：默认无人可补打，管理员显式授权/撤销并审计；仍叠加 B04-1 的 `canReprint`、本店范围、确认、原因、请求号幂等 |
| `backend/b-notify/c04.js` | `createDelivery` 入口：从 B02-1 trace 消息与 B04-1 打印批次导入队列；只在 `consumer.sync()` 提交之后调用，不进入 A 侧订单事务 |
| `backend/b-notify/tests/c04_notify.test.js` | C04 Mock 专项 11 项 |
| `backend/b-integration/c04-notify.test.js` | C04 真实本地隔离 PG 专项 5 项 |
| `docs/handoff/C04_TEST_REPORT.md` / `C04_RESULTS.txt` | 本报告与结果摘要 |

未改：迁移 `0001`–`0022`（未新增 `0023`，C04 状态保存在 B 侧本地队列文件，不写核心表）、B02-1/B04-1 既有代码、顾客小程序 UI、`data/menu.js`、已确认业务规则、OpenAPI。

## 分支与 commit

| 对象 | 值 |
| --- | --- |
| 分支 | `feat/c04-notification-readiness`（本地 only） |
| 基线 | `4d59fb29f5ad52f9736071f824596f005f26a267` |
| 代码/测试提交 | `1e97c0a` |
| 报告提交 | 见本文件所在提交（`git log --oneline feat/c04-notification-readiness`） |
| 远端 | **未 push**，未开 PR，未合并 |

## 实际执行命令

```bash
cd /workspace/h404/h404-import
git checkout -b feat/c04-notification-readiness feat/c03-payment-readiness   # 4d59fb2

# 临时 PG 17.12：仅 127.0.0.1:55495，SCRAM，非超户 c04_test
# 库 h404_pgtest_c04 与 h404_pgtest_b031，数据目录 /tmp/h404-c04-pg/data
source /tmp/h404-c04-pg/env.sh
cd backend/db && npm ci --offline --ignore-scripts --no-audit --no-fund
node checks/validate_migration.js && npm test

export H404_PG_TEST_DATABASE_URL="$H404_B031_DATABASE_URL"
node --test ../b-integration/first-order.test.js
source /tmp/h404-c04-pg/env.sh
node --test ../b-integration/c02-integrated.test.js
node --test ../b-integration/c04-notify.test.js

export H404_MOCK_SERVER=$PWD/../mock/server.js H404_DB_MODE=memory H404_MOCK_HOST=127.0.0.1
node --test ../workbench/tests/*.test.js
node --test ../b-notify/tests/flow.test.js ../b-notify/tests/lease.test.js \
  ../b-notify/tests/recovery.test.js ../b-notify/tests/rules.test.js
node --test ../b-notify/tests/printer.test.js
node --test ../b-notify/tests/c04_notify.test.js
PYTHONPATH=/tmp/h404-c02-pg/pyyaml/extract/usr/lib/python3/dist-packages node ../mock/scripts/validate_contracts.js
node ../mock/tests/contract.test.js
node ../mock/tests/membership.test.js
node ../b-notify/tests/preview.js | cmp - ../docs/handoff/B04-1_PREVIEW.html
```

说明：系统 Python 无 PyYAML，首次 `validate_contracts.js` 因 `ModuleNotFoundError: No module named 'yaml'` 退出 1；改用 C02 期间解压的 PyYAML 6.0.2（`PYTHONPATH`）后通过。这是环境依赖问题，不是契约失败。

## 测试通过 / 失败 / 跳过

| 套件 | 环境 | pass | fail | skipped |
| --- | --- | ---: | ---: | ---: |
| `backend/db` npm test | 真实本地隔离 PG 17.12 | 289 | 0 | 0 |
| B03-1 first-order | 真实本地隔离 PG 17.12 | 4 | 0 | 0 |
| C02 integrated | 真实本地隔离 PG 17.12 | 5 | 0 | 0 |
| **C04 PG 专项** | 真实本地隔离 PG 17.12 | 5 | 0 | 0 |
| workbench | Mock 内存 | 13 | 0 | 0 |
| b-notify core | Mock | 33 | 0 | 0 |
| b-notify printer | Mock | 9 | 0 | 0 |
| **C04 Mock 专项** | Mock | 11 | 0 | 0 |
| mock validate_contracts | Mock | 通过 | 0 | 0 |
| mock contract | Mock | 通过 | 0 | 0 |
| mock membership | Mock | 通过 | 0 | 0 |
| B04-1 样张 cmp | 离线 | 一致 | 0 | 0 |

node:test 合计：**289 + 4 + 5 + 5 + 13 + 33 + 9 + 11 = 369** 通过，0 失败，0 跳过。

## 证据：C04 能力验证摘要

1. **适配器与模拟锁**：`APP_ENV=prod`/`NODE_ENV=production` → `PROD_LOCKED`；`H404_WECOM_MODE`/`H404_PRINT_MODE`/`H404_VOICE_MODE`/`H404_NOTIFICATION_MODE` 为 live → `INVALID_DEPLOY_CONFIG`。企微载荷 `toUser` 定向、`toParty=null`，工作台链接标记需重新鉴权；电话话术固定为「您好，您有待处理的 H404 订单，请打开工作台确认。」
2. **事件流端到端（Mock 与 PG）**：跨店热食手动接单后，B02-1 路由消息映射到企微/订阅适配器，B04-1 两店打印批次进入云打印适配器（两店各一）；重复导入不新增、不重发。
3. **重试与退避**：可重试失败按 5s → 15s → 45s（测试策略 base 5000ms、factor 3、上限 60000ms）退避，未到期不执行，恢复后成功；每次尝试写入审计。
4. **死信与告警**：达到 `maxAttempts` 进入死信并产生一条 `NOTIFY_DEAD_LETTER`；永久失败一次即死信 `NOTIFY_PERMANENT_FAILURE`；告警按 job 去重。商家/负责人不能查看或补发死信；管理员补发须 confirm、原因、requestId，同 requestId 重放只记一次。PG 用例中死信期间订单仍为 `paid`。
5. **回执未知**：发送前先持久化 `unknown`；未知结果下一轮先 query。查到已送达不重发；确认未送达才按退避重试；持续未知进入死信并告警 `NOTIFY_RECEIPT_UNRESOLVED`。模拟进程异常（provider 抛错）同样按 unknown 处理并查询。
6. **订阅消息**：同一授权 grant 只发送一次，第二次 `SUBSCRIPTION_GRANT_CONSUMED` 跳过；无授权 `SUBSCRIPTION_NOT_AUTHORIZED` 跳过。
7. **超时提醒与电话**：未配置规则时计划为 `unconfigured`，不产生任何提醒；规则必须由审计管理员配置，按门店、业务、北京时间时段匹配，其他门店或业务不回退默认值；节点必须严格递增；电话必须同时给出冷却和每小时上限。已接单的计划取消未执行节点；电话任务排队后接单，发送前复核状态并取消；没有状态读取函数时超时任务延后而不是盲发；冷却期内或无已同意且在岗联系人时跳过电话并告警人工跟进。测试中的秒数均为测试夹具显式配置值，不是产品默认值。
8. **补打权限**：默认拒绝 `REPRINT_NOT_GRANTED`；商家不能给自己授权；管理员授权后仍需 B04-1 `canReprint`；同请求号重放返回同一补打批次；撤销后再次拒绝。授权、撤销、拒绝、执行均审计。
9. **不阻塞订单事务**：C04 投递在消费提交之后运行；PG 用例中适配器每次发送人为延迟 300ms，订单仍保持 `paid`，下单接口不经过适配器。

## 环境区分

| 类别 | 状态 |
| --- | --- |
| 模拟（Mock）企微 / 订阅消息 / 云打印 / 电话 | 已验证（本地模拟 transport） |
| 真实本地隔离 PostgreSQL 17.12 | 已验证（127.0.0.1:55495） |
| 真实企业微信自建应用 / 真实订阅消息 | **未验证** |
| 真实云打印机 / 设备回执 | **未验证** |
| 真实电话 / 语音通知 | **未验证** |
| 真实云端 TEST/PROD | **未验证** |
| 微信开发者工具 / iOS / Android 真机 | **未验证** |

## 隐私与安全

- 出站载荷只含订单引用、收件主体引用和 B02-1 已过滤摘要；构造时拒绝寝室、床位、地址、取送码、手机号样式内容。追踪结果断言不含 roomNo、bedLabel、contactPhone、deliveryCode、pickupCode、寝室。
- 死信、告警、追溯仅审计管理员可读。
- 队列文件以 0600 写入；临时 PG 口令随机生成，仅存 `/tmp/h404-c04-pg/env.sh`（600），不入库。
- 提交前 secret 扫描无命中；无真实凭据、无真实顾客信息。
- `PROD_LOCKED` 保持；未发送真实消息、未打印、未拨号、未部署、未采购。

## 已知限制与需产品负责人决定的事项

1. C04 队列与超时计划保存在 B 侧本地单写 JSON 文件，适合单实例 worker；多实例互斥、数据库级租约需后续与 A 组评审（如需落库，另提 additive 迁移）。
2. 模拟 transport 的“供应商真实状态”在内存中，进程重启后查询结果不能代表真实供应商查单；真实供应商的幂等键与查单接口需联调确认。
3. 超时提醒/电话的正式时长、时段划分、冷却、频率上限、值班联系人均未确定，须由管理员按门店、业务、时段配置；未配置时不会启用电话。
4. 企微自建应用、订阅消息模板、云打印厂商与设备型号（含既有出餐一体机兼容性）、电话供应商资质与费用均未取得，真实发送/打印/拨号前需明确批准测试对象、设备和成本。
5. 补打授权目前是 C04 本地授权记录，尚未接入管理员工作台界面。
6. 跑腿超时提醒的收件人目前以值班引用占位，正式值班联系人映射待确认。
7. 两家商家协议结算价仍待配置（延续 B03-1）；C06 三项上线阻塞不变。

## 可恢复检查点

- 分支 `feat/c04-notification-readiness`，代码/测试提交 `1e97c0a`，报告提交见分支 HEAD。
- 基线 `feat/c03-payment-readiness` `4d59fb2` 未改。
- 临时 PG 在交付后停止并删除 `/tmp/h404-c04-pg`。

## 下一任务

**C05 并发和容量验证**：构建登录/浏览/报价/下单/支付/领取/状态查询流量模型，本地隔离压测吞吐、p50/p95/p99、错误率、连接池、慢查询与库存/结算一致性；不压测公网或生产。
