// Real Page lifecycle and local quotes. No menu/store page or DevTools renderer.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const config = require("../pages/checkout/checkout.json");
const markup = fs.readFileSync(path.join(root, "pages/checkout/checkout.wxml"), "utf8");
const hasVisited = () => Object.keys(require.cache).some(file =>
  /^pages\/(store|menu)\/.+\.js$/.test(path.relative(root,file).split(path.sep).join("/")));

require("./mock-mini").run(async ({ app, storage, mount, routes }) => {
  // The local HTTP fixture already built its own SKU table from this module.
  // Evict it so a client import of any subpackage JS will trip hasVisited().
  delete require.cache[require.resolve("../pages/store/catalog")];
  assert.equal(hasVisited(),false);
  storage.h404_api_base_url=require("../utils/vip").mock.baseURL;
  const main = require("../app.json");
  for (const page of ["cart/cart","checkout/checkout","inbox/index","inbox/detail"])
    assert(main.pages.includes("pages/"+page));
  const inbox=mount("inbox",{},"index");
  await inbox.onShow();
  assert.equal(inbox.data.error,"");
  inbox.onUnload();
  for(const [channel,id,num,price] of [
    ["hot_food","cheese-fire-noodle-box",2,16.9],
    ["hot_food","hot-suanmeitang",4,2.5],
    ["convenience","shop-01-coca-cola-sugar",4,2.5]
  ]){
    storage.h404_carts={selected:channel,[channel]:[{id,num,price,packs:[]}]};
    app.onLaunch();
    const cart=mount("cart");
    cart.onShow();
    cart.checkout();
    assert.equal(routes.pop(),"/pages/checkout/checkout");
    const checkout=mount("checkout");
    await checkout.onShow();
    assert.equal(checkout.data.error,"");
    assert.equal(checkout.data.quote.channel,channel);
    assert.equal(checkout.data.cart[0].id,id);
    const image=checkout.data.cart[0].image;
    assert(fs.existsSync(path.join(root,image)),image);
    assert.equal(hasVisited(),false);
    console.log("PASS cold cart → checkout",id,image);
    checkout.onUnload();
  }
  assert(markup.includes('store-photo wx:if="{{storeOnly}}"'))
  assert(markup.includes("item.id === 'hot-suanmeitang'"))
  for(const sub of ["menu","store"]){
    const tag=sub+"-photo";
    const component=config.usingComponents[tag];
    assert.equal(component,"/pages/"+sub+"/photo","cold checkout needs "+sub+" package for its image");
    assert.equal(config.componentPlaceholder[tag],"view");
    assert(markup.includes("<"+tag+" "));
    assert(require(root+component+".json").component);
    const image = fs.readFileSync(root+component+".wxml","utf8");
    if (sub === "store") assert(image.includes('mode="aspectFill"'));
    else {
      let photo;
      global.Component = def => { photo = def; };
      require(root+component+".js");
      delete global.Component;
      assert.equal(photo.properties.mode.value, "aspectFill");
      assert(image.includes('mode="{{mode}}" binderror="onError"'));
      for (const [page, view] of [["goods", "goods"], ["orders", "order-card"]]) {
        const cfg = require("../pages/"+page+"/"+page+".json");
        assert.equal(cfg.usingComponents[tag], component);
        assert.equal(cfg.componentPlaceholder[tag], "view");
        const source = fs.readFileSync(path.join(root, "pages", page, view+".wxml"), "utf8");
        assert.match(source, /<menu-photo\b[^>]*mode="aspectFit"/);
      }
      wx.setNavigationBarTitle = () => {};
      const goods = mount("goods", {id:"hot-suanmeitang"});
      assert.equal(goods.data.imageSrc, "/pages/menu/suanmeitang.png");
      photo.methods.onError.call({ triggerEvent(name) {
        assert.equal(name, "error");
        goods.onImgErr();
      } }, {detail:{}});
      assert.equal(goods.data.imgErr, true);
    }
  }
  console.log("PASS checkout has explicit async image components in both owning subpackages");
});
