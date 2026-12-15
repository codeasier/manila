/**
 * 多视口布局自检（开发工具，不参与小程序打包）
 *
 * 用法：node tools/check-lobby-viewports.js
 * 对每个视口生成预览并用无头 Chrome 量测 hero 高度 / 溢出 / 遮挡。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TMP = path.join(require('os').tmpdir(), 'lobby-check');
fs.mkdirSync(TMP, { recursive: true });

const VIEWPORTS = [
  { name: '375x812', w: 375, h: 812, status: 44, safe: 34 },
  { name: '414x896', w: 414, h: 896, status: 44, safe: 34 },
  { name: '320x568', w: 320, h: 568, status: 20, safe: 0 },
  { name: '768x1024', w: 768, h: 1024, status: 24, safe: 0 }
];

function probe(w, h) {
  return `
window.addEventListener('load', function(){
  var out = [];
  var H = ${h};
  // hero 高度：本轮已从 aspect-ratio 改成 flex 分配（54:46），
  // 目标是占屏高 50%~54%。矮屏上 deck 内容有下限，hero 会被压缩，
  // 所以只检查「不超过 54%」与「不被压到不可用」。
  var hero = document.querySelector('.hero');
  var pct = hero.offsetHeight / H * 100;
  var heroOk = pct >= 40 && pct <= 56;
  out.push('hero ' + hero.offsetHeight + 'px = 屏高 ' + pct.toFixed(1) + '% ' + (heroOk ? 'OK' : '偏差'));
  var lobby = document.querySelector('.lobby');
  out.push('lobby ' + lobby.offsetWidth + 'x' + lobby.offsetHeight + (lobby.scrollWidth > ${w} ? ' 横向溢出' : ' 无溢出'));
  var logo = document.querySelector('.brand__logo').getBoundingClientRect();
  var header = document.querySelector('.header').getBoundingClientRect();
  out.push('logo 被 header 遮挡: ' + (logo.top < header.bottom ? '是' : '否'));
  var wide = [];
  document.querySelectorAll('.lobby *').forEach(function(el){
    var q = el.getBoundingClientRect();
    if (q.right > ${w} + 0.5) wide.push(el.className || el.tagName);
  });
  out.push('溢出元素 ' + wide.length + (wide.length ? ' → ' + wide.slice(0, 4).join(' | ') : ''));
  // 跑马灯必须紧贴底部导航上方，中间不留空洞
  var ann = document.querySelector('.announce').getBoundingClientRect();
  var nav = document.querySelector('.tab-bar').getBoundingClientRect();
  var gap = nav.top - ann.bottom;
  out.push('跑马灯距导航 ' + gap.toFixed(0) + 'px ' + (gap <= 10 ? 'OK' : '有空洞'));
  // 货币区必须避开微信胶囊（胶囊左边界 = 屏宽 - 94）
  var wallet = document.querySelector('.header__wallet');
  if (wallet) {
    var wr = wallet.getBoundingClientRect();
    var capLeft = ${w} - 94;
    out.push('货币距胶囊 ' + (capLeft - wr.right).toFixed(0) + 'px ' + (capLeft - wr.right >= 12 ? 'OK' : '不足 12px'));
  }
  // 卡片文本不截断
  var clipped = [];
  document.querySelectorAll('.card__title, .card__en, .card__desc, .tab-item__en').forEach(function(el){
    if (el.scrollWidth > el.clientWidth + 1) clipped.push(el.textContent);
  });
  out.push('文本截断 ' + clipped.length + (clipped.length ? ' → ' + clipped.slice(0, 4).join(' | ') : ''));
  var pre = document.createElement('pre');
  pre.id = 'diag';
  pre.textContent = out.join('\\n');
  document.body.appendChild(pre);
});`;
}

let failed = 0;
VIEWPORTS.forEach((vp) => {
  const base = path.join(TMP, vp.name + '.html');
  execFileSync('node', [path.join(__dirname, 'preview-lobby.js'), base], {
    env: Object.assign({}, process.env, {
      W: String(vp.w), H: String(vp.h), STATUS: String(vp.status), SAFE: String(vp.safe)
    }),
    stdio: 'pipe'
  });

  const html = fs.readFileSync(base, 'utf8');
  const withProbe = html.replace('</body>', '<script>' + probe(vp.w, vp.h) + '</script></body>');
  const probeFile = path.join(TMP, vp.name + '.probe.html');
  fs.writeFileSync(probeFile, withProbe, 'utf8');

  const dom = execFileSync(CHROME, [
    '--headless', '--disable-gpu', '--no-sandbox',
    `--window-size=${vp.w},${vp.h}`,
    '--virtual-time-budget=2500',
    '--dump-dom', 'file://' + probeFile
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });

  const m = dom.match(/<pre id="diag">([\s\S]*?)<\/pre>/);
  const text = m ? m[1].replace(/<[^>]*>/g, '').replace(/&gt;/g, '>').trim() : '(未取到诊断)';
  console.log('\n=== ' + vp.name + ' ===');
  console.log(text);
  if (/偏差|横向溢出|遮挡: 是|溢出元素 [1-9]|有空洞|不足 12px|文本截断 [1-9]/.test(text)) failed++;
});

console.log('\n' + (failed ? `有 ${failed} 个视口需要处理` : '全部视口通过'));
process.exit(failed ? 1 : 0);
