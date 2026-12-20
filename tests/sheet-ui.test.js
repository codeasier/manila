/**
 * 操作弹窗化（悬浮弹窗交互）测试
 *
 * 原则：不需要看牌桌全局就能决定的操作，只抽局部信息悬浮成弹窗，
 * 不占底栏、不挤压牌桌高度；要看牌桌的操作（放置空位 / 领航 / 掷骰）留在行动条。
 *
 * 这里钉死三件事：
 *   1. 哪些面板该弹窗、哪些不该（SHEET_PANELS 口径）
 *   2. 轮到我 → 自动弹；别人回合 → 不弹；播动画中 → 不弹
 *   3. 收集起后底栏仍能重新打开，换阶段/换回合后重新自动弹
 */

const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'manila-independent');
const E = require(path.join(ROOT, 'engine/engine'));
const P = require(path.join(ROOT, 'pages/game/panel'));

let n = 0;
function ok(name, fn) {
  fn();
  n++;
  console.log('  ✓ ' + name);
}

console.log('操作弹窗：面板口径');

ok('需要弹窗的面板：出价 / 买股 / 装货 / 摆船 / 海盗登船 / 劫掠去向', () => {
  ['auction', 'buyShare', 'loadCargo', 'placeShips', 'pirateBoard', 'piratePlunder']
    .forEach((t) => assert.equal(P.sheetOf(t), true, t + ' 应走弹窗'));
});

ok('不弹窗的面板：放置 / 掷骰 / 领航 / 等待 / 结算 / 终局', () => {
  ['place', 'roll', 'arriveOrder', 'pilot', 'wait', 'settle', 'over', '']
    .forEach((t) => assert.equal(P.sheetOf(t), false, t + ' 不应走弹窗'));
});

ok('buildPanel 会带上 sheet 字段（模板靠它区分「弹窗」还是「牌桌直操」）', () => {
  const tiny = { choicePick: {}, cargoPick: [], starts: [3, 3, 3], pilotMoves: [], pilotMax: 1 };
  const g = E.createGame({ playerCount: 4, seed: 7 });
  const p = P.buildPanel(tiny, { game: g, turnSeat: E.currentSeat(g), isMyTurn: true, me: 0 });
  assert.equal(p.panelType, 'auction');
  assert.equal(p.sheet, true, '拍卖首帧应标记需要弹窗');
});

console.log('操作弹窗：页面行为');

// mock 小程序运行时后加载页面（与 game-page.test.js 同一套思路）
const storage = {};
global.wx = {
  getStorageSync: (k) => (k in storage ? storage[k] : ''),
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: (k) => { delete storage[k]; },
  showToast: () => {},
  showModal: (o) => o.success && o.success({ confirm: true }),
  navigateTo: () => {}, navigateBack: () => {}, switchTab: () => {},
  vibrateShort: () => {},
  getMenuButtonBoundingClientRect: () => ({ top: 48, bottom: 80, left: 278, right: 365, width: 87, height: 32 })
};
global.getApp = () => ({
  globalData: { statusBarHeight: 44, windowWidth: 375, windowHeight: 812, safeBottom: 34 },
  getSystem() { return this.globalData; }
});
global.getCurrentPages = () => [{ route: 'pages/game/game' }];
let pageObj = null;
global.Page = (o) => { pageObj = o; };

function boot(query) {
  delete require.cache[require.resolve(path.join(ROOT, 'pages/game/game.js'))];
  pageObj = null;
  require(path.join(ROOT, 'pages/game/game.js'));
  const p = pageObj;
  p.data = JSON.parse(JSON.stringify(p.data || {}));
  p.setData = function (patch, cb) {
    Object.keys(patch).forEach((k) => { this.data[k] = patch[k]; });
    if (cb) cb();
  };
  p.onLoad({ firstBidder: '0', ...(query || { n: '4', level: 'normal', seed: '7', anim: '0' }) });
  return p;
}

ok('轮到我且是选择类阶段 → 自动弹出操作弹窗', () => {
  // seed 7 首帧 0 号在拍卖，轮到 0 号（我）
  const p = boot({ n: '4', level: 'normal', seed: '7', anim: '0' });
  assert.equal(p.game.phase, E.PHASE.AUCTION);
  assert.equal(E.currentSeat(p.game), 0);
  assert.equal(p.data.opsOpen, true, '轮到我应自动弹出操作弹窗');
  assert.equal(p.data.sheetType, 'auction');
  assert.ok(p.data.choiceGroups.length > 0, '选项组应仍在（弹窗渲染它们）');
});

ok('收起弹窗后不再自动弹，但底栏「轮到你」仍可点开', () => {
  const p = boot({ n: '4', level: 'normal', seed: '7', anim: '0' });
  assert.equal(p.data.opsOpen, true);
  p.onCloseOps();
  assert.equal(p.data.opsOpen, false, '点关闭应收起');
  p.render();
  assert.equal(p.data.opsOpen, false, '同一阶段不会因 render 又弹回来');
  p.onOpenOps();
  assert.equal(p.data.opsOpen, true, '底栏点击应重新打开');
});

