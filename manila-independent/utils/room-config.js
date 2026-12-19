/**
 * 好友房间的对局规则配置（建房时由房主选定，开局后随 room_state 下发）
 *
 * 两个字段：
 *   turnSeconds  每步操作时限（秒）。0 = 不限时；默认 30
 *   turnAuto     超时后是否由 AI 代走一步。默认 true
 *
 * 为什么要单独一个模块：
 *   建房页（room）负责写入、对局页（game）负责读取，两边必须用同一套
 *   归一化口径。散在各自文件里，迟早会出现「建房选 45 秒、对局按 30 秒跑」
 *   这种各说各话的问题。
 *
 * ⚠️ 服务端读同一份字段（rooms.config->>'turnSeconds' / 'turnAuto'）。
 * 改动这里的取值或含义，必须同步改 cloud/schema.sql 的 room_pulse / room_act，
 * 否则会出现「界面还在倒计时、服务端已经允许代走」的不一致。
 */

/** 可选时限。放这里而不是页面里，是为了让测试能直接断言默认值 */
const TURN_LIMITS = [
  { value: 30, label: '30 秒' },
  { value: 45, label: '45 秒' },
  { value: 60, label: '60 秒' },
  { value: 90, label: '90 秒' },
  { value: 0, label: '不限时' }
];

const DEFAULT_TURN_SECONDS = 30;

/** 掉线兜底：离线满 60 秒仍可被代走，与云端 room_act 一致 */
const OFFLINE_AUTO = 60;

/** 合法时限集合（含 0），非法值一律回落到默认 */
const ALLOWED = TURN_LIMITS.map((t) => t.value);

/**
 * 把任意来源（本地选择、云端 config、URL）归一化成可信结构。
 * 字段缺失或非法都不报错，只回落到默认值 —— 建房配置读错不该让对局进不去。
 */
function normalize(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  let seconds = parseInt(cfg.turnSeconds, 10);
  if (!Number.isInteger(seconds) || ALLOWED.indexOf(seconds) < 0) seconds = DEFAULT_TURN_SECONDS;
  // turnAuto 只认明确的 false；undefined / 缺字段都按「开」处理，
  // 与「默认托管」的产品口径一致
  const auto = cfg.turnAuto !== false;
  return {
    seconds,
    limited: seconds > 0,
    // 不限时的房间即使勾了托管也没有「超时」可言，这里统一收成 false，
    // 避免服务端和界面各持一种理解
    auto: seconds > 0 && auto,
    // 写回云端的形状（rooms.config），字段名与 schema 保持一致
    config: { turnSeconds: seconds, turnAuto: seconds > 0 && auto, announceShare: cfg.announceShare === true }
  };
}

/** 计时文案：0 秒按「不限时」展示 */
function label(seconds) {
  const s = parseInt(seconds, 10);
  return s > 0 ? s + ' 秒/步' : '不限时';
}

// room_state.names 只包含真人；随机排座后，AI 可以出现在任意位置。
function isHuman(room, seat) {
  return seat >= 0 && (room.humanSeats
    ? Object.prototype.hasOwnProperty.call(room.humanSeats, seat)
    : seat < room.humanCount);
}

module.exports = { TURN_LIMITS, DEFAULT_TURN_SECONDS, OFFLINE_AUTO, normalize, label, isHuman };
