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
  price: 640, // 涨价
  // 玩家操作的整屏播报：先让人看清「谁做了什么」，再放过渡动画。
  // 停留 1.5s（需求：播报要停留 1–2 秒），够读完「谁 + 做了什么 + 细节」三行。
  announce: 1500,
  announceGap: 140,
  // 「轮到某位玩家」整屏过场的停留时长（与播报同一档）
  turnCue: 1500
};

/**
 * 会整屏播报的「玩家操作」事件。
 *
 * 播报只在画面上停留 1.5s，不进历史记录，所以只放「桌上所有人都看得到」的动作。
 */
const ANNOUNCE_TYPES = [
  'BID', 'PASS_AUCTION', 'BUY_SHARE', 'SKIP_SHARE', 'LOAD_CARGO', 'PLACE_SHIPS',
  'PLACE', 'PASS_PLACE', 'ROLL',
  'PIRATE_BOARD', 'PIRATE_SKIP', 'PIRATE_DECIDE', 'PILOT_MOVE', 'PILOT_SKIP'
];

/**
 * 私密操作：整屏播报会当众点名「谁把哪种股票押了 / 赎回了」。
 * 股票是暗牌（引擎 viewOf 只给本人明细），所以这两类只留在日志里，不上屏。
 * BLIND_PASSENGER 同理 —— 盲乘客等于公开宣称「我没钱也没股票可押」。
 */
const PRIVATE_TYPES = ['MORTGAGE', 'REDEEM', 'BLIND_PASSENGER'];

/** 这批事件里有没有需要整屏播报的操作（供页面决定要不要播） */
function willAnnounce(events) {
  return (events || []).some((ev) => ev && ANNOUNCE_TYPES.indexOf(ev.type) >= 0);
}

/** 货物名，容错：拿不到就返回「—」，绝不抛错打断整条时间轴 */
function goodsText(g) {
  return g && R.GOODS[g] ? R.GOODS[g].name : '—';
}

