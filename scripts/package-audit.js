// Raw tracked bytes only. DevTools may filter and transform these files.
const fs=require('node:fs'),assert=require('node:assert/strict')
const files=require('node:child_process').execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean)
for(const base of ['', 'backend/workbench/']){
 const config=require('../'+base+'project.config.json')
 const root=base+(config.miniprogramRoot||'')
 const app=require('../'+root+'app.json')
 const ignore=config.packOptions?.ignore||[]
 const included=new Set(files.filter(f=>f.startsWith(root)).map(f=>f.slice(root.length)).filter(f=>
   !ignore.some(x=>x.type==='suffix'?f.endsWith(x.value):x.type==='folder'?f.startsWith(x.value+'/'):f===x.value)
   && /\.(js|json|wxml|wxss|jpg|jpeg|webp|gif|png|svg)$/i.test(f)&&!f.startsWith('.')&&f!=='project.config.json'))
 const groups={}
 const sources=[]
 for(const f of included){
   assert(!/(^|\/)(backend|scripts|tests|node_modules|logs)\//.test(f),f)
   const part=app.subPackages?.find(p=>f.startsWith(p.root+'/'))?.root||'main'
   const g=groups[part]??={media:0,js:0,markup:0,total:0}
   const n=fs.statSync(root+f).size
   const code=/\.(js|json|wxml|wxss)$/.test(f)
   g[code?(f.endsWith('.js')?'js':'markup'):'media']+=n
   g.total+=n
   if(code)sources.push(fs.readFileSync(root+f,'utf8'))
 }
 for(const page of [...app.pages,...(app.subPackages||[]).flatMap(p=>p.pages.map(f=>p.root+'/'+f))])
   for(const ext of ['js','wxml']) assert(included.has(page+'.'+ext),page)
 for(const m of sources.join('\n').matchAll(/\/(assets\/[a-z0-9_./-]+\.(?:png|jpg|svg|webp))/ig))assert(included.has(m[1]),m[1])
 if(!base){
   const forum=fs.readFileSync('pages/forum/forum.js','utf8')
   const template=fs.readFileSync('pages/forum/forum.wxml','utf8')
   assert(template.includes('/pages/forum/images/{{item.avatar}}.jpg'))
   const names=[...forum.matchAll(/avatar: "([^"]+)"/g)].map(m=>m[1])
   for(const name of [...names,'talk','horn','fire','likes','reply']){
     const image='pages/forum/images/'+name+'.jpg'
     assert(included.has(image)&&!included.has('assets/'+name+'.jpg'),image)
     assert(fs.readFileSync(image).equals(fs.readFileSync('assets/'+name+'.jpg')))
   }
   const bg=require('../data/homeBackground')
   for(const c of bg.characters)for(const f of [c.src,c.handsSrc])assert(included.has(f.slice(1)),f)
   const store=[...included].filter(f=>/^pages\/store\/\d\d-.*\.jpg$/.test(f))
   assert.equal(store.length,9)
   assert(included.has('pages/menu/suanmeitang.png')&&included.has('pages/help/tree.jpg'))
 }
 console.log(root||'customer',groups)
}
