# H404 D05 收尾验收报告（D05 Close-out）

- **日期**：2026-12-27（UTC+8）
- **收尾分支**：`feat/d05-closeout`（自 `feat/d05-compliance-review-pages` `bb7000dd4191418113c599fbf3c25c76d1e740fc` 切出，未改写任何历史分支尖端，`main` `bdaad70` 未动）
- **范围**：完成 D05 收尾 + 负责人确认后的 D04 单一未完成行程规则修复；**未启动 D06 / D07 / D08**；`PROD_LOCKED` 保持生效，无云资源采购、无公网暴露、无真实支付/结算/通知。
- **当前结论**：
  - 迁移完整性校验修复与全量本地回归：**通过（431/431 `node:test` 通过，0 失败，0 跳过；含原 421/421 + 6 条迁移负向 + 4 条 D04 并发/完成态用例；`check:sql` 与 `check:contracts` 通过）**。
  - **D04 单一未完成行程规则**：负责人已于 2026-12-27 明确确认采用 `single_active_trip`（每人同时只有一个未完成行程；最多合并 5 个同业务顾客主单；首次取餐锁价后禁止追加或新开行程；完成后才可领取下一趟；小卖部阶梯报酬暂沿用 `120/200/270/320/350` 分做模拟测试）。代码与并发测试已按该口径修复并通过全量回归。
  - **GitHub 推送与 PR**：敏感信息扫描已通过；本机仍缺 GitHub 凭据，未推送、未合并 `main`；功能分支与完整 Git bundle 保留在本地，待授权后交 A 组复核。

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
- 更新 `backend/b-integration/d02-auth-session-env.test.js` / `d03-admin-workbench.test.js`：改用共享完整性校验，并各新增 3 条显式负向用例（临时目录副本，不触碰已提交迁移）。

### 1.2 负向校验结果
- 6/6 负向用例全部通过（`D02.7`、`D02.8`、`D02.9`、`D03-9`、`D03-10`、`D03-11`）。
- 已发布 SQL 迁移 `0001`–`0024`、`data/menu.js`、`AGENTS.md`、`docs/DEVELOPMENT_STANDARD.md` 一字未改。

---

## 二、负责人确认后的 D04 单一未完成行程修复

### 2.1 确认口径（2026-12-27）
1. 跑腿每人同时只允许 **一个** 未完成行程（`status IN ('open','locked','exception')`，跨全部渠道）。
2. 行程仍为 `open` 时，同渠道领取自动并入，最多 5 个顾客主单（跨店子单计 1 个主单；热食与小卖部永不混渠）。
3. 首次取餐将行程锁为 `locked` 后：**禁止追加到该行程**，也**禁止以任何参数新开行程**（同渠/跨渠、有无 `tripId`、`forceNewTrip: true` 一律 `409 ACTIVE_TRIP_EXISTS` 或 `ORDER_STATE_CONFLICT`）。
4. 仅当该未完成行程全部完成后，才可领取下一趟。
5. 小卖部阶梯报酬暂沿用 `120 / 200 / 270 / 320 / 350` 分做模拟测试。

### 2.2 代码修复（`backend/db/pg_delivery.js`）
- 在已有 `pg_advisory_xact_lock(hashtext('runner_claim:' || runnerId))` 串行化基础上：
  - `single_active_trip` 模式对跑腿全部未完成行程 `ORDER BY id ASC FOR UPDATE` 加锁读取。
  - 无 `tripId`：若已有未完成行程，仅当其为同校区、同渠道且 `open` 时自动并入；否则（含 `locked`/`exception`/跨渠/跨校区/`forceNewTrip`）一律 `409 ACTIVE_TRIP_EXISTS`。
  - 有 `tripId`：目标行程必须属于本人、同校区、同渠道且 `open`；若另有其它未完成行程或 `forceNewTrip`，拒绝。
- `allow_multi_trip` 仍可由管理员显式开启（需原因 + 审计）；渠道隔离与跨行程 5 单上限不变。
- **未修改** 已发布迁移 `0001`–`0024`（含 `0024_runner_multi_trip_policy.sql`）。

### 2.3 测试修复与新增
- `backend/db/tests/a06_2_delivery.test.js`：列表分组用例改为在单一未完成行程下验证同渠并入、跨渠 409、按跑腿隔离。
- `d04-runner-cap-payout.test.js`：新增真实本地 PG 并发/完成态用例：
  - **D04-9**：`locked` 未满 5 单时，追加/新开（同渠/跨渠、有无 `tripId`、`forceNewTrip`、批量 trips）全部 409，快照不可变。
  - **D04-10**：领取 vs 首次取餐锁价 `Promise.all` 竞态：最多 1 个行程，锁后拒绝，`reward_fen` 不可变。
  - **D04-11**：同跑腿并发跨渠领取（热食+小卖部）→ 最多 1 个未完成行程，落败渠道全部 409。
  - **D04-12**：行程全部送达（核销配送码）完成后，可立即领取新行程；小卖部档位 `120/200/270/320/350` 分保持。
  - **D04-3** 更新：默认 `single_active_trip` 拦截跨渠；显式切到 `allow_multi_trip` 后仍隔离渠道并维持 5 单上限。
