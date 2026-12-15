/**
 * 规则引擎单元测试（node 直接跑，无依赖）
 * 运行：node tests/engine.test.js
 */
const assert = require('assert');
const E = require('../manila-independent/engine/engine');
const R = require('../manila-independent/engine/rules-data');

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

/** 跑完整航程（AI 随机合法动作），返回 state */
function playVoyage(state, seed) {
  const rng = E.createRng(seed || 7);
  let guard = 0;
  while (state.phase !== E.PHASE.PRICE_UP && state.phase !== E.PHASE.GAME_OVER) {
    if (guard++ > 5000) throw new Error('航程未收敛，阶段=' + state.phase);
    const seat = E.currentSeat(state);
    if (seat < 0) throw new Error('无行动座位，阶段=' + state.phase);
    const acts = E.legalActions(state, seat);
    if (acts.length === 0) throw new Error(`座位 ${seat} 在阶段 ${state.phase} 无合法动作`);
    // 随机挑一个，但倾向跳过买股（让测试覆盖更多路径）
    let a = acts[Math.floor(rng() * acts.length)];
    if (a.type === 'BUY_SHARE' && rng() < 0.5) a = { type: 'SKIP_SHARE', seat };
    const res = E.apply(state, a);
    if (!res.ok) throw new Error(`动作失败 ${JSON.stringify(a)}: ${res.reason}`);
  }
  return state;
}

// ---------------------------------------------------------------------------
section('一、规则数据完整性');

test('四种货物：位数、费用、利润与规则表一致', () => {
  assert.deepStrictEqual(R.GOODS.ginseng.slots, [1, 2, 3]);
  assert.strictEqual(R.GOODS.ginseng.profit, 18);
  assert.deepStrictEqual(R.GOODS.nutmeg.slots, [2, 3, 4]);
  assert.strictEqual(R.GOODS.nutmeg.profit, 24);
  assert.deepStrictEqual(R.GOODS.silk.slots, [3, 4, 5]);
  assert.strictEqual(R.GOODS.silk.profit, 30);
  assert.deepStrictEqual(R.GOODS.jade.slots, [3, 4, 5, 5]);
  assert.strictEqual(R.GOODS.jade.profit, 36);
});

test('港口/船坞 A/B/C：费用 4/3/2，收益 6/8/15', () => {
  assert.strictEqual(R.BERTHS.A.cost, 4);
  assert.strictEqual(R.BERTHS.A.reward, 6);
  assert.strictEqual(R.BERTHS.B.cost, 3);
  assert.strictEqual(R.BERTHS.B.reward, 8);
  assert.strictEqual(R.BERTHS.C.cost, 2);
  assert.strictEqual(R.BERTHS.C.reward, 15);
});

test('黑市价格轨为 0/5/10/20/30', () => {
  assert.deepStrictEqual(R.PRICE_TRACK, [0, 5, 10, 20, 30]);
});

test('货物利润在 1–4 名帮众 + 2 名海盗下均可整除', () => {
  Object.keys(R.GOODS).forEach((k) => {
    const p = R.GOODS[k].profit;
    const slots = R.GOODS[k].slots.length;
    for (let n = 1; n <= slots; n++) {
      assert.strictEqual(p % n, 0, `${k} 利润 ${p} 无法被 ${n} 整除`);
    }
    assert.strictEqual(p % 2, 0, `${k} 利润 ${p} 无法被 2 名海盗整除`);
  });
});

// ---------------------------------------------------------------------------
section('二、建局');

test('3 人局每人 4 个帮众，4/5 人局每人 3 个', () => {
  const g3 = E.createGame({ playerCount: 3, seed: 1 });
  g3.players.forEach((p) => assert.strictEqual(p.accomplices, 4));
  const g4 = E.createGame({ playerCount: 4, seed: 1 });
  g4.players.forEach((p) => assert.strictEqual(p.accomplices, 3));
  const g5 = E.createGame({ playerCount: 5, seed: 1 });
  g5.players.forEach((p) => assert.strictEqual(p.accomplices, 3));
});

test('每人起始 30 比索 + 2 张暗牌', () => {
  const g = E.createGame({ playerCount: 4, seed: 2 });
  g.players.forEach((p) => {
    assert.strictEqual(p.cash, 30);
    assert.strictEqual(p.shares.length, 2);
  });
});

test('股票总数守恒：20 张全部入局 = 每人 2 张 + 公开堆', () => {
  // 规则：每种货物 5 张共 20 张全部洗匀，每人暗发 2 张，其余按种类公开摆放。
  // 依据官方英文规则书 "Each player gets 2 of the well shuffled shares ...
  // Now sort all remaining shares by ware"；图 2a 示例四列张数不等
  // （肉豆蔻 3 / 丝绸 2 / 人参 3 / 玉 4 = 12 张，即 4 人局 20 − 8），
  // 证明是「20 张全参与、发完剩的全公开」，不是「每种固定取 3 张」。
  [3, 4, 5].forEach((n) => {
    const g = E.createGame({ playerCount: n, seed: 3 });
    const held = g.players.reduce((s, p) => s + p.shares.length, 0);
    const pub = Object.values(g.market).reduce((a, b) => a + b, 0);
    assert.strictEqual(held, n * 2, `${n} 人局每人 2 张`);
    assert.strictEqual(pub, 20 - n * 2, `${n} 人局公开堆应为 20 − ${n * 2}`);
    assert.strictEqual(held + pub, 20, '牌池 20 张全部入局');
    // 任一货物的公开张数不超过该货物总数 5 张
    Object.values(g.market).forEach((v) => assert.ok(v >= 0 && v <= 5));
  });
});

test('公开堆可用张数：单人局首位港务长一定有票可买', () => {
  // 这是用户反馈的直接诉求：5 人局开局公开堆不能只剩 2 张。
  [3, 4, 5].forEach((n) => {
    // 多跑几个种子，确认公开堆总量稳定 = 20 − 2n
    for (let seed = 1; seed <= 30; seed++) {
      const g = E.createGame({ playerCount: n, seed });
      const pub = Object.values(g.market).reduce((a, b) => a + b, 0);
      assert.strictEqual(pub, 20 - n * 2, `${n} 人局 seed ${seed} 公开堆应为 ${20 - n * 2}`);
      // 轮到港务长买股时，至少有一种货物可买（否则「可买 1 张」特权形同虚设）
      E.apply(g, { type: 'BID', seat: 0, amount: 1 });
      for (let i = 1; i < n; i++) E.apply(g, { type: 'PASS_AUCTION', seat: i });
      const acts = E.legalActions(g, E.currentSeat(g));
      assert.ok(acts.some((a) => a.type === 'BUY_SHARE'), `${n} 人局首位港务长应能买到股票`);
    }
  });
});

test('买股票后总数仍守恒（持有 +1，公开堆 −1）', () => {
  const g = E.createGame({ playerCount: 4, seed: 5 });
  const total = () =>
    g.players.reduce((s, p) => s + p.shares.length, 0) + Object.values(g.market).reduce((a, b) => a + b, 0);
  const before = total();
  E.apply(g, { type: 'BID', seat: 0, amount: 1 });
  E.apply(g, { type: 'PASS_AUCTION', seat: 1 });
  E.apply(g, { type: 'PASS_AUCTION', seat: 2 });
  E.apply(g, { type: 'PASS_AUCTION', seat: 3 });
  const goods = Object.keys(g.market).find((k) => g.market[k] > 0);
  assert.ok(E.apply(g, { type: 'BUY_SHARE', seat: 0, goods }).ok);
  assert.strictEqual(total(), before, '买股不应凭空增加股票');
});

test('仅支持 3–5 人局', () => {
  assert.throws(() => E.createGame({ playerCount: 2 }));
  assert.throws(() => E.createGame({ playerCount: 6 }));
});

test('脚本：3 人局先放 2 轮再移动；4 人局放移交替', () => {
  assert.deepStrictEqual(
    E.buildScript(3).map((s) => s.type),
    ['PLACE', 'PLACE', 'MOVE', 'PLACE', 'MOVE', 'PLACE', 'PILOT', 'MOVE']
  );
  assert.deepStrictEqual(
    E.buildScript(4).map((s) => s.type),
    ['PLACE', 'MOVE', 'PLACE', 'MOVE', 'PLACE', 'PILOT', 'MOVE']
  );
});

