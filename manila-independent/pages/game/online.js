/**
 * 联机控制器（好友房间）
 *
 * 架构：**动作日志 + 确定性重放**。
 *   · 服务端只存「谁在什么时候做了什么」（room_actions），不存对局状态；
 *   · 每个客户端用同一个种子（房间开局时由服务端生成）建局，
 *     按 seq 顺序重放全部动作，得到完全一致的状态；
 *   · 引擎只有两处随机（建局发牌、掷骰），都来自同一个可复现 RNG，
 *     所以重放是确定性的 —— 已用完整一局（132 个动作）验证状态逐字节一致。
 *
 * 为什么不用「服务端存状态、客户端拉状态」：
 *   · 拉整局状态要连别人的暗牌一起拉到客户端才能渲染（引擎的 viewOf 只在
 *     本地算），等于把所有玩家的股票摊开给每个人；
 *   · 动作日志很小（一条几字节），轮询代价低，而且断线重连只要从头重放。
 *
 * ⚠️ 安全边界：服务端校验「你只能替自己的座位落子」+「序号连续」，保证日志
 * 不会被伪造或乱序；但**隐藏信息靠 viewOf 在本地裁剪**，不靠服务端。
 * 也就是说改客户端的人能读到别人的暗牌 —— 好友房间的定位下可接受。
 *
 * 收敛性：某个动作在重放时引擎判不合法（例如此前状态已变），所有客户端都会
 * 跳过同一条日志，状态仍然一致。
 */

const { cloud, getSession } = require('../../utils/cloud');
function isAuthError(e) { return e && (e.status === 401 || e.code === '42501' || e.kind === 'unauthenticated'); }

/** 轮询间隔（ms）。回合制对局，1.5s 足够快又不费电 */
const POLL_MS = 1500;

/**
 * @param {object} opts
 *   roomId      房间 id
 *   me          我的座位号
 *   seed        房间种子（服务端开局时生成）
 *   humanCount  真人数量（座位 >= humanCount 的是 AI）
 *   onActions   收到新动作时回调 (rows) —— 按 seq 升序
 *   onStatus    状态变化回调 ('connecting' | 'synced' | 'offline')
 */
function createOnline(opts) {
  let lastSeq = opts.initialSeq || 0;
  let stopped = true;
  let generation = 0;
  let failures = 0;
  let timer = null;
  let pulseAt = 0;
  let pulseId = 0;
  function pulse(epoch) {
    if (!opts.turn || Date.now() < pulseAt) return;
    pulseAt = Date.now()+6000;
    const base = lastSeq;
    const turn = opts.turn();
    // 同一回合可能有多个心跳在途，过期的成功和失败响应都不能回写。
    const id = ++pulseId;
    const current = () => !stopped && generation===epoch && id===pulseId && lastSeq===base && opts.turn()===turn;
    cloud.database.rpc('room_pulse',{p_room:opts.roomId,p_base:base,p_turn:turn}).then(({data,error})=>{
      if (!current()) return;
      opts.presence(!error && data && Number(data.seq)===base ? data : null,turn);
    }).catch(()=>{if (current()) opts.presence(null,turn);});
  }
  let inFlight = false;

  const emit = (rows) => {
    if (!rows || !rows.length) return;
    if (opts.onActions) opts.onActions(rows);
  };

  const setStatus = (s) => {
    failures = s === 'offline' ? Math.min(3, failures + 1) : s === 'unauthorized' ? 3 : 0;
    if (opts.onStatus) opts.onStatus(s);
  };

  /** 拉取 seq 大于 lastSeq 的动作 */
  async function pull() {
    if (stopped || inFlight) return;
    const epoch = generation;
    inFlight = true;
    try {
      const session = await getSession();
      if (epoch !== generation || stopped) return;
      if (!session.data || session.error) return setStatus('unauthorized');
      const { data, error } = await cloud.database
        .from('room_actions')
        .select('seq, seat, action')
        .eq('room_id', opts.roomId)
        .gt('seq', lastSeq)
        .order('seq', { ascending: true })
        .limit(200);

      if (stopped || epoch !== generation) return;
      if (error) {
        // 会话失效（未登录 / 过期）要区分出来：这时继续轮询也没用，
        // 要让用户重新登录，而不是一直显示「离线」
        if (isAuthError(error)) setStatus('unauthorized');
        else setStatus('offline');
        return;
      }
      if (!Array.isArray(data) || data.some((r,i) => Number(r.seq) !== lastSeq+i+1)) {
        return setStatus('offline');
      }
      emit(data);
      if (stopped || epoch !== generation) return;
      lastSeq += data.length;
      if (data.length < 200) pulse(epoch);
      setStatus(data.length === 200 ? 'connecting' : 'synced');
    } catch (e) {
      if (!stopped && epoch === generation) setStatus('offline');
    } finally {
      if (epoch === generation) inFlight = false;
    }
  }

  async function loop(epoch) {
    if (stopped || epoch !== generation) return;
    await pull();
    if (stopped || epoch !== generation) return;
    timer = setTimeout(() => loop(epoch), POLL_MS * Math.pow(2, failures));
  }

  return {
    /** 开始轮询 */
    start() {
      if (!stopped) return;
      stopped = false;
      pulseAt = 0;
      setStatus('connecting');
      loop(++generation);
    },

    stop() {
      stopped = true;
      generation++;
      inFlight = false;
      if (timer) clearTimeout(timer);
      timer = null;
    },

    /** 立刻拉一次（提交动作后调用，界面不用等下一个轮询周期） */
    refresh() {
      return pull();
    },

    /**
     * 立刻发一次心跳（不等 6 秒节流）。
     *
     * 本地倒计时归 0 时要马上问服务端「这一回合真的到点了吗」——
     * 判定权在服务端，本地时钟只用来催。抢跑会被 room_act 挡回来。
     */
    pulseNow() {
      pulseAt = 0;
      pulse(generation);
    },

    /**
     * 提交一个动作。服务端分配 seq 并返回落库的行；
     * 调方拿到后走与轮询相同的重放路径，保证各端顺序一致。
     *
     * @param {number} seat   行动座位
     * @param {object} action 引擎动作（或 { type: 'NEXT_VOYAGE' }）
     */
    async submit(seat, action) {
      const base = lastSeq;
      try {
        const session = await getSession();
        if (stopped || !session.data || session.error) return {ok:false, reason:'请重新登录'};
        const {error} = await cloud.database.rpc('room_act', {
          p_room_id: opts.roomId, p_seat: seat, p_action: Object.assign({}, action, {seat, base})
        });
        if (error) return {ok:false, reason:isAuthError(error) ? '请重新登录' : '提交未确认，请检查网络和最新回合'};
        return {ok:true};
      } catch (e) { return {ok:false, reason:'网络异常，请稍后重试'}; }
    },

    /** 当前已重放到第几条 */
    get lastSeq() {
      return lastSeq;
    }
  };
}

module.exports = { createOnline, POLL_MS };
