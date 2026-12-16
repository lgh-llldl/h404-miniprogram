const fs = require('node:fs')
const excluded = ['.git', ...require('../app.json').subPackages.map(p=>p.root),
  ...require('../project.config.json').packOptions.ignore.map(p=>p.value)]
function size(dir) {
  return fs.readdirSync(dir || '.').reduce((total,file)=>{
    const path = dir ? dir+'/'+file : file
    if (excluded.includes(path)) return total
    const stat = fs.statSync(path)
    return total + (stat.isDirectory() ? size(path) : stat.size)
  },0)
}
const bytes = size('')
console.log(bytes,'main package source bytes')
if (bytes >= 2000000) process.exitCode = 1