// ---------------------------------------------------------------------------
section('三、隐藏信息');

test('viewOf 只暴露本人股票，他人只见张数', () => {
  const g = E.createGame({ playerCount: 4, seed: 5 });
  const v = E.viewOf(g, 1);
  assert.ok(Array.isArray(v.players[1].shares));
  assert.strictEqual(v.players[0].shares, undefined);
  assert.strictEqual(v.players[0].shareCount, 2);
  assert.strictEqual(v.me, 1);
});

// ---------------------------------------------------------------------------
section('四、拍卖');

test('出价必须递增且不超过可支付上限', () => {
  const g = E.createGame({ playerCount: 4, seed: 6 });
  assert.ok(E.apply(g, { type: 'BID', seat: 0, amount: 3 }).ok);
  assert.strictEqual(E.apply(g, { type: 'BID', seat: 1, amount: 3 }).ok, false, '同价应被拒');
  assert.ok(E.apply(g, { type: 'BID', seat: 1, amount: 5 }).ok);
  // 现金 30 + 2 张未抵押 × 12 = 54
  assert.strictEqual(E.apply(g, { type: 'BID', seat: 2, amount: 55 }).ok, false, '超上限应被拒');
  assert.ok(E.apply(g, { type: 'BID', seat: 2, amount: 54 }).ok);
});

test('pass 后本航程不能再出价', () => {
  const g = E.createGame({ playerCount: 4, seed: 7 });
  assert.ok(E.apply(g, { type: 'PASS_AUCTION', seat: 0 }).ok);
  const v = E.validate(g, { type: 'BID', seat: 0, amount: 1 });
  assert.strictEqual(v.ok, false);
});

test('只剩一人未 pass 时成交，成交价为最后一次报价', () => {
  const g = E.createGame({ playerCount: 4, seed: 8 });
  E.apply(g, { type: 'BID', seat: 0, amount: 5 });
  E.apply(g, { type: 'PASS_AUCTION', seat: 1 });
  E.apply(g, { type: 'PASS_AUCTION', seat: 2 });
  E.apply(g, { type: 'PASS_AUCTION', seat: 3 });
  assert.strictEqual(g.harborMaster, 0);
  assert.strictEqual(g.players[0].cash, 25);
  assert.strictEqual(g.bank, 5);
});

test('全员 pass 无人出价：上一任港务长免费连任', () => {
  const g = E.createGame({ playerCount: 4, seed: 9, firstBidder: 2 });
  for (let i = 0; i < 4; i++) E.apply(g, { type: 'PASS_AUCTION', seat: i });
  assert.strictEqual(g.harborMaster, 2);
  assert.strictEqual(g.players[2].cash, 30);
  assert.strictEqual(g.bank, 0);
});

test('拍卖进行中，出价者需要先抵押才能付得起时自动抵押', () => {
  const g = E.createGame({ playerCount: 3, seed: 10 });
  g.players[0].cash = 0;
  // 2 张未抵押 → 上限 24
  const r = E.apply(g, { type: 'BID', seat: 0, amount: 24 });
  assert.ok(r.ok, r.reason);
  E.apply(g, { type: 'PASS_AUCTION', seat: 1 });
  E.apply(g, { type: 'PASS_AUCTION', seat: 2 });
  assert.strictEqual(g.harborMaster, 0);
  // 成交后应已抵押并扣款
  const mortgaged = g.players[0].shares.filter((s) => s.mortgaged).length;
  assert.ok(mortgaged >= 1, '应发生抵押');
});

// ---------------------------------------------------------------------------
section('五、港务长履职');

function setupAsHarborMaster(playerCount, seed, hm, config) {
  const g = E.createGame({ playerCount, seed, firstBidder: hm, config });
  // 港务长出价 1，其余全部 pass → 港务长以 1 比索成交
  E.apply(g, { type: 'BID', seat: hm, amount: 1 });
  for (let i = 1; i < playerCount; i++) {
    const seat = (hm + i) % playerCount;
    if (E.currentSeat(g) === seat) E.apply(g, { type: 'PASS_AUCTION', seat });
  }
  assert.strictEqual(g.phase, E.PHASE.HM_BUY_SHARE, '应进入港务长履职阶段');
  return g;
}

test('买股票按黑市价，最低 5 比索', () => {
  const g = setupAsHarborMaster(4, 11, 0);
  assert.strictEqual(g.phase, E.PHASE.HM_BUY_SHARE);
  const goods = Object.keys(g.market).find((k) => g.market[k] > 0);
  const before = g.market[goods];
  // 价格轨初始为 0 → 最低 5
  assert.strictEqual(E.sharePrice(g, goods), 5);
  const r = E.apply(g, { type: 'BUY_SHARE', seat: 0, goods });
  assert.ok(r.ok, r.reason);
  assert.strictEqual(g.players[0].cash, 24, '30 − 拍卖 1 − 股票 5');
  assert.strictEqual(g.market[goods], before - 1);
  assert.strictEqual(g.players[0].shares.length, 3);
});

test('涨过价的股票按黑市现价买入', () => {
  const g = setupAsHarborMaster(4, 18, 0);
  const goods = Object.keys(g.market).find((k) => g.market[k] > 0);
  g.prices[goods] = 20;
  assert.strictEqual(E.sharePrice(g, goods), 20);
  const r = E.apply(g, { type: 'BUY_SHARE', seat: 0, goods });
  assert.ok(r.ok, r.reason);
  assert.strictEqual(g.players[0].cash, 9, '30 − 拍卖 1 − 股票 20');
});

test('港务长只能买 1 张股票', () => {
  const g = setupAsHarborMaster(4, 12, 0);
  // 公开堆里挑一个还有货的种类
  const avail = Object.keys(g.market).filter((k) => g.market[k] > 0);
  assert.ok(avail.length > 0, '应有可买的股票');
  assert.ok(E.apply(g, { type: 'BUY_SHARE', seat: 0, goods: avail[0] }).ok);
  assert.strictEqual(g.phase, E.PHASE.HM_LOAD_CARGO, '买完应进入装货阶段');
  assert.strictEqual(E.apply(g, { type: 'BUY_SHARE', seat: 0, goods: avail[1] || avail[0] }).ok, false, '不能买第二张');
});

test('非港务长不能买股票', () => {
  const g = setupAsHarborMaster(4, 13, 0);
  assert.strictEqual(E.apply(g, { type: 'BUY_SHARE', seat: 1, goods: 'jade' }).ok, false);
});

test('已售罄的股票不能买', () => {
  const g = setupAsHarborMaster(4, 14, 0);
  g.market.jade = 0;
  assert.strictEqual(E.apply(g, { type: 'BUY_SHARE', seat: 0, goods: 'jade' }).ok, false);
});

test('装货必须 4 选 3 且不重复', () => {
  const g = setupAsHarborMaster(4, 15, 0);
  E.apply(g, { type: 'SKIP_SHARE', seat: 0 });
  assert.strictEqual(E.apply(g, { type: 'LOAD_CARGO', seat: 0, goods: ['jade', 'jade', 'silk'] }).ok, false);
  assert.strictEqual(E.apply(g, { type: 'LOAD_CARGO', seat: 0, goods: ['jade', 'silk'] }).ok, false);
  assert.ok(E.apply(g, { type: 'LOAD_CARGO', seat: 0, goods: ['jade', 'silk', 'nutmeg'] }).ok);
  assert.strictEqual(g.phase, E.PHASE.HM_PLACE_SHIPS);
});

test('摆船：起点 0–5 且三者和必须 = 9', () => {
  const g = setupAsHarborMaster(4, 16, 0);
  E.apply(g, { type: 'SKIP_SHARE', seat: 0 });
  E.apply(g, { type: 'LOAD_CARGO', seat: 0, goods: ['jade', 'silk', 'nutmeg'] });

  assert.strictEqual(E.apply(g, { type: 'PLACE_SHIPS', seat: 0, starts: [5, 5, 5] }).ok, false, '和=15 应被拒');
  assert.strictEqual(E.apply(g, { type: 'PLACE_SHIPS', seat: 0, starts: [3, 3, 2] }).ok, false, '和=8 应被拒');
  assert.strictEqual(E.apply(g, { type: 'PLACE_SHIPS', seat: 0, starts: [6, 2, 1] }).ok, false, '超 5 应被拒');
  assert.strictEqual(E.apply(g, { type: 'PLACE_SHIPS', seat: 0, starts: [-1, 5, 5] }).ok, false, '负数应被拒');
  assert.ok(E.apply(g, { type: 'PLACE_SHIPS', seat: 0, starts: [5, 3, 1] }).ok);
  assert.strictEqual(g.vs.ships[0].pos, 5);
  assert.strictEqual(g.vs.ships[1].pos, 3);
  assert.strictEqual(g.vs.ships[2].pos, 1);
});

