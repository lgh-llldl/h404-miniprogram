# H404 D05 收尾验收报告（D05 Close-out）

- **日期**：2026-12-27（UTC+8）
- **收尾分支**：`feat/d05-closeout`（自 `feat/d05-compliance-review-pages` `bb7000dd4191418113c599fbf3c25c76d1e740fc` 切出，未改写任何历史分支尖端，`main` `bdaad70` 未动）
- **范围**：仅完成 D05 收尾四项任务；**未启动 D06 / D07 / D08**；`PROD_LOCKED` 保持生效，无云资源采购、无公网暴露、无真实支付/结算/通知。
- **当前结论**：
  - 迁移完整性校验修复与全量本地回归：**通过（427/427 `node:test` 通过，0 失败，0 跳过；含原 421/421 + 6 条新增负向用例；`check:sql` 与 `check:contracts` 通过）**。
  - **D04 验收阻塞（待负责人定夺）**：独立核对发现 D04 默认生效的 `runner_multi_trip_mode = 'single_active_trip'`（无 `tripId` 自动并入同渠道活跃开放行程，以及 `forceNewTrip: true` 返回 `409 ACTIVE_TRIP_EXISTS`）**属于未获负责人明确确认的新增规则**。因涉及跑腿计费与资金口径，本次未擅自改动计费或领取行为，而是将其明确登记为 D04 验收阻塞项。
  - **GitHub 推送与 PR 阻塞**：敏感信息扫描已通过（仅存在测试用脱敏/占位夹具，无真实密钥或 PII），但本机缺少 GitHub 凭据（`gh` 未登录，`git push --dry-run` 报 `could not read Username for 'https://github.com'`），未尝试任何绕过手段，分支保留在本地并已打包完整可恢复 Git bundle 与 SHA-256 校验清单。

---

## 一、D02.6 与 D03-8 迁移完整性检查修复

### 1.1 修改内容
- 新增共享校验模块 `backend/b-integration/migration_integrity.js`：
  - 通过 `git ls-tree` 与 `git show <baselineRef>:<path>` 提取各基线分支（D02.6 为 `feat/d01-customer-orders-aftersales`，D03-8 为 `feat/d02-auth-session-env`）下 `backend/db/migrations` 中全部历史迁移（`0001_init.sql`–`0023_customer_after_sales.sql`，共 23 个）的**精确文件名与 SHA-256 内容哈希**。
  - 校验目标迁移目录中：
    1. 所有基线历史迁移文件必须全部存在（缺失或改名即抛 `MIGRATION_DELETED`）。
    2. 所有基线历史迁移文件的 SHA-256 内容哈希必须与基线逐字节一致（任意篡改即抛 `MIGRATION_TAMPERED`）。
    3. 目录下所有文件必须满足 `^(\d{4})_[a-z0-9_]+\.sql$`，且全目录 4 位编号全局唯一（与基线冲突或新增迁移之间冲突均抛 `MIGRATION_DUPLICATE_NUMBER`）。
    4. 仅允许新增增量迁移：编号必须严格大于基线最大编号（`> 0023`，否则抛 `MIGRATION_OUT_OF_ORDER`），且文件非空。
- 更新 `backend/b-integration/d02-auth-session-env.test.js`：
  - `D02.6` 改用 `assertMigrationIntegrity({ root: ROOT, baselineRef: 'feat/d01-customer-orders-aftersales' })`，同时保留 `data/menu.js`、`AGENTS.md`、`docs/DEVELOPMENT_STANDARD.md` 与基线零差异断言。
  - 新增 3 条显式负向用例（使用临时目录副本测试，不触碰仓库内已提交迁移）：
    - `D02.7`：篡改基线迁移 `0023_customer_after_sales.sql` 内容 → 必须失败（`MIGRATION_TAMPERED`）。
    - `D02.8`：删除基线迁移 `0023_customer_after_sales.sql` → 必须失败（`MIGRATION_DELETED`）。
    - `D02.9`：重复编号（分别测试与基线 `0023` 冲突及与增量 `0024` 冲突） → 必须失败（`MIGRATION_DUPLICATE_NUMBER`）。
