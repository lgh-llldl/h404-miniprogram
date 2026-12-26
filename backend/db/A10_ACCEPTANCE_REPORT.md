# H404 A10 验收草案

2026-12-26，A 组，feat/pg-a10-acceptance，基线 011816efe99b1a2490944ec6322c901c2cbe7198。

**A10 通过 = 仅内测候选，不代表可生产或可真实收费。** 当前仅建议继续隔离联调。真实商家做单、正式会员收费、真实支付、真实结算、自动外呼、正式发布全部关闭。未采购、部署或使用真实用户资料。

## 已通过的本地检查

- backend/db 执行 npm test，242 项通过，失败与跳过均为零。新加 5 项见 tests/a10_acceptance.test.js，另在 tests/a02_orders.test.js 新增 2 项取餐码、订单号、支付单号碰撞重试回归，复用 tests/a10_fixture.js。商家从接受到 ready，配送从领取到交付走 SQL，财务通过管理 API 复核应付、周单和 settled_mock。SQL 并发条件更新只证明该语句防重。
- backend/mock 的 npm run check:sql、npm run check:contracts、npm test、node tests/membership.test.js 均成功。根目录 scripts 下 smoke、vip、cart-checkout、store 均成功。迁移 0001–0020 与 origin/main 一致，无新迁移。
- 合购报价重新校验及会员购买共用数据库锁定报价的 configSnapshot，旧报价无快照时沿用原逻辑。独立购卡读取当前配置。仍复核到期、商品、库存、会员状态与购买资格。初次回归发现独立购买的请求 ID 与快照参数位置冲突，已拆分调用后全量复测。
- PG 回环 Mock 按直连 IP 每分钟固定窗口限流，H404_PG_REQUESTS_PER_MINUTE 默认 60000，仅为隔离测试参数。429 返回 RATE_LIMITED 和 Retry-After。未验证跨实例配额、网关代理策略或流量攻击防护。
- A09 exponential delay and dead letter 验证连续 nack、退避、第五次死信。A09 contention, SIGKILL 与 final expired lease 验证过期重领、旧令牌拒绝和最终死信。用 SQL 推进到期条件，未等完整生产周期。

## 复现与待填写实测

在 backend/db 按任务要求从环境注入相同的 DATABASE_URL 和 H404_PG_TEST_DATABASE_URL，仅使用 127.0.0.1:5440/h404_pgtest_a10。以下脚本单独串行运行，勿与其他测试并行。使用随机 schema，退出清理。

```sh
node checks/a10_drills.js
node checks/a10_load.js --levels daily,peak,burst --duration 60 --concurrency 64 --out /tmp/a10.json
```

- 协调者实测（2026-12-26，PostgreSQL 17.12，127.0.0.1:5440，修复取餐码碰撞后重跑）：`node checks/a10_drills.js` 退出码 0。事务除零回滚、pg_dump -Fc 恢复到以 template0 新建的 h404_pgtest_a10_restore，均为 114/114 张表（随机测试 schema 57 张 + public 57 张）的行数、*_fen 合计与排序行 md5 摘要完全一致，mismatch 0。基线共 426 行；测试 schema 内 orders 4 行 total_fen 合计 6300，payments amount_fen 合计 7098，refunds amount_fen 合计 1600，finance_sheets total_fen 合计 1470，settlement_entries amount_fen 合计 7568，membership_purchases price_fen 合计 798，runner_trips reward_fen 合计 270。恢复库与临时文件在结束后删除，pg_database 仅剩 postgres、template0、template1、h404_pgtest_a10。数据规模较小，属于功能一致性演练，不代表大数据量恢复耗时。
- 备份恢复方法：脚本真实 pg_dump 到私有临时目录，以 template0 新建 h404_pgtest_a10_restore。已有同名库时失败退出，正常结束删除本次副本与临时文件。逐表比较行数、整数及 numeric 的 *_fen 列合计与排序行摘要。含已付款待处理订单、退款、会员权益、库存、租约和结算。另注入除零错误核验库存事务回滚。
- 协调者实测重启：同一脚本内 Node 子进程 SIGKILL 重启后 114/114 张表一致；pg_ctl 停止 PG 期间商品接口返回 HTTP 500（PG_REQUEST_FAILED ECONNREFUSED），重新启动后请求成功且 114/114 张表一致；`pg_ctl -D /workspace/h404-a10-pgdata restart` 后 114/114 张表一致。订单、支付、库存、会员购买、outbox 投递/租约、账本与结算表均包含在逐表比对中。结束后 5440 正常监听。
- 重启演练方法：脚本会中断该专用实例。Node SIGKILL 重建、PG 停启和 pg_ctl restart 后逐表比较。断库期间商品请求实测 HTTP 500，恢复后成功。未提供统一 503 或维护提示。首次启动缺少端口参数导致启动失败，已显式固定 5440 和回环地址。同步重启后先等待空闲连接断开事件，再验证新连接。
- 协调者实测性能（修复取餐码碰撞后，每档 60 秒，在途并发上限 64，回环 Node + 隔离 PG 17）：

