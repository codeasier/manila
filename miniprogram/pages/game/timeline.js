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
  banner: 1150, // 阶段横幅
  gap: 200, // 步骤间隔
  payout: 300, // 单笔收益到账
  arrive: 700, // 到港反馈
  dock: 760, // 触礁反馈
  plunder: 900, // 劫掠
  board: 620, // 海盗登船
  promote: 560, // 副手升任船长
  price: 640 // 涨价
};

const LANE_X = [L.laneCenterX(0), L.laneCenterX(1), L.laneCenterX(2)];

/** 阶段横幅：只在阶段真正切换时出现，避免每次行动都刷一条横幅打断视线 */
const BANNER_PHASES = {
  AUCTION: '竞标港务长',
  HM_BUY_SHARE: '港务长履职',
  PLACE: '放置手下',
  MOVE: '掷骰移船',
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
      disp.sailing = null;
      disp.wake[ev.lane] = false;
      ripple(L.berthCenterX(kind,key), L.berthCenterY(kind,key), kind === 'harbor' ? 'arrive' : 'place');
    });
    t += delay + 1160;
  };
  events.forEach((ev) => {
    if (opts.cue && opts.cues[ev.type]) at(t, () => opts.cue(ev.type));
    switch (ev.type) {
      // ---------------- 拍卖 ----------------
      case 'BID': {
        at(t, () => {
          float(50, 30, `${name(ev.seat)} 出价 ${ev.amount}`, 'bid');
        });
        t += T.gap;
        break;
      }

      case 'PASS_AUCTION': {
        at(t, () => {
          float(50, 30, `${name(ev.seat)} 放弃出价`, 'pass');
        });
        t += T.gap * 0.6;
        break;
      }

      case 'AUCTION_WON': {
        at(t, () => {
          float(50, 30, `${name(ev.seat)} 当选港务长`, 'arrive');
          if (ev.price > 0) float(50, 34, `-${ev.price}`, 'cost');
          flashSeat(ev.seat);
        });
        t += T.gap * 2.4;
        break;
      }

      case 'AUCTION_NO_BID': {
        at(t, () => {
          float(50, 30, '无人出价，港务长连任', 'pass');
        });
        t += T.gap * 2;
        break;
      }

      // ---------------- 港务长履职 ----------------
      case 'BUY_SHARE': {
        at(t, () => {
          float(L.ANCHOR.market.x, L.ANCHOR.market.y, `买入${goodsName(ev.goods)} −${ev.price}`, 'cost');
          flashSeat(ev.seat);
        });
        t += T.gap * 1.4;
        break;
      }

      case 'SKIP_SHARE': {
        at(t, () => {
          float(50, 30, '港务长不买股票', 'pass');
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
        at(t, () => {
          if (s.kind === 'cargo' && ev.lane !== null && ev.slot !== null) {
            disp.newSlots[ev.lane + ':' + ev.slot] = true;
          }
          ripple(a.x, a.y, 'place');
          if (ev.cost > 0) float(a.x, a.y, `-${ev.cost}`, 'cost');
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

      case 'BLIND_PASSENGER': {
        at(t, () => {
          float(50, 36, `${name(ev.seat)} 以盲乘客身份放置`, 'pass');
        });
        t += T.gap;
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

      case 'NEED_ARRIVE_ORDER': {
        at(t, () => {
          float(50, 40, '多船同时进港，请决定顺序', 'arrive');
        });
        t += T.gap * 1.5;
        break;
      }

      case 'ARRIVE': {
        const a = L.ANCHOR.lane[ev.lane];
        at(t, () => {
          disp.bump[ev.lane] = true;
          ripple(a.x, L.cellY(13, 'center'), 'arrive');
          float(a.x, L.cellY(13, 'center'), `${goodsName(ev.goods)}到港 ${ev.berth}`, 'arrive');
        });
        at(t + 520, () => { disp.bump[ev.lane] = false; });
        sail(ev, 'harbor', 380);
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

      // ---------------- 借款 ----------------
      case 'MORTGAGE': {
        at(t, () => {
          float(50, 60, `${name(ev.seat)} 抵押${goodsName(ev.goods)} +${ev.amount}`, 'gain');
          flashSeat(ev.seat);
        });
        t += T.gap;
        break;
      }

      case 'REDEEM': {
        at(t, () => {
          float(50, 60, `${name(ev.seat)} 赎回${goodsName(ev.goods)}`, 'cost');
          flashSeat(ev.seat);
        });
        t += T.gap;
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
  });

  // 阶段横幅：只在阶段真正切换时出现
  const phaseAfter = opts.phaseAfter;
  const bannerText = ['PRICE_UP','GAME_OVER'].includes(phaseAfter) ? '' : BANNER_PHASES[phaseAfter];
  if (bannerText && phaseAfter !== opts.phaseBefore && steps.length) {
    steps.unshift({
      t: 0,
      fn: () => {
        disp.seq += 1;
        disp.banner = { key: disp.seq, text: bannerText, sub: `第 ${opts.voyage} 航程` };
      }
    });
    steps.push({
      t: T.banner,
      fn: () => { disp.banner = null; }
    });
    // 横幅与首步重叠时把后续步骤整体后移，避免画面一出来就乱
    const shift = Math.max(0, T.banner - (steps.length > 2 ? steps[1].t : 0));
    if (shift > 0) {
      for (let i = 1; i < steps.length - 1; i++) steps[i].t += shift;
    }
  }

  steps.sort((a, b) => a.t - b.t);
  const total = steps.length ? steps[steps.length - 1].t + 80 : 0;
  return { steps, total, clearSeats };
}

module.exports = {
  T,
  BANNER_PHASES,
  LANE_X,
  buildTimeline
};
