/**
 * 素材切图工具（开发用，不参与小程序打包）
 *
 * 把用户提供的三张素材图切成小程序可用的单件素材，输出到
 * miniprogram/assets/game/ui/。
 *
 * 包围盒由 tools/ 下的扫描脚本（逐像素比对背景色）得出，不是目测估算。
 * 背景色：各类素材-1 是米白 rgb(242,243,236)，各类素材-2 是深蓝 rgb(28,39,49)。
 * 两张图都是不透明 JPEG，需要转成带透明通道的 PNG —— sips 的
 * 「按颜色抠图」不可靠，所以统一用「四周外扩 + 背景色转透明」的
 * 像素处理（见 makeTransparent）。
 *
 * 用法：node tools/cut-assets.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const SRC_DIR = '/Users/test1/Downloads';
const WORK = '/tmp/cut';
const OUT = path.join(__dirname, '..', 'miniprogram', 'assets', 'game', 'ui');

// ---------------------------------------------------------------------------
// PNG 读写（只处理 8bit RGB/RGBA，非隔行）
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
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** 写 8bit RGBA PNG */
function writePng(file, width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
  fs.writeFileSync(file, png);
}

// ---------------------------------------------------------------------------
// 抠图：背景色 → 透明
// ---------------------------------------------------------------------------

/**
 * 把接近背景色的像素变透明。
 *
 * JPEG 有压缩噪点，所以用「色差和」阈值而不是精确匹配；
 * 阈值外的像素保留原色但做一次轻微的边缘羽化，避免留下一圈底色。
 *
 * @param {number} tol 色差和阈值，超过即视为背景
 */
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
      // 阈值附近做线性过渡，边缘不出现锯齿
      if (dist <= tol) rgba[d + 3] = 0;
      else if (dist <= tol * 1.6) rgba[d + 3] = Math.round(255 * (dist - tol) / (tol * 0.6));
      else rgba[d + 3] = 255;
    }
  }
  return { width, height, rgba };
}

/** 裁剪出 RGBA 子图 */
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

/** 写 8bit 调色板 PNG（索引色 + tRNS 透明表）。
 *
 * UI 素材色数很少（木纹、羊皮纸、蓝色牌面），真彩色 RGBA 每个像素占 4 字节，
 * 量化成 256 色索引后只占 1 字节，体积能再降一半左右，而肉眼看不出差别。
 * 透明像素统一映射到调色板里 alpha=0 的那一项。
 */
function writePngPalette(file, width, height, rgba) {
  // 量化：先收集出现过的颜色（中位切分太重，用「按 5bit 量化再合并」）
  const buckets = new Map();
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a < 8) { buckets.set('T', [0, 0, 0, 0]); continue; }
    // 5-6-5 量化，把相近颜色归到同一桶
    const key = ((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 2) << 5) | (rgba[i + 2] >> 3);
    const b = buckets.get(key);
    if (b) { b[0] += rgba[i]; b[1] += rgba[i + 1]; b[2] += rgba[i + 2]; b[3] += a; b[4]++; }
    else buckets.set(key, [rgba[i], rgba[i + 1], rgba[i + 2], a, 1]);
  }

  // 取出现次数最多的 255 个颜色 + 1 个透明色
  const list = [...buckets.entries()]
    .filter(([k]) => k !== 'T')
    .map(([k, v]) => ({ key: k, r: Math.round(v[0] / v[4]), g: Math.round(v[1] / v[4]), b: Math.round(v[2] / v[4]), n: v[4] }))
    .sort((x, y) => y.n - x.n)
    .slice(0, 255);

  const palette = [[0, 0, 0]]; // 索引 0 = 全透明
  const indexOf = new Map();
  list.forEach((c, i) => {
    indexOf.set(c.key, i + 1);
    palette.push([c.r, c.g, c.b]);
  });

  // 落选的颜色归到最近的那一项
  const nearest = (r, g, b) => {
    let best = 1, bestD = Infinity;
    for (let i = 1; i < palette.length; i++) {
      const d = (r - palette[i][0]) ** 2 + (g - palette[i][1]) ** 2 + (b - palette[i][2]) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  };

  const stride = width;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      let idx = 0;
      if (rgba[s + 3] >= 8) {
        const key = ((rgba[s] >> 3) << 10) | ((rgba[s + 1] >> 2) << 5) | (rgba[s + 2] >> 3);
        idx = indexOf.has(key) ? indexOf.get(key) : nearest(rgba[s], rgba[s + 1], rgba[s + 2]);
      }
      raw[y * (stride + 1) + 1 + x] = idx;
    }
  }

  const plte = Buffer.alloc(palette.length * 3);
  const trns = Buffer.alloc(palette.length);
  palette.forEach((c, i) => {
    plte[i * 3] = c[0];
    plte[i * 3 + 1] = c[1];
    plte[i * 3 + 2] = c[2];
    trns[i] = i === 0 ? 0 : 255;
  });

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 3; // 索引色
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
    chunk('tRNS', trns),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]));
}

