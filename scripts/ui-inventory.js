// Run from the checkout root. Counts template declarations, not rendered instances.
const fs=require('node:fs'),path=require('node:path')
global.wx={getStorageSync(){},getAccountInfoSync(){return {miniProgram:{envVersion:'develop'}}}}
global.getApp=()=>({globalData:{}})
const problems=[]
for(const root of ['.','backend/workbench/miniprogram']){
  const app=JSON.parse(fs.readFileSync(root+'/app.json'))
  const pages=[...app.pages,...(app.subPackages||[]).flatMap(p=>p.pages.map(x=>p.root+'/'+x))]
  const tabs=app.tabBar?.list.map(x=>x.pagePath)||[]
  const entries=new Set([...pages,...(app.tabBar?.custom?['custom-tab-bar/index']:[])])
  let count=0
  for(const file of entries){
    const base=path.resolve(root,file)
    const config=fs.existsSync(base+'.json')?require(base+'.json'):{}
    for(const ref of Object.values({...app.usingComponents,...config.usingComponents})){
      entries.add(ref.startsWith('/')?ref.slice(1):path.normalize(path.join(path.dirname(file),ref)))
    }
    let page
    global.Page=p=>page=p
    global.Component=c=>page=c.methods||{}
    require(base+'.js')
    if(!page)throw Error(file)
    const views=new Set([base+'.wxml'])
    for(const view of views){
    const w=fs.readFileSync(view,'utf8').replace(/<!--[\s\S]*?-->/g,s=>' '.repeat(s.length).split('').map((_,i)=>s[i]==='\n'?'\n':' ').join(''))
    console.log('\n## '+root+'/'+file)
    const stack=[]
    for(const m of w.matchAll(/<(\/?)([\w-]+)\b(?:"[^"]*"|'[^']*'|[^'">])*>/g)){
      const tag=m[0], type=m[2]
      if(m[1]){
        const open=stack.pop()
        if(open!==type)problems.push([view,'mismatched tag',open,tag])
        continue
      }
      if(!tag.endsWith('/>'))stack.push(type)
      if(type==='include'||type==='import')views.add(path.resolve(path.dirname(view),tag.match(/src="([^"]+)"/)[1]))
      if(tag.includes('data-path=')){
        const url=tag.match(/data-path="\/([^"]+)"/)[1]
        if(!tabs.includes(url))problems.push([file,url])
      }
      const events=[...tag.matchAll(/\s((?:capture-)?(?:bind|catch):?[\w-]+)=["']([^"']+)["']/g)]
      if(!events.length&&!['button','navigator','form'].includes(type))continue
      count++
      const line=w.slice(0,m.index).split('\n').length
      console.log('- '+path.basename(view)+' L'+line+' '+tag.replace(/\s+/g,' '))
      for(const [,event,handler] of events)if(typeof page[handler]!=='function')problems.push([root,file,line,event,handler])
      if(type==='button'&&!events.length&&!/open-type|form-type/.test(tag))problems.push([file,line,'button'])
      if(type==='navigator'){
        const url=tag.match(/url="([^"]+)"/)?.[1].split('?')[0].slice(1)
        if(!pages.includes(url)||tabs.includes(url)!==tag.includes('switchTab'))problems.push([file,line,url])
      }
    }
    if(stack.length)problems.push([view,'unclosed tags',stack])
  }
    }
  console.error(root,pages.length,'pages',entries.size-pages.length,'components',count,'interactive tags')
}
console.error(problems)
if(problems.length)process.exitCode=1
