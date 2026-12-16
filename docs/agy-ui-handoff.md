# H404 多商户 MVP 前端 UI 交接（Antigravity）

## 1. 变更与新增文件清单

### 主包修改（均在 `docs/multi-merchant-handoff.md` 允许范围内）
- `app.json`：仅在 `subPackages` (`root: "demo"`) 追加分包页面路径：`hub/index`、`merchant/index`、`admin/index`、`runner/index`、`finance/index`。首页、TabBar、全局样式与 `data/**` 未改。
- `pages/orders/orders.{js,json,wxml,wxss}`：
  - 接入 `GET /orders` 与 `GET /events?after=<cursor>` 轮询（3 秒刷新 + 下拉刷新），按账号保存 `seq` 游标。
  - 支持切换演示顾客账号（`customer` / `customer2` / `simulator`），显示主单状态、跨店分店进度摘要、骑手指派、售后徽章及“模拟微信支付”（待支付订单）。
  - 当本地服务未启动时自动回退读取本地 `h404_orders` 缓存，保持原有视觉样式、底部 Tab 状态和零 `<button>` 结构。
  - 顶部保留“工作台 ›”入口跳转 `/demo/hub/index`。
- `pages/order-detail/order-detail.{js,json,wxml,wxss}`：
  - 接入 `GET /orders/:id`、`POST /orders/:id/notify`（仅模拟微信支付，无支付宝入口）、`POST /orders/:id/report` 与 `GET /events?after=<cursor>`。
  - 展示多门店子单列表（各店名称、小计、菜品数量及接单/出餐/取餐状态）与主单进度时间线（含拒单退款分支）。
  - 售后反馈区支持按合约提交 `wrong`（错餐）、`missing`（漏餐）、`overtime`（超时）工单，并实时展示管理员 `reply` 回复。
  - 当订单 ID 不在后端（或本地服务未启动）时保留原本地订单回退查看逻辑。
- `pages/checkout/checkout.js`：
  - 保留原有 `pay()` 双重锁与确认弹窗逻辑，将 `doPay()` 接入 `POST /orders` + `POST /orders/:id/notify`（按 `h404_customer_token` 默认 `customer` 下单并模拟微信支付确认后跳转 `order-detail`）；若本地服务未启动（网络失败），回退写入本地 `h404_orders`；若门店已打烊或参数受限（如 HTTP 400/403），弹窗提示原因并解锁提交按钮。

### 分包新增与更新（`demo/**`，不计入主包 2MB 体积）
- `demo/utils/api.js`：统一请求封装、Base URL 配置（默认 `http://127.0.0.1:4040`）、错误码中文提示、`h404_cursors` 按账号游标管理、`h404_demo_staff` 本地新员工令牌记录。
- `demo/utils/format.js`：状态标签映射（主单/子单）、分转元格式化、短 ID、时间格式化、地址拼接与剪贴板工具。
- `demo/styles/workbench.wxss`：复用 `styles/tokens.wxss` 暖红奶油色系的移动端工作台共享样式。
- `demo/hub/index.{js,json,wxml,wxss}`：联调工作台导航首页（服务地址检测、角色台入口、演示 Token 一键复制、已绑定员工快捷登录）。
- `demo/merchant/index.{js,json,wxml,wxss}`：移动端商户工作台（`merchant1`/`merchant2`/`merchant3` 及自定义员工 Token 登录、新单 `accept_required` 震动与横幅提醒、分状态过滤、接单 `accept` / 拒单 `reject` / 出餐 `ready`，严格只展示商户可见子单字段）。
- `demo/admin/index.{js,json,wxml,wxss}`：移动端管理调度台（KPI 概览、订单调度与指派骑手 `assign`、待接单队列 `GET /pending`、售后工单回复 `reply`、新建门店/开关营业/绑定员工生成 Token/新增与编辑商品 `catalog`、审计日志 `audit`）。
- `demo/runner/index.{js,json,wxml,wxss}`：移动端骑手工作台（`runner`/`runner2` 切换、我的配送单全信息与逐店取餐 `pickup` / 确认送达 `deliver`、未指派池仅预览 `area` 与各店出餐状态且不越权请求详情；并提示“全店接单后方可取餐”前置约束）。
- `demo/finance/index.{js,json,wxml,wxss}`：移动端财务退款台（`finance` 令牌，仅查看主单 ID/状态/支付记录，对 `refund_pending` 订单执行全额模拟退款 `refund`）。
- `demo/orders/index.{js,wxml,wxss}`：保留原单店与 `sim=1` 跨店演示页功能，增加当前账号显示与“工作台导航 ›”跳转入口。

