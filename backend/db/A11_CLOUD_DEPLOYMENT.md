# A11 云端测试环境与数据库部署

## 选型与核验边界

依据 2026-12-26 协调方核验记录，优先复用 CloudBase 标准版。**需在控制台核实是否已开通**，并核对地域、到期日、剩余额度和数据库类型。仓库的小程序配置无法证明已购买。按[计费概述](https://cloud.tencent.cn/document/product/876/127357)，创建后不能切换数据库类型。旧 MySQL/NoSQL 环境无法原地改成 PostgreSQL，此时先请 Lo 决策。

* 在 PostgreSQL 类型环境中，[标准版](https://tcb.cloud.tencent.com/pricing)支持原生 PG 标准规格、云托管和 VPC。无需重复采购[独立云数据库](https://cloud.tencent.com/document/product/409/49577)或[轻量服务器](https://cloud.tencent.com/document/product/1207/73452)。
* Node.js 可使用云托管容器与 pg 驱动。[内网接入](https://docs.cloudbase.net/run/deploy/networking/vpc)须核对地域、路由、安全组和 DNS，VPC 不保证公网出口。[连接指南](https://docs.cloudbase.net/database/postgresql/connecting-to-postgresql)支持直连和池化。使用独立最小权限账号、受信 CA 和主机名校验。[Node.js 池建议](https://docs.cloudbase.net/database/postgresql/nodejs-cloud-function)从 3–5 开始，按最大实例数乘池上限，另留迁移、监控和 Worker 连接。
* [数据库规格](https://docs.cloudbase.net/database/postgresql/database-management)中微型共享资源，最高 0.5 核 1 GiB，无 SSL。推荐预算用标准 1 核 2 GiB，支持 SSL。标准按运行时长、存储按分配量计，升级标准和扩容存储前确认不可逆性。[备份回档](https://docs.cloudbase.net/database/postgresql/backup)可恢复到新库，套餐页列出 14 天回档，控制台再核对。
* [扩缩容](https://docs.cloudbase.net/run/deploy/configuring/autoscaling/about-instance-autoscaling)允许最小 0，有冷启动。TEST 建议单实例上限，按测试窗口运行。持续任务另需可靠唤醒。标准版环境 QPS 500，实际吞吐、PG 版本与扩展、内网 TLS、连接配额和 2000 在线均未云测。

## 月预算

按上方官方套餐与计费页，30 天 720 小时，1000 点折合 1 元，套餐内共享抵扣。假设独占套餐、无其他业务，优先采用下表的限时 TEST。所有用量均为预算假设。

|项目|用量与单价|资源点/月|覆盖及现金|
|---|---|---:|---|
|标准版|330000 点/月|—|199 元/月，已购则复用|
|PG 标准计算|1 核 × 720 × 342|246240|套餐内|
|PG 容量|20 GB × 720 × 0.5|7200|套餐内|
|云托管 CPU|1 核 × 480 小时 × 55|26400|套餐内|
|云托管内存|2 GB × 480 小时 × 32|30720|套餐内|
|HTTP 调用|10 万次 × 30 点/万次|300|套餐内|
|网关下行、容器外网出流量|各预留 1 GB × 800|1600|套餐内，公网待批|
|日志流量、存储|1 GB × 350 + 1 GB × 30 × 11.5|695|套餐内|
|逻辑备份标准存储|5 GB × 30 × 3.94|591|套餐内，上传待批|
|构建|100 核分钟 × 6|600|套餐内|
|通知、打印、电话、固定出口|仅本机模拟，无外发|0|0 元|
|合计|不启用超限按量|314346|199 元/月，已购且余量足则增量 0 元|

480 小时需人为控制，缩零本身不保证时长。按准则 2 核 4 GB 压测可将窗口缩至 240 小时，计算点数相同。若 1 核 2 GB API 全月常开，增加 28560 点，总计 342906 点，超额 12906 点；经批准开启按量后约 211.91 元/月。PG 单独改为 2 核 4 GiB 常开仅计算就需 492480 点，超出 300 元预算。固定出口另计 1000 点/天，未纳入。无云端支出或真实通知报价承诺。

## 环境与本地部署

|环境|数据库|启动与外部能力|
|---|---|---|
|DEV|h404_pgtest_dev|独立模板，仅校验，部署入口拒绝|
|TEST|127.0.0.1:5441/h404_test_a11|本机 Node 24、PG 17，mock 登录、支付、模拟结算和测试事件|
|PROD|独立占位，禁止连接|要求 verify-full、CA、非模拟渠道及强密钥；H404_PROD_UNLOCK 在 A11 不设置且无可用解锁值，任意输入仍拒绝|

在仓库根目录执行。使用私有目录，切勿将连接串写入命令行、日志或 Git。先清除冲突环境变量，Node 已有环境变量优先。测试实例预置 h404_a11 角色，专库建库和整库演练使用本机 postgres trust，禁止将该认证方式带到云端。

~~~sh
umask 077
mkdir -p "$HOME/.h404"
cp -n backend/deploy/env/test.env.example "$HOME/.h404/test.env"
# 在仓库外用编辑器替换密码占位符，特殊字符需 URL 编码
cd backend/deploy
node --env-file="$HOME/.h404/test.env" deploy.js
node --env-file="$HOME/.h404/test.env" supervise.js >>"$HOME/.h404/api.log" 2>&1
~~~

依赖缺失时先在 backend/db 执行 npm ci。部署器只建缺失的固定库，校验所有者，调用 migrate.js 按文件有序执行并复核 0001–0020。已应用历史或校验和不符立即停，禁止修写历史。启动后在另一终端执行 curl -fsS http://127.0.0.1:18111/healthz 和同端口 /readyz。首次业务请求初始化演示数据。严禁录入真人数据。

## Lo 确认清单

- [ ] 核实已购环境类型与可用额度，确认新购、续费、规格、地域、限额告警及超限按量开关，月总额不得超过 300 元。
- [ ] 逐项审批公网入口、域名、证书、出口、固定 IP、外部通知、备份上传、额外实例及独立 Worker。
- [ ] 云端测试前另审内网连接、TLS、容器监听与鉴权。生产环境、真实商家、收费、支付、结算、外呼和发布均保持关闭。A11 未购买、未开放网络、未上云。


## 本地验收隔离

默认回归使用 H404_PG_TEST_DATABASE_URL 指向的回环 h404_pgtest 系列库，测试角色只需在该库创建自己的 schema 并操作其中对象。恢复时将测试归档的 SQL 中随机 schema 标识符替换为新名称，保留 COPY 数据，事务执行后对账并清理。该路径仅用于小型隔离测试，展开的 SQL 限 64 MiB。部署和整库命令仍限定 APP_ENV=test 与 h404_test_a11。

监督器在子进程监听成功后转发 listening、PID 和本次启动的实例 UUID。现场测试在写入前对两条连接分别核验 /readyz 的 200 状态与 X-Instance-Id，连接丢失时禁止自动重连。重启请求通过 IPC 携带当前 UUID，由监督器操作匹配的子进程句柄。端口冲突或身份不符时停止验收。
