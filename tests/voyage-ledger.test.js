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
  while (steps.length < 2000) {
    const act = AI.decide(game, E.currentSeat(game), 'normal', rng);
    check(act && L.apply(page, act).ok, '动作失败');
    steps.push(act);
    if (!game.vs.settle) continue;
    const s = L.build(page);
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
