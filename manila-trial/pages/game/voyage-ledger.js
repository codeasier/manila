const E = require('../../engine/engine');
const R = require('../../engine/rules-data');

// 只保留本人本航程的分类金额和公开涨价点，不保存动作、持股或其他座位余额。
function apply(page, act) {
  const { game, me } = page;
  const before = game.players[me].cash;
  const result = E.apply(game, act);
  if (!result.ok) return result;
  let book = page.voyageBook;
  if (!book || book.voyage !== game.voyage) {
    book = page.voyageBook = { voyage: game.voyage, me, before, totals: {}, rises: book ? book.rises : [] };
  }
  const add = (label, amount) => {
    if (amount) book.totals[label] = (book.totals[label] || 0) + amount;
  };
  let blind = null;
  for (const e of result.events) {
    if (e.type === 'PRICE_UP') book.rises.push({ voyage: game.voyage, goods: e.goods, price: e.price });
    if (e.seat !== me) continue;
    switch (e.type) {
      case 'AUCTION_WON': add('港务长竞拍', -e.price); break;
      case 'BUY_SHARE': add('购股', -e.price); break;
      case 'MORTGAGE': add('抵押借款', e.amount); break;
      case 'REDEEM': add('赎回', -R.LOAN.redeem); break;
      case 'INSURANCE_TAKE': add('保险预收', e.amount); break;
      case 'BLIND_PASSENGER': blind = e.paid; break;
      case 'PLACE': add('放置费用', -(blind === null ? e.cost : blind)); break;
    }
  }
  return result;
}

// 续局时从原存档重建，不解析可能截断或含玩家昵称的文字日志。
function restore(saved, me) {
  const page = { game: E.createGame(saved.init), me };
  for (const act of saved.steps) {
    if (act === null) E.nextVoyage(page.game);
    else if (act.type !== 'ARRIVE_ORDER' && !apply(page, act).ok) return null;
  }
  return page.voyageBook || null;
}

function build({ game, me, voyageBook }) {
  const d = game.vs.settle;
  if (!d || !Number.isInteger(me) || !game.players[me]) return null;
  const book = voyageBook && voyageBook.me === me && voyageBook.voyage === game.voyage ? voyageBook : null;
  const lines = [], others = [];
  function row(seat, label, amount, target = '') {
    const mine = seat === me;
    const t = mine ? label : `${game.players[seat].name} · ${label}`;
    (mine ? lines : others).push({ t, target, amount, v: (amount > 0 ? '+' : '') + amount });
  }
  for (const kind of ['cargo', 'pirate', 'harbor', 'dock']) {
    for (const c of d[kind]) {
      if (kind === 'cargo' || kind === 'pirate') {
        row(c.seat, `${kind === 'cargo' ? '货舱' : '劫掠'} · ${R.GOODS[c.goods].name}`, c.amount, 'ship' + c.lane);
      } else row(c.seat, `${kind === 'dock' ? '船坞' : '港口'} ${c.berth}`, c.amount, kind + c.berth);
    }
  }
  const ins = d.insurance;
  if (ins) row(ins.seat, '保险实付' + (ins.coveredByBank ? `（钱箱代付 ${ins.coveredByBank}）` : ''), -ins.paid, 'insurance');
  const after = game.players[me].cash;
  if (book) {
    Object.keys(book.totals).forEach(label => row(me, label, book.totals[label]));
    const rest = after - book.before - lines.reduce((sum, l) => sum + l.amount, 0);
    if (rest) row(me, '其他现金变动', rest);
  }
  const ups = d.priceUp.map(({ goods, price }) => ({
    name: R.GOODS[goods].name, color: R.GOODS[goods].color,
    from: R.PRICE_TRACK[R.PRICE_TRACK.indexOf(price) - 1], price
  }));
  const tracks = Object.keys(game.prices).map(goods => {
    const points = book ? book.rises.filter(p => p.goods === goods) : [];
    const path = points.map(p => `第${p.voyage}航 ${p.price}`).join(' → ');
    return { name: R.GOODS[goods].name, path: path || `现价 ${game.prices[goods]}` };
  });
  return { lines, others, ups, tracks, after, before: book ? book.before : null, balance: book ? after - book.before : null };
}

module.exports = { apply, restore, build };
