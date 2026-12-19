/**
 * 联机回合计时与托管的客户端行为
 *
 * 核心约定（改代码时不要破坏）：
 *   1. 服务端算出的 remaining 是唯一可信的剩余秒数，本机时钟只用来催
 *   2. 只有 remaining 归 0 才提交 TIMEOUT；「离线」只用于显示
 *   3. 托管席位（auto[seat]）走 AI 驱动，不提交 TIMEOUT
 *   4. 同一步只提交一次，避免多端重复写日志
 */

const assert = require('node:assert/strict');
const E = require('../manila-independent/engine/engine');

let page;
global.Page = (p) => { page = p; };
global.wx = { showToast: () => {} };
require('../manila-independent/pages/game/game');

function client(opts) {
  const o = opts || {};
  const c = {
    dead: false,
    backgrounded: false,
    humanCount: o.humans || 2,
    me: 0,
    replayed: 0,
    seed: 71,
    roomId: 9,
    data: { online: true, clockLimit: 30, clockLeft: 30, meAuto: false },
    game: E.createGame({ playerCount: 3, seed: 71, names: ['A', 'B', 'C'] }),
    submits: [],
    driven: 0
  };
  c.setData = (patch, cb) => { Object.assign(c.data, patch); if (cb) cb(); };
  c.stopClock = () => { c.stopped = (c.stopped || 0) + 1; };
  c.syncClock = () => { c.synced = (c.synced || 0) + 1; };
  c.driveOnlineAI = () => { c.driven++; };
  c.net = {
    submit: (seat, action) => { c.submits.push({ seat, action }); return Promise.resolve({ ok: true }); },
    refresh: () => Promise.resolve(),
    pulseNow: () => { c.pulsed = (c.pulsed || 0) + 1; }
  };
  c.buildTurnClock = page.buildTurnClock;
  return c;
}

let n = 0;
let failed = 0;
function ok(name, fn) {
  try {
    fn();
    n++;
    console.log('  ✓ ' + name);
  } catch (e) {
    failed++;
    console.error('  ✗ ' + name, e);
    process.exitCode = 1;
  }
}

console.log('联机计时与托管');

// 当前回合座位：引擎开局后是港务长先动
const cur = (c) => E.currentSeat(c.game);

ok('在线且未到点：不提交任何动作', () => {
  const c = client();
  const seat = cur(c);
  page.onPresence.call(c, { away: {}, auto: {}, remaining: 25 }, seat);
  assert.equal(c.submits.length, 0);
  assert.equal(c.data.awayHint, '');
});

ok('到点（remaining=0）提交一条 TIMEOUT', () => {
  const c = client();
  const seat = cur(c);
  page.onPresence.call(c, { away: {}, auto: {}, remaining: 0 }, seat);
  assert.equal(c.submits.length, 1);
  assert.deepEqual(c.submits[0], { seat, action: { type: 'TIMEOUT' } });
});

ok('同一步不重复提交（多端同时到点只写一条）', () => {
  const c = client();
  const seat = cur(c);
  page.onPresence.call(c, { away: {}, auto: {}, remaining: 0 }, seat);
  page.onPresence.call(c, { away: {}, auto: {}, remaining: 0 }, seat);
  page.onPresence.call(c, { away: {}, auto: {}, remaining: 0 }, seat);
  assert.equal(c.submits.length, 1);
});

ok('日志推进后允许再次代走', () => {
  const c = client();
  const seat = cur(c);
  page.onPresence.call(c, { away: {}, auto: {}, remaining: 0 }, seat);
  c.replayed++;
  page.onPresence.call(c, { away: {}, auto: {}, remaining: 0 }, seat);
  assert.equal(c.submits.length, 2);
});

ok('只是「离线」但还没到点：不提交（离线只是显示状态）', () => {
  const c = client();
  const seat = cur(c);
  page.onPresence.call(c, { away: { [seat]: true }, auto: {}, remaining: 25 }, seat);
  assert.equal(c.submits.length, 0, '失联 25 秒不等于该代走');
  assert.match(c.data.awayHint, /25秒后代走/);
});

