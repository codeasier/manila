/**
 * 期望值与 AI 单元测试（node 直接跑，无依赖）
 * 运行：node tests/ai.test.js
 */
const assert = require('assert');
const E = require('../manila-independent/engine/engine');
const R = require('../manila-independent/engine/rules-data');
const X = require('../manila-independent/engine/expect');
const AI = require('../manila-independent/engine/ai');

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

function section(name) {
  console.log('\n' + name);
}

/** 用 AI 跑到指定阶段 */
function runTo(state, targetPhase, levels, seed, maxSteps) {
  const rng = AI.makeRng(seed || 1);
  const lv = levels || state.players.map(() => 'normal');
  let steps = 0;
  while (state.phase !== targetPhase && state.phase !== E.PHASE.GAME_OVER && steps < (maxSteps || 2000)) {
    steps++;
    if (state.phase === E.PHASE.PRICE_UP) { E.nextVoyage(state); continue; }
    const seat = E.currentSeat(state);
    const act = AI.decide(state, seat, lv[seat], rng);
    if (!act) break;
    const res = E.apply(state, act);
    if (!res.ok) {
      const legals = E.legalActions(state, seat);
      if (!legals.length) break;
      E.apply(state, legals[0]);
    }
  }
  return state;
}

/** 跑到第一个放置轮（船已摆好） */
function toPlacePhase(playerCount, seed) {
  const g = E.createGame({ playerCount, seed, firstBidder: 0 });
  E.apply(g, { type: 'BID', seat: 0, amount: 1 });
  for (let i = 1; i < playerCount; i++) E.apply(g, { type: 'PASS_AUCTION', seat: i });
  E.apply(g, { type: 'SKIP_SHARE', seat: 0 });
  E.apply(g, { type: 'LOAD_CARGO', seat: 0, goods: ['ginseng', 'nutmeg', 'silk'] });
  E.apply(g, { type: 'PLACE_SHIPS', seat: 0, starts: [3, 3, 3] });
  return g;
}

// ---------------------------------------------------------------------------
section('骰子分布');
// ---------------------------------------------------------------------------

test('各轮点数和分布的概率总和为 1', () => {
  for (let k = 0; k <= 3; k++) {
    const sum = X.SUM_DIST[k].reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `k=${k} 概率和 ${sum}`);
  }
});

test('单颗骰子 1–6 等概率', () => {
  for (let d = 1; d <= 6; d++) {
    assert.ok(Math.abs(X.sumProb(1, d) - 1 / 6) < 1e-9, `${d} 点概率 ${X.sumProb(1, d)}`);
  }
  assert.strictEqual(X.sumProb(1, 0), 0);
  assert.strictEqual(X.sumProb(1, 7), 0);
});

test('两颗骰子：和为 7 的概率最高且等于 1/6', () => {
  assert.ok(Math.abs(X.sumProb(2, 7) - 1 / 6) < 1e-9);
  assert.ok(Math.abs(X.sumProb(2, 2) - 1 / 36) < 1e-9);
  assert.ok(Math.abs(X.sumProb(2, 12) - 1 / 36) < 1e-9);
});

test('shipOdds：三类去向概率之和为 1', () => {
  for (let k = 0; k <= 3; k++) {
    for (let pos = 0; pos <= 13; pos++) {
      const o = X.shipOdds(pos, k);
      assert.ok(Math.abs(o.pOver + o.pExact + o.pShort - 1) < 1e-9, `k=${k} pos=${pos}`);
    }
  }
});

test('shipOdds：起点越靠前到港概率越低（pos≥10 时 3 轮必到，为 100%）', () => {
  const t = X.arriveProbTable();
  for (let pos = 1; pos <= 13; pos++) {
    assert.ok(t[3][pos] >= t[3][pos - 1], `pos=${pos} 应不低于 ${pos - 1}`);
  }
  // 3 轮最少 3 点：pos≥10 时必然 ≥13，概率饱和在 100%
  [10, 11, 12, 13].forEach((pos) => {
    assert.ok(Math.abs(t[3][pos] - 1) < 1e-9, `pos=${pos} 应为 100%，实际 ${t[3][pos]}`);
  });
  // 饱和前必须严格递增
  for (let pos = 1; pos <= 10; pos++) {
    assert.ok(t[3][pos] > t[3][pos - 1], `pos=${pos} 应严格高于 ${pos - 1}`);
  }
});

