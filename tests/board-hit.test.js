const assert = require('assert');
const E = require('../manila-independent/engine/engine');
let page, rects, deliver, committed;
global.Page = config => { page = config; };
global.getApp = () => ({ globalData: {} });
global.wx = {
  createSelectorQuery: () => ({
    in() { return this; }, selectAll() { return this; },
    boundingClientRect(cb) { deliver = () => cb(rects); return this; }, exec() {}
  })
};
require('../manila-independent/pages/game/game');
Object.assign(page, {
  me: 0, data: { isMyTurn: true, panelType: 'place' },
  game: { phase: E.PHASE.PLACE, log: [], players: [{ cash: 20 }], vs: { ships: [{ goods: 'jade', crew: [] }] } },
  setData(patch) { Object.assign(this.data, patch); }, buzz() {},
  commit(move) { committed = move; }
});
function tap(clientX, clientY, duration = 90) {
  deliver = null;
  const point = { clientX, clientY };
  page.startBoardTouch({ touches: [point], timeStamp: 0 });
  page.endBoardTouch({ touches: [], changedTouches: [point], timeStamp: duration });
  if (deliver) deliver();
  return page.data.placement && page.data.placement.id;
}
const rect = (x, dataset, height = 16) => ({ left: x - 8, top: 100 - height / 2, width: 16, height, dataset });
const validate = E.validate;
try {
  E.validate = () => ({ ok: true });
  rects = [rect(100, { kind: 'harbor', key: 'A', legal: true })];
  assert(!tap(77, 100));
  assert(!tap(100, 100, 250));
  assert.equal(tap(78, 122), 'harborA');
  rects.push(rect(120, { kind: 'harbor', key: 'B', legal: true }));
  assert.equal(tap(112, 100), 'harborB');
  rects[1].dataset.legal = false;
  assert.equal(tap(119, 100), 'harborA');
  rects = [rect(150, { kind: 'cargo', goods: 'jade', legal: true }, 120)];
  assert.equal(tap(150, 41), 'cargojade');
  assert(!committed);
  tap(150, 159);
  assert.deepStrictEqual(committed.spot, { kind: 'cargo', goods: 'jade' });
  page.data.pirate = [{ key: 'mate', legal: true }, { key: 'captain', legal: true }];
  rects = [rect(100, { kind: 'pirate', key: 'mate' }, 100)];
  assert.equal(tap(100, 51), 'piratecaptain');
  page.data.pirate[1].legal = false;
  rects[0].dataset.key = 'captain';
  assert.equal(tap(100, 149), 'piratemate');
} finally { E.validate = validate; }
