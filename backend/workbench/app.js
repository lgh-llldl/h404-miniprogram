const $ = s => document.querySelector(s)
const main = $('main'), modal = $('dialog'), ring = $('#ring'), notice = $('#notice')
const login = $('#login'), select = $('select'), input = $('input')
const params = new URLSearchParams(location.search)
let target = params.get('id')
if (params.get('role') === 'admin' || params.get('role') === 'runner') select.value = params.get('role')
select.onchange = () => { input.hidden = !!select.value; input.required = !select.value }
const stores = {s1:'炸鸡店',s2:'披萨店',s3:'小吃店'}
const states = {unpaid:'待付款',pending:'待接单',accepted:'制作中',ready:'待取餐',delivering:'配送中',
  delivered:'已送达',refund_pending:'待退款',refunded:'已退款',cancelled:'已取消',rejected:'已拒单'}
const labels = {new:'新订单',remind:'接单提醒',dispatch:'新配送任务',withdraw:'订单已改派',stop:'订单取消，请停止取餐',
  paid:'新付款',rejected:'商家拒单',no_staff:'无人值班',merchant_timeout:'接单超时',runner_timeout:'骑手未确认，请改派或致电'}
const sms = {pending:'等待重试',sent:'模拟发送成功',failed:'发送失败',obsolete:'已停止'}
const short = id => '#'+id.slice(-6).toUpperCase()
const runnerName = id => id === 'runner' ? '骑手 01' : '骑手 02'
const items = o => o.items.map(i=>i.name+' × '+i.qty).join('、')+' · ¥'+(o.amount/100).toFixed(2)
let token, audio, busy=false, offline=false, cursor=0, previous='', dialogOrder
function add(parent,tag,text='',cls='') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = cls
  parent.append(node)
  return node
}
function button(row,label,fn,cls='') {
  const b = add(row,'button',label,cls)
  b.onclick = fn
}
function card(title,badge,urgent=false) {
  const row = add(main,'article','',urgent?'urgent':'')
  const line = add(row,'div',title,'line')
  if (badge) add(line,'span',badge)
  return row
}
function popup(title,text,order,action,label) {
  dialogOrder = order
  $('#title').textContent = title
  const detail = $('#detail')
  detail.replaceChildren()
  add(detail,'p',text)
  const buttons = add(detail,'div','','actions')
  button(buttons,action?'返回':'查看队列',()=>modal.close(),'alt')
  if (order?.items && !action) button(buttons,'接单',()=>popup('确认接单？',items(order),order,'orders/'+order.id+'/accept','确认接单'))
  if (action) button(buttons,label,()=>{ modal.close(); refresh(action,{}) },action.endsWith('reject')?'danger':'')
  modal.showModal()
}
function beep() {
  if (ring.hidden || audio?.state !== 'running') return
  const tone = audio.createOscillator(), volume = audio.createGain()
  volume.gain.value = .12
  tone.frequency.value = 740
  tone.connect(volume).connect(audio.destination)
  tone.start()
  tone.stop(audio.currentTime+.24)
}
function render(data) {
  const {orders,role,alerts,fallbacks,store} = data
  main.replaceChildren()
  add(main,'h1',role==='merchant'?(stores[store] || '商户')+' · 本店订单':role==='runner'?runnerName(token)+' · 配送任务':'调度中心')
  if (role==='merchant') add(main,'small','仅显示门店 '+store+' 的子单')
  if (role==='admin') {
    add(main,'h2','紧急异常 · '+alerts.length)
    if (!alerts.length) add(main,'small','暂无待接手异常')
    for (const m of alerts.slice().reverse()) {
      const row = card(labels[m.type],short(m.id),true)
      const fallback = fallbacks.find(f=>f.source===m.seq)
      add(row,'p',fallback?'短信兜底 · '+sms[fallback.status]:'未接手满 60 秒将模拟发送短信')
      button(row,'已接手',()=>refresh('alerts/'+m.seq+'/ack',{}))
    }
    if (fallbacks.length) {
      add(main,'h2','短信兜底记录')
      for (const f of fallbacks.slice().reverse()) card(labels[f.reason]+' '+short(f.id),sms[f.status])
    }
    add(main,'h2','新订单 · 主单消息')
  }
  const rows = role==='admin'
    ? orders.filter(o=>o.state!=='unpaid').sort((a,b)=>(b.paidAt || 0)-(a.paidAt || 0))
    : orders.slice().reverse()
  const rank = o => o.id===target?0:o.state==='pending'?1:2
  if (role!=='admin') rows.sort((a,b)=>rank(a)-rank(b))
  else rows.sort((a,b)=>Number(b.id===target)-Number(a.id===target))
  if (!rows.length) card('暂无订单','等待中')
  for (const o of rows) {
    const base = 'orders/'+o.id+'/'
    const row = card(short(o.id),states[o.state])
    const actions = document.createElement('div')
    actions.className = 'actions'
    if (role==='merchant') {
      add(row,'p',items(o))
      if (o.state==='pending') {
        button(actions,'拒单',()=>popup('确认拒单？','将取消整笔订单并进入退款流程。'+short(o.id),o,'orders/'+o.id+'/reject','确认拒单'),'danger')
        button(actions,'接单',()=>popup('确认接单？',items(o),o,base+'accept','确认接单'))
      }
      if (o.state==='accepted') button(actions,'确认出餐',()=>refresh(base+'ready',{}))
    } else if (role==='runner') {
      add(row,'small',o.confirmed?'已确认 · 取餐点':'等待确认配送')
      for (const p of o.pickups) {
        add(row,'p',(p.picked?'✓ ':'○ ')+p.name+' · '+(p.picked?'已取餐':states[p.state]))
        if (o.confirmed && !p.picked && p.state==='ready' && o.state!=='pending')
          button(actions,'取餐 · '+p.name,()=>refresh(base+'pickup',{store:p.store}))
      }
      if (!o.confirmed) button(actions,'确认配送',()=>refresh(base+'confirm',{}))
      else add(row,'p','送至 '+Object.values(o.address).join(' '))
      if (o.state==='delivering') button(actions,'已送达',()=>popup('确认送达？',short(o.id)+' · 请核对交付地点',o,base+'deliver','确认送达'))
    } else {
      add(row,'p',o.parts.map(p=>p.name+' · '+states[p.state]).join(' / '))
      add(row,'small',(o.paidAt==null?'历史订单':new Date(o.paidAt).toLocaleString('zh-CN'))+' · '+(o.runner?runnerName(o.runner)+(o.confirmed?' 已确认':' 待确认'):'未派单'))
      if (['pending','accepted','ready','delivering'].includes(o.state))
        for (const runner of ['runner','runner2']) if (runner!==o.runner)
          button(actions,(o.runner?'改派给':'派给')+runnerName(runner),()=>refresh(base+(o.runner?'reassign':'assign'),{runner,version:o.version}))
    }
    if (actions.childElementCount) row.append(actions)
  }
}
async function api(path,body) {
  const response = await fetch('/workbench/'+path,{method:body?'POST':'GET',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),
    signal:AbortSignal.timeout(9000)})
  if (!response.ok) throw Object.assign(Error(),{status:response.status})
  return response.json()
}
function denied(status) {
  token = ''
  ring.hidden = true
  modal.close()
  main.replaceChildren()
  $('#network').textContent = '访问受限'
  const row = card(status===404?'订单已改派或不可访问':'无法进入工作台','HTTP '+status,true)
  add(row,'p',status===401?'请检查登录令牌。':status===403?'当前账号没有访问权限，请切换值班账号。':'此链接已失效。请停止原任务，返回工作台查看最新派单。')
  if (target) button(row,'返回工作台',()=>location.assign('/workbench/'))
}
async function refresh(path,body) {
  if (busy || !token) return
  busy = true
  login.querySelector('button').disabled = true
  try {
    if (path) {
      await api(path,body)
      notice.textContent = path.endsWith('/ack')?'已接手':path.endsWith('/deliver')?'已确认送达':'操作成功'
      if (path.endsWith('/deliver') && target && path.includes(target)) {
        target = null
        history.replaceState(null,'','/workbench/')
      }
    }
    if (target) await api(location.search)
    const data = await api('sync?after='+cursor)
    const {role,orders,messages} = data
    const pending = orders.filter(o=>role==='merchant'?o.state==='pending':role==='runner'&&!o.confirmed)
    ring.hidden = !pending.length
    ring.textContent = pending.length+(role==='merchant'?' 笔待接单':' 笔配送待确认')
    if (modal.open && dialogOrder && !orders.some(o=>o.id===dialogOrder.id && o.state===dialogOrder.state && o.confirmed===dialogOrder.confirmed)) modal.close()
    const snapshot = JSON.stringify([orders,data.alerts,data.fallbacks,data.cursor])
    if (snapshot!==previous) {
      render(data)
      previous = snapshot
    }
    const fresh = messages.filter(m=>m.popup && m.status!=='obsolete')
    const event = fresh.find(m=>pending.some(o=>o.id===m.id)) || fresh.find(m=>m.urgent || ['withdraw','stop'].includes(m.type))
    if (event && !modal.open) {
      const o = pending.find(o=>o.id===event.id)
      popup(labels[event.type]+' '+short(event.id),o?.items?items(o):o?o.pickups.map(p=>p.name).join(' / '):labels[event.type],
        o,o && role==='runner'?'orders/'+o.id+'/confirm':null,'确认配送')
      beep()
    }
    if (offline) notice.textContent = '断线补单完成 · 已同步 '+messages.length+' 条消息，当前 '+orders.length+' 笔订单'
    offline = false
    cursor = data.cursor
    $('#network').textContent = '● 在线'
  } catch (e) {
    if ([401,403,404].includes(e.status)) denied(e.status)
    else if (e.status) notice.textContent = '操作失败 HTTP '+e.status+'，请核对订单状态'
    else {
      offline = true
      $('#network').textContent = '正在重连'
      notice.textContent = '连接中断，恢复后自动补单'
      modal.close()
      main.replaceChildren()
      previous = ''
      ring.hidden = true
    }
  } finally {
    busy = false
    login.querySelector('button').disabled = false
  }
}
login.onsubmit = e => {
  e.preventDefault()
  if (busy) return
  token = select.value || input.value.trim()
  input.value = ''
  cursor = 0
  previous = notice.textContent = ''
  offline = false
  ring.hidden = true
  main.replaceChildren()
  try {
    audio ||= new AudioContext()
    audio.resume().catch(()=>{})
  } catch { /* The visual pulse works without audio. */ }
  refresh()
}
setInterval(()=>refresh(),3000)
setInterval(beep,5000)
