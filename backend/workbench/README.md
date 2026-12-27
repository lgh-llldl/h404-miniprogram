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
- 跑腿首页分热食和小卖部领取或追加任务。登录后 GET deliveries/trips 恢复本人行程。逐店取齐后按订单号确认取餐，送达时上传门口照片作为凭证。只有已领取的有效任务能展开取送详情。出发、异常上报需要 PG 接口。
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

## 账号名称 + 密码登录（记住登录）

工作台入口页 `pages/entry/index` 提供「账号名称 + 密码」登录表单（密码可显示/隐藏，含校验、错误提示与登录中状态）。
接口：`POST /api/v1/auth/workbench/login`，请求体 `{ username, password }`，角色由服务端按账号返回。
原 `POST /api/v1/auth/workbench`（`{ role, actorId }`）开发态 Mock 身份选择保持兼容。

登录成功后，服务端签发 30 天会话（`sessionExpiresAt` / `expiresIn`），客户端用 `wx.setStorageSync` 保存令牌、角色、actorId、账号名称、显示名与有效期，不保存密码。
下次打开工作台时，入口页读取本地会话并向 `GET /api/v1/auth/me` 校验：有效则直接进入对应角色首页；会话缺失、过期、被撤销或角色变化则清除本地会话并显示登录页。服务端暂时不可达但本地会话未过期时，按记住登录直接进入，接口鉴权仍由服务端负责。
商家、跑腿、管理员首页的「退出登录 / 切换账号」会清除本地会话并尽力吊销服务端会话（PG 分支），回到登录页。

密码只以 scrypt 加盐哈希（每账号独立随机盐）保存在服务端进程内存中，使用 `timingSafeEqual` 校验，不落库、不记录、不回显。因此不需要新增数据库迁移。
演示账号仅在 Mock 模式且启用测试夹具（内存 Mock 的 `allowFixtures`，PG 的 `H404_MOCK_FIXTURES=1`）时可用。

本地模拟测试账号（仅用于本地模拟 / 隔离测试，不是生产凭证）：

| 账号名称 | 初始密码 | 角色 | actorId |
| --- | --- | --- | --- |
| merchant | H404-Merchant-2026 | merchant | mer_hot_a |
| merchant_b | H404-MerchantB-2026 | merchant | mer_hot_b |
| merchant_conv | H404-Conv-2026 | merchant | mer_conv |
| runner | H404-Runner-2026 | runner | run_demo_001 |
| runner2 | H404-Runner2-2026 | runner | run_demo_002 |
| admin | H404-Admin-2026 | admin | adm_demo |
