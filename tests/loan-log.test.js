const assert = require('node:assert/strict');
const E = require('../manila-independent/engine/engine');
const AI = require('../manila-independent/engine/ai');
const { GOODS } = require('../manila-independent/engine/rules-data');
const review = require('../manila-independent/utils/review');
const log = { init: { playerCount: 3, seed: 31, names: ['甲','乙','丙'] }, steps: [], draws: 0 };
const game = E.createGame(log.init);
const rng = require('../manila-independent/utils/resume').random(log);
function play(act) {
  assert(E.apply(game, act).ok);
  log.steps.push(act);
}
for (const seat of [0, 1]) {
  const name = GOODS[game.players[seat].shares[0].goods].name;
  for (const type of ['MORTGAGE','REDEEM']) {
    play({ type, seat, shareIndex: 0 });
    const own = E.viewOf(game, seat).log.at(-1);
    const other = E.viewOf(game, 1-seat).log.at(-1);
    assert(own.text.includes(name));
    assert(!other.text.includes(name));
    assert(!('loan' in other));
    const old = { players: game.players, log: [own] };
    assert.deepEqual(E.logFor(old, seat), [own]);
    assert.deepEqual(E.logFor(old, 1-seat), [other]);
  }
}
while (game.phase !== E.PHASE.GAME_OVER && log.steps.length < 1500) {
  if (game.phase === E.PHASE.PRICE_UP) { E.nextVoyage(game); log.steps.push(null); }
  else play(AI.decide(game, E.currentSeat(game), 'normal', rng));
}
const result = review(log);
const lines = E.logFor(game, 0).map(row => row.text);
assert.deepEqual(result.voyages.flat(), lines);
assert.deepEqual(result.frames.slice(1,5).map(f => f.note), lines.slice(1,5));
const long = E.createGame(log.init);
while (long.log.length < 500) long.log.push({ voyage: 1, text: '记录' });
assert(E.apply(long, { type: 'MORTGAGE', seat: 0, shareIndex: 0 }).ok);
assert.equal(E.viewOf(long, 1).log.length, 501);
