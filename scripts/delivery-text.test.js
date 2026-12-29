const test=require('node:test'),assert=require('node:assert/strict');
const {mapMessage,deliveryText}=require('../utils/messageApi');
const row={messageId:'m1',type:'order_delivered',orderNo:'H335B67D5799338',orderId:'ord_private',businessDate:'2026-12-29',content:'订单已送达（订单号 H335B67D5799338）',photoUrl:'/api/v1/delivery-proofs/test'};
test('delivery body uses authoritative number without changing order links or photos',()=>{
 for(const no of ['500','036','000','1500']){
  const r={...row,displayOrderNo:no},m=mapMessage(r);
  assert.equal(m.content,'订单已送达（订单号 '+no+'）');
  assert.equal(m.content,deliveryText(r));
  for(const k of ['orderNo','orderId','businessDate','photoUrl'])assert.equal(m[k],row[k]);
  assert.equal(mapMessage(m).content,m.content);
 }
});
test('missing number, mismatched order, private messages and custom text are untouched',()=>{
 for(const patch of [{displayOrderNo:null},{displayOrderNo:'5'},{type:'chat'},{type:undefined},{orderNo:'HAAAAAAA'},{content:row.content+' 谢谢'},{content:'订单已送达（订单号 500）'}]){
  const r={...row,displayOrderNo:'500',...patch};assert.equal(mapMessage(r).content,r.content);
 }
 assert.equal(deliveryText(undefined),'');
});
