/**
 * 《马尼拉》AI 决策（纯逻辑，不依赖小程序框架，可在 node 里直接跑）
 *
 * 三档难度：
 * - easy   新手：EV 加较大随机扰动，偶尔放弃、偶尔乱放。
 * - normal 普通：按 EV 选点位，出价用估值上限的折价。
 * - hard   困难：EV 之外还考虑对手收益（抢高价值点位）、抵押时机、领航员组合寻优。
 *
 * 全部决策都通过引擎的 legalActions / validate，AI 不会产生非法动作。
 */

const R = require('./rules-data');
const E = require('./engine');
const X = require('./expect');

const TRACK_MAX = R.SHIP.trackMax;
const BERTH_KEYS = ['A', 'B', 'C'];

/**
 * 三档难度。
 * bidAggr 是「愿意出到港务长估值的几成」：
 * 港务长毛价值实测约 11.6 比索（见 expect.js 的 harborMasterValue 注释），
 * 出价接近这个数时净收益趋近 0，所以 hard 档出到九成，easy 档只出到一半（会亏，但像新手）。
 */
const LEVELS = {
  easy: { key: 'easy', name: '新手', noise: 5.5, passBias: 0.18, bidAggr: 0.45, think: 1, lookahead: false },
  normal: { key: 'normal', name: '普通', noise: 1.6, passBias: 0.04, bidAggr: 0.72, think: 1, lookahead: false },
  hard: { key: 'hard', name: '困难', noise: 0.3, passBias: 0, bidAggr: 0.7, think: 1, lookahead: true }
};

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function makeRng(seed) {
  return E.createRng(seed >>> 0);
}

function pick(arr, rng) {
  return arr[Math.floor(rng() * arr.length) % arr.length];
}

/** 给每个候选打分后取最高；noise 越大越可能选到次优 */
function bestByScore(items, scorer, rng, noise) {
  let best = null;
  let bestScore = -Infinity;
  for (let i = 0; i < items.length; i++) {
    const s = scorer(items[i]) + (noise > 0 ? (rng() - 0.5) * 2 * noise : 0);
    if (s > bestScore) {
      bestScore = s;
      best = items[i];
    }
  }
  return best;
}

/** 某座位当前现金 + 可借额度 */
function buyingPower(state, seat) {
  return E.payable(state, seat);
}

/**
 * 现金充裕时赎回抵押股。
 *
 * 财富公式里：抵押股计 −15，未抵押股计 +price，赎回花 15 现金。
 * 所以赎回的净变化 = 股票期望终价 − 15 —— 只有期望终价高于 15 才划算，
 * 而且应该挑最贵的那张，不是最便宜的（早期版本挑最低价，等于专挑亏本的赎回）。
 */
function considerRedeem(state, seat) {
  const p = state.players[seat];
  if (!p) return null;
  // 留够周转现金，别为了赎回把现金抽干
  if (p.cash < R.LOAN.redeem + 6) return null;

  let idx = -1;
  let best = R.LOAN.redeem; // 净收益必须为正
  for (let i = 0; i < p.shares.length; i++) {
    const s = p.shares[i];
    if (!s.mortgaged) continue;
    const hold = X.shareHoldValue(state, s.goods);
    if (hold > best) {
      best = hold;
      idx = i;
    }
  }
  if (idx < 0) return null;
  return { type: 'REDEEM', seat, shareIndex: idx };
}

// ---------------------------------------------------------------------------
// 各阶段决策
// ---------------------------------------------------------------------------

function decideAuction(state, seat, lv, rng) {
  const a = state.vs.auction;
  const value = X.harborMasterValue(state, seat) * lv.bidAggr;
  const next = a.currentBid + 1;
  const cap = buyingPower(state, seat);

  if (next > cap) return { type: 'PASS_AUCTION', seat };
  if (next > value) {
    // 新手偶尔硬跟一手
    if (lv.key === 'easy' && rng() < 0.2 && next <= value + 4) return { type: 'BID', seat, amount: next };
    return { type: 'PASS_AUCTION', seat };
  }
  return { type: 'BID', seat, amount: next };
}

