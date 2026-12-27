# B01-5 跑腿行程与交付

## 检查点

指定 Dot 云电脑 h404-continuation/B01-4，原隔离分支 feat/b01-4-merchant-workbench。开工 git status -sb 干净，git log -2 --oneline 核对 7743e7c、e82add5。代码及测试 7b2e887，报告在其后一提交。未推送、合并或修改 A 核心、迁移、契约、商品、顾客 UI 和生产开关。

## 使用与实现

在独立工作台开发登录页选跑腿身份，按热食或小卖部勾选待领取任务。可新建行程或选择同频道 open 行程追加，总数最多五个主单。单单报价与整趟报价分列，服务端无领前多单报价接口，整趟金额领取后读取，不累计各单报价或模拟结算。跨店主单在同一任务逐店核验，取齐后使用一个明细入口核验一次六位送达码。

- backend/workbench/miniprogram/api/runner.js 区分 GET /deliveries/trips 恢复与 POST 同路径批量领取，单任务走 /claim。全部写请求带 Idempotency-Key。按钮及弹窗期间防双击，失败后重新读取，未知结果不自动重发。再次人工提交是新请求，状态冲突由服务端把关。内存 Mock 批量领取使用原子锁，但没有与 PG 同等的同键回放逻辑。
- pages/runner/pool/index.js、wxml、wxss 只映射公开字段。本人有效任务点击详情才请求两种后端共有的 GET /orders/{orderId}，核对行程、任务、主单和状态。内存 Mock 返回嵌套 task 和 merchantOrders，PG 返回扁平任务及 readyMerchantOrderIds。仅展示必要楼栋、房间和床位，不展示姓名、手机或正确码。取送码只从现场弹窗提交。任务和地址不写本地存储，隐藏、登出和刷新清空详情，旧请求不得回填。
- 完成后按服务端 delivered 响应显示送达确认，整趟完成后从未完成列表移除。取消后以服务端重新报价或异常冻结为准。内存 Mock 不支持 depart、exception 写入，界面明确提示联系管理员。PG 数据形态下提供出发与异常原因提交。
- backend/workbench/README.md 更新入口说明。tests/page.js 从 merchant.test.js 提取共用 Page 测试工具，runner.test.js 新增五项。backend/b-notify/tests/flow.test.js 只修正与本次直接相关的旧交付断言。

## 实测命令与结果

从仓库根目录运行。

```sh
H404_MOCK_SERVER=$PWD/backend/mock/server.js node --test backend/workbench/tests/*.test.js
node --test backend/b-notify/tests/{flow,lease,recovery,rules}.test.js
node --test backend/b-notify/tests/printer.test.js
H404_DB_MODE=memory H404_MOCK_HOST=127.0.0.1 H404_PAYMENT_PROVIDER=mock H404_LIVE_PAYMENT_ENABLED=0 node backend/mock/tests/contract.test.js
find backend/workbench -name '*.js' -exec node --check {} \;
git diff --check
git diff --cached --check
```

工作台 13/13，通知 33/33，模拟打印 9/9，Mock 契约输出 contract tests ok，JS 语法与差异检查通过。

1. Node 模拟 wx 和 Page，执行原生登录页身份点击、角色路由、跑腿页生命周期和按钮事件，HTTP 经 127.0.0.1 临时端口到仓库内存 Mock。两名虚拟跑腿竞抢仅一人成功，另一人查询已领主单 403。跨两店一单 150 分，错误取餐码被拒，逐店取餐，清缓存重登后保留一已取一待取，错送达码被拒，正确码一次交付，同键重放只有一个完成事件。
2. 热食两单 260 分，锁前退一单变 150 分，追加至五单 450 分，第六单页面拒选、服务端拒绝六单请求。小卖部一单 120 分，跨频道追加被拒。锁价后取消进入异常，空任务行程保留冻结报价。断网重试、领取成功丢响应回读、隐藏页迟到详情、重复点击均已测。
3. 旧通知 32/33 的原因已核对 A06_2_DELIVERY.md、pg_delivery.js、OpenAPI 和 Mock。旧 flow.test.js:91 预期第一明细交付后通知为零，与一次核验整主单冲突。现验证错码零通知、一次成功、同键重放、另一明细新请求 409、两条明细事件、一个完成事件及一次顾客通知。未改通知运行逻辑或 A 端。
4. PG 形态夹具单独注入受保护详情、非默认报价、出发和异常响应，断言请求路径、原因、状态及联系字段过滤。此项未连接真实 PostgreSQL。

## 未验证

云电脑未发现 psql 和微信开发者工具。真实 PG 权限、并发、错码锁定及账本，微信渲染和真机操作仍需联调，未制作截图。仅使用虚拟数据和隔离 Mock，未调用真实支付、企微、打印、电话或外部服务。下一项 B03-1 待协调方继续。
