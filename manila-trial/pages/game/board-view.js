/**
 * 牌桌视图模型（纯函数）
 *
 * 职责：把引擎状态 + 显示层（动画期间的临时状态）转成 WXML 直接可用的 data。
 * 不持有任何状态、不调用 setData、不做任何规则判断 —— 规则判断全部交给引擎。
 *
 * 「显示层 disp」是动画期间的临时覆盖：船位、骰子、飘字等。动画播完后
 * game.js 会 resetDisp() 把显示层对齐回引擎状态，画面不会残留中间态。
 */

const E = require('../../engine/engine');
const X = require('../../engine/expect');
const R = require('../../engine/rules-data');
const L = require('./layout');

/** 座位配色：避开四种货物的颜色（人参米黄/肉豆蔻棕/丝绸蓝/玉绿），避免混淆 */
const SEAT_COLORS = ['#f7b334', '#e5484d', '#9b6bdf', '#38bdf8', '#f472b6'];

/**
 * 座位阵营色的三档：亮（指示灯/棋子）、中（卡片上半）、深（卡片下半）。
 * 玩家卡片用「中 → 深」的渐变做底，亮色留给左侧指示灯 ——
 * 整张卡铺亮色的话，奶油色文字读不清。
 */
const SEAT_TONE = [
  { bright: '#f7b334', mid: '#8f5f16', deep: '#4a2f08' },
  { bright: '#e5484d', mid: '#8e2428', deep: '#4a1012' },
  { bright: '#9b6bdf', mid: '#5c3c8e', deep: '#2f1c4a' },
  { bright: '#38bdf8', mid: '#1c6c96', deep: '#0c364e' },
  { bright: '#f472b6', mid: '#983c6e', deep: '#4e1c36' }
];

/** 座位配色 → 米宝素材文件名（顺序与 SEAT_COLORS 对应：金/红/紫/青/粉） */
const MEEPLE_ASSETS = ['meeple_gold', 'meeple_red', 'meeple_purple', 'meeple_cyan', 'meeple_pink'];

/** 货物单字简称（顶部价格轨与船上标记用） */
const GOODS_SHORT = { ginseng: '参', nutmeg: '蔻', silk: '丝', jade: '玉' };

/**
 * 货物色块（黑市顶栏、船头标识）直接取规则数据的 color，
 * 不再另立一套 —— 两套色值迟早会走样，而骰子颜色必须与它同源。
 *
 * 肉豆蔻是炭黑而不是纯黑：纯黑块在深青底上会直接「消失」。
 */
const GOODS_BAR = R.GOODS_ORDER.reduce((acc, k) => {
  acc[k] = R.GOODS[k].color;
  return acc;
}, {});

/** 色块上的字色：深色块必须反白，否则肉豆蔻会变成黑底黑字 */
const GOODS_BAR_INK = { ginseng: '#1e0e02', nutmeg: '#f5e3c0', silk: '#ffffff', jade: '#ffffff' };

/** 深色底上的货物文字色（借款面板、选项卡）：不能用 color，肉豆蔻的黑色字看不见 */
const GOODS_INK = R.GOODS_ORDER.reduce((acc, k) => {
  acc[k] = R.GOODS[k].ink;
  return acc;
}, {});

/** 货物 → 货箱图标（黑市价格轨与船上标记用） */
const GOODS_ICON = {
  ginseng: '/assets/game/ui/goods_ginseng.png',
  nutmeg: '/assets/game/ui/goods_nutmeg.png',
  silk: '/assets/game/ui/goods_silk.png',
  jade: '/assets/game/ui/goods_jade.png'
};

/**
 * 货物 → 船体素材。
 *
 * 统一用空船（ship_empty）：它自带 4 个圆形凹槽，与规则里的货舱位
 * （最多 4 个：玉 3/4/5/5）对得上。参船/玉船素材的甲板是货箱格，
 * 和叠加的圆形槽位会叠在一起（截图确认过），所以不用。
 * 装的是什么货由船头的货物标识牌区分。
 */
const GOODS_ASSET = {
  ginseng: '/assets/game/ui/ship_empty.png',
  nutmeg: '/assets/game/ui/ship_empty.png',
  silk: '/assets/game/ui/ship_empty.png',
  jade: '/assets/game/ui/ship_empty.png'
};