| 档位 | 在线用户模型 | 目标 RPS | 实际 RPS | 请求数 | 错误率 | p50 ms | p95 ms | p99 ms | 丢弃 | PG 连接峰值（活动峰值） | Node CPU 峰值 / RSS 峰值 | PG CPU 峰值 / RSS 峰值 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| 日常 | 500 在线 / 10 秒一次 | 50 | 50.00 | 3000 | 0% | 2.64 | 7.02 | 8.72 | 0 | 2（1） | 13.9% / 105 MiB | 25.6% / 627 MiB |
| 峰值 | 2000 在线 / 10 秒一次 | 200 | 199.94 | 12000 | 0% | 2.18 | 7.00 | 9.10 | 0 | 5（1） | 22.0% / 190 MiB | 51.4% / 653 MiB |
| 突发 | 2000 在线 / 4 秒一次 | 500 | 499.78 | 30000 | 0% | 1.91 | 7.40 | 11.71 | 0 | 5（2） | 41.9% / 191 MiB | 125.7% / 989 MiB |

  三档累计 2250 笔订单、2250 笔成功支付、2250 次商家接单、2250 个配送任务、2250 条打印请求事件，支付金额与订单金额不一致 0。分接口最慢项为突发档 outbox claim（p95 14.91 ms，p99 18.09 ms）与日常档模拟回调（p99 13.55 ms）。CPU 以单核 100% 计，PG RSS 为 postmaster 与子进程 RSS 求和，重复计入共享页，只能作上限参考。连接池上限为 5，突发档连接峰值达到 5。

  修复前同一压测（每档 60 秒）突发档出现 3 次模拟支付回调 409（错误率 0.010%），3 笔订单停留未支付；日志定位为同商家取餐码随机碰撞触发 merchant_orders_merchant_id_pickup_code_key。pg_orders.js 改为对取餐码、订单号、支付单号使用定向 ON CONFLICT DO NOTHING 重试（最多 10 次），修复后突发档 0 错误。单商家取餐码空间仍为 90 万个且永久唯一，接近上限时仍可能耗尽重试。
- 性能模型：3000 DAU，日常 500 在线每 10 秒一次，峰值 2000 每 10 秒一次，突发 2000 每 4 秒一次，目标分别为 50、200、500 RPS。假设商品 50%、方案和报价各 10%，下单、预支付、模拟回调、查单、商家接单、outbox claim 各 5%。这是共享测试身份的聚合到达率模型。并发参数限制在途流程，超载丢弃单独计数。各档时长单位秒，JSON 含分接口分位毫秒、错误率、吞吐、累计业务计数及资源采样。CPU 按单核计，PG RSS 求和会重复计算共享页，pg_stat_activity 统计同库同应用连接，排除当前采样连接。
- 性能瓶颈：本次短测未见延迟瓶颈，所有档位 p99 低于 20 ms；可见的容量约束是连接池上限 5（突发档达到 5）、突发档 PG CPU 峰值约 1.26 核、共享测试身份带来的同用户事务锁串行化，以及 outbox 事件持续积压（claim 未做下游消费与 ack）。重点检查 5 连接池、共享买家事务锁、事件积压和商品列表响应。claim 不做下游消费。短测不能证明持续容量。正式复核需持续 200 RPS 20 分钟及突发 30–60 秒，检查普通读取 P95 < 500ms、核心写入 < 1s、非预期 5xx < 0.5% 及核心一致性零错误。

## V1.4 验收矩阵

通过仅指列出的本地范围。A02–A10 指 tests 下对应编号的测试，contract 和 membership 指 backend/mock/tests 中相应脚本。

