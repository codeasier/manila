// node tests/voyage-ledger.test.js
const E = require('../manila-independent/engine/engine');
const AI = require('../manila-independent/engine/ai');
const L = require('../manila-independent/pages/game/voyage-ledger');
function check(ok, message) { if (!ok) throw Error(message); }

for (const me of [0, 2]) {
  const init = { playerCount: 3, seed: 71 + me };
  const game = E.createGame(init), page = { game, me }, steps = [];
  const rng = AI.makeRng(init.seed);
  let before = game.players[me].cash, rises = 0;
  let wealth = E.wealthOf(game, me);
  while (steps.length < 2000) {
    const act = AI.decide(game, E.currentSeat(game), 'normal', rng);
    check(act && L.apply(page, act).ok, '动作失败');
    steps.push(act);
    if (!game.vs.settle) continue;
    const s = L.build(page);
    check(s.wealthBefore === wealth && s.wealthAfter === E.wealthOf(game, me), '航程财富与计分不符');
    check(s.wealthDelta === s.wealthAfter - wealth && s.wealthDelta === s.balance + s.marketDelta - s.debtDelta, '财富不平');
    wealth = s.wealthAfter;
    check(s.before === before && s.balance === game.players[me].cash - before, '跨航程余额');
    check(s.lines.reduce((a, b) => a + b.amount, 0) === s.balance, '分类不平');
    check(!s.lines.some(l => l.t === '其他现金变动'), '存在未分类收支');
    rises += game.vs.settle.priceUp.length;
    check(page.voyageBook.rises.length === rises, '涨价点遗漏');
    check(JSON.stringify(L.restore({ init, steps }, me)) === JSON.stringify(page.voyageBook), '续局不一致');
    if (game.phase === E.PHASE.GAME_OVER) break;
    before = s.after;
    E.nextVoyage(game);
    steps.push(null);
  }
  check(game.phase === E.PHASE.GAME_OVER && rises > 0, '未验证末航');
}

const game = E.createGame({ playerCount: 3, seed: 1 });
game.players[0].shares = [{ goods: 'PRIVATE' }];
game.players[0].cash = 998812;
game.vs.settle = { cargo: [], pirate: [], harbor: [{ seat: 0, berth: 'A', amount: 6 }], dock: [],
  insurance: { seat: 1, paid: 3, coveredByBank: 8 }, priceUp: [] };
const s = L.build({ game, me: 1 });
check(s.balance === null && s.lines[0].amount === -3, '缺记录不猜净额，代付不计个人');
check(s.others.length === 1 && s.others[0].target === 'harborA', '公开收益定位');
check(!/PRIVATE|998812/.test(JSON.stringify(s)) && !L.build({ game }), '座位隐私');
const old = L.build({ game, me: 1, voyageBook: { voyage: game.voyage, me: 1, before: 20 } });
check(old.wealthDelta === null && old.marketDelta === null && old.debtDelta === null, '旧账不猜财富');

const g = E.createGame({ playerCount: 3, seed: 3 });
const me = E.currentSeat(g), page = { game: g, me };
const goods = g.players[me].shares[0].goods;
g.prices[goods] = 10;
function transact(type) {
  check(L.apply(page, { type, seat: me, shareIndex: 0 }).ok, type);
  g.vs.settle = { cargo: [], pirate: [], harbor: [], dock: [], priceUp: [] };
  return L.build(page);
}
const loan = transact('MORTGAGE');
check(loan.balance === 12 && loan.debtDelta === 15 && loan.wealthDelta === -3, '借款净成本');
check(L.assets(g, me).market >= 10, '押股仍计市值');
g.voyage++;
const paid = transact('REDEEM');
check(paid.balance === -15 && paid.debtDelta === -15 && paid.wealthDelta === 0, '赎回不重复扣款');
g.voyage++;
g.phase = E.PHASE.HM_BUY_SHARE;
g.vs.harborMaster = me;
const buy = Object.keys(g.market).find(k => g.market[k] && !g.prices[k]);
check(L.apply(page, { type: 'BUY_SHARE', seat: me, goods: buy }).ok, '买股');
check(L.build(page).wealthDelta === -5, '最低买价不是市值');
g.prices[buy] = 5;
check(L.build(page).wealthDelta === E.wealthOf(g, me) - page.voyageBook.opening.wealth, '新购股参与涨价');
for (const [wealth, text] of [[12, '领先第二名 2'], [10, '并列第一'], [3, '距冠军 7']]) {
  const mine = { isMe: true, wealth };
  check(L.margin([mine, { wealth: 10 }], mine).includes(text), '终局差额');
}
