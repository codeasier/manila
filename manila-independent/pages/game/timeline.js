/**
 * 动画时间轴（纯函数：引擎事件 → 带时间偏移的步骤列表）
 *
 * 设计要点：
 * 1. 事件顺序即动画顺序。引擎保证事件按真实发生的先后推送（见 engine.js
 *    PILOT_MOVE 的调整），这里只做「每个事件占用一段时间」的排布。
 * 2. 播放期间页面 busy = true 锁住输入，播完 resetDisp() 对齐引擎状态。
 * 3. 每一步都是 { t, fn }，fn 只修改显示层 disp 并调用 render()。
 * 4. 动画开关关闭时（设置或链接 anim=0），页面直接跳过时间轴。
 *
 * 覆盖引擎全部事件类型：没列到的事件会走 default 分支（不产生动画，
 * 但会在 console 警告，避免「引擎加了新事件、界面悄悄没反应」）。
 */

const R = require('../../engine/rules-data');
const L = require('./layout');

/** 动画节奏（ms）。整体比旧版慢一档，让每一步都看得清 */
const T = {
  dice: 760, // 骰子翻滚
  diceSettle: 600, // 骰子落定
  step: 170, // 船前进一格
  stepGap: 60, // 相邻两格之间的呼吸
  drop: 420, // 米宝落下
  float: 1250, // 飘字
  banner: 720,
  arrivalGap: 120,
  gap: 200, // 步骤间隔
  payout: 300, // 单笔收益到账
  arrive: 700, // 到港反馈
  dock: 760, // 触礁反馈
  plunder: 900, // 劫掠
  board: 620, // 海盗登船
  promote: 560, // 副手升任船长
  price: 640, // 涨价
  // 只有本人回合保留整屏提示
  turnCue: 1500
};

// 普通动作只走棋盘反馈和已有日志。
const ANNOUNCE_TYPES = [
  'AUCTION_WON', 'AUCTION_NO_BID', 'ARRIVE', 'DOCK', 'PLUNDER',
  'PIRATE_BOARD', 'PIRATE_DECIDE', 'PILOT_MOVE'
];

/**
 * 私密操作：整屏播报会当众点名「谁把哪种股票押了 / 赎回了」。
 * 股票是暗牌（引擎 viewOf 只给本人明细），所以这两类只留在日志里，不上屏。
 * BLIND_PASSENGER 同理 —— 盲乘客等于公开宣称「我没钱也没股票可押」。
 */
const PRIVATE_TYPES = ['MORTGAGE', 'REDEEM', 'BLIND_PASSENGER'];

/** 这批事件里有没有关键横幅 */
function roomShare(ev, game) {
  return (ev.type === 'BUY_SHARE' || ev.type === 'SKIP_SHARE') &&
    game && game.config && typeof game.config.announceShare === 'boolean';
}

function willAnnounce(events, game) {
  return (events || []).some((ev) => ev && (ANNOUNCE_TYPES.includes(ev.type) || roomShare(ev, game)));
}

/** 货物名，容错：拿不到就返回「—」，绝不抛错打断整条时间轴 */
function goodsText(g) {
  return g && R.GOODS[g] ? R.GOODS[g].name : '—';
}

/** 某条航线上的货物名，容错：航线不存在时返回「—」 */
function laneGoods(game, lane) {
  const ship = game.vs && game.vs.ships ? game.vs.ships[lane] : null;
  return ship ? goodsText(ship.goods) : '—';
}

/**
 * 一条事件该怎么播报：{ title, detail, tone }。
 *
 * 抽成模块级纯函数，是因为「只播报、不放动画」的时间轴（动画关闭 / 联机重放）
 * 与完整时间轴要共用同一套文案，不能各写一份 —— 写两份迟早会漂。
 * 返回 null 表示这类事件不播报（系统结果或私密操作）。
 *
 * @param {object} ev   引擎事件
 * @param {object} game 引擎状态（只读，用于取航线上的货物名）
 */