|编号|状态|具体证据及缺口|
|---|---|---|
|T01|通过|contract 的 sku_hot_test_1499、1500 门槛与配送费断言|
|T02|部分|A06 auto acceptance 验证付款即释放及打印事件，未接设备|
|T03|通过|A02 并发重复支付回调、A03 合购回滚、A07 cross-store 并发入账|
|T04|通过|contract 的 sku_conv_test_749、750 门槛与配送费断言|
|T05|通过|A03 独立周期与 contract 的 memberHot、普通小卖部报价|
|T06|部分|contract 双跑腿返回 200/409，A10 SQL 并发更新一次，PG HTTP 未开放|
|T07|未验证|缺少离线设备、手机工作台与回执联调|
|T08|部分|A06 configurable timeout sweep 并发仅一条 timeout，退款取消；多阶段催单未验|
|T09|未验证|A09 仅验证事件租约恢复，未覆盖催电话调度恢复|
|T10|部分|A10 两业务 ready、逐项取送、周单及模拟结算，未验证用户端通知和配送 API|
|T11|部分|A06 cross-store progress 跨店操作 403，A05 地址隐私；导出未验|
|T12|部分|A05 paid merchant and runner privacy 验证授权范围，PG 领取写入未接|
|T13|通过|A06 rejection prevents ready、A07 partial refund freezes payable、A04 原路退款|
|T14|通过|A08 live SKU 与 both channels preserve historical task pay，A10 scheduled buyPass|
|T15|部分|A04 HMAC、未知单、金额异常及补单，外部告警未验|
|T16|部分|a10_load.js 本地混合短测，持续负载和独立用户会话待验|
|T17|部分|A06 mode replay、auto acceptance、paused 验证模式与打印事件，未实打|
|T18|部分|A06 queued merchant request、competing decisions 和并发容量，模式与释放完整竞态待验|
|T19|通过|membership 的 atomic reservation, sixth charged 与 A07 paid noodle services|
|T20|通过|A03 末次并发预留及合购重复回调|
|T21|部分|A03 独立周期、A07 dual membership legs and refunds，厨房终端未验|
|T22|通过|contract 频道隔离与 membership 独立月卡低额订单|
|T23|未验证|提审资质、隐私、退款、投诉入口需真机核查|
|T24|部分|A03 独立周期断言固定 2592000000ms、禁重购及重开 5 次，未逐个覆盖日历边界|
|T25|部分|A07 discount, rollback 和 cart-checkout 第 7 项，独立购物车全交互待验|
|T26|部分|A10 热食两店各 800 分，A02 跨店一次配送费，实际打印和一次送达码未验|
|T27|部分|A07 ten batch tiers 覆盖两业务十档，contract 拒绝混合，PG 第六单 HTTP 未验|
|T28|未验证|PG complete 返回 404，未验证送达码防重、错误码及越权|
|T29|部分|A10 接单前全额退款，A04 接单后审核，A06 refund and merchant acceptance 竞争，半接单组合待验|
|T30|部分|A07 daily、generate、review，A09 admin 消费，管理员实际收件待验|
|T31|通过|A03 membership refund races payment、A08 refund benefits 两频道审核|
|T32|部分|A04 两种 mock 异常退款、重复迟到及金额校验，未逐渠道全排列回放|
|T33|未验证|未取得云资源与通知实际报价，300 元月上限未核算|
|T34|部分|A03 T34 simultaneous first purchases 与独立周期，跨渠道并发异常对账仍需联测|
|T35|部分|A06 cross-store progress 和 A09 split 验证分店事件，设备端未验|
|T36|部分|A02-06 实时价格、A08 legacy quotes、A03 到期失效，顾客重新确认界面未验|
|T37|未验证|没有 PG 五任务重叠抢领接口；outbox 领取不能替代跑腿抢单|
|T38|部分|contract 三单 330 分，A07 locked quote after cancellation，动态扩批 HTTP 未验|
|T39|部分|A06 paused, closed 与 outbox rollback，三方同时切换组合未验|
|T40|未验证|缺少打印设备未知状态与 Worker 重启查回执|
|T41|部分|A06 商家超时扫描、A09 merchant timeout；配送无超时判定及持久化路径，电话竞态未验|
|T42|部分|A10 角色、撤权、金额和限流，A05 地址、备注及 remarks.test.js；送达码与全部伪造组合未验|
|T43|部分|a10_drills.js 全表恢复与重启核对，未验证备份点之后的增量追平和外部任务续跑|
|T44|部分|a10_load.js 分档回环短测，未验证云限额、费用及独立商品写入、购卡和抢单专项峰值|
|T45|未验证|四角色授权真机、设备及正式渠道均未接入|

## 上线阻塞与交接

A 组需完成 A06-2。PG 的 trips、claim、pickup、items/complete 当前均断言 404。补齐配送超时、送达码权限与防重、故障维护响应、增量恢复及容量复核。B 组需联调超时 Worker、企微、订阅、打印回执和电话模拟。生产云环境、监控、备份、费用、真实微信支付及退款对账、真机和资质审查都须另行验收及授权。未通过的 P0 不得放行。

回滚可撤回本次应用代码及测试脚本，无数据库结构回退。合并前由另一位协作者复核配置快照、接口和安全改动。
