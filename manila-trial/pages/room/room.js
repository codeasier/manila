/**
 * 房间页：创建 / 加入好友房间，等人齐了由房主开局。
 *
 * 房间数据在云端（rooms / room_members 表），写入一律走服务端函数：
 *   room_create 建房（服务端生成 6 位房间号，房主自动成为第一个成员）
 *   room_join   按房间号加入（已开局 / 满员会被拒）
 *   room_start  房主开局（服务端随机分配座位、生成种子）
 * 客户端只有这三张表的读权限 —— 座位、种子、成员都不可伪造。
 *
 * ⚠️ 登录是硬前置：没有真实会话时服务端函数的 auth.uid() 为空，
 * 所有写入都会被拒。所以未登录时只显示登录入口，不显示房间操作。
 */

const { cloud, getSession, signInWithWechat } = require('../../utils/cloud');
const store = require('../../utils/store');
const P = require('../../utils/profile');
const RC = require('../../utils/room-config');
const { newRoomConfig, readRoomConfig } = require('./rules');

/** 等待区轮询间隔（ms） */
const POLL_MS = 2000;

const COUNT_INFO = [
  { n: 3 }, { n: 4 }, { n: 5 }
];

Page({
  data: {
    statusBarHeight: 0,
    // 阶段：loading | login | home | room
    stage: 'loading',
    user: null,
    loginError: '',

    // home：建房 / 加房
    counts: COUNT_INFO,
    playerCount: 4,
    joinCode: '',
    busy: false,
    error: '',

    // home：对局设置（房主在建房时选定，随房间下发给所有成员）
    turnLimits: RC.TURN_LIMITS,
    turnSeconds: RC.DEFAULT_TURN_SECONDS,
    turnAuto: true,
    announceShare: false,
    pirateBoardingVariant: true,
    turnLabel: RC.label(RC.DEFAULT_TURN_SECONDS),

    // room：等待区
    roomId: 0,
    code: '',
    isHost: false,
    waitForHumans: false,
    status: 'waiting',
    playerCountInRoom: 4,
    members: [], // [{ uid, name, seat }]
    slots: [],
    pendingNames: '',
    retrying: false,
    seed: 0,
    mySeat: -1,
    // 房主视角下，AI 补位说明
    botsToFill: 0
  },

  onLoad(query) {
    const app = getApp();
    const system = app.getSystem();
    const statusBarHeight = system.statusBarHeight || 0;
    const menu = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect();
    const q = query || {};
    this.resumeNext = q.resume === '1' && /^[0-9A-F]{6}$/i.test(q.code || '');
    this.setData({
      statusBarHeight,
      navHeight: Math.max(48, ((menu && menu.bottom) || 0) - statusBarHeight + 6),
      navRight: menu && menu.left && system.windowWidth ? system.windowWidth - menu.left + 12 : 122,
      // 从分享链接进来：把房间号填好，登录后直接点「加入」
      joining: !!q.code,
      joinCode: (q.code || '').toUpperCase().slice(0, 6)
    });
    this.checkSession();
  },

  onShow() {
    this.hidden = false;
    this.pulseAt = 0;
    // 从授权页返回后重新确认会话
    if (this.data.stage === 'login') {
      this.checkSession();
      return;
    }
    // 切后台时 onHide 停了轮询，回来要续上
    if (this.data.stage === 'room' && this.roomId) this.refreshRoom();
  },

  onUnload() {
    this.hidden = true;
    this.stopPoll();
  },

  onHide() {
    this.hidden = true;
    this.stopPoll();
  },

  stopPoll() {
    this.pollTicket = (this.pollTicket || 0) + 1;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  },

  async checkSession() {
    if (this.data.busy) return;
    const { data: session, error } = await getSession().catch(error => ({ error }));
    if (this.data.busy || this.data.stage === 'home') return;
    if (error || !session || !session.user || !session.user.id || wx.getStorageSync('roomWeChatUid') !== session.user.id) {
      this.setData({ stage: 'login', user: null });
      return;
    }
    this.setData({ stage: 'home', user: session.user || null });
    if (this.resumeNext) { this.resumeNext=false; return this.onJoin(); }
  },

  async onLogin() {
    if (this.data.busy) return;
    this.setData({ busy: true, loginError: '' });
    const { data: session, error } = await signInWithWechat().catch(error => ({ error }));
    this.setData({ busy: false });
    if (!error && session && session.user && session.user.id) {
      wx.setStorage({ key: 'roomWeChatUid', data: session.user.id });
    } else {
      this.setData({
        stage: 'login',
        loginError: '微信登录失败，请重试'
      });
      return;
    }
    this.setData({ stage: 'home', user: session.user || null });
    this.syncProfileAfterLogin();
    if (this.resumeNext) { this.resumeNext=false; return this.onJoin(); }
  },

  /**
   * 登录后同步资料：本机有自定义昵称头像就推上云，否则从云端恢复（换设备场景）。
   * 两端都静默失败，资料同步不能阻断进房。
   */
  syncProfileAfterLogin() {
    const local = store.getProfile();
    const isDefault = !local.avatarData && (!local.nickname || local.nickname === '马尼拉老船长');
    if (isDefault) {
      P.pullProfile().then((res) => {
        if (!res.ok || !res.profile) return;
        store.saveProfile({
          nickname: res.profile.nickname || local.nickname,
          avatarKey: res.profile.avatar_key || local.avatarKey,
          avatarData: res.profile.avatar_data || '',
          // 金币账本随账号走：换设备登录后恢复累计值（云端没有该列时保持本机值）
          coins: res.profile.coins === null || res.profile.coins === undefined
            ? local.coins
            : Math.round(Number(res.profile.coins) || 0)
        });
      });
    } else {
      P.pushProfile(local);
    }
  },

  memberMenu(e) {
    const id = this.roomId;
    const target = this.data.slots.find(s => s.memberId && String(s.memberId) === String(e.currentTarget.dataset.member));
    if (!id || !target || target.host || !this.data.isHost || this.data.busy || this.data.reconnecting) return;
    const actions = target.ready ? ['transfer', 'remove'] : ['remove'];
    wx.showActionSheet({
      itemList: actions.map(op => op === 'transfer' ? '转让房主' : '移除成员'),
      success: ({tapIndex}) => {
        if (this.hidden || this.roomId !== id || !this.data.isHost || !actions[tapIndex]) return;
        this.manageRoom(e, actions[tapIndex]);
      }
    });
  },

  manageRoom(e, action) {
    const id = this.roomId;
    const member = e.currentTarget.dataset.member;
    const target = this.data.slots.find(s => s.memberId && String(s.memberId) === String(member));
    if (!id || this.data.busy || !this.data.slots.length || (member != null && !target)) return;
    const transfer = action === 'transfer';
    if (transfer && (!target || !target.ready || target.host || !this.data.isHost || this.data.reconnecting)) return;
    const op = transfer ? 'transfer' : target ? 'remove' : this.data.isHost ? 'close' : 'leave';
    wx.showModal({title: transfer ? '转让房主' : target ? '移除成员' : op === 'close' ? '解散房间' : '退出房间',
      content: transfer ? `将房主转给 ${target.number} 号位的${target.name}？你将留在原座位，需要重新准备。` : target ? `确认移除 ${target.number} 号位的${target.name}？` : op === 'close' ? '所有成员将离开等待房间，房间号将失效。' : '退出后将释放你的座位。',
      success: async result => {
        if (!result.confirm || id !== this.roomId || this.data.busy || this.hidden) return;
        this.setData({busy:true,error:''});
        try {
          const {data,error} = transfer
            ? await cloud.database.rpc('room_transfer',{p_room_id:id,p_member:target.memberId})
            : await cloud.database.rpc('room_manage',{p_room_id:id,p_op:op,p_member:target ? target.memberId : null});
          if (error || !data) throw error || new Error('成员已变动，请刷新');
          if (transfer) {
            this.setData({isHost:false,myReady:false});
            wx.showToast({title:'已转让，请重新准备',icon:'none'});
          } else if (op !== 'remove') {
            this.stopPoll(); this.roomId = null;
            this.setData({stage:'home',code:'',slots:[],members:[],joinCode:'',isHost:false,myReady:false});
          }
        } catch (err) { this.setData({error:err.message || '操作未确认，请重试'}); }
        finally { this.setData({busy:false}); if (this.roomId === id) this.refreshRoom(); }
      }
    });
  },

  onBack() {
    if (this.data.stage === 'room' && this.data.slots.length) return this.manageRoom({currentTarget:{dataset:{}}});
    const pages = getCurrentPages();
    if (pages.length > 1) wx.navigateBack();
    else wx.switchTab({ url: '/pages/lobby/lobby' });
  },

  switchMode(e) {
    if (!this.data.busy) this.setData({ joining: e.currentTarget.dataset.mode === 'join', error: '' });
  },

  onPickCount(e) {
    this.setData({ playerCount: parseInt(e.currentTarget.dataset.n, 10) });
  },

  onCodeInput(e) {
    this.setData({ joinCode: (e.detail.value || '').toUpperCase().slice(0, 6) });
  },

  /** 选每步时限。选「不限时」时托管开关自动关掉 —— 没有计时就无所谓超时 */
  onPickTurn(e) {
    const seconds = parseInt(e.currentTarget.dataset.v, 10);
    const cfg = RC.normalize({ turnSeconds: seconds, turnAuto: this.data.turnAuto });
    this.setData({ turnSeconds: cfg.seconds, turnAuto: cfg.auto, turnLabel: RC.label(cfg.seconds) });
  },

  onToggleTurnAuto(e) {
    this.setData({ turnAuto: !!e.detail.value });
  },

  onToggleShare(e) {
    this.setData({ announceShare: e.detail.value === true });
  },

  onPickPirate(e) {
    this.setData({ pirateBoardingVariant: e.currentTarget.dataset.mode === 'enhanced' });
  },

  /** 我的显示名：优先用会话里的昵称，退回本地档案 */
  /**
   * 我的显示名：优先用本机资料里改过的昵称，其次微信会话昵称，最后兜底。
   * 房间席位、对局座位都走这一处，避免同一人在不同界面显示不同名字。
   */
  myName() {
    const local = store.getProfile().nickname;
    if (local && local !== '马尼拉老船长') return P.displayName(local, '玩家');
    const u = this.data.user;
    if (u && u.name) return P.displayName(u.name, '玩家');
    return P.displayName(local, '玩家');
  },

  async onCreate() {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    // 时限与托管都是房主在建房时定的，写进 rooms.config 后所有成员一致生效
    const { data, error } = await Promise.resolve(cloud.database.rpc('room_create', {
      p_name: this.myName(),
      p_player_count: this.data.playerCount,
      p_config: newRoomConfig(this.data)
    })).catch(error => ({ error }));
    this.setData({ busy: false });
    if (error) {
      this.setData({ error: error.message || '创建房间失败' });
      return;
    }
    this.enterRoom(data);
  },

  async onJoin() {
    const code = (this.data.joinCode || '').trim();
    if (code.length < 4) {
      this.setData({ error: '请输入房间号' });
      return;
    }
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    const lookup = cloud.database.from('rooms').select('id,code,status,player_count').eq('code', code);
    const existing = await Promise.resolve(lookup.maybeSingle()).catch(error => ({error}));
    if (existing.error) {
      this.setData({busy:false, error:'查询房间失败，请重试'});
      return;
    }
    if (existing.data) {
      this.setData({ busy: false });
      return this.enterRoom(existing.data);
    }
    const { data, error } = await Promise.resolve(cloud.database.rpc('room_join', {
      p_code: code,
      p_name: this.myName()
    })).catch(error => ({ error }));
    this.setData({ busy: false });
    if (error) {
      this.setData({ error: error.message || '加入房间失败' });
      return;
    }
    this.enterRoom(data);
  },

  /** 进入等待区并开始轮询 */
  enterRoom(room) {
    this.roomId = room.id;
    this.setData({
      stage: 'room', slots: [], members: [], isHost: false, reconnecting: false, botsToFill: 0,
      retrying: false, pendingNames: '', pendingCount: 0, myReady: false, hostWait: -1, waitForHumans: false,
      roomId: room.id,
      code: room.code,
      status: room.status,
      playerCountInRoom: room.player_count,
      seed: room.seed || 0
    });
    this.refreshRoom();
  },

  retrySync() {
    if (this.hidden || !this.roomId || !this.data.reconnecting || this.data.retrying) return;
    this.setData({retrying:true});
    return this.refreshRoom();
  },

  async refreshRoom() {
    this.stopPoll();
    if (!this.roomId || this.hidden) return;
    const ticket = this.pollTicket;
    try {
      await this.loadSeats(ticket);
    } catch (err) {
      if (ticket !== this.pollTicket) return;
      this.setData({ reconnecting: true, retrying: false });
      this.pollTimer = setTimeout(() => this.refreshRoom(), POLL_MS * 2);
    }
  },

  async loadSeats(ticket) {
    const now = Date.now();
    if (this.pulseRoom !== this.roomId || !this.pulseAt || now - this.pulseAt >= 5000) {
      const pulse = await cloud.database.rpc('waiting_pulse', {p_room:this.roomId});
      if (ticket !== this.pollTicket) return;
      if (pulse.error) throw pulse.error;
      this.pulseRoom = this.roomId;
      this.pulseAt = now;
      this.hostDeadline = pulse.data >= 0 && pulse.data != null ? now + pulse.data * 1000 : 0;
    }

    const { data: room, error } = await cloud.database
      .from('rooms')
      .select('id, code, host_id, status, player_count, seed, config')
      .eq('id', this.roomId)
      .maybeSingle();

    if (ticket !== this.pollTicket) return;
    if (error) throw error;
    if (!room || room.status === 'closed') {
      this.roomId = null;
      this.setData({ error: room ? '房主已解散房间' : '你已不在该房间', stage: 'home', code: '', busy:false });
      return;
    }

    const { data: members, error: memberError } = await cloud.database
      .from('room_members')
      .select('id, uid, name, seat, ready')
      .eq('room_id', this.roomId)
      .order('id', { ascending: true });
    if (ticket !== this.pollTicket) return;
    if (memberError || !Array.isArray(members) || !members.length) throw memberError || new Error('成员未同步');
    const list = members;
    const roomCfg = readRoomConfig(room.config);
    const me = this.data.user;
    const myUid = me ? me.id : '';
    const mine = list.find((m) => m.uid === myUid);
    const mySeat = mine && mine.seat !== null && mine.seat !== undefined ? mine.seat : -1;

    // 席位头像：本机用自己存的，其他人从云端资料表按 uid 取（带 6 小时缓存）。
    // 失败直接用首字母兜底，不阻断等待区刷新。
    const profiles = await P.fetchProfiles(list.map((m) => m.uid)).catch(() => ({ map: {} }));
    if (ticket !== this.pollTicket) return;
    const avatarOf = (uid) => {
      if (uid === myUid) {
        const p = store.getProfile();
        const own = p.avatar || p.avatarData || '';
        // 本机头像有时只是默认占位图（assets/ 开头）：此时有上云缩略图就优先用它，
        // 避免自己看到默认头像、别人看到真头像
        if (own && own.indexOf('assets/') < 0) return own;
        return p.avatarData || own || '';
      }
      const hit = profiles.map[uid];
      return (hit && hit.avatarData) || '';
    };
    const nameOf = (uid, raw) => {
      if (uid === myUid) return P.displayName(store.getProfile().nickname, raw || '玩家');
      return P.displayName(raw, '玩家');
    };

    const slots = Array.from({length: room.player_count}, (_, i) => {
      const m = list[i];
      const number = i + 1;
      if (!m) return { number, empty: true, initial: '+', name: '空位' };
      const isMe = m.uid === myUid;
      const host = m.uid === room.host_id;
      const name = nameOf(m.uid, m.name);
      return { memberId:m.id, number, name, host, isMe, ready: host || !!m.ready, initial: Array.from(name)[0],
        avatar: avatarOf(m.uid),
        role: host ? (isMe ? '房主·我' : '房主') : (isMe ? '我' : '玩家') };
    });
    const pending = slots.filter(s => !s.empty && !s.ready);
    this.setData({
      status: room.status,
      playerCountInRoom: room.player_count,
      seed: room.seed || 0,
      turnSeconds: roomCfg.turnSeconds,
      turnAuto: roomCfg.turnAuto,
      announceShare: roomCfg.announceShare,
      pirateBoardingVariant: roomCfg.pirateBoardingVariant,
      turnLabel: RC.label(roomCfg.turnSeconds),
      reconnecting: false, retrying: false, slots,
      pendingNames: pending.map(s => `${s.number}号·${s.isMe ? '我' : s.name}`).join('、'),
      hostWait: this.hostDeadline ? Math.max(0, Math.ceil((this.hostDeadline - Date.now()) / 1000)) : -1,
      myReady: !!(mine && mine.ready),
      pendingCount: pending.length,
      waitForHumans: this.data.isHost && room.host_id === myUid && this.data.waitForHumans,
      isHost: room.host_id === myUid,
      members: list.map((m) => ({
        uid: m.uid,
        name: m.name || '玩家',
        seat: m.seat,
        isMe: m.uid === myUid
      })),
      mySeat,
      botsToFill: Math.max(0, room.player_count - list.length)
    });

    // 已开局：所有成员一起进对局
    if (room.status === 'playing' && mySeat >= 0) {
      this.goGame(room);
      return;
    }

    this.pollTimer = setTimeout(() => this.refreshRoom(), POLL_MS);
  },

  async onToggleReady() {
    if (this.data.isHost || this.data.busy || this.data.reconnecting || !this.data.slots.length || this.data.status !== 'waiting') return;
    const desired = !this.data.myReady;
    this.setData({ busy: true, error: '' });
    try {
      const {error} = await cloud.database.rpc('room_set_ready', {p_room_id: this.roomId, p_ready: desired});
      if (error) throw error;
    } catch (err) {
      this.setData({error: err.message || '准备状态未确认，请刷新后重试'});
    } finally {
      await this.refreshRoom();
      this.setData({busy:false});
    }
  },

  toggleFullRoom(e) {
    const d = this.data;
    if (d.isHost && !d.busy && !d.reconnecting && d.status === 'waiting') {
      this.setData({waitForHumans: !!e.detail.value});
    }
  },

  async onStart() {
    const d = this.data;
    if (!d.isHost || d.pendingCount || d.busy || d.reconnecting || d.status !== 'waiting' || !d.slots.length || this.hidden || !this.roomId) return;
    if (d.waitForHumans && d.botsToFill > 0) return;
    this.setData({ busy: true, error: '' });
    try {
      const { error } = await cloud.database.rpc('room_start', { p_room_id: this.roomId });
      if (error) this.setData({ error: error.message || '开局失败，请重试' });
      else await this.refreshRoom();
    } catch (error) {
      this.setData({error:'开局结果未确认，请同步后重试', reconnecting:true});
      await this.refreshRoom();
    } finally {
      this.setData({ busy: false });
    }
  },

  /**
   * 进对局页。
   *
   * ⚠️ 只传房间 id：座位、种子、人数、成员名**全部由对局页向服务端 room_state 确认**。
   * 这里不再从 URL 传 seat/seed —— 客户端可改的 URL 参数不能决定「我是谁」。
   */
  goGame(room) {
    this.stopPoll();
    wx.redirectTo({ url: `/pages/game/game?room=${room.id}` });
  },

  onCopyCode() {
    if (!wx.setClipboardData) return;
    wx.setClipboardData({
      data: this.data.code,
      success: () => wx.showToast({ title: '房间号已复制', icon: 'none' })
    });
  },

  onShareAppMessage() {
    return {
      title: `来《马尼拉》打一局，房间号 ${this.data.code}`,
      path: `/pages/room/room?code=${this.data.code}`
    };
  }
});
