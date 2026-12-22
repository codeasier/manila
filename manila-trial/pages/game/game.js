/**
 * 对局牌桌页
 *
 * 职责：把引擎状态渲染成牌桌，把玩家点击转成动作，并驱动 AI 依次行动。
 * 所有规则判断都在 engine/ 里，这里不做任何规则计算。
 *
 * 座位约定：0 号是玩家本人，1..n-1 是 AI。
 *
 * 代码结构（拆成四个模块，各管一件事）：
 *   layout.js     牌桌坐标常量（单一数据源，注入 CSS 变量）
 *   board-view.js 引擎状态 + 显示层 → 牌桌视图模型
 *   panel.js      当前阶段的可操作面板（选项组 + 主/次按钮）
 *   timeline.js   引擎事件 → 动画时间轴
 * 本文件只留：生命周期、流程驱动（pump / runAI）、玩家操作、借款与弹层。
 *
 * 动画：commit() 拿到引擎事件后排出时间轴，播放期间锁定输入；
 * 显示层 this.disp 覆盖引擎状态（船位、骰子、飘字），播完再交还引擎状态。
 */

const E = require('../../engine/engine');
const AI = require('../../engine/ai');
const R = require('../../engine/rules-data');
const store = require('../../utils/store');
const Prof = require('../../utils/profile');
const RC = require('../../utils/room-config');
const L = require('./layout');
const V = require('./board-view');
const Ledger = require('./voyage-ledger');
const P = require('./panel');
const TL = require('./timeline');

const TRACK_MAX = R.SHIP.trackMax;

