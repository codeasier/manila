/**
 * 《马尼拉》规则引擎 v2（纯逻辑，不依赖小程序框架，可在 node 里直接跑测试）
 *
 * 设计：
 * 1. 脚本驱动：每航程的「放置/移动」顺序由 script 显式给出（3 人局与 4/5 人局不同），
 *    避免用计数器推导轮次时出错。
 * 2. 所有改动走 apply(action)，便于回放、联机同步与单元测试。
 * 3. 隐藏信息：股票为暗牌，viewOf(state, seat) 只暴露该座位可见的内容。
 * 4. 存疑点做成 config 开关，不写死（见 DEFAULT_CONFIG 与 rules-data.OPEN_QUESTIONS）。
 *
 * ⚠️ 数值来自 rules-data.js；若与官方规则书有出入，以官方为准。
 */

const R = require('./rules-data');

const GOODS_KEYS = R.GOODS_ORDER;
const BERTH_KEYS = ['A', 'B', 'C'];
const TRACK_MAX = R.SHIP.trackMax;
const TOP_PRICE = R.PRICE_TRACK[R.PRICE_TRACK.length - 1];

// ---------------------------------------------------------------------------
// 阶段
// ---------------------------------------------------------------------------

const PHASE = {
  AUCTION: 'AUCTION',
  HM_BUY_SHARE: 'HM_BUY_SHARE',
  HM_LOAD_CARGO: 'HM_LOAD_CARGO',
  HM_PLACE_SHIPS: 'HM_PLACE_SHIPS',
  PLACE: 'PLACE',
  MOVE: 'MOVE',
  PIRATE_BOARD: 'PIRATE_BOARD',
  PILOT: 'PILOT',
  PIRATE_PLUNDER: 'PIRATE_PLUNDER',
  PRICE_UP: 'PRICE_UP',
  GAME_OVER: 'GAME_OVER'
};

/** 存疑点开关，默认取更严格/更保守的一侧 */
const DEFAULT_CONFIG = {
  // 新局默认使用修订规则；旧存档和旧房间重建时显式传入 1。
  rulesVersion: 2,
  /** Q1：放弃放置后是否整个航程都不能再放 */
  passLocksWholeVoyage: true,
  /** Q2：海盗登船空出的海盗船位，后续放置轮能否再放人 */
  pirateSeatReopenAfterBoard: true,
  /** Q4：港口占满后进港的船是否直接进船坞 */
  overflowToDock: true,
  /** Q7：平分余数归属 'bank' | 'harborMaster' */
  remainderTo: 'bank',
  /**
   * 海盗登船变体（官方规则书末尾的变体规则，默认开启）：
   * 船满时允许挤掉船上一名帮众登船，但有两条硬约束 ——
   *   ① 其他停在 13 格的船还有空位时必须先填满空位，不许直接挤人；
   *   ② 不能挤掉刚登船的海盗（第二位海盗不能取代刚上船的海盗船长）。
   * 关掉它就退回基础规则：船满则不能登船。
   */
  pirateBoardingVariant: true
};

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/** 可复现伪随机（mulberry32） */
function createRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rollDie(rng) {
  return Math.floor(rng() * 6) + 1;
}

function shuffle(arr, rng) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = out[i];
    out[i] = out[j];
    out[j] = t;
  }
  return out;
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function unmortgagedCount(p) {
  let n = 0;
  for (let i = 0; i < p.shares.length; i++) if (!p.shares[i].mortgaged) n++;
  return n;
}

/** 脚本：一次航程内「放置 / 移动 / 领航员」的顺序 */
function buildScript(playerCount) {
  if (playerCount === 3) {
    return [
      { type: 'PLACE', round: 1 },
      { type: 'PLACE', round: 2 },
      { type: 'MOVE', round: 1 },
      { type: 'PLACE', round: 3 },
      { type: 'MOVE', round: 2 },
      { type: 'PLACE', round: 4 },
      { type: 'PILOT' },
      { type: 'MOVE', round: 3 }
    ];
  }
  return [
    { type: 'PLACE', round: 1 },
    { type: 'MOVE', round: 1 },
    { type: 'PLACE', round: 2 },
    { type: 'MOVE', round: 2 },
    { type: 'PLACE', round: 3 },
    { type: 'PILOT' },
    { type: 'MOVE', round: 3 }
  ];
}

// ---------------------------------------------------------------------------
// 建局
// ---------------------------------------------------------------------------

/**
 * @param {object} opts
 * @param {number} opts.playerCount 3–5
 * @param {string[]} [opts.names]
 * @param {number} [opts.seed]
 * @param {object} [opts.config]
 * @param {number} [opts.firstBidder] 首航起拍座位，默认 0
 */
function createGame(opts) {
  const playerCount = opts.playerCount;
  if (!Number.isInteger(playerCount) || playerCount < 3 || playerCount > 5) {
    throw new Error('马尼拉仅支持 3–5 人局');
  }
  const rng = createRng(opts.seed === undefined ? 1 : opts.seed);
  const config = Object.assign({}, DEFAULT_CONFIG, opts.config || {});
  const first = opts.firstBidder === undefined ? 0 : opts.firstBidder;

  // 股票：20 张（每种 5 张）全部参与。洗匀后每人暗发 2 张，
  // 剩下的按货物种类公开摆在板边。
  // 依据官方英文规则书原文 "Each player gets 2 of the well shuffled shares ...
  // Now sort all remaining shares by ware"，图 2a 示例四列张数不等
  // （肉豆蔻 3 / 丝绸 2 / 人参 3 / 玉 4 = 12 张，即 4 人局 20−8），
  // 说明剩余量取决于随机发牌，不是「每种固定 3 张」。
  const pool = [];
  GOODS_KEYS.forEach((g) => {
    for (let i = 0; i < R.SHARE.perGoods; i++) pool.push(g);
  });
  const dealt = shuffle(pool, rng);

  const players = [];
  let cursor = 0;
  for (let s = 0; s < playerCount; s++) {
    const shares = [];
    for (let i = 0; i < R.SHARE.dealEach; i++) {
      shares.push({ goods: dealt[cursor++], mortgaged: false });
    }
    players.push({
      seat: s,
      name: (opts.names && opts.names[s]) || `玩家${s + 1}`,
      cash: R.START.cash,
      shares,
      accomplices: playerCount === 3 ? R.START.accomplices3P : R.START.accomplices,
      passedThisVoyage: false
    });
  }

  // 公开堆：20 张发完之后剩下的全部牌，按货物种类公开摆放。
  const market = {};
  GOODS_KEYS.forEach((g) => (market[g] = 0));
  for (let i = cursor; i < dealt.length; i++) market[dealt[i]] += 1;
  const prices = {};
  GOODS_KEYS.forEach((g) => (prices[g] = R.PRICE_TRACK[0]));

  const state = {
    version: 2,
    config,
    playerCount,
    script: buildScript(playerCount),
    voyage: 0,
    phase: PHASE.AUCTION,
    players,
    market,
    prices,
    bank: 0,
    harborMaster: first,
    lastHarborMaster: first,
    log: [],
    vs: null
  };

  Object.defineProperty(state, '_rng', { value: rng, enumerable: false, writable: true });
  startVoyage(state);
  return state;
}

function startVoyage(state) {
  state.voyage += 1;
  state.players.forEach((p) => {
    p.passedThisVoyage = false;
    p.accomplices = state.playerCount === 3 ? R.START.accomplices3P : R.START.accomplices;
  });

  state.vs = {
    stepIndex: 0,
    // 已完成的掷骰次数。用于精确计算「还剩几轮移动」——
    // 不能从 stepIndex 反推：海盗登船阶段 stepIndex 仍停在第 2 轮移动上，但骰子已经掷过。
    movesDone: 0,
    // 拍卖
    auction: {
      currentBid: 0,
      highBidder: null,
      active: state.players.map(() => true),
      turn: state.lastHarborMaster
    },
    shareBought: false,
    ships: [null, null, null],
    // 放置
    placeQueue: [],
    placePos: 0,
    // 海盗船席位
    pirateSeats: { captain: null, mate: null },
    // 海盗登船后空出来的席位。配置 pirateSeatReopenAfterBoard 为 false 时，
    // 这些席位本航程不再接受放置（存疑点 Q2）。
    pirateClosed: { captain: false, mate: false },
    // 领航员席位
    pilotSeats: { small: null, big: null },
    pilotQueue: [],
    pilotPos: 0,
    // 保险
    insurer: null,
    // 帮众位
    harborSlots: { A: null, B: null, C: null },
    dockSlots: { A: null, B: null, C: null },
    // 泊位占用（按到达顺序）
    harbor: [],
    dock: [],
    // 登船 / 劫掠
    boardQueue: [],
    boardPos: 0,
    plunderQueue: [],
    plunderPos: 0,
    plunderDecisions: {},
    dice: null, // 由 ROLL 写入；跨步骤保留，供 UI 展示上一次掷骰结果
    settle: null
  };

  state.phase = PHASE.AUCTION;
  pushLog(state, `—— 第 ${state.voyage} 航程 ——`);
}

