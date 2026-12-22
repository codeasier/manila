/**
 * 大厅页
 * 海港 → 可恢复对局 → 新局与工具 → 底部导航
 */

const store = require('../../utils/store');

const ANNOUNCEMENTS = [
  '港务长可买 1 张股票，并决定装货与船位。',
  '三艘船的起点之和为 9。',
  '到港货物涨一档，任一货物涨到 30 即终局。'
];

Page({
  data: {
    statusBarHeight: 0,
    // 顶栏右侧要避开的宽度（px）：微信胶囊左边界到屏幕右缘 + 12px 安全间距
    capsuleInset: 0,
    // 顶栏内容区的垂直对齐基准（px）：胶囊中心线，让内容与胶囊居中对齐
    capsuleMid: 0,
    profile: null,
    // 金币显示（带千分位；负数带减号）
    coinsText: '0',
    coinsNegative: false,
    // 模式卡（快速匹配已按素材说明移除）
    cards: [
      { key: 'room', title: '好友对战', icon: '/assets/lobby/icon_room.png' },
      { key: 'ai', title: '人机对战', icon: '/assets/lobby/icon_ai.png' },
      { key: 'rules', title: '规则速查', icon: '/assets/nav/icon_2.png' },
      { key: 'ranked', title: '排行榜', icon: '/assets/lobby/icon_ranked.png' }
    ]
  },

  onLoad() {
    const app = getApp();
    // 只读取系统信息供 CSS 变量使用，不做任何布局计算——
    // 布局交给 CSS flex 自适应（屏幕旋转、分屏都能自动适配）。
    const sys = app.getSystem();
    this.setData({
      statusBarHeight: sys.statusBarHeight || 0,
      capsuleInset: this.computeCapsuleInset(sys),
      capsuleMid: this.computeCapsuleMid(sys)
    });
    this.refreshProfile();
  },

  /**
   * 顶栏右侧需要让出的宽度（px）。
   *
   * 微信右上角的胶囊按钮是系统画的，不受页面控制。货币区若排到它下面
   * 会被压住一截（真机截图确认过）。这里按胶囊左边界算出让出量，
   * 再加 12px 安全间距。拿不到胶囊信息时退回 94px（87px 宽 + 7px 右距）。
   */
  computeCapsuleInset(sys) {
    const width = sys.windowWidth || 375;
    if (typeof wx === 'undefined' || typeof wx.getMenuButtonBoundingClientRect !== 'function') {
      return 94 + 12;
    }
    try {
      const rect = wx.getMenuButtonBoundingClientRect();
      if (!rect || !rect.left) return 94 + 12;
      return Math.max(0, Math.ceil(width - rect.left)) + 12;
    } catch (e) {
      return 94 + 12;
    }
  },

  /**
   * 胶囊的垂直中心线（px），顶栏内容区据此与胶囊居中对齐。
   * 拿不到时退回「状态栏 + 16px」。
   */
  computeCapsuleMid(sys) {
    const statusH = sys.statusBarHeight || 0;
    if (typeof wx === 'undefined' || typeof wx.getMenuButtonBoundingClientRect !== 'function') {
      return statusH + 16;
    }
    try {
      const rect = wx.getMenuButtonBoundingClientRect();
      if (!rect || !rect.top) return statusH + 16;
      return Math.round(rect.top + rect.height / 2);
    } catch (e) {
      return statusH + 16;
    }
  },

  refreshPractice() {
    const info=require('../../utils/resume').preview();
    this.setData({practiceSave:info ? {summary:info.summary,time:info.time}:null}, () => this.fitWater());
  },
  managePractice() {
    const resume=require('../../utils/resume');
    const info=resume.preview();
    if(!info) return this.refreshPractice();
    wx.showActionSheet({itemList:['继续上局','新局设置','放弃本机存档'],alertText:info.summary+' · '+info.time,success:({tapIndex})=>{
      if(tapIndex===0) return wx.navigateTo({url:'/pages/game/game?resume=1'});
      if(tapIndex===1) return wx.navigateTo({url:'/pages/setup/setup'});
      if(tapIndex!==2) return;
      wx.showModal({title:'放弃本机存档？',content:info.summary+'\n'+info.time+'\n删除后无法恢复，不影响历史战绩或好友房。',confirmText:'放弃存档',confirmColor:'#b23529',success:r=>{
        if(!r.confirm) return;
        const ok=resume.discard(info.raw);
        this.refreshPractice();
        wx.showToast({title:ok?'已放弃存档':'存档变化或删除失败',icon:'none'});
      }});
    }});
  },
  onShow() {
    this.syncTabBar();
    const uid=wx.getStorageSync('roomWeChatUid');
    const code = uid && wx.getStorageSync('recentRoom:'+uid);
    this.setData({recentRoom: /^[0-9a-f]{6}$/i.test(code || '') ? String(code) : ''});
    this.refreshPractice();
    this.setData({ portMotion: store.getSettings().animation !== false });
    this.refreshProfile();
  },

  onReady() { this.fitWater(); },
  onResize({size}) {
    this.setData({capsuleInset:this.computeCapsuleInset(size),
      capsuleMid:this.computeCapsuleMid(this.data)}, () => this.fitWater());
  },
  fitWater() {
    if (!wx.createSelectorQuery) return;
    wx.createSelectorQuery().in(this).select('.hero').boundingClientRect(rect => {
      if (!rect || !rect.width || !rect.height) return;
      // 与港湾插画的 aspectFill 居中裁切保持一致。
      const scale = Math.max(rect.width / 941, rect.height / 900);
      this.setData({ waterStyle: `width:${941 * scale}px;height:${900 * scale}px` });
    }).exec();
  },
  onHide() {
    this.setData({ portMotion: false });
  },

  syncTabBar() {
    if (typeof this.getTabBar === 'function') {
      this.getTabBar((tabBar) => {
        if (tabBar) tabBar.setData({ selected: 0 });
      });
    }
  },

  refreshProfile() {
    const p = store.getProfile();
    const coins = Number(p.coins) || 0;
    this.setData({
      profile: p,
      // 金币可为负：负数走「−1,240」的写法，不要吞掉符号
      coinsText: (coins < 0 ? '−' : '') + this.formatNumber(Math.abs(coins)),
      coinsNegative: coins < 0
    });
  },

  formatNumber(n) {
    const s = String(Math.abs(Math.round(n || 0)));
    return (n < 0 ? '-' : '') + s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  },

  onCardTap(e) {
    const key = e.currentTarget.dataset.key;
    if (key === 'rules') {
      wx.switchTab({ url: '/pages/rules/rules' });
      return;
    }
    if (key === 'ai') {
      wx.navigateTo({ url: '/pages/setup/setup' });
      return;
    }
    if (key === 'room') {
      wx.navigateTo({ url: '/pages/room/room' });
      return;
    }
    if (key === 'ranked') {
      wx.switchTab({ url: '/pages/ranks/ranks' });
    }
  },

  openBulletin() {
    wx.showModal({ title: '港口公告', showCancel: false, confirmText: '返回大厅',
      content: ANNOUNCEMENTS.join('\n\n') });
  },

  resumePractice() {
    if (this.data.practiceSave) wx.navigateTo({url:'/pages/game/game?resume=1'});
  },

  resumeRoom() {
    if (this.data.recentRoom) wx.navigateTo({url:'/pages/room/room?code='+encodeURIComponent(this.data.recentRoom)+'&resume=1'});
  },

  onShortcut(e) {
    const key = e.currentTarget.dataset.key;
    if (key === 'settings') {
      wx.switchTab({ url: '/pages/settings/settings' });
    } else if (key === 'rank') {
      wx.switchTab({ url: '/pages/ranks/ranks' });
    } else if (key === 'mail') {
      this.openBulletin();
    }
  },

  /** 金币是联机对局盈亏的累计账本，点开解释清楚，不给「充值」这类假承诺 */
  onCoinsInfo() {
    const coins = store.getCoins();
    wx.showModal({
      title: '金币',
      content: `当前 ${coins} 枚\n好友对战每局增减：终局财富 − 30。\n人机对战不计金币。`,
      showCancel: false,
      confirmText: '知道了'
    });
  },

  onAvatarTap() {
    this.setData({ editing: true, draftAvatar: '', draftName: this.data.profile.nickname });
  },
  closeProfile() {
    if (!this.data.saving) this.setData({ editing: false, draftAvatar: '' });
  },
  choosePortrait(e) {
    if (e.detail.avatarUrl) this.setData({ draftAvatar: e.detail.avatarUrl });
  },
  saveCaptain(e) {
    if (this.data.saving) return;
    const nickname = (e.detail.value.nickname || '').trim();
    if (!nickname || Array.from(nickname).length > 12) return wx.showToast({title:'请填写 1–12 字昵称',icon:'none'});
    const fail = () => {
      this.setData({saving:false});
      wx.showToast({title:'保存失败，请重试',icon:'none'});
    };
    const finish = (avatar, avatarData) => {
      try {
        store.saveProfile({ nickname, avatar });
        if (avatarData !== undefined) store.saveProfile({ avatarData });
        const profile = store.getProfile();
        if (profile.nickname !== nickname || profile.avatar !== avatar) return fail();
        this.setData({profile, saving:false, editing:false, draftAvatar:''});
      } catch (err) { return fail(); }
      // 昵称/头像改了要推上云：房间席位与对局头像按 uid 查 manila_profiles，
      // 不推的话好友那边只能拿到旧昵称、或压根没有头像（失败静默，不挡本机保存）
      try { require('../../utils/profile').pushProfile(store.getProfile()); } catch (err) { /* 静默 */ }
    };
    if (!this.data.draftAvatar) return finish(this.data.profile.avatar);
    this.setData({saving:true});
    // 选出的微信头像是临时路径：转存本机 + 压成可上云的缩略图（avatarData），
    // 与设置页同一条链路，确保其他玩家能看到
    const P = require('../../utils/profile');
    P.prepareAvatar(this.data.draftAvatar, '').then((res) => {
      finish(res.avatarUrl || this.data.draftAvatar, res.avatarData || '');
    }).catch(fail);
  },

  onShareAppMessage() {
    return {
      title: '马尼拉 · 黑市走私商的海上博弈',
      path: '/pages/lobby/lobby',
      imageUrl: '/assets/lobby/logo.png'
    };
  }
});
