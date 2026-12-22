/**
 * 战绩页
 * 对局记录由对局页在终局时写入（utils/store.addHistory），
 * 字段与 pages/game/game.js 的 onGameOver 保持一致：
 *   { id, at, playerCount, level, voyages, rank, wealth, cash, shares, ranking }
 */

const store = require('../../utils/store');

const LEVEL_LABEL = {
  easy: '新手',
  normal: '普通',
  hard: '困难'
};

function formatTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

Page({
  data: {
    records: [],
    mode: 'all',
    modes: [{key:'all',label:'全部'},{key:'online',label:'好友对战'},{key:'practice',label:'人机练习'}],
    stats: null,
    winRate: '—',
    hasRecords: false,
    bestWealth: 0
  },

  onShow() {
    if (typeof this.getTabBar === 'function') {
      this.getTabBar((tabBar) => {
        if (tabBar) tabBar.setData({ selected: 2 });
      });
    }
    this.load();
  },

  onHide(){this.pauseReplay();},
  onUnload(){clearTimeout(this.playTimer);this.frames=null;},
  pauseReplay(){
    clearTimeout(this.playTimer);
    if(this.data.playing) this.setData({playing:false});
  },
  seekReplay(index){
    if(!this.frames) return;
    const cursor=Math.max(0,Math.min(this.frames.length-1,index));
    const frame=this.frames[cursor],part=frame.part;
    const patch={frame,cursor};
    if(part!==this.data.part) Object.assign(patch,{part,analysis:this.reports[part-1],lines:this.voyages[part-1]});
    this.setData(patch);
  },
  jumpMoment(e){
    const index=Number(e.currentTarget.dataset.frame);
    if(!this.frames || !this.frames[index] || this.frames[index].part!==this.data.part) return;
    this.pauseReplay();
    this.seekReplay(index);
  },
  stepReplay(e){
    this.pauseReplay();
    this.seekReplay(e.detail.value!=null?Number(e.detail.value):this.data.cursor+Number(e.currentTarget.dataset.delta));
  },
  scheduleReplay(){
    clearTimeout(this.playTimer);
    if(this.data.cursor>=this.data.last) return this.pauseReplay();
    this.playTimer=setTimeout(()=>{
      if(!this.frames || !this.data.playing) return;
      this.seekReplay(this.data.cursor+1);this.scheduleReplay();
    },1500/this.data.rate);
  },
  playReplay(){
    if(this.data.playing) return this.pauseReplay();
    if(this.data.cursor===this.data.last) this.seekReplay(0);
    this.setData({playing:true});this.scheduleReplay();
  },
  speedReplay(){
    this.setData({rate:this.data.rate===4?1:this.data.rate*2});
    if(this.data.playing) this.scheduleReplay();
  },
  jumpReplay(e){this.moveReview({currentTarget:{dataset:{part:Number(e.detail.value)+1}}});},
  load() {
    this.pauseReplay();this.frames=null;this.setData({reviewId:null});
    const p = store.getProfile();
    const mode = this.data.mode;
    const records = store.getHistory().filter(r => mode === 'all' || r.mode === mode).map((r, i) => {
      const rank = r.rank || '—';
      const ranking = (r.ranking || []).slice().sort((a,b)=>b.wealth-a.wealth);
      ranking.forEach((x,j)=>{ranking[j]={...x,place:ranking.findIndex(y=>y.wealth===x.wealth)+1};});
      return {
        replay: !!r.replay,
        id: r.id || String(i),
        modeText: r.mode === 'online' ? '好友对战' : r.mode === 'practice' ? (LEVEL_LABEL[r.level] || '普通') + ' AI' : '历史对局',
        levelText: LEVEL_LABEL[r.level] || '普通',
        players: r.playerCount || 4,
        voyages: r.voyages || 0,
        place: rank,
        isWin: rank === 1,
        wealth: r.wealth || 0,
        cash: r.cash || 0,
        shares: r.shares || 0,
        timeText: formatTime(r.at),
        // 当局冠军，方便一眼看到赢的是谁
        ranking,
        net: Number.isFinite(r.cash) ? r.wealth-r.cash : '—',
        champion: ranking.filter(x=>x.place===1).map(x=>x.name).join('、') || '—'
      };
    });
    const games = p.stats.games || 0;
    const wins = p.stats.wins || 0;

    const recentWins = records.filter(r => r.isWin).length;
    const awards = [games && '初次远航', wins && '港口新星', wins >= 10 && '十胜船长', p.stats.bestWealth >= 200 && '马尼拉首富'].filter(Boolean);
    this.setData({
      records, awards, recentWins, expanded: null,
      recentRate: records.length ? Math.round(100*recentWins/records.length)+'%' : '—',
      hasRecords: records.length > 0,
      stats: p.stats,
      winRate: games > 0 ? Math.round((wins / games) * 100) + '%' : '—',
      bestWealth: p.stats.bestWealth || 0
    });
  },

  changeMode(e) {
    this.setData({mode:e.currentTarget.dataset.key});
    this.load();
  },
  toggleReport(e) {
    const id=e.currentTarget.dataset.id;
    this.pauseReplay();
    this.setData({expanded:this.data.expanded===id?null:id});
  },
  openReview(e) {
    this.pauseReplay();
    const id=e.currentTarget.dataset.id;
    if(this.data.reviewId===id) return this.setData({reviewId:null,lines:[]});
    try {
      const result=require('../../utils/review')(store.getReplay(id));
      const record=this.data.records.find(x=>x.id===id);
      if(!record || !record.ranking.every(p=>result.ranking.some(q=>q.seat===p.seat && q.wealth===p.wealth))) throw Error('不一致');
      this.voyages=result.voyages;
      this.reports=result.reports;
      this.frames=result.frames;this.starts=result.starts;
      this.setData({cursor:0,last:this.frames.length-1,frame:this.frames[0],rate:1,parts:this.starts.map((_,i)=>`第 ${i+1} 航程`)});
      this.setData({whole:true,bill:result.bill,analysis:this.reports[0],trend:require('../../utils/trend')(this.reports)});
      this.setData({reviewId:id,part:1,total:this.voyages.length,lines:this.voyages[0],showBill:false,showLines:false});
    } catch(err){wx.showToast({title:'复盘缺失或不兼容',icon:'none'});}
  },
  toggleBill(){this.setData({showBill:!this.data.showBill});},
  toggleLines(){this.setData({showLines:!this.data.showLines});},
  switchBill(){this.setData({whole:!this.data.whole});},
  moveReview(e){
    const part=Number(e.currentTarget.dataset.part) || this.data.part+Number(e.currentTarget.dataset.step);
    this.pauseReplay();
    if(this.starts && this.starts[part-1]!=null) this.seekReplay(this.starts[part-1]);
  },
  onClear() {
    wx.showModal({
      title: '清空战绩',
      content: '将清空本机最近对局、复盘和单局榜，保留累计统计及成就。此操作不可撤销。',
      confirmText: '清空',
      confirmColor: '#e5484d',
      success: (res) => {
        if (!res.confirm) return;
        store.clearHistory();
        this.load();
        wx.showToast({ title: '已清空', icon: 'none' });
      }
    });
  },

  onGoLobby() {
    wx.switchTab({ url: '/pages/lobby/lobby' });
  },

  onEmptyPlay() {
    wx.navigateTo({url:this.data.mode === 'online' ? '/pages/room/room' : '/pages/setup/setup'});
  },
  onGoSetup() {
    wx.navigateTo({ url: '/pages/setup/setup' });
  }
});