function pushLog(state, text, loan) {
  const row = { voyage: state.voyage, phase: state.phase, text };
  if (loan) row.loan = loan;
  state.log.push(row);
}

function logFor(state, seat) {
  return state.log.map(({ voyage, phase, text, loan }) => {
    if (loan) {
      if (loan.seat === seat) text = text.replace(/ 股票，(借入|花费) (\d+)$/, ` ${R.GOODS[loan.goods].name} 股票，$1 $2`);
    } else {
      // 旧记录只有姓名，同名时无法确认归属，按公开信息展示。
      const old = /^([\s\S]*) (抵押|赎回) \S+ (股票，(?:借入|花费) \d+)$/.exec(text);
      if (old) {
        const owners = state.players.filter(p => p.name === old[1]);
        if (owners.length !== 1 || owners[0].seat !== seat) text = `${old[1]} ${old[2]} ${old[3]}`;
      }
    }
    return { voyage, phase, text };
  });
}

function pname(state, seat) {
  return state.players[seat].name;
}

// ---------------------------------------------------------------------------
// 视图（隐藏信息）
// ---------------------------------------------------------------------------

/** 只暴露 seat 可见的信息：他人股票只给张数与抵押数 */
function viewOf(state, seat) {
  const v = clone(state);
  // 对比购股前后的库存可推断暗牌；购买校验只用原始状态。
  delete v.market;
  v.log = logFor(state, seat);
  v.players = state.players.map((p) => {
    const mine = p.seat === seat;
    return {
      seat: p.seat,
      name: p.name,
      cash: p.cash,
      accomplices: p.accomplices,
      passedThisVoyage: p.passedThisVoyage,
      shareCount: p.shares.length,
      mortgagedCount: p.shares.length - unmortgagedCount(p),
      shares: mine ? p.shares.map((s) => ({ goods: s.goods, mortgaged: s.mortgaged })) : undefined
    };
  });
  v.me = seat;
  return v;
}

// ---------------------------------------------------------------------------
// 派生查询
// ---------------------------------------------------------------------------

function sharePrice(state, goods) {
  return Math.max(R.SHARE.minPrice, state.prices[goods]);
}

/** 货舱最便宜的空位索引，-1 表示已满 */
function cheapestFreeSlot(slots, crew) {
  const taken = {};
  for (let i = 0; i < crew.length; i++) taken[crew[i].slot] = true;
  for (let i = 0; i < slots.length; i++) if (!taken[i]) return i;
  return -1;
}

/**
 * 海盗挤人时可替换的帮众（官方变体：不能取代刚登船的海盗）。
 * 返回船上的非海盗帮众，按舱位下标升序。
 */
function ejectableCrew(ship) {
  if (!ship) return [];
  return ship.crew.filter((c) => !c.isPirate).sort((a, b) => a.slot - b.slot);
}

/**
 * 官方变体的第一条硬约束：停在 13 格的其他船还有空位时，必须先填满空位，
 * 只有所有船都没空位了才可以挤掉帮众。
 */
function mustFillFreeFirst(state) {
  const vs = state.vs;
  for (let i = 0; i < 3; i++) {
    const ship = vs.ships[i];
    if (!ship || !isAtSea(ship) || ship.pos !== TRACK_MAX) continue;
    if (cheapestFreeSlot(R.GOODS[ship.goods].slots, ship.crew) >= 0) return true;
  }
  return false;
}

function shipOf(state, lane) {
  return state.vs.ships[lane];
}

function shipByGoods(state, goods) {
  for (let i = 0; i < 3; i++) {
    const s = state.vs.ships[i];
    if (s && s.goods === goods) return s;
  }
  return null;
}

function isAtSea(ship) {
  return !!ship && !ship.arrived && !ship.docked;
}

/** 该座位本航程是否还能放帮众 */
function canStillPlace(state, seat) {
  const p = state.players[seat];
  if (p.accomplices <= 0) return false;
  if (p.passedThisVoyage) return false;
  return true;
}

/** 可支付上限：现金 + 未抵押股票 × 借款额 */
function payable(state, seat) {
  const p = state.players[seat];
  return p.cash + unmortgagedCount(p) * R.LOAN.borrow;
}

/**
 * 盲乘客判定（官方 Blind Passenger）：
 *   现金为 0、且没有未抵押股票可借 → 只能免费上船。
 * 注意股票可以随时抵押换钱，所以只要有未抵押股票就还不算盲乘客。
 */
function isBlindPassenger(p) {
  return p.cash <= 0 && unmortgagedCount(p) === 0;
}

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

function ok() {
  return { ok: true };
}
function fail(reason) {
  return { ok: false, reason };
}

