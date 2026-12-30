# H404 独立工作台

用微信开发者工具导入本仓库的 `backend/workbench`，小程序根目录为 `miniprogram/`。开发版默认访问 `http://127.0.0.1:18080/api/v1`。重新编译，若已自动进入工作台，先退出登录。

## 本机演示

开发版直连本机回环 API 时，点选热食 A、热食 B、小卖部、配送员 1、配送员 2 或管理员，只需输入密码 `11`。仅限隔离的合成测试数据。

- **内存 Mock** 在仓库根目录用新的 PowerShell 窗口运行以下命令。固定端口必须显式开启夹具，重启会清空内存演示数据。

```powershell
$env:H404_MOCK_HOST = '127.0.0.1'
$env:H404_MOCK_PORT = '18080'
$env:H404_MOCK_FIXTURES = '1'
$env:H404_WECHAT_LOGIN_MODE = 'mock'
node .\backend\mock\server.js
```

- **本地 PostgreSQL 夹具** 沿用已迁移的隔离演示库与原启动流程，使用 `H404_DB_MODE=postgres`、`H404_WECHAT_LOGIN_MODE=mock` 和 `H404_MOCK_FIXTURES=1`。设置变化时重启本地服务，无需新增迁移或改密码。不要在独立账号库启用夹具。
- **Windows 本机回环包** 使用 [本轮生成的 workbench 或 dual](../../scripts/loopback/00-READ-FIRST.md)，由 18112 网关校验一次性票据和密码 `11`，后台仍使用每轮随机生成的独立密码。过期后按启动说明重新生成项目。
- **体验版、正式版、非回环 API 和私有手机测试包** 保留账号名称和密码。独立账号模式使用 `H404_WORKBENCH_ACCOUNTS=database` 和 `H404_MOCK_FIXTURES=0`，服务端拒绝演示账号。

## 工作台功能

- 商家首页读取本门店设置及订单。门店名称显示测试夹具标签。接单模式可通过 Mock 接口更新。
- 跑腿首页分热食和小卖部领取或追加任务。登录后 GET deliveries/trips 恢复本人行程。逐店取齐后按订单号确认取餐，送达时上传门口照片作为凭证。只有已领取的有效任务能展开取送详情。出发、异常上报需要 PG 接口。
- 管理员首页读取订单列表。今日、异常及在线人数显示「测试占位」。已付款、待处理和配送中按返回的全量列表计算。

登录过期、退出和换号会清理本地会话或原账号业务缓存。内存 Mock 不支持服务端注销。

## 测试

在工作台目录运行。HTTP 测试会使用 `H404_MOCK_SERVER` 自动在本机临时端口启动内存 Mock，并在结束时关闭服务。

```powershell
$env:H404_MOCK_SERVER = (Resolve-Path ..\mock\server.js).Path
node --test tests/*.test.js
Get-ChildItem miniprogram,tests -Recurse -Filter *.js | ForEach-Object { node --check $_.FullName }
```

前端测试覆盖角色路由、过期、会话清理及旧请求回写。HTTP 测试验证服务端角色权限并生成两笔仅存在于内存 Mock 的订单，以验证非空跨店隔离。

## 登录与会话

入口页 `pages/entry/index` 使用 `POST /api/v1/auth/workbench/login`，请求体为 `{ username, password }`。本机演示按所选身份代填夹具账号，服务端验证密码并返回授权角色。客户端核对角色，演示模式还核对 `mock` 标记和 `actorId`。密码错误不会回退到旧的 Mock 身份接口。

登录成功后，服务端签发 30 天会话（`sessionExpiresAt` / `expiresIn`），客户端用 `wx.setStorageSync` 保存令牌、角色、actorId、账号名称、显示名与有效期，不保存密码。
下次打开工作台时，入口页读取本地会话并向 `GET /api/v1/auth/me` 校验：有效则直接进入对应角色首页；会话缺失、过期、被撤销或角色变化则清除本地会话并显示登录页。服务端暂时不可达但本地会话未过期时，按记住登录直接进入，接口鉴权仍由服务端负责。
商家、跑腿、管理员首页的「退出登录 / 切换账号」会清除本地会话并尽力吊销服务端会话（PG 分支），回到登录页。

密码只以 scrypt 加盐哈希（每账号独立随机盐）保存在服务端进程内存中，使用 `timingSafeEqual` 校验，不落库、不记录、不回显。因此不需要新增数据库迁移。
演示账号仅在 Mock 模式且启用测试夹具（内存 Mock 的 `allowFixtures`，PG 的 `H404_MOCK_FIXTURES=1`）时可用。

本地模拟测试账号（仅用于本地模拟 / 隔离测试，不是生产凭证）：

| 账号名称 | 初始密码 | 角色 | actorId |
| --- | --- | --- | --- |
| merchant | 11 | merchant | mer_hot_a |
| merchant_b | 11 | merchant | mer_hot_b |
| merchant_conv | 11 | merchant | mer_conv |
| runner | 11 | runner | run_demo_001 |
| runner2 | 11 | runner | run_demo_002 |
| admin | 11 | admin | adm_demo |
