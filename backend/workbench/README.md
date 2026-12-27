# H404 独立工作台

使用微信开发者工具选择「导入项目」，目录为 `D:\h404-workbench`，AppID 使用 `touristappid`。小程序根目录为 `miniprogram/`。本地测试配置允许访问环回 HTTP 地址。

## 本机联调

在 PowerShell 中使用与 `origin/main` 同一版本的独立 Mock 副本。将下列示例路径替换成副本中的 `backend\mock\server.js` 所在位置。

```powershell
$env:H404_MOCK_SERVER = 'C:\Users\19171\Documents\h404-b01-3\logs\b013-main-4f97d0e\backend\mock\server.js'
$env:H404_MOCK_HOST = '127.0.0.1'
$env:H404_MOCK_PORT = '18080'
Remove-Item Env:H404_DB_MODE -ErrorAction SilentlyContinue
node $env:H404_MOCK_SERVER
```

在模拟器的开发环境中选择 Mock 账号。入口使用 `POST /api/v1/auth/workbench`，提交 `{role, actorId}`。校验服务端返回的令牌、角色和账号后进入对应首页。商家 A/B、两名跑腿和管理员各有独立测试身份。顾客身份用于验证 403。体验版、正式版和未知运行环境关闭测试身份入口。

- 商家首页读取本门店设置及订单。门店名称显示测试夹具标签。接单模式可通过 Mock 接口更新。
- 跑腿首页分热食和小卖部领取或追加任务。登录后 GET deliveries/trips 恢复本人行程。逐店取齐后每个主单核验一次送达码。只有已领取的有效任务能展开取送详情。出发、异常上报需要 PG 接口。
- 管理员首页读取订单列表。今日、异常及在线人数显示「测试占位」。已付款、待处理和配送中按返回的全量列表计算。

登录过期、退出和换号会清理本地会话或原账号业务缓存。内存 Mock 缺少服务端会话到期字段和注销功能，客户端使用 8 小时回退时间。正式微信认证、会话撤销与停用账号待 A 组联调。

## 测试

在工作台目录运行。HTTP 测试会使用 `H404_MOCK_SERVER` 自动在本机临时端口启动内存 Mock，并在结束时关闭服务。

```powershell
node --test tests/auth.test.js
node --test tests/auth.test.js tests/mock-http.test.js
Get-ChildItem miniprogram,tests -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }
```

前端测试覆盖角色路由、过期、会话清理及旧请求回写。HTTP 测试验证服务端角色权限并生成两笔仅存在于内存 Mock 的订单，以验证非空跨店隔离。
