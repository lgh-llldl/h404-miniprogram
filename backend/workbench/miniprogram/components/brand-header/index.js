Component({
  properties: {
    title: {
      type: String,
      value: 'H404 工作台'
    },
    subtitle: {
      type: String,
      value: ''
    },
    roleText: {
      type: String,
      value: ''
    },
    envText: {
      type: String,
      value: ''
    },
    actionText: {
      type: String,
      value: ''
    }
  },
  methods: {
    onAction: function () {
      this.triggerEvent('action');
    }
  }
});