/**
 * 空船素材里 4 个凹槽的圆心（占船宽/船高的百分比）。
 * 由 tools 逐像素聚类测得：两上（y 49.1%）、一中（64.4%）、一下（81.8%），
 * 直径约占船宽 32%。
 *
 * ⚠️ 货舱位的渲染位置必须跟素材走 —— 用 flex 自动排布会错开凹槽，
 * 棋子就压在木板上而不是槽里（截图确认过）。所以这里给出坐标，
 * 槽位数量不足 4 个时按槽位下标取对应凹槽。
 */
const HOLD_SLOTS = [
  { x: 31.8, y: 49.1 },
  { x: 67.3, y: 49.1 },
  { x: 49.5, y: 64.4 },
  { x: 49.5, y: 81.8 }
];

/** 货物 → 货箱图标（黑市价格轨与船上标记用） */

/** 货物 → 股票卡面（素材里根茎卡只有一张，三种根茎类货物共用） */
/** 货物 → 股票卡面（v2 素材四种货物各有专属插画） */
const SHARE_CARD = {
  ginseng: '/assets/game/ui/card_ginseng.png',
  nutmeg: '/assets/game/ui/card_nutmeg.png',
  silk: '/assets/game/ui/card_silk.png',
  jade: '/assets/game/ui/card_jade.png'
};

/** 航线 → 骰子素材（绿/红/蓝/黄四色，固定按航线分配，与货物无关） */
const DICE_ASSETS = ['die_green', 'die_red', 'die_blue', 'die_yellow'];

/** 座位色 → 米宝素材路径 */
function meepleSrc(seat) {
  return '/assets/game/ui/' + MEEPLE_ASSETS[seat] + '.png';
}

const BERTH_KEYS = ['A', 'B', 'C'];

function isAtSea(ship) {
  return !!ship && !ship.arrived && !ship.docked;
}

function fmtEV(v) {
  if (v === null || v === undefined) return '';
  return (v >= 0 ? '+' : '') + v.toFixed(1);
}

/**
 * 点位的合法性、费用与 EV（只在轮到我放置时才算）。
 * 界面上「能不能点」与「引擎让不让放」永远是同一个判断源。
 *
 * ⚠️ 座位取 ctx.me 而不是写死 0：联机时每个客户端的「我」是自己的座位，
 * 别人的股票是暗牌，写死 0 会让每个人看到房主的视角。
 *
 * ⚠️ ctx.hideEV 为真时（玩家对战）不返回 EV —— 预估收益是给新手的人机辅助，
 * 联机对局里给出它等于替所有真人做决策，破坏博弈。
 */
function spotMeta(ctx, spot) {
  if (!ctx.placing) return { legal: false, ev: '', cost: null, evNeg: false };
  const me = ctx.me === undefined ? 0 : ctx.me;
  const legal = E.validate(ctx.game, { type: 'PLACE', seat: me, spot }).ok;
  if (!legal) return { legal: false, ev: '', cost: null, evNeg: false };
  if (ctx.hideEV) {
    let cost = 0;
    if (spot.kind === 'cargo') {
      const slots = R.GOODS[spot.goods].slots;
      const ship = ctx.game.vs.ships.find(s => s && s.goods === spot.goods);
      cost = slots[E.cheapestFreeSlot(slots, ship.crew)];
    } else if (spot.kind === 'pirate') cost = R.PIRATE.slots.find(s => s.key === spot.key).cost;
    else if (spot.kind === 'pilot') cost = R.PILOT[spot.key].cost;
    else if (spot.kind !== 'insurance') cost = R.BERTHS[spot.key].cost;
    return { legal: true, cost, ev: '', evNeg: false };
  }
  const info = X.spotEV(ctx.game, spot, me);
  return {
    legal: true,
    // 费用照常给（舱位费/泊位费是必须看得到的基础信息），
    // EV 在玩家对战里被隐藏（ctx.hideEV），人机对战里受「收益估算」开关控制。
    cost: info ? info.cost : 0,
    ev: info && ctx.showEV && !ctx.hideEV ? fmtEV(info.ev) : '',
    evNeg: info ? info.ev < 0 : false
  };
}

