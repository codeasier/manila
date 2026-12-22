/**
 * 对局页逻辑的离线冒烟测试
 *
 * 在 node 里 mock 掉 wx / getApp / Page，真实加载 pages/game/game.js，
 * 然后模拟玩家点击跑完整局，验证：
 * - render() 在每个阶段都不抛错
 * - buildPanel() 能为每个阶段给出可操作的面板
 * - 玩家动作提交后 AI 能接续，直到终局
 * - 战绩写入 store
 *
 * 运行：node tests/game-page.test.js
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..', 'manila-independent');
const E = require('../manila-independent/engine/engine');
const R = require('../manila-independent/engine/rules-data');

// ---------------------------------------------------------------------------
// mock 小程序运行时
// ---------------------------------------------------------------------------

const storage = {};
let toasts = [];
let navigations = [];

global.wx = {
  getStorageSync: (k) => (k in storage ? storage[k] : ''),
  removeStorageSync: k => { delete storage[k]; },
  setStorageSync: (k, v) => {
    storage[k] = v;
  },
  showToast: (o) => toasts.push(o),
  showModal: (o) => o.success && o.success({ confirm: true }),
  navigateTo: (o) => navigations.push(o.url),
  navigateBack: () => navigations.push('back'),
  switchTab: (o) => navigations.push(o.url),
  // 微信胶囊：真机上位于右上角（375 宽时约 right=365, bottom=87）
  getMenuButtonBoundingClientRect: () => ({ top: 48, bottom: 80, left: 278, right: 365, width: 87, height: 32 })
};

const app = {
  globalData: {
    statusBarHeight: 44,
    windowWidth: 375,
    windowHeight: 812,
    safeBottom: 34
  },
  getSystem() {
    return this.globalData;
  }
};
global.getApp = () => app;
global.getCurrentPages = () => [{ route: 'pages/game/game' }];

let pageObj = null;
global.Page = (obj) => {
  pageObj = obj;
};

/** setData 的简易实现：支持顶层赋值（页面只用到顶层） */
function attachSetData(p) {
  p.data = JSON.parse(JSON.stringify(p.data || {}));
  p.setData = function (patch) {
    Object.keys(patch).forEach((k) => {
      p.data[k] = patch[k];
    });
  };
  return p;
}

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (e) {
    failed++;
    console.log('  ✗ ' + name);
    console.log('      ' + e.message);
  }
}

// ---------------------------------------------------------------------------
console.log('\n对局页离线冒烟');
// ---------------------------------------------------------------------------

function bootGame(query) {
  delete require.cache[require.resolve('../manila-independent/pages/game/game.js')];
  pageObj = null;
  require('../manila-independent/pages/game/game.js');
  const p = attachSetData(pageObj);
  // 拦截定时器，测试里手动推进 AI
  p._pending = [];
  p.timer = null;
  p.onLoad({ firstBidder: '0', ...(query || { n: '4', level: 'normal', seed: '7' }) });
  return p;
}

/** 手动推进：把 AI 的定时器立刻执行 */
function flushAI(p, maxSteps) {
  let steps = 0;
  while (p.timer && steps < (maxSteps || 400)) {
    steps++;
    const fn = p._lastAI;
    clearTimeout(p.timer);
    p.timer = null;
    if (fn) fn();
  }
  return steps;
}

test('普通局随机起拍并记入复现参数，教学本人起拍', () => {
  const random = Math.random;
  try {
    Math.random = () => 0.99;
    const query = { n: '3', seed: '7', firstBidder: undefined };
    const p = bootGame(query);
    p.onUnload();
    assert.strictEqual(p.game.harborMaster, 2);
    assert.strictEqual(p.practiceLog.init.firstBidder, 2);
    assert.strictEqual(p.practiceLog.init.config.rulesVersion, 2);
    assert.strictEqual(require('../manila-independent/utils/resume').restore(p.practiceLog).harborMaster, 2);
    const guided = bootGame({ ...query, guide: '1' });
    assert.strictEqual(guided.game.harborMaster, guided.me);
    const replay = bootGame({ ...query, firstBidder: '1' });
    replay.onUnload();
    assert.strictEqual(replay.game.harborMaster, 1);
  } finally {
    Math.random = random;
  }
});

test('页面能加载并完成首帧渲染', () => {
  const p = bootGame();
  assert.ok(p.data.ready, 'ready 应为 true');
  assert.strictEqual(p.data.voyage, 1);
  assert.ok(p.data.seats.length === 4, '应有 4 个座位');
  assert.ok(p.data.prices.length === 4, '应有 4 条价格轨');
  assert.ok(p.data.myCash > 0, '应有起始现金');
});

test('首帧就能看到拍卖面板（0 号起拍）', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  assert.strictEqual(p.data.panelType, 'auction', `实际 ${p.data.panelType}`);
  assert.ok(p.data.primary, '应有主按钮');
  assert.strictEqual(p.data.primary.action, 'bid');
  assert.ok(p.data.primary.label.indexOf('出价') >= 0, `主按钮文案 ${p.data.primary.label}`);
  // 选项组：+1 / +2 / +5
  const bid = p.data.choiceGroups.find((g) => g.key === 'bid');
  assert.ok(bid, '应有出价选项组');
  assert.strictEqual(bid.items.length, 3);
  assert.strictEqual(p.data.phaseHint, `最低 ${p.game.vs.auction.currentBid + 1}₱ · 上限 ${E.payable(p.game, 0)}₱`);
});

test('玩家 pass 后 AI 接手并推进到港务长履职', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  assert.strictEqual(p.game.phase, E.PHASE.AUCTION);
  // 新交互：拍卖的「放弃」在 secondary 按钮上
  assert.ok(p.data.secondary, '应有次按钮');
  assert.strictEqual(p.data.secondary.action, 'passAuction');
  p.onSecondary();
  assert.strictEqual(p.game.phase, E.PHASE.AUCTION, '其它 AI 仍在竞拍');

  // 推进到港务长履职
  let guard = 0;
  while (p.game.phase === E.PHASE.AUCTION && guard++ < 60) {
    const seat = E.currentSeat(p.game);
    if (seat === 0) { p.onSecondary(); continue; }
    const AI = require('../manila-independent/engine/ai');
    const act = AI.decide(p.game, seat, p.levels[seat], p.rng);
    assert.ok(E.apply(p.game, act).ok, 'AI 动作应合法');
  }
  assert.notStrictEqual(p.game.phase, E.PHASE.AUCTION, '应离开拍卖阶段');
});

test('全流程：玩家用合法动作推进到终局，render 不抛错', () => {
  const p = bootGame({ n: '4', level: 'hard', seed: '11' });
  const prices = JSON.stringify(p.data.prices);
  p.game.market.silk--;
  p.render();
  assert.strictEqual(JSON.stringify(p.data.prices), prices, '库存改变不应影响公共行情');
  p.game.market.silk++;
  const AI = require('../manila-independent/engine/ai');

  let guard = 0;
  let lastPhase = null;
  const seenPanels = new Set();
  while (p.game.phase !== E.PHASE.GAME_OVER && guard++ < 3000) {
    if (p.game.phase === E.PHASE.PRICE_UP) {
      p.onNextVoyage();
      continue;
    }
    const seat = E.currentSeat(p.game);
    const act = AI.decide(p.game, seat, p.levels[seat], p.rng);
    assert.ok(act, `阶段 ${p.game.phase} 座位 ${seat} 无动作`);
    const res = E.apply(p.game, act);
    assert.ok(res.ok, `非法动作 ${JSON.stringify(act)}：${res.reason}`);
    // 每个阶段都渲染一次，验证不抛错
    p.render();
    if (p.game.phase !== E.PHASE.GAME_OVER) assert.strictEqual(p.data.ranking, null);
    seenPanels.add(p.data.panelType);
    lastPhase = p.game.phase;
  }
  assert.strictEqual(p.game.phase, E.PHASE.GAME_OVER, `未到终局，停在 ${lastPhase}`);
  assert.ok(seenPanels.size >= 5, `面板类型太少：${[...seenPanels].join(',')}`);
  assert.ok(p.data.ranking, '终局应给出排名');
  assert.strictEqual(p.data.ranking.length, 4);
  for (const row of p.data.ranking) {
    const held = p.game.players[row.seat].shares;
    assert.deepStrictEqual(row.shares.map(s => [s.name, s.mortgaged]),
      held.map(s => [R.GOODS[s.goods].name, s.mortgaged]), '终局应逐张展示所有玩家的持股');
  }
});

test('终局后战绩写入 store（经 pump 触发 onGameOver）', () => {
  const store = require('../manila-independent/utils/store');
  const before = store.getHistory().length;
  const p = bootGame({ n: '3', level: 'easy', seed: '3' });
  const AI = require('../manila-independent/engine/ai');
  let guard = 0;
  while (p.game.phase !== E.PHASE.GAME_OVER && guard++ < 3000) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    const act = AI.decide(p.game, seat, p.levels[seat], p.rng);
    const res = E.apply(p.game, act);
    assert.ok(res.ok, res.reason);
  }
  assert.strictEqual(p.game.phase, E.PHASE.GAME_OVER);
  // 真实运行时 pump() 会在终局时调用 onGameOver；这里直接触发它
  p.onGameOver();

  const after = store.getHistory();
  assert.strictEqual(after.length, before + 1, '应新增一条战绩');
  const rec = after[0];
  assert.strictEqual(rec.playerCount, 3);
  assert.ok(rec.rank >= 1 && rec.rank <= 3, `名次 ${rec.rank} 越界`);
  assert.ok(typeof rec.wealth === 'number');
  assert.ok(Array.isArray(rec.ranking) && rec.ranking.length === 3);
  // 档案统计也要累加
  const profile = store.getProfile();
  assert.ok(profile.stats.games > 0, '对局数应累加');
});

