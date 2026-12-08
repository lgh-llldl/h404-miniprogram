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
- 点餐：左栏分类 + 热词/别名搜索 + 分装半屏 + 底部「选好了」+ 购物车抽屉
- 券：满 10 减 2、满 25 减 3、周三四人桶不改价、赠酱。条件不够就不减
- 床位码：三步核对，可调亮出示；分享给室友只带床位，不带手机号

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

SKU 见 `data/menu.js`。搜索别名（如「土豆条」「饮料」）写在餐品的 `keywords` 上。

## 自检

```bash
node scripts/smoke.js
```

## 近期

- PR #1 已合并：结算选券回跳、浅色餐图、床位码示意 QR。

## 组件

- `components/cart-drawer` 点餐购物车抽屉
- `components/pack-bar` 履约分装开关
- `components/qty` 数量步进

## 工具

- `utils/taste.js` 履约文案
- `utils/hours.js` 营业时段
- `utils/demo.js` 内测种子数据
