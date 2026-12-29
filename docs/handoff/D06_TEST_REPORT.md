# H404 D06 本地就绪与演练验证报告（备份恢复 / 离线 TLS / 最小权限与 RBAC）

- **日期**：2026-12-27（UTC+8）
- **分支**：`feat/d06-cloud-tls-backup-rbac`（基于 `feat/d05-closeout` `99e54fbeff312711676e71661178725af72f847f`）
- **执行环境**：本机隔离 PostgreSQL 17.12（仅 `127.0.0.1` 回环，SCRAM-SHA-256 非超级用户，演练后停止并清理临时目录）
- **PROD_LOCKED**：保持开启；`main`（`bdaad70`）、历史迁移 `0001`–`0024` 及受保护文件均未修改

## 1. 已验证项（实测真实本地 PG 17.12 / 离线配置校验）

| 用例 | 验证环境 | 验证内容 | 结果 |
| --- | --- | --- | --- |
| `D06-1` | 真实本地 PG 17.12 | 写入热食跨店+开通月卡订单、小卖部订单、单一未完成行程履约、售后工单及管理员处理、结算台账与 Outbox 事件；使用 `pg_dump -Fc` 导出并校验 SHA-256，使用 `pg_restore` + `psql` 恢复至全新空 Schema，逐表核对 9 张核心表行数、整数分总额（商品/配送/应收/台账）及规范化行快照 SHA-256 100% 一致、零数据丢失 | PASS |
| `D06-2` | 离线校验 + 本地回环 TLS | 校验 `backend/deploy/config.js`（`checkTlsProfile` / `validate` / `testConfig` / `checkWechatLoginProfile`）与 `prod.env.example` 强制 `PGSSLMODE=verify-full`、拒绝弱/降级 TLS、拒绝占位符或空密钥、禁止启用实时支付/结算且保持 `PROD_LOCKED`；使用 `backend/deploy/tls_verify.js` 对本地回环 TLS 1.2+ 服务端完成 CA 校验、拒绝不可信 CA、拒绝域名不匹配、拒绝非回环目标 | PASS |
| `D06-3` | 真实本地 PG 17.12 | 校验应用数据库角色 `rolsuper=false`、`rolcreaterole=false`、`rolcreatedb=false`、`rolbypassrls=false`，且 `CREATE ROLE` 与读取 `pg_authid` 返回 PG `42501` 权限拒绝；校验未登录 401 及顾客 / 商家 A / 商家 B / 骑手 1 / 骑手 2 / 管理员四角色跨权拒绝、商家零学生隐私泄露、骑手仅可看本人已领取订单、审计与台账拒绝 DELETE | PASS |
| `D06-4` | 本地仓库 + Git 基线 | `assertMigrationIntegrity` 对照 `feat/d05-closeout` 核验 `0001`–`0024` 全部 24 份迁移文件名与 SHA-256 完全一致；`data/menu.js`、`AGENTS.md`、`docs/DEVELOPMENT_STANDARD.md` 与 `main` 零差异；`PROD_LOCKED` 与仿真开关守卫生效 | PASS |

## 2. 执行结果汇总

- 测试文件：`backend/b-integration/d06-cloud-tls-backup-rbac.test.js`
- 结果：**4/4 PASS，0 FAIL，0 SKIPPED**

## 3. 未验证项（外部环境 / 商业授权阻塞，明确标为「未验证」）

- **真实云服务器与云数据库实例部署**：未验证（不得采购或接入外部云主机）
- **真实生产域名与公网 CA TLS 证书签发/续期**：未验证（受 `PROD_LOCKED` 与无公网部署限制）
- **异地云端对象存储备份与跨地域容灾演练**：未验证
- **真实人员 RBAC 账号分配与生产运维权限交接**：未验证
- **A 组独立 PR 复核与主干合并审批**：未验证（需先授权 GitHub 推送并开 PR）
