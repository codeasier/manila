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
  const cash = player.cash;
  const before = JSON.stringify(game);
  const meta = V.spotMeta({ game, me, placing: true, hideEV: true }, spot);
  const estimate = preview(player, game.vs, spot, meta.cost);
  const { fee, hint } = estimate;
  assert.strictEqual(JSON.stringify(game), before);
  assert.ok(feePattern.test(fee), fee);
  assert.ok(hintPattern.test(hint), hint);
  assert.ok(meta.legal, `引擎拒绝：${fee}`);
  const events = apply(game, { type: 'PLACE', seat: me, spot });
  assert.ok(fee.endsWith(`余额${player.cash}`), fee);
  const loans = events.filter(e => e.type === 'MORTGAGE').length;
  assert.strictEqual(Number((fee.match(/抵押(\d+)张/) || [0, 0])[1]), loans);
  const blind = events.find(e => e.type === 'BLIND_PASSENGER');
  if (spot.kind === 'cargo' && !blind) {
    assert.strictEqual(estimate.balance, player.cash);
    assert.strictEqual(estimate.loans, loans);
    assert.strictEqual(estimate.cost, meta.cost);
  }
  assert.strictEqual(fee.includes('盲乘客'), !!blind);
  if (blind) assert.strictEqual(blind.paid, cash);
  const delta = events.reduce((sum, e) =>
    ['MORTGAGE', 'INSURANCE_TAKE'].includes(e.type) ? sum + e.amount : sum, 0);
  const paid = Number((fee.match(/(?:支付 |余款)(\d+)/) || [0, 0])[1]);
  assert.strictEqual(paid, cash + delta - player.cash, fee);
}

check(setup(), { kind: 'harbor', key: 'A' }, /支付 4 ₱/, /到港≥1艘净\+2，否则-4/);
check(setup(), { kind: 'dock', key: 'C' }, /支付 2 ₱/, /进坞≥3艘净\+13，否则-2/);
check(setup(), { kind: 'insurance' }, /预收 10 ₱/, /0\/1\/2\/3艘.*净\+10\/\+4\/-4\/-19/);
const insured = setup();
insured.vs.dockSlots = { A: 1, B: 0, C: 0 };
check(insured, { kind: 'insurance' }, /自占坞BC抵赔/, /净\+10\/\+4\/\+4\/\+4/);
check(setup(), { kind: 'pilot', key: 'small' }, /支付 2/, /1艘±1格/);
check(setup(), { kind: 'pilot', key: 'big' }, /支付 5/, /±1或±2格.*2艘各±1格/);
check(setup(), { kind: 'pirate', key: 'captain' }, /支付 5/, /二掷停13.*末掷停13/);
const game = setup();
const cargo = { kind: 'cargo', goods: 'jade' };
check(game, cargo, /支付 3/, /1人.*净\+33，否则-3/);
game.players[1].cash = 0;
check(game, cargo, /自动抵押1张.*支付 4/, /2人.*净\+14，否则-4/);
for (const seat of [2, 3]) {
  game.players[seat].cash = seat === 2 ? 1 : 0;
  game.players[seat].shares.forEach(s => { s.mortgaged = true; });
}
assert.strictEqual(E.validate(game, { type: 'PLACE', seat: 2, spot: cargo }).ok, false);
game.players[2].cash = 5;
check(game, cargo, /支付 5/, /3人.*净\+7，否则-5/);
check(game, cargo, /任意船免费上船/, /4人.*净\+9，否则0/);
const short = setup();
short.players[0].cash = 1;
short.players[0].shares.forEach(s => { s.mortgaged = true; });
assert.strictEqual(E.validate(short, { type: 'PLACE', seat: 0, spot: cargo }).ok, false);
check(short, { kind: 'cargo', goods: 'nutmeg' }, /最低舱付清余款1/, /1人.*净\+23，否则-1/);
console.log('放置预览：12 个引擎对照场景通过');
