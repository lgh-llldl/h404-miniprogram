"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {performance}=require("node:perf_hooks");
const {setup}=require("../db/tests/workbench_server");

test("PG scoped inbox 320 threads x 40 messages, stable pages and unread",async t=>{
  const s=await setup(t);
  const buyer="mock-customer-usr_customer_demo",admin="mock-admin-adm_demo";
  const b={channel:"hot_food",addressId:"addr_demo_001",items:[{skuId:"sku_hot_a_800",quantity:2}]};
  const q=await s.api(buyer,"/checkout/quote",b);
  const {orderId}=await s.api(buyer,"/orders",{...b,quoteId:q.quoteId,agreed:true});
  // Synthetic closed support history. No credentials or actual customer records.
  await s.db.query(`INSERT INTO order_threads(id,order_id,customer_id,staff_id,kind,scope_id,epoch,messages,customer_read)
    SELECT 'hist-'||i,$1,'usr_customer_demo','adm_demo','support','expired-'||i,'',
      (SELECT jsonb_agg(jsonb_build_object('threadId','hist-'||i,'seq',n,'messageId',i||'-'||n,
      'text',repeat('历史样例',12),'side',CASE WHEN n%2=0 THEN 'support' ELSE 'customer' END,
      'createdAt',to_char(timestamp '2025-01-01' + i*interval '1 minute'+n*interval '1 second','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY n)
      FROM generate_series(1,40) n),38 FROM generate_series(1,320) i`,[orderId]);
  const path="/order-threads?stable=1&limit=20";
  const get=cursor=>s.api(buyer,path+(cursor?"&cursor="+encodeURIComponent(cursor):""));
  await get();
  const times=[];
  for(let n=0;n<15;n++){
    const start=performance.now();
    const result=await get();
    times.push(performance.now()-start);
    assert.equal(result.items.length,20);
    assert.equal(result.counts.support,320);
    assert.equal(result.items[0].readOnlyReason,"ORDER_CLOSED");
    assert.equal(result.items[0].unreadCount,1);
    assert.ok(!Object.hasOwn(result.items[0],"messages"));
  }
  times.sort((a,b)=>a-b);
  t.diagnostic("loopback HTTP 15 sequential ms median="+times[7].toFixed(2)+" max="+times[14].toFixed(2));
  const seen=new Set();
  let cursor;
  for(let i=0;i<16;i++){
    const r=await get(cursor);
    for(const x of r.items){assert.ok(!seen.has(x.threadId));seen.add(x.threadId)}
    cursor=r.nextCursor;
  }
  assert.equal(cursor,null);
  assert.equal(seen.size,320);
  assert.equal((await s.api(admin,path)).items.length,0);
  await s.api(buyer,"/order-threads/hist-1/read",{throughSeq:40});
  assert.equal((await get()).counts.support,319);

  // Page lifecycle with the real customer HTTP client pointed at the private PG server.
  const store=new Map();
  global.wx={
    getAccountInfoSync:()=>({miniProgram:{envVersion:"develop"}}),
    setStorageSync:(k,v)=>store.set(k,v),getStorageSync:k=>store.get(k),
    request:({url,success,fail,header})=>{
      const target=new URL(url);
      fetch(new URL(s.url()).origin+target.pathname+target.search,{headers:header})
        .then(async res=>({statusCode:res.status,data:await res.json()})).then(success,fail);
    }
  };
  require("../../utils/auth").saveSession({token:buyer,userId:"usr_customer_demo"});
  let page;
  global.Page=p=>{page=p};
  require("../../pages/inbox/index");
  page.setData=d=>Object.assign(page.data,d);
  t.after(()=>{page.onUnload();delete global.wx;delete global.Page;});
  page.onLoad();
  await page.onShow();
  for(let i=0;i<15;i++){
    await page.more();
    if(i===6){page.onHide();await page.onShow();}
    assert.equal(page.data.error,"");
    assert.ok(page.data.rows.length<=100);
  }
  assert.equal(page.data.rows.at(-1).threadId,"hist-1");
  assert.equal(page.data.cursor,null);
  assert.equal(page.data.groups.find(g=>g.id==="support").count,319);
  await page.newest();
  assert.equal(page.data.rows[0].threadId,"hist-320");
});
