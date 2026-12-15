/**
 * 联机对战测试（纯逻辑，不需要云服务）
 *
 * 覆盖三件事：
 *   1. 动作日志重放是确定性的：同种子 + 同动作序列 → 状态逐字节一致；
 *   2. 乱序 / 重复 / 非法动作下各端仍然收敛（这是联机不出分叉的保证）；
 *   3. 玩家对战不显示到港概率与预估收益（人机对战保持不变）。
 */

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'manila-independent');
const E = require(path.join(ROOT, 'engine/engine'));
const AI = require(path.join(ROOT, 'engine/ai'));
const X = require(path.join(ROOT, 'engine/expect'));
const R = require(path.join(ROOT, 'engine/rules-data'));

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ✓ ' + name);
  } catch (e) {
    failed += 1;
    console.log('  ✗ ' + name);
    console.log('    ' + (e && e.message));
  }
}

/** 用 AI 打完整局，产出「动作日志」 */
function playAndRecord(seed, playerCount) {
  const g = E.createGame({ playerCount, seed, names: ['A', 'B', 'C', 'D', 'E'].slice(0, playerCount) });
  const log = [];
  let guard = 0;
  while (g.phase !== E.PHASE.GAME_OVER && guard++ < 6000) {
    if (g.phase === E.PHASE.PRICE_UP) {
      log.push({ type: 'NEXT_VOYAGE' });
      E.nextVoyage(g);
      continue;
    }
    const seat = E.currentSeat(g);
    if (seat < 0) break;
    const act = AI.decide(g, seat, 'normal', AI.makeRng(seat * 31 + guard));
    if (!act) break;
    const res = E.apply(g, act);
    if (!res.ok) break;
    log.push(act);
  }
  return { log, final: JSON.stringify(g) };
}

/** 按日志重放，返回最终状态 */
function replay(seed, playerCount, log) {
  const g = E.createGame({ playerCount, seed, names: ['A', 'B', 'C', 'D', 'E'].slice(0, playerCount) });
  let applied = 0;
  let skipped = 0;
  log.forEach((act) => {
    if (act.type === 'NEXT_VOYAGE') {
      // ⚠️ 只有真的推进了才算接受：终局后重放 NEXT_VOYAGE 会被拒（nextVoyage 抛错）
      if (g.phase === E.PHASE.PRICE_UP) {
        E.nextVoyage(g);
        applied += 1;
      } else {
        skipped += 1;
      }
      return;
    }
    const res = E.apply(g, act);
    if (res.ok) applied += 1;
    else skipped += 1;
  });
  return { state: g, final: JSON.stringify(g), applied, skipped };
}

console.log('\n联机对战');

test('动作日志重放：同种子 + 同日志 → 状态逐字节一致', () => {
  const rec = playAndRecord(20261212, 4);
  assert.ok(rec.log.length > 50, '一局应产出足够多的动作，实际 ' + rec.log.length);
  const r = replay(20261212, 4, rec.log);
  assert.strictEqual(r.final, rec.final, '重放后的状态应与原局完全一致');
  assert.strictEqual(r.skipped, 0, '正常日志不应有被跳过的动作');
});

test('动作日志重放：3 人局与 5 人局同样确定', () => {
  [3, 5].forEach((n) => {
    const rec = playAndRecord(77, n);
    const r = replay(77, n, rec.log);
    assert.strictEqual(r.final, rec.final, n + ' 人局重放应一致');
  });
});

test('不同种子 → 不同牌局（种子确实决定发牌与骰子）', () => {
  const a = playAndRecord(111, 4);
  const b = playAndRecord(222, 4);
  assert.notStrictEqual(a.final, b.final, '不同种子应产出不同状态');
});

