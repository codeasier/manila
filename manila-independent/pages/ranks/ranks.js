/**
 * 排行榜页
 *
 * 当前为本地榜：按本地存储的对局记录生成，不含任何虚构玩家数据。
 * 联机排行榜需接入后端（云开发/自建服务）后替换 buildBoard()。
 */

const store = require('../../utils/store');

Page({
  data: {
    me: null,
    board: [],
    hasBoard: false,
    mode:'', filters:[{key:'',label:'全部'},{key:'online',label:'好友对战'},{key:'practice',label:'人机练习'}]
  },

  onShow() {
    if (typeof this.getTabBar === 'function') {
      this.getTabBar((tabBar) => {
        if (tabBar) tabBar.setData({ selected: 4 });
      });
    }
    this.load();
  },

  load() {
    const p = store.getProfile();
    const records = store.getHistory();

    // 用历史最佳财富作为榜单成绩；无记录时只有自己一条
    const best = records.reduce((m, r) => Math.max(m, r.wealth || 0), 0);
    const me = {
      name: p.nickname,
      level: p.level,
      wealth: Math.max(best, p.stats.bestWealth || 0),
      isMe: true,
      avatar: p.avatar
    };

    const rows = records.filter(r => (!this.data.mode || r.mode === this.data.mode) && Number.isFinite(r.wealth)).sort((a,b)=>b.wealth-a.wealth);
    const board = rows.map((r,i) => ({
      id:r.id || String(i), rank:rows.findIndex(x=>x.wealth===r.wealth)+1,
      name:(r.mode==='online'?'好友对战':r.mode==='practice'?'人机练习':'历史对局')+' · '+r.playerCount+'人',
      detail:`第 ${r.rank} 名 · ${r.voyages} 航程`, wealth:r.wealth, isMe:i===0, avatar:p.avatar
    }));

    this.setData({
      me,
      board,
      hasBoard: board.length > 0
    });
  },

  filterBoard(e) {
    this.setData({mode:e.currentTarget.dataset.key});
    this.load();
  },

  onGoPlay() {
    wx.navigateTo({ url: this.data.mode === 'online' ? '/pages/room/room' : '/pages/setup/setup' });
  }
});