function validate(state, action) {
  if (!action || typeof action.type !== 'string') return fail('动作格式错误');
  const p = state.players[action.seat];
  if (!p) return fail('座位不存在');
  const vs = state.vs;

  // 借款类动作任何时候都可执行
  if (action.type === 'MORTGAGE' || action.type === 'REDEEM') {
    return validateLoan(state, action);
  }

  switch (action.type) {
    // ---------- 拍卖 ----------
    case 'BID': {
      if (state.phase !== PHASE.AUCTION) return fail('当前不在拍卖阶段');
      const a = vs.auction;
      if (!a.active[action.seat]) return fail('你已放弃出价');
      if (a.turn !== action.seat) return fail('还没轮到你出价');
      if (!Number.isInteger(action.amount) || action.amount < 1) return fail('出价必须是 ≥1 的整数');
      if (action.amount <= a.currentBid) return fail(`出价必须高于 ${a.currentBid}`);
      const cap = payable(state, action.seat);
      if (action.amount > cap) return fail(`出价不能超过可支付上限 ${cap}`);
      return ok();
    }
    case 'PASS_AUCTION': {
      if (state.phase !== PHASE.AUCTION) return fail('当前不在拍卖阶段');
      const a = vs.auction;
      if (!a.active[action.seat]) return fail('你已经放弃过');
      if (a.turn !== action.seat) return fail('还没轮到你');
      return ok();
    }

    // ---------- 港务长履职 ----------
    case 'BUY_SHARE': {
      if (state.phase !== PHASE.HM_BUY_SHARE) return fail('当前不在买股票阶段');
      if (action.seat !== state.harborMaster) return fail('只有港务长可以买股票');
      if (vs.shareBought) return fail('本航程已决定过股票');
      if (!GOODS_KEYS.includes(action.goods)) return fail('货物种类不合法');
      if (state.market[action.goods] <= 0) return fail('该货物股票已售罄');
      const price = sharePrice(state, action.goods);
      if (payable(state, action.seat) < price) return fail(`现金与可借额度不足（需要 ${price}）`);
      return ok();
    }
    case 'SKIP_SHARE': {
      if (state.phase !== PHASE.HM_BUY_SHARE) return fail('当前不在买股票阶段');
      if (action.seat !== state.harborMaster) return fail('只有港务长可以决定');
      if (vs.shareBought) return fail('本航程已决定过股票');
      return ok();
    }
    case 'LOAD_CARGO': {
      if (state.phase !== PHASE.HM_LOAD_CARGO) return fail('当前不在装货阶段');
      if (action.seat !== state.harborMaster) return fail('只有港务长可以装货');
      if (!Array.isArray(action.goods) || action.goods.length !== 3) return fail('必须选择 3 种货物');
      if (new Set(action.goods).size !== 3) return fail('3 种货物不能重复');
      if (!action.goods.every((g) => GOODS_KEYS.includes(g))) return fail('货物种类不合法');
      return ok();
    }
    case 'PLACE_SHIPS': {
      if (state.phase !== PHASE.HM_PLACE_SHIPS) return fail('当前不在摆船阶段');
      if (action.seat !== state.harborMaster) return fail('只有港务长可以摆船');
      const starts = action.starts;
      if (!Array.isArray(starts) || starts.length !== 3) return fail('需要 3 个起点');
      if (!starts.every((s) => Number.isInteger(s) && s >= R.SHIP.startMin && s <= R.SHIP.startMax)) {
        return fail(`起点必须是 ${R.SHIP.startMin}–${R.SHIP.startMax} 的整数`);
      }
      const sum = starts[0] + starts[1] + starts[2];
      if (sum !== R.SHIP.startSum) return fail(`三个起点之和必须等于 ${R.SHIP.startSum}，当前为 ${sum}`);
      return ok();
    }

    // ---------- 放置 ----------
    case 'PLACE': {
      if (state.phase !== PHASE.PLACE) return fail('当前不在放置阶段');
      if (vs.placeQueue[vs.placePos] !== action.seat) return fail('还没轮到你');
      if (!canStillPlace(state, action.seat)) return fail('你本航程已无法放置');
      return validateSpot(state, action);
    }
    case 'PASS_PLACE': {
      if (state.phase !== PHASE.PLACE) return fail('当前不在放置阶段');
      if (vs.placeQueue[vs.placePos] !== action.seat) return fail('还没轮到你');
      return ok();
    }

    // ---------- 移动 ----------
    case 'ROLL': {
      if (state.phase !== PHASE.MOVE) return fail('当前不在移动阶段');
      if (action.seat !== state.harborMaster) return fail('只有港务长可以掷骰');
      return ok();
    }

    // ---------- 海盗 ----------
    case 'PIRATE_BOARD': {
      if (state.phase !== PHASE.PIRATE_BOARD) return fail('当前不在海盗登船阶段');
      const cur = vs.boardQueue[vs.boardPos];
      if (!cur || cur.seat !== action.seat) return fail('还没轮到你');
      const ship = shipOf(state, action.lane);
      if (!ship || !isAtSea(ship)) return fail('该航线没有在航的船');
      if (ship.pos !== TRACK_MAX) return fail('只有正好停在 13 格的船才能登船');
      const slots = R.GOODS[ship.goods].slots;
      if (cheapestFreeSlot(slots, ship.crew) >= 0) {
        // 还有空位：正常登船，不该带挤人参数
        if (action.victimSlot !== undefined && action.victimSlot !== null) {
          return fail('该船还有空位，不需要挤掉帮众');
        }
        return ok();
      }
      // 船已满：只有开启变体才允许挤人
      if (!state.config.pirateBoardingVariant) return fail('该船没有空位');
      if (mustFillFreeFirst(state)) return fail('其他船还有空位，必须先填满空位才能挤人');
      const victims = ejectableCrew(ship);
      if (!victims.length) return fail('船上没有可替换的帮众');
      if (action.victimSlot !== undefined && action.victimSlot !== null) {
        if (!victims.some((c) => c.slot === action.victimSlot)) return fail('不能挤掉海盗');
      }
      return ok();
    }
    case 'PIRATE_SKIP': {
      if (state.phase !== PHASE.PIRATE_BOARD) return fail('当前不在海盗登船阶段');
      const cur = vs.boardQueue[vs.boardPos];
      if (!cur || cur.seat !== action.seat) return fail('还没轮到你');
      return ok();
    }
    case 'PIRATE_DECIDE': {
      if (state.phase !== PHASE.PIRATE_PLUNDER) return fail('当前不在劫掠判定阶段');
      const cur = vs.plunderQueue[vs.plunderPos];
      if (cur === undefined || cur === null) return fail('没有待判定的船');
      if (vs.pirateSeats.captain !== action.seat) return fail('只有海盗船长可以决定');
      if (action.toHarbor !== true && action.toHarbor !== false) return fail('必须指定进港或进坞');
      return ok();
    }

    // ---------- 领航员 ----------
    case 'PILOT_MOVE': {
      if (state.phase !== PHASE.PILOT) return fail('当前不在领航员阶段');
      const cur = vs.pilotQueue[vs.pilotPos];
      if (!cur || cur.seat !== action.seat) return fail('还没轮到你');
      return validatePilotMove(state, action, cur.pilot);
    }
    case 'PILOT_SKIP': {
      if (state.phase !== PHASE.PILOT) return fail('当前不在领航员阶段');
      const cur = vs.pilotQueue[vs.pilotPos];
      if (!cur || cur.seat !== action.seat) return fail('还没轮到你');
      return ok();
    }

    default:
      return fail(`未知动作 ${action.type}`);
  }
}

function validateLoan(state, action) {
  const p = state.players[action.seat];
  const s = p.shares[action.shareIndex];
  if (!s) return fail('没有这张股票');
  if (action.type === 'MORTGAGE') {
    if (s.mortgaged) return fail('这张股票已经抵押');
    return ok();
  }
  if (!s.mortgaged) return fail('这张股票没有抵押');
  if (p.cash < R.LOAN.redeem) return fail(`赎回需要 ${R.LOAN.redeem} 比索`);
  return ok();
}

function validateSpot(state, action) {
  const vs = state.vs;
  const p = state.players[action.seat];
  const spot = action.spot;
  if (!spot || typeof spot.kind !== 'string') return fail('缺少位置信息');

  // 盲乘客（官方 Blind Passenger）：现金为 0 且无未抵押股票可借时，
  // 只能免费上船（任意货舱空位），其他位置一律不可用，直到重新有钱。
  const blind = isBlindPassenger(p);
  if (blind && spot.kind !== 'cargo') {
    return fail('盲乘客只能免费上船，其他位置需先有现金');
  }

  switch (spot.kind) {
    case 'cargo': {
      if (!GOODS_KEYS.includes(spot.goods)) return fail('货物种类不合法');
      const ship = shipByGoods(state, spot.goods);
      if (!ship) return fail('该货物本次没有上船');
      if (!isAtSea(ship)) return fail('已到港或已进坞的船不能再放帮众');
      const slots = R.GOODS[spot.goods].slots;
      const free = cheapestFreeSlot(slots, ship.crew);
      if (free < 0) return fail('该货舱已满');
      if (spot.slot !== undefined && spot.slot !== free) {
        return fail(`必须选最便宜的空位（第 ${free + 1} 格）`);
      }
      const cost = slots[free];
      if (blind || payable(state, action.seat) >= cost) return ok();
      if (state.config.rulesVersion === 1 || unmortgagedCount(p) > 0) {
        return fail(`现金与可借额度不足（需要 ${cost}）`);
      }
      // 余款不足时只能选全场最低价，允许并列。
      const cheaper = vs.ships.some((other) => {
        if (!isAtSea(other)) return false;
        const prices = R.GOODS[other.goods].slots;
        const index = cheapestFreeSlot(prices, other.crew);
        return index >= 0 && prices[index] < cost;
      });
      if (cheaper) return fail('余款不足，只能选择在航船中最便宜的空舱');
      return ok();
    }
    case 'harbor':
    case 'dock': {
      if (!BERTH_KEYS.includes(spot.key)) return fail('泊位不合法');
      const list = spot.kind === 'harbor' ? vs.harborSlots : vs.dockSlots;
      if (list[spot.key] !== null) return fail('该位置已有帮众');
      const cost = R.BERTHS[spot.key].cost;
      if (payable(state, action.seat) < cost) return fail(`现金与可借额度不足（需要 ${cost}）`);
      return ok();
    }
    case 'pirate': {
      if (spot.key !== 'captain' && spot.key !== 'mate') return fail('海盗席位不合法');
      if (vs.pirateSeats[spot.key] !== null) return fail('该海盗席位已被占');
      if (vs.pirateClosed && vs.pirateClosed[spot.key]) return fail('该海盗席位本航程已封闭');
      if (spot.key === 'mate' && vs.pirateSeats.captain === null && state.config.rulesVersion !== 1) {
        return fail('请先放置海盗船长，再选副手');
      }
      const cost = R.PIRATE.slots.find((s) => s.key === spot.key).cost;
      if (payable(state, action.seat) < cost) return fail(`现金与可借额度不足（需要 ${cost}）`);
      return ok();
    }
    case 'pilot': {
      if (spot.key !== 'small' && spot.key !== 'big') return fail('领航员席位不合法');
      if (vs.pilotSeats[spot.key] !== null) return fail('该领航员席位已被占');
      const cost = R.PILOT[spot.key].cost;
      if (payable(state, action.seat) < cost) return fail(`现金与可借额度不足（需要 ${cost}）`);
      return ok();
    }
    case 'insurance': {
      if (vs.insurer !== null) return fail('保险办事处已被占');
      // 盲乘客不可担任保险代理
      if (p.cash <= 0 && unmortgagedCount(p) === 0) return fail('盲乘客不能担任保险代理');
      return ok();
    }
    default:
      return fail(`未知位置类型 ${spot.kind}`);
  }
}

