"use strict";
// Offline fixture. No order or account lookup.
const { render } = require("../printer");
const { loadCatalog } = require("../../mock/lib/catalog");
const catalog = loadCatalog();
const shops = ["sku_hot_a_800", "sku_hot_b_800", "shop-noodles::普通桶"].map((skuId, i) => {
  const { name, merchantId } = catalog.byId.get(skuId);
  return { merchantId, merchantOrderId: "mo_demo_00" + (i + 1), pickupCode: "P700" + i,
    skuId, name, quantity: i + 1, noodleServiceQty: i === 2 ? 2 : 0, remark: ["少辣", "分开打包", ""][i] };
});
const cards = [0, 1, 2, 0].map((index, i) => {
  const group = index === 2 ? shops.slice(2) : shops.slice(0, 2);
  const view = { orderId: index === 2 ? "demo_conv" : "demo_cross",
    merchantOrders: group, items: group, createdAt: "2026-12-26T11:30:00Z" };
  const job = { ...shops[index], orderId: view.orderId, jobId: "demo_batch_0" + (i + 1),
    acceptedAt: index === 1 ? "2026-12-26T11:31:10Z" : "2026-12-26T11:30:12Z",
    printedAt: ["11:30:13", "11:31:11", "11:30:14", "11:35:12"][i].replace(/^/, "2026-12-26T") + "Z",
    copy: i === 3 };
  const lines = render(job, view).split("\n").map(s => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;"));
  return '<article><h2>' + ["跨店 A · 自动", "跨店 B · 手动", "小卖部 · 拣货", "跨店 A · 授权补打"][i] +
    '</h2><section>' + lines.map((line, n) => '<div class="l' + n + '">' + line + '</div>').join("") + '</section></article>';
});
console.log(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>H404 · 模拟厨房小票</title>
<style>
body{background:#efeee9;color:#202625;margin:4vw auto;padding:0 4vw;max-width:1340px;font:16px system-ui}
h1{margin-bottom:.2em}p{color:#565c58}main{display:grid;gap:20px;grid-template-columns:repeat(auto-fit,minmax(min(100%,285px),1fr))}
h2{font-size:16px;color:#536458}section{background:white;padding:22px;box-shadow:0 3px 12px #2221;font:14px/1.8 monospace;overflow-wrap:anywhere;white-space:pre-wrap}
.l0,.l1,.l2,.l3{text-align:center;font-weight:bold}.l3{font-size:26px}.l6{font-size:17px;font-weight:bold}
article:last-child .l1{background:#301e1c;color:#fff}
@media print{section{box-shadow:none}article{break-inside:avoid}article:last-child .l1{color:black;border:2px solid}}
</style><h1>H404 · 厨房小票</h1><p>离线样张 · 虚拟订单与时间 · A、B 为同一主单的两张子单 · 未连接设备</p>
<main>${cards.join("")}</main></html>`);
