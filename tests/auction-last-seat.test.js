const assert = require('assert');
const E = require('../manila-independent/engine/engine');

function act(g, amount) {
  const seat = E.currentSeat(g);
  const action = amount ? { type: 'BID', seat, amount } : { type: 'PASS_AUCTION', seat };
  const result = E.apply(g, action);
  assert.ok(result.ok, result.reason);
  return result.events;
}

for (const n of [3, 4, 5]) {
  const g = E.createGame({ playerCount: n, seed: 3 });
  const previous = g.lastHarborMaster;
  for (let i = 1; i < n; i++) act(g);
  assert.strictEqual(g.phase, E.PHASE.AUCTION);
  assert.strictEqual(E.currentSeat(g), (previous + n - 1) % n);
  const events = act(g);
  assert.ok(events.some(e => e.type === 'AUCTION_NO_BID' && e.harborMaster === previous));
  assert.strictEqual(g.harborMaster, previous);
  assert.strictEqual(g.phase, E.PHASE.HM_BUY_SHARE);
  assert.strictEqual(g.bank, 0);
}

// 最后一人首次出价、正常加价、旧版零价自动胜出。
for (const [version, moves, price] of [[2, [0, 0, 3], 3], [2, [1, 4, 0, 0], 4], [1, [0, 0], 0]]) {
  const g = E.createGame({ playerCount: 3, seed: 3 });
  g.config.rulesVersion = version;
  const winner = (g.lastHarborMaster + (price === 4 ? 1 : 2)) % 3;
  const cash = g.players[winner].cash;
  let events;
  for (const amount of moves) events = act(g, amount);
  assert.ok(events.some(e => e.type === 'AUCTION_WON' && e.seat === winner && e.price === price));
  assert.strictEqual(g.harborMaster, winner);
  assert.strictEqual(g.players[winner].cash, cash - price);
  assert.strictEqual(g.bank, price);
}