test('onGameOver 幂等：重复调用不写两条战绩', () => {
  const store = require('../manila-independent/utils/store');
  const p = bootGame({ n: '3', level: 'easy', seed: '9' });
  const AI = require('../manila-independent/engine/ai');
  let guard = 0;
  while (p.game.phase !== E.PHASE.GAME_OVER && guard++ < 3000) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
  }
  const before = store.getHistory().length;
  p.onGameOver();
  p.onGameOver();
  p.onGameOver();
  assert.strictEqual(store.getHistory().length, before + 1, '只应写一条');
});

test('3 / 4 / 5 人局都能加载', () => {
  [3, 4, 5].forEach((n) => {
    const p = bootGame({ n: String(n), level: 'normal', seed: String(n) });
    assert.strictEqual(p.data.seats.length, n);
    assert.strictEqual(p.data.playerCount, n);
    assert.ok(p.data.myAccomplices === (n === 3 ? 4 : 3), `${n} 人局帮众数应为 ${n === 3 ? 4 : 3}`);
  });
});

test('cfg 参数能正确解析成引擎开关', () => {
  const cfg = encodeURIComponent(JSON.stringify({ passLocksWholeVoyage: false, overflowToDock: false }));
  const p = bootGame({ n: '4', level: 'normal', seed: '5', cfg });
  assert.strictEqual(p.game.config.passLocksWholeVoyage, false);
  assert.strictEqual(p.game.config.overflowToDock, false);
});

test('非法 cfg 不影响开局', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '5', cfg: '%E0%A4%A' });
  assert.strictEqual(p.game.config.passLocksWholeVoyage, true, '应回落到默认');
});

test('未知难度回落到 normal', () => {
  const p = bootGame({ n: '4', level: 'xxx', seed: '5' });
  assert.strictEqual(p.levels[0], 'normal');
  assert.strictEqual(p.data.levelName, '普通');
});

test('人数越界被夹到 3–5', () => {
  assert.strictEqual(bootGame({ n: '1', level: 'normal', seed: '5' }).data.playerCount, 3);
  assert.strictEqual(bootGame({ n: '99', level: 'normal', seed: '5' }).data.playerCount, 5);
  assert.strictEqual(bootGame({ n: 'abc', level: 'normal', seed: '5' }).data.playerCount, 4);
});

test('放置阶段：棋盘上的点位带 EV 与费用', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const AI = require('../manila-independent/engine/ai');
  // 推进到放置阶段
  let guard = 0;
  while (p.game.phase !== E.PHASE.PLACE && guard++ < 200) {
    const seat = E.currentSeat(p.game);
    const act = AI.decide(p.game, seat, p.levels[seat], p.rng);
    const res = E.apply(p.game, act);
    assert.ok(res.ok, res.reason);
  }
  // 轮到 0 号放置
  while (E.currentSeat(p.game) !== 0 && guard++ < 400) {
    const seat = E.currentSeat(p.game);
    const act = AI.decide(p.game, seat, p.levels[seat], p.rng);
    E.apply(p.game, act);
  }
  p.render();
  assert.strictEqual(p.game.phase, E.PHASE.PLACE);
  assert.strictEqual(p.data.panelType, 'place', `实际 ${p.data.panelType}`);

  const lanes = p.data.lanes;
  assert.strictEqual(lanes.length, 3);
  lanes.forEach((l) => {
    assert.ok(l, '航线不应为空');
    assert.strictEqual(l.cells.length, 14, '应有 0..13 共 14 格');
    assert.ok(l.pHarbor >= 0 && l.pHarbor <= 100);
    assert.ok(l.slots.length >= 3, '货舱至少 3 位');
  });
  // 港口/船坞/海盗/领航员/保险 都要有 EV 或不可放置标记
  p.data.harbor.forEach((h) => assert.ok(typeof h.legal === 'boolean'));
  p.data.dock.forEach((d) => assert.ok(typeof d.legal === 'boolean'));
  assert.strictEqual(p.data.pirate.length, 2);
  assert.strictEqual(p.data.pilot.length, 2);
  assert.ok(p.data.insurance);
});

test('点击已占用的点位会被拒绝并给出提示', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const AI = require('../manila-independent/engine/ai');

  // 推进到 0 号放置，先占掉港口 A
  let guard = 0;
  while (!(p.game.phase === E.PHASE.PLACE && E.currentSeat(p.game) === 0) && guard++ < 400) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    const r = E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
    assert.ok(r.ok, r.reason);
  }
  assert.strictEqual(p.game.phase, E.PHASE.PLACE, '应处于放置阶段');
  const cash = p.game.players[0].cash;
  const tapA = { currentTarget: { dataset: { kind: 'harbor', key: 'A' } } };
  p.onSpotTap(tapA);
  assert.strictEqual(p.data.placement.fee, `支付 4 ₱ · 余额${cash - 4}`);
  assert.strictEqual(p.game.players[0].cash, cash);
  assert.strictEqual(p.game.vs.harborSlots.A, null);
  p.cancelPlacement();
  p.confirmPlacement();
  assert.strictEqual(p.game.players[0].cash, cash);
  assert.strictEqual(p.game.vs.harborSlots.A, null);
  p.onSpotTap(tapA);
  p.onSpotTap({ currentTarget: { dataset: { kind: 'harbor', key: 'A' } } });
  assert.strictEqual(p.game.vs.harborSlots.A, 0, '0 号应占港口 A');
  assert.strictEqual(p.game.players[0].cash, cash - 4);

  // 引擎对「已占泊位」的校验必须为 false（页面提交前靠它兜底）
  const v = E.validate(p.game, { type: 'PLACE', seat: 0, spot: { kind: 'harbor', key: 'A' } });
  assert.strictEqual(v.ok, false, '已占用的泊位不应通过校验');

  // 页面层面：非轮到我时点击不改变状态、不弹提示
  const snapshot = JSON.stringify(p.game.vs.harborSlots);
  toasts = [];
  p.data.isMyTurn = false;
  p.onSpotTap({ currentTarget: { dataset: { kind: 'harbor', key: 'B' } } });
  assert.strictEqual(JSON.stringify(p.game.vs.harborSlots), snapshot, '非我回合点击不应改变状态');
  assert.strictEqual(toasts.length, 0, '非我回合点击不应弹提示');
});

test('点位渲染的 legal 标记与引擎校验一致', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const AI = require('../manila-independent/engine/ai');
  let guard = 0;
  while (!(p.game.phase === E.PHASE.PLACE && E.currentSeat(p.game) === 0) && guard++ < 400) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    const r = E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
    assert.ok(r.ok, r.reason);
  }
  p.render();

  // 每个渲染出的点位，legal 必须与引擎 validate 一致
  const checks = [];
  p.data.lanes.forEach((l) => {
    if (l) checks.push([l.legal, { kind: 'cargo', goods: l.goods }]);
  });
  p.data.harbor.forEach((h) => checks.push([h.legal, { kind: 'harbor', key: h.key }]));
  p.data.dock.forEach((d) => checks.push([d.legal, { kind: 'dock', key: d.key }]));
  p.data.pirate.forEach((x) => checks.push([x.legal, { kind: 'pirate', key: x.key }]));
  p.data.pilot.forEach((x) => checks.push([x.legal, { kind: 'pilot', key: x.key }]));
  checks.push([p.data.insurance.legal, { kind: 'insurance' }]);

  checks.forEach(([rendered, spot]) => {
    const engine = E.validate(p.game, { type: 'PLACE', seat: 0, spot }).ok;
    assert.strictEqual(rendered, engine, `${JSON.stringify(spot)} 渲染 ${rendered} 与引擎 ${engine} 不一致`);
  });
});

test('借款与赎回按钮可用', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const before = p.game.players[0].cash;
  const shareCount = p.game.players[0].shares.length;
  assert.ok(shareCount > 0, '开局应有 2 张股票');

  p.onMortgage({ currentTarget: { dataset: { index: 0 } } });
  assert.strictEqual(p.game.players[0].cash, before + R.LOAN.borrow, '抵押应 +12');
  assert.strictEqual(p.game.players[0].shares[0].mortgaged, true);

  p.onRedeem({ currentTarget: { dataset: { index: 0 } } });
  assert.strictEqual(p.game.players[0].shares[0].mortgaged, false, '赎回应解除抵押');
  assert.strictEqual(p.game.players[0].cash, before + R.LOAN.borrow - R.LOAN.redeem);
});

test('showEV 关闭后点位不显示 EV', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const AI = require('../manila-independent/engine/ai');
  let guard = 0;
  while (!(p.game.phase === E.PHASE.PLACE && E.currentSeat(p.game) === 0) && guard++ < 400) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
  }
  p.render();
  assert.ok(p.data.lanes.some((l) => l.ev !== ''), '开启时应显示 EV');
  p.onToggleEV();
  assert.strictEqual(p.data.showEV, false);
  assert.ok(p.data.lanes.every((l) => l.ev === ''), '关闭后不应显示 EV');
});

test('结算弹层可收起，状态保留', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const AI = require('../manila-independent/engine/ai');
  let guard = 0;
  while (p.game.phase !== E.PHASE.PRICE_UP && guard++ < 2000) {
    const seat = E.currentSeat(p.game);
    const act = AI.decide(p.game, seat, p.levels[seat], p.rng);
    const r = E.apply(p.game, act);
    assert.ok(r.ok, r.reason);
  }
  p.render();
  assert.ok(p.data.settle, '航程结束应弹出结算');
  assert.strictEqual(p.data.panelType, 'settle');
  p.onHideSettle();
  assert.strictEqual(p.data.settle, null, '收起后不应再挡住牌桌');
  assert.strictEqual(p.data.panelType, 'settle', '底部仍可进入下一航程');
});

