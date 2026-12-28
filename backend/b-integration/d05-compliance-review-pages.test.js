'use strict';
/**
 * D05 compliance & review pages verification.
 * - Static checks of app.json registration and page files.
 * - Customer miniprogram pages executed in Node with a simulated WeChat runtime (Page / wx).
 * - No PostgreSQL, WeChat DevTools, real device, official review submission or real entity filing is involved.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const BASE = 'ed3b833fd86188864d31b14cb7976875c3cbced4'; // feat/d04-runner-cap-payout
const PENDING = '待正式主体资质备案信息填入';
const NEW_PAGES = ['pages/privacy/privacy', 'pages/vip-agreement/vip-agreement', 'pages/compliance/compliance'];

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

function installWx() {
  const log = { nav: [], modals: [], toasts: [], requests: [] };
  const storage = new Map();
  global.getApp = () => ({ globalData: {} });
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }),
    getStorageSync: k => (storage.has(k) ? structuredClone(storage.get(k)) : ''),
    setStorageSync: (k, v) => storage.set(k, structuredClone(v)),
    removeStorageSync: k => storage.delete(k),
    showToast: o => log.toasts.push(o && o.title),
    showModal: o => { log.modals.push(o); if (o && o.success) o.success({ confirm: true, cancel: false }); },
    navigateTo: o => { log.nav.push(o.url); o.complete?.(); },
    redirectTo: o => { log.nav.push(o.url); o.complete?.(); },
    switchTab: o => { log.nav.push(o.url); o.complete?.(); },
    navigateBack: () => {},
    request: o => { log.requests.push(o.url); if (o.fail) o.fail({ errMsg: 'network disabled in D05 simulation' }); },
  };
  return log;
}

function loadPage(file, query = {}) {
  let page;
  global.Page = def => { page = def; };
  const resolved = require.resolve(path.join(ROOT, file));
  delete require.cache[resolved];
  require(resolved);
  delete global.Page;
  assert.ok(page, 'Page() not called by ' + file);
  page.data = structuredClone(page.data);
  page.setData = function (u, cb) { Object.assign(this.data, u); if (cb) cb(); };
  if (page.onLoad) page.onLoad(query);
  return page;
}

function sectionText(sections) {
  return sections.map(s => s.title + '\n' + s.paragraphs.join('\n')).join('\n');
}

function gitDiffNames(paths) {
  return execFileSync('git', ['diff', '--name-only', BASE, '--', ...paths], { cwd: ROOT }).toString().trim();
}

test('D05-1: three compliance pages registered in app.json with .js/.wxml/.wxss/.json files', () => {
  const app = JSON.parse(read('app.json'));
  const registered = new Set(app.pages);
  for (const sub of app.subPackages || []) for (const p of sub.pages) registered.add(sub.root + '/' + p);
  for (const p of NEW_PAGES) {
    assert.ok(registered.has(p), p + ' not registered');
    for (const ext of ['.js', '.wxml', '.wxss', '.json']) {
      const f = path.join(ROOT, p + ext);
      assert.ok(fs.existsSync(f) && fs.statSync(f).size > 0, p + ext + ' missing or empty');
      if (ext === '.json') JSON.parse(fs.readFileSync(f, 'utf8'));
    }
  }
  // existing pages still registered
  for (const p of ['pages/vip/vip', 'pages/vip-confirm/vip-confirm', 'pages/checkout/checkout', 'pages/profile/profile', 'pages/orders/orders']) {
    assert.ok(registered.has(p), p);
  }
  assert.ok(registered.has('pages/help/help'));
});

test('D05-2: privacy policy page renders collection, purpose, role isolation, retention, rights and complaint', () => {
  installWx();
  const page = loadPage('pages/privacy/privacy.js');
  assert.ok(page.data.title);
  assert.ok(page.data.sections.length >= 5);
  for (const s of page.data.sections) {
    assert.ok(s.title && Array.isArray(s.paragraphs) && s.paragraphs.length > 0, 'empty section ' + s.id);
    for (const p of s.paragraphs) assert.ok(typeof p === 'string' && p.trim().length > 0);
  }
  const text = sectionText(page.data.sections);
  for (const kw of ['楼栋', '寝室', '床位', '联系电话', '订单', '售后', '配送', '商家', '跑腿', '保存', '查询', '更正', '删除', '投诉', '更新']) {
    assert.ok(text.includes(kw), 'privacy policy missing: ' + kw);
  }
  assert.match(text, /商家[^]*看不到[^]*宿舍、床位、姓名或联系电话/);
  assert.match(text, /跑腿员[^]*领取配送任务并获得授权期间/);
  const wxml = read('pages/privacy/privacy.wxml');
  assert.match(wxml, /wx:for="\{\{sections\}\}"/);
  assert.match(wxml, /\{\{para\}\}/);
  assert.ok(!text.includes('正式条款待确认'));
});

test('D05-3: membership agreement renders all confirmed rules for both passes and no placeholder clause', () => {
  const log = installWx();
  for (const channel of ['hot_food', 'convenience', undefined]) {
    const page = loadPage('pages/vip-agreement/vip-agreement.js', channel ? { channel } : {});
    const text = page.data.intro + '\n' + sectionText(page.data.sections) + '\n' +
      page.data.plans.map(p => p.name + p.price + p.days).join('\n');
    for (const kw of ['3.99', '30 天', '不是自然月', '不自动续费', '5 次免费泡面', '1 元', '未使用月卡权益的，可以申请退款',
      '人工审核', '15 元', '1 元配送费', '7.5 元', '0.5 元配送费', '相互独立', '到期时清零', '不会默认勾选', '到期后再次购买']) {
      assert.ok(text.includes(kw), 'agreement missing (' + channel + '): ' + kw);
    }
    assert.ok(!text.includes('正式条款待确认'));
    assert.ok(page.data.filingNote.includes(PENDING), 'filing note must say operator fields are pending');
    if (channel) assert.equal(page.data.channel, channel);
  }
  // prices come from the shared config and match confirmed rules
  const { plans } = require(path.join(ROOT, 'data/vip-config'));
  assert.equal(plans.hot_food.priceFen, 399);
  assert.equal(plans.convenience.priceFen, 399);
  assert.equal(plans.hot_food.days, 30);
  assert.equal(plans.convenience.days, 30);
  assert.equal(plans.hot_food.autoRenew, false);
  assert.equal(plans.hot_food.minSubtotalFen, 1500);
  assert.equal(plans.hot_food.deliveryFeeFen, 100);
  assert.equal(plans.convenience.minSubtotalFen, 750);
  assert.equal(plans.convenience.deliveryFeeFen, 50);
  assert.equal(plans.convenience.noodleFreeUsesPerPeriod, 5);
  assert.equal(plans.convenience.noodleServiceFeeFen, 100);
  assert.equal(log.modals.length, 0);
  const wxml = read('pages/vip-agreement/vip-agreement.wxml');
  assert.match(wxml, /wx:for="\{\{sections\}\}"/);
  assert.match(wxml, /filingNote/);
});

test('D05-4: qualification & complaint page shows pending slots, no fabricated ICP/license/phone, links to orders', () => {
  const log = installWx();
  const page = loadPage('pages/compliance/compliance.js');
  page.onShow();
  const keys = page.data.slots.map(s => s.key);
  for (const k of ['entityName', 'creditCode', 'icpNumber', 'foodLicense', 'serviceContact', 'serviceHours', 'complaintChannel']) {
    assert.ok(keys.includes(k), 'slot missing ' + k);
  }
  assert.equal(page.data.configured, false);
  for (const s of page.data.slots) {
    assert.equal(s.configured, false, s.key);
    assert.equal(s.value, PENDING, s.key);
  }
  assert.ok(page.data.serviceRules.length >= 3);
  assert.ok(page.data.complaintGuide.some(x => x.includes('反馈与投诉')), 'WeChat official complaint channel notice');
  assert.ok(page.data.complaintGuide.some(x => x.includes('少餐')));

  const compliance = require(path.join(ROOT, 'data/compliance'));
  const rendered = JSON.stringify([page.data, compliance.PRIVACY_POLICY, compliance.MEMBERSHIP_AGREEMENT,
    compliance.SERVICE_RULES, compliance.COMPLAINT_GUIDE]);
  const sources = ['data/compliance.js', 'pages/compliance/compliance.wxml', 'pages/privacy/privacy.wxml',
    'pages/vip-agreement/vip-agreement.wxml'].map(read).join('\n');
  for (const blob of [rendered, sources]) {
    assert.doesNotMatch(blob, /(?<!\d)1\d{10}(?!\d)/, 'possible fabricated 11-digit phone');
    assert.doesNotMatch(blob, /(?<!\d)\d{3,4}-\d{7,8}(?!\d)/, 'possible fabricated landline');
    assert.doesNotMatch(blob, /ICP\s*备\s*\d|ICP备\d{6,}/i, 'possible fabricated ICP number');
    assert.doesNotMatch(blob, /(?<![0-9A-Z])[0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10}(?![0-9A-Z])/, 'possible fabricated credit code');
    assert.doesNotMatch(blob, /JY\d{10,}/, 'possible fabricated food license');
    assert.ok(!blob.includes('正式条款待确认'));
  }

  page.goOrders();
  page.goPrivacy();
  page.goAgreement();
  assert.deepEqual(log.nav, ['/pages/orders/orders', '/pages/privacy/privacy', '/pages/vip-agreement/vip-agreement']);
  const wxml = read('pages/compliance/compliance.wxml');
  assert.match(wxml, /wx:for="\{\{slots\}\}"/);
  assert.match(wxml, /bindtap="goOrders"/);
});

test('D05-5: profile and help link to privacy, membership agreement and qualification/complaint pages', () => {
  const log = installWx();
  const profile = loadPage('pages/profile/profile.js');
  profile.goPrivacy(); profile.goVipAgreement(); profile.goCompliance();
  const help = loadPage('pages/help/help.js');
  help.goPrivacy(); help.goVipAgreement(); help.goCompliance();
  const expected = ['/pages/privacy/privacy', '/pages/vip-agreement/vip-agreement', '/pages/compliance/compliance'];
  assert.deepEqual(log.nav, [...expected, ...expected]);
  for (const f of ['pages/profile/profile.wxml', 'pages/help/help.wxml']) {
    const w = read(f);
    for (const h of ['goPrivacy', 'goVipAgreement', 'goCompliance']) assert.match(w, new RegExp('bindtap="' + h + '"'), f + ' ' + h);
  }
});

test('D05-6: vip, vip-confirm and checkout open full agreement/privacy pages; checkboxes stay unchecked', () => {
  const log = installWx();

  const vip = loadPage('pages/vip/vip.js', { channel: 'convenience' });
  vip.openAgreement();
  vip.openPrivacy();
  assert.deepEqual(log.nav.splice(0), ['/pages/vip-agreement/vip-agreement?channel=convenience', '/pages/privacy/privacy']);
  const vipWxml = read('pages/vip/vip.wxml');
  assert.match(vipWxml, /bindtap="openAgreement"/);
  assert.match(vipWxml, /bindtap="openPrivacy"/);

  const confirm = loadPage('pages/vip-confirm/vip-confirm.js', { channel: 'hot_food' });
  assert.equal(confirm.data.agreed, false, 'vip-confirm agreement must not be prechecked');
  confirm.openAgreement();
  confirm.openPrivacy();
  assert.deepEqual(log.nav.splice(0), ['/pages/vip-agreement/vip-agreement?channel=hot_food', '/pages/privacy/privacy']);
  assert.equal(confirm.data.agreed, false, 'opening agreement must not tick consent');
  const confirmWxml = read('pages/vip-confirm/vip-confirm.wxml');
  assert.match(confirmWxml, /bindtap="openAgreement"/);
  assert.match(confirmWxml, /bindtap="openPrivacy"/);

  const checkout = loadPage('pages/checkout/checkout.js', {});
  assert.equal(checkout.data.agreed, false, 'checkout agreement must not be prechecked');
  assert.equal(checkout.data.buyPass, false, 'checkout pass must not be preselected');
  checkout.openAgreement();
  checkout.openPrivacy();
  assert.deepEqual(log.nav.splice(0), ['/pages/vip-agreement/vip-agreement?channel=hot_food', '/pages/privacy/privacy']);
  assert.equal(checkout.data.agreed, false);
  assert.equal(checkout.data.buyPass, false);
  const checkoutWxml = read('pages/checkout/checkout.wxml');
  const block = checkoutWxml.slice(checkoutWxml.indexOf('id="agreement"'), checkoutWxml.indexOf('</view>', checkoutWxml.indexOf('bindtap="openPrivacy"')));
  assert.match(block, /aria-checked="\{\{agreed\}\}"/);
  assert.match(block, /bindtap="openAgreement"/);
  assert.match(block, /bindtap="openPrivacy"/);
  assert.doesNotMatch(checkoutWxml, /checked="\{\{true\}\}"/);

  assert.equal(log.modals.length, 0, 'agreement must open the full page, not the old modal');
  // placeholder removed from customer code
  for (const f of ['utils/vip.js', 'pages/vip/vip.js', 'pages/vip/vip.wxml', 'pages/vip-confirm/vip-confirm.wxml',
    'pages/checkout/checkout.wxml', 'data/vip-config.js', 'data/compliance.js']) {
    assert.ok(!read(f).includes('正式条款待确认'), f);
  }
});

test('D05-7: integrity — migrations 0001-0024, menu.js and standards unchanged; PROD_LOCKED active', () => {
  const migs = fs.readdirSync(path.join(ROOT, 'backend/db/migrations')).filter(n => n.endsWith('.sql')).sort();
  assert.equal(migs.length, 28);
  assert.equal(migs[0], '0001_init.sql');
  assert.equal(migs[migs.length - 1], '0028_display_numbers.sql');
  assert.equal(execFileSync('git',['diff','1b5ef96','--','data/vip-config.js'],{cwd:ROOT}).length,0);
  const baselineMigs = migs.filter(n => n < '0025_').map(n => 'backend/db/migrations/' + n);
  assert.equal(baselineMigs.length, 24);
  assert.equal(gitDiffNames([...baselineMigs, 'data/menu.js', 'AGENTS.md', 'docs/DEVELOPMENT_STANDARD.md']), '');
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard', 'backend/db/migrations'], { cwd: ROOT }).toString().trim().split('\n').filter(Boolean);
  assert.ok(untracked.every(f => f === 'backend/db/migrations/0025_delivery_photo_and_messages.sql'), 'unexpected untracked migration: ' + untracked.join(','));

  const { checkWechatLoginProfile } = require(path.join(ROOT, 'backend/deploy/config.js'));
  assert.throws(() => checkWechatLoginProfile({
    H404_WECHAT_LOGIN_ENABLED: '1',
    H404_WECHAT_APP_ID: 'wx1234567890abcdef',
    H404_WECHAT_APP_SECRET: 's'.repeat(32),
    H404_API_PUBLIC_BASE_URL: 'https://api.example-prod.cn',
  }), /PROD_LOCKED/);
  assert.notEqual(process.env.H404_LIVE_PAYMENT_ENABLED, '1');
});