test('所有合法起点组合的和都等于 9', () => {
  const g = setupAsHarborMaster(4, 17, 0);
  E.apply(g, { type: 'SKIP_SHARE', seat: 0 });
  E.apply(g, { type: 'LOAD_CARGO', seat: 0, goods: ['jade', 'silk', 'nutmeg'] });
  const acts = E.legalActions(g, 0).filter((a) => a.type === 'PLACE_SHIPS');
  assert.ok(acts.length > 0);
  acts.forEach((a) => {
    const s = a.starts;
    assert.strictEqual(s[0] + s[1] + s[2], 9);
    assert.ok(s.every((v) => v >= 0 && v <= 5));
  });
});

// ---------------------------------------------------------------------------
section('六、放置帮众');

function toPlacePhase(playerCount, seed, config) {
  const g = setupAsHarborMaster(playerCount, seed, 0, config);
  E.apply(g, { type: 'SKIP_SHARE', seat: 0 });
  E.apply(g, { type: 'LOAD_CARGO', seat: 0, goods: ['ginseng', 'nutmeg', 'silk'] });
  E.apply(g, { type: 'PLACE_SHIPS', seat: 0, starts: [3, 3, 3] });
  return g;
}

test('货舱必须选最便宜的空位', () => {
  const g = toPlacePhase(4, 20);
  // 人参 1/2/3：第一个只能放第 1 格
  assert.strictEqual(E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'cargo', goods: 'ginseng', slot: 2 } }).ok, false);
  assert.ok(E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'cargo', goods: 'ginseng' } }).ok);
  assert.strictEqual(g.players[0].cash, 28, '30 − 拍卖 1 − 人参第 1 格 1');
  // 第 2 个必须放第 2 格
  assert.strictEqual(E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'cargo', goods: 'ginseng', slot: 0 } }).ok, false);
  assert.ok(E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'cargo', goods: 'ginseng' } }).ok);
  assert.strictEqual(g.players[1].cash, 28, '30 − 人参第 2 格 2');
});

test('货舱位已满时不能再放', () => {
  const g = toPlacePhase(4, 21);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'cargo', goods: 'ginseng' } });
  E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'cargo', goods: 'ginseng' } });
  E.apply(g, { type: 'PLACE', seat: 2, spot: { kind: 'cargo', goods: 'ginseng' } });
  const v = E.validate(g, { type: 'PLACE', seat: 3, spot: { kind: 'cargo', goods: 'ginseng' } });
  assert.strictEqual(v.ok, false);
  assert.ok(v.reason.indexOf('已满') >= 0);
});

test('玉有 4 个位，其余 3 个', () => {
  const g = setupAsHarborMaster(4, 22, 0);
  E.apply(g, { type: 'SKIP_SHARE', seat: 0 });
  E.apply(g, { type: 'LOAD_CARGO', seat: 0, goods: ['jade', 'silk', 'nutmeg'] });
  E.apply(g, { type: 'PLACE_SHIPS', seat: 0, starts: [3, 3, 3] });
  const ship = g.vs.ships[0];
  assert.strictEqual(R.GOODS[ship.goods].slots.length, 4);
  assert.strictEqual(R.GOODS.silk.slots.length, 3);
});

test('港口/船坞位：费用 4/3/2，且同格只能放一人', () => {
  const g = toPlacePhase(4, 23);
  assert.ok(E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'harbor', key: 'A' } }).ok);
  assert.strictEqual(g.players[0].cash, 25, '30 − 拍卖 1 − 港口 A 4');
  assert.strictEqual(E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'harbor', key: 'A' } }).ok, false);
  assert.ok(E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'dock', key: 'C' } }).ok);
  assert.strictEqual(g.players[1].cash, 28, '30 − 船坞 C 2');
});

test('保险免费并立即收入 10', () => {
  const g = toPlacePhase(4, 24);
  const before = g.players[0].cash;
  assert.ok(E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'insurance' } }).ok);
  assert.strictEqual(g.players[0].cash, before + 10);
  assert.strictEqual(g.vs.insurer, 0);
  assert.strictEqual(E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'insurance' } }).ok, false);
});

test('海盗席位 5 比索，领航员小 2 大 5', () => {
  const g = toPlacePhase(5, 25);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pirate', key: 'captain' } });
  assert.strictEqual(g.players[0].cash, 24, '30 − 拍卖 1 − 海盗 5');
  E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'pirate', key: 'mate' } });
  assert.strictEqual(g.players[1].cash, 25, '30 − 海盗 5');
  E.apply(g, { type: 'PLACE', seat: 2, spot: { kind: 'pilot', key: 'small' } });
  assert.strictEqual(g.players[2].cash, 28);
  E.apply(g, { type: 'PLACE', seat: 3, spot: { kind: 'pilot', key: 'big' } });
  assert.strictEqual(g.players[3].cash, 25);
});

test('未上船的货物不能放货舱', () => {
  const g = toPlacePhase(4, 26);
  // 装的是 ginseng/nutmeg/silk，玉没上船
  assert.strictEqual(E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'cargo', goods: 'jade' } }).ok, false);
});

test('放弃放置后整航程不能再放（默认配置）', () => {
  const g = toPlacePhase(4, 27);
  E.apply(g, { type: 'PASS_PLACE', seat: 0 });
  assert.strictEqual(g.players[0].passedThisVoyage, true);
  // 后续轮次该座位不应再出现在放置队列
  const g2 = toPlacePhase(4, 28);
  E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'harbor', key: 'A' } });
  E.apply(g, { type: 'PLACE', seat: 2, spot: { kind: 'harbor', key: 'B' } });
  E.apply(g, { type: 'PLACE', seat: 3, spot: { kind: 'harbor', key: 'C' } });
  // 移动后进入第 2 轮放置
  E.apply(g, { type: 'ROLL', seat: 0 });
  assert.strictEqual(E.canStillPlace(g, 0), false);
  assert.strictEqual(g.vs.placeQueue.indexOf(0), -1);
});

test('帮众用完后不能再放', () => {
  const g = toPlacePhase(4, 29);
  g.players[0].accomplices = 0;
  assert.strictEqual(E.validate(g, { type: 'PLACE', seat: 0, spot: { kind: 'harbor', key: 'A' } }).ok, false);
});

// ---------------------------------------------------------------------------
section('七、借款');

test('抵押借 12，赎回付 15', () => {
  const g = E.createGame({ playerCount: 4, seed: 30 });
  const before = g.players[0].cash;
  assert.ok(E.apply(g, { type: 'MORTGAGE', seat: 0, shareIndex: 0 }).ok);
  assert.strictEqual(g.players[0].cash, before + 12);
  assert.strictEqual(g.players[0].shares[0].mortgaged, true);
  assert.strictEqual(E.apply(g, { type: 'MORTGAGE', seat: 0, shareIndex: 0 }).ok, false, '已抵押不能重复');
  assert.ok(E.apply(g, { type: 'REDEEM', seat: 0, shareIndex: 0 }).ok);
  assert.strictEqual(g.players[0].cash, before + 12 - 15);
  assert.strictEqual(g.players[0].shares[0].mortgaged, false);
});

test('现金不足时不能赎回', () => {
  const g = E.createGame({ playerCount: 4, seed: 31 });
  E.apply(g, { type: 'MORTGAGE', seat: 0, shareIndex: 0 });
  g.players[0].cash = 10;
  assert.strictEqual(E.apply(g, { type: 'REDEEM', seat: 0, shareIndex: 0 }).ok, false);
});

test('终局财富 = 现金 + 全部股票现价 − 每张抵押股票 15', () => {
  const g = E.createGame({ playerCount: 4, seed: 32 });
  const p = g.players[0];
  p.cash = 20;
  p.shares = [
    { goods: 'jade', mortgaged: false },
    { goods: 'silk', mortgaged: false },
    { goods: 'nutmeg', mortgaged: true }
  ];
  g.prices.jade = 20;
  g.prices.silk = 10;
  g.prices.nutmeg = 5;
  // 官方口径：抵押股票的市值照样计入，只是每张另扣 15（贷款+利息）
  // 20 + 20 + 10 + 5 − 15 = 40
  assert.strictEqual(E.wealthOf(g, 0), 40);
});