- 脱敏稳定性（不降低标准）：对随机 UUID/实体 ID 中偶然出现的 `312` 子串，先剥离 ID 或使用 `(?<![0-9a-f])312(?![0-9a-f])` 后再断言寝室号未泄露；字段名红线（`roomNo`/`bedLabel`/`contactPhone` 等）保持原样检查。涉及 `printer.test.js`、`c04_notify.test.js`、`c04-notify.test.js`、以及 `c02`/`c07`/`first-order`/`runner` 相关断言。

---

## 三、全量回归与契约/SQL 检查结果

运行环境：本地隔离临时 PostgreSQL 17.12（仅回环 `127.0.0.1`，非超级用户，SCRAM-SHA-256；测试完毕已停止并彻底删除临时数据目录，`pgrep` 确认无残留进程），`PYTHONPATH` 指向本地 PyYAML。

| 套件 | 执行环境（真实本地 PG / Mock / 模拟运行时） | 用例数 | 通过 | 失败 | 跳过 |
|------|----------------------------------------------|--------|------|------|------|
| `check:sql` | 真实本地 PG 17.12（0001–0024） | — | PASS | 0 | 0 |
| `check:contracts` | 本地 Node + PyYAML | — | PASS | 0 | 0 |
| `backend/db npm test` | 真实本地 PG 17.12 | 294 | 294 | 0 | 0 |
| `backend/mock` contract + membership | 内存 Mock | — | PASS | 0 | 0 |
| `backend/workbench/tests/*.test.js` | 模拟工作台 + 内存 Mock | 15 | 15 | 0 | 0 |
| `backend/b-notify/tests/*.test.js` | 模拟通知适配器 | 53 | 53 | 0 | 0 |
| `d05-compliance-review-pages.test.js` | 模拟小程序运行时 | 7 | 7 | 0 | 0 |
| `d04-runner-cap-payout.test.js` | 真实本地 PG 17.12 | 12 | 12 | 0 | 0 |
| `d03-admin-workbench.test.js` | 真实本地 PG 17.12 + 模拟工作台 | 11 | 11 | 0 | 0 |
| `d02-auth-session-env.test.js` | 真实本地 PG 17.12 + 模拟小程序 | 9 | 9 | 0 | 0 |
| `d01-customer-orders.test.js` | 真实本地 PG 17.12 | 5 | 5 | 0 | 0 |
| `c07-ux-ops.test.js` | 真实本地 PG 17.12 | 11 | 11 | 0 | 0 |
| `c04-notify.test.js` | 真实本地 PG 17.12 + 模拟通知 | 5 | 5 | 0 | 0 |
| `c02-integrated.test.js` | 真实本地 PG 17.12 | 5 | 5 | 0 | 0 |
| `first-order.test.js` | 真实本地 PG 17.12 | 4 | 4 | 0 | 0 |
| `scripts/vip.js` + `scripts/cart-checkout.js` | 本地脚本 | — | PASS | 0 | 0 |
| **合计（`node:test`）** | **真实本地 PG + Mock/模拟运行时** | **431** | **431** | **0** | **0** |

- 口径：原 421 + 迁移负向 6 + D04 新增并发/完成态 4 = **431**；全部通过，0 失败，0 跳过。
- 云端 / 真机 / 真实支付等：**未验证**（见第六节）。

---

## 四、D01–D05 完整打包与可恢复性校验

- 产出目录：`/workspace/h404/checkpoints/d05-closeout/`
- 包含：`h404-d01-d05-complete.bundle`、`reports/`（含本收尾报告）、`SHA256SUMS`。
- 校验：`git bundle verify` + 镜像克隆逐 ref SHA 比对 + `sha256sum -c SHA256SUMS`。

---

## 五、敏感信息扫描与 GitHub 推送/PR 状态

- **敏感信息扫描**（`main..HEAD`）：0 真实密钥 / 真实客户 PII；仅测试脱敏/占位夹具。
- **推送与 PR**：本机仍无 GitHub 凭据，未推送任何分支，`main` 未触碰；待授权后交 A 组复核。

---

## 六、明确「未验证」与红线确认

- **未验证项**：微信开发者工具渲染、iOS/Android 真机、真实微信公网 `jscode2session`、云端测试环境与生产 TLS（D06）、异地备份与 RBAC 正式人选、真实支付/结算/企微/打印/语音设备（D07/D08）、主体资质核验与提审结果、A 组独立复核（PR 因缺少 GitHub 凭据尚未发起）。
- **红线确认**：`PROD_LOCKED` 保持开启；`main`（`bdaad70`）未动；已发布迁移 `0001`–`0024` 与 `data/menu.js` / `AGENTS.md` / `docs/DEVELOPMENT_STANDARD.md` 未改；D06–D08 未启动；临时 PG 已清理。