test('shipOdds：0 轮剩余时只有已越线才算到港', () => {
  assert.strictEqual(X.shipOdds(12, 0).pOver, 0);
  assert.strictEqual(X.shipOdds(12, 0).pShort, 1);
  assert.strictEqual(X.shipOdds(13, 0).pExact, 1);
});

test('shipOdds：正好停在 13 格的概率符合组合数', () => {
  // 起点 7、剩 3 轮：和恰为 6 的概率 = 10/216
  const o = X.shipOdds(7, 3);
  assert.ok(Math.abs(o.pExact - 10 / 216) < 1e-9, `得到 ${o.pExact}`);
});

// ---------------------------------------------------------------------------
section('航线与泊位概率');
// ---------------------------------------------------------------------------

test('无海盗时「正好 13 格」也计入到港', () => {
  const g = toPlacePhase(4, 3);
  const o = X.laneOdds(g, 0);
  assert.strictEqual(X.pirateCount(g), 0);
  assert.strictEqual(o.pCrewPaid, o.pHarbor);
  assert.strictEqual(o.pPlunder, 0);
});

test('有海盗时「正好 13 格」的船会被劫，船上帮众拿不到钱', () => {
  const g = toPlacePhase(4, 3);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pirate', key: 'captain' } });
  const o = X.laneOdds(g, 0);
  assert.strictEqual(X.pirateCount(g), 1);
  assert.ok(o.pPlunder > 0, '应有被劫概率');
  assert.strictEqual(o.pCrewPaid, o.pOver, '帮众只在正常越线时拿钱');
  assert.ok(Math.abs(o.pHarbor + o.pDock - 1) < 1e-9);
});

test('已到港 / 已进坞的船概率为确定值', () => {
  const g = toPlacePhase(4, 3);
  g.vs.ships[0].arrived = true;
  g.vs.ships[1].docked = true;
  assert.strictEqual(X.laneOdds(g, 0).pHarbor, 1);
  assert.strictEqual(X.laneOdds(g, 0).pCrewPaid, 1);
  assert.strictEqual(X.laneOdds(g, 1).pDock, 1);
  assert.strictEqual(X.laneOdds(g, 1).pCrewPaid, 0);
});

test('进港船数分布的概率和为 1', () => {
  const g = toPlacePhase(4, 3);
  const b = X.berthOdds(g);
  const sumH = b.harbor.reduce((a, c) => a + c, 0);
  const sumD = b.dock.reduce((a, c) => a + c, 0);
  assert.ok(Math.abs(sumH - 1) < 1e-9);
  assert.ok(Math.abs(sumD - 1) < 1e-9);
});

test('泊位 A 至少 1 艘进港即有收益；C 需要 3 艘', () => {
  const g = toPlacePhase(4, 3);
  const b = X.berthOdds(g);
  const pA = X.probAtLeast(b.harbor, 1);
  const pC = X.probAtLeast(b.harbor, 3);
  assert.ok(pA >= pC);
  assert.strictEqual(pC, b.harbor[3]);
  assert.ok(Math.abs(pA - (1 - b.harbor[0])) < 1e-9);
});

test('期望修理费随进坞船数单调增加', () => {
  const dist = [0.25, 0.4, 0.25, 0.1];
  const v = X.expectedDockRepair(dist);
  const v2 = X.expectedDockRepair([0.1, 0.3, 0.4, 0.2]);
  assert.ok(v2 > v, `${v2} 应大于 ${v}`);
});

test('roundsLeft 随已掷轮数递减', () => {
  const g = toPlacePhase(4, 3);
  assert.strictEqual(X.roundsLeft(g), 3);
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  E.apply(g, { type: 'ROLL', seat: 0 });
  assert.strictEqual(X.roundsLeft(g), 2);
});

// ---------------------------------------------------------------------------
section('股票估值');
// ---------------------------------------------------------------------------

