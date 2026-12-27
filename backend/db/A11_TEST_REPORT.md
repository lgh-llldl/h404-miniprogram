# A11 本机 TEST 验收记录

2026-12-26，feat/pg-a11-cloud-test，基线 3180164。Node 24、PostgreSQL 17，127.0.0.1:5441。未购资源或上云，未启用真实支付、结算、通知、商家做单、外呼或正式发布。

## 审计修复回归

* 指定 h404_pgtest_a11 上 npm test 共 248 项通过，0 失败、0 跳过。backend/mock 的 check:sql、check:contracts、npm test 和 membership.test.js 均通过。根目录 smoke、cart-checkout、store、vip 及两项 Git 差异检查通过。

* 默认测试覆盖占用端口时启动失败、错误实例拒绝、监督器重启后实例更换，以及带时间戳的 child_exit 计数和本地告警文件。大日志用例把一条近期异常置于读取范围外，另一条放在尾部。
* 同快照清单与归档分别校验 SHA-256。备份后向源表追加金额，再恢复并按清单核对。另测清单和归档分别被篡改时拒绝恢复。
* 缺失数据库的 HTTP 请求验证 503 DB_UNAVAILABLE。分类测试覆盖 3D000、28P01、28000 和连接失败消息，保留 23505 约束错误语义。
* 另在独立的本机 PostgreSQL 17 实例上使用 35984 端口、SCRAM 认证和 NOSUPERUSER NOCREATEDB 角色执行 A11 定向测试，6 项通过。未重跑已有订单的专库一次性写入流程。

## 审计前执行记录

* backend/deploy 下用仓库外 TEST 文件执行 node --env-file="$HOME/.h404/test.env" deploy.js。首次创建 h404_test_a11 并顺序迁移 0001–0020。重跑全部 applied，写入业务数据后再次部署仍为 20 条。git diff --exit-code origin/main -- backend/db/migrations 无差异。
* backend/db 下设置指定 H404_PG_TEST_DATABASE_URL 指向 h404_pgtest_a11，npm test 共 247 通过，0 失败、0 跳过，47764 ms。含原 242 项及新增 5 项。单跑 node --test tests/a11_deploy.test.js 通过 5 项。在随机 schema 模拟校验和漂移，重跑拒绝且就绪检查失败。
* backend/mock 下 npm run check:sql、npm run check:contracts、npm test、node tests/membership.test.js 全通过。根目录 node scripts/smoke.js、node scripts/cart-checkout.js、node scripts/store.js、node scripts/vip.js 全通过，另执行 node scripts/home-v2.js 正常退出。
* 专库另执行一次性用例，1 项通过。要求订单为空、端口空闲且日志文件不存在。已有验收数据时使用默认随机 schema 测试复跑，禁止清库。

~~~sh
cd backend/db
A11_LIVE_E2E=1 A11_LOG="$HOME/.h404/live.log" node --env-file="$HOME/.h404/test.env" --test --test-name-pattern=一次性 tests/a11_deploy.test.js
~~~

## 实测结果

