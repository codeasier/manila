/**
 * 左上角/过场里的回合倒计时徽标 + 播报后必须推进牌局
 *
 * 背景（两个真实缺陷，都是先写测试再修的）：
 *   1. 模板早就引用了 turnClock，但 game.js 从没给它赋值 —— 阶段卡副标题行空着，
 *      过场里也不显示还剩几秒，倒计时只藏在底栏那行 36rpx 的小字里。
 *   2. 动画关掉时，commit 走「只播报」分支后直接 return，播完没人推进牌局 ——
 *      引擎座位已经换了，但没排 AI 定时器，整局卡死（实测复现）。
 *
 * 核心约定（改代码时不要破坏）：
 *   · 轮到我且没在播动画 → 逐秒跳的数字，最后 10 秒转红
 *   · 别人的回合 / 动画播放中 → 只写规则文案，不跳秒（联机别人的时钟由服务端下发）
 *   · 不限时 / 结算 / 终局 / 被托管 → 不显示
 *   · 计时器里必须把剩余秒数显式传给 buildTurnClock，不能读 this.data.clockLeft
 *     （setData 还没生效，读到的是旧值，徽标会滞后一秒）
 *   · 播报结束后必须补「过场 + pump」，否则牌局卡死
 */

const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const E = require('../manila-independent/engine/engine');

let pageObj = null;
global.Page = (o) => { pageObj = o; };
global.wx = {
  getStorageSync: () => '',
  setStorageSync: () => {},
  showToast: () => {},
  showModal: (o) => o.success && o.success({ confirm: false }),
  navigateTo: () => {},
  navigateBack: () => {},
  switchTab: () => {},
  vibrateShort: () => {},
  getMenuButtonBoundingClientRect: () => ({ top: 48, bottom: 80, left: 278, right: 365, width: 87, height: 32 })
};
const app = {
  globalData: { statusBarHeight: 44, windowWidth: 375, windowHeight: 812, safeBottom: 34 },
  getSystem() { return this.globalData; }
};
global.getApp = () => app;
global.getCurrentPages = () => [{ route: 'pages/game/game' }];

const GAME_JS = path.join(__dirname, '..', 'manila-independent', 'pages', 'game', 'game.js');
require(GAME_JS);

/** 造一个只测 buildTurnClock 的最小页面实例 */
function client(over) {
  const c = {
    dead: false,
    backgrounded: false,
    busy: false,
    me: 0,
    data: Object.assign({
      online: false, meAuto: false,
      clockLimit: 30, clockLeft: 30, clockMode: 0, autoPlaying: false,
      turnLimitText: '', isMyTurn: true
    }, over || {}),
    game: E.createGame({ playerCount: 4, seed: 7 })
  };
  c.setData = (patch, cb) => { Object.assign(c.data, patch); if (cb) cb(); };
  // 页面方法挂在 Page 定义的对象上，实例要自己带上才能用 this.xxx 调用
  ['buildTurnClock', 'commit', 'render', 'syncClock', 'stopClock', 'playAnnounce',
   'showTurnCue', 'resetDisp', 'placementStep', 'buzz'].forEach((k) => {
    if (pageObj[k]) c[k] = pageObj[k];
  });
  return c;
}

/** 调到「轮到我放置」的局面，测真实 render 链路 */
function myTurnGame(c) {
  let steps = 0;
  while (!(c.game.phase === E.PHASE.PLACE && E.currentSeat(c.game) === 0) && steps++ < 3000) {
    const g = c.game;
    if (g.phase === E.PHASE.PRICE_UP) { E.nextVoyage(g); continue; }
    const seat = E.currentSeat(g);
    if (seat < 0) break;
    const AI = require('../manila-independent/engine/ai');
    const act = AI.decide(g, seat, 'normal', AI.makeRng(steps + 1));
    if (!act) break;
    E.apply(g, act);
  }
  c.me = 0;
  return c;
}

let n = 0;
function ok(name, fn) {
  try {
    fn();
    n++;
    console.log('  ✓ ' + name);
  } catch (e) {
    console.log('  ✗ ' + name + '\n      ' + e.message);
    process.exitCode = 1;
  }
}

console.log('回合倒计时徽标');