- 更新 `backend/b-integration/d03-admin-workbench.test.js`：
  - `D03-8` 改用 `assertMigrationIntegrity({ root: ROOT, baselineRef: 'feat/d02-auth-session-env' })`，同时保留受保护文件零差异与 `PROD_LOCKED` 检查。
  - 新增 3 条显式负向用例（使用临时目录副本测试）：
    - `D03-9`：篡改基线迁移 `0001_init.sql` 内容 → 必须失败（`MIGRATION_TAMPERED`）。
    - `D03-10`：删除基线迁移 `0022_payment_callback_audit.sql` → 必须失败（`MIGRATION_DELETED`）。
    - `D03-11`：重复编号（`0023` 冲突及 `0024` 冲突） → 必须失败（`MIGRATION_DUPLICATE_NUMBER`）。

### 1.2 负向校验结果
- 6/6 负向用例全部通过（`D02.7`、`D02.8`、`D02.9`、`D03-9`、`D03-10`、`D03-11`），证实篡改、删除、重复编号仍会严格失败。
- 已发布 SQL 迁移 `0001`–`0024`、`data/menu.js`、`AGENTS.md`、`docs/DEVELOPMENT_STANDARD.md` 一字未改。

---

## 二、全量回归与契约/SQL 检查结果

运行环境：本地隔离临时 PostgreSQL 17.12（仅回环 `127.0.0.1`，非超级用户 `d05_closeout`，SCRAM-SHA-256；测试完毕已停止并彻底删除临时数据目录，`pgrep -af postgres` 确认无残留进程），Node v24.24.0，PyYAML 本地加载。

| 套件 | 执行环境（真实本地 PG / Mock / 模拟运行时） | 用例数 | 通过 | 失败 | 跳过 |
|------|----------------------------------------------|--------|------|------|------|
| `check:sql` | 真实本地 PG 17.12（0001–0024） | — | PASS | 0 | 0 |
| `check:contracts` | 本地 Node + PyYAML | — | PASS | 0 | 0 |
| `backend/db npm test` | 真实本地 PG 17.12 | 294 | 294 | 0 | 0 |
| `backend/mock` contract + membership | 内存 Mock | — | PASS | 0 | 0 |
| `backend/workbench/tests/*.test.js` | 模拟工作台 + 内存 Mock | 15 | 15 | 0 | 0 |
| `backend/b-notify/tests/*.test.js` | 模拟通知适配器 | 53 | 53 | 0 | 0 |
| `d05-compliance-review-pages.test.js` | 模拟小程序运行时 | 7 | 7 | 0 | 0 |
| `d04-runner-cap-payout.test.js` | 真实本地 PG 17.12 | 8 | 8 | 0 | 0 |
| `d03-admin-workbench.test.js`（原 8 + 新增 3 负向） | 真实本地 PG 17.12 + 模拟工作台 | 11 | 11 | 0 | 0 |
| `d02-auth-session-env.test.js`（原 6 + 新增 3 负向） | 真实本地 PG 17.12 + 模拟小程序 | 9 | 9 | 0 | 0 |
| `d01-customer-orders.test.js` | 真实本地 PG 17.12 | 5 | 5 | 0 | 0 |
| `c07-ux-ops.test.js` | 真实本地 PG 17.12 | 11 | 11 | 0 | 0 |
| `c04-notify.test.js` | 真实本地 PG 17.12 + 模拟通知 | 5 | 5 | 0 | 0 |
| `c02-integrated.test.js` | 真实本地 PG 17.12 | 5 | 5 | 0 | 0 |
| `first-order.test.js` | 真实本地 PG 17.12 | 4 | 4 | 0 | 0 |
| `scripts/vip.js` + `scripts/cart-checkout.js` | 本地脚本 | — | PASS | 0 | 0 |
| **合计（`node:test`）** | **真实本地 PG + Mock/模拟运行时** | **427** | **427** | **0** | **0** |

