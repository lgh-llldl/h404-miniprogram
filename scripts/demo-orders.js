// Create paid fixtures on the local mock server only.
async function post(token,path,data) {
  const response = await fetch('http://127.0.0.1:4040/orders'+path,{
    method:'POST', headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify(data)
  })
  if (!response.ok) throw new Error(path+' HTTP '+response.status)
  return response.json()
}
async function create(token,items) {
  const order = await post(token,'',{
    items,amount:items.reduce((n,p)=>n+p.qty*p.price,0),
    address:{area:'东区',dorm:'演示寝室',bed:'示例床位',phone:'13800000000'}
  })
  const paid = await post(token,'/'+order.id+'/notify',order.payment)
  console.log(token,paid.id,paid.parts.map(({store,id})=>({store,id})))
}
async function main() {
  await create('customer',[{id:'solo',price:1099,qty:1}])
  await create('simulator',[{id:'pizza',price:2500,qty:1},{id:'snack',price:600,qty:1}])
}
exports.main = main
if (require.main === module) main().catch(error=>{console.error(error);process.exitCode=1})
