/**
 * 《马尼拉》期望值估算（纯函数，不依赖小程序框架，可在 node 里直接跑）
 *
 * 用途：
 * 1. AI 决策 —— 比较各放置点位的期望收益、评估领航员移动的边际价值。
 * 2. 界面提示 —— 放置时显示每个点位的 EV，帮新手理解「为什么这个位置值」。
 *
 * 模型（有意简化，不是精确求解器）：
 * - 三艘船的骰子相互独立。剩余 k 轮移动时，用点数和分布算「越过 13 格」与「正好 13 格」的概率。
 * - 海盗仍在海盗船上时，最终正好停在 13 格的船会被劫掠；船长把它送进港还是进坞按各 50% 估计。
 * - 海盗登船会稀释货舱分红，按「第 2 轮结束时正好停在 13 格 × 登船意愿」估计。
 * - 股票按「终价 ≈ 当前价与 30 的中点」估值 —— 游戏会在任一货物涨到顶时结束。
 *
 * 所有金额单位：比索。
 */

const R = require('./rules-data');
const E = require('./engine');

const TRACK_MAX = R.SHIP.trackMax;
const TOTAL_MOVES = R.SHIP.moveRounds;
const BERTH_KEYS = ['A', 'B', 'C'];
const TOP_PRICE = R.PRICE_TRACK[R.PRICE_TRACK.length - 1];

/** 海盗船长把被劫的船送进港的估计概率（进坞则要保险代理买单） */
const PLUNDER_TO_HARBOR = 0.5;
/** 第 2 轮结束时，海盗愿意登船的估计概率 */
const PIRATE_BOARD_WILL = 0.85;
/** 股票终价落在「当前价 → 30」区间里的期望位置（仅在无实测数据时兜底） */
const SHARE_UPSIDE = 0.5;

/**
 * 实测终价表：某货物在价格轨第 i 档时，游戏结束时它的价格期望。
 * 由 400 局 AI 自对弈统计得到（见 tmp/calib.js 的输出）：
 *   起始 0 → 均值 16.8；5 → 18.0；10 → 20.9；20 → 25.7；30 → 30
 * 比「当前价与 30 的中点」更准，尤其区分了 0 档与 5 档（启发式会把两者估成一样）。
 */
const FINAL_PRICE = { 0: 16.8, 5: 18.0, 10: 20.9, 20: 25.7, 30: 30 };

// ---------------------------------------------------------------------------
// 骰子点数和分布
// ---------------------------------------------------------------------------

/** SUM_DIST[k][s] = k 颗骰子点数和为 s 的概率 */
const SUM_DIST = [];
(function buildSumDist() {
  SUM_DIST.push([1]); // 0 颗骰子：和必为 0
  for (let k = 1; k <= TOTAL_MOVES; k++) {
    const prev = SUM_DIST[k - 1];
    const cur = new Array(6 * k + 1).fill(0);
    for (let s = 0; s < prev.length; s++) {
      if (!prev[s]) continue;
      for (let d = 1; d <= 6; d++) cur[s + d] += prev[s] / 6;
    }
    SUM_DIST.push(cur);
  }
})();

function sumProb(k, s) {
  if (k < 0 || k >= SUM_DIST.length) return 0;
  const row = SUM_DIST[k];
  if (s < 0 || s >= row.length) return 0;
  return row[s];
}

/**
 * 从 pos 出发，再掷 k 轮后的落点分布。
 * @returns {{need:number, pOver:number, pExact:number, pShort:number}}
 *   need   距离 13 格还差多少
 *   pOver  越过 13 格（进港）的概率
 *   pExact 正好停在 13 格的概率
 *   pShort 仍不足 13 格（触礁进坞）的概率
 */
function shipOdds(pos, k) {
  const need = TRACK_MAX - pos;
  if (need < 0) return { need, pOver: 1, pExact: 0, pShort: 0 };

  // k 颗骰子的最小点数和是 k：need < k 时必然越线，直接返回确定值。
  // 否则浮点累加会给出 0.9999999999999999 这种「差一点」的假象。
  if (need < k) return { need, pOver: 1, pExact: 0, pShort: 0 };
  if (need === k) {
    // 恰好等于最小和：只有全掷 1 点才会正好停在 13 格
    const pExact = sumProb(k, need);
    return { need, pOver: clamp01(1 - pExact), pExact, pShort: 0 };
  }

  let pOver = 0;
  let pExact = 0;
  const row = SUM_DIST[k] || [];
  for (let s = 0; s < row.length; s++) {
    if (s > need) pOver += row[s];
    else if (s === need) pExact += row[s];
  }
  return { need, pOver: clamp01(pOver), pExact: clamp01(pExact), pShort: clamp01(1 - pOver - pExact) };
}

