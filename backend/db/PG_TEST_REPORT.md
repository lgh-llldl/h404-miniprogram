# PostgreSQL 持久化基础 01 验收记录

## 第三轮 · 2026-12-25 合并 origin/main 后收尾验收

**2026-12-25，25 项数据库测试通过，0 失败，0 跳过；Mock、契约、SQL、smoke 与会员/购物车回归全部通过。** WSL2 Ubuntu 24.04，PostgreSQL 16.16，Node.js v22.23.5，npm 10.9.9，`pg` 8.23.1。分支 `feat/pg-persistence-01`，分支基线 `920708efff5c5222d767f43a6dda73f56e42ca6d`，合并 `origin/main` `2e11333e474f067926a6207cb90b75455c786408`。合并提交与 A01 收尾提交均在本地，未 push、未建 PR、未合并任何远端分支。数据库会话为 UTC。

本轮只收尾 A01：检查、合并最新 main、解决迁移器/检查器兼容、跑真实 PostgreSQL 与原有回归。真实商家做单、正式会员收费、真实支付、真实结算、自动外呼、正式线上发布均保持关闭；未占用 18080，未连接生产库，未修改 `C:\Users\li\Desktop\h404-miniprogram`。

### 合并、冲突与迁移编号

- `origin/main` 的 `0002_combined_membership.sql` 保持不变，SHA-256 仍为 `295e7175b908a7562fb302ca92f6d73f247f2e9cb496b91e41afd80eae533be6`，与 `git show origin/main:... | sha256sum` 一致。`0001_init.sql` 也未修改。
- 未提交的 `0002_persistence_guards.sql` 改名为 `0003_persistence_guards.sql`；文件字节未变，SHA-256 仍为 `1743bfe5a12ebca884b4b39c9f6865493b16fe0b1c40edfda3e96200d23f5474`。代码、测试、README、审查回复和本报告中的当前引用均已同步为 `0003`。
- 迁移器只对 `0001_init` 与 main 的 `0002_combined_membership` 允许最外层 `BEGIN/COMMIT`，在本进程内移除后由运行器统一事务和登记版本；校验和始终取原始文件字节。其他迁移仍拒绝顶层事务语句。
- `backend/db/checks/validate_migration.js` 的同一文件冲突按“两边意图都保留”合并：保留 main 对 `quotes_pass_leg`、`payments_has_target`、`payments_one_order_charge`、`payments_one_pass_charge`、`check_mock_payment_legs`、`check_noodle_posting` 等双会员/合并支付检查，以及 A01 的 `filesIn`、守卫片段检查、随机 schema 实跑和六个关闭开关断言。显式设置 `H404_PG_TEST_DATABASE_URL` 时实跑三版；未设置时明确只做结构检查，不启用 sudo、不建删数据库。
- `backend/db` 与 `.gitignore` 之外，会员、购物车、确认订单页、Mock、契约和前端文件与 `origin/main` 内容一致（`git diff --name-status origin/main -- . ':(exclude)backend/db' ':(exclude).gitignore'` 为空）。未新增或重做会员/购物车功能。

### 执行命令与结果

