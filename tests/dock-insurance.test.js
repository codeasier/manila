const assert = require('assert');
const E = require('../manila-independent/engine/engine');
const L = require('../manila-independent/pages/game/voyage-ledger');

// 末轮三船进坞：代理占 B、C，另一人占 A。
function settle(version, cash, keepShares, paid, order) {
  const game = E.createGame({ playerCount: 4, seed: 71 });
  game.config.rulesVersion = version;
  game.phase = E.PHASE.MOVE;
  game.vs.stepIndex = game.script.length - 1;
  game.vs.ships = ['jade', 'silk', 'nutmeg'].map((goods, lane) => ({ goods, lane, pos: 0, crew: [] }));
  game.vs.insurer = 0;
  game.vs.dockSlots = { A: 1, B: 0, C: 0 };
  game.players[0].cash = cash;
  if (!keepShares) game.players[0].shares = [];
  const bank = game.bank, other = game.players[1].cash;
  const page = { game, me: 0 };
  const result = L.apply(page, { type: 'ROLL', seat: game.harborMaster });
  assert.ok(result.ok);
  const payments = result.events.filter(e => ['DOCK_PAYOUT', 'INSURANCE_PAY', 'MORTGAGE'].includes(e.type));
  assert.deepStrictEqual(payments.map(e => e.berth || e.type), order);
  const insurance = { seat: 0, total: 29, paid, coveredByBank: 29 - paid };
  assert.deepStrictEqual(game.vs.settle.insurance, insurance);
  assert.deepStrictEqual(payments.find(e => e.type === 'INSURANCE_PAY'), { type: 'INSURANCE_PAY', ...insurance });
  assert.strictEqual(game.bank - bank, paid - 29);
  assert.strictEqual(game.players[1].cash - other, 6);
  assert.strictEqual(game.players[0].cash - cash, 23 - paid);
  const book = L.build(page);
  assert.strictEqual(book.balance, 23 - paid);
  assert.deepStrictEqual(book.lines.map(l => l.amount), [8, 15, -paid]);
}

const current = ['B', 'C', 'INSURANCE_PAY', 'A'];
for (const version of [undefined, 2, '1']) settle(version, 6, true, 29, current);
settle(2, 0, false, 23, current);
settle(1, 6, false, 6, ['INSURANCE_PAY', 'A', 'B', 'C']);