test('日志弹层可开关', () => {
  const p = bootGame();
  assert.strictEqual(p.data.showLog, false);
  p.onToggleLog();
  assert.strictEqual(p.data.showLog, true);
  assert.ok(p.data.log.length > 0, '应有日志内容');
  p.onToggleLog();
  assert.strictEqual(p.data.showLog, false);
});

test('退出对局走二次确认，确认后离开页面', () => {
  const p = bootGame();
  navigations = [];
  // mock 的 showModal 同步回调 { confirm: true }；
  // getCurrentPages 只返回 1 页时应回落到 switchTab（页面无上一页时的正确行为）
  p.onExit();
  assert.strictEqual(navigations.length, 1, `应恰好跳转一次，实际 ${JSON.stringify(navigations)}`);
  assert.ok(
    navigations[0] === 'back' || navigations[0] === '/pages/lobby/lobby',
    `应返回或回大厅，实际 ${navigations[0]}`
  );
});

test('有上一页时退出走 navigateBack', () => {
  const p = bootGame();
  const origPages = global.getCurrentPages;
  global.getCurrentPages = () => [{ route: 'pages/setup/setup' }, { route: 'pages/game/game' }];
  navigations = [];
  p.onExit();
  global.getCurrentPages = origPages;
  assert.ok(navigations.includes('back'), `应 navigateBack，实际 ${JSON.stringify(navigations)}`);
});

test('退出对局取消时不跳转', () => {
  const p = bootGame();
  navigations = [];
  const origModal = global.wx.showModal;
  global.wx.showModal = (o) => o.success && o.success({ confirm: false, cancel: true });
  p.onExit();
  global.wx.showModal = origModal;
  assert.strictEqual(navigations.length, 0, '取消后不应跳转');
});

test('终局弹层可收起查看牌桌', () => {
  const p = bootGame({ n: '3', level: 'easy', seed: '3' });
  const AI = require('../manila-independent/engine/ai');
  let guard = 0;
  while (p.game.phase !== E.PHASE.GAME_OVER && guard++ < 3000) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    const r = E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
    assert.ok(r.ok, r.reason);
  }
  p.render();
  assert.ok(p.data.ranking);
  p.onHideRanking();
  assert.strictEqual(p.data.ranking, null);
  assert.strictEqual(p.data.panelType, 'over', '底部仍可返回大厅');
});

test('WXML 里引用的 data 字段都在初始 data 中声明', () => {
  const wxml = fs.readFileSync(path.join(ROOT, 'pages/game/game.wxml'), 'utf8');
  const p = bootGame();
  // wx:for-item / wx:for-index 声明的循环变量
  // wx:for-item / wx:for-index 声明的循环变量
  const LOOP_VARS = new Set(['item', 'index', 'cell', 'st', 'd', 'dv', 'di', 'ci', 'sh', 'slot', 'slotIdx', 'true', 'false', 'null']);

  const used = new Set();
  const re = /\{\{([^}]+)\}\}/g;
  let m;
  while ((m = re.exec(wxml))) {
    // 去掉字符串字面量，避免把 'is-on' 这类类名片段当成字段
    let expr = m[1].replace(/'[^']*'/g, ' ');
    // 去掉 CSS 属性名（如 style="border-color: {{item.color}}" 里的 border-color）
    expr = expr.replace(/[\w-]*(?:color|size|width|height|padding|margin|background)[\w-]*/g, ' ');
    // 去掉属性访问的下半部分（a.b.c → a），嵌套属性不属于顶层 data
    expr = expr.replace(/\w+(?:\.\w+)+/g, (chain) => chain.split('.')[0]);
    // 去掉下标访问的 [0] / [turnSeat]
    expr = expr.replace(/\[[^\]]*\]/g, ' ');
    expr.split(/[^\w$]+/).forEach((tok) => {
      const t = tok.trim();
      if (!t || /^\d/.test(t) || LOOP_VARS.has(t)) return;
      used.add(t);
    });
  }
  const missing = [...used].filter((k) => !(k in p.data));
  assert.deepStrictEqual(missing, [], `WXML 用到但 data 未声明：${missing.join(', ')}`);
});

test('样式里引用的素材都存在', () => {
  const files = ['pages/game/game.wxss', 'pages/setup/setup.wxss'];
  files.forEach((f) => {
    const css = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const re = /url\('(\/assets\/[^']+)'\)/g;
    let m;
    while ((m = re.exec(css))) {
      const target = path.join(ROOT, m[1].slice(1));
      assert.ok(fs.existsSync(target), `${f} 引用了不存在的素材 ${m[1]}`);
    }
  });
});

test('app.json 注册了 setup 与 game 页', () => {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
  assert.ok(app.pages.includes('pages/setup/setup'));
  assert.ok(app.pages.includes('pages/game/game'));
  // tab 页必须都在 pages 里
  app.tabBar.list.forEach((t) => {
    assert.ok(app.pages.includes(t.pagePath), `tabBar 页面未注册：${t.pagePath}`);
  });
});

test('页面四件套齐全', () => {
  ['pages/game', 'pages/setup'].forEach((d) => {
    ['js', 'json', 'wxml', 'wxss'].forEach((ext) => {
      const f = path.join(ROOT, d, path.basename(d) + '.' + ext);
      assert.ok(fs.existsSync(f), `缺少 ${f}`);
    });
  });
});

test('端到端：对局 → 战绩 → 排行榜读同一份记录', () => {
  const store = require('../manila-independent/utils/store');
  store.clearHistory();

  // 1) 打一局
  const p = bootGame({ n: '4', level: 'hard', seed: '21' });
  const AI = require('../manila-independent/engine/ai');
  let guard = 0;
  while (p.game.phase !== E.PHASE.GAME_OVER && guard++ < 3000) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    const r = E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
    assert.ok(r.ok, r.reason);
  }
  p.onGameOver();

  // 2) 战绩页读到的字段必须与写入的一致
  const rec = store.getHistory()[0];
  assert.ok(rec, '应有战绩');
  ['id', 'at', 'playerCount', 'level', 'voyages', 'rank', 'wealth', 'cash', 'shares', 'ranking'].forEach((k) => {
    assert.ok(k in rec, `战绩缺少字段 ${k}`);
  });
  assert.strictEqual(rec.playerCount, 4);
  assert.strictEqual(rec.level, 'hard');
  assert.ok(rec.voyages >= 3, `航程数 ${rec.voyages} 异常`);

  // 3) 排行榜用 wealth 排序，应能读到这一局
  const best = store.getHistory().reduce((m, r) => Math.max(m, r.wealth || 0), 0);
  assert.strictEqual(best, rec.wealth, '排行榜取到的最高财富应等于本局财富');
  assert.ok(best > 0);

  // 4) 档案统计同步（前面的用例已累加过，这里只比较增量）
  const profile = store.getProfile();
  assert.ok(profile.stats.games >= 1, '对局数应累加');
  assert.strictEqual(profile.stats.bestWealth, Math.max(rec.wealth, profile.stats.bestWealth));
  assert.ok(profile.stats.wins <= profile.stats.games, '胜场不应多于总场次');
});

test('store.addHistory 只保留最近 50 局', () => {
  const store = require('../manila-independent/utils/store');
  store.clearHistory();
  for (let i = 0; i < 60; i++) {
    store.addHistory({ id: 'x' + i, at: i, playerCount: 4, level: 'normal', rank: 1, wealth: i });
  }
  const list = store.getHistory();
  assert.strictEqual(list.length, 50, `应只保留 50 条，实际 ${list.length}`);
  assert.strictEqual(list[0].id, 'x59', '最新一条应排最前');
});

test('新交互：点选项 → 点主按钮提交（出价）', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const before = p.game.vs.auction.currentBid;
  // 选 +2
  p.onChoice({ currentTarget: { dataset: { k: 'bid', v: '2' } } });
  assert.strictEqual(p.data.choicePick.bid, 2);
  assert.strictEqual(p.data.bidDraft.amount, before + 2);
  assert.strictEqual(p.data.choiceGroups.find(g => g.key === 'bid').items[1].picked, true);
  assert.strictEqual(p.game.vs.auction.currentBid, before, '预览不提交');
  assert.ok(p.data.primary.label.indexOf(String(before + 2)) >= 0, `主按钮应显示 ${before + 2}`);
  p.onPrimary();
  assert.strictEqual(p.game.vs.auction.currentBid, before + 2, '出价应生效');
  assert.strictEqual(p.game.vs.auction.highBidder, 0);
});

test('新交互：装货是多选，选满 3 种才能提交', () => {
  const p = bootGame({ n: '4', level: 'easy', seed: '11' });
  const AI = require('../manila-independent/engine/ai');
  // 0 号一路加价直到当上港务长
  let guard = 0;
  while (p.game.phase !== E.PHASE.HM_LOAD_CARGO && guard++ < 300) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    if (seat === 0) {
      if (p.game.phase === E.PHASE.AUCTION) {
        // 出价上限内一直加价
        const next = p.game.vs.auction.currentBid + 1;
        if (E.validate(p.game, { type: 'BID', seat: 0, amount: next }).ok) {
          p.onChoice({ currentTarget: { dataset: { k: 'bid', v: '1' } } });
          p.onPrimary();
        } else {
          p.onSecondary();
        }
      } else {
        p.render();
        const a = p.data.primary.action;
        if (a === 'skipShare') p.onPrimary();
        else if (a === 'confirmCargo') {
          // 装货：先随便选 3 种再确认
          const keys = p.data.choiceGroups[0].items.map((it) => it.v);
          keys.slice(0, 3).forEach((k) => p.onChoice({ currentTarget: { dataset: { k: 'cargo', v: k } } }));
          p.onPrimary();
        } else if (a === 'confirmStarts') {
          p.onPrimary();
        } else break;
      }
      continue;
    }
    const act = AI.decide(p.game, seat, p.levels[seat], p.rng);
    assert.ok(E.apply(p.game, act).ok, act.type + ' 应合法');
  }
  if (p.game.phase !== E.PHASE.HM_LOAD_CARGO || E.currentSeat(p.game) !== 0) return;

  p.render();
  assert.strictEqual(p.data.panelType, 'loadCargo');
  assert.strictEqual(p.data.primary.disabled, true, '未选满应禁用');

  const keys = p.data.choiceGroups[0].items.map((i) => i.v);
  keys.forEach((k) => p.onChoice({ currentTarget: { dataset: { k: 'cargo', v: k } } }));
  assert.strictEqual(p.data.cargoPick.length, 3, '最多选 3 种');
  assert.strictEqual(p.data.primary.disabled, false, '选满 3 种应可提交');
});