function validatePilotMove(state, action, pilotKey) {
  const vs = state.vs;
  const moves = action.moves;
  if (!Array.isArray(moves) || moves.length === 0) return fail('没有指定移动');

  if (pilotKey === 'small') {
    if (moves.length !== 1) return fail('小领航员只能移动 1 艘船');
    if (moves[0].delta !== 1 && moves[0].delta !== -1) return fail('小领航员只能 ±1 格');
  } else {
    if (moves.length === 1) {
      const d = moves[0].delta;
      if (d !== 1 && d !== -1 && d !== 2 && d !== -2) return fail('大领航员单船最多 ±2 格');
    } else if (moves.length === 2) {
      if (!moves.every((m) => m.delta === 1 || m.delta === -1)) return fail('两船模式每艘只能 ±1 格');
      if (moves[0].lane === moves[1].lane) return fail('两船模式必须作用于不同航线');
    } else {
      return fail('大领航员最多移动 2 艘船');
    }
  }

  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    if (!Number.isInteger(mv.lane) || mv.lane < 0 || mv.lane > 2) return fail('航线编号不合法');
    const ship = shipOf(state, mv.lane);
    if (!isAtSea(ship)) return fail('不能影响已到港或已进坞的船');
    // 航线第 0 格是起点，船不能被推回起点之外
    if (ship.pos + mv.delta < 0) return fail('船已经在起点，不能再后退');
  }
  return ok();
}

// ---------------------------------------------------------------------------
// 应用
// ---------------------------------------------------------------------------

function apply(state, action) {
  const v = validate(state, action);
  if (!v.ok) return v;
  const events = [];
  try {
    HANDLERS[action.type](state, action, events);
  } catch (e) {
    return { ok: false, reason: e.message };
  }
  return { ok: true, events };
}

/** 抵押一张股票借钱 */
function mortgageOne(state, p, events, shareIndex) {
  let idx = shareIndex;
  if (idx === undefined) {
    idx = -1;
    for (let i = 0; i < p.shares.length; i++) {
      if (!p.shares[i].mortgaged) {
        idx = i;
        break;
      }
    }
  }
  if (idx < 0 || !p.shares[idx] || p.shares[idx].mortgaged) return false;
  p.shares[idx].mortgaged = true;
  p.cash += R.LOAN.borrow;
  state.bank -= R.LOAN.borrow;
  events.push({ type: 'MORTGAGE', seat: p.seat, goods: p.shares[idx].goods, amount: R.LOAN.borrow });
  pushLog(state, `${p.name} 抵押 股票，借入 ${R.LOAN.borrow}`, { seat: p.seat, goods: p.shares[idx].goods });
  return true;
}

/** 现金不足时先抵押 */
function ensureCash(state, p, need, events) {
  while (p.cash < need && unmortgagedCount(p) > 0) mortgageOne(state, p, events);
}

/** 支付放置费用；仍不足按盲乘客处理（余款全交钱箱） */
function payCost(state, p, cost, events) {
  if (cost <= 0) return 0;
  ensureCash(state, p, cost, events);
  if (p.cash >= cost) {
    p.cash -= cost;
    state.bank += cost;
    return cost;
  }
  const paid = p.cash;
  state.bank += paid;
  p.cash = 0;
  events.push({ type: 'BLIND_PASSENGER', seat: p.seat, paid });
  return paid;
}

