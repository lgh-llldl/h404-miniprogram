"use strict";
const auth = require("./auth");

// Only the page instance owns the batch. Never put credentials into setData.
function clear(page, refreshing = false) {
  const batch = page._proofBatch;
  if (batch) {
    batch.closed = true;
    batch.stop();
    for (const release of batch.cleanup || []) release();
  }
  page._proofBatch = null;
  page._seq = (page._seq || 0) + 1;
  if (Array.isArray(page.data.items)) {
    page.setData({items:[], unreadCount:0, loading:false});
  } else {
    if (!refreshing) page.resetIssue?.();
    page._order = null;
    page.setData({order:null, addressText:"", timeline:[], afterSales:[], unreadMessages:0});
  }
}
function current(page, batch) {
  if (!batch || page._proofBatch !== batch) return false;
  const s = auth.getSession();
  if (s?.token === batch.token && s?.userId === batch.userId &&
      (!s || !auth.isSessionExpired(s))) return true;
  clear(page);
  return false;
}
async function begin(page) {
  // Only a refresh in the same session may retain the after-sales draft.
  // current() already clears a mismatched session.
  if (!page._proofBatch) clear(page);
  else if (current(page, page._proofBatch)) clear(page, true);
  const seq = page._seq;
  let s = auth.getSession();
  if ((!s || auth.isSessionExpired(s)) && typeof wx !== "undefined" && wx.login) {
    try { await auth.ensureSession(); }
    catch (e) {
      if (seq === page._seq) page.setData({loadError:e.message || "请重新登录"});
      return null;
    }
    if (seq !== page._seq) return null;
    s = auth.getSession();
    if (!s || auth.isSessionExpired(s)) return null;
  }
  const batch = {token:s?.token, userId:s?.userId};
  batch.stop = auth.onSessionChange(() => {
    if (page._proofBatch === batch) clear(page);
  });
  page._proofBatch = batch;
  return batch;
}
module.exports = {begin,current,clear};