| 验收 | 命令 | 实际输出/结果 |
| --- | --- | --- |
| Git 状态 | WSL `git -c core.filemode=false status --short`、`git diff --name-only`、`git ls-files --others --exclude-standard` | 仅 `.gitignore`、`backend/db/checks/validate_migration.js` 为内容修改；`backend/db/` 下新增 A01 文件。`core.filemode=false` 下未出现 mode change；未使用 `git add -A`/`git add .`。 |
| 敏感扫描 | `find` 查 `.env*`/`*.pem`/`*.key`/`.npmrc`；`rg -l` 查非空 URL/密码/私钥/常见 token；`git check-ignore` 查 `node_modules` | 仅 `backend/db/.env.example`，其 `DATABASE_URL`、`PG*`、`H404_PG_TEST_DATABASE_URL` 均为空值；无 `.env`、私钥、npmrc、真实 token。仅测试夹具含 `postgresql://invalid:bad@localhost/h404_test` 和 `mock-*` 令牌。`node_modules` 由 `.gitignore` 第 1 行忽略。 |
| 连接与健康 | `backend/db`：`H404_DB_MODE=postgres H404_PG_PORT=18082 node health.js`；`curl` 探测 | 两次启动 PID 484、501，均输出 `PG01 health on http://127.0.0.1:18082/health`；`/health?ts=1`、`/api/v1/health` 返回 200、`OK`、`dbMode=postgres`；`/api/v1/orders` 返回 404。两次均 `SIGTERM` 停止并 `wait` 退出。 |
| 空库全量迁移 | 显式测试 URL + 随机 schema，`createTestSchema()`、`status()`、`migrate()` | 迁移前 0 表，状态 `0001_init:pending,0002_combined_membership:pending,0003_persistence_guards:pending`；迁移后 46 表，三版均 `migrated`；最终 `applied`。 |
| 迁移幂等 | 同一随机 schema 连续 `migrate()` 两次，比较 `schema_migrations` | 第二次三版均 `applied`，`history_stable true`；版本为 `0001_init,0002_combined_membership,0003_persistence_guards`，校验和前缀 `661e4fcf5409 / 295e7175b908 / 1743bfe5a12e`。 |
| seed 幂等 | 同一 schema `seed(db)` 两次 | 首次 `{"campuses":1,"buildings":1,"users":1,"user_roles":1}`；重跑 `{"campuses":0,"buildings":0,"users":0,"user_roles":0}`。 |
| DAL 读写 | `campuses(db).create/findById/setStatus` | `dal_create e2e_735cf86b 1 open`；`dal_read e2e_735cf86b 1 open`；`dal_update 2 closed`。 |
| 事务与保存点 | `db.withTransaction` 外层抛错；内层重复主键触发保存点回滚后外层继续提交 | 外层输出 `tx_rollback INTENTIONAL_ROLLBACK`、`tx_rollback_absent true`；内层 `savepoint_rollback 23505`、`savepoint_absent true`；外层提交 `savepoint_commit sp_after_a10f0e12`。 |
| 进程重启持久化 | 子进程 `tests/process.js write` 写入随机 schema，退出后另一子进程 `read` | 两次返回同一 `proc_0173f9ae-04df-4812-8ff4-48fbc994391a`，`same true`；未重启 PostgreSQL 服务或主机。 |
| 数据库全套 | WSL `backend/db`：`npm test` | TAP `1..25`，`tests 25`、`pass 25`、`fail 0`、`cancelled 0`、`skipped 0`，耗时 `7574.64345 ms`。 |
| Mock 契约 | `backend/mock`：`H404_MOCK_PORT=18081 npm test`、`npm run check:contracts` | `contract tests ok`；`openapi yaml parse ok`、`contract files ok`。 |
| SQL 检查 | 仓库根目录注入私有环境后 `npm --prefix backend/mock run check:sql` | `PostgreSQL applied 0001_init, 0002_combined_membership, 0003_persistence_guards`、`sql migration check ok`。 |
| 前端 smoke | 仓库根目录 `node scripts/smoke.js` | `smoke ok`。 |
| 会员回归 | 仓库根目录 `node scripts/vip.js` | 6 组 PASS，末行 `vip pages ok`。 |
| 购物车/确认订单回归 | 仓库根目录 `node scripts/cart-checkout.js` | 9 组 PASS，末行 `cart checkout acceptance ok`。 |
| 小卖部回归 | 仓库根目录 `node scripts/store.js` | 8 组 PASS，末行 `store ok`。 |
| `mock-mini` | `scripts/mock-mini.js` 是测试夹具，由上述会员/购物车/小卖部脚本 `require("./mock-mini").run(...)` 实际启动和关闭 | 三个调用方均通过；未单独执行空夹具。 |
| 旧本地库 | 只读查询 `h404_test`、`h404_pgtest` 的 `schema_migrations`；`npm run status`（应用库） | 两库 public 均有 46 表，历史为 `0001_init:661e4fcf5409,0002_persistence_guards:1743bfe5a12e`。`npm run status` 报 `PG01 MIGRATION_HISTORY_MISMATCH` 并退出 1；未删库、未重建、未改写历史。 |

