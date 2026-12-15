/**
 * 大厅页离线预览（开发自检工具，不参与小程序打包）
 *
 * 用途：在浏览器里渲染 lobby 的 WXML/WXSS，检查背景接缝、布局与素材引用。
 * 与 tools/preview-board.js 同思路，但额外模拟「状态栏 + 微信胶囊」占位，
 * 因为大厅 Header 的定位依赖 --status-bar。
 *
 * 用法：node tools/preview-lobby.js [out.html]
 *   W=375 H=812  STATUS=44  SAFE=34
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'manila-trial');
const OUT = process.argv[2] || path.join(__dirname, '..', 'preview-lobby.html');
const WIDTH = parseInt(process.env.W || '375', 10);
const HEIGHT = parseInt(process.env.H || '812', 10);
const STATUS = parseInt(process.env.STATUS || '44', 10);
const SAFE = parseInt(process.env.SAFE || '34', 10);

// 素材路径用绝对 file:// 地址，输出到任何目录都能加载。
// （曾因为输出到 /tmp 时仍写相对路径，截图里的图片全部 404，误判成布局问题。）
const ROOT_HREF = 'file://' + path.join(__dirname, '..') + '/manila-trial/';

// ---------------------------------------------------------------------------
// 1) mock 小程序运行时，跑出页面 data
// ---------------------------------------------------------------------------

const storage = {};
global.wx = {
  getStorageSync: (k) => (k in storage ? storage[k] : ''),
  setStorageSync: (k, v) => { storage[k] = v; },
  showToast: () => {},
  showModal: () => {},
  navigateTo: () => {},
  switchTab: () => {},
  // 微信胶囊：真机右上角的位置，顶栏货币区要避开它
  getMenuButtonBoundingClientRect: () => ({ top: STATUS + 4, bottom: STATUS + 36, left: WIDTH - 94, right: WIDTH - 7, width: 87, height: 32 })
};
global.getApp = () => ({
  globalData: { statusBarHeight: STATUS, windowWidth: WIDTH, windowHeight: HEIGHT, safeBottom: SAFE },
  getSystem() { return this.globalData; }
});
global.getCurrentPages = () => [{ route: 'pages/lobby/lobby' }];

let pageObj = null;
global.Page = (obj) => { pageObj = obj; };

require(path.join(ROOT, 'pages/lobby/lobby.js'));
const page = pageObj;
page.data = JSON.parse(JSON.stringify(page.data || {}));
page.setData = function (patch) {
  Object.keys(patch).forEach((k) => { page.data[k] = patch[k]; });
};
page.onLoad();

// custom-tab-bar 的 data（页面通过 getTabBar 拿到）
const tabBarJs = fs.readFileSync(path.join(ROOT, 'custom-tab-bar/index.js'), 'utf8');
let tabObj = null;
global.Component = (obj) => { tabObj = obj; };
try {
  eval(tabBarJs);
} catch (e) {
  tabObj = null;
}
const tabData = tabObj && tabObj.data ? tabObj.data : { list: [] };

// ---------------------------------------------------------------------------
// 2) WXML → HTML（与 preview-board 同实现，复制以保持工具独立）
// ---------------------------------------------------------------------------

function evalExpr(expr, scope) {
  const src = expr.trim().replace(/^\{\{([\s\S]*)\}\}$/, '$1');
  // eslint-disable-next-line no-new-func
  const fn = new Function('s', 'with (s) { return (' + src + '); }');
  try { return fn(scope); } catch (e) { return undefined; }
}

function attrValue(raw, scope) {
  return raw.replace(/\{\{([^}]+)\}\}/g, (_, e) => {
    const v = evalExpr(e, scope);
    return v === undefined || v === null ? '' : String(v);
  });
}

function tokenize(src) {
  const clean = src.replace(/<!--[\s\S]*?-->/g, '');
  const tokens = [];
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
      nodes.push({ kind: 'el', name: tk.name, attrs, children: parseList() });
    }
    return nodes;
  }
  return parseList();
}

const SELF_CLOSING = { img: true };
const SKIP_ATTRS = /^(wx:|bind|catch|hover-)/;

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
  if (a['wx:for'] !== undefined) {
    const list = evalExpr(a['wx:for'], scope);
    const itemName = a['wx:for-item'] || 'item';
    const indexName = a['wx:for-index'] || 'index';
    if (!Array.isArray(list)) return '';
    return list.map((item, idx) => {
      const s = Object.assign({}, scope);
      s[itemName] = item;
      s[indexName] = idx;
      const child = { kind: 'el', name: node.name, attrs: Object.assign({}, a), children: node.children };
      delete child.attrs['wx:for'];
      delete child.attrs['wx:for-item'];
      delete child.attrs['wx:for-index'];
      delete child.attrs['wx:key'];
      return emitBody(child, s);
    }).join('');
  }
  return emitBody(node, scope);
}

function emitBody(node, scope) {
  const tag = node.name === 'image' ? 'img' : node.name;
  const attrs = [];
  Object.keys(node.attrs).forEach((k) => {
    if (SKIP_ATTRS.test(k)) return;
    if (k === 'src') {
      attrs.push('src="' + attrValue(node.attrs[k], scope).replace(/^\//, ROOT_HREF) + '"');
      return;
    }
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

function convertCss(css) {
  return css
    .replace(/(-?\d*\.?\d+)rpx/g, (_, n) => (parseFloat(n) * WIDTH / 750).toFixed(3) + 'px')
    .replace(/url\('\/assets\//g, "url('" + ROOT_HREF + "assets/")
    // 小程序的 page 是根元素，浏览器里没有 —— 映射到 .phone，
    // 否则 app.wxss 里 page 定义的 CSS 变量（--nav-h 等）全部失效，
    // 页面底部会按默认值留白（曾因此多出 11px 空洞）。
    .replace(/^page\s*\{/gm, '.phone {')
    // env(safe-area-inset-bottom) 浏览器不认，按 SAFE 环境变量替换
    .replace(/env\(safe-area-inset-bottom,\s*0px\)/g, SAFE + 'px');
}

function convertInline(html) {
  return html.replace(/style="([^"]*)"/g, (m, style) =>
    'style="' + style.replace(/(-?\d*\.?\d+)rpx/g, (_, n) => (parseFloat(n) * WIDTH / 750).toFixed(3) + 'px') + '"'
  );
}

const css = convertCss(
  fs.readFileSync(path.join(ROOT, 'app.wxss'), 'utf8') + '\n' +
  fs.readFileSync(path.join(ROOT, 'pages/lobby/lobby.wxss'), 'utf8') + '\n' +
  fs.readFileSync(path.join(ROOT, 'custom-tab-bar/index.wxss'), 'utf8')
);

const wxml = fs.readFileSync(path.join(ROOT, 'pages/lobby/lobby.wxml'), 'utf8');
const body = convertInline(emitList(buildTree(tokenize(wxml)), page.data));

// tabBar：WXML 里用 <view class="tab-item"> 之类，手工按 data 拼一份
const tabWxml = fs.readFileSync(path.join(ROOT, 'custom-tab-bar/index.wxml'), 'utf8');
const tabBody = convertInline(emitList(buildTree(tokenize(tabWxml)), tabData));

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>大厅预览</title>
<style>
${css}
html, body { margin: 0; padding: 0; background: #111; }
body { display: block; }
.phone { width: ${WIDTH}px; height: ${HEIGHT}px; position: relative; overflow: hidden; }
/* 无头 Chrome 有 500px 最小视口：375px 的手机容器若按视口 100% 撑开，
   .lobby 的 height:100vh 会按 500px 视口算宽，布局整体被撑宽、右侧被裁。
   这里把容器的宽高定死，让 vh/vw 在容器内解析成手机尺寸。 */
.phone .lobby { width: ${WIDTH}px; height: ${HEIGHT}px; }
/* 预览视口比手机宽时 fixed 会相对视口，小程序里是相对页面 */
.phone .tab-bar { position: absolute; }
.phone .mask { position: absolute; }
.phone img[data-mode="aspectFit"] { object-fit: contain; object-position: center; }
.phone img[data-mode="aspectFill"] { object-fit: cover; object-position: center; }
.phone img[data-mode="scaleToFill"] { object-fit: fill; }
</style>
</head>
<body>
<div class="phone">${body}${tabBody}</div>
</body>
</html>
`;

fs.writeFileSync(OUT, html, 'utf8');
console.log('已生成预览：' + OUT);
console.log(`视口 ${WIDTH}x${HEIGHT}，状态栏 ${STATUS}，安全区 ${SAFE}`);
