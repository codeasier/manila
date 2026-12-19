const touch = require('../manila-independent/pages/game/board-touch');
const V = require('../manila-independent/pages/game/board-view');
const E = require('../manila-independent/engine/engine');
const R = require('../manila-independent/engine/rules-data');

function check(ok, message) { if (!ok) throw new Error(message); }
const page = {
  ...touch, data: {}, boardRect: { left: 0, top: 0, width: 300, height: 500 },
  setData(patch) { Object.assign(this.data, patch); }
};
const point = clientX => ({ clientX, clientY: 50 });
function pinch(span) {
  page.startBoardTouch({ touches: [point(0), point(100)], timeStamp: 0 });
  page.moveBoardTouch({ touches: [point(0), point(span)] });
  page.endBoardTouch({ touches: [], changedTouches: [point(span)], timeStamp: 90 });
  check(page.blockBoardTap, 'pinch leaked a tap');
}
function tap(dx = 0) {
  page.startBoardTouch({ touches: [point(50)], timeStamp: 0 });
  page.moveBoardTouch({ touches: [point(50 + dx)] });
  page.endBoardTouch({ touches: [], changedTouches: [point(50)], timeStamp: 100 });
  return !page.blockBoardTap;
}
pinch(80);
check(page.data.boardZoom === 'overview' && !tap() && !tap(), 'overview accepted taps');
pinch(200);
check(page.data.boardZoom === 'detail' && !tap(8), 'drag returning to origin');
check(tap() && tap(), 'two successive taps blocked');
page.resetCamera();
check(page.data.boardZoom === 'normal' && tap(), 'reset failed');

const goods = Object.keys(R.GOODS)[0];
const ship = { goods, crew: [{ slot: 0, seat: 0 }] };
const player = { cash: 0, shares: [{ mortgaged: false }] };
const game = { players: [null, player], vs: { ships: [ship] } };
const ctx = { game, view: game, me: 1, placing: true, hideEV: true, hideOdds: true,
  disp: { shipPos: [2], newSlots: {}, hop: [], wake: [], shake: [], bump: [], tilt: [] } };
const validate = E.validate;
try {
  E.validate = () => ({ ok: true });
  const lane = V.buildLanes(ctx)[0];
  check(lane.previewSlot > 0 && lane.slots[lane.previewSlot].cost === lane.cost, 'wrong cargo slot');
  check(lane.needsMortgage, 'missing mortgage');
  player.shares[0].mortgaged = true;
  check(!V.buildLanes(ctx)[0].needsMortgage, 'stowaway marked as mortgage');
  E.validate = () => ({ ok: false });
  check(V.buildLanes(ctx)[0].previewSlot === -1, 'illegal preview');
} finally { E.validate = validate; }
