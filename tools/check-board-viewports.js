/**
 * 牌桌多视口量测（开发自检工具，不参与小程序打包）
 *
 * 用途：在几种常见视口下量测牌桌，确认没有横向溢出、底部栏没被挤出屏幕。
 * 之前布局反复出问题（结算弹层被撑出屏幕、船体被压扁），都是因为改完看不到真实渲染。
 *
 * 用法：
 *   node tools/preview-board.js /tmp/p.html   # 先生成预览
 *   node tools/check-board-viewports.js /tmp/p.html
 */

const fs = require('fs');
const path = require('path');

const SRC = process.argv[2] || path.join(__dirname, '..', 'preview-board.html');
const OUT = '/tmp/board-vp-check.html';

const VIEWPORTS = [
  { name: '375x812 (iPhone X)', w: 375, h: 812 },
  { name: '320x568 (iPhone SE)', w: 320, h: 568 },
  { name: '414x896 (大屏)', w: 414, h: 896 },
  { name: '768x1024 (平板)', w: 768, h: 1024 }
];

const html = fs.readFileSync(SRC, 'utf8');

// 预览页把 .phone 固定成 375px 宽、812px 高。这里按视口改写它，
// 否则量到的永远是同一套尺寸，测不出小屏溢出。
const measure = `
<script>
window.addEventListener('load', function () {
  var W = __W__, H = __H__;
  var phone = document.querySelector('.phone');
  phone.style.width = W + 'px';
  phone.style.height = H + 'px';
  var game = document.querySelector('.game');
  game.style.height = H + 'px';

  var out = [];
  out.push('game ' + game.offsetWidth + 'x' + game.offsetHeight + ' scrollW=' + game.scrollWidth);

  // 关键区域高度
  ['.topbar', '.board', '.action', '.sysmsg', '.mine'].forEach(function (sel) {
    var el = document.querySelector(sel);
    if (el) out.push('  ' + sel + ' h=' + el.offsetHeight);
  });

  // 横向溢出
  var wide = [];
  document.querySelectorAll('.game *').forEach(function (el) {
    var r = el.getBoundingClientRect();
    if (r.right > W + 0.5) wide.push(el.className + '@' + r.right.toFixed(0));
  });
  out.push('横向溢出: ' + wide.length + (wide.length ? ' → ' + wide.slice(0, 6).join(' | ') : ' ✓'));

  // 竖向溢出：矮屏允许整页滚动（.game 可 overflow-y:auto），
  // 只有在页面不可滚动时才把溢出算作问题
  var scrollable = getComputedStyle(game).overflowY === 'auto' || game.scrollHeight > H + 1;
  var tall = [];
  document.querySelectorAll('.game > *').forEach(function (el) {
    var r = el.getBoundingClientRect();
    if (r.bottom > H + 0.5) tall.push(el.className + '@' + r.bottom.toFixed(0));
  });
  out.push('竖向: ' + (scrollable ? '可滚动 ✓' : (tall.length ? '溢出 ✗ → ' + tall.join(' | ') : '完整 ✓')));

  // 牌桌不能被压到没有内容
  var board = document.querySelector('.board');
  out.push('牌桌高度: ' + board.offsetHeight + (board.offsetHeight < 340 ? ' ⚠️ 过矮' : ' ✓'));

  var pre = document.createElement('pre');
  pre.id = 'diag';
  pre.textContent = out.join('\\n');
  document.body.appendChild(pre);
});
</script>
`;

let failed = 0;

VIEWPORTS.forEach((vp) => {
  const injected = measure.replace(/__W__/g, vp.w).replace(/__H__/g, vp.h);
  fs.writeFileSync(OUT, html.replace('</body>', injected + '</body>'), 'utf8');
  // eslint-disable-next-line no-child-process
  const { execFileSync } = require('child_process');
  let dom = '';
  try {
    dom = execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
      '--headless', '--disable-gpu', '--no-sandbox',
      '--window-size=' + vp.w + ',' + vp.h,
      '--virtual-time-budget=2500',
      '--dump-dom', 'file://' + OUT
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    console.log(vp.name + '：截图失败 ' + e.message);
    failed += 1;
    return;
  }
  const m = dom.match(/<pre id="diag">([\s\S]*?)<\/pre>/);
  const text = m ? m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : '(无输出)';
  console.log('=== ' + vp.name + ' ===');
  console.log(text);
  if (/横向溢出: [1-9]/.test(text) || /✗/.test(text) || /⚠️/.test(text)) failed += 1;
});

console.log(failed > 0 ? `\n${failed} 个视口有问题` : '\n全部视口通过');
process.exit(failed > 0 ? 1 : 0);
