# C06 安全、灾备与运营保障测试与验收报告

**结论**：当前仍为 **不放行（PROD_LOCKED 保持生效）**。在本地隔离分支 `feat/c06-security-readiness`（基线 `feat/c05-capacity-verification` `4893a0d651931ff00b20e339f5c1eea44ccf66c4`）上，复用了 A11/A12 现有安全与运维能力，补齐了本地回环 TLS 握手校验器（仅本机测试 CA）、独立摘要校验与恢复点后订单级追平、默认关闭开关保护的运营/资金审批分权技术机制、敏感数据脱敏工具、事件监控覆盖核查，以及 C05 发现的跑腿 5 单跨行程上限偏差修复（待 A 组独立评审）。全部本地专项与全量功能回归均通过（`node --test` 合计 **374/374** 通过，Mock 契约与会员测试、SQL 迁移校验均通过；仅 `check:contracts` 因本机缺少 Python `PyYAML` 模块未执行 YAML 解析）。

**三个上线硬阻塞仍未解除**（真实生产 TLS、可信异地备份摘要托管、产品负责人确认并独立分配运营与资金审批权限），真实云端与真机均为 **未验证**。GitHub **未推送**。

原始命令与结果摘要见 [C06_RESULTS.txt](C06_RESULTS.txt)。

---

## 1. 任务目标与基线

- **目标**：复用 A11/A12，仅补缺口；落实 C06 三个上线阻塞的本地可验证技术能力并明确剩余阻塞；补齐敏感数据脱敏、角色权限、日志与告警、密钥管理、恢复演练、RPO/RTO 建议、灰度回滚、事件覆盖与故障处理；复核并处理 C05 发现的跑腿 5 单上限偏差及分拆行程计费影响。
- **分支与基线**：
  - 本地分支：`feat/c06-security-readiness`
  - 基线 commit：`4893a0d651931ff00b20e339f5c1eea44ccf66c4`（`feat/c05-capacity-verification`）
  - 未修改历史分支：`main` (`bdaad70`)、`feat/a12-prod-readiness` (`02eafd5`)、`feat/b01-4-merchant-workbench` (`b5dea03`)、`feat/c02-integrated-test` (`c6f9697`)、`feat/c03-payment-readiness` (`4d59fb2`)、`feat/c04-notification-readiness` (`4df4c60`)、`feat/c05-capacity-verification` (`4893a0d`)。
  - 未修改已发布迁移 `0001`–`0022`、顾客端 UI、`data/menu.js` 或已确认的费率与业务规则。
- **执行环境**：Grok Bot 云电脑（Linux），Node `v24.24.0`，OpenSSL，隔离临时 PostgreSQL `17.12`（仅监听 `127.0.0.1:55498`，`ssl=on`，`ssl_min_protocol_version=TLSv1.2`，SCRAM-SHA-256，非超级用户 `c06_test`，`rolsuper=f`，`rolcreatedb=f`）。测试完成后已停止并删除临时 PG 数据目录。
- **时间**：2026-12-27（UTC+8）。

---

