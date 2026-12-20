const assert = require('node:assert/strict');
const E = require('../manila-independent/engine/engine');
const AI = require('../manila-independent/engine/ai');

function game(config = {}) {
  const g = E.createGame({ playerCount: 4, seed: 7, config });
  g.phase = E.PHASE.PLACE;
  g.vs.placeQueue = [0, 1, 2, 3];
  g.vs.ships = ['ginseng', 'silk', 'jade'].map((goods, lane) => ({
    goods, lane, pos: lane ? 4 : 13, crew: []
  }));
  return g;
}

function place(g, key) {
  return E.apply(g, { type: 'PLACE', seat: E.currentSeat(g), spot: { kind: 'pirate', key } });
}

function choices(g) {
  const seat = E.currentSeat(g);
  assert.ok(E.validate(g, AI.decide(g, seat, 'normal', AI.makeRng(3))).ok);
  return E.legalActions(g, seat).filter(a => a.spot && a.spot.kind === 'pirate').map(a => a.spot.key);
}

for (const version of [undefined, '1', 0, 2, 1]) {
  const g = game();
  if (version === undefined) delete g.config.rulesVersion;
  else g.config.rulesVersion = version;
  assert.deepEqual(choices(g), version === 1 ? ['captain', 'mate'] : ['captain']);
  assert.equal(place(g, 'mate').ok, version === 1);
  if (version !== 1) {
    assert.equal(E.currentSeat(g), 0);
    assert.ok(place(g, 'captain').ok);
    assert.deepEqual(choices(g), ['mate']);
  }
}

function boardCaptain(reopen, withMate) {
  const g = game({ pirateSeatReopenAfterBoard: reopen });
  assert.ok(place(g, 'captain').ok);
  if (withMate) assert.ok(place(g, 'mate').ok);
  g.phase = E.PHASE.PIRATE_BOARD;
  g.vs.stepIndex = 3; // 四人局第二轮移动
  g.vs.harborMaster = 0;
  g.vs.boardQueue = [{ seat: 0, pirate: 'captain' }];
  if (withMate) g.vs.boardQueue.push({ seat: 1, pirate: 'mate' });
  g.vs.boardPos = 0;
  g.vs.boardLanes = [0];
  g.vs.ships[0].crew = [1, 2].map(slot => ({ seat: slot + 1, slot, isPirate: false }));
  assert.ok(E.apply(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0 }).ok);
  return g;
}

for (const reopen of [false, true]) {
  const solo = boardCaptain(reopen, false);
  assert.deepEqual(choices(solo), reopen ? ['captain'] : []);
  assert.equal(place(solo, 'mate').ok, false);
  assert.equal(place(solo, 'captain').ok, reopen);

  const g = boardCaptain(reopen, true);
  assert.deepEqual(g.vs.pirateSeats, { captain: 1, mate: null });
  assert.ok(E.apply(g, { type: 'PIRATE_SKIP', seat: 1 }).ok);
  assert.deepEqual(choices(g), reopen ? ['mate'] : []);
  assert.equal(place(g, 'mate').ok, reopen);
}

const g = boardCaptain(true, true);
const board = { type: 'PIRATE_BOARD', seat: 1, lane: 0 };
assert.equal(E.apply(g, { ...board, victimSlot: 0 }).ok, false);
const targets = E.legalActions(g, 1).filter(a => a.type === 'PIRATE_BOARD');
assert.deepEqual(targets.map(a => a.victimSlot), [1, 2]);
assert.ok(E.validate(g, AI.decide(g, 1, 'normal', AI.makeRng(3))).ok);
assert.ok(E.apply(g, targets[0]).ok);
assert.deepEqual(g.vs.pirateSeats, { captain: null, mate: null });
assert.deepEqual(choices(g), ['captain']);
console.log('海盗席位、版本兼容、升任、封闭与补位、船长保护、AI 合法动作通过');