|项目|结果|
|---|---|
|HTTP 业务链|热食跨店报价、下单、mock 支付、重复回调、商家接单和备好、outbox claim/ack、模拟出账及审核、管理员账本和跑腿收益查询通过。通知仅测试消费确认|
|隔离|顾客查商家订单或管理员账本、商家查他店账单、跑腿查他人收益均 403|
|配送边界|PG 下创建行程、抢单、取货、送达的 /deliveries/* 写请求均 404，待 A06-2。数据库夹具并发两次抢单仅一次成功，事务完成取送和行程，未验证 HTTP 配送闭环|
|探针与故障|正常 healthz、readyz 均 200。缺迁移 readyz 503。连接本机关闭端口时 healthz、原 /api/v1/health 为 200，readyz 和商品 API 为 503，业务码 DB_UNAVAILABLE。告警文件记录就绪异常和模拟 5xx。未停共享 PG|
|进程恢复|专库测试对监督器的 API 子进程发送 SIGKILL，新 PID 就绪后账本、收益仍可查。另测 SIGTERM 退出 0。用被拒绝的 PROD 配置模拟启动失败，6 次后 crash_loop 退出 1，未启动生产服务|
|备份|写入后 backup.js 生成 219449 字节 custom 归档。restore_drill.js 验 SHA-256 后新库恢复，源和副本 57 张表行数、39 个 _fen 列汇总一致。订单 1 笔共 1600 分，结算单 3 张合计 750 分，outbox 19 行。演练库剩余 0。自动化另测篡改拒绝、保留数和仓库内路径拒绝|

## 本机资源快照

CPU 为 ps 进程生命周期均值，启动期很短。PG 为目标库除监控外的会话合计，包含测试客户端，不含共享实例后台进程。RSS 未去除共享页。池按同库应用名统计。

|采样|API CPU / RSS|PG CPU / RSS|连接数 / 活跃 / 上限|工作盘已用 / 可用字节|
|---|---|---|---|---|
|专库 E2E 重启后读取账本|63.1% / 69852 KiB|33.3% / 82128 KiB（2 会话）|2 / 0 / 5|11.74% / 111514329088|
|另启监督器约 1 秒后单跑 monitor.js|8.8% / 68108 KiB|0% / 18424 KiB（1 会话）|1 / 0 / 5|11.84% / 111373799424|

专库 pg_database_size 为 12244659 字节。E2E 请求结束日志连接数最大 2，等待数最大 0。首次采样后监督器补充异常退出事件，现版本在强杀后一分钟内预期产生本机告警。快照不能推断 A10 突发饱和已解决。PM2、systemd、Docker 与云托管只交付模板。B 组后续需在批准环境复测通知、持续 Worker、网络与容量。


## 协调方独立复验（修复后，2026-12-26 13:36–13:40 Asia/Shanghai）

以下为本协调方在本机隔离环境重新执行的结果，与上文 Codex 执行批次分开记录。

* 全新 TEST 库：删除并重建 `h404_test_a11`（仅本任务自建的隔离库），`deploy.js` 首次执行 20 个迁移全部 `migrated`（0001→0020 顺序），第二次执行 20 个全部 `applied`（幂等）。`git diff --exit-code origin/main -- backend/db/migrations` 无差异，逐文件 `cmp` 一致。
* 专库一次性 E2E：1/1 通过（下单→模拟支付→重复回调 409→商家接单/备好→outbox claim/ack→模拟结算→管理员账本→跑腿收益查询；顾客/商家/跑腿越权均 403；`/deliveries/*` 写请求 4 次 404，如实记录 A06-2 未接入）。18111 端口被另一个 TEST 实例占用时，该用例在写入前以 `startup_failed` 终止，专库订单数保持 0。
* 备份与恢复演练：归档 219856 字节，同时生成 `.manifest.json` 与 `.sha256`（归档 SHA-256 `2b168a27…1b96`，清单 SHA-256 `fb3b3318…54eb`）。`restore_drill.js` 恢复到新建 `h404_drill_*` 库：ok=true，57 张表行数、39 个 `_fen` 金额列汇总与备份时点清单一致（orders 1 行 total_fen 1600；payments 1 行 amount_fen 1999；settlement_entries 8 行 amount_fen 2749；outbox_events 19 行；合计 270 行）。备份后向源库新增表再演练，仍 ok=true（按清单对账）。篡改归档后演练退出码 1。演练库剩余 0。
* 进程与数据库重启：监督器下 API 子进程 SIGKILL 后自动拉起新 PID，`/healthz`、`/readyz` 200，跑腿收益仍可查。`pg_ctl stop` 期间 `/healthz` 200、`/readyz` 503、商品接口 503 `DB_UNAVAILABLE`，monitor 告警 `[readyz, postgres, exceptions]` 写入本机告警文件；PG 重新启动后 readyz 与商品接口恢复 200；`pg_ctl restart` 后 readyz 200，orders=1、schema_migrations=20。
* 生产锁：`APP_ENV=prod` 在缺少或设置任意 `H404_PROD_UNLOCK` 时均被拒绝；即使提供强密钥、verify-full 与 CA，也返回 `PROD_LOCKED`。`APP_ENV=test` 下 `H404_LIVE_SETTLEMENT=1` 或真实支付渠道被拒绝。
* 回归：`backend/db` npm test 248/248（0 失败、0 跳过）；check:sql、check:contracts、Mock 契约、会员测试通过；smoke、cart-checkout、store、vip 退出码 0；`git diff --check` 通过；差异仅在 backend/db、backend/deploy、backend/mock，未发现写入的密钥。

### 持续负载下的资源实测

对 `GET /api/v1/products?channel=hot_food` 以 16 并发持续 20 秒（仅为观察资源占用，临时把 `H404_PG_REQUESTS_PER_MINUTE` 调高以避免 429；默认 60000/分钟时该压测有 106616 次 429）。CPU 取 `/proc/<pid>/stat` 相邻 2 秒采样差值，按单核百分比计；RSS 含共享页。

|指标|实测|
|---|---|
|请求数 / 非 200|101438 / 0|
|吞吐|约 5072 RPS|
|p50 / p95 / p99|2.84 / 5.03 / 10 ms|
|API 进程 CPU|约 96%–104%（单进程接近 1 核）|
|PG 应用连接 CPU 合计|约 132%–165%|
|API RSS|约 98–138 MiB（100124–141132 KiB）|
|PG 连接池|连接数达到默认上限 5，活跃 1–3；PG 后端 RSS 合计约 108 MiB（111096 KiB）|
|数据库大小|`pg_database_size(h404_test_a11)` = 12244659 字节|
|磁盘|/workspace 所在盘已用约 12%，可用约 111 GB；主机 8 核、内存 16 GB|

结论：默认池上限 5 在高并发读取下仍被占满，但本轮未出现等待超时；`PG_POOL_MAX` 已可配置（1–50），云端应按实例数 × 池上限与数据库连接上限共同确定。该短测为本机回环压测，不能代表云端容量。

### 第 2 轮独立审计遗留（Low，未修复）

* monitor.js 遇到合法但非对象的 JSON 日志行（如 `null`）会中断本次异常统计，仅产生 `logs_or_pid` 告警；服务自身日志均为对象。
* 大日志测试未固定 `A11_LOG_TAIL_BYTES`，若外部环境把该值设为 8 MiB 以上，测试可能失败。