/** 点位的中文名（与引擎日志口径一致） */
function spotText(spot) {
  if (!spot) return '';
  if (spot.kind === 'cargo') return `${goodsText(spot.goods)}货舱`;
  if (spot.kind === 'harbor') return `港口 ${spot.key}`;
  if (spot.kind === 'dock') return `船坞 ${spot.key}`;
  if (spot.kind === 'pirate') return (R.PIRATE.slots.find((x) => x.key === spot.key) || {}).name || '海盗船';
  if (spot.kind === 'pilot') return (R.PILOT[spot.key] || {}).name || '领航员';
  if (spot.kind === 'insurance') return R.INSURANCE.name;
  return spot.kind;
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
function describe(ev, game) {
  if (!ev || PRIVATE_TYPES.indexOf(ev.type) >= 0) return null;
  const lane = (n) => laneGoods(game, n);
  switch (ev.type) {
    case 'BID':
      return { title: '竞拍出价', detail: `${ev.amount} 比索`, tone: 'gold' };
    case 'PASS_AUCTION':
      return { title: '放弃出价', detail: '', tone: 'dim' };
    case 'BUY_SHARE':
      return { title: '买入股票', detail: `${goodsText(ev.goods)} · ${ev.price} 比索`, tone: 'gold' };
    case 'SKIP_SHARE':
      return { title: '不买股票', detail: '', tone: 'dim' };
    case 'LOAD_CARGO': {
      const list = Array.isArray(ev.goods) ? ev.goods : (ev.goods ? [ev.goods] : []);
      return { title: '装货上船', detail: list.map(goodsText).join(' · '), tone: 'gold' };
    }
    case 'PLACE_SHIPS':
      return { title: '摆船', detail: `起点 ${(ev.starts || []).join(' / ')}`, tone: 'gold' };
    case 'PLACE':
      return {
        title: '放置帮众',
        detail: spotText(ev.spot) + (ev.cost > 0 ? ` · 花费 ${ev.cost}` : ''),
        tone: 'act'
      };
    case 'PASS_PLACE':
      return { title: '本轮不放', detail: ev.locked ? '本航程不能再放' : '', tone: 'dim' };
    case 'ROLL':
      return { title: '掷骰移船', detail: '', tone: 'gold' };
    case 'PIRATE_BOARD':
      return {
        title: ev.ejected ? '挤掉帮众登船' : '海盗登船',
        detail: `${lane(ev.lane)}船`,
        tone: 'pirate'
      };
    case 'PIRATE_SKIP':
      return { title: '海盗不登船', detail: '', tone: 'dim' };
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
    case 'PILOT_SKIP':
      return { title: '领航员不动', detail: '', tone: 'dim' };
    default:
      return null;
  }
}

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
  /**
   * 玩家操作的整屏播报。
   *
   * 文案统一走模块级 describe()：完整时间轴与「只播报」时间轴共用同一份，
   * 不会各写一份后漂移。返回 null 的事件（系统结果 / 私密操作）直接跳过。
   *
   * @returns {boolean} 这个事件是否播报了（播报了就顺延时间轴）
   */
  const announce = (ev) => {
    const text = describe(ev, game);
    if (!text) return false;
    disp.seq += 1;
    const key = disp.seq;
    at(t, () => {
      // who 在调用时就取好：事件可能缺 seat（重放或测试构造的事件），
      // 那时不能去读 players[undefined].name
      disp.announce = {
        key,
        who: ev.seat === undefined || ev.seat === null ? '' : name(ev.seat),
        title: text.title,
        detail: text.detail || '',
        tone: text.tone || 'act'
      };
    });
    at(t + T.announce, () => {
      if (disp.announce && disp.announce.key === key) disp.announce = null;
    });
    t += T.announce + T.announceGap;
    return true;
  };

  events.forEach((ev) => {
    if (opts.cue && opts.cues[ev.type]) at(t, () => opts.cue(ev.type));
    // 先播报：这一步是玩家自己做的决定（私密操作与系统结果不会播报）
    announce(ev);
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
  //
  // ⚠️ 横幅必须排在播报之后。两者都是屏幕中央的大字，同时出现会叠成一团：
  //   先播报「谁做了什么」，播完再打「现在进入什么阶段」。
  // 所以这里不再 unshift 到 t=0，而是接在整条时间轴末尾。
  const phaseAfter = opts.phaseAfter;
  const bannerText = ['PRICE_UP','GAME_OVER'].includes(phaseAfter) ? '' : BANNER_PHASES[phaseAfter];
  if (bannerText && phaseAfter !== opts.phaseBefore && steps.length) {
    const start = Math.max(0, t);
    steps.push({
      t: start,
      fn: () => {
        disp.seq += 1;
        disp.banner = { key: disp.seq, text: bannerText, sub: `第 ${opts.voyage} 航程` };
      }
    });
    steps.push({
      t: start + T.banner,
      fn: () => { disp.banner = null; }
    });
    t = start + T.banner + T.gap;
  }

  steps.sort((a, b) => a.t - b.t);
  const total = steps.length ? steps[steps.length - 1].t + 80 : 0;
  return { steps, total, clearSeats };
}

/**
 * 只播报、不放动画的时间轴。
 *
 * 两种场景会走这里：
 *   · 动画关掉了（设置里关 / 链接带 anim=0）—— 但「谁做了什么」仍然要全屏告知，
 *     以前这种模式下操作只会进那行小日志，玩家完全看不出别人做了什么；
 *   · 联机重放一条不含动画事件的动作（原先直接 render，等于静默）。
 *
 * 与 buildTimeline 共用 describe() 的文案，所以口径完全一致；区别只是不排任何
 * 飘字 / 涟漪 / 骰子步骤，也不打阶段横幅（那是动画的一部分）。
 *
 * @param {object} opts { events, disp, game }
 * @returns {{steps: Array<{t:number, fn:function}>, total: number, clearSeats: function}}
 */
function buildAnnounceTimeline(opts) {
  const { events, disp, game } = opts;
  const steps = [];
  let t = 0;
  const name = (seat) => game.players[seat].name;

  (events || []).forEach((ev) => {
    const text = describe(ev, game);
    if (!text) return;
    disp.seq += 1;
    const key = disp.seq;
    const at = t;
    steps.push({
      t: at,
      fn: () => {
        disp.announce = {
          key,
          who: ev.seat === undefined || ev.seat === null ? '' : name(ev.seat),
          title: text.title,
          detail: text.detail || '',
          tone: text.tone || 'act'
        };
      }
    });
    steps.push({
      t: at + T.announce,
      fn: () => {
        if (disp.announce && disp.announce.key === key) disp.announce = null;
      }
    });
    t += T.announce + T.announceGap;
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