function clamp01(v) {
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

/** 到港概率速查表：arriveProbTable[k][pos] */
function arriveProbTable() {
  const table = {};
  for (let k = 0; k <= TOTAL_MOVES; k++) {
    table[k] = {};
    for (let pos = 0; pos <= TRACK_MAX; pos++) {
      const o = shipOdds(pos, k);
      table[k][pos] = o.pOver + o.pExact; // 无海盗时「正好 13」也算到港
    }
  }
  return table;
}

// ---------------------------------------------------------------------------
// 局面读取
// ---------------------------------------------------------------------------

function roundsLeft(state) {
  const vs = state.vs;
  return Math.max(0, TOTAL_MOVES - (vs.movesDone || 0));
}

function pirateCount(state) {
  const ps = state.vs.pirateSeats;
  if (!ps) return 0;
  return (ps.captain !== null ? 1 : 0) + (ps.mate !== null ? 1 : 0);
}

function shipByGoods(state, goods) {
  const ships = state.vs.ships || [];
  for (let i = 0; i < ships.length; i++) {
    if (ships[i] && ships[i].goods === goods) return ships[i];
  }
  return null;
}

function isAtSea(ship) {
  return !!ship && !ship.arrived && !ship.docked;
}

/** 放置轮信息：第几轮、是不是最后一轮 */
function placeRoundInfo(state) {
  const vs = state.vs;
  const step = state.script[vs.stepIndex];
  let lastPlace = -1;
  let total = 0;
  for (let i = 0; i < state.script.length; i++) {
    if (state.script[i].type === 'PLACE') {
      total++;
      lastPlace = i;
    }
  }
  return {
    round: step && step.type === 'PLACE' ? step.round : 0,
    isLast: vs.stepIndex === lastPlace,
    total
  };
}

// ---------------------------------------------------------------------------
// 单条航线的概率
// ---------------------------------------------------------------------------

/**
 * 某条航线的去向概率。
 * @param {object} [mod] 推演用覆盖：{ pos: {lane: n}, dest: {lane: 'harbor'|'dock'} }
 */
function laneOdds(state, lane, mod) {
  const vs = state.vs;
  const ship = vs.ships[lane];
  if (!ship) return null;

  if (ship.arrived) {
    return { pHarbor: 1, pDock: 0, pPlunder: 0, pCrewPaid: 1, pOver: 1, pExact: 0, done: 'harbor' };
  }
  if (ship.docked) {
    return { pHarbor: 0, pDock: 1, pPlunder: 0, pCrewPaid: 0, pOver: 0, pExact: 0, done: 'dock' };
  }

  const pos = mod && mod.pos && mod.pos[lane] !== undefined ? mod.pos[lane] : ship.pos;
  const k = roundsLeft(state);
  const o = shipOdds(pos, k);
  const n = pirateCount(state);

  // 海盗船长已决定去向（推演用）
  const forced = mod && mod.dest ? mod.dest[lane] : undefined;
  if (forced) {
    const pH = forced === 'harbor' ? o.pOver + o.pExact : 0;
    return {
      pHarbor: pH,
      pDock: 1 - pH,
      pPlunder: n > 0 ? o.pExact : 0,
      pCrewPaid: 0, // 被劫的船，帮众空手而归
      pOver: o.pOver,
      pExact: o.pExact,
      forced: true
    };
  }

  const pPlunder = n > 0 ? o.pExact : 0;
  const pHarbor = o.pOver + (n > 0 ? o.pExact * PLUNDER_TO_HARBOR : o.pExact);
  return {
    pHarbor,
    pDock: 1 - pHarbor,
    pPlunder,
    // 船上帮众能拿到分红的概率：正常到港；无海盗时「正好 13」也算到港
    pCrewPaid: o.pOver + (n > 0 ? 0 : o.pExact),
    pOver: o.pOver,
    pExact: o.pExact
  };
}

/**
 * 海盗登船稀释分红的期望人数（0~1）。
 * @param {number} [assumePirates] 推演时假设的海盗人数。
 *   评估「我要不要上海盗船」时必须传入 1，否则按当前 0 人算出 0，会漏掉登船分红这项收益。
 */
function pirateBoardChance(state, ship, assumePirates) {
  const vs = state.vs;
  const n = assumePirates === undefined ? pirateCount(state) : assumePirates;
  if (n === 0) return 0;
  if (!isAtSea(ship)) return 0;

  const done = vs.movesDone || 0;
  if (done >= 2) {
    // 第 2 轮已结束：只有正好停在 13 格的船才可能被登船
    return ship.pos === TRACK_MAX ? PIRATE_BOARD_WILL : 0;
  }
  // 第 2 轮还没掷：算「第 2 轮结束时正好停在 13 格」的概率
  const k2 = 2 - done;
  const need = TRACK_MAX - ship.pos;
  const p = k2 > 0 ? sumProb(k2, need) : need === 0 ? 1 : 0;
  return p * PIRATE_BOARD_WILL;
}

/** 货舱分红人数：现有帮众 + 新增 + 期望登船海盗 */
function crewDivisor(state, ship, extra, assumePirates) {
  const base = ship.crew.length + (extra || 0);
  return Math.max(1, base + pirateBoardChance(state, ship, assumePirates));
}

// ---------------------------------------------------------------------------
// 泊位占用分布
// ---------------------------------------------------------------------------

function countDist(ps) {
  let d = [1];
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    const nd = new Array(d.length + 1).fill(0);
    for (let k = 0; k < d.length; k++) {
      nd[k] += d[k] * (1 - p);
      nd[k + 1] += d[k] * p;
    }
    d = nd;
  }
  return d;
}

