const { findFood, foodImage } = require('../../data/menu')
const { menuUrl, goodsUrl } = require('../../utils/nav')

// Keep the ad copy separate from the menu's names, prices and local images.
const foods = {
  tofu: { id: 'vegan-set', icon: '🥦' },
  noodles: { id: 'cheese-fire-noodle-box', icon: '🍜' },
  roll: { id: 'chaoshan-meat-roll-rice', icon: '🍚' },
  solo: { id: 'solo', icon: '🍗' },
  couple: { id: 'couple', icon: '🍱' },
  bucket: { id: 'bucket-4', icon: '🪣' },
  feast: { id: 'fried-chicken-feast', icon: '🍗' },
  pork: { id: 'pork-trotter-rice', icon: '🍚' }
}

const menuRoute = menuUrl()
const tabs = ['/pages/index/index', '/pages/inbox/index', '/pages/play/play',
  '/pages/orders/orders', '/pages/profile/profile']
const art = {}

Object.keys(foods).forEach(key => {
  const f = foods[key]
  const { name, price, suffix = '' } = findFood(f.id)
  Object.assign(f, {
    key, name, price, suffix, amount: '¥' + price + suffix,
    route: goodsUrl(f.id), local: foodImage(f.id)
  })
  art[key] = { file: f.id + '.webp', food: key }
})

const slides = [
  {
    key: 'bell', title: '下课，先开饭', subtitle: '最后一道选择题，今天吃哪盒？',
    dates: { start: '', end: '' },
    cards: [
      { tag: '清爽派', food: foods.tofu },
      { tag: '嗜辣派', food: foods.noodles },
      { tag: '米饭派', food: foods.roll }
    ],
    cta: '翻开菜单', route: menuRoute
  },
  {
    key: 'room', title: '今晚几人局？', subtitle: '寝室群里报个数，筷子我来摆。',
    dates: { start: '', end: '' },
    cards: [
      { tag: '一人追剧', food: foods.solo },
      { tag: '两人对坐', food: foods.couple },
      { tag: '四人围桌', food: foods.bucket }
    ],
    cta: '看看四人桶', route: foods.bucket.route
  }
]

function dateLine(dates) {
  const { start, end } = dates
  return start && end ? start + ' — ' + end + ' · 待确认' : '档期待确认'
}
slides.forEach(slide => { slide.dateLine = dateLine(slide.dates) })

const extra = { title: '室友说，只尝一块', tag: '寝室加菜', food: foods.feast }
const spotlight = { title: '午休前的软着陆', line: '软糯卤猪脚，配一口饭。', food: foods.pork }

// Four details of one box. No selectable variants or shared-price promotion.
const motion = {
  food: foods.noodles, title: '这盒，拉丝了！', kicker: '课间五秒', dip: '蘸一下，拉起来',
  badge: '整盒', outro: '下课见，趁热吃。', stripes: ['chicken', 'cheese', 'noodle'],
  tiles: [
    { key: 'cheese', note: '拉丝 ↘', icon: '🧀' },
    { key: 'noodle', note: '↙ 热辣', icon: '🍜' },
    { key: 'chicken', note: '酥香 ↗', icon: '🍗' },
    { key: 'fries', note: '↖ 金脆', icon: '🍟' }
  ]
}
motion.tiles.forEach(t => { art[t.key] = { file: t.key + '.webp', food: 'noodles', icon: t.icon } })
art.dip = { file: 'dip.webp', food: 'noodles', icon: '🧀' }

function resolveAction(slot, slideIndex, column) {
  const slide = slides[slideIndex]
  let route
  if (slot === 'card' && slide && slide.cards[column]) route = slide.cards[column].food.route
  if (slot === 'cta' && slide) route = slide.route
  if (slot === 'extra') route = extra.food.route
  if (slot === 'motion') route = motion.food.route
  if (slot === 'spotlight') route = spotlight.food.route
  if (!route) return null
  const product = Object.keys(foods).find(key => foods[key].route === route)
  return {
    slot, campaign: slot === 'card' || slot === 'cta' ? slide.key : slot,
    foodId: product ? foods[product].id : '', route, isTab: tabs.indexOf(route) !== -1
  }
}

module.exports = { foods, art, slides, extra, spotlight, motion, dateLine, tabs, menuRoute, resolveAction }