ok('轮到我：显示逐秒数字（live）', () => {
  const c = client({ clockLeft: 29 });
  const r = pageObj.buildTurnClock.call(c, 0, true);
  assert.equal(r.text, '剩 29 秒');
  assert.equal(r.live, true, '我的回合应逐秒跳');
  assert.equal(r.cls, '', '还剩 29 秒不该转红');
});

ok('最后 10 秒转红（含第 10 秒）', () => {
  const c = client({ clockLeft: 10 });
  const r = pageObj.buildTurnClock.call(c, 0, true);
  assert.equal(r.cls, 'is-urgent', '剩 10 秒应转红');
  const c2 = client({ clockLeft: 11 });
  const r2 = pageObj.buildTurnClock.call(c2, 0, true);
  assert.equal(r2.cls, '', '剩 11 秒不该转红');
});

ok('显式传入的秒数优先于 data（计时器路径不能滞后一秒）', () => {
  // setData 还没生效时 data.clockLeft 还是旧值 30；传入的 7 才是真实剩余
  const c = client({ clockLeft: 30 });
  const r = pageObj.buildTurnClock.call(c, 0, true, 7);
  assert.equal(r.text, '剩 7 秒', '必须用传入值，否则徽标比实际慢一秒');
  assert.equal(r.cls, 'is-urgent');
});

ok('播动画/播报期间：只显示规则文案，不跳秒', () => {
  const c = client({ clockLeft: 25 });
  c.busy = true;
  const r = pageObj.buildTurnClock.call(c, 0, true);
  assert.equal(r.live, false, '时钟是停的，不该显示逐秒数字');
  assert.equal(r.cls, 'is-idle');
  assert.equal(r.text, '30 秒/步');
});

ok('别人的回合：只显示规则文案', () => {
  const c = client();
  const r = pageObj.buildTurnClock.call(c, 2, false);
  assert.equal(r.live, false);
  assert.equal(r.cls, 'is-idle');
  assert.equal(r.text, '30 秒/步');
});

ok('联机别人的回合：用房间下发的文案', () => {
  const c = client({ online: true, turnLimitText: '45 秒/步' });
  const r = pageObj.buildTurnClock.call(c, 2, false);
  assert.equal(r.text, '45 秒/步');
});

ok('不限时 / 结算 / 终局 / 被托管：都不显示', () => {
  const none = { text: '', cls: '', live: false };
  assert.deepEqual(pageObj.buildTurnClock.call(client({ clockLimit: 0 }), 0, true), none, '不限时');
  const c = client();
  c.game.phase = E.PHASE.PRICE_UP;
  assert.deepEqual(pageObj.buildTurnClock.call(c, 0, true), none, '结算');
  c.game.phase = E.PHASE.GAME_OVER;
  assert.deepEqual(pageObj.buildTurnClock.call(c, 0, true), none, '终局');
  assert.deepEqual(
    pageObj.buildTurnClock.call(client({ online: true, meAuto: true }), 0, true),
    none,
    '被托管时没有「我的倒计时」'
  );
});

ok('没有轮次（turnSeat < 0）时不显示', () => {
  const r = pageObj.buildTurnClock.call(client(), -1, false);
  assert.equal(r.text, '');
});

console.log('\n倒计时接入渲染与计时器');

ok('render 真的把 turnClock 写进 data（模板引用了它）', () => {
  const c = myTurnGame(client({ clockLimit: 30, clockLeft: 30 }));
  c.animOn = true;
  c.playingEvents = false;
  c.disp = {
    shipPos: [0, 1, 2].map((i) => c.game.vs.ships[i].pos),
    dice: [null, null, null], rolling: false, rollTicker: 0, diceStage: false,
    hop: [false, false, false], wake: [false, false, false],
    shake: [false, false, false], bump: [false, false, false], tilt: [false, false, false],
    newSlots: {}, floats: [], ripples: [], banner: null, announce: null, turnCue: null,
    seatFlash: {}, cashFlash: false, priceFlash: {}, seq: 0
  };
  c.activeLane = () => -1;
  c.syncClock = () => {};
  c.resetCamera = () => {};
  c.boardStyleFor = () => '';
  c.fitBoard = () => {};
  c.logFields = pageObj.logFields;
  pageObj.render.call(c);
  assert.ok(c.data.turnClock, 'render 必须给 turnClock 赋值，否则模板里永远是空的');
  assert.ok(c.data.turnClock.text.length > 0, '轮到我时应有倒计时文案');
  assert.equal(c.data.turnClock.live, true);
});

