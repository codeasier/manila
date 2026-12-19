/**
 * 对局页四项回归：领航员位置提示、弹窗内持股摘要、海盗登船选船、其他人座位头像
 *
 * 四个问题都出在「数据没传到模板」或「字符串/数字比较」这类边界上，逻辑测试全绿也发现不了：
 *   1. 领航员席位（buildPilot）漏了 meepleSrc —— 牌面能放、米宝不显示，玩家以为没放成功
 *   2. 操作弹窗（买股/摆船）里看不到自己已有股票 —— 持股只在资产弹窗里，决策时要关弹窗才能看
 *   3. 海盗第二轮登船船满时选 0 号船：picked() 把 '0' 归一成数字 0，原代码用 String(lane) === pick
 *      比较恒为假 → 主按钮停在「不登船」、boardEject 为 null，点登船变成 PIRATE_SKIP（踢人没反应）
 *   4. 座位条只渲染「我」的 captainAvatar，其他玩家永远显示米宝图，没有任何头像
 *
 * 运行：node tests/avatars.test.js
 */

const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'manila-independent');
const E = require(path.join(ROOT, 'engine/engine'));
const R = require(path.join(ROOT, 'engine/rules-data'));
const P = require(path.join(ROOT, 'pages/game/panel'));
const V = require(path.join(ROOT, 'pages/game/board-view'));

let n = 0;
function ok(name, fn) {
  fn();
  n += 1;
  console.log('  ✓ ' + name);
}

/** 造一个海盗登船阶段的局：lane 0 停 13 格且船满，其余船离开 13 格 */
function pirateFullGame() {
  const g = E.createGame({ playerCount: 4, seed: 7 });
  const crew = R.GOODS.ginseng.slots.map((_, i) => ({ seat: 1 + i, slot: i, isPirate: false }));
  g.vs.ships = [
    { lane: 0, goods: 'ginseng', pos: 13, crew, arrived: false, docked: false, plundered: false, arrivedByPilot: false },
    { lane: 1, goods: 'silk', pos: 5, crew: [], arrived: false, docked: false, plundered: false, arrivedByPilot: false },
    { lane: 2, goods: 'jade', pos: 4, crew: [], arrived: false, docked: false, plundered: false, arrivedByPilot: false }
  ];
  g.vs.pirateSeats = { captain: 0, mate: null };
  g.phase = E.PHASE.PIRATE_BOARD;
  g.vs.boardQueue = [{ seat: 0, pirate: 'captain' }];
  g.vs.boardPos = 0;
  g.vs.boardLanes = [0];
  return g;
}

const baseState = { choicePick: {}, cargoPick: [], starts: [3, 3, 3], pilotMoves: [] };

console.log('一、领航员席位要给出米宝字段');
ok('buildPilot 的每个席位都带 meepleSrc（模板 sidecard__meeple 靠它渲染）', () => {
  const g = E.createGame({ playerCount: 4, seed: 7 });
  g.vs.pilotSeats = { small: 1, big: 2 };
  const ctx = {
    game: g, view: E.viewOf(g, 0),
    disp: { seatFlash: {}, priceFlash: {}, floats: [], ripples: [] },
    me: 0, turnSeat: 0, isMyTurn: false, placing: false, finished: false,
    activeLane: -1, showEV: false, hideEV: true, hideOdds: true
  };
  const pilot = V.buildPilot(ctx);
  assert.equal(pilot.length, 2);
  pilot.forEach((p) => {
    assert.ok(p.meepleSrc, p.key + ' 席位应带 meepleSrc');
    assert.ok(p.meepleSrc.indexOf('/assets/game/ui/meeple_') === 0, '应是米宝素材路径：' + p.meepleSrc);
  });
  assert.notEqual(pilot[0].meepleSrc, pilot[1].meepleSrc, '大小领航员的米宝应跟随各自座位');
});

ok('空席位不输出 meepleSrc（模板 wx:if="{{item.seat !== null}}" 另一侧）', () => {
  const g = E.createGame({ playerCount: 4, seed: 7 });
  g.vs.pilotSeats = { small: null, big: 3 };
  const ctx = {
    game: g, view: E.viewOf(g, 0),
    disp: { seatFlash: {}, priceFlash: {}, floats: [], ripples: [] },
    me: 0, turnSeat: 0, isMyTurn: false, placing: false, finished: false,
    activeLane: -1, showEV: false, hideEV: true, hideOdds: true
  };
  const pilot = V.buildPilot(ctx);
  assert.equal(pilot[0].meepleSrc, '');
  assert.ok(pilot[1].meepleSrc);
});

