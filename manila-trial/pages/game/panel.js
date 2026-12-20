/**
 * 操作面板构建（纯函数）
 *
 * 统一交互模型：每个阶段给出「选项组 choiceGroups」+「主按钮 primary」+「次按钮 secondary」。
 * 玩家点选项再点主按钮提交；放置阶段也可以直接点牌桌上的空位。
 *
 * ⚠️ 这里只负责「呈现哪些选项、哪个被选中」，不做任何规则判断：
 * 能不能做、做完发生什么，全部由引擎 validate / apply 决定。
 */

const E = require('../../engine/engine');
const R = require('../../engine/rules-data');

const PHASE_NAMES = {
  AUCTION: '竞标港务长',
  HM_BUY_SHARE: '港务长买股票',
  HM_LOAD_CARGO: '港务长装货',
  HM_PLACE_SHIPS: '港务长摆船',
  PLACE: '放置手下',
  MOVE: '掷骰移船',
  PIRATE_BOARD: '海盗登船',
  PILOT: '领航员领航',
  PIRATE_PLUNDER: '海盗劫掠',
  PRICE_UP: '航程结算',
  GAME_OVER: '游戏结束'
};

/**
 * 面板类型 → 是否需要「悬浮操作弹窗」。
 *
 * 判定标准就是一条：这一步的决策**不需要看牌桌全局**，只依赖手里的局部信息
 * （价格、手牌、舱位价、顺序枚举、去向二选一）。这类选择用居中弹窗呈现：
 * 选项能做大做易点，牌桌也不用为选项组让位。
 *
 * 反过来，放置手下 / 领航员移动 / 掷骰都**要看牌桌**（船在哪、哪个位置空着），
 * 它们留在牌桌与底部行动条上，不弹窗遮挡。
 */
const SHEET_PANELS = [
  'auction',
  'buyShare',
  'loadCargo',
  'placeShips',
  'pirateBoard',
  'piratePlunder'
];

function sheetOf(panelType) {
  return SHEET_PANELS.indexOf(panelType) >= 0;
}

/** 顶部两个页签对应的阶段分组 */
const PHASE_GROUP = {
  AUCTION: 'bid',
  PLACE: 'place',
  MOVE: 'place',
  PIRATE_BOARD: 'place',
  PILOT: 'place',
  PIRATE_PLUNDER: 'place'
};

/** 轮次的中文序号：主标题写「第一轮 · 放置船位」 */
const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

function isAtSea(ship) {
  return !!ship && !ship.arrived && !ship.docked;
}

/**
 * 顶部标题卡的内容：主标题 + 副标题 + 是否进行中。
 *
 * 主标题格式「第一轮 · 放置船位」：轮次在前、动作在后，一眼看出走到哪一步；
 * 副标题给阶段进度「航行阶段（第1轮/共3轮）」。
 *
 * ⚠️ 轮次口径：脚本里的 step.round 是「本航程第几轮」，但放置阶段与移动阶段
 * 共用一个 round 编号（4 人局里 1 轮放置 + 3 轮移动是 round 1..3）。
 * 所以主标题的轮次取 step.round，副标题的「共 N 轮」按阶段分别算，
 * 不能直接拿 step.round 当总数分母。
 */