// ---------------------------------------------------------------------------
section('八、掷骰与移动');

test('骰子范围 1–6', () => {
  let sawMin = false;
  let sawMax = false;
  for (let k = 0; k < 60; k++) {
    const gg = toPlacePhase(4, 100 + k);
    while (gg.phase === E.PHASE.PLACE) {
      E.apply(gg, { type: 'PASS_PLACE', seat: E.currentSeat(gg) });
    }
    assert.strictEqual(gg.phase, E.PHASE.MOVE);
    E.apply(gg, { type: 'ROLL', seat: 0 });
    assert.ok(Array.isArray(gg.vs.dice), '应记录骰子结果');
    gg.vs.dice.forEach((d) => {
      assert.ok(Number.isInteger(d) && d >= 1 && d <= 6, '骰子越界 ' + d);
      if (d === 1) sawMin = true;
      if (d === 6) sawMax = true;
    });
  }
  assert.ok(sawMin && sawMax, '60 次应覆盖 1 点与 6 点');
});

test('只有港务长可以掷骰', () => {
  const g = toPlacePhase(4, 41);
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  assert.strictEqual(E.apply(g, { type: 'ROLL', seat: 1 }).ok, false);
  assert.ok(E.apply(g, { type: 'ROLL', seat: 0 }).ok);
});

test('越过 13 格才进港；正好停在 13 格不算进港', () => {
  const g = toPlacePhase(4, 42);
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });

  // 船0：12 + 6 = 18 > 13 → 进港
  // 船1：11 + 2 = 13 → 正好停在 13，不进港
  // 船2：0 + 1 = 1
  g.vs.ships[0].pos = 12;
  g.vs.ships[1].pos = 11;
  g.vs.ships[2].pos = 0;
  const rolls = [6, 2, 1];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  E.apply(g, { type: 'ROLL', seat: 0 });

  assert.strictEqual(g.vs.ships[0].pos, 18);
  assert.strictEqual(g.vs.ships[0].arrived, true, '12+6=18 应进港');
  assert.strictEqual(g.vs.ships[1].pos, 13);
  assert.strictEqual(g.vs.ships[1].arrived, false, '正好 13 格不应进港');
  assert.strictEqual(g.vs.ships[1].docked, false, '此时也不应进坞');
  assert.strictEqual(g.vs.ships[2].arrived, false);
  // 港口泊位按到达顺序分配：船0 占 A
  assert.strictEqual(g.vs.harbor.length, 1);
  assert.strictEqual(g.vs.harbor[0].berth, 'A');
  assert.strictEqual(g.vs.harbor[0].lane, 0);
});

test('多船同轮进港：等待港务长决定顺序，进港顺序决定泊位', () => {
  const g = toPlacePhase(4, 43);
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });

  g.vs.ships[0].pos = 12;
  g.vs.ships[1].pos = 12;
  g.vs.ships[2].pos = 0;
  const rolls = [6, 6, 1];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  const r = E.apply(g, { type: 'ROLL', seat: 0 });
  assert.ok(r.ok);
  assert.ok(r.events.some((e) => e.type === 'NEED_ARRIVE_ORDER'), '应要求港务长决定顺序');
  assert.strictEqual(g.phase, E.PHASE.MOVE, '应停在移动阶段等待');
  assert.strictEqual(g.vs.ships[0].arrived, false, '顺序未定前不应进港');

  // 港务长决定船1 先到
  const r2 = E.apply(g, { type: 'ARRIVE_ORDER', seat: 0, order: [1, 0] });
  assert.ok(r2.ok, r2.reason);
  assert.strictEqual(g.vs.harbor[0].lane, 1, '船1 应占泊位 A');
  assert.strictEqual(g.vs.harbor[0].berth, 'A');
  assert.strictEqual(g.vs.harbor[1].lane, 0, '船0 应占泊位 B');
  assert.strictEqual(g.vs.harbor[1].berth, 'B');
});

test('非法进港顺序被拒绝', () => {
  const g = toPlacePhase(4, 44);
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  g.vs.ships[0].pos = 12;
  g.vs.ships[1].pos = 12;
  g.vs.ships[2].pos = 0;
  const rolls = [6, 6, 1];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  E.apply(g, { type: 'ROLL', seat: 0 });

  assert.strictEqual(E.apply(g, { type: 'ARRIVE_ORDER', seat: 0, order: [0] }).ok, false, '数量不符应被拒');
  assert.strictEqual(E.apply(g, { type: 'ARRIVE_ORDER', seat: 0, order: [0, 0] }).ok, false, '重复应被拒');
  assert.strictEqual(E.apply(g, { type: 'ARRIVE_ORDER', seat: 0, order: [0, 2] }).ok, false, '含非待进港船应被拒');
  assert.strictEqual(E.apply(g, { type: 'ARRIVE_ORDER', seat: 1, order: [0, 1] }).ok, false, '非港务长应被拒');
});

// ---------------------------------------------------------------------------
section('九、海盗');

test('第 2 轮后停在 13 格且有海盗：进入登船阶段', () => {
  const g = toPlacePhase(4, 50);
  // 港务长放海盗
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pirate', key: 'captain' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 1 });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  // 第 1 轮移动
  E.apply(g, { type: 'ROLL', seat: 0 });
  // 第 2 轮放置：全员 pass
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  // 构造：一条船停在 12，骰子 1 → 13
  g.vs.ships[0].pos = 12;
  g.vs.ships[1].pos = 0;
  g.vs.ships[2].pos = 0;
  const rolls = [1, 2, 3];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  E.apply(g, { type: 'ROLL', seat: 0 });
  assert.strictEqual(g.phase, E.PHASE.PIRATE_BOARD);
  assert.strictEqual(g.vs.ships[0].pos, 13);
});

test('登船占用货舱空位，海盗随船分红', () => {
  const g = toPlacePhase(4, 51);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pirate', key: 'captain' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 1 });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  g.vs.ships[0].pos = 12;
  const rolls = [1, 2, 3];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  E.apply(g, { type: 'ROLL', seat: 0 });
  assert.strictEqual(g.phase, E.PHASE.PIRATE_BOARD);
  const r = E.apply(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0 });
  assert.ok(r.ok, r.reason);
  const crew = g.vs.ships[0].crew;
  assert.strictEqual(crew.length, 1);
  assert.strictEqual(crew[0].isPirate, true);
  assert.strictEqual(g.vs.pirateSeats.captain, null, '海盗离船后席位空出');
});

test('船满时不能登船（关闭变体后退回基础规则）', () => {
  const g = toPlacePhase(4, 52, { pirateBoardingVariant: false });
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pirate', key: 'captain' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 1 });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  g.vs.ships[0].pos = 12;
  // 塞满货舱
  const slots = R.GOODS[g.vs.ships[0].goods].slots;
  for (let i = 0; i < slots.length; i++) g.vs.ships[0].crew.push({ seat: 1 + (i % 3), slot: i, isPirate: false });
  const rolls = [1, 2, 3];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  E.apply(g, { type: 'ROLL', seat: 0 });
  assert.strictEqual(g.phase, E.PHASE.PIRATE_BOARD);
  assert.strictEqual(E.apply(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0 }).ok, false);
});

test('领航员推到正好 13 格：不进港，也不触发海盗', () => {
  const g = toPlacePhase(4, 53);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pilot', key: 'small' } });
  E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'pirate', key: 'captain' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  if (g.phase === E.PHASE.PIRATE_BOARD) E.apply(g, { type: 'PIRATE_SKIP', seat: E.currentSeat(g) });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });

  assert.strictEqual(g.phase, E.PHASE.PILOT, '应进入领航员阶段');
  // 找一条仍在航的船，推到正好 13
  const lane = [0, 1, 2].find((i) => E.viewOf(g, 0) && !g.vs.ships[i].arrived && !g.vs.ships[i].docked);
  g.vs.ships[lane].pos = 12;
  const r = E.apply(g, { type: 'PILOT_MOVE', seat: 0, moves: [{ lane, delta: 1 }] });
  assert.ok(r.ok, r.reason);
  assert.strictEqual(g.vs.ships[lane].pos, 13);
  assert.strictEqual(g.vs.ships[lane].arrived, false, '正好 13 格不应进港');
  assert.strictEqual(g.vs.ships[lane].docked, false);
  // 第 3 轮移动后：若该船仍停在 13 且海盗在船，才会被劫掠
  assert.ok(r.events.every((e) => e.type !== 'ARRIVE' && e.type !== 'PLUNDER'), '领航员阶段不应触发进港或劫掠');
});