## 2. 变更文件清单

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| `backend/deploy/tls_verify.js` | 新增 | 严格 TLS 握手校验器（HTTPS 与 PG `SSLRequest`），强制 `minVersion: TLSv1.2`、`rejectUnauthorized: true`、显式 CA 与主机名校验；`PROD_LOCKED` 下仅允许回环目标，拒绝 `NODE_TLS_REJECT_UNAUTHORIZED=0`。 |
| `backend/deploy/redact.js` | 新增 | 敏感数据脱敏工具（手机号 `138****0000`、Bearer 令牌、PG 连接串密码、PEM 私钥、`roomNo`/`bedLabel`/`deliveryCode`/`pickupCode` 等字段脱敏及泄漏检测）。 |
| `backend/deploy/backup_catchup.js` | 新增 | 独立备份摘要记录与校验（`createDigestRecord` / `verifyIndependentDigest`）、订单级全量状态快照（`captureOrderSnapshot`）及恢复点后差异对账与幂等追平（`diffOrderSnapshots` / `catchUpAndReconcile`）。 |
| `backend/db/admin_rbac.js` | 新增 | 默认关闭开关（`H404_ADMIN_RBAC_SEPARATION=1` 才启用）的默认拒绝（deny-by-default）运营/资金审批分权技术机制，越权拒绝返回 `403 ADMIN_SCOPE_DENIED` 并在事务外落盘 `admin.rbac_denied` 审计日志。 |
| `backend/db/pg_ledger.js` | 修改（+17/-1） | 在管理与财务入口接入 `enforceAdminSeparation` / `recordDeniedAudit`；开关关闭（默认）时为空操作，不改变既有授权规则。 |
| `backend/db/pg_orders.js` | 修改（+7） | 在退款审批 `operation(..., "approve")` 接入 `enforceAdminSeparation` / `recordDeniedAudit`；开关关闭（默认）时为空操作。 |
| `backend/db/pg_delivery.js` | 修改（+12） | **待 A 组独立评审**：在 `claim()` 中按跑腿加事务咨询锁 `pg_advisory_xact_lock(hashtext('runner_claim:' || runnerId))`，并统计该跑腿跨全部行程未完成顾客主单数（`COUNT(DISTINCT order_id)`），严格执行已确认的 5 单上限，不改动费率档位与锁定价格快照。 |
| `backend/db/tests/c06_security_readiness.test.js` | 新增 | C06 专项自动化测试（5 项：阻塞 1 本机测试 CA 回环 TLS、敏感脱敏与探针日志、阻塞 2 备份/还原/追平、阻塞 3 分权/撤权/审计、C05 跑腿上限串行/并发/跨店与费率证据）。 |
| `docs/handoff/C06_TEST_REPORT.md` | 新增 | 本报告。 |
| `docs/handoff/C06_RESULTS.txt` | 新增 | 实际执行命令与结果摘要。 |

---

## 3. A12 三个上线硬阻塞状态（本地验证 vs 剩余阻塞）

### 阻塞 1：生产 TLS 验收
- **本地已验证（仅本机测试 CA，非真实生产 TLS）**：
  - 使用 OpenSSL 在临时目录生成本机测试根 CA 与不受信根 CA，签发 4 类服务器证书：有效 `localhost/127.0.0.1`、错主机名 `wrong.example.test`、已过期（2020–2021）、不受信 CA 签发。
  - 回环 HTTPS 与隔离本地 PG 17.12（`ssl=on`）均实测通过：有效证书握手成功（`TLSv1.3`）；过期（`CERT_HAS_EXPIRED`）、错主机名（`ERR_TLS_CERT_ALTNAME_INVALID`）、不受信 CA（`UNABLE_TO_VERIFY_LEAF_SIGNATURE`/`SELF_SIGNED`）、`NODE_TLS_REJECT_UNAUTHORIZED=0` 及非回环目标均被拒绝。
- **仍处于阻塞 / 未验证**：
  - 真实生产域名 HTTPS 入口与云端 PG 内网受信 CA 链、真实主机名校验、证书自动续期与告警、生产 PG 驱动显式 TLS 池配置均为 **未验证**，须产品负责人另行授权并完成云端实测。

### 阻塞 2：可信异地备份摘要与订单级恢复追平
- **本地已验证（隔离本地 PG 17.12）**：
  - 在恢复点 `T0` 执行 `pg_dump -Fc --snapshot` 同快照备份，生成独立摘要记录（`dumpSha256` + `manifestSha256`），实测摘要校验通过，且篡改摘要、篡改归档或错源 schema 均被拒绝。
  - 在 `T0` 后写入真实业务增量（新已付订单与结算应付款、跑腿已领未完成任务、独立会员购买与权益激活、`T0` 订单取消退款），通过 `pg_restore` 将 `T0` 归档还原至全新隔离 schema 并核对全表行数与 `*_fen` 金额汇总一致。
  - 通过 `catchUpAndReconcile` 按订单级核对并追平 `orders` / `payments` / `refunds` / `memberships` / `settlement_entries` / `delivery_tasks`（未完成任务），追平后差异归零（`remainingGaps = 0`）；二次重复执行追平确认幂等（0 重复扣款/退款/应付款/任务）。
- **仍处于阻塞 / 未验证**：
  - **本机第二目录不属于异地可信保管**。独立异地可信摘要托管（如独立云账号 WORM/KMS）、备份静态加密密钥管理、保留周期、定期演练排期及云端整库恢复耗时均为 **未验证**，须产品负责人确认。