ok('托管席位走 AI 驱动，不提交 TIMEOUT', () => {
  const c = client();
  const seat = cur(c);
  page.onPresence.call(c, { away: {}, auto: { [seat]: true }, remaining: 0 }, seat);
  assert.equal(c.submits.length, 0, '托管动作由 driveOnlineAI 提交普通动作');
  assert.equal(c.driven, 1);
  assert.match(c.data.awayHint, /已托管/);
});

ok('心跳座位与引擎当前座位不一致：不提交', () => {
  const c = client();
  const seat = cur(c);
  const other = (seat + 1) % 3;
  c.me = other;
  page.onPresence.call(c, { away: {}, auto: {}, remaining: 0 }, (seat + 2) % 3);
  assert.equal(c.submits.length, 0, '回合座位与引擎当前座位不一致时不动作');
});

ok('remaining 不是数字（服务端没给）时不动手', () => {
  const c = client();
  const seat = cur(c);
  page.onPresence.call(c, { away: {}, auto: {}, remaining: null }, seat);
  assert.equal(c.submits.length, 0);
});

ok('心跳失败（info=null）不覆盖已知状态', () => {
  const c = client();
  const seat = cur(c);
  page.onPresence.call(c, { away: {}, auto: { [seat]: true }, remaining: 5 }, seat);
  const before = JSON.stringify(c.data.away);
  page.onPresence.call(c, null, seat);
  assert.equal(JSON.stringify(c.data.away), before, '断网不能把托管状态冲成空');
  assert.equal(c.data.meAuto, true, '托管标记不能因一次心跳失败丢失');
});

ok('服务端秒数会校准我的倒计时', () => {
  const c = client();
  const seat = cur(c);
  c.me = seat;
  page.onPresence.call(c, { away: {}, auto: {}, remaining: 7 }, seat);
  assert.equal(c.data.clockLeft, 7);
  assert.deepEqual(c.data.turnClock, { text: '剩 7 秒', cls: 'is-urgent', live: true });
  assert.ok(c.synced > 0, '校准后应重新起表');
});

ok('我已托管：本地不再起表', () => {
  const c = client();
  const seat = cur(c);
  c.me = seat;
  page.onPresence.call(c, { away: {}, auto: { [seat]: true }, remaining: 0 }, seat);
  assert.equal(c.data.meAuto, true);
  assert.equal(c.data.turnClock.text, '');
  assert.equal(c.synced || 0, 0);
  assert.equal(c.submits.length, 0);
});

ok('真实起表：心跳校时不重复震动，转托管后停止已有计时器', () => {
  const c = client();
  c.data.isMyTurn = true;
  c.stopClock = page.stopClock;
  c.syncClock = page.syncClock;
  c.clockExpired = page.clockExpired;
  const buzzes = [];
  c.buzz = level => buzzes.push(level);
  try {
    for (const remaining of [10, 9, 5, 5, 3]) {
      page.onPresence.call(c, { remaining }, cur(c));
      assert.ok(c.clockTimer);
      assert.equal(c.data.turnClock.text, `剩 ${remaining} 秒`);
    }
    assert.deepEqual(buzzes, ['light', 'medium', 'heavy']);
    page.onPresence.call(c, { remaining: 2, auto: { [c.me]: true } }, cur(c));
    assert.equal(c.data.turnClock.text, '');
    assert.equal(c.driven, 1);
    assert.equal(c.clockEnd, 0, '托管后旧计时器不应继续运行');
    assert.equal(c.clockTimer, null);
  } finally {
    c.stopClock();
  }
});

ok('我的回合超时后，本地计时归 0 只催心跳、不自行代打', () => {
  const c = client();
  const seat = cur(c);
  c.me = seat;
  c.data.isMyTurn = true;
  c.data.clockMode = 1;
  c.clocks = 0;
  c.commit = () => { c.clocks++; return true; };
  c.stopClock = () => {};
  c.syncClock = () => {};
  page.clockExpired.call(c);
  assert.equal(c.submits.length, 0, '联机不本地代打');
  assert.equal(c.clocks, 0, '未经服务端判定不得提交落子');
  assert.equal(c.pulsed, 1, '应当立刻催一次心跳问服务端');
});

console.log('\n' + '='.repeat(50));
console.log(`通过 ${n} 项，失败 ${failed} 项`);
console.log('='.repeat(50));
