/**
 * 设置页
 * 玩家资料与本地偏好均存本地；「恢复默认设置」保留昵称与头像。
 */

const store = require('../../utils/store');
const P = require('../../utils/profile');

const VERSION = '1.0.0';

Page({
  data: {
    profile: null,
    settings: null,
    syncHint: '',
    version: VERSION
  },

  onShow() {
    if (typeof this.getTabBar === 'function') {
      this.getTabBar((tabBar) => {
        if (tabBar) tabBar.setData({ selected: 5 });
      });
    }
    this.load();
    this.restoreFromCloud();
  },

  load() {
    const profile = store.getProfile();
    // 自定义头像优先用本机路径，没有则用云端同步来的缩略图，再退回预设图
    if (!profile.avatar || profile.avatar.indexOf('assets/') >= 0) {
      if (profile.avatarData) profile.avatar = profile.avatarData;
    }
    profile.nickname = P.displayName(profile.nickname, '马尼拉老船长');
    this.setData({
      profile,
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
        this.syncProfile();
      }
    });
  },

  onChooseAvatar(e) {
    const url = e.detail && e.detail.avatarUrl;
    if (!url) {
      wx.showToast({ title: '当前环境无法调起微信头像，请重试', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '处理中', mask: true });
    // 临时路径只在本次会话有效，必须转存本机 + 压成可上云的缩略图
    P.prepareAvatar(url, this.data.profile.uid || '').then((res) => {
      wx.hideLoading();
      store.saveProfile({
        avatar: res.avatarUrl || url,
        avatarData: res.avatarData || '',
        avatarKey: ''
      });
      this.load();
      if (!res.avatarData) {
        wx.showToast({ title: '头像已更新（本机可见）', icon: 'none' });
      } else {
        wx.showToast({ title: '头像已更新', icon: 'none' });
      }
      this.syncProfile();
    }).catch(() => {
      wx.hideLoading();
      wx.showToast({ title: '头像处理失败，请重试', icon: 'none' });
    });
  },

  /** 昵称与头像保存后同步到云端，供其他玩家看到 */
  syncProfile() {
    const p = store.getProfile();
    P.pushProfile(p).then((res) => {
      if (res.ok) this.setData({ syncHint: '已同步到云端' });
      else this.setData({ syncHint: '仅保存在本机，登录后可同步' });
    });
  },

  /** 首次进入时尝试从云端恢复资料（换设备 / 重装） */
  restoreFromCloud() {
    P.pullProfile().then((res) => {
      if (!res.ok || !res.profile) return;
      const cur = store.getProfile();
      const same = cur.nickname === res.profile.nickname &&
        (cur.avatarData || '') === (res.profile.avatar_data || '');
      if (same) return;
      store.saveProfile({
        nickname: res.profile.nickname || cur.nickname,
        avatarKey: res.profile.avatar_key || cur.avatarKey,
        avatarData: res.profile.avatar_data || '',
        coins: res.profile.coins === null || res.profile.coins === undefined
          ? cur.coins
          : Math.round(Number(res.profile.coins) || 0)
      });
      this.load();
    });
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
