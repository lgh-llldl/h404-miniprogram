Component({
  properties: {
    label: {
      type: String,
      value: ''
    },
    value: {
      type: null,
      value: '—'
    },
    unit: {
      type: String,
      value: ''
    },
    hint: {
      type: String,
      value: ''
    },
    placeholder: {
      type: Boolean,
      value: false
    },
    loading: {
      type: Boolean,
      value: false
    },
    tone: {
      type: String,
      value: 'default'
    }
  }
});