function decideBuyShare(state, seat, lv, rng) {
  let best = null;
  let bestMargin = 0.6; // 低于这个利润率就不买
  R.GOODS_ORDER.forEach((g) => {
    if (state.market[g] <= 0) return;
    const price = E.sharePrice(state, g);
    if (buyingPower(state, seat) < price) return;
    const hold = X.shareHoldValue(state, g);
    const margin = hold - price;
    if (margin > bestMargin) {
      bestMargin = margin;
      best = g;
    }
  });
  if (!best) return { type: 'SKIP_SHARE', seat };
  if (lv.key === 'easy' && rng() < 0.25) return { type: 'SKIP_SHARE', seat };
  return { type: 'BUY_SHARE', seat, goods: best };
}

function decideLoadCargo(state, seat, lv, rng) {
  const acts = E.legalActions(state, seat).filter((x) => x.type === 'LOAD_CARGO');
  if (!acts.length) return null;
  const chosen = bestByScore(acts, (a) => X.cargoChoiceScore(state, seat, a.goods), rng, lv.noise * 0.5);
  return chosen;
}

function decidePlaceShips(state, seat, lv, rng) {
  const acts = E.legalActions(state, seat).filter((x) => x.type === 'PLACE_SHIPS');
  if (!acts.length) return null;
  return bestByScore(acts, (a) => X.shipStartScore(state, seat, a.starts), rng, lv.noise * 0.3);
}

/** 候选点位（不含 PASS） */
function placeSpots(state, seat) {
  const vs = state.vs;
  const out = [];
  for (let i = 0; i < 3; i++) {
    const ship = vs.ships[i];
    if (ship) out.push({ kind: 'cargo', goods: ship.goods });
  }
  BERTH_KEYS.forEach((k) => {
    out.push({ kind: 'harbor', key: k });
    out.push({ kind: 'dock', key: k });
  });
  out.push({ kind: 'pirate', key: 'captain' });
  out.push({ kind: 'pirate', key: 'mate' });
  out.push({ kind: 'pilot', key: 'small' });
  out.push({ kind: 'pilot', key: 'big' });
  out.push({ kind: 'insurance' });
  return out.filter((spot) => E.validate(state, { type: 'PLACE', seat, spot }).ok);
}

/**
 * 点位综合评分：自身 EV + 抢位价值 − 现金压力。
 * hard 档会额外惩罚「把高价值点位让给对手」之外的浪费，并保留现金。
 */
function spotScore(state, seat, spot, lv) {
  const info = X.spotEV(state, spot, seat);
  if (!info) return -Infinity;
  let score = info.ev;

  const p = state.players[seat];

  // 现金压力：留够后续轮次的钱
  const roundsLeft = X.roundsLeft(state);
  const reserve = lv.key === 'hard' ? 3 : 2;
  if (p.cash - info.cost < reserve && roundsLeft > 1) score -= 2.5;

  // 保险：现金很少时才划算（先拿 10）
  if (spot.kind === 'insurance' && p.cash <= 6) score += 2;

  // hard：港口/船坞要结合「这个泊位实际能不能拿到」
  if (lv.key === 'hard' && (spot.kind === 'harbor' || spot.kind === 'dock')) {
    const idx = BERTH_KEYS.indexOf(spot.key);
    // 泊位越靠后越依赖运气，hard 档略微折价
    score -= idx * 0.35;
  }

  // 领航员：只有在本航程后段、船上有帮众时才值得
  if (spot.kind === 'pilot') {
    const crewOnBoard = state.vs.ships.reduce((n, s) => n + (s ? s.crew.length : 0), 0);
    if (crewOnBoard === 0) score -= 4;
  }

  return score;
}

