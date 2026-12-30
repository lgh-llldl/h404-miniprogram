# A12 隔离安全验收记录

**禁止上线。** 本地 PG 17.12 全量回归已恢复，279 项通过，0 失败和跳过。云 TEST 与上线门槛未验收。继续保持 PROD_LOCKED。独立审阅见 [上线安全清单](A12_SECURITY_CHECKLIST.md)。

Dot 云电脑，2026-12-27 04:32–04:36 UTC，Node 24.24.0。独立克隆 h404-continuation/A12，feat/a12-prod-readiness。main、缓存 origin/main 与起点均为 bdaad7098e0ce679995a76bf1eef4913a427aa5d，未联网刷新。代码检查点 f38db92a14b5ab3e0a2d13a0a74330aaadede076。未推送、合并、部署或使用真实资料。未更改 UI、商品、SQL、外部 API、事件、商业参数和依赖版本。

## 变更与兼容

- .gitignore 排除本地环境、密钥和备份。backend/db 的 runtime.js、pool.js、payment/index.js 与 backend/deploy/config.js、env/{dev,test,prod}.env.example 统一拒绝生产及外部开关。部署仅 TEST，显式 DEV/TEST 启动校验模板，未声明 APP_ENV 的本地夹具仍可用。生产先拒绝，不再先解析密钥。validate 不返回密码。pg 延迟到校验后加载。生产模板禁用，TLS 只做离线字段检查。
- backend/mock/server.js 限回环、固定错误日志、商家字典无原型且身份须字符串。backend/db 的 pg_auth.js、pg_orders.js、tests/a05_process.js 将微信身份交换限定为隔离测试注入，不再从环境变量直接请求微信。原真实登录路径不可用。内存 Mock 仍接受约定演示身份，不具备真实认证能力。
- backend/deploy 的 backup.js、restore_drill.js 限仓库外私有目录，同源文件名、属主、权限、普通文件、链接数与双摘要。旧归档若不符会拒绝。monitor.js 跳过非对象日志并采样库存、事件及投递异常。backend/db/tests/a11_deploy.test.js 固定大日志读取范围并还原环境，新增 tests/a12_readiness.test.js。另新增本报告和清单。
- A10/A11 记录是历史资料。当前已有 A06-2、0021_delivery_resume，不能沿用仅 20 个迁移或配送写入均 404 的旧结论。

## 首轮实际执行与结果

在 backend/db 执行，测试使用合成数据。

- `npm ci --offline --ignore-scripts --no-audit --no-fund` 失败，xtend 缓存缺失 ENOTCACHED。未访问公网。未发现 psql、pg_dump、postgres。用随机占位密码生成 TEST 模板，testConfig 通过后 createPool 报 MODULE_NOT_FOUND pg，未建立连接。
- `node --test tests/a12_readiness.test.js tests/remarks.test.js` 19/19，其中专项 7 项涵盖锁、TLS 配置、模拟、6 个 CLI 失败出口、文件权限和摘要、日志与模拟告警、HTTP 商家身份及无外联登录。监控用替身数据，备份用文件夹具。
- `node --test --test-name-pattern='环境隔离|连接错误分类|M01 two-store HTTP contract Mock|non-loopback' tests/a11_deploy.test.js tests/a06_2_delivery.test.js tests/a03_memberships.test.js` 4/4。已修复首次回归中回环错误提示丢失。M01 走实际 HTTP 路由。
- `PGSSLMODE=verify-full PGSSLROOTCERT=/ca.pem node ../deploy/config.js` 输出 TLS_PROFILE_ONLY PROD_LOCKED。未读证书或握手。
- `env -i PATH="$PATH" HOME="$HOME" npm test` 最终 251 项中通过 26、失败 225、跳过 0。224 项 TEST_DATABASE_URL_REQUIRED，A11 端口冲突用例释放端口后期望 listening 却收到 startup_failed，缺驱动时建池失败。未验证修复依赖后是否另有问题。上述定向用例与全量有重叠。
- backend/mock 执行 `npm run check:sql`（0001–0021 仅结构）、`npm run check:contracts`、`npm test`、`node tests/membership.test.js` 均退出 0。
- 根目录 `node scripts/smoke.js`、`node scripts/cart-checkout.js`、`node scripts/store.js`、`node scripts/vip.js`、`node scripts/home-v2.js` 均退出 0。git diff --check 与 git diff --exit-code main -- pages data backend/db/migrations 通过。未使用微信开发者工具、真机、云 TEST 或真实 PostgreSQL。

## 第二轮本地 TEST 环境恢复