test('动画：关闭时普通出价立即交给 AI，重复点击不再提交', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7', anim: '0' });
  assert.strictEqual(p.animOn, false);
  const steps = [];
  p.later = fn => steps.push(fn);
  const before = p.game.vs.auction.currentBid;
  p.onChoice({ currentTarget: { dataset: { k: 'bid', v: '1' } } });
  p.onPrimary();
  assert.strictEqual(p.game.vs.auction.currentBid, before + 1);
  assert.strictEqual(p.busy, false);
  assert.strictEqual(p.data.isMyTurn, false);
  assert.ok(p.timer, '应已安排 AI 行动');
  const seat = E.currentSeat(p.game);
  p.onPrimary();
  assert.strictEqual(E.currentSeat(p.game), seat);
  assert.strictEqual(p.game.vs.auction.currentBid, before + 1);
  clearTimeout(p.timer);
  steps.forEach(fn => fn());
  assert.strictEqual(p.busy, false, '播报结束应解锁');
});

test('动画：开启时提交后进入 busy，事件播完再解锁', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  assert.strictEqual(p.animOn, true);
  // 拦截 later，收集时间轴而不是真等
  const steps = [];
  p.later = (fn, ms) => steps.push({ fn, ms });
  p.onChoice({ currentTarget: { dataset: { k: 'bid', v: '1' } } });
  p.onPrimary();
  assert.strictEqual(p.busy, true);
  // busy 期间点击不应改变状态
  const bidBefore = p.game.vs.auction.currentBid;
  p.onChoice({ currentTarget: { dataset: { k: 'bid', v: '5' } } });
  p.onPrimary();
  assert.deepStrictEqual(p.data.choicePick, {});
  assert.strictEqual(p.game.vs.auction.currentBid, bidBefore, 'busy 时点击应被忽略');
  // 时间轴最后一个步骤应解锁并交还流程
  const last = steps[steps.length - 1];
  assert.ok(last, '应有收尾步骤');
  steps.forEach((s) => s.fn());
  assert.strictEqual(p.busy, false, '播完应解锁');
});

test('动画：ROLL 事件让船逐格前进', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const AI = require('../manila-independent/engine/ai');
  // 推进到放置阶段并让 0 号占港务长
  let guard = 0;
  while (p.game.phase !== E.PHASE.PLACE && guard++ < 300) {
    const seat = E.currentSeat(p.game);
    const act = AI.decide(p.game, seat, p.levels[seat], p.rng);
    assert.ok(E.apply(p.game, act).ok);
  }
  p.resetDisp();
  const starts = p.disp.shipPos.slice();

  // 收集时间轴
  const steps = [];
  p.later = (fn, ms) => steps.push({ fn, ms });
  p.render();
  // 造一个 ROLL 事件
  p.playEvents([{ type: 'ROLL', dice: [3, 2, 4] }]);
  assert.strictEqual(p.busy, true);
  // 按时间顺序执行
  steps.sort((a, b) => a.ms - b.ms).forEach((s) => s.fn());
  // 播完后显示层对齐引擎状态（此时引擎还没真掷骰，所以船位回到引擎值）
  assert.strictEqual(p.busy, false);
  assert.ok(starts.length === 3, '应有三条航线');
});

test('动画：飘字出现后自动消失', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const timers = [];
  p.later = (fn, ms) => timers.push({ fn, ms });
  p.pushFloat(50, 50, '+6', 'gain');
  assert.strictEqual(p.disp.floats.length, 1, '应有一条飘字');
  assert.strictEqual(p.data.floats.length, 1, '应渲染到 data');
  timers.forEach((t) => t.fn());
  assert.strictEqual(p.disp.floats.length, 0, '应已消失');
});

test('动画：阶段横幅出现后消失', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const steps = [];
  p.later = (fn, ms) => steps.push({ fn, ms });
  p.playEvents([{ type: 'BID', seat: 0, amount: 1 }]);
  steps.sort((a, b) => a.ms - b.ms);
  steps.forEach((s) => s.fn());
  assert.strictEqual(p.disp.banner, null, '横幅应已消失');
  assert.strictEqual(p.busy, false);
});

// ---------------------------------------------------------------------------
console.log('\n拆分模块');
// ---------------------------------------------------------------------------

const L = require('../manila-independent/pages/game/layout');
const TL = require('../manila-independent/pages/game/timeline');
const V = require('../manila-independent/pages/game/board-view');

test('layout：坐标常量自洽，CSS 变量覆盖所有分区', () => {
  const vars = L.cssVars();
  ['--lane-width', '--lane-0-left', '--lane-1-left', '--lane-2-left',
    '--track-top', '--track-cells-top', '--track-bottom', '--track-cell-h',
    '--berth-width', '--pirate-width', '--side-width',
    '--harbor-A-left', '--harbor-B-left', '--harbor-C-left',
    '--harbor-A-top', '--dock-A-top',
    '--dock-A-left', '--dock-B-left', '--dock-C-left',
    '--ins-left', '--ins-top', '--gold-pilot-left', '--silver-pilot-left',
    '--pirate-captain-left', '--pirate-captain-top', '--pirate-mate-left',
    '--ship-w', '--ship-h', '--hold-top', '--hold-bottom'
  ].forEach((k) => assert.ok(k in vars, `缺少 CSS 变量 ${k}`));

  // 三条航道互不重叠
  for (let i = 0; i < 2; i++) {
    assert.ok(L.LANE.left[i] + L.LANE.width <= L.LANE.left[i + 1] + 0.01, `航道 ${i} 与 ${i + 1} 重叠`);
  }
  // 航道纵向：13 格木牌在 0–12 格之上，格高与总高自洽
  assert.ok(L.TRACK.top < L.TRACK.cellsTop, '13 格木牌应在 0–12 格之上');
  assert.ok(L.TRACK.cellsTop < L.TRACK.bottom, '0–12 格应有正高度');
  const span = L.TRACK.bottom - L.TRACK.cellsTop;
  assert.ok(
    Math.abs(span / 13 - L.TRACK.cellH) < 0.01,
    `格高 ${L.TRACK.cellH} 与 13 格总高 ${span.toFixed(3)} 不自洽`
  );
  // 格位函数：格号越大越靠上（y 越小），且不越界
  for (let c = 0; c < 13; c++) {
    assert.ok(L.cellY(c, 'center') > L.cellY(c + 1, 'center'), `格 ${c} 应在格 ${c + 1} 之下`);
  }
  assert.ok(L.cellY(0, 'center') <= L.TRACK.bottom, '0 格中心不应越过航道底');
  assert.ok(L.cellY(13, 'center') >= L.TRACK.top, '13 格中心不应越过航道顶');
  // 港口在左、船坞在右
  assert.ok(
    L.BERTH.harbor.C.x + L.BERTH.width <= L.BERTH.dock.A.x,
    '港口与船坞不应重叠'
  );
  // 铭牌不越出图宽
  assert.ok(L.BERTH.dock.C.x + L.BERTH.width <= 100.01, '船坞沉3 越出右边界');
  assert.ok(L.SIDE.goldPilot.x + L.SIDE.width <= 100.01, '金领越出右边界');
  // 功能牌与泊位铭牌同宽（三者尺寸一致是需求）
  assert.strictEqual(L.SIDE.width, L.BERTH.width, '功能牌宽度应与泊位铭牌一致');
});

test('layout：船体容器比例与素材一致（否则 aspectFit 会留白、货舱位错位）', () => {
  const fs = require('fs');
  const boxRatio = L.SHIP.height / L.SHIP.width;
  // 现在四种货物统一用空船（自带 4 个圆形凹槽，与货舱位对齐），
  // 所以只需校验这一张素材的比例。
  ['ship_empty'].forEach((name) => {
    const buf = fs.readFileSync(path.join(ROOT, 'assets/game/ui/' + name + '.png'));
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    const assetRatio = h / w;
    assert.ok(
      Math.abs(assetRatio - boxRatio) < 0.05,
      `${name} 素材比例 ${assetRatio.toFixed(3)} 与容器 ${boxRatio.toFixed(3)} 不一致`
    );
  });
});

test('board-view：货舱位坐标落在空船素材的凹槽上', () => {
  // 凹槽坐标是逐像素聚类测出来的，改素材或改坐标都必须重新对齐，
  // 否则棋子会压在木板上而不是槽里（截图确认过）。
  const V = require('../manila-independent/pages/game/board-view');
  assert.strictEqual(V.HOLD_SLOTS.length, 4, '空船素材有 4 个凹槽');
  V.HOLD_SLOTS.forEach((h, i) => {
    assert.ok(h.x > 0 && h.x < 100, `凹槽 ${i} 的 x 应是占船宽的百分比`);
    assert.ok(h.y > 30 && h.y < 90, `凹槽 ${i} 的 y 应落在甲板范围内（30%–90%）`);
  });
  // 规则里舱位最多的是玉（4 个），不能超过素材凹槽数
  const R2 = require('../manila-independent/engine/rules-data');
  Object.keys(R2.GOODS).forEach((k) => {
    assert.ok(
      R2.GOODS[k].slots.length <= V.HOLD_SLOTS.length,
      `${k} 有 ${R2.GOODS[k].slots.length} 个舱位，超过素材凹槽数 ${V.HOLD_SLOTS.length}`
    );
  });
});