### 支付规则与 PG01-03 兼容

main 的 DB_ER 1.4.1 写明“迁移前检查……每个订单的重复未关闭支付”，main 的 Mock 也对未结束支付换渠道返回 `PAYMENT_PENDING`；因此同一业务单只允许一笔未关闭支付。A01 的 PG01-03 原并发样例同时插入两笔 pending，与 main 规则冲突。本轮按 main 已书面确认的规则调整测试，并保留 0003 的 `succeeded` 唯一索引作为额外防线：

- 一笔未关闭尝试 + 一笔已关闭/失败尝试可并存；两笔并发确认仍只有一笔 `succeeded`。
- main 0002 对重复未关闭支付整版回滚；0003 对旧数据中的重复成功支付整版回滚。
- 未新增商业参数，未修改 main 的 0002 文件或 Mock 行为。

### 校验和

| 版本 | SHA-256 |
| --- | --- |
| `0001_init` | `661e4fcf5409393332420a02fc6aa037f7904ec5751ad6827872b7ea9767ad46` |
| `0002_combined_membership` | `295e7175b908a7562fb302ca92f6d73f247f2e9cb496b91e41afd80eae533be6` |
| `0003_persistence_guards` | `1743bfe5a12ebca884b4b39c9f6865493b16fe0b1c40edfda3e96200d23f5474` |

`0002_combined_membership` 的校验和与 `origin/main` 原始文件一致；`0003` 的校验和与合并前 `0002_persistence_guards` 一致。

### 遗留问题

- PG01-02、PG01-05、PG01-07、PG01-10 仍按第二轮结论暂缓，需产品负责人或对应模块确认后再定业务规则；本轮未擅自补规则。
- 本机 `h404_test` 与 `h404_pgtest` 的 public 历史仍是旧 `0002_persistence_guards` 顺序，不能直接对新文件列表执行 `migrate`；按只读遗留库保留，后续如要升级需另行评审并选择新库或明确迁移路径。
- 0003 的 `payments_one_succeeded_*` 索引在 main 0002 的“一笔未关闭支付”约束下是额外防线；合并顺序下通常由 0002 先拦截。保留是为了兼容审查结论和历史前向修复，不据此放宽 main 规则。
- 未 push、未创建 PR、未合并任何远端分支；未验证云连接、真实支付、通知恢复、容量、真机、备份恢复或 PostgreSQL 服务/主机重启。
- 健康服务只验证了 Node 进程停止/重启和数据库重连；跨进程数据持久化由独立写读进程验证。

---

## 第二轮 · Antigravity 审查后复验

> 说明：以下第二轮、第一轮记录写于合并 `origin/main` 之前，其中的 `0002_persistence_guards` 是当前 `0003_persistence_guards.sql` 的合并前名称；文件字节与 SHA-256 未变。

**2026-12-24，24 项通过，0 失败，0 跳过。** WSL2 Ubuntu 24.04，PostgreSQL 16.16，Node.js v22.23.5，npm 10.9.9，`pg` 8.23.1。分支 `feat/pg-persistence-01`，基线 `920708efff5c5222d767f43a6dda73f56e42ca6d`，测试对象为未提交工作树。以下均为北京时间，数据库会话为 UTC。详见[逐条审查回复](PG_REVIEW_RESPONSE.md)。

本轮仅改 `backend/db/`。保留前轮已有变更。未改 0001、Mock、契约、前端或商品，未使用 18080。两个模拟支付渠道保持开启，真实商家做单、正式会员收费、真实支付、真实结算、自动外呼、生产发布均关闭。

### 执行命令与结果

WSL Bash 在仓库根目录进入 `backend/db`，用 `set -a`、`source /root/.h404-pg01.env`、`set +a` 注入私有环境。测试连接只使用显式 `H404_PG_TEST_DATABASE_URL`。下表记录实际执行的命令，健康服务两轮均在本机后台启动，探测结束后向该轮 PID 发送 SIGTERM 并等待退出。