2026-12-27 UTC，Dot 云电脑，同一 feat/a12-prod-readiness 工作树。复验提交 365617a9ec070ac09916f85125473b141b8d13cc，代码 f38db92。以下结果更新首轮环境阻塞，首轮原始数据保留。没有更换依赖版本、业务代码、SQL 或测试断言。

- 首轮离线缓存 ENOTCACHED 经 npm 日志确认。第二轮执行 `npm ci --ignore-scripts --no-audit --no-fund --fetch-retries=0`，14 包成功，pg 8.23.1、Node 24.24.0、npm 11.21.3。package-lock.json SHA-256 为 b2c811ed3dcb6b6fb8eaca9fbcd20b3515cda9b3eefff2bc651a6970d239fa19。
- Debian trixie amd64 官方源，sqv 以系统 Debian 密钥环验 InRelease，校验 Packages.xz 及两个包的 SHA-256。postgresql-17 和 postgresql-client-17 均为 17.12-0+deb13u1。仅 dpkg-deb -x 解至本工作树忽略目录，不注册系统服务。迁移和测试均通过 SCRAM 使用非超级、不可建库、不可建角色的 a12_test，权限限临时实例专库的 CONNECT、CREATE。仅监听 127.0.0.1:55482，关闭 Unix socket。临时实例管理角色仅用来创建本实例测试角色和空库。密码各自随机生成，不写入报告。
- 实际执行 `node ../db/checks/validate_migration.js`，日志 PostgreSQL applied 0001_init 至 0021_delivery_resume，sql migration check ok。backend/mock 重跑 `npm run check:contracts`、`npm test`、`node tests/membership.test.js` 和根目录 smoke、cart-checkout、store、vip、home-v2 脚本均退出 0。
- 只读自查 `git diff --check main` 通过，pages、data、migrations 与基线无差异。复核 localOnly 先拒绝生产，部署仅 test，模拟服务限回环，实际登录没有默认网络传输，测试身份由 testSchema 注入。保留风险包括内存 Mock 演示令牌、统一管理员授权、TLS 仅字段校验、监控事件依赖上游和一分钟窗口、归档摘要不能证明来源。禁止对外暴露。未使用生产、共享实例、真实身份或付费资源。

### 第二轮实测摘要

04:40–04:42 UTC，backend/db 执行 npm test，退出码 0，279 通过，0 失败、取消、跳过和待办，用时 91592.2202 ms。含嵌套测试，首轮依赖失败时未完整展开。无需用户提供离线依赖。pg_ctl -m fast -w stop 成功，随后 pg_ctl status 返回 no server running。

- migration.test.js 并发迁移只执行一次，重跑 applied_at 不变，失败 DDL 与版本一起回滚。a11_deploy.test.js 先 21 条 migrated，再全部 applied，漂移拒绝并取消就绪。端口冲突、实例 ID、监督器重启、断连 503 和本地告警均通过。
- A11 本轮实际执行 pg_dump、pg_restore，恢复到新随机 schema 后按备份时点核对行数及金额汇总，含超安全整数值。清单和归档各自篡改被拒，保留数检查通过。未启用 A11_LIVE_E2E，未执行整库异机恢复、恢复点后追平、云端灾备或停启共享服务。
- A12 七项全部通过。A05 AppID 隔离、会话撤销与角色绑定，A10 伪造角色、金额、撤权和回环限流通过。A09 租约重领、重复确认、退避死信通过。监控业务信号专项仍用替身，不能证明外部告警送达。
- 本次私有日志 full.log SHA-256 为 67154d5cce953525947d4a9f1c1246a680cb6108eb7a5df61c3a138cf4ddad1e，sql.log 为 2be7919a7358b61b88decdae39714d0142756e7ec151c6d45385d68fe905ca6b。已移至本工作树 backend/db/.a12-evidence，原哈希不变，重装依赖不影响。测试耗时与随机数据每次可变。

### 独立复跑

在独立克隆 backend/db 中先执行上面的 npm ci，准备已核验的同版 PG 工具并加入 PATH。下列 Bash 在用户目录创建全新临时实例，端口需空闲，冲突时停止。退出自动停机，按审计要求处置仅本次生成的临时目录。禁止复用已有数据目录。测试日志限本地私有保存，不提交数据库日志。

