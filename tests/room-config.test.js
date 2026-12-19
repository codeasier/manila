/**
 * 房间计时与托管配置的归一化测试
 *
 * 这套配置同时被三处消费：建房页写入、对局页读取、服务端 room_pulse / room_act
 * 判定。任何一处口径不一致都会变成「界面还在倒计时，别人已经能代走」这类
 * 看不见的错，所以这里把边界值钉死。
 */

const assert = require('node:assert/strict');
const RC = require('../manila-independent/utils/room-config');

let n = 0;
function ok(name, fn) {
  fn();
  n++;
  console.log('  ✓ ' + name);
}

console.log('房间计时与托管配置');

ok('默认 30 秒、默认开启托管', () => {
  const c = RC.normalize();
  assert.equal(c.seconds, 30);
  assert.equal(c.auto, true);
  assert.equal(c.limited, true);
  assert.deepEqual(c.config, { turnSeconds: 30, turnAuto: true, announceShare: false });
});

ok('空对象 / null / 非对象都回落到默认值', () => {
  [null, undefined, {}, 'abc', 42, []].forEach((raw) => {
    const c = RC.normalize(raw);
    assert.equal(c.seconds, 30, '输入 ' + JSON.stringify(raw));
    assert.equal(c.limited, true);
  });
});

ok('合法时限原样保留', () => {
  [45, 60, 90].forEach((s) => {
    const c = RC.normalize({ turnSeconds: s });
    assert.equal(c.seconds, s);
    assert.equal(c.limited, true);
  });
});

ok('数字字符串也能认（云端 jsonb 取出来可能是字符串）', () => {
  assert.equal(RC.normalize({ turnSeconds: '60' }).seconds, 60);
});

ok('不在选项里的时限回落到默认 30，而不是照单全收', () => {
  [15, 25, 31, 120, -30, 999].forEach((s) => {
    assert.equal(RC.normalize({ turnSeconds: s }).seconds, 30, '输入 ' + s);
  });
});

ok('不限时（0）关闭托管，config 里也写 0', () => {
  const c = RC.normalize({ turnSeconds: 0, turnAuto: true });
  assert.equal(c.seconds, 0);
  assert.equal(c.limited, false);
  assert.equal(c.auto, false, '没有计时就不存在超时，托管必须为假');
  assert.deepEqual(c.config, { turnSeconds: 0, turnAuto: false, announceShare: false });
});

ok('购股明细仅在明确开启时公开，不依赖计时开关', () => {
  const cfg = RC.normalize({ turnSeconds: 0, announceShare: true }).config;
  assert.equal(RC.normalize(cfg).config.announceShare, true);
  assert.equal(RC.normalize({ announceShare: 'false' }).config.announceShare, false);
});

ok('随机号位以真人名单为准，首位和中间均可由 AI 补位', () => {
  const room = { humanSeats: { 1: '甲', 3: '乙' }, humanCount: 2 };
  assert.deepEqual([0, 1, 2, 3].map(s => RC.isHuman(room, s)), [false, true, false, true]);
});

ok('turnAuto 只有明确的 false 才算关；缺字段按开处理', () => {
  assert.equal(RC.normalize({ turnSeconds: 30, turnAuto: false }).auto, false);
  assert.equal(RC.normalize({ turnSeconds: 30, turnAuto: true }).auto, true);
  assert.equal(RC.normalize({ turnSeconds: 30 }).auto, true, '缺字段应为开');
  assert.equal(RC.normalize({ turnSeconds: 30, turnAuto: 0 }).auto, true, '0 不等于明确关闭');
});

ok('toggle 文案：0 秒显示「不限时」', () => {
  assert.equal(RC.label(30), '30 秒/步');
  assert.equal(RC.label(0), '不限时');
  assert.equal(RC.label(), '不限时', '缺参不能拼出 undefined 秒/步');
});

ok('默认值就是选项里的第一项，避免默认值不在列表里', () => {
  assert.ok(RC.TURN_LIMITS.some((t) => t.value === RC.DEFAULT_TURN_SECONDS));
});

ok('归一化是幂等的（config 喂回去结果不变）', () => {
  const a = RC.normalize({ turnSeconds: 60, turnAuto: false });
  const b = RC.normalize(a.config);
  assert.deepEqual(b, a);
});

console.log('\n' + '='.repeat(50));
console.log('通过 ' + n + ' 项');
console.log('='.repeat(50));
