/**
 * 牌桌离线预览（开发自检工具，不参与小程序打包）
 *
 * 用途：把 pages/game 的 WXML/WXSS 在浏览器里渲染成静态快照，
 * 用来检查布局、配色与素材引用，避免「改完看不到真实效果」。
 *
 * 做法：
 * 1. 复用 tests/game-page.test.js 的 mock 思路，在 node 里跑 game.js 得到某一刻的 data；
 * 2. 把 WXML 里的小程序专有语法（wx:for / wx:if / {{}}）转成 HTML；
 * 3. rpx 按 750 基准换算成 px，输出单个 HTML 文件。
 *
 * 局限：只是近似渲染，不能替代微信开发者工具与真机。
 *
 * 用法：node tools/preview-board.js [out.html]
 *   VERSION=independent|trial SCENARIO=place|picked|ops|announce|assets|log|more|settle  N=4 SEED=7
 *   W=375 H=812   视口尺寸（rpx 按这个宽度换算，量测其它机型必须传）
 *
 * ⚠️ W/H 必须一起传：rpx 是按 WIDTH 烘焙成 px 的，只改 .phone 宽度而不重新烘焙，
 * 量到的仍是同一套布局（曾因此误判 320/414/768 三个视口「全部通过」）。
 */

const fs = require('fs');
const path = require('path');

const version = process.env.VERSION || 'independent';
if (!['independent','trial'].includes(version)) throw Error('VERSION 应为 independent 或 trial');
const ROOT = path.join(__dirname, '..', 'manila-' + version);
const OUT = process.argv[2] || path.join(__dirname, '..', 'preview-board.html');
const WIDTH = Number(process.env.W) || 375;
const HEIGHT = Number(process.env.H) || 812;

// 素材路径用绝对 file:// 地址，输出到任何目录都能加载。
// （曾因为输出到 /tmp 时仍写相对路径，截图里的图片全部 404，误判成布局问题。）
const ROOT_HREF = require('url').pathToFileURL(ROOT + path.sep).href;

// ---------------------------------------------------------------------------
// 1) mock 小程序运行时，跑出页面 data
// ---------------------------------------------------------------------------

// 状态栏 / 安全区高度按视口给默认值，可用环境变量覆盖。
// 320x568（iPhone SE 初代）没有刘海与底部安全区，其余默认 44 / 34。
const STATUS_H = process.env.STATUS_H !== undefined
  ? Number(process.env.STATUS_H)
  : (HEIGHT <= 600 ? 20 : 44);
const SAFE_B = process.env.SAFE_B !== undefined
  ? Number(process.env.SAFE_B)
  : (HEIGHT <= 600 ? 0 : 34);

const storage = {};
global.wx = {
  getStorageSync: (k) => (k in storage ? storage[k] : ''),
  setStorageSync: (k, v) => { storage[k] = v; },
  showToast: () => {},
  showModal: (o) => o.success && o.success({ confirm: false }),
  navigateTo: () => {},
  navigateBack: () => {},
  switchTab: () => {},
  // 微信胶囊：真机右上角的位置，用于校验顶部 HUD 的安全区避让。
  // 真机上胶囊固定离右边缘 10px、宽 87px、高 32px，所以要跟着视口宽度走，
  // 不能写死 375 的坐标 —— 否则量窄屏时避让逻辑等于没测。
  getMenuButtonBoundingClientRect: () => ({
    top: STATUS_H + 4,
    bottom: STATUS_H + 36,
    left: WIDTH - 97,
    right: WIDTH - 10,
    width: 87,
    height: 32
  })
};
global.getApp = () => ({
  globalData: {
    statusBarHeight: STATUS_H,
    windowWidth: WIDTH,
    windowHeight: HEIGHT,
    safeBottom: SAFE_B
  },
  getSystem() { return this.globalData; }
});
global.getCurrentPages = () => [{ route: 'pages/game/game' }];

let pageObj = null;
global.Page = (obj) => { pageObj = obj; };

require(path.join(ROOT, 'pages/game/game.js'));
const page = pageObj;
page.data = JSON.parse(JSON.stringify(page.data || {}));
page.setData = function (patch) {
  Object.keys(patch).forEach((k) => { page.data[k] = patch[k]; });
};

