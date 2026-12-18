const DEFAULT_BASE = "http://127.0.0.1:4040";
const KEY_BASE = "h404_api_base";
const KEY_CURSORS = "h404_cursors";
const KEY_STAFF = "h404_demo_staff";

const ERROR_TEXT = {
  400: "请求参数、价格或门店营业状态有误",
  401: "令牌无效，请检查账号 Token",
  403: "当前身份无权执行该操作",
  404: "订单或目标不存在（或无权查看）",
  409: "订单状态已变化，请刷新后再试",
  413: "请求内容过长",
  500: "服务端异常"
};

function getBaseUrl() {
  try {
    const val = wx.getStorageSync(KEY_BASE);
    return (val && String(val).trim().replace(/\/+$/, "")) || DEFAULT_BASE;
  } catch (e) {
    return DEFAULT_BASE;
  }
}

function setBaseUrl(url) {
  const clean = String(url || "").trim().replace(/\/+$/, "") || DEFAULT_BASE;
  try { wx.setStorageSync(KEY_BASE, clean); } catch (e) {}
  return clean;
}

function readMap(key) {
  try {
    const v = wx.getStorageSync(key);
    return v && typeof v === "object" ? v : {};
  } catch (e) {
    return {};
  }
}

function getCursor(token) {
  if (!token) return 0;
  const map = readMap(KEY_CURSORS);
  return Number(map[token]) || 0;
}

function setCursor(token, seq) {
  if (!token) return;
  const map = readMap(KEY_CURSORS);
  map[token] = Number(seq) || 0;
  try { wx.setStorageSync(KEY_CURSORS, map); } catch (e) {}
}

function resetCursor(token) {
  if (!token) return;
  const map = readMap(KEY_CURSORS);
  delete map[token];
  try { wx.setStorageSync(KEY_CURSORS, map); } catch (e) {}
}

function getStaffList() {
  try {
    const list = wx.getStorageSync(KEY_STAFF);
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

function saveStaffRecord(record) {
  if (!record || !record.token) return getStaffList();
  const list = getStaffList().filter((item) => item.token !== record.token);
  list.unshift(record);
  try { wx.setStorageSync(KEY_STAFF, list.slice(0, 20)); } catch (e) {}
  return list;
}

function errorMessage(err) {
  if (!err) return "请求失败";
  if (err.network) return "无法连接本地服务（" + getBaseUrl() + "）";
  const code = err.status || (err.data && err.data.error);
  return ERROR_TEXT[code] || ("请求失败（" + (code || "未知错误") + "）");
}

function request(opts) {
  const method = opts.method || (opts.data !== undefined ? "POST" : "GET");
  const token = opts.token || "";
  const url = getBaseUrl() + opts.path;
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method,
      header: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json"
      },
      data: method === "POST" ? (opts.data || {}) : undefined,
      success(res) {
        if (res.statusCode === 200) {
          resolve(res.data);
          return;
        }
        reject({ status: res.statusCode, data: res.data, network: false });
      },
      fail(err) {
        reject({ network: true, raw: err });
      }
    });
  });
}

function pollEvents(token) {
  const after = getCursor(token);
  return request({ method: "GET", path: "/events?after=" + after, token }).then((events) => {
    const list = Array.isArray(events) ? events : [];
    if (list.length) {
      const maxSeq = list.reduce((m, ev) => Math.max(m, Number(ev.seq) || 0), after);
      setCursor(token, maxSeq);
    }
    return list;
  });
}

module.exports = {
  DEFAULT_BASE,
  getBaseUrl,
  setBaseUrl,
  getCursor,
  setCursor,
  resetCursor,
  getStaffList,
  saveStaffRecord,
  errorMessage,
  request,
  pollEvents
};