test('非法动作被跳过：所有客户端跳过同一条，状态仍收敛', () => {
  const rec = playAndRecord(555, 4);
  // 在日志中间插入一条注定非法的动作（座位越界）
  const polluted = rec.log.slice();
  polluted.splice(10, 0, { type: 'PLACE', seat: 99, spot: { kind: 'insurance' } });
  const r = replay(555, 4, polluted);
  assert.strictEqual(r.skipped, 1, '应恰好跳过 1 条非法动作');
  assert.strictEqual(r.final, rec.final, '跳过非法动作后应与原局一致');
});

test('重复动作被跳过：同一批日志重放两次，第二次全部非法', () => {
  const rec = playAndRecord(888, 4);
  const doubled = rec.log.concat(rec.log);
  const r = replay(888, 4, doubled);
  assert.strictEqual(r.final, rec.final, '重复日志不应改变最终状态');
  assert.ok(r.skipped >= rec.log.length, '第二次重放的动作应全部被拒');
});

test('乱序到达：各端按 seq 排序后重放，结果一致', () => {
  const rec = playAndRecord(999, 4);
  // 模拟网络乱序：把日志打乱后再按 seq（数组下标）还原
  const tagged = rec.log.map((a, i) => ({ seq: i + 1, action: a }));
  const shuffled = tagged.slice().sort(() => Math.random() - 0.5);
  const restored = shuffled.slice().sort((a, b) => a.seq - b.seq).map((x) => x.action);
  const r = replay(999, 4, restored);
  assert.strictEqual(r.final, rec.final, '按 seq 排序后重放应与原局一致');
});

test('视角隔离：viewOf 只给本人股票明细', () => {
  const g = E.createGame({ playerCount: 4, seed: 42, names: ['A', 'B', 'C', 'D'] });
  const v1 = E.viewOf(g, 1);
  const me = v1.players.find((p) => p.seat === 1);
  const other = v1.players.find((p) => p.seat === 0);
  assert.ok(Array.isArray(me.shares), '本人应能看到自己的股票明细');
  assert.strictEqual(other.shares, undefined, '别人的股票明细不应出现在视图里');
  assert.strictEqual(typeof other.shareCount, 'number', '别人的股票只给张数');
  assert.strictEqual(me.shares.length, me.shareCount, '本人的张数与明细一致');
});

// ---------------------------------------------------------------------------
// 玩家对战：隐藏概率与预估收益
// ---------------------------------------------------------------------------

const V = require(path.join(ROOT, 'pages/game/board-view'));

/** 造一个「轮到我放置」的上下文 */
function placingCtx(opts) {
  const g = E.createGame({ playerCount: 4, seed: 7, names: ['A', 'B', 'C', 'D'] });
  const me = opts.me || 0;
  // ⚠️ 必须推进到「放置阶段且轮到 me」为止 —— 否则所有点位对 me 都是
  // 「还没轮到你」，legal=false，EV 恒为空，测试就测不到目标。
  let guard = 0;
  while (guard++ < 400) {
    if (g.phase === E.PHASE.PRICE_UP) { E.nextVoyage(g); continue; }
    if (g.phase === E.PHASE.PLACE && E.currentSeat(g) === me) break;
    const seat = E.currentSeat(g);
    if (seat < 0) break;
    const act = AI.decide(g, seat, 'normal', AI.makeRng(seat + guard));
    if (!act) break;
    if (!E.apply(g, act).ok) break;
  }
  assert.strictEqual(g.phase, E.PHASE.PLACE, '应停在放置阶段');
  assert.strictEqual(E.currentSeat(g), me, '应轮到 me 行动');
  const turnSeat = E.currentSeat(g);
  const disp = {
    shipPos: [0, 1, 2].map((i) => (g.vs.ships[i] ? g.vs.ships[i].pos : 0)),
    dice: g.vs.dice ? g.vs.dice.slice() : [null, null, null],
    rolling: false,
    diceStage: false,
    hop: [false, false, false],
    wake: [false, false, false],
    shake: [false, false, false],
    bump: [false, false, false],
    tilt: [false, false, false],
    newSlots: {},
    floats: [],
    ripples: [],
    banner: null,
    seatFlash: {},
    cashFlash: false,
    priceFlash: {},
    seq: 0
  };
  return {
    game: g,
    view: E.viewOf(g, me),
    disp,
    me,
    turnSeat,
    isMyTurn: true,
    placing: true,
    finished: false,
    activeLane: -1,
    showEV: true,
    hideEV: !!opts.online,
    hideOdds: !!opts.online,
    settleHidden: true,
    rankingHidden: true
  };
}

