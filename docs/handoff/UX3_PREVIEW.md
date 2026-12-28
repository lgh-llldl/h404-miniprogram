# UX3 双端补验
9aa10b4 两份临时预览由微信官方 CLI preview 编译通过，顾客端 09:58:15、工作台 09:59:59。共用 AppID 仅限临时副本，后一次可能影响前一次。默认回环地址不能从手机访问电脑。两码均不含本增量。
## 云端隔离复测
原版追加两条测试后运行 node --test --test-name-pattern UX3 scripts/b1.test.js backend/workbench/tests/admin.test.js，确认退款点击直接写入一次，换号后草稿仍是 A private。修复后取消、弹窗失败、刷新、会话失效均不写入，确认一次仅写一次。旧请求不能清空新草稿，同会话刷新保留草稿。两处输入增加键盘间距和朗读标签。
在已安装 Mock 锁定依赖的环境运行
```
export H404_MOCK_SERVER=$PWD/backend/mock/server.js H404_DB_MODE=memory H404_MOCK_HOST=127.0.0.1
node --test --test-concurrency=1 scripts/b1.test.js scripts/joint-ux.test.js backend/workbench/tests/*.test.js
for s in customer-ux store-ux e-message smoke; do node scripts/$s.js; done
```
实际通过 73/73 和四脚本。使用 NODE_PATH 只读复用已安装 Mock 依赖，未使用数据库。Node Page 回调、模拟 wx 与部分回环 HTTP，未做四角色真机串单。日志见交付包。无正式业务规则、权限、商品或服务端变更。
## 真机仍须验证
- 用独立 AppID 和手机可达的隔离 TEST 服务重编译，在小屏、大字号、刘海屏检查退款弹窗金额与单号完整，键盘不挡售后输入及提交，读屏可辨别两项退款操作。
- 两门店接单、制作、出餐，跑腿跨店取齐、重登恢复、拍照送达，顾客断网重试售后，管理员取消和确认各一次，核对服务端唯一记录。
- 原生照片预览打开期间换号、后台返回、断网后退，核验原生窗口、临时文件和系统缓存是否残留。JS 拦截旧预览不能证明物理清除。