function stageInfo(g, step) {
  const placeRounds = g.players.length === 3 ? R.SHIP.placeRounds3P : R.SHIP.placeRounds;
  const round = step ? step.round : 1;
  const moveRounds = R.SHIP.moveRounds;
  const roundLabel = `第${CN_NUM[Math.min(Math.max(round, 1), 9)]}轮`;

  switch (g.phase) {
    case E.PHASE.AUCTION:
      return { title: `${roundLabel} · 竞标港务长`, sub: `出价最高者履职 · 底价 1`, live: true };
    case E.PHASE.HM_BUY_SHARE:
      return { title: `${roundLabel} · 港务长买股票`, sub: '可买 1 张，也可不买', live: true };
    case E.PHASE.HM_LOAD_CARGO:
      return { title: `${roundLabel} · 港务长装货`, sub: '4 种货物选 3 种上船', live: true };
    case E.PHASE.HM_PLACE_SHIPS:
      return { title: `${roundLabel} · 港务长摆船`, sub: '调整三艘船的起点', live: true };
    case E.PHASE.PLACE:
      return {
        title: `${roundLabel} · 放置船位`,
        sub: `第${round}轮/共${placeRounds}轮`,
        live: true
      };
    case E.PHASE.MOVE:
      return {
        title: `${roundLabel} · 掷骰移船`,
        sub: `第${Math.min(round, moveRounds)}轮/共${moveRounds}轮`,
        live: true
      };
    case E.PHASE.PIRATE_BOARD:
      return { title: `${roundLabel} · 海盗登船`, sub: '有船停在第 13 格', live: true };
    case E.PHASE.PILOT:
      // ⚠️ 领航员这一步在脚本里是 `{ type: 'PILOT' }`，**没有 round 字段**，
      // 套用 roundLabel 会得到「第undefined轮」。它夹在放置与移船之间，
      // 不属于任何一轮，所以标题不带轮次。
      return { title: '领航员领航', sub: '移动在航的船', live: true };
    case E.PHASE.PIRATE_PLUNDER:
      return { title: `${roundLabel} · 海盗劫掠`, sub: '决定被劫船只去向', live: true };
    case E.PHASE.PRICE_UP:
      return { title: `第 ${g.voyage} 航程 · 结算`, sub: '本航程收益已入账', live: false };
    case E.PHASE.GAME_OVER:
      return { title: '游戏结束', sub: `共 ${g.voyage} 个航程`, live: false };
    default:
      return { title: PHASE_NAMES[g.phase] || '', sub: '', live: false };
  }
}

/**
 * 取某个选项组当前选中的值。
 * dataset 里的值永远是字符串（'2' 而非 2），直接参与算术会变成字符串拼接
 * （0 + '2' === '02'），所以这里统一转成数字。
 */
function picked(state, group, fallback) {
  const v = state.choicePick[group];
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  return Number.isNaN(n) ? v : n;
}

/**
 * 构建当前阶段的面板。
 * @param {object} state 页面 data 里与面板选择相关的字段：
 *   choicePick / cargoPick / starts / pilotMoves / pilotMax
 * @param {object} ctx { game, turnSeat, isMyTurn }
 */
function buildPanel(state, ctx) {
  const p = buildPanelRaw(state, ctx);
  // 这一步是否需要悬浮弹窗：由面板类型决定，单独的字段方便模板判断
  p.sheet = sheetOf(p.panelType);
  return p;
}

// 仅对引擎允许的付款预估自动抵押，不改变玩家资产。
function paymentPreview(cash, price, when) {
  const count = Math.ceil(Math.max(0, price - cash) / R.LOAN.borrow);
  const borrowed = count * R.LOAN.borrow;
  return {
    when, cash, after: cash + borrowed - price, count,
    note: count ? `自动抵押 ${count} 张，借入 ${borrowed}₱ · 每张赎回 ${R.LOAN.redeem}₱` : '现金足够，无需抵押'
  };
}