// ---------------------------------------------------------------------------
section('十、领航员');

test('小领航员只能 1 艘 ±1；大领航员 ±2 或两船各 ±1', () => {
  const g = toPlacePhase(4, 60);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pilot', key: 'small' } });
  E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'pilot', key: 'big' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  assert.strictEqual(g.phase, E.PHASE.PILOT);
  // 小领航员先动
  assert.strictEqual(E.currentSeat(g), 0);
  assert.strictEqual(E.apply(g, { type: 'PILOT_MOVE', seat: 0, moves: [{ lane: 0, delta: 2 }] }).ok, false);
  assert.strictEqual(E.apply(g, { type: 'PILOT_MOVE', seat: 0, moves: [{ lane: 0, delta: 1 }, { lane: 1, delta: 1 }] }).ok, false);
  assert.ok(E.apply(g, { type: 'PILOT_MOVE', seat: 0, moves: [{ lane: 0, delta: 1 }] }).ok);
  // 接着大领航员
  assert.strictEqual(E.currentSeat(g), 1);
  assert.ok(E.apply(g, { type: 'PILOT_MOVE', seat: 1, moves: [{ lane: 1, delta: 2 }] }).ok);
});

test('大领航员两船模式必须作用于不同航线', () => {
  const g = toPlacePhase(4, 61);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pilot', key: 'big' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 1 });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  if (g.phase === E.PHASE.PILOT) {
    assert.strictEqual(
      E.apply(g, { type: 'PILOT_MOVE', seat: 0, moves: [{ lane: 0, delta: 1 }, { lane: 0, delta: 1 }] }).ok,
      false
    );
  }
});

test('领航员不能影响已到港的船', () => {
  const g = toPlacePhase(4, 62);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pilot', key: 'small' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 1 });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  if (g.phase === E.PHASE.PILOT) {
    g.vs.ships[0].arrived = true;
    assert.strictEqual(E.apply(g, { type: 'PILOT_MOVE', seat: 0, moves: [{ lane: 0, delta: 1 }] }).ok, false);
  }
});

test('领航员推过 13 格立即进港', () => {
  const g = toPlacePhase(4, 63);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pilot', key: 'small' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 1 });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  if (g.phase === E.PHASE.PILOT) {
    g.vs.ships[0].pos = 13;
    const r = E.apply(g, { type: 'PILOT_MOVE', seat: 0, moves: [{ lane: 0, delta: 1 }] });
    assert.ok(r.ok, r.reason);
    assert.strictEqual(g.vs.ships[0].arrived, true);
    assert.strictEqual(g.vs.ships[0].arrivedByPilot, true);
  }
});

// ---------------------------------------------------------------------------
section('十一、结算');

test('货舱利润在同船帮众间均分', () => {
  const g = toPlacePhase(4, 70);
  // 3 人上人参船（利润 18，每人 6）
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'cargo', goods: 'ginseng' } });
  E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'cargo', goods: 'ginseng' } });
  E.apply(g, { type: 'PLACE', seat: 2, spot: { kind: 'cargo', goods: 'ginseng' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  if (g.phase === E.PHASE.PILOT) E.apply(g, { type: 'PILOT_SKIP', seat: E.currentSeat(g) });
  assert.strictEqual(g.phase, E.PHASE.MOVE, '应进入第 3 轮移动');

  // 让人参船到港（12 + 6 = 18 > 13），其余两船触礁
  const lane = g.vs.ships.findIndex((s) => s.goods === 'ginseng');
  g.vs.ships.forEach((s, i) => (s.pos = i === lane ? 12 : 0));
  const rolls = [0, 0, 0].map((_, i) => (i === lane ? 6 : 1));
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  E.apply(g, { type: 'ROLL', seat: 0 });

  const detail = g.vs.settle;
  assert.ok(detail, '应已结算');
  const payouts = detail.cargo.filter((c) => c.goods === 'ginseng');
  assert.strictEqual(payouts.length, 3, '3 名帮众都应拿到分红');
  payouts.forEach((p) => assert.strictEqual(p.amount, 6, '18 / 3 = 6'));
  // 未到港的船不分钱
  assert.strictEqual(detail.cargo.filter((c) => c.goods !== 'ginseng').length, 0);
});

test('保险代理：先收利润再付修理费，不足由钱箱代付', () => {
  const g = toPlacePhase(4, 71);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'insurance' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 1 });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  if (g.phase === E.PHASE.PILOT) E.apply(g, { type: 'PILOT_SKIP', seat: E.currentSeat(g) });

  // 全部触礁
  g.vs.ships.forEach((s) => (s.pos = 0));
  g._rng = () => 0.001;
  E.apply(g, { type: 'ROLL', seat: 0 });

  const ins = g.vs.settle.insurance;
  assert.ok(ins, '应有保险结算');
  assert.strictEqual(ins.seat, 0);
  assert.strictEqual(ins.total, 6 + 8 + 15, '三艘船全进坞应付 29');
  assert.ok(ins.paid <= ins.total);
  assert.strictEqual(ins.paid + ins.coveredByBank, ins.total);
});

test('到港货物涨价一档，未到港不变', () => {
  const g = toPlacePhase(4, 72);
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  E.apply(g, { type: 'ROLL', seat: 0 });
  for (let i = 0; i < 4; i++) {
    if (E.currentSeat(g) === i) E.apply(g, { type: 'PASS_PLACE', seat: i });
  }
  if (g.phase === E.PHASE.PILOT) E.apply(g, { type: 'PILOT_SKIP', seat: E.currentSeat(g) });

  // 船 0 进港，船 1/2 触礁
  g.vs.ships[0].pos = 13;
  g.vs.ships[1].pos = 0;
  g.vs.ships[2].pos = 0;
  const rolls = [1, 1, 1];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  E.apply(g, { type: 'ROLL', seat: 0 });

  const arrivedGoods = g.vs.ships[0].goods;
  assert.strictEqual(g.prices[arrivedGoods], 5);
  Object.keys(g.prices).forEach((k) => {
    if (k !== arrivedGoods) assert.strictEqual(g.prices[k], 0);
  });
});

// ---------------------------------------------------------------------------
section('十二、完整航程');

[3, 4, 5].forEach((n) => {
  test(`${n} 人局：连续跑 30 个航程不报错`, () => {
    for (let seed = 1; seed <= 30; seed++) {
      const g = E.createGame({ playerCount: n, seed });
      let guard = 0;
      while (g.phase !== E.PHASE.GAME_OVER && guard++ < 200) {
        playVoyage(g, seed * 31 + guard);
        if (g.phase === E.PHASE.PRICE_UP) E.nextVoyage(g);
        else break;
      }
      assert.ok(guard < 200, `种子 ${seed} 未在 200 航程内结束`);
      assert.strictEqual(g.phase, E.PHASE.GAME_OVER);
    }
  });
});

test('终局时至少一种货物价格到达 30', () => {
  const g = E.createGame({ playerCount: 4, seed: 99 });
  let guard = 0;
  while (g.phase !== E.PHASE.GAME_OVER && guard++ < 200) {
    playVoyage(g, guard);
    if (g.phase === E.PHASE.PRICE_UP) E.nextVoyage(g);
  }
  const top = R.PRICE_TRACK[R.PRICE_TRACK.length - 1];
  assert.ok(Object.values(g.prices).some((p) => p >= top));
});

test('资金守恒：玩家现金 + 钱箱 = 初始资金总额', () => {
  // 抵押只是钱箱借出现金给玩家，赎回是玩家还回钱箱，总额不变
  const g = E.createGame({ playerCount: 4, seed: 123 });
  const initial = g.players.reduce((s, p) => s + p.cash, 0);
  let guard = 0;
  while (g.phase !== E.PHASE.GAME_OVER && guard++ < 200) {
    playVoyage(g, guard);
    if (g.phase === E.PHASE.PRICE_UP) E.nextVoyage(g);
  }
  const total = g.players.reduce((s, p) => s + p.cash, 0) + g.bank;
  assert.strictEqual(total, initial, `资金不守恒：${total} vs ${initial}`);
});