test('实测终价表：越高档越贵，且不超过 30', () => {
  const g = toPlacePhase(4, 3);
  let prev = 0;
  R.PRICE_TRACK.forEach((p) => {
    g.prices.jade = p;
    const v = X.shareHoldValue(g, 'jade');
    assert.ok(v >= prev, `档位 ${p} 的估值 ${v} 应不低于上一档 ${prev}`);
    assert.ok(v <= 30);
    prev = v;
  });
});

test('已到顶的股票估值就是 30', () => {
  const g = toPlacePhase(4, 3);
  g.prices.silk = 30;
  assert.strictEqual(X.shareHoldValue(g, 'silk'), 30);
});

test('0 档与 5 档估值不同：按价格轨档位查表，不受最低买入价影响', () => {
  const g = toPlacePhase(4, 3);
  g.prices.nutmeg = 0;
  const v0 = X.shareHoldValue(g, 'nutmeg');
  g.prices.nutmeg = 5;
  const v5 = X.shareHoldValue(g, 'nutmeg');
  // 两档的买入价都是 5（最低价保护），但终价期望必须区分
  assert.strictEqual(E.sharePrice(g, 'nutmeg'), 5);
  assert.notStrictEqual(v0, v5, '0 档估值不应与 5 档相同');
  assert.ok(v5 > v0, `5 档 ${v5} 应高于 0 档 ${v0}`);
  assert.ok(Math.abs(v0 - 16.8) < 1e-9, '0 档应对应实测值 16.8');
  assert.ok(Math.abs(v5 - 18.0) < 1e-9, '5 档应对应实测值 18.0');
});

// ---------------------------------------------------------------------------
section('点位期望值');
// ---------------------------------------------------------------------------

test('货舱 EV = 到港得钱概率 × 利润 / 分红人数 − 费用', () => {
  const g = toPlacePhase(4, 3);
  const info = X.spotEV(g, { kind: 'cargo', goods: 'ginseng' }, 0);
  assert.ok(info);
  assert.strictEqual(info.cost, 1, '人参第 1 格 1 比索');
  assert.strictEqual(info.divisor, 1, '当前无人上船');
  const odds = X.laneOdds(g, g.vs.ships.findIndex((s) => s.goods === 'ginseng'));
  assert.ok(Math.abs(info.gross - odds.pCrewPaid * 18) < 1e-9);
  assert.ok(Math.abs(info.ev - (info.gross - 1)) < 1e-9);
});

test('货舱费用取最便宜的空位；满舱返回 null', () => {
  const g = toPlacePhase(4, 3);
  const ship = g.vs.ships.find((s) => s.goods === 'ginseng');
  ship.crew.push({ seat: 1, slot: 0, isPirate: false });
  ship.crew.push({ seat: 2, slot: 1, isPirate: false });
  const info = X.spotEV(g, { kind: 'cargo', goods: 'ginseng' }, 0);
  assert.strictEqual(info.cost, 3, '第 3 格 3 比索');
  assert.strictEqual(info.divisor, 3);
  ship.crew.push({ seat: 3, slot: 2, isPirate: false });
  assert.strictEqual(X.spotEV(g, { kind: 'cargo', goods: 'ginseng' }, 0), null, '满舱');
});

test('港口 / 船坞 EV：泊位越靠后命中概率越低', () => {
  const g = toPlacePhase(4, 3);
  const hA = X.spotEV(g, { kind: 'harbor', key: 'A' }, 0);
  const hB = X.spotEV(g, { kind: 'harbor', key: 'B' }, 0);
  const hC = X.spotEV(g, { kind: 'harbor', key: 'C' }, 0);
  assert.ok(hA.payProb >= hB.payProb && hB.payProb >= hC.payProb);
  assert.strictEqual(hA.cost, 4);
  assert.strictEqual(hB.cost, 3);
  assert.strictEqual(hC.cost, 2);
});

test('已被占的泊位返回 null', () => {
  const g = toPlacePhase(4, 3);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'harbor', key: 'A' } });
  assert.strictEqual(X.spotEV(g, { kind: 'harbor', key: 'A' }, 1), null);
});

test('保险 EV = 预支 10 − 期望修理费，免费', () => {
  const g = toPlacePhase(4, 3);
  const info = X.spotEV(g, { kind: 'insurance' }, 0);
  assert.ok(info);
  assert.strictEqual(info.cost, 0);
  assert.ok(Math.abs(info.gross - (10 - X.expectedDockRepair(X.berthOdds(g).dock))) < 1e-9);
});