/**
 * 等比缩放（box filter 面积平均）。
 *
 * 素材原图是 1752px 宽的高清图，直接切出来有 5.5MB，远超主包 2MB 上限。
 * 按实际显示尺寸的 2 倍（@2x 屏够用）缩放后体积降一个数量级。
 * 用面积平均而不是最近邻，避免缩小后出现锯齿。
 */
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
      // 源图中这个像素覆盖的范围
      const x0 = Math.floor(x * sx);
      const x1 = Math.min(img.width, Math.ceil((x + 1) * sx));
      const y0 = Math.floor(y * sy);
      const y1 = Math.min(img.height, Math.ceil((y + 1) * sy));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const s = (yy * img.width + xx) * 4;
          const al = img.rgba[s + 3] / 255;
          // 按 alpha 加权，透明像素不参与颜色平均（否则边缘会发灰）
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

// ---------------------------------------------------------------------------
// 素材清单：名字 + 包围盒（x0, y0, w, h）
// 坐标来自像素扫描，见文件头说明
// ---------------------------------------------------------------------------

const A1 = 'a1.png'; // 米白底：船、货箱、海盗船、骰子
const A2 = 'a2.png'; // 深蓝底：泊位牌、面板、米宝、硬币、股票卡、按钮
const BG_LIGHT = [242, 243, 236];
const BG_DARK = [28, 39, 49];

// 货箱在图里的顺序：参、蔻、丝、玉
const GOODS = ['ginseng', 'nutmeg', 'silk', 'jade'];
// 骰子颜色顺序：绿、红、蓝、黄（第一组静止，第二组带旋转光晕）
const DICE = ['green', 'red', 'blue', 'yellow'];

// 目标宽度（物理像素，按 @2x 屏的实际显示尺寸 ×2 留余量）。
// 1rpx 在 750px 设计稿下等于 1 物理像素（@2x），所以这里直接写 rpx 值的两倍以内。
// 超出显示尺寸的像素是浪费体积：原图切出来 5.5MB，按这个表缩放后降到 1MB 以内。
const TARGET_W = {
  ship_empty: 110,
  ship_jade: 110,
  ship_ginseng: 110,
  pirate: 100,
  berth_h1: 110, berth_h2: 110, berth_h3: 110,
  berth_d1: 110, berth_d2: 110, berth_d3: 110,
  panel_insurance: 150,
  panel_pilot: 150,
  badge_hm: 70,
  card_root: 110, card_jade: 110,
  btn_ev: 150, btn_loan: 150, btn_exit: 120, btn_roll: 160,
  plate_harbor: 170, plate_dock: 170,
  goods_ginseng: 64, goods_nutmeg: 64, goods_silk: 64, goods_jade: 64,
  die_green: 64, die_red: 64, die_blue: 64, die_yellow: 64,
  meeple_gold: 48, meeple_red: 48, meeple_purple: 48, meeple_cyan: 48, meeple_pink: 48,
  coin: 36
};

