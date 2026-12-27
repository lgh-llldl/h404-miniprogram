"use strict";
const auth = require("./auth");
const vip = require("./vip");

// Never attach the session to a URL supplied by a message or an order.
module.exports = function privateProof(path) {
  if (typeof path !== "string" || !/^\/api\/v1\/delivery-proofs\/proof_[a-zA-Z0-9_-]{8,64}$/.test(path)) return Promise.resolve("");
  const session = auth.getSession();
  if (!session || auth.isSessionExpired(session) || typeof wx.downloadFile !== "function") return Promise.resolve("");
  const url = vip.mock.baseURL.replace(/\/api\/v1\/?$/, "") + path;
  return new Promise(resolve => wx.downloadFile({
    url, header: { Authorization: "Bearer " + session.token }, timeout: 10000,
    success: r => resolve(r.statusCode === 200 && auth.getSession()?.token === session.token ? r.tempFilePath : ""),
    fail: () => resolve("")
  }));
};
