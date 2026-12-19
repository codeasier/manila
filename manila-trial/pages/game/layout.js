/**
 * 牌桌布局常量（单一数据源）
 *
 * ⚠️ v2 变化：三条 0–13 格航道**已经画在背景图上**（对局背景图-v2.jpeg），
 * 航道格不再是 CSS 画的色块，而是背景图的一部分。所以这里的坐标语义变了：
 *   - 航道/格位坐标 = **背景图内的百分比**（不是牌桌高度的百分比）
 *   - 地图层按牌桌实际高度等比缩放（见 mapFit），所有元素都相对它定位
 *
 * 背景图实测（750×1334，比例 1.7787）：
 *   航道横向：24.31%–37.97% / 43.14%–56.80% / 61.96%–75.56%
 *   13 格木牌：纵向 43.01%–45.48%
 *   0–12 格：纵向 45.48%–84.93%，每格 3.035%
 *
 * ⚠️ 改这里的任何数字，WXSS 会自动跟随（读 CSS 变量）。
 */

/** 背景图高宽比（750×1334 实测，不是 2720/1530 —— 两者比例相同，但以实测为准） */
const IMG_RATIO = 1334 / 750;

/** 背景图里三条航道的横向范围（占图宽百分比） */
const LANE = {
  left: [24.31, 43.14, 61.96],
  width: 13.73,
  cells: 14 // 0..13 共 14 格
};

/**
 * 背景图里航道的纵向范围（占图高百分比）。
 * top 是 13 格木牌的顶，cellsTop 是 0–12 格的顶（= 木牌底）。
 */
const TRACK = {
  top: 43.01, // 13 格木牌顶
  cellsTop: 45.48, // 0–12 格顶（13 格木牌底）
  bottom: 84.93, // 0 格底
  /** 0–12 格每格的高度（占图高百分比）= (84.93 − 45.48) / 13 */
  cellH: 3.035
};

/**
 * 港口 / 船坞横幅在背景图上的落点（占图宽/图高百分比）。
 * 顺应海岸线建筑微倾摆放：马尼拉港横幅略向左上倾、黑市船坞略向右上倾。
 */
const BANNER = {
  /** 横幅宽（占图宽百分比） */
  width: 30,
  /** 横幅高（占图高百分比） */
  height: 5.2,
  harbor: { x: 9, y: 11, rotate: -4 },
  dock: { x: 61, y: 11, rotate: 3 }
};

/**
 * 铭牌在背景图上的落点（占图宽/图高百分比）。
 *
 * 铭牌中心对准背景图里「栈道/泊位伸入海面的端头」—— 端头位置由逐像素
 * 扫描聚类得出（木色像素且下方 60px 内是海），不是目测：
 *   左上马尼拉港三条栈道：x 17.7%/24.8%/34.1%，y 31.5%/28.6%/23.9%
 *   右上黑市船坞三个泊位：x 62.8%/72.0%/77.8%，y 20.6%/25.5%/27.2%
 * 铭牌宽 8.4% 图宽、高约 7.2% 图高，所以 left = x − 4.2、top = y − 3.6，
 * 再整体下移一点让牌身压在栈道上而不是悬在端头上方。
 */
const BERTH = {
  /** 铭牌宽（占图宽百分比） */
  width: 8.4,
  /** 马尼拉港三条栈道（到1 最靠下、到3 最靠上，沿栈道向右上递增）。
   *  ⚠️ 相邻两块必须同时错开「宽 8.4% 图宽」与「高 7.2% 图高」，
   *  只错一个方向仍会重叠（曾因 dy=20 < 48px 而重叠）。 */
  harbor: {
    A: { x: 10.5, y: 30.0 },
    B: { x: 20.6, y: 25.5 },
    C: { x: 30.7, y: 20.8 }
  },
  /** 黑市船坞三个泊位（沉1 最靠左、沉3 最靠右，沿岸线向右下递减） */
  dock: {
    A: { x: 57.0, y: 18.0 },
    B: { x: 67.8, y: 22.5 },
    C: { x: 78.6, y: 27.0 }
  }
};

/** 功能牌：保险在左侧沿海建筑处，金领/银领在右侧海岸栈道纵向排列 */
const SIDE = {
  width: 8.4,
  insurance: { x: 2.6, y: 44.5 },
  goldPilot: { x: 86.5, y: 44.5 },
  silverPilot: { x: 86.5, y: 53.0 }
};

/** 两艘海盗船：13 格正上方 */
const PIRATE = {
  width: 7.2,
  captain: { x: 30.2, y: 31.0 },
  mate: { x: 60.4, y: 31.0 }
};