function buildSeats(ctx) {
  const me = ctx.me === undefined ? 0 : ctx.me;
  const avatars = ctx.avatars || {};
  return ctx.view.players.map((p) => {
    const tone = SEAT_TONE[p.seat] || SEAT_TONE[0];
    return {
      seat: p.seat,
      name: p.name,
      meepleSrc: meepleSrc(p.seat),
      // 座位头像：有就盖在阵营灯上（联机是从资料表拉的真人头像，人机局只有自己那席）
      avatar: avatars[p.seat] || '',
      // 同一张头像加载失败后不再重试，避免每个 render 都重新发请求
      avatarBroken: !!(ctx.avatarBroken && ctx.avatarBroken[p.seat]),
      color: SEAT_COLORS[p.seat],
      bright: tone.bright,
      mid: tone.mid,
      deep: tone.deep,
      cash: p.cash,
      accomplices: p.accomplices,
      shareCount: p.shareCount,
      mortgagedCount: p.mortgagedCount,
      isTurn: p.seat === ctx.turnSeat,
      isMe: p.seat === me,
      isHM: p.seat === ctx.game.harborMaster,
      passed: !ctx.finished && p.passedThisVoyage,
      // 收益到账时该座位闪一下（由动画时间轴写入 disp）
      flash: !!ctx.disp.seatFlash[p.seat]
    };
  });
}

function boardingToken(b) {
  if (!b) return null;
  const hole = HOLD_SLOTS[b.slot % HOLD_SLOTS.length];
  const origin = L.ANCHOR.pirate;
  return {
    src: meepleSrc(b.seat),
    x: b.land ? L.laneCenterX(b.lane) + (hole.x - 50) * L.SHIP.width / 750 : origin.x,
    y: b.land ? L.shipBowY(13) + hole.y * L.SHIP.height / 1334 : origin.y
  };
}

