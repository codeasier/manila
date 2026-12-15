/**
 * 收藏页
 * 展示在规则页收藏的章节（store.favorites 存的是规则章节 key）。
 */

const R = require('../../engine/rules-data');
const store = require('../../utils/store');

Page({
  data: {
    items: [],
    hasItems: false,
    goods: []
  },

  onShow() {
    if (typeof this.getTabBar === 'function') {
      this.getTabBar((tabBar) => {
        if (tabBar) tabBar.setData({ selected: 3 });
      });
    }
    this.load();
  },

  load() {
    const favs = store.getFavorites();
    const items = R.RULE_SECTIONS.filter((s) => favs.indexOf(s.key) >= 0).map((s) => ({
      key: s.key,
      title: s.title,
      count: s.items.length,
      preview: s.items[0] || ''
    }));
    // 四种货物卡片：方便快速查利润与位数
    const goods = R.GOODS_ORDER.map((k) => {
      const g = R.GOODS[k];
      return {
        key: g.key,
        name: g.name,
        color: g.color,
        profit: g.profit,
        slotCount: g.slots.length,
        slotsText: g.slots.join('/')
      };
    });

    this.setData({ items, hasItems: items.length > 0, goods });
  },

  onRemove(e) {
    const key = e.currentTarget.dataset.key;
    store.toggleFavorite(key);
    this.load();
    wx.showToast({ title: '已取消收藏', icon: 'none', duration: 1200 });
  },

  onGoRules() {
    wx.switchTab({ url: '/pages/rules/rules' });
  }
});
