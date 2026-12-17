Page({
  data: {
    tabs: ["推荐", "最新", "美食分享", "寝室日常", "拼单互助"],
    topics: ["今晚吃什么", "崩溃星期三"],
    posts: [
      { author: "夜宵搭子", avatar: "sun", time: "刚刚", tag: "美食分享",
        title: "今晚的炸鸡到啦！", body: "外皮很脆，蘸酱刚刚好。",
        photos: ["crispy-chicken", "meat-fries"], likes: 36, replies: 12 },
      { author: "宿舍搭子", avatar: "campus", tag: "拼单互助",
        title: "今晚有人一起拼四人桶吗？", body: "想找同楼的小伙伴一起拼单。",
        photos: [], likes: 18, replies: 7 }
    ]
  },
  comingSoon() {
    wx.showToast({ title: "论坛即将开放", icon: "none" });
  },
  onShow() {
    if (this.getTabBar()) this.getTabBar().setData({ selected: 1 });
  }
});
