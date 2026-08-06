Component({
  properties: {
    visible: {
      type: Boolean,
      value: false
    },
    title: {
      type: String,
      value: '操作成功'
    },
    summary: {
      type: String,
      value: ''
    },
    lines: {
      type: Array,
      value: []
    },
    confirmText: {
      type: String,
      value: '完成'
    }
  },

  methods: {
    noop() {},

    handleConfirm() {
      this.triggerEvent('confirm');
    }
  }
});
