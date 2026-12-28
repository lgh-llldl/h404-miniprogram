"use strict";
const auth = require("./auth");
const vip = require("./vip");

// Never attach the session to a URL supplied by a message or an order.
module.exports = function privateProof(path, batch) {
  if (typeof path !== "string" || !/^\/api\/v1\/delivery-proofs\/proof_[a-zA-Z0-9_-]{8,64}$/.test(path)) return Promise.resolve("");
  const session = auth.getSession();
  if (!session || (batch && session.token !== batch.token) || auth.isSessionExpired(session) || (!require("./phoneTest").enabled && typeof wx.downloadFile !== "function")) return Promise.resolve("");
  const url = vip.mock.baseURL.replace(/\/api\/v1\/?$/, "") + path;
  return new Promise((resolve,reject) => require("./phoneTest").download(wx, {
    url, header: { Authorization: "Bearer " + session.token }, timeout: 10000,
    success: r => {
      if ([401,403].includes(r.statusCode)) {
        reject(Object.assign(new Error("照片授权失效"),{statusCode:r.statusCode}));
        return;
      }
      const now = auth.getSession();
      resolve(r.statusCode === 200 && now?.token === session.token && !auth.isSessionExpired(now)
        ? r.tempFilePath : "");
    },
    fail: () => resolve("")
  },batch));
};
