/**
 * 玩家资料：昵称 + 头像（本机头像 + 可跨设备的缩略图 + 云端同步）
 *
 * 两套头像的取舍（参考同机另一个项目的成熟做法）：
 *   avatarUrl  —— 本机文件路径（wx.env.USER_DATA_PATH），只给自己看，清晰、离线可用；
 *   avatarData —— 压到 120px 的 data URI，随资料上云，别人的设备靠它显示。
 * 微信选出的头像只是临时文件，路径发给别人必然加载失败，所以必须转 data URI。
 *
 * 所有云端失败都静默降级：资料是体验增强，不能因为网络问题让人进不了牌局。
 */

const store = require('./store');
const { cloud, getSession } = require('./cloud');

const TABLE = 'manila_profiles';
const MAX_AVATAR_CHARS = 24000; // 约 18KB，够 120px 方形看清五官
const CACHE_KEY = 'manila_avatars_v1';
const CACHE_TTL = 6 * 60 * 60 * 1000;

/* ---------------- 昵称过滤 ---------------- */

// 只在显示层过滤，不改存储：存量昵称无需迁移，日后放开某个字也不影响历史数据。
const SENSITIVE_CHARS = ['康'];

function maskName(name) {
  const s = name === undefined || name === null ? '' : String(name);
  if (!s) return s;
  let out = '';
  for (const ch of s) out += SENSITIVE_CHARS.indexOf(ch) >= 0 ? '*' : ch;
  return out;
}

/** 显示用昵称：过滤 → 截断 → 兜底 */
function displayName(name, fallback) {
  const masked = maskName(name).trim().slice(0, 12);
  return masked || fallback || '玩家';
}

/* ---------------- 头像本地处理 ---------------- */

/** 把微信临时头像存到用户目录，返回本机可用路径 */
function persistAvatar(tempPath, uid) {
  if (!tempPath) return '';
  if (typeof wx === 'undefined' || !wx.getFileSystemManager || !wx.env || !wx.env.USER_DATA_PATH) {
    return tempPath;
  }
  if (String(tempPath).indexOf(wx.env.USER_DATA_PATH) === 0) return tempPath;
  try {
    const fs = wx.getFileSystemManager();
    const dest = wx.env.USER_DATA_PATH + '/avatar-' + (uid || 'me') + '.jpg';
    try { fs.unlinkSync(dest); } catch (e) { /* 首次不存在 */ }
    fs.saveFileSync(tempPath, dest);
    return dest;
  } catch (e) {
    return tempPath;
  }
}

/** 压缩成 120px 并读成 base64 data URI；环境不支持时返回空串，上层回落预设头像 */
function encodeAvatar(path) {
  return new Promise((resolve) => {
    if (!path) return resolve('');
    if (typeof wx === 'undefined' || !wx.compressImage || !wx.getFileSystemManager) {
      return resolve('');
    }
    const read = (file) => {
      try {
        wx.getFileSystemManager().readFile({
          filePath: file,
          encoding: 'base64',
          success: (res) => {
            const uri = 'data:image/jpeg;base64,' + res.data;
            resolve(uri.length <= MAX_AVATAR_CHARS ? uri : '');
          },
          fail: () => resolve('')
        });
      } catch (e) { resolve(''); }
    };
    wx.compressImage({
      src: path,
      quality: 30,
      compressedWidth: 120,
      compressedHeight: 120,
      success: (res) => read(res.tempFilePath || path),
      fail: () => read(path)
    });
  });
}

/** 选完头像后一次性拿到「本机可显示路径 + 可上云缩略图」 */
function prepareAvatar(tempPath, uid) {
  const local = persistAvatar(tempPath, uid);
  return encodeAvatar(local || tempPath).then((data) => ({ avatarUrl: local, avatarData: data }));
}

/* ---------------- 云端同步 ---------------- */

function isSignedIn(session) {
  const uid = session && session.user && session.user.id;
  return !!uid && !session.user.isAnonymous && String(uid).indexOf('anon') !== 0;
}

/**
 * 当前登录用户的 id；未登录 / 匿名会话返回空串。
 * 页面上的其它模块（如联机座位头像）也要判断「资料归谁」，统一走这里，不各自猜会话结构。
 */
async function myUid() {
  try {
    const session = await getSession();
    if (!cloud || !isSignedIn(session)) return '';
    return session.user.id;
  } catch (e) {
    return '';
  }
}

