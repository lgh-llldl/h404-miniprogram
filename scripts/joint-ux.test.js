const test = require('node:test');
const assert = require('node:assert/strict');
function mount(path, data) {
  let definition;
  global.Component = value => { definition = value; };
  const file = require.resolve('../' + path);
  delete require.cache[file];
  require(file);
  delete global.Component;
  return { ...definition.methods, data: { ...definition.data, ...data },
    emitted: [], triggerEvent(name) { this.emitted.push(name); },
    setData(patch) { Object.assign(this.data, patch); } };
}
const tap = { currentTarget: { dataset: { index: 3, path: '/pages/orders/orders' } } };
test('tab switches serialize until the navigation callback, then retry after failure', () => {
  const calls = [];
  global.wx = { switchTab: options => calls.push(options), showToast() {} };
  const bar = mount('custom-tab-bar/index', { selected: 0 });
  bar.switchTab(tap);
  bar.switchTab(tap);
  assert.equal(calls.length, 1);
  calls[0].fail();
  bar.switchTab(tap);
  assert.equal(calls.length, 2);
  calls[1].success();
  bar.data.selected = 3;
  bar.switchTab(tap);
  assert.equal(calls.length, 2);
});

test('cart clear is exclusive and a late modal cannot clear a reopened cart', () => {
  const prompts = [];
  global.wx = { showModal: options => prompts.push(options) };
  const drawer = mount('components/cart-drawer/cart-drawer', { open: true, count: 2, plan: { business: '热食' } });
  drawer.onClear();
  drawer.onClear();
  drawer.onConfirm();
  assert.equal(prompts.length, 1);
  assert.deepEqual(drawer.emitted, []);
  drawer.onClose();
  prompts[0].success({ confirm: true });
  assert.deepEqual(drawer.emitted, ['close']);
  drawer.onClear();
  prompts[1].fail();
  drawer.onClear();
  prompts[2].success({ confirm: true });
  assert.deepEqual(drawer.emitted, ['close','clear']);
});

test('a delayed remark save cannot pop two pages', () => {
  let calls = 0;
  global.wx = { navigateBack() { calls++; } };
  global.getCurrentPages = () => [{ setData() {} }, {}];
  let page;
  global.Page = def => { page = def; };
  require('../pages/remark/remark');
  delete global.Page;
  page.save();
  page.save();
  assert.equal(calls, 1);
});

function openPage(name, query = {}) {
  let page;
  global.Page = value => { page = value; };
  const file = require.resolve('../pages/' + name + '/' + name);
  delete require.cache[file];
  require(file);
  delete global.Page;
  page.setData = patch => Object.assign(page.data, patch);
  page.onLoad(query);
  return page;
}

test('address save uses one navigation, releases after failure and cancels a hidden delayed return', async () => {
  const calls = [];
  let saves = 0;
  global.wx = { redirectTo(opts) { calls.push(opts); }, navigateBack(opts) { calls.push(opts); }, showToast() {} };
  global.getApp = () => ({ globalData: {}, saveAddress() { saves++; } });
  global.getCurrentPages = () => [{route:'pages/cart/cart'}, {}];
  const page = openPage('address', { next: 'checkout' });
  page.setData({ room: '318', bed: '1', phone: '13800000000' });
  page.save();
  page.save();
  assert.equal(saves, 1);
  assert.equal(calls.length, 1);
  calls[0].fail();
  page.save();
  assert.equal(calls.length, 2);
  page.onHide();
  const other = openPage('address');
  other.setData({ room: '318', bed: '1', phone: '13800000000' });
  other.save();
  other.onHide();
  await new Promise(resolve => setTimeout(resolve, 440));
  assert.equal(calls.length, 2);
});

test('membership confirmation ignores late responses and clears outdated status on failure', async t => {
  const vip = require('../utils/vip');
  const original = vip.request;
  t.after(() => { vip.request = original; });
  const page = openPage('vip-confirm');
  let reject;
  vip.request = () => new Promise((resolve, fail) => { reject = fail; });
  const old = page.onShow();
  vip.request = async () => ({ account: 'fixture', items: [{ channel:'hot_food', active:true }] });
  await page.onShow();
  reject(Error('timeout'));
  await old;
  assert.equal(page.data.error, '');
  assert.equal(page.data.active, true);
  vip.request = async () => { throw Error('offline'); };
  await page.onShow();
  assert.equal(page.data.error, 'offline');
  assert.equal(page.data.account, '');
  assert.equal(page.data.active, false);
});