/**
 * 船体尺寸（rpx）。
 * ship_empty.png 实测比例 2.40（110×264），容器必须同比例，
 * 否则 aspectFit 会留白，甲板上的货舱位就会错位到船身外。
 *
 * ⚠️ 船头锚点（v3 修正）：素材的**船头尖端在最顶部**（逐像素实测：
 * y=0 行只有 14px 宽的尖角，中心 x=49.5% 船宽），船尾在底部。
 * 「船头标识当前位置」= 尖端（船顶边）对准当前格中心，
 * 船身向**下**拖在后面 —— 船向上航行，船尾必然落在更低的格子上。
 *
 * 尺寸保持 rpx：地图缩放走 .map 的 transform:scale，船在 .map 里，
 * 会跟着一起缩，所以这里不需要改成百分比。
 */
const SHIP = {
  width: 58,
  height: 139,
  /** 素材真实宽高比（110:264） */
  ratio: '58 / 139',
  /** 货舱位在船身上的纵向范围（占船高百分比），对齐素材甲板 */
  holdTop: 26,
  holdBottom: 12
};

/**
 * 船尾 EV 角标（.ev--ship）伸出船尾的高度（rpx）。
 * 船尾正下方居中挂出：font-size 20rpx × line-height 1.2 = 24rpx
 * + padding 上下 2rpx×2 + border 1rpx×2 + margin-top 2rpx ≈ 32rpx（取 32 留一点余量）。
 * mapFit 需要把它算进下界，否则 0 格船的 EV 会被牌桌底裁掉。
 */
const EV_TAIL_RPX = 32;

/**
 * 空船素材里 4 个凹槽的圆心（占船宽/船高的百分比）。
 * 逐像素聚类测得：两上（y 49.1%）、一中（64.4%）、一下（81.8%）。
 */
const HOLD_SLOTS = [
  { x: 31.8, y: 49.1 },
  { x: 67.3, y: 49.1 },
  { x: 49.5, y: 64.4 },
  { x: 49.5, y: 81.8 }
];

/** 3D 掷骰动画层：河道下方（0–3 格区域上方） */
const DICE_STAGE = {
  left: 26,
  top: 66,
  width: 48,
  height: 18
};

// ---------------------------------------------------------------------------
// 派生坐标
// ---------------------------------------------------------------------------

/** 某条航道中心在背景图里的横向百分比 */
function laneCenterX(lane) {
  return LANE.left[lane] + LANE.width / 2;
}

/**
 * 某一格在背景图里的纵向位置（占图高百分比）。
 * 格序 0 在最下，13 是顶部的木牌。
 *
 * @param {number} pos 格号 0..13
 * @param {'top'|'center'} [anchor] 返回格顶还是格中心
 */
function cellY(pos, anchor) {
  if (pos >= 13) {
    return anchor === 'top' ? TRACK.top : (TRACK.top + TRACK.cellsTop) / 2;
  }
  // 0–12 格：cellsTop 起，每格 cellH，格号越大越靠上
  const top = TRACK.cellsTop + (12 - pos) * TRACK.cellH;
  return anchor === 'top' ? top : top + TRACK.cellH / 2;
}

/**
 * 船的定位锚点：船头尖端落在哪一行（占图高百分比）。
 *
 * 「船头标识当前位置」= 船头尖端对准当前格**中心**，船身向下拖在后面。
 * 船向上航行，船尾必然落在更低的格子上 —— 所以这一行就是船的 top，
 * WXSS 不再额外上提船身（v2 曾用 margin-top:-ship-h 把船尾贴到格顶，
 * 导致船头指向高出 7 格的位置，与注释不符）。
 *
 * ⚠️ 副作用：船在 0 格时船尾会伸到航道底以下的 93.8% 图高处，
 * 牌桌必须留出这段高度（见 game.wxss 的 .board）。
 */
function shipBowY(pos) {
  return cellY(pos, 'center');
}

/** 泊位中心在背景图里的横向百分比 */
function berthCenterX(kind, key) {
  return (kind === 'harbor' ? BERTH.harbor[key] : BERTH.dock[key]).x + BERTH.width / 2;
}

/** 泊位中心在背景图里的纵向百分比 */
function berthCenterY(kind, key) {
  return (kind === 'harbor' ? BERTH.harbor[key] : BERTH.dock[key]).y + 5;
}

/** 泊位顶边在背景图里的纵向百分比 */
function berthTop(kind, key) {
  return (kind === 'harbor' ? BERTH.harbor[key] : BERTH.dock[key]).y;
}

/** 泊位 key → need（1..3） */
function needOf(key) {
  return { A: 1, B: 2, C: 3 }[key] || 1;
}

/** 海盗船中心 */
function pirateCenter(key) {
  const p = PIRATE[key];
  return { x: p.x + PIRATE.width / 2, y: p.y + 4 };
}