Page({
  ...require('./board-touch'),
  data: {
    cameraStyle: '',
    boardZoom: 'normal',
    placement: null,
    ruleHint: '',
    guideText: '',
    statusBarHeight: 0,
    safeBottom: 0,
    // 顶部 HUD 的上内边距：状态栏与微信胶囊二者取大，保证右侧货物栏永不被胶囊遮挡
    hudTop: 0,
    ready: false,

    // 顶部
    voyage: 1,
    phaseName: '',
    phaseGroup: '',
    phaseHint: '',
    stageTitle: '',
    stageSub: '',
    turnSeat: -1,
    turnName: '',
    isMyTurn: false,
    playerTip: null,
    rewardVoyage: null,
    rewardTarget: '',
    finalVoyage: null,
    detailVoyage: null,
    otherVoyage: null,
    trackVoyage: null,
    clockLimit: 0, clockLeft: 0, clockMode: 0, autoPlaying: false,
    // 联机房间的规则文案（「30 秒/步」/「不限时」），由 room_state 下发
    turnLimitText: '',
    // 我正在被托管（服务端 auto_play 的镜像），与本地「连续超时托管」的 autoPlaying 分开
    meAuto: false,
    autoPending: false,
    latest: '',
    busy: false,

    // 玩家条
    seats: [],

    // 牌桌
    boardStyle: '',
    lanes: [],
    harbor: [],
    dock: [],
    pirate: [],
    pilot: [],
    insurance: null,
    diceView: [],
    floats: [],
    ripples: [],
    banner: null,

    // 黑市
    prices: [],

    // 我的资产
    loan: { borrow: R.LOAN.borrow, redeem: R.LOAN.redeem },
    // 我的座位色（托盘帮众、资产区色条）。render 里会按 this.me 重算
    myColor: V.SEAT_COLORS[0],
    myCash: 0,
    myAccomplices: 0,
    myMeeples: [],
    myPlusSlots: [],
    myShares: [],
    myWealth: 0,
    payable: 0,
    myCashFlash: false,

    // 操作区
    panelType: 'wait',
    choiceGroups: [],
    primary: { label: '', sub: '', disabled: true, gold: false, action: '' },
    secondary: null,
    choicePick: {},
    cargoPick: [],
    starts: [3, 3, 3],
    startsSum: 9,
    pilotMoves: [],
    pilotMax: 1,
    // 海盗挤人：船满时由面板给出「登上哪条船 + 挤掉哪一格」，提交时带上
    boardEject: null,

    // 弹层
    showLog: false,
    log: [],
    showEV: true,
    showLoan: false,
    // 操作弹窗（出价 / 买股 / 装货 / 摆船 / 海盗登船 / 劫掠去向）
    opsOpen: false,
    sheetType: '',
    // 资产抽屉
    showAssets: false,
    // 更多菜单（收益估算 / 借款 / 退出）
    showMore: false,
    settle: null,
    ranking: null,
    settleHidden: false,
    rankingHidden: false,

    // 金币账本（联机对局结算后写入，见 onGameOver）
    coinDelta: 0,
    coinTotal: 0,
    coinHint: '',

    // 元信息
    levelName: '',
    playerCount: 4,

    // 我的座位号。人机对战恒为 0；联机时由房间分配
    me: 0,
    // 各座位头像（seat → 图片地址），联机时从云端资料表拉。
    // 我用本机头像，其他真人用对方上云的缩略图（data URI）；AI 席位没有。
    avatars: {},
    // 联机对局（好友房间）。为 true 时：
    //   · 不显示到港/被劫概率与各点位的预估收益（那是给新手的人机辅助）
    //   · 不跑本地 AI，动作由房间的动作日志驱动
    online: false,
    away: {},
    // 主动托管的座位（键为座位号字符串）。由 room_state / 心跳下发，
    // 模板里用来给座位卡打「托管」角标、并把它当 AI 席位驱动。
    autoSeats: {},
    awayHint: '',
    roomCode: '',
    onlineState: '' // '' | 'connecting' | 'synced' | 'offline'
  },

  onLoad(query) {
    const app = getApp();
    const sys = app.getSystem();

    // 联机：链接带 room（房间 id）就进联机模式。
    // ⚠️ 座位 / 种子 / 人数 / 规则变体**一律由服务端 room_state 决定**，
    // 这里的 URL 参数只是占位，startOnline() 拿到服务端返回后会整体重建牌局。
    const roomId = query.room ? parseInt(query.room, 10) : 0;
    const online = roomId > 0;
    const resume = require('../../utils/resume');
    const loading = !online && query.resume === '1';
    const saved = loading && resume.read();
    if (loading) {
      try {
        this.game = resume.restore(saved);
        this.voyageBook = Ledger.restore(saved, 0);
        query = {n:saved.init.playerCount,level:saved.level,seed:saved.init.seed,guide:saved.guided?'1':'0'};
      } catch(err) {
        wx.showModal({title:'无法恢复存档',content:'存档不完整或版本不兼容，原记录已保留。',showCancel:false,success:()=>wx.navigateBack()});
        return;
      }
    }
    this.guided = !online && query.guide === '1';
    this.seenGuide = (saved && saved.seenGuide) || {};

    const playerCount = Math.min(5, Math.max(3, parseInt(query.n, 10) || 4));
    const level = ['easy', 'normal', 'hard'].indexOf(query.level) >= 0 ? query.level : 'normal';
    const seed = parseInt(query.seed, 10) || (Date.now() % 100000);

    // 动画播放期间锁输入；初始化为 false，避免未定义
    this.busy = false;
    this.timers = [];
    this.levels = [level].concat(Array.from({ length: playerCount - 1 }, () => level));
    this.rng = AI.makeRng(seed);
    this.seed = seed;
    this.playerCount = playerCount;
    // 我的座位。人机对战恒为 0；联机时先占位，startOnline() 里由服务端覆盖。
    this.me = 0;
    this.roomId = roomId;
    this.humanCount = online ? 1 : playerCount;

    const profile = store.getProfile();
    const names = [profile.nickname || '你'].concat(['阿昌', '玛丽亚', '老周', '安娜'].slice(0, playerCount - 1));

    // 开局设置页传来的规则变体（存疑点开关）
    let config;
    if (query.cfg) {
      try {
        config = JSON.parse(decodeURIComponent(query.cfg));
      } catch (e) {
        config = undefined;
      }
    }
    // 联机时这里建的局只是占位（保证 render 不崩），服务端返回后会重建
    const init = { playerCount, seed, names, config };
    if (!online && !loading) {
      init.config = { ...config, rulesVersion: 2 };
      const seat = Number(query.firstBidder);
      const replay = /^\d+$/.test(query.firstBidder) && seat < playerCount;
      init.firstBidder = this.guided ? this.me : replay ? seat : Math.floor(Math.random() * playerCount);
    }
    if (!loading) this.game = E.createGame(init);
    if (!online) {
      this.practiceLog = saved || {init,level,guided:this.guided,steps:[],draws:0};
      if (this.guided) this.practiceLog.seenGuide = this.seenGuide;
      this.rng = resume.random(this.practiceLog);
      if (!loading) this.checkpoint();
    }

    const settings = store.getSettings();
    const prefs = require('../../utils/practice').resolve(settings.practice,this.guided,online);
    this.setData({clockLimit:prefs.seconds,clockLeft:prefs.seconds,clockMode:prefs.mode});
    this.playRate = prefs.rate || 1;
    this.aiDelay = prefs.delay || (settings.animation === false ? 160 : 620);
    this.autoNext = !!settings.autoNextRound;
    // 动画开关：设置里关掉、或链接带 anim=0（测试用）时不播动画，直接推进
    this.animOn = prefs.rate !== 0 && settings.animation !== false && query.anim !== '0';
    let reducedMotion = !this.animOn || !!settings.reduceMotion;
    try {
      const level = wx.getDeviceInfo ? wx.getDeviceInfo().benchmarkLevel : wx.getSystemInfoSync().benchmarkLevel;
      if (level > 0 && level <= 10) reducedMotion = true;
    } catch (_) { /* 旧客户端沿用玩家设置 */ }
    // 震动反馈开关
    this.vibrateOn = settings.vibrate !== false && typeof wx !== 'undefined' && !!wx.vibrateShort;

    const hudTop = this.computeHudTop(sys);
    // 初始无选项组；render() 会在选项组数量变化时重算 boardStyle
    this.lastGroups = 0;
    this.setData({
      statusBarHeight: sys.statusBarHeight || 0,
      safeBottom: sys.safeBottom || 0,
      hudTop,
      // 自己的座位头像走统一的 avatars 表（与联机其他玩家的头像同一条渲染路径）：
      // 原先只听 captainAvatar 一个字段，联机时其他玩家完全没有头像可显示
      avatars: profile.avatar || profile.avatarData ? { 0: profile.avatar || profile.avatarData } : {},
      levelName: AI.LEVELS[level].name,
      playerCount,
      reducedMotion,
      rewardMotion: !reducedMotion,
      showEV: !online,
      me: this.me,
      online,
      roomCode: query.code || '',
      onlineState: online ? 'connecting' : '',
      // 地图缩放系数与上移量按牌桌实际高度算（见 layout.mapFit）
      boardStyle: L.cssVarString(sys.windowWidth || 375, this.boardHeight(sys, hudTop, 0)),
      ready: !online
    });
    if (online) return this.startOnline();
    this.resetDisp();
    this.pump();
  },

  /**
   * 联机：先向服务端确认「我是谁」，再开始同步动作日志。
   *
   * ⚠️ 座位、种子、人数**一律以服务端 room_state 的返回为准**，不信任 URL 参数：
   * URL 里的 seat=2 改一下就能用别人的视角看暗牌。服务端按登录 uid 查座位，
   * 客户端改不了。
   *
   * 建局参数（种子、人数、规则变体）也必须等服务端返回后才能确定 ——
   * 所以联机时先不建局，拿到 room_state 再建。
   */
  async startOnline() {
    const O = require('./online');
    const { cloud } = require('../../utils/cloud');

    let st;
    try {
      const session = await cloud.auth.getSession();
      if (!session.data || session.error) throw new Error('请先进入好友房间登录');
      const { data, error } = await cloud.database.rpc('room_state', { p_room_id: this.roomId });
      if (error || !data) throw new Error((error && error.message) || '无法读取房间');
      st = data;
    } catch (e) {
      this.setData({ onlineState: 'offline' });
      wx.showModal({
        title: '无法进入房间',
        content: (e && e.message) || '房间不存在，或你不在这个房间里',
        showCancel: false,
        success: () => {
          const pages = getCurrentPages();
          if (pages.length > 1) wx.navigateBack();
          else wx.switchTab({ url: '/pages/lobby/lobby' });
        }
      });
      return;
    }

    if (this.dead) return;

    // 按服务端返回重建牌局
    this.me = st.mySeat;
    this.seed = st.seed;
    this.playerCount = st.playerCount;
    this.humanCount = st.humans;
    this.humanSeats = st.names;
    this.levels = Array.from({ length: st.playerCount }, () => 'normal');

    const botNames = ['阿昌', '玛丽亚', '老周', '安娜'];
    // 真人座位用服务端下发、已按显示层过滤的昵称；空位仍用固定 AI 名。
    const names = Array.from({ length: st.playerCount }, (_, s) => {
      const n = st.names && st.names[String(s)];
      return n ? Prof.displayName(n, '玩家') : botNames[s % botNames.length];
    });
    this.game = E.createGame({
      playerCount: st.playerCount,
      seed: st.seed,
      names,
      config: require('../room/rules').readRoomConfig(st.config)
    });

    // 房间级的每步时限与超时托管（建房时由房主选定，随 room_state 下发）。
    // 联机时它取代本地设置里的「每步时限」—— 一局里只能有一个计时口径。
    const roomCfg = this.roomCfg = RC.normalize({ turnSeconds: st.turnSeconds, turnAuto: st.turnAuto });
    this.autoSeats = st.autoSeats || {};

    this.setData({
      me: this.me,
      playerCount: st.playerCount,
      roomCode: st.code || '',
      onlineState: 'connecting',
      clockLimit: roomCfg.seconds,
      clockLeft: roomCfg.seconds,
      // 联机的「托管」是房间设置，不是本地超时策略：本地只负责跟着服务端走
      clockMode: 0,
      turnLimitText: RC.label(roomCfg.seconds),
      // 先用本机头像垫上（自己那席立刻可见），其他人的等云端口袋拉回来再补
      avatars: this.localAvatarMap()
    });
    this.resetDisp();
    this.render();
    this.loadAvatars();

    this.replayed = 0;
    this.net = O.createOnline({
      initialSeq: st.actions.length,
      turn: () => this.playingEvents || (this.remoteQueue || []).length || this.game.phase === E.PHASE.GAME_OVER ? -1 : E.currentSeat(this.game),
      presence: (info,seat) => this.onPresence(info,seat),
      roomId: this.roomId,
      me: this.me,
      seed: this.seed,
      humanCount: this.humanCount,
      onActions: (rows) => this.applyRemote(rows),
      onStatus: (s) => {
        if (this.dead) return;
        this.setData({ onlineState: s });
      }
    });
    this.setData({ready:true}, () => this.fitBoard());
    try { wx.setStorageSync('recentRoom:'+wx.getStorageSync('roomWeChatUid'),st.code); } catch (_) {}
    this.applyRemote(st.actions, true);
    if (!this.dead && !this.backgrounded && this.game.phase !== E.PHASE.GAME_OVER) this.net.start();
  },

  /** 本机玩家自己的头像地址（本机文件路径优先，没有则用上云的缩略图） */
  localAvatarMap() {
    const p = store.getProfile();
    const url = p.avatar || p.avatarData || '';
    return url ? { [this.me]: url } : {};
  },

  /**
   * 联机对局：给真人座位拉头像。
   *
   * 房间行里只有昵称与座位，头像在 manila_profiles 表按 uid 存；
   * 全局 CLEAN 轮询只带 uid，不能把几 KB 的 base64 塞进 2 秒一次的心跳。
   * 这里单独查一次（fresh：缓存不淘汰的话，对方换了头像别人要等 6 小时才看得到），
   * 失败静默 —— 头像缺失只是少个装饰，不能影响对局。
   */
  async loadAvatars() {
    const { cloud } = require('../../utils/cloud');
    try {
      const { data: members, error } = await cloud.database
        .from('room_members')
        .select('uid, seat')
        .eq('room_id', this.roomId)
        .order('id', { ascending: true });
      if (this.dead || error || !Array.isArray(members) || !members.length) return;
      const myUid = await Prof.myUid();
      const uids = [];
      const seatOf = {};
      members.forEach((m) => {
        if (m.seat === null || m.seat === undefined || !m.uid) return; // AI 补位没有 uid
        seatOf[m.uid] = Number(m.seat);
        if (m.uid !== myUid) uids.push(m.uid);
      });
      const map = this.localAvatarMap();
      if (uids.length) {
        const res = await Prof.fetchProfiles(uids, { fresh: true });
        uids.forEach((uid) => {
          const hit = res.map && res.map[uid];
          const url = hit && hit.avatarData;
          if (url && seatOf[uid] !== undefined) map[seatOf[uid]] = url;
        });
      }
      if (this.dead) return;
      const changed = Object.keys(map).some((k) => this.data.avatars[k] !== map[k]);
      if (changed) this.setData({ avatars: map });
    } catch (e) { /* 静默：头像缺失不影响对局 */ }
  },

  onToggleAuto() {
    if (this.dead || !this.data.online || !this.net) return;
    const next = !this.data.meAuto;
    this.setData({ autoPending: true });
    const { cloud } = require('../../utils/cloud');
    cloud.database.rpc('room_set_auto', { p_room_id: this.roomId, p_auto: next })
      .then(({ error }) => {
        if (this.dead) return;
        if (error) {
          this.setData({ autoPending: false });
          wx.showToast({ title: error.message || '托管设置未确认', icon: 'none' });
          return;
        }
        this.setData({ meAuto: next, autoPending: false });
        wx.showToast({ title: next ? '已开启 AI 托管' : '已收回操作权', icon: 'none' });
        // 收回后如果正轮到自己，立刻开始计时；托管后让其他端接手
        if (next) this.stopClock();
        else this.syncClock();
        if (next && this.net) this.net.pulseNow();
      })
      .catch(() => {
        if (!this.dead) this.setData({ autoPending: false });
      });
  },

  /**
   * 收到服务端心跳后的处理：同步托管状态、更新倒计时、到点后提交代走。
   *
   * 判定权全在服务端：
   *   · remaining 由服务端按「最后一条动作时间 + 房间时限」算出，不看本机时钟
   *   · 本端只在 remaining 归 0 时提交一条 {type:'TIMEOUT'} 请求，
   *     room_act 会再校验一次「确实到点 / 确实托管 / 确实掉线」，抢跑直接被拒
   *   · 多端同时提交只有 seq 匹配的那条能落库，其余被「提交未确认」挡掉
   */
  onPresence(info, seat) {
    if (this.dead || this.backgrounded) return;
    // info 为 null 说明这次心跳失败（网络抖动 / 会话过期），
    // 此时绝不能拿空的 away/auto 覆盖上一次的真实状态 —— 否则
    // 一断网就会把「已托管」误显示成「未托管」，还会让 AI 驱动反复重入。
    if (!info) return;

    const away = info.away || {};
    const auto = info.auto || {};
    this.autoSeats = auto;

    const me = this.me;
    const meAuto = !!auto[me];
    const patch = { away, meAuto };
    // 服务端算出的剩余秒数就是所有人该看到的数字，不区分轮不轮到我：
    // 自己的回合由本地计时器继续逐秒递减（更平滑），心跳每 6 秒回来校准一次；
    // 别人的回合本地不计时，只靠这条心跳刷新，所以数字源头只能有一个。
    if (typeof info.remaining === 'number') patch.clockLeft = info.remaining;
    patch.awayHint = away[seat]
      ? `${seat + 1}号离线 · ${info.remaining != null ? info.remaining + '秒后' : ''}代走`
      : (auto[seat] && seat >= 0 ? `${seat + 1}号已托管` : '');
    // 心跳改了 clockLeft / meAuto，左上角徽标要跟着重算（它读的是 turnClock）。
    // ⚠️ this.game 可能还没建好（联机刚拿到 room_state 之前），此时跳过。
    if (this.game && typeof this.buildTurnClock === 'function') {
      const seat0 = E.currentSeat(this.game);
      patch.turnClock = this.buildTurnClock(seat0, seat0 === me, patch.clockLeft, meAuto);
    }
    this.setData(patch, () => {
      if (this.dead) return;
      // 我的回合：把本地计时器对齐到服务端给的秒数。
      // 不这么做的话，本机计时器会一直按自己起表的时间递减，
      // 网络抖动或切后台回来后就会和服务端算的「还剩几秒」对不上。
      if (meAuto) return this.stopClock();
      if (seat === me && typeof patch.clockLeft === 'number') {
        const rest = Math.max(0, patch.clockLeft * 1000 - 400);
        this.stopClock();
        this.clockRest = rest;
        this.syncClock();
      }
    });

    if (seat < 0 || !this.game || E.currentSeat(this.game) !== seat) return;

    // 托管席位：走常规的 AI 驱动（与 AI 补位同一条路径），不需要 TIMEOUT
    if (auto[seat]) {
      this.driveOnlineAI();
      return;
    }

    // 可以作为代走依据的只有一件事：服务端算出的 remaining 归 0。
    // 「离线」只是显示用的状态（失联 25 秒就置位），离真正该代走还差得远，
    // 拿它当触发条件会让玩家刚切个后台就被 AI 抢走回合。
    if (info.remaining === 0) {
      if (!RC.isHuman(this, seat)) return;
      const key = this.replayed + ':' + seat;
      if (this.timeoutKey === key) return;
      this.timeoutKey = key;
      this.net.submit(seat, {type:'TIMEOUT'}).then(res => {
        if (!res.ok && this.timeoutKey === key) this.timeoutKey = null;
        this.net.refresh();
      });
    }
  },

  /**
   * 把远端动作按 seq 顺序重放到本地引擎。
   *
   * 非法动作（引擎 validate 不过）直接跳过 —— 所有客户端都会跳过同一条，
   * 状态仍然一致（收敛）。
   */
  applyRemote(rows, restoring) {
    if (this.dead) return;
    const queue = this.remoteQueue || (this.remoteQueue = []);
    queue.push(...rows);
    if (this.playingEvents) return;
    let applied = 0;
    let animation;
    // 精简播放只攒关键事件，普通操作由日志记录。
    const announced = [];
    const processRow = (row) => {
      if (Number(row.seq) !== this.replayed + 1) return;
      this.replayed++;
      if (this.data.awayHint) this.setData({awayHint:''});
      let act = Object.assign({}, row.action, {seat: Number(row.seat)});
      if (act.type === 'TIMEOUT') {
        if (act.seat !== E.currentSeat(this.game) || !RC.isHuman(this, act.seat)) return;
        act = AI.decide(this.game,act.seat,'normal',AI.makeRng((this.seed ^ this.replayed) || 1));
        if (!act) return;
        if (!restoring) wx.showToast({title:`${act.seat+1}号离线，AI 代操作`,icon:'none'});
      }
      if (!act || !act.type || act.type === 'ARRIVE_ORDER') return; // 旧记录已在掷骰时进港
      if (act.type === 'NEXT_VOYAGE') {
        if (this.game.phase === E.PHASE.PRICE_UP) E.nextVoyage(this.game);
        applied += 1;
        return;
      }
      try {
        const phase = this.game.phase;
        const res = Ledger.apply(this, act);
        if (!res.ok) return;
        applied += 1;
        const important = TL.willAnnounce(res.events, this.game);
        const animate = this.animOn && (important || res.events.some(e => ['BID','PASS_AUCTION','ROLL','PLACE'].includes(e.type)));
        if (!restoring && !animate) this.quickSound(res.events);
        if (restoring) return;
        if (animate) animation = {events:res.events, phase};
        else if (important) announced.push(...res.events);
      } catch (e) { return; }
    };
    while (queue.length && !animation) {
      if (!restoring) this.resetDisp();
      processRow(queue.shift());
    }
    if (animation) {
      this.setData({choicePick:{}, cargoPick:[], pilotMoves:[], settleHidden:false});
      this.turnKey = null; // 动画播完后要重新判一次回合归属
      return this.playEvents(animation.events, animation.phase);
    }
    if (applied) this.setData({choicePick:{}, cargoPick:[], pilotMoves:[], starts:[3,3,3], startsSum:9, settleHidden:false});
    this.resetDisp();
    // 收尾：播报 → 过场 → 渲染 → 推进。播报期间同样锁输入，播完才放行。
    const settle = () => {
      if (this.dead) return;
      if (!restoring && !this.playingEvents && this.remoteQueue.length) return this.applyRemote([]);
      if (!restoring) this.showTurnCue();
      this.render();
      if (this.game.phase === E.PHASE.GAME_OVER) {
        this.onGameOver();
        return;
      }
      // 轮到 AI 席位时推进一下（先到先得，其余端重放同一条日志）
      this.driveOnlineAI();
    };
    if (!restoring && announced.length) return this.playAnnounce(announced, settle);
    settle();
  },

  chooseClock() {
    if (this.data.online) return;
    this.onCloseMore();
    const limits = [0,30,60,90,120];
    this.stopClock();
    this.clockChoosing = true;
    const finish = (seconds, mode) => {
      this.clockChoosing = false;
      if (this.dead || this.data.online) return;
      if (seconds != null) {
        this.misses = 0;
        this.setData({clockLimit:seconds,clockLeft:seconds,clockMode:mode,autoPlaying:false});
      }
      this.syncClock();
    };
    wx.showActionSheet({itemList:limits.map(n=>n ? n+' 秒/步':'不限时'),fail:()=>finish(),success:({tapIndex})=>{
      const seconds=limits[tapIndex];
      if (!seconds || this.guided || this.dead) return finish(seconds,0);
      wx.showActionSheet({itemList:['仅提醒','超时 AI 代走一步','先代一步，连续两次超时后持续托管'],fail:()=>finish(),success:r=>finish(seconds,r.tapIndex)});
    }});
  },
  takeBack() {
    if (this.dead || this.data.online) return;
    this.stopClock();
    this.misses = 0;
    this.setData({autoPlaying:false,clockMode:0});
    this.syncClock();
  },
  clockExpired() {
    const d=this.data;
    if (this.dead || this.backgrounded || this.busy || !d.isMyTurn || this.clockChoosing) return;
    // 联机：本地倒计时只负责「到点提醒」，能不能代走由服务端裁决。
    // 这里不提交任何动作，只催一次心跳 —— 服务端算出的 remaining 归 0
    // 才会在 onPresence 里走代走流程，避免改本机时钟就能替别人落子。
    if (d.online) {
      if (this.net) this.net.pulseNow();
      return;
    }
    if (!d.clockMode || this.guided) return wx.showToast({title:'时间到，可继续操作',icon:'none'});
    if (!this.game || E.currentSeat(this.game)!==this.me) return;
    const act=AI.decide(this.game,this.me,this.levels[this.me],this.rng);
    this.misses=(this.misses || 0)+1;
    if (d.clockMode===2 && this.misses>=2) this.setData({autoPlaying:true});
    if (!act || !this.commit(act,true)) {
      this.takeBack();
      wx.showToast({title:'请手动完成这一步',icon:'none'});
    } else if (!d.autoPlaying) wx.showToast({title:'AI 已代走一步',icon:'none'});
  },
  stopClock() {
    clearTimeout(this.clockTimer);
    this.clockRest = null;
    this.clockTimer = null;
    this.clockEnd = 0;
  },
  syncClock() {
    const d = this.data;
    if (!d.clockLimit || this.dead) return;
    // 托管中的座位由 AI 代打，没有「我的倒计时」可言
    if (d.online && d.meAuto) { this.stopClock(); return; }
    // 联机只对「轮到我」计时：别人的回合由服务端心跳统一下发剩余秒数，
    // 本地不去猜他们的时钟（猜出来的数字和别人的设备不一致，比不显示更糟）
    if (!d.isMyTurn || this.busy) { this.stopClock(); return; }
    if (this.backgrounded || this.clockEnd || this.clockChoosing) return;
    // 使用截止时间计算余量，避免渲染或计时器延迟累积误差。
    const end = this.clockEnd = Date.now() + (this.clockRest == null ? (d.autoPlaying ? 2000 : d.clockLimit*1000) : this.clockRest);
    this.clockRest = null;
    const tick = () => {
      if (this.clockEnd !== end || this.dead || this.backgrounded) return;
      const ms = end - Date.now();
      const left = Math.max(0,Math.ceil(ms/1000));
      // ⚠️ 必须比 this.data.clockLeft 而不是闭包里的 d.clockLeft：d 是起表时的快照，
      // 用它比会一直拿到旧值，徽标上的秒数会滞后一秒（实测显示 30 而实际已过 1 秒）。
      // ⚠️ 徽标为空也要补：起表那一刻 left 恰好等于 clockLeft，条件不成立就跳过，
      // 徽标会空上整整一秒（实测：起表后第一秒 turnClock 是 undefined）。
      // ⚠️ this.game 可能还没建好（联机开局前 / 只调了计时器的场景），此时没有座位可取。
      const badge = this.game
        ? this.buildTurnClock(E.currentSeat(this.game), this.data.isMyTurn, left)
        : null;
      if (left !== this.data.clockLeft || (badge && (!this.data.turnClock || this.data.turnClock.text !== badge.text))) {
        this.setData(badge ? { clockLeft: left, turnClock: badge } : { clockLeft: left });
      }
      if (badge && badge.live && !this.data.autoPlaying && left > 0 && left <= 10) {
        // 心跳校时、前后台切换都会重启 tick，同一步只提示更紧迫的档位。
        const step = this.data.online ? this.replayed : this.placementStep();
        const tier = left <= 3 ? 3 : left <= 5 ? 5 : 10;
        if (step !== this.clockBuzzStep || tier < this.clockBuzzTier || this.clockBuzzTier == null) {
          this.clockBuzzStep = step;
          this.clockBuzzTier = tier;
          this.buzz(tier === 3 ? 'heavy' : tier === 5 ? 'medium' : 'light');
        }
      }
      if (left) this.clockTimer = setTimeout(tick,ms-(left-1)*1000);
      else this.clockExpired();
    };
    tick();
  },
  onShow() {
    this.backgrounded = false;
    this.syncClock();
    if (!this.dead && this.net && this.game.phase !== E.PHASE.GAME_OVER) this.net.start();
    if (!this.audio) this.audio = require('../../utils/port-audio').create();
    this.audio.show(store.getSettings());
  },
  onHide() {
    this.closePlayer();
    this.backgrounded = true;
    if (this.clockEnd && this.data.clockLeft > 0) {
      const rest = Math.max(0,this.clockEnd-Date.now());
      this.stopClock();
      this.clockRest = rest;
    }
    if (this.audio) this.audio.hide();
    if (this.net) this.net.stop();
  },
  retrySync() {
    if (this.net && !this.dead && !this.backgrounded && this.data.onlineState === 'offline') {
      this.net.stop();
      this.net.start();
    }
  },
  onUnload() {
    clearTimeout(this.hintTimer);
    this.stopClock();
    if (this.audio) this.audio.destroy();
    this.dead = true;
    this.clearTimers();
    // 联机：停掉轮询，否则页面退出后还在后台拉日志
    if (this.net) this.net.stop();
  },

  /**
   * 牌桌的可用高度（px）：窗口高度减去顶栏与底部三栏。
   *
   * 牌桌是 flex:1，高度由布局决定，JS 拿不到实际值，所以按各栏的 rpx
   * 高度推算（与 WXSS 保持一致），用于算地图的缩放系数。
   *
   * ⚠️ 底部这段**已经包含安全区**：.minebar 是固定 84rpx 高、
   * safe-bottom 是它的下内边距，不再额外加 safeB。
   * （原先是资产区 190rpx，改成 84rpx 摘要条后牌桌多出约 55px，
   * 必须在同一处改，否则地图缩放系数按旧高度算、船会沉到牌桌外。）
   *
   * @param {object} sys 系统信息
   * @param {number} hudTop 顶部 HUD 的上内边距（px）
   * @param {number} [groups] 当前选项组数量（0–2），每组多占 59.5rpx
   */
  boardHeight(sys, hudTop, groups) {
    const width = sys.windowWidth || 375;
    const height = sys.windowHeight || 812;
    const rpx = width / 750;
    const safeB = sys.safeBottom || 0;
    // 顶栏：hudTop + 内容区 154rpx（阶段卡/行情条约 90rpx + 玩家条约 64rpx）
    // 底部：操作栏 78rpx + 播报条 36rpx + 资产摘要条 84rpx + 安全区
    //   ⚠️ 资产摘要条改成「84rpx + 安全区」显式高度后，安全区必须在这里加回来：
    //   原资产区 190rpx 是 height 含 padding 的口径（190 已含安全区），
    //   现在 WXSS 写的是 calc(84rpx + var(--safe-bottom))，模型不加就对不上，
    //   地图会按「少 30px」的牌桌去缩放，0 格船尾被裁。
    // ⚠️ hudTop 必须由调用方传入，不能读 this.data.hudTop ——
    // 调用发生在同一个 setData 里，此时 data 还没更新，读到的是 0。
    const topH = (hudTop || 0) + 154 * rpx;
    const actionH = (L.ACTION.baseRpx + L.ACTION.perGroupRpx * (groups || 0)) * rpx;
    const bottomH = actionH + 36 * rpx + 84 * rpx + safeB;
    // 矮屏（≤760px）媒体查询给牌桌保底 400px，整页改为可纵向滚动
    const minH = height <= 760 ? 400 : 200;
    return Math.max(minH, height - topH - bottomH);
  },

  /**
   * 算地图缩放系数所需的 boardStyle 字符串。
   *
   * 牌桌高度只取决于窗口与上下栏高度；选项组已迁进操作弹窗，
   * groups 恒为 0，但保留参数以便以后加回底栏选项时仍能自动重算。
   *
   * @param {number} groups 当前选项组数量
   */
  boardStyleFor(groups) {
    const app = getApp();
    const sys = app.getSystem();
    const hudTop = this.data.hudTop || this.computeHudTop(sys);
    const boardW = sys.windowWidth || 375;
    const boardH = this.boardHeight(sys, hudTop, groups);
    return L.cssVarString(boardW, boardH);
  },

  /**
   * 顶部 HUD 的起始高度（px）。
   *
   * 右上角的微信胶囊按钮是系统画的，不受页面控制。货物价格轨在它正下方时
   * 会被遮住一截（真机截图确认过）。这里取「状态栏高度」与「胶囊底边 + 6px」
   * 的较大者，让整条 HUD 落在胶囊下方的安全区里 —— 比「只给右侧留间距」
   * 更稳：后者在窄屏上会把 4 张货物卡挤到没法看。
   *
   * 拿不到胶囊信息时（个别环境、或开发工具未开启胶囊）退回状态栏高度。
   */
  computeHudTop(sys) {
    const statusH = sys.statusBarHeight || 0;
    if (typeof wx === 'undefined' || typeof wx.getMenuButtonBoundingClientRect !== 'function') {
      return statusH;
    }
    try {
      const rect = wx.getMenuButtonBoundingClientRect();
      if (!rect || !rect.bottom) return statusH;
      return Math.max(statusH, Math.ceil(rect.bottom + 6));
    } catch (e) {
      return statusH;
    }
  },

  // -------------------------------------------------------------------------
  // 定时器（统一管理，避免多个动画步骤互相覆盖句柄）
  // -------------------------------------------------------------------------

  /** 延时执行；页面卸载时能一并清掉 */
  later(fn, ms) {
    const id = setTimeout(() => {
      this.timers = this.timers.filter((x) => x !== id);
      if (this.dead) return;
      fn();
    }, ms);
    this.timers.push(id);
    return id;
  },

  clearTimers() {
    (this.timers || []).forEach((id) => clearTimeout(id));
    this.timers = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  },

  /** 轻震反馈：玩家有实质操作时调用 */
  buzz(kind) {
    if (!this.vibrateOn) return;
    try {
      wx.vibrateShort({ type: kind === 'heavy' || kind === 'medium' ? kind : 'light', fail() {} });
    } catch (e) {
      this.vibrateOn = false;
    }
  },

  // -------------------------------------------------------------------------
  // 显示层（动画期间覆盖引擎状态）
  // -------------------------------------------------------------------------

  /** 把显示层对齐到引擎当前状态 */
  resetDisp() {
    const vs = this.game.vs;
    this.disp = {
      shipPos: [0, 1, 2].map((i) => (vs.ships[i] ? vs.ships[i].pos : 0)),
      dice: vs.dice ? vs.dice.slice() : [null, null, null],
      rolling: false,
      rollTicker: 0,
      // 牌桌中下部的 3D 骰子特效层：只在掷骰动画期间为 true
      diceStage: false,
      hop: [false, false, false],
      wake: [false, false, false],
      shake: [false, false, false],
      bump: [false, false, false],
      tilt: [false, false, false],
      newSlots: {},
      floats: [],
      ripples: [],
      banner: null,
      // 玩家操作的大屏播报（谁做了什么），由时间轴写入
      announce: null,
      // 轮到某位玩家时的过场提示
      turnCue: null,
      seatFlash: {},
      cashFlash: false,
      priceFlash: {},
      seq: 0
    };
  },

  // -------------------------------------------------------------------------
  // 渲染
  // -------------------------------------------------------------------------

  /**
   * 当前应高亮的航道号（-1 表示都不高亮）。
   *
   * 放置阶段：我在面板里选了哪条船就高亮哪条，没选时高亮第一条还有空位的船
   * —— 帮玩家把注意力落到「这艘船还能放人」上。
   * 领航员阶段：我在面板里选中的那条。
   */
  activeLane() {
    const g = this.game;
    if (g.phase === E.PHASE.PLACE && this.data.isMyTurn) {
      const picked = this.data.choicePick.lane;
      if (picked !== undefined && picked !== null && picked !== '') return Number(picked);
      const lanes = g.vs.ships;
      for (let i = 0; i < lanes.length; i++) {
        if (E.cheapestFreeSlot(R.GOODS[lanes[i].goods].slots, lanes[i].crew) >= 0) return i;
      }
      return -1;
    }
    if (g.phase === E.PHASE.PILOT && this.data.isMyTurn) {
      const picked = this.data.choicePick.pilotLane;
      if (picked !== undefined && picked !== null && picked !== '') return Number(picked);
    }
    return -1;
  },

  /**
   * 左上角阶段卡与轮次过场里的倒计时徽标。
   *
   * 模板早就引用了 turnClock，但这里一直没赋值 —— 结果阶段卡副标题行空着，
   * 过场里也不显示还剩几秒，倒计时只藏在底栏那行 36rpx 的小字里。
   *
   * 三种口径（模板按 cls / live 区分）：
   *   · 轮到我且没在播动画：逐秒跳的数字，最后 10 秒转红（live + is-urgent）
   *   · 别人的回合 / 动画播放中：只写规则本身（「30 秒/步」），不跳秒 ——
   *     联机时别人的时钟由服务端心跳下发，本地不去猜
   *   · 不限时 / 结算 / 终局：不显示（text 为空，模板直接不渲染）
   *
   * @param {number} turnSeat 当前该谁操作（-1 = 没有）
   * @param {boolean} isMyTurn 是否轮到我
   * @param {number} [leftOverride] 剩余秒数。计时器里必须显式传：
   *        setData 还没生效时 this.data.clockLeft 还是旧值，读它会让徽标滞后一秒
   * @returns {{text:string, cls:string, live:boolean}}
   */
  buildTurnClock(turnSeat, isMyTurn, leftOverride, meAuto = this.data.meAuto) {
    const d = this.data;
    const g = this.game;
    const none = { text: '', cls: '', live: false };
    // 结算与终局没有「轮次」，不该挂着倒计时
    if (g.phase === E.PHASE.PRICE_UP || g.phase === E.PHASE.GAME_OVER) return none;
    // 不限时：连规则文案都不必占位置
    if (!d.clockLimit) return none;
    // 联机被托管：AI 代打，没有「我的倒计时」
    if (d.online && meAuto) return none;
    if (turnSeat < 0) return none;

    // 我的回合：播动画/播报期间时钟是停的（syncClock 遇到 busy 会 stopClock），
    // 这时显示逐秒数字会误导 —— 改用规则文案，等动画放完再跳秒。
    const live = isMyTurn && !this.busy;
    if (live) {
      const src = leftOverride === undefined ? d.clockLeft : leftOverride;
      const left = Math.max(0, src | 0);
      return {
        text: `剩 ${left} 秒`,
        cls: left <= 10 ? 'is-urgent' : '',
        live: true
      };
    }
    return {
      text: d.online ? (d.turnLimitText || `${d.clockLimit} 秒/步`) : `${d.clockLimit} 秒/步`,
      cls: 'is-idle',
      live: false
    };
  },

  render() {
    if (this.dead) return;
    const g = this.game;
    const me = this.me;
    const turnSeat = E.currentSeat(g);
    const isMyTurn = turnSeat === me && g.phase !== E.PHASE.PRICE_UP && g.phase !== E.PHASE.GAME_OVER;
    const placing = isMyTurn && g.phase === E.PHASE.PLACE;
    const finished = g.phase === E.PHASE.GAME_OVER || g.phase === E.PHASE.PRICE_UP;

    const ctx = {
      game: g,
      // ⚠️ 视角按我的座位给：引擎只暴露 me 的股票明细，别人的只有张数与抵押数
      view: E.viewOf(g, me),
      disp: this.disp,
      me,
      turnSeat,
      isMyTurn,
      placing,
      finished,
      // 当前高亮的航道：轮到我放置时，选中的那条（金色描边）
      activeLane: this.activeLane(),
      showEV: this.data.showEV,
      // 玩家对战不显示预估收益与到港概率
      hideEV: !!this.data.online,
      hideOdds: !!this.data.online,
      // 各座位头像：人机局只有自己那席（上面 avatars 的 0 号），联机时是 seat → 头像地址
      avatars: this.data.avatars || {},
      avatarBroken: this.avatarBroken || {},
      settleHidden: this.playingEvents || this.data.settleHidden,
      voyageBook: this.voyageBook,
      rankingHidden: this.playingEvents || this.data.rankingHidden
    };

    const patch = {
      voyage: g.voyage,
      finished,
      phaseName: P.PHASE_NAMES[g.phase] || g.phase,
      phaseGroup: P.PHASE_GROUP[g.phase] || '',
      turnSeat,
      turnName: turnSeat >= 0 ? g.players[turnSeat].name : '',
      isMyTurn,
      busy: !!this.busy,
      canSkip: !!this.playingEvents,
      bidBubble: this.disp.bidBubble || null,
      incoming: this.disp.incoming || '',
      flight: this.disp.flight || null,
      latest: ctx.view.log.length ? ctx.view.log[ctx.view.log.length - 1].text : '',
      ...this.logFields(ctx.view.log, this.data.showLog && this.data.logVoyage),
      // 左上角阶段卡 + 轮次过场里的倒计时徽标
      turnClock: this.buildTurnClock(turnSeat, isMyTurn)
    };

    Object.assign(patch, V.buildBoard(ctx));
    if (patch.ranking) {
      patch.ranking = patch.ranking.map(r => r.isMe ? r : {
        seat: r.seat, rank: r.rank, name: r.name, color: r.color, wealth: r.wealth, isMe: false
      });
    }
    const result = patch.ranking && patch.ranking.find(r => r.isMe);
    patch.myResult = result ? {
      rank: result.rank, wealth: result.wealth,
      margin: Ledger.margin(patch.ranking, result),
      tied: patch.ranking.some(r => !r.isMe && r.rank === result.rank)
    } : null;
    Object.assign(patch, V.buildMine(ctx));
    patch.myAssets = Ledger.assets(g, me);
    patch.myShares.forEach(s => { s.marketPrice = g.prices[s.goods]; });
    Object.assign(patch, P.buildPanel(this.data, ctx));
    if (!placing || this.busy || (this.data.placement && this.data.placement.step !== this.placementStep())) {
      patch.placement = null;
    }
    if (this.busy && this.data.cameraStyle) this.resetCamera();
    patch.pilotTargets = [];
    if (!this.busy && isMyTurn && g.phase === E.PHASE.PILOT) {
      const lane = ctx.activeLane;
      const ship = g.vs.ships[lane];
      const draft = this.data.pilotMoves || [];
      if (ship) {
        for (const delta of [-2,-1,1,2]) {
          const moves = this.pilotDraft(lane, delta, patch.pilotMax);
          const selected = draft.some(m => m.lane === lane && m.delta === delta);
          if (!selected && !E.validate(g,{type:'PILOT_MOVE',seat:me,moves}).ok) continue;
          const pos = ship.pos + delta;
          patch.pilotTargets.push({lane,delta,selected,x:L.laneCenterX(lane),
            y:pos > 13 ? L.cellY(13,'center') - (pos-13)*3.1 : L.cellY(pos,'center'),
            label:(delta>0?'+':'')+delta+'→'+(pos>13?'进港':pos)});
        }
      }
    }

    // 选项组数量变了 → 牌桌高度变了 → 地图缩放系数要重算，否则 0 格船尾会被裁
    // （选项组已迁进操作弹窗，底栏高度恒定为 0 组，这里保留以便后续扩展）
    const groups = (patch.choiceGroups || []).length;
    if (groups !== this.lastGroups) {
      this.lastGroups = groups;
      patch.boardStyle = this.boardStyleFor(groups);
    }

    // —— 悬浮操作弹窗：只有「轮到我 + 本阶段是局部决策 + 没在播动画」才呈现 ——
    // 关掉后（玩家手动收起）不自动重弹，直到换阶段 / 换回合 / 点底栏重新打开；
    // 别人回合、结算、终局一律不弹，避免挡住大屏播报与过场。
    const sheetNow = !!patch.sheet && isMyTurn && !this.busy &&
      g.phase !== E.PHASE.PRICE_UP && g.phase !== E.PHASE.GAME_OVER;
    patch.sheetType = patch.sheet ? (patch.panelType || '') : '';
    const previousSheet = this.sheetKey;
    if (sheetNow) {
      const key = `${g.voyage}:${g.phase}:${me}:${g.vs.stepIndex}:${g.vs.auction ? g.vs.auction.currentBid : 0}:${g.vs.auction ? g.vs.auction.highBidder : -1}`;
      if (this.sheetKey !== key) {
        this.sheetKey = key;
        this.sheetDismissed = false;
      }
      patch.opsOpen = !this.sheetDismissed;
    } else {
      this.sheetKey = null;
      this.sheetDismissed = false;
      patch.opsOpen = false;
    }
    // 动画播放中 / 结算层弹出时，操作弹窗要让位（不然两层弹窗叠在一起）
    if (this.playingEvents || patch.settle || patch.ranking) patch.opsOpen = false;
    // 同一步刷新时保留辅助面板；新决策和结算优先，不改玩家主动收起的状态。
    if (this.data.showAssets || this.data.showLog || this.data.showLoan || this.data.showMore) {
      if (patch.settle || patch.ranking || (patch.opsOpen && previousSheet !== this.sheetKey)) {
        Object.assign(patch, { showAssets: false, showLog: false, showLoan: false, showMore: false });
      } else patch.opsOpen = false;
    }

    if (patch.boardStyle) this.setData(patch, () => this.fitBoard());
    else this.setData(patch);
    if (this.data.clockLimit) this.syncClock();
    if (this.guided) require('./guide').teach(this,false);
  },

  openRules() { require('./guide').teach(this,true); },

  onReady() { this.fitBoard(); },
  onResize() {
    this.resetCamera();
    const sys = wx.getWindowInfo ? wx.getWindowInfo() : getApp().getSystem();
    const safeBottom = sys.safeArea && sys.screenHeight ? Math.max(0, sys.screenHeight - sys.safeArea.bottom) : this.data.safeBottom;
    this.setData({ hudTop: this.computeHudTop(sys), safeBottom }, () => this.fitBoard());
  },
  fitBoard() {
    if (this.dead || !this.data.ready || !wx.createSelectorQuery) return;
    const ticket = this.fitTicket = (this.fitTicket || 0) + 1;
    wx.createSelectorQuery().in(this).select('.board').boundingClientRect(rect => {
      if (this.dead || ticket !== this.fitTicket || !rect || !rect.width || rect.height < 20) return;
      this.boardRect = rect;
      const boardStyle = L.cssVarString(rect.width, rect.height);
      if (this.data.boardStyle !== boardStyle) this.setData({ boardStyle });
    }).exec();
  },

  // -------------------------------------------------------------------------
  // 流程驱动
  // -------------------------------------------------------------------------

  pump() {
    if (this.dead) return;
    // 联机：状态完全由房间日志决定，本地不驱动流程
    if (this.data.online) {
      this.render();
      if (this.game.phase === E.PHASE.GAME_OVER) this.onGameOver();
      return;
    }
    const g = this.game;
    this.render();
    if (g.phase === E.PHASE.GAME_OVER) {
      this.onGameOver();
      return;
    }
    if (g.phase === E.PHASE.PRICE_UP) {
      if (this.autoNext) {
        this.timer = setTimeout(() => this.onNextVoyage(), 900);
      }
      return;
    }
    const seat = E.currentSeat(g);
    if (seat !== this.me) {
      const run = () => this.runAI(seat);
      this._lastAI = run;
      this.timer = setTimeout(run, this.aiDelay);
    }
  },

  runAI(seat) {
    if (this.dead) return;
    const g = this.game;
    if (E.currentSeat(g) !== seat) {
      this.pump();
      return;
    }
    const act = AI.decide(g, seat, this.levels[seat], this.rng);
    if (!act) {
      this.pump();
      return;
    }
    this.commit(act);
  },

  /**
   * 提交动作。
   *
   * 人机对战：本地直接应用，再播动画。
   * 联机：**先写房间日志，再立刻拉取重放** —— 本地不抢先应用，
   * 否则两个客户端同时提交时会各自算出不同的状态，牌局就分叉了。
   * 序号由服务端串行分配，所有端按同一顺序重放。
   */
  checkpoint(step) {
    if (!this.practiceLog || this.dead) return;
    if (step !== undefined) this.practiceLog.steps.push(step);
    const ok = require('../../utils/resume').save(this.practiceLog,this.game);
    if (!ok && !this.saveFailed) wx.showToast({title:'存档失败，请检查空间',icon:'none'});
    this.saveFailed = !ok;
  },
  commit(act, delegated = false) {
    if (this.data.online) return this.commitOnline(act);
    const manual = this.data.clockLimit && !delegated && E.currentSeat(this.game) === this.me;

    const phaseBefore = this.game.phase;
    const res = Ledger.apply(this, act);
    if (!res.ok) {
      this.showRuleHint(res.reason || '这一步不合法');
      this.buzz('heavy');
      this.pump();
      return false;
    }

    if (this.guided && act.type !== 'MORTGAGE' && res.events.some(e => e.type === 'MORTGAGE' && e.seat === this.me)) this.guideLoan = true;
    if (this.practiceLog) this.checkpoint(act);
    if (manual) {
      this.misses = 0;
      if (this.data.autoPlaying) this.setData({autoPlaying:false,clockMode:0});
    }
    if (this.data.clockLimit) this.stopClock();
    // 动作生效后清掉上一阶段的选择，避免选项「带过去」
    this.setData({
      cargoPick: [],
      pilotMoves: [],
      choicePick: {},
      starts: this.game.phase === E.PHASE.HM_PLACE_SHIPS ? this.data.starts : [3, 3, 3]
    });

    if (!this.animOn) this.quickSound(res.events);
    // 关闭动画后只保留关键横幅；普通动作直接交回流程。
    if (!this.animOn || !(res.events || []).some(ev => !TL.PRIVATE_TYPES.includes(ev.type))) {
      this.resetDisp();
      // ⚠️ 播完必须补上「过场 + pump」。playAnnounce 不传 done 时播完什么都不做，
      // 以前这里直接 return —— 动画一关，每一步操作播报完就没人推进牌局了
      // （实测：提交后引擎座位已换，但没排 AI 定时器，牌局直接卡死）。
      // ⚠️ 也必须 return true：clockExpired 用 `!this.commit(...)` 判断代走是否成功，
      // 返回 undefined 会被当成失败，白白触发「取消托管」。
      if (TL.willAnnounce(res.events)) {
        this.playAnnounce(res.events, () => {
          if (this.dead) return;
          this.showTurnCue();
          this.pump();
        });
        return true;
      }
      this.showTurnCue();
      this.pump();
      return true;
    }
    this.playEvents(res.events, phaseBefore);
    return true;
  },

  /**
   * 联机提交：写房间日志 → 立刻拉取 → 重放。
   *
   * ⚠️ 不在本地直接 apply：序号由服务端串行分配，本地抢先应用会让两个
   * 客户端算出不同状态。提交成功后也只走「拉日志 → 重放」这一条路径，
   * 与别的客户端完全一致。
   */
  commitOnline(act) {
    // 先本地校验一遍：不合法的动作不必写库
    const v = E.validate(this.game, act);
    if (!v.ok) {
      this.showRuleHint(v.reason || '这一步不合法');
      this.buzz('heavy');
      return false;
    }
    if (!this.net) return false;

    if (this.busy || this.data.onlineState !== 'synced') return false;
    this.busy = true;
    this.setData({ busy: true });
    this.net.submit(act.seat, act).then((res) => {
      if (this.dead) return;
      if (!res.ok) {
        this.busy = false;
        this.setData({ busy: false });
        wx.showToast({ title: res.reason || '提交失败', icon: 'none', duration: 1800 });
        this.buzz('heavy');
        return;
      }
      // 清掉上一阶段的选择，避免选项「带过去」
      this.setData({
        cargoPick: [],
        pilotMoves: [],
        choicePick: {},
        starts: this.game.phase === E.PHASE.HM_PLACE_SHIPS ? this.data.starts : [3, 3, 3]
      });
      // 立刻拉一次，界面不用等下一个轮询周期
      this.net.refresh().then(() => {
        if (this.dead || this.playingEvents) return;
        this.busy = false;
        this.setData({ busy: false });
        this.render();
      });
    });
    return true;
  },

  /**
   * 联机时推进「不需要本人操作」的席位。
   *
   * 两类席位走同一条路径：
   *   · AI 补位（座位号 ≥ 真人数量）—— 没有对应真人
   *   · 主动托管的真人座位 —— 操作权已交给 AI，座位本身仍是真人
   * 任何成员都可以替它们落子；服务端按 seq 串行化，先到先得，
   * 其余端重放同一条日志。这样房主掉线也不会让牌局卡在 AI 回合上。
   */
  driveOnlineAI() {
    if (this.dead || !this.data.online || !this.net) return;
    const g = this.game;
    if (g.phase === E.PHASE.GAME_OVER || g.phase === E.PHASE.PRICE_UP) return;
    const seat = E.currentSeat(g);
    if (seat < 0) return;
    const isBot = !RC.isHuman(this, seat);
    const isAuto = !isBot && !!(this.autoSeats && this.autoSeats[seat]);
    // 真人且未托管：等他自己操作
    if (!isBot && !isAuto) return;
    const act = AI.decide(g, seat, this.levels[seat], this.rng);
    if (!act) return;
    const version = this.replayed;
    // 只提交当前版本的决策
    this.later(() => {
      if (this.dead || this.replayed !== version || E.currentSeat(this.game) !== seat) return;
      this.net.submit(seat, act).then(async () => {
        await this.net.refresh();
        if (!this.dead && this.replayed === version) this.later(() => { if (this.replayed === version) this.driveOnlineAI(); }, 4000);
      });
    }, this.aiDelay);
  },

  // -------------------------------------------------------------------------
  // 动画播放
  // -------------------------------------------------------------------------

  /** 在牌桌某处冒一条飘字（供手动调用，动画时间轴内部直接改 disp） */
  pushFloat(x, y, text, cls) {
    const d = this.disp;
    d.seq += 1;
    const id = d.seq;
    d.floats = d.floats.concat([{ id, x, y, text, cls: cls || 'gain' }]);
    this.render();
    this.later(() => {
      d.floats = d.floats.filter((f) => f.id !== id);
      this.render();
    }, TL.T.float);
  },

  /**
   * 轮到某位玩家时的过场提示。
   *
   * 只在「回合归属真的换了」或「阶段换了」时打，同一个人连续做几件事
   * （港务长买股 → 装货 → 摆船）不会连放三遍。
   *
   * @returns {boolean} 是否真的放了过场
   */
  showTurnCue() {
    const g = this.game;
    if (!g || this.dead) return false;
    const seat = E.currentSeat(g);
    if (seat < 0 || g.phase === E.PHASE.PRICE_UP || g.phase === E.PHASE.GAME_OVER) {
      this.turnKey = null;
      return false;
    }
    const key = `${g.voyage}:${g.phase}:${seat}`;
    if (this.turnKey === key) return false;
    this.turnKey = key;

    if (seat !== this.me) {
      this.disp.turnCue = null;
      return false;
    }
    const d = this.disp;
    d.seq += 1;
    d.turnCue = {
      key: d.seq,
      who: g.players[seat].name,
      what: P.PHASE_NAMES[g.phase] || '',
      mine: true
    };
    this.render();
    const key2 = d.seq;
    this.later(() => {
      if (this.dead) return;
      if (d.turnCue && d.turnCue.key === key2) {
        d.turnCue = null;
        this.render();
      }
    }, TL.T.turnCue / (this.playRate || 1));
    this.buzz('heavy');
    return true;
  },

  /**
   * 把引擎事件排成时间轴播放。播放期间 this.busy = true，锁住输入。
   * 播完后把显示层对齐引擎状态，再交给 pump() 继续。
   */
  quickSound(events) {
    if (!this.audio) return;
    const cues = require('../../utils/port-audio').cues;
    const event = (events || []).find(e => !TL.PRIVATE_TYPES.includes(e.type) && cues[e.type]);
    if (event) this.audio.cue(event.type);
  },

  launchMeeple(seat, duration) {
    const d = this.disp;
    const end = Date.now() + duration;
    const query = wx.createSelectorQuery().in(this);
    let from;
    query.select(`#player-${seat} .seat__lamp`).boundingClientRect(rect => { from = rect; });
    query.select('.incoming-piece').boundingClientRect(to => {
      const remaining = end - Date.now();
      if (this.dead || this.disp !== d || !d.incoming || remaining <= 0 || !from || !to) return;
      const x = from.left + from.width / 2;
      const y = from.top + from.height / 2;
      d.flight = { src: V.meepleSrc(seat), x, y, duration: remaining,
        dx: to.left + to.width / 2 - x, dy: to.top + to.height / 2 - y };
      this.setData({ flight: d.flight });
    });
    query.exec();
  },

  playEvents(events, phaseBefore) {
    const d = this.disp;
    const plan = TL.buildTimeline({
      rate: this.playRate,
      launch: !this.data.reducedMotion && wx.createSelectorQuery ? (seat, ms) => this.launchMeeple(seat, ms) : null,
      cues: require('../../utils/port-audio').cues,
      cue: type => { if (this.audio) this.audio.cue(type); },
      events,
      disp: d,
      me: this.me,
      game: this.game,
      phaseBefore: phaseBefore === undefined ? this.game.phase : phaseBefore,
      phaseAfter: this.game.phase,
      voyage: this.game.voyage
    });

    this.playingEvents = true;
    this.busy = true;
    this.render();

    const handles = [];
    const finish = () => {
      if (this.finishAnimation !== finish) return;
      this.finishAnimation = null;
      handles.forEach(id => clearTimeout(id));
      this.timers = this.timers.filter(id => !handles.includes(id));
      this.playingEvents = false;
      this.busy = false;
      this.resetDisp();
      if (this.data.online) return this.applyRemote([]);
      this.showTurnCue();
      this.pump();
    };
    this.finishAnimation = finish;
    plan.steps.forEach((s) => {
      handles.push(this.later(() => {
        if (this.finishAnimation !== finish) return;
        plan.clearSeats();
        s.fn();
        this.render();
      }, s.t / (this.playRate || 1)));
    });
    handles.push(this.later(finish, plan.total / (this.playRate || 1)));
  },

  skipAnimation() {
    if (this.finishAnimation && !this.dead) this.finishAnimation();
  },

  /**
   * 精简播放关键横幅，结束或跳过均只交还一次流程。
   *
   * @param {object[]} events 引擎事件
   * @param {function} [done] 播完后的回调（省略则什么都不做）
   */
  playAnnounce(events, done) {
    if (this.dead) return;
    const plan = TL.buildAnnounceTimeline({ events, disp: this.disp, game: this.game, me: this.me });
    if (!plan.steps.length) {
      if (done) done();
      return;
    }
    this.playingEvents = true;
    this.busy = true;
    this.render();

    const handles = [];
    const finish = () => {
      if (this.finishAnimation !== finish) return;
      this.finishAnimation = null;
      handles.forEach(id => clearTimeout(id));
      this.timers = this.timers.filter(id => !handles.includes(id));
      this.playingEvents = false;
      this.busy = false;
      this.resetDisp();
      if (done) done();
    };
    this.finishAnimation = finish;
    plan.steps.forEach((s) => {
      handles.push(this.later(() => {
        if (this.finishAnimation !== finish) return;
        s.fn();
        this.render();
      }, s.t / (this.playRate || 1)));
    });
    handles.push(this.later(finish, plan.total / (this.playRate || 1)));
  },

  // -------------------------------------------------------------------------
  // 玩家操作：选项 / 主次按钮 / 牌桌点位
  // -------------------------------------------------------------------------

  onChoice(e) {
    if (this.busy) return;
    const ds = e.currentTarget.dataset;
    const k = ds.k;
    const v = ds.v;
    const pick = Object.assign({}, this.data.choicePick);

    if (k === 'bid' || k === 'bidStep') {
      const bid = this.data.bidDraft;
      if (!bid || !this.data.isMyTurn || this.game.phase !== E.PHASE.AUCTION ||
          bid.high !== this.game.vs.auction.currentBid) return;
      const delta = k === 'bidStep' ? bid.delta + Number(v) : Number(v);
      if (!E.validate(this.game, { type: 'BID', seat: this.me, amount: bid.high + delta }).ok) return;
      pick.bid = delta;
      this.setData({ choicePick: pick });
      this.render();
      return;
    }
    if (k === 'share' && !E.validate(this.game, { type: 'BUY_SHARE', seat: this.me, goods: v }).ok) return;

    if (k === 'cargo') {
      // 装货是多选，最多 3 种
      let list = (this.data.cargoPick || []).slice();
      const i = list.indexOf(v);
      if (i >= 0) list.splice(i, 1);
      else if (list.length < 3) list.push(v);
      else {
        this.showRuleHint('最多选 3 种，先取消一种');
        this.buzz('heavy');
        return;
      }
      this.setData({ cargoPick: list });
      this.render();
      return;
    }

    if (k === 'delta') {
      // 摆船：改当前选中的那条航线
      const lane = P.picked(this.data, 'lane', 0);
      const starts = (this.data.starts || [3, 3, 3]).slice();
      const next = starts[lane] + parseInt(v, 10);
      if (next < R.SHIP.startMin || next > R.SHIP.startMax) {
        this.showRuleHint(`起点只能在 ${R.SHIP.startMin}–${R.SHIP.startMax}`);
        this.buzz('heavy');
        return;
      }
      starts[lane] = next;
      this.setData({ starts, startsSum: starts.reduce((a, b) => a + b, 0) });
      this.render();
      return;
    }

    if (k === 'pilotDelta') {
      // 领航员：给当前选中的航线加位移
      const laneStr = pick.pilotLane;
      if (laneStr === undefined) {
        this.showRuleHint('先选一艘船');
        this.buzz('heavy');
        return;
      }
      const lane = parseInt(laneStr, 10);
      const dv = parseInt(v, 10);
      const max = this.data.pilotMax || 1;
      if (!this.data.isMyTurn || this.game.phase !== E.PHASE.PILOT) return;
      const moves = this.pilotDraft(lane,dv,max);
      const legal = moves.length ? E.validate(this.game,{type:'PILOT_MOVE',seat:this.me,moves}) : {ok:true};
      if (!legal.ok) {
        this.showRuleHint(legal.reason);
        this.buzz('heavy');
        return;
      }
      this.setData({ pilotMoves: moves });
      this.render();
      return;
    }

    // 单艘满船时可直接点帮众，同时选中对应航线。
    if (/^eject\d+$/.test(k)) pick.board = k.slice(5);
    pick[k] = v;
    this.setData({ choicePick: pick });
    this.render();
  },

  onPrimary() {
    if (this.busy) return;
    const a = this.data.primary.action;
    if (!a || this.data.primary.disabled) {
      this.buzz('heavy');
      return;
    }
    this.buzz('light');
    this.runAction(a);
  },

  onSecondary() {
    if (this.busy) return;
    const s = this.data.secondary;
    if (!s || !s.action) return;
    this.buzz('light');
    this.runAction(s.action);
  },

  runAction(a) {
    const g = this.game;
    const vs = g.vs;
    switch (a) {
      case 'bid': {
        const bid = this.data.bidDraft;
        if (!bid || this.data.primary.disabled || bid.high !== vs.auction.currentBid) return;
        const amount = bid.amount;
        return this.commit({ type: 'BID', seat: this.me, amount });
      }
      case 'passAuction':
        return this.commit({ type: 'PASS_AUCTION', seat: this.me });
      case 'buyShare':
        return this.commit({ type: 'BUY_SHARE', seat: this.me, goods: String(P.picked(this.data, 'share', '')) });
      case 'skipShare':
        return this.commit({ type: 'SKIP_SHARE', seat: this.me });
      case 'confirmCargo':
        return this.commit({ type: 'LOAD_CARGO', seat: this.me, goods: (this.data.cargoPick || []).slice() });
      case 'confirmStarts':
        return this.commit({ type: 'PLACE_SHIPS', seat: this.me, starts: (this.data.starts || [3, 3, 3]).slice() });
      case 'passPlace':
        return this.commit({ type: 'PASS_PLACE', seat: this.me });
      case 'roll':
        return this.commit({ type: 'ROLL', seat: this.me });
      case 'pirateBoard': {
        // 船满时走官方变体：面板会给出 boardEject（航线 + 要挤掉的舱位）
        const eject = this.data.boardEject;
        if (eject && eject.victimSlot !== undefined && eject.victimSlot !== null) {
          return this.commit({
            type: 'PIRATE_BOARD',
            seat: this.me,
            lane: eject.lane,
            victimSlot: eject.victimSlot
          });
        }
        return this.commit({ type: 'PIRATE_BOARD', seat: this.me, lane: P.picked(this.data, 'board', 0) });
      }
      case 'pirateSkip':
        return this.commit({ type: 'PIRATE_SKIP', seat: this.me });
      case 'plunderDecide':
        return this.commit({
          type: 'PIRATE_DECIDE',
          seat: this.me,
          toHarbor: String(P.picked(this.data, 'dest', 'harbor')) === 'harbor'
        });
      case 'pilotConfirm':
        return this.commit({ type: 'PILOT_MOVE', seat: this.me, moves: (this.data.pilotMoves || []).slice() });
      case 'pilotSkip':
        return this.commit({ type: 'PILOT_SKIP', seat: this.me });
      case 'nextVoyage':
        return this.onNextVoyage();
      case 'backLobby':
        return this.onBackLobby();
      default:
        return undefined;
    }
  },

  pilotDraft(lane, delta, max) {
    const moves = this.data.pilotMoves.slice();
    const i = moves.findIndex(m => m.lane === lane);
    if (i >= 0 && moves[i].delta === delta) moves.splice(i,1);
    else if (i >= 0) moves[i] = {lane,delta};
    else if (max === 1) return [{lane,delta}];
    else moves.push({lane,delta});
    return moves;
  },

  onPilotTarget(e) {
    if (this.blockBoardTap) return;
    const {lane,v} = e.currentTarget.dataset;
    if (this.busy || !this.data.isMyTurn || this.game.phase !== E.PHASE.PILOT || this.activeLane() !== Number(lane)) return;
    if (this.data.pilotTargets.some(t => t.lane === Number(lane) && t.delta === Number(v))) {
      this.onChoice({currentTarget:{dataset:{k:'pilotDelta',v}}});
    }
  },

  showRuleHint(ruleHint) {
    clearTimeout(this.hintTimer);
    this.setData({ ruleHint });
    this.hintTimer = setTimeout(() => {
      if (!this.dead) this.setData({ ruleHint: '' });
    }, 1400);
  },

  placementStep() {
    const g = this.game;
    return `${g.voyage}:${g.vs.stepIndex}:${g.log.length}`;
  },

  cancelPlacement() { this.setData({ placement: null }); },

  confirmPlacement() {
    const draft = this.data.placement;
    if (!draft || this.busy || !this.data.isMyTurn || this.game.phase !== E.PHASE.PLACE) return;
    this.cancelPlacement();
    if (draft.step !== this.placementStep()) return this.showRuleHint('局面已更新，请重新选择');
    this.resetCamera();
    this.commit({ type: 'PLACE', seat: this.me, spot: draft.spot });
  },

  preferredPirate() {
    const seats = this.data.pirate || [];
    return seats.find(s => s.key === 'captain' && s.legal) || seats.find(s => s.key === 'mate' && s.legal);
  },

  onSpotTap(e) {
    if (this.busy || this.blockBoardTap) return;
    if (this.data.isMyTurn && this.game.phase === E.PHASE.PILOT) {
      const target = e.currentTarget.dataset;
      if (target.kind !== 'cargo') return;
      const lane = this.data.lanes.find(l => l.atSea && l.goods === target.goods);
      if (lane) this.onChoice({currentTarget:{dataset:{k:'pilotLane',v:String(lane.lane)}}});
      return;
    }
    if (!this.data.isMyTurn || this.game.phase !== E.PHASE.PLACE) return;
    const ds = e.currentTarget.dataset;
    let spot;
    if (ds.kind === 'cargo') spot = { kind: 'cargo', goods: ds.goods };
    else if (ds.kind === 'pirate') spot = { kind: 'pirate', key: (this.preferredPirate() || ds).key };
    else if (ds.kind === 'insurance') spot = { kind: 'insurance' };
    else spot = { kind: ds.kind, key: ds.key };

    // 点到不能放的位置时给出明确反馈，而不是静默无反应
    const v = E.validate(this.game, { type: 'PLACE', seat: this.me, spot });
    if (!v.ok) {
      this.cancelPlacement();
      this.showRuleHint(v.reason || '这里不能放');
      this.buzz('heavy');
      return;
    }
    const id = spot.kind + (spot.goods || spot.key || '');
    if (this.data.placement && this.data.placement.id === id) return this.confirmPlacement();
    const cost = V.spotMeta({ game: this.game, me: this.me, placing: true, hideEV: true }, spot).cost;
    let name;
    switch (spot.kind) {
      case 'cargo': name = R.GOODS[spot.goods].name + '船'; break;
      case 'insurance': name = R.INSURANCE.name; break;
      case 'pirate': name = R.PIRATE.slots.find(s => s.key === spot.key).name; break;
      case 'pilot': name = R.PILOT[spot.key].name; break;
      default: name = (spot.kind === 'harbor' ? '港口 ' : '船坞 ') + spot.key;
    }
    const preview = require('./placement-preview');
    const estimate = preview(this.game.players[this.me], this.game.vs, spot, cost);
    this.buzz('light');
    this.setData({ ruleHint: '', placement: { id, spot, name, ...estimate, step: this.placementStep() } });
    if (this.guided) {
      this.guideLoan = cost > this.game.players[this.me].cash && this.game.players[this.me].shares.some(s => !s.mortgaged);
      require('./guide').teach(this,false);
    }
  },

  onNextVoyage() {
    if (this.playingEvents) return;
    if (this.game.phase !== E.PHASE.PRICE_UP) return;
    // 联机：写一条 NEXT_VOYAGE 日志，由各端重放；本地不抢先推进
    if (this.data.online) {
      if (!this.net) return;
      this.net.submit(this.me, { type: 'NEXT_VOYAGE' }).then((res) => {
        if (this.dead) return;
        if (!res.ok) {
          wx.showToast({ title: res.reason || '提交失败', icon: 'none', duration: 1800 });
          return;
        }
        this.net.refresh();
      });
      return;
    }
    E.nextVoyage(this.game);
    if (this.practiceLog) this.checkpoint(null);
    this.setData({
      starts: [3, 3, 3],
      startsSum: 9,
      cargoPick: [],
      pilotMoves: [],
      choicePick: {},
      settleHidden: false
    });
    this.resetDisp();
    this.pump();
  },

  // -------------------------------------------------------------------------
  // 借款 / 赎回
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // 悬浮弹窗：操作 / 资产 / 更多
  // -------------------------------------------------------------------------

  /** 底栏「轮到你 · 出价 3」那一条：重新打开操作弹窗 */
  onOpenOps() {
    if (this.dead) return;
    if (this.busy || !this.data.sheetType || !this.data.isMyTurn) return;
    this.sheetDismissed = false;
    this.setData({ opsOpen: true, showMore: false, showAssets: false, showLog: false, showLoan: false });
    this.buzz('light');
  },

  /** 点遮罩 / 关闭按钮收起操作弹窗。不丢已选内容，底栏会提示「点击继续」。 */
  onCloseOps() {
    if (this.dead) return;
    this.sheetDismissed = true;
    this.setData({ opsOpen: false });
  },

  toggleInfoPanel(name) {
    const d = this.data;
    if (this.dead || d.settle || d.ranking) return;
    const opening = !d[name];
    const opsOpen = !opening && !!this.sheetKey && !this.sheetDismissed &&
      !!d.sheetType && d.isMyTurn && !this.busy && !this.playingEvents;
    this.setData({ showAssets: false, showMore: false, showLog: false, showLoan: false,
      [name]: opening, opsOpen });
  },

  onToggleAssets() {
    this.toggleInfoPanel('showAssets');
  },

  onCloseAssets() {
    if (this.data.showAssets) this.onToggleAssets();
  },

  onToggleMore() {
    this.toggleInfoPanel('showMore');
  },

  onCloseMore() {
    if (this.data.showMore) this.onToggleMore();
  },

  onToggleLoan() {
    this.toggleInfoPanel('showLoan');
  },

  noop() {},

  onMortgage(e) {
    const index = parseInt(e.currentTarget.dataset.index, 10);
    if (this.commit({ type: 'MORTGAGE', seat: this.me, shareIndex: index })) {
      wx.showToast({ title: `借入 ${R.LOAN.borrow} 比索`, icon: 'none' });
      this.buzz('light');
    }
  },

  onRedeem(e) {
    const index = parseInt(e.currentTarget.dataset.index, 10);
    if (this.commit({ type: 'REDEEM', seat: this.me, shareIndex: index })) {
      wx.showToast({ title: `赎回花费 ${R.LOAN.redeem} 比索`, icon: 'none' });
      this.buzz('light');
    }
  },

  // -------------------------------------------------------------------------
  // 其它
  // -------------------------------------------------------------------------

  logFields(rows, selected) {
    const count = this.game.voyage;
    const logVoyage = selected > 0 && selected <= count ? selected : count;
    return {
      logVoyage,
      logParts: Array.from({ length: count }, (_, i) => `第 ${i + 1} 航程`),
      log: rows.filter(row => row.voyage === logVoyage).reverse()
    };
  },

  onLogVoyage(e) {
    this.setData(this.logFields(E.logFor(this.game, this.me), Number(e.detail.value) + 1));
  },

  onToggleLog() {
    if (!this.data.showLog) this.setData(this.logFields(E.logFor(this.game, this.me)));
    this.toggleInfoPanel('showLog');
  },

  toggleLedger(e) {
    const key = e.currentTarget.dataset.section;
    if (['detailVoyage', 'otherVoyage', 'trackVoyage', 'finalVoyage'].includes(key)) {
      this.setData({ [key]: this.data[key] === this.game.voyage ? 0 : this.game.voyage });
    }
  },

  locateReward(e) {
    const target = e.currentTarget.dataset.target;
    if (!target || !this.data.settle) return;
    this.resetCamera();
    this.setData({ rewardTarget: target, rewardVoyage: this.game.voyage, settleHidden: true, rankingHidden: !!this.data.ranking });
    this.render();
  },

  returnLedger() {
    this.setData({ rewardTarget: '', settleHidden: false, rankingHidden: false });
    this.render();
  },

  onHideSettle() {
    this.setData({ settleHidden: true });
    this.render();
  },

  onHideRanking() {
    this.setData({ rankingHidden: true, settleHidden: true });
    this.render();
  },

  onPortraitError(e) {
    if (this.dead) return;
    const idx = e && e.currentTarget && e.currentTarget.dataset ? Number(e.currentTarget.dataset.index) : NaN;
    if (Number.isNaN(idx)) return;
    // 该座位的头像按坏图处理：置空源并记下来，别每个 render 都重试一次坏链接
    const avatars = Object.assign({}, this.data.avatars || {});
    delete avatars[idx];
    const broken = Object.assign({}, this.avatarBroken || {}, { [idx]: true });
    this.avatarBroken = broken;
    this.setData({ avatars });
  },

  onToggleEV() {
    if (this.data.online) return;
    this.setData({ showEV: !this.data.showEV });
    this.render();
  },

  onExit() {
    const confirmExit = store.getSettings().confirmExit;
    const go = () => {
      this.dead = true;
      this.clearTimers();
      if (this.net) this.net.stop();
      const pages = getCurrentPages();
      if (pages.length > 1) wx.navigateBack();
      else wx.switchTab({ url: '/pages/lobby/lobby' });
    };
    if (!confirmExit) {
      go();
      return;
    }
    wx.showModal({
      title: '退出对局',
      content: this.data.online ? `退出后可用房间号 ${this.data.roomCode} 重新加入。轮到你时其他人需要等待。` : (this.saveFailed ? '最新进度保存失败，仍要退出吗？' : this.game.phase===E.PHASE.GAME_OVER ? '对局已结束，返回大厅？' : '进度已保存在本机，可从人机对战继续。确定退出吗？'),
      confirmText: '退出',
      cancelText: '继续玩',
      success: (res) => {
        if (res.confirm) go();
      }
    });
  },

  onGameOver() {
    if (this.recorded) return;
    this.recorded = true;
    this.setData({ rankingHidden: false, settleHidden: false, rewardTarget: '' });
    const rk = E.rankPlayers(this.game);
    const mine = rk.find((r) => r.seat === this.me) || rk[0];
    const rank = mine.rank;
    const matchKey=this.data.online ? `room:${this.roomId}:${this.me}` : '';
    if (matchKey) {
      try {
        const key='recentRoom:'+wx.getStorageSync('roomWeChatUid');
        if (wx.getStorageSync(key)===this.data.roomCode) wx.removeStorageSync(key);
      } catch (_) {}
      if (store.getHistory().some(row=>row.id===matchKey)) return;
    }
    const profile = store.getProfile();
    const stats = Object.assign({}, profile.stats, {
      games: (profile.stats.games || 0) + 1,
      wins: (profile.stats.wins || 0) + (rank === 1 ? 1 : 0),
      bestWealth: Math.max(profile.stats.bestWealth || 0, mine.wealth),
      totalWealth: (profile.stats.totalWealth || 0) + mine.wealth
    });
    store.saveProfile({ stats });

    store.addHistory({
      id: matchKey || 'g' + Date.now(),
      mode: this.data.online ? 'online' : 'practice',
      netShares: mine.wealth - mine.cash,
      at: Date.now(),
      playerCount: this.playerCount,
      level: this.levels[0],
      voyages: this.game.voyage,
      rank,
      wealth: mine.wealth,
      cash: mine.cash,
      shares: mine.shares.length,
      ranking: rk.map((r) => ({ name: r.name, wealth: r.wealth, seat: r.seat }))
    }, this.data.online ? null : this.practiceLog);

    // 金币账本：只有联机对局计入，按「终局财富 − 起始资金」结算盈亏。
    // 人机练习不计账，避免刷分；上面已用 matchKey 做过重复结算保护，
    // 重连回同一局不会重复加钱。
    if (this.data.online) {
      const start = (R.START && R.START.cash) || 30;
      const delta = mine.wealth - start;
      store.addCoins(delta);
      const coins = store.getCoins();
      this.setData({
        coinDelta: delta,
        coinTotal: coins,
        coinHint: delta >= 0 ? `本局 +${delta} 金币` : `本局 ${delta} 金币`
      });
      // 账本同步到云端：换设备 / 清缓存后按账号恢复，不会归零
      try { require('../../utils/profile').pushProfile(store.getProfile()); } catch (e) { /* 静默 */ }
    }
  },

  async rematch() {
    if (this.rematching || this.game.phase !== E.PHASE.GAME_OVER) return;
    this.rematching = true;
    try {
      let url = `/pages/game/game?n=${this.playerCount}&level=${this.levels[0]}&cfg=${encodeURIComponent(JSON.stringify(this.game.config || {}))}`;
      if (this.data.online) {
        const {data,error} = await require('../../utils/cloud').cloud.database.rpc('room_rematch',{p_old:this.roomId});
        if (error || !data) throw error || new Error('未获取房间号');
        url = '/pages/room/room?code='+encodeURIComponent(data)+'&resume=1';
      }
      if (!this.dead) wx.redirectTo({url,fail:()=>{this.rematching=false;wx.showToast({title:'跳转失败，请重试',icon:'none'});}});
    } catch(e) { this.rematching=false; wx.showToast({title:e.message || '暂时无法再开一局',icon:'none'}); }
  },

  showPlayer(e) {
    const index = Number(e.currentTarget.dataset.index);
    const { seats, playerTip } = this.data;
    const s = seats[index];
    if (!s || (playerTip && playerTip.seat === s.seat)) return this.closePlayer();
    const kind = s.isMe ? '我' : (!this.data.online || !RC.isHuman(this, s.seat) ? 'AI' : '好友');
    // 首尾向屏内展开，中间座位按比例移动。
    const anchor = 100 * index / Math.max(1, seats.length - 1);
    this.setData({ playerTip: { seat: s.seat, kind, anchor } });
  },

  closePlayer() {
    if (this.data.playerTip) this.setData({ playerTip: null });
  },

  onBackLobby() {
    this.dead = true;
    this.clearTimers();
    if (this.net) this.net.stop();
    wx.switchTab({ url: '/pages/lobby/lobby' });
  },

  onShareAppMessage() {
    const rk = this.data.ranking;
    if (rk) {
      const me = rk.find((r) => r.isMe);
      return {
        title: `我在《马尼拉》${this.playerCount} 人局拿到第 ${me ? me.rank : '?'} 名，财富 ${me ? me.wealth : 0}`,
        path: '/pages/lobby/lobby'
      };
    }
    return { title: '马尼拉 · 桌游对局', path: '/pages/lobby/lobby' };
  }
});
