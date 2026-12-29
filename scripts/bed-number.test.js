const assert = require("node:assert/strict");
const { test } = require("node:test");
const { run } = require("./mock-mini");
const tap = dataset => ({currentTarget:{dataset}});
test("old labels require a new bed; validate phone and return once to checkout", () =>
  run(async ({app,mount,routes,messages,storage}) => {
    const old = {...app.globalData.address, bed:"上铺B"};
    app.saveAddress(old);
    app.saveCart([{id:"cheese-fire-noodle-box",num:1}]);
    const checkout=mount("checkout");
    checkout.onShow();
    assert.equal(checkout.data.readyKind,"needBed");
    checkout.goReady();
    assert.equal(routes.at(-1),"/pages/address/address?next=checkout");
    const p=mount("address",{next:"checkout"});
    assert.deepEqual(p.data.beds,["1","2","3","4"]);
    assert.equal(p.data.bed,"");
    await p.save();
    assert.equal(messages.at(-1),"请选择床位");
    for(let i=1;i<=4;i++){
      p.pickDorm(tap({index:i-1}));
      p.pickBed(tap({bed:i}));
      assert.equal(p.data.bed,String(i));
    }
    p.onPhone({detail:{value:"123"}});
    await p.save();
    assert.match(messages.at(-1),/手机号/);
    assert.equal(app.globalData.address,old);
    p.onPhone({detail:{value:"13800138000"}});
    const stack=global.getCurrentPages;
    global.getCurrentPages=()=>[{route:"pages/checkout/checkout"},{}];
    routes.unshift("checkout");
    try { await Promise.all([p.save(),p.save()]); } finally {global.getCurrentPages=stack;}
    assert.deepEqual(routes,["checkout"]);
    assert.deepEqual(storage.h404_address,{...old,dorm:"4号楼",bed:"4"});
    assert.equal(old.bed,"上铺B");
    assert.equal(mount("address").data.bed,"4");
    const unknown={...old,dorm:"旧楼",bed:"3"};
    app.saveAddress(unknown);
    const other=mount("address");
    assert.equal(other.data.dormIndex,-1);
    await other.save();
    assert.equal(messages.at(-1),"请重新选择宿舍楼");
    assert.equal(app.globalData.address,unknown);
  }));
