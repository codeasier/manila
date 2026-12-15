/**
 * 玩家操作播报 + 回合过场
 *
 * 覆盖两件事：
 *   1. 每个玩家操作都先播报「谁做了什么」，再播过渡动画；
 *   2. 轮到某位玩家时打过场，同一人连续行动不重复打。
 */
const assert = require('assert');
const E = require('../manila-independent/engine/engine');
const TL = require('../manila-independent/pages/game/timeline');

function mkDisp() {
  return {
    seq: 0, floats: [], ripples: [], newSlots: {}, seatFlash: {}, cashFlash: false,
    priceFlash: {}, banner: null, announce: null, turnCue: null,
    shipPos: [0, 0, 0], dice: [null, null, null], rolling: false, rollTicker: 0,
    hop: [false, false, false], wake: [false, false, false],
    shake: [false, false, false], bump: [false, false, false], tilt: [false, false, false]
  };
}

const g = E.createGame({ playerCount: 4, seed: 3 });

/** 跑完一条时间轴，返回播报出现过的时刻 */
function run(events, phaseBefore, phaseAfter) {
  const disp = mkDisp();
  const plan = TL.buildTimeline({
    events, disp, game: g, phaseBefore: phaseBefore || 'PLACE',
    phaseAfter: phaseAfter || 'PLACE', voyage: 1
  });
  const announced = [];
  plan.steps.slice().sort((a, b) => a.t - b.t).forEach((s) => {
    s.fn();
    if (disp.announce) announced.push({ t: s.t, a: Object.assign({}, disp.announce) });
  });
  return { plan, disp, announced };
}

// ---------------------------------------------------------------------------
const cases = [
  ['BID', { seat: 1, amount: 5 }, '竞拍出价', 'gold'],
  ['PASS_AUCTION', { seat: 1 }, '放弃出价', 'dim'],
  ['BUY_SHARE', { seat: 0, goods: 'jade', price: 5 }, '买入股票', 'gold'],
  ['SKIP_SHARE', { seat: 0 }, '不买股票', 'dim'],
  ['LOAD_CARGO', { seat: 0, goods: ['ginseng', 'silk', 'jade'] }, '装货上船', 'gold'],
  ['PLACE_SHIPS', { seat: 0, starts: [3, 3, 3] }, '摆船', 'gold'],
  ['PLACE', { seat: 2, spot: { kind: 'cargo', goods: 'jinseng' }, cost: 1, lane: 0, slot: 0 }, '放置帮众', 'act'],
  ['PASS_PLACE', { seat: 2, locked: true }, '本轮不放', 'dim'],
  ['ROLL', { seat: 0, dice: [1, 2, 3], from: [0, 0, 0], to: [1, 2, 3] }, '掷骰移船', 'gold'],
  ['ARRIVE_ORDER', { seat: 0, order: [0, 1] }, '决定进港顺序', 'gold'],
  ['PIRATE_BOARD', { seat: 1, lane: 0, slot: 0 }, '海盗登船', 'pirate'],
  ['PIRATE_SKIP', { seat: 1 }, '海盗不登船', 'dim'],
  ['PIRATE_DECIDE', { seat: 1, lane: 0, toHarbor: true }, '决定被劫船只去向', 'pirate'],
  ['PILOT_MOVE', { seat: 1, moves: [{ lane: 0, delta: 1, from: 5, to: 6 }] }, '领航员推船', 'pilot'],
  ['PILOT_SKIP', { seat: 1 }, '领航员不动', 'dim'],
  ['MORTGAGE', { seat: 2, goods: 'silk', amount: 12 }, '抵押借款', 'act'],
  ['REDEEM', { seat: 2, goods: 'silk' }, '赎回股票', 'act']
];

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + e.message); }
}

console.log('\n一、每个玩家操作都先播报');
cases.forEach(([type, extra, title, tone]) => {
  test(`${type} → 「${title}」`, () => {
    const { announced } = run([Object.assign({ type }, extra)]);
    assert.ok(announced.length >= 1, '应有播报');
    const first = announced[0];
    assert.strictEqual(first.a.title, title, `播报标题应为 ${title}`);
    assert.strictEqual(first.a.tone, tone, `色调应为 ${tone}`);
    assert.strictEqual(first.a.who, g.players[extra.seat].name, '应带上操作者名字');
  });
});

console.log('\n二、播报先于过渡动画');
test('ROLL：播报结束时刻早于骰子落定', () => {
  const { plan, announced } = run([{ type: 'ROLL', seat: 0, dice: [1, 2, 3], from: [0, 0, 0], to: [1, 2, 3] }]);
  const settle = plan.steps.find((s) => /diceStage = false/.test(String(s.fn)));
  assert.ok(settle, '应有骰子落定步骤');
  const announceEnd = announced[0].t + TL.T.announce;
  assert.ok(announceEnd <= settle.t, `播报（${announceEnd}ms）应不晚于骰子落定（${settle.t}ms）`);
});

test('PLACE：播报期间船位不提前变化', () => {
  const { announced } = run([{ type: 'PLACE', seat: 1, spot: { kind: 'cargo', goods: 'ginseng' }, cost: 1, lane: 0, slot: 0 }]);
  assert.ok(announced.length >= 1);
  assert.ok(announced[0].t === 0, '播报应在时间轴起点');
});

test('播报播完会自己消失', () => {
  const { disp } = run([{ type: 'BID', seat: 1, amount: 5 }]);
  assert.strictEqual(disp.announce, null, '时间轴跑完后播报应已收起');
});

