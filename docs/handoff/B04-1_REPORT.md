# B04-1 商家小票与模拟打印

在指定 Dot 云电脑 h404-continuation/B01-4，沿用 feat/b01-4-merchant-workbench。开工 git status -sb 干净，git log -2 --oneline 确认 c9f733a、70c8683。实现与样张检查点 e82add5，报告为紧随其后的提交。未推送、未合并。

## 样张与操作

[离线打开四张厨房票](B04-1_PREVIEW.html)。虚拟跨店主单 A 自动、B 手动，小卖部 3 桶冲泡 2 份，A 授权补打。样张用固定虚拟时间与同一 render 模板。已检查 HTML 内容和再生成一致性，未做浏览器视觉验收、纸宽或设备测试。

- backend/b-notify/index.js、journal.js 在原 B02-1 单写日志内随 merchant.accepted 按子单入队。自动和人工同路径。print.requested 继续留痕，不能再次出纸。付款、拒单、内部配送不触发。仅 mock 模式启用，消费完成后处理，不在 A 交易内等待。已消费的历史接单不会追补。
- printer.js 在提交前重读订单，校验子单、门店和 SKU。商品名称规格取隔离 Mock 目录，未设置规格不虚构。备注先用 A 脱敏，再仅放行有限厨房指令，其余提示核对工作台。仅票面显示取餐码，不写入日志。内存 Mock 详情未返回 createdAt，下单栏明确显示“未提供”，不拿付款时间替代。接单时间取 merchant.accepted.occurredAt，打印时间取模拟提交时刻。均按北京时间展示。
- sync() 每轮处理一次。已确认未出纸下一轮重试，未知先按同批次查询，查询仍未知继续保留。模拟截止时间 500 毫秒，仅测试用途。无新事件时须继续串行调用 sync()。已取消订单停止新提交。printStatus、preview、reprint 入口和模拟原因见 backend/b-notify/README.md。补打须本店或审计管理员有 canReprint 权限、明确确认、原因和请求号。记录原批次、操作人、原因和状态时间。默认无补打权限。预览由有效订单重建，不保存票面副本。
- tests/printer.test.js 为新增测试，tests/preview.js 为样例生成器。未触碰 A 核心、正式契约、迁移、顾客端、商品或生产开关。

## 实际执行与边界

在仓库根目录执行以下命令。

```sh
node --test backend/b-notify/tests/printer.test.js
H404_MOCK_SERVER=$PWD/backend/mock/server.js node --test backend/workbench/tests/*.js
node --test backend/b-notify/tests/{flow,lease,recovery,rules}.test.js
node backend/b-notify/tests/preview.js | cmp - docs/handoff/B04-1_PREVIEW.html
git diff --cached --check
git diff --name-only c9f733a HEAD
```

- 新增打印 9/9，工作台 8/8。回环临时端口内存 Mock 覆盖跨店混合接单、手动拒单、小卖部、整段 outbox 重放和重启、权限及幂等补打。虚拟故障含明确失败、超时查到已打印、连续未知直至确认未出纸后重试、模拟器不返回。模板隐私、错店 SKU 和重试前取消另用夹具验证。样张 cmp 和差异检查通过，Python 读取四个 article 校验店铺隔离、规格、冲泡、补打及无外部链接。
- 原通知 32/33。上述第三条可复现 flow.test.js:91，首项送达后预期 0 条顾客送达通知，实得 1。backend/mock/server.js:993 起一次交付所有明细并产生 delivery.completed，旧断言按逐项交付。B01-4 报告已在未改集成点 cffa54e 复现。与接单小票无关，保留阻塞，不调整旧测试或上游。
- 未验证真实 PostgreSQL、微信界面、真实设备或厂商回执。仅使用内存虚拟订单和模拟支付事件，无真实外部调用。未做后台定时调度、生产多写并发或真实设备绑定。不能据此宣称全链路通过。停在本地检查点，B01-5 待协调方续接。
