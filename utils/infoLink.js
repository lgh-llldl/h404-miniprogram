// Reciprocal help/legal links should not keep pushing the same two screens.
module.exports = function infoLink(page, url) {
  if (page._followingLink) return;
  const stack = typeof getCurrentPages === "function" ? getCurrentPages() : [];
  const previous = stack[stack.length - 2];
  page._followingLink = true;
  const callbacks = {
    fail() { wx.showToast({ title: "打开失败，请重试", icon: "none" }); },
    complete() { page._followingLink = false; }
  };
  if (previous && "/" + previous.route === url) return wx.navigateBack({ delta: 1, ...callbacks });
  if (stack.length >= 10) return wx.redirectTo({ url, ...callbacks });
  wx.navigateTo({ url, ...callbacks });
};
