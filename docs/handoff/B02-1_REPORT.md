# H404 B02-1 订单事件读取与模拟消息分发验收报告

2026-12-26，UTC+08:00 ｜ B 组 · Codex ｜ 执行准则 V1.4

**结论**　B02-1 代码、调试及隔离模拟验收已完成。主测试集 **33/33** 通过，B 组旧基线兼容回归 **26/26** 通过，A 组原有检查 **3/3 个脚本**通过。兼容回归包含重复用例，不累加为 59 个独立用例。**原目录写回受阻，真实 PostgreSQL 联调未执行。** 双店手动接单全流程跑通，双店自动接单缺项可复现，B 组已对不完整任务停止展示并告警。

| 验证范围 | 结论与证据 |
|---|---|
| 模拟测试 | A 组两版内存 Mock 的回环 HTTP、SSE、B 组规则、跨进程恢复，以及 A09 原 HTTP 路由加模拟持久层。记录见交付包 `logs/b02-1/`。 |
| 真实后端联调 | 未连接 PostgreSQL、CloudBase 或任何真实订单服务。A09 HTTP 路由可调用的模拟结果不能证明数据库租约、事务或重启恢复通过。 |
| 未验证 | PR #39 最新远端状态、真机收件人授权、生产并发、外部投递与正式支付结算。没有发消息、评论 PR、提交、推送、合并、部署或采购。 |

## 1. 共同基线、分支与工作区

| 项目 | 复核结果 |
|---|---|
| B 组原仓库 | `<B_WORKSPACE>` |
| 分支与 HEAD | `feat/fulfillment-notify` · `322a12acb69d3782accc171d57ed73a528febec7`，即 PR #28 合并点 |
| 本地已核对的共同基线 | `origin/main` 为 `4f97d0e0bc0d30b26d7ccdee51f9e94ccc11d5ca`，合并 PR #38。B 组 HEAD 是其祖先，相差 25 个提交。未切换分支或合并。 |
| 推送保护 | push URL 为 `DISABLED_NO_PUSH`，`push.default` 为 `nothing`，未更改。 |
| 写回前原工作区 | `git status --short --branch` 显示 `## feat/fulfillment-notify` 和 `?? .b01-4-python/`。无已跟踪改动，无暂存变更。原未跟踪目录保持不变。 |
| 路径与交付 | Windows 拒绝在原仓库及报告目录新建目录，会话自动审批策略禁止申请提权写入。因此在 `<ISOLATED_TEST_ROOT>\work\b-322a12a` 的 HEAD 导出副本内完成开发，文件交付在同工作区 `outputs` 下。原位目标为仓库的 `backend\b-notify` 和 `<B02_TASK_DIR>\report-b02-1.md`。此表描述交付时状态。 |
| 执行环境 | Windows，Node.js 24.21.0，CommonJS，无新增依赖。任务书与仓库 AGENTS 已读，两份 V1.4 准则均为 1578 行，按行比较一致。模拟测试使用 `127.0.0.1` 随机端口。已有 18080 的一次只读健康探测超时，未据此判断进程状态，未停止或重置现有服务，未访问 7897 或改动代理。 |

**A 组接口复核。** 按 `4f97d0e` 的 OpenAPI、事件信封及样例、DB_ER、A05、A06-1、A09 与实现核对。A05 的 PG 身份通过会话与 `GET /api/v1/auth/me` 校验。A06-1 的接单、拒单、出餐由本店执行，取任务与订单详情受身份约束。PG 侧有配送读取与事件来源，不能把同版本内存 Mock 的领取、取餐、送达写接口当成已合入的 PG 履约写接口。

- 内存模式仅用 A 组隔离管理员身份，按 `GET /api/v1/events/outbox?afterEventId=…&pageSize=…` 分页。`GET /api/v1/events/stream` 作为唤醒信号，重连后以已保存游标补齐。旧 Mock 可能重复播放历史，SSE 本身不推进游标。
- A09 租约模式仅准已激活且范围为 `all` 的绑定管理员身份。`POST /api/v1/events/outbox/claim` 领取，保存本地结果后 `/ack`，处理失败 `/nack`。每轮仅一批，退避与死信归上游管理。未将接口开放给普通客户端。
- 订单上下文通过授权 `GET /api/v1/orders/{id}` 取得。旧 Mock 省略主单编号时先查已有子单映射，仅缺失时由服务端从授权只读列表唯一匹配。租约模式可从 `GET /api/v1/deliveries/{id}` 核对任务和校区。丢弃地址、取送码及自由备注。

## 2. PR #39 接口确认