/**
 * 前瞻评分：克隆状态、真的把帮众放下去，再比较「放」与「不放」的整航程期望差。
 *
 * 比 myopic 的 spotEV 强在两点：
 * 1. 分红稀释是双向的 —— 我上船会摊薄自己已有的帮众份额；
 * 2. 泊位按到达顺序分配，我占了 A 之后，对手就只能拿 B/C。
 * 这两点都只有在改过状态之后重新评估才看得见。
 */
function lookaheadScore(state, seat, spot) {
  const cloneState = JSON.parse(JSON.stringify(state));
  const res = E.apply(cloneState, { type: 'PLACE', seat, spot });
  if (!res.ok) return -Infinity;
  return X.voyageEV(cloneState, seat);
}

function decidePlace(state, seat, lv, rng) {
  const spots = placeSpots(state, seat);
  if (!spots.length) return { type: 'PASS_PLACE', seat };

  // hard 档：前瞻估值（放 vs 不放的整航程期望差）
  if (lv.key === 'hard' && lv.lookahead) {
    const passState = JSON.parse(JSON.stringify(state));
    let base = X.voyageEV(state, seat);
    if (E.apply(passState, { type: 'PASS_PLACE', seat }).ok) {
      base = X.voyageEV(passState, seat);
    }
    let bestSpot = null;
    let bestGain = 0.5; // 增益太小就不折腾
    spots.forEach((spot) => {
      const info = X.spotEV(state, spot, seat);
      if (!info) return;
      const after = lookaheadScore(state, seat, spot);
      if (after === -Infinity) return;
      // 净增益 = 放下后的整航程期望 − 放弃后的整航程期望 − 花的现金
      const gain = after - base - info.cost + (rng() - 0.5) * lv.noise;
      if (gain > bestGain) {
        bestGain = gain;
        bestSpot = spot;
      }
    });
    if (!bestSpot) return { type: 'PASS_PLACE', seat };
    return { type: 'PLACE', seat, spot: bestSpot };
  }

  let best = null;
  let bestScore = -Infinity;
  spots.forEach((spot) => {
    const s = spotScore(state, seat, spot, lv) + (rng() - 0.5) * 2 * lv.noise;
    if (s > bestScore) {
      bestScore = s;
      best = spot;
    }
  });

  // EV 太低就放弃，把帮众留到下一航程
  if (bestScore < 0.5) {
    if (lv.key === 'easy' && rng() < 0.4) {
      // 新手有时明知不划算也硬放
    } else {
      return { type: 'PASS_PLACE', seat };
    }
  }
  if (lv.key === 'easy' && rng() < lv.passBias) return { type: 'PASS_PLACE', seat };

  return { type: 'PLACE', seat, spot: best };
}

function decideArriveOrder(state, seat, lv, rng) {
  const pending = state.vs.pendingArrive;
  if (!pending || pending.length <= 1) {
    return { type: 'ARRIVE_ORDER', seat, order: pending ? pending.slice() : [] };
  }

  // 评估不同顺序下自己的收益（港务长自己也在局里）
  const perms = permutations(pending);
  const score = (order) => {
    const mod = { dest: {} };
    // 顺序决定泊位：先到的占 A
    order.forEach((lane, i) => {
      mod.dest[lane] = 'harbor';
      mod.pos = mod.pos || {};
      mod.pos[lane] = 99; // 已到港
    });
    return X.voyageEV(state, seat, mod);
  };
  // 用「我持股的船优先进港」作为主判据
  const mine = (lane) => {
    const ship = state.vs.ships[lane];
    const p = state.players[seat];
    let n = 0;
    for (let i = 0; i < p.shares.length; i++) {
      if (p.shares[i].goods === ship.goods && !p.shares[i].mortgaged) n++;
    }
    for (let i = 0; i < ship.crew.length; i++) if (ship.crew[i].seat === seat) n += 2;
    return n;
  };
  const order = bestByScore(perms, (o) => {
    let s = 0;
    o.forEach((lane, i) => {
      s += mine(lane) * (3 - i) * 4;
    });
    return s + (lv.noise > 0 ? 0 : 0) + score(o) * 0.01;
  }, rng, lv.noise * 0.5);
  return { type: 'ARRIVE_ORDER', seat, order };
}