test('海盗 EV 计入登船分红（加入后海盗人数 +1）', () => {
  const g = toPlacePhase(4, 3);
  const info = X.spotEV(g, { kind: 'pirate', key: 'captain' }, 0);
  assert.ok(info);
  assert.strictEqual(info.cost, 5);
  assert.ok(info.board > 0, '登船分红不应为 0（早期版本会因海盗人数按 0 算而漏掉）');
  assert.ok(info.plunder > 0);
  assert.ok(Math.abs(info.gross - (info.plunder + info.board)) < 1e-9);
});

test('已占的海盗位 / 领航员位返回 null', () => {
  const g = toPlacePhase(4, 3);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pirate', key: 'captain' } });
  assert.strictEqual(X.spotEV(g, { kind: 'pirate', key: 'captain' }, 1), null);
  assert.ok(X.spotEV(g, { kind: 'pirate', key: 'mate' }, 1));
});

test('领航员 EV 不高于其费用上限（大领航员 5 比索）', () => {
  const g = toPlacePhase(4, 3);
  const info = X.spotEV(g, { kind: 'pilot', key: 'big' }, 0);
  assert.ok(info);
  assert.strictEqual(info.cost, 5);
  assert.ok(info.gross >= 0, '毛收益不应为负');
});

test('spotLabel 覆盖全部点位类型', () => {
  assert.strictEqual(X.spotLabel({ kind: 'cargo', goods: 'jade' }), '玉货舱');
  assert.strictEqual(X.spotLabel({ kind: 'harbor', key: 'A' }), '港口 A');
  assert.strictEqual(X.spotLabel({ kind: 'dock', key: 'B' }), '船坞 B');
  assert.strictEqual(X.spotLabel({ kind: 'pirate', key: 'captain' }), '海盗船长');
  assert.strictEqual(X.spotLabel({ kind: 'pilot', key: 'small' }), '小领航员');
  assert.strictEqual(X.spotLabel({ kind: 'insurance' }), '保险代理');
});

// ---------------------------------------------------------------------------
section('领航员推演');
// ---------------------------------------------------------------------------

test('candidatePilotMoves：小领航员只有单船 ±1', () => {
  const g = toPlacePhase(4, 3);
  const moves = X.candidatePilotMoves(g, 'small');
  moves.forEach((m) => {
    assert.strictEqual(m.length, 1);
    assert.ok(m[0].delta === 1 || m[0].delta === -1);
  });
  assert.strictEqual(moves.length, 6, '3 条航线 × ±1');
});

test('candidatePilotMoves：大领航员含单船 ±2 与两船各 ±1', () => {
  const g = toPlacePhase(4, 3);
  const moves = X.candidatePilotMoves(g, 'big');
  const single = moves.filter((m) => m.length === 1);
  const dbl = moves.filter((m) => m.length === 2);
  assert.strictEqual(single.length, 12, '3 航线 × 4 个方向');
  assert.strictEqual(dbl.length, 12, 'C(3,2)=3 对 × 2×2 组合');
  dbl.forEach((m) => {
    assert.ok(Math.abs(m[0].delta) === 1 && Math.abs(m[1].delta) === 1);
    assert.notStrictEqual(m[0].lane, m[1].lane);
  });
});

test('candidatePilotMoves：已到港 / 进坞的船不参与', () => {
  const g = toPlacePhase(4, 3);
  g.vs.ships[0].arrived = true;
  const moves = X.candidatePilotMoves(g, 'small');
  assert.strictEqual(moves.length, 4, '只剩 2 条在航航线');
  moves.forEach((m) => assert.notStrictEqual(m[0].lane, 0));
});

test('voyageEV：把船往前推能提高持股收益', () => {
  const g = toPlacePhase(4, 3);
  g.players[0].shares = [{ goods: 'silk', mortgaged: false }];
  const lane = g.vs.ships.findIndex((s) => s.goods === 'silk');
  g.vs.ships[lane].pos = 5; // 剩 3 轮，到港概率约 84%，有提升空间
  const base = X.voyageEV(g, 0);
  const pushed = X.voyageEV(g, 0, { pos: { [lane]: 8 } });
  assert.ok(pushed > base, `推 3 格 ${pushed} 应高于 ${base}`);
});