const E = require(path.join(ROOT, 'engine/engine.js'));
const AI = require(path.join(ROOT, 'engine/ai.js'));

/** 把对局推进到指定条件，方便截取不同画面 */
function advanceTo(predicate, maxSteps) {
  let steps = 0;
  while (!predicate(page.game) && steps++ < (maxSteps || 3000)) {
    const g = page.game;
    if (g.phase === E.PHASE.GAME_OVER) break;
    if (g.phase === E.PHASE.PRICE_UP) { page.onNextVoyage(); continue; }
    const seat = E.currentSeat(g);
    // pilot 场景：放置阶段把领航员席位都占掉，且让玩家（0 号）占「小领航员」——
    // 领航员队列是小领航员先动，这样才会轮到玩家操作、出现 2 个选项组。
    if (g.phase === E.PHASE.PLACE && process.env.SCENARIO === 'pilot') {
      const want = seat === 0 ? 'small' : 'big';
      const free = g.vs.pilotSeats[want] === null ? want : ['big', 'small'].find((k) => g.vs.pilotSeats[k] === null);
      if (free) {
        E.apply(g, { type: 'PLACE', seat, spot: { kind: 'pilot', key: free } });
        continue;
      }
    }
    const act = AI.decide(g, seat, page.levels[seat], page.rng);
    if (!act) break;
    E.apply(g, act);
  }
  page.resetDisp();
  page.render();
}

const scenario = process.env.SCENARIO || 'place';
page.onLoad({ n: process.env.N || '4', level: 'normal', seed: process.env.SEED || '7', anim: '0' });

