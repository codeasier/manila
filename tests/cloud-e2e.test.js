/**
 * 云服务联调（本地 fake wx + 真实 SDK + 真实后端）
 *
 * 用 node 的 vm 把 SDK 的 miniprogram_dist 当 CJS 求值（它写在 package.json 的
 * type:module 下，node 直接 require 会报 module is not defined），然后用一个
 * 只实现 request / storage 的 fake wx 驱动真实 HTTP 请求，打到已激活的云服务。
 *
 * 验证的是「整条链路能不能跑通」：登录态 → 建房 → 加入 → 开局 → 落子 → 重放。
 *
 * ⚠️ 需要已登录的会话才能过服务端函数的 auth.uid() 校验。
 * 这里的 fake wx 拿不到真实微信 code，所以登录一步只能验证「未登录被拒」
 * 这条失败路径；登录后的链路需要真机或开发者工具。
 */

const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'manila-trial');
const SDK = path.join(ROOT, 'node_modules/@tencent-ai/workbuddy-cloud-sdk/miniprogram_dist/miniprogram.js');
const CLOUD_JS = path.join(ROOT, 'utils/cloud.js');

const ENDPOINT = 'https://mp-api.app.workbuddy.host';
const PUBLISHABLE_KEY = 'wbpk_93hyPlB2joGMv06hOshrBj_9pKqXWSV3U1TW9xadcuX9vVBAFGAgWvZ';

/** 载入 SDK 产物（CJS 语义） */
function loadSdk(extraWx) {
  const code = fs.readFileSync(SDK, 'utf8');
  const mod = { exports: {} };
  const sandbox = {
    module: mod, exports: mod.exports, require, console,
    setTimeout, clearTimeout, setInterval, clearInterval, process, Buffer
  };
  sandbox.globalThis = sandbox;
  sandbox.Headers = globalThis.Headers;
  sandbox.URL = globalThis.URL;
  sandbox.TextEncoder = globalThis.TextEncoder;
  sandbox.TextDecoder = globalThis.TextDecoder;
  sandbox.wx = Object.assign({
    getAccountInfoSync: () => ({ miniProgram: { appId: 'wx_test_appid' } }),
    getAppBaseInfo: () => ({ SDKVersion: '3.5.0' }),
    request: () => ({}),
    getStorageSync: () => '',
    setStorageSync: () => {},
    removeStorageSync: () => {}
  }, extraWx || {});
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: SDK });
  return mod.exports;
}

/** 把 node fetch 适配成 SDK 期望的 wx.request 形状 */
function makeWxRequest() {
  return function request(opt) {
    const task = { abort() {} };
    const url = opt.url;
    const method = (opt.method || 'GET').toUpperCase();
    const headers = opt.header || {};
    const body = opt.data;
    const started = Date.now();
    Promise.resolve()
      .then(() => {
        const init = { method, headers: Object.assign({}, headers) };
        if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
          init.body = typeof body === 'string' ? body : JSON.stringify(body);
        }
        return fetch(url, init);
      })
      .then(async (res) => {
        const text = await res.text();
        let data = text;
        try { data = JSON.parse(text); } catch (e) { /* 保持原文 */ }
        const respHeaders = {};
        res.headers.forEach((v, k) => { respHeaders[k] = v; });
        if (opt.success) opt.success({ data, statusCode: res.status, header: respHeaders });
      })
      .catch((err) => {
        if (opt.fail) opt.fail({ errMsg: 'request:fail ' + (err && err.message) });
      });
    return task;
  };
}

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log('  ✓ ' + name); } else {
    failed += 1;
    console.log('  ✗ ' + name + (detail ? '\n    ' + detail : ''));
  }
}

