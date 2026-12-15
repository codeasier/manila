/**
 * 子页面顶部导航栏（木纹底板 + 标题 + 可选返回）
 * 页面使用 navigationStyle: custom 时自行渲染顶部区域。
 */
Component({
  properties: {
    title: { type: String, value: '' },
    subtitle: { type: String, value: '' },
    // 是否显示返回按钮（tab 页一般不显示）
    back: { type: Boolean, value: false }
  },

  data: {
    statusBarHeight: 0
  },

  lifetimes: {
    attached() {
      const app = typeof getApp === 'function' ? getApp() : null;
      if (app && typeof app.getSystem === 'function') {
        this.setData({ statusBarHeight: app.getSystem().statusBarHeight || 0 });
      }
    }
  },

  methods: {
    onBack() {
      const pages = getCurrentPages();
      if (pages.length > 1) {
        wx.navigateBack();
      } else {
        wx.switchTab({ url: '/pages/lobby/lobby' });
      }
    }
  }
});