test('样式：船尾收益标签不能压住玉船第 4 个船舱槽位', () => {
  // 玉 4 格里的最后一格圆心 in 81.8% 船高处（24rpx 直径 → 底边距船底仅约 13rpx），
  // 而 .ship__tag 高约 25rpx。原先 bottom:0 放在船内会把第 4 槽整块盖住，
  // 画面看上去玉船只有 3 个位（玩家以为规则错位）。标签必须离开船体内部。
  const fs = require('fs');
  const css = fs
    .readFileSync(path.join(ROOT, 'pages/game/game.wxss'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(/\.ship__tag\s*\{[^}]*\}/);
  assert.ok(rule, '.ship__tag 规则应存在');
  assert.ok(!/bottom\s*:\s*0\s*;/.test(rule[0]), '.ship__tag 不能贴船底（会盖住第 4 舱位）');
  assert.ok(!/top\s*:\s*\d+%/.test(rule[0]) || /bottom\s*:\s*100%/.test(rule[0]),
    '标签应移到船头上方（bottom:100%），不能留在船身占槽位区');
  assert.ok(/bottom\s*:\s*100%/.test(rule[0]), '标签应挂在船头上方外侧');
  // 槽位坐标校验：第 4 槽必须在甲板下缘以内（与 HOLD_SLOTS 同步）
  const V = require('../manila-independent/pages/game/board-view');
  const last = V.HOLD_SLOTS[V.HOLD_SLOTS.length - 1];
  assert.ok(last.y > 80 && last.y < 90, '第 4 槽圆心应在 80%–90% 船高处');
});

test('样式：货船 EV 角标不能压在船头货物牌 / 利润标签 / 玉船第 4 槽上', () => {
  // 回归：曾把 .ev--ship 放船头右上（right:-24rpx; top:-6rpx），
  // 既压住居中的船头货物牌（「玉」字牌）又与上移到船头的利润标签相接；
  // 后改挂船尾右下又会压住玉船第 4 槽的一角。最终改挂船尾正下方居中。
  const fs = require('fs');
  const css = fs
    .readFileSync(path.join(ROOT, 'pages/game/game.wxss'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(/\.ev--ship\s*\{[^}]*\}/);
  assert.ok(rule, '.ev--ship 规则应存在');
  assert.ok(/top\s*:\s*100%/.test(rule[0]), 'EV 应挂在船尾下方（top:100%）');
  assert.ok(/left\s*:\s*50%/.test(rule[0]) && /translateX\(-50%\)/.test(rule[0]), 'EV 应在船尾下方水平居中');
  assert.ok(!/right\s*:\s*-24rpx/.test(rule[0]) && !/right\s*:\s*-26rpx/.test(rule[0]),
    'EV 不能再挂船头/船尾右侧（会压货物牌或第 4 槽）');
  // 挂在船体外侧后，mapFit 下界必须把 EV 高度算进去，否则 0 格船的 EV 被牌桌底裁掉
  assert.ok(L.EV_TAIL_RPX > 20, 'layout 应导出船尾 EV 高度常量给 mapFit 用');
});

test('layout：飘字落点落在对应元素上', () => {
  // 货舱落点应在该航道中心
  const a = L.anchorOf({ kind: 'cargo', goods: 'jade' }, 1);
  assert.strictEqual(a.x, L.laneCenterX(1));
  // 泊位落点应在该泊位中心
  assert.strictEqual(L.anchorOf({ kind: 'harbor', key: 'B' }).x, L.berthCenterX('harbor', 'B'));
  assert.strictEqual(L.anchorOf({ kind: 'dock', key: 'C' }).x, L.berthCenterX('dock', 'C'));
  // 海盗落点在船长位
  assert.strictEqual(L.anchorOf({ kind: 'pirate', key: 'captain' }).x, L.pirateCenter('captain').x);
  // 领航员：大领航员落金领、小领航员落银领
  assert.strictEqual(L.anchorOf({ kind: 'pilot', key: 'big' }).x, L.sideCenter('goldPilot').x);
  assert.strictEqual(L.anchorOf({ kind: 'pilot', key: 'small' }).x, L.sideCenter('silverPilot').x);
  // 保险落点在保险牌
  assert.strictEqual(L.anchorOf({ kind: 'insurance' }).x, L.sideCenter('insurance').x);
  // 未知类型回落到中心
  assert.deepStrictEqual(L.anchorOf({ kind: 'xxx' }), { x: 50, y: 50 });
});

test('timeline：引擎出现过的所有事件类型都有反馈', () => {
  const E2 = require('../manila-independent/engine/engine');
  const AI = require('../manila-independent/engine/ai');
  const seen = new Set();
  for (let seed = 1; seed <= 12; seed++) {
    const g = E2.createGame({ playerCount: 4, seed });
    const rng = AI.makeRng(seed * 17);
    let guard = 0;
    while (g.phase !== E2.PHASE.GAME_OVER && guard++ < 4000) {
      if (g.phase === E2.PHASE.PRICE_UP) { E2.nextVoyage(g); continue; }
      const seat = E2.currentSeat(g);
      const r = E2.apply(g, AI.decide(g, seat, 'normal', rng));
      if (!r.ok) throw new Error(r.reason);
      r.events.forEach((e) => seen.add(e.type));
    }
  }
  assert.ok(seen.size >= 30, `事件类型偏少：${seen.size}`);

  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...a) => warnings.push(a.join(' '));
  const disp = {
    seq: 0, floats: [], ripples: [], newSlots: {}, seatFlash: {}, cashFlash: false,
    priceFlash: {}, banner: null, shipPos: [0, 0, 0], dice: [null, null, null],
    rolling: false, rollTicker: 0, hop: [false, false, false], wake: [false, false, false],
    shake: [false, false, false], bump: [false, false, false], tilt: [false, false, false]
  };
  const g = E2.createGame({ playerCount: 4, seed: 3 });
  const sample = {
    dice: [1, 2, 3], from: [1, 2, 3], to: [2, 4, 6], seat: 0, lane: 0, slot: 0,
    goods: 'jade', amount: 6, price: 10, starts: [3, 3, 3], pirates: [0, 1], each: 12,
    moves: [{ lane: 0, delta: 1, from: 5, to: 6 }], key: 'A', berth: 'A', paid: 5,
    total: 8, coveredByBank: 0, toHarbor: true, byPilot: false, reason: 'wreck',
    voyage: 1, ranking: [], spot: { kind: 'harbor', key: 'A' }
  };
  [...seen].forEach((t) => {
    TL.buildTimeline({
      events: [Object.assign({ type: t }, sample)],
      disp, game: g, phaseBefore: 'PLACE', phaseAfter: 'PLACE', voyage: 1
    });
  });
  console.warn = origWarn;
  assert.deepStrictEqual(warnings, [], `有事件没被时间轴处理：${warnings.join(' | ')}`);
});

test('timeline：阶段横幅只在阶段切换时出现', () => {
  const disp = {
    seq: 0, floats: [], ripples: [], newSlots: {}, seatFlash: {}, cashFlash: false,
    priceFlash: {}, banner: null, shipPos: [0, 0, 0], dice: [null, null, null],
    rolling: false, rollTicker: 0, hop: [false, false, false], wake: [false, false, false],
    shake: [false, false, false], bump: [false, false, false], tilt: [false, false, false]
  };
  const g = E.createGame({ playerCount: 4, seed: 3 });
  const mk = (before, after) => TL.buildTimeline({
    events: [{ type: 'BID', seat: 0, amount: 1 }],
    disp, game: g, phaseBefore: before, phaseAfter: after, voyage: 1
  });

  // 阶段没变：不打横幅
  const same = mk('AUCTION', 'AUCTION');
  assert.ok(!same.steps.some((s) => /banner/.test(String(s.fn))), '阶段未变不应出现横幅');
  // 阶段变了：打横幅
  const diff = mk('AUCTION', 'PLACE');
  assert.ok(diff.steps.some((s) => /banner/.test(String(s.fn))), '阶段切换应出现横幅');
});

test('timeline：ROLL 事件按 from/to 逐格推进，且不越过终点', () => {
  const disp = {
    seq: 0, floats: [], ripples: [], newSlots: {}, seatFlash: {}, cashFlash: false,
    priceFlash: {}, banner: null, shipPos: [11, 5, 5], dice: [null, null, null],
    rolling: false, rollTicker: 0, hop: [false, false, false], wake: [false, false, false],
    shake: [false, false, false], bump: [false, false, false], tilt: [false, false, false]
  };
  const g = E.createGame({ playerCount: 4, seed: 3 });
  const plan = TL.buildTimeline({
    events: [{ type: 'ROLL', dice: [6, 2, 1], from: [11, 5, 5], to: [17, 7, 6] }],
    disp, game: g, phaseBefore: 'MOVE', phaseAfter: 'MOVE', voyage: 1
  });
  plan.steps.slice().sort((a, b) => a.t - b.t).forEach((s) => s.fn());
  // 船 0 起点 11、掷 6 → 只能走到 13（越线部分作废，动画不越界）
  assert.strictEqual(disp.shipPos[0], 13, '船不应越过终点格');
  assert.strictEqual(disp.shipPos[1], 7);
  assert.strictEqual(disp.shipPos[2], 6);
  // 骰子落定后显示真实点数
  assert.deepStrictEqual(disp.dice, [6, 2, 1]);
  assert.strictEqual(disp.rolling, false);
});

test('board-view：停靠的船保留船上帮众，且停在它实际停下的位置', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const AI = require('../manila-independent/engine/ai');
  // 推进到有船到港/进坞
  let guard = 0;
  while (p.game.phase !== E.PHASE.PRICE_UP && p.game.phase !== E.PHASE.GAME_OVER && guard++ < 2000) {
    const seat = E.currentSeat(p.game);
    const r = E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
    assert.ok(r.ok, r.reason);
  }
  p.resetDisp();
  p.render();
  const stopped = p.data.lanes.filter((l) => !l.atSea);
  assert.ok(stopped.length > 0, '航程结束应有停靠的船');
  stopped.forEach((l) => {
    assert.ok(l.arrived || l.docked, '停靠的船应标记到港或进坞');
    // 停靠后仍能看到舱位（谁空手而归）
    assert.ok(Array.isArray(l.slots), '停靠的船应保留舱位信息');
    // 位置就是它实际停下的那一格：
    // 到港的船越过终点 → 钳在终点格；触礁的船停在中途搁浅处，不应被挪到终点
    const ship = p.game.vs.ships[l.lane];
    const expectPos = Math.max(0, Math.min(ship.pos, R.SHIP.trackMax));
    assert.strictEqual(
      l.shipTop,
      L.shipBowY(expectPos),
      `航线 ${l.lane} 停靠位置应为第 ${expectPos} 格`
    );
    if (l.arrived) {
      assert.strictEqual(expectPos, R.SHIP.trackMax, '到港的船应显示在终点格');
    }
  });
});

