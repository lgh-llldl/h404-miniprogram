const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createRequire } = require("module");
const { findFood } = require("../data/menu");

module.exports = function testHome({ bg, homeJs, homeWxml, homeRule, homeDir }) {
  assert.strictEqual(bg.switchMode, "off");
  assert.strictEqual(bg.preview, true);
  assert.deepStrictEqual(bg.promos.map(p => [p.title, p.foodId]), [
    ["美式淋酱薯条", "fries-l"], ["香脆鸡腿堡", null], ["金黄脆薯条", "fries-l"],
    ["酱香脆脆鸡", "nuggets"], ["美式淋酱薯条", "fries-l"]
  ]);
  assert.strictEqual(new Set(bg.promos.map(p => p.cardSrc)).size, 5);
  function asset(src) {
    assert.ok(src.startsWith("/assets/home/v2/"));
    const bytes = fs.readFileSync(path.join(homeDir, "../..", src));
    assert.ok(bytes.length > 1000);
    if (src.endsWith(".png")) assert.ok(bytes[25] === 6 || bytes.includes("tRNS"), src);
  }
  bg.promos.forEach(p => {
    asset(p.cardSrc);
    assert.ok(!p.popSrc && p.focus.length === 2 && p.focus.every(n => n >= 0 && n <= 100));
    if (p.foodId) assert.ok(findFood(p.foodId));
  });
  asset(bg.ad.src);
  for (const c of bg.characters) {
    asset(c.src);
    asset(c.handsSrc);
    assert.strictEqual(c.anchors.left[1], c.anchors.right[1]);
  }
  assert.match(homeWxml, /class="headline"[^>]+bindtap="goMenu"/);
  assert.match(homeWxml, /第一顿<text class="hot">热食/);
  const hits = [...homeWxml.matchAll(/class="(?:entry|feature)\b[^"]*"[^>]*bindtap="(\w+)"/g)];
  assert.deepStrictEqual(hits.map(m => m[1]), ["goMenu", "goAddress", "goMember", "goPlay", "goCombo", "goWed", "goPackaging"]);
  const ad = homeWxml.slice(homeWxml.indexOf('class="v2-ad"'), homeWxml.indexOf('class="foot"'));
  assert.match(ad, /wx:if="{{ad}}"/);
  assert.match(ad, /binderror="hideAd"/);
  assert.match(ad, /catchtap="hideAd"/);
  assert.doesNotMatch(ad, /bindtap|navigator|goFood|goMenu/);
  assert.match(homeWxml, /class="v2-character" catchtap="tapCharacter"/);
  assert.match(homeWxml, /switchMode !== 'off' && canSwitch/);
  assert.match(homeRule(".v2-stage"), /overflow:\s*hidden/);
  assert.match(homeRule(".v2-character"), /position:\s*absolute/);
  assert.doesNotMatch(homeJs, /pageScrollTo|touchmove/i);

  // Exercise the actual Page handlers with a deterministic two-phase timer queue.
  const file = path.join(homeDir, "index.js");
  const local = createRequire(file);
  const routes = [], timers = [], writes = [];
  const storage = {};
  let hour = 12;
  const state = { address: null, cart: [{ id: "solo", num: 1 }] };
  const wx = {
    getStorageSync: k => storage[k],
    setStorageSync(k, value) { writes.push(k); storage[k] = value; },
    navigateTo({ url }) { routes.push(url); },
    getWindowInfo: () => ({ windowWidth: 320, statusBarHeight: 20 }),
    getMenuButtonBoundingClientRect: () => ({ top: 24, height: 32, width: 88, left: 224 })
  };
  function mount(config) {
    let page;
    vm.runInNewContext(homeJs, {
      require: key => key === "../../data/homeBackground" ? config : local(key),
      Page(def) { page = def; }, wx, getApp: () => ({ globalData: state }),
      Date: class extends Date { getHours() { return hour; } },
      setTimeout(fn, delay) { timers.push({ fn, delay }); return fn; },
      clearTimeout(fn) { const i = timers.findIndex(t => t.fn === fn); if (i >= 0) timers.splice(i, 1); }
    });
    page.setData = patch => Object.assign(page.data, patch);
    page.onLoad();
    page.onShow();
    return page;
  }
  const oldWx = global.wx;
  global.wx = wx; // Existing nav, coupon and recent helpers resolve wx in Node's global scope.
  try {
    const p = mount(bg);
    const current = index => ({ detail: { current: index, source: "touch" } });
    const tap = index => ({ currentTarget: { dataset: { index } } });
    const fire = ms => {
      assert.strictEqual(timers.length, 1, "exactly one carousel timer");
      assert.strictEqual(timers[0].delay, ms);
      timers.shift().fn();
    };
    const idle = () => assert.strictEqual(timers.length, 0);
    const checkSlide = i => {
      const item = bg.promos[i];
      assert.strictEqual(p.data.promoIndex, i);
      assert.strictEqual(p.data.promo.key, item.key);
      assert.strictEqual(p.data.slides[i].title, item.title);
      assert.strictEqual(p.data.slides[i].cardSrc, item.cardSrc);
      p.openPromo(tap(i));
      assert.deepStrictEqual(routes.splice(0), item.foodId ? ["/pages/goods/goods?id=" + item.foodId] : []);
    };
    assert.strictEqual(p.data.transitionMs, 500);
    assert.strictEqual(p.data.slides.length, 5);
    p.onPromoLoad(tap(0));
    idle(); // Neighbour is still decoding.
    for (let i = 1; i < 5; ++i) p.onPromoLoad(tap(i));
    checkSlide(0);
    for (const i of [1, 2, 3, 4, 3, 2, 1, 0, 1]) {
      fire(4000);
      checkSlide(i);
      p.onPromoChange({ detail: { current: i, source: "" } });
      p.onPromoFinish(current(i));
    }
    p.onHide();
    p.onPromoFinish(current(1));
    idle();
    p.onShow();
    fire(4000);
    checkSlide(2);
    p.onPromoTouchStart();
    idle();
    p.onPromoChange(current(1));
    p.onPromoFinish(current(1));
    idle();
    p.onPromoTouchEnd();
    checkSlide(1);
    fire(4000);
    checkSlide(0);
    p.onPromoTouchStart();
    p.onPromoTouchEnd();
    p.onPromoChange(current(1));
    p.onPromoFinish(current(1));
    fire(4000);
    checkSlide(2);
    fire(4500); // Missing animationfinish must not permanently stop autoplay.
    checkSlide(3);
    p.openPromo(tap(1)); // Preview-only slide still visible during a transition.
    assert.deepStrictEqual(routes, []);
    p.v2PreviewCarouselPause();
    p.onHide();
    p.onShow();
    p.v2PreviewSetPromo(4);
    p.onPromoFinish(current(4));
    idle();
    p.v2PreviewCarouselResume();
    fire(4000);
    checkSlide(3);
    p.v2PreviewCarouselPause();
    p.v2PreviewSetPromo(0);
    idle();
    const unloaded = mount(bg);
    unloaded.onPromoLoad(tap(0));
    unloaded.onPromoLoad(tap(1));
    assert.strictEqual(timers.length, 1);
    unloaded.onUnload();
    idle();
    const d = p.data;
    assert.strictEqual(d.promo.key, "bacon");
    assert.strictEqual(d.partner.id, "orange");
    assert.strictEqual(d.capsulePad, 104);
    assert.ok(!d.bound && !d.recentFood && d.shopOpen && !d.nightHint && d.ad);
    hour = 2;
    state.address = { dorm: "1号楼", room: "312", bed: "上铺A" };
    storage.h404_recent_foods = [findFood("confess")];
    p.onShow();
    assert.ok(d.bound && !d.shopOpen && d.hoursText.includes("打烊"));
    assert.strictEqual(d.bedShort, "上铺A");
    assert.strictEqual(d.recentFood.price, findFood("confess").price);
    hour = 22;
    p.onShow();
    assert.ok(d.shopOpen && d.nightHint);
    assert.strictEqual(p.v2PreviewSetPromo(-1), false);
    assert.strictEqual(p.v2PreviewSetSwitchMode("auto"), false);
    bg.promos.forEach((item, i) => {
      assert.ok(p.v2PreviewSetPromo(i));
      assert.strictEqual(d.promo.title, item.title);
      assert.strictEqual(d.promo.cardSrc, item.cardSrc);
      p.openPromo();
      assert.deepStrictEqual(routes.splice(0), item.foodId ? ["/pages/goods/goods?id=" + item.foodId] : []);
    });
    const before = JSON.stringify([d.promo, d.bedShort, d.recentFood, state]);
    const event = (id, part) => ({ currentTarget: { dataset: { id, part } } });
    const blue = event("blue", "body");
    const finish = () => {
      assert.strictEqual(timers[0].delay, 125);
      timers.shift().fn();
      assert.strictEqual(timers[0].delay, 130);
      timers.shift().fn();
    };
    for (const c of bg.characters) {
      p.onArtLoad(event(c.id, "body"));
      p.onArtLoad(event(c.id, "hands"));
    }
    p.tapCharacter();
    assert.ok(!timers.length && !d.pickerOpen);
    p.v2PreviewSetSwitchMode("A");
    p.tapCharacter();
    p.tapCharacter();
    assert.ok(d.hiding && timers.length === 1);
    p.onArtError(blue);
    finish();
    assert.ok(!d.canSwitch && d.partner.id === "orange");
    p.onArtLoad(blue);
    p.tapCharacter();
    finish();
    assert.strictEqual(d.partner.id, "blue");
    p.tapCharacter();
    finish();
    assert.strictEqual(d.partner.id, "orange");
    p.v2PreviewSetSwitchMode("B");
    p.tapCharacter();
    assert.ok(d.pickerOpen);
    p.closePicker();
    assert.ok(!d.pickerOpen && d.partner.id === "orange");
    p.tapCharacter();
    p.pickPartner(blue);
    finish();
    assert.ok(!d.pickerOpen && d.partner.id === "blue");
    p.v2PreviewSetSwitchMode("off");
    assert.strictEqual(d.partner.id, "orange");
    assert.strictEqual(JSON.stringify([d.promo, d.bedShort, d.recentFood, state]), before);
    assert.deepStrictEqual(routes, []);
    assert.deepStrictEqual(writes, []);
    p.hideAd();
    assert.strictEqual(d.ad, null);
    assert.strictEqual(mount(bg).data.partner.id, "orange");
    const live = mount({ ...bg, preview: false });
    assert.ok(!live.data.ad && !live.v2PreviewSetPromo(0) && !live.v2PreviewSetSwitchMode("A"));
    assert.strictEqual(live.data.promo.foodId, "nuggets");
    live.onPromoLoad(tap(0));
    assert.ok(!live.v2PreviewCarouselPause() && !live.v2PreviewCarouselResume());
    idle();
    assert.ok(!live.data.characters.some(c => c.placeholder));

    // A future approved second asset must persist only in the explicitly enabled build.
    const enabled = { ...bg, preview: false, switchMode: "A",
      characters: bg.characters.map(c => ({ ...c, placeholder: false })) };
    function loadPartners() {
      const page = mount(enabled);
      for (const c of enabled.characters) {
        page.onArtLoad(event(c.id, "body"));
        page.onArtLoad(event(c.id, "hands"));
      }
      return page;
    }
    const enabledPage = loadPartners();
    enabledPage.tapCharacter();
    finish();
    assert.deepStrictEqual(writes, ["h404_home_partner"]);
    assert.strictEqual(loadPartners().data.partner.id, "blue");
    assert.strictEqual(mount(bg).data.partner.id, "orange");
    storage.h404_home_partner = "retired";
    assert.strictEqual(loadPartners().data.partner.id, "orange");
  } finally {
    if (oldWx === undefined) delete global.wx;
    else global.wx = oldWx;
  }
};
