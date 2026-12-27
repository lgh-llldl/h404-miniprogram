# A12 隔离安全验收记录

**禁止上线。** 仅完成本地防护、模拟验证和操作清单。继续保持 PROD_LOCKED。独立审阅见 [上线安全清单](A12_SECURITY_CHECKLIST.md)。

Dot 云电脑，2026-12-27 04:32–04:36 UTC，Node 24.24.0。独立克隆 h404-continuation/A12，feat/a12-prod-readiness。main、缓存 origin/main 与起点均为 bdaad7098e0ce679995a76bf1eef4913a427aa5d，未联网刷新。代码检查点 f38db92a14b5ab3e0a2d13a0a74330aaadede076。未推送、合并、部署或使用真实资料。未更改 UI、商品、SQL、外部 API、事件、商业参数和依赖版本。

## 变更与兼容

- .gitignore 排除本地环境、密钥和备份。backend/db 的 runtime.js、pool.js、payment/index.js 与 backend/deploy/config.js、env/{dev,test,prod}.env.example 统一拒绝生产及外部开关。部署仅 TEST，显式 DEV/TEST 启动校验模板，未声明 APP_ENV 的本地夹具仍可用。生产先拒绝，不再先解析密钥。validate 不返回密码。pg 延迟到校验后加载。生产模板禁用，TLS 只做离线字段检查。
- backend/mock/server.js 限回环、固定错误日志、商家字典无原型且身份须字符串。backend/db 的 pg_auth.js、pg_orders.js、tests/a05_process.js 将微信身份交换限定为隔离测试注入，不再从环境变量直接请求微信。原真实登录路径不可用。内存 Mock 仍接受约定演示身份，不具备真实认证能力。
- backend/deploy 的 backup.js、restore_drill.js 限仓库外私有目录，同源文件名、属主、权限、普通文件、链接数与双摘要。旧归档若不符会拒绝。monitor.js 跳过非对象日志并采样库存、事件及投递异常。backend/db/tests/a11_deploy.test.js 固定大日志读取范围并还原环境，新增 tests/a12_readiness.test.js。另新增本报告和清单。
- A10/A11 记录是历史资料。当前已有 A06-2、0021_delivery_resume，不能沿用仅 20 个迁移或配送写入均 404 的旧结论。

## 实际执行与结果

在 backend/db 执行，测试使用合成数据。

- `npm ci --offline --ignore-scripts --no-audit --no-fund` 失败，xtend 缓存缺失 ENOTCACHED。未访问公网。未发现 psql、pg_dump、postgres。用随机占位密码生成 TEST 模板，testConfig 通过后 createPool 报 MODULE_NOT_FOUND pg，未建立连接。
- `node --test tests/a12_readiness.test.js tests/remarks.test.js` 19/19，其中专项 7 项涵盖锁、TLS 配置、模拟、6 个 CLI 失败出口、文件权限和摘要、日志与模拟告警、HTTP 商家身份及无外联登录。监控用替身数据，备份用文件夹具。
- `node --test --test-name-pattern='环境隔离|连接错误分类|M01 two-store HTTP contract Mock|non-loopback' tests/a11_deploy.test.js tests/a06_2_delivery.test.js tests/a03_memberships.test.js` 4/4。已修复首次回归中回环错误提示丢失。M01 走实际 HTTP 路由。
- `PGSSLMODE=verify-full PGSSLROOTCERT=/ca.pem node ../deploy/config.js` 输出 TLS_PROFILE_ONLY PROD_LOCKED。未读证书或握手。
- `env -i PATH="$PATH" HOME="$HOME" npm test` 最终 251 项中通过 26、失败 225、跳过 0。224 项 TEST_DATABASE_URL_REQUIRED，A11 端口冲突用例释放端口后期望 listening 却收到 startup_failed，缺驱动时建池失败。未验证修复依赖后是否另有问题。上述定向用例与全量有重叠。
- backend/mock 执行 `npm run check:sql`（0001–0021 仅结构）、`npm run check:contracts`、`npm test`、`node tests/membership.test.js` 均退出 0。
- 根目录 `node scripts/smoke.js`、`node scripts/cart-checkout.js`、`node scripts/store.js`、`node scripts/vip.js`、`node scripts/home-v2.js` 均退出 0。git diff --check 与 git diff --exit-code main -- pages data backend/db/migrations 通过。未使用微信开发者工具、真机、云 TEST 或真实 PostgreSQL。

## V1.4 本轮证据