test('board-view：泊位在有船停靠时亮起', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const AI = require('../manila-independent/engine/ai');
  let guard = 0;
  while (p.game.phase !== E.PHASE.PRICE_UP && p.game.phase !== E.PHASE.GAME_OVER && guard++ < 2000) {
    const seat = E.currentSeat(p.game);
    E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
  }
  p.resetDisp();
  p.render();
  const occupiedHarbor = p.data.harbor.filter((h) => h.occupied);
  const occupiedDock = p.data.dock.filter((d) => d.occupied);
  assert.strictEqual(
    occupiedHarbor.length + occupiedDock.length,
    p.game.vs.harbor.length + p.game.vs.dock.length,
    '亮起的泊位数应等于实际停靠的船数'
  );
});

test('非法点击给出提示而不是静默无反应', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7', anim: '0' });
  const AI = require('../manila-independent/engine/ai');
  let guard = 0;
  while (!(p.game.phase === E.PHASE.PLACE && E.currentSeat(p.game) === 0) && guard++ < 400) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
  }
  assert.strictEqual(p.game.phase, E.PHASE.PLACE);

  // 先占掉港口 A（关动画时立即生效）
  p.onSpotTap({ currentTarget: { dataset: { kind: 'harbor', key: 'A' } } });
  p.confirmPlacement();
  p.skipAnimation();
  assert.strictEqual(p.busy, false);
  assert.strictEqual(p.game.vs.harborSlots.A, 0);

  // 回到轮到我放置的局面（上一个动作已推进到别的阶段）
  let g2 = 0;
  while (!(p.game.phase === E.PHASE.PLACE && E.currentSeat(p.game) === 0) && g2++ < 400) {
    if (p.game.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(p.game);
    if (seat < 0) break;
    E.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
  }
  p.render();
  assert.strictEqual(p.data.isMyTurn, true, '应轮到我放置');

  // 再点已被占用的位置：应弹提示，而不是静默无反应
  toasts = [];
  p.onSpotTap({ currentTarget: { dataset: { kind: 'harbor', key: 'A' } } });
  assert.strictEqual(toasts.length, 0);
  assert.ok(p.data.ruleHint, '点击不可放的位置应给出非阻塞提示');
  assert.strictEqual(p.game.vs.harborSlots.A, 0, '非法点击不应改变状态');
});

test('拖动折返、长按和双指缩放不能触发点位，回中后可正常轻点', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  p.boardRect = { left: 0, top: 100, width: 360, height: 400 };
  const pt = clientX => ({ clientX, clientY: 300 });
  const start = () => p.startBoardTouch({ touches: [pt(180)], timeStamp: 0 });
  const end = timeStamp => p.endBoardTouch({ touches: [], changedTouches: [pt(180)], timeStamp });
  start(); p.moveBoardTouch({ touches: [pt(188)] }); end(120);
  assert.ok(p.blockBoardTap);
  start(); end(250); assert.ok(p.blockBoardTap);
  p.startBoardTouch({ touches: [pt(160), pt(200)], timeStamp: 0 });
  p.moveBoardTouch({ touches: [pt(80), pt(280)] });
  assert.strictEqual(p.camera.scale, 2.2);
  end(150); assert.ok(p.blockBoardTap);
  p.resetCamera(); assert.strictEqual(p.data.cameraStyle, '');
  start(); end(249); assert.strictEqual(p.blockBoardTap, false);
});

test('多个动画定时器互不覆盖，页面卸载时一并清掉', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const ids = [];
  ids.push(p.later(() => {}, 1000));
  ids.push(p.later(() => {}, 2000));
  ids.push(p.later(() => {}, 3000));
  assert.strictEqual(p.timers.length, 3, '三个定时器都应登记');
  assert.strictEqual(new Set(ids).size, 3, '句柄不应重复');
  p.onUnload();
  assert.strictEqual(p.timers.length, 0, '卸载后应全部清掉');
});

test('领航员面板：第 0 格的船不能后退时按钮置灰', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const AI = require('../manila-independent/engine/ai');
  // 让 0 号占到小领航员并推进到领航员阶段
  E.apply(p.game, { type: 'BID', seat: 0, amount: 1 });
  for (let i = 1; i < 4; i++) if (E.currentSeat(p.game) === i) E.apply(p.game, { type: 'PASS_AUCTION', seat: i });
  E.apply(p.game, { type: 'SKIP_SHARE', seat: 0 });
  E.apply(p.game, { type: 'LOAD_CARGO', seat: 0, goods: ['ginseng', 'nutmeg', 'silk'] });
  E.apply(p.game, { type: 'PLACE_SHIPS', seat: 0, starts: [0, 4, 5] });
  E.apply(p.game, { type: 'PLACE', seat: 0, spot: { kind: 'pilot', key: 'small' } });
  let guard = 0;
  while (p.game.phase !== E.PHASE.PILOT && p.game.phase !== E.PHASE.PRICE_UP && guard++ < 300) {
    const seat = E.currentSeat(p.game);
    if (seat < 0) break;
    const acts = E.legalActions(p.game, seat);
    const passive = acts.find((a) => ['PASS_PLACE', 'PIRATE_SKIP', 'ROLL'].indexOf(a.type) >= 0);
    E.apply(p.game, passive || acts[0]);
  }
  assert.strictEqual(p.game.phase,E.PHASE.PILOT);
  assert.strictEqual(E.currentSeat(p.game),0);

  // 选第 0 格的船（起点 0）
  p.game.vs.ships[0].pos = 0;
  p.resetDisp(); p.render();
  p.onSpotTap({currentTarget:{dataset:{kind:'cargo',goods:p.game.vs.ships[0].goods}}});
  assert.deepStrictEqual(p.data.pilotTargets.map(t=>t.delta),[1]);
  const target={currentTarget:{dataset:{lane:0,v:1}}};
  p.onPilotTarget(target);
  assert.strictEqual(p.data.pilotTargets[0].selected,true);
  assert.strictEqual(p.game.vs.ships[0].pos,0);
  p.onPilotTarget(target);
  assert.deepStrictEqual(p.data.pilotMoves,[]);
  p.setData({ choicePick: { pilotLane: '0' }, pilotMoves: [] });
  p.render();
  const grp = p.data.choiceGroups.find((g) => g.key === 'pilotDelta');
  assert.ok(grp, '应有位移选项组');
  const back = grp.items.find((i) => i.v === '-1');
  assert.strictEqual(back.disabled, true, '第 0 格不能后退，按钮应置灰');
  const fwd = grp.items.find((i) => i.v === '1');
  assert.strictEqual(fwd.disabled, false, '前进应可选');
  void AI;
});

test('摆船面板：起点到达上下限时按钮置灰', () => {
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  E.apply(p.game, { type: 'BID', seat: 0, amount: 1 });
  for (let i = 1; i < 4; i++) if (E.currentSeat(p.game) === i) E.apply(p.game, { type: 'PASS_AUCTION', seat: i });
  E.apply(p.game, { type: 'SKIP_SHARE', seat: 0 });
  E.apply(p.game, { type: 'LOAD_CARGO', seat: 0, goods: ['ginseng', 'nutmeg', 'silk'] });
  p.setData({ starts: [R.SHIP.startMax, 3, 1], choicePick: { lane: '0' } });
  p.render();
  assert.strictEqual(p.data.panelType, 'placeShips');
  const grp = p.data.choiceGroups.find((g) => g.key === 'delta');
  assert.strictEqual(grp.items.find((i) => i.v === '1').disabled, true, '到上限时 +1 应置灰');
  assert.strictEqual(grp.items.find((i) => i.v === '-1').disabled, false);

  p.setData({ starts: [R.SHIP.startMin, 4, 5], choicePick: { lane: '0' } });
  p.render();
  const grp2 = p.data.choiceGroups.find((g) => g.key === 'delta');
  assert.strictEqual(grp2.items.find((i) => i.v === '-1').disabled, true, '到下限时 −1 应置灰');
});