| 验收 | 目录与命令 | 观察结果 |
| --- | --- | --- |
| 1. 连通与健康 | `backend/db` 执行 `H404_DB_MODE=postgres H404_PG_PORT=18082 node health.js`，用 `curl -sS -w ' %{http_code}' 'http://127.0.0.1:18082/health?ts=1'` 等探测 | 两轮 `/health`、`/health?ts=1`、`/api/v1/health`、`/api/v1/health?ts=1` 均返回 200、`OK`、`dbMode=postgres`。`/api/v1/orders` 为 404。#15 另测错误方法、子路径为 404，关闭连接池后为 503、`DB_UNAVAILABLE`、`data=null`。 |
| 2. 空库全量迁移 | `backend/db` 执行 `npm test` 的 #16 及 `node checks/validate_migration.js`，另用 Node 调用 `createTestSchema()`、`status(pool)`、`migrate(pool)` 复核 | `h404_pgtest` 的 public 为 0 表。随机空 schema 独占搜索路径，0 表变 46 表。两版均从 pending 到 migrated，重跑和最终查询均为 applied。两个进程并发时只有一个执行两版。 |
| 3. 存量升级、迁移幂等 | `backend/db` 依次执行 `npm run status`、`npm run migrate` 两次、`npm run status`、`env -u DATABASE_URL node cli.js status` | 17:08:22–17:08:27，`h404_test` 的 0001 始终 applied，0002 依次 pending、migrated、applied。用 PG 系列变量读取结果相同。#16 对比重跑前后的全部历史、时间戳和校验和。 |
| 3. seed 幂等 | `backend/db` 执行 `npm run seed` 两次，另见 #23–24 | 存量库两次均四表各 0 行新增。空 schema 首次校区、楼栋、顾客和角色各 1 行，重跑各 0 行。已有异 ID 的同名楼栋、同范围角色时两次各 0 行，原 ID、关闭及停用状态均保留。 |
| 4. DAL 读写 | `backend/db` 执行 `npm test`，#2 | 参数绑定写入和整行读回一致，版本从 1 到 2，旧版本条件更新未命中。唯一键和检查约束分别返回 23505、23514。 |
| 5. 事务和保存点 | 同一套件 #3–5、#7、#17–22 | 业务记录和 outbox 共同回滚，其他连接看不到未提交数据。内层唯一冲突只撤回保存点内写入，外层可继续提交。保存点清理失败保留根因、整笔回滚并弃连接。失败 DDL 不留版本，校验漂移、非法事务及不明基线均被拒绝。 |
| 6. 服务重启与持久化 | 17:08:38–17:08:40 两次启动上述健康进程，执行 `kill -TERM "$pid"`、`wait "$pid"` 并重新读库。另见 #6 | 原 PID 646 退出后启动 PID 678。用独立 Node 进程读取 8 张表，两轮摘要一致。#6 另由一个进程提交随机校区并退出，另一个进程读回同 ID、同内容。未重启 PostgreSQL 服务或主机。 |
| 7. Mock 回归 | WSL `backend/mock` 执行 `H404_MOCK_PORT=18081 npm test`、`npm run check:sql`、`npm run check:contracts` | `contract tests ok`。SQL 输出 `PostgreSQL applied 0001_init, 0002_persistence_guards`、`sql migration check ok`。契约输出 `openapi yaml parse ok`、`contract files ok`。 |
| 全量测试 | WSL `backend/db` 执行 `for f in *.js tests/*.js checks/*.js; do node --check "$f"; done` 和 `npm test` | 17:09:34–17:09:54，语法检查通过，TAP 合计 24/24，耗时 18640.314281 ms。 |
| 补充回归 | 仓库根目录在 WSL 执行 `node scripts/smoke.js`，Windows Node v24.19.0 执行 `node backend/db/checks/validate_migration.js` | WSL 到 17:09:56 完成，输出 `smoke ok`。Windows 未设置测试 URL，明确输出仅结构检查，两版通过。WSL 负例 `H404_PG_TEST_DATABASE_URL=invalid node checks/validate_migration.js` 按预期非零退出，无静默降级。 |

### 约束与历史数据证据

`backend/db` 单跑 `node --test tests/guards.test.js` 通过 7/7。完整套件中对应 #8–14。

