# A07 PostgreSQL 财务账本与模拟结算

仅供隔离环境。沿用 A05 Bearer 会话、A04 核验流程和现有响应信封。内存 Mock 不注册财务接口。live_settlement 保持关闭，代码没有付款、提现、自动转账或外部调用。费率之外的商业参数不预设。

## 数据和事务

按 README_PG.md 执行 npm run migrate，完整范围为 0001–0015。0008 增加历史状态过滤与异常裁决，0009 增加应付身份映射和任务保护。0006_ledger 扩展 settlement_entries，新增 agreed_prices、finance_sheets、finance_lines、finance_balance 及入账函数和触发器。0007_finance_guards 独立增加人工冻结表 finance_holds、可结算视图 finance_available、审计、已完成批次保护和累计退款冲销。0006 按 order、merchant_order、trip、payment、refund、membership_purchase 回填历史业务频道。支付和退款沿关联订单或会员购买记录取值。未知或冲突来源报错并回滚，错误包含流水 ID，须核实来源后重试。不会自动重建升级前的支付历史。

流水金额用 bigint 整数分，API 超出 JS 安全整数范围时返回十进制字符串。settlement_key 保持唯一，历史键格式不作假设。每次更正追加新行，禁止更新和删除流水。新流水 status 为 recorded，审核状态以 finance_lines 关联的 finance_sheets 为准。active_lines 仅保留有效关联，管理端串行生成，每条流水只入一张有效单，作废历史明细保留。账本是分类流水，收入和应付分开看。每日汇总按上海时区入账日，缺失分类按零处理。聚合及结算单总额由 pg 返回十进制整数字符串以避免精度损失。

|分类|来源和符号|
|---|---|
|product_income|payment，商品原小计|
|membership_income|payment，购买记录对应频道的会员价|
|delivery_fee_income|payment，实计配送费|
|noodle_fee_income|payment，实计服务费|
|discount|payment，负优惠|
|refund|负退款，日报保留总额，另列 goods_refund_fen、membership_refund_fen、exception_refund_fen，空值表示无该分项，旧流水缺少快照时仅计总额|
|exception_receipt|已核验的迟到或额外交易，按核对记录幂等入账|
|goods_payable|merchant_order，按约定价计的商家应付|
|runner_payable|trip，按已完成行程计的跑腿应付|
|reversal|merchant_order，负原应付，日报归并至 goods_payable|
|compensation|adjustment，已模拟结算后的有符号差额，snapshot.entryId 追溯原流水|

支付状态进入 succeeded 触发入账，覆盖模拟、回调和查单。合购分两部分，商品侧四项含零值，会员侧独立。退款以负流水抵减净收入，保留原销售与优惠。沿用 A04 的原支付锁和累计额度检查，普通退款另按商品或会员金额分别封顶。exc: 异常交易退款单独记录，不占正常支付退款额度。所有触发器和子单定价都在业务事务中，错误整笔回滚。

## 应付与例外

- 支付建子单并绑定明细后调用 price_store。按 SKU 取子单创建时有效的最新约定价乘数量，快照保留明细和版本。没有历史价格时，采用管理员首次补录的价格，提交前需确认适用于待补子单。缺任一价格则整张子单暂不产生金额，管理员在 unconfigured 看到缺价 SKU。配置时扫描该 SKU 的未记账子单并尝试补记。退款关闭恢复 paid 时也补记，missingPayables 列出未记账的候选明细。共享与排他事务锁协调支付和补价。无抽佣计算。
- 商家正常应付须已付款、出餐、送达且无待处理或成功的普通退款。异常订单和部分退款冻结整单全部商家，不按比例猜测责任。累计全退、取消或拒单按子单追加一次全额冲销。未出单的原应付和冲销可成对净零入单。已模拟结算的冲销进入后续周期。出单后、模拟结算前若发生冲销，原单停止审核和结算，冲销也不会单独扣款，留待人工核查。人工解除冻结不能跳过业务冻结。管理员审核商品退款可选填 refundFen（正整数分，上限为本次申请金额），部分退款后再次申请按剩余金额建单，关闭后恢复原付款状态。
- 先在 open 行程绑定任务，再进入 locked。锁定时按同业务、同校区、同跑腿的有效任务记录任务和订单映射、顾客单数、费率版本及报酬。配送完成时先将订单和任务标记 delivered，再将行程更新为 completed。仅按锁定报价入账。锁后取消、移出、替换或其他任务集合变化进入 exception，保留报价，管理员从 exceptions 查看，未自动裁定补偿。已完成后商品退款不追扣劳动报酬。
- 第一版热食 150/260/330/400/450，小卖部 120/200/270/320/350。任务开放及事件使用当时频道最新单笔费率，行程锁定时按当时最新费率及实际单数报价。已完成行程的计价字段和任务归属受数据库保护。

## HTTP

前缀 /api/v1，详见 docs/contracts/openapi.yaml。所有 POST 需要 Idempotency-Key（至少八字符）和非空 reason。下表前十项均为管理员接口。

