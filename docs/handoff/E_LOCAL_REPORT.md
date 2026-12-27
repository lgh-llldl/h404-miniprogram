# H404 E 阶段本地复验

结论为本地集成可复核。PROD_LOCKED 保持，禁止上线。未访问生产、购买资源、推送或触发真实服务。以下为实测范围，不代表 V1.4 全部或上线验收。

## 基线及失败追踪

恢复包 checkpoint-0159 的 SHA256SUMS 校验通过。3e260b6 与三项未提交补丁恢复为 db9cfdb。main 1b5ef96 与 D08 a32ff0e 本地整合，B 工作台 77bf417、顾客 12061f6、小卖部 31db2c7 均为祖先。0001–0025 相对 D08 无变化，仅增加 0026。主干 data/menu.js、pages/store/catalog.js 无变化。默认单行程、小卖部报酬模拟，订单号取餐、照片送达。

原 ci.log 的 PG01-03 误将 0026 新增后的 pending 数写成 24，现为 25。旧 e05b.log 的重试来自 worker 订单投影缺商品明细，已补本店明细与订单号。旧 E09 直接修改实收被 PG 触发器拦截，保留拦截断言并以只读 CTE 模拟一分漂移。消息页按返回 ID 及 readAt 逐项确认，失败仍未读。9e4f13d 含部分失败、外链、会话切换测试。

## 复验

Node 24.24 / PostgreSQL 17.12。根目录运行 npm ci --prefix backend/db --ignore-scripts 和 npm ci --prefix backend/mock --ignore-scripts。使用隔离用户、PG17 工具 PATH，执行 bash scripts/e01-ci.sh。数据库脚本自行创建随机口令的 loopback 临时集群，端口 55582。不得连接共享库。

- final.log 退出 0。工作台 47、通知 56、数据库 296、分库集成 87，Node 汇总 486 通过。另有顾客 smoke、store、vip、cart-checkout、customer-ux、store-ux、消息、契约和会员入口。home-v2 不重复计数。全量启动点 f32e4d4，运行期间补了 worker 批次与 E03/D09 测试，完整结果不视为最终提交的单次全量。
- check2.log 在上述变更和 d3de8aa 测试内容落盘后独立复跑 E03 与 D09，4/4 通过。与上面有重叠。工作台客户端 passwordLogin、会话管理及 currentSession 通过 wx 仿真桥接真实本地 PG HTTP。验证账号限流、重置、撤销、停用，匿名及商家照片拒绝、跨单拒绝、无效图拒绝、顾客送达后读取、跑腿失权、重复完成消息与应付各一。未检验照片场景真实性。
- E10_DRILL=1 bash backend/b-integration/run.sh 使用 55586。第二次 10 秒 497 请求，49.7 RPS，P95 12.70 ms，P99 32.29 ms，失败及丢弃均 0。19 单全部送达，19 笔模拟应付共 2850 分，未见重复应付、重复成功支付或负库存。第一次同请求量 P95 19.61 ms。资源采样受 /proc 限制，缺失项为 null。不用于云端容量承诺。
- 两次 pg_dump/pg_restore 到独立空库。按 id 排序逐行 JSON 摘要比对订单、明细、支付、退款、结算、配送、凭证和消息八表一致。第二次只读凭证清理预览为零。临时集群已停并清理。尚缺异地可信摘要、增量追平及真实 RPO/RTO。

## 接入与限制

- E03 仅 TEST PostgreSQL，H404_WORKBENCH_ACCOUNTS=database、H404_MOCK_FIXTURES=0。H404_ACCOUNT_MANAGERS 配置授权管理员用户 ID。由已有非演示管理员持会话和幂等键 POST /api/v1/admin/workbench/accounts，create 绑定已审批商户或跑腿 roleId，reset、disable、revoke 按 username。测试注入初始管理员，实际首管受控开户、运营资金分权待确认。密码 scrypt，失败五次锁十五分钟，会话 720 小时。
- E04 复用 cloudrun.example.json 与 Dockerfile，补构建上下文白名单、账号模式互斥。无 Docker 构建、真实云托管、VPC、CA、主机名及错误证书拒绝实测。仅本地回环，禁止直接对外使用。
- E05 backend/b-notify/worker.js 的 runBatch 接收受信 host 的 db、directory、私有目录内 file、auditHandle、retryPolicy。无 HTTP 管理员令牌。使用进程内能力和固定消费标识，尚未证明独立云 IAM 或数据库最小授权。单写者持久卷，锁冲突拒绝；异常退出残锁须核实旧实例停止再由运维处理。D09 验证源确认后重启补入 C04、再次运行零新增、未授权及锁冲突拒绝。真实调度、跨实例容灾未验证。
- E06/E07 provider-simulation.js 仅本地请求和回执样例，C04 默认模拟。飞鹅 Open_printMsg https://feieyun.com/open/apidoc-cn.html 和腾讯云模板语音 https://cloud.tencent.com/document/product/1128/37723 参考公开字段。企微 textcard 仅模拟，接口版本待复核。未核实飞鹅型号语音命令，明确拒绝。无真实发送、签约、设备、凭据、电话、企微或供应商回查验证。
- E08 私有 PG 存储。单图 5 MiB、1600 万像素、缩至最长边 2048，单任务每跑腿最多 10 张不同图片为暂定技术防护。proof_inventory.sql 按传入 cutoff 只读统计终态无引用项。保留期限、对象存储、实际清除待批准。
- E09 模拟回调与对账，普通及合并收款精确比对，检查成功退款累计超额。未真实支付、清算或对账。E11–12 保留 data/compliance.js 待备案字段。真机、微信开发工具、真实主体资质、隐私与运营审批、云端演练均未完成。

恢复方式为在含上述 main 与 D08 对象的授权克隆中校验 SHA256SUMS，运行 git bundle verify E.bundle，git fetch E.bundle refs/heads/feat/e01-integration，再在空闲隔离工作树 git switch -c review-e FETCH_HEAD。不要覆盖已有分支。

## 最新联合交付（优先采用本节结果）

B 的 H404-joint-ux.bundle SHA256 为 705114b83d66dfed525ddf729b321ae9d6c440b005ca67e8b14ec8a7a3f45b39。共同祖先 a32ff0e，1af8eed..8216b18 实际只有五个提交，正常合并 78ccdd4。对比 1af8eed 未修改后端核心、迁移、商品数据和九 SKU 目录。此前的 77bf417、12061f6、31db2c7 均已在历史中。

最终代码 591efa74f2cd94ae15bbce77387e77b72b8cad68 运行 bash scripts/e01-ci.sh，退出 0。joint.log 对应同一次完整运行。顾客新增 5、工作台 58、通知 56、数据库 296、分库集成 87，汇总 502 项通过，失败、跳过、取消、待办均为零。顾客旧入口、消息确认、契约、会员另通过。B 的 view-check.js 在集成根目录运行，40 个页面或组件静态检查通过。覆盖管理员跨渠道响应隔离、登录过期、双指滑动保护、重复导航、清空购物车确认、地址返回和会员查询乱序。此前 486 项及定向 4 项不叠加计数。临时 PostgreSQL 已停止，未留测试集群。后续仅本报告提交。请独立复核，不据此开放生产。
