const E = require('../manila-independent/engine/engine');
const { buildTimeline } = require('../manila-independent/pages/game/timeline');
function check(ok, message) { if (!ok) throw new Error(message); }
function setup(cash) {
  const g = E.createGame({ playerCount: 3 });
  g.phase = 'PLACE';
  g.vs.placeQueue = [0, 1, 2];
  g.vs.ships = ['nutmeg', 'silk', 'jade'].map((goods, lane) => ({ goods, lane, crew: [], pos: 0 }));
  g.players[0].cash = cash;
  g.players[0].shares.forEach(s => { s.mortgaged = true; });
  return g;
}
const cargo = goods => ({ type: 'PLACE', seat: 0, spot: { kind: 'cargo', goods } });
function options(g) {
  return E.legalActions(g, 0).filter(a => a.spot && a.spot.kind === 'cargo').map(a => a.spot.goods).join();
}
for (const version of [undefined, '1', 1, 2]) {
  const g = setup(1);
  g.config.rulesVersion = version;
  check(options(g) === (version === 1 ? '' : 'nutmeg'), `版本 ${typeof version} ${version}`);
}
check(options(setup(2)) === 'nutmeg', '买得起最低舱不能折价选贵舱');
for (const flag of ['arrived', 'docked', 'full']) {
  const g = setup(1);
  const ship = g.vs.ships[0];
  if (flag === 'full') ship.crew = [0, 1, 2].map(slot => ({ seat: 1, slot }));
  else ship[flag] = true;
  check(options(g) === 'silk,jade', `排除 ${flag} 后可选并列最低舱`);
}
for (const cash of [0, 1]) {
  const game = setup(cash);
  const bank = game.bank;
  if (cash) check(!E.apply(game, cargo('jade')).ok, '不可越过最低舱');
  else check(options(game) === 'nutmeg,silk,jade', '免费任选船');
  const result = E.apply(game, cargo(cash ? 'nutmeg' : 'jade'));
  check(result.ok, result.reason);
  const place = result.events.find(e => e.type === 'PLACE');
  check(place.cost === cash && place.listedCost === (cash ? 2 : 3), '实付和标价');
  check(game.bank === bank + cash && game.players[0].cash === 0, '余款入账');
  check(game.log.some(l => l.text.includes(cash ? '余款 1' : '免费')), '日志显示实付');
  const disp = { seq: 0, floats: [], ripples: [], newSlots: {}, seatFlash: {} };
  buildTimeline({ game, disp, events: result.events }).steps.forEach(step => step.fn());
  check(disp.floats.map(f => f.text).join() === (cash ? '-1' : '免费'), '放置飘字');
}
const loan = setup(0);
loan.players[0].shares[0].mortgaged = false;
const result = E.apply(loan, cargo('jade'));
check(result.ok && result.events.some(e => e.type === 'MORTGAGE') &&
  result.events.some(e => e.type === 'PLACE' && e.cost === 3), '有贷款能力按标价支付');