// 这条要跑真实计时器，是异步的：注册后立刻返回，结果在回调里打印，
// 再由 finish() 统一收尾（同步的 ok() 包装会让它重复打印一次）。
let asyncPending = 1;
(() => {
  const name = '计时器跳秒时同步刷新徽标，且不留一秒滞后';
  // 用真实计时器跑 2.5 秒：徽标必须跟着 clockLeft 一起动，且不能滞后一秒
  // （滞后是「读 this.data.clockLeft 而 setData 还没生效」造成的回归）
  const c = myTurnGame(client({ clockLimit: 30, clockLeft: 30 }));
  c.data.isMyTurn = true;
  c.busy = false;
  c.clockChoosing = false;
  c.clockEnd = 0;
  c.clockRest = null;
  c.clockTimer = null;
  c.stopClock = pageObj.stopClock;
  c.clockExpired = () => { c.expired = true; };
  c.backgrounded = false;
  pageObj.syncClock.call(c);

  const seen = [];
  const iv = setInterval(() => {
    seen.push({ left: c.data.clockLeft, text: c.data.turnClock && c.data.turnClock.text });
  }, 250);

  setTimeout(() => {
    clearInterval(iv);
    c.stopClock();
    try {
      assert.ok(seen.length >= 5, '应采到多次跳秒');
      // 徽标上的数字必须与 clockLeft 完全一致
      seen.forEach((s) => {
        assert.ok(s.text, '徽标不应为空');
        assert.equal(s.text, `剩 ${s.left} 秒`,
          `徽标「${s.text}」必须与实际剩余 ${s.left} 秒一致（滞后一秒即回归）`);
      });
      // 确实在往下跳
      const first = seen[0].left;
      const last = seen[seen.length - 1].left;
      assert.ok(last < first, `倒计时应在递减：${first} → ${last}`);
      n++;
      console.log('  ✓ ' + name);
    } catch (e) {
      console.log('  ✗ ' + name + '\n      ' + e.message);
      process.exitCode = 1;
    }
    asyncPending -= 1;
    if (asyncPending === 0) finish();
  }, 2600);
})();

console.log('\n播报结束后必须推进牌局');

ok('动画关闭时：播报播完要补过场 + 推进（否则整局卡死）', () => {
  const c = client();
  c.animOn = false;
  c.playRate = 1;
  c.dead = false;
  c.timers = [];
  c.later = function (fn, ms) { c.timers.push({ fn, ms }); return c.timers.length; };
  c.resetDisp = function () { c.disp = { announce: null, turnCue: null, seq: 0 }; };
  const calls = [];
  c.showTurnCue = () => calls.push('cue');
  c.pump = () => calls.push('pump');
  c.render = function () {};
  c.quickSound = function () {};
  c.setData = (patch, cb) => { Object.assign(c.data, patch); if (cb) cb(); };
  // 普通出价和放置没有横幅。最后一人放弃才触发竞拍结果。
  assert.ok(E.apply(c.game, { type: 'BID', seat: 0, amount: 1 }).ok);
  for (const seat of [1, 2]) assert.ok(E.apply(c.game, { type: 'PASS_AUCTION', seat }).ok);
  const seatBefore = E.currentSeat(c.game);
  const ret = c.commit({ type: 'PASS_AUCTION', seat: seatBefore });

  assert.equal(ret, true, 'commit 必须返回 true —— clockExpired 用它判断代走是否成功');
  assert.ok(c.timers.length > 0, '应排出播报时间轴');
  const steps = c.timers.slice().sort((a, b) => a.ms - b.ms);
  const finish = steps.pop();
  const visible = [];
  for (const step of steps) {
    step.fn();
    if (c.disp.banner) visible.push(step.ms);
    assert.equal(c.busy, true);
    assert.deepEqual(calls, [], '播报期间不该推进');
  }
  assert.ok(visible.length && !c.disp.banner, '横幅应出现并自动消失');
  assert.equal(steps[steps.length - 1].ms - visible[0], 720);
  finish.fn();
  assert.equal(c.busy, false);
  assert.deepEqual(calls, ['cue', 'pump']);
  assert.notEqual(E.currentSeat(c.game), seatBefore, '引擎应已推进到下一位');
});