任务书记录，12 月 26 日 18:31 B 组已同意 `GET /api/v1/deliveries/trips`，18:43 Lopo 已记录。该接口按已登录跑腿员本人查询未完成行程，详细敏感配送信息仍由受控详情接口提供。此次未重复确认、未向任何人发送消息、未评论或合并。

19:00–19:05 协调方记录显示 [PR #39](https://github.com/lgh-llldl/h404-miniprogram/pull/39) 当时开放、未合并，头提交 `f4f2d3700dd294b6a3fc6987d2f62738bf3b0321`，当时分支契约仅含 POST。**这不是实时远端结论。** 本次多次只读 `git ls-remote` 均报 `Could not resolve host: github.com`，网页也未能读取。23:32 再核对本地引用仍为上述基线，原仓库无该 PR 头对象。`4f97d0e` 的 OpenAPI 中该路径仅定义 POST。未把 GET 当成已上线依赖。

## 3. 新增及修改文件

仅增加以下 10 个文件，均以仓库内 `backend/b-notify/` 为前缀。原版 `project.config.json` 已排除 backend，未修改打包配置。原 HEAD 导出的 369 个文件逐一比对哈希，一致 369 个。未动顾客端、商品资料、独立工作台、A 组代码、契约、表、资金逻辑或迁移。

| 路径 | 作用 |
|---|---|
| `index.js` | 授权、回环限制、GET 分页、SSE 恢复、租约协议与受限读取 |
| `facts.js` | 信封检查、主子单及配送引用、版本、快照过滤、本店摘要 |
| `routing.js` | 五类角色的定向分发、订阅授权、可领取列表及变更 |
| `journal.js` | 单写本地日志、原子替换、消费游标、去重、模拟尝试及受控追溯 |
| `tests/helpers.js` | 封闭回环 Mock、虚构身份与测试证据 |
| `tests/flow.test.js` | 跨店、单店、小卖部、会员、取消、拒单和自动接单缺项 |
| `tests/rules.test.js` | 虚构炸鸡与披萨、乱序、权限、异常和一次性授权 |
| `tests/recovery.test.js` | 断线、进程重启、故障、撤权、合购与子单回查 |
| `tests/lease.test.js` | A09 HTTP 路由、示例信封、模拟租约和回执 |
| `README.md` | 配置、复验命令、安全边界与回滚 |

压缩包根目录的 `Apply-B021.ps1` 是可选本地写入工具，不进入仓库。脚本逐项检查分支、HEAD、推送保护、文件哈希和目标是否已存在。目标已存在时停止，不覆盖。报告与证据写入任务目录，后者位于 `logs\b02-1\`。无需改变系统执行策略。

## 4. 事件与授权收件人

管理员具备审计授权后可按主单查询所有已处理事件、状态、消息和尝试。表中的“管理员”一栏仅列主动提醒。负责人使用独立身份。以下安排均为模拟。

| 事件或事实 | 负责人 | 本店商家 | 跑腿员 | 顾客本人 | 管理员 |
|---|---|---|---|---|---|
| `payment.succeeded` | 每笔一次 | — | — | 更新页面 | 提醒 |
| `membership.activated` / `entitlement.updated` | 仅开通 | — | — | 更新权益 | 仅开通 |
| `merchant.order_created` | — | 本店商品、数量、冲泡份数 | — | — | — |
| `merchant.accepted` / 子单 `preparing` | 接单、观察到制作时分别提醒 | — | — | 接单进度 | — |
| `merchant.rejected` / `timeout` / `accept_paused` | 异常 | 受影响门店 | 已领取者收到相关拒单变更 | 拒单进度 | 异常 |
| `merchant.accept_mode_changed` | — | 本店设置 | — | — | — |
| `merchant.ready` | 逐店提醒 | — | 仅已领者，按任务和子单防重 | 部分或全部出餐 | — |
| `delivery.task_opened` | 数据不一致时 | — | 仅同校区、业务匹配、值班且可配送并有容量者 | — | 数据不一致时 |
| `delivery.claimed` | 领单 | 关联的各自门店 | 从可领取列表移除，补齐已出餐提醒 | 领取进度 | — |
| `delivery.task_updated` / `delivery.timeout` | 变更或异常 | 限受影响门店 | 已领取者相关变更、取消或超时 | 适用的进度 | 异常 |
| `delivery.picked_up` / `item_delivered` / `completed` | 取齐、完成 | — | — | 取齐进度，整单送达并核实状态后，授权有效才模拟订阅一次 | — |
| `order.cancelled` / `refund.updated` | 取消及退款进度 | 受影响店停做或商品退款进度 | 原承接人适用的变更 | 取消或退款进度 | 审核及异常 |
| `payment.exception` / `refund.exception` / `admin.exception_updated` | 异常 | — | — | — | 异常 |
| `print.requested` / `print.failed` / `notification.failed` | 失败 | 仅本店打印异常 | — | — | 失败 |

处理明细送达、打印请求及行程级异常时保留后台记录。明细送达不代表整单送达。无订阅授权不会影响订单页面进度。真实商家接单、制作、抢单及结算均由 A 组负责。

## 5. 模拟消息与审计记录

主测试证据 `logs/b02-1/main/cross-store.json` 的运行时间为北京时间 19:31:40，主单 `ord_1a16b56a6b3d`，配送任务 `tsk_29d61b971d98`。共 15 条事件，26 条模拟消息、26 次模拟尝试，26 个不同去重标识，0 个失败。其中负责人 8、普通管理员 1、两店各 2、两名跑腿分别 3 和 1、顾客 9。顾客记录含 8 次页面更新及 1 次模拟订阅。

| 事件编号 | 类型 | 门店子单 | 收件人引用 | 渠道 | 消息摘要 |
|---|---|---|---|---|---|
| `evt_008ffec51a09` | payment.succeeded | — | owner:lead | mock_staff | 付款成功 |
| `evt_b4c8c849a7b6` | merchant.order_created | `mo_9a12a911d1d5` | merchant:staff_a | mock_merchant | 本店订单 · 跨店测试 A 8.00 ×1 |
| `evt_f299e289c7d0` | merchant.order_created | `mo_cbb99012e19b` | merchant:staff_b | mock_merchant | 本店订单 · 跨店测试 B 8.00 ×1 |
| `evt_23150476a2d4` | merchant.ready | `mo_9a12a911d1d5` | runner:run_demo_001 | mock_runner | 本任务有门店已出餐 |
| `evt_d1cebb8b3433` | merchant.ready | `mo_cbb99012e19b` | runner:run_demo_001 | mock_runner | 本任务有门店已出餐 |
| `evt_947af00970a8` | delivery.completed | — | customer:usr_customer_demo | mock_subscription | 订单已送达 |

付款示例的处理时间为 `2026-12-26T11:31:40.266Z`，状态 `sent`，失败原因为 `null`，去重标识为 `evt_008ffec51a09|mock_staff|owner:lead|notice|-|v1`。付款时未产生任务，子单和任务字段为 null。日志另含 requestId、jobId、模拟 providerRequestId 和耗时。`sent` 仅表示模拟处理通过，业务状态另存，未触达任何真实用户。

失败样例 `evt_adddcd896ace` 在故障注入后产生 `failed_retryable / MOCK_SEND_FAILED`。解除故障后同一 jobId 保留两次尝试，最终 `sent`。见 `failed-and-recovered.json`。

## 6. 跨店 13 步验收

主流程使用 A 组现有测试 SKU `sku_hot_a_800` 与 `sku_hot_b_800`，分别代表炸鸡店和披萨店，不修改商品名或售价。B 组另用命名为“炸鸡”和“披萨”的独立虚构商品核对摘要隔离，见 `shop-fixture.json`。下表是双店**手动接单**的回环 HTTP 实测。

| 步骤 | 实际观察 | 结果 |
|---|---|---|
| 1 | 同顾客两店各 800 分，配送费 100 分，模拟支付合计 1700 分。重复成功回调返回 duplicated。 | 通过 |
| 2 | 负责人仅一条该主单付款成功消息。 | 通过 |
| 3 | A 店详情只有 A 的 SKU，通知只含 A 店商品。 | 通过 |
| 4 | B 店详情只有 B 的 SKU，无 A 店子单编号、商品。 | 通过 |
| 5 | 两店各接单一次。B 店越权操作 A 单返回 403。A 店同键重放复用结果，换键重复接单返回 409。 | 通过 |
| 6 | 第一家确认后可领取列表为空，第二家确认后仅 1 个有效任务、2 个取货点。 | 通过 |
| 7 | 两名合格跑腿各收 1 条任务提醒，其他人无可领取通知。 | 通过 |
| 8 | 两名跑腿竞争同一任务，只有 r1 领取成功，另一人收到 DELIVERY_ALREADY_CLAIMED。 | 通过 |
| 9 | 下一次事件同步后另一人列表为空，访问该单详情返回 403。两店各收到本店领取信息。 | 通过 |
| 10 | 两店逐一出餐，先显示部分出餐，再显示全部出餐。 | 通过 |
| 11 | 本次承接人收到 2 条对应子单的出餐提醒，另一人 0 条。 | 通过 |
| 12 | 逐店取餐，首店后仍为 assigned，取齐后 picked_up。错误送达码被拒，正确码分明细确认，最后一项后整单 delivered，订阅仅 1 条。 | 通过 |
| 13 | 审计身份按主单核对的 15 个事件 ID 与来源顺序一致，所有 26 条消息及尝试可追溯。 | 通过 |

**双自动接单对照。** `auto-check.json` 显示 2 张门店子单对应的上游任务只报 1 个取货点。B 组隐藏该不完整任务，标记 blocked，并产生 1 次管理员告警。此项通过的是防误发测试，双自动接单的上游完整性仍未通过。B 组未添改任务明细。内存 Mock 的原商家流未提供领取事件，原跑腿流未提供出餐事件，服务端消费侧按授权重新定向。父单级取消同样只按核验过的关联子单分发，不伪造来源事件或版本。

## 7. 去重、权限、异常和恢复

| 覆盖项 | 验证结果 |
|---|---|
| 重放与乱序 | 同 ID、换 ID 的重复付款和接单均不重复提醒。版本回退不覆盖出餐或重新开放已领任务。相同主单版本但不同门店的两条取消分别生效。打印请求仅留痕。 |
| 权限与最小数据 | 顾客拉全量 Outbox、SSE 均为 403。未绑定、假管理员、停用、换店、错校区、错业务、离岗、满载、不可配送及混合行程被限制。日志检查无取送码、地址、手机号字段、备注及凭证。 |
| 单店、小卖部、会员 | 单店自动接单和领取前出餐恢复通过。小卖部只发本店，冲泡 2 份且不暴露权益分配。独立开通无制作、打印、配送。合购付款和开通分别提醒一次。 |
| 售后与异常 | 接单前取消覆盖两店。已领订单审核中不误报取消，批准后通知原承接人。拒单、付款及退款异常、打印及通知失败、配送明细异常均有模拟记录。 |
| 失败处理 | 故障时游标不越过失败事件，付款仍为 paid。再次显式同步只处理失败且仍有权的收件人，已换绑的旧消息取消。没有常驻正式重试服务。 |
| 断线和进程恢复 | SSE 断开前保存 2 个事件，独立 Node 进程按游标补 3 个，重连再补 2 个，总计 7 个，出餐提醒 1 次。另验证旧 Mock 仅给子单编号时缺失关联缓存的只读回查。 |
| A09 协议模拟 | 两店正式样例、失败 nack、409 换租约、503 回执未知、第五次 dead、授权失败、先领取后收到旧开放事件均通过。队列结果由替身提供，未模拟完整 PG 调度器。 |

## 8. 实际命令、数量与复验

首次执行日为 2026-12-26，主测试约 19:31，恢复会话后再核对原仓库。下列为执行所用的 PowerShell 命令和参数，省略日志重定向。`$repo` 为第 1 节原仓库，`$root` 为 `<ISOLATED_TEST_ROOT>`。所有测试均在导出副本或一次性验证副本运行。

```powershell
$git = '<LOCAL_USER>\AppData\Local\GitHubDesktop\app-3.7.2\resources\app\git\cmd\git.exe'
$node = '<LOCAL_USER>\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$repo = '<B_WORKSPACE>'
$root = '<ISOLATED_TEST_ROOT>'
& $git -C $repo status --short --branch
& $git -C $repo rev-parse HEAD origin/main
& $git -C $repo merge-base HEAD origin/main
& $git -C $repo remote get-url --push origin
& $git -C $repo config --get push.default
& $git -C $repo -c http.lowSpeedLimit=10 -c http.lowSpeedTime=8 ls-remote origin refs/heads/main refs/pull/39/head refs/heads/feat/pg-a06-2-deliveries
& $git -C $repo diff --check
& $git -C $repo diff --exit-code
& $git -C $repo diff --cached --exit-code

Set-Location -LiteralPath "$root\work\b-322a12a"
Get-ChildItem -LiteralPath backend\b-notify -Recurse -File -Filter '*.js' | ForEach-Object { & $node --check $_.FullName }
$env:B021_BASE = (Get-Location).Path
& $node --test --test-reporter=spec backend/b-notify/tests/flow.test.js backend/b-notify/tests/rules.test.js backend/b-notify/tests/recovery.test.js
$env:B021_BASE = "$root\work\main-4f97d0e"
& $node --test --test-reporter=spec backend/b-notify/tests/flow.test.js backend/b-notify/tests/rules.test.js backend/b-notify/tests/recovery.test.js backend/b-notify/tests/lease.test.js

Set-Location -LiteralPath $env:B021_BASE
$env:PYTHONDONTWRITEBYTECODE='1'
$env:PYTHONPATH="$repo\.b01-4-python"
$env:H404_MOCK_HOST='127.0.0.1'
$env:H404_DB_MODE='memory'
$env:H404_PAYMENT_PROVIDER='mock'
$env:H404_LIVE_PAYMENT_ENABLED='0'
& $node backend/mock/scripts/validate_contracts.js
& $node backend/mock/tests/contract.test.js
& $node backend/mock/tests/membership.test.js
```

| 最终执行范围 | 通过 | 失败 | 跳过 |
|---|---:|---:|---:|
| 4f97d0e 主集，7 个流程、11 个规则、8 个恢复及权限、7 个租约 | 33 | 0 | 0 |
| 322a12a 兼容集，显式只运行不要求 A09 的三份文件 | 26 | 0 | 0 |
| A 组原校验、契约、会员脚本，按进程退出码计数 | 3 | 0 | 0 |
| 新增 JS 语法检查 | 9 | 0 | 0 |

调试中规则集首次为 10/11，第二订单夹具仍引用第一单，触发 ORDER_MISMATCH。修正测试生成器后规则集 11/11，之后再跑上述整套。远端核对失败、目录写入限制和上游自动接单缺陷均未计为测试通过。完整输出见 `logs/b02-1/main/test.txt`、`compat/test.txt` 及 `upstream/`。

## 9. 尚未解决及未验证事项

1. 两个原目标目录的写入权限尚未取得。当前交付物保存于可写工作区。包内安装程序只新增文件，不改动任何已有 Git 文件或推送配置。
2. 无法独立更新 GitHub 远端状态。最近本地共同基线为 4f97d0e。未读取未提交代码。PR #39 是否后来有新提交或已合并仍待联网核验。
3. 上游内存 Mock 双自动接单少取货点。父单取消没有逐店版本，角色事件可见性有缺口。当前 B 组只在消费侧拦截、关联与分发，不能修复 A 组的实际任务。
4. 主单管理员详情缺少可直接投递的顾客身份和订阅授权，现用受控虚构绑定。现有契约无独立 merchant.preparing，只有子单明确为 preparing 时才模拟制作提醒，未验证上游真实制作事件。
5. 无本地可用的 PostgreSQL 命令和该项目 PG 驱动，未启动数据库。无真实身份、CloudBase、企微、订阅、打印、拨号、支付、结算、部署、压测或真机验证。原始 Mock 重启会丢失内存数据，断线恢复证明的是消费者重启及源事件仍在时的续读。
6. 日志使用单写进程和本地 JSON 快照，适用于此轮隔离演练。不能承诺多进程互斥或端到端恰好一次。无自动死信修复、厂商重试或正式投递保证。

## 10. 后续建议与回滚

1. 恢复目标目录写入后，先复核分支、HEAD 和推送保护，再仅落入新增目录、报告与证据。仓库内复跑第 8 节，核对 `git status` 仅新增 `backend/b-notify/`，原 `.b01-4-python/` 保留。
2. 待 A 组有最新可核验版本后，优先联测自动拆单与任务明细、逐店取消及角色过滤。确认受限的身份授权、值班配送条件、订阅凭据和制作状态来源。当前未向外发送协调消息。
3. 在获准的隔离 PostgreSQL 上验证真实 A09 并发领取、租约过期、回执不确定、撤权和重启。共享消息表或新迁移按 A 组评审流程另行处理。本次未提前开发后续阶段。
4. 回滚无需数据库操作。停止使用 B02-1 消费入口，核对无后续改动后仅移走本次新增的 `backend/b-notify/`，保留验收报告及审计证据，不重置原仓库。

## 11. 23:43 交付写回与原仓库复验补记

余电脑已授权连接。使用原交付包的 `Apply-B021.ps1`，校验 24 个文件 SHA-256，确认分支、HEAD、推送保护后仅新增 `backend/b-notify/`、本报告及证据目录。没有覆盖已有文件，未提交、未推送、未合并。原 `.b01-4-python/` 完整保留。原仓库重新运行 `node --test --test-reporter=spec backend/b-notify/tests/flow.test.js backend/b-notify/tests/rules.test.js backend/b-notify/tests/recovery.test.js`，26/26 通过，0 失败、0 跳过，退出码 0。原目录写回阻塞已解决；此前隔离模拟主集 33/33 和真实 PostgreSQL 未验证边界保持不变。