C 为 backend/mock/tests/contract.test.js，M 为同目录 membership.test.js，D 为上文 M01 Mock，S 为 A12 专项。已验证仅限表中列明的模拟范围。部分指只覆盖相邻步骤或缺少关键断言。历史结果不计本轮通过。

|编号|状态|观察及待补证据|
|---|---|---|
|T01|已验证|C 热食 1499 拒绝、1500 配送 100 分|
|T02|部分|C 单客付款后已接单并有打印请求，设备未验|
|T03|部分|C 重放 duplicated，M 重复回调事件计数，PG 资金及额度唯一性待验|
|T04|已验证|C 小卖部 749 拒绝、750 配送 50 分|
|T05|已验证|C 热食会员 1499 免配送，小卖部 749 仍受限|
|T06|已验证|C 双跑腿并发返回 200/409，限内存 HTTP，PG 原子性另验|
|T07|未验证|无离线打印及手机可见性证据|
|T08|未验证|多阶段任务唯一性及接单撤销未跑|
|T09|未验证|催单重启与电话去重未跑|
|T10|部分|D 双店备好、取齐、送达，缺 PG 结算及通知|
|T11|部分|C 跨店 403，M 子单和事件按店隔离，搜索和导出待验|
|T12|部分|C 列表隐藏房号，M 未领取详情拒绝，领取后最小字段仍须核对|
|T13|部分|M 退款处理中及金额上限，缺拒单、缺货和部分退款组合|
|T14|未验证|新旧配置和历史快照对照未跑|
|T15|部分|M 伪造回执及异常事件，S 模拟告警，金额错账到实际告警链未验|
|T16|未验证|未做 2000 用户压测|
|T17|部分|C 自动接单，M 两店两条打印请求，手动及暂停组合未验|
|T18|未验证|模式切换和付款释放竞态未跑|
|T19|已验证|M 五次额度耗尽，第六次服务费 100 分，商品另计|
|T20|部分|M 并发预留仅一笔成功且额度不为负，PG 回调与核销待验|
|T21|部分|M 独立开通、退款、到期、无配送打印事件，历史快照待验|
|T22|部分|M 小卖部会员低额计价，反向热食门槛完整组合待验|
|T23|未验证|无提审界面、主体及投诉入口真机验收|
|T24|部分|M 2592000000 毫秒和新周期 5 次，跨年闰月边界未穷举|
|T25|部分|C 混购拒绝，cart-checkout 通过，优惠前 1600 后 1400 完整链路待验|
|T26|部分|M 两店各 800、分店事件，D 取齐后一次交付，未实打|
|T27|部分|C 热食三单 330 和混合拒绝，十档、第六单及跨店计数待验|
|T28|部分|D 未取齐与重复交付 409，错码、越权和限次持久化待验|
|T29|未验证|跨店半接单及退款竞态未执行|
|T30|部分|C 管理事件含付款，M 含会员事件，实际收件及日周审核未验|
|T31|部分|M 未使用申请、使用后审核，PG 退款和消费竞争待验|
|T32|部分|C 两种模拟付款，M 重放和异常回执，缺逐渠道乱序与退款全矩阵|
|T33|未验证|A11 假设不能证明当前费用，未查控制台或采购|
|T34|部分|M 合购竞争一笔 PAYMENT_PENDING，双端独立购卡及异常对账待验|
|T35|部分|M 分店事件，未验证自动手动混合触发时序|
|T36|部分|M 改价复核，缺过期、售罄和顾客再次确认全链|
|T37|未验证|A06-2 overlapping claims 需 PG，C 双人单任务不足以证明五抢二|
|T38|部分|C 三单 330，缺动态追加、锁价和撤销复核|
|T39|未验证|切换、停业、支付三方并发未跑|
|T40|未验证|未知打印结果与重启查回执未联调|
|T41|未验证|超时修改、领取与外呼竞态及无流量恢复未验|
|T42|部分|S 身份和权限拒绝，C 跨店、SSE 隐私，remarks 脱敏，PG 撤权及全字段篡改待验|
|T43|部分|S 同源、权限、链接、篡改拒绝，未实际还原或追平增量|
|T44|未验证|无本轮混合专项负载、云限额或成本证据|
|T45|未验证|无四角色授权手机、设备及渠道实测|

最小下一步为在同一独立分支提供批准的离线锁定依赖和专用本地 PG 工具与空测试实例，按清单重新运行；在此之前保留全部上线阻塞。
