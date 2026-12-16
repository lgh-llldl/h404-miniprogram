# H404 多商户本地 MVP 交接

## 启动与演示

在仓库根目录使用 Node 24（测试版本 24.22.3），无需安装依赖。运行 `node backend/server.js /tmp/h404-demo.sqlite`，只监听 http://127.0.0.1:4040 。省略文件参数则重启清空。每个库只运行一个服务进程。SQLite 单行 JSON 快照保存配置、订单、消息和审计，每次写请求在同一事件循环内同步读取、校验和提交，提交后推送。适合小规模本地联调。演示令牌公开，数据库含明文模拟地址和令牌，请仅使用虚构数据，禁止公网部署。

另开终端运行 `node scripts/demo-orders.js`。在新库中生成单店 solo 和模拟披萨＋另一家小吃两笔待接单订单，打印主单和各子单 ID。微信开发者工具以自定义编译模式打开 `demo/orders/index` 查看单店订单，启动参数 `sim=1` 查看模拟跨店订单。每 3 秒刷新，支持申请售后和查看回复。仅限本地模拟器，真机回环地址指向手机本身。首页、原购物车、结算和原订单页仍走旧演示流程。商户、调度、财务及骑手通过下述 API 操作。

所有请求用 `Authorization: Bearer <token>`，POST 使用 JSON，空参数发 `{}`。演示账号如下。

|token|角色与范围|
|---|---|
|customer / customer2|相互隔离的单店顾客|
|simulator|仅用于跨店模拟的独立顾客，订单标记 simulation=true|
|merchant1 / merchant2 / merchant3|分别绑定 s1 炸鸡店（复用 data/menu.js，solo 1099 分）、s2 披萨店（pizza 2500 分）、s3 小吃店（snack 600 分）|
|admin|全店配置、查单、调度、售后和审计|
|runner / runner2|骑手，指派时使用同名 ID|
|finance|独立退款授权，仅看主单 ID、状态和支付记录|

以下 Bash 示例用脚本输出的实际 ID 替换变量。单店只需执行一次商户和取餐步骤。

```bash
api() {
  curl -sS -H "Authorization: Bearer $1" -H 'Content-Type: application/json' \
    "http://127.0.0.1:4040/$2" "${@:3}"
  echo
}
api admin pending
api admin orders/$MASTER/assign -d '{"runner":"runner"}'
api merchant2 orders/$PIZZA/accept -d '{}'
api merchant3 orders/$SNACK/accept -d '{}'
api merchant2 orders/$PIZZA/ready -d '{}'
api runner orders/$MASTER/pickup -d '{"store":"s2"}'
api merchant3 orders/$SNACK/ready -d '{}'
api runner orders/$MASTER/pickup -d '{"store":"s3"}'
api runner orders/$MASTER/deliver -d '{}'
api simulator orders/$MASTER
```

## HTTP 合约

成功返回 200 和 JSON 对象或数组，流接口除外。失败返回 `{"error":数字状态码}`。400 参数、价格、营业状态或支付金额错误，401 令牌无效，403 角色或跨店限制，404 路由或目标不可见，409 状态冲突，413 请求超过 65536 字符，500 内部异常。所有金额为整数分，ID 为字符串。以下字段列表表示 JSON 键。

|方法和路径|请求及返回|
|---|---|
|GET /catalog|所有登录账号，返回 {stores,products}。Store 为 {id,name,open}，Product 为 {id,name,store,price,main}，main 为主菜布尔标识|
|POST /stores|admin 发 {name}，返回默认营业的 Store|
|POST /stores/:store|admin 发 {open:boolean}，返回 Store|
|POST /stores/:store/staff|admin 发 {name}，新建并绑定员工，返回 {id,name,role,store,token}，用返回的 token 登录|
|POST /products|admin 发完整 Product，按 id 新增或替换，返回 Product。price 为 1 至 1000000。第四店先创建、绑定、再用新店 ID 配商品即可，历史快照保持不变|
|POST /orders|顾客发下方示例，返回 Master。1 至 100 行，每行 qty 为 1 至 99。area 取东区或西区，phone 为 1 开头的 11 位数字字符串。后端按在售商品定价和归属分组，校验单价和合计。普通顾客无法用请求字段开启跨店|
|GET /orders 和 GET /orders/:id|分别返回当前身份可见数组和单条投影，详见下文|
|GET /pending|admin 获取所有已支付未接单 Part 数组，支付确认后立即入队|
|GET /audit|admin 获取 [{actor,type,target,time}]，time 为毫秒时间戳|
|GET /events?after=0|返回当前账号专属 [{seq,id,type}]。seq 为全局递增游标，允许跳号。type 为 accept_required 或 refresh|
|GET /stream?after=0|同一鉴权和过滤规则，SSE 的 data 字段为单条事件 JSON。先回放再推送。按账号保存最后处理的 seq，断线用 /events 补拉，按 id 重查，重新登录或新绑定员工先全量拉列表|