- **原 421 项核对**：原 421 项 `node:test` 用例全部 **421/421 通过（0 失败，0 跳过）**；新增 6 项迁移完整性负向用例 **6/6 通过（0 失败，0 跳过）**；总计 **427/427 通过**。
- 注：首次回归中 `b-notify` 曾偶发 1 次随机 UUID 包含子串 `312` 触发脱敏正则 `/312/` 误报，随后整套脚本完整重跑一次实现 **17/17 套件、427/427 用例一次性全绿（0 失败、0 跳过）**。

---

## 三、D04 五单上限与多行程计费独立核对

独立通读 `backend/db/pg_delivery.js`、`backend/db/pg_auth.js`、`backend/db/migrations/0001_init.sql`、`0016_admin.sql`、`0021_delivery_resume.sql`、`0024_runner_multi_trip_policy.sql` 以及 `C06/C07/C08/D04` 报告与 Git 历史：

### 3.1 符合已确认规则的部分
1. **同时最多领取 5 个顾客主单**：`runners.order_cap` 默认 5（`CHECK(order_cap BETWEEN 1 AND 5)`）；`pg_delivery.js` `claim()` 对同一跑腿加事务咨询锁 `pg_advisory_xact_lock(hashtext('runner_claim:' || runnerId))`，统计跨全部行程未完成任务 `COUNT(DISTINCT order_id)`（状态 `assigned/picked_up/delivering/exception`），超出即拒（`DELIVERY_CAPACITY_EXCEEDED`）。（C06 引入的跨行程上限修复仍待 A 组独立复核。）
2. **跨店合并子单计 1 个顾客主单**：顾客父单 `orders.id` 对应单条 `delivery_tasks`，跨店子单 `merchant_orders` 挂在 `delivery_items`；`claim()` 与触发器 `price_trip()` 均按 `COUNT(DISTINCT order_id)` 计数。
3. **热食与小卖部严禁混合**：同次领取跨渠道、追加到异渠道行程均返回 `DELIVERY_CHANNEL_MISMATCH`；活跃行程查询亦按 `channel` 隔离。
4. **阶梯报酬档位**：`0001_init.sql` 初始值未改——热食 1/2/3/4/5 单为 `150 / 260 / 330 / 400 / 450` 分（1.5/2.6/3.3/4.0/4.5 元），小卖部为 `120 / 200 / 270 / 320 / 350` 分（1.2/2.0/2.7/3.2/3.5 元）。
5. **费率可配置且锁定快照不可变**：`0021_delivery_resume.sql` 的 `price_trip()` 触发器在行程 `open -> locked` 时写入 `locked_tasks`、`locked_at`、`reward_fen`、`pricing_revision`；进入 `locked` 后强制保留旧快照，进入 `completed/resolved` 后禁止修改。

### 3.2 未确认规则生效核查（D04 验收阻塞）
- **当前代码生效行为（D04 `ed3b833` 引入）**：
  - `0024_runner_multi_trip_policy.sql` 将全局配置 `runner_multi_trip_mode` 默认设为 `'single_active_trip'`。
  - 在 `pg_delivery.js` `claim()` 中：跑腿不传 `tripId` 领取时，若同渠道已有 `status='open'` 行程，会**自动并入最早的开放行程**；若显式传 `forceNewTrip: true`，则返回 `409 ACTIVE_TRIP_EXISTS`。管理员可将配置切为 `allow_multi_trip`。
  - 另观察到实现细节：`single_active_trip` 仅检查 `status='open'` 行程；若跑腿已有 `locked`（已出发/已取餐）行程且未满 5 单，再次无 `tripId` 领取仍会新建第二个行程。
