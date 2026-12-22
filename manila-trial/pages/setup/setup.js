/**
 * 开局设置页：人数 + 难度 + 规则变体
 * 决定后跳到对局页，把参数通过 query 传过去。
 */

const store = require('../../utils/store');
const practice = require('../../utils/practice');

const LEVEL_INFO = [
  {
    key: 'easy',
    name: '新手',
    desc: '适合入门'
  },
  {
    key: 'normal',
    name: '普通',
    desc: '按预期收益选位'
  },
  {
    key: 'hard',
    name: '困难',
    desc: '推演收益，精准出价'
  }
];

const COUNT_INFO = [
  { n: 3, desc: '每人 4 名帮众' },
  { n: 4, desc: '标准规则：3 轮放置 + 3 轮移动' },
  { n: 5, desc: '' }
];

/** 存疑点对应的引擎开关 */
const VARIANT_INFO = [
  { key: 'pirateBoardingVariant', defaultOn: true },
  {
    key: 'passLocksWholeVoyage',
    title: '放弃放置后整航程不能再放',
    desc: '关闭后，下轮可继续放置',
    defaultOn: true
  },
  {
    key: 'overflowToDock',
    title: '港口占满后进港的船转进船坞',
    desc: '关闭后，该船不进坞',
    defaultOn: true
  },
  {
    key: 'remainderTo',
    title: '平分余数归钱箱',
    desc: '关闭后，余款归港务长',
    defaultOn: true
  }
];

const PRESETS = [
  { name: '新手练习', playerCount: 3, level: 'easy', guided: true, prefs: [0, 0, 0, 2] },
  { name: '标准对局', playerCount: 4, level: 'normal', guided: false, prefs: [0, 0, 0, 0] },
  { name: '快速挑战', playerCount: 5, level: 'hard', guided: false, prefs: [1, 1, 1, 1] }
];

function readVariants(saved = {}) {
  const state = {};
  VARIANT_INFO.forEach(({ key, defaultOn }) => {
    state[key] = typeof saved[key] === 'boolean' ? saved[key] : defaultOn;
  });
  return state;
}

Page({
  data: {
    statusBarHeight: 0,
    presets: PRESETS,
    activePreset: 1,
    variantCount: 0,
    guided: false,
    playerCount: 4,
    level: 'normal',
    counts: COUNT_INFO,
    levels: LEVEL_INFO,
    variants: VARIANT_INFO.filter(v => v.title),
    variantState: readVariants(),
    expanded: false, fields: practice.fields, prefs: practice.normalize()
  },

  onLoad() {
    const app = getApp();
    const settings = store.getSettings();
    const statusBarHeight = app.getSystem().statusBarHeight || 0;
    const capsule = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
    this.updateConfig({
      statusBarHeight,
      navHeight: Math.max(50, ((capsule && capsule.bottom) || 0) - statusBarHeight + 6),
      prefs:practice.normalize(settings.practice), animationOff:settings.animation===false,
      level: LEVEL_INFO.some(l => l.key === settings.aiLevel) ? settings.aiLevel : 'normal',
      playerCount: COUNT_INFO.some(c => c.n === settings.playerCount) ? settings.playerCount : 4,
      guided: settings.setupGuided === true,
      expanded: false,
      variantState: readVariants(settings.setupVariants || {})
    });
  },

  updateConfig(patch) {
    const { playerCount, level, guided, variantState, prefs } = Object.assign({}, this.data, patch);
    const variantCount = VARIANT_INFO.filter(v => variantState[v.key] !== v.defaultOn).length;
    const activePreset = variantCount ? -1 : PRESETS.findIndex(p =>
      p.playerCount === playerCount && p.level === level && p.guided === guided &&
      p.prefs.every((value, i) => value === prefs[i])
    );
    this.setData({ ...patch, activePreset, variantCount });
  },

  onBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/lobby/lobby' });
  },

  explainThreePlayers() {
    wx.showModal({ title: '三人局', content: '每人 4 名帮众，先连放 2 轮再移船。全程共 4 轮放置、3 轮移船。', showCancel: false });
  },

  onPickCount(e) {
    this.updateConfig({ playerCount: parseInt(e.currentTarget.dataset.n, 10) });
  },

  onPickLevel(e) {
    this.updateConfig({ level: e.currentTarget.dataset.key });
  },

  onToggleVariant(e) {
    const key = e.currentTarget.dataset.key;
    const variantState = Object.assign({}, this.data.variantState);
    variantState[key] = !variantState[key];
    this.updateConfig({ variantState });
  },

  onPickPirates(e) {
    const pirateBoardingVariant = e.currentTarget.dataset.mode === 'enhanced';
    this.updateConfig({ variantState: { ...this.data.variantState, pirateBoardingVariant } });
  },

  onGuideChange(e) { this.updateConfig({guided: !!e.detail.value}); },

  toggleAdvanced() { this.setData({expanded:!this.data.expanded}); },
  resetPrefs() { this.updateConfig({prefs:practice.normalize()}); },
  pickPref(e) {
    const {row,choice}=e.currentTarget.dataset;
    const next=this.data.prefs.slice();
    next[Number(row)]=Number(choice);
    this.updateConfig({prefs:practice.normalize(next)});
  },
  onShow(){
    const log=require('../../utils/resume').read();
    this.setData({saved:log && log.init ? log.init.playerCount : 0});
  },
  resumePractice(){ wx.navigateTo({url:'/pages/game/game?resume=1'}); },
  choosePreset(e){
    const { playerCount, level, guided, prefs } = PRESETS[e.currentTarget.dataset.i];
    this.updateConfig({ playerCount, level, guided, prefs: prefs.slice(), variantState: readVariants(), expanded: false });
  },
  onStart() {
    if(require('../../utils/resume').read()) return wx.showModal({title:'开始新对局？',content:'新对局将覆盖本机未完成的人机存档。',confirmText:'开始新局',success:r=>{if(r.confirm)this.startPractice();}});
    this.startPractice();
  },
  startPractice() {
    const { playerCount, level, variantState } = this.data;
    store.saveSettings({ aiLevel: level, playerCount, practice: this.data.prefs,
      setupGuided: this.data.guided, setupVariants: variantState });

    // 把开关转成引擎 config
    const config = {
      rulesVersion: 2,
      pirateBoardingVariant: variantState.pirateBoardingVariant,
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