if (scenario === 'place' || scenario === 'picked') {
  advanceTo((g) => g.phase === E.PHASE.PLACE && E.currentSeat(g) === 0);
  if (scenario === 'picked') {
    const lane = page.data.lanes.find(l => l.legal);
    page.onSpotTap({ currentTarget: { dataset: { kind: 'cargo', goods: lane.goods } } });
    if (!page.data.placement) throw Error('未进入放置确认');
  }
} else if (scenario === 'move') {
  advanceTo((g) => g.phase === E.PHASE.MOVE && !!g.vs.dice);
} else if (scenario === 'rank') {
  advanceTo(g => g.phase === E.PHASE.GAME_OVER);
  page.render();
} else if (scenario === 'settle') {
  advanceTo((g) => g.phase === E.PHASE.PRICE_UP || g.phase === E.PHASE.GAME_OVER);
} else if (scenario === 'roll') {
  // 掷骰动画进行中：看 3D 骰子特效层与船移动表现
  advanceTo((g) => g.phase === E.PHASE.MOVE && E.currentSeat(g) === 0);
  page.disp.diceStage = true;
  page.disp.rolling = true;
  page.disp.dice = [3, 5, 2];
  page.render();
} else if (scenario === 'board') {
  // 航程结束但收起结算弹层，看牌桌本身（停靠的船、泊位占用）
  advanceTo((g) => g.phase === E.PHASE.PRICE_UP || g.phase === E.PHASE.GAME_OVER);
  page.setData({ settleHidden: true, rankingHidden: true });
  page.render();
} else if (scenario === 'pilot') {
  // 领航员阶段：牌桌最矮（2 个选项组），是地图缩放的最坏情况
  advanceTo((g) => g.phase === E.PHASE.PILOT && E.currentSeat(g) === 0);
} else if (scenario === 'announce') {
  // 操作播报：看大屏提示的位置与可读性
  advanceTo((g) => g.phase === E.PHASE.PLACE && E.currentSeat(g) === 0);
  page.disp.announce = { key: 1, who: '玛丽亚', title: '放置帮众', detail: '人参货舱 · 花费 1', tone: 'act' };
  page.render();
} else if (scenario === 'ops') {
  // 操作弹窗：轮到我出价的悬浮弹窗（局部信息决策）
  advanceTo((g) => g.phase === E.PHASE.AUCTION && E.currentSeat(g) === 0);
  page.sheetDismissed = false;
  page.render();
} else if (scenario === 'ops-cargo') {
  // 操作弹窗：港务长装货（四选三）
  advanceTo((g) => (g.phase === E.PHASE.HM_LOAD_CARGO || g.phase === E.PHASE.HM_PLACE_SHIPS) && E.currentSeat(g) === 0);
  page.game.phase = E.PHASE.HM_LOAD_CARGO;
  page.sheetDismissed = false;
  page.render();
} else if (scenario === 'pirate-board') {
  // 海盗登船船满（可挤人）：直接构造 13 格满员的局面，看「挤掉谁」二级选项
  const R = require(path.join(ROOT, 'engine/rules-data'));
  const g = page.game;
  const crew = R.GOODS.ginseng.slots.map((_, i) => ({ seat: 1 + (i % 3), slot: i, isPirate: false }));
  g.vs.ships = [
    { lane: 0, goods: 'ginseng', pos: 13, crew, arrived: false, docked: false, plundered: false, arrivedByPilot: false },
    { lane: 1, goods: 'silk', pos: 5, crew: [], arrived: false, docked: false, plundered: false, arrivedByPilot: false },
    { lane: 2, goods: 'jade', pos: 4, crew: [], arrived: false, docked: false, plundered: false, arrivedByPilot: false }
  ];
  g.vs.pirateSeats = { captain: 0, mate: null };
  g.phase = E.PHASE.PIRATE_BOARD;
  g.vs.boardQueue = [{ seat: 0, pirate: 'captain' }];
  g.vs.boardPos = 0;
  g.vs.boardLanes = [0];
  page.setData({ choicePick: { board: '0' } });
  page.sheetDismissed = false;
  page.render();
} else if (scenario === 'assets' || scenario === 'log') {
  // 资产弹窗：帮众 / 股票 / 骰子
  advanceTo((g) => g.phase === E.PHASE.PLACE && E.currentSeat(g) === 0);
  if (scenario === 'assets') page.onToggleAssets();
  else page.onToggleLog();
} else if (scenario === 'more') {
  // 更多菜单：收益估算 / 借款 / 日志 / 退出
  advanceTo((g) => g.phase === E.PHASE.PLACE && E.currentSeat(g) === 0);
  page.onToggleMore();
} else if (scenario === 'dismissed') {
  // 弹窗收起后的底栏：应显示「轮到你 · 出价 X」可点开
  advanceTo((g) => g.phase === E.PHASE.AUCTION && E.currentSeat(g) === 0);
  page.sheetDismissed = true;
  page.render();
} else if (scenario === 'turncue') {
  // 轮到别人：过场应压暗牌桌并居中大字
  advanceTo((g) => g.phase === E.PHASE.PLACE && E.currentSeat(g) !== 0);
  page.disp.turnCue = { key: 1, who: '老周', what: '放置手下', mine: false };
  page.render();
} else if (scenario === 'clock-mine') {
  // 我的回合 + 倒计时徽标：左上角阶段卡与过场里都应出现「剩 N 秒」
  advanceTo((g) => g.phase === E.PHASE.PLACE && E.currentSeat(g) === 0);
  page.setData({ clockLimit: 30, clockLeft: 24 });
  page.disp.turnCue = { key: 1, who: '你', what: '放置手下', mine: true };
  page.render();
  // 预览不走 syncClock（它会按 clockLimit 重新起表），这里直接钉住徽标
  page.setData({ turnClock: page.buildTurnClock(E.currentSeat(page.game), true, 24) });
} else if (scenario === 'clock-urgent') {
  // 最后 10 秒：徽标应转红
  advanceTo((g) => g.phase === E.PHASE.PLACE && E.currentSeat(g) === 0);
  page.setData({ clockLimit: 30, clockLeft: 7 });
  page.disp.turnCue = { key: 1, who: '你', what: '放置手下', mine: true };
  page.render();
  page.setData({ turnClock: page.buildTurnClock(E.currentSeat(page.game), true, 7) });
} else if (scenario === 'clock-other') {
  // 别人的回合：徽标只显示规则文案，不跳秒
  advanceTo((g) => g.phase === E.PHASE.PLACE && E.currentSeat(g) !== 0);
  page.setData({ clockLimit: 30, clockLeft: 30 });
  page.disp.turnCue = { key: 1, who: '老周', what: '放置手下', mine: false };
  page.render();
} else if (scenario === 'clock-none') {
  // 不限时：不应出现倒计时徽标
  advanceTo((g) => g.phase === E.PHASE.PLACE && E.currentSeat(g) === 0);
  page.setData({ clockLimit: 0, clockLeft: 0 });
  page.render();
} else if (scenario === 'turncue-mine') {
  // 轮到我自己：过场应更醒目（金色加粗描边）
  advanceTo((g) => g.phase === E.PHASE.PLACE && E.currentSeat(g) === 0);
  page.disp.turnCue = { key: 1, who: '你', what: '放置手下', mine: true };
  page.render();
} else if (scenario === 'start') {
  page.render();
} else throw Error('未知场景 ' + scenario);

