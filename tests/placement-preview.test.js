const assert = require('assert');
const E = require('../manila-independent/engine/engine');
const V = require('../manila-independent/pages/game/board-view');
const preview = require('../manila-independent/pages/game/placement-preview');

function apply(game, action) {
  const result = E.apply(game, action);
  assert.ok(result.ok, result.reason);
  return result.events;
}

function setup() {
  const game = E.createGame({ playerCount: 4, seed: 7, firstBidder: 0 });
  apply(game, { type: 'BID', seat: 0, amount: 1 });
  for (let seat = 1; seat < 4; seat++) apply(game, { type: 'PASS_AUCTION', seat });
  apply(game, E.legalActions(game, 0)[0]);
  apply(game, { type: 'LOAD_CARGO', seat: 0, goods: ['jade', 'silk', 'nutmeg'] });
  apply(game, E.legalActions(game, 0)[0]);
  assert.strictEqual(game.phase, E.PHASE.PLACE);
  return game;
}

function check(game, spot, feePattern, hintPattern) {
  const me = E.currentSeat(game);
  const player = game.players[me];
  const before = JSON.stringify(game);
  const meta = V.spotMeta({ game, me, placing: true, hideEV: true }, spot);
  assert.ok(meta.legal);
  const { fee, hint } = preview(player, game.vs, spot, meta.cost);
  assert.strictEqual(JSON.stringify(game), before);
  assert.ok(feePattern.test(fee), fee);
  assert.ok(hintPattern.test(hint), hint);
  const events = apply(game, { type: 'PLACE', seat: me, spot });
  assert.ok(fee.endsWith(`余额${player.cash}`), fee);
  const loans = events.filter(e => e.type === 'MORTGAGE').length;
  assert.strictEqual(Number((fee.match(/抵押(\d+)张/) || [0, 0])[1]), loans);
  const blind = events.find(e => e.type === 'BLIND_PASSENGER');
  assert.strictEqual(fee.includes('盲乘客'), !!blind);
  if (blind) assert.strictEqual(blind.paid, 0);
}

check(setup(), { kind: 'harbor', key: 'A' }, /支付 4 比索/, /1 艘到港得6/);
check(setup(), { kind: 'dock', key: 'C' }, /支付 2 比索/, /3 艘进船坞得15/);
check(setup(), { kind: 'insurance' }, /预收 10 比索/, /承担赔付.*6\/14\/29/);
check(setup(), { kind: 'pilot', key: 'small' }, /支付 2/, /1艘±1格/);
check(setup(), { kind: 'pilot', key: 'big' }, /支付 5/, /±1或±2格.*2艘各±1格/);
check(setup(), { kind: 'pirate', key: 'captain' }, /支付 5/, /二掷停13.*末掷停13/);
const game = setup();
const cargo = { kind: 'cargo', goods: 'jade' };
check(game, cargo, /支付 3/, /1人.*分36/);
game.players[1].cash = 0;
check(game, cargo, /自动抵押1张.*支付 4/, /2人.*分18/);
for (const seat of [2, 3]) {
  game.players[seat].cash = seat === 2 ? 1 : 0;
  game.players[seat].shares.forEach(s => { s.mortgaged = true; });
}
assert.strictEqual(E.validate(game, { type: 'PLACE', seat: 2, spot: cargo }).ok, false);
game.players[2].cash = 5;
check(game, cargo, /支付 5/, /3人.*分12/);
check(game, cargo, /免费上船/, /盲乘同分.*4人.*分9/);
console.log('放置预览：10 个引擎对照场景通过');
