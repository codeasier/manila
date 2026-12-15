/**
 * v2 素材切图工具（开发用，不参与小程序打包）
 *
 * 从「交互牌、股票素材-v2.jpeg」切出 13 件素材到 assets/game/ui/：
 *   2 张横幅（马尼拉港 / 黑市船坞）
 *   6 张泊位铭牌（到1/到2/到3 + 沉1/沉2/沉3，材质依次为木 / 银 / 金）
 *   3 张功能牌（保险 / 金领 / 银领）
 *   4 张股票卡（人参 / 玉石 / 丝绸 / 肉豆蔻）
 *
 * 包围盒由逐像素扫描得出（见 /tmp/v2/uiscan.js 的做法），不是目测估算。
 * 素材背景是深蓝黑 rgb(25,33,38)，用「背景色距离 + 线性过渡」转透明。
 *
 * ⚠️ 股票卡上的「5₱」与「x1」是画死在图里的，而股价会随黑市涨跌（0/5/10/20/30）、
 * 持股数也会变。界面用 CSS 角标叠在同位置显示真实值，把画死的文字盖住。
 *
 * 用法：node tools/cut-assets-v2.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const SRC = '/Users/test1/Downloads/交互牌、股票素材-v2.jpeg';
const WORK = '/tmp/v2';
const OUT = path.join(__dirname, '..', 'miniprogram', 'assets', 'game', 'ui');

// ---------------------------------------------------------------------------
// PNG 读写
// ---------------------------------------------------------------------------

function readPng(file) {
  const buf = fs.readFileSync(file);
  let pos = 8, width = 0, height = 0, colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.slice(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const line = raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 255;
    }
    cur.copy(out, y * stride);
    prev = cur;
  }
  return { width, height, bpp, data: out };
}

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, c]);
}

/** 背景色 → 透明。阈值附近线性过渡，边缘不出锯齿 */
function makeTransparent(img, bg, tol) {
  const { width, height, bpp, data } = img;
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * bpp;
      const d = (y * width + x) * 4;
      const r = data[s], g = data[s + 1], b = data[s + 2];
      const dist = Math.abs(r - bg[0]) + Math.abs(g - bg[1]) + Math.abs(b - bg[2]);
      rgba[d] = r;
      rgba[d + 1] = g;
      rgba[d + 2] = b;
      if (dist <= tol) rgba[d + 3] = 0;
      else if (dist <= tol * 1.6) rgba[d + 3] = Math.round(255 * (dist - tol) / (tol * 0.6));
      else rgba[d + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function crop(img, x0, y0, w, h) {
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((y0 + y) * img.width + (x0 + x)) * 4;
      const d = (y * w + x) * 4;
      out[d] = img.rgba[s];
      out[d + 1] = img.rgba[s + 1];
      out[d + 2] = img.rgba[s + 2];
      out[d + 3] = img.rgba[s + 3];
    }
  }
  return { width: w, height: h, rgba: out };
}

/** 等比缩放（box filter 面积平均，按 alpha 加权，透明像素不参与颜色平均） */
function resize(img, targetW) {
  if (!targetW || targetW >= img.width) return img;
  const scale = targetW / img.width;
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const out = Buffer.alloc(w * h * 4);
  const sx = img.width / w;
  const sy = img.height / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.min(img.width, Math.ceil((x + 1) * sx));
      const y0 = Math.floor(y * sy);
      const y1 = Math.min(img.height, Math.ceil((y + 1) * sy));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const s = (yy * img.width + xx) * 4;
          const al = img.rgba[s + 3] / 255;
          r += img.rgba[s] * al;
          g += img.rgba[s + 1] * al;
          b += img.rgba[s + 2] * al;
          a += img.rgba[s + 3];
          n++;
        }
      }
      const d = (y * w + x) * 4;
      const asum = a / 255;
      if (asum > 0) {
        out[d] = Math.round(r / asum);
        out[d + 1] = Math.round(g / asum);
        out[d + 2] = Math.round(b / asum);
      }
      out[d + 3] = Math.round(a / n);
    }
  }
  return { width: w, height: h, rgba: out };
}

