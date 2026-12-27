// Exercise the original Page handlers with real loopback HTTP and in-memory wx storage.
const { start } = require("../backend/mock/server");
const vip = require("../utils/vip");

async function run(test) {
  const server = await start(0);
  vip.mock.baseURL = "http://127.0.0.1:" + server.address().port + "/api/v1";
  const storage = {};
  const actions = [];
  const routes = [];
  const messages = [];
  let app;
  global.App = config => { app = config; };
  global.getApp = () => app;
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { envVersion: "develop" } }),
    login({ success }) { if (success) success({ code: "customer" }); },
    getStorageSync: k => structuredClone(storage[k]),
    setStorageSync(k, v) { storage[k] = structuredClone(v); },
    removeStorageSync(k) { delete storage[k]; },
    clearStorageSync() { Object.keys(storage).forEach(k => delete storage[k]); },
    navigateTo({ url }) { routes.push(url); },
    redirectTo({ url }) { routes.push(url); },
    navigateBack() { routes.pop(); },
    getMenuButtonBoundingClientRect: () => ({ top: 20, height: 32 }),
    getWindowInfo: () => ({ windowWidth: 375 }),
    showToast({ title }) { messages.push(title); },
    showModal({ title, success }) { messages.push(title); if (success) return success({ confirm: true }); },
    showActionSheet({ itemList, success }) {
      const tapIndex = actions.shift();
      if (!itemList[tapIndex]) throw new Error("unexpected action sheet " + itemList);
      success({ tapIndex });
    },
    async request({ url, method, header, data, success, fail }) {
      try {
        const res = await fetch(url, { method, headers: header, body: data ? JSON.stringify(data) : undefined });
        success({ data: await res.json(), statusCode: res.status });
      } catch (e) { fail(e); }
    }
  };
  require("../app");
  app.onLaunch();
  app.saveAddress({ dorm: "1号楼", room: "614", bed: "上铺A", phone: "13800138000" });
  const hours = require("../utils/hours");
  hours.isOpen = () => true;
  hours.closedNotice = () => ({ open: true });

  function mount(name, query = {}, entry = name) {
    let page;
    global.Page = config => { page = config; };
    const file = require.resolve("../pages/" + name + "/" + entry);
    delete require.cache[file];
    require(file);
    page.setData = (patch, cb) => { Object.assign(page.data, patch); if (cb) cb(); };
    if (page.onLoad) page.onLoad(query);
    return page;
  }

  async function submit(page, method = 0, outcome = 0) {
    actions.push(method, outcome);
    const orig = page.doPay;
    let done;
    page.doPay = function() { return (done = orig.call(this)); };
    page.pay();
    page.doPay = orig;
    if (!done) throw new Error("payment gated " + JSON.stringify(messages));
    await done;
  }
  try {
    await test({ app, storage, mount, messages, actions, routes, submit });
  } finally { server.close(); }
}

module.exports = { run };
