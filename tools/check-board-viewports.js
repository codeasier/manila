// node tools/check-board-viewports.js；可用 VERSION=trial SCENARIO=ops 单独复查。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const versions = process.env.VERSION ? [process.env.VERSION] : ['independent', 'trial'];
const scenes = process.env.SCENARIO ? [process.env.SCENARIO] :
  ['place', 'picked', 'ops', 'dismissed', 'announce', 'assets', 'log', 'more', 'rank'];
const sizes = [[320,568], [375,812], [414,896], [768,1024]];
if (process.argv[2]) throw Error('单个 HTML 无法复用到不同视口，请指定 VERSION 和 SCENARIO');

// 在各自的 iframe 内量测，不能用桌面窗口的媒体查询或坐标。
function measure(d, W, H, scene) {
  // 等价于入场及地图适配完成；播报保留预览指定的可读帧。
  for (const a of d.getAnimations()) {
    if (a.effect.getComputedTiming().endTime !== Infinity && a.playState !== 'paused') a.finish();
  }
  const errors = [];
  const all = s => [...d.querySelectorAll(s)];
  const rect = el => el.getBoundingClientRect();
  function need(s) {
    const el = d.querySelector(s);
    if (!el || !rect(el).width || !rect(el).height) throw Error('缺失或不可见 ' + s);
    return el;
  }
  const phone = need('.phone');
  const game = need('.game');
  const board = need('.board[data-fitted]');
  const b = rect(board);
  const status = Number(phone.dataset.status);
  const bottom = H - Number(phone.dataset.safe);
  if (d.defaultView.innerWidth !== W || d.defaultView.innerHeight !== H ||
      game.offsetWidth !== W || game.offsetHeight !== H || game.scrollWidth > W) errors.push('根尺寸异常');
  if (board.offsetHeight < 340) errors.push('牌桌过矮 ' + board.offsetHeight);
  if (rect(need('.topbar')).bottom > b.top + .5 || b.bottom > rect(need('.action')).top + .5) errors.push('牌桌被挤占');
  for (const el of all('.game *')) {
    const r = rect(el);
    if (r.left < -.5 || r.right > W + .5) errors.push('横向溢出 ' + el.className);
    if (el.parentNode === game && (r.top < -.5 || r.bottom > H + .5)) errors.push('纵向溢出 ' + el.className);
  }
  need('.board__bg');
  for (const img of d.images) if (!img.naturalWidth) errors.push('图片未加载 ' + img.className);
  function visible(el, hit = true) {
    const r = rect(el);
    if (!r.width || !r.height || r.top < status || r.bottom > bottom + .5 ||
        (r.right > W - 97 && r.top < status + 36)) errors.push('安全区/尺寸 ' + el.className);
    if (hit && !el.contains(d.elementFromPoint(r.x + r.width/2, r.y + r.height/2))) errors.push('遮挡 ' + el.className);
  }
  for (const s of ['.stagecard','.market','.sysmsg','.minebar','.actionbar']) visible(need(s), false);
  const masks = all('.mask');
  if (masks.length > 1) errors.push('遮罩叠加');
  if (['place','picked','announce','dismissed'].includes(scene)) {
    if (masks.length) errors.push('意外弹层');
    for (const s of ['.minebar','.utility','.sysmsg .log-link','.actionbar']) visible(need(s));
  }
  if (scene === 'place' || scene === 'picked') {
    need(scene === 'place' ? '.actionbar.is-hint' : '.is-picked');
    if (scene === 'picked') need('.is-placement .actionbar__s');
    visible(need('.action__row .actbtn'));
    need('.placing .is-legal');
    for (const el of all('.placing .is-legal')) {
      visible(el);
      if (rect(el).top < b.top || rect(el).bottom > b.bottom) errors.push('放置位被裁 ' + el.className);
    }
  } else if (scene === 'ops') {
    for (const s of ['.ops','.ops__close','.ops__high','.ops__step [data-v="-1"]',
      '.ops__step [data-v="1"]','.opsbtn--primary','.opsbtn--ghost']) visible(need(s));
    if (rect(need('.ops__step')).bottom > rect(need('.ops__body')).bottom + .5) errors.push('竞价步进器被裁');
  } else if (scene === 'dismissed') {
    need('.actionbar.is-gold:not(.is-open)');
  } else if (scene === 'announce') {
    const layer = need('.announce');
    const body = rect(need('.announce__body'));
    need('.announce__title');
    need('.announce__detail');
    const style = d.defaultView.getComputedStyle(layer);
    if (style.pointerEvents !== 'none' || Number(style.opacity) < .5 || body.top < b.top || body.bottom > b.bottom) errors.push('播报不可读或挡操作');
  } else if (scene === 'assets' || scene === 'log') {
    // 抽屉背景延伸到屏幕底部，滚动内容和关闭键必须在安全区内。
    if (rect(need('.info-drawer')).bottom > H + .5) errors.push('抽屉越界');
    visible(need('.info-close'));
    const scroll = need('.info-scroll');
    visible(scroll);
    need(scene === 'assets' ? '.assets__w' : '.logs .logline');
    if (rect(scroll).top < rect(need('.info-head')).bottom - .5 || scroll.scrollWidth > scroll.clientWidth) errors.push('抽屉内容溢出');
    scroll.scrollTop = scroll.scrollHeight;
    if (rect(scroll.lastElementChild).bottom > rect(scroll).bottom + 1) errors.push('抽屉末项不可达');
    visible(need('.info-close'));
  } else if (scene === 'rank') {
    const list = need('.ranks');
    const size = rect(need('.chipshare'));
    if (all('.rankrow').some(row => !row.querySelector('.chipshare'))) errors.push('玩家持股缺失');
    for (const chip of all('.chipshare')) {
      const box = rect(chip);
      if (box.width !== size.width || box.height !== size.height || chip.scrollWidth > chip.clientWidth) errors.push('股票尺寸或文字溢出');
    }
    list.scrollTop = list.scrollHeight;
    if (rect(list.lastElementChild).bottom > rect(list).bottom + 1) errors.push('末位玩家不可达');
    for (const el of all('.sheet--rank .btn')) visible(el);
  } else if (scene === 'more') {
    need('.moremenu__item');
    for (const el of all('.moremenu__item')) visible(el);
  }
  return [...new Set(errors)];
}

