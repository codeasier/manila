// Keep the camera outside layout.js's map fit so pieces and artwork move together.
const home = { x: 0, y: 0, scale: 1 };

function focus(touches) {
  const [a, b = a] = touches;
  return {
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    span: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
  };
}

function bound(value, size, scale) {
  const limit = size * Math.max(0, scale - 1) / 2;
  return Math.max(-limit, Math.min(limit, value));
}

// 触点和渲染后的节点矩形均为视口 px，不再乘地图或相机比例。
function nearestHit(rects, point, piloting, pirate) {
  let best, fallback, delta, distance = Infinity, fallbackDistance = Infinity, deltaDistance = Infinity;
  for (const { left, top, width, height, dataset: ds } of rects) {
    if (!ds || !ds.kind || !width || !height) continue;
    if (piloting ? ds.kind !== 'cargo' && ds.kind !== 'delta' : ds.kind === 'delta') continue;
    const dx = Math.abs(point.x - left - width / 2);
    const dy = Math.abs(point.y - top - height / 2);
    if (dx > Math.max(22, width / 2) || dy > Math.max(22, height / 2)) continue;
    // 长船按中轴线计距，船头、船尾与船腹一样可选。
    const ship = ds.kind === 'cargo' || ds.kind === 'pirate';
    const d = Math.hypot(dx, ship ? Math.max(0, dy - Math.max(0, height - width) / 2) : dy);
    // 领航箭头叠在当前船身上时，该船已选中，优先选择位移。
    if (ds.kind === 'delta') {
      if (d < deltaDistance) { delta = ds; deltaDistance = d; }
      continue;
    }
    const legal = piloting || (ds.kind === 'pirate' ? pirate : ds.legal);
    if (legal && d < distance) {
      best = ds;
      distance = d;
    } else if (!legal && dx <= width / 2 && dy <= height / 2 && d < fallbackDistance) {
      // 仅直接点中非法位置时保留规则提示。
      fallback = ds;
      fallbackDistance = d;
    }
  }
  if (delta && (!best || best.lane === delta.lane || deltaDistance <= distance)) return delta;
  return best || fallback;
}

module.exports = {
  startBoardTouch(e) {
    this.pendingHit = null;
    this.blockBoardTap = true;
    this.gesture = {
      start: focus(e.touches), time: e.timeStamp, camera: this.camera || home,
      multi: e.touches.length > 1, moved: false
    };
  },

  moveBoardTouch(e) {
    const g = this.gesture;
    if (!g || !e.touches.length) return;
    const p = focus(e.touches);
    const { start, camera } = g;
    if (!g.multi && Math.hypot(p.x - start.x, p.y - start.y) < 8 && !g.moved) return;
    g.moved = true;
    const r = this.boardRect;
    if (!r || this.busy) return;
    const scale = start.span ? Math.max(0.65, Math.min(2.2, camera.scale * p.span / start.span)) : camera.scale;
    // Keep the map point under the pinch midpoint stationary until an edge is reached.
    const ratio = scale / camera.scale;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const x = bound(p.x - cx - (start.x - cx - camera.x) * ratio, r.width, scale);
    const y = bound(p.y - cy - (start.y - cy - camera.y) * ratio, r.height, scale);
    this.camera = { x, y, scale };
    const boardZoom = scale < 1 ? 'overview' : scale >= 1.4 ? 'detail' : 'normal';
    this.setData({ boardZoom, cameraStyle: `transform:translate(${x}px,${y}px) scale(${scale});transition:none;` });
  },

  endBoardTouch(e) {
    const g = this.gesture;
    this.gesture = null;
    if (!g || g.multi || g.moved || e.touches.length || !e.changedTouches.length) return;
    const p = focus(e.changedTouches);
    this.blockBoardTap = g.camera.scale < 1 || e.timeStamp - g.time >= 250 || Math.hypot(p.x - g.start.x, p.y - g.start.y) >= 8;
    if (this.blockBoardTap || this.busy || !this.data.isMyTurn) return;
    const piloting = this.data.panelType === 'pilot';
    if (!piloting && this.data.panelType !== 'place') return;
    const step = this.placementStep();
    this.pendingHit = p;
    wx.createSelectorQuery().in(this).selectAll('.berth,.sidecard,.pirate,.ship,.pilot-target')
      .boundingClientRect(rects => {
        if (this.pendingHit !== p || this.dead || this.busy || !this.data.isMyTurn || step !== this.placementStep()) return;
        this.pendingHit = null;
        const hit = nearestHit(rects || [], p, piloting, this.preferredPirate());
        if (!hit) return;
        const event = { currentTarget: { dataset: hit } };
        if (hit.kind === 'delta') this.onPilotTarget(event);
        else this.onSpotTap(event);
      }).exec();
  },

  cancelBoardTouch() {
    this.gesture = null;
    this.blockBoardTap = true;
  },

  resetCamera() {
    this.pendingHit = null;
    this.gesture = null;
    this.camera = home;
    if (this.data.cameraStyle) this.setData({ cameraStyle: '', boardZoom: 'normal' });
  }
};
