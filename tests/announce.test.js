/**
 * 玩家操作播报 + 回合过场
 *
 * 覆盖两件事：
 *   1. 普通操作局部反馈，关键事件短横幅；
 *   2. 只在本人回合打过场，同一人连续行动不重复打。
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
    assert.strictEqual(disp.announce, null);
    if (disp.banner && !announced.includes(disp.banner)) announced.push(disp.banner);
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
  ['PIRATE_BOARD', { seat: 1, lane: 0, slot: 0 }, '海盗登船', 'pirate'],
  ['PIRATE_SKIP', { seat: 1 }, '海盗不登船', 'dim'],
  ['PIRATE_DECIDE', { seat: 1, lane: 0, toHarbor: true }, '决定被劫船只去向', 'pirate'],
  ['PILOT_MOVE', { seat: 1, moves: [{ lane: 0, delta: 1, from: 5, to: 6 }] }, '领航员推船', 'pilot'],
  ['PILOT_SKIP', { seat: 1 }, '领航员不动', 'dim'],
];

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + e.message); }
}

console.log('\n一、只播报公开操作');
for (const type of ['MORTGAGE', 'REDEEM', 'BLIND_PASSENGER']) {
  test(`${type} 不公开播报`, () => {
    const { announced, plan } = run([{ type, seat: 2, goods: 'silk', amount: 12 }]);
    assert.strictEqual(plan.total, 0);
    assert.strictEqual(announced.length, 0);
  });
}
cases.forEach(([type, extra, title]) => {
  test(`${type} → 「${title}」`, () => {
    const events = [Object.assign({ type }, extra)];
    const { announced, disp } = run(events);
    const key = ['PIRATE_BOARD', 'PIRATE_DECIDE', 'PILOT_MOVE'].includes(type);
    assert.strictEqual(TL.willAnnounce(events), key);
    assert.strictEqual(announced.length, Number(key));
    assert.strictEqual(disp.banner, null);
    if (key) {
      assert.strictEqual(announced[0].text, title);
      assert.ok(announced[0].sub.includes(g.players[extra.seat].name));
    } else assert.strictEqual(TL.buildAnnounceTimeline({ events, disp, game: g }).total, 0);
  });
});

test('好友房购股：普通与精简横幅、飘字、日志遵守房间开关', () => {
  for (const announceShare of [false, true]) {
    const game = E.createGame({ playerCount: 4, seed: 3, config: { announceShare } });
    game.phase = E.PHASE.HM_BUY_SHARE;
    game.harborMaster = 2;
    game.market.silk = 1;
    const { ok, events } = E.apply(game, { type: 'BUY_SHARE', seat: 2, goods: 'silk' });
    assert.ok(ok && TL.willAnnounce(events, game));
    assert.strictEqual(game.log.some(l => l.text.includes('丝绸')), announceShare);
    for (const me of [0, 2]) {
      for (const build of [TL.buildTimeline, TL.buildAnnounceTimeline]) {
        const disp = mkDisp();
        let shown = '';
        for (const step of build({ game, events, disp, me }).steps) {
          step.fn();
          shown += JSON.stringify([disp.banner, disp.floats]);
        }
        assert.ok(shown.includes('已购入股票'));
        assert.strictEqual(shown.includes('丝绸'), announceShare || me === 2);
      }
    }
    assert.equal(TL.describe({ type: 'SKIP_SHARE', seat: 2 }, game, 0).title, '港务长未购入股票');
  }
});

console.log('\n二、局部反馈与批量到港');
test('三船到港只响一次，依序进泊位，最后一船完成后才结束', () => {
  const events = [2, 0, 1].map((lane, i) => ({type:'ARRIVE', lane, goods:['jade','silk','ginseng'][i], berth:'ABC'[i]}));
  const disp = mkDisp();
  const sounds = [], starts = [], seen = [];
  const plan = TL.buildTimeline({events, disp, game:g, cues:{ARRIVE:true}, cue:type=>sounds.push(type)});
  for (const s of plan.steps) {
    const previous = disp.sailing;
    s.fn();
    if (disp.banner && !seen.includes(disp.banner)) seen.push(disp.banner);
    if (disp.sailing != null && previous !== disp.sailing) starts.push([disp.sailing, s.t]);
  }
  assert.strictEqual(JSON.stringify(sounds), '["ARRIVE"]');
  assert.strictEqual(seen.length, 1);
  assert.ok(seen[0].text.includes('3'));
  assert.strictEqual(starts.map(x=>x[0]).join(), '2,0,1');
  assert.strictEqual(starts[1][1]-starts[0][1], 120);
  assert.strictEqual(starts[2][1]-starts[1][1], 120);
  assert.ok(plan.total >= starts[2][1]+820 && plan.total < 1800);
  assert.ok(!disp.wake.some(Boolean) && !Object.values(disp.pendingPort).some(Boolean));
  const quick = TL.buildAnnounceTimeline({events, disp, game:g});
  assert.strictEqual(quick.steps.length, 2);
  quick.steps[0].fn();
  assert.strictEqual(disp.banner.sub, seen[0].sub);
  assert.ok(quick.total < 1000);
});

test('PLACE：保留落点和费用反馈', () => {
  const { disp } = run([{ type: 'PLACE', seat: 1, spot: { kind: 'cargo', goods: 'ginseng' }, cost: 1, lane: 0, slot: 0 }]);
  assert.strictEqual(disp.ripples.length, 1);
  assert.strictEqual(disp.floats[0].text, '-1');
});

test('播报播完会自己消失', () => {
  const { disp, announced } = run([{ type: 'AUCTION_WON', seat: 1, price: 5 }]);
  assert.strictEqual(announced.length, 1);
  assert.strictEqual(disp.banner, null);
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
  probe({ type: 'PIRATE_BOARD', lane: 9, slot: 0 }); // 航线号越界
  probe({ type: 'PILOT_MOVE', moves: [{ lane: 9, delta: 1 }] });
});

test('收益只局部显示，劫掠、到港和进坞有横幅', () => {
  ['CARGO_PAYOUT', 'HARBOR_PAYOUT', 'DOCK_PAYOUT', 'PRICE_UP', 'PLUNDER', 'ARRIVE', 'DOCK']
    .forEach((type) => {
      const { announced } = run([{ type, seat: 0, lane: 0, goods: 'jade', amount: 6, each: 3, price: 10, berth: 'A', pirates: [0] }]);
      assert.strictEqual(announced.length, Number(['PLUNDER','ARRIVE','DOCK'].includes(type)));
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

test('连续竞价气泡跟随行动座位，弃拍后清除', () => {
  const disp = mkDisp();
  const events = [{ type: 'BID', seat: 0, amount: 12 }, { type: 'PASS_AUCTION', seat: 2 }];
  const plan = TL.buildTimeline({ game: g, disp, events });
  const seen = [];
  for (const step of plan.steps) {
    step.fn();
    if (disp.bidBubble) seen.push([disp.bidBubble.seat, disp.bidBubble.text]);
  }
  assert.deepStrictEqual(seen, [[0, '出价 12'], [2, '弃拍']]);
  assert.strictEqual(disp.bidBubble, null);
  assert.deepStrictEqual(disp.floats, []);
});

test('帮众从头像中心飞至指定货舱，落地后忽略迟到的测量结果', () => {
  const disp = mkDisp();
  const actor = Object.create(page);
  actor.disp = disp;
  actor.data = {};
  const callbacks = {};
  wx.createSelectorQuery = () => ({
    in() { return this; },
    select(key) { return { boundingClientRect(fn) { callbacks[key] = fn; } }; },
    exec() {}
  });
  try {
    const events = [{ type: 'PLACE', seat: 2, spot: { kind: 'cargo', goods: 'jade' }, lane: 0, slot: 2, cost: 3 }];
    const plan = TL.buildTimeline({ game: g, disp, events, launch: actor.launchMeeple.bind(actor) });
    assert.strictEqual(disp.incoming, 'cargo0-2');
    plan.steps.filter(s => !s.t).forEach(s => s.fn());
    callbacks['#player-2 .seat__lamp']({ left: 110, top: 60, width: 20, height: 20 });
    const measure = () => callbacks['.incoming-piece']({ left: 35, top: 315, width: 10, height: 10 });
    measure();
    const { x, y, dx, dy } = disp.flight;
    assert.deepStrictEqual([x, y, dx, dy], [120, 70, -80, 250]);
    assert.strictEqual(disp.floats.length, 0);
    plan.steps.filter(s => s.t).forEach(s => s.fn());
    measure();
    assert.strictEqual(disp.flight, null);
    assert.strictEqual(disp.incoming, '');
    assert.strictEqual(disp.floats[0].text, '-3');
  } finally { delete wx.createSelectorQuery; }
});

test('其他玩家不打过场', () => {
  const gg = toTurn(1);
  assert.strictEqual(E.currentSeat(gg), 1, '应是 1 号的回合');
  page.me = 0;
  assert.strictEqual(page.showTurnCue(), false);
  assert.strictEqual(page.disp.turnCue, null);
});

test('同一回合不重复打过场', () => {
  const gg = toTurn(1);
  page.me = 1;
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
  page.me = 2;
  assert.strictEqual(page.showTurnCue(), false);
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

function scheduler(online) {
  const p = Object.create(page);
  p.game = E.createGame({playerCount:4, seed:9, firstBidder:0});
  p.me = 0;
  p.data = {online, clockLimit:30, isMyTurn:true};
  p.animOn = false;
  p.busy = false;
  p.replayed = 0;
  p.timers = [];
  p.resetDisp = () => { p.disp = mkDisp(); };
  p.resetDisp();
  p.later = (fn, ms) => {
    const id = {fn, ms};
    p.timers.push(id);
    return id;
  };
  p.render = () => {
    p.data.isMyTurn = E.currentSeat(p.game) === p.me;
    p.syncClock();
  };
  p.pumps = 0;
  p.pump = p.driveOnlineAI = () => { p.pumps++; p.render(); };
  return p;
}

test('跳过到港后恢复计时，过期回调不重复推进', () => {
  const p = scheduler(false);
  try {
    p.render();
    assert.ok(p.clockEnd);
    p.playEvents([{type:'ARRIVE', lane:0, goods:'jade', berth:'A'}]);
    assert.ok(p.busy && !p.clockEnd);
    const stale = p.timers.slice();
    p.skipAnimation();
    stale.forEach(t => t.fn());
    assert.ok(!p.busy && !p.playingEvents && p.clockEnd);
    assert.strictEqual(p.pumps, 1);
    assert.strictEqual(p.disp.banner, null);
  } finally { p.stopClock(); }
});

test('关闭动画普通竞价立即推进，不锁输入', () => {
  const p = scheduler(false);
  assert.strictEqual(p.commit({type:'BID', seat:0, amount:1}), true);
  assert.strictEqual(p.pumps, 1);
  assert.ok(!p.busy && !p.playingEvents);
});

test('联机精简横幅期间的新动作在跳过后继续重放', () => {
  const p = scheduler(true);
  p.me = 3;
  const rows = [0,1,2,3].map((seat,i)=>({seq:i+1, seat, action:i ? {type:'PASS_AUCTION'} : {type:'BID',amount:1}}));
  p.applyRemote(rows);
  assert.ok(p.busy && p.playingEvents);
  p.applyRemote([{seq:5,seat:0,action:{type:'SKIP_SHARE'}}]);
  assert.strictEqual(p.replayed, 4);
  p.skipAnimation();
  assert.strictEqual(p.replayed, 5);
  assert.strictEqual(p.pumps, 1);
  assert.ok(!p.busy && !p.playingEvents);
});

console.log('\n' + '='.repeat(50));
console.log(`通过 ${passed} 项，失败 ${failed} 项`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