~~~bash
set -eu
umask 077
D=$(mktemp -d "$HOME/a12-pg.XXXXXXXX")
export PGHOST=127.0.0.1 PGPORT=55482 PGUSER=a12_owner
export PGPASSWORD=$(openssl rand -hex 24)
export TEST_PASS=$(openssl rand -hex 24)
initdb -D "$D/data" --encoding=UTF8 --locale=C.UTF-8 --auth=scram-sha-256 --username=a12_owner --pwfile=<(printf '%s\n' "$PGPASSWORD")
pg_ctl -D "$D/data" -l "$D/pg.log" -o "-p 55482 -h 127.0.0.1 -c unix_socket_directories='' -c jit=off" -w start
trap 'pg_ctl -D "$D/data" -m fast -w stop' EXIT
psql -X -d postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv pw TEST_PASS
CREATE ROLE a12_test LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'pw';
CREATE DATABASE h404_pgtest_a12 TEMPLATE template0;
GRANT CREATE,CONNECT ON DATABASE h404_pgtest_a12 TO a12_test;
SQL
export H404_PG_TEST_DATABASE_URL="postgresql://a12_test:$TEST_PASS@127.0.0.1:55482/h404_pgtest_a12"
unset PGUSER PGPASSWORD PGHOST PGPORT TEST_PASS
node checks/validate_migration.js
npm test
~~~

## V1.4 两轮合并证据

C 为 backend/mock/tests/contract.test.js，M 为同目录 membership.test.js，D 为 M01 Mock 和 PG 双店 HTTP，S 为 A12 专项。已验证仅限表中列明的本地范围。部分指只覆盖相邻步骤或缺少关键断言。历史结果不计本轮通过。

|编号|状态|观察及待补证据|
|---|---|---|
|T01|已验证|C 热食 1499 拒绝、1500 配送 100 分|
|T02|部分|C 单客付款后已接单并有打印请求，设备未验|
|T03|已验证|A02 并发 5 次回调 1 次生效、4 次重复，A03 权益、A06 接单和 A07 入账防重|
|T04|已验证|C 小卖部 749 拒绝、750 配送 50 分|
|T05|已验证|C 热食会员 1499 免配送，小卖部 749 仍受限|
|T06|已验证|C 双跑腿并发返回 200/409，限内存 HTTP，PG 原子性另验|
|T07|未验证|无离线打印及手机可见性证据|
|T08|部分|A06 超时扫描和退款排除、A09 超时事件通过，多阶段催单取消待验|
|T09|未验证|催单重启与电话去重未跑|
|T10|部分|D 双店送达，A06-2 重启后仅 1 笔跑腿应付，缺终端通知|
|T11|部分|C 跨店 403，M 子单和事件按店隔离，搜索和导出待验|
|T12|已验证|C、A05 地址隐私和 A06-2 未领列表无地址、本人领取后可查、送达后隐藏|
|T13|已验证|A06 售罄保留已付款且拒单防误出餐，A07 部分退款冻结及累计上限|
|T14|已验证|A08 双频道改价保留历史任务报酬，A07 费率版本与锁定快照|
|T15|部分|M 伪造回执及异常事件，S 模拟告警，金额错账到实际告警链未验|
|T16|未验证|未做 2000 用户压测|
|T17|部分|A06 自动、手动、暂停与重放通过，M 打印事件，未验设备|
|T18|部分|A06 模式重放、存量、撤权及并发容量通过，模式切换同时释放完整组合待验|
|T19|已验证|M 五次额度耗尽，第六次服务费 100 分，商品另计|
|T20|已验证|A03 末次并发预留及重复回调、A06 ready 回滚与核销一次|
|T21|部分|M 独立开通、退款、到期、无配送打印事件，历史快照待验|
|T22|部分|M 小卖部会员低额计价，反向热食门槛完整组合待验|
|T23|未验证|无提审界面、主体及投诉入口真机验收|
|T24|部分|M 2592000000 毫秒和新周期 5 次，跨年闰月边界未穷举|
|T25|部分|C 混购拒绝，cart-checkout 通过，优惠前 1600 后 1400 完整链路待验|
|T26|部分|M 两店各 800、分店事件，D 取齐后一次交付，未实打|
|T27|已验证|A07 十档，A06-2 混合与第六单拒绝，双店主单仅计 150 分|
|T28|已验证|A06-2 错码五次审计和重启锁定，越权 403、交付重放及重复交付 409|
|T29|部分|A06 退款与接单串行，A07 跨店部分审批，半接单取消全组合待验|
|T30|部分|C 管理事件含付款，M 含会员事件，实际收件及日周审核未验|
|T31|已验证|A03 未用退款及与支付竞争，A08 两频道权益使用审核|
|T32|部分|C 两种模拟付款，M 重放和异常回执，缺逐渠道乱序与退款全矩阵|
|T33|未验证|A11 假设不能证明当前费用，未查控制台或采购|
|T34|部分|A03 T34 并发首次购买及重启后重复回调通过，异常实付对账待验|
|T35|部分|M 分店事件，未验证自动手动混合触发时序|
|T36|部分|M 改价复核，缺过期、售罄和顾客再次确认全链|
|T37|已验证|A06-2 overlapping claims 五抢二仅一方获领，数据库归属计数一致，混单和六单 409|
|T38|部分|A09 B4 数据库扩批 150 到 330 并锁定，A07 取消快照，人工处置闭环待验|
|T39|未验证|切换、停业、支付三方并发未跑|
|T40|未验证|未知打印结果与重启查回执未联调|
|T41|部分|A06、A09 商家超时及事件通过，配置修改、领取与电话竞态未验|
|T42|部分|S、C、A05、A06-2、A10 身份、金额、地址、错码、撤权和脱敏通过，未穷举全部组合|
|T43|部分|A11 隔离 schema 实际恢复和清单对账通过，尚缺增量追平和外部任务恢复|
|T44|未验证|无本轮混合专项负载、云限额或成本证据|
|T45|未验证|无四角色授权手机、设备及渠道实测|

