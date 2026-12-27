const assert = require('node:assert/strict');

function openPage(route) {
  let page;
  global.Page = definition => { page = definition; };
  const file = require.resolve('../miniprogram' + route);
  delete require.cache[file];
  require(file);
  delete global.Page;
  page.setData = update => Object.assign(page.data, update);
  page.onLoad();
  page.onShow();
  return page;
}

async function until(done) {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('Page did not settle');
}

module.exports = { openPage, until };