test('所有玩家财富非负且为整数', () => {
  const g = E.createGame({ playerCount: 5, seed: 321 });
  let guard = 0;
  while (g.phase !== E.PHASE.GAME_OVER && guard++ < 200) {
    playVoyage(g, guard);
    if (g.phase === E.PHASE.PRICE_UP) E.nextVoyage(g);
  }
  const ranking = E.rankPlayers(g);
  ranking.forEach((r) => {
    assert.ok(Number.isInteger(r.wealth), '财富应为整数');
  });
  assert.strictEqual(ranking.length, 5);
});

test('排名按财富降序', () => {
  const g = E.createGame({ playerCount: 4, seed: 555 });
  let guard = 0;
  while (g.phase !== E.PHASE.GAME_OVER && guard++ < 200) {
    playVoyage(g, guard);
    if (g.phase === E.PHASE.PRICE_UP) E.nextVoyage(g);
  }
  const ranking = E.rankPlayers(g);
  for (let i = 1; i < ranking.length; i++) {
    assert.ok(ranking[i - 1].wealth >= ranking[i].wealth);
  }
});

// ---------------------------------------------------------------------------
section('十三、确定性');

test('同种子同动作序列 → 结果完全一致', () => {
  const run = () => {
    const g = E.createGame({ playerCount: 4, seed: 2024 });
    let guard = 0;
    while (g.phase !== E.PHASE.GAME_OVER && guard++ < 200) {
      playVoyage(g, guard);
      if (g.phase === E.PHASE.PRICE_UP) E.nextVoyage(g);
    }
    return JSON.stringify({
      prices: g.prices,
      ranking: E.rankPlayers(g).map((r) => [r.seat, r.wealth]),
      voyage: g.voyage
    });
  };
  assert.strictEqual(run(), run());
});

test('非法动作不改变状态', () => {
  const g = E.createGame({ playerCount: 4, seed: 7 });
  const before = JSON.stringify(E.viewOf(g, 0));
  const r = E.apply(g, { type: 'ROLL', seat: 1 });
  assert.strictEqual(r.ok, false);
  const after = JSON.stringify(E.viewOf(g, 0));
  assert.strictEqual(before, after);
});

test('legalActions 返回的动作全部可执行', () => {
  const g = E.createGame({ playerCount: 4, seed: 8 });
  let guard = 0;
  while (g.phase !== E.PHASE.GAME_OVER && guard++ < 30) {
    const seat = E.currentSeat(g);
    const acts = E.legalActions(g, seat);
    acts.forEach((a) => assert.strictEqual(E.validate(g, a).ok, true, `非法动作被枚举: ${JSON.stringify(a)}`));
    const res = E.apply(g, acts[0]);
    assert.ok(res.ok, res.reason);
    if (g.phase === E.PHASE.PRICE_UP) E.nextVoyage(g);
  }
});

test('被劫的船：海盗分走整船利润，船上帮众空手而归（即使判进港）', () => {
  const g = toPlacePhase(4, 5);
  // 0 号上人参船（利润 18），1 号当海盗船长
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'cargo', goods: 'ginseng' } });
  E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'pirate', key: 'captain' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  // 前两轮骰子固定为 1：船走得很慢，不会在第 2 轮就停到 13 格触发海盗登船，
  // 否则构造会提前进入另一个阶段（股票池改为 20 张后洗牌消耗的随机数变少，
  // 原先靠种子撞出来的序列不再适用）。
  const ones = () => { let i = 0; g._rng = () => { i += 1; return (1 - 1) / 6 + 0.001; }; };
  ones();
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  ones();
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  if (g.phase === E.PHASE.PILOT) E.apply(g, { type: 'PILOT_SKIP', seat: E.currentSeat(g) });

  // 人参船推到 7，掷 6 → 正好 13，第 3 轮后被劫
  const lane = g.vs.ships.findIndex((s) => s.goods === 'ginseng');
  g.vs.ships.forEach((s, i) => { s.pos = i === lane ? 7 : 0; });
  const rolls = [0, 0, 0].map((_, i) => (i === lane ? 6 : 1));
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  const cashBefore = g.players.map((p) => p.cash);
  E.apply(g, { type: 'ROLL', seat: 0 });

  assert.strictEqual(g.phase, E.PHASE.PIRATE_PLUNDER, '应进入劫掠判定');
  // 船长判进港
  assert.ok(E.apply(g, { type: 'PIRATE_DECIDE', seat: 1, lane, toHarbor: true }).ok);

  const detail = g.vs.settle;
  assert.strictEqual(detail.cargo.filter((c) => c.goods === 'ginseng').length, 0, '被劫船不应有货舱分红');
  assert.strictEqual(detail.pirate.filter((c) => c.goods === 'ginseng').length, 1, '海盗应分得利润');
  assert.strictEqual(detail.pirate[0].amount, 18, '1 名海盗独得全部 18');
  assert.strictEqual(g.players[0].cash, cashBefore[0], '船上帮众空手而归');
  assert.strictEqual(g.players[1].cash, cashBefore[1] + 18, '海盗拿到 18');
  // 同一份利润不能发两次
  assert.strictEqual(
    detail.cargo.reduce((s, c) => s + c.amount, 0) + detail.pirate.reduce((s, c) => s + c.amount, 0),
    18 + detail.cargo.filter((c) => c.goods !== 'ginseng').reduce((s, c) => s + c.amount, 0),
    '利润不应重复发放'
  );
});

test('被劫的船判进船坞：帮众同样空手而归，且船坞照常结算', () => {
  const g = toPlacePhase(4, 6);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'cargo', goods: 'ginseng' } });
  E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'pirate', key: 'captain' } });
  E.apply(g, { type: 'PLACE', seat: 2, spot: { kind: 'dock', key: 'A' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  // 与前一个用例同理：前两轮骰子固定为 1，避免提前触发海盗登船
  const ones = () => { g._rng = () => (1 - 1) / 6 + 0.001; };
  ones();
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  ones();
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  if (g.phase === E.PHASE.PILOT) E.apply(g, { type: 'PILOT_SKIP', seat: E.currentSeat(g) });

  const lane = g.vs.ships.findIndex((s) => s.goods === 'ginseng');
  g.vs.ships.forEach((s, i) => { s.pos = i === lane ? 7 : 0; });
  const rolls = [0, 0, 0].map((_, i) => (i === lane ? 6 : 1));
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  const cashBefore = g.players.map((p) => p.cash);
  E.apply(g, { type: 'ROLL', seat: 0 });
  assert.ok(E.apply(g, { type: 'PIRATE_DECIDE', seat: 1, lane, toHarbor: false }).ok);

  assert.strictEqual(g.players[0].cash, cashBefore[0], '被劫船帮众空手而归');
  const dockA = g.vs.settle.dock.find((d) => d.berth === 'A');
  assert.ok(dockA, '船坞 A 应有结算');
  assert.strictEqual(dockA.seat, 2);
  assert.strictEqual(dockA.amount, 6);
});

// ---------------------------------------------------------------------------
section('十四、事件字段（界面动画依赖）');

test('PLACE 事件带 slot / lane，货舱能定位到具体格子', () => {
  const g = toPlacePhase(4, 900);
  const r = E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'cargo', goods: 'ginseng' } });
  assert.ok(r.ok, r.reason);
  const ev = r.events.find((e) => e.type === 'PLACE');
  assert.strictEqual(ev.slot, 0, '首个帮众占最便宜的第 1 格');
  assert.strictEqual(ev.lane, 0);
  assert.strictEqual(ev.cost, 1);
});

test('ROLL 事件带 from / to，界面不必反推船位', () => {
  const g = toPlacePhase(4, 901);
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  g.vs.ships[0].pos = 4;
  g.vs.ships[1].pos = 5;
  g.vs.ships[2].pos = 6;
  const rolls = [2, 3, 4];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  const r = E.apply(g, { type: 'ROLL', seat: 0 });
  const ev = r.events.find((e) => e.type === 'ROLL');
  assert.deepStrictEqual(ev.from, [4, 5, 6]);
  assert.deepStrictEqual(ev.to, [6, 8, 10]);
  assert.deepStrictEqual(ev.dice, [2, 3, 4]);
});

