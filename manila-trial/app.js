// 马尼拉（Manila）桌游小程序入口
const store = require('./utils/store');

App({
  globalData: {
    statusBarHeight: 0,
    navBarHeight: 44,
    windowWidth: 375,
    windowHeight: 667,
    safeBottom: 0,
    isIOS: false,
    // 设计稿基准宽度（px），用于 rpx 换算校验
    designWidth: 941
  },

  onLaunch() {
    this.initSystemInfo();
    store.init();
  },

  /**
   * 读取系统信息。优先使用新版 API，老 API 做降级。
   * 注意：wx.getSystemInfoSync 已不推荐，新项目用 wx.getWindowInfo / wx.getDeviceInfo。
   */
  initSystemInfo() {
    let windowInfo = null;
    let deviceInfo = null;

    try {
      if (typeof wx.getWindowInfo === 'function') {
        windowInfo = wx.getWindowInfo();
      }
      if (typeof wx.getDeviceInfo === 'function') {
        deviceInfo = wx.getDeviceInfo();
      }
    } catch (e) {
      console.warn('读取新版系统信息失败，降级到 getSystemInfoSync', e);
    }

    if (!windowInfo) {
      try {
        const legacy = wx.getSystemInfoSync();
        windowInfo = legacy;
        deviceInfo = legacy;
      } catch (e) {
        console.warn('读取系统信息失败，使用默认值', e);
      }
    }

    if (!windowInfo) return;

    const info = windowInfo;
    const platform = (deviceInfo && deviceInfo.platform) || info.platform || '';
    const safeArea = info.safeArea || null;
    const windowHeight = info.windowHeight || 667;
    const safeBottom = safeArea ? Math.max(0, windowHeight - safeArea.bottom) : 0;

    this.globalData.statusBarHeight = info.statusBarHeight || 0;
    this.globalData.windowWidth = info.windowWidth || 375;
    this.globalData.windowHeight = windowHeight;
    this.globalData.safeBottom = safeBottom;
    this.globalData.isIOS = platform === 'ios';
  },

  /**
   * 统一取系统信息，供各页面/组件使用
   */
  getSystem() {
    return this.globalData;
  }
});
