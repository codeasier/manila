/**
 * 开局设置页：人数 + 难度 + 规则变体
 * 决定后跳到对局页，把参数通过 query 传过去。
 */

const R = require('../../engine/rules-data');
const AI = require('../../engine/ai');
const store = require('../../utils/store');
const practice = require('../../utils/practice');

const LEVEL_INFO = [
  {
    key: 'easy',
    name: '新手',
    desc: '出价保守、偶尔乱放，适合熟悉规则'
  },
  {
    key: 'normal',
    name: '普通',
    desc: '按期望值选点位，会和你抢高价值位置'
  },
  {
    key: 'hard',
    name: '困难',
    desc: '每一步都推演放与不放的收益差，出价精准'
  }
];

const COUNT_INFO = [
  { n: 3, desc: '每人 4 个帮众，先连放 2 轮再移船' },
  { n: 4, desc: '标准规则：3 轮放置 + 3 轮移动' },
  { n: 5, desc: '人更多，位置抢得更凶' }
];

/** 存疑点对应的引擎开关 */
const VARIANT_INFO = [
  {
    key: 'passLocksWholeVoyage',
    title: '放弃放置后整航程不能再放',
    desc: '关闭后改为只有本轮不能再放（存疑点 Q1）',
    defaultOn: true
  },
  {
    key: 'overflowToDock',
    title: '港口占满后进港的船转进船坞',
    desc: '关闭后该船不进坞（存疑点 Q4）',
    defaultOn: true
  },
  {
    key: 'remainderTo',
    title: '平分余数归钱箱',
    desc: '关闭后余数归港务长（存疑点 Q7，现有数值下不会出现余数）',
    defaultOn: true
  }
];

Page({
  data: {
    statusBarHeight: 0,
    presets:[{name:'新手练习',level:'easy',prefs:[0,0,0,2]},{name:'标准对局',level:'normal',prefs:[2,1,0,0]},{name:'快速挑战',level:'hard',prefs:[1,1,1,1]}],
    playerCount: 4,
    level: 'normal',
    counts: COUNT_INFO,
    levels: LEVEL_INFO,
    variants: VARIANT_INFO,
    variantState: {},
    variantOnCount: 3,
    showVariants: false, expanded:false, fields:practice.fields, prefs:practice.normalize()
  },

  onLoad() {
    const app = getApp();
    const settings = store.getSettings();
    const variantState = {};
    VARIANT_INFO.forEach((v) => {
      variantState[v.key] = v.defaultOn;
    });
    this.setData({
      statusBarHeight: app.getSystem().statusBarHeight || 0,
      prefs:practice.normalize(settings.practice), animationOff:settings.animation===false,
      level: settings.aiLevel || 'normal',
      playerCount: settings.playerCount || 4,
      variantState
    });
  },

  onBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/lobby/lobby' });
  },

  onPickCount(e) {
    this.setData({ playerCount: parseInt(e.currentTarget.dataset.n, 10) });
  },

  onPickLevel(e) {
    this.setData({ level: e.currentTarget.dataset.key });
  },

  onToggleVariants() {
    this.setData({ showVariants: !this.data.showVariants });
  },

  onToggleVariant(e) {
    const key = e.currentTarget.dataset.key;
    const variantState = Object.assign({}, this.data.variantState);
    variantState[key] = !variantState[key];
    this.setData({ variantState });
  },

  onGuideChange(e) { this.setData({guided: !!e.detail.value}); },

  toggleAdvanced() { this.setData({expanded:!this.data.expanded}); },
  resetPrefs() { this.setData({prefs:practice.normalize()}); },
  pickPref(e) {
    const {row,choice}=e.currentTarget.dataset;
    const next=this.data.prefs.slice();
    next[Number(row)]=Number(choice);
    this.setData({prefs:practice.normalize(next)});
  },
  onShow(){
    const log=require('../../utils/resume').read();
    this.setData({saved:log && log.init ? log.init.playerCount : 0});
  },
  resumePractice(){ wx.navigateTo({url:'/pages/game/game?resume=1'}); },
  choosePreset(e){
    const p=this.data.presets[e.currentTarget.dataset.i];
    this.setData({level:p.level,prefs:p.prefs.slice(),guided:p.level==='easy',expanded:true});
  },
  onStart() {
    if(require('../../utils/resume').read()) return wx.showModal({title:'开始新对局？',content:'新对局将覆盖本机未完成的人机存档。',confirmText:'开始新局',success:r=>{if(r.confirm)this.startPractice();}});
    this.startPractice();
  },
  startPractice() {
    const { playerCount, level, variantState } = this.data;
    store.saveSettings({ aiLevel: level, playerCount, practice:this.data.prefs });

    // 把开关转成引擎 config
    const config = {
      passLocksWholeVoyage: !!variantState.passLocksWholeVoyage,
      overflowToDock: !!variantState.overflowToDock,
      remainderTo: variantState.remainderTo ? 'bank' : 'harborMaster'
    };
    let cfg = '';
    try {
      cfg = encodeURIComponent(JSON.stringify(config));
    } catch (e) {
      cfg = '';
    }

    const seed = Date.now() % 1000000;
    wx.navigateTo({
      url: `/pages/game/game?n=${playerCount}&level=${level}&seed=${seed}&guide=${this.data.guided ? 1 : 0}&cfg=${cfg}`
    });
  },

  onShareAppMessage() {
    return {
      title: '马尼拉 · 来一局人机对战',
      path: '/pages/lobby/lobby'
    };
  }
});
