const { test } = require('node:test');
const assert = require('node:assert/strict');
const logic = require('../miniprogram/components/slide-confirm/logic');

function mount(props = {}) {
  let def;
  global.Component = d => { def = d; };
  const file = require.resolve('../miniprogram/components/slide-confirm/index.js');
  delete require.cache[file];
  require(file);
  delete global.Component;
  const loading = [];
  global.wx = {
    showLoading: o => loading.push(['show', o.title]),
    hideLoading: () => loading.push(['hide'])
  };
  const inst = {
    properties: { text: '我已取餐', disabled: false, busy: false, resetKey: 0,
      threshold: logic.THRESHOLD, ...props },
    data: { ...def.data },
    events: [],
    loading,
    setData(update) { Object.assign(this.data, update); },
    triggerEvent(name, detail) { this.events.push({ name, detail }); }
  };
  for (const [name, fn] of Object.entries(def.methods)) inst[name] = fn;
  def.lifetimes.attached.call(inst);
  inst.setTravel(props.travel === undefined ? 200 : props.travel);
  inst.detach = () => def.lifetimes.detached.call(inst);
  return inst;
}
const touch = x => ({ touches: [{ clientX: x }], changedTouches: [{ clientX: x }] });
async function drag(inst, from, to) {
  inst.onTouchStart(touch(from));
  inst.onTouchMove(touch(to));
  await inst.onTouchEnd(touch(to));
}
const confirms = inst => inst.events.filter(e => e.name === 'confirm').length;

test('slide logic: clamp, travel and 85% threshold', () => {
  assert.equal(logic.THRESHOLD, 0.85);
  assert.equal(logic.clamp(-5, 100), 0);
  assert.equal(logic.clamp(140, 100), 100);
  assert.equal(logic.clamp(40, 100), 40);
  assert.equal(logic.clamp(40, 0), 0);
  assert.equal(logic.maxTravel({ left: 0, width: 300 }, { left: 3, width: 44 }), 250);
  assert.equal(logic.maxTravel(null, null), 0);
  assert.equal(logic.reached(169, 200), false);
  assert.equal(logic.reached(170, 200), true);
  assert.equal(logic.reached(10, 0), false);
});

test('partial drag springs back to the left without firing confirm', async () => {
  const c = mount();
  c.onTouchStart(touch(10));
  c.onTouchMove(touch(110));
  assert.equal(c.data.x, 100);
  assert.equal(c.data.dragging, true);
  await c.onTouchEnd(touch(110));
  assert.equal(c.data.x, 0);
  assert.equal(c.data.dragging, false);
  assert.equal(c.data.confirming, false);
  assert.equal(confirms(c), 0);
  // Just under the threshold also springs back.
  await drag(c, 0, 169);
  assert.equal(c.data.x, 0);
  assert.equal(confirms(c), 0);
  c.detach();
  delete global.wx;
});

test('full drag fires confirm once, shows 正在确认中, and blocks duplicates until reset', async () => {
  const c = mount({ text: '我已送达' });
  await drag(c, 0, 180);
  assert.equal(confirms(c), 1);
  assert.equal(c.events[0].detail.text, '我已送达');
  assert.equal(c.data.confirming, true);
  assert.equal(c.data.x, 200);
  assert.deepEqual(c.loading, [['show', '正在确认中']]);
  // Duplicate attempts while confirming are ignored.
  await drag(c, 0, 200);
  assert.equal(c.onSlideConfirm(), false);
  await c.onTouchEnd(touch(200));
  assert.equal(confirms(c), 1);
  // Parent finished / cancelled: bumping resetKey returns the thumb to the left.
  c.properties.resetKey = 1;
  c.onResetKey(1, 0);
  assert.equal(c.data.x, 0);
  assert.equal(c.data.confirming, false);
  assert.deepEqual(c.loading.at(-1), ['hide']);
  await drag(c, 0, 200);
  assert.equal(confirms(c), 2);
  c.detach();
  delete global.wx;
});

test('disabled or busy slider ignores drags and programmatic confirm', async () => {
  for (const props of [{ disabled: true }, { busy: true }]) {
    const c = mount(props);
    await drag(c, 0, 200);
    assert.equal(c.data.x, 0);
    assert.equal(c.onSlideConfirm(), false);
    assert.equal(confirms(c), 0);
    assert.deepEqual(c.loading, []);
    c.detach();
  }
  delete global.wx;
});

test('touchcancel springs back; drag beyond the right edge is clamped and confirms', async () => {
  const c = mount();
  c.onTouchStart(touch(0));
  c.onTouchMove(touch(190));
  c.onTouchCancel();
  assert.equal(c.data.x, 0);
  assert.equal(confirms(c), 0);
  await drag(c, 0, 900);
  assert.equal(confirms(c), 1);
  assert.equal(c.data.x, 200);
  c.detach();
  delete global.wx;
});

test('unknown track width never confirms by accident', async () => {
  const c = mount({ travel: 0 });
  await drag(c, 0, 500);
  assert.equal(confirms(c), 0);
  assert.equal(c.data.x, 0);
  c.detach();
  delete global.wx;
});

test('a second finger cannot finish the first finger’s partial drag', async () => {
  const c = mount();
  c.onTouchStart({ touches: [{identifier: 1, clientX: 0}] });
  c.onTouchMove({ touches: [{identifier: 1, clientX: 45}] });
  await c.onTouchEnd({ touches: [{identifier: 2, clientX: 199}], changedTouches: [{identifier: 1, clientX: 45}] });
  assert.equal(confirms(c), 0);
  assert.equal(c.data.x, 0);
});

test('single identified touch still confirms once at the original threshold', async () => {
  const c = mount();
  c.onTouchStart({ touches: [{ identifier: 4, clientX: 12 }] });
  await c.onTouchEnd({ touches: [], changedTouches: [{ identifier: 4, clientX: 182 }] });
  assert.equal(confirms(c), 1);
  c.detach();
});

test('a delayed measurement cannot submit a later gesture', async () => {
  const c = mount({ travel: 0 });
  let finish;
  c.measure = () => new Promise(resolve => { finish = resolve; });
  c.onTouchStart(touch(0));
  const release = c.onTouchEnd(touch(30));
  c.reset();
  c.setTravel(200);
  c.onTouchStart(touch(0));
  c.onTouchMove(touch(190));
  finish();
  await release;
  assert.equal(confirms(c), 0);
  assert.equal(c.data.dragging, true);
  c.onTouchCancel();
});


test('delivery photo privacy hint is exposed in the accessible slider label', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '../miniprogram');
  const component = fs.readFileSync(path.join(root, 'components/slide-confirm/index.wxml'), 'utf8');
  const runner = fs.readFileSync(path.join(root, 'pages/runner/pool/index.wxml'), 'utf8');
  assert.match(component, /hint \? '。' \+ hint/);
  assert.match(runner, /text="我已送达" hint="拍清餐品和门牌，避开人脸"/);
});