- **变更前行为（C06–D03）**：不传 `tripId` 领取会新建一条 `runner_trips` 记录（只要跨行程未完成主单总数 ≤ 5），无自动并入，也无 `forceNewTrip` 与 `409 ACTIVE_TRIP_EXISTS`。
- **是否获负责人确认**：**未确认**。经查 `docs/handoff/C06_TEST_REPORT.md`、`C07_TEST_REPORT.md`、`C08_TEST_REPORT.md` 与全部会话/Git 历史，多行程计费口径此前一直明确列为「多行程计费口径未定 / 待负责人定口径」。D04 擅自将 `single_active_trip` 设为默认生效规则，属于**未确认规则提前生效**。
- **本次处理**：按规定不擅自修改资金与计费规则，保持当前代码不变，明确将此项标为 **D04 验收阻塞**，须由负责人拍板确认正式口径（采用 `single_active_trip` 并明确 `locked` 行程期间能否再开新行程，或恢复默认 `allow_multi_trip`）后方可放行 D04。

---

## 四、D01–D05 完整打包与可恢复性校验

- 产出目录：`/workspace/h404/checkpoints/d05-closeout/`
- 包含内容：
  - `h404-d01-d05-complete.bundle`：涵盖 `main`、`feat/a12-prod-readiness`、`feat/b01-4-merchant-workbench`、`feat/c02-integrated-test`–`feat/c08-launch-acceptance`、`feat/d01-customer-orders-aftersales`–`feat/d05-compliance-review-pages`、`feat/d05-closeout` 及 tag `checkpoint/c02-c08-complete`。
  - `reports/`：D01–D05 验收报告与结果文件，以及本收尾报告 `D05_CLOSEOUT_REPORT.md` / `D05_CLOSEOUT_RESULTS.txt`。
  - `SHA256SUMS`：覆盖 bundle 与全部报告的 SHA-256 校验清单（具体哈希见 `SHA256SUMS` 与最终汇报）。
- 校验方式：`git bundle verify` + 克隆至全新临时目录逐 ref 比对 SHA + `sha256sum -c SHA256SUMS`（见执行输出）。

---

## 五、敏感信息扫描与 GitHub 推送/PR 状态

- **敏感信息扫描**（覆盖 `main..HEAD` 全部新增行）：
  - GitHub PAT / AWS Key / 真实 JWT / `sk-` 密钥：**0 命中**。
  - `BEGIN PRIVATE KEY`（2 处）、`wx1234567890abcdef`（1 处）、`13812345678`/`13987654321`（2 处）：均已核实为单测中的脱敏/占位夹具字符串，无真实密钥或真实用户 PII。
- **推送与 PR 状态（阻塞）**：
  - `gh auth status`：`You are not logged into any GitHub hosts. To log in, run: gh auth login`
  - `GIT_TERMINAL_PROMPT=0 git push --dry-run origin feat/d05-closeout`：`fatal: could not read Username for 'https://github.com': terminal prompts disabled`
  - `cursor-github` 未授权。
  - 未采取任何绕过手段，未推送任何分支，`main` 未触碰，全部 C/D 阶段分支继续安全保留在本地并已通过 bundle 固化。

---

## 六、明确「未验证」与红线确认

- **未验证项**：微信开发者工具渲染、iOS/Android 真机、真实微信公网 `jscode2session`、云端测试环境与生产 TLS（D06）、异地备份与 RBAC 正式人选、真实支付/结算/企微/打印/语音设备（D07/D08）、主体资质核验与提审结果、A 组独立复核（PR 因缺少 GitHub 凭据尚未发起）。
- **红线确认**：`PROD_LOCKED` 保持开启；`main`（`bdaad70`）未动；已发布迁移 `0001`–`0024` 与 `data/menu.js` 未改；D06–D08 未启动；临时 PG 已清理。
