-- 马尼拉桌游独立版 · 好友联机云端结构（可恢复迁移）
-- 目标应用：wbapp_j0mbMwPFsKxSFiHA8EpBb2（微信 AppID wxea66ae503e6b1a47）
-- 约定：客户端对三张表只有读权限，全部写入走 SECURITY DEFINER 函数；
--       函数一律校验 auth.uid()，未登录或越权直接抛错。

-- 1. rooms
CREATE TABLE public.rooms (
  id           bigint generated always as identity primary key,
  code         text not null unique,
  host_id      text not null,
  player_count integer not null check (player_count between 3 and 5),
  status       text not null default 'waiting' check (status in ('waiting', 'playing', 'closed')),
  seed         integer,
  config       jsonb not null default '{}'::jsonb,
  rematch_of   bigint unique,
  created_at   timestamptz not null default now(),
  -- 开局时刻。当前回合的起点 = 最后一条动作时间，没有动作时用它兜底。
  -- 每步时限的倒计时完全靠这两个时间点推出来，不依赖客户端上报。
  started_at   timestamptz
);

-- 2. room_members
CREATE TABLE public.room_members (
  id        bigint generated always as identity primary key,
  room_id   bigint not null references public.rooms(id) on delete cascade,
  uid       text not null,
  name      text,
  seat      integer,
  ready     boolean not null default false,
  joined_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  -- 主动托管：座位仍是真人，只是暂时由 AI 代打，本人随时可以收回。
  -- 与「掉线托管」是两回事：这里是人主动交出去的，任何成员都可代走。
  auto_play boolean not null default false,
  unique (room_id, uid)
);

-- 3. room_actions（动作日志，seq 从 1 连续）
CREATE TABLE public.room_actions (
  id         bigint generated always as identity primary key,
  room_id    bigint not null references public.rooms(id) on delete cascade,
  seq        integer not null,
  seat       integer not null,
  action     jsonb not null,
  created_at timestamptz not null default now(),
  unique (room_id, seq)
);

-- 4. 成员判定（绕过 RLS，避免策略自引用递归）
CREATE OR REPLACE FUNCTION public.is_room_member(p_room bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.room_members m
    WHERE m.room_id = p_room AND m.uid = auth.uid()
      AND auth.uid() IS NOT NULL AND auth.uid() NOT LIKE 'anon%'
  )
$$;

-- 5. 行级安全：只有房间成员可读
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_actions ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON TABLE public.rooms, public.room_members, public.room_actions TO authenticated, anon;

CREATE POLICY rooms_member_read ON public.rooms
  FOR SELECT TO authenticated, anon USING (public.is_room_member(id));
CREATE POLICY room_members_read ON public.room_members
  FOR SELECT TO authenticated, anon USING (public.is_room_member(room_id));
CREATE POLICY room_actions_read ON public.room_actions
  FOR SELECT TO authenticated, anon USING (public.is_room_member(room_id));

-- 6. 建房
-- 新建和再来一局写入 v2；读取或启动无版本的旧房间时保留 v1。
CREATE OR REPLACE FUNCTION public.room_rules_config(cfg jsonb, is_new boolean)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE WHEN jsonb_typeof(cfg) = 'object' THEN cfg ELSE '{}'::jsonb END)
    || jsonb_build_object(
      'rulesVersion', CASE WHEN is_new OR cfg->'rulesVersion' = '2'::jsonb THEN 2 ELSE 1 END,
      'pirateBoardingVariant', (cfg->'pirateBoardingVariant') IS DISTINCT FROM 'false'::jsonb
    );
$$;

CREATE OR REPLACE FUNCTION public.room_create(p_name text, p_player_count integer, p_config jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  text := auth.uid();
  v_code text;
  v_room public.rooms;
  v_try  integer := 0;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  IF p_player_count IS NULL OR p_player_count < 3 OR p_player_count > 5 THEN
    RAISE EXCEPTION '人数只能是 3 到 5 人';
  END IF;
  LOOP
    v_try := v_try + 1;
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.rooms WHERE code = v_code);
    IF v_try > 20 THEN
      RAISE EXCEPTION '房间号生成失败，请重试';
    END IF;
  END LOOP;
  INSERT INTO public.rooms (code, host_id, player_count, config)
  VALUES (v_code, v_uid, p_player_count, public.room_rules_config(p_config, true))
  RETURNING * INTO v_room;
  INSERT INTO public.room_members (room_id, uid, name)
  VALUES (v_room.id, v_uid, left(coalesce(p_name, '玩家'), 16));
  RETURN jsonb_build_object(
    'id', v_room.id, 'code', v_room.code, 'status', v_room.status,
    'player_count', v_room.player_count, 'seed', v_room.seed
  );
