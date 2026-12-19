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

module.exports = {
  startBoardTouch(e) {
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
  },

  cancelBoardTouch() {
    this.gesture = null;
    this.blockBoardTap = true;
  },

  resetCamera() {
    this.gesture = null;
    this.camera = home;
    if (this.data.cameraStyle) this.setData({ cameraStyle: '', boardZoom: 'normal' });
  }
};