function probAtLeast(dist, k) {
  let p = 0;
  for (let i = k; i < dist.length; i++) p += dist[i];
  return p;
}

/**
 * 进港 / 进坞的船数分布。泊位按到达顺序分配（A→B→C），
 * 所以「泊位 X 有船」等价于「进港船数 ≥ X 的序号」。
 */
function berthOdds(state, mod) {
  const lanes = [0, 1, 2].filter((i) => state.vs.ships[i]);
  const pH = [];
  const pD = [];
  lanes.forEach((i) => {
    const o = laneOdds(state, i, mod);
    pH.push(o.pHarbor);
    pD.push(o.pDock);
  });
  return { harbor: countDist(pH), dock: countDist(pD) };
}

/** 船坞修理费总额的期望（按进坞船数逐格累加） */
function expectedDockRepair(dockDist) {
  let total = 0;
  for (let k = 1; k < dockDist.length; k++) {
    let sum = 0;
    for (let j = 0; j < k && j < BERTH_KEYS.length; j++) sum += R.BERTHS[BERTH_KEYS[j]].reward;
    total += dockDist[k] * sum;
  }
  return total;
}

// ---------------------------------------------------------------------------
// 股票估值
// ---------------------------------------------------------------------------

/**
 * 一张股票的期望终价。
 *
 * 注意用「价格轨上的档位」查表，不能先套最低买入价（5）：
 * 0 档和 5 档的买入价都是 5（最低价保护），但实测终价分别是 16.8 和 18.0。
 * 早期版本先 max(5, price) 再查表，把 0 档也查成了 18，丢掉了这个差异。
 */
function shareHoldValue(state, goods) {
  const trackPrice = state.prices[goods];
  if (trackPrice >= TOP_PRICE) return TOP_PRICE;
  if (FINAL_PRICE[trackPrice] !== undefined) return FINAL_PRICE[trackPrice];
  const base = Math.max(R.SHARE.minPrice, trackPrice);
  return base + (TOP_PRICE - base) * SHARE_UPSIDE;
}

// ---------------------------------------------------------------------------
// 点位期望值
// ---------------------------------------------------------------------------

function spotLabel(spot) {
  if (!spot) return '';
  if (spot.kind === 'cargo') return `${R.GOODS[spot.goods].name}货舱`;
  if (spot.kind === 'harbor') return `港口 ${spot.key}`;
  if (spot.kind === 'dock') return `船坞 ${spot.key}`;
  if (spot.kind === 'pirate') return R.PIRATE.slots.find((s) => s.key === spot.key).name;
  if (spot.kind === 'pilot') return R.PILOT[spot.key].name;
  if (spot.kind === 'insurance') return R.INSURANCE.name;
  return spot.kind;
}