test('玩家对战：船尾胶囊只显示货物利润，不带到港概率', () => {
  const ctx = placingCtx({ online: true });
  const board = V.buildBoard(ctx);
  board.lanes.filter(Boolean).forEach((lane) => {
    assert.strictEqual(lane.pHarbor, null, '玩家对战不应给出到港概率');
    assert.strictEqual(lane.pPlunder, null, '玩家对战不应给出被劫概率');
    assert.ok(!/%/.test(lane.tagText), '船尾胶囊不应出现百分号：' + lane.tagText);
  });
});

test('玩家对战：各点位不显示预估收益 EV', () => {
  const ctx = placingCtx({ online: true });
  const board = V.buildBoard(ctx);
  const all = []
    .concat(board.lanes.filter(Boolean))
    .concat(board.harbor, board.dock, board.pirate, board.pilot)
    .concat([board.insurance]);
  all.forEach((it) => {
    assert.strictEqual(it.ev, '', '玩家对战不应给出 EV：' + JSON.stringify(it.key || it.goods || it.lane));
  });
});

test('玩家对战：费用照常显示（舱位费/泊位费是基础信息）', () => {
  const ctx = placingCtx({ online: true });
  const board = V.buildBoard(ctx);
  board.harbor.forEach((b) => {
    assert.ok(typeof b.cost === 'number', '泊位费用必须显示');
  });
});

test('人机对战：概率与 EV 保持显示（不受联机改动影响）', () => {
  const ctx = placingCtx({ online: false });
  const board = V.buildBoard(ctx);
  const lanes = board.lanes.filter(Boolean);
  assert.ok(lanes.length > 0, '应有航道');
  lanes.forEach((lane) => {
    assert.strictEqual(typeof lane.pHarbor, 'number', '人机对战应显示到港概率');
    assert.ok(/%/.test(lane.tagText), '船尾胶囊应带概率：' + lane.tagText);
  });
  const withEv = [].concat(board.harbor, board.dock).filter((b) => b.legal && b.ev);
  assert.ok(withEv.length > 0, '人机对战应至少有一个点位显示 EV');
});

test('人机对战：关掉「收益估算」后 EV 消失但费用还在', () => {
  const ctx = placingCtx({ online: false });
  ctx.showEV = false;
  const board = V.buildBoard(ctx);
  [].concat(board.harbor, board.dock).forEach((b) => {
    assert.strictEqual(b.ev, '', '关掉开关后不应显示 EV');
    assert.ok(typeof b.cost === 'number', '费用仍要显示');
  });
});

test('视角：buildBoard 用 ctx.me 判定「我」', () => {
  const ctx = placingCtx({ online: true, me: 2 });
  const board = V.buildBoard(ctx);
  const mine = board.seats.filter((s) => s.isMe);
  assert.strictEqual(mine.length, 1, '应恰好有一个「我」');
  assert.strictEqual(mine[0].seat, 2, '「我」应是座位 2');
  const mine2 = V.buildMine(ctx);
  assert.strictEqual(mine2.myColor, V.SEAT_COLORS[2], '资产区色条应跟我的座位走');
  assert.strictEqual(mine2.myWealth, E.wealthOf(ctx.game, 2), '财富应是座位 2 的');
});

console.log('\n==================================================');
console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
console.log('==================================================');
if (failed > 0) process.exit(1);
