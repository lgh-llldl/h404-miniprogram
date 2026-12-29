const assert = require("assert");
const { categories, findFood, packagingOptions, foodImage } = require("../data/menu");
const { calcTotal, calcCount, upsert, changeQty, qtyOf } = require("../utils/cart");
const { money, maskPhone } = require("../utils/format");
const { hash } = require("../utils/qrdraw");

assert.ok(categories.length >= 4);
assert.strictEqual(findFood("bucket-4").price, 39.9);
assert.ok(findFood("wedges"));
assert.ok(findFood("drink-tea"));
assert.ok(packagingOptions.some((p) => p.id === "face"));
assert.ok(foodImage("bucket-4").includes("bucket-4"));

let cart = [];
cart = upsert(cart, { id: "bucket-4", name: "崩溃四人桶", price: 39.9, num: 1 });
cart = upsert(cart, { id: "bucket-4", name: "崩溃四人桶", price: 39.9, num: 1 });
assert.strictEqual(calcCount(cart), 2);
assert.strictEqual(calcTotal(cart), 79.8);
cart = changeQty(cart, "bucket-4", -1);
assert.strictEqual(qtyOf(cart, "bucket-4"), 1);
assert.strictEqual(money(39.9), "39.90");
assert.strictEqual(maskPhone("13812345678"), "138****5678");
assert.strictEqual(hash("H404|B1"), hash("H404|B1"));
assert.notStrictEqual(hash("H404|B1"), hash("H404|B2"));
const { dorms } = require("../data/dorms");
assert.strictEqual(dorms.length, 4);
const coupons = require("../data/coupons");
assert.ok(coupons.COUPONS.length >= 4);
assert.strictEqual(coupons.claimedCount(), 0);
assert.strictEqual(coupons.claimedCount({}), 0);
assert.strictEqual(coupons.claimedCount({ c1: true, c2: true, c3: true }), 3);
assert.strictEqual(coupons.claimedCount({ c2: true, missing: true }), 1);
assert.strictEqual(coupons.getSelected(), null);
assert.strictEqual(coupons.getSelected("c2").off, 2);
assert.strictEqual(coupons.couponLabel(null), "暂未选券");
assert.strictEqual(coupons.couponLabel(coupons.getSelected("c2")), "新客独行盒减 2 元 -¥2");
assert.strictEqual(coupons.couponLabel(coupons.getSelected("c1")), "崩溃星期三 · 四人桶券");
const taste=require("../utils/taste");
assert.ok(taste.line.includes("当面交"));
const fs=require("fs");
assert.ok(fs.existsSync(require("path").join(__dirname,"../components/cart-drawer/cart-drawer.js")));
assert.ok(fs.existsSync(require("path").join(__dirname,"../components/pack-bar/pack-bar.js")));
assert.ok(fs.existsSync(require("path").join(__dirname,"../components/announce/announce.js")));
assert.ok(fs.existsSync(require("path").join(__dirname,"../utils/hours.js")));
assert.ok(fs.existsSync(require("path").join(__dirname,"../utils/demo.js")));
const hours=require("../utils/hours");
assert.strictEqual(typeof hours.isOpen, "function");
assert.ok(hours.statusText(12).includes("营业")||hours.statusText(12).includes("专送"));
assert.ok(fs.existsSync(require("path").join(__dirname,"../pages/packaging/packaging.js")));
const tips=require("../data/tips");
assert.ok(tips.dormTips.length>=3);
assert.ok(tips.randomTip().length>2);
const faq=require("../data/faq");
assert.ok(faq.buildFaqs().length>=6);
assert.strictEqual(hours.isOpen(9), false);
assert.strictEqual(hours.isOpen(10), true);
assert.strictEqual(hours.isOpen(0), true);
assert.strictEqual(hours.isOpen(1), false);
assert.ok(hours.statusText(9).includes("已打烊"));
assert.ok(hours.statusText(9).includes("10:00"));
const closed = hours.closedNotice(3);
assert.strictEqual(closed.open, false);
assert.ok(closed.content.includes("看菜单"));
assert.strictEqual(hours.closedNotice(12).open, true);
const guide = hours.emptyCartGuide(false);
assert.ok(guide.title.includes("打烊"));
assert.ok(guide.lines.length >= 2);
assert.ok(!hours.emptyCartGuide(true).title.includes("打烊"));
const place = require("../utils/place");
assert.strictEqual(place.previewPlace("1号楼", "312", "上铺A"), "1号楼 312室 上铺A");
assert.strictEqual(place.previewPlace("1号楼", "", "上铺A"), "");
assert.strictEqual(place.missingField("", "上铺A", "13800138000"), "先填寝室号，如 312");
assert.strictEqual(place.missingField("3a", "上铺A", "13800138000"), "寝室号用 3 到 4 位数字");
assert.strictEqual(place.missingField("312", "", "13800138000").indexOf("床位") >= 0, true);
assert.strictEqual(place.missingField("312", "1", "123"), "手机号要 11 位，骑手核对用");
assert.strictEqual(place.missingField("312", "1", "13800138000"), "");
assert.deepStrictEqual(place.BED_PRESETS, ["1","2","3","4"]);
assert.strictEqual(place.missingField("312","上铺A","13800138000"),"请选择床位");
const status = require("../utils/orderStatus");
assert.strictEqual(status.statusPhrase("picked"), "骑手已取，在路上");
assert.strictEqual(status.statusPhrase("delivered"), "已交到床位");
assert.strictEqual(status.statusTag("delivered"), "done");
assert.strictEqual(status.statusPhrase("mystery", "自定义"), "自定义");
assert.strictEqual(status.emptyListCopy("active", 2).title, "没有进行中的单");
assert.strictEqual(status.emptyListCopy("all", 0).title, "还没有订单");
assert.strictEqual(status.progressSteps("paid")[0].label, "已付款，等出餐");
assert.strictEqual(status.progressSteps("paid")[0].on, true);
assert.strictEqual(status.progressSteps("paid")[2].on, false);
assert.strictEqual(status.nextStatus("picked"), "building");
assert.strictEqual(status.nextStatus("delivered"), "");
assert.ok(status.progressHint("building").indexOf("下一步") >= 0);
assert.strictEqual(status.progressHint("delivered"), "已经交到床位");
assert.strictEqual(status.missingOrderCopy().title, "找不到这张单");
const { fitToast } = require("../utils/toast");
assert.strictEqual(fitToast("已加入袋子里了呀", "success").length <= 7, true);
assert.strictEqual(fitToast("已加入", "success"), "已加入");
assert.ok(fitToast("请先说明少了什么东西才行", "none").length <= 24);
const nav = require("../utils/nav");
assert.strictEqual(nav.menuUrl(), "/pages/menu/menu");
assert.strictEqual(nav.menuUrl("wed"), "/pages/menu/menu?cat=wed");
assert.strictEqual(nav.goodsUrl("night-fix"), "/pages/goods/goods?id=night-fix");
assert.strictEqual(nav.goodsUrl(""), "/pages/menu/menu");
assert.strictEqual(nav.cartUrl(), "/pages/cart/cart");
assert.strictEqual(nav.menuBackDelta(["pages/index/index", "pages/menu/menu", "pages/cart/cart"]), 1);
assert.strictEqual(nav.menuBackDelta(["pages/index/index", "pages/cart/cart"]), 0);
assert.strictEqual(nav.menuBackDelta(["pages/menu/menu"]), 0);
const bed = require("../utils/bedCode");
assert.strictEqual(bed.bedPlace(null), "");
assert.strictEqual(bed.bedPlace({ dorm: "1号楼", room: "312", bed: "" }), "");
assert.strictEqual(bed.bedPlace({ dorm: "1号楼", room: "312", bed: "上铺A" }), "1号楼 312室 上铺A");
const bedUnbound = bed.bedCodeView(null, "");
assert.strictEqual(bedUnbound.bound, false);
assert.ok(bedUnbound.title.indexOf("绑定") >= 0);
assert.ok(bedUnbound.steps.length >= 4);
const bedBound = bed.bedCodeView({ dorm: "1号楼", room: "312", bed: "上铺A" }, "13800138000");
assert.strictEqual(bedBound.bound, true);
assert.strictEqual(bedBound.phoneText, "手机 138****8000");
assert.ok(bedBound.phoneText.indexOf("13800138000") < 0);
const copied = bed.copyText("B12345678", bedBound.place);
assert.ok(copied.indexOf("B12345678") >= 0);
assert.ok(copied.indexOf("当面交不进柜") >= 0);
assert.ok(copied.indexOf("13800138000") < 0);
assert.ok(!/肯德基|KFC|kfc/.test(bedUnbound.sub + bedBound.title + copied));
["厨房打烊了", guide.title, status.statusPhrase("building")].forEach((s) => {
  assert.ok(!/肯德基|KFC|kfc/.test(s));
});
const lottery = require("../utils/lottery");
const handoff = require("../utils/handoff");
assert.strictEqual(lottery.dayKey(new Date(2026, 11, 8)), "2026-12-08");
assert.strictEqual(lottery.alreadyDrawn({ day: "2026-12-08" }, "2026-12-08"), true);
assert.strictEqual(lottery.alreadyDrawn({ day: "2026-12-07" }, "2026-12-08"), false);
assert.strictEqual(lottery.alreadyDrawn(null, "2026-12-08"), false);
assert.strictEqual(lottery.drawPrize(0).id, "bucket");
assert.ok(lottery.drawPrize(0.5).text.length > 4);
assert.ok(lottery.lotteryHint(true).includes("星期三"));
assert.ok(lottery.lotteryHint(false).includes("1 次"));
assert.strictEqual(handoff.captainMissing("", "13800138000"), "写下寝室和床位，如 312 · 1床");
assert.strictEqual(handoff.captainMissing("312 · 上铺A", "12"), "手机号要 11 位，班长联系用");
assert.strictEqual(handoff.captainMissing("312 · 上铺A", "13800138000"), "");
assert.ok(handoff.STUDENT_STEPS.length >= 4);
assert.ok(handoff.CAPTAIN_DUTIES.length >= 3);
assert.strictEqual(coupons.walletState([]).kind, "none");
assert.strictEqual(coupons.walletState([{ claimed: false, selected: false }]).kind, "unclaimed");
assert.strictEqual(coupons.walletState([{ claimed: true, selected: false }]).title, "已领 1 张");
assert.strictEqual(coupons.walletState([{ claimed: true, selected: true, title: "新客券" }]).kind, "selected");
assert.strictEqual(coupons.walletState([{ claimed: true, selected: false }]).left, 0);
assert.strictEqual(coupons.walletState([{ claimed: false, selected: false }, { claimed: true, selected: false }]).left, 1);
[lottery.drawPrize(0).text, handoff.STUDENT_STEPS.join(""), coupons.walletState([]).title].forEach((s) => {
  assert.ok(!/肯德基|KFC|kfc/.test(s));
});
const { profileCopy } = require("../utils/profile");
const { describeGoods } = require("../utils/goodsState");
const { faqByQuestion } = require("../data/faq");
const unbound = profileCopy({ orderCount: 0, couponCount: 0, ticketCount: 0, address: null });
assert.strictEqual(unbound.empty.show, true);
assert.ok(unbound.empty.sub.indexOf("卡包") >= 0);
assert.strictEqual(profileCopy({ orderCount: 1, couponCount: 0, ticketCount: 0, address: null }).empty.show, false);
assert.strictEqual(unbound.bedText, "还没绑定床位");
assert.ok(unbound.couponHint.includes("还没领券"));
assert.ok(unbound.ticketHint.includes("还没有"));
const bound = profileCopy({
  orderCount: 2,
  couponCount: 1,
  ticketCount: 0,
  address: { dorm: "2号楼", room: " 405 ", bed: "下铺B" }
});
assert.strictEqual(bound.bedText, "2号楼 405室 下铺B");
assert.ok(bound.bedHint.includes("出示"));
assert.ok(bound.couponHint.includes("已领 1 张"));
assert.strictEqual(describeGoods(null).ok, false);
assert.ok(describeGoods(null).title.includes("不在菜单"));
assert.strictEqual(describeGoods({ id: "solo", name: "独行盒", price: 10.99 }).ok, true);
assert.strictEqual(describeGoods({ id: "solo", name: "独行盒", price: 10.99 }).priceText, "10.99");
const couponFaq = faqByQuestion("券怎么用？");
const bedFaq = faqByQuestion("床位码给谁看？");
assert.ok(couponFaq && couponFaq.a.includes("不会自动扣款"));
assert.ok(bedFaq && bedFaq.a.includes("当面交"));
assert.strictEqual(faqByQuestion("不存在的问题"), null);
[unbound.bedHint, describeGoods(null).sub, couponFaq.a, bedFaq.a].forEach((s) => {
  assert.ok(!/肯德基|KFC|kfc/.test(s));
});
const remark = require("../utils/remark");
const { shareCard } = require("../utils/share");
let noted = remark.applyPreset("", taste.delivery);
assert.strictEqual(noted.note, taste.delivery);
assert.strictEqual(noted.added, true);
noted = remark.applyPreset(noted.note, "不要辣");
assert.ok(noted.note.indexOf("不要辣") > 0);
assert.strictEqual(remark.presetOn(noted.note, "不要辣"), true);
noted = remark.applyPreset(noted.note, "不要辣");
assert.strictEqual(remark.presetOn(noted.note, "不要辣"), false);
const packed = "一二三四五六七八九十".repeat(5);
const overflow = remark.applyPreset(packed, "不要辣", 50);
assert.strictEqual(overflow.full, true);
assert.strictEqual(overflow.note, packed);
assert.strictEqual(remark.readNoteQuery("%E4%B8%8D%E8%A6%81%E8%BE%A3"), "不要辣");
assert.strictEqual(remark.readNoteQuery("%"), "%");
assert.ok(remark.decoratePresets(taste.delivery).some((p) => p.on && p.text === taste.delivery));
assert.strictEqual(shareCard("missing-scene").path, "/pages/index/index");
assert.ok(shareCard("missing-scene").title.indexOf("H404") === 0);
assert.ok(shareCard("goods", {}).path.indexOf("/pages/menu/menu") === 0);
assert.ok(shareCard("goods", { id: "solo", name: "独行盒" }).path.indexOf("solo") > 0);
assert.ok(shareCard("bed", {}).title.indexOf("床位码") > 0);
assert.ok(shareCard("bed", { place: "1号楼 312室 上铺A" }).title.indexOf("312") > 0);
assert.ok(shareCard("home").title.length <= 40);
["home", "help", "packaging", "captain", "play", "bed", "goods"].forEach((scene) => {
  const card = shareCard(scene, { id: "solo", name: "独行盒", place: "1号楼 312室 上铺" });
  assert.ok(card.path.charAt(0) === "/");
  assert.ok(!/肯德基|KFC|kfc/.test(card.title));
});
assert.strictEqual(tips.tipAt(0), tips.dormTips[0]);
assert.strictEqual(tips.tipAt(tips.dormTips.length), tips.dormTips[0]);
assert.ok(tips.dormTips.indexOf(tips.randomTip()) >= 0);
assert.ok(tips.dormTips.join("").indexOf("亲手拿到") >= 0);
const gate = require("../utils/checkoutReady");
const pack = require("../data/packCopy");
assert.strictEqual(gate.checkoutReady({ count: 0, hasAddress: true, open: true }).kind, "empty");
assert.strictEqual(gate.checkoutReady({ count: 2, hasAddress: false, open: true }).kind, "needBed");
assert.strictEqual(gate.checkoutReady({ count: 2, hasAddress: true, open: false }).kind, "closed");
assert.strictEqual(gate.checkoutReady({ count: 1, hasAddress: true, open: true }).kind, "ready");
const lines = gate.confirmLines({ place: "1号楼 312室 上铺A", count: 2, payText: "39.90" });
assert.strictEqual(lines[0], "1号楼 312室 上铺A");
assert.ok(lines[1].indexOf("2 件") === 0);
assert.ok(lines[2].indexOf("不会扣真钱") >= 0);
assert.ok(pack.packBlurb("盒盖封口贴").indexOf("再点一单") >= 0);
assert.ok(pack.packBlurb("当面交 · 不进柜").indexOf("不要挂门把手") >= 0);
const doorFaq = faqByQuestion("为什么不进柜？");
assert.ok(doorFaq.a.indexOf("不要挂门把手") >= 0);
[gate.checkoutReady({ count: 0 }).title, pack.PACK_ITEMS.map((item) => item.d).join(""), doorFaq.a].forEach((s) => {
  assert.ok(!/肯德基|KFC|kfc|UGC/.test(s));
});
const homeDir = require("path").join(__dirname, "../pages/index");
const homeWxml = fs.readFileSync(require("path").join(homeDir, "index.wxml"), "utf8");
const homeWxss = fs.readFileSync(require("path").join(homeDir, "index.wxss"), "utf8");
const homeJs = fs.readFileSync(require("path").join(homeDir, "index.js"), "utf8");
const homeBlob = homeWxml + "\n" + homeWxss + "\n" + homeJs;
assert.ok(!/肯德基|KFC|kfc|Colonel|桑德斯|肯悦|肯律/.test(homeBlob));
assert.ok(homeWxml.indexOf("热食直达") > 0);
assert.ok(homeWxml.indexOf("当面交") > 0);
assert.ok(homeWxml.indexOf("床位码") > 0);
assert.ok(homeWxml.indexOf("小卖部") > 0);
assert.ok(!homeWxml.includes("产品广告"));
assert.ok(homeWxml.indexOf("群聊") > 0);
assert.ok(homeWxml.includes('catchtap="goMember">床位码'));
assert.ok(homeWxml.includes('catchtap="showRechargeOptions">充值'));
const sections = ["hero", "promo", "fulfill", "features", "member"];
const offsets = sections.map((name) => homeWxml.indexOf('<view class="' + name + '"'));
offsets.forEach((start, i) => {
  assert.ok(start >= 0 && (!i || start > offsets[i - 1]), "home section order: " + sections[i]);
});
const promo = homeWxml.slice(offsets[1], offsets[2]);
const promoTag = promo.match(/<view class="promo-slide"[^>]*>/)[0];
assert.strictEqual((homeWxml.match(/class="promo"/g) || []).length, 1);
assert.ok(!/hero-bg|\/assets\/home\/ico-/.test(homeBlob));
const bg = require("../data/homeBackground");
assert.strictEqual(bg.cardSrc, "/assets/home/promo-food.jpg");
assert.strictEqual(bg.popSrc, "/assets/home/promo-chicken-pop.png");
assert.ok(homeJs.includes('require("../../data/homeBackground")'));
const photoLayers = promo.slice(promo.indexOf(promoTag) + promoTag.length, promo.indexOf('</view>'));
assert.match(photoLayers, /^\s*<image class="promo-photo"[^>]*\/>\s*$/);
assert.ok(photoLayers.includes('class="promo-photo" src="{{slide.cardSrc}}" mode="aspectFill"'));
assert.match(photoLayers, /lazy-load="{{false}}" bindload="onPromoLoad"/);
assert.match(promo, /<\/swiper>\s*<\/view>\s*<image class="chicken-pop" wx:if="{{promo.popSrc}}" src="{{promo.popSrc}}"[^>]*\/>\s*<\/view>\s*$/,
  "legacy cutout remains a sibling of the clipped carousel");