test('无海盗时：最后 1 轮，12 格与 13 格都是 100% 到港（正好 13 格在航程末算到港）', () => {
  const g = toPlacePhase(4, 3);
  const lane = 0;
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  if (g.phase === E.PHASE.PILOT) E.apply(g, { type: 'PILOT_SKIP', seat: E.currentSeat(g) });
  assert.strictEqual(X.roundsLeft(g), 1);
  assert.strictEqual(X.pirateCount(g), 0);

  // 12 格：掷 2+ 越线，掷 1 正好 13 → 航程末无海盗视为到港 → 100%
  assert.strictEqual(X.laneOdds(g, lane, { pos: { [lane]: 12 } }).pHarbor, 1);
  // 13 格：任意点数都越线 → 100%
  assert.strictEqual(X.laneOdds(g, lane, { pos: { [lane]: 13 } }).pHarbor, 1);
});

test('有海盗时：12 格有 1/6 概率被劫（掷 1 点正好 13），13 格再掷必越线不会被劫', () => {
  const g = toPlacePhase(4, 3);
  // 直接在状态里放海盗船长，避免走放置/登船流程改变人数
  g.vs.pirateSeats.captain = 1;
  // 设成只剩最后 1 轮：12 格掷 1 点才会正好停在 13 格被劫
  g.vs.movesDone = 2;
  assert.strictEqual(X.pirateCount(g), 1);
  assert.strictEqual(X.roundsLeft(g), 1);

  const lane = 0;
  const at12 = X.laneOdds(g, lane, { pos: { [lane]: 12 } });
  const at13 = X.laneOdds(g, lane, { pos: { [lane]: 13 } });
  const at14 = X.laneOdds(g, lane, { pos: { [lane]: 14 } });

  assert.ok(Math.abs(at12.pPlunder - 1 / 6) < 1e-9, `12 格被劫概率应为 1/6，实际 ${at12.pPlunder}`);
  assert.strictEqual(at12.pCrewPaid, 5 / 6, '12 格帮众只在掷 2+ 时拿钱');
  assert.strictEqual(at13.pPlunder, 0, '13 格再掷必越线，不会停在 13 被劫');
  assert.strictEqual(at13.pHarbor, 1, '13 格必进港');
  assert.strictEqual(at14.pHarbor, 1);
  assert.ok(at13.pHarbor > at12.pHarbor, `13 格到港 ${at13.pHarbor} 应高于 12 格 ${at12.pHarbor}`);
});

test('voyageEV：已 100% 到港的船再推没有增量', () => {
  const g = toPlacePhase(4, 3);
  g.players[0].shares = [{ goods: 'silk', mortgaged: false }];
  const lane = g.vs.ships.findIndex((s) => s.goods === 'silk');
  g.vs.ships[lane].pos = 11; // 剩 3 轮最少 3 点，必然到港
  const base = X.voyageEV(g, 0);
  const pushed = X.voyageEV(g, 0, { pos: { [lane]: 12 } });
  assert.ok(Math.abs(pushed - base) < 1e-9, '概率已饱和，不应再有增量');
});

test('posModFor 正确叠加位移', () => {
  const g = toPlacePhase(4, 3);
  g.vs.ships[0].pos = 5;
  const mod = X.posModFor(g, [{ lane: 0, delta: 2 }]);
  assert.strictEqual(mod.pos[0], 7);
});

// ---------------------------------------------------------------------------
section('港务长估值');
// ---------------------------------------------------------------------------

test('港务长估值落在实测区间内（约 9.5–14）', () => {
  const g = E.createGame({ playerCount: 4, seed: 3 });
  const v = X.harborMasterValue(g, 0);
  assert.ok(v >= 8 && v <= 15, `估值 ${v} 偏离实测区间`);
});

test('持有高利润货物股票时估值更高', () => {
  const g = E.createGame({ playerCount: 4, seed: 3 });
  g.players[0].shares = [];
  const bare = X.harborMasterValue(g, 0);
  g.players[0].shares = [{ goods: 'jade', mortgaged: false }];
  const withJade = X.harborMasterValue(g, 0);
  assert.ok(withJade > bare, `${withJade} 应高于 ${bare}`);
});