function buildLanes(ctx) {
  const vs = ctx.view.vs;
  const d = ctx.disp;
  const me = ctx.me === undefined ? 0 : ctx.me;
  const out = [];

  for (let i = 0; i < 3; i++) {
    const ship = vs.ships[i];
    if (!ship) { out.push(null); continue; }

    const def = R.GOODS[ship.goods];
    const pending = d.pendingPort && d.pendingPort[i];
    const sailing = d.sailing === i;
    const atSea = !!pending || sailing || isAtSea(ship);
    const kind = ship.arrived ? 'harbor' : 'dock';
    const berth = !pending && !isAtSea(ship) && (ctx.game.vs[kind] || []).find(b => b.lane === i);
    // 保留航道坐标供回放，实际停泊位置取引擎分配的栈道下沿。
    const berthStyle = berth ? `left:calc(${L.berthCenterX(kind, berth.berth)}% - var(--ship-w) / 2);top:${L.berthTop(kind, berth.berth) + 7.5}%;` : '';
    // 动画期间用显示层的位置，否则用引擎位置
    const pos = d.shipPos[i];
    const displayPos = Math.max(0, Math.min(pos, R.SHIP.trackMax));

    const cells = [];
    for (let c = 0; c <= R.SHIP.trackMax; c++) {
      cells.push({
        i: c,
        isPast: c < displayPos,
        isLast: c === R.SHIP.trackMax,
        // 船当前压着的那一格高亮，方便看清「船在哪一格」
        isHere: c === displayPos
      });
    }

    const slots = def.slots.map((cost, idx) => {
      const incoming = d.boarding && d.boarding.lane === i && d.boarding.slot === idx;
      const crew = !incoming && ship.crew.find((x) => x.slot === idx);
      // 凹槽坐标：槽位下标 → 素材凹槽。货舱位最多 4 个，与素材凹槽数一致；
      // 超出时回绕，避免越界（规则里目前没有超过 4 个舱位的货物）。
      const hole = HOLD_SLOTS[idx % HOLD_SLOTS.length];
      return {
        idx,
        cost,
        seat: crew ? crew.seat : null,
        color: crew ? SEAT_COLORS[crew.seat] : '',
        meepleSrc: crew ? meepleSrc(crew.seat) : '',
        isPirate: crew ? crew.isPirate : false,
        isMe: crew ? crew.seat === me : false,
        isNew: !!d.newSlots[i + ':' + idx],
        // 凹槽中心（占船身百分比），WXML 用它做绝对定位
        hx: hole.x,
        hy: hole.y
      };
    });

    const meta = spotMeta(ctx, { kind: 'cargo', goods: ship.goods });
    const isFull = E.cheapestFreeSlot(def.slots, ship.crew) < 0;
    // ⚠️ 到港/被劫概率只在人机对战里显示（ctx.hideOdds 为假）。
    // 玩家对战里它等于替所有真人算好结果，破坏博弈 —— 所以直接不算，
    // 连 X.laneOdds 都不调，避免数值通过别的字段泄漏到界面上。
    const showOdds = !ctx.finished && !ctx.hideOdds;
    const odds = showOdds ? X.laneOdds(ctx.game, i) : null;
    // 船尾胶囊展示「总价值 + 到港概率」。总价值 = 船上帮众可分到的利润：
    // 货舱位已满时就是货物利润，未满时按当前已占的舱位数比例估。
    // 这里直接用引擎的货物利润，跟结算金额一致，不另造口径。
    const pHarbor = odds ? Math.round(odds.pHarbor * 100) : null;

    out.push({
      lane: i,
      goods: ship.goods,
      name: def.name,
      short: GOODS_SHORT[ship.goods],
      color: def.color,
      bar: GOODS_BAR[ship.goods],
      barInk: GOODS_BAR_INK[ship.goods],
      shipSrc: GOODS_ASSET[ship.goods],
      goodsIcon: GOODS_ICON[ship.goods],
      profit: def.profit,
      pos,
      arrived: ship.arrived,
      docked: ship.docked,
      plundered: ship.plundered,
      atSea, berthStyle, sailing,
      turnClass: sailing && berth ? (L.berthCenterX(kind,berth.berth) < L.laneCenterX(i) ? 'turn-left' : 'turn-right') : '',
      isFull,
      // 船头（Bow）尖端标识当前格位：尖端对准当前格中心，船身向下拖在后面。
      // 船向上航行，船尾必然落在更低的格子上；WXSS 不再额外上提船身。
      shipTop: L.shipBowY(displayPos),
      isHop: d.hop[i],
      isWake: d.wake[i],
      isShake: d.shake[i],
      isBump: d.bump[i],
      isTilt: d.tilt[i],
      isPlundered: ship.plundered,
      cells,
      slots,
      legal: meta.legal,
      cost: meta.cost,
      ev: meta.ev,
      evNeg: meta.evNeg,
      pHarbor,
      pPlunder: odds ? Math.round(odds.pPlunder * 100) : null,
      // 「总价值 + 到港概率」胶囊：总价值在前、概率在后，中间空格分隔。
      // 玩家对战（odds 为 null）只显示货物利润，不带概率。
      tagText: pHarbor === null ? String(def.profit) : `${def.profit} ${pHarbor}%`,
      // 当前航道是否高亮（金色描边）：轮到我放置、或动画正在播它
      isActive: !!ctx.activeLane && ctx.activeLane === i
    });
  }
  return out;
}

function buildBerths(ctx, kind) {
  const list = kind === 'harbor' ? ctx.view.vs.harborSlots : ctx.view.vs.dockSlots;
  const me = ctx.me === undefined ? 0 : ctx.me;
  return BERTH_KEYS.map((key) => {
    const def = R.BERTHS[key];
    const seat = list[key];
    const meta = spotMeta(ctx, { kind, key });
    return {
      key,
      kind,
      cost: def.cost,
      reward: def.reward,
      need: def.need,
      label: def.label,
      seat,
      color: seat === null ? '' : SEAT_COLORS[seat],
      meepleSrc: seat === null ? '' : meepleSrc(seat),
      isMe: seat === me,
      legal: meta.legal,
      ev: meta.ev,
      evNeg: meta.evNeg,
      // 铭牌素材：need 1/2/3 分别是木 / 银 / 金三级材质
      plateSrc: '/assets/game/ui/berth_' + (kind === 'harbor' ? 'h' : 'd') + def.need + '.png',
      // 有船停靠时泊位亮起，结算时一眼能看出哪格拿到钱
      occupied: ctx.view.vs[kind].some((x) => x.berth === key)
    };
  });
}

