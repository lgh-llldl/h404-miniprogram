'use strict'
const assert = require('node:assert/strict')
const { findFood, foodImage } = require('../data/menu')
const { goodsUrl, menuUrl } = require('../utils/nav')
const app = require('../app.json')
const { foods, art, slides, extra, motion, spotlight, tabs, menuRoute, resolveAction } =
  require('../components/h404-ad-showcase/ad-campaigns')

const fs = require('node:fs')
const path = require('node:path')
const dir = path.resolve(__dirname, '../components/h404-ad-showcase')
const files = fs.readdirSync(dir).sort()
assert.deepEqual(files, ['ad-campaigns.js', 'index.js', 'index.json', 'index.wxml', 'index.wxss'])
const source = files.map(file => fs.readFileSync(path.join(dir, file), 'utf8')).join('\n')
assert.match(source, /class="brand">H404</)
assert.doesNotMatch(source, /data:(image|video)|https?:\/\/[\w.]+/i)
assert.doesNotMatch([source, JSON.stringify({ slides, extra, motion, spotlight }),
  fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8')].join('\n').normalize('NFKC'),
  /麦当劳|麥當勞|金拱门|麦乐鸡|mcdonald|麦当当|肯德基|肯德基爷爷|k[\s.-]*f[\s.-]*c|肯悦|桑德斯|colonel|burger\s*king|汉堡王|必胜客|pizza\s*hut|星巴克|starbucks|可口可乐|coca[\s-]*cola|乐事|lay['’]?s\b|百事|pepsi|魔芋爽|茄皇/i)
const pages = new Set(app.pages.map(p => '/' + p))
for (const pack of app.subPackages) {
  for (const page of pack.pages) pages.add('/' + pack.root + '/' + page)
}
const tabPaths = app.tabBar.list.map(t => '/' + t.pagePath)
assert.deepEqual(tabs.slice().sort(), tabPaths.sort(), 'tabBar drift')
tabs.forEach(t => assert.ok(pages.has(t), t))
assert.equal(menuRoute, menuUrl())
const ids = new Set()
for (const [key, item] of Object.entries(foods)) {
  const source = findFood(item.id)
  assert.ok(source, 'Unknown id ' + item.id)
  assert.ok(!ids.has(item.id), 'Duplicate ' + item.id)
  ids.add(item.id)
  for (const field of ['id', 'name', 'price']) {
    assert.equal(item[field], source[field], key + '.' + field)
  }
  assert.equal(item.suffix, source.suffix || '', key + '.suffix')
  assert.equal(item.key, key)
  assert.equal(item.amount, '¥' + source.price + (source.suffix || ''))
  assert.equal(item.route, goodsUrl(source.id))
  assert.equal(item.local, foodImage(source.id))
  assert.match(item.local, /^\/assets\/(?:menu|foods)\/[\w-]+\.(?:jpg|png|webp)$/)
  assert.ok(fs.statSync(path.join(__dirname, '..', item.local)).size > 0, item.local)
  assert.equal(art[key].food, key)
  assert.ok(pages.has(item.route.split('?')[0]))
  assert.ok(!('originalPrice' in item))
  console.log(item.id, item.name, item.amount)
}
for (const [key, pic] of Object.entries(art)) {
  assert.ok(foods[pic.food], 'Bad photo mapping ' + key)
  assert.match(pic.file, /^[a-z0-9-]+\.(webp|jpg)$/)
}
const used = new Set()
let taps = 0
function check(slot, i, j, food, route) {
  const a = resolveAction(slot, i, j)
  assert.ok(a && a.route, slot)
  assert.equal(a.slot, slot)
  assert.equal(a.route, route)
  assert.ok(pages.has(route.split('?')[0]), 'Unregistered ' + route)
  assert.equal(a.isTab, tabPaths.includes(route))
  if (food) {
    assert.equal(food, foods[food.key], 'Use catalog object')
    assert.equal(a.route, goodsUrl(food.id))
    assert.equal(a.foodId, food.id)
    used.add(food.id)
  } else {
    assert.ok(route === menuUrl() || tabPaths.includes(route), 'Unexpected CTA ' + route)
    assert.equal(a.foodId, '')
  }
  taps++
}
assert.deepEqual(slides.map(s => s.cards.map(card => card.food.id)), [
  ['vegan-set', 'cheese-fire-noodle-box', 'chaoshan-meat-roll-rice'], ['solo', 'couple', 'bucket-4']
])
assert.deepEqual([extra.food.id, motion.food.id, spotlight.food.id],
  ['fried-chicken-feast', 'cheese-fire-noodle-box', 'pork-trotter-rice'])
assert.deepEqual(slides.map(s => s.route), [menuUrl(), goodsUrl('bucket-4')])
assert.equal(Object.keys(art).length, 13)
slides.forEach((s, i) => {
  assert.equal(s.cards.length, 3, s.key)
  assert.ok(!('dateLine' in s), s.key)
  assert.equal(!!s.dates.start, !!s.dates.end)
  s.cards.forEach(({ food }, j) => check('card', i, j, food, food.route))
  check('cta', i, null, Object.values(foods).find(f => f.route === s.route), s.route)
})
for (const [slot, { food }] of Object.entries({ extra, motion, spotlight })) {
  check(slot, null, null, food, food.route)
}
assert.deepEqual(used, ids)
assert.equal(motion.stripes.length, 3)
assert.equal(new Set(motion.tiles.map(t => t.key)).size, 4)
assert.equal(motion.tiles.length, 4)
for (const k of ['dip', ...motion.stripes, ...motion.tiles.map(t => t.key)]) {
  assert.equal(art[k].food, motion.food.key, 'Wrong dish in film ' + k)
}
console.log('OK', ids.size, 'foods,', taps, 'actions,', tabs.length, 'tabs,', Object.keys(art).length, 'photo slots')
