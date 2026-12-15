/**
 * 空状态组件
 * 统一「暂无数据」的视觉与引导，避免各页面各写一版。
 */
Component({
  properties: {
    text: { type: String, value: '暂无数据' },
    hint: { type: String, value: '' },
    buttonText: { type: String, value: '' },
    // 图标复用底部导航的现成素材，避免额外占包体积
    icon: { type: String, value: '/assets/nav/icon_3.png' }
  },

  methods: {
    onAction() {
      this.triggerEvent('action');
    }
  }
});
