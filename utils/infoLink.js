// Reciprocal help/legal links should not keep pushing the same two screens.
module.exports = function infoLink(page, url, options = {}) {
  if (page._followingLink) return;
  const stack = typeof getCurrentPages === "function" ? getCurrentPages() : [];
  const previous = stack[stack.length - 2];
  page._followingLink = true;
  const callbacks = {
    fail() { options.onFail?.(); wx.showToast({ title: "打开失败，请重试", icon: "none" }); },
    complete() { page._followingLink = false; }
  };
  if (options.tab) return wx.switchTab({ url, ...callbacks });
  if (options.back) return wx.navigateBack({ delta: options.back, ...callbacks });
  if (previous && "/" + previous.route === url) return wx.navigateBack({ delta: 1, ...callbacks });
  if (stack.length >= 10 && !options.keepPage) return wx.redirectTo({ url, ...callbacks });
  wx.navigateTo({ url, ...callbacks });
};
