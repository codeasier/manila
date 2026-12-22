const assert = require('assert');
const E = require('../manila-independent/engine/engine');
const { buildPanel } = require('../manila-independent/pages/game/panel');
const game = E.createGame({ playerCount: 3 });
const ctx = { game, me: 1, turnSeat: 1, isMyTurn: true };
function panel(starts) {
  return buildPanel({ choicePick: {}, starts }, ctx);
}

assert.ok(E.apply(game, { type: 'BID', seat: 0, amount: 3 }).ok);
const bid = panel();
assert.equal(bid.bidDraft.amount, 4);
assert.equal(bid.bidDraft.delta, 1);
assert.ok(bid.primary.label.includes('4₱'));
for (const action of [{ type: 'BID', seat: 1, amount: 4 },
  { type: 'PASS_AUCTION', seat: 2 }, { type: 'PASS_AUCTION', seat: 0 }]) {
  assert.ok(E.apply(game, action).ok);
}
game.players[0].shares = [];
game.players[1].shares = [{ goods: 'silk' }, { goods: 'silk', mortgaged: true }];
game.prices.silk = 10;
const stock = panel();
const option = (p, key) => p.choiceGroups[0].items.find(o => o.v === key);
assert.ok(!stock.phaseHint.includes('结束'));
game.prices.jade = 20;
assert.match(panel().phaseHint, /30₱.*结束/);
game.prices.jade = 0;
assert.ok(/下一档 20₱/.test(option(stock, 'silk').detail));
assert.ok(/股价 0₱.*下一档 5₱/.test(option(stock, 'jade').detail));

game.phase = E.PHASE.HM_LOAD_CARGO;
const silk = option(panel(), 'silk');
assert.ok(/持2张/.test(silk.label) && /利润 30₱.*股价 10₱/.test(silk.sub));
game.phase = E.PHASE.HM_PLACE_SHIPS;
game.vs.ships = ['silk', 'jade', 'ginseng'].map(goods => ({ goods, crew: [] }));
const ships = panel([0, 5, 4]);
assert.ok(/持2张/.test(option(ships, '0').label));
assert.equal(option(ships, '0').detail, '距港 14 格');
assert.equal(option(ships, '1').detail, '距港 9 格');
assert.ok(!ships.primary.disabled && !ships.phaseHint.includes('合计'));
assert.ok(panel([1, 5, 4]).primary.disabled);
