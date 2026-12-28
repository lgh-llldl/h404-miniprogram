const assert = require("node:assert/strict");
const fs = require("node:fs");
require("./mock-mini").run(async ({ mount, routes, app }) => {
  wx.setNavigationBarTitle = () => {};
  wx.switchTab = options => { wx.navigateTo(options); options.complete?.(); };
  const home = mount("index");
  home.onShow();
  assert(home.data.adPlaying);
  for (const current of [1,2,3,0,3,2,1,0]) {
    home.onAdChange({ detail:{current,source:"touch"} });
    assert.equal(home.data.adIndex,current);
  }
  home.onHide();
  home.onAdChange({detail:{current:1}});
  assert(!home.data.adPlaying);
  home.onShow();
  assert(home.data.adPlaying && home.data.adIndex===1);
  console.log("PASS synthetic change events in both directions and hide/show");
  const adTap = {currentTarget:{dataset:{pair:1,row:1}}};
  home.onHide();
  home.openAd(adTap);
  assert.equal(routes.length,0);
  home.onShow();
  const navigate = wx.navigateTo;
  let failures = 0;
  wx.navigateTo = o=>{failures++;o.fail()};
  home.openAd(adTap);
  assert.equal(failures,1);
  wx.navigateTo = navigate;
  const ids = new Set();
  for (const [pair, slide] of home.data.ad.pairs.entries()) {
    home.onAdChange({detail:{current:pair,source:"autoplay"}});
    assert.equal(home.data.adIndex,pair);
    for (const [row, item] of slide.rows.entries()) {
      const tap = { currentTarget: { dataset: { pair, row } } };
      home.openAd(tap);
      home.openAd(tap);
      assert.equal(routes.length, 1);
      const [path,id] = routes.pop().split("?id=");
      assert.equal(path, row ? "/pages/store/detail" : "/pages/goods/goods");
      home.onHide();
      assert(!home.data.adPlaying);
      const page = mount(path.split("/")[2], { id }, path.split("/")[3]);
      const sku = page.data.product || page.data.food;
      assert.equal(sku.id, item.id);
      console.log(path, sku.id, sku.name);
      ids.add(sku.id);
      home.onShow();
      assert(home.data.adPlaying);
    }
  }
  assert.equal(ids.size, 8);
  home.hideAd();
  home.openAd(adTap);
  home.onAdChange({detail:{current:0}});
  assert.equal(routes.length,0);
  console.log("PASS hidden / closed taps ignored, failed navigation releases and autoplay selects current pair");
  home.onHide();
  home.onShow();
  assert(!home.data.adPlaying && !home.data.ad);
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
