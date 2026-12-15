/**
 * 规则速查页
 * 数据全部来自 engine/rules-data.js（已交叉核对的规则基线），
 * 页面只做展示与收藏，不含任何规则判断逻辑。
 */

const R = require('../../engine/rules-data');
const store = require('../../utils/store');

/** 把货物数据转成表格行 */
function buildGoodsRows() {
  return R.GOODS_ORDER.map((key) => {
    const g = R.GOODS[key];
    return {
      key: g.key,
      name: g.name,
      color: g.color,
      profit: g.profit,
      slotCount: g.slots.length,
      slotsText: g.slots.join(' / ')
    };
  });
}

/** 把港口/船坞数据转成表格行 */
function buildBerthRows() {
  return ['A', 'B', 'C'].map((k) => {
    const b = R.BERTHS[k];
    return { key: b.key, cost: b.cost, reward: b.reward, label: b.label };
  });
}

Page({
  data: {
    statusBarHeight: 0,
    // 顶部页签
    tabs: [
      { key: 'flow', label: '流程' },
      { key: 'spots', label: '点位数值' },
      { key: 'rules', label: '细则' },
      { key: 'open', label: '存疑' }
    ],
    activeTab: 'flow',
    phases: R.PHASES,
    goodsRows: buildGoodsRows(),
    berthRows: buildBerthRows(),
    pirate: R.PIRATE,
    pilot: R.PILOT,
    insurance: R.INSURANCE,
    priceTrack: R.PRICE_TRACK,
    sections: R.RULE_SECTIONS,
    openQuestions: R.OPEN_QUESTIONS,
    favorites: [],
    // 展开状态：存疑点默认收起
    expanded: {}
  },

  onLoad() {
    const app = getApp();
    this.setData({
      statusBarHeight: app.getSystem().statusBarHeight || 0,
      favorites: store.getFavorites()
    });
  },

  onShow() {
    if (typeof this.getTabBar === 'function') {
      this.getTabBar((tabBar) => {
        if (tabBar) tabBar.setData({ selected: 1 });
      });
    }
    this.setData({ favorites: store.getFavorites() });
  },

  onTabTap(e) {
    const key = e.currentTarget.dataset.key;
    if (key === this.data.activeTab) return;
    this.setData({ activeTab: key });
  },

  onToggleQuestion(e) {
    const id = e.currentTarget.dataset.id;
    const expanded = Object.assign({}, this.data.expanded);
    expanded[id] = !expanded[id];
    this.setData({ expanded });
  },

  onToggleFavorite(e) {
    const id = e.currentTarget.dataset.id;
    const list = store.toggleFavorite(id);
    this.setData({ favorites: list });
    wx.showToast({
      title: list.indexOf(id) >= 0 ? '已加入收藏' : '已取消收藏',
      icon: 'none',
      duration: 1200
    });
  },

  onShareAppMessage() {
    return {
      title: '马尼拉规则速查 · 点位数值一屏看完',
      path: '/pages/rules/rules'
    };
  }
});