console.log('二、操作弹窗要能看到自己的持股');
ok('买股票阶段：选项显示「持N张」（含抵押），页头有持股摘要', () => {
  const g = E.createGame({ playerCount: 4, seed: 7 });
  g.phase = E.PHASE.HM_BUY_SHARE;
  g.harborMaster = 0;
  g.players[0].shares = [{ goods: 'silk', mortgaged: false }, { goods: 'silk', mortgaged: true }, { goods: 'jade', mortgaged: false }];
  g.players[0].cash = 20;
  const p = P.buildPanel(baseState, { game: g, turnSeat: 0, isMyTurn: true, me: 0 });
  assert.equal(p.panelType, 'buyShare');
  assert.equal(p.holdSummary, '持股 3 张 · 现金 20₱');
  const items = p.choiceGroups[0].items;
  const silk = items.find((i) => i.v === 'silk');
  const jade = items.find((i) => i.v === 'jade');
  const gin = items.find((i) => i.v === 'ginseng');
  assert.equal(silk.sub, `5₱ · 剩${g.market.silk} · 持2张`, '丝绸应显示市场余量，持股含已抵押的 1 张');
  assert.ok(/ · 持1张$/.test(jade.sub), '已持玉 1 张，实际：' + jade.sub);
  assert.ok(/ · 持0张$/.test(gin.sub), '未持人参应显示 0，实际：' + gin.sub);
});

ok('买股票阶段：摘要只算自己（me）的持股，不串到别人身上', () => {
  const g = E.createGame({ playerCount: 4, seed: 7 });
  g.phase = E.PHASE.HM_BUY_SHARE;
  g.harborMaster = 1;
  g.players[1].shares = [{ goods: 'silk', mortgaged: false }, { goods: 'jade', mortgaged: false }, { goods: 'jade', mortgaged: false }];
  g.players[2].shares = [{ goods: 'ginseng', mortgaged: false }];
  const p1 = P.buildPanel(baseState, { game: g, turnSeat: 1, isMyTurn: true, me: 1 });
  assert.ok(/持股 3 张/.test(p1.holdSummary), '座位 1 视角：' + p1.holdSummary);
  const p2 = P.buildPanel(baseState, { game: g, turnSeat: 1, isMyTurn: false, me: 2 });
  assert.ok(/持股 1 张/.test(p2.holdSummary), '座位 2 视角应只算自己的 1 张：' + p2.holdSummary);
});

ok('摆船阶段：页头同样有持股/现金摘要，选项带舱位占用（不用关弹窗看牌桌）', () => {
  const g = E.createGame({ playerCount: 4, seed: 7 });
  g.phase = E.PHASE.HM_PLACE_SHIPS;
  g.harborMaster = 0;
  g.vs.ships = [
    { lane: 0, goods: 'ginseng', pos: 0, crew: [{ seat: 1, slot: 0, isPirate: false }], arrived: false, docked: false, plundered: false, arrivedByPilot: false },
    { lane: 1, goods: 'silk', pos: 0, crew: [], arrived: false, docked: false, plundered: false, arrivedByPilot: false },
    { lane: 2, goods: 'jade', pos: 0, crew: [], arrived: false, docked: false, plundered: false, arrivedByPilot: false }
  ];
  g.players[0].cash = 17;
  const p = P.buildPanel(baseState, { game: g, turnSeat: 0, isMyTurn: true, me: 0 });
  assert.equal(p.panelType, 'placeShips');
  assert.ok(/持股/.test(p.holdSummary) && /17₱/.test(p.holdSummary), '摘要：' + p.holdSummary);
  const lanes = p.choiceGroups[0].items;
  assert.ok(/舱 1\/3/.test(lanes[0].sub), '人参船已有 1 人应显示 1/3，实际：' + lanes[0].sub);
  assert.ok(/舱 0\/3/.test(lanes[1].sub), '丝绸船空舱 0/3，实际：' + lanes[1].sub);
});

console.log('三、海盗登船船满时能选中 0 号船并踢人');