```json
{"items":[{"id":"solo","price":1099,"qty":1}],"amount":1099,"address":{"area":"东区","dorm":"演示寝室","bed":"示例床位","phone":"13800000000"}}
```

顾客仅看本人 Master，admin 看全部。Master 为 {id,customer,simulation,address,parts,payment,state,tickets,runner?}。payment 为 {id,amount,state}，id 等于主单 ID，state 为 unpaid、paid 或 refunded。Part 为 {id,store,name,items,amount,state,picked}，items 为 Product 快照加 qty。商户只能用子单 ID 查询和操作已支付过的本店 Part，消息也只带子单 ID，不返回地址、电话、顾客、其他店或售后。骑手未指派只在列表看到 {id,area,pickups}，不可查详情。本人被指派后可见 {id,address,state,pickups}，pickups 为 [{store,name,state,picked}]。取消或送达后移出骑手列表。

下列动作均为 POST /orders/:id/动作，返回更新后的本角色投影，送达返回 {id,state}。商户使用子单 ID，其他角色使用主单 ID。

|动作|权限、请求和状态|
|---|---|
|notify|本人顾客提交 {id,amount}，仅供模拟回调。后端核对支付单，unpaid 转 pending 并给各店每位员工发一次接单提示。重复成功通知不推进状态|
|accept / ready|商户发 {}，pending 转 accepted 再转 ready。主单按所有子单的最低完成阶段显示|
|reject|商户在 pending 发 {}。保守策略为任何拒单均停止整单，拒单方 rejected，其他 cancelled，主单 refund_pending|
|refund|仅 finance 发 {}，全额模拟退款，主单 refunded|
|assign|admin 发 {runner:"runner"}，已支付有效订单只能指派一次|
|pickup / deliver|本人骑手逐店发 {store:"s2"}。全部接单后可取已 ready 的店，全部 picked 后主单 delivering，再发 {} 送达 delivered|
|report|本人顾客支付后发 {kind}，wrong 错餐、missing 漏餐、overtime 超时。tickets 追加 {id,kind,state:"open"}|
|reply|admin 发 {ticket,reply}，ticket 为工单 ID，工单变为 handled 并带 reply|

支付边界在 backend/payment.js，PaymentProvider 预留 createPayment、queryOrder、notify、refund，未来微信支付和支付宝适配器可分别实现。当前仅 Mock，无真实接口、密钥、分账或支付宝入口。

## Antigravity 可写范围（穷举）

- `demo/**`，含新增角色页面、组件、样式、请求封装及分包资源。
- `pages/orders/orders.{js,json,wxml,wxss}` 和 `pages/order-detail/order-detail.{js,json,wxml,wxss}`。
- `pages/menu/menu.{js,json,wxml,wxss}`、`pages/cart/cart.{js,json,wxml,wxss}`、`pages/checkout/checkout.{js,json,wxml,wxss}`。
- `app.json` 仅可追加 demo 分包页面路径。

其他文件均不可改。尤其禁止修改 backend/**、迁移、数据库、data/**、支付模块、共享合约（本文、接口字段、角色和状态定义）、scripts/**、项目打包配置、首页、全局样式和导航。不得添加支付宝入口。主包余量很小，新增资源放分包。

## 实测记录

- `node --test --test-isolation=none backend/server.test.js` 8 通过，0 失败。覆盖 A1 至 A5、拒单退款与 SQLite 重启恢复。通过内存流向真实 HTTP 处理器注入请求，使用真实 SQLite。
- `node scripts/check-main-size.js` 通过，按项目排除项和分包计算主包源码 1,985,679 字节，未测微信开发者工具编译包。
- `node --check demo/orders/index.js` 通过。
- `node scripts/smoke.js` 失败，scripts/smoke.js 第 365 行预期个人页零按钮，已有一个联系客服按钮。用 git archive HEAD 独立复现，保留原文件。
- 本沙箱禁止监听 127.0.0.1（EPERM）。普通开发机可用 `TEST_TCP=1 node --test --test-isolation=none backend/server.test.js` 跑 TCP 版本。网络联调、演示脚本实际请求和微信开发者工具渲染尚未验证。