const ITEMS = [
  // ---- 各类素材-1 ----
  // 船：包围盒按「棕色船身像素」测得（不是整块扫描范围），
  // 原扫描范围 x 到 569/1143/1648 会把右侧的水花一起裁进来。
  { src: A1, name: 'ship_empty', box: [188, 146, 277, 666], bg: BG_LIGHT, tol: 34 },
  { src: A1, name: 'ship_jade', box: [709, 146, 279, 667], bg: BG_LIGHT, tol: 34 },
  { src: A1, name: 'ship_ginseng', box: [1215, 146, 278, 668], bg: BG_LIGHT, tol: 34 },
  { src: A1, name: 'pirate', box: [483, 1352, 233, 584], bg: BG_LIGHT, tol: 34 },

  // ---- 各类素材-2 ----
  { src: A2, name: 'berth_h1', box: [108, 433, 183, 319], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'berth_h2', box: [379, 433, 183, 319], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'berth_h3', box: [649, 433, 183, 319], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'berth_d1', box: [920, 433, 183, 319], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'berth_d2', box: [1190, 433, 183, 319], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'berth_d3', box: [1460, 433, 184, 319], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'panel_insurance', box: [104, 926, 362, 366], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'panel_pilot', box: [506, 926, 345, 366], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'badge_hm', box: [889, 926, 201, 366], bg: BG_DARK, tol: 30 },
  // 股票卡：素材里「人参」与「丝绸」是同一张根茎插画，只留两张，
  // 肉豆蔻也复用根茎卡面（三种根茎类货物共用一张）
  { src: A2, name: 'card_root', box: [918, 1472, 228, 330], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'card_jade', box: [1168, 1472, 229, 330], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'btn_ev', box: [103, 1973, 363, 124], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'btn_loan', box: [515, 1973, 364, 124], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'plate_harbor', box: [974, 1973, 316, 124], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'plate_dock', box: [1331, 1973, 316, 124], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'btn_exit', box: [103, 2124, 363, 134], bg: BG_DARK, tol: 30 },
  { src: A2, name: 'btn_roll', box: [504, 2124, 385, 134], bg: BG_DARK, tol: 30 }
];

// ⚠️ 刻意不切的素材：
//   title_card —— 文字「第一轮·放置船位」烤死在图里，阶段一变就不对；
//                  标题卡继续用 CSS 画，只借它的配色。
//   pirate2    —— 与 pirate 是同一艘船，两艘海盗船共用一张。
//   coin_5/10/20 —— 面额烤死在图里，而现金是任意数值；用 coin_1 做图标 + CSS 数字。

// 货箱、骰子、米宝、硬币按序列生成
GOODS.forEach((g, i) => {
  const x = [238, 578, 919, 1259][i];
  ITEMS.push({ src: A1, name: 'goods_' + g, box: [x, 938, 255, 257], bg: BG_LIGHT, tol: 34 });
});

DICE.forEach((d, i) => {
  const x = [138, 319, 500, 681][i];
  ITEMS.push({ src: A1, name: 'die_' + d, box: [x, 2051, 142, 150], bg: BG_LIGHT, tol: 34 });
});

// 米宝五个：黄、红、紫、青、粉 —— 对应座位色（与 board-view 的 SEAT_COLORS 顺序一致）
['gold', 'red', 'purple', 'cyan', 'pink'].forEach((c, i) => {
  const x = [107, 260, 412, 564, 716][i];
  ITEMS.push({ src: A2, name: 'meeple_' + c, box: [x, 1472, 116, 143], bg: BG_DARK, tol: 30 });
});

// 硬币：只切面额 1 的当图标（面额烤死在图里，现金是任意数值）
ITEMS.push({ src: A2, name: 'coin', box: [116, 1654, 126, 148], bg: BG_DARK, tol: 30 });

// ---------------------------------------------------------------------------
// 执行
// ---------------------------------------------------------------------------

fs.mkdirSync(OUT, { recursive: true });

const cache = {};
function load(src, bg, tol) {
  const key = src + '|' + tol;
  if (!cache[key]) {
    const img = readPng(path.join(WORK, src));
    cache[key] = makeTransparent(img, bg, tol);
  }
  return cache[key];
}

let total = 0;
ITEMS.forEach((it) => {
  const full = load(it.src, it.bg, it.tol);
  const [x0, y0, w, h] = it.box;
  const piece = resize(crop(full, x0, y0, w, h), TARGET_W[it.name]);
  const file = path.join(OUT, it.name + '.png');
  writePngPalette(file, piece.width, piece.height, piece.rgba);
  const size = fs.statSync(file).size;
  total += size;
  console.log(
    it.name.padEnd(18) + piece.width + 'x' + piece.height + '  ' + (size / 1024).toFixed(1) + 'KB'
  );
});

console.log('\n共 ' + ITEMS.length + ' 件，合计 ' + (total / 1024).toFixed(0) + 'KB → ' + OUT);