function buildPirate(ctx) {
  const ps = ctx.view.vs.pirateSeats;
  const closed = ctx.view.vs.pirateClosed || {};
  const me = ctx.me === undefined ? 0 : ctx.me;
  return R.PIRATE.slots.map((def) => {
    const seat = ps[def.key];
    const meta = spotMeta(ctx, { kind: 'pirate', key: def.key });
    return {
      key: def.key,
      name: def.name,
      cost: def.cost,
      seat,
      color: seat === null ? '' : SEAT_COLORS[seat],
      meepleSrc: seat === null ? '' : meepleSrc(seat),
      isMe: seat === me,
      closed: !!closed[def.key],
      legal: meta.legal,
      ev: meta.ev,
      evNeg: meta.evNeg
    };
  });
}

function buildPilot(ctx) {
  const ps = ctx.view.vs.pilotSeats;
  const me = ctx.me === undefined ? 0 : ctx.me;
  return ['small', 'big'].map((key) => {
    const def = R.PILOT[key];
    const seat = ps[key];
    const meta = spotMeta(ctx, { kind: 'pilot', key });
    return {
      key,
      name: def.name,
      cost: def.cost,
      desc: def.desc,
      seat,
      color: seat === null ? '' : SEAT_COLORS[seat],
      // 席位米宝：WXML 的 sidecard__meeple 读 item.meepleSrc，
      // 漏掉这个字段时领航员牌面上什么都不显示（玩家以为没放成功）。
      meepleSrc: seat === null ? '' : meepleSrc(seat),
      isMe: seat === me,
      legal: meta.legal,
      ev: meta.ev,
      evNeg: meta.evNeg
    };
  });
}

function buildInsurance(ctx) {
  const seat = ctx.view.vs.insurer;
  const me = ctx.me === undefined ? 0 : ctx.me;
  const meta = spotMeta(ctx, { kind: 'insurance' });
  return {
    seat,
    color: seat === null ? '' : SEAT_COLORS[seat],
    meepleSrc: seat === null ? '' : meepleSrc(seat),
    isMe: seat === me,
    plateSrc: '/assets/game/ui/panel_insurance.png',
    advance: R.INSURANCE.advance,
    legal: meta.legal,
    ev: meta.ev,
    evNeg: meta.evNeg
  };
}

/**
 * 货物 → 骰子素材。
 *
 * 官方配件是「4 颗骰子对应四种货物的颜色」，港务长掷的是与本航程装船的
 * 三种货物同色的三颗。所以骰子颜色必须跟着本轮出港的货船走，
 * 不能按航线号固定分配 —— 否则肉豆蔻船可能顶着蓝骰子前进。
 *
 * 玉=绿、丝绸=蓝、人参=黄、肉豆蔻=黑。
 */
const GOODS_DICE = {
  jade: 'die_green',
  silk: 'die_blue',
  ginseng: 'die_yellow',
  nutmeg: 'die_black'
};

/** 货物 → 骰子素材路径；本航程没上船的货物（留岸）返回 null */
function diceSrcOf(ship) {
  const name = ship && ship.goods ? GOODS_DICE[ship.goods] : null;
  return name ? '/assets/game/ui/' + name + '.png' : '';
}

/**
 * 骰子视图：三颗对应三条航道，第四颗是「本航程没上船的那种货物」。
 *
 * 第四颗恒为压暗态：不参与掷骰，压暗表示它没出港，
 * 玩家一眼能看出本轮四种货物里哪一种留在了岸上。
 */
function buildDice(ctx) {
  const vs = ctx.game.vs;
  const d = ctx.disp;
  const out = [0, 1, 2].map((i) => {
    const ship = vs.ships[i];
    return {
      lane: i,
      // 翻滚期间显示跳动的假点数，落定后才显示真实点数
      value: d.dice[i],
      rolling: d.rolling,
      live: true,
      goods: ship ? ship.goods : '',
      name: ship ? R.GOODS[ship.goods].name : '',
      color: ship ? R.GOODS[ship.goods].color : '#888',
      src: diceSrcOf(ship)
    };
  });
  // 第四颗：本航程留岸的那种货物
  const loaded = [0, 1, 2].map((i) => (vs.ships[i] ? vs.ships[i].goods : null)).filter(Boolean);
  const ashore = R.GOODS_ORDER.find((k) => loaded.indexOf(k) < 0);
  out.push({
    lane: 3,
    value: null,
    rolling: false,
    live: false,
    goods: ashore || '',
    name: ashore ? R.GOODS[ashore].name : '',
    color: ashore ? R.GOODS[ashore].color : '#888',
    src: ashore ? diceSrcOf({ goods: ashore }) : ''
  });
  return out;
}

