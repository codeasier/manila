const E = require('../manila-independent/engine/engine');
const P = require('../manila-independent/pages/game/panel');
function check(ok, message) { if (!ok) throw new Error(message); }
const game = E.createGame({ playerCount: 3 });
const me = 1;
const mine = game.players[me];
function play(action) {
  const result = E.apply(game, action);
  check(result.ok, result.reason);
}
function panel(choicePick = {}) {
  return P.buildPanel({ choicePick }, { game, me, turnSeat: me, isMyTurn: true });
}
play({ type: 'BID', seat: 0, amount: 3 });
mine.cash = 4;
const first = panel();
check(first.bidDraft.amount === 4 && !first.bidDraft.less && first.bidDraft.more, '最低合法价');
check(first.payment.after === 0 && first.payment.count === 0, '现金刚好足够');
check(!panel({ bid: E.payable(game, me) - 3 }).bidDraft.more, '可付上限');
mine.cash = 0;
mine.shares.forEach(s => { s.mortgaged = true; });
check(panel().primary.disabled && !panel().payment && panel().secondary.action === 'passAuction', '无额度可放弃');
mine.shares.forEach(s => { s.mortgaged = false; });
const bid = panel({ bid: '5' });
play({ type: 'BID', seat: me, amount: bid.bidDraft.amount });
check(mine.cash === 0 && !mine.shares.some(s => s.mortgaged), '未中标不扣款');
for (const seat of [2, 0]) play({ type: 'PASS_AUCTION', seat });
check(mine.cash === bid.payment.after && mine.shares.filter(s => s.mortgaged).length === bid.payment.count, '中标预览与引擎一致');
const stock = panel();
check(!stock.bidDraft && stock.primary.disabled && stock.secondary.action === 'skipShare', '未选股只可跳过');
const goods = stock.choiceGroups[0].items.find(o => !o.disabled).v;
const available = game.market[goods];
game.market[goods] = 0;
check(panel({ share: goods }).primary.disabled, '售罄不能购买');
game.market[goods] = available;
mine.cash = 0;
const purchase = panel({ share: goods }).payment;
play({ type: 'BUY_SHARE', seat: me, goods });
check(purchase.count === 1 && mine.cash === purchase.after, '购股抵押预览与引擎一致');
