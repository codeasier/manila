/**
 * WXML 结构回归：把「构建器才发现」的错提前到本地测试
 *
 * 起因：建房页在 wx:if 与 wx:else 之间插了一张卡片，本地 19 组测试全绿，
 * 但小程序发布校验直接失败：
 *   pages/room/room.wxml:77:6 Bad attr `wx:else` with message:
 *   `wx:if not found, then something must be wrong`
 *
 * 这类错属于「模板语法」而非「逻辑」，原有测试（跑 JS）根本覆盖不到。
 * 这里直接跑 tools/check-wxml.js，两个工程各校验一遍。
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'tools', 'check-wxml.js');

['manila-trial', 'manila-independent'].forEach((proj) => {
  const dir = path.join(ROOT, proj);
  let out;
  try {
    out = execFileSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
  } catch (e) {
    // 脚本以非 0 退出 = 有结构错误，把详情带进断言消息
    throw new Error(`${proj} 的 WXML 结构有错：\n${e.stdout || e.message}`);
  }
  assert.match(out, /WXML 结构校验通过/, proj + ' 应校验通过');
  // 逐页都要有 ✓，防止脚本悄悄跳过某个页面
  const pages = out.match(/✓ pages\//g) || [];
  assert.ok(pages.length >= 9, `${proj} 校验到的页面数偏少：${pages.length}`);
});

console.log('两个工程的 WXML 条件分支与标签闭合全部合法');
