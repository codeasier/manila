/**
 * 本地存储封装
 * 统一管理玩家档案、设置与对局记录，避免各处直接调 wx.setStorageSync。
 * 所有金额单位均为「比索」整数。
 */

const KEYS = {
  PROFILE: 'manila_profile_v1',
  SETTINGS: 'manila_settings_v1',
  HISTORY: 'manila_history_v1',
  FAVORITES: 'manila_favorites_v1',
  META: 'manila_meta_v1'
};

const DEFAULT_PROFILE = {
  nickname: '马尼拉老船长',
  title: '资深大商贸',
  level: 18,
  exp: 0,
  coins: 32840,
  gold: 120,
  avatar: '/assets/lobby/avatar.png',
  stats: {
    games: 0,
    wins: 0,
    bestWealth: 0,
    totalWealth: 0
  }
};

const DEFAULT_SETTINGS = {
  sound: true,
  music: true,
  vibrate: true,
  animation: true,
  autoNextRound: false,
  confirmExit: true,
  // 对局偏好：开局设置页会写入，对局页读取
  aiLevel: 'normal',
  playerCount: 4
};

const DEFAULT_META = {
  announcementsRead: [],
  firstLaunchAt: 0
};

function read(key, fallback) {
  try {
    const v = wx.getStorageSync(key);
    if (v === '' || v === null || v === undefined) return fallback;
    return v;
  } catch (e) {
    console.warn('[store] 读取失败', key, e);
    return fallback;
  }
}

function write(key, value) {
  try {
    wx.setStorageSync(key, value);
    return true;
  } catch (e) {
    console.warn('[store] 写入失败', key, e);
    return false;
  }
}

/** 深合并默认值，保证新增字段在老数据上也能取到 */
function merge(defaults, saved) {
  if (saved === null || typeof saved !== 'object' || Array.isArray(saved)) {
    return JSON.parse(JSON.stringify(defaults));
  }
  const out = JSON.parse(JSON.stringify(defaults));
  Object.keys(saved).forEach((k) => {
    const dv = defaults[k];
    const sv = saved[k];
    if (dv && typeof dv === 'object' && !Array.isArray(dv) && sv && typeof sv === 'object' && !Array.isArray(sv)) {
      out[k] = merge(dv, sv);
    } else if (sv !== undefined) {
      out[k] = sv;
    }
  });
  return out;
}

const store = {
  KEYS,

  init() {
    // 首次启动补齐缺失的键，不覆盖已有数据
    if (!read(KEYS.PROFILE, null)) write(KEYS.PROFILE, DEFAULT_PROFILE);
    if (!read(KEYS.SETTINGS, null)) write(KEYS.SETTINGS, DEFAULT_SETTINGS);
    if (!read(KEYS.META, null)) {
      write(KEYS.META, Object.assign({}, DEFAULT_META, { firstLaunchAt: Date.now() }));
    }
    if (read(KEYS.HISTORY, null) === null) write(KEYS.HISTORY, []);
    if (read(KEYS.FAVORITES, null) === null) write(KEYS.FAVORITES, []);
  },

  // ---- 玩家档案 ----
  getProfile() {
    return merge(DEFAULT_PROFILE, read(KEYS.PROFILE, null));
  },
  saveProfile(patch) {
    const next = Object.assign({}, this.getProfile(), patch);
    write(KEYS.PROFILE, next);
    return next;
  },
  /** 增减货币，amount 可为负；返回是否成功 */
  addCoins(amount) {
    const p = this.getProfile();
    const next = p.coins + amount;
    if (next < 0) return false;
    this.saveProfile({ coins: next });
    return true;
  },

  // ---- 设置 ----
  getSettings() {
    return merge(DEFAULT_SETTINGS, read(KEYS.SETTINGS, null));
  },
  saveSettings(patch) {
    const next = Object.assign({}, this.getSettings(), patch);
    write(KEYS.SETTINGS, next);
    return next;
  },

  // ---- 对局记录 ----
  getHistory() {
    const list = read(KEYS.HISTORY, []);
    return Array.isArray(list) ? list : [];
  },
  getReplay(id) { return read('practice.review.'+id,null); },
  addHistory(record,log) {
    const list = this.getHistory();
    if(log && record.mode==='practice') {
      record.replay=write('practice.review.'+record.id,log);
      if(!record.replay) wx.showToast({title:'复盘保存失败',icon:'none'});
    }
    list.unshift(record);
    // 只保留最近 50 局，避免存储膨胀
    if(write(KEYS.HISTORY, list.slice(0, 50))) {
      list.slice(50).forEach(r=>{if(r.replay) wx.removeStorageSync('practice.review.'+r.id);});
    }
    return list;
  },
  clearHistory() {
    const old=this.getHistory();
    if(write(KEYS.HISTORY, [])) old.forEach(r=>{if(r.replay) wx.removeStorageSync('practice.review.'+r.id);});
    return [];
  },

  // ---- 收藏 ----
  getFavorites() {
    const list = read(KEYS.FAVORITES, []);
    return Array.isArray(list) ? list : [];
  },
  toggleFavorite(id) {
    const list = this.getFavorites();
    const i = list.indexOf(id);
    if (i >= 0) {
      list.splice(i, 1);
    } else {
      list.push(id);
    }
    write(KEYS.FAVORITES, list);
    return list;
  },
  isFavorite(id) {
    return this.getFavorites().indexOf(id) >= 0;
  },

  // ---- 元数据 ----
  getMeta() {
    return merge(DEFAULT_META, read(KEYS.META, null));
  },
  saveMeta(patch) {
    const next = Object.assign({}, this.getMeta(), patch);
    write(KEYS.META, next);
    return next;
  },

  /** 恢复出厂设置（保留昵称与头像） */
  resetAll() {
    const p = this.getProfile();
    write(KEYS.PROFILE, Object.assign({}, DEFAULT_PROFILE, {
      nickname: p.nickname,
      avatar: p.avatar
    }));
    write(KEYS.SETTINGS, DEFAULT_SETTINGS);
    this.clearHistory();
    write(KEYS.FAVORITES, []);
    write(KEYS.META, Object.assign({}, DEFAULT_META, { firstLaunchAt: Date.now() }));
  }
};

module.exports = store;
