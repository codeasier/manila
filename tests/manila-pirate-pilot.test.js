const E = require('../manila-independent/engine/engine');
const P = require('../manila-independent/pages/game/panel');
function check(ok, message) { if (!ok) throw new Error(message); }
const game = E.createGame({ playerCount: 3 });
const me = 1;
const vs = game.vs;
function panel(choicePick = {}, pilotMoves = []) {
  return P.buildPanel({ choicePick, pilotMoves }, { game, me, turnSeat: me, isMyTurn: true });
}
vs.ships = ['silk', 'jade', 'nutmeg'].map(goods => ({ goods, pos: 13, crew: [] }));
vs.ships[0].crew.push({ seat: 2, slot: 0 });
vs.pirateSeats = { captain: me, mate: 0 };
game.phase = E.PHASE.PIRATE_BOARD;
vs.boardQueue = [{ seat: me, pirate: 'captain' }];
vs.boardLanes = [0, 1, 2];
const board = panel({ board: '0' });
check(board.primary.action === 'pirateBoard' && /免费.*15₱/.test(board.primary.sub), '免费加入后两人分丝绸');
check(board.secondary.action === 'pirateSkip' && /未被劫.*进港.*\n留守.*13/.test(board.phaseHint), '分成条件与留守机会');

game.phase = E.PHASE.PIRATE_PLUNDER;
game.players[me].shares = [{ goods: 'jade' }, { goods: 'jade', mortgaged: true }];
game.prices.jade = 10;
Object.assign(vs, { harbor: [], dock: [], harborSlots: { B: me }, dockSlots: { A: me }, insurer: me,
  plunderQueue: [0, 1, 2], plunderPos: 1, plunderDecisions: { 0: true } });
const harbor = panel();
check(/18₱/.test(harbor.phaseHint) && /2股\+20.*B泊位\+8/.test(harbor.primary.sub), '前船已选港，持股按价格轨道涨价');
check(/股价不变.*A泊位\+6.*应赔6/.test(panel({ dest: 'dock' }).primary.sub), '船坞奖励与本人保险责任并列');
vs.insurer = 0;
check(!panel({ dest: 'dock' }).primary.sub.includes('应赔'), '他人保险不计入本人');

game.phase = E.PHASE.PILOT;
vs.pilotQueue = [{ seat: me, pilot: 'big' }];
vs.ships[0].pos = 12;
const moves = [{ lane: 0, delta: 1 }];
check(panel().primary.disabled && panel().primary.remaining === 2, '空草稿不可确认');
const first = panel({}, moves).primary;
check(first.remaining === 1 && /12→13.*不触发海盗/.test(first.sub), '领航至13不触发海盗');
const both = panel({}, moves.concat({ lane: 1, delta: 1 })).primary;
check(both.remaining === 0 && both.sub.includes('进港') && both.action === 'pilotConfirm' && !both.disabled, '双船预览后仍需确认');
check(vs.ships[0].pos === 12 && vs.harbor.length === 0, '预览不移动船');
check(panel({}, [{ lane: 0, delta: -2 }]).primary.remaining === 0, '后退按绝对值扣格');