/**
 * 牌桌中下部的 3D 骰子特效层：只在掷骰动画期间出现。
 * 三颗骰子与本轮出港的货船同色，带高光与点数，外圈金色光效轨迹；
 * 播完由时间轴收掉。
 */
function buildDiceStage(ctx) {
  const d = ctx.disp;
  if (!d.rolling && !d.diceStage) return null;
  const vs = ctx.game.vs;
  return {
    show: true,
    rolling: d.rolling,
    // 翻滚时显示假点数，落定后显示真实点数
    dice: [0, 1, 2].map((i) => {
      const v = d.dice[i];
      const ship = vs.ships[i];
      return {
        lane: i,
        value: v === null || v === undefined ? null : v,
        src: diceSrcOf(ship)
      };
    })
  };
}

function buildPrices(ctx) {
  return R.GOODS_ORDER.map((k) => {
    const idx = R.PRICE_TRACK.indexOf(ctx.view.prices[k]);
    return {
      key: k,
      name: R.GOODS[k].name,
      short: GOODS_SHORT[k],
      color: R.GOODS[k].color,
      bar: GOODS_BAR[k],
      barInk: GOODS_BAR_INK[k],
      icon: GOODS_ICON[k],
      price: ctx.view.prices[k],
      step: idx,
      left: ctx.view.market[k],
      steps: R.PRICE_TRACK.map((p, i) => ({ p, reached: i <= idx })),
      // 涨价动画期间该列闪一下
      flash: !!ctx.disp.priceFlash[k]
    };
  });
}

function buildSettle(ctx) {
  const d = ctx.game.vs.settle;
  if (!d) return null;
  const name = (seat) => ctx.game.players[seat].name;
  const lines = [];
  d.cargo.forEach((c) => {
    lines.push({ k: 'cargo', t: `${name(c.seat)} · ${R.GOODS[c.goods].name}货舱`, v: '+' + c.amount });
  });
  d.pirate.forEach((c) => {
    lines.push({ k: 'pirate', t: `${name(c.seat)} · 劫掠${R.GOODS[c.goods].name}船`, v: '+' + c.amount });
  });
  d.harbor.forEach((h) => {
    lines.push({ k: 'harbor', t: `${name(h.seat)} · 港口 ${h.berth}`, v: '+' + h.amount });
  });
  d.dock.forEach((h) => {
    lines.push({ k: 'dock', t: `${name(h.seat)} · 船坞 ${h.berth}`, v: '+' + h.amount });
  });
  if (d.insurance) {
    const bank = d.insurance.coveredByBank > 0 ? `（钱箱代付 ${d.insurance.coveredByBank}）` : '';
    lines.push({ k: 'ins', t: `${name(d.insurance.seat)} · 保险赔付${bank}`, v: '-' + d.insurance.paid, neg: true });
  }
  const ups = d.priceUp.map((p) => ({
    name: R.GOODS[p.goods].name,
    color: R.GOODS[p.goods].color,
    price: p.price
  }));
  const me = ctx.me === undefined ? 0 : ctx.me;
  const income = d.cargo.concat(d.pirate, d.harbor, d.dock)
    .reduce((sum, row) => row.seat === me ? sum + row.amount : sum, 0);
  const payout = d.insurance && d.insurance.seat === me ? d.insurance.paid : 0;
  return { lines, ups, income, payout, balance: income - payout };
}

function buildRanking(ctx) {
  const me = ctx.me === undefined ? 0 : ctx.me;
  // 名次取引擎给的 rank（财富相同并列），不自己按数组下标排
  return E.rankPlayers(ctx.game).map((r) => ({
    rank: r.rank,
    seat: r.seat,
    name: r.name,
    color: SEAT_COLORS[r.seat],
    isMe: r.seat === me,
    wealth: r.wealth,
    cash: r.cash,
    shares: r.shares.map((s) => ({
      name: R.GOODS[s.goods].name,
      color: R.GOODS[s.goods].color,
      // 小标签是「色块 + 字」，字色要跟着底色反白
      ink: GOODS_BAR_INK[s.goods],
      mortgaged: s.mortgaged,
      value: s.value
    }))
  }));
}

