# H404 · Windows 本机双端模拟器（待确认，未运行）

目前只供阅读和静态校验。下列步骤都未获执行确认，不要双击脚本或导入小程序。此包独立于 LAN 版，不用于手机、云托管、生产或真实支付。只用虚构数据及无个人信息的小图。不改现有项目、PG 服务、5432、网卡或防火墙。不含账号密码或授权码。

## 拟执行步骤（用户 Windows 普通权限，分开确认）

1. 新目录解压，例如 D:\H404-Review\H404-LOCAL。可用 Get-FileHash -Algorithm SHA256 核对 ZIP。需要现有 Node 24、npm、微信开发者工具和 EDB PG17。默认读取 C:\Users\li\Downloads\postgresql-17.12-4-windows-x64-binaries\pgsql\bin，可用当前 CMD 会话的 PG_BIN 覆盖，不修改系统 PATH。不要单独启动系统数据库。
2. 依赖阶段，进入解压目录后运行 deps.cmd。仅此步骤可能连接 npm 仓库下载锁定依赖，写入本包两处 node_modules、npm 用户缓存和日志。不得在已有项目目录执行。脚本检查 Node 版本，若模块缺失分别执行以下命令，再用 Node 加载 pg、sharp 检查本地模块。无安装生命周期脚本。

       npm ci --prefix container\backend\db --omit=dev --include=optional --ignore-scripts --no-audit --no-fund
       npm ci --prefix container\backend\mock --omit=dev --include=optional --ignore-scripts --no-audit --no-fund
       node -e "require('./container/backend/db/node_modules/pg');require('./container/backend/mock/node_modules/sharp')"

3. 启动阶段，单独确认 start.cmd。只检查 Node 版本及加载上述模块，然后运行 node loopback.js start。填有效测试 AppID（不是 AppSecret）。创建 %LOCALAPPDATA%\H404-LOCAL-随机串、包内 active.run 和 projects-H404-LOCAL-随机串。initdb -D 本轮pg目录 -U qa_owner -E UTF8 --locale=C --auth=scram-sha-256 --pwfile=本轮临时文件，使用随机密码，初始化后删除临时密码文件。pg_ctl -D 本轮pg目录 -l 本轮postgres.log -o "-h 127.0.0.1 -p 随机端口 -c jit=off" -w start。随机端口不取 5432 或 18112。创建本轮专属 qa_app、h404_pgtest_local、h404_pgtest_desktop schema，应用 0001–0028，建立合成账号。API 只用 127.0.0.1 动态端口，网关固定 127.0.0.1:18112。两个模拟器只连同一网关和同一库。占用时停止排查，不清理其他进程。无 WLAN 或 Private 要求，不自动安装依赖或访问云。
4. 开发者工具阶段，另行确认后才打开微信开发者工具。它本身可能登录微信、访问平台或下载基础库、写本地缓存和项目设置。仅本机模拟器开发版，禁止上传、预览、发布。以控制台显示的 projects-H404-LOCAL-随机串 为根，不导入 templates、container、旧项目。只选以下一种组合。
   - 窗口一导入 customer，默认 pages/index/index。窗口二导入 workbench（不要直接选 miniprogram），默认 pages/entry/index。
   - 若同 AppID 两窗口冲突，只导入 dual，启动页 lan/start。分别点顾客下单或工作台登录，用重新编译回到选择页。这是切换入口，不保证双窗口并发。
   - 仅使用本轮新项目和空的模拟器缓存。不要清除原 AppID 共享缓存。若提示共享旧数据，请停止，用独立的空测试配置。四份客户端的会话键按本轮、项目、角色入口区分，工作台缓存还按角色和 actorId 区分。普通购物车和本地地址等非认证缓存可能按 AppID 共享，不能当作账号隔离。模拟器若拒绝回环请求，记录错误，勿改公网或系统安全设置。
5. 业务演练也须确认。窗口显示的测试码仅本人使用，不保存或截图。顾客 qa_buyer 输入其授权码，使用合成宿舍 1 号楼 312 上铺 A。工作台用 qa_shop（热食 A）、qa_shop_b（热食 B）或 qa_store（小卖部），输入各自随机密码和授权码。下单前先设手动接单，营业时间内凑足起送额，选模拟微信支付与模拟成功。门店接单、发消息，顾客回复，门店备好。跨店各自处理。工作台退出后换 qa_runner 领取、取货、出发、上传合成凭证并完成。顾客看照片，退出换 qa_other 验证不可读取。无真实支付、打印、电话、企微或微信身份认证。
6. 结束用 stop.cmd（node loopback.js stop 写本包停止标记）或启动窗口 Ctrl+C。正常最长约 3 小时。启动进程关闭 HTTP、连接池并运行 pg_ctl -D 本轮pg目录 -m fast -w stop。核对启动窗口已停止。不会删除本轮库和项目目录。异常退出时不要对系统服务操作，在单独确认路径后仅用上述 bin 的 pg_ctl -D 本轮pg目录 status 核对，必要时按本轮停止命令处理。不要移除未知运行标记或操作其他实例。

## 本轮静态结论

逐项读取源码，校验 JSON、页面文件、组件与相对依赖、SHA 清单和 ZIP。顾客 28、工作台 12、双角色 41 个路由均有 JS 和 WXML，四份客户端均固定回环 POST /private-test，拒绝非 develop。网关校验 Host、本地/远端地址、来源、方法、路径及测试身份，禁止 demo bearer，内部 API 还校验本轮随机内部头。保持 PROD_LOCKED、模拟支付和模拟通知。28 个迁移文件与基线逐字节比较。原 LAN 测试结果不可作为本版实测。本轮未执行项目代码、依赖安装、PG 初始化、服务、网络探测或微信编译。Windows 便携 PG、端口连接、授权拒绝、消息、完整订单、退出清理均待用户确认后实测。
