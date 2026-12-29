"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const {fixture,basket,buyer,admin,merchant,hot,shop}=require("../db/tests/a10_fixture");
test("mixed history matches detail totals, payment, ordering, items, privacy and store scope",async t=>{
  const {api,pay,db}=await fixture(t);
  const ids=[];
  for(let i=0;i<24;i++){
    const quote=await api(buyer,"/checkout/quote",basket(i%3===0?shop:hot,i%3===1));
    ids.unshift(await pay(quote.quoteId));
  }
  await api(buyer,"/orders/"+ids[0]+"/after-sales",{kind:"missing_item",description:"少了一份商品"});
  for(const [actor,path] of [[buyer,"/orders"],[admin,"/admin/orders"],[merchant,"/merchant/orders"]]){
    const times=[];
    let rows;
    for(let i=0;i<11;i++){
      const start=performance.now();
      rows=(await api(actor,path)).items;
      if(i)times.push(performance.now()-start);
    }
    times.sort((a,b)=>a-b);
    console.log(path,"rows",rows.length,"median ms",((times[4]+times[5])/2).toFixed(2));
    assert.deepEqual(rows.map(x=>x.orderId),ids.filter((id,i)=>actor!==merchant||(23-i)%3!==0));
    for(const row of rows){
      assert.ok(row.items.length);
      if(actor===merchant){
        assert.ok(row.items.every(i=>i.merchantId==="mer_hot_a"));
        assert.equal(row.address,undefined);
      }else{
        assert.equal(row.paymentStatus,"paid");
        assert.ok(row.paymentId);
        if(actor===buyer)assert.ok(row.merchantOrders.every(m=>!("pickupCode" in m)));
      }
    }
    if(actor===buyer){
      for(const id of ids.slice(0,3)){
        const {afterSales,statusHistory,...detail}=await api(buyer,"/orders/"+id);
        assert.deepEqual(rows.find(x=>x.orderId===id),detail);
      }
      assert.equal(rows[0].afterSalesSummary.openCount,1);
    }
  }
});