const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'board-vp-'));
const out = path.join(dir, 'preview.html');
const chrome = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let failed = 0;
try {
  for (const version of versions) for (const [w,h] of sizes) {
    const frames = scenes.map(scene => {
      execFileSync(process.execPath, [path.join(__dirname, 'preview-board.js'), out], {
        env: { ...process.env, VERSION: version, SCENARIO: scene, W: String(w), H: String(h) }, timeout: 15000
      });
      return fs.readFileSync(out, 'utf8').match(/<iframe [\s\S]*<\/iframe>/)[0];
    });
    fs.writeFileSync(out, `<!doctype html><meta charset="utf-8">${frames.join('')}
      <script>window.onload = () => {
        const scenes = ${JSON.stringify(scenes)};
        const results = [...document.querySelectorAll('iframe')].map((frame,i) => {
          try { return (${measure})(frame.contentDocument,${w},${h},scenes[i]); }
          catch(e) { return [e.message]; }
        });
        const pre = document.createElement('pre');
        pre.id = 'diag'; pre.textContent = encodeURIComponent(JSON.stringify(results)); document.body.append(pre);
      };</script>`);
    const dom = execFileSync(chrome, ['--headless','--disable-gpu','--virtual-time-budget=2500',
      '--dump-dom', pathToFileURL(out).href], { encoding:'utf8', stdio:['ignore','pipe','pipe'], maxBuffer: 32*1024*1024, timeout:30000 });
    const match = dom.match(/<pre id="diag">([^<]+)<\/pre>/);
    const results = match && JSON.parse(decodeURIComponent(match[1]));
    if (!results || results.length !== scenes.length) throw Error('量测结果缺失');
    console.log(version, `${w}x${h}`, results.map((errors,i) => {
      if (errors.length) failed++;
      return scenes[i] + ':' + (errors.join(',') || '✓');
    }).join(' '));
  }
} finally {
  fs.rmSync(dir, { recursive:true, force:true });
}
console.log(`${versions.length * sizes.length * scenes.length} 项，${failed} 项失败`);
process.exitCode = failed ? 1 : 0;