|方法和路径|字段或结果|
|---|---|
|GET /admin/finance/ledger|items、missingPayables、unconfigured、exceptions、prices、rates|
|GET /admin/finance/daily|date=YYYY-MM-DD，按 channel 和 category 汇总，另返 counterparties|
|GET /admin/finance/sheets|结算单列表|
|POST /admin/finance/price|skuId、priceFen，即时生效的新版本|
|POST /admin/finance/rates|channel、rates，按一至五单提交五个正整数|
|POST /admin/finance/generate|week，上海周一 YYYY-MM-DD|
|POST /admin/finance/review|sheetId、status|
|POST /admin/finance/hold|entryId、frozen，冻结或解除人工冻结|
|POST /admin/finance/resolve|tripId、approvedFen、reason，返回 tripId、originalFen、approvedFen|
|POST /admin/finance/adjust|entryId、deltaFen，非零整数，仅已模拟结算应付|
|GET /merchant/bills|本店流水和结算单|
|GET /runner/earnings|本人流水和结算单|

会话无效或停用返回 401，角色越权、显式查询其他 merchantId 或 runnerId 返回 403。只用数据库身份确定范围。所有写入和幂等重放在事务内重验会话。管理员走管理端查询。

每周由管理员触发生成，截止下周一零点前，含此前尚未入单且已解冻的应付。每周每个主体一张有效单，已生成的单保持原明细，迟到项顺延。pending 可转 approved 或 rejected，驳回可复审 approved，approved 可转 settled_mock。未结算单可经 review 提交 voided 和原因，保留原单及审计，重新 generate 时正常应付和成对冲销可重新入单。批准及登记前重查可结算性。重复请求同键重放，非法转换返回 409。结算状态只作记录。

audit_logs 中 finance.* 保留管理员 actor_id、created_at、summary 原因、前后值、after_diff.deltaFen 和 request_id。纯状态变化金额差为零。ledger.post 和 ledger.availability 记录系统入账及订单状态变化。未接定时任务、线上发布或真实资金接口。

## 首轮修复验证与回滚

隔离库已验证从 0001 到 0015 的迁移，以及非空历史行回填和未知来源拒绝。详见 A07_TEST_REPORT.md。0006–0009 尚未发布，已应用旧校验和的环境应保留原 schema，在独立 schema 重建验证。回滚时恢复迁移前备份并配套恢复代码，不改写迁移校验记录。

## 第二轮修复与迁移 0008_finance_review

0008 在 0007 基础上增加以下规则，当前升级还需应用 0009 至 0015。仅 recorded 可进入结算候选，历史 paid_mock、void、approved、pending_review 保留原状态供核对，人工解冻也不能放行。未入单商家应付与冲销以两者较晚入账时间判断周截止，作废后重开同样处理。

部分退款允许活动订单继续接单、拒单、超时处理、出餐、核销及配送。商家应付仍冻结，待确认责任分摊。指定 refundFen 时，refund.approve 在 before_diff.amountFen 保存申请额，在 after_diff.amountFen 和 deltaFen 保存审批额及审批额减申请额。管理端日报的 counterparties 按频道、主体类型和主体 ID 汇总商家和跑腿应付、冲销及补偿，排除 void，金额为有符号十进制分字符串。

锁定后禁止更改跑腿、频道、校区及锁定时间。管理员仅可裁决有锁定任务快照的 exception 行程。approvedFen 由管理员明确填写，范围为 0 至 2147483647 整数分。保留 reward_fen 原报价，按审批额一次入账 runner_payable，连同原因、原报价及审批额留痕，状态转 resolved。同键重放返回原结果，换键重复裁决返回 409。无锁定依据的异常仍需核查，不生成推定报价。

回滚须先停写并保存新增裁决及流水，恢复迁移前备份和配套版本，核对期间变动后再开放测试。禁止直接删除审计或改写校验和。实际验证范围见 A07_TEST_REPORT.md。

## 第三轮修复与迁移 0009_payable_identity

已应用 0001–0008 的库先备份，再用 npm run migrate 增量升级。迁移期间暂停写入。0009 保留 settlement_entries 原行及旧键，用 payable_sources 按来源类型、来源 ID、流水类别、主体类型及主体 ID 防重。单一历史记录映射到 original_id，同身份多条时该字段为空。重复、主体不符或缺乏有效行程锁定和金额依据的历史应付进入 finance_holds，管理员应逐笔核查原始凭证后再处理。迁移不自动认定哪笔重复款有效。全退、取消和拒单锁住子单，按主体汇总非 void 原应付和已有冲销，仅追加未冲净的差额。平台与主体日报均排除 void。

支付回调、退款申请、审批和渠道退款结果落库先取共享事务锁 (404,708)，补价取同一排他锁，再锁订单。审批在事务内取得幂等键后按用户、角色、会话顺序加锁并复核管理员身份，重放前同样检查。

新配送任务取当前频道最新单笔跑腿费率，任务与 task_opened 事件共用报价。任务费率外键改指 runner_trip_fee_tiers，使用 NOT VALID 保留旧任务，不追溯校验历史版本。行程仍按锁定时的实际单数和当时有效费率取快照。completed 和 resolved 均禁止替换锁定任务、改动任务关联或删除行程。

