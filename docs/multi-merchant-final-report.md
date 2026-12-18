# H404 多商户 MVP 集成报告

分支 `feat/multi-merchant-mvp-2026-12-17`，对照 HEAD `e486304`。已检查 git status、git diff、未跟踪文件和 docs/agy-ui-handoff.md。后端和分包尚未纳入 Git 索引，无法用 HEAD 还原阶段一的单独差异。已复核后端并重新执行测试。未部署、未提交、未推送。

## 验收结果

以下均为 Node 24.22.3 实际执行结果。端到端验证在进程内执行，使用真实页面 JS、演示脚本、HTTP 请求处理器和 SQLite，以测试适配器代替微信运行环境和网络传输。

|编号|结果|实测范围|
|---|---|---|
|A1|通过|并发创建三家订单，核对各店列表、详情、消息和敏感字段。商户 2 读取、接单及拒绝商户 1 子单均返回 404。顾客跨账号访问被拒。|
|A2|通过|未指派仅有区域、取餐信息和 ID，详情 404。指派后仅本人可见配送地址，另一骑手查询和送达被拒。|
|A3|通过|并发重复支付通知，审计仅一次 notify，SSE 和补拉对应同一条 accept_required。重复接单、取餐各一次有效写入，状态正确。|
|A4|通过|游标断线补拉、磁盘重启恢复待接单和事件。顾客页面处理器验证接单、出餐、送达、提交售后和查看回复。接口覆盖错餐、漏餐、超时。|
|A5|通过|管理员新增第四店、绑定员工、改商品归属、关开店后新员工接单。普通跨店请求被拒。模拟披萨＋小吃各店仅见自身子单，逐店取餐，未取齐无法送达。主菜拒单后整单停止，管理员退款被拒，财务全额模拟退款。|
|A6|通过，网络验证受阻|实际命令和失败情况见下表。网络模式未跑到业务断言，微信开发者工具编译和点击验收尚未完成。|

## 实测命令

从仓库根目录执行。所有 JS 测试均已包含，scripts/home-v2.js 由 smoke.js 调用。

|命令|结果|
|---|---|
|`node scripts/smoke.js`|首次失败，原 365 行预期个人页无按钮。当前 HEAD 已有一个联系客服按钮。更新测试精确断言该唯一按钮并保留其他页面零按钮要求，重跑输出 smoke ok。未修改个人页。|
|`node --test --test-isolation=none backend/server.test.js`|10 通过，0 失败，0 跳过。最后一项调用 scripts/demo-orders.js 的 main，模拟 wx.request、Page、Storage 和弹窗，运行各角色处理器。结算测试固定营业时段并验证断网保留购物车、优惠实付 899 分。|
|`TEST_TCP=1 node --test --test-isolation=none backend/server.test.js`|0 通过，10 失败。每项准备阶段均为 listen EPERM 127.0.0.1，沙箱禁止监听。|
|`node scripts/check-integration.js "$(git show HEAD:app.json)"`|通过。主包配置、页面文件、修改页面事件绑定、JS 语法、JSON 和小程序源码支付入口扫描通过，未发现支付宝入口。|
|`git diff --exit-code HEAD -- app.js app.wxss pages/index styles assets custom-tab-bar data`|通过，无差异。首页、全局视觉资源和 TabBar 保持原样。|
|`git diff --check`|通过。|
|`git ls-files -z \| xargs -0 stat -c%s \| awk '{s+=$1} END{print s}'`|当前已跟踪文件在工作区共 3,141,327 字节，含不打包资源及脚本，未包括未跟踪文件。|
|`node scripts/check-main-size.js`|主包源码 1,999,198 字节。遍历工作区含未跟踪文件，扣除 .git、project.config.json 排除项与 demo 分包。十进制 2 MB 仅余 802 字节，微信实际编译体积需在开发者工具确认。|

## 集成文件与接口增量

- backend/server.js、backend/payment.js 和 backend/server.test.js 提供单进程本地服务、Mock 支付及回归验证。原合约见 multi-merchant-handoff.md，以下变更优先。
- GET /me 使用同一 Bearer 认证，返回 {id,name,role,store?}。新员工无历史订单也能识别绑定店铺。POST /orders/:id/report 可带非空 note（最多 120 字），工单返回该说明。
- POST /orders 可传 note、packs（data/menu.js 分装标签数组）、coupon（data/coupons.js 券 ID）。主单保存 note、coupon、discount 分，子单保留原价小计及受控分装标签。后端按目录重算优惠和实付 amount。券为本地演示，仅验证券目录及金额，未实现账户领券核销。自由文本备注仅顾客和管理端可见。
- pages/checkout、pages/orders、pages/order-detail 对接后端确认和真实优惠金额，移除断网伪支付，旧本地订单仅默认顾客回看。响应不确定时先核对订单再重试。详情页定时重查，展示售后说明与处理进度。
- app.json、project.config.json、demo/** 集成角色分包、动态商品下单、门店身份校验、骑手刷新和切换账号清屏。普通菜单仍使用原静态目录，新增 SKU 请走分包实时目录，已有 SKU 可直接改归属。
- scripts/demo-orders.js、scripts/check-integration.js、scripts/check-main-size.js、scripts/smoke.js 用于联调和检查。管理、商户等新页面沿用暖色样式，视觉一致性只做了源码检查。

## 本地复演

1. 在允许监听端口的开发机使用 Node 24。运行上表 TCP 测试。另开终端执行 `node backend/server.js /tmp/h404-stage3.sqlite`，选用未使用过的文件名以获取新库。仅单进程监听 http://127.0.0.1:4040，使用虚构信息和公开演示令牌。
2. 在第二终端执行 `node scripts/demo-orders.js`，得到 customer 单店单和 simulator 披萨＋小吃单及子单 ID。微信开发者工具导入根目录，本地模拟器关闭合法域名校验。从订单 Tab 打开工作台或编译 demo/hub/index。
3. 打开管理台核对待接单队列三条。商户台分别切换 merchant1、merchant2、merchant3，核对子单和脱敏范围。离开商户台，再从单店演示订单新增一单，返回商户台验证补拉。用上表测试检查跨店 ID、重复通知和重复动作。
4. 管理台将跨店单指派给 runner。runner2 无权查看该单。merchant2 和 merchant3 分别接单、出餐。订单 Tab 切换跨店账号查看进度。runner 逐店取餐后确认送达，单店单同样操作一次即可。
5. 顾客详情选择漏餐并输入说明，管理台在售后工单回复，顾客重开详情确认已处理。另两类反馈同理。
6. 管理台门店商品中新建第四店、绑定员工并保存 Token，新增唯一商品 ID、价格（分）和归属。重新打开单店演示订单，勾选新品模拟支付。用新 Token 打开商户台接单，无需重新发布。
7. 工作台打开跨店模拟订单（demo/orders/index?sim=1），勾选披萨与小吃重新下单。小吃店可先接单，披萨店拒单。确认其余子单取消、骑手无法取送、主单待退款。财务台 finance 确认全额模拟退款，顾客查看已退款。
8. 微信开发者工具检查主包编译尺寸、首页及新增页面渲染。真机回环地址不指向开发机。演示账号不是生产认证，禁止对公网开放。无真实支付、分账或生产数据访问。
