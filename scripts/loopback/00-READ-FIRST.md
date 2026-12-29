# H404 本机模拟器 · 启动修复版

只供 Windows 普通用户本机模拟器，需本人确认后操作。无需 WLAN、手机、云资源、第二个 AppID 或防火墙变更。不要启动旧版，不要覆盖原目录。当前未在 Windows 和微信官方工具验证。

## 工作台点选登录

启动后 30 分钟内可选热食 A、热食 B、小卖部、跑腿员、运营管理员，每个项目每种身份最多 16 次登录尝试（输错也消耗一次，取消或空输入不消耗）。退出后重新选择。超时或耗尽需先正常停止，再启动新轮次，新轮使用全新合成数据库。登录有效时不会因票据到期强制退出。运营管理员不能审批资金。切勿分享或上传本轮项目，持有项目且能访问本机网关的人可使用这些合成身份。不要把本包覆盖到旧目录。只导入本轮 projects-H404-LOCAL-* 下的 workbench 或 dual，不要导入 templates。

## 顾客端免输入

在 Downloads 新目录解压，勿覆盖或同步旧目录。确认旧版已正常停止再启动新版。运行 deps.cmd、start.cmd，输入测试 AppID，看到 READINESS OK 后 15 分钟内导入本轮生成的 customer 目录。仅微信开发者工具本机开发模拟器可用。独立顾客项目启动时自动登录，dual 顾客侧首次需登录操作时自动认证。工作台导入同一轮生成的 workbench 目录，点击门店或角色即可登录。

每个本轮顾客项目只有一次自动认证机会。过期、失败、主动退出或切换用户时，可按原流程手工输入本轮对应授权码。不要把 projects-H404-LOCAL-* 目录或控制台截图发给他人，禁止同步、预览、上传、发布。该目录含短时一次性凭证，停止后失效。公共 ZIP 不含本轮凭证。若旧目录位于同步盘，保留 active.run 和原数据，不解除硬链接检查。

## 先处理上次卡住的 Windows 测试（仅在本人确认后）

1. 看旧窗口中“本轮数据目录”，或读取旧解压目录的 active.run。记下完整的 %LOCALAPPDATA%\H404-LOCAL-随机串。不能只凭 postgres 进程名判断归属。旧 stop.cmd 会把标记改成 STOP，务必先记路径。能正常响应先用旧目录 stop.cmd，等待退出。
2. 如果旧启动器仍停住，先只读检查。PowerShell 中将第二行替换成明确属于旧轮次的完整路径，不能填项目目录或其他数据库目录。

       $ctl = 'C:\Users\li\Downloads\postgresql-17.12-4-windows-x64-binaries\pgsql\bin\pg_ctl.exe'
       $old = '此处替换为旧窗口显示的 H404-LOCAL-随机串完整路径'
       Get-Content "$old\pg\PG_VERSION"
       Get-Content "$old\pg\postmaster.pid" -TotalCount 6
       & $ctl -D "$old\pg" status

   核对是 17、目录与旧窗口逐字相同、端口与旧 postgres.log 一致、只绑定 127.0.0.1。归属不清立即停止排查。若 status 确认旧测试仍运行且正常停止无效，经本人确认才可执行：

       & $ctl -D "$old\pg" -m fast -t 30 -w stop
       & $ctl -D "$old\pg" status

   确认 no server running，旧启动窗口退出后再用新版。不要批量结束 postgres 或 node、删除 PID 文件、重用旧库或关闭系统服务。

## 本轮目录归属

新版 active.run 是 JSON。在 PowerShell 的本包目录用 (Get-Content -Raw -Encoding UTF8 .\active.run | ConvertFrom-Json).run 查看路径，只在自己电脑核对，不要转发。启动器比对项目目录、数据目录、两处相同的非秘密运行标识和启动进程是否存在。不会据此直接结束进程。请勿复制、改写或删除标记。进程号可能复用，收到停止请求提示后仍须以原窗口 STOP OK 为准。

旧版纯路径、STOP、目录为空、标识不一致、启动进程已退出或停止未确认时，新版会拒绝操作。出现 INVALID_RUN_MARKER 请先查原窗口和旧版记录，按上节人工核实。不要把新版脚本复制到旧版目录，也不要删除旧库或强行重启。

## 只检查，不启动