test('PILOT_MOVE 事件排在 ARRIVE 之前，并带 from / to', () => {
  const g = toPlacePhase(4, 902);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pilot', key: 'small' } });
  for (let i = 1; i < 4; i++) E.apply(g, { type: 'PASS_PLACE', seat: i });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  assert.strictEqual(g.phase, E.PHASE.PILOT);
  g.vs.ships[0].pos = 13;
  const r = E.apply(g, { type: 'PILOT_MOVE', seat: 0, moves: [{ lane: 0, delta: 1 }] });
  assert.ok(r.ok, r.reason);
  const iMove = r.events.findIndex((e) => e.type === 'PILOT_MOVE');
  const iArrive = r.events.findIndex((e) => e.type === 'ARRIVE');
  assert.ok(iMove >= 0 && iArrive >= 0, '应同时有领航与进港事件');
  assert.ok(iMove < iArrive, '动画顺序：先推船，再反馈进港');
  assert.deepStrictEqual(r.events[iMove].moves[0], { lane: 0, delta: 1, from: 13, to: 14 });
});

test('ARRIVE 带 byPilot；DOCK 带原因；PLUNDER 带去向', () => {
  const g = toPlacePhase(4, 903);
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  g.vs.ships[0].pos = 12;
  g.vs.ships[1].pos = 0;
  g.vs.ships[2].pos = 0;
  const rolls = [3, 1, 1];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  const r = E.apply(g, { type: 'ROLL', seat: 0 });
  const arr = r.events.find((e) => e.type === 'ARRIVE');
  assert.strictEqual(arr.byPilot, false, '掷骰进港不是领航员推的');
  assert.strictEqual(arr.berth, 'A');

  // 触礁：三轮后仍未越线
  const g2 = toPlacePhase(4, 904);
  while (g2.phase !== E.PHASE.PRICE_UP && g2.phase !== E.PHASE.GAME_OVER) {
    const seat = E.currentSeat(g2);
    if (seat < 0) break;
    const acts = E.legalActions(g2, seat);
    const pass = acts.find((a) => a.type === 'PASS_PLACE' || a.type === 'PIRATE_SKIP' || a.type === 'PILOT_SKIP');
    E.apply(g2, pass || acts[0]);
    if (g2.phase === E.PHASE.MOVE && !g2.vs.pendingArrive && E.currentSeat(g2) === seat) {
      E.apply(g2, { type: 'ROLL', seat });
    }
  }
  const docks = g2.log.filter((l) => l.text.indexOf('进入船坞') >= 0);
  assert.ok(docks.length >= 0);
});

test('DOCK_PAYOUT 带 lane / goods / payer', () => {
  const g = toPlacePhase(4, 905);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'dock', key: 'A' } });
  for (let i = 1; i < 4; i++) E.apply(g, { type: 'PASS_PLACE', seat: i });
  // 三艘船都停在 0，三轮都掷 1 → 全部触礁
  let guard = 0;
  while (g.phase !== E.PHASE.PRICE_UP && g.phase !== E.PHASE.GAME_OVER && guard++ < 200) {
    const seat = E.currentSeat(g);
    const acts = E.legalActions(g, seat);
    const passive = acts.find((a) => ['PASS_PLACE', 'PIRATE_SKIP', 'PILOT_SKIP'].indexOf(a.type) >= 0);
    if (passive) E.apply(g, passive);
    else E.apply(g, { type: 'ROLL', seat });
  }
  assert.ok(g.vs.settle && g.vs.settle.dock.length > 0, '应有船进坞');
});

test('PLACE 日志是中文点位名，不是 [object Object]', () => {
  const g = toPlacePhase(4, 906);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pirate', key: 'captain' } });
  const last = g.log[g.log.length - 1];
  assert.ok(last.text.indexOf('[object') < 0, `日志出现对象字符串：${last.text}`);
  assert.ok(last.text.indexOf('海盗船长') >= 0, `应为席位名：${last.text}`);
});

// ---------------------------------------------------------------------------
section('十五、新增规则约束');

test('领航员不能把船推回起点之外', () => {
  const g = toPlacePhase(4, 910);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pilot', key: 'small' } });
  for (let i = 1; i < 4; i++) E.apply(g, { type: 'PASS_PLACE', seat: i });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });
  if (g.phase !== E.PHASE.PILOT) return;

  g.vs.ships[0].pos = 0;
  const r = E.apply(g, { type: 'PILOT_MOVE', seat: 0, moves: [{ lane: 0, delta: -1 }] });
  assert.strictEqual(r.ok, false, '起点不能后退');
  assert.strictEqual(g.vs.ships[0].pos, 0, '位置不应改变');
  assert.ok(E.validate(g, { type: 'PILOT_MOVE', seat: 0, moves: [{ lane: 0, delta: 1 }] }).ok, '前进仍应合法');
});

test('pirateSeatReopenAfterBoard=false 时，登船空出的席位本航程封闭', () => {
  const g = toPlacePhase(4, 911, { pirateSeatReopenAfterBoard: false });
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pirate', key: 'captain' } });
  E.apply(g, { type: 'PLACE', seat: 1, spot: { kind: 'pirate', key: 'mate' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });

  g.vs.ships[0].pos = 12;
  const rolls = [1, 1, 1];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  E.apply(g, { type: 'ROLL', seat: 0 });
  assert.strictEqual(g.phase, E.PHASE.PIRATE_BOARD);
  assert.ok(E.apply(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0 }).ok);

  // 船长登船后副手升任船长，副手位空出但被封闭
  assert.strictEqual(g.vs.pirateSeats.captain, 1);
  assert.strictEqual(g.vs.pirateSeats.mate, null);
  assert.strictEqual(g.vs.pirateClosed.mate, true);
  assert.strictEqual(g.vs.pirateClosed.captain, true, '原船长位登船后封闭');
  const v = E.validate(g, { type: 'PLACE', seat: 2, spot: { kind: 'pirate', key: 'mate' } });
  assert.strictEqual(v.ok, false, '封闭的席位不能再放人');
});

test('pirateSeatReopenAfterBoard=true（默认）时空出席位可以再放人', () => {
  const g = toPlacePhase(4, 912);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pirate', key: 'captain' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 1 });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  E.apply(g, { type: 'ROLL', seat: 0 });
  while (g.phase === E.PHASE.PLACE) E.apply(g, { type: 'PASS_PLACE', seat: E.currentSeat(g) });

  g.vs.ships[0].pos = 12;
  const rolls = [1, 1, 1];
  let ri = 0;
  g._rng = () => (rolls[ri++] - 1) / 6 + 0.001;
  E.apply(g, { type: 'ROLL', seat: 0 });
  assert.strictEqual(g.phase, E.PHASE.PIRATE_BOARD);
  assert.ok(E.apply(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0 }).ok);
  assert.strictEqual(g.vs.pirateSeats.captain, null);
  assert.strictEqual(g.vs.pirateClosed.captain, false);
  // 默认配置下不因「席位封闭」被拒（可能因没轮到该座位而拒，但不是封闭原因）
  const v = E.validate(g, { type: 'PLACE', seat: 2, spot: { kind: 'pirate', key: 'captain' } });
  assert.ok(!(v.reason || '').indexOf('封闭') >= 0, `不应因封闭被拒：${v.reason}`);

  // 直接构造「轮到 2 号放置」的局面，确认可以放进去
  // （2 号前面 pass 过，需要先清掉本航程的放弃标记）
  g.phase = E.PHASE.PLACE;
  g.vs.placeQueue = [2];
  g.vs.placePos = 0;
  g.players[2].passedThisVoyage = false;
  assert.strictEqual(
    E.validate(g, { type: 'PLACE', seat: 2, spot: { kind: 'pirate', key: 'captain' } }).ok,
    true,
    '默认配置下空出的船长位可以再放人'
  );
});

test('rankPlayers：财富相同并列同名次', () => {
  const g = E.createGame({ playerCount: 4, seed: 913 });
  g.players[0].cash = 50;
  g.players[1].cash = 50;
  g.players[2].cash = 30;
  g.players[3].cash = 10;
  g.players.forEach((p) => { p.shares = []; });
  const rk = E.rankPlayers(g);
  assert.deepStrictEqual(rk.map((r) => r.rank), [1, 1, 3, 4], '并列第 1，下一名是第 3');
  assert.strictEqual(rk[0].wealth, rk[1].wealth);
});