const HANDLERS = {
  // ---------------- 拍卖 ----------------
  BID(state, action, events) {
    const a = state.vs.auction;
    a.currentBid = action.amount;
    a.highBidder = action.seat;
    events.push({ type: 'BID', seat: action.seat, amount: action.amount });
    pushLog(state, `${pname(state, action.seat)} 出价 ${action.amount}`);
    advanceAuction(state, events);
  },

  PASS_AUCTION(state, action, events) {
    const a = state.vs.auction;
    a.active[action.seat] = false;
    events.push({ type: 'PASS_AUCTION', seat: action.seat });
    pushLog(state, `${pname(state, action.seat)} 放弃出价`);
    advanceAuction(state, events);
  },

  // ---------------- 港务长履职 ----------------
  BUY_SHARE(state, action, events) {
    const vs = state.vs;
    const p = state.players[action.seat];
    const g = action.goods;
    const price = sharePrice(state, g);
    ensureCash(state, p, price, events);
    if (p.cash < price) throw new Error('现金不足，无法购买股票');
    p.cash -= price;
    state.bank += price;
    state.market[g] -= 1;
    p.shares.push({ goods: g, mortgaged: false });
    vs.shareBought = true;
    events.push({ type: 'BUY_SHARE', seat: action.seat, goods: g, price });
    pushLog(state, state.config.announceShare === false ? '港务长已购入股票' : `港务长买入 ${R.GOODS[g].name} 股票，花费 ${price}`);
    state.phase = PHASE.HM_LOAD_CARGO;
  },

  SKIP_SHARE(state, action, events) {
    state.vs.shareBought = true;
    events.push({ type: 'SKIP_SHARE', seat: action.seat });
    pushLog(state, '港务长不买股票');
    state.phase = PHASE.HM_LOAD_CARGO;
  },

  LOAD_CARGO(state, action, events) {
    const vs = state.vs;
    const ships = [null, null, null];
    for (let i = 0; i < 3; i++) {
      ships[i] = {
        lane: i,
        goods: action.goods[i],
        pos: 0,
        crew: [],
        arrived: false,
        docked: false,
        plundered: false,
        arrivedByPilot: false
      };
    }
    vs.ships = ships;
    vs.harborSlots = { A: null, B: null, C: null };
    vs.dockSlots = { A: null, B: null, C: null };
    vs.harbor = [];
    vs.dock = [];

    events.push({ type: 'LOAD_CARGO', seat: action.seat, goods: action.goods.slice() });
    pushLog(state, `装货：${action.goods.map((g) => R.GOODS[g].name).join('、')}`);
    state.phase = PHASE.HM_PLACE_SHIPS;
  },

  PLACE_SHIPS(state, action, events) {
    const vs = state.vs;
    for (let i = 0; i < 3; i++) vs.ships[i].pos = action.starts[i];
    events.push({ type: 'PLACE_SHIPS', seat: action.seat, starts: action.starts.slice() });
    pushLog(state, `摆船：起点 ${action.starts.join(' / ')}（和 = ${R.SHIP.startSum}）`);
    vs.stepIndex = 0;
    enterStep(state, events);
  },

  // ---------------- 放置 ----------------
  PLACE(state, action, events) {
    const vs = state.vs;
    const p = state.players[action.seat];
    const spot = action.spot;
    let cost = 0;
    let slot = null;
    let lane = null;

    if (spot.kind === 'cargo') {
      const ship = shipByGoods(state, spot.goods);
      const slots = R.GOODS[spot.goods].slots;
      slot = cheapestFreeSlot(slots, ship.crew);
      lane = ship.lane;
      cost = slots[slot];
      ship.crew.push({ seat: action.seat, slot, isPirate: false });
    } else if (spot.kind === 'harbor' || spot.kind === 'dock') {
      cost = R.BERTHS[spot.key].cost;
      const list = spot.kind === 'harbor' ? vs.harborSlots : vs.dockSlots;
      list[spot.key] = action.seat;
    } else if (spot.kind === 'pirate') {
      cost = R.PIRATE.slots.find((s) => s.key === spot.key).cost;
      vs.pirateSeats[spot.key] = action.seat;
    } else if (spot.kind === 'pilot') {
      cost = R.PILOT[spot.key].cost;
      vs.pilotSeats[spot.key] = action.seat;
    } else if (spot.kind === 'insurance') {
      p.cash += R.INSURANCE.advance;
      state.bank -= R.INSURANCE.advance;
      vs.insurer = action.seat;
      events.push({ type: 'INSURANCE_TAKE', seat: action.seat, amount: R.INSURANCE.advance });
      pushLog(state, `${p.name} 担任保险代理，立即收入 ${R.INSURANCE.advance}`);
    }

    const paid = payCost(state, p, cost, events);
    p.accomplices -= 1;
    const desc = describeSpot(spot);
    events.push({ type: 'PLACE', seat: action.seat, spot: desc, cost: paid, listedCost: cost, slot, lane });
    let payment = paid > 0 ? `，花费 ${paid}` : '';
    if (paid < cost) payment = paid ? `，盲乘交付全部余款 ${paid}` : '，免费盲乘';
    pushLog(state, `${p.name} 放置帮众（${spotName(state, desc)}）${payment}`);
    advancePlace(state, events);
  },

  PASS_PLACE(state, action, events) {
    const p = state.players[action.seat];
    if (state.config.passLocksWholeVoyage) p.passedThisVoyage = true;
    events.push({ type: 'PASS_PLACE', seat: action.seat, locked: state.config.passLocksWholeVoyage });
    pushLog(state, `${p.name} 放弃放置${state.config.passLocksWholeVoyage ? '（本航程不能再放）' : ''}`);
    advancePlace(state, events);
  },

  // ---------------- 移动 ----------------
  ROLL(state, action, events) {
    const vs = state.vs;
    const dice = [null, null, null];
    for (let i = 0; i < 3; i++) {
      const ship = vs.ships[i];
      dice[i] = isAtSea(ship) ? rollDie(state._rng) : null;
    }
    vs.dice = dice;
    vs.movesDone += 1;

    // 先记下移动前的位置，事件里带上 from / to，界面动画不必自己反推
    const from = [0, 1, 2].map((i) => (vs.ships[i] ? vs.ships[i].pos : 0));
    events.push({ type: 'ROLL', seat: action.seat, dice: dice.slice(), from });
    pushLog(state, `掷骰：${dice.map((d) => (d === null ? '—' : d)).join(' / ')}`);

    const arriving = [];
    for (let i = 0; i < 3; i++) {
      const ship = vs.ships[i];
      if (!isAtSea(ship)) continue;
      ship.pos += dice[i];
      if (ship.pos > TRACK_MAX) arriving.push(i);
    }
    const to = [0, 1, 2].map((i) => (vs.ships[i] ? vs.ships[i].pos : 0));
    events[events.length - 1].to = to;

    // 航道从左到右收集；所有船停妥后再处理海盗和结算。
    for (const lane of arriving) arrive(state, lane, events);
    afterMove(state, events);
  },

  // ---------------- 海盗登船 ----------------
  PIRATE_BOARD(state, action, events) {
    const vs = state.vs;
    const cur = vs.boardQueue[vs.boardPos];
    const ship = shipOf(state, action.lane);
    const slots = R.GOODS[ship.goods].slots;

    let slot = cheapestFreeSlot(slots, ship.crew);
    let ejected = null;
    if (slot < 0) {
      // 官方变体：船满时挤掉一名帮众。只能挤非海盗（不能取代刚登船的海盗），
      // 并且优先按玩家指定的舱位；没指定就挤最便宜的那位。
      const victims = ejectableCrew(ship);
      if (!victims.length) throw new Error('该船没有可替换的帮众');
      const want = action.victimSlot;
      ejected = victims.find((c) => c.slot === want) || victims[0];
      const idx = ship.crew.indexOf(ejected);
      ship.crew.splice(idx, 1);
      slot = ejected.slot;
      // 被挤掉的帮众还给它的主人（官方原文：将它还给该玩家）
      state.players[ejected.seat].accomplices += 1;
      events.push({
        type: 'PIRATE_EJECT',
        seat: ejected.seat,
        lane: action.lane,
        slot: ejected.slot,
        by: action.seat
      });
      pushLog(state, `海盗 ${pname(state, action.seat)} 挤掉了 ${pname(state, ejected.seat)} 的帮众`);
    }
    ship.crew.push({ seat: action.seat, slot, isPirate: true });

    // 离开海盗船：副手升任船长
    vs.pirateSeats[cur.pirate] = null;
    if (cur.pirate === 'captain' && vs.pirateSeats.mate !== null) {
      vs.pirateSeats.captain = vs.pirateSeats.mate;
      vs.pirateSeats.mate = null;
      // 副手接着登船时，应腾出升任后的船长席。
      const next = vs.boardQueue[vs.boardPos + 1];
      if (next && next.pirate === 'mate') next.pirate = 'captain';
      if (!state.config.pirateSeatReopenAfterBoard) {
        // 升任后空出的副手位不再接受放置
        vs.pirateClosed.mate = true;
      }
      events.push({ type: 'PIRATE_PROMOTE', seat: vs.pirateSeats.captain });
    }
    if (!state.config.pirateSeatReopenAfterBoard) {
      vs.pirateClosed[cur.pirate] = true;
    }

    events.push({ type: 'PIRATE_BOARD', seat: action.seat, lane: action.lane, slot, ejected: !!ejected });
    pushLog(state, `海盗 ${pname(state, action.seat)} 登上 ${R.GOODS[ship.goods].name} 船`);
    advanceBoard(state, events);
  },

  PIRATE_SKIP(state, action, events) {
    const cur = state.vs.boardQueue[state.vs.boardPos];
    events.push({ type: 'PIRATE_SKIP', seat: action.seat, pirate: cur.pirate });
    pushLog(state, `海盗 ${pname(state, action.seat)} 不登船`);
    advanceBoard(state, events);
  },

  // ---------------- 劫掠去向 ----------------
  PIRATE_DECIDE(state, action, events) {
    const vs = state.vs;
    const lane = vs.plunderQueue[vs.plunderPos];
    vs.plunderDecisions[lane] = !!action.toHarbor;
    events.push({ type: 'PIRATE_DECIDE', seat: action.seat, lane, toHarbor: !!action.toHarbor });
    const ship = shipOf(state, lane);
    pushLog(state, `海盗船长决定被劫的 ${R.GOODS[ship.goods].name} 船${action.toHarbor ? '进港' : '进船坞'}`);
    vs.plunderPos += 1;
    if (vs.plunderPos >= vs.plunderQueue.length) finalizeVoyage(state, events);
  },

  // ---------------- 领航员 ----------------
  PILOT_MOVE(state, action, events) {
    const vs = state.vs;
    const cur = vs.pilotQueue[vs.pilotPos];

    // 先记起止位置并把 PILOT_MOVE 事件排在前面：
    // 事件顺序就是动画顺序，领航员推船必须先于「被推进港」的反馈。
    const moves = action.moves.map((mv) => {
      const ship = shipOf(state, mv.lane);
      return { lane: mv.lane, delta: mv.delta, from: ship.pos, to: ship.pos + mv.delta };
    });
    events.push({ type: 'PILOT_MOVE', seat: action.seat, pilot: cur.pilot, moves });

    for (let i = 0; i < moves.length; i++) {
      const mv = moves[i];
      const ship = shipOf(state, mv.lane);
      ship.pos = mv.to;
      if (ship.pos > TRACK_MAX) arrive(state, mv.lane, events, true);
    }
    pushLog(state, `${cur.pilot === 'small' ? '小' : '大'}领航员 ${pname(state, action.seat)} 移动船只`);
    advancePilot(state, events);
  },

  PILOT_SKIP(state, action, events) {
    const cur = state.vs.pilotQueue[state.vs.pilotPos];
    events.push({ type: 'PILOT_SKIP', seat: action.seat, pilot: cur.pilot });
    advancePilot(state, events);
  },

  // ---------------- 借款 ----------------
  MORTGAGE(state, action, events) {
    const p = state.players[action.seat];
    if (!mortgageOne(state, p, events, action.shareIndex)) throw new Error('没有可抵押的股票');
  },

  REDEEM(state, action, events) {
    const p = state.players[action.seat];
    const s = p.shares[action.shareIndex];
    p.cash -= R.LOAN.redeem;
    state.bank += R.LOAN.redeem;
    s.mortgaged = false;
    events.push({ type: 'REDEEM', seat: action.seat, goods: s.goods });
    pushLog(state, `${p.name} 赎回 股票，花费 ${R.LOAN.redeem}`, { seat: p.seat, goods: s.goods });
  }
};

/** 事件里携带的点位描述（结构化，不含展示文案） */
function describeSpot(spot) {
  if (spot.kind === 'cargo') return { kind: 'cargo', goods: spot.goods };
  if (spot.kind === 'harbor') return { kind: 'harbor', key: spot.key };
  if (spot.kind === 'dock') return { kind: 'dock', key: spot.key };
  if (spot.kind === 'pirate') return { kind: 'pirate', key: spot.key };
  if (spot.kind === 'pilot') return { kind: 'pilot', key: spot.key };
  return { kind: spot.kind };
}

/** 点位的展示名（日志用） */
function spotName(state, spot) {
  switch (spot.kind) {
    case 'cargo':
      return `${R.GOODS[spot.goods].name}货舱`;
    case 'harbor':
      return `港口 ${spot.key}`;
    case 'dock':
      return `船坞 ${spot.key}`;
    case 'pirate':
      return R.PIRATE.slots.find((s) => s.key === spot.key).name;
    case 'pilot':
      return R.PILOT[spot.key].name;
    case 'insurance':
      return R.INSURANCE.name;
    default:
      return spot.kind;
  }
}

// ---------------------------------------------------------------------------
// 流程推进
// ---------------------------------------------------------------------------