function permutations(arr) {
  if (arr.length <= 1) return [arr.slice()];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = arr.slice(0, i).concat(arr.slice(i + 1));
    permutations(rest).forEach((p) => out.push([arr[i]].concat(p)));
  }
  return out;
}

function decidePirateBoard(state, seat, lv, rng) {
  const lanes = state.vs.boardLanes || [];
  // 候选要同时覆盖两种合法登船：船有空位直接登、船满且允许挤人时带 victimSlot。
  // 只过滤「无参数登船」会把船满的航线整条排除，AI 在第二轮（船常被放满）就只会跳过。
  const candidates = [];
  const actionOf = {};
  lanes.forEach((lane) => {
    const act = boardAction(state, seat, lane);
    if (act.type === 'PIRATE_BOARD' && E.validate(state, act).ok) {
      candidates.push(lane);
      actionOf[lane] = act;
    }
  });
  if (!candidates.length) return { type: 'PIRATE_SKIP', seat };

  // 登船收益：该船之后越线进港的概率 × 利润 / 登船后人数
  const k = X.roundsLeft(state);
  let best = null;
  let bestGain = 0;
  candidates.forEach((lane) => {
    const ship = state.vs.ships[lane];
    const o = X.shipOdds(ship.pos, k);
    const divisor = ship.crew.length + 1;
    const gain = (o.pOver * R.GOODS[ship.goods].profit) / divisor;
    const s = gain + (rng() - 0.5) * lv.noise;
    if (s > bestGain) {
      bestGain = s;
      best = lane;
    }
  });

  if (best === null || bestGain < 1.5) {
    if (lv.key === 'easy' && rng() < 0.3) return actionOf[candidates[0]];
    return { type: 'PIRATE_SKIP', seat };
  }
  return actionOf[best];
}

/**
 * 补全登船动作：船满时必须带上要挤掉的舱位，否则引擎会拒。
 * AI 的挑法很朴素 —— 挤掉最便宜舱位上的帮众（自己的帮众除外）。
 */
function boardAction(state, seat, lane) {
  const ship = state.vs.ships[lane];
  const free = E.cheapestFreeSlot(R.GOODS[ship.goods].slots, ship.crew);
  if (free >= 0) return { type: 'PIRATE_BOARD', seat, lane };
  const victims = E.ejectableCrew(ship);
  if (!victims.length) return { type: 'PIRATE_SKIP', seat };
  const notMine = victims.filter((c) => c.seat !== seat);
  const pick = (notMine.length ? notMine : victims)[0];
  return { type: 'PIRATE_BOARD', seat, lane, victimSlot: pick.slot };
}

function decidePiratePlunder(state, seat, lv, rng) {
  const vs = state.vs;
  const lane = vs.plunderQueue[vs.plunderPos];
  if (lane === undefined || lane === null) return null;

  // 进港：自己持股 / 有帮众在船上 → 涨价 + 港口泊位前移
  // 进坞：让保险代理买单，船坞帮众得钱
  const ship = vs.ships[lane];
  const p = state.players[seat];
  let mine = 0;
  for (let i = 0; i < p.shares.length; i++) {
    if (p.shares[i].goods === ship.goods && !p.shares[i].mortgaged) mine++;
  }
  let toHarbor = mine > 0;
  // 我在船坞有帮众就送进坞
  const myDock = BERTH_KEYS.filter((k) => vs.dockSlots[k] === seat).length;
  const myHarbor = BERTH_KEYS.filter((k) => vs.harborSlots[k] === seat).length;
  if (myDock > myHarbor && myHarbor === 0) toHarbor = false;
  if (mine > 0 && myDock === 0) toHarbor = true;

  if (lv.key === 'easy' && rng() < 0.35) toHarbor = !toHarbor;
  if (lv.key === 'normal' && rng() < 0.12) toHarbor = !toHarbor;
  return { type: 'PIRATE_DECIDE', seat, toHarbor };
}