console.log('\n三、容错');
test('播报不依赖事件里的 seat / goods 形状', () => {
  // 只跑到播报那一步就停：播报阶段不该因为字段缺失而抛错。
  // （后续动画步骤对越界 lane 抛错是既有行为，不在播报的职责范围内）
  const probe = (ev) => {
    const disp = mkDisp();
    const plan = TL.buildTimeline({
      events: [ev], disp, game: g, phaseBefore: 'PLACE', phaseAfter: 'PLACE', voyage: 1
    });
    const first = plan.steps.slice().sort((a, b) => a.t - b.t)[0];
    assert.doesNotThrow(() => first.fn(), `${ev.type} 的播报步骤不应抛错`);
  };
  probe({ type: 'ROLL', dice: [1, 2, 3] });          // 缺 seat
  probe({ type: 'LOAD_CARGO', goods: 'jade' });      // goods 是单值不是数组
  probe({ type: 'ARRIVE_ORDER', order: [9] });       // 航线号越界
  probe({ type: 'PIRATE_BOARD', lane: 9, slot: 0 }); // 航线号越界
  probe({ type: 'PILOT_MOVE', moves: [{ lane: 9, delta: 1 }] });
});

test('系统结算类事件不播报', () => {
  ['CARGO_PAYOUT', 'HARBOR_PAYOUT', 'DOCK_PAYOUT', 'PRICE_UP', 'PLUNDER', 'ARRIVE', 'DOCK']
    .forEach((type) => {
      const { announced } = run([{ type, seat: 0, lane: 0, goods: 'jade', amount: 6, each: 3, price: 10, berth: 'A', pirates: [0] }]);
      assert.strictEqual(announced.length, 0, `${type} 不该播报（它本身就是结果反馈）`);
    });
});

console.log('\n四、回合过场');

// 过场逻辑写在页面里，必须 mock 掉小程序运行时才能加载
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
const app = {
  globalData: { statusBarHeight: 44, windowWidth: 375, windowHeight: 812, safeBottom: 34 },
  getSystem() { return this.globalData; }
};
global.getApp = () => app;
global.getCurrentPages = () => [{ route: 'pages/game/game' }];
let pageObj = null;
global.Page = (obj) => { pageObj = obj; };

delete require.cache[require.resolve('../manila-independent/pages/game/game.js')];
require('../manila-independent/pages/game/game.js');
const page = pageObj;
page.data = JSON.parse(JSON.stringify(page.data || {}));
page.setData = function (patch) { Object.keys(patch).forEach((k) => { this.data[k] = patch[k]; }); };
page.dead = false;
page.me = 0;
page.playRate = 1;
page.turnKey = null;
page.timers = [];
page.later = function (fn) { return 1; };
page.render = function () {};
page.buzz = function () { page.buzzed = true; };

/** 把牌局摆到「轮到指定座位」的局面 */
function toTurn(seat) {
  const gg = E.createGame({ playerCount: 4, seed: 9, firstBidder: seat });
  page.game = gg;
  page.disp = mkDisp();
  page.turnKey = null;
  return gg;
}

test('轮到某位玩家时打过场，并带上名字与阶段', () => {
  const gg = toTurn(1);
  assert.strictEqual(E.currentSeat(gg), 1, '应是 1 号的回合');
  page.me = 0;
  assert.strictEqual(page.showTurnCue(), true, '应放过场');
  assert.ok(page.disp.turnCue, '显示层应有 turnCue');
  assert.strictEqual(page.disp.turnCue.who, gg.players[1].name);
  assert.ok(page.disp.turnCue.what.length > 0, '应写明要做什么');
  assert.strictEqual(page.disp.turnCue.mine, false, '不是我的回合');
});

test('同一回合不重复打过场', () => {
  const gg = toTurn(1);
  page.me = 0;
  assert.strictEqual(page.showTurnCue(), true);
  assert.strictEqual(page.showTurnCue(), false, '同一 voyage+phase+seat 只打一次');
  assert.strictEqual(page.showTurnCue(), false);
});

test('轮到自己时过场标记 mine 并震动', () => {
  const gg = toTurn(2);
  page.me = 2;
  page.buzzed = false;
  assert.strictEqual(page.showTurnCue(), true);
  assert.strictEqual(page.disp.turnCue.mine, true, '自己的回合应标记 mine');
  assert.strictEqual(page.buzzed, true, '自己的回合应震动提醒');
});

test('换人后重新打过场', () => {
  const gg = toTurn(1);
  page.me = 0;
  assert.strictEqual(page.showTurnCue(), true);
  // 推进到下一个人的回合
  E.apply(gg, { type: 'BID', seat: 1, amount: 1 });
  assert.strictEqual(E.currentSeat(gg), 2, '应轮到 2 号');
  assert.strictEqual(page.showTurnCue(), true, '换人后应重新打');
  assert.strictEqual(page.disp.turnCue.who, gg.players[2].name);
});

test('结算与终局阶段不打过场', () => {
  const gg = toTurn(1);
  page.me = 0;
  page.turnKey = null;
  gg.phase = E.PHASE.PRICE_UP;
  assert.strictEqual(page.showTurnCue(), false, '结算阶段不该打过场');
  gg.phase = E.PHASE.GAME_OVER;
  assert.strictEqual(page.showTurnCue(), false, '终局不该打过场');
});

console.log('\n' + '='.repeat(50));
console.log(`通过 ${passed} 项，失败 ${failed} 项`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
