Component({
  properties: {
    roleLabel: {
      type: String,
      value: ''
    },
    actorId: {
      type: String,
      value: ''
    },
    expiryText: {
      type: String,
      value: '—'
    },
    expiryNote: {
      type: String,
      value: ''
    },
    mock: {
      type: Boolean,
      value: false
    },
    actionText: {
      type: String,
      value: '退出登录 / 切换账号'
    }
  },
  methods: {
    onAction: function () {
      this.triggerEvent('action');
    }
  }
});