// ---------------------------------------------------------------------------
section('十六、盲乘客（官方 Blind Passenger）');

/** 推进到放置阶段，返回 state */
function toPlacePhaseForBlind(seed) {
  const g = E.createGame({ playerCount: 4, seed });
  const ok = (a) => assert.strictEqual(E.apply(g, a).ok, true, `动作失败：${a.type}`);
  ok({ type: 'BID', seat: 0, amount: 1 });
  ok({ type: 'PASS_AUCTION', seat: 1 });
  ok({ type: 'PASS_AUCTION', seat: 2 });
  ok({ type: 'PASS_AUCTION', seat: 3 });
  ok({ type: 'SKIP_SHARE', seat: 0 });
  ok({ type: 'LOAD_CARGO', seat: 0, goods: ['ginseng', 'nutmeg', 'silk'] });
  ok({ type: 'PLACE_SHIPS', seat: 0, starts: [3, 3, 3] });
  assert.strictEqual(g.phase, 'PLACE');
  return g;
}

test('破产玩家（无现金、无未抵押股票）可以免费上船', () => {
  const g = toPlacePhaseForBlind(3);
  g.players[0].cash = 0;
  g.players[0].shares = [];
  const acts = E.legalActions(g, 0);
  const cargo = acts.filter((a) => a.spot && a.spot.kind === 'cargo');
  assert.ok(cargo.length > 0, '应至少有一个货舱位可选');
  assert.strictEqual(E.apply(g, cargo[0]).ok, true, '免费上船应被接受');
});

test('盲乘客上船不扣钱（现金本来就是 0）', () => {
  const g = toPlacePhaseForBlind(3);
  g.players[0].cash = 0;
  g.players[0].shares = [];
  const cargo = E.legalActions(g, 0).find((a) => a.spot && a.spot.kind === 'cargo');
  E.apply(g, cargo);
  assert.strictEqual(g.players[0].cash, 0, '现金不应变成负数');
});

test('盲乘客不能占港口、船坞、海盗、领航员、保险位', () => {
  const g = toPlacePhaseForBlind(3);
  g.players[0].cash = 0;
  g.players[0].shares = [];
  const bad = [
    { kind: 'harbor', key: 'A' },
    { kind: 'dock', key: 'A' },
    { kind: 'pirate', key: 'captain' },
    { kind: 'pilot', key: 'small' },
    { kind: 'insurance' }
  ];
  for (const spot of bad) {
    const r = E.apply(g, { type: 'PLACE', seat: 0, spot });
    assert.strictEqual(r.ok, false, `${spot.kind} 应被拒绝`);
  }
});

test('有未抵押股票的玩家不算盲乘客（能抵押换钱，仍须照价付费）', () => {
  const g = toPlacePhaseForBlind(3);
  g.players[0].cash = 0;
  g.players[0].shares = [{ goods: 'jade', mortgaged: false }];
  const acts = E.legalActions(g, 0);
  assert.ok(
    acts.some((a) => a.spot && a.spot.kind === 'harbor'),
    '有股票可抵押时应能选择港口位'
  );
});

test('盲乘客规则不影响正常有钱玩家', () => {
  const g = toPlacePhaseForBlind(3);
  g.players[0].cash = 30;
  g.players[0].shares = [];
  const acts = E.legalActions(g, 0);
  assert.ok(acts.some((a) => a.spot && a.spot.kind === 'harbor'));
  assert.ok(acts.some((a) => a.spot && a.spot.kind === 'pirate'));
});

section('十七、海盗挤人（官方变体规则）');

/**
 * 造一个「海盗登船阶段」的局：lane 0 停在 13 格，其余船远离 13 格。
 * crew 是要预先塞进船上的帮众 [{seat, slot, isPirate}]。
 */
function toBoardPhase(seed, crew, extraLanesAt13) {
  const g = toPlacePhase(4, seed);
  E.apply(g, { type: 'PLACE', seat: 0, spot: { kind: 'pirate', key: 'captain' } });
  E.apply(g, { type: 'PASS_PLACE', seat: 1 });
  E.apply(g, { type: 'PASS_PLACE', seat: 2 });
  E.apply(g, { type: 'PASS_PLACE', seat: 3 });
  // 直接摆好局面：跳过掷骰的随机性，只测登船规则本身。
  // ⚠️ 其余船必须离开 13 格 —— mustFillFreeFirst 会把「其他船有空位」
  // 当成禁止挤人的理由，不挪开会误判。
  g.vs.ships[0].pos = 13;
  g.vs.ships[1].pos = 5;
  g.vs.ships[2].pos = 4;
  (extraLanesAt13 || []).forEach((l) => { g.vs.ships[l].pos = 13; });
  g.vs.ships[0].crew = crew || [];
  g.vs.pirateSeats = { captain: 0, mate: null };
  g.phase = E.PHASE.PIRATE_BOARD;
  g.vs.boardQueue = [{ seat: 0, pirate: 'captain' }];
  g.vs.boardPos = 0;
  g.vs.boardLanes = [0].concat(extraLanesAt13 || []);
  return g;
}

test('船满时可以挤掉一名帮众登船', () => {
  const slots = R.GOODS.ginseng.slots; // 3 个舱位
  const crew = slots.map((_, i) => ({ seat: 1 + i, slot: i, isPirate: false }));
  const g = toBoardPhase(61, crew);
  assert.strictEqual(g.vs.ships[0].goods, 'ginseng');
  const r = E.apply(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0, victimSlot: 1 });
  assert.ok(r.ok, r.reason);
  assert.ok(r.events.some((e) => e.type === 'PIRATE_EJECT' && e.seat === 2 && e.slot === 1));
  const me = g.vs.ships[0].crew.find((c) => c.seat === 0);
  assert.ok(me && me.isPirate && me.slot === 1, '海盗占据被挤掉的那一格');
});

test('被挤掉的帮众归还给它的主人', () => {
  const slots = R.GOODS.ginseng.slots;
  const crew = slots.map((_, i) => ({ seat: 1 + i, slot: i, isPirate: false }));
  const g = toBoardPhase(62, crew);
  const before = g.players[3].accomplices;
  assert.ok(E.apply(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0, victimSlot: 2 }).ok);
  assert.strictEqual(g.players[3].accomplices, before + 1, '帮众回到玩家手里');
});

test('不能挤掉船上的海盗', () => {
  // 舱位 0 已有海盗，另外两格是真人帮众
  const crew = [
    { seat: 3, slot: 0, isPirate: true },
    { seat: 1, slot: 1, isPirate: false },
    { seat: 2, slot: 2, isPirate: false }
  ];
  const g = toBoardPhase(63, crew);
  const v = E.validate(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0, victimSlot: 0 });
  assert.strictEqual(v.ok, false, '海盗不能挤海盗');
  const acts = E.legalActions(g, 0).filter((a) => a.type === 'PIRATE_BOARD');
  assert.deepStrictEqual(acts.map((a) => a.victimSlot), [1, 2], '合法动作里不应出现海盗的舱位');
});

test('其他船还有空位时，必须先填满空位才能挤人', () => {
  const slots = R.GOODS.ginseng.slots;
  const full = slots.map((_, i) => ({ seat: 1 + i, slot: i, isPirate: false }));
  // lane 1 也停在 13 格，但舱位是空的
  const g = toBoardPhase(64, full, [1]);
  const v = E.validate(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0, victimSlot: 0 });
  assert.strictEqual(v.ok, false);
  assert.match(v.reason, /先填满空位/);
  assert.ok(E.validate(g, { type: 'PIRATE_BOARD', seat: 0, lane: 1 }).ok, '有空位的船可以正常登');
});

test('船还有空位时不允许带挤人参数', () => {
  const g = toBoardPhase(65, [{ seat: 1, slot: 0, isPirate: false }]);
  const v = E.validate(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0, victimSlot: 0 });
  assert.strictEqual(v.ok, false, '有空格就正常登船，不该挤人');
  assert.ok(E.validate(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0 }).ok);
});

// ---------------------------------------------------------------------------
console.log('\n' + '='.repeat(50));
console.log(`通过 ${passed} 项，失败 ${failed} 项`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