async function main() {
  console.log('\n云服务联调');

  const sdk = loadSdk({ request: makeWxRequest() });
  check('SDK 产物可加载并导出工厂函数', typeof sdk.createMiniProgramWorkBuddyCloud === 'function');

  let cloud;
  try {
    cloud = sdk.createMiniProgramWorkBuddyCloud({
      endpoint: ENDPOINT,
      publishableKey: PUBLISHABLE_KEY,
      wx: Object.assign({
        getAccountInfoSync: () => ({ miniProgram: { appId: 'wx_test_appid' } }),
        getAppBaseInfo: () => ({ SDKVersion: '3.5.0' }),
        getStorageSync: () => '',
        setStorageSync: () => {},
        removeStorageSync: () => {}
      }, { request: makeWxRequest() })
    });
    check('createMiniProgramWorkBuddyCloud 可初始化', !!cloud && !!cloud.auth && !!cloud.database);
  } catch (e) {
    check('createMiniProgramWorkBuddyCloud 可初始化', false, e.message);
    return;
  }

  // ---- 未登录：服务端函数必须拒绝（auth.uid() 为空） ----
  const sess = await cloud.auth.getSession();
  const signedIn = !!(sess && sess.data);
  console.log('  · 当前会话：' + (signedIn ? '已登录' : '未登录（fake wx 拿不到真实微信 code）'));

  const r1 = await cloud.database.rpc('room_create', {
    p_name: '联调测试',
    p_player_count: 4,
    p_config: {}
  });
  if (signedIn) {
    check('room_create：已登录可建房', !!(r1 && !r1.error), r1 && r1.error && r1.error.message);
  } else {
    check(
      'room_create：未登录被服务端拒绝（预期）',
      !!(r1 && r1.error),
      '未登录却建成了房间，说明服务端没校验身份'
    );
  }

  // ---- 匿名直接读表：RLS 必须挡住 ----
  const r2 = await cloud.database.from('rooms').select('id, code').limit(5);
  const rows = r2 && Array.isArray(r2.data) ? r2.data : [];
  check(
    'RLS：未登录读不到任何房间',
    !signedIn ? rows.length === 0 : true,
    '未登录却读到了 ' + rows.length + ' 行：' + JSON.stringify(rows.slice(0, 2))
  );

  const r3 = await cloud.database.from('room_members').select('uid, name').limit(5);
  const mrows = r3 && Array.isArray(r3.data) ? r3.data : [];
  check(
    'RLS：未登录读不到任何成员',
    !signedIn ? mrows.length === 0 : true,
    '未登录却读到了 ' + mrows.length + ' 行'
  );

  // ---- 匿名直接写表：权限已撤销，必须失败 ----
  const r4 = await cloud.database
    .from('room_actions')
    .insert({ room_id: 1, seq: 1, seat: 0, action: { type: 'ROLL' } })
    .select();
  const wrote = r4 && Array.isArray(r4.data) ? r4.data.length : 0;
  check(
    '权限：客户端不能直接写动作日志',
    !!(r4 && r4.error) || wrote === 0,
    '直接 insert 成功了 ' + wrote + ' 行 —— 写入必须只走 room_act'
  );

  // ---- 客户端的 cloud.js 包装是否正确（只做加载检查） ----
  const src = fs.readFileSync(CLOUD_JS, 'utf8');
  check('utils/cloud.js 用的是 /miniprogram 子路径', /@tencent-ai\/workbuddy-cloud-sdk\/miniprogram/.test(src));
  check('utils/cloud.js 显式传了 endpoint', /endpoint:\s*PUBLIC_CONFIG\.endpoint/.test(src));
  check('utils/cloud.js 显式传了 publishableKey', /publishableKey:\s*PUBLIC_CONFIG\.publishableKey/.test(src));
  check('utils/cloud.js 包了诊断适配器', /createDiagnosticWx\(wx\)/.test(src));
  check('utils/cloud.js 没有硬编码其它 endpoint', !/https:\/\/(?!mp-api\.app\.workbuddy\.host)[a-z0-9.-]+\.workbuddy\./.test(src));

  console.log('\n==================================================');
  console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  console.log('==================================================');
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error('联调脚本异常：', e && e.message);
  process.exit(1);
});