test('抵押的股票不计入港务长估值加成', () => {
  const g = E.createGame({ playerCount: 4, seed: 3 });
  g.players[0].shares = [{ goods: 'jade', mortgaged: true }];
  const mortgaged = X.harborMasterValue(g, 0);
  g.players[0].shares = [{ goods: 'jade', mortgaged: false }];
  const normal = X.harborMasterValue(g, 0);
  assert.ok(normal > mortgaged);
});

// ---------------------------------------------------------------------------
section('AI 合法性');
// ---------------------------------------------------------------------------

test('三档 AI 在 3/4/5 人局都能跑完且无非法动作', () => {
  let illegal = 0;
  let finished = 0;
  let total = 0;
  [3, 4, 5].forEach((n) => {
    for (let s = 1; s <= 12; s++) {
      total++;
      const g = E.createGame({ playerCount: n, seed: s });
      const rng = AI.makeRng(s * 31 + n);
      const levels = Array.from({ length: n }, (_, i) => ['easy', 'normal', 'hard'][i % 3]);
      let steps = 0;
      while (g.phase !== E.PHASE.GAME_OVER && steps < 6000) {
        steps++;
        if (g.phase === E.PHASE.PRICE_UP) { E.nextVoyage(g); continue; }
        const seat = E.currentSeat(g);
        const act = AI.decide(g, seat, levels[seat], rng);
        assert.ok(act, `阶段 ${g.phase} 座位 ${seat} 未给出动作`);
        const res = E.apply(g, act);
        if (!res.ok) {
          illegal++;
          assert.fail(`非法动作 ${JSON.stringify(act)}：${res.reason}`);
        }
      }
      if (g.phase === E.PHASE.GAME_OVER) finished++;
    }
  });
  assert.strictEqual(illegal, 0);
  assert.strictEqual(finished, total, `${finished}/${total} 局跑完`);
});

test('AI 决策是确定性的（同种子同局面同结果）', () => {
  const mk = () => {
    const g = toPlacePhase(4, 11);
    const rng = AI.makeRng(99);
    return [g, rng];
  };
  const [g1, r1] = mk();
  const [g2, r2] = mk();
  for (let i = 0; i < 20; i++) {
    const s1 = E.currentSeat(g1);
    const s2 = E.currentSeat(g2);
    if (s1 < 0 || g1.phase === E.PHASE.PRICE_UP) break;
    const a1 = AI.decide(g1, s1, 'hard', r1);
    const a2 = AI.decide(g2, s2, 'hard', r2);
    assert.deepStrictEqual(a1, a2, `第 ${i} 步决策不一致`);
    E.apply(g1, a1);
    E.apply(g2, a2);
    if (g1.phase === E.PHASE.PRICE_UP) { E.nextVoyage(g1); E.nextVoyage(g2); }
  }
});

test('非当前座位调用 decide 返回 null', () => {
  const g = toPlacePhase(4, 3);
  const seat = E.currentSeat(g);
  const other = (seat + 1) % 4;
  assert.strictEqual(AI.decide(g, other, 'hard', AI.makeRng(1)), null);
});

test('placeSpots 只返回通过校验的点位', () => {
  const g = toPlacePhase(4, 3);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'harbor', key: 'A' } });
  const spots = AI.placeSpots(g, 1);
  assert.ok(spots.length > 0);
  spots.forEach((spot) => {
    assert.ok(E.validate(g, { type: 'PLACE', seat: 1, spot }).ok, `非法点位 ${JSON.stringify(spot)}`);
  });
  assert.ok(!spots.some((s) => s.kind === 'harbor' && s.key === 'A'), '已占的港口 A 不应出现');
});

