# H404 微信小程序基础框架

宿舍床位专送。信息架构对标公开资料中的「肯德基+」：首页主按钮进点餐、分类菜单、抽屉式购物车、订单、轻量卡券/我的；差异是只送到宿舍床位，无堂食/到店取。

## 打开方式

1. 安装微信开发者工具
2. 导入本目录（`/workspace/h404-miniprogram`）
3. AppID 可用测试号；`project.config.json` 里目前是 `touristappid`
4. Tab 图标路径已写在 `app.json`，请在 `assets/` 下放 81x81 px 的 png，或暂时去掉 iconPath 字段

## 页面

| 路径 | 作用 |
| --- | --- |
| pages/index | 首页：崩溃星期三 + 送到寝室 |
| pages/menu | 点餐：分类 + 加购 |
| pages/cart | 购物车抽屉页 |
| pages/address | 楼栋·寝室·床位 |
| pages/checkout | 确认下单 |
| pages/orders | 订单列表 / 再来一单 |
| pages/order-detail | 配送状态机 |
| pages/coupons | 卡券 |
| pages/profile | 我的 |

SKU mock 见 `data/menu.js`。命名均为建议名。

## 对标说明（公开资料）

首页大按钮 + 会员码/卡包/订单快捷；点餐左栏活动分类置顶；购物车「选好了」；订单「再来一单」。
H404 差异：床位地址、无堂食到店取、崩溃星期三、少 SKU、黑黄视觉（非肯德基红/商标）。

可点击 HTML 预览见仓库旁 `/workspace/h404-preview/`（预览 URL 写在 `/workspace/h404-preview-url.txt`）。

## IA 真源与限制（2026-12-08）

见 `/workspace/kfc-miniprogram-research.md`：
- 底栏五栏+中置码：2022-05 最后视觉确认，不宣称是 2026 现网文案
- 首页=战役开关板；点餐是独立 Tab / 从首页进入
- 宿舍条占「到店取|外送」位置；无假履约开关
- 禁止拷贝肯德基商标与截图进产品包