ok('船长和副手连续登同一满船：直接展示合法目标，保护船长并腾空海盗船', () => {
  const g = pirateFullGame();
  g.vs.pirateSeats.mate = 1;
  g.vs.boardQueue.push({ seat: 1, pirate: 'mate' });
  const board = { type: 'PIRATE_BOARD', lane: 0, seat: 0, victimSlot: 0 };
  assert.ok(E.apply(g, board).ok);
  const ctx = { game: g, turnSeat: 1, isMyTurn: true, me: 1 };
  const preview = P.buildPanel(baseState, ctx);
  assert.deepStrictEqual(preview.choiceGroups[1].items.map(i => i.v), ['1', '2']);
  assert.equal(E.apply(g, { ...board, seat: 1 }).ok, false);
  const panel = P.buildPanel({ ...baseState, choicePick: { board: '0', eject0: '2' } }, ctx);
  assert.equal(panel.boardEject.victimSlot, 2);
  assert.ok(E.apply(g, { ...board, seat: 1, ...panel.boardEject }).ok);
  assert.ok(g.vs.ships[0].crew.some(c => c.slot === 0 && c.seat === 0 && c.isPirate));
  assert.deepStrictEqual(g.vs.pirateSeats, { captain: null, mate: null });
});

ok('选 0 号航线：picked 必须命中（原 String(lane) === pick 恒假）', () => {
  const g = pirateFullGame();
  const state = Object.assign({}, baseState, { choicePick: { board: '0' } });
  const p = P.buildPanel(state, { game: g, turnSeat: 0, isMyTurn: true, me: 0 });
  assert.equal(p.panelType, 'pirateBoard');
  const ship0 = p.choiceGroups[0].items.find((i) => i.v === '0');
  assert.equal(ship0.picked, true, '0 号船应显示已选中');
  assert.ok(ship0.eject && ship0.eject.length >= 1, '船满应给出「挤掉谁」二级选项');
  // 选了 0 号船后主按钮应是「挤掉 XX 登船」，而不是「不登船」
  assert.ok(/挤掉/.test(p.primary.label), '主按钮应为挤人登船，实际：' + p.primary.label);
  assert.equal(p.primary.action, 'pirateBoard');
  assert.ok(p.boardEject && p.boardEject.victimSlot !== undefined, '应产出 boardEject');
});

ok('未选船时主按钮仍是「不登船」（默认行为不能被改坏）', () => {
  const g = pirateFullGame();
  const p = P.buildPanel(baseState, { game: g, turnSeat: 0, isMyTurn: true, me: 0 });
  assert.equal(p.primary.label, '不登船');
  assert.equal(p.boardEject, null);
});

ok('选「挤掉谁」二级选项后 victimSlot 跟着变，提交的 Action 合法', () => {
  const g = pirateFullGame();
  const state = Object.assign({}, baseState, { choicePick: { board: '0', eject0: '2' } });
  const p = P.buildPanel(state, { game: g, turnSeat: 0, isMyTurn: true, me: 0 });
  assert.ok(p.boardEject, '应有 boardEject');
  assert.equal(p.boardEject.lane, 0);
  assert.equal(p.boardEject.victimSlot, 2);
  const v = E.validate(g, { type: 'PIRATE_BOARD', seat: 0, lane: p.boardEject.lane, victimSlot: p.boardEject.victimSlot });
  assert.ok(v.ok, v.reason);
  const before = g.players[3].accomplices;
  const r = E.apply(g, { type: 'PIRATE_BOARD', seat: 0, lane: 0, victimSlot: 2 });
  assert.ok(r.ok, r.reason);
  assert.equal(g.players[3].accomplices, before + 1, '被挤掉帮众应归还给原主人');
  const me = g.vs.ships[0].crew.find((c) => c.seat === 0);
  assert.ok(me && me.isPirate && me.slot === 2, '海盗应占在 2 号舱位');
});

ok('选 1 号船同样能命中（防止只修了 0 号这一条）', () => {
  const g = pirateFullGame();
  // 把船满的换成 1 号线，boardLanes 只留 1 号，验证非 0 航线不回归
  g.vs.boardLanes = [1];
  g.vs.ships[1].pos = 13;
  g.vs.ships[1].crew = R.GOODS.silk.slots.map((_, i) => ({ seat: (i + 1) % 4, slot: i, isPirate: false }));
  g.vs.ships[0].pos = 4;
  const state = Object.assign({}, baseState, { choicePick: { board: '1' } });
  const p = P.buildPanel(state, { game: g, turnSeat: 0, isMyTurn: true, me: 0 });
  const ship1 = p.choiceGroups[0].items.find((i) => i.v === '1');
  assert.equal(ship1.picked, true);
  assert.ok(p.boardEject && p.boardEject.lane === 1, '应指向 1 号航线');
});