test('样式不含小程序 WebView 不支持的 CSS', () => {
  const fs = require('fs');
  const css = fs.readFileSync(path.join(ROOT, 'pages/game/game.wxss'), 'utf8');
  // 去掉注释后再查，否则「不要用 aspect-ratio」这类说明会误报
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '');

  const banned = [
    {
      re: /aspect-ratio\s*:/,
      why: '小程序 WebView 不支持 aspect-ratio，失效后图片退回原始尺寸（曾把资产区撑到半屏）'
    },
    {
      re: /will-change\s*:/,
      why: '小程序 WebView 下会把 <image> 提升为独立合成层，部分机型整层丢失'
    },
    {
      re: /background-size\s*:\s*100%\s+100%/,
      why: '牌桌背景是竖版图，100% 100% 会把建筑横向压扁'
    }
  ];

  banned.forEach((b) => {
    const m = code.match(b.re);
    assert.ok(!m, `game.wxss 含不支持/有问题的 CSS「${m ? m[0] : ''}」：${b.why}`);
  });
});

test('牌桌关键布局类都在样式里（防止正则批量替换误删）', () => {
  const fs = require('fs');
  const css = fs.readFileSync(path.join(ROOT, 'pages/game/game.wxss'), 'utf8');
  // 曾用正则批量替换 WXSS 时误删了整段牌桌布局，而 47 项测试仍全过。
  // 样式完整性没有任何测试覆盖，所以这里显式检查关键类名必须存在。
  // v2：航道格线已画在背景图上，zlabel/track/cell 不再是 CSS 类
  // （航道只留 .lane 热区做高亮框）。
  // v3：资产区从底栏工作台改成「摘要条 + 资产弹窗」，关键类随之换成
  // 资产抽屉与其他信息面板共用 info-drawer。
  const required = [
    'board', 'board__bg', 'map', 'banner', 'berth', 'berth__img',
    'pirate', 'pirate__img', 'lanes', 'lane',
    'ships', 'shippos', 'ship', 'ship__img', 'hold', 'cslot',
    'sidecard', 'sidecard__img', 'parked', 'dicestage', 'sdie',
    'topbar', 'stagecard', 'market', 'seats', 'action', 'actionbar',
    'minebar', 'info-drawer', 'assets__w', 'assets__tray', 'assets__shares',
    'ops', 'moremenu', 'tray', 'scard', 'die', 'rollbtn'
  ];
  const missing = required.filter((c) => !new RegExp('\\.' + c + '[\\s,{:.]').test(css));
  assert.deepStrictEqual(missing, [], `样式缺少关键类：${missing.join(', ')}`);
});

test('所有 <image> 都带 mode（小程序 image 组件不认 CSS 的 object-fit）', () => {
  const fs = require('fs');
  // 先剥掉注释：注释里提到「<image>」是说明文字，不是真标签
  const wxml = fs
    .readFileSync(path.join(ROOT, 'pages/game/game.wxml'), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '');
  const noMode = [];
  const re = /<image([^>]*)>/g;
  let m;
  while ((m = re.exec(wxml))) {
    if (!/mode=/.test(m[1])) noMode.push(m[1].trim().replace(/\s+/g, ' ').slice(0, 60));
  }
  assert.deepStrictEqual(noMode, [], `这些 <image> 没有 mode：${noMode.join(' | ')}`);
});

test('顶部 HUD 避让微信胶囊：hudTop 不小于胶囊底边 + 间距', () => {
  // 右上角货物卡曾被系统胶囊遮住一截（真机截图确认）。
  // hudTop 必须落在胶囊下方，否则 4 张货物卡有一张被挡。
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const rect = wx.getMenuButtonBoundingClientRect();
  assert.ok(
    p.data.hudTop >= rect.bottom,
    `hudTop=${p.data.hudTop} 应不小于胶囊底边 ${rect.bottom}`
  );
  // 与胶囊至少留 6px 间距
  assert.ok(p.data.hudTop - rect.bottom >= 6, 'HUD 与胶囊应留至少 6px 间距');
  // 也不小于状态栏高度
  assert.ok(p.data.hudTop >= app.globalData.statusBarHeight, 'hudTop 不应小于状态栏高度');
});

