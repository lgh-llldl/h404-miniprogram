'use strict'
// Dependency-free smoke tests, no device or network. Run with Node 18+.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const dir = path.join(__dirname, '../components/h404-ad-showcase')
const config = require(path.join(dir, 'ad-campaigns'))
let component
global.Component = options => { component = options }
require(path.join(dir, 'index'))
const home = require('../pages/index/index.json')

function markup(file, methods) {
  const markup = fs.readFileSync(file, 'utf8')
  const stack = []
  const token = /<(\/?)([\w-]+)((?:"[^"]*"|[^">])*)>/g
  for (const [, end, tag, attrs] of markup.matchAll(token)) {
    if (end) {
      assert.equal(stack.pop(), tag, 'Unbalanced ' + file)
      continue
    }
    if (!attrs.endsWith('/')) stack.push(tag)
    for (const [, fn] of attrs.matchAll(/(?:bind|catch):?[a-z]+="(\w+)"/g)) {
      assert.equal(typeof methods[fn], 'function', fn)
    }
    if (/(?:bind|catch)tap=/.test(attrs)) {
      assert.match(attrs, /aria-role="button"/)
      assert.match(attrs, /aria-label="[^"]+"/)
    }
  }
  assert.deepEqual(stack, [])
  assert.match(markup, /<view /)
  console.log('WXML OK', path.relative(__dirname, file))
}
markup(path.join(dir, 'index.wxml'), component.methods)
assert.equal(home.navigationStyle, 'custom')
assert.equal(home.usingComponents['h404-ad-showcase'], '/components/h404-ad-showcase/index')
const host = fs.readFileSync(path.join(__dirname, '../pages/index/index.wxml'), 'utf8')
const slots = host.match(/<h404-ad-showcase\b[^>]*\/>/g)
assert.equal(slots.length, 1)
assert.match(host, /<view class="promo">\s*<view class="promo-clip">\s*<swiper class="promo-carousel"/)
const [centerSlot] = slots
assert.match(centerSlot, /section="center".*video-src="{{adVideo}}"[^>]*poster="{{adPoster}}"/)
assert.match(centerSlot, /navigate="{{true}}"/)
assert.match(centerSlot, /asset-base="{{adBase}}"/)
assert.match(centerSlot, /reduced-motion="{{reduceAds}}"/)
assert.doesNotMatch(centerSlot, /bind:?adtap/)
const template = fs.readFileSync(path.join(dir, 'index.wxml'), 'utf8')
assert.equal(template.match(/<swiper\b(?!-)/g).length, 1)
assert.doesNotMatch(template, /档期待确认|\b(?:dateLine|dates)\b/)
assert.match(template, /autoplay="{{cycling}}" interval="4800" duration="{{still \? 0 : 420}}"/)
assert.match(template, /bindtouchstart="hold" bindtouchend="release" bindtouchcancel="release"/)
assert.match(template, /wx:for="{{slide.cards}}"[^>]*data-slide="{{page}}" data-column="{{index}}" bindtap="open"/)
assert.match(template, /class="film {{rolling \? '' : 'frozen'}}"/)
assert.match(template, /binderror="imageError"/)
assert.doesNotMatch(template, /[¥￥]\s*\d|originalPrice/)
assert.ok(template.includes('>{{item.food.name}}</view>'))
assert.ok(template.includes('¥<text class="digits">{{item.food.price}}</text>{{item.food.suffix}}'))
for (const slot of ['extra', 'motion', 'spotlight']) {
  const visible = template.replace(/aria-label="[^"]*"/g, '')
  assert.ok(visible.includes('{{' + slot + '.food.name}}'))
  assert.ok(visible.includes('{{' + slot + '.food.amount}}'))
}
assert.match(template, /catchtap="dismiss"/)
assert.match(centerSlot, /bind:dismiss="hideAd"/)
assert.equal(template.match(/data-slot="motion"/g).length, 3)
assert.doesNotMatch(fs.readFileSync(path.join(dir, 'index.js'), 'utf8'), /setInterval|setTimeout/)

let contextState = ''
const events = []
const calls = []
global.wx = {
  createVideoContext(id, owner) {
    assert.equal(id, 'h404Reel')
    assert.ok(owner.data.useVideo)
    return { play() { contextState = 'running' }, pause() { contextState = 'paused' } }
  },
  navigateTo: options => calls.push(['push', options]),
  switchTab: options => calls.push(['tab', options]),
  showToast: options => calls.push(['toast', options])
}