function advanceAuction(state, events) {
  const a = state.vs.auction;
  const n = state.playerCount;
  let activeCount = 0;
  let lastActive = -1;
  for (let i = 0; i < n; i++) {
    if (a.active[i]) {
      activeCount++;
      lastActive = i;
    }
  }

  // 全员放弃：上一任港务长连任
  if (activeCount === 0) {
    state.harborMaster = state.lastHarborMaster;
    events.push({ type: 'AUCTION_NO_BID', harborMaster: state.harborMaster });
    pushLog(state, '无人出价，上一任港务长连任');
    beginDuty(state, events);
    return;
  }

  // 仅旧规则允许无人出价时最后一人自动胜出。
  if (activeCount === 1 && (a.highBidder === lastActive || state.config.rulesVersion === 1)) {
    const winner = lastActive;
    const price = a.highBidder === winner ? a.currentBid : 0;
    const p = state.players[winner];
    ensureCash(state, p, price, events);
    p.cash -= price;
    state.bank += price;
    state.harborMaster = winner;
    events.push({ type: 'AUCTION_WON', seat: winner, price });
    pushLog(state, `${pname(state, winner)} 以 ${price} 比索拍得港务长`);
    beginDuty(state, events);
    return;
  }

  let next = a.turn;
  for (let i = 1; i <= n; i++) {
    const cand = (a.turn + i) % n;
    if (a.active[cand]) {
      next = cand;
      break;
    }
  }
  a.turn = next;
  events.push({ type: 'AUCTION_TURN', seat: next });
}

function beginDuty(state, events) {
  state.lastHarborMaster = state.harborMaster;
  state.vs.auction = null;
  state.vs.shareBought = false;
  state.phase = PHASE.HM_BUY_SHARE;
  events.push({ type: 'HM_DUTY_START', seat: state.harborMaster });
}

/** 进入脚本中的当前步骤 */
function enterStep(state, events) {
  const vs = state.vs;
  const step = state.script[vs.stepIndex];
  if (!step) {
    finalizeVoyage(state, events);
    return;
  }

  if (step.type === 'PLACE') {
    const q = [];
    for (let i = 0; i < state.playerCount; i++) {
      const seat = (state.harborMaster + i) % state.playerCount;
      if (canStillPlace(state, seat)) q.push(seat);
    }
    vs.placeQueue = q;
    vs.placePos = 0;
    events.push({ type: 'PLACE_ROUND', round: step.round, queue: q.slice() });
    pushLog(state, `第 ${step.round} 轮放置`);
    if (q.length === 0) {
      completeStep(state, events);
      return;
    }
    state.phase = PHASE.PLACE;
    events.push({ type: 'PLACE_TURN', seat: q[0] });
    return;
  }

  if (step.type === 'MOVE') {
    // 注意：不要在这里清 vs.dice —— ROLL 刚写入的结果要留给 UI 展示，
    // 直到下一次 ROLL 覆盖。清空会导致「掷骰后立刻看不到点数」。
    state.phase = PHASE.MOVE;
    events.push({ type: 'MOVE_ROUND', round: step.round });
    pushLog(state, `第 ${step.round} 轮移动`);
    return;
  }

  if (step.type === 'PILOT') {
    const q = [];
    if (vs.pilotSeats.small !== null) q.push({ seat: vs.pilotSeats.small, pilot: 'small' });
    if (vs.pilotSeats.big !== null) q.push({ seat: vs.pilotSeats.big, pilot: 'big' });
    vs.pilotQueue = q;
    vs.pilotPos = 0;
    events.push({ type: 'PILOT_PHASE', queue: q.map((x) => x.pilot) });
    pushLog(state, '领航员阶段');
    if (q.length === 0) {
      completeStep(state, events);
      return;
    }
    state.phase = PHASE.PILOT;
    events.push({ type: 'PILOT_TURN', seat: q[0].seat, pilot: q[0].pilot });
  }
}

function completeStep(state, events) {
  state.vs.stepIndex += 1;
  enterStep(state, events);
}

function advancePlace(state, events) {
  const vs = state.vs;
  vs.placePos += 1;
  if (vs.placePos < vs.placeQueue.length) {
    events.push({ type: 'PLACE_TURN', seat: vs.placeQueue[vs.placePos] });
    return;
  }
  completeStep(state, events);
}

/** 移动轮结束后：第 2 轮检查海盗登船，否则进入下一步 */
function afterMove(state, events) {
  const vs = state.vs;
  const step = state.script[vs.stepIndex];

  if (step && step.type === 'MOVE' && step.round === 2) {
    const at13 = [];
    for (let i = 0; i < 3; i++) {
      const ship = vs.ships[i];
      if (isAtSea(ship) && ship.pos === TRACK_MAX) at13.push(i);
    }
    const q = [];
    if (vs.pirateSeats.captain !== null) q.push({ seat: vs.pirateSeats.captain, pirate: 'captain' });
    if (vs.pirateSeats.mate !== null) q.push({ seat: vs.pirateSeats.mate, pirate: 'mate' });

    if (at13.length > 0 && q.length > 0) {
      vs.boardQueue = q;
      vs.boardPos = 0;
      vs.boardLanes = at13;
      state.phase = PHASE.PIRATE_BOARD;
      events.push({ type: 'PIRATE_BOARD_PHASE', lanes: at13.slice() });
      pushLog(state, '有船停在 13 格，海盗可登船');
      return;
    }
  }

  completeStep(state, events);
}

function advanceBoard(state, events) {
  const vs = state.vs;
  vs.boardPos += 1;
  if (vs.boardPos < vs.boardQueue.length) {
    events.push({ type: 'PIRATE_TURN', seat: vs.boardQueue[vs.boardPos].seat });
    return;
  }
  completeStep(state, events);
}

function advancePilot(state, events) {
  const vs = state.vs;
  vs.pilotPos += 1;
  if (vs.pilotPos < vs.pilotQueue.length) {
    const cur = vs.pilotQueue[vs.pilotPos];
    events.push({ type: 'PILOT_TURN', seat: cur.seat, pilot: cur.pilot });
    return;
  }
  completeStep(state, events);
}

/** 船进港：按到达顺序占港口泊位 */
function arrive(state, lane, events, byPilot) {
  const vs = state.vs;
  const ship = vs.ships[lane];
  if (!isAtSea(ship)) return;

  if (vs.harbor.length >= 3) {
    if (!state.config.overflowToDock) {
      // 不允许溢出：忽略（Q4 另一侧实现）
      return;
    }
    dockShip(state, lane, events, 'overflow');
    return;
  }

  const berth = BERTH_KEYS[vs.harbor.length];
  ship.arrived = true;
  ship.arrivedByPilot = !!byPilot;
  vs.harbor.push({ lane, goods: ship.goods, berth });
  events.push({ type: 'ARRIVE', lane, goods: ship.goods, berth, byPilot: !!byPilot });
  pushLog(state, `${R.GOODS[ship.goods].name} 船抵达马尼拉，停港口 ${berth}`);
}

/**
 * 船进船坞。
 * @param {string} [reason] 'wreck' 触礁（没到 13 格）| 'overflow' 港口占满 | 'plunder' 海盗送进坞
 */
function dockShip(state, lane, events, reason) {
  const vs = state.vs;
  const ship = vs.ships[lane];
  if (!isAtSea(ship)) return;
  if (vs.dock.length >= 3) return;

  const berth = BERTH_KEYS[vs.dock.length];
  ship.docked = true;
  vs.dock.push({ lane, goods: ship.goods, berth });
  events.push({ type: 'DOCK', lane, goods: ship.goods, berth, reason: reason || 'wreck' });
  pushLog(state, `${R.GOODS[ship.goods].name} 船进入船坞 ${berth}`);
}

// ---------------------------------------------------------------------------
// 航程收尾与结算
// ---------------------------------------------------------------------------

/**
 * 脚本走完后：判定劫掠 → 落定各船去向 → 结算 → 涨价
 */
function finalizeVoyage(state, events) {
  const vs = state.vs;

  // 1) 第 3 轮后仍停在 13 格的船
  const piratesOnShip = [];
  if (vs.pirateSeats.captain !== null) piratesOnShip.push(vs.pirateSeats.captain);
  if (vs.pirateSeats.mate !== null) piratesOnShip.push(vs.pirateSeats.mate);

  const plunderQueue = [];
  for (let i = 0; i < 3; i++) {
    const ship = vs.ships[i];
    if (!isAtSea(ship)) continue;
    if (ship.pos === TRACK_MAX && piratesOnShip.length > 0) plunderQueue.push(i);
  }

  // 需要船长逐艘决定去向
  if (plunderQueue.length > 0 && vs.pirateSeats.captain !== null) {
    const pending = plunderQueue.filter((l) => vs.plunderDecisions[l] === undefined);
    if (pending.length > 0) {
      vs.plunderQueue = plunderQueue;
      vs.plunderPos = plunderQueue.indexOf(pending[0]);
      state.phase = PHASE.PIRATE_PLUNDER;
      events.push({ type: 'PIRATE_PLUNDER_PHASE', lanes: plunderQueue.slice() });
      pushLog(state, '海盗劫掠，等待船长决定被劫船去向');
      return;
    }
  }

  settle(state, events);
}

