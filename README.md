# H404 微信小程序

宿舍床位专送。信息架构参考公开资料与开源点餐小程序（Undo101/KFC-miniprogram 购物车抽屉、tinypuppet/nxdc-milktea 点餐 IA 思路等），**不含**任何肯德基商标或官方素材。

## 打开

1. 微信开发者工具导入本目录
2. 本地预览可用已配置的 AppID；正式上线请换成 H404 自有 AppID
3. 底栏：首页 | 轻玩法 | 床位码 | 订单 | 我的

## 核心差异

- 唯一履约：宿舍床位 **当面交 · 不进柜**
- 包装：酱/薯条分装保脆、盒盖封口贴
- 周节奏：**崩溃星期三** 39.9 四人桶
- 点餐：左栏分类 + 分装半屏 + 底部「选好了」+ 购物车抽屉

## 页面

| 路径 | 作用 |
| --- | --- |
| pages/index | 首页战役板 |
| pages/menu | 点餐（抽屉购物车） |
| pages/cart | 购物车页 |
| pages/address | 楼栋·寝室·床位 |
| pages/checkout | 确认下单 |
| pages/orders | 订单 / 再来一单 |
| pages/order-detail | 配送进度 + 少餐退补 |
| pages/play | 轻玩法 / 周三抽签 |
| pages/member | 床位码 |
| pages/coupons | 卡券 |
| pages/profile | 我的 |
| pages/help | 常见问题 |
| pages/packaging | 履约与分装说明 |

SKU 见 `data/menu.js`。

## 近期

- PR #1 已合并：结算选券回跳、浅色餐图、床位码示意 QR。

## 组件

- `components/cart-drawer` 点餐购物车抽屉
- `components/pack-bar` 履约分装开关
- `components/qty` 数量步进
- `components/ui-hero` `ui-chips` `ui-modes` `ui-features` `ui-member` `ui-promo` `ui-product` 给其他页面复用的版式。首页仍是自定义导航的季节红布局。样式类在 `styles/patterns.wxss`，色板在 `styles/tokens.wxss` / `utils/theme.js`。角落装饰是原创几何（`components/hero-deco`，`assets/decor`），没有人物或字标。

## 工具

- `utils/taste.js` 履约文案
- `utils/hours.js` 营业时段
- `utils/demo.js` 内测种子数据

## 新增工具（履约/玩法）
- `utils/handoff.js` 当面交学生四步 / 楼长职责
- `utils/orderStatus.js` 订单学生可读状态
- `utils/place.js` 床位预览与寝室校验
- `utils/lottery.js` 每日抽签（不扣款）
- `utils/goodsState.js` 商品缺失态
- `utils/profile.js` 我的页文案拼装
- `data/tips.js` / `data/faq.js` 宿舍 tip 与 FAQ

## PR 说明
- PR #2（搜索/券/床位码）曾冲突后关闭；能力拆入后续已合并 PR。

## 本地同步
Windows 若 GitHub 不通，可用 box 打的 `h404-sync.tgz` + robocopy 更新 Desktop，再开 DevTools。
