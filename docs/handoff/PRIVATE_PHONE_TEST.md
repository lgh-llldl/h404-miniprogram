# H404 双端私有 TEST 操作单

当前仅本地验证。没有云账号操作、部署、授权、购买、外发或发布。下列云端操作需负责人另行授权。沿用 PROD_LOCKED，严禁真实用户数据。TEST 登录使用合成账号，支付、内容审核和通知均模拟，不代表生产验收。

## 先核对账户和网络

- [腾讯小程序访问](https://docs.cloudbase.net/run/develop/access/mini)要求小程序关联环境、服务已部署、wx.cloud 可用。准备顾客和工作台两个不同的有效测试 AppID、资源方 AppID、TEST 环境 ID、服务名、两端体验成员权限。原工作台 touristappid 无法完成。资源方默认关联，另一端需同主体环境共享授权，使用 resourceAppid / resourceEnv。共享无法开通则停止双端云联调，仅保留离线回环验证，不能降级为公网或本机穿透。
- [公网设置](https://docs.cloudbase.net/run/deploy/networking/public)说明公网可能默认开启。必须在创建时关闭，部署前核对无公网域名入口、无其他网关转发，无非授权小程序共享。callContainer 不需要公网。腾讯云侧不可假定自动注入 OpenID。前端 AppID 校验只防误配置，服务授权和个人测试码才限制访问。这是持码测试账号，不能证明操作者微信实名身份。禁记请求体、响应体及凭据。
- 需已有隔离 VPC、私有 PostgreSQL 17、受信 CA、证书 DNS 名、私网 IPv4、端口 5432。仅准 TEST 服务所在网段访问。独立空库及非超级用户均为 h404_phone_test，无其他库权限。初始化需该库 public 建表权限。不得复用生产或共享库。先确认费用及现有配额，未确认不创建资源。

## 包和账号

在已恢复的干净仓库根目录、Node 24 环境执行。输出路径必须不存在。下列变量均为非秘密标识。
```sh
node scripts/phone-pack.js ../phone-build "$TEST_ENV_ID" "$TEST_SERVICE" "$BUYER_APPID" "$STAFF_APPID" "$OWNER_APPID"
```
仅 container 目录用作 Docker 构建上下文。customer 和 workbench 分别作为微信开发者工具项目，禁止上传为正式版。生成包只允许 develop/trial，固定同一环境服务，失败不回退。原工作树保留 wx.request 调试。两端均通过 POST /private-test 携带原 method、相对路径含查询、body、会话和幂等键，返回内层 statusCode 与原业务信封。外层 HTTP 200 不等于业务成功。禁用公共 Mock 入口，内部仅 127.0.0.1:18080。

测试负责人在安全环境用密码管理器生成每人独立 32 字节随机数的小写 hex 作为授权码。对这 64 个 ASCII 字符无换行求 SHA256 小写 hex 作为 digest。工作台另配每人 16 字节随机数的小写 hex 密码。禁止使用示例值、共享口令或明文入库。用密钥管理配置：
- TEST_ACCOUNTS 为 JSON 数组。每项含 id、role、digest，商家加 scope。建议 qa_buyer/customer、qa_shop/merchant/mer_hot_a、qa_shop_b/merchant/mer_hot_b、qa_store/merchant/mer_conv、qa_runner/runner。未明确批准不配 admin。每个 id 以 qa_ 开始，后接 2–28 位小写字母、数字或下划线。
- TEST_BOOTSTRAP_PASSWORDS 仅初始化时使用，JSON 对象键为工作台 id，值为独立密码。服务常驻环境禁止保留。
- 逐项加载 backend/deploy/phone.env.example，另注入 TEST_PG_IP、TEST_PG_TLS_NAME、TEST_PG_CA（完整 PEM 带真实换行）、TEST_PG_PASSWORD（至少 24 位随机密码）。不设置 DATABASE_URL、微信密钥或生产参数。
- 先用同一镜像在隔离内网一次性执行 `node backend/deploy/phone.js init`，只对新库执行。迁移 0001–0028，生成合成地址及独立账号，重复开户会拒绝。随后移除初始化密码映射。常驻运行镜像默认命令，服务端口 18111，健康检查 GET /healthz、/readyz，建议单实例小范围验证。检查错误证书拒绝、无凭据拒绝、外网入口确实关闭后再开放给授权测试者。不要将调试包、凭据文件或文档上传至构建目录。
- 私下向授权成员分别发放测试码和工作台账号。首次顾客访问输入个人码，工作台输入账号密码后再输入对应码。码可重复使用，视同密码。撤权应从 TEST_ACCOUNTS 移除并切走所有旧实例，撤销该角色所有 sessions、停用角色。泄露时更换码和密码并撤销旧会话，单改 digest 不注销旧令牌。

## 验收

使用隔离测试手机或新清理的测试缓存，只用虚构资料、生成图片和指定合成宿舍。顾客本地地址填写与预置 1 号楼 312 上铺 A 一致，服务端按预置地址履约。营业时间内热食和小卖部各走一次。顾客报价、模拟付款，商家按单私信、顾客回复、备好，跑腿领取、核对原单取货、出发、上传无个人信息的 PNG/JPEG，顾客查看照片并换号确认不可见。测试断网、重启、登出、越权和弱网重试。优先使用小图，Base64 开销约三分之一，云网关及手机实际限额待测。不要用真实联系方式。结束后撤销访问并按授权清理数据。

本地复验在 PostgreSQL 17 工具已加入 PATH、backend/db 与 backend/mock 锁定依赖安装后，运行 `bash backend/b-integration/run.sh --phone-test`。只使用临时回环 PG。缺少官方编译与真机、平台共享与私网实测、镜像构建和目标 PG 证书验证。生产另需主体、资质、商户号、AppID 绑定、微信审核、支付安全回调及完整 D08 签字。
