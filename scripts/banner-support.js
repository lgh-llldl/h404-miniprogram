const assert = require("node:assert/strict");
const fs = require("node:fs");
require("./mock-mini").run(async ({ mount, routes, app }) => {
  wx.setNavigationBarTitle = () => {};
  wx.switchTab = options => { wx.navigateTo(options); options.complete?.(); };
  const home = mount("index");
  home.onShow();
  let showcase;
  global.Component = opts => { showcase = opts; };
  require("../components/h404-ad-showcase/index");
  const { slides, extra, motion, spotlight } = require("../components/h404-ad-showcase/ad-campaigns");
  const ad = { ...showcase.methods, data: { navigate: true }, _visible: true, triggerEvent() {} };
  const ids = new Set();
  function visit(dataset, food) {
    const event = { currentTarget: { dataset } };
    ad.open(event);
    ad.open(event);
    assert.equal(routes.length, 1);
    const [path, id] = routes.pop().split("?id=");
    assert.equal(path, "/pages/goods/goods");
    assert.equal(id, food.id);
    const page = mount("goods", { id });
    assert.equal(page.data.food.name, food.name);
    assert.equal(page.data.food.price, food.price);
    assert.equal(page.data.imageSrc, food.local);
    ids.add(id);
    showcase.pageLifetimes.hide.call(ad);
    ad.open(event);
    assert.equal(routes.length, 0);
    showcase.pageLifetimes.show.call(ad);
  }
  slides.forEach((slide, i) => slide.cards.forEach((card, column) =>
    visit({ slot: "card", slide: i, column }, card.food)));
  visit({ slot: "cta", slide: 1 }, slides[1].cards[2].food);
  for (const [slot, { food }] of Object.entries({ extra, motion, spotlight })) visit({ slot }, food);
  assert.equal(ids.size, 8);
  home.goStore();
  assert.equal(routes.pop(), "/pages/store/store");
  for (const item of require("../pages/store/catalog").foods)
    assert.equal(mount("store", { id: item.id }, "detail").data.product.id, item.id);
  home.hideAd();
  home.onShow();
  assert(!home.data.showCenterAd);
  console.log("PASS showcase details, double taps, hidden taps, store details and dismissal");
  home.onUnload();

  const markup = fs.readFileSync("pages/profile/profile.wxml","utf8");
  assert.match(markup,/bindtap="goSupport"[^>]*在线客服/);
  const profile = mount("profile");
  const client = require("../pages/inbox/client");
  const inbox = mount("inbox", {}, "index");
  for (const mode of ["offline","401","empty","mixed"]) {
    client.session = async () => {
      if (mode === "401") throw {statusCode:401};
      if (mode === "offline") throw Error();
      return {valid:()=>true,request:async path=>{
        assert(!path.includes("cursor="));
        return {items:path==="/messages"||mode==="empty"?[]:["support","runner","merchant"].map(peerRole=>({peerRole,threadId:peerRole,channel:"hot_food"}))};
      }};
    };
    inbox.startCursor="old";
    inbox.setData({query:"旧搜索",group:"runner"});
    profile.goSupport();
    assert.equal(routes.pop(),"/pages/inbox/index");
    await inbox.onShow();
    assert(!app.globalData.openSupport);
    assert.equal(inbox.data.group,"support");
    assert.equal(inbox.data.query,"");
    assert.equal(inbox.data.groups[0].name,"H404 官方客服");
    assert.deepEqual(inbox.data.groups[0].items.map(r=>r.peerRole),mode==="mixed"?["support"]:[]);
    assert.equal(!!inbox.data.error, ["offline","401"].includes(mode));
    console.log(mode, inbox.data.error || "ok");
    if (mode === "401") {
      client.session = async () => ({valid:()=>true,request:async()=>({items:[]})});
      await inbox.retryList();
      assert(!inbox.closed && !inbox.data.error);
      assert.equal(inbox.data.group, "support");
      console.log("401 → reauth → support ok");
    }
    inbox.onHide();
    inbox.invalidate();
  }
  inbox.onUnload();
});
