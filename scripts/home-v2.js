const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createRequire } = require("module");
const { findFood } = require("../data/menu");

module.exports = function testHome({ bg, homeJs, homeWxml, homeRule, homeDir }) {
  assert.strictEqual(bg.switchMode, "A");
  assert.deepStrictEqual(bg.characters.map(c => c.id), ["cat", "blue-maid", "orange", "dragon", "doubao"]);
  assert.strictEqual(bg.preview, true);
  assert.deepStrictEqual(bg.promos.map(p => [p.title, p.foodId]), [
    ["芝士火鸡面薯条盒", "cheese-fire-noodle-box"],
    ["纯素套餐", "vegan-set"],
    ["潮汕肉卷盖饭", "chaoshan-meat-roll-rice"],
    ["什么都有炸鸡套餐", "fried-chicken-feast"],
    ["猪脚饭", "pork-trotter-rice"],
    ["双人拼饭", "double-rice-combo"],
    ["盲盒套餐（卤味盲盒）", "braised-blind-box"]
  ]);
  assert.strictEqual(new Set(bg.promos.map(p => p.cardSrc)).size, 7);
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
  assert.strictEqual(bg.ad.pairs.length, 4);
  bg.ad.pairs.forEach(pair => pair.rows.forEach(row => asset(row.src)));
  for (const icon of ["hot-box", "store", "crown"]) {
    const src = "/assets/home/v2/" + icon + ".png";
    asset(src);
    assert.ok(homeWxml.includes(src));
  }
  assert.match(homeRule(".entry"), /width:\s*347rpx/);
  assert.match(homeRule(".entry"), /height:\s*182rpx/);
  for (const c of bg.characters) {
    asset(c.src);
    asset(c.handsSrc);
    assert.strictEqual(c.anchors.left[1], c.anchors.right[1]);
    assert.deepStrictEqual(c.canvasRect, [-32, -40, 496, 400]);
  }
  assert.match(homeWxml, /class="headline"[^>]+bindtap="goMenu"/);
  assert.match(homeWxml, /第一顿<text class="hot">热食/);
  const hits = [...homeWxml.matchAll(/class="(?:entry|feature)\b[^"]*"[^>]*bindtap="(\w+)"/g)];
  assert.deepStrictEqual(hits.map(m => m[1]), ["goMenu", "goStore", "showChatOptions", "goProfile", "goInbox", "goWed"]);
  const ad = homeWxml.slice(homeWxml.indexOf('class="v2-ad"'), homeWxml.indexOf('class="member"'));
  assert.match(ad, /wx:if="{{ad}}"/);
  assert.match(ad, /binderror="hideAd"/);
  assert.match(ad, /catchtap="hideAd"/);
  assert.match(ad, /bindtap="openAd"/);
  assert.match(ad, /autoplay="{{adPlaying}}" circular/);
  assert.match(homeWxml, /class="v2-character" catchtap="tapCharacter"/);
  assert.match(homeWxml, /switchMode !== 'off' && canSwitch/);
  assert.match(homeRule(".v2-stage"), /overflow:\s*hidden/);
  assert.doesNotMatch(fs.readFileSync(path.join(homeDir, "index.wxss"), "utf8"), /translateY\(282rpx\)/);
  assert.match(fs.readFileSync(path.join(homeDir, "index.wxss"), "utf8"), /@keyframes v2-bounce/);
  assert.doesNotMatch(homeWxml, /is-hiding/);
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
    switchTab({ url }) { routes.push(url); },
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
    p.goMenu();
    p.goStore();
    p.goProfile();
    p.goMember();
    p.goPlay();
    assert.deepStrictEqual(routes.splice(0), [
      "/pages/menu/menu", "/pages/store/store", "/pages/profile/profile",
      "/pages/member/member", "/pages/play/play"
    ]);
    assert.strictEqual(p.data.promo.key, "cheese-noodles");
    assert.strictEqual(p.data.promo.targetName, "芝士火鸡面薯条盒");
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
      assert.deepStrictEqual(routes.splice(0), item.foodId ? ["/pages/goods/goods?id=" + item.foodId] : ["/pages/menu/menu?cat=hot"]);
    };
    assert.strictEqual(p.data.transitionMs, 500);
    assert.strictEqual(p.data.slides.length, 7);
    p.onPromoLoad(tap(0));
    idle(); // Neighbour is still decoding.
    for (let i = 1; i < 7; ++i) p.onPromoLoad(tap(i));
    checkSlide(0);
    for (const i of [1, 2, 3, 4, 5, 6, 0, 1, 2, 3, 4, 5, 6, 0, 1]) {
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
    checkSlide(2);
    p.onPromoTouchStart();
    p.onPromoTouchEnd();
    p.onPromoChange(current(1));
    p.onPromoFinish(current(1));
    fire(4000);
    checkSlide(2);
    fire(4500); // Missing animationfinish must not permanently stop autoplay.
    checkSlide(3);
    p.openPromo(tap(1)); // The tapped slide, not the destination, determines the route.
    assert.deepStrictEqual(routes.splice(0), ["/pages/goods/goods?id=vegan-set"]);
    p.v2PreviewCarouselPause();
    p.onHide();
    p.onShow();
    p.v2PreviewSetPromo(6);
    p.onPromoFinish(current(6));
    idle();
    p.v2PreviewCarouselResume();
    fire(4000);
    checkSlide(0);
    for (let round = 0; round < 10; round++) {
      for (const i of [6, 0, 1, 2, 3, 4, 5, 6, 0, 6, 5, 4, 3, 2, 1, 0]) {
        p.onPromoTouchStart();
        idle();
        p.onPromoChange(current(i));
        p.onPromoTouchEnd();
        checkSlide(i);
      }
    }
    p.onPromoTouchStart();
    idle();
    p.onPromoTouchEnd(); // Release without changing slide.
    checkSlide(0);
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
    assert.strictEqual(d.promo.key, "cheese-noodles");
    assert.strictEqual(d.partner.id, "blue-maid");
    assert.strictEqual(d.switchMode, "A");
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
      assert.deepStrictEqual(routes.splice(0), item.foodId ? ["/pages/goods/goods?id=" + item.foodId] : ["/pages/menu/menu?cat=hot"]);
    });
    const before = JSON.stringify([d.promo, d.bedShort, d.recentFood, state]);
    const event = (id, part) => ({ currentTarget: { dataset: { id, part } } });
    const finish = () => {
      assert.strictEqual(timers.length, 1);
      assert.strictEqual(timers[0].delay, 420);
      timers.shift().fn();
      assert.ok(!d.bouncing);
    };
    const order = ["blue-maid", "orange", "dragon", "doubao", "cat"];
    // Nothing switches before the art is decoded, and never on a timer.
    p.tapCharacter();
    assert.strictEqual(d.partner.id, "blue-maid");
    assert.strictEqual(timers.length, 0);
    for (const c of bg.characters) {
      p.onArtLoad(event(c.id, "body"));
      p.onArtLoad(event(c.id, "hands"));
    }
    assert.ok(d.canSwitch);
    for (let k = 1; k <= 10; ++k) {
      p.tapCharacter();
      assert.strictEqual(d.partner.id, order[k % 5]);
      assert.ok(d.bouncing);
      p.tapCharacter(); // Debounced while the bounce runs.
      p.tapCharacter();
      assert.strictEqual(d.partner.id, order[k % 5]);
      finish();
    }
    assert.strictEqual(d.partner.id, "blue-maid");
    // A character whose art failed is skipped; with none left nothing moves.
    p.tapCharacter();
    finish();
    p.onArtError(event("dragon", "body"));
    p.tapCharacter();
    assert.strictEqual(d.partner.id, "doubao");
    finish();
    p.onArtLoad(event("dragon", "body"));
    p.tapCharacter();
    assert.strictEqual(d.partner.id, "cat");
    finish();
    p.tapCharacter();
    finish();
    assert.strictEqual(d.partner.id, "blue-maid");
    p.v2PreviewSetSwitchMode("B");
    p.tapCharacter();
    assert.ok(d.pickerOpen);
    p.closePicker();
    assert.ok(!d.pickerOpen && d.partner.id === "blue-maid");
    p.tapCharacter();
    p.pickPartner(event("dragon", "body"));
    assert.ok(!d.pickerOpen && d.partner.id === "dragon");
    finish();
    p.v2PreviewSetSwitchMode("off");
    p.tapCharacter();
    assert.strictEqual(d.partner.id, "blue-maid");
    assert.strictEqual(timers.length, 0);
    p.v2PreviewSetSwitchMode("A");
    assert.strictEqual(JSON.stringify([d.promo, d.bedShort, d.recentFood, state]), before);
    assert.deepStrictEqual(routes, []);
    assert.deepStrictEqual(writes, []);
    assert.strictEqual(mount(bg).data.partner.id, "blue-maid");
    p.hideAd();
    assert.strictEqual(d.ad, null);
    const live = mount({ ...bg, preview: false });
    assert.ok(!live.data.ad && !live.v2PreviewSetPromo(0) && !live.v2PreviewSetSwitchMode("A"));
    assert.strictEqual(live.data.promo.foodId, "nuggets");
    live.onPromoLoad(tap(0));
    assert.ok(!live.v2PreviewCarouselPause() && !live.v2PreviewCarouselResume());
    idle();
    assert.strictEqual(live.data.characters.length, 5);

    // Outside preview the chosen partner is remembered.
    function loadPartners() {
      const page = mount({ ...bg, preview: false });
      for (const c of bg.characters) {
        page.onArtLoad(event(c.id, "body"));
        page.onArtLoad(event(c.id, "hands"));
      }
      return page;
    }
    const liveTap = loadPartners();
    liveTap.tapCharacter();
    assert.strictEqual(liveTap.data.partner.id, "cat");
    assert.deepStrictEqual(writes, ["h404_home_partner"]);
    timers.length = 0;
    assert.strictEqual(loadPartners().data.partner.id, "cat");
    assert.strictEqual(mount(bg).data.partner.id, "blue-maid");
    storage.h404_home_partner = "retired";
    assert.strictEqual(loadPartners().data.partner.id, "doubao");
  } finally {
    if (oldWx === undefined) delete global.wx;
    else global.wx = oldWx;
  }
};