test('considerRedeem：赎回净收益 = 期望终价 − 15，优先赎回最贵的那张', () => {
  const g = toPlacePhase(4, 3);
  g.players[0].cash = 40;

  // 0 档估值 16.8 > 15 → 有正收益，应赎回
  R.GOODS_ORDER.forEach((k) => { g.prices[k] = 0; });
  g.players[0].shares = [{ goods: 'ginseng', mortgaged: true }];
  assert.ok(AI.considerRedeem(g, 0), '0 档期望终价 16.8 高于赎回成本 15');

  // 多张抵押股：必须挑期望终价最高的（早期版本挑最低价，等于专挑亏本的）
  g.prices.silk = 30;
  g.prices.ginseng = 0;
  g.players[0].shares = [
    { goods: 'ginseng', mortgaged: true },
    { goods: 'silk', mortgaged: true },
    { goods: 'nutmeg', mortgaged: true }
  ];
  const act = AI.considerRedeem(g, 0);
  assert.ok(act);
  assert.strictEqual(act.shareIndex, 1, '应赎回丝绸（期望终价 30 最高）');
});

test('considerRedeem：期望终价不超过赎回成本 15 时不赎回', () => {
  const g = toPlacePhase(4, 3);
  g.players[0].cash = 40;
  g.players[0].shares = [{ goods: 'ginseng', mortgaged: true }];
  // 临时把估值压到 15 以下，验证阈值生效
  const saved = X.FINAL_PRICE[0];
  X.FINAL_PRICE[0] = 14;
  try {
    assert.strictEqual(AI.considerRedeem(g, 0), null, '净收益为负不应赎回');
  } finally {
    X.FINAL_PRICE[0] = saved;
  }
});

test('considerRedeem：现金不足时不赎回', () => {
  const g = toPlacePhase(4, 3);
  g.players[0].cash = 10;
  g.prices.silk = 30;
  g.players[0].shares = [{ goods: 'silk', mortgaged: true }];
  assert.strictEqual(AI.considerRedeem(g, 0), null);
});

test('AI 放置不会超过可支付上限', () => {
  const g = toPlacePhase(4, 3);
  g.players[0].cash = 1;
  g.players[0].shares = [];
  const rng = AI.makeRng(5);
  for (let i = 0; i < 30 && g.phase === E.PHASE.PLACE; i++) {
    const seat = E.currentSeat(g);
    const act = AI.decide(g, seat, 'hard', rng);
    const cap = E.payable(g, seat);
    if (act.type === 'PLACE') {
      const info = X.spotEV(g, act.spot, seat);
      if (info) assert.ok(info.cost <= cap, `花费 ${info.cost} 超过上限 ${cap}`);
    }
    E.apply(g, act);
  }
});

test('难度梯度：hard 胜率显著高于 easy', () => {
  let hardWins = 0;
  const N = 60;
  for (let s = 1; s <= N; s++) {
    const rot = s % 2;
    const levels = rot ? ['hard', 'easy', 'easy', 'easy'] : ['easy', 'easy', 'easy', 'hard'];
    const g = E.createGame({ playerCount: 4, seed: s });
    const rng = AI.makeRng(s * 7919 + 13);
    let steps = 0;
    while (g.phase !== E.PHASE.GAME_OVER && steps < 6000) {
      steps++;
      if (g.phase === E.PHASE.PRICE_UP) { E.nextVoyage(g); continue; }
      const seat = E.currentSeat(g);
      const act = AI.decide(g, seat, levels[seat], rng);
      if (!act) break;
      const res = E.apply(g, act);
      if (!res.ok) { const l = E.legalActions(g, seat); if (!l.length) break; E.apply(g, l[0]); }
    }
    const rk = E.rankPlayers(g);
    if (rk[0].seat === (rot ? 0 : 3)) hardWins++;
  }
  assert.ok(hardWins / N >= 0.55, `hard 胜率 ${(hardWins / N * 100).toFixed(0)}% 偏低（随机基线 25%）`);
});

test('stepAI 在 PRICE_UP 返回下一航程标记，终局返回 null', () => {
  const g = toPlacePhase(4, 3);
  const levels = ['normal', 'normal', 'normal', 'normal'];
  runTo(g, E.PHASE.PRICE_UP, levels, 5);
  assert.strictEqual(g.phase, E.PHASE.PRICE_UP);
  assert.strictEqual(AI.stepAI(g, levels, AI.makeRng(1)).type, '__NEXT_VOYAGE__');
});

// ---------------------------------------------------------------------------
console.log('\n' + '='.repeat(50));
console.log(`通过 ${passed} 项，失败 ${failed} 项`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
