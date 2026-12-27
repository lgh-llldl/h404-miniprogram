# B01-4 商家工作台交接

## 检查点与范围

指定 Dot 云电脑的 h404-continuation/B01-4，独立分支 feat/b01-4-merchant-workbench。git rev-parse origin/main origin/backup/yu-b02-1-20261226 分别为 bdaad7098e0ce679995a76bf1eef4913a427aa5d 和 978bb11f89b529b079fc6784cbd5433ac8af2bee（本地远端跟踪引用，未联网）。沿用协调方集成点 cffa54e，代码和测试检查点 70c868365e4d332a087485763ee12257938d20ff。可在此目录用 git status -sb 和 git log -3 核对，沿原分支接续。未推送，未改变 main、审核或生产设置。

- backend/workbench/miniprogram/api/merchant.js 增加三个 POST，子单 ID 入路径，拒单原因去空白，写入带幂等键，不提交门店或价格。
- pages/merchant/home/index.js、wxml、wxss 显示本店子单、取餐码、商品数量、服务端过滤后的商品备注、冲泡数量及厨房状态。服务端凭会话决定门店，页面核对设置与子单、商品归属。内存 Mock 缺子单 merchantId，按行核对。页面不保留主单号、顾客联系配送字段或权益分配。自由文本脱敏依赖 A 端 merchantRemark。
- A06-1 和 OpenAPI 无独立制作写接口。pending 可确认接单制作或填写原因拒单，accepted、preparing 可出餐，ready、rejected、cancelled 和未知状态无操作。切换自动不隐藏待处理存量。按 settings 和操作冲突提示打烊、容量、售罄。PG 设置不提供全店售罄，商品售罄取接单冲突原因。未推算库存或营业规则。
- 确认框及写入期间锁定操作，结果重新 GET 核对。网络失败同会话同动作同参数重试复用键。前台恢复、重连和手动刷新重读，失效或换号清空数据。mock/identities.js 增加开发环境小卖部身份。
- backend/workbench/tests/merchant.test.js 从原生 entry 页 onIdentityLogin、reLaunch 路由到商家首页事件，使用 Node 模拟 Page、wx 及弹窗，HTTP 指向临时 127.0.0.1 端口。没有修改其他组代码或启用真实服务。

## 实测记录

仓库根目录执行

```sh
H404_MOCK_SERVER=$PWD/backend/mock/server.js node --test backend/workbench/tests/*.js
node --test backend/b-notify/tests/*.test.js
find backend/workbench -name '*.js' -exec node --check {} \;
git diff --check
git diff --cached --check
```

工作台 8/8 通过，JS 语法和差异检查通过。原登录权限、换号、过期、旧请求隔离和角色 HTTP 回归通过。首次新增测试结束时注销请求未完成，已等待请求收尾并复跑。内存 Mock 注销仍为 404，客户端清理通过。

- 回环 HTTP 实测含开发身份登录、自动手动往返、模拟下单及模拟付款释放、跨两店同一主单拆分、越店接单 403、A 接单出餐、B 必填原因拒单、通知消费者本店隔离、小卖部自动受理 3 桶冲泡 2 份及出餐。
- 客户端注入测试含重复点击、模式和三个动作断网失败重试、重连、出餐成功响应丢失后的回读、401 后重登、混店商品拦截、隐私字段过滤、备注与 preparing、closed、capacity、sold_out 和售罄 409。未把注入结果计为 PG 实测。
- B02-1 回归 32/33。flow.test.js 第 91 行期望首个明细交付后顾客送达消息 0 条，实际 1 条。当前 backend/mock/server.js 第 993 行起一次交付全部明细，旧用例按明细逐项交付。在未改动的集成点复现同一失败。未调整通知、Mock 或测试预期，请协调方单列处理。

基线复现命令（首次导出缺 pages/store/catalog.js，补导后复测）

```sh
base=$(mktemp -d)
git archive cffa54e backend docs/contracts data | tar -x -C "$base"
git archive cffa54e pages utils | tar -x -C "$base"
(cd "$base" && node --test backend/b-notify/tests/*.test.js)
```

## 未验证与接续

云电脑未发现微信开发者工具、psql 或本地 PostgreSQL 安装。未实测 PG、微信模拟器渲染、真机点击、真实微信认证与会话撤销。登录、商家、跑腿、管理员四张运行截图均未取得。待授权环境可用后从开发身份入口复测按钮、拒单输入、断网和重新登录并截图。未调用真实支付、企微、打印、拨号或付费资源。下一任务 B04-1 等协调方安排，未启动。