function describe(ev, game, me) {
  if (!ev || PRIVATE_TYPES.indexOf(ev.type) >= 0) return null;
  if (roomShare(ev, game)) {
    if (ev.type === 'SKIP_SHARE') return { title: '港务长未购入股票' };
    const show = game.config.announceShare || ev.seat === me;
    return { title: '港务长已购入股票', detail: show ? goodsText(ev.goods) : '' };
  }
  const lane = (n) => laneGoods(game, n);
  switch (ev.type) {
    case 'AUCTION_WON':
      return { title: '当选港务长', detail: `${ev.price} 比索` };
    case 'AUCTION_NO_BID':
      return { title: '港务长连任', detail: '无人出价' };
    case 'ARRIVE': {
      const ships = ev.arrivals || [ev];
      return { title: ships.length > 1 ? `${ships.length} 艘船到港` : '船只到港',
        detail: ships.map(s => goodsText(s.goods) + (s.berth || '')).join(' · ') };
    }
    case 'DOCK':
      return { title: '进入船坞', detail: goodsText(ev.goods) };
    case 'PLUNDER':
      return { title: '海盗劫掠', detail: goodsText(ev.goods) };
    case 'PIRATE_BOARD':
      return {
        title: ev.ejected ? '挤掉帮众登船' : '海盗登船',
        detail: `${lane(ev.lane)}船`,
        tone: 'pirate'
      };
    case 'PIRATE_DECIDE':
      return {
        title: '决定被劫船只去向',
        detail: ev.toHarbor ? '送进港 · 货物涨价' : '送进船坞 · 不涨价',
        tone: 'pirate'
      };
    case 'PILOT_MOVE':
      return {
        title: '领航员推船',
        detail: (ev.moves || [])
          .map((m) => `${lane(m.lane)} ${m.delta > 0 ? '+' : ''}${m.delta}`)
          .join(' · '),
        tone: 'pilot'
      };
    default:
      return null;
  }
}

// 仅合并相邻到港，不跨越其他决策，也不改写引擎事件。
function batches(events) {
  const result = [];
  for (const ev of events || []) {
    if (!ev || PRIVATE_TYPES.includes(ev.type)) continue;
    const last = result[result.length - 1];
    if (ev.type !== 'ARRIVE') result.push(ev);
    else if (last && last.type === 'ARRIVE') last.arrivals.push(ev);
    else result.push({ type: 'ARRIVE', arrivals: [ev] });
  }
  return result;
}

function banner(steps, disp, t, text, sub) {
  const key = ++disp.seq;
  steps.push({ t, fn: () => { disp.banner = { key, text, sub }; } });
  steps.push({ t: t + T.banner, fn: () => {
    if (disp.banner && disp.banner.key === key) disp.banner = null;
  } });
}

const LANE_X = [L.laneCenterX(0), L.laneCenterX(1), L.laneCenterX(2)];

/** 阶段横幅：只在阶段真正切换时出现，避免每次行动都刷一条横幅打断视线 */
const BANNER_PHASES = {
  AUCTION: '竞标港务长',
  PLACE: '放置手下',
  PIRATE_BOARD: '海盗登船',
  PILOT: '领航员领航',
  PIRATE_PLUNDER: '海盗劫掠',
  PRICE_UP: '航程结算',
  GAME_OVER: '游戏结束'
};

/**
 * 把一批引擎事件排成时间轴。
 * @param {object} opts
 *   events      引擎返回的事件数组
 *   disp        显示层（会被 fn 修改）
 *   game        引擎状态（只读，用于取名字等）
 *   phaseBefore 动作发生前的阶段（用于判断是否需要打阶段横幅）
 *   phaseAfter  动作后的阶段
 *   voyage      当前航程号
 *   me          我的座位号（省略按 0），决定资产区闪谁的现金
 * @returns {{steps: Array<{t:number, fn:function}>, total: number}}
 */