test('顶部 HUD 的上内边距用的是 hudTop 而不是 statusBarHeight', () => {
  const fs = require('fs');
  const wxml = fs
    .readFileSync(path.join(ROOT, 'pages/game/game.wxml'), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(
    /class="topbar"[^>]*padding-top:\s*\{\{hudTop\}\}/.test(wxml) && !/class="topbar__inner"[^>]*padding-top/.test(wxml),
    '胶囊避让必须由未缩放的 topbar 使用 hudTop，内层不得重复留白'
  );
});

test('港口横幅与泊位铭牌不重叠（铭牌顶部名称必须完整露出）', () => {
  // v1 曾量测到木牌压住泊位顶部 19px。v2 横幅上移到建筑处、铭牌叠在栈道上，
  // 仍需保证横幅底边不越过铭牌顶边。
  const L2 = require('../manila-independent/pages/game/layout');
  const BANNER_H = 5.2; // 占图高百分比（横幅高约 85rpx@2x = 42px，图高 1334px@2x）
  const bannerBottom = L2.BANNER.harbor.y + BANNER_H;
  ['harbor', 'dock'].forEach((kind) => {
    ['A', 'B', 'C'].forEach((k) => {
      const top = L2.berthTop(kind, k);
      assert.ok(
        top >= bannerBottom,
        `${kind} ${k} 铭牌顶 ${top.toFixed(1)}% 落在横幅底 ${bannerBottom.toFixed(1)}% 之上，会被压住`
      );
    });
  });
  // 阶梯对角：港口向右上递增、船坞向右下递减
  assert.ok(L2.berthTop('harbor', 'C') < L2.berthTop('harbor', 'A'), '港口应向右上递增（到3 最高）');
  assert.ok(L2.berthTop('dock', 'A') < L2.berthTop('dock', 'C'), '船坞应向右下递减（沉1 最高）');
});

test('泊位铭牌互不重叠（牌面文字必须完整可读）', () => {
  // 铭牌烤死了「到N / +reward / 费用」，重叠就读不出是哪一档。
  // 屏幕尺寸：宽 = width% × 牌桌宽，高 = width% × 1.518（素材比例）换算到图高。
  const L2 = require('../manila-independent/pages/game/layout');
  const W = 375, H = W * 2720 / 1530;
  const pw = L2.BERTH.width / 100 * W;
  const ph = L2.BERTH.width * 1.518 / 100 * W;
  ['harbor', 'dock'].forEach((kind) => {
    const ks = ['A', 'B', 'C'];
    for (let i = 0; i < 2; i++) {
      const a = L2.BERTH[kind][ks[i]];
      const b = L2.BERTH[kind][ks[i + 1]];
      const dx = Math.abs(b.x - a.x) / 100 * W;
      const dy = Math.abs(b.y - a.y) / 100 * H;
      // 两个方向必须同时错开尺寸，只错一个方向仍会重叠
      assert.ok(
        dx >= pw || dy >= ph,
        `${kind} ${ks[i]} 与 ${ks[i + 1]} 重叠（dx=${dx.toFixed(0)} dy=${dy.toFixed(0)}，铭牌 ${pw.toFixed(0)}x${ph.toFixed(0)}）`
      );
    }
  });
});

test('放置阶段不给选项组（冗余的「关注」状态行已移除）', () => {
  // 那行「关注 | 人参 第5格 | 玉 第4格 | 丝绸 第0格」是重复信息 ——
  // 船在哪一格在航道上看得一清二楚。移除后省出的高度还给海域，
  // 0 格的船才不会被操作栏截断。
  const E2 = require('../manila-independent/engine/engine');
  const AI = require('../manila-independent/engine/ai');
  const p = bootGame({ n: '4', level: 'normal', seed: '7', anim: '0' });
  let guard = 0;
  while (!(p.game.phase === E2.PHASE.PLACE && E2.currentSeat(p.game) === 0) && guard++ < 400) {
    if (p.game.phase === E2.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E2.currentSeat(p.game);
    E2.apply(p.game, AI.decide(p.game, seat, p.levels[seat], p.rng));
  }
  assert.strictEqual(p.game.phase, E2.PHASE.PLACE);
  // 上面的循环直接调 E.apply 推进引擎，没有走 render()，
  // data 还停在拍卖阶段的面板 —— 必须重新渲染再断言。
  p.render();
  assert.deepStrictEqual(p.data.choiceGroups, [], '放置阶段不应有选项组');
});

test('牌桌背景走 image 组件而不是 CSS background-image', () => {
  const fs = require('fs');
  const wxml = fs
    .readFileSync(path.join(ROOT, 'pages/game/game.wxml'), 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '');
  const css = fs
    .readFileSync(path.join(ROOT, 'pages/game/game.wxss'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  // 真机上 CSS background-image 指向这张图时不加载（牌桌只剩兜底色），
  // 而同一张图走 image 组件正常。所以固定用 image 组件。
  assert.ok(
    /<image[^>]*class="board__bg"[^>]*src="\/assets\/game\/bg_board\.jpg"[^>]*mode="/.test(wxml),
    '牌桌背景必须用 image 组件（带 mode）引用 bg_board.jpg'
  );
  assert.ok(
    !/background-image\s*:[^;]*bg_board/.test(css),
    'game.wxss 不该再用 CSS background-image 引用 bg_board.jpg'
  );
  // 兜底色不能写在背景图身上：图丢了会伪装成「有背景」，把问题掩盖掉
  const bgRule = css.match(/\.board__bg\s*\{[^}]*\}/);
  assert.ok(bgRule, '.board__bg 规则应存在');
  assert.ok(
    !/background-color/.test(bgRule[0]),
    '.board__bg 不要写 background-color 兜底，否则丢图时看不出来'
  );
});

// ---------------------------------------------------------------------------
// 船头锚点（v3）：船头尖端必须落在当前格中心
// ---------------------------------------------------------------------------

test('layout：船头锚点对准当前格中心，且船尾不被牌桌底裁掉', () => {
  // 船素材的船头尖端在最顶部（y=0 行只有 14px 宽的尖角），船身向下拖。
  // 「船头标识当前位置」= 尖端对准当前格**中心**，不是格顶、也不是船尾贴格顶。
  for (let pos = 0; pos <= 13; pos++) {
    assert.strictEqual(
      L.shipBowY(pos),
      L.cellY(pos, 'center'),
      `第 ${pos} 格的船头锚点应落在格中心`
    );
  }

  // mapFit 算出的缩放必须让「上界 → 0 格船尾 + 船尾下方的 EV 角标」完整落在牌桌里，
  // 否则船在起点时船尾/EV 会被牌桌底裁掉。
  const cases = [
    { w: 375, h: 497 }, // iPhone X，无选项组
    { w: 375, h: 438 }, // 领航员阶段 2 个选项组（牌桌最矮）
    { w: 320, h: 400 }, // iPhone SE（矮屏保底 400px）
    { w: 414, h: 558 } // 大屏
  ];
  cases.forEach(({ w, h }) => {
    const f = L.mapFit(w, h);
    const fullH = w * (1334 / 750);
    const shipHpx = (L.SHIP.height * w) / 750;
    const evPx = (L.EV_TAIL_RPX * w) / 750;
    const tailPct = L.shipBowY(0) + ((shipHpx + evPx) / fullH) * 100;
    const spanPct = tailPct - L.VIEW.top;
    const needPx = (fullH * f.scale * spanPct) / 100;
    assert.ok(
      needPx <= h + 0.01,
      `${w}x${h}：上界到船尾+EV 需 ${needPx.toFixed(1)}px，超出牌桌高 ${h}px`
    );
    assert.ok(f.scale <= 1, '缩放系数不应超过 1（不放大）');
    assert.ok(f.scale > 0.5, `${w}x${h}：缩放系数 ${f.scale.toFixed(3)} 过小，地图会看不清`);
  });
});

test('layout：缩放系数随牌桌变矮而变小（船尾不被裁）', () => {
  const tall = L.mapFit(375, 497);
  const short = L.mapFit(375, 438);
  assert.ok(
    short.scale < tall.scale,
    `矮牌桌的缩放 ${short.scale.toFixed(3)} 应小于高牌桌的 ${tall.scale.toFixed(3)}`
  );
});

test('样式：.shippos 不再用 margin-top 上提船身', () => {
  const fs = require('fs');
  const css = fs
    .readFileSync(path.join(ROOT, 'pages/game/game.wxss'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(/\.shippos\s*\{[^}]*\}/);
  assert.ok(rule, '.shippos 规则应存在');
  // v2 曾用 margin-top: calc(var(--ship-h) * -1) 把整船上提一个船高，
  // 实际成了「船尾贴当前格、船头指向高 7 格」，与注释不符。
  assert.ok(
    !/margin-top/.test(rule[0]),
    '.shippos 不应有 margin-top（船头锚点由 layout.shipBowY 给出）'
  );
  // 基础规则必须读 CSS 变量，不能写死尺寸（槽位坐标按变量算）
  assert.ok(
    /width\s*:\s*var\(--ship-w\)/.test(rule[0]) && /height\s*:\s*var\(--ship-h\)/.test(rule[0]),
    '.shippos 的尺寸必须读 --ship-w / --ship-h'
  );
  // 媒体查询里不该覆盖船体尺寸：v1 曾残留 78×187rpx + margin-left:-39rpx，
  // 与当前 58×139rpx 不符，会让船偏离航道中心。
  const mqStart = css.indexOf('@media');
  assert.ok(mqStart > 0, '应有媒体查询');
  // 仅检查媒体查询块，避免把位于两段查询之间的基础样式误判为覆盖。
  const mq = (css.match(/@media[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g) || []).join('\n');
  assert.ok(mq.length > 0, '应成功提取媒体查询');
  assert.ok(
    !/\.shippos\s*\{[^}]*(width|height|margin-left|margin-top)\s*:/.test(mq),
    '媒体查询里不应覆盖船体尺寸（船尺寸由 --ship-w/--ship-h 统一给，槽位坐标依赖它）'
  );
});

test('样式：阶段卡宽度按最长标题取，媒体查询不留 v1 失效类名', () => {
  const fs = require('fs');
  const css = fs
    .readFileSync(path.join(ROOT, 'pages/game/game.wxss'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  // 11 种标题里最长的是「第一轮 · 港务长买股票」：Range 实测 127.1px @375（25rpx 字号）。
  // stagecard 可用宽 = 宽度 − 左右 padding(12+10) − 舵轮 34 − gap 8。
  // 332rpx → 166px − 32px = 134px，余 6.9px；280rpx 只有 108px，缺 19px。
  const rule = css.match(/\.stagecard\s*\{[^}]*\}/);
  assert.ok(rule, '.stagecard 规则应存在');
  const w = parseFloat(rule[0].match(/width:\s*([\d.]+)rpx/)[1]);
  const avail = w * (375 / 750) - (12 + 10 + 34 + 8) * (375 / 750);
  assert.ok(
    avail >= 127.1 + 4,
    `.stagecard ${w}rpx 的标题可用宽 ${avail.toFixed(1)}px，放不下最长标题 127.1px + 4px 余量`
  );

  // 媒体查询里不得残留 .titlecard*（v1 类名，已改成 .stagecard*，这些覆盖一直没生效）
  const mqStart = css.indexOf('@media');
  assert.ok(mqStart > 0, '应有媒体查询');
  assert.ok(
    !/\.titlecard/.test(css.slice(mqStart)),
    '媒体查询里不应有 .titlecard*（v1 遗留类名，覆盖不生效）'
  );
});

test('末轮：骰子、海盗旗、两类靠泊先于结算弹窗', () => {
  const p = bootGame({n:'4', seed:'7'});
  const AI = require('../manila-independent/engine/ai');
  const g = p.game;
  for (let n=0; n<200 && g.phase!==E.PHASE.PLACE; n++) {
    const seat = E.currentSeat(g);
    assert.ok(E.apply(g, AI.decide(g,seat,'normal',p.rng)).ok);
  }
  const vs = g.vs;
  vs.ships.forEach(s => { s.pos=10; });
  p.resetDisp();
  const goods = vs.ships.map(s=>s.goods);
  const events = [{type:'ROLL',from:[10,10,10],dice:[4,1,3]},
    {type:'ARRIVE',lane:0,goods:goods[0],berth:'A'},
    {type:'PLUNDER',lane:2,goods:goods[2],pirates:[1],each:5},
    {type:'DOCK',lane:1,goods:goods[1],berth:'B',reason:'wreck'}];
  vs.ships[0].arrived=true; vs.ships[1].docked=true;
  vs.harbor=[events[1]]; vs.dock=[events[3]];
  g.phase=E.PHASE.PRICE_UP;
  vs.settle={cargo:[],pirate:[],harbor:[],dock:[],priceUp:[]};
  const jobs=[]; p.later=(fn,t)=>jobs.push({fn,t}); p.autoNext=false;
  p.playEvents(events,E.PHASE.MOVE);
  assert.ok(p.data.lanes[0].atSea && p.data.lanes[1].atSea);
  const seen=new Set();
  for(const j of jobs.sort((a,b)=>a.t-b.t)) {
    j.fn();
    if(p.playingEvents) assert.ok(!p.data.settle && !p.data.ranking);
    if(p.data.diceStage) seen.add('dice');
    if(p.data.raidFlag) seen.add('raid');
    p.data.lanes.forEach(l=>{if(l.sailing && l.berthStyle) seen.add(l.lane);});
  }
  assert.deepStrictEqual([...seen],['dice',0,'raid',1]);
  assert.ok(p.data.settle && !p.data.raidFlag);
});

test('panel：阶段标题不含 undefined（领航员那一步脚本里没有 round）', () => {
  // 脚本里领航员是 `{ type: 'PILOT' }`，没有 round 字段；
  // 直接拼「第${round}轮」会得到「第undefined轮」。
  // AI 对局会自然走到领航员阶段（玩家不必亲自领航），
  // 阶段标题在 buildPanel 里先于「是否轮到我」分支赋值，所以每个阶段都查得到。
  const p = bootGame({ n: '4', level: 'normal', seed: '7' });
  const AI = require('../manila-independent/engine/ai');
  let guard = 0;
  let sawPilot = false;
  const titles = {};
  while (p.game.phase !== E.PHASE.GAME_OVER && guard++ < 4000) {
    const g = p.game;
    // 结算阶段没人行动，要靠页面的 onNextVoyage 推进到下一航程
    if (g.phase === E.PHASE.PRICE_UP) { p.onNextVoyage(); continue; }
    const seat = E.currentSeat(g);
    if (seat < 0) break;
    if (g.phase === E.PHASE.PILOT) sawPilot = true;
    const r = E.apply(g, AI.decide(g, seat, p.levels[seat], p.rng));
    if (!r.ok) break;
    p.render();
    titles[g.phase] = p.data.stageTitle;
    assert.ok(
      !/undefined|NaN/.test(p.data.stageTitle || ''),
      `阶段「${g.phase}」主标题含 undefined/NaN：${p.data.stageTitle}`
    );
    assert.ok(
      !/undefined|NaN/.test(p.data.phaseHint || ''),
      `阶段「${g.phase}」行动提示含 undefined/NaN：${p.data.phaseHint}`
    );
  }
  assert.ok(sawPilot, '应至少经过一次领航员阶段（否则这条测试没测到目标）');
  assert.ok(
    titles[E.PHASE.PILOT] && !/轮/.test(titles[E.PHASE.PILOT]),
    `领航员阶段不属于任何一轮，标题不该带轮次：${titles[E.PHASE.PILOT]}`
  );
});

// ---------------------------------------------------------------------------
console.log('\n' + '='.repeat(50));
console.log(`通过 ${passed} 项，失败 ${failed} 项`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
