/**
 * 设置页
 * 玩家资料与本地偏好均存本地；「恢复默认设置」保留昵称与头像。
 */

const store = require('../../utils/store');

const VERSION = '1.0.0';

Page({
  data: {
    profile: null,
    settings: null,
    version: VERSION
  },

  onShow() {
    if (typeof this.getTabBar === 'function') {
      this.getTabBar((tabBar) => {
        if (tabBar) tabBar.setData({ selected: 5 });
      });
    }
    this.load();
  },

  load() {
    this.setData({
      profile: store.getProfile(),
      settings: store.getSettings()
    });
  },

  onToggle(e) {
    const key = e.currentTarget.dataset.key;
    const next = store.saveSettings({ [key]: e.detail.value });
    this.setData({ settings: next });
  },

  onEditName() {
    wx.showModal({
      title: '修改昵称',
      editable: true,
      placeholderText: this.data.profile.nickname,
      maxLength: 12,
      success: (res) => {
        if (!res.confirm) return;
        const name = (res.content || '').trim();
        if (!name) {
          wx.showToast({ title: '昵称不能为空', icon: 'none' });
          return;
        }
        store.saveProfile({ nickname: name });
        this.load();
      }
    });
  },

  onChooseAvatar(e) {
    const url = e.detail && e.detail.avatarUrl;
    if (!url) return;
    // 临时路径在本机有效；正式环境应上传到云存储后保存 fileID
    store.saveProfile({ avatar: url });
    this.load();
    wx.showToast({ title: '头像已更新', icon: 'none' });
  },

  onReset() {
    wx.showModal({
      title: '恢复默认设置',
      content: '将清空对局记录与收藏，并恢复默认偏好。昵称和头像会保留。',
      confirmText: '恢复',
      confirmColor: '#e5484d',
      success: (res) => {
        if (!res.confirm) return;
        store.resetAll();
        this.load();
        wx.showToast({ title: '已恢复默认', icon: 'none' });
      }
    });
  },

  onAbout() {
    wx.showModal({
      title: '关于',
      content: `马尼拉桌游小程序 v${VERSION}\n\n《马尼拉》(Manila) 由 Franz-Benno Delonge 设计，Zoch Verlag 2005 年出版。本小程序为规则速查与对局辅助工具。`,
      showCancel: false
    });
  },

  onShareAppMessage() {
    return {
      title: '马尼拉 · 黑市走私商的海上博弈',
      path: '/pages/lobby/lobby'
    };
  }
});