ok('AI 在船满时也会挤人登船（原候选过滤只认无参数登船，AI 只会跳过）', () => {
  const AI = require(path.join(ROOT, 'engine/ai'));
  const g = pirateFullGame();
  const act = AI.decide(g, 0, 'normal', AI.makeRng(3));
  assert.equal(act.type, 'PIRATE_BOARD', 'AI 应选择挤人登船，实际：' + JSON.stringify(act));
  assert.equal(act.lane, 0);
  assert.strictEqual(typeof act.victimSlot, 'number', '应带上要挤掉的舱位');
  assert.ok(E.validate(g, act).ok, 'AI 产出的动作必须合法');
});

console.log('四、座位头像：自己的 + 联机其他玩家的');

ok('buildSeats 把 avatars 表里的头像摊到各自座位（不再只有自己）', () => {
  const g = E.createGame({ playerCount: 4, seed: 7 });
  const ctx = {
    game: g, view: E.viewOf(g, 0),
    disp: { seatFlash: {}, priceFlash: {}, floats: [], ripples: [] },
    me: 0, turnSeat: 0, isMyTurn: false, placing: false, finished: false,
    activeLane: -1, showEV: false, hideEV: true, hideOdds: true,
    avatars: { 0: 'data:image/jpeg;base64,AAA', 2: 'data:image/jpeg;base64,CCC' }
  };
  const seats = V.buildSeats(ctx);
  assert.equal(seats[0].avatar, 'data:image/jpeg;base64,AAA', '自己那席应有头像');
  assert.equal(seats[1].avatar, '', '没有资料的座位为空串');
  assert.equal(seats[2].avatar, 'data:image/jpeg;base64,CCC', '其他真人玩家也应有头像');
  seats.forEach((s) => assert.ok(s.meepleSrc, '米宝图始终保留，作头像的兜底'));
});

ok('坏的座位头像被标记后不再渲染（避免每次 render 重试坏链接）', () => {
  const g = E.createGame({ playerCount: 4, seed: 7 });
  const ctx = {
    game: g, view: E.viewOf(g, 0),
    disp: { seatFlash: {}, priceFlash: {}, floats: [], ripples: [] },
    me: 0, turnSeat: 0, isMyTurn: false, placing: false, finished: false,
    activeLane: -1, showEV: false, hideEV: true, hideOdds: true,
    avatars: { 0: 'data:image/jpeg;base64,AAA', 2: 'https://bad' },
    avatarBroken: { 2: true }
  };
  const seats = V.buildSeats(ctx);
  assert.equal(seats[0].avatarBroken, false);
  assert.equal(seats[2].avatarBroken, true);
});

ok('模板按 item.avatar 渲染所有座位（不再写死 isMe && captainAvatar）', () => {
  const fs = require('node:fs');
  const wxml = fs.readFileSync(path.join(ROOT, 'pages/game/game.wxml'), 'utf8');
  const snippet = wxml.match(/<view class="seat__lamp">[\s\S]*?<\/view>/);
  assert.ok(snippet, '应找到座位灯结构');
  assert.ok(/item\.avatar && !item\.avatarBroken/.test(snippet[0]), '座位灯应按每席自己的 avatar 渲染');
  assert.ok(!/isMe && captainAvatar/.test(snippet[0]), '不能再只给自己的座位画头像');
  const w = wxml.match(/data-index="\{\{index\}\}" binderror="onPortraitError"/);
  assert.ok(w, '头像加载失败要带座位索引，才能只清掉该座位的坏图');
});

// ---------------------------------------------------------------------------
// 联机头像加载：loadAvatars 要把 room_members 的 uid/seat 与资料表的头像对上
// ---------------------------------------------------------------------------