下一步由独立复核人按清单复跑并交叉审查。无需用户处理本地安装。真实云 TEST、设备、授权手机、费用及经营资质仍须单独确认。保持生产锁。

## 第三轮独立审查整改记录

2026-12-27 UTC，基线 e839a69，代码 068ea1221d18bc312b9bd890aa4aa2a6bc7f4287。只修改监控、相关测试、证据排除和文档。未更改 45 项验收口径，仍为本地已验证 14、部分 22、未验证 9。C06 三项阻塞见安全清单。

- 复现：PG 17.12 隔离实例运行 node --test tests/a12_monitor.test.js，旧版 2 项均失败，125 秒前的 payment.exception 未告警，已有 0644 文件未拒写。
- M1：沿用 monitor.js 参数和 JSONL。每个告警目标有独立 .state 文件，按数据库时间从上次成功采样回看额外 5 分钟。首次只查最近 5 分钟。按事件 ID 摘要排除已报项，同批同类合并。最老 pending 且没有任何投递记录的事件年龄为 backlogAgeSec。达到 300 秒触发 backlog，持续异常每 300 秒提醒，恢复后再出现立即提醒。以上为本地测试观察参数，不改变业务催单时间。查询失败保留进度，先写告警再原子更新进度。原有日志异常计数仍使用 60 秒尾部窗口。
- 限制：每个路径仅支持一个串行采样任务。超出回看时长才提交的回填数据、首次启动前更早的记录和状态文件遗失需要人工核对。写告警与替换状态之间宕机可能重报。未领取积压只涵盖从未投递的事件，不证明所有消费者已完成。远端通知、持续调度和大规模长时间停机恢复未验。
- M2：alert_store.js 校验私有目录真实路径、属主、组和其他用户权限，文件必须同属主、普通且单链接，打开时禁止跟随链接并再次检查描述符。CLI 遇不安全目标退出 1，输出 UNSAFE_ALERT，其他 I/O 故障输出 MONITOR_FAILED。无需改系统权限，处理步骤见清单。
- L1：原日志已从 node_modules 移出。证据只保留合成数据测试摘要，筛查连接串、认证头、口令赋值、长数字和长十六进制串。Git 排除整个私有目录。未保存原始 PG 服务日志或临时凭据到仓库。校验命令为 cd backend/db/.a12-evidence 后执行 sha256sum -c SHA256SUMS。

复测使用前述同版工具、端口和 SCRAM 受限测试账号，每轮重建空白临时实例。最终执行 node ../db/checks/validate_migration.js 完成 0001–0021，node --test tests/a12_monitor.test.js tests/a12_readiness.test.js 通过 9/9，npm test 通过 281/281，0 失败、取消、跳过和待办，用时 92456.441501 ms。专项已包含于全量。真实 PG 使用随机 schema，HTTP 探针使用替身。插入 125 秒前事件、420 秒未投递积压，模拟采样间隔 600 秒，临时重命名 notification_jobs 注入查询故障，恢复后捕获 540 秒前异常。复核同类别新事件、重复采样、死信消失再出现、0644 文件、链接、目录、状态链接与 0755 父目录。实例均已关闭，三次临时数据目录已清理。

第三轮 SHA-256 如下，独立复核请同时对照 Git 中的值和本地清单。

~~~
cc1cb254cfba156276a824c264bd7d32b301cb683a8521d1adfa98c1dd7f0539  review-full.log
2be7919a7358b61b88decdae39714d0142756e7ec151c6d45385d68fe905ca6b  review-sql.log
9b49827e4139479d8b9346690ec63d984833ec069a5ed6b86b0996011a5df33f  review-target.log
~~~