---

## 2. 如何启动与打开各 UI

1. 在仓库根目录启动本地服务（Node 24）：
   ```bash
   node backend/server.js /tmp/h404-demo.sqlite
   ```
2. （可选）生成初始演示订单：
   ```bash
   node scripts/demo-orders.js
   ```
3. 在微信开发者工具中打开本项目（确保勾选“不校验合法域名”以访问 `http://127.0.0.1:4040`）：
   - **主包顾客端**：直接进入首页，或切换底部「订单」Tab（`pages/orders/orders`）查看实时订单进度与售后回复；也可点选菜品下单直连后端。
   - **工作台导航总入口**：在「订单」Tab 顶部点击 `在线/离线 · 工作台 ›`，或微信开发者工具添加自定义编译模式启动路径 `demo/hub/index`。
   - **各角色独立编译模式路径**：
     - 商户工作台：`demo/merchant/index`（可带 `?token=merchant2` 或在页面内切换/粘贴员工 Token）
     - 管理调度台：`demo/admin/index`
     - 骑手工作台：`demo/runner/index`（可带 `?token=runner2`）
     - 财务退款台：`demo/finance/index`
     - 原演示订单页：`demo/orders/index`（跨店加参数 `sim=1`）
4. 本次实现严格不包含任何支付宝入口，所有支付/退款仅走本地 Mock 流程。

---

## 3. 给 Codex 的合约调整建议（未改动合约本身）

以下为联调中发现的增强建议，本次均严格遵守现有合约、未修改后端或 `docs/multi-merchant-handoff.md`：

1. **`POST /orders/:id/report` 增加可选说明字段（如 `note`）**：
   - 现状：合约仅接收 `{ kind }`（`wrong` / `missing` / `overtime`）。原小程序 `order-detail` 页面支持学生填写具体少了什么（如“少了薯条一份”）。
   - 建议：允许 `report` 可选附带 `note`（1~120 字），并在 `tickets` 元素中返回 `note`，便于调度在回复工单前了解具体缺漏明细。
2. **新增账号自描述接口 `GET /me`（或登录校验返回绑定门店）**：
   - 现状：Admin 通过 `POST /stores/:store/staff` 动态绑定新员工返回 `token` 后，该员工在另一台设备登录商户台时，若门店尚无订单（`GET /orders` 返回 `[]`），前端无法从服务端得知该 `token` 归属哪家门店及营业状态。
   - 建议：提供 `GET /me` 返回 `{ id, name, role, store? }`。
3. **`POST /orders` 支持备注、分装选项及优惠券（若后续接入主菜单完整结算）**：
   - 现状：`POST /orders` 严格校验 `amount === sum(p.price * qty)`，不接收 `note`、`packs` 或优惠抵扣。目前前端在 `checkout.js` 按商品原价汇总发送 `amount` 以满足合约校验。

---

## 4. 本地验证记录（最终修改后实测）

- `node scripts/check-main-size.js`：通过，输出 `1999654 main package source bytes`（低于 2,000,000 字节上限）。
- `node --test --test-isolation=none backend/server.test.js`：8 通过，0 失败。
- `node --check` 检查所有新建与修改的 `.js` 文件（`demo/utils/*.js`、`demo/*/index.js`、`pages/orders/orders.js`、`pages/order-detail/order-detail.js`、`pages/checkout/checkout.js`）：全部通过。
- JSON 解析校验（`app.json` 及所有新增/修改页面 `.json`）：全部通过。
- 针对修改文件的 `scripts/smoke.js` 关键断言（`pages/orders/orders.js` TabBar 选中态、`pages/orders/orders.wxml` 零 `<button>`、`pages/checkout/checkout.js` 支付锁顺序、`app.json` `style: "v2"` 与 5 个 Tab）：全部通过。（注：完整 `scripts/smoke.js` 在未修改的 `pages/profile/profile.wxml` 第 365 行仍有原有已知断言失败，未动原文件。）
- 未执行微信开发者工具真机/模拟器界面渲染测试与 `127.0.0.1:4040` 实时端到端联调点击测试（需在微信开发者工具中人工走查）。