function decidePilot(state, seat, lv, rng) {
  const vs = state.vs;
  const cur = vs.pilotQueue[vs.pilotPos];
  if (!cur || cur.seat !== seat) return null;

  const cands = X.candidatePilotMoves(state, cur.pilot);
  const base = X.voyageEV(state, seat);
  let best = null;
  let bestGain = 0.25; // 低于这个增益就不折腾
  cands.forEach((moves) => {
    const gain = X.voyageEV(state, seat, X.posModFor(state, moves)) - base;
    const s = gain + (rng() - 0.5) * lv.noise * 0.6;
    if (s > bestGain) {
      bestGain = s;
      best = moves;
    }
  });

  if (!best) {
    if (lv.key === 'easy' && rng() < 0.25 && cands.length) {
      return { type: 'PILOT_MOVE', seat, moves: pick(cands, rng) };
    }
    return { type: 'PILOT_SKIP', seat };
  }
  return { type: 'PILOT_MOVE', seat, moves: best };
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/**
 * 为某座位选一个动作。
 * @param {object} state 引擎状态
 * @param {number} seat
 * @param {string} level 'easy' | 'normal' | 'hard'
 * @param {function} [rng] 可复现随机源
 * @returns {object|null} 动作；null 表示该座位当前无需行动
 */
function decide(state, seat, level, rng) {
  const lv = LEVELS[level] || LEVELS.normal;
  const r = rng || Math.random;
  if (E.currentSeat(state) !== seat) return null;

  // 有闲钱先赎回抵押股（任何阶段都允许）
  if (lv.key !== 'easy') {
    const redeem = considerRedeem(state, seat);
    if (redeem && r() < 0.5) return redeem;
  }

  switch (state.phase) {
    case E.PHASE.AUCTION:
      return decideAuction(state, seat, lv, r);
    case E.PHASE.HM_BUY_SHARE:
      return decideBuyShare(state, seat, lv, r);
    case E.PHASE.HM_LOAD_CARGO:
      return decideLoadCargo(state, seat, lv, r);
    case E.PHASE.HM_PLACE_SHIPS:
      return decidePlaceShips(state, seat, lv, r);
    case E.PHASE.PLACE:
      return decidePlace(state, seat, lv, r);
    case E.PHASE.MOVE:
      if (state.vs.pendingArrive) return decideArriveOrder(state, seat, lv, r);
      return { type: 'ROLL', seat };
    case E.PHASE.PIRATE_BOARD:
      return decidePirateBoard(state, seat, lv, r);
    case E.PHASE.PIRATE_PLUNDER:
      return decidePiratePlunder(state, seat, lv, r);
    case E.PHASE.PILOT:
      return decidePilot(state, seat, lv, r);
    default:
      return null;
  }
}

/** 逐个取下一个 AI 动作（含自动进入下一航程），供 UI 循环调用 */
function stepAI(state, levels, rng) {
  if (state.phase === E.PHASE.PRICE_UP) return { type: '__NEXT_VOYAGE__' };
  if (state.phase === E.PHASE.GAME_OVER) return null;
  const seat = E.currentSeat(state);
  if (seat < 0) return null;
  const lv = levels[seat] || levels[0] || 'normal';
  return decide(state, seat, lv, rng);
}

module.exports = {
  LEVELS,
  decide,
  stepAI,
  makeRng,
  placeSpots,
  spotScore,
  considerRedeem
};
