const { foods, slides, art, extra, motion, spotlight, resolveAction } = require('./ad-campaigns')

function remote(base, file) {
  if (/^https:\/\//i.test(file)) return file
  if (!/^https:\/\//i.test(base) || !file) return ''
  return base.replace(/\/+$/, '') + '/' + file.replace(/^\/+/, '')
}

function pictures(base, localAssets) {
  const result = {}
  Object.keys(art).forEach(key => {
    const asset = art[key]
    const food = foods[asset.food]
    const local = localAssets ? food.local : ''
    result[key] = {
      key, local, src: remote(base, asset.file) || local, icon: asset.icon || food.icon
    }
  })
  return result
}

Component({
  properties: {
    section: { type: String, value: 'all' },
    navigate: { type: Boolean, value: false },
    assetBase: { type: String, value: '' },
    localAssets: { type: Boolean, value: true },
    videoSrc: { type: String, value: '' },
    poster: { type: String, value: '' },
    reducedMotion: { type: Boolean, value: false }
  },
  data: {
    slides, extra, motion, spotlight, photos: {}, current: 0,
    paused: false, touching: false, cycling: false, rolling: false, still: false,
    filmUrl: '', cover: '', useVideo: false
  },
  observers: {
    'assetBase, localAssets, videoSrc, poster'() {
      if (this._mounted) this.loadArt()
    },
    reducedMotion() {
      if (this._mounted) this.syncMotion()
    },
    section() {
      if (this._ready) this.watchFilm()
    }
  },
  lifetimes: {
    attached() {
      this._mounted = true
      this._visible = true
      this.loadArt()
    },
    ready() {
      this._ready = true
      this.watchFilm()
      this.readPreference()
    },
    detached() {
      this._mounted = this._ready = this._visible = false
      if (this._observer) this._observer.disconnect()
      this._observer = null
      this.stopVideo()
    }
  },
  pageLifetimes: {
    hide() {
      this._visible = false
      this.stopVideo()
      this.syncMotion()
    },
    show() {
      this._visible = true
      this._opening = false
      if (this._ready) this.readPreference()
    }
  },
  methods: {
    loadArt() {
      const { assetBase, localAssets, videoSrc, poster } = this.data
      const photos = pictures(assetBase, localAssets)
      this._failed = false
      this.setData({
        photos, filmUrl: remote(assetBase, videoSrc),
        cover: remote(assetBase, poster) || photos.dip.src
      })
      this.syncMotion()
    },
    imageError(e) {
      const { key, src } = e.currentTarget.dataset
      const pic = this.data.photos[key]
      // Several panels can share one source. Ignore stale or duplicate failures.
      if (!this._mounted || !pic || !src || src !== pic.src) return
      const next = src === pic.local ? '' : pic.local
      const patch = { ['photos.' + key + '.src']: next }
      if (key === 'dip' && this.data.cover === src) patch.cover = next
      this.setData(patch)
    },
    readPreference() {
      // Read one CSS media-query sentinel on entry, never on scroll.
      if (!this.createSelectorQuery) return this.applyPreference(false)
      this.createSelectorQuery().select('.preference').boundingClientRect(rect => {
        this.applyPreference(!!rect && rect.width > 1.5)
      }).exec()
    },
    applyPreference(reduce) {
      if (!this._mounted) return
      this._checked = true
      this._reduce = reduce
      this.syncMotion()
    },
    watchFilm() {
      if (this._observer) this._observer.disconnect()
      this._observer = null
      this._inFrame = this._seen = false
      this.syncMotion()
      if (this.data.section === 'top') return
      if (!this.createIntersectionObserver) {
        this._inFrame = this._seen = true
        return this.syncMotion()
      }
      const observer = this.createIntersectionObserver({ thresholds: [0, 0.01] })
      this._observer = observer
      observer.relativeToViewport().observe('.film', res => {
        if (!this._mounted || this._observer !== observer) return
        this._inFrame = res.intersectionRatio >= 0.01
        if (this._inFrame) this._seen = true
        this.syncMotion()
      })
    },
    syncMotion() {
      if (!this._mounted) return
      const still = !!(this.data.reducedMotion || this._reduce)
      const active = !!(this._visible && this._checked && !still && !this.data.paused)
      const touching = !!(this._visible && this.data.touching)
      const useVideo = !!(this._checked && this._seen && this.data.filmUrl && !this._failed && !still)
      const rolling = !!(active && this._inFrame)
      const cycling = active && !touching && this.data.section !== 'center'
      this.setData({ still, cycling, rolling, touching, useVideo }, () => {
        if (!this._mounted) return
        if (!this.data.useVideo || !this._visible) return this.stopVideo()
        if (!this._video && wx.createVideoContext) this._video = wx.createVideoContext('h404Reel', this)
        if (!this._video) return
        if (this._visible && this.data.rolling) this._video.play()
        else this._video.pause()
      })
    },
    stopVideo() {
      if (this._video) this._video.pause()
      this._video = null
    },
    videoError(e) {
      if (!this._mounted || e.currentTarget.dataset.src !== this.data.filmUrl) return
      this._failed = true
      this.stopVideo()
      this.syncMotion()
    },
    dismiss() {
      this.triggerEvent('dismiss')
    },
    togglePause() {
      this.setData({ paused: !this.data.paused })
      this.syncMotion()
    },
    hold() {
      this.setData({ touching: true, cycling: false })
    },
    release() {
      this.setData({ touching: false })
      this.syncMotion()
    },
    select(e) {
      this.setPage(Number(e.currentTarget.dataset.page))
    },
    changed(e) {
      this.setPage(e.detail.current)
    },
    setPage(current) {
      if (slides[current] && current !== this.data.current) this.setData({ current })
    },
    open(e) {
      const { slot, slide, column } = e.currentTarget.dataset
      const action = resolveAction(slot, slide, column)
      if (!action || !this._visible || this._opening) return
      const navigate = this.data.navigate
      if (navigate) this._opening = true
      this.triggerEvent('adtap', action)
      if (!navigate) return
      const options = {
        url: action.route,
        fail: () => {
          this._opening = false
          wx.showToast({ title: '暂时打不开，请重试', icon: 'none' })
        }
      }
      if (action.isTab) wx.switchTab(options)
      else wx.navigateTo(options)
    }
  }
})
