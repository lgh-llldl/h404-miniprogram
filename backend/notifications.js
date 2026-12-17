// Synchronous v1 adapter contract: send(message) succeeds or throws.
// Providers must deduplicate by message.key across crash recovery.
class MockAdapter {
  constructor(failures = 0) {
    this.failures = failures
    this.sent = []
    this.attempts = []
  }
  send(message) {
    this.attempts.push(message)
    if (this.failures > 0) {
      this.failures--
      throw Error('simulated failure')
    }
    this.sent.push(message)
  }
}
const mocks = () => Object.fromEntries(['wecom','sms','wechat_subscribe'].map(c => [c,new MockAdapter()]))

function notifications(db, now, templates) {
  const queue = db.outbox ??= []
  const keys = new Set(queue.map(m=>m.key))
  const admin = db.users.find(u => u.role === 'admin')
  const staff = p => db.users.filter(u => u.store === p.store && u.role === 'merchant' && u.duty !== false)
  function enqueue(user,id,type,detail={},channel='wecom') {
    const key = JSON.stringify([channel,user.id,id,type,detail.part,detail.version,detail.source])
    if (keys.has(key)) return
    keys.add(key)
    const link = channel === 'wecom' && !['withdraw','stop'].includes(type)
      ? '/workbench/?role='+user.role+'&id='+id : undefined
    queue.push({key,seq:queue.length+1,to:user.id,id,type,link,channel,at:now,
      ...detail,status:'pending',attempts:0,due:now})
  }
  function urgent(o,type,detail) {
    enqueue(admin,o.id,type,{urgent:true,...detail})
  }
  function change(o,action,part,previous) {
    if (action === 'notify') {
      o.paidAt = now
      enqueue(admin,o.id,'paid')
      for (const p of o.parts) {
        const team = staff(p)
        if (!team.length) urgent(o,'no_staff',{part:p.id})
        for (const u of team) enqueue(u,p.id,'new')
      }
    }
    if (action === 'assign' || action === 'reassign') {
      o.assignedAt = now
      o.confirmed = false
      o.version = (o.version || 0)+1
      if (previous) enqueue({id:previous},o.id,'withdraw',{version:o.version})
      enqueue({id:o.runner,role:'runner'},o.id,'dispatch',{version:o.version})
    }
    if (action === 'reject') urgent(o,'rejected',{part:part.id})
    if (['reject','cancel'].includes(action) && o.runner) enqueue({id:o.runner},o.id,'stop')
    const type = {reject:'cancelled',cancel:'cancelled',refund:'refunded',deliver:'delivered'}[action]
    const customer = db.users.find(u => u.id === o.customer)
    if (type && templates[type] && customer.subscribed)
      enqueue(customer,o.id,type,{template:templates[type]},'wechat_subscribe')
  }
  const active = o => ['pending','accepted','ready','delivering'].includes(o.state)
  function timers() {
    for (const o of db.orders) {
      if (!active(o)) continue
      // Start deadlines for snapshots created before notification timestamps existed.
      o.paidAt ??= now
      if (o.runner) {
        o.assignedAt ??= now
        o.version ??= 1
      }
      for (const p of o.parts) {
        if (p.state !== 'pending') continue
        if (now-o.paidAt >= 60000 && !(db.reminded ??= {})[p.id]) {
          db.reminded[p.id] = true
          for (const u of staff(p)) enqueue(u,p.id,'remind')
        }
        if (now-o.paidAt >= 120000) urgent(o,'merchant_timeout',{part:p.id})
      }
      if (o.runner && !o.confirmed && now-o.assignedAt >= 60000)
        urgent(o,'runner_timeout',{version:o.version})
    }
  }
  function obsolete(m) {
    if (m.channel === 'sms') return queue[m.source-1].ack
    if (m.channel === 'wechat_subscribe') return !db.users.find(u => u.id === m.to).subscribed
    if (m.type === 'dispatch') return !db.orders.some(o => o.id === m.id &&
      o.version === m.version && active(o) && !o.confirmed)
    if (['new','remind'].includes(m.type)) return !db.users.some(u=>u.id===m.to && u.duty!==false) ||
      !db.orders.some(o => o.parts.some(p => p.id === m.id && p.state === 'pending'))
    return false
  }
  function flush(adapters,save) {
    for (const m of queue) {
      if (m.ack) continue
      if (m.status === 'pending' && m.due <= now) {
        if (obsolete(m)) {
          m.status = 'obsolete'
          continue
        }
        m.attempts++
        try {
          adapters[m.channel].send(structuredClone(m))
          m.status = 'sent'
        } catch {
          if (m.attempts >= 3) m.status = 'failed'
          else m.due = now+5000
        }
      }
      if (m.channel === 'wecom' && (m.status === 'failed' || m.urgent && now-m.at >= 60000)) {
        const size = queue.length
        enqueue(admin,m.id,'fallback',{source:m.seq,reason:m.type},'sms')
        if (queue.length !== size) save()
      }
    }
  }
  return {change,timers,flush,obsolete}
}
module.exports = {notifications,mocks,MockAdapter}
