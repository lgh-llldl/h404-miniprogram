# B03-1 首笔订单联调与 B 组交付清单

**结论**　独立 PostgreSQL 17.12 上的 A 组 HTTP API 与 B 组事件消费、模拟票据、工作台页面逻辑联调 4/4 通过。热食两店同一主单，实付模拟金额 1700 分，配送费 100 分，跑腿应付和结算单各核到同一笔 150 分。商家协议价缺两项，未确认商家结算金额。真实微信界面、外部服务与生产上线未验收。

[实际测试输出](B03-1_RESULTS.txt) · [联调用例](../../backend/b-integration/first-order.test.js) · [隔离启动脚本](../../backend/b-integration/run.sh) · [厨房样张](B04-1_PREVIEW.html)

## 环境与边界

- 原 Dot 云电脑 h404-continuation/B01-4，feat/b01-4-merchant-workbench。开工 git status -sb 干净，git log -2 核对 ede2f3c、7b2e887。沿用 cffa54e 集成的 bdaad70（PR #39）和 978bb11。对照 A06_2_DELIVERY.md、OpenAPI、PG 与 Mock 路由。两工作树 pg_delivery.js 最近提交均为 fad8b07，未联网刷新远端。
- 只读参考 A12_TEST_REPORT.md 及已解包的 PG 17.12 工具。B 目录独立离线安装锁定 pg 8.23.1，Node 24.24.0。每轮用 mktemp 在 B 的忽略目录内建私有数据目录，随机口令、SCRAM、仅 127.0.0.1:55493、无 Unix socket。新库 h404_pgtest_b031，普通用户 b031_test，无建库建角色权限。各用例由 A 的 workbench_server 测试工具在随机 schema 初始化现有迁移和测试数据，PG 子进程禁止回退业务内存状态，HTTP 使用独立临时端口。测试结束已停机，pg_ctl status 确认 no server running，临时实例目录已清理。未使用 A 数据库或生产连接。
- B 只经 HTTP 操作业务。B02-1 使用实际 PG outbox claim/ack 和管理员会话。backend/b-notify/index.js 允许在 lease 模式显式注入 simulatePrint，未提供函数时维持原行为。只在消费完成后处理模拟队列。虚拟收件目录、订阅授权、消息投递、票据、支付回调和退款均属测试。外呼未执行。无系统权限变更、外联、生产解锁、推送或合并。
- 角色由既有测试夹具提供，顾客 usr_customer_demo，热食 mer_hot_a、mer_hot_b，小卖部 mer_conv，跑腿 run_demo_001、run_demo_002，管理员 adm_demo。使用 sku_hot_a_800、sku_hot_b_800 和 shop-noodles::普通桶，按服务端现有费率，不改商品、协议价、正式契约、迁移或用户界面。

## V1.4 验收映射

下表只覆盖列出的场景，带有多个条件的编号按实测子项记录。

| 条款 | 实测证据 | 范围 |
|---|---|---|
| T02、T03、T17、T26、T35 | 热食 800+800 分，报价含一次 100 分配送费。重复支付回调仍只有一条付款事件。A 自动接单先出一张，B 手动接单同键重放后共两张，各店只含本店商品。两店受理前任务池为空，受理后一个任务两个取餐点。热食消费 17 条事件。 | PG HTTP、模拟付款与出票 |
| T06、T11、T12 | 越店接单 403。公开任务无联系地址及取送码。另一跑腿读已领取任务 403、再次领取 409、读管理员账本 403。两人并发竞抢另由工作台回环用例验证。 | PG 顺序冲突，内存 Mock 并发 |
| T10、T26、T28 | POST /deliveries/trips 领一主单。第一店取完注销，原令牌 401，新会话 GET 同路径恢复一已取一待取。逐店出餐取齐、出发、错误送达码 400、正确码同键重放、新键重复 409。顾客状态 delivered，完成事件和模拟送达订阅各一次，追踪日志无取送码和地址字段。 | PG HTTP |
| T10、T30 | 管理员 ledger 中 runner_payable 仅一笔 150 分，按上海时间当前周生成后 sheets 中跑腿总额 150 分。两项商品协议价 unconfigured，未生成虚构的商家金额，未审核打款。 | PG 管理员 API，以独立测试库为限 |
| T19、T21、T22、T30 | 独立小卖部月卡重复回调仅激活一次，付款与开通共两条管理员提醒，无厨房单或票。五份冲泡费用和配送费为零，剩余 5→0，出餐后第六份报价 100 分，普通热食仍收 100 分配送费。小卖部一张票、20 条事件、跑腿应付 120 分。 | PG HTTP，会员和收件人均为虚拟身份 |
| T10、T13 | 小卖部实际登录页事件进入商家出餐、跑腿领取取餐、退出清缓存重登、上报异常、管理员 API 恢复、出发和送达，再进管理员订单首页。另测手动接单前取消，退款 1700 分成功，无票、无待领任务、无跑腿应付。 | PG HTTP，Node 模拟 Page、wx、弹窗和导航 |
| T07 | 打印模拟提交超时，先查回执，确认未出纸才用同一批次重提，模拟出票一次。期间商家端仍查得到 accepted。另有补打权限、重启、断线与通知失败回归。 | PG 业务状态，故障为模拟注入，未验证设备告警 |
| T27、T29、T32、T37 部分 | 五单上限、分频道、锁价前后取消、回调重放及退款等详见工作台与 Mock 输出。未覆盖所有并发组合或全部支付渠道。 | 内存 Mock 与测试夹具 |