- **重派与防重**　0001 先报 `23505 delivery_items_merchant_order_id_key`。带已取消明细升级后，保留旧行并写入替代任务明细，重复有效明细被 `delivery_items_active_merchant_order` 拒绝。重复恢复旧任务也被拒绝。
- **模拟支付**　订单和会员购买单各保留两条不同渠道的尝试。每组两个事务均已开始后竞争，各 1 成功、1 个 23505。测试另写 2 条重复支付对账记录。在 0001 预置重复成功数据后，0002 失败，旧约束、4 条原始支付和 0001 历史完整，0002 仍 pending。
- **关联与索引**　4 处费率引用、任务与跑腿、配送明细同主单、明细版本、唯一在组归属、会员退款排他性均覆盖正反例。8 条 `EXPLAIN (FORMAT JSON)` 在事务内设 `SET LOCAL enable_seqscan = off` 后命中对应索引，仅表示可用性，未衡量生产吞吐或默认计划。
- **数据保留**　对 `campuses`、`users`、`user_roles`、`buildings`、`channel_pricing`、`membership_plans`、`runner_trip_fee_tiers`、`feature_gates` 依序读取全列并按前 3 列排序，各有 2、1、1、1、2、2、10、8 行。Node 将结果按表名组成对象，对 JSON 序列化文本计算 SHA-256。升级前、迁移和 seed 重跑后、两次启动服务时均为 `041a40c02a63add1ad4de1828b0643615988da6adca29e1d32d8b7119456bee4`。

`sha256sum migrations/*.sql` 与 `schema_migrations` 查询一致。

| 版本 | SHA-256 | 存量库首次应用时间 |
| --- | --- | --- |
| `0001_init` | `661e4fcf5409393332420a02fc6aa037f7904ec5751ad6827872b7ea9767ad46` | 16:46:40.597 |
| `0003_persistence_guards`（合并前名 `0002_persistence_guards`） | `1743bfe5a12ebca884b4b39c9f6865493b16fe0b1c40edfda3e96200d23f5474` | 17:08:24.402 |

17:10:23–17:10:27 再查 `pg_tables`、`pg_namespace`、`pg_constraint`、`information_schema.columns` 和开关。存量库 46 表，未验证约束 0，金额和时间列类型异常 0。订单、支付、退款、outbox 各 0 行。测试库 public 表数 0，临时 schema 残留 0。18081 与 18082 均无监听进程。

