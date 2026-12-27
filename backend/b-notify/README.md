# H404 B02-1 · 服务端订单事件与模拟分发

仅用于隔离测试。按 V1.4 开发，代码放在 B 组 `feat/fulfillment-notify@322a12a` 的 `backend/b-notify/`，联测契约、样例和 Mock 取自 `origin/main@4f97d0e`。沿用 CommonJS、A 组校验器和 Node 内置模块。实测 Node 24.21.0，无新增依赖、数据库驱动、迁移、客户端入口或对外监听。

## 在仓库根目录复验

B 分支原版 Mock 的基础回归使用以下命令。测试仅在自己创建的 127.0.0.1 随机端口重置内存夹具，关闭时只关闭自己的服务器。不会连接已有 Mock。

```powershell
node --test --test-reporter=spec backend/b-notify/tests/flow.test.js backend/b-notify/tests/rules.test.js backend/b-notify/tests/recovery.test.js
```

完整复验需要同一提交的 A 组 Mock 和契约。以下步骤只从已有 Git 对象导出临时副本，无需更换分支。把命令中的 git、node 替换为本机可执行文件绝对路径也可。可选环境变量 `B021_EVIDENCE` 指向空的测试证据目录。

```powershell
$baseline = Join-Path $env:TEMP ("h404-b021-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $baseline | Out-Null
$archive = Join-Path $baseline 'main.tar'
git archive --output=$archive 4f97d0e0bc0d30b26d7ccdee51f9e94ccc11d5ca backend/mock backend/db/payment docs/contracts data/menu.js data/vip-config.js pages/store/catalog.js utils
if ($LASTEXITCODE -ne 0) { throw "无法导出契约基线" }
tar -xf $archive -C $baseline
if ($LASTEXITCODE -ne 0) { throw "无法解包契约基线" }
$env:B021_BASE = $baseline
node --test --test-reporter=spec backend/b-notify/tests/flow.test.js backend/b-notify/tests/rules.test.js backend/b-notify/tests/recovery.test.js backend/b-notify/tests/lease.test.js
```

`lease.test.js` 通过 A09 的真实 HTTP 路由注入内存持久层替身。旧版 Mock 缺少这组路由，直接在旧版指定这份测试会标记跳过。此套件不启动 PostgreSQL，未验证行锁、租约时钟、退避和死信表。两版共用的用例不能相加作为独立覆盖数。

## 服务端入口

`require("./backend/b-notify").createConsumer(options)` 仅供授权的服务端代码持有。没有将接口映射为面向小程序的 HTTP 服务。详见 `tests/helpers.js` 和 `tests/flow.test.js` 的可运行用例。

| 参数 | 约束 |
| --- | --- |
| origin、mode | 只接受本地 HTTP 回环 IPv4 及显式端口，拒绝 7897 和重定向。mock 读取内存 Outbox，lease 对接隔离 A09 配置。两种模式均校验能力开关。 |
| token、actorId | 从隔离服务的受控登录结果取得。内存模式仅限 A 组固定管理员夹具，租约模式每轮通过 /auth/me 校验身份、激活状态及 all 范围。不得用顾客或商家令牌代替。 |
| directory.sessions | 由服务端维护的 Map，以不透明对象作为会话句柄，映射到已授权主体。id 用身份引用，role 为 owner、admin、customer、merchant 或 runner。必须 active，后台全链查询另需 audit。事件自报角色无效。 |
| 门店、跑腿限制 | 商家必须绑定 merchantId 且值班。跑腿须匹配校区、业务、值班和当前配送许可。canDeliver 由服务端判断路线与服务范围，load 和 tripChannel 还限制新任务提醒。领取后仍由 A 组判定真实归属。 |
| directory.customers、directory.grants | 前者按主单或会员购买单绑定顾客 ID。后者按主单绑定 userId、authorized 与一次性 grantId。身份或授权不明确时不发对应提醒。当前模拟映射不代表已接入真实授权目录。 |
| file、pageSize | 使用包外私有文件的绝对路径，父目录需存在。仅一个消费者进程写入同一文件，单实例禁止并行 sync。来源、身份或模式改变时应换新文件。pageSize 为 1–50。 |
| simulateFailure | 可选的本地故障注入函数，返回 true 表示本次失败。无外发适配器。 |

- `await worker.sync()` 在 mock 下从 afterEventId 继续读取至当前末页，在 lease 下仅领取一个有限批次。SSE 通过 `await worker.watch(signal)` 唤醒 GET 对账。重连需重新调用 watch 或 sync，同一来源使用同一文件。
- `worker.inbox(handle)` 只返回本人授权的摘要，`worker.available(handle)` 仅返回当前符合条件的可领任务。用 `worker.trace(adminHandle, orderId)` 查看事件、消息、发送尝试和异常。只有服务端可查完整记录，不应序列化给普通客户端。
- 订单详情仅取业务引用、门店关联、状态、数量和本店商品摘要。旧 Mock 缺少主单引用时先查本地映射，仅在缺失时通过授权的管理只读列表核对。不会写入门店、付款或配送数据。接单与打印请求各自留痕，无实际打印。
- 本地日志临时写入后原子替换。GET 发送失败保留原游标，下一次显式同步只处理仍有权接收的失败对象。租约模式先持久化再确认，409 丢弃旧租约，回执未知等待来源重投。无定时重试、自动拨号、真实订阅或企微发送。
- 仅在观察到门店子单 preparing 时生成制作提醒。发现开放任务的门店数与订单不一致时，阻止在 B 组列表展示并模拟告警。消费侧不会改写上游任务。送达明细不单独触发整单订阅，需 delivery.completed 与主单配送状态共同确认。

本地日志为小规模单写模拟，完整快照不适合生产并发。后续的共享去重约束、收件授权数据源、正式迁移及厂商接入均需单独评审。回滚时停用此模块，保留审计证据，仅移走本次新建的 backend/b-notify 目录即可。

## B04-1 本地模拟厨房票

仅 mode=mock。B02 的 sync() 或 watch() 消费 merchant.accepted 时按子单原子入队，print.requested 留痕，不重复出纸。每轮 sync() 结束后处理队列一次，下一轮核查 unknown 或重试明确未出纸的 retryable。无定时器，watch 无新帧时需另行串行调用 sync()。模拟器只接收过滤后的票面和任务标识，返回 printed、not_printed，其他结果视为未知。默认模拟提交成功，未知回执无证据时保持未知。使用同一 file 的单写实例，重启延用原文件。

- w.printStatus(handle) 查看本店或具 audit 权限的管理员可见的状态、批次、操作人和 history。w.preview(handle, jobId) 从当前可履约订单重建已模拟打印的票面，不存取餐码或原始备注。
- await w.reprint(handle, jobId, {confirm:true, reason:"卡纸", requestId:"copy_01"}) 仅显式 canReprint 授权的本店商家或审计管理员可用。模拟原因可选卡纸、字迹不清、小票遗失。相同操作人和请求号重放同一补打任务。不得补打副本或未知结果原单。
- node backend/b-notify/tests/preview.js > docs/handoff/B04-1_PREVIEW.html 在仓库根目录生成离线样张。仅模拟，不连接设备。

B03-1 隔离联调补充：lease 模式只在调用方显式提供 simulatePrint 函数时启用上述模拟队列。仍需回环地址、模拟能力和管理员会话校验。每轮认领、日志落盘和回执结束后才处理本地模拟打印。默认 lease 行为不变。