/** 写 8bit 调色板 PNG（索引色 + tRNS）。UI 素材色数少，量化后体积减半 */
function writePngPalette(file, width, height, rgba) {
  const buckets = new Map();
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a < 8) { buckets.set('T', [0, 0, 0, 0, 1]); continue; }
    const key = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 2) << 5) | (rgba[i + 2] >> 3);
    const b = buckets.get(key);
    if (b) { b[0] += rgba[i]; b[1] += rgba[i + 1]; b[2] += rgba[i + 2]; b[3] += a; b[4]++; }
    else buckets.set(key, [rgba[i], rgba[i + 1], rgba[i + 2], a, 1]);
  }
  const list = [...buckets.entries()]
    .filter(([k]) => k !== 'T')
    .map(([k, v]) => ({ key: k, r: Math.round(v[0] / v[4]), g: Math.round(v[1] / v[4]), b: Math.round(v[2] / v[4]), n: v[4] }))
    .sort((x, y) => y.n - x.n)
    .slice(0, 255);

  const palette = [[0, 0, 0]];
  const indexOf = new Map();
  list.forEach((c, i) => { indexOf.set(c.key, i + 1); palette.push([c.r, c.g, c.b]); });

  const nearest = (r, g, b) => {
    let best = 1, bestD = Infinity;
    for (let i = 1; i < palette.length; i++) {
      const d = (r - palette[i][0]) ** 2 + (g - palette[i][1]) ** 2 + (b - palette[i][2]) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  };

  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      let idx = 0;
      if (rgba[s + 3] >= 8) {
        const key = ((rgba[s] >> 3) << 10) | ((rgba[s + 1] >> 2) << 5) | (rgba[s + 2] >> 3);
        idx = indexOf.has(key) ? indexOf.get(key) : nearest(rgba[s], rgba[s + 1], rgba[s + 2]);
      }
      raw[y * (width + 1) + 1 + x] = idx;
    }
  }

  const plte = Buffer.alloc(palette.length * 3);
  const trns = Buffer.alloc(palette.length);
  palette.forEach((c, i) => {
    plte[i * 3] = c[0]; plte[i * 3 + 1] = c[1]; plte[i * 3 + 2] = c[2];
    trns[i] = i === 0 ? 0 : 255;
  });

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 3; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('PLTE', plte), chunk('tRNS', trns),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))
  ]));
}

// ---------------------------------------------------------------------------
// 素材清单
// ---------------------------------------------------------------------------

// 目标宽度（物理像素，按 @2x 屏的实际显示尺寸留余量）。
// 1rpx 在 750px 设计稿下等于 1 物理像素（@2x），所以直接写 rpx 值。
// 超出显示尺寸的像素是浪费体积 —— 原图 2720px 宽，直接切会超主包上限。
const TARGET_W = {
  banner_harbor: 260, banner_dock: 260,
  berth_h1: 112, berth_h2: 112, berth_h3: 112,
  berth_d1: 112, berth_d2: 112, berth_d3: 112,
  panel_insurance: 116, panel_gold_pilot: 116, panel_silver_pilot: 116,
  card_ginseng: 100, card_jade: 100, card_silk: 100, card_nutmeg: 100
};

// 包围盒 [x0, y0, w, h]，来自逐像素扫描
const ITEMS = [
  // ---- 横幅 ----
  { name: 'banner_harbor', box: [565, 83, 614, 200] },
  { name: 'banner_dock', box: [1542, 83, 605, 200] },
  // ---- 泊位铭牌：木 / 银 / 金三级材质 ----
  { name: 'berth_h1', box: [471, 325, 211, 320] },
  { name: 'berth_h2', box: [764, 325, 212, 320] },
  { name: 'berth_h3', box: [1056, 325, 214, 320] },
  { name: 'berth_d1', box: [1450, 325, 210, 320] },
  { name: 'berth_d2', box: [1743, 325, 212, 320] },
  { name: 'berth_d3', box: [2035, 325, 214, 320] },
  // ---- 功能牌 ----
  { name: 'panel_insurance', box: [746, 701, 244, 337] },
  { name: 'panel_gold_pilot', box: [1236, 701, 246, 337] },
  { name: 'panel_silver_pilot', box: [1729, 701, 245, 337] },
  // ---- 股票卡 ----
  { name: 'card_ginseng', box: [672, 1084, 277, 377] },
  { name: 'card_jade', box: [1038, 1084, 277, 377] },
  { name: 'card_silk', box: [1404, 1084, 278, 377] },
  { name: 'card_nutmeg', box: [1771, 1084, 277, 377] }
];

const BG = [25, 33, 38];
const TOL = 34;

// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------

fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

const pngFile = path.join(WORK, 'ui.png');
if (!fs.existsSync(pngFile) || fs.statSync(pngFile).mtimeMs < fs.statSync(SRC).mtimeMs) {
  execFileSync('sips', ['-s', 'format', 'png', SRC, '--out', pngFile], { stdio: 'pipe' });
}

const full = makeTransparent(readPng(pngFile), BG, TOL);

let total = 0;
ITEMS.forEach((it) => {
  const [x0, y0, w, h] = it.box;
  const piece = resize(crop(full, x0, y0, w, h), TARGET_W[it.name]);
  const file = path.join(OUT, it.name + '.png');
  writePngPalette(file, piece.width, piece.height, piece.rgba);
  const size = fs.statSync(file).size;
  total += size;
  console.log(it.name.padEnd(20) + piece.width + 'x' + piece.height + '  ' + (size / 1024).toFixed(1) + 'KB');
});

console.log('\n共 ' + ITEMS.length + ' 件，合计 ' + (total / 1024).toFixed(0) + 'KB → ' + OUT);