本轮无生产发布。尚未验证云连接、真实支付、通知恢复、业务端到端、容量、真机或备份恢复。失败迁移按版本事务回滚，已应用版本通过后续迁移前向修复，不能删除重派记录来恢复旧唯一键。见[运行说明](README_PG.md#失败与回滚)。

---

## 第一轮历史记录（仅 0001）

2026-12-24，A 组，分支 `feat/pg-persistence-01`。基线 `920708efff5c5222d767f43a6dda73f56e42ca6d`，本轮测试对象为该基线上的未提交工作树。时间为北京时间。

**结论**　数据库套件 13 项全部通过。原 Mock、契约文件和 smoke 回归通过。仅验证本地 PostgreSQL 基础设施与原 Mock 的兼容性，业务接口仍由内存 Mock 提供。

### 环境与范围

- WSL2 Ubuntu 24.04，PostgreSQL 16.16，Node.js v22.23.5，npm 10.9.9，`pg` 8.23.1。Windows Node.js v24.19.0，npm 11.17.0。
- 本机 `h404_test` 用于空库迁移、重跑和持久保留测试夹具。独立 `h404_pgtest` 用于隔离测试。两个库均由现有服务提供，本轮未创建或删除数据库。
- 变更限于 `backend/db` 的独立包、脚本、测试、文档与根 `.gitignore`。保留原始 0001、SQL 检查器、前端、商品、Mock 和 B 组契约。未启动真实商家做单、正式会员收费、真实支付、真实结算、自动外呼或正式发布。

### 实际命令与结果

复现步骤及连接变量见 [README_PG.md](README_PG.md)。以下输出未包含凭据。首次建库时间为 16:46:40，最终套件与回归在 16:53:09–16:53:19 完成。

| 工作目录与环境 | 命令 | 观察结果 |
| --- | --- | --- |
| WSL `backend/db` | `npm ci --ignore-scripts --no-fund --no-audit --registry=https://registry.npmjs.org --prefer-offline` | 锁文件安装 14 个包，所有新增 JS 通过 `node --check` |
| WSL `backend/db` | `npm run status` → `npm run migrate` 两次 → `npm run status` | `0001_init` 依次为 pending、migrated、applied、applied。首次 status 后 public 表数仍为 0，迁移后 46 张表，版本记录 1 条 |
| WSL `backend/db` | `env -u DATABASE_URL node cli.js status` | 仅使用 PG 系列变量也读到相同版本与校验和。连接池会话为 UTC |
| WSL `backend/db` | `npm run seed` 两次 | campuses、buildings、users、user_roles 首次各新增 1 行，第二次各 0 行。重装依赖后再次执行仍各 0 行 |
| WSL `backend/db` | `npm test` | 13 通过，0 失败，0 跳过，最终耗时 8784.414647 ms |
| WSL `backend/db` | `H404_DB_MODE=postgres H404_PG_PORT=18082 node health.js`，另用 curl 探测 | 两个健康路径均 200，`/api/v1/orders` 为 404。另用关闭后的连接池验证 503、`DB_UNAVAILABLE`、`data=null`。未选择 postgres 或指定保留端口时启动被拒绝。测试进程已退出 |
| Windows、WSL `backend/mock` | 设置 `H404_MOCK_PORT=18081` 后执行 `npm test` | 均得到 `contract tests ok` |
| Windows 仓库根目录 | `npm.cmd --prefix backend/mock run check:sql` | `sql migration check ok`。Windows 缺少 psql，只跑了结构检查。实际 SQL 另由 WSL 的 PostgreSQL 套件执行 |
| WSL `backend/mock` | `npm run check:contracts` | `openapi yaml parse ok`、`contract files ok` |
| Windows、WSL 仓库根目录 | `node scripts/smoke.js` | 均为 `smoke ok` |

原文件和数据库中的 SHA-256 一致，均为 `661e4fcf5409393332420a02fc6aa037f7904ec5751ad6827872b7ea9767ad46`。直接查库得到 2 条频道定价、2 个会员方案、10 档报酬、6 个关闭开关。两种支付 Mock 开启。orders、payments、outbox_events 各为 0 行。

### 自动化证据

- [迁移与数据](tests/migration.test.js)共 7 项。两个独立 Node 进程同时迁移空 schema，只有一个执行版本。重跑保持版本时间不变。测试副本中故意让首版和后续版分别除零失败，检查 DDL、种子及历史回滚，修复后可重试。验证缺失文件、校验漂移、重复编号、脚本自行提交、旧占位校验值、定价和开关约束及 seed 保留既有修改。
- [数据访问与事务](tests/dal.test.js)共 6 项。覆盖配置隔离、参数绑定、行数语义、版本条件更新、约束、事务隔离和 outbox 一起回滚、嵌套唯一冲突后外层继续提交、外层回滚已释放的保存点、吞掉 SQL 异常时拒绝误报成功。一个 Node 进程提交并退出，第二个进程读回同一随机 ID 和整行数据。
- 最后检查 `h404_pgtest` 中测试 schema 数为 0，public 表数为 0。临时迁移文件使用副本并已清理。

### 复测说明与边界

Windows 的 `python3` 应用别名返回 9009，首次契约文件检查失败，切到 WSL 后通过。Windows Mock 结束后，18081 处于 TIME_WAIT，WSL 两次绑定报 EADDRINUSE，端口释放后在原端口复测通过。未终止其他进程或更改系统网络配置。

未执行原 SQL 检查器的建库删库分支。未验证 PostgreSQL 服务或整机重启、备份恢复、线上部署、容量、真机 UI、真实支付和履约。当前跨进程证据只覆盖 Node 进程重启。B 组无需调整契约。后续接入订单持久化时需单独验证业务状态和真实 outbox 事件同事务提交、幂等与并发行为。回滚及旧库处理见 [运行说明](README_PG.md#失败与回滚)。