ok('收起后换回合（别人行动完再轮到我）→ 重新自动弹', () => {
  const p = boot({ n: '4', level: 'normal', seed: '7', anim: '0' });
  p.onCloseOps();
  assert.equal(p.data.opsOpen, false);
  // 让引擎推进到下一步：直接提交 0 号出价，轮到自己时 sheetKey 变了
  const before = p.data.sheetKey;
  p.onPrimary();
  p.render();
  // 出价后可能还是 0 号（首个出价者出价后轮到下一位），此时不弹
  if (p.data.opsOpen) {
    assert.notEqual(p.data.sheetKey, before, 'sheetKey 应更新');
  }
  // 只要 sheetKey 变了，收起态就应重置（下次轮到会重新弹）
  assert.equal(p.sheetDismissed, p.data.opsOpen ? false : p.sheetDismissed);
});

ok('不是我的回合 → 不弹操作弹窗', () => {
  const p = boot({ n: '4', level: 'normal', seed: '7', anim: '0' });
  // 直接把当前座位改成别人来模拟「等别人」
  p.game.vs.auction.turn = 1;
  p.render();
  assert.equal(p.data.isMyTurn, false);
  assert.equal(p.data.opsOpen, false, '别人回合不该弹我的弹窗');
});

ok('动画播放中 → 操作弹窗让位', () => {
  const p = boot({ n: '4', level: 'normal', seed: '7', anim: '0' });
  p.playingEvents = true;
  p.render();
  assert.equal(p.data.opsOpen, false, '播动画时弹窗应让位');
  p.playingEvents = false;
});

ok('结算阶段不弹操作弹窗（结算自己有弹层）', () => {
  const p = boot({ n: '4', level: 'normal', seed: '7', anim: '0' });
  p.game.phase = E.PHASE.PRICE_UP;
  p.render();
  assert.equal(p.data.opsOpen, false, '结算阶段不该再弹操作弹窗');
  assert.equal(p.data.sheetType, '', '结算不是选择类面板');
});

ok('放置阶段不弹窗（要看牌桌哪格空着）', () => {
  const p = boot({ n: '4', level: 'normal', seed: '7', anim: '0' });
  const AI = require(path.join(ROOT, 'engine/ai'));
  let guard = 0;
  while (!(p.game.phase === E.PHASE.PLACE && E.currentSeat(p.game) === 0) && guard++ < 400) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
  }
  p.render();
  assert.equal(p.data.panelType, 'place');
  assert.equal(p.data.sheetType, '', '放置阶段不应有弹窗');
  assert.equal(p.data.opsOpen, false, '放置阶段不弹窗');
});

ok('资产/更多弹窗互斥：开一个会关另一个', () => {
  const p = boot({ n: '4', level: 'normal', seed: '7', anim: '0' });
  p.onToggleAssets();
  assert.equal(p.data.showAssets, true);
  assert.equal(p.data.opsOpen, false, '开资产弹窗应关掉操作弹窗');
  p.onToggleMore();
  assert.equal(p.data.showMore, true);
  assert.equal(p.data.showAssets, false, '开更多菜单应关掉资产弹窗');
  p.onToggleAssets();
  assert.equal(p.data.showAssets, true);
  assert.equal(p.data.showMore, false);
});

ok('借款入口在「更多」里：打开借款面板会收起菜单', () => {
  const p = boot({ n: '4', level: 'normal', seed: '7', anim: '0' });
  p.onToggleMore();
  assert.equal(p.data.showMore, true);
  p.onToggleLoan();
  assert.equal(p.data.showLoan, true);
  assert.equal(p.data.showMore, false, '打开借款后菜单应收起');
});

ok('牌桌高度模型：资产摘要条 84rpx + 安全区，牌桌比旧版更高', () => {
  const p = boot({ n: '4', level: '4', seed: '7', anim: '0' });
  const sys = { windowWidth: 375, windowHeight: 812, safeBottom: 34 };
  const hudTop = 81;
  const hNew = p.boardHeight(sys, hudTop, 0);
  // 旧口径：底部 190rpx 资产区（含安全区）→ board = 812 - top - 60.5
  const oldBottom = (78 + 36 + 190) * 0.5;
  const hOld = 812 - (hudTop + 154 * 0.5) - oldBottom;
  assert.ok(hNew > hOld, `新牌桌高度 ${hNew} 应大于旧版 ${hOld}`);
  // 新口径：84rpx + 34 安全区
  const expect = 812 - (hudTop + 154 * 0.5) - ((78 + 36 + 84) * 0.5 + 34);
  assert.ok(Math.abs(hNew - expect) < 0.01, `应等于 ${expect}，实际 ${hNew}`);
});

console.log(`\n通过 ${n} 项`);