ok('动画关闭时 commit 返回 true（不能因返回 undefined 被当成代走失败）', () => {
  const c = client();
  c.animOn = false;
  c.playRate = 1;
  c.dead = false;
  c.timers = [];
  c.later = function (fn, ms) { c.timers.push({ fn, ms }); return c.timers.length; };
  c.resetDisp = function () { c.disp = { announce: null, turnCue: null, seq: 0 }; };
  const calls = [];
  c.showTurnCue = () => calls.push('cue');
  c.pump = () => calls.push('pump');
  c.render = function () {};
  c.quickSound = function () {};
  c.setData = (patch, cb) => { Object.assign(c.data, patch); if (cb) cb(); };
  myTurnGame(c);

  const R = require('../manila-independent/engine/rules-data');
  const ship = c.game.vs.ships.find((s) => E.cheapestFreeSlot(R.GOODS[s.goods].slots, s.crew) >= 0);
  const slot = E.cheapestFreeSlot(R.GOODS[ship.goods].slots, ship.crew);
  const ret = pageObj.commit.call(c, {
    type: 'PLACE', seat: 0, spot: { kind: 'cargo', goods: ship.goods }, lane: ship.lane, slot
  });
  assert.strictEqual(ret, true);
  assert.notEqual(E.currentSeat(c.game), 0);
  assert.equal(c.timers.length, 0);
  assert.deepEqual(calls, ['cue', 'pump']);
});

function finish() {
console.log('\n播报口径');

ok('私密操作不上屏（股票是暗牌）', () => {
  const TL = require('../manila-independent/pages/game/timeline');
  ['MORTGAGE', 'REDEEM', 'BLIND_PASSENGER'].forEach((type) => {
    assert.equal(TL.describe({ type, seat: 0, goods: 'jade', amount: 12 }, client().game), null,
      `${type} 是私密操作，不该整屏播报`);
  });
});

ok('关键事件上屏，普通竞价和放置不打断操作', () => {
  const TL = require('../manila-independent/pages/game/timeline');
  const g = client().game;
  assert.deepEqual([...TL.ANNOUNCE_TYPES].sort(), ['AUCTION_WON', 'AUCTION_NO_BID', 'ARRIVE', 'DOCK',
    'PLUNDER', 'PIRATE_BOARD', 'PIRATE_DECIDE', 'PILOT_MOVE'].sort());
  TL.ANNOUNCE_TYPES.forEach((type) => {
    const ev = { type, seat: 0, amount: 3, goods: 'jade', price: 5, starts: [3, 3, 3], order: [0],
      spot: { kind: 'cargo', goods: 'jade' }, cost: 1, lane: 0, slot: 0, dice: [1, 2, 3],
      moves: [{ lane: 0, delta: 1 }], toHarbor: true, locked: false };
    assert.ok(TL.describe(ev, g), `${type} 应当播报`);
  });
});

ok('轮次过场仍停留 1–2 秒', () => {
  const TL = require('../manila-independent/pages/game/timeline');
  assert.ok(TL.T.turnCue >= 1000 && TL.T.turnCue <= 2000,
    `轮次过场应停留 1–2 秒，实际 ${TL.T.turnCue}ms`);
});

ok('模板在阶段卡与过场两处都渲染倒计时', () => {
  const wxml = fs.readFileSync(
    path.join(__dirname, '..', 'manila-independent', 'pages', 'game', 'game.wxml'), 'utf8');
  const hits = wxml.match(/turnClock\.text/g) || [];
  assert.ok(hits.length >= 2, `应在阶段卡与过场两处渲染，实际 ${hits.length} 处`);
  // 样式也必须在（模板加了类名但样式没同步的话，徽标会没有底色）
  const wxss = fs.readFileSync(
    path.join(__dirname, '..', 'manila-independent', 'pages', 'game', 'game.wxss'), 'utf8');
  assert.ok(/\.turnclock\s*\{/.test(wxss), 'wxss 里应有 .turnclock 基础样式');
  assert.ok(/\.turnclock\.is-urgent/.test(wxss), 'wxss 里应有最后 10 秒转红的样式');
});

console.log('\n' + '='.repeat(50));
console.log('通过 ' + n + ' 项');
console.log('='.repeat(50));
}