function mount(props = {}, width = 1) {
  const data = structuredClone(component.data)
  for (const [key, prop] of Object.entries(component.properties)) data[key] = prop.value
  Object.assign(data, props)
  const instance = {
    ...component.methods, data, width,
    triggerEvent(name, detail) {
      assert.equal(name, 'adtap')
      events.push(detail)
    },
    setData(changes, done) {
      for (const [key, value] of Object.entries(changes)) {
        const keys = key.split('.')
        const last = keys.pop()
        keys.reduce((obj, k) => obj[k], this.data)[last] = value
      }
      if (done) done()
    },
    createSelectorQuery() {
      const owner = this
      return {
        select() { return this },
        boundingClientRect(fn) { this.fn = fn; return this },
        exec() { this.fn({ width: owner.width }) }
      }
    },
    createIntersectionObserver() {
      const owner = this
      return {
        relativeToViewport() { return this },
        observe(selector, fn) {
          assert.equal(selector, '.film')
          owner.ratio = r => fn({ intersectionRatio: r })
        },
        disconnect() { owner.disconnected = true }
      }
    }
  }
  for (const name of ['attached', 'ready']) component.lifetimes[name].call(instance)
  return instance
}
const tap = dataset => ({ currentTarget: { dataset } })
const hide = instance => component.pageLifetimes.hide.call(instance)
const show = instance => component.pageLifetimes.show.call(instance)
const detach = instance => component.lifetimes.detached.call(instance)
const status = (instance, cycling, rolling, useVideo) => {
  const d = instance.data
  assert.deepEqual([d.cycling, d.rolling, d.useVideo], [cycling, rolling, useVideo])
}
const all = mount({ localAssets: false })
status(all, true, false, false)
assert.equal(all.data.photos.pork.src, '')
all.ratio(1)
all.hold()
status(all, false, true, false)
all.changed({ detail: { current: 1 } })
assert.equal(all.data.current, 1)
all.release()
status(all, true, true, false)
all.togglePause()
all.select(tap({ page: 0 }))
assert.equal(all.data.current, 0)
hide(all)
show(all)
status(all, false, false, false)
all.togglePause()
status(all, true, true, false)
all.open(tap({ slot: 'card', slide: 1, column: 0 }))
assert.equal(events[0].foodId, 'solo')
assert.equal(calls.length, 0)
all.hold()
hide(all)
status(all, false, false, false)
all.open(tap({ slot: 'motion' }))
assert.equal(events.length, 1)
show(all)
status(all, true, true, false)
all.width = 2
show(all)
status(all, false, false, false)
assert.ok(all.data.still)
detach(all)
assert.ok(all.disconnected)

const top = mount({ section: 'top', navigate: true })
status(top, true, false, false)
assert.equal(top.ratio, undefined)
for (const current of [1, 0, 1, 0]) {
  top.hold()
  status(top, false, false, false)
  top.changed({ detail: { current } })
  assert.equal(top.data.current, current)
  top.release()
  status(top, true, false, false)
}
const film = mount({ section: 'center' })
film.ratio(1)
status(film, false, true, false)
top.togglePause()
hide(top)
show(top)
status(top, false, false, false)
status(film, false, true, false)
top.togglePause()
film.ratio(0)
status(film, false, false, false)
for (const [key, asset] of Object.entries(config.art)) {
  const pic = film.data.photos[key]
  assert.equal(pic.src, config.foods[asset.food].local)
  film.imageError(tap({ key, src: pic.src }))
  assert.equal(pic.src, '')
  assert.ok(pic.icon)
}
let dismissed = false
film.triggerEvent = name => { dismissed = name === 'dismiss' }
film.dismiss()
assert.ok(dismissed)
detach(film)
assert.ok(film.disconnected)
top.open(tap({ slot: 'cta', slide: 0 }))
top.open(tap({ slot: 'extra' }))
assert.equal(calls.length, 1)
assert.equal(calls[0][0], 'push')
assert.equal(calls[0][1].url, config.menuRoute)
calls[0][1].fail()
assert.equal(calls[1][0], 'toast')
const original = config.slides[0].route
config.slides[0].route = config.tabs[4]
top.open(tap({ slot: 'cta', slide: 0 }))
assert.equal(calls[2][0], 'tab')
assert.equal(calls[2][1].url, config.tabs[4])
config.slides[0].route = original
detach(top)