### 阻塞 3：运营管理与资金审批分权
- **本地已验证（默认关闭开关 `H404_ADMIN_RBAC_SEPARATION` 下的技术机制）**：
  - 默认关闭开关时，既有管理员授权行为 100% 不变，未静默授予任何新权限。
  - 开启 `H404_ADMIN_RBAC_SEPARATION=1` 后验证默认拒绝（deny-by-default）：
    - `ops_admin` 可执行运营操作（如异常单登记），但尝试退款审批（`refund:approve`）或生成结算单（`finance:generate`）被拒绝（`403 ADMIN_SCOPE_DENIED`）。
    - `finance_approver` 可执行退款审批，但尝试运营修改（`management:exceptions`）被拒绝（`403 ADMIN_SCOPE_DENIED`）。
    - 未分配范围的管理员默认被拒绝。
    - 4 次越权尝试均在事务回滚后独立落盘 `audit_logs`（`action = 'admin.rbac_denied'`）。
    - 撤销角色（`user_roles.active = false`）后，既有令牌立即失效（`403`）。
- **仍处于阻塞 / 未验证**：
  - 测试中所用 `ops_admin` / `finance_approver` 仅为技术夹具，**不代表正式角色规则**。正式运营与资金审批职责边界、持久化角色模型、双人独立账号分配及审批流须产品负责人书面确认。

---

## 4. C05 发现复核：跑腿 5 单上限偏差与分拆行程计费证据

- **根因复核**：
  - 原 `backend/db/pg_delivery.js` `claim()` 未按跑腿加锁，不带 `tripId` 时仅校验本次 `ids.length > cap` 后直接新建 `open` 行程；数据库触发器 `check_runner_cap`（`0016_admin.sql`）仅检查单行程 `NEW.order_count <= order_cap`。因此同一跑腿逐单领取可同时持有超过 5 个未完成顾客主单（C05 实测持有 25/21 单）。
- **本次修复（待 A 组独立评审后方可合并）**：
  - 未修改已发布迁移 `0001`–`0022`（`probes.baseline()` 仍为 22 项），未修改费率表或锁定快照。
  - 在 `backend/db/pg_delivery.js` `claim()` 中增加 `pg_advisory_xact_lock(hashtext('runner_claim:' || a.runnerId))` 串行化同一跑腿并发领取，并按 `COUNT(DISTINCT order_id)` 统计 `status IN ('assigned','picked_up','delivering','exception')` 的未完成顾客主单总数，确保 `held + distinctNewOrders <= order_cap`。
  - **测试证据**（`c06_security_readiness.test.js`）：
    - 跨店热食主单（含 2 个商家子单）按 **1 个顾客主单**计数。
    - 跑腿 `run_demo_001` 不带 `tripId` 逐单领取前 5 单成功，第 6 单（无论是否带 `tripId`）均被拒绝（`DELIVERY_CAPACITY_EXCEEDED`）。
    - 跑腿 `run_demo_002` 并发发起 8 次单任务领取，恰好 5 次成功、3 次返回 `DELIVERY_CAPACITY_EXCEEDED`，在库未完成主单数严格为 5。
- **分拆单程 vs 阶梯合并的配送费差异（仅记录证据，未改动费率规则）**：
  - 按 `0001_init.sql` `runner_trip_fee_tiers`（`pricing_revision=1`）：
    - **热食（`hot_food`）**：5 单合并 1 个行程 = **450 分（¥4.50）**；拆为 5 个 1 单行程 = `5 × 150` = **750 分（¥7.50）**，差额 **+300 分（+66.7%）**。
    - **便利店（`convenience`）**：5 单合并 1 个行程 = **350 分（¥3.50）**；拆为 5 个 1 单行程 = `5 × 120` = **600 分（¥6.00）**，差额 **+250 分（+71.4%）**。
  - **待负责人决策**：在总量 ≤5 单的前提下，是否允许跑腿同时持有多个 `open` 行程（或跨业务并行行程），以及多行程并行时配送费应按各自行程计费还是强制并入当前同业务 `open` 行程按阶梯计费。

---

## 5. 其他 C06 安全与运营保障补缺核查

