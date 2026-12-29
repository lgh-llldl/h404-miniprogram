const logic = require('./logic');

const LOADING_TITLE = '正在确认中';

function touchX(e) {
  const t = (e && e.touches && e.touches[0]) || (e && e.changedTouches && e.changedTouches[0]);
  return t && Number.isFinite(t.clientX) ? t.clientX : null;
}

Component({
  properties: {
    text: { type: String, value: '' },
    hint: { type: String, value: '' },
    disabled: { type: Boolean, value: false },
    busy: { type: Boolean, value: false },
    // Parent bumps this number to put the thumb back at the left (e.g. after
    // the request finishes, fails, or the runner cancels the photo picker).
    resetKey: { type: Number, value: 0, observer: 'onResetKey' },
    threshold: { type: Number, value: logic.THRESHOLD }
  },
  data: {
    x: 0,
    dragging: false,
    confirming: false
  },
  lifetimes: {
    attached() {
      this.maxX = 0;
      this.measure();
    },
    detached() {
      this.gesture = null;
      this.hideLoading();
    }
  },
  methods: {
    locked() {
      return !!(this.properties.disabled || this.properties.busy || this.data.confirming);
    },
    measure() {
      if (typeof this.createSelectorQuery !== 'function') return Promise.resolve(this.maxX || 0);
      return new Promise(resolve => {
        try {
          const q = this.createSelectorQuery();
          q.select('.slide').boundingClientRect();
          q.select('.slide__thumb').boundingClientRect();
          q.exec(res => {
            const travel = logic.maxTravel(res && res[0], res && res[1]);
            // Only trust a fresh measurement while the thumb rests at the left,
            // because boundingClientRect includes the current transform.
            if (travel > 0 && !this.data.x) this.maxX = travel;
            resolve(this.maxX || 0);
          });
        } catch (e) {
          resolve(this.maxX || 0);
        }
      });
    },
    // Test / fallback hook to set the travel distance explicitly.
    setTravel(max) {
      this.maxX = Number.isFinite(max) && max > 0 ? max : 0;
      return this.maxX;
    },
    onTouchStart(e) {
      if (this.locked()) return;
      const x = touchX(e);
      if (x === null) return;
      if (e.touches && e.touches.length > 1) return this.onTouchCancel();
      this.gesture = {};
      this.finger = e.touches && e.touches[0] && e.touches[0].identifier;
      this.startX = x;
      this.startThumb = this.data.x || 0;
      this.moved = false;
      this.setData({ dragging: true });
      if (!this.maxX) this.measure();
    },
    onTouchMove(e) {
      if (!this.data.dragging || this.locked()) return;
      const x = touchX(e);
      if (x === null) return;
      if (e.touches && (e.touches.length > 1 ||
          (this.finger != null && (!e.touches[0] || e.touches[0].identifier !== this.finger)))) return this.onTouchCancel();
      this.moved = true;
      this.setData({ x: logic.clamp(this.startThumb + (x - this.startX), this.maxX || 0) });
    },
    async onTouchEnd(e) {
      if (!this.data.dragging) return;
      const x = touchX(e);
      const gesture = this.gesture;
      // Another contact still on the screen is not a single-finger confirmation.
      if (this.finger != null && ((e.touches && e.touches.length) || !e.changedTouches || !e.changedTouches[0] ||
          e.changedTouches[0].identifier !== this.finger)) {
        return this.onTouchCancel();
      }
      // Use the release position even if no touchmove arrived (e.g. mouse drag).
      if (x !== null && (this.moved || x !== this.startX)) {
        this.setData({ x: logic.clamp(this.startThumb + (x - this.startX), this.maxX || 0) });
      }
      this.setData({ dragging: false });
      if (!this.maxX) await this.measure();
      if (!gesture || gesture !== this.gesture) return;
      if (this.locked()) return this.springBack();
      if (logic.reached(this.data.x, this.maxX || 0, this.properties.threshold)) return this.fire();
      this.springBack();
    },
    onTouchCancel() {
      this.gesture = null;
      if (!this.data.dragging) return;
      this.setData({ dragging: false });
      if (!this.data.confirming) this.springBack();
    },
    // Accessible / programmatic trigger (also used by tests and as a fallback).
    onSlideConfirm() {
      if (this.locked()) return false;
      return this.fire();
    },
    fire() {
      if (this.locked()) return false;
      this.setData({ confirming: true, dragging: false, x: this.maxX || this.data.x });
      this.showLoading();
      this.triggerEvent('confirm', { text: this.properties.text });
      return true;
    },
    springBack() {
      this.setData({ x: 0, dragging: false });
    },
    onResetKey() {
      this.reset();
    },
    reset() {
      this.gesture = null;
      this.hideLoading();
      this.moved = false;
      this.setData({ x: 0, dragging: false, confirming: false });
    },
    showLoading() {
      if (typeof wx !== 'undefined' && wx && typeof wx.showLoading === 'function') {
        this.loadingShown = true;
        wx.showLoading({ title: LOADING_TITLE, mask: true });
      }
    },
    hideLoading() {
      if (this.loadingShown && typeof wx !== 'undefined' && wx && typeof wx.hideLoading === 'function') {
        wx.hideLoading();
      }
      this.loadingShown = false;
    }
  }
});