## 第四轮修复与迁移 0010_payable_review

已应用 0009 的库保留原校验记录，备份并停写后先迁移再更新服务。0010 将重复或无法核实的历史应付保留在 payable_sources 中，清空对应 original_id，保留原始账本。verified_payables 持续核对唯一身份、主体、行程锁定、完成或裁决依据和金额。普通解冻此类异常返回 409，即使删除冻结行也不能出单。正常人工冻结仍可解除。此轮未新增历史争议裁决入口。

历史 paid_mock 商家应付本身不再出单，同主体同频道的合法冲销可单独入单一次。全额退款取消订单时，关联 locked 行程立即进入 exception，保留锁定任务和报价，全部任务送达或取消后管理员可用 resolve 裁决。completed 和 resolved 不改报酬。

refund.approve 的 audit_logs.refund_amounts 记录 requestedFen、approvedFen、deltaFen（批准减申请），默认全退差额为零，原 before_diff 和 after_diff 结构保持兼容。隔离验证结果见 A07_TEST_REPORT.md。

## 第五轮修复与迁移 0011_reversal_review、0012_paid_mock_review

已应用 0010 的隔离库保留校验记录，停写备份后增量迁移。历史非 void 冲销必须匹配经核实且非 void 的商家原应付。检查子单、主体类型及 ID、频道、负值和累计扣款上限。一个子单存在多笔有效状态的冲销时全部隔离，不猜测哪笔有效。quarantined_reversals 记录历史异常 ID，finance_holds 同时冻结。后补原应付或清除人工冻结均不能放行，普通解冻返回 409。生成、审核和模拟结算持续核验，异常冲销也阻止同子单原应付单独出单。

日报 items 和 counterparties 共同读取 report_entries，排除 void、未经核实的应付及异常冲销。已核实但人工冻结的金额仍计入日报。原始账本保留全部记录。

累计全退在同一事务取消 unassigned、assigned、picked_up 和 delivering 任务。锁定行程转 exception，保留原任务和报价快照。其余任务可继续配送。只要行程仍有未送达且未取消的任务，resolve 返回 409，不生成跑腿应付。全部任务送达或取消后再裁决。

0012 修正审核阶段的关联单据判断。历史 paid_mock 原应付没有 A07 明细时，允许已核验的冲销单独审核和模拟登记。原应付状态不变，冲销不会跨周重复入单。已有关联单据时继续检查单据状态。

## 第六轮修复与迁移 0013_posting_evidence

指定隔离库已应用 0012，保留其校验和并增量升级。商家原应付必须非负且频道与子单一致。已完成行程按非取消任务核验送达状态、顾客订单送达状态、跑腿、频道和校区，去重订单数须等于锁价单数，有任务快照时还须逐项匹配。历史证据不足的原应付保留流水、冻结并清空 payable_sources.original_id，保留身份待复核，普通解冻不能恢复资格。异常行程继续走管理员裁决，全退同时取消 exception 任务。

仅同一子单全部有效原应付和冲销经核验且净额为零时豁免履约条件。余额非零仍需已送达、已支付、已出餐且无正常退款冻结。reverse_goods 仅补冲正余额，按 INSERT RETURNING 将新流水 ID 写入 balance_reversals。两笔冲销仅在其中一笔有系统补冲来源且合计完全冲平时通过，迁移时已有的多笔冲销继续隔离。日报与周结算共用核验结果。金额为整数分，无新增抽佣规则或接口变更，live_settlement 保持关闭。

0014_balance_plan 将已核验的净零子单按查询一次性分组，避免对每条流水重复核验全部冲销。0013 已在指定库应用，采用独立增量迁移保留校验和。升级前停写并备份，回滚时恢复配套数据库备份和代码。

## 第七轮修复与迁移 0015_settlement_eligibility

指定隔离库已应用 0014。0015 仅替换 verified_payables 和 finance_available，保留已有迁移校验和，无 API 变更。已完成行程按锁价、任务送达状态、订单数、跑腿、频道、校区和已有锁定清单核验。售后全退将订单改为 cancelled，不改变已送达任务的劳动报酬。日报和周结算共用该证据。

生成、审核和模拟结算均检查 finance_available。商家仅计入匹配商家的 goods_payable 和核验通过的 reversal。跑腿仅计入匹配行程和跑腿的 runner_payable，含异常裁决。两类主体的补偿均须匹配已模拟结算的原流水、结算单主体、频道及 finance.adjust 审计金额和引用。当前跑腿负向调整通过负数 compensation 记录，商品 reversal 不能冲减跑腿。审核与模拟结算另核对每行主体和单头。

同子单的 void 冲销不参与阻塞或周截止判断。已核验且主体和频道一致的 paid_mock 原应付与部分冲销仅用于核算余额，后续只结算 recorded 补冲。0015 不回填早期版本已隔离的历史数据。回滚使用升级前备份及对应代码。