1. **敏感数据脱敏**：新增 `backend/deploy/redact.js`，验证手机号、Bearer 令牌、PG 密码连接串、PEM 私钥及宿舍房号/床位/取送码均被脱敏；复核 `backend/deploy/probes.js` `log()` 仅输出 `time/pid/requestId/status/durationMs/connections/busy/waiting` 8 个安全字段，无请求头与 PII。
2. **密钥管理**：凭据须仓库外受控注入（目录 `0700`、文件 `0600`）；本次执行秘密扫描（`git diff` 与新增文件）无真实密钥、私钥或生产凭据入库（仅单元测试含合成脱敏样本字符串）。
3. **日志、告警与事件覆盖核查**：
   - 核对 `backend/deploy/monitor.js` 监控的 7 类事件与实际生产者：
     - **已接入 PG `outbox_events`**：`payment.exception`、`refund.exception`。
     - **缺口（未直接写入 PG `outbox_events` 或尚无服务端定时生产者）**：
       - `delivery.timeout`：`b-notify` 已支持消费，但 `backend/db` 尚无服务端配送超时扫描生产者。
       - `merchant.timeout`：`b-notify` 已支持规则计划，但需在联调部署中确认是否回写 PG `outbox_events`。
       - `print.failed`、`notification.failed`：当前记录在 `b-notify` 本地投递存储/审计中（`monitor.js` 可通过 `outbox_deliveries` 的 `dead/retry/failed` 捕获 outbox 投递失败，但不会直接看到 `b-notify` 本地打印/通知失败事件，除非桥接回写）。
       - `voice.failed`：当前 `backend/db` 与 `b-notify` 均未产生该事件。
   - 告警当前仍只写本地私有文件（`0700`/`0600`），远端通知通道未接通（属已知限制）。
4. **RPO / RTO 目标（建议值，待产品负责人确认，非正式目标）**：
   - 若仅每日 `pg_dump`（无 WAL 归档）：建议临时基线 RPO ≤ 24 小时、RTO ≤ 60 分钟（需配合支付渠道对账单人工追平）。
   - 若开启云端 PG 自动 WAL 归档 / PITR（推荐上线前启用）：建议目标 **RPO ≤ 15 分钟**、**RTO ≤ 30 分钟**。
   - 以上均为工程建议值，**尚未获产品负责人签核确认**。
5. **灰度发布与回滚方案**：
   - 沿用 A11/A12 纪律：变更前冻结应用版本、配置、迁移校验和（`0001`–`0022`）与 `T0` 备份点；数据库遵循“先扩后缩”前向兼容，禁止修改已发布迁移，禁止用旧备份覆盖含已支付订单的源库。
   - 灰度步骤：合成账号单实例验证 `/healthz`、`/readyz` 与支付/退款/履约/去重 → 小流量放量对比错误率、P95、连接池等待与资金账本一致性 → 任意一致性异常立即停止放量并回切应用版本（数据库不兼容时暂停新单写入、前向修复或经批准切换至已追平副本）。
6. **故障处理手册（核心处置红线）**：
   - 资金差异 / 库存异常 / 串店泄漏 / 任务积压失控：立即冻结新增交易（维持或切回 `PROD_LOCKED` / 暂停接单），保护已支付订单与未完成履约，按 `event_id` 与 `settlement_key` 核账。
   - 打印与外呼回执未知：必须先查回执，严禁盲目重发。
   - 凭据疑似泄漏：立即停用并轮换密钥、撤销全部旧会话（`sessions.revoked_at`）、封存审计日志并通知负责人。

---

## 6. 实际执行测试与环境矩阵