/** 功能牌中心 */
function sideCenter(kind) {
  const p = kind === 'insurance' ? SIDE.insurance : kind === 'goldPilot' ? SIDE.goldPilot : SIDE.silverPilot;
  return { x: p.x + SIDE.width / 2, y: p.y + 4 };
}

/**
 * 飘字 / 特效的落点（背景图内的百分比）。
 * 全部由上面的常量推导，不单独写死。
 */
const ANCHOR = {
  lane: [0, 1, 2].map((i) => ({ x: laneCenterX(i) })),
  harbor: { x: berthCenterX('harbor', 'B'), y: berthCenterY('harbor', 'B') },
  dock: { x: berthCenterX('dock', 'B'), y: berthCenterY('dock', 'B') },
  pirate: pirateCenter('captain'),
  pilot: sideCenter('goldPilot'),
  insurance: sideCenter('insurance'),
  market: { x: 50, y: 2 },
  dice: { x: DICE_STAGE.left + DICE_STAGE.width / 2, y: DICE_STAGE.top + DICE_STAGE.height / 2 }
};

/** 牌桌上的某个点位 → 飘字落点 */
function anchorOf(spot, lane) {
  if (!spot) return { x: 50, y: 50 };
  switch (spot.kind) {
    case 'cargo':
      return { x: laneCenterX(lane || 0), y: cellY(8, 'center') };
    case 'harbor':
      return { x: berthCenterX('harbor', spot.key), y: berthCenterY('harbor', spot.key) };
    case 'dock':
      return { x: berthCenterX('dock', spot.key), y: berthCenterY('dock', spot.key) };
    case 'pirate':
      return pirateCenter(spot.key);
    case 'pilot':
      return sideCenter(spot.key === 'big' ? 'goldPilot' : 'silverPilot');
    case 'insurance':
      return sideCenter('insurance');
    default:
      return { x: 50, y: 50 };
  }
}

/**
 * 生成注入到 .board 的 CSS 变量。
 * WXSS 里所有定位都写 var(--xxx)，不再出现裸百分比。
 */
function cssVars() {
  const v = {
    '--lane-width': LANE.width + '%',
    '--lane-0-left': LANE.left[0] + '%',
    '--lane-1-left': LANE.left[1] + '%',
    '--lane-2-left': LANE.left[2] + '%',
    '--track-top': TRACK.top + '%',
    '--track-cells-top': TRACK.cellsTop + '%',
    '--track-bottom': TRACK.bottom + '%',
    '--track-cell-h': TRACK.cellH + '%',
    '--berth-width': BERTH.width + '%',
    '--side-width': SIDE.width + '%',
    '--pirate-width': PIRATE.width + '%',
    '--ship-w': SHIP.width + 'rpx',
    '--ship-h': SHIP.height + 'rpx',
    '--ship-ratio': SHIP.ratio,
    '--hold-top': SHIP.holdTop + '%',
    '--hold-bottom': SHIP.holdBottom + '%',
    '--dice-stage-left': DICE_STAGE.left + '%',
    '--dice-stage-top': DICE_STAGE.top + '%',
    '--dice-stage-width': DICE_STAGE.width + '%',
    '--dice-stage-height': DICE_STAGE.height + '%'
  };
  ['A', 'B', 'C'].forEach((k) => {
    v['--harbor-' + k + '-left'] = BERTH.harbor[k].x + '%';
    v['--harbor-' + k + '-top'] = BERTH.harbor[k].y + '%';
    v['--dock-' + k + '-left'] = BERTH.dock[k].x + '%';
    v['--dock-' + k + '-top'] = BERTH.dock[k].y + '%';
  });
  v['--ins-left'] = SIDE.insurance.x + '%';
  v['--ins-top'] = SIDE.insurance.y + '%';
  v['--gold-pilot-left'] = SIDE.goldPilot.x + '%';
  v['--gold-pilot-top'] = SIDE.goldPilot.y + '%';
  v['--silver-pilot-left'] = SIDE.silverPilot.x + '%';
  v['--silver-pilot-top'] = SIDE.silverPilot.y + '%';
  v['--pirate-captain-left'] = PIRATE.captain.x + '%';
  v['--pirate-captain-top'] = PIRATE.captain.y + '%';
  v['--pirate-mate-left'] = PIRATE.mate.x + '%';
  v['--pirate-mate-top'] = PIRATE.mate.y + '%';
  v['--banner-width'] = BANNER.width + '%';
  v['--banner-height'] = BANNER.height + '%';
  v['--banner-harbor-left'] = BANNER.harbor.x + '%';
  v['--banner-harbor-top'] = BANNER.harbor.y + '%';
  v['--banner-harbor-rotate'] = BANNER.harbor.rotate + 'deg';
  v['--banner-dock-left'] = BANNER.dock.x + '%';
  v['--banner-dock-top'] = BANNER.dock.y + '%';
  v['--banner-dock-rotate'] = BANNER.dock.rotate + 'deg';
  return v;
}