运行 diagnose.cmd。仅检查 Node、PG_BIN 下的文件、依赖文件、代理和数据库覆盖变量、运行标记，并短暂尝试绑定 127.0.0.1:18112 后释放。不会启动 PG、连接数据库或修改防火墙。OK 不代表程序版本、凭据或业务已验证。新包首次运行 deps.cmd 前 DEPS_FILES 显示 CHECK 属正常。

- 已运行时 PORT_18112_FREE 和 NO_ACTIVE_RUN 显示 CHECK 属正常。未运行时若端口被占用，请勿结束不相关进程。
- 新版 stop.cmd 单独写本轮停止请求，不再覆盖 active.run。重复停止不会触发其他轮次。STOP_REQUESTED 仅代表请求已写入，仍需核实 STOP OK。异常中断或 CHECK_STOP true 时保留目录按上节核实，不能凭 PID 文件自行删锁。确认旧轮已退出后用新解压目录重开。
- INVALID_TEST_APPID 请核对测试 AppID。PG_BIN_REQUIRED 或 PG_17_REQUIRED 请核对 PG 17 的 bin。ACTIVE_RUN_OR_INVALID_COMMAND 请先查 active.run。NO_ACTIVE_RUN 不代表没有其他版本的测试进程。

## 新版操作（每次都创建全新数据）

1. 解压到新的短路径，例如 D:\H404-Fix。Node 24、EDB PG 17.12 便携版、本机开发者工具。已内置上述 bin 路径，必要时用当前窗口 PG_BIN 指向另一份 17 版 bin。
2. 首次运行 deps.cmd。仅此步需从 npm 获取锁定的 pg、sharp 和依赖，写本包 node_modules 与 npm 缓存，禁用安装生命周期脚本。无管理员权限、无全局安装。已在本份目录安装好依赖时可跳过。不包含数据库二进制、依赖目录或任何测试凭据。
3. 运行 start.cmd，填测试 AppID（不要填 AppSecret）。记录屏幕显示的本轮数据目录和导入目录。新建 active.run、projects-H404-LOCAL-随机串、用户本地应用数据下 H404-LOCAL-随机串。仅用 127.0.0.1，独立临时 PG 及内部 API 随机端口，网关 18112。若占用，失败退出，勿结束不相关进程。
4. 看最后一行进度。INITDB 最长约 90 秒，PG_START 等待 30 秒、进程上限 40 秒，PG_CONNECT 8 秒，DATABASE 20 秒，MIGRATE_28 60 秒，PROVISION 30 秒，INTERNAL_API 15 秒，GATEWAY_18112 5 秒，READINESS 15 秒。超时后还有清理时间。看到 READINESS OK 和“保持窗口打开”再导入。出现错误只分享本轮数据目录的 progress.log，切勿分享整屏、密码、授权码、PG 数据或用户目录。STOP UNCONFIRMED 时按上节核对，不盲目重启。
5. 微信开发者工具只导入本轮新生成目录内的 customer 和 workbench 两个根目录，不是 templates 或 miniprogram。仅使用本机开发模拟器和隔离测试缓存，不预览、不上传、不发布。工具自身可能登录微信并下载基础库。若两窗口冲突改用 dual，经 lan/start 选入口，重新编译返回入口。不要混用旧轮次缓存。仅测试合成数据。
6. 顾客首次进入直接使用 qa_buyer，正常流程无需输入 TEST 码。工作台点身份按钮后输入本机测试密码（见根目录 staff-test.json），点击确认，退出登录后可切换。qa_shop 热食 A，qa_shop_b 热食 B，qa_store 小卖部，qa_runner 跑腿，qa_admin 仅合成测试管理员。先设门店手动接单，顾客在营业时段凑足起送、选择模拟支付成功，商家接单发消息，顾客回复，商家备好。跨店须各店完成。退出工作台换跑腿领取、取货、出发、上传合成小图完成。顾客查凭证，换 qa_other 验证不可见。管理员核订单与账本。顾客举报收到的消息后，qa_admin 可受理、归档或标记复核。仅此回环环境指定运营权限，不含资金审批。测试授权码只在控制台显示，勿外传。
7. 点 stop.cmd 或启动窗口 Ctrl+C。最长 3 小时，启动中的同步步骤在返回后处理停止。等待 PG STOPPED 和 STOP OK。数据目录保留，仅确认停止后自行处理。断电或强行关闭窗口不能保证自动清理，按首节核对。无真实支付、结算、通知、打印或生产连接。
