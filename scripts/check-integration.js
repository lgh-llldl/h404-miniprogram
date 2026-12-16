const assert = require('node:assert/strict')
const fs = require('node:fs')
const read = path=>fs.readFileSync(path,'utf8')
const app = require('../app.json')
const baseline = process.argv[2] && JSON.parse(process.argv[2])
const {subPackages,...main} = app
if (baseline) { delete baseline.subPackages; assert.deepEqual(main,baseline) }
const pages = main.pages.concat(subPackages.flatMap(s=>s.pages.map(p=>s.root+'/'+p)))
for (const path of pages) {
  for (const ext of ['js','wxml','wxss','json']) assert.ok(fs.existsSync(path+'.'+ext),path+'.'+ext)
  if (!/^(demo\/|pages\/(orders|order-detail|checkout)\/)/.test(path)) continue
  const js = read(path+'.js')
  for (const [,method] of read(path+'.wxml').matchAll(/(?:bind|catch):?\w+="(\w+)"/g)) {
    assert.ok(js.includes(method+'('),path+' missing '+method)
  }
}
for (const path of fs.readdirSync(".", {recursive:true}).filter(p=>!p.startsWith(".git/"))) {
  if (!/\.(js|json|wxml|wxss)$/.test(path)) continue
  if (path.endsWith('.json')) JSON.parse(read(path))
  if (path.endsWith('.js')) new (require("node:vm").Script)(read(path),{filename:path})
  if (!/^(backend|scripts|docs)\//.test(path)) assert.doesNotMatch(read(path),/alipay|支付宝/i,path)
}
console.log('Integration static checks passed')