function settle(state, events) {
  const vs = state.vs;
  const detail = { cargo: [], harbor: [], dock: [], pirate: [], insurance: null, priceUp: [] };

  // 海盗（仍在海盗船上的）
  const pirates = [];
  if (vs.pirateSeats.captain !== null) pirates.push(vs.pirateSeats.captain);
  if (vs.pirateSeats.mate !== null) pirates.push(vs.pirateSeats.mate);

  // 1) 劫掠：海盗均分整船利润，船上普通帮众空手而归
  for (let i = 0; i < 3; i++) {
    const ship = vs.ships[i];
    if (!isAtSea(ship) || ship.pos !== TRACK_MAX || pirates.length === 0) continue;

    ship.plundered = true;
    const profit = R.GOODS[ship.goods].profit;
    const each = Math.floor(profit / pirates.length);
    const remainder = profit - each * pirates.length;
    for (let k = 0; k < pirates.length; k++) {
      state.players[pirates[k]].cash += each;
      state.bank -= each;
      detail.pirate.push({ lane: i, goods: ship.goods, seat: pirates[k], amount: each });
    }
    if (remainder > 0) {
      if (state.config.remainderTo === 'harborMaster') {
        state.players[state.harborMaster].cash += remainder;
        state.bank -= remainder;
      } else {
        state.bank += remainder;
      }
    }
    events.push({ type: 'PLUNDER', lane: i, goods: ship.goods, pirates: pirates.slice(), each });
    pushLog(state, `海盗劫掠 ${R.GOODS[ship.goods].name} 船，${pirates.length} 人均分 ${profit}，船上帮众空手而归`);

    // 去向：船长决定；无船长时默认进港
    // 注意 plundered 标记要保留到货舱结算之后 —— 被劫的船即使进港，
    // 船上帮众也拿不到货舱分红（规则原文「船上帮众空手而归」）。
    const decision = vs.plunderDecisions[i];
    const toHarbor = decision === undefined ? true : decision;
    events[events.length - 1].toHarbor = toHarbor;
    if (toHarbor) arrive(state, i, events);
    else dockShip(state, i, events, 'plunder');
  }

  // 2) 海盗船无人时，停在 13 格的船视为到港
  if (pirates.length === 0) {
    for (let i = 0; i < 3; i++) {
      const ship = vs.ships[i];
      if (isAtSea(ship) && ship.pos === TRACK_MAX) arrive(state, i, events);
    }
  }

  // 3) 其余未越过 13 格的船触礁进坞
  for (let i = 0; i < 3; i++) {
    const ship = vs.ships[i];
    if (isAtSea(ship)) dockShip(state, i, events);
  }

  // 4) 货舱结算：到港的船，按利润在同船帮众间均分
  //    被海盗劫掠的船除外 —— 整船利润已被海盗分走，船上帮众空手而归。
  for (let i = 0; i < 3; i++) {
    const ship = vs.ships[i];
    if (!ship || !ship.arrived || ship.crew.length === 0) continue;
    if (ship.plundered) {
      events.push({ type: 'CARGO_SKIPPED', lane: i, goods: ship.goods, reason: 'plundered' });
      pushLog(state, `${R.GOODS[ship.goods].name} 船被劫，船上帮众空手而归`);
      continue;
    }
    const profit = R.GOODS[ship.goods].profit;
    const n = ship.crew.length;
    const each = Math.floor(profit / n);
    const remainder = profit - each * n;
    for (let k = 0; k < n; k++) {
      const seat = ship.crew[k].seat;
      state.players[seat].cash += each;
      state.bank -= each;
      detail.cargo.push({ lane: i, goods: ship.goods, seat, amount: each });
    }
    if (remainder > 0) {
      if (state.config.remainderTo === 'harborMaster') {
        state.players[state.harborMaster].cash += remainder;
        state.bank -= remainder;
      } else {
        state.bank += remainder;
      }
    }
    events.push({ type: 'CARGO_PAYOUT', lane: i, goods: ship.goods, profit, crew: n, each });
    pushLog(state, `${R.GOODS[ship.goods].name} 船到港，${n} 人均分 ${profit}（每人 ${each}）`);
  }

  // 5) 港口结算：由钱箱支付
  for (let i = 0; i < vs.harbor.length; i++) {
    const h = vs.harbor[i];
    const seat = vs.harborSlots[h.berth];
    if (seat === null) continue;
    const amount = R.BERTHS[h.berth].reward;
    state.players[seat].cash += amount;
    state.bank -= amount;
    detail.harbor.push({ berth: h.berth, seat, amount });
    events.push({ type: 'HARBOR_PAYOUT', berth: h.berth, seat, amount });
    pushLog(state, `港口 ${h.berth} 的 ${pname(state, seat)} 获得 ${amount}`);
  }

  // 6) 船坞结算：由保险代理支付，无保险代理则钱箱支付
  //    仅旧版先付后收；新版先领代理自己的船坞收益，修理费仍按全部进坞船只计算。
  const insurerFirst = vs.insurer !== null && state.config.rulesVersion !== 1;
  if (vs.insurer !== null && vs.dock.length > 0) {
    const ins = state.players[vs.insurer];
    let total = 0;
    for (const d of vs.dock) {
      total += R.BERTHS[d.berth].reward;
      if (insurerFirst && vs.dockSlots[d.berth] === vs.insurer) payDock(d, vs.insurer);
    }

    ensureCash(state, ins, total, events);
    const paid = Math.min(ins.cash, total);
    ins.cash -= paid;
    state.bank += paid;
    detail.insurance = { seat: vs.insurer, total, paid, coveredByBank: total - paid };

    events.push({ type: 'INSURANCE_PAY', seat: vs.insurer, total, paid, coveredByBank: total - paid });
    pushLog(state, `保险代理 ${ins.name} 支付修理费 ${paid}（应付 ${total}）`);
  }

  for (const d of vs.dock) {
    const seat = vs.dockSlots[d.berth];
    if (seat === null || (insurerFirst && seat === vs.insurer)) continue;
    payDock(d, seat);
  }

  function payDock(d, seat) {
    const amount = R.BERTHS[d.berth].reward;
    state.players[seat].cash += amount;
    state.bank -= amount;
    detail.dock.push({ berth: d.berth, seat, amount, payer: vs.insurer === null ? 'bank' : vs.insurer });
    events.push({
      type: 'DOCK_PAYOUT',
      berth: d.berth,
      seat,
      amount,
      lane: d.lane,
      goods: d.goods,
      payer: vs.insurer === null ? 'bank' : vs.insurer
    });
    pushLog(state, `船坞 ${d.berth} 的 ${pname(state, seat)} 获得 ${amount}`);
  }

  // 7) 涨价：抵达马尼拉港的货物 +1 档
  const arrivedGoods = {};
  for (let i = 0; i < vs.harbor.length; i++) arrivedGoods[vs.harbor[i].goods] = true;
  GOODS_KEYS.forEach((g) => {
    if (!arrivedGoods[g]) return;
    const idx = R.PRICE_TRACK.indexOf(state.prices[g]);
    if (idx < 0 || idx >= R.PRICE_TRACK.length - 1) return;
    state.prices[g] = R.PRICE_TRACK[idx + 1];
    detail.priceUp.push({ goods: g, price: state.prices[g] });
    events.push({ type: 'PRICE_UP', goods: g, price: state.prices[g], from: R.PRICE_TRACK[idx] });
    pushLog(state, `${R.GOODS[g].name} 涨至 ${state.prices[g]}`);
  });

  vs.settle = detail;

  // 8) 终局判定
  let over = false;
  GOODS_KEYS.forEach((g) => {
    if (state.prices[g] >= TOP_PRICE) over = true;
  });

  if (over) {
    state.phase = PHASE.GAME_OVER;
    const ranking = rankPlayers(state);
    events.push({ type: 'GAME_OVER', ranking });
    pushLog(state, `—— 游戏结束 —— 冠军：${ranking[0].name}（${ranking[0].wealth}）`);
  } else {
    state.phase = PHASE.PRICE_UP;
    events.push({ type: 'VOYAGE_END', voyage: state.voyage });
  }
}

/** 进入下一航程 */
function nextVoyage(state) {
  if (state.phase !== PHASE.PRICE_UP) {
    throw new Error('当前航程尚未结算完成');
  }
  startVoyage(state);
}

// ---------------------------------------------------------------------------
// 终局计分
// ---------------------------------------------------------------------------

/**
 * 财富 = 现金 + 所有股票按黑市现价计值 − 每张抵押股票 15。
 *
 * 官方原文（英文 p.15 / 法语 / 意大利语三版一致）：
 *   "counts his cash and ADDS TO THIS THE VALUE OF HIS SHARES ... From this sum,
 *    he SUBTRACTS 15 PESOS for each encumbered share"
 * 即抵押股票的市值照算，只是每张额外扣 15（未还的贷款+利息）。
 * 不能把抵押股票的市值直接抹成 0 —— 那会让抵押者被系统性低估，可能颠倒名次。
 */