END
$$;

-- 7. 按房间号加入
CREATE OR REPLACE FUNCTION public.room_join(p_code text, p_name text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   text := auth.uid();
  v_room  public.rooms;
  v_count integer;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE code = upper(trim(coalesce(p_code, ''))) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '房间号不存在';
  END IF;
  IF v_room.status <> 'waiting' THEN
    RAISE EXCEPTION '房间已开局或已解散';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.room_members WHERE room_id = v_room.id AND uid = v_uid) THEN
    SELECT count(*) INTO v_count FROM public.room_members WHERE room_id = v_room.id;
    IF v_count >= v_room.player_count THEN
      RAISE EXCEPTION '房间已满';
    END IF;
    INSERT INTO public.room_members (room_id, uid, name)
    VALUES (v_room.id, v_uid, left(coalesce(p_name, '玩家'), 16));
  END IF;
  UPDATE public.room_members SET last_seen = now()
  WHERE room_id = v_room.id AND uid = v_uid;
  RETURN jsonb_build_object(
    'id', v_room.id, 'code', v_room.code, 'status', v_room.status,
    'player_count', v_room.player_count, 'seed', v_room.seed
  );
END
$$;

-- 8. 准备 / 取消准备
CREATE OR REPLACE FUNCTION public.room_set_ready(p_room_id bigint, p_ready boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid text := auth.uid();
  v_id  bigint;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  UPDATE public.room_members
  SET ready = coalesce(p_ready, false), last_seen = now()
  WHERE room_id = p_room_id AND uid = v_uid
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION '你不在这个房间里';
  END IF;
  RETURN jsonb_build_object('ok', true);
END
$$;

-- 9. 开局时一次性抽取号位，未抽到的号位由 AI 补齐。重连读取已保存的 seat。
CREATE OR REPLACE FUNCTION public.room_start(p_room_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid     text := auth.uid();
  v_room    public.rooms;
  v_pending integer;
  v_seed    integer;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status <> 'waiting' THEN
    RAISE EXCEPTION '房间不在等待中';
  END IF;
  IF v_room.host_id <> v_uid THEN
    RAISE EXCEPTION '只有房主可以开局' USING ERRCODE = '42501';
  END IF;
  SELECT count(*) INTO v_pending FROM public.room_members
  WHERE room_id = p_room_id AND uid <> v_room.host_id AND NOT ready;
  IF v_pending > 0 THEN
    RAISE EXCEPTION '还有成员未准备';
  END IF;
  WITH members AS (
    SELECT id, row_number() OVER (ORDER BY id) AS n
    FROM public.room_members WHERE room_id = p_room_id
  ), seats AS (
    SELECT seat, row_number() OVER (ORDER BY random()) AS n
    FROM generate_series(0, v_room.player_count - 1) AS slots(seat)
  )
  UPDATE public.room_members m SET seat = seats.seat
  FROM members JOIN seats USING (n)
  WHERE m.id = members.id;
  v_seed := floor(random() * 2147483646)::integer + 1;
  UPDATE public.rooms SET status = 'playing', seed = v_seed, started_at = now(),
    config = public.room_rules_config(v_room.config, false) WHERE id = p_room_id;
  RETURN jsonb_build_object('status', 'playing', 'seed', v_seed);
END
$$;

-- 10. 退出 / 移除 / 解散
CREATE OR REPLACE FUNCTION public.room_manage(p_room_id bigint, p_op text, p_member bigint DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid  text := auth.uid();
  v_room public.rooms;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '房间不存在';
  END IF;
  IF v_room.status <> 'waiting' THEN
    RAISE EXCEPTION '对局已开始，不能变更成员';
  END IF;
  IF p_op = 'close' THEN
    IF v_room.host_id <> v_uid THEN
      RAISE EXCEPTION '只有房主可以解散房间' USING ERRCODE = '42501';
    END IF;
    UPDATE public.rooms SET status = 'closed' WHERE id = p_room_id;
    RETURN jsonb_build_object('closed', true);
  ELSIF p_op = 'leave' THEN
    IF v_room.host_id = v_uid THEN
      UPDATE public.rooms SET status = 'closed' WHERE id = p_room_id;
      RETURN jsonb_build_object('closed', true);
    END IF;
    DELETE FROM public.room_members WHERE room_id = p_room_id AND uid = v_uid;
    IF NOT FOUND THEN
      RAISE EXCEPTION '你不在这个房间里';
    END IF;
    RETURN jsonb_build_object('left', true);
  ELSIF p_op = 'remove' THEN
    IF v_room.host_id <> v_uid THEN
      RAISE EXCEPTION '只有房主可以移除成员' USING ERRCODE = '42501';
    END IF;
    DELETE FROM public.room_members
    WHERE id = p_member AND room_id = p_room_id AND uid <> v_room.host_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION '成员已变动';
    END IF;
    RETURN jsonb_build_object('removed', true);
  END IF;
  RAISE EXCEPTION '未知操作';
END
$$;

-- 11. 转让房主（原房主保留座位，需要重新准备）
CREATE OR REPLACE FUNCTION public.room_transfer(p_room_id bigint, p_member bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid    text := auth.uid();
  v_room   public.rooms;
  v_target public.room_members;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status <> 'waiting' THEN
    RAISE EXCEPTION '房间不在等待中';
  END IF;
  IF v_room.host_id <> v_uid THEN
    RAISE EXCEPTION '只有房主可以转让' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_target FROM public.room_members WHERE id = p_member AND room_id = p_room_id;
  IF NOT FOUND OR v_target.uid = v_uid THEN
    RAISE EXCEPTION '成员已变动';
  END IF;
  IF NOT v_target.ready THEN
    RAISE EXCEPTION '对方尚未准备';
  END IF;
  UPDATE public.rooms SET host_id = v_target.uid WHERE id = p_room_id;
  UPDATE public.room_members SET ready = false WHERE room_id = p_room_id AND uid = v_uid;
  RETURN jsonb_build_object('host_id', v_target.uid);
END
$$;

-- 12. 等待区心跳：房主暂离 20 秒提示，满 60 秒自动交接给在线且已准备的最早成员
CREATE OR REPLACE FUNCTION public.waiting_pulse(p_room bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid       text := auth.uid();
  v_room      public.rooms;
  v_host_seen timestamptz;
  v_elapsed   numeric;
  v_next_uid  text;
  v_old_host  text;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  UPDATE public.room_members SET last_seen = now() WHERE room_id = p_room AND uid = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION '你不在这个房间里';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room;
  IF NOT FOUND OR v_room.status <> 'waiting' OR v_room.host_id = v_uid THEN
    RETURN -1;
  END IF;
  SELECT last_seen INTO v_host_seen FROM public.room_members
  WHERE room_id = p_room AND uid = v_room.host_id;
  IF v_host_seen IS NULL THEN
    RETURN -1;
  END IF;
  v_elapsed := extract(epoch FROM (now() - v_host_seen));
  IF v_elapsed < 20 THEN
    RETURN -1;
  END IF;
  SELECT uid INTO v_next_uid FROM public.room_members
  WHERE room_id = p_room AND uid <> v_room.host_id AND ready
    AND last_seen > now() - interval '25 seconds'
  ORDER BY id
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN -1;
  END IF;
  IF v_elapsed >= 60 THEN
    v_old_host := v_room.host_id;
    UPDATE public.rooms SET host_id = v_next_uid WHERE id = p_room;
    UPDATE public.room_members SET ready = false
    WHERE room_id = p_room AND uid = v_old_host;
    RETURN -1;
  END IF;
  RETURN greatest(0, ceil(60 - v_elapsed))::integer;
END
$$;

-- 13. 对局初始状态：座位、种子、人数、成员名由服务端给出
CREATE OR REPLACE FUNCTION public.room_state(p_room_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid     text := auth.uid();
  v_room    public.rooms;
  v_me      public.room_members;
  v_names   jsonb;
  v_actions jsonb;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '房间不存在';
  END IF;
  SELECT * INTO v_me FROM public.room_members WHERE room_id = p_room_id AND uid = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION '你不在这个房间里' USING ERRCODE = '42501';
  END IF;
  IF v_room.status <> 'playing' THEN
    RAISE EXCEPTION '房间尚未开局';
  END IF;
  UPDATE public.room_members SET last_seen = now() WHERE id = v_me.id;
  SELECT coalesce(jsonb_object_agg(m.seat::text, coalesce(m.name, '玩家')), '{}'::jsonb)
  INTO v_names
  FROM public.room_members m
  WHERE m.room_id = p_room_id AND m.seat IS NOT NULL;
  SELECT coalesce(
    jsonb_agg(jsonb_build_object('seq', a.seq, 'seat', a.seat, 'action', a.action) ORDER BY a.seq),
    '[]'::jsonb
  )
  INTO v_actions
  FROM public.room_actions a
  WHERE a.room_id = p_room_id;
  RETURN jsonb_build_object(
    'mySeat', v_me.seat,
    'seed', v_room.seed,
    'playerCount', v_room.player_count,
    'humans', (SELECT count(*) FROM public.room_members WHERE room_id = p_room_id AND seat IS NOT NULL),
    'names', v_names,
    'config', public.room_rules_config(v_room.config, false),
    'code', v_room.code,
    'actions', v_actions,
    -- 主动托管的座位（键为座位号）。客户端据此显示「托管中」角标，
    -- 并把这些座位当作 AI 席位由房间内任一设备代走。
    'autoSeats', (
      SELECT coalesce(jsonb_object_agg(m.seat::text, true), '{}'::jsonb)
      FROM public.room_members m
      WHERE m.room_id = p_room_id AND m.seat IS NOT NULL AND m.auto_play
    ),
    'turnSeconds', coalesce((v_room.config->>'turnSeconds')::integer, 30),
    'turnAuto', coalesce((v_room.config->>'turnAuto')::boolean, true)
  );
END
$$;

-- 14. 对局心跳：返回当前序号、离线/托管座位、本回合剩余秒数
--
-- 倒计时口径（与客户端 utils/room-config.js 必须一致）：
--   回合起点 = 最后一条动作的落库时间（没有动作时用 rooms.started_at）
--   remaining = 时限 − 已耗时；到达 0 即允许任一在线端代走
--   turnSeconds = 0 表示不限时，此时只有「离线满 60 秒」才会给 0
-- 已经托管的座位直接返回 0 —— 托管不该再等计时。
CREATE OR REPLACE FUNCTION public.room_pulse(p_room bigint, p_base integer, p_turn integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid        text := auth.uid();
  v_room       public.rooms;
  v_seq        integer;
  v_away       jsonb;
  v_auto       jsonb;
  v_target     public.room_members;
  v_turn_start timestamptz;
  v_elapsed    numeric;
  v_limit      integer;
  v_auto_on    boolean;
  v_remaining  integer := NULL;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  UPDATE public.room_members SET last_seen = now() WHERE room_id = p_room AND uid = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION '你不在这个房间里';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room;
  IF NOT FOUND THEN
    RAISE EXCEPTION '房间不存在';
  END IF;

  SELECT coalesce(max(seq), 0) INTO v_seq FROM public.room_actions WHERE room_id = p_room;
  SELECT coalesce(jsonb_object_agg(seat::text, true), '{}'::jsonb)
  INTO v_away
  FROM public.room_members
  WHERE room_id = p_room AND seat IS NOT NULL
    AND last_seen < now() - interval '25 seconds';
  SELECT coalesce(jsonb_object_agg(seat::text, true), '{}'::jsonb)
  INTO v_auto
  FROM public.room_members
  WHERE room_id = p_room AND seat IS NOT NULL AND auto_play;

  v_limit := coalesce((v_room.config->>'turnSeconds')::integer, 30);
  v_auto_on := coalesce((v_room.config->>'turnAuto')::boolean, true);

  IF p_turn IS NOT NULL AND p_turn >= 0 THEN
    SELECT * INTO v_target FROM public.room_members
    WHERE room_id = p_room AND seat = p_turn;

    IF FOUND THEN
      IF v_target.auto_play THEN
        -- 主动托管：立刻可代走，不必等计时
        v_remaining := 0;
      ELSE
        SELECT greatest(
                 coalesce(v_room.started_at, v_room.created_at),
                 coalesce(max(a.created_at), v_room.started_at, v_room.created_at)
               )
        INTO v_turn_start
        FROM public.room_actions a WHERE a.room_id = p_room;
        v_elapsed := extract(epoch FROM (now() - v_turn_start));

        IF v_limit > 0 THEN
          v_remaining := greatest(0, ceil(v_limit - v_elapsed))::integer;
        END IF;

        -- 掉线兜底两种情况都适用：不限时房间，或计时到点但房间关了自动托管
        IF v_target.last_seen < now() - interval '60 seconds'
           AND (v_limit = 0 OR NOT v_auto_on) THEN
          v_remaining := 0;
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'seq', v_seq, 'away', v_away, 'auto', v_auto, 'remaining', v_remaining,
    'turnSeconds', v_limit, 'turnAuto', v_auto_on
  );
END
$$;

-- 15. 落子：序号必须连续；真人座位只能本人操作，三种情况允许代走：
--       a) 该座位主动开启托管（auto_play）
--       b) 该座位离线满 60 秒
--       c) 本回合计时到点，且房间开启了「超时由 AI 托管」
--     判定全部由服务端算，客户端只提交 {type:'TIMEOUT'} 请求，
--     时间点不采信客户端上报 —— 否则改本机时钟就能替任意人落子。
CREATE OR REPLACE FUNCTION public.room_act(p_room_id bigint, p_seat integer, p_action jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid        text := auth.uid();
  v_room       public.rooms;
  v_target     public.room_members;
  v_base       integer;
  v_seq        integer;
  v_limit      integer;
  v_auto_on    boolean;
  v_turn_start timestamptz;
  v_elapsed    numeric;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND OR v_room.status <> 'playing' THEN
    RAISE EXCEPTION '对局不在进行中';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.room_members WHERE room_id = p_room_id AND uid = v_uid) THEN
    RAISE EXCEPTION '你不在这个房间里' USING ERRCODE = '42501';
  END IF;
  IF p_seat IS NULL OR p_seat < 0 OR p_seat >= v_room.player_count OR p_action IS NULL THEN
    RAISE EXCEPTION '座位不合法';
  END IF;
  SELECT * INTO v_target FROM public.room_members WHERE room_id = p_room_id AND seat = p_seat;

  -- 座位没人（AI 补位）直接放行；座位是别人时，只有三种情况允许代走。
  IF FOUND AND v_target.uid <> v_uid AND NOT v_target.auto_play THEN
    -- 未托管：只认「代走请求」，且必须确实掉线或确实到点
    IF coalesce(p_action->>'type', '') <> 'TIMEOUT' THEN
      RAISE EXCEPTION '不能替其他玩家操作' USING ERRCODE = '42501';
    END IF;
    v_limit := coalesce((v_room.config->>'turnSeconds')::integer, 30);
    v_auto_on := coalesce((v_room.config->>'turnAuto')::boolean, true);
    IF v_target.last_seen >= now() - interval '60 seconds' THEN
      IF v_limit <= 0 OR NOT v_auto_on THEN
        RAISE EXCEPTION '对方仍在线，且房间未开启超时托管';
      END IF;
      SELECT greatest(
               coalesce(v_room.started_at, v_room.created_at),
               coalesce(max(a.created_at), v_room.started_at, v_room.created_at)
             )
      INTO v_turn_start
      FROM public.room_actions a WHERE a.room_id = p_room_id;
      v_elapsed := extract(epoch FROM (now() - v_turn_start));
      IF v_elapsed < v_limit THEN
        RAISE EXCEPTION '本回合还没到时限（还剩 % 秒）',
          greatest(1, ceil(v_limit - v_elapsed))::integer;
      END IF;
    END IF;
  END IF;
  -- 已托管（auto_play）的座位：操作权在 AI，任何成员都可提交任意动作，不再校验。

  v_base := (p_action->>'base')::integer;
  IF v_base IS NULL THEN
    RAISE EXCEPTION '缺少序号';
  END IF;
  SELECT coalesce(max(seq), 0) INTO v_seq FROM public.room_actions WHERE room_id = p_room_id;
  IF v_base <> v_seq THEN
    RAISE EXCEPTION '提交未确认，请检查网络和最新回合';
  END IF;
  INSERT INTO public.room_actions (room_id, seq, seat, action)
  VALUES (p_room_id, v_seq + 1, p_seat, p_action);
  RETURN jsonb_build_object('seq', v_seq + 1);
END
$$;

-- 16. 切换托管：本人把自己的座位交给 AI（或收回）
--
-- 只改自己那一行，不能替别人托管 —— 托管等于交出操作权，
-- 让别人能远程把你挂上托管，就成了「合法抢你回合」的口子。
-- 对局中随时可切换（等待区也允许，便于开局前先挂上）。
CREATE OR REPLACE FUNCTION public.room_set_auto(p_room_id bigint, p_auto boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   text := auth.uid();
  v_room  public.rooms;
  v_me    public.room_members;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id = p_room_id;
  IF NOT FOUND OR v_room.status = 'closed' THEN
    RAISE EXCEPTION '房间不存在或已解散';
  END IF;
  SELECT * INTO v_me FROM public.room_members WHERE room_id = p_room_id AND uid = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION '你不在这个房间里' USING ERRCODE = '42501';
  END IF;
  -- 开局后必须已经排到座位，否则「托管」无处落地
  IF v_room.status = 'playing' AND v_me.seat IS NULL THEN
    RAISE EXCEPTION '你还没有座位';
  END IF;
  UPDATE public.room_members
  SET auto_play = coalesce(p_auto, false), last_seen = now()
  WHERE id = v_me.id;
  RETURN jsonb_build_object('auto', coalesce(p_auto, false));
END
$$;

-- 17. 再来一局：同房间所有成员按同一个旧房间只会得到同一个新房间
CREATE OR REPLACE FUNCTION public.room_rematch(p_old bigint)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid    text := auth.uid();
  v_room   public.rooms;
  v_code   text;
  v_new_id bigint;
  v_try    integer := 0;
BEGIN
  IF v_uid IS NULL OR v_uid = '' OR v_uid LIKE 'anon%' THEN
    RAISE EXCEPTION '请先登录' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_room FROM public.rooms WHERE id = p_old;
  IF NOT FOUND OR v_room.status <> 'playing' THEN
    RAISE EXCEPTION '房间不在对局中';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.room_members WHERE room_id = p_old AND uid = v_uid) THEN
    RAISE EXCEPTION '你不在这个房间里' USING ERRCODE = '42501';
  END IF;
  SELECT code INTO v_code FROM public.rooms WHERE rematch_of = p_old;
  IF v_code IS NOT NULL THEN
    RETURN v_code;
  END IF;
  LOOP
    v_try := v_try + 1;
    v_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.rooms WHERE code = v_code);
    IF v_try > 20 THEN
      RAISE EXCEPTION '房间号生成失败，请重试';
    END IF;
  END LOOP;
  INSERT INTO public.rooms (code, host_id, player_count, config, rematch_of)
  VALUES (v_code, v_uid, v_room.player_count, public.room_rules_config(v_room.config, true), p_old)
  ON CONFLICT (rematch_of) DO NOTHING
  RETURNING id INTO v_new_id;
  IF v_new_id IS NULL THEN
    SELECT code INTO v_code FROM public.rooms WHERE rematch_of = p_old;
    RETURN v_code;
  END IF;
  INSERT INTO public.room_members (room_id, uid, name)
  SELECT v_new_id, uid, name FROM public.room_members WHERE room_id = p_old;
  -- 旧房间保持 playing：未点再战的成员刷新或从大厅「继续上局」仍能回到原牌局。
  RETURN v_code;
END
$$;

-- 17. 函数执行权限：撤销 PUBLIC，只给登录角色
REVOKE EXECUTE ON FUNCTION
  public.is_room_member(bigint),
  public.room_create(text, integer, jsonb),
  public.room_join(text, text),
  public.room_set_ready(bigint, boolean),
  public.room_start(bigint),
  public.room_manage(bigint, text, bigint),
  public.room_transfer(bigint, bigint),
  public.waiting_pulse(bigint),
  public.room_state(bigint),
  public.room_pulse(bigint, integer, integer),
  public.room_act(bigint, integer, jsonb),
  public.room_set_auto(bigint, boolean),
  public.room_rematch(bigint)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  public.is_room_member(bigint),
  public.room_create(text, integer, jsonb),
  public.room_join(text, text),
  public.room_set_ready(bigint, boolean),
  public.room_start(bigint),
  public.room_manage(bigint, text, bigint),
  public.room_transfer(bigint, bigint),
  public.waiting_pulse(bigint),
  public.room_state(bigint),
  public.room_pulse(bigint, integer, integer),
  public.room_act(bigint, integer, jsonb),
  public.room_set_auto(bigint, boolean),
  public.room_rematch(bigint)
TO authenticated, anon;