/**
 * 地图层需要容纳的纵向范围。
 *
 * - 上界：顶部横幅（马尼拉港 / 黑市船坞）的顶边。上方是海面与装饰小船，可裁。
 * - 下界：0 格船的**船尾**。船头对准格中心后船身向下拖，
 *   船尾落在 `shipBowY(0) + 船高占比`，必须完整留在牌桌里。
 */
const VIEW = {
  /** 上界（占图高百分比）= 两张横幅里靠上的那张，再留一点余量 */
  top: Math.min(BANNER.harbor.y, BANNER.dock.y) - 1,
  /** 船尾与牌桌底的间隙（px） */
  pad: 4
};

/**
 * 操作栏的高度构成（rpx，实测值 @375 宽）。
 *
 * 牌桌是 flex:1 —— 选项组出现/消失会改变操作栏高度，牌桌高度跟着在
 * 497 / 467 / 438px 之间跳（实测）。缩放系数按**当前**牌桌高度算，
 * 配合 .map 的 transform 过渡，切换时平滑缩放，不裁切也不长期留白。
 */
const ACTION = {
  /** 无选项组时的高度（实测 39px = 78rpx） */
  baseRpx: 78,
  /** 每个选项组多占（实测 29.75px = 59.5rpx） */
  perGroupRpx: 59.5,
  /** 最多同时 2 组（领航员阶段：选船 + 选步数） */
  maxGroups: 2
};

/**
 * 地图层的缩放与偏移。
 *
 * 背景图 750×1334（比例 1.7787），图宽 = 牌桌宽时图高 = 牌桌宽 × 1.7787。
 *
 * ⚠️ v3：船头锚点改成「尖端对准格中心」后，船身向下拖、0 格船尾会伸到
 * 航道底以下（实测落在图高 93.84%）。而牌桌在多数屏幕上只够显示图高的
 * 75% 左右 —— 上界到船尾需要 82.8% 图高，缺口无法靠压缩上下栏补上
 * （实测把顶栏/座位条/操作栏/播报条/资产区全压到极限只多出 21px，
 * 而微信胶囊安全区 + 底部安全区已占死约 120px）。
 * 所以地图**整体等比缩放**：
 *
 *   跨度 = 船尾 − 上界（占图高百分比）
 *   scale = (牌桌高 − 间隙) ÷ (图高 × 跨度)    不超过 1
 *   图顶上移 = 图高 × scale × 上界
 *
 * 缩放后图宽小于牌桌宽，左右露出 .board 的底色（已调成海面深青色）。
 *
 * @param {number} boardW 牌桌宽度（px）
 * @param {number} boardH 牌桌高度（px，当前实际值）
 */
function mapFit(boardW, boardH) {
  const fullH = boardW * IMG_RATIO;
  // 船高按 rpx 给，换算成 px 后占图高的百分比
  const shipHpx = (SHIP.height * boardW) / 750;
  // 船尾下方还挂着 EV 角标（.ev--ship，见 game.wxss）：0 格时它比船尾再往下伸，
  // 不计入下界就会被牌桌底裁掉。高度按 CSS 实测（20rpx 字号 ×1.2 + 上下 2rpx padding + 2rpx 边框）≈ 28rpx。
  const evPx = (EV_TAIL_RPX * boardW) / 750;
  const tailPct = shipBowY(0) + ((shipHpx + evPx) / fullH) * 100;
  const spanPct = tailPct - VIEW.top;

  const scale = Math.min(1, (boardH - VIEW.pad) / ((fullH * spanPct) / 100));
  const top = -((fullH * scale) * VIEW.top) / 100;

  return { scale, top, fullH, tailPct, spanPct };
}

/** CSS 变量对象 → 内联 style 字符串 */
function cssVarString(boardW, boardH) {
  const v = cssVars();
  if (boardW && boardH) {
    const f = mapFit(boardW, boardH);
    v['--map-scale'] = f.scale.toFixed(4);
    v['--map-top'] = f.top.toFixed(2) + 'px';
  }
  return Object.keys(v)
    .map((k) => k + ':' + v[k])
    .join(';');
}

module.exports = {
  LANE,
  TRACK,
  BANNER,
  BERTH,
  SIDE,
  PIRATE,
  SHIP,
  EV_TAIL_RPX,
  HOLD_SLOTS,
  DICE_STAGE,
  ANCHOR,
  VIEW,
  ACTION,
  laneCenterX,
  cellY,
  shipBowY,
  berthCenterX,
  berthCenterY,
  berthTop,
  needOf,
  pirateCenter,
  sideCenter,
  anchorOf,
  mapFit,
  cssVars,
  cssVarString
};