/** 上传自己的资料。失败静默返回 ok:false，不阻断本机使用。 */
async function pushProfile(profile) {
  try {
    const session = await getSession();
    if (!cloud || !isSignedIn(session)) return { ok: false, reason: 'not-signed-in' };
    const uid = session.user.id;
    const { error } = await cloud.database.from(TABLE).upsert({
      uid,
      nickname: displayName(profile && profile.nickname, '玩家'),
      avatar_key: (profile && profile.avatarKey) || 'a0',
      avatar_data: (profile && profile.avatarData) || '',
      coins: Math.round(Number(profile && profile.coins) || 0),
      updated_at: new Date().toISOString()
    });
    if (error) return { ok: false, reason: error.message };
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: (e && e.message) || 'network' };
  }
}

/** 拉取自己的云端资料（换设备 / 重装后恢复） */
async function pullProfile() {
  try {
    const session = await getSession();
    if (!cloud || !isSignedIn(session)) return { ok: false, reason: 'not-signed-in' };
    const { data, error } = await cloud.database
      .from(TABLE)
      .select('nickname,avatar_key,avatar_data,coins')
      .eq('uid', session.user.id)
      .maybeSingle();
    if (error || !data) return { ok: false, reason: (error && error.message) || 'empty' };
    return { ok: true, profile: data };
  } catch (e) {
    return { ok: false, reason: (e && e.message) || 'network' };
  }
}

/* ---------------- 他人资料（联机席位头像） ---------------- */

function readCache() {
  try {
    const raw = wx.getStorageSync(CACHE_KEY);
    return raw && typeof raw === 'object' ? raw : {};
  } catch (e) { return {}; }
}

function writeCache(map) {
  try { wx.setStorageSync(CACHE_KEY, map); } catch (e) { /* 容量满时放弃缓存 */ }
}

/**
 * 按 uid 批量取资料。房间席位只放 uid：等待区每 2 秒轮询一次，
 * 把几 KB 的头像塞进房间行会让同步流量翻十几倍，所以单独查、单独缓存。
 *
 * @param {string[]} uids
 * @param {object} [opts] { fresh: true } 忽略缓存重新拉（对局页用：缓存不淘汰的话，
 *   玩家换了头像后别人 6 小时内看到的还是旧图）
 */
async function fetchProfiles(uids, opts) {
  const fresh = !!(opts && opts.fresh);
  const unique = [];
  (uids || []).forEach((u) => { if (u && unique.indexOf(u) < 0) unique.push(u); });
  if (!unique.length) return { map: {} };

  const cache = readCache();
  const now = Date.now();
  const map = {};
  const missing = [];
  unique.forEach((uid) => {
    const hit = cache[uid];
    if (!fresh && hit && now - (hit.at || 0) < CACHE_TTL) map[uid] = hit;
    else missing.push(uid);
  });
  if (!missing.length) return { map };

  try {
    const session = await getSession();
    if (!cloud || !isSignedIn(session)) return { map };
    const { data, error } = await cloud.database
      .from(TABLE)
      .select('uid,nickname,avatar_key,avatar_data')
      .in('uid', missing);
    if (error || !Array.isArray(data)) return { map };
    // 没查到资料的人也要缓存一个空条目：不然每轮轮询都回来查一次，
    // 永远「缺资料」的玩家会让每次查询都带上他
    missing.forEach((uid) => {
      if (!data.some((row) => row.uid === uid)) {
        const empty = { nickname: '', avatarData: '', avatarKey: 'a0', at: now };
        map[uid] = empty;
        cache[uid] = empty;
      }
    });
    data.forEach((row) => {
      const entry = {
        nickname: displayName(row.nickname, '玩家'),
        avatarData: row.avatar_data || '',
        avatarKey: row.avatar_key || 'a0',
        at: now
      };
      map[row.uid] = entry;
      cache[row.uid] = entry;
    });
    writeCache(cache);
  } catch (e) { /* 失败就用已有缓存 */ }
  return { map };
}

module.exports = {
  TABLE, SENSITIVE_CHARS, CACHE_KEY, CACHE_TTL, maskName, displayName,
  persistAvatar, encodeAvatar, prepareAvatar,
  pushProfile, pullProfile, fetchProfiles, myUid
};