/**
 * 在某个点位放一个帮众的期望净收益。
 * @returns {null|{ev:number, cost:number, gross:number, payProb?:number, note?:string}}
 */
function spotEV(state, spot, seat) {
  const vs = state.vs;
  if (!spot) return null;

  switch (spot.kind) {
    case 'cargo': {
      const ship = shipByGoods(state, spot.goods);
      if (!ship || !isAtSea(ship)) return null;
      const slots = R.GOODS[spot.goods].slots;
      const free = E.cheapestFreeSlot(slots, ship.crew);
      if (free < 0) return null;
      const cost = slots[free];
      const odds = laneOdds(state, ship.lane);
      const divisor = crewDivisor(state, ship, 1);
      const gross = (odds.pCrewPaid * R.GOODS[ship.goods].profit) / divisor;
      return { ev: gross - cost, cost, gross, payProb: odds.pCrewPaid, divisor };
    }

    case 'harbor':
    case 'dock': {
      if (!BERTH_KEYS.includes(spot.key)) return null;
      const list = spot.kind === 'harbor' ? vs.harborSlots : vs.dockSlots;
      if (list[spot.key] !== null) return null;
      const cost = R.BERTHS[spot.key].cost;
      const berths = berthOdds(state);
      const dist = spot.kind === 'harbor' ? berths.harbor : berths.dock;
      const idx = BERTH_KEYS.indexOf(spot.key);
      const payProb = probAtLeast(dist, idx + 1);
      const gross = payProb * R.BERTHS[spot.key].reward;
      return { ev: gross - cost, cost, gross, payProb };
    }

    case 'pirate': {
      const def = R.PIRATE.slots.find((s) => s.key === spot.key);
      if (!def || vs.pirateSeats[spot.key] !== null) return null;
      const cost = def.cost;
      const n = pirateCount(state) + 1; // 我加入后的海盗人数
      const k = roundsLeft(state);

      // 劫掠收益：任一在航的船最终正好停在 13 格
      let plunder = 0;
      let board = 0;
      for (let i = 0; i < 3; i++) {
        const ship = vs.ships[i];
        if (!isAtSea(ship)) continue;
        const profit = R.GOODS[ship.goods].profit;
        const o = shipOdds(ship.pos, k);
        plunder += (o.pExact * profit) / n;
        // 登船后作为帮众分红：必须按「已有我」假设海盗人数，否则这项恒为 0
        const slots = R.GOODS[ship.goods].slots;
        if (E.cheapestFreeSlot(slots, ship.crew) >= 0) {
          const pBoard = pirateBoardChance(state, ship, n);
          board += (pBoard * (o.pOver * profit)) / (ship.crew.length + 1);
        }
      }
      const gross = plunder + board;
      return { ev: gross - cost, cost, gross, plunder, board, note: '劫掠 + 登船分红' };
    }

    case 'pilot': {
      const def = R.PILOT[spot.key];
      if (!def || vs.pilotSeats[spot.key] !== null) return null;
      const cost = def.cost;
      const base = voyageEV(state, seat);
      let best = 0;
      candidatePilotMoves(state, spot.key).forEach((moves) => {
        const gain = voyageEV(state, seat, posModFor(state, moves)) - base;
        if (gain > best) best = gain;
      });
      return { ev: best - cost, cost, gross: best, note: '移动船只带来的边际收益' };
    }

    case 'insurance': {
      if (vs.insurer !== null) return null;
      const repair = expectedDockRepair(berthOdds(state).dock);
      const gross = R.INSURANCE.advance - repair;
      return { ev: gross, cost: 0, gross, note: `预支 ${R.INSURANCE.advance}，期望赔付 ${repair.toFixed(1)}` };
    }

    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// 整航程期望（领航员 / 海盗船长决策用）
// ---------------------------------------------------------------------------

function posModFor(state, moves) {
  const pos = {};
  moves.forEach((mv) => {
    const ship = state.vs.ships[mv.lane];
    if (ship) pos[mv.lane] = ship.pos + mv.delta;
  });
  return { pos };
}

/** 领航员可选的移动方案 */
function candidatePilotMoves(state, pilotKey) {
  const lanes = [0, 1, 2].filter((i) => isAtSea(state.vs.ships[i]));
  const out = [];
  if (pilotKey === 'small') {
    lanes.forEach((l) => {
      out.push([{ lane: l, delta: 1 }]);
      out.push([{ lane: l, delta: -1 }]);
    });
    return out;
  }
  lanes.forEach((l) => {
    [1, -1, 2, -2].forEach((d) => out.push([{ lane: l, delta: d }]));
  });
  for (let i = 0; i < lanes.length; i++) {
    for (let j = i + 1; j < lanes.length; j++) {
      [1, -1].forEach((d1) => {
        [1, -1].forEach((d2) => {
          out.push([
            { lane: lanes[i], delta: d1 },
            { lane: lanes[j], delta: d2 }
          ]);
        });
      });
    }
  }
  return out;
}

/**
 * 某座位在本航程剩余部分的期望收益（不含现金）。
 * 领航员移动、海盗船长决定去向都靠它比较前后差值。
 */
function voyageEV(state, seat, mod) {
  const vs = state.vs;
  if (!vs || !vs.ships || !vs.ships[0]) return 0;
  const p = state.players[seat];
  let total = 0;

  // 1) 货舱分红
  for (let i = 0; i < 3; i++) {
    const ship = vs.ships[i];
    if (!ship) continue;
    let mine = 0;
    for (let c = 0; c < ship.crew.length; c++) if (ship.crew[c].seat === seat) mine++;
    if (!mine) continue;
    const odds = laneOdds(state, i, mod);
    const divisor = crewDivisor(state, ship, 0);
    total += (mine * odds.pCrewPaid * R.GOODS[ship.goods].profit) / divisor;
  }

  // 2) 港口 / 船坞
  const berths = berthOdds(state, mod);
  BERTH_KEYS.forEach((key, idx) => {
    if (vs.harborSlots[key] === seat) total += probAtLeast(berths.harbor, idx + 1) * R.BERTHS[key].reward;
    if (vs.dockSlots[key] === seat) total += probAtLeast(berths.dock, idx + 1) * R.BERTHS[key].reward;
  });

  // 3) 海盗（仍在海盗船上的）
  const n = pirateCount(state);
  if (n > 0 && (vs.pirateSeats.captain === seat || vs.pirateSeats.mate === seat)) {
    const k = roundsLeft(state);
    for (let i = 0; i < 3; i++) {
      const ship = vs.ships[i];
      if (!isAtSea(ship)) continue;
      const pos = mod && mod.pos && mod.pos[i] !== undefined ? mod.pos[i] : ship.pos;
      const o = shipOdds(pos, k);
      total += (o.pExact * R.GOODS[ship.goods].profit) / n;
    }
  }

  // 4) 保险代理
  if (vs.insurer === seat) {
    total += R.INSURANCE.advance - expectedDockRepair(berths.dock);
  }

  // 5) 持股涨价
  for (let i = 0; i < p.shares.length; i++) {
    const s = p.shares[i];
    if (s.mortgaged) continue;
    const ship = shipByGoods(state, s.goods);
    if (!ship) continue;
    const idx = R.PRICE_TRACK.indexOf(state.prices[s.goods]);
    if (idx < 0 || idx >= R.PRICE_TRACK.length - 1) continue;
    const step = R.PRICE_TRACK[idx + 1] - state.prices[s.goods];
    total += laneOdds(state, ship.lane, mod).pHarbor * step;
  }

  return total;
}

/** 海盗留在海盗船上时的期望劫掠收益 */
function plunderEV(state, pirateTotal) {
  const n = pirateTotal === undefined ? pirateCount(state) : pirateTotal;
  if (n <= 0) return 0;
  const k = roundsLeft(state);
  let total = 0;
  for (let i = 0; i < 3; i++) {
    const ship = state.vs.ships[i];
    if (!isAtSea(ship)) continue;
    const o = shipOdds(ship.pos, k);
    total += (o.pExact * R.GOODS[ship.goods].profit) / n;
  }
  return total;
}

// ---------------------------------------------------------------------------
// 港务长估值
// ---------------------------------------------------------------------------

/**
 * 港务长位置的毛价值（比索）：买股选择权 + 装货选择权 + 摆船选择权 + 先手放置 + 掷骰权。
 *
 * 实测校准（tmp/hm_bid_value.js，800 局 4 人局）：
 *   强制首航以固定价 X 成交、其余自由竞拍时，seat0 相对对照组的终局财富差为
 *   X=1 → +10.6，X=2 → +9.6，X=3 → +8.7，X=5 → +6.3，X=8 → +3.4，X=10 → +0.5
 *   斜率约 −1/比索，说明毛价值 ≈ 10.6 + 1 ≈ 11.6，出价超过这个数就在亏钱。
 *   早期用「4 + 买股选择权×0.6 + 3」的启发式会估到 12~16，导致 AI 出价过高反而亏损。
 *
 * 这里用「固定基数 + 持股相关的加成」近似：持有某货物股票时，港务长能优先装它、
 * 把它摆在好位置，这部分随持股线性增加。
 */
const HM_BASE_VALUE = 9.5;
const HM_SHARE_BONUS = 1.2;

function harborMasterValue(state, seat) {
  const p = state.players[seat];
  let v = HM_BASE_VALUE;

  // 持股加成：持有高利润货物的股票，港务长能通过装货/摆船把它推上去
  const held = {};
  for (let i = 0; i < p.shares.length; i++) {
    const s = p.shares[i];
    if (s.mortgaged) continue;
    held[s.goods] = (held[s.goods] || 0) + 1;
  }
  let best = 0;
  R.GOODS_ORDER.forEach((g) => {
    if (!held[g]) return;
    const bonus = held[g] * (R.GOODS[g].profit / 30) * HM_SHARE_BONUS;
    if (bonus > best) best = bonus;
  });
  v += best;

  // 公开堆里有明显低估的股票时，买股选择权额外值钱
  let option = 0;
  R.GOODS_ORDER.forEach((g) => {
    if (state.market[g] <= 0) return;
    const margin = shareHoldValue(state, g) - E.sharePrice(state, g);
    if (margin > option) option = margin;
  });
  v += option * 0.25;

  return v;
}

/** 装货方案打分：让自家持股的货物上船 + 高利润货物给帮众位更多价值 */
function cargoChoiceScore(state, seat, goodsList) {
  const p = state.players[seat];
  let s = 0;
  goodsList.forEach((g) => {
    const idx = R.PRICE_TRACK.indexOf(state.prices[g]);
    const step = idx >= 0 && idx < R.PRICE_TRACK.length - 1 ? R.PRICE_TRACK[idx + 1] - state.prices[g] : 0;
    let mine = 0;
    for (let i = 0; i < p.shares.length; i++) {
      if (p.shares[i].goods === g && !p.shares[i].mortgaged) mine++;
    }
    s += mine * step * 0.6;
    s += R.GOODS[g].profit * 0.12;
  });
  return s;
}

/** 摆船方案打分：把起点押在自家持股、利润高的船上 */
function shipStartScore(state, seat, starts) {
  const p = state.players[seat];
  let s = 0;
  for (let i = 0; i < 3; i++) {
    const ship = state.vs.ships[i];
    if (!ship) continue;
    const o = shipOdds(starts[i], TOTAL_MOVES);
    const pArrive = o.pOver + o.pExact; // 摆船时海盗还没上船
    let mine = 0;
    for (let k = 0; k < p.shares.length; k++) {
      if (p.shares[k].goods === ship.goods && !p.shares[k].mortgaged) mine++;
    }
    s += pArrive * (R.GOODS[ship.goods].profit * 0.25 + mine * 6);
  }
  return s;
}

module.exports = {
  SUM_DIST,
  FINAL_PRICE,
  HM_BASE_VALUE,
  sumProb,
  shipOdds,
  arriveProbTable,
  roundsLeft,
  pirateCount,
  shipByGoods,
  isAtSea,
  placeRoundInfo,
  laneOdds,
  pirateBoardChance,
  crewDivisor,
  berthOdds,
  expectedDockRepair,
  probAtLeast,
  shareHoldValue,
  spotLabel,
  spotEV,
  candidatePilotMoves,
  posModFor,
  voyageEV,
  plunderEV,
  harborMasterValue,
  cargoChoiceScore,
  shipStartScore
};