const base = 'https://assets.invalid/food/'
const center = mount({ section: 'center', assetBase: base, videoSrc: 'box.mp4' })
const pics = center.data.photos
assert.equal(pics.pork.src, base + 'pork-trotter-rice.webp')
assert.equal(center.data.cover, base + 'dip.webp')
const err = tap({ key: 'pork', src: pics.pork.src })
center.imageError(err)
center.imageError(err)
assert.equal(pics.pork.src, config.foods.pork.local)
center.imageError(tap({ key: 'pork', src: pics.pork.local }))
assert.equal(pics.pork.src, '')
status(center, false, false, false)
center.ratio(.8)
status(center, false, true, true)
assert.equal(contextState, 'running')
center.ratio(0)
assert.equal(contextState, 'paused')
center.ratio(1)
hide(center)
status(center, false, false, true)
assert.equal(contextState, 'paused')
show(center)
assert.equal(contextState, 'running')
center.togglePause()
assert.equal(contextState, 'paused')
center.togglePause()
center.videoError(tap({ src: 'stale' }))
status(center, false, true, true)
center.videoError(tap({ src: base + 'box.mp4' }))
status(center, false, true, false)
assert.equal(contextState, 'paused')
center.data.videoSrc = base + 'new.mp4'
center.loadArt()
status(center, false, true, true)
detach(center)
center.ratio(1)
assert.equal(contextState, 'paused')
const still = mount({ videoSrc: base + 'box.mp4', reducedMotion: true })
still.ratio(1)
status(still, false, false, false)
detach(still)
console.log('OK mock lifecycle, motion, navigation, data events, remote and local failures')

// Engineering estimates only. Native component clipping still needs a device.
const css = fs.readFileSync(path.join(dir, 'index.wxss'), 'utf8')
function rpx(rule, prop) {
  const start = css.indexOf('\n' + rule + ' {')
  assert.ok(start >= 0, rule)
  const value = css.slice(start, css.indexOf('}', start)).split(prop + ': ')[1]
  assert.ok(value && /^\d+rpx/.test(value), rule + ' ' + prop)
  return parseInt(value, 10)
}
for (const width of [320, 360, 375, 390, 430]) {
  const unit = width / 750
  const left = (706 - rpx('.cta', 'width')) * unit / 2
  const dots = rpx('.pages', 'left') * unit +
    config.slides.length * Math.max(44, rpx('.page-key', 'width') * unit)
  assert.ok(left > dots, 'Overlapping controls at ' + width)
  const ctaTop = 22 + 34 + 6 + 72 + 40 + 18 + 310 + 18
  const remaining = rpx('.hero, .carousel, .sheet', 'height') - ctaTop
  assert.ok(remaining * unit > Math.max(44, rpx('.cta', 'height') * unit))
}
const frames = {}
for (const [, name, body] of css.matchAll(/@keyframes ([\w-]+) \{([^]*?)\n\}/g)) {
  const values = {}
  for (const [, points, declarations] of body.matchAll(/([\d%., ]+) \{([^}]+)\}/g)) {
    for (const d of declarations.trim().split(';').filter(Boolean)) {
      assert.ok(['transform', 'opacity'].includes(d.trim().split(':')[0]), name)
    }
    const opacity = declarations.match(/opacity: (\d)/)
    if (opacity) for (const point of points.split(',')) values[parseFloat(point)] = Number(opacity[1])
  }
  if (Object.keys(values).length) frames[name] = values
}
assert.match(css, /animation-duration: 5s;/)
for (const [i, phase] of ['title', 'dip', 'split', 'grid', 'end'].entries()) {
  const active = Object.keys(frames).filter(name => {
    const previous = Object.keys(frames[name]).map(Number).filter(t => t <= i * 20 + 10)
    return frames[name][Math.max(...previous)] === 1
  })
  assert.deepEqual(active, ['h404-' + phase])
}
console.log('OK static CTA clearances at five widths and five keyframe phases')