| 套件 | 执行环境 | 结果（通过/失败/跳过） | 说明 |
| --- | --- | --- | --- |
| `backend/db/tests/c06_security_readiness.test.js` | 本地隔离 PG 17.12 + 本机测试 CA TLS | **5 / 0 / 0** | 阻塞 1–3 本地演练、脱敏、C05 跑腿上限修复 |
| `backend/db` `npm test`（全量，含 C06） | 本地隔离 PG 17.12 + 本机测试 CA TLS | **294 / 0 / 0** | 含原 289 项 + 新增 5 项 C06，耗时 47.08s |
| `backend/mock` `npm run check:sql` | 本地隔离 PG 17.12 | **PASS** | 0001–0022 全部应用并通过 |
| `backend/mock` `npm test` & `membership.test.js` | Mock | **PASS** | `contract tests ok` + `membership tests ok` |
| `backend/mock` `npm run check:contracts` | 本机 Python | **未通过（环境缺依赖）** | 缺少 Python `yaml` (`PyYAML`) 模块，未做 YAML 解析 |
| `backend/workbench/tests/*.test.js` | Mock（`H404_MOCK_SERVER`） | **13 / 0 / 0** | 全部通过 |
| `backend/b-notify`（`flow/lease/recovery/rules`） | Mock | **33 / 0 / 0** | 全部通过 |
| `backend/b-notify/tests/printer.test.js` | Mock | **9 / 0 / 0** | 全部通过 |
| `backend/b-notify/tests/c04_notify.test.js` | Mock | **11 / 0 / 0** | 全部通过 |
| `backend/b-integration/first-order.test.js` (B03-1) | 本地隔离 PG 17.12 (`h404_pgtest_b031`) | **4 / 0 / 0** | 全部通过 |
| `backend/b-integration/c02-integrated.test.js` (C02) | 本地隔离 PG 17.12 (`h404_pgtest_c02`) | **5 / 0 / 0** | 全部通过 |
| `backend/b-integration/c04-notify.test.js` (C04 PG) | 本地隔离 PG 17.12 (`h404_pgtest_c04`) | **5 / 0 / 0** | 5/5 通过（未改动既有 `312` 随机 UUID 偶发断言） |
| 真实云端（HTTPS/PG/异地备份/监控告警） | Real Cloud | **未验证** | 需负责人授权与云端环境 |
| 真机与外部设备（微信/企微/打印机/外呼） | Real Device | **未验证** | `PROD_LOCKED` 关闭中 |

---

## 7. 隐私、安全与已知限制

- `PROD_LOCKED` 全程生效；未连接公网，未使用真实顾客 PII、真实支付、正式会员收费、真实结算、真实外呼、真实企微、真实打印或生产发布。
- 临时 PG 17.12 实例与 `/tmp/h404-c06-pg-*` 目录已停止并删除，无残留 PostgreSQL 进程。
- 机器上此前遗留的 5 组空闲 `node --test backend/b-notify/tests/c04_notify.test.js` 进程（PID 52132/52488/52833/53233/53653 及其子进程，CPU 0.0%）未由本次任务创建，按纪律未终止。
- 已知限制：
  1. 三个 A12 上线硬阻塞的真实云端/治理部分仍待负责人授权与确认。
  2. `backend/mock` `check:contracts` 依赖 Python `PyYAML`，本机未安装。
  3. `monitor.js` 的 `delivery.timeout` / `print.failed` / `voice.failed` / `notification.failed` 尚未全量接入 PG `outbox_events`，且远端告警通知未接通。
  4. `backend/db/pg_delivery.js` 跑腿 5 单上限修复需 **A 组独立评审** 后方可合并。

---

## 8. 仍需产品负责人拍板的事项

1. **生产 TLS 授权与验收**：批准真实生产域名与云端 PG 内网 TLS 实测及生产驱动显式 TLS 池评审。
2. **异地可信备份方案与 RPO/RTO**：确认独立异地备份摘要托管位置、静态加密、保留期、定期演练频率，并签署正式 RPO/RTO 目标（当前报告中 15 分钟 / 30 分钟仅为工程建议值）。
3. **运营与资金审批分权规则**：正式定义运营管理员与资金审批人（及只读审计）的权限边界，并独立分配给不同负责人账号。
4. **跑腿并行多行程计费规则**：在跑腿同时最多持有 5 个顾客主单前提下，确认是否允许并行开启多个 `open` 行程，以及 5 单拆为 5 个单程（热食 750 分 vs 合并 450 分；便利店 600 分 vs 合并 350 分）的结算政策。
5. **A 组独立评审**：对本次 `backend/db/pg_delivery.js` 跑腿 5 单跨行程上限修复与 `admin_rbac.js` 分权钩子进行独立复核。

---

## 9. 可恢复检查点与下一步（C07）

- **检查点**：本地分支 `feat/c06-security-readiness` 工作区干净、全部本地测试通过、未推送 GitHub。
- **下一步**：进入 **C07**（按总交接路线图推进），同时推进上述 5 项产品负责人拍板与 A 组独立评审。