function homeRule(selector) {
  const pattern = new RegExp("^\s*" + selector.replace(/\./g, "\\.") + "\\s*\\{([^}]*)\\}", "gm");
  const rules = Array.from(homeWxss.matchAll(pattern), (m) => m[1]);
  assert.ok(rules.length, selector);
  return rules.join("\n");
}
const outer = homeRule(".promo");
assert.match(outer, /position:\s*relative/);
assert.match(outer, /overflow:\s*visible/);
assert.doesNotMatch(outer, /overflow(?:-[xy])?:\s*(hidden|clip|auto|scroll)/);
const clip = homeRule(".promo-clip");
assert.doesNotMatch(clip, /overflow(?:-[xy])?:\s*(visible|auto|scroll)/);
assert.match(clip, /overflow:\s*hidden/);
assert.match(clip, /linear-gradient\([^)]*#6D3315[^)]*#B76931/i);
const pop = homeRule(".chicken-pop");
assert.match(pop, /position:\s*absolute/);
assert.match(pop, /top:\s*-49rpx/);
assert.match(pop, /pointer-events:\s*none/);
const rootOpen = homeWxml.slice(0, homeWxml.indexOf(">") + 1);
assert.ok(/^<view\s+class="page"/.test(homeWxml.trim()), "page root is a view");
assert.ok(/class="page"/.test(rootOpen));
assert.ok(!/scroll-x/.test(rootOpen), "page root is not a horizontal rail");
assert.ok(!/<swiper/.test(rootOpen), "page root is not a swiper");
assert.ok(!/<scroll-view/.test(rootOpen), "page root is not a scroll-view");
assert.ok(!/ui-hero/.test(rootOpen), "page root is not ui-hero");
assert.match(promo, /^<view class="promo">\s*<view class="promo-clip">\s*<swiper class="promo-carousel"[^>]*>\s*<swiper-item wx:for="{{slides}}" wx:for-item="slide" wx:key="key">\s*<view class="promo-slide"/);
const lowerAd = homeWxml.slice(homeWxml.indexOf('<view class="v2-ad"'),homeWxml.indexOf('<view class="member"'));
for (const section of [promo, lowerAd]) assert.deepStrictEqual(section.match(/<\/?swiper(?:-item)?(?=[\s>])/g), ["<swiper", "<swiper-item", "</swiper-item", "</swiper"]);
assert.doesNotMatch(homeWxml.replace(promo, "").replace(lowerAd, ""), /<\/?swiper\b/);
assert.doesNotMatch(promo, /v2-(character|stage|hands|ad)|class="(?:entry|feature|member)"/);
assert.match(promo, /current="{{promoIndex}}" duration="{{transitionMs}}"/);
assert.match(promo, /easing-function="easeInOutCubic" indicator-dots="{{false}}" circular="{{true}}" autoplay="{{false}}"/);
assert.match(promo, /bindchange="onPromoChange" bindanimationfinish="onPromoFinish"/);
assert.match(promo, /bindtouchstart="onPromoTouchStart" bindtouchend="onPromoTouchEnd" bindtouchcancel="onPromoTouchEnd"/);
assert.match(outer, /width:\s*706rpx/);
assert.match(clip, /height:\s*226rpx/);
assert.match(clip, /border-radius:\s*36rpx/);
assert.doesNotMatch(homeWxml, /scroll-x|<movable-view\b/);
assert.doesNotMatch(homeWxml, /(?:bind|catch):?touchmove\s*=/);
for (const selector of ["page", ".page"]) {
  const rule = homeRule(selector);
  assert.match(rule, /width:\s*100%/);
  assert.match(rule, /overflow-x:\s*hidden/);
  assert.match(rule, /touch-action:\s*pan-y/);
}
assert.ok(!/<scroll-view[^>]*class="page"/.test(homeWxml));
assert.ok(!/overflow-x:\s*(auto|scroll)/.test(homeWxss));
assert.ok(!/\.page\s*\{[^}]*translateX/.test(homeWxss));
assert.ok(/overflow-x:\s*hidden/.test(homeWxss));
assert.ok(/touch-action:\s*pan-y/.test(homeWxss));
assert.ok(homeWxml.includes('class="hero-steam"'));
assert.match(homeRule(".hero-steam"), /radial-gradient\([\s\S]*radial-gradient\(/);
assert.match(homeRule(".hero-steam"), /filter:\s*blur\(/);
assert.match(homeWxss, /\.open \.arrow\s*\{[^}]*animation:\s*approach/);
assert.ok(/@keyframes\s+approach/.test(homeWxss));
assert.ok(homeJs.indexOf("selected: 0") > 0);
assert.ok(homeJs.indexOf('toMenu("wed")') > 0);
assert.ok(homeJs.indexOf('toMenu("combo")') > 0);

const path = require("path");
const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const appJson = JSON.parse(read("app.json"));
assert.strictEqual(appJson.style, "v2");
assert.strictEqual(appJson.tabBar.custom, true);
assert.deepStrictEqual(appJson.tabBar.list.map((item) => item.pagePath), [
  "pages/index/index",
  "pages/inbox/index",
  "pages/play/play",
  "pages/orders/orders",
  "pages/profile/profile"
]);
[
  ["pages/index/index.js", "selected: 0"],
  ["pages/inbox/page.js", "selected: 1"],
  ["pages/play/play.js", "selected: 2"],
  ["pages/orders/orders.js", "selected: 3"],
  ["pages/profile/profile.js", "selected: 4"]
].forEach(([rel, needle]) => {
  const src = read(rel);
  assert.ok(src.includes("this.getTabBar().setData"), rel);
  assert.ok(src.includes(needle), rel);
});
const tabWxml = read("custom-tab-bar/index.wxml");
["/pages/index/index", "/pages/inbox/index", "/pages/play/play", "/pages/orders/orders", "/pages/profile/profile"].forEach((p) => {
  assert.ok(tabWxml.includes(p), p);
});
assert.ok(tabWxml.includes("switchTab"));
const tabLabels = ["首页", "信息", "抽奖", "订单", "我的"];
assert.deepStrictEqual(appJson.tabBar.list.map(t => t.text), tabLabels);
assert.deepStrictEqual([...tabWxml.matchAll(/class="label">([^<]+)/g)].map(m => m[1]), tabLabels);
assert.ok(tabWxml.includes('class="icon house"'));
const tabCss = read("custom-tab-bar/index.wxss");
assert.match(tabCss, /\.house \{ -webkit-mask-image: url\("data:image\/png;base64,/);
assert.match(tabCss, /\.i1 \{ -webkit-mask-image: url\("data:image\/png;base64,/);
assert.ok(tabWxml.includes('/assets/home/v2/gift.png'));

assert.ok(appJson.subPackages.some(pkg=>pkg.root==="pages/forum" && pkg.pages.includes("forum")));
const forum = read("pages/forum/forum.js");
assert.ok(forum.includes("论坛即将开放"));
assert.ok(read("pages/forum/forum.wxml").includes('bindtap="comingSoon"'));
assert.ok(forum.includes("夜宵搭子") && forum.includes("宿舍搭子"));
assert.ok(read("pages/play/play.wxml").includes('bindtap="drawLot"'));
const surfaces = [
  "pages/play/play.wxml",
  "pages/member/member.wxml",
  "pages/orders/orders.wxml",
  "pages/profile/profile.wxml",
  "custom-tab-bar/index.wxml",
  "styles/food-tab.wxss"
];
surfaces.forEach((rel) => {
  assert.ok(!/肯德基|KFC|kfc/.test(read(rel)), rel);
});
assert.strictEqual((read("pages/member/member.wxml").match(/<button/g) || []).length, 1);
assert.ok(read("pages/member/member.wxml").includes('open-type="share"'));
["pages/play/play.wxml", "pages/orders/orders.wxml", "custom-tab-bar/index.wxml"].forEach((rel) => {
  assert.strictEqual((read(rel).match(/<button/g) || []).length, 0, rel);
});
const profileMarkup = read("pages/profile/profile.wxml");
assert.strictEqual((profileMarkup.match(/<button/g) || []).length, 0);
assert.ok(profileMarkup.includes('bindtap="goSupport"'));
const theme = require("../utils/theme");
const tokenWxss = fs.readFileSync(require("path").join(__dirname, "../styles/tokens.wxss"), "utf8");
const patternWxss = fs.readFileSync(require("path").join(__dirname, "../styles/patterns.wxss"), "utf8");
const appWxss = fs.readFileSync(require("path").join(__dirname, "../app.wxss"), "utf8");
Object.keys(theme.cssVars).forEach((name) => {
  assert.ok(tokenWxss.indexOf(theme.cssDecl(name)) >= 0, theme.cssDecl(name));
});
["--h404-red: #e10613;", "--h404-cream: #fff6f2;", "--h404-promo: #2a1214;", "--h404-blush: #ffe4dc;", "--h404-promo-ink: #fff6f1;"].forEach((line) => {
  assert.ok(tokenWxss.indexOf(line) >= 0, line);
});
theme.BLOCKED_HEX.forEach((hex) => {
  assert.ok(tokenWxss.toUpperCase().indexOf(hex) < 0, hex);
  assert.ok(theme.themeBlob().toUpperCase().indexOf(hex) < 0, hex);
});
assert.ok(!theme.BANNED.test(theme.themeBlob()));
assert.ok(appWxss.indexOf("styles/tokens.wxss") >= 0);
assert.ok(appWxss.indexOf(".btn-order") >= 0);
assert.ok(appWxss.indexOf(".promo-dark") >= 0);
const slots = theme.homeSlots();
assert.strictEqual(slots.swipe, false);
["热食直达","小卖部","床位码"].forEach((label) => assert.ok(homeWxml.indexOf(label) > 0, label));
["群聊","会员","消息","星期三"].forEach((label) => assert.ok(homeWxml.indexOf(label) > 0, label));
assert.strictEqual(slots.promoKicker, "本周推荐");
assert.strictEqual(slots.promoTitle, "酱香脆脆鸡");
assert.ok(!promo.includes('<view class="promo-label">' + slots.promoKicker + '</view>'));
assert.strictEqual(bg.original.title, slots.promoTitle);
assert.strictEqual(bg.original.cardSrc, bg.cardSrc);
assert.strictEqual(bg.original.popSrc, bg.popSrc);
assert.strictEqual(bg.original.foodId, "nuggets");
assert.ok(!promo.includes('<view class="promo-title">{{slide.title}}</view>'));
assert.ok(promoTag.includes('data-index="{{index}}" bindtap="openPromo"'));
assert.ok(!promo.includes('class="open" wx:if="{{slide.targetName}}"'));
require("./home-v2")({ bg, homeJs, homeWxml, homeRule, homeDir });
assert.ok(homeJs.includes(slots.member) && homeWxml.includes("{{memberTitle}}"));
assert.deepStrictEqual(slots.motion, ["approach"]);
assert.ok(homeWxml.indexOf("ui-hero") === -1 || homeWxml.indexOf("ui-hero") > homeWxml.indexOf("class=\"page\""));
assert.strictEqual(theme.colors.red, "#e10613");
assert.strictEqual(theme.colors.cream, "#fff6f2");
assert.strictEqual(theme.colors.promo, "#2a1214");
assert.strictEqual(theme.colors.gold, "#f0b429");
assert.strictEqual(theme.gradientCss("missing"), theme.cssVars["grad-night"]);
assert.strictEqual(theme.decorAt(0).id, "lantern");
theme.patterns.forEach((pattern) => {
  pattern.classes.forEach((cls) => assert.ok(patternWxss.indexOf("." + cls) >= 0, cls));
});
theme.decors.forEach((decor) => {
  const svgPath = require("path").join(__dirname, "../assets/decor", decor.id + ".svg");
  const svg = fs.readFileSync(svgPath, "utf8");
  assert.ok(svg.indexOf("<svg") >= 0);
  assert.ok(!theme.BANNED.test(svg + decor.note));
});
["ui-hero", "ui-chips", "ui-modes", "ui-features", "ui-member", "ui-promo", "ui-product", "hero-deco"].forEach((name) => {
  assert.ok(fs.existsSync(require("path").join(__dirname, "../components", name, name + ".wxml")), name);
});
// Clear the 132rpx home bar and the raised center button, including the safe area.
assert.match(homeRule(".page"), /padding-bottom:\s*calc\(180rpx \+ env\(safe-area-inset-bottom\)\)/);
assert.match(homeWxml, /bindtap="goWed">崩溃星期三<\/view>/);
assert.match(homeWxml, /bindtap="goWed"[^>]*>\s*<image class="wed-icon"[^>]+>\s*<text>星期三<\/text>/);
assert.ok(categories.some((c) => c.id === "wed" && c.foods.some((f) => f.id === "bucket-4")),
  "both Wednesday links lead to the menu with bucket-4");
assert.match(homeWxml, /data-id="night-fix" bindtap="goFood">夜修补给<\/view>/);
assert.ok(findFood("night-fix"));
const search = require("../utils/search");
let hist = [];
["四", "四人", "四人桶"].forEach((step) => {
  const view = search.filterCategories(categories, step);
  assert.ok(view.some((c) => c.foods.some((f) => f.id === "bucket-4")), step);
});
assert.deepStrictEqual(hist, []);
hist = search.rememberSearch(hist, "四人桶");
assert.deepStrictEqual(hist, ["四人桶"]);
hist = search.rememberSearch(hist, "四人桶");
assert.deepStrictEqual(hist, ["四人桶"]);
hist = search.rememberSearch(hist, "薯条");
assert.deepStrictEqual(hist, ["薯条", "四人桶"]);
assert.deepStrictEqual(search.rememberSearch(hist, "  "), hist);
assert.strictEqual(search.rememberSearch(["a", "b", "c", "d", "e", "f"], "g").length, 6);
assert.strictEqual(search.filterCategories(categories, "没有这道菜xyz").length, 0);
const menuPage = read("pages/menu/menu.js") + read("pages/menu/menu.wxml");
const { takeoutMenu } = require("../data/menu");
assert.deepStrictEqual(takeoutMenu[0].foods.map(f => [f.name, f.price]), [
  ["芝士火鸡面薯条盒", 16.9], ["纯素套餐", 9.9], ["潮汕肉卷盖饭", 13.9],
  ["什么都有炸鸡套餐", 33.9], ["猪脚饭", 15], ["双人拼饭", 28], ["盲盒套餐（卤味盲盒）", 9.9]
]);
assert.strictEqual(takeoutMenu[0].name, "爆款推荐");
for (const label of ["外卖", "崩溃星期三", "点击抢购", "去结算", "加购"]) assert.ok(menuPage.includes(label));
assert.ok(!/崩溃四人桶|对对盒|onSearch/.test(menuPage + JSON.stringify(takeoutMenu)));
for (const id of ["fries-l", "nuggets", "night-fix", "bucket-4"]) assert.strictEqual(findFood(id).id, id);
const { MAX_QTY, cloneLines } = require("../utils/cart");
let capped = upsert([], { id: "solo", name: "独行盒", price: 10.99, num: 200 });
assert.strictEqual(qtyOf(capped, "solo"), MAX_QTY);
capped = changeQty(capped, "solo", 1);
assert.strictEqual(qtyOf(capped, "solo"), MAX_QTY);
capped = changeQty(capped, "solo", NaN);
assert.strictEqual(qtyOf(capped, "solo"), MAX_QTY);
const poisoned = [{ id: "solo", cartKey: "solo", price: 10.99, num: NaN }];
assert.strictEqual(calcTotal(poisoned), 0);
assert.strictEqual(changeQty(poisoned, "solo", -1).length, 0);
const sourceLines = [{ id: "a", num: 1, packs: ["酱"] }];
const clonedLines = cloneLines(sourceLines);
clonedLines[0].num = 9;
clonedLines[0].packs.push("贴");
assert.strictEqual(sourceLines[0].num, 1);
assert.deepStrictEqual(sourceLines[0].packs, ["酱"]);
const bill = gate.settleBill(1.99, 2);
assert.strictEqual(bill.subtotal, "1.99");
assert.strictEqual(bill.couponOff, 1.99);
assert.strictEqual(bill.pay, "0.00");
assert.strictEqual(gate.settleBill(39.9, 2).pay, "37.90");
assert.strictEqual(gate.settleBill(39.9, 2).couponOff, 2);
assert.strictEqual(gate.settleBill(39.9, 0).pay, "39.90");
assert.strictEqual(gate.settleBill(19.9 * 3, 2).subtotal, "59.70");
assert.strictEqual(gate.settleBill(19.9 * 3, 2).pay, "57.70");
assert.strictEqual(gate.payGate({ locked: true, open: true, count: 2 }).reason, "locked");
assert.strictEqual(gate.payGate({ open: false, count: 2 }).reason, "closed");
assert.strictEqual(gate.payGate({ open: true, count: 0 }).reason, "empty");
assert.strictEqual(gate.payGate({ open: true, count: 1 }).ok, true);
const checkoutJs = read("pages/checkout/checkout.js");
const payAt = checkoutJs.indexOf("pay() {");
const lockAt = checkoutJs.indexOf("this._payLock = true", payAt);
const confirmAt = checkoutJs.indexOf("确认交到这张床", payAt);
assert.ok(lockAt > payAt && lockAt < confirmAt, "pay lock is set before the confirm dialog");
assert.ok(checkoutJs.includes("if (this._paid) return;"));
assert.strictEqual(place.previewPlace("1号楼", "312室", "上铺A"), "1号楼 312室 上铺A");
assert.strictEqual(place.previewPlace("1号楼", "312房间", "上铺A"), "1号楼 312室 上铺A");
assert.strictEqual(place.missingField("312房间", "1", "+86 138-0013-8000"), "");
assert.strictEqual(place.missingField("3a室", "上铺A", "13800138000"), "寝室号用 3 到 4 位数字");
assert.strictEqual(place.placeLine({ dorm: "1号楼", room: "312室", bed: "上铺A" }), "1号楼 312室 上铺A");
assert.strictEqual(nav.addressExit("checkout", "pages/checkout/checkout"), "back");
assert.strictEqual(nav.addressExit("checkout", "pages/menu/menu"), "redirect");
assert.strictEqual(nav.addressExit("", "pages/profile/profile"), "toast-back");
assert.strictEqual(handoff.captainMissing("312 · 上铺A", "+86 138-0013-8000"), "");
assert.strictEqual(bed.bedPlace({ dorm: "1号楼", room: "312室", bed: "上铺A" }), "1号楼 312室 上铺A");
const messyBed = profileCopy({
  orderCount: 1,
  couponCount: 0,
  ticketCount: 0,
  address: { dorm: "2号楼", room: "405室", bed: "下铺B" }
});
assert.strictEqual(messyBed.bedText, "2号楼 405室 下铺B");
assert.strictEqual(status.repeatTicket(
  { orderId: "H1", text: "少薯条", createdAt: 1000 },
  { orderId: "H1", text: "少薯条", createdAt: 2000 },
  2000
), true);
assert.strictEqual(status.repeatTicket(
  { orderId: "H1", text: "少薯条", createdAt: 1000 },
  { orderId: "H1", text: "少酱", createdAt: 1500 },
  1500
), false);
const reorder = require("../utils/reorder");
assert.strictEqual(reorder.reorderMode(0, 2), "replace");
assert.strictEqual(reorder.reorderMode(1, 2), "confirm");
assert.strictEqual(reorder.reorderMode(1, 0), "empty");
[
  search.rememberSearch(["四人桶"], "薯条").join(""),
  bill.pay,
  place.missingField("312房间", "1", "123")
].forEach((s) => {
  assert.ok(!/肯德基|KFC|kfc/.test(String(s)));
});
console.log("smoke ok");

const playView = read("pages/play/play.wxml");
assert.match(playView, /<prize-tree/);
assert.match(read("pages/help/tree.wxml"), /mode="widthFix"/);
assert.match(playView, /drawnToday \? 0 : 1/);
assert.doesNotMatch(playView, /doTask|goWed|toastJoin|tasks|dorms|steps|lotResult|四人桶|楼栋|福利群|骑手/);
assert.match(read("pages/play/play.js"), /doTask\(e\)[\s\S]*h404_tasks/);
assert.match(read("pages/play/play.js"), /goWed\(\).*cat=wed/);
assert.match(read("pages/play/play.js"), /if \(this.data.drawing\) return/);
