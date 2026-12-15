/**
 * 自定义 tabBar
 *
 * 官方要求（基础库 2.5.0+）：
 * - 组件必须放在代码根目录 custom-tab-bar/ 下
 * - app.json 的 tabBar.list 仍需完整声明 pagePath/text，用于区分 tab 页与低版本兼容
 * - 每个 tab 页的组件实例是独立的，需通过 getTabBar() 获取实例后 setData 更新选中态
 *
 * 素材说明：图标为抠透明的 PNG，底板与文字均为活文本（见 index.wxss），
 * 这样选中态切换与多语言都不需要再切图。
 */

const TABS = [
  { index: 0, key: 'lobby', label: '大厅', en: 'LOBBY', path: '/pages/lobby/lobby', icon: '/assets/nav/icon_1.png' },
  { index: 1, key: 'rules', label: '规则', en: 'RULES', path: '/pages/rules/rules', icon: '/assets/nav/icon_2.png' },
  { index: 2, key: 'history', label: '战绩', en: 'HISTORY', path: '/pages/history/history', icon: '/assets/nav/icon_3.png' },
  { index: 3, key: 'collections', label: '收藏', en: 'COLLECTIONS', path: '/pages/collections/collections', icon: '/assets/nav/icon_4.png' },
  { index: 4, key: 'ranks', label: '排行榜', en: 'RANKS', path: '/pages/ranks/ranks', icon: '/assets/nav/icon_5.png' },
  { index: 5, key: 'settings', label: '设置', en: 'SETTINGS', path: '/pages/settings/settings', icon: '/assets/nav/icon_6.png' }
];

Component({
  data: {
    selected: 0,
    tabs: TABS,
    safeBottom: 0
  },

  lifetimes: {
    attached() {
      const app = typeof getApp === 'function' ? getApp() : null;
      if (app && typeof app.getSystem === 'function') {
        this.setData({ safeBottom: app.getSystem().safeBottom || 0 });
      }
    }
  },

  methods: {
    onTabTap(e) {
      const index = Number(e.currentTarget.dataset.index);
      if (index === this.data.selected) return;

      const target = TABS[index];
      if (!target) return;

      // 先更新选中态，避免切换过程中的闪烁
      this.setData({ selected: index });
      wx.switchTab({ url: target.path });
    },

    /**
     * 供页面调用，设置当前选中项
     */
    setSelected(index) {
      if (index === this.data.selected) return;
      this.setData({ selected: index });
    }
  }
});