function wealthOf(state, seat) {
  const p = state.players[seat];
  let total = p.cash;
  for (let i = 0; i < p.shares.length; i++) {
    const s = p.shares[i];
    total += state.prices[s.goods] - (s.mortgaged ? R.LOAN.redeem : 0);
  }
  return total;
}

/**
 * 排名：按财富降序，财富相同并列同名次（规则：相同则并列）。
 * row.rank 是名次（1 起，可并列）；数组顺序仍按财富 → 座位号，保证结果稳定。
 */
function rankPlayers(state) {
  const rows = state.players.map((p) => {
    const shares = p.shares.map((s) => ({
      goods: s.goods,
      mortgaged: s.mortgaged,
      // 与 wealthOf 口径一致：抵押股票的市值照算，另在下方以负项扣 15
      price: state.prices[s.goods],
      value: state.prices[s.goods],
      penalty: s.mortgaged ? R.LOAN.redeem : 0
    }));
    return {
      seat: p.seat,
      name: p.name,
      wealth: wealthOf(state, p.seat),
      cash: p.cash,
      shares,
      mortgagedCount: p.shares.length - unmortgagedCount(p)
    };
  });
  rows.sort((a, b) => b.wealth - a.wealth || a.seat - b.seat);
  let rank = 0;
  let prev = null;
  for (let i = 0; i < rows.length; i++) {
    if (prev === null || rows[i].wealth !== prev) rank = i + 1;
    rows[i].rank = rank;
    prev = rows[i].wealth;
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 合法动作枚举（供 UI 与 AI 使用）
// ---------------------------------------------------------------------------

/** 返回该座位当前可执行的动作列表（不含借款类） */
function legalActions(state, seat) {
  const out = [];
  const vs = state.vs;
  if (!vs) return out;

  const push = (a) => {
    if (validate(state, a).ok) out.push(a);
  };

  switch (state.phase) {
    case PHASE.AUCTION: {
      if (vs.auction.turn !== seat || !vs.auction.active[seat]) break;
      const cap = payable(state, seat);
      for (let amt = vs.auction.currentBid + 1; amt <= cap; amt++) push({ type: 'BID', seat, amount: amt });
      push({ type: 'PASS_AUCTION', seat });
      break;
    }
    case PHASE.HM_BUY_SHARE: {
      if (seat !== state.harborMaster) break;
      GOODS_KEYS.forEach((g) => {
        if (state.market[g] > 0) push({ type: 'BUY_SHARE', seat, goods: g });
      });
      push({ type: 'SKIP_SHARE', seat });
      break;
    }
    case PHASE.HM_LOAD_CARGO: {
      if (seat !== state.harborMaster) break;
      for (let i = 0; i < 4; i++) {
        for (let j = i + 1; j < 4; j++) {
          for (let k = j + 1; k < 4; k++) {
            push({ type: 'LOAD_CARGO', seat, goods: [GOODS_KEYS[i], GOODS_KEYS[j], GOODS_KEYS[k]] });
          }
        }
      }
      break;
    }
    case PHASE.HM_PLACE_SHIPS: {
      if (seat !== state.harborMaster) break;
      // 起点和为 9，每艘 0..5
      for (let a = 0; a <= 5; a++) {
        for (let b = 0; b <= 5; b++) {
          const c = 9 - a - b;
          if (c < 0 || c > 5) continue;
          push({ type: 'PLACE_SHIPS', seat, starts: [a, b, c] });
        }
      }
      break;
    }
    case PHASE.PLACE: {
      if (vs.placeQueue[vs.placePos] !== seat) break;
      // 货舱
      for (let i = 0; i < 3; i++) {
        const ship = vs.ships[i];
        if (!ship) continue;
        push({ type: 'PLACE', seat, spot: { kind: 'cargo', goods: ship.goods } });
      }
      BERTH_KEYS.forEach((k) => {
        push({ type: 'PLACE', seat, spot: { kind: 'harbor', key: k } });
        push({ type: 'PLACE', seat, spot: { kind: 'dock', key: k } });
      });
      ['captain', 'mate'].forEach((k) => push({ type: 'PLACE', seat, spot: { kind: 'pirate', key: k } }));
      ['small', 'big'].forEach((k) => push({ type: 'PLACE', seat, spot: { kind: 'pilot', key: k } }));
      push({ type: 'PLACE', seat, spot: { kind: 'insurance' } });
      push({ type: 'PASS_PLACE', seat });
      break;
    }
    case PHASE.MOVE: {
      if (seat !== state.harborMaster) break;
      push({ type: 'ROLL', seat });
      break;
    }
    case PHASE.PIRATE_BOARD: {
      const cur = vs.boardQueue[vs.boardPos];
      if (!cur || cur.seat !== seat) break;
      (vs.boardLanes || []).forEach((lane) => {
        const ship = vs.ships[lane];
        const free = ship ? cheapestFreeSlot(R.GOODS[ship.goods].slots, ship.crew) : -1;
        if (free >= 0) {
          push({ type: 'PIRATE_BOARD', seat, lane });
          return;
        }
        // 船已满：每个可挤的帮众各生成一个动作，让玩家自己挑踢谁
        ejectableCrew(ship).forEach((victim) => {
          push({ type: 'PIRATE_BOARD', seat, lane, victimSlot: victim.slot });
        });
      });
      push({ type: 'PIRATE_SKIP', seat });
      break;
    }
    case PHASE.PIRATE_PLUNDER: {
      if (vs.pirateSeats.captain !== seat) break;
      push({ type: 'PIRATE_DECIDE', seat, toHarbor: true });
      push({ type: 'PIRATE_DECIDE', seat, toHarbor: false });
      break;
    }
    case PHASE.PILOT: {
      const cur = vs.pilotQueue[vs.pilotPos];
      if (!cur || cur.seat !== seat) break;
      const lanes = [];
      for (let i = 0; i < 3; i++) if (isAtSea(vs.ships[i])) lanes.push(i);
      if (cur.pilot === 'small') {
        lanes.forEach((l) => {
          push({ type: 'PILOT_MOVE', seat, moves: [{ lane: l, delta: 1 }] });
          push({ type: 'PILOT_MOVE', seat, moves: [{ lane: l, delta: -1 }] });
        });
      } else {
        lanes.forEach((l) => {
          [1, -1, 2, -2].forEach((d) => push({ type: 'PILOT_MOVE', seat, moves: [{ lane: l, delta: d }] }));
        });
        for (let i = 0; i < lanes.length; i++) {
          for (let j = i + 1; j < lanes.length; j++) {
            [1, -1].forEach((d1) => {
              [1, -1].forEach((d2) => {
                push({
                  type: 'PILOT_MOVE',
                  seat,
                  moves: [
                    { lane: lanes[i], delta: d1 },
                    { lane: lanes[j], delta: d2 }
                  ]
                });
              });
            });
          }
        }
      }
      push({ type: 'PILOT_SKIP', seat });
      break;
    }
    default:
      break;
  }
  return out;
}

/** 当前需要行动的座位 */
function currentSeat(state) {
  const vs = state.vs;
  if (!vs) return -1;
  switch (state.phase) {
    case PHASE.AUCTION:
      return vs.auction ? vs.auction.turn : -1;
    case PHASE.HM_BUY_SHARE:
    case PHASE.HM_LOAD_CARGO:
    case PHASE.HM_PLACE_SHIPS:
      return state.harborMaster;
    case PHASE.PLACE:
      return vs.placeQueue[vs.placePos];
    case PHASE.MOVE:
      return state.harborMaster;
    case PHASE.PIRATE_BOARD:
      return vs.boardQueue[vs.boardPos] ? vs.boardQueue[vs.boardPos].seat : -1;
    case PHASE.PIRATE_PLUNDER:
      return vs.pirateSeats.captain === null ? -1 : vs.pirateSeats.captain;
    case PHASE.PILOT:
      return vs.pilotQueue[vs.pilotPos] ? vs.pilotQueue[vs.pilotPos].seat : -1;
    default:
      return -1;
  }
}

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------

module.exports = {
  PHASE,
  DEFAULT_CONFIG,
  createGame,
  viewOf,
  logFor,
  validate,
  apply,
  nextVoyage,
  legalActions,
  currentSeat,
  wealthOf,
  rankPlayers,
  sharePrice,
  payable,
  cheapestFreeSlot,
  ejectableCrew,
  mustFillFreeFirst,
  canStillPlace,
  buildScript,
  createRng,
  rollDie,
  shuffle
};