// ---------------------------------------------------------------------------
// 2) WXML → HTML
// ---------------------------------------------------------------------------

const wxml = fs.readFileSync(path.join(ROOT, 'pages/game/game.wxml'), 'utf8');

function evalExpr(expr, scope) {
  // 属性值形如 "{{prices}}"，先剥掉外层花括号才是 JS 表达式
  const src = expr.trim().replace(/^\{\{([\s\S]*)\}\}$/, '$1');
  // eslint-disable-next-line no-new-func
  const fn = new Function('s', 'with (s) { return (' + src + '); }');
  try {
    return fn(scope);
  } catch (e) {
    return undefined;
  }
}

function attrValue(raw, scope) {
  return raw.replace(/\{\{([^}]+)\}\}/g, (_, e) => {
    const v = evalExpr(e, scope);
    return v === undefined || v === null ? '' : String(v);
  });
}

/** 标签化：把 WXML 切成 token 序列 */
function tokenize(src) {
  // 先去掉注释：注释里可能有 <view> 之类的字样，会打乱标签配对
  const clean = src.replace(/<!--[\s\S]*?-->/g, '');
  const tokens = [];
  // 属性允许「只有名字没有值」（如 wx:else / wx:key="*this" 之外的裸属性）
  const tagRe = /<(\/?)([a-zA-Z-]+)((?:\s+[a-zA-Z:_-]+(?:\s*=\s*"[^"]*")?)*)\s*(\/?)>/g;
  let last = 0;
  let m;
  while ((m = tagRe.exec(clean))) {
    if (m.index > last) tokens.push({ type: 'text', raw: clean.slice(last, m.index) });
    tokens.push({ type: m[1] ? 'close' : 'open', name: m[2], attrsRaw: m[3] || '', selfClose: !!m[4] });
    last = m.index + m[0].length;
  }
  if (last < clean.length) tokens.push({ type: 'text', raw: clean.slice(last) });
  return tokens;
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([a-zA-Z:_-]+)(?:\s*=\s*"([^"]*)")?/g;
  let am;
  while ((am = re.exec(raw))) {
    if (!am[1]) continue;
    attrs[am[1]] = am[2] === undefined ? '' : am[2];
  }
  return attrs;
}

function buildTree(tokens) {
  let pos = 0;
  function parseList() {
    const nodes = [];
    while (pos < tokens.length) {
      const tk = tokens[pos];
      if (tk.type === 'close') { pos++; break; }
      if (tk.type === 'text') {
        pos++;
        if (tk.raw.trim()) nodes.push({ kind: 'text', raw: tk.raw });
        continue;
      }
      pos++;
      const attrs = parseAttrs(tk.attrsRaw);
      if (tk.selfClose) { nodes.push({ kind: 'el', name: tk.name, attrs, children: [] }); continue; }
      const children = parseList();
      // HTML 注释里的内容会被 tokenizer 当成文本节点塞进来，这里统一丢弃
      nodes.push({ kind: 'el', name: tk.name, attrs, children });
    }
    return nodes;
  }
  return parseList();
}

const SELF_CLOSING = { img: true };
const SKIP_ATTRS = /^(wx:|bind|catch)/;

/**
 * 渲染一组兄弟节点。
 * wx:if / wx:elif / wx:else 是跨兄弟的链：前一个条件命中后，
 * 后面的 elif / else 都不能再渲染。逐节点独立判断会两个分支都出来。
 *
 * 另外：注释节点会破坏「节点顺序」的假设 —— WXML 注释夹在两个分支之间时，
 * 文本节点会打断 elif / else 链。这里只在遇到真正的元素节点时才延续链。
 */
function emitList(nodes, scope) {
  const out = [];
  let chainMatched = false;
  let inChain = false;

  nodes.forEach((node) => {
    if (node.kind === 'text') {
      const t = node.raw.trim();
      if (t.indexOf('<!--') === 0) return;
      out.push(attrValue(node.raw, scope).replace(/\s+/g, ' '));
      return;
    }

    const a = node.attrs;
    const isIf = a['wx:if'] !== undefined;
    const isElif = a['wx:elif'] !== undefined;
    const isElse = a['wx:else'] !== undefined;

    if (isIf) {
      inChain = true;
      chainMatched = !!evalExpr(a['wx:if'], scope);
      if (chainMatched) out.push(emitBody(node, scope));
      return;
    }
    if (isElif) {
      if (!inChain) { out.push(emitBody(node, scope)); return; }
      if (!chainMatched && evalExpr(a['wx:elif'], scope)) {
        chainMatched = true;
        out.push(emitBody(node, scope));
      }
      return;
    }
    if (isElse) {
      if (!inChain) { out.push(emitBody(node, scope)); return; }
      inChain = false;
      if (!chainMatched) out.push(emitBody(node, scope));
      chainMatched = false;
      return;
    }

    inChain = false;
    chainMatched = false;
    out.push(emitNode(node, scope));
  });

  return out.join('');
}

function emitNode(node, scope) {
  const a = node.attrs;

  // wx:for
  if (a['wx:for'] !== undefined) {
    const list = evalExpr(a['wx:for'], scope);
    const itemName = a['wx:for-item'] || 'item';
    const indexName = a['wx:for-index'] || 'index';
    if (!Array.isArray(list)) return '';
    return list.map((item, idx) => {
      const s = Object.assign({}, scope);
      s[itemName] = item;
      s[indexName] = idx;
      const child = {
        kind: 'el',
        name: node.name,
        attrs: Object.assign({}, a),
        children: node.children
      };
      delete child.attrs['wx:for'];
      delete child.attrs['wx:for-item'];
      delete child.attrs['wx:for-index'];
      delete child.attrs['wx:key'];
      return emitBody(child, s);
    }).join('');
  }

  return emitBody(node, scope);
}

function emit(node, scope) {
  if (node.kind === 'text') {
    const t = node.raw.trim();
    if (t.indexOf('<!--') === 0) return '';
    return attrValue(node.raw, scope).replace(/\s+/g, ' ');
  }
  return emitNode(node, scope);
}

function emitBody(node, scope) {
  if (node.name === 'block') return emitList(node.children, scope);
  const tag = node.name === 'image' ? 'img' : node.name;
  const attrs = [];
  Object.keys(node.attrs).forEach((k) => {
    if (SKIP_ATTRS.test(k)) return;
    if (k === 'src') { attrs.push('src="' + attrValue(node.attrs[k], scope).replace(/^\//, ROOT_HREF) + '"'); return; }
    if (k === 'mode') { attrs.push('data-mode="' + node.attrs[k] + '"'); return; }
    attrs.push(k + '="' + attrValue(node.attrs[k], scope) + '"');
  });
  const open = '<' + tag + (attrs.length ? ' ' + attrs.join(' ') : '') + '>';
  if (SELF_CLOSING[tag]) return open;
  return open + emitList(node.children, scope) + '</' + tag + '>';
}

// ---------------------------------------------------------------------------
// 3) WXSS → CSS
// ---------------------------------------------------------------------------

function convertCss(css, rootHref) {
  return css
    .replace(/env\(safe-area-inset-bottom\)/g, SAFE_B + 'px')
    .replace(/(-?\d*\.?\d+)rpx/g, (_, n) => (parseFloat(n) * WIDTH / 750).toFixed(3) + 'px')
    .replace(/url\('\/assets\//g, "url('" + rootHref + "assets/");
}

/** 内联 style 里的 rpx 同样要换算（layout.js 注入的 CSS 变量用的是 rpx） */
function convertInline(html, rootHref) {
  return html
    .replace(/style="([^"]*)"/g, (m, style) =>
      'style="' + style.replace(/(-?\d*\.?\d+)rpx/g, (_, n) => (parseFloat(n) * WIDTH / 750).toFixed(3) + 'px') + '"'
    )
    .replace(/src="\/assets\//g, 'src="' + rootHref + 'assets/');
}


const css = convertCss(
  fs.readFileSync(path.join(ROOT, 'app.wxss'), 'utf8') + '\n' +
  fs.readFileSync(path.join(ROOT, 'pages/game/game.wxss'), 'utf8'),
  ROOT_HREF
);

const body = convertInline(emitList(buildTree(tokenize(wxml)), page.data), ROOT_HREF);

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${version} · ${scenario}</title>
<style>
page, view, scroll-view { display:block; }
scroll-view[scroll-y] { overflow-y:auto; }
scroll-view[scroll-x] { overflow-x:auto; }
${css}
html, body { margin: 0; padding: 0; background: #111; }
body { display: block; }
.phone { width: ${WIDTH}px; height: ${HEIGHT}px; position: relative; overflow: hidden; }
/* 定格在播报可读帧，避免量测到入场或淡出后的空层。 */
.announce, .announce__body { animation-delay:-700ms; animation-play-state:paused; }
/* 模拟小程序的 mode="aspectFit"：等比缩放并居中，容器与图片比例不一致时留白 */
.phone img[data-mode="aspectFit"] { object-fit: contain; object-position: center; }
</style>
</head>
<body>
<page class="phone" data-safe="${SAFE_B}" data-status="${STATUS_H}">${body}</page>
<script>
// 与 onReady → fitBoard 一致，按实际剩余高度执行当前版本的布局算法。
const module = { exports: {} };
${fs.readFileSync(path.join(ROOT, 'pages/game/layout.js'), 'utf8')}
const board = document.querySelector('.board');
const rect = board.getBoundingClientRect();
board.style.cssText = module.exports.cssVarString(rect.width, rect.height)
  .replace(/(-?[\\d.]+)rpx/g, (_, n) => n * ${WIDTH} / 750 + 'px');
board.dataset.fitted = 'true';
${version === 'independent' && scenario === 'place' ? `
// 放置快照仅模拟触摸分发，选位不提交回合。
(() => {
  const module = {};
  ${fs.readFileSync(path.join(ROOT, 'pages/game/board-touch.js'), 'utf8')}
  const camera = board.querySelector('.camera');
  camera.style.touchAction = 'none';
  const wx = { createSelectorQuery: () => ({
    in() { return this; },
    selectAll(selector) { this.nodes = document.querySelectorAll(selector); return this; },
    boundingClientRect(cb) { this.cb = cb; return this; },
    exec() {
      this.cb(Array.from(this.nodes, n => ({ ...n.getBoundingClientRect().toJSON(),
        dataset: { ...n.dataset, legal: n.dataset.legal === 'true' } })));
    }
  }) };
  const preview = {
    ...module.exports, boardRect: rect, data: { isMyTurn: true, panelType: 'place' },
    placementStep: () => ${JSON.stringify(page.placementStep())},
    preferredPirate: () => ${!!page.preferredPirate()},
    setData(patch) {
      Object.assign(this.data, patch);
      camera.style.transform = patch.cameraStyle.split(';')[0].replace('transform:', '');
      camera.className = 'camera placing zoom-' + patch.boardZoom;
    },
    onSpotTap({ currentTarget: { dataset } }) {
      board.dataset.hit = dataset.kind + (dataset.goods || dataset.key || '');
    }
  };
  for (const event of ['start', 'move', 'end', 'cancel']) {
    camera.addEventListener('touch' + event, e => preview[event + 'BoardTouch'](e));
  }
})();` : ''}
</script>
</body>
</html>
`;

// 独立视口同时还原媒体查询、vw/vh 和 fixed；桌面窗口尺寸不参与排版。
const srcdoc = html.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
fs.writeFileSync(OUT, `<!doctype html><meta charset="utf-8"><title>${version} · ${scenario}</title>
<body style="margin:0;background:#111"><iframe style="display:block;border:0" width="${WIDTH}" height="${HEIGHT}" srcdoc="${srcdoc}"></iframe></body>`, 'utf8');
console.log('已生成预览：' + OUT);
console.log('场景：' + scenario + '，阶段：' + (page.data.phaseName || '') + '，航程：' + page.data.voyage);