function buildPanelRaw(state, ctx) {
  const g = ctx.game;
  const vs = g.vs;
  const isMyTurn = ctx.isMyTurn;
  // ⚠️ 我的座位从 ctx.me 取，不写死 0 —— 联机时每个人是自己的座位
  const me = ctx.me === undefined ? 0 : ctx.me;

  const p = {
    panelType: 'wait',
    phaseHint: '',
    // 弹窗页头常驻摘要：我的持股/财富（买股票、摆船、登船等局部决策时不必关弹窗去翻资产）
    holdSummary: '',
    bidDraft: null,
    payment: null,
    choiceGroups: [],
    primary: { label: '', sub: '', disabled: true, gold: false, action: '' },
    secondary: null,
    stageTitle: '',
    stageSub: '',
    stageLive: false,
    // 海盗挤人才有值；每个阶段都要显式重置，否则上一阶段的值会被 Object.assign 留下
    boardEject: null
  };

  /**
   * 我个人手里每种货物的持股张数（含已抵押）与张数合计。
   * 买股票时用来在选项上标「已持 N 张」，让玩家不必关掉弹窗去资产面板核对。
   * viewOf 只暴露本人股票明细，别人视角这里是空的，不会泄漏暗牌。
   */
  const myShareCount = (goods) => {
    const mine = g.players[me];
    const list = (mine && mine.shares) || [];
    if (!goods) return list.length;
    let n = 0;
    for (let i = 0; i < list.length; i++) if (list[i].goods === goods) n += 1;
    return n;
  };
  p.holdSummary = `持股 ${myShareCount()} 张 · 现金 ${(g.players[me] && g.players[me].cash) || 0}₱`;

  const turnName = ctx.turnSeat >= 0 ? g.players[ctx.turnSeat].name : '—';

  // ⚠️ 必须 return p：调用处写的是 `return waiting(...)`，
  // 漏掉 return 会让 buildPanel 返回 undefined，Object.assign 忽略它，
  // 面板字段停在上一阶段的状态（曾表现为 PLACE 阶段仍显示拍卖面板）。
  const waiting = (text) => {
    p.panelType = 'wait';
    p.phaseHint = text;
    p.primary = { label: `${turnName} 行动中`, sub: text, disabled: true, gold: false, action: '' };
    p.secondary = null;
    return p;
  };

  const step = g.script[vs.stepIndex];
  // ⚠️ 领航员那一步（{ type: 'PILOT' }）没有 round 字段，step.round 是 undefined，
  // 拼出来会是「第 undefined 轮」。只在 round 存在时才给轮次前缀。
  const roundLabel = step && step.round ? `第 ${step.round} 轮` : '';

  // 顶部标题卡用：主标题（阶段名）与副标题（轮次进度）
  const stage = stageInfo(g, step);
  p.stageTitle = stage.title;
  p.stageSub = stage.sub;
  p.stageLive = stage.live;

  switch (g.phase) {
    case E.PHASE.AUCTION: {
      if (!isMyTurn) return waiting('等待出价');
      const a = vs.auction;
      const cap = E.payable(g, me);
      const legal = d => E.validate(g, { type: 'BID', seat: me, amount: a.currentBid + d }).ok;
      const draft = picked(state, 'bid', 1);
      const delta = legal(draft) ? draft : 1;
      const amount = a.currentBid + delta;
      const enabled = legal(delta);
      p.panelType = 'auction';
      p.phaseHint = `最低 ${a.currentBid + 1}₱ · 可付上限 ${cap}₱`;
      p.bidDraft = {
        high: a.currentBid, leader: a.highBidder === null ? '暂无出价' : g.players[a.highBidder].name,
        amount, delta, less: legal(delta - 1), more: legal(delta + 1)
      };
      if (enabled) p.payment = paymentPreview(g.players[me].cash, amount, '若中标');
      p.choiceGroups = [{
        key: 'bid',
        label: '',
        color: '',
        items: [1, 2, 5].map((dv) => ({
          k: 'bid',
          v: String(dv),
          label: `+${dv}`,
          picked: enabled && dv === delta,
          disabled: !legal(dv)
        }))
      }];
      p.primary = {
        label: enabled ? `确认出价 ${amount}₱` : '额度不足',
        sub: enabled ? '' : '无法超过最高价',
        disabled: !enabled,
        gold: true,
        action: 'bid'
      };
      p.secondary = { label: '放弃', action: 'passAuction' };
      return p;
    }

    case E.PHASE.HM_BUY_SHARE: {
      if (!isMyTurn) return waiting('港务长正在决定是否买股票');
      p.panelType = 'buyShare';
      const track = R.PRICE_TRACK;
      p.phaseHint = `可付上限 ${E.payable(g, me)}₱ · 任一股价达 ${track[track.length - 1]}₱ 游戏结束`;
      const pick = String(picked(state, 'share', ''));
      const opts = R.GOODS_ORDER.map((k) => {
        const price = E.sharePrice(g, k);
        const next = track[track.indexOf(g.prices[k]) + 1];
        const held = myShareCount(k);
        const disabled = !E.validate(g, { type: 'BUY_SHARE', seat: me, goods: k }).ok;
        return {
          k: 'share',
          v: k,
          label: R.GOODS[k].name,
          // 价格 · 市场剩余 · 我已持有（后者让玩家选股时不用关弹窗查资产）
          price,
          detail: next === undefined ? '已封顶' : `股价 ${g.prices[k]}₱ · 下一档 ${next}₱`,
          sub: `${price}₱ · ${g.market[k] <= 0 ? '售罄' : disabled ? '额度不足' : `剩${g.market[k]}`} · 持${held}张`,
          picked: !disabled && k === pick,
          disabled,
          // chip 的强调线画在深色底上，肉豆蔻的黑色会看不见，所以用 ink
          color: R.GOODS[k].ink
        };
      });
      p.choiceGroups = [{ key: 'share', label: '限购 1 张', color: '', items: opts }];
      const chosen = opts.find((o) => o.picked && !o.disabled);
      if (chosen) p.payment = paymentPreview(g.players[me].cash, chosen.price, '购入后');
      p.secondary = { label: '不买', action: 'skipShare' };
      p.primary = {
        label: chosen ? `确认买${chosen.label} ${chosen.price}₱` : opts.some(o => !o.disabled) ? '请选择股票' : '无可购股票',
        sub: '', disabled: !chosen, gold: true, action: 'buyShare'
      };
      return p;
    }

    case E.PHASE.HM_LOAD_CARGO: {
      if (!isMyTurn) return waiting('港务长正在装货');
      p.panelType = 'loadCargo';
      p.phaseHint = '选择 3 种货物';
      const pick = state.cargoPick || [];
      p.choiceGroups = [{
        key: 'cargo',
          label: '',
        color: '',
        items: R.GOODS_ORDER.map((k) => ({
          k: 'cargo',
          v: k,
          label: `${R.GOODS[k].name} · 持${myShareCount(k)}张`,
          sub: `利润 ${R.GOODS[k].profit}₱ · 股价 ${g.prices[k]}₱`,
          picked: pick.indexOf(k) >= 0,
          disabled: false,
          // chip 的强调线画在深色底上，肉豆蔻的黑色会看不见，所以用 ink
          color: R.GOODS[k].ink
        }))
      }];
      p.primary = {
        label: '确认装货',
        sub: `已选 ${pick.length} / 3`,
        disabled: pick.length !== 3,
        gold: true,
        action: 'confirmCargo'
      };
      return p;
    }

    case E.PHASE.HM_PLACE_SHIPS: {
      if (!isMyTurn) return waiting('港务长正在摆船');
      p.panelType = 'placeShips';
      const starts = state.starts || [3, 3, 3];
      const lane = picked(state, 'lane', 0);
      p.phaseHint = `每艘起点 ${R.SHIP.startMin}–${R.SHIP.startMax} 格`;
      p.choiceGroups = [
        {
          key: 'lane',
          label: '',
          color: '',
          items: [0, 1, 2].map((l) => {
            const ship = vs.ships[l];
            const name = ship ? R.GOODS[ship.goods].name : '—';
            // 玩家对战不显示到港概率，但站点数量是公开盘面信息，显示能帮玩家决定摆船起点
            const crew = ship ? ship.crew.length : 0;
            const cap = ship ? R.GOODS[ship.goods].slots.length : 0;
            return {
              k: 'lane',
              v: String(l),
              label: ship ? `${name} · 持${myShareCount(ship.goods)}张` : name,
              detail: `距港 ${R.SHIP.trackMax + 1 - starts[l]} 格`,
              // sub 放「起点 + 舱位占用」，摆船时不必关弹窗去看牌桌
              sub: `起点 ${starts[l]} · 舱 ${crew}/${cap}`,
              picked: l === lane,
              disabled: false,
              color: ship ? R.GOODS[ship.goods].ink : ''
            };
          })
        },
        {
          key: 'delta',
          label: '',
          color: '',
          items: [
            { k: 'delta', v: '-1', label: '−1', sub: '', picked: false, disabled: starts[lane] <= R.SHIP.startMin },
            { k: 'delta', v: '1', label: '+1', sub: '', picked: false, disabled: starts[lane] >= R.SHIP.startMax }
          ]
        }
      ];
      const sum = starts.reduce((a, b) => a + b, 0);
      p.primary = {
        label: '确认摆船',
        sub: sum === R.SHIP.startSum ? `合计 ${sum} 格` : `合计 ${sum} / ${R.SHIP.startSum}`,
        disabled: sum !== R.SHIP.startSum,
        gold: true,
        action: 'confirmStarts'
      };
      return p;
    }

    case E.PHASE.PLACE: {
      if (!isMyTurn) return waiting('等待放置手下');
      p.panelType = 'place';
      p.phaseHint = `${roundLabel}放置 · 点击牌桌上的空位`;
      // 放置阶段不给选项组：操作就是点牌桌上的空位，没有需要先选的东西。
      // 原来这里有一行「关注 | 人参 第5格 | 玉 第4格 | 丝绸 第0格」，
      // 纯粹是重复信息 —— 船在哪一格在航道上看得一清二楚。
      // 移除后省出的约 36px 全部还给中央海域，0 格的船才不会被操作栏截断。
      p.primary = {
        label: '本轮不放',
        sub: `${roundLabel} · 或点牌桌空位`,
        disabled: false,
        gold: false,
        action: 'passPlace'
      };
      return p;
    }

    case E.PHASE.MOVE: {
      if (!isMyTurn) return waiting('港务长掷骰');
      p.panelType = 'roll';
      p.phaseHint = `${roundLabel}移动`;
      p.primary = {
        label: '掷骰',
        sub: '',
        disabled: false,
        gold: true,
        action: 'roll'
      };
      return p;
    }

    case E.PHASE.PIRATE_BOARD: {
      if (!isMyTurn) return waiting('等待海盗决定是否登船');
      p.panelType = 'pirateBoard';
      p.phaseHint = '免费登船，未被劫且进港才分成。留守则有机会掠夺第3轮掷骰后停在13格的船。';
      const pick = picked(state, 'board', '');
      const pickLane = pick === '' || pick === null || pick === undefined ? NaN : Number(pick);
      const opts = (vs.boardLanes || []).map((lane) => {
        const ship = vs.ships[lane];
        const slots = R.GOODS[ship.goods].slots;
        const free = E.cheapestFreeSlot(slots, ship.crew);
        // 船满时走官方变体：可以挤掉一名帮众，但要选踢谁
        const full = free < 0;
        const victims = full ? E.ejectableCrew(ship) : [];
        // 先用「能不能挤人」探一下：其他船还有空位时引擎会拒
        const canEject = full && !!victims.length
          && E.validate(g, { type: 'PIRATE_BOARD', seat: me, lane, victimSlot: victims[0].slot }).ok;
        const ok = full ? canEject : E.validate(g, { type: 'PIRATE_BOARD', seat: me, lane }).ok;
        const each = Math.floor(R.GOODS[ship.goods].profit / (ship.crew.length + (full ? 0 : 1)));
        const ejectKey = `eject${lane}`;
        const requested = picked(state, ejectKey, null);
        const target = victims.find((c) => c.slot === requested) || victims[0];
        return {
          k: 'board',
          v: String(lane),
          label: R.GOODS[ship.goods].name + '船',
          sub: ok ? `${full ? '免费挤人' : '免费登船'} · 按当前人数每席可分 ${each}₱` : '已满',
          // ⚠️ picked() 已把 '0' 归一成数字 0，这里必须与数字比；原写法 String(lane) === pick 在 0 号航线上永远为假，
          // 选 0 号船后主按钮停在「不登船」、boardEject 为 null，点登船只会提交 PIRATE_SKIP（第二轮海盗踢人没反应）。
          picked: lane === pickLane,
          disabled: !ok,
          color: R.GOODS[ship.goods].ink,
          // 挤人时才有的二级选项：踢掉哪一位
          eject: canEject
            ? victims.map((c) => ({
              k: ejectKey,
              v: String(c.slot),
              label: g.players[c.seat].name,
              sub: `第 ${c.slot + 1} 舱`,
              picked: lane === pickLane && c === target,
              disabled: false
            }))
            : null
        };
      });
      p.choiceGroups = [{ key: 'board', label: '登船', color: '', items: opts }];
      const chosen = opts.find((o) => o.picked && !o.disabled);
      if (chosen) p.secondary = { label: '留守', action: 'pirateSkip' };
      const available = opts.filter((o) => !o.disabled);
      const preview = chosen || (available.length === 1 && available[0]);
      if (preview && preview.eject) {
        const protectedCaptain = vs.ships[Number(preview.v)].crew.some((c) => c.isPirate);
        p.choiceGroups.push({
          key: `eject${preview.v}`,
          label: protectedCaptain ? '挤掉谁（船长不可替换）' : '挤掉谁',
          color: '',
          items: preview.eject
        });
      }
      if (chosen && chosen.eject) {
        const victim = chosen.eject.find((x) => x.picked);
        p.primary = {
          label: `挤掉 ${victim.label} 登船`,
          sub: `${chosen.label} · ${chosen.sub}`,
          disabled: false,
          gold: true,
          action: 'pirateBoard'
        };
        p.boardEject = { lane: Number(chosen.v), victimSlot: Number(victim.v) };
        return p;
      }
      p.primary = chosen
        ? { label: `登上${chosen.label}`, sub: chosen.sub, disabled: false, gold: true, action: 'pirateBoard' }
        : { label: '不登船', sub: '留守，等待掠夺机会', disabled: false, gold: false, action: 'pirateSkip' };
      return p;
    }

    case E.PHASE.PIRATE_PLUNDER: {
      const lane = vs.plunderQueue[vs.plunderPos];
      if (!isMyTurn) return waiting('等待海盗船长决定被劫船只去向');
      p.panelType = 'piratePlunder';
      const ship = vs.ships[lane];
      const goods = ship ? R.GOODS[ship.goods].name : '';
      const pirates = [vs.pirateSeats.captain, vs.pirateSeats.mate].filter(s => s !== null);
      const loot = Math.floor(R.GOODS[ship.goods].profit / pirates.length) * pirates.filter(s => s === me).length;
      const count = (g.players[me].shares || []).filter(s => s.goods === ship.goods).length;
      const price = g.prices[ship.goods];
      const next = R.PRICE_TRACK[R.PRICE_TRACK.indexOf(price) + 1] || price;
      // 引擎统一结算，此前已决定去向的船还没占泊位。
      const prior = vs.plunderQueue.slice(0, vs.plunderPos);
      function impact(harbor) {
        const index = (harbor ? vs.harbor : vs.dock).length + prior.filter(l => vs.plunderDecisions[l] === harbor).length;
        const key = 'ABC'[index];
        const reward = R.BERTHS[key].reward;
        const mine = (harbor ? vs.harborSlots : vs.dockSlots)[key] === me;
        const parts = [harbor ? `股价${price}→${next}` : '股价不变'];
        if (count) parts.push(`我${count}股+${harbor ? count * (next - price) : 0}`);
        parts.push(`${mine ? '我的' : ''}${key}泊位${mine ? '+' + reward : ''}`);
        if (!harbor && vs.insurer === me) parts.push(`我保险应赔${reward}`);
        return parts.join(' · ');
      }
      p.phaseHint = `两种去向我都分得 ${loot}₱，船员无分成。`;
      const pick = picked(state, 'dest', 'harbor');
      p.choiceGroups = [{
        key: 'dest',
        label: `${goods}船去向`,
        color: ship ? R.GOODS[ship.goods].ink : '',
        items: [
          { k: 'dest', v: 'harbor', label: '送进港', sub: impact(true), picked: pick === 'harbor', disabled: false },
          { k: 'dest', v: 'dock', label: '送进船坞', sub: impact(false), picked: pick === 'dock', disabled: false }
        ]
      }];
      p.primary = {
        label: pick === 'harbor' ? '送进港' : '送进船坞',
        sub: impact(pick === 'harbor'),
        disabled: false,
        gold: true,
        action: 'plunderDecide'
      };
      return p;
    }

    case E.PHASE.PILOT: {
      const cur = vs.pilotQueue[vs.pilotPos];
      if (!isMyTurn) return waiting('等待领航员行动');
      p.panelType = 'pilot';
      const max = cur.pilot === 'small' ? 1 : 2;
      const moves = state.pilotMoves || [];
      const remaining = max - moves.reduce((sum, m) => sum + Math.abs(m.delta), 0);
      const landing = (ship, delta) => {
        const pos = ship.pos + delta;
        return `${ship.pos}→${pos > 13 ? '进港' : pos}`;
      };
      const preview = moves.map(({ lane, delta }) => {
        const ship = vs.ships[lane];
        return R.GOODS[ship.goods].name + landing(ship, delta);
      });
      if (moves.some(m => vs.ships[m.lane].pos + m.delta === 13)) preview.push('13不触发海盗');
      p.pilotMax = max;
      p.phaseHint = cur.pilot === 'small'
        ? '小领航员：选 1 艘船前进或后退 1 格'
        : '大领航员：1 艘船 ±2 格，或 2 艘船各 ±1 格';
      const lanes = [0, 1, 2].filter((l) => isAtSea(vs.ships[l]));
      const selLane = picked(state, 'pilotLane', null);
      // 已在第 0 格的船不能再后退（引擎会拒，这里提前置灰，避免白点一下）
      const canGoBack = (dv) => {
        if (selLane === null || selLane === undefined) {
          return lanes.some((l) => vs.ships[l].pos + dv >= 0);
        }
        return vs.ships[selLane].pos + dv >= 0;
      };
      p.choiceGroups = [
        {
          key: 'pilotLane',
          label: cur.pilot === 'small' ? '小领航员' : '大领航员',
          color: '',
          items: lanes.map((l) => {
            const got = moves.find((m) => m.lane === l);
            const ship = vs.ships[l];
            return {
              k: 'pilotLane',
              v: String(l),
              label: R.GOODS[ship.goods].name,
              sub: got
                ? landing(ship, got.delta)
                : `第 ${ship.pos} 格`,
              picked: !!got,
              disabled: false,
              color: R.GOODS[ship.goods].ink
            };
          })
        },
        {
          key: 'pilotDelta',
          label: '',
          color: '',
          items: (cur.pilot === 'small' ? [1, -1] : [2, 1, -1, -2]).map((dv) => ({
            k: 'pilotDelta',
            v: String(dv),
            label: dv > 0 ? `+${dv}` : String(dv),
            sub: '',
            picked: false,
            disabled: dv < 0 && !canGoBack(dv)
          }))
        }
      ];
      p.primary = {
        label: '确认领航',
        remaining,
        sub: moves.length ? preview.join(' ') : '点船选落点，确认后移动',
        disabled: !moves.length,
        gold: true,
        action: 'pilotConfirm'
      };
      p.secondary = { label: '不动', action: 'pilotSkip' };
      return p;
    }

    case E.PHASE.PRICE_UP:
      p.panelType = 'settle';
      p.phaseHint = '本航程结算完成';
      p.primary = { label: '下一航程', sub: `第 ${g.voyage} 航程结束`, disabled: false, gold: true, action: 'nextVoyage' };
      return p;

    case E.PHASE.GAME_OVER:
      p.panelType = 'over';
      p.phaseHint = '游戏结束';
      p.primary = { label: '返回大厅', sub: '查看战绩', disabled: false, gold: true, action: 'backLobby' };
      return p;

    default:
      return p;
  }
}

module.exports = {
  PHASE_NAMES,
  PHASE_GROUP,
  SHEET_PANELS,
  sheetOf,
  picked,
  buildPanel
};