function buildMine(ctx) {
  const g = ctx.game;
  const me = ctx.me === undefined ? 0 : ctx.me;
  const p = g.players[me];
  // 手里最多 4 名帮众（开局 3–5 人局的帮众数上限）。托盘固定摆 4 格：
  // 已用掉的换成帮众，剩下的显示虚线「+」槽位 —— 一眼看出还能放几个。
  const MAX_SLOTS = 4;
  const left = Math.max(0, Math.min(p.accomplices, MAX_SLOTS));
  return {
    myCash: p.cash,
    myAccomplices: p.accomplices,
    myMeeples: Array.from({ length: left }, (_, i) => i),
    // 虚线「+」槽位。刻意在数据层算好数组，不用「wx:for + wx:if 同一节点」：
    // 那种写法真机支持，但离线预览工具不支持，调试时会误判成没渲染。
    myPlusSlots: Array.from({ length: Math.max(0, MAX_SLOTS - left) }, (_, i) => i),
    myMeepleSrc: meepleSrc(me),
    myShares: p.shares.map((s, i) => ({
      index: i,
      goods: s.goods,
      name: R.GOODS[s.goods].name,
      short: GOODS_SHORT[s.goods],
      // 借款面板里当文字色用，必须取 ink（肉豆蔻的 color 是黑色，深底上看不见）
      color: R.GOODS[s.goods].ink,
      cardSrc: SHARE_CARD[s.goods],
      mortgaged: s.mortgaged,
      price: E.sharePrice(g, s.goods)
    })),
    myWealth: E.wealthOf(g, me),
    payable: E.payable(g, me),
    // 我的座位色（托盘里的帮众、资产区色条都跟着它）
    myColor: SEAT_COLORS[me],
    // 现金变动时资产区闪一下（动画时间轴写入 disp）
    myCashFlash: !!ctx.disp.cashFlash
  };
}

/**
 * 一次性构建牌桌相关的全部 data 字段。
 * @param {object} ctx
 *   game / view / disp / turnSeat / placing / finished / showEV
 *   + data 里的 settleHidden / rankingHidden
 *   me       我的座位号（省略按 0）。联机时每个客户端是自己的座位，
 *            引擎的 viewOf(game, me) 只给 me 的股票明细，别人的只有张数。
 *   hideEV   隐藏各点位的预估收益（玩家对战）
 *   hideOdds 隐藏到港/被劫概率（玩家对战）
 */
function buildBoard(ctx) {
  return {
    seats: buildSeats(ctx),
    lanes: buildLanes(ctx),
    harbor: buildBerths(ctx, 'harbor'),
    dock: buildBerths(ctx, 'dock'),
    pirate: buildPirate(ctx),
    pilot: buildPilot(ctx),
    insurance: buildInsurance(ctx),
    diceView: buildDice(ctx),
    diceStage: buildDiceStage(ctx),
    prices: buildPrices(ctx),
    floats: ctx.disp.floats,
    raidFlag: ctx.disp.raidFlag || '',
    ripples: ctx.disp.ripples,
    boarding: boardingToken(ctx.disp.boarding),
    banner: ctx.disp.banner,
    announce: ctx.disp.announce,
    turnCue: ctx.disp.turnCue,
    settle: ctx.game.phase === E.PHASE.PRICE_UP && !ctx.settleHidden ? buildSettle(ctx) : null,
    ranking: ctx.game.phase === E.PHASE.GAME_OVER && !ctx.rankingHidden ? buildRanking(ctx) : null
  };
}

module.exports = {
  SEAT_COLORS,
  SEAT_TONE,
  MEEPLE_ASSETS,
  GOODS_SHORT,
  GOODS_BAR,
  GOODS_BAR_INK,
  GOODS_INK,
  GOODS_ASSET,
  GOODS_ICON,
  SHARE_CARD,
  HOLD_SLOTS,
  DICE_ASSETS,
  meepleSrc,
  BERTH_KEYS,
  isAtSea,
  fmtEV,
  spotMeta,
  buildBoard,
  buildSeats,
  buildLanes,
  buildBerths,
  buildPirate,
  buildPilot,
  buildInsurance,
  buildDice,
  buildDiceStage,
  buildPrices,
  buildSettle,
  buildRanking,
  buildMine
};