## 复验

在仓库根目录使用 Bash。PATH 只需指向可用的同版 PG 工具。依赖安装在测试前执行一次。测试输出按套件保留，避免重复累计。

```bash
(cd backend/db && npm ci --offline --ignore-scripts --no-audit --no-fund)
env -i PATH="$PWD/../A12/backend/db/node_modules/.a12pg/usr/lib/postgresql/17/bin:$PATH" HOME="$HOME" bash backend/b-integration/run.sh
export H404_MOCK_SERVER=$PWD/backend/mock/server.js H404_MOCK_HOST=127.0.0.1 H404_DB_MODE=memory H404_PAYMENT_PROVIDER=mock H404_LIVE_PAYMENT_ENABLED=0
node --test backend/workbench/tests/*.test.js
node --test backend/b-notify/tests/{flow,lease,recovery,rules}.test.js
node --test backend/b-notify/tests/printer.test.js
node backend/mock/scripts/validate_contracts.js
node backend/mock/tests/contract.test.js
node backend/mock/tests/membership.test.js
git diff --cached --check
```

PG 联调 4/4，工作台 13/13，通知 33/33，打印 9/9，OpenAPI 解析、契约文件、Mock HTTP 契约和会员脚本通过。此前 32/33 的整单交付断言已由 B01-5 按 A06-2 修正。旧报告的 PG 缺项仅由本次实际覆盖的场景补齐。A12 的 279 项未在本次重跑，也未计入上述数字。

## B 组总交付清单

| 原顺序 | 本地证据 |
|---|---|
| B01-1、B01-2、B01-3 | 继承 978bb11 内的独立工作台、开发身份、会话守卫及角色首页，见 backend/workbench/README.md。前两项没有独立提交或报告可供本次逐项核验。 |
| B02-1 | 978bb11，事件消费与模拟通知，[报告](B02-1_REPORT.md) |
| B01-4 | 70c8683 / c9f733a，商家工作台，[报告](B01-4_REPORT.md) |
| B04-1 | e82add5 / 7743e7c，模拟打印，[报告](B04-1_REPORT.md) |
| B01-5 | 7b2e887 / ede2f3c，跑腿工作台，[报告](B01-5_REPORT.md) |
| B03-1 | 96f214f，PG 联调、脚本和模拟打印接入，本报告与结果文件在后一提交 |

## 仍需核验

未找到微信开发者工具。登录、商家、跑腿、管理员四种页面逻辑已走本地 PG，但没有微信渲染、真机操作或四张运行截图。顾客下单使用 API，未做顾客端视觉验收。未核验真实微信身份、设备与外部消息、实际结算、真实支付、生产恢复、负载、自动电话、上线资格。PG 订单详情缺下单时间时票面仍显示“未提供”。两项协议价须由业务方确认后再测商家结算。未发现本次必须改 A 核心的缺陷。停止于本地检查点，A12 独立复核与 C 组后续留给协调方。