function buildTimeline(opts) {
  const { events, disp, game } = opts;
  const steps = [];
  let t = 0;
  const me = opts.me === undefined ? 0 : opts.me;

  const at = (ms, fn) => steps.push({ t: ms, fn });
  const name = (seat) => game.players[seat].name;
  const goodsName = (g) => R.GOODS[g].name;

  /** 冒一条飘字 */
  const float = (x, y, text, cls) => {
    disp.seq += 1;
    const id = disp.seq;
    disp.floats = disp.floats.concat([{ id, x, y, text, cls: cls || 'gain' }]);
  };

  /** 落点涟漪 */
  const ripple = (x, y, cls) => {
    disp.seq += 1;
    const id = disp.seq;
    disp.ripples = disp.ripples.concat([{ id, x, y, cls: cls || 'place' }]);
  };

  /** 某座位资产闪一下 */
  const flashSeat = (seat) => {
    disp.seatFlash[seat] = true;
    // 资产区只闪「我」的：me 由调用方传入，联机时每端是自己的座位
    if (seat === me) disp.cashFlash = true;
  };

  const clearSeats = () => {
    disp.seatFlash = {};
    disp.cashFlash = false;
  };

  // 引擎已完成整步，画面仍须从掷骰前的位置出发。
  disp.pendingPort = {};
  events.forEach(ev => {
    if (ev.type === 'ARRIVE' || ev.type === 'DOCK') disp.pendingPort[ev.lane] = true;
  });
  const sail = (ev, kind, delay) => {
    const key = ev.berth || 'A';
    at(t + delay, () => {
      disp.pendingPort[ev.lane] = false;
      disp.sailing = ev.lane;
      disp.wake[ev.lane] = true;
      disp.tilt[ev.lane] = false;
    });
    at(t + delay + 820, () => {
      if (disp.sailing === ev.lane) disp.sailing = null;
      disp.wake[ev.lane] = false;
      ripple(L.berthCenterX(kind,key), L.berthCenterY(kind,key), kind === 'harbor' ? 'arrive' : 'place');
    });
  };
  let bannerEnd = 0;
  batches(events).forEach((ev) => {
    if (opts.cue && opts.cues[ev.type]) at(t, () => opts.cue(ev.type));
    if (eventBanner(steps, disp, game, t, ev, opts.me)) bannerEnd = t + T.banner;
    switch (ev.type) {
      // ---------------- 拍卖 ----------------
      case 'BID':
      case 'PASS_AUCTION': {
        const bid = ev.type === 'BID';
        const duration = bid ? 900 : 700;
        at(t, () => {
          disp.bidBubble = { seat: ev.seat, text: bid ? `出价 ${ev.amount}` : '弃拍',
            duration: duration / (opts.rate || 1) };
        });
        t += duration;
        at(t, () => { disp.bidBubble = null; });
        break;
      }

      case 'AUCTION_WON': {
        at(t, () => {
          if (ev.price > 0) float(50, 34, `-${ev.price}`, 'cost');
          flashSeat(ev.seat);
        });
        t += T.gap * 2.4;
        break;
      }

      case 'AUCTION_NO_BID': {
        t += T.gap * 2;
        break;
      }

      // ---------------- 港务长履职 ----------------
      case 'BUY_SHARE': {
        at(t, () => {
          if (!roomShare(ev, game)) float(L.ANCHOR.market.x, L.ANCHOR.market.y, `买入${goodsName(ev.goods)} −${ev.price}`, 'cost');
          flashSeat(ev.seat);
        });
        t += T.gap * 1.4;
        break;
      }

      case 'SKIP_SHARE': {
        at(t, () => {
          if (!roomShare(ev, game)) float(50, 30, '港务长不买股票', 'pass');
        });
        t += T.gap;
        break;
      }

      case 'LOAD_CARGO': {
        at(t, () => {
          float(50, 36, '装货上船', 'pilot');
        });
        t += T.gap * 1.4;
        break;
      }

      case 'PLACE_SHIPS': {
        at(t, () => {
          float(50, 40, `摆船 ${ev.starts.join(' / ')}`, 'pilot');
        });
        t += T.gap * 1.6;
        break;
      }

      // ---------------- 放置 ----------------
      case 'PLACE': {
        const s = ev.spot;
        const a = L.anchorOf(s, ev.lane);
        if (opts.launch) {
          // 引擎已经落子，首帧先隐藏终点，保留布局供页面测量。
          disp.incoming = s.kind === 'cargo' ? `cargo${ev.lane}-${ev.slot}` : s.kind + (s.key || '');
          at(t, () => opts.launch(ev.seat, T.drop / (opts.rate || 1)));
          t += T.drop;
        }
        at(t, () => {
          disp.incoming = '';
          disp.flight = null;
          if (!opts.launch && s.kind === 'cargo' && ev.lane !== null && ev.slot !== null) {
            disp.newSlots[ev.lane + ':' + ev.slot] = true;
          }
          ripple(a.x, a.y, 'place');
          if (ev.cost > 0) float(a.x, a.y, `-${ev.cost}`, 'cost');
          else if (s.kind === 'cargo' && ev.cost === 0) float(a.x, a.y, '免费');
          flashSeat(ev.seat);
        });
        at(t + T.drop, () => {
          disp.newSlots = {};
        });
        t += T.drop + T.gap;
        break;
      }

      case 'PASS_PLACE': {
        at(t, () => {
          float(50, 36, `${name(ev.seat)} 本轮不放`, 'pass');
        });
        t += T.gap * 0.8;
        break;
      }

      // ---------------- 掷骰移船 ----------------
      case 'ROLL': {
        const before = ev.from || disp.shipPos.slice();
        at(t, () => {
          disp.rolling = true;
          disp.diceStage = true;
          disp.dice = [null, null, null];
          disp.rollTicker = 0;
        });
        // 翻滚期间跳动假点数，落定后才显示真实点数
        const faces = [0, 4, 2, 5, 1, 3, 0];
        const ticks = faces.length;
        for (let k = 1; k <= ticks; k++) {
          const progress = k / (ticks + 1);
          at(t + Math.round(T.dice * progress * (0.55 + 0.45 * progress)), () => {
            disp.rollTicker = k;
            disp.dice = [0, 1, 2].map((i) =>
              ev.dice[i] === null ? null : ((faces[k - 1] + i * 5 + (disp.seq || 0)) % 6) + 1
            );
          });
        }
        at(t + T.dice, () => {
          disp.rolling = false;
          disp.dice = ev.dice.slice();
        });
        // 落定后再停一小会儿让玩家看清点数，然后收起特效层
        at(t + T.dice + T.diceSettle, () => {
          disp.diceStage = false;
        });
        t += T.dice + T.diceSettle + T.gap;

        // 三艘船依次逐格前进；已停靠的船跳过
        for (let i = 0; i < 3; i++) {
          const dice = ev.dice[i];
          if (dice === null) continue;
          const from = before[i];
          const to = Math.min(R.SHIP.trackMax, from + dice);
          const steps = Math.max(0, to - from);
          for (let s = 1; s <= steps; s++) {
            at(t, () => {
              disp.shipPos[i] = from + s;
              disp.hop[i] = true;
              disp.wake[i] = true;
            });
            at(t + T.step, () => {
              disp.hop[i] = false;
            });
            t += T.step + T.stepGap;
          }
          at(t, () => { disp.wake[i] = false; });
          t += T.gap * 0.6;
        }
        break;
      }

      case 'ARRIVE': {
        ev.arrivals.forEach((ship, i) => {
          const delay = i * T.arrivalGap;
          const lane = ship.lane;
          at(t + delay, () => {
            disp.bump[lane] = true;
            ripple(L.ANCHOR.lane[lane].x, L.cellY(13, 'center'), 'arrive');
          });
          at(t + delay + 520, () => { disp.bump[lane] = false; });
          sail(ship, 'harbor', delay + 380);
        });
        t += (ev.arrivals.length - 1) * T.arrivalGap + 380 + 820 + T.gap;
        break;
      }

      case 'DOCK': {
        const a = L.ANCHOR.lane[ev.lane];
        const text = ev.reason === 'overflow' ? '港口已满，转进船坞'
          : ev.reason === 'plunder' ? '被劫后送进船坞'
            : `${goodsName(ev.goods)}触礁`;
        at(t, () => {
          disp.shake[ev.lane] = true;
          disp.tilt[ev.lane] = true;
          const y = L.cellY(disp.shipPos[ev.lane] == null ? 13 : disp.shipPos[ev.lane], 'center');
          const effect = ev.reason === 'overflow' ? 'place' : ev.reason === 'plunder' ? 'pirate' : 'reef';
          ripple(a.x, y, effect);
          float(a.x, y, text, 'dock');
        });
        at(t + 560, () => { disp.shake[ev.lane] = false; });
        sail(ev, 'dock', 580);
        t += 580 + 820 + T.gap;
        break;
      }

      // ---------------- 海盗 ----------------
      case 'PIRATE_BOARD': {
        const a = L.ANCHOR.lane[ev.lane];
        at(t, () => {
          disp.boarding = {seat:ev.seat,lane:ev.lane,slot:ev.slot,land:false};
        });
        at(t + 60, () => { disp.boarding.land = true; });
        at(t + 520, () => {
          disp.boarding = null;
          disp.newSlots[ev.lane + ':' + ev.slot] = true;
          ripple(a.x, L.cellY(12, 'center'), 'pirate');
          float(a.x, L.cellY(12, 'center'), `${name(ev.seat)} 登船`, 'pirate');
          flashSeat(ev.seat);
        });
        at(t + 520 + T.drop, () => { disp.newSlots = {}; });
        t += 520 + Math.max(T.board,T.drop) + T.gap;
        break;
      }

      case 'PIRATE_EJECT': {
        const a = L.ANCHOR.lane[ev.lane];
        at(t, () => {
          float(a.x, L.cellY(12, 'center'), `${name(ev.seat)} 被挤下船`, 'dock');
        });
        t += T.gap;
        break;
      }

      case 'PIRATE_PROMOTE': {
        at(t, () => {
          float(L.ANCHOR.pirate.x, L.ANCHOR.pirate.y, `${name(ev.seat)} 升任船长`, 'pirate');
        });
        t += T.promote;
        break;
      }

      case 'PIRATE_SKIP': {
        at(t, () => {
          float(L.ANCHOR.pirate.x, L.ANCHOR.pirate.y, '海盗不登船', 'pass');
        });
        t += T.gap;
        break;
      }

      case 'PIRATE_DECIDE': {
        const a = L.ANCHOR.lane[ev.lane];
        at(t, () => {
          float(a.x, L.cellY(12, 'center'), ev.toHarbor ? '船长决定：进港' : '船长决定：进船坞', 'pirate');
        });
        t += T.gap * 1.6;
        break;
      }

      case 'PLUNDER': {
        const a = L.ANCHOR.lane[ev.lane];
        at(t, () => {
          disp.shake[ev.lane] = true;
          disp.tilt[ev.lane] = true;
          const y = L.cellY(13, 'center');
          ripple(a.x, y, 'raid');
          float(a.x, y, `劫掠 +${ev.each}`, 'pirate');
          ev.pirates.forEach(flashSeat);
        });
        at(t + 600, () => { disp.shake[ev.lane] = false; });
        at(t, () => { disp.raidFlag = goodsName(ev.goods); });
        at(t + 1160, () => { disp.raidFlag = ''; });
        t += 1160 + T.gap;
        break;
      }

      // ---------------- 领航员 ----------------
      case 'PILOT_MOVE': {
        ev.moves.forEach((m) => {
          const from = m.from !== undefined ? m.from : disp.shipPos[m.lane];
          const to = m.to !== undefined
            ? m.to
            : Math.max(0, Math.min(R.SHIP.trackMax, from + m.delta));
          const steps = Math.max(1, Math.abs(to - from));
          const dir = to >= from ? 1 : -1;
          // 领航员逐格推船，和掷骰共用一套移动表现
          for (let s = 1; s <= steps; s++) {
            const pos = from + dir * s;
            at(t, () => {
              disp.shipPos[m.lane] = pos;
              disp.hop[m.lane] = true;
              disp.wake[m.lane] = dir > 0;
            });
            at(t + T.step, () => { disp.hop[m.lane] = false; });
            t += T.step + T.stepGap;
          }
          at(t, () => {
            disp.wake[m.lane] = false;
            float(LANE_X[m.lane], L.cellY(10, 'center'), m.delta > 0 ? `+${m.delta}` : String(m.delta), 'pilot');
          });
          t += T.gap;
        });
        break;
      }

      case 'PILOT_SKIP': {
        at(t, () => {
          float(L.ANCHOR.pilot.x, L.ANCHOR.pilot.y, '领航员不动', 'pass');
        });
        t += T.gap;
        break;
      }

      // ---------------- 结算 ----------------
      case 'CARGO_PAYOUT': {
        const a = L.ANCHOR.lane[ev.lane];
        at(t, () => {
          float(a.x, L.cellY(6, 'center'), `货舱 +${ev.each}`, 'gain');
          ripple(a.x, L.cellY(6, 'center'), 'gain');
        });
        t += T.payout;
        break;
      }

      case 'CARGO_SKIPPED': {
        const a = L.ANCHOR.lane[ev.lane];
        at(t, () => {
          float(a.x, L.cellY(6, 'center'), '被劫，帮众空手而归', 'dock');
        });
        t += T.payout;
        break;
      }

      case 'HARBOR_PAYOUT': {
        const x = L.berthCenterX('harbor', ev.berth);
        at(t, () => {
          float(x, L.berthCenterY('harbor', ev.berth), `港口 +${ev.amount}`, 'gain');
          ripple(x, L.berthCenterY('harbor', ev.berth), 'gain');
          flashSeat(ev.seat);
        });
        t += T.payout;
        break;
      }

      case 'DOCK_PAYOUT': {
        const x = L.berthCenterX('dock', ev.berth);
        at(t, () => {
          float(x, L.berthCenterY('dock', ev.berth), `船坞 +${ev.amount}`, 'gain');
          ripple(x, L.berthCenterY('dock', ev.berth), 'gain');
          flashSeat(ev.seat);
        });
        t += T.payout;
        break;
      }

      case 'INSURANCE_TAKE': {
        at(t, () => {
          float(L.ANCHOR.insurance.x, L.ANCHOR.insurance.y, `保险 +${ev.amount}`, 'gain');
          ripple(L.ANCHOR.insurance.x, L.ANCHOR.insurance.y, 'gain');
          flashSeat(ev.seat);
        });
        t += T.payout;
        break;
      }

      case 'INSURANCE_PAY': {
        at(t, () => {
          float(L.ANCHOR.insurance.x, L.ANCHOR.insurance.y, `赔付 -${ev.paid}`, 'cost');
          flashSeat(ev.seat);
        });
        t += T.payout + T.gap * 0.5;
        break;
      }

      case 'PRICE_UP': {
        at(t, () => {
          disp.priceFlash[ev.goods] = true;
          float(L.ANCHOR.market.x, L.ANCHOR.market.y, `${goodsName(ev.goods)} 涨到 ${ev.price}`, 'price');
        });
        at(t + T.price, () => { disp.priceFlash[ev.goods] = false; });
        t += T.price + T.gap * 0.6;
        break;
      }

      // ---------------- 轮次切换（不产生动画，仅推进时间轴）----------------
      case 'AUCTION_TURN':
      case 'PLACE_ROUND':
      case 'PLACE_TURN':
      case 'MOVE_ROUND':
      case 'PILOT_PHASE':
      case 'PILOT_TURN':
      case 'PIRATE_BOARD_PHASE':
      case 'PIRATE_TURN':
      case 'PIRATE_PLUNDER_PHASE':
      case 'HM_DUTY_START':
      case 'VOYAGE_END':
        break;

      case 'GAME_OVER':
        break;

      default:
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[timeline] 未处理的事件类型：' + ev.type);
        }
        break;
    }
    t = Math.max(t, bannerEnd);
  });

  // 已播关键结果时不追加阶段横幅。
  const phaseAfter = opts.phaseAfter;
  const bannerText = ['PRICE_UP','GAME_OVER'].includes(phaseAfter) ? '' : BANNER_PHASES[phaseAfter];
  if (!bannerEnd && bannerText && phaseAfter !== opts.phaseBefore && steps.length) {
    banner(steps, disp, t, bannerText, `第 ${opts.voyage} 航程`);
  }

  steps.sort((a, b) => a.t - b.t);
  const total = steps.length ? steps[steps.length - 1].t + 80 : 0;
  return { steps, total, clearSeats };
}

function eventBanner(steps, disp, game, t, ev, me) {
  const text = describe(ev, game, me);
  if (!text) return false;
  const player = game.players[ev.seat];
  banner(steps, disp, t, text.title, [player && player.name, text.detail].filter(Boolean).join(' · '));
  return true;
}

// 精简播放：只保留关键横幅。
function buildAnnounceTimeline(opts) {
  const { events, disp, game } = opts;
  const steps = [];
  let t = 0;
  batches(events).forEach((ev) => {
    if (eventBanner(steps, disp, game, t, ev, opts.me)) t += T.banner;
  });

  steps.sort((a, b) => a.t - b.t);
  const total = steps.length ? steps[steps.length - 1].t + 80 : 0;
  return { steps, total, clearSeats: () => {} };
}

module.exports = {
  T,
  BANNER_PHASES,
  LANE_X,
  ANNOUNCE_TYPES,
  PRIVATE_TYPES,
  willAnnounce,
  describe,
  buildTimeline,
  buildAnnounceTimeline
};