(async () => {
  const storage = {};
  const rows = [
    { uid: 'u-me', seat: 0 },
    { uid: 'u-b', seat: 1 },
    { uid: 'u-c', seat: 3 }
  ];
  let fetchArgs = null;
  let fetchOpts = null;
  // 极简的链式查询：.from().select().eq().order() 返回行
  const chain = {
    select() { return this; },
    eq() { return this; },
    order() { return Promise.resolve({ data: rows, error: null }); }
  };
  const fakeCloud = {
    database: { from() { return chain; } },
    getSession: async () => ({ data: { user: { id: 'u-me' } }, error: null })
  };
  const cloudPath = require.resolve(path.join(ROOT, 'utils/cloud'));
  const profilePath = require.resolve(path.join(ROOT, 'utils/profile'));
  const savedCloud = require.cache[cloudPath];
  const savedProfile = require.cache[profilePath];

  global.wx = {
    getStorageSync: (k) => (k in storage ? storage[k] : ''),
    setStorageSync: (k, v) => { storage[k] = v; },
    showToast: () => {}, showModal: () => {},
    navigateTo: () => {}, navigateBack: () => {}, switchTab: () => {},
    getMenuButtonBoundingClientRect: () => ({ top: 48, bottom: 80, left: 278, right: 365, width: 87, height: 32 })
  };
  global.getApp = () => ({
    globalData: { statusBarHeight: 44, windowWidth: 375, windowHeight: 812, safeBottom: 34 },
    getSystem() { return this.globalData; }
  });
  global.getCurrentPages = () => [{ route: 'pages/game/game' }];
  // mock 云端与本机资料：本机头像走 store，其他玩家走 fetchProfiles
  require.cache[cloudPath] = { exports: { cloud: fakeCloud, getSession: fakeCloud.getSession } };
  let pageObj = null;
  global.Page = (o) => { pageObj = o; };
  delete require.cache[require.resolve(path.join(ROOT, 'pages/game/game.js'))];
  require(path.join(ROOT, 'pages/game/game.js'));
  const page = pageObj;
  page.data = JSON.parse(JSON.stringify(page.data || {}));
  page.setData = function (patch) { Object.keys(patch).forEach((k) => { this.data[k] = patch[k]; }); };
  page.me = 0;
  page.roomId = 9;
  page.dead = false;
  page.data.avatars = { 0: '/local/me.png' };
  // 本机资料：store.getProfile 走 wx storage
  storage['manila_profile_v1'] = { nickname: '我', avatar: '/local/me.png', avatarData: '', coins: 0 };
  // 替换 profile.fetchProfiles（resolve 真实 profile 模块后覆写导出）
  const realProf = require(path.join(ROOT, 'utils/profile'));
  const savedFetch = realProf.fetchProfiles;
  realProf.fetchProfiles = async (uids, opts) => {
    fetchArgs = uids.slice();
    fetchOpts = opts || {};
    return { map: { 'u-b': { avatarData: 'data:image/jpeg;base64,BBB' }, 'u-c': { avatarData: '' } } };
  };
  const realMyUid = realProf.myUid;
  realProf.myUid = async () => 'u-me';

  try {
    await page.loadAvatars();
    assert.deepEqual(fetchArgs.sort(), ['u-b', 'u-c'], '只查其他真人的 uid，不查自己');
    assert.equal(fetchOpts.fresh, true, '联机要忽略 6 小时缓存，换了头像立刻能看到');
    assert.equal(page.data.avatars[0], '/local/me.png', '自己那席保留本机头像');
    assert.equal(page.data.avatars[1], 'data:image/jpeg;base64,BBB', '座位 1 应拿到对方的头像');
    assert.ok(!page.data.avatars[2], 'AI 补位座位没有头像');
    assert.ok(!page.data.avatars[3], '头像为空的玩家不写空串占位');

    // 头像坏了：onPortraitError 只清对应座位，并记下坏图标记
    page.onPortraitError({ currentTarget: { dataset: { index: 1 } } });
    assert.ok(!page.data.avatars[1], '坏掉的头像应清掉');
    assert.ok(page.avatarBroken[1], '应记录 1 号座位头像坏了');
    assert.equal(page.avatarBroken[0], undefined, '不影响别的座位');
    n += 2;
    console.log('  ✓ 联机 loadAvatars 对齐 seat↔uid 并带 fresh 标志');
    console.log('  ✓ 头像加载失败只清该座位的坏图');
  } catch (e) {
    console.error('  ✗ 联机头像加载：' + e.message);
    process.exitCode = 1;
  } finally {
    realProf.fetchProfiles = savedFetch;
    realProf.myUid = realMyUid;
    if (savedCloud) require.cache[cloudPath] = savedCloud; else delete require.cache[cloudPath];
    if (savedProfile) require.cache[profilePath] = savedProfile; else delete require.cache[profilePath];
    console.log(`\n通过 ${n} 项`);
  }
})();
