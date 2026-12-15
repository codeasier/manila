/**
 * 云服务客户端（唯一实例）
 *
 * 联机对战需要后端存房间与动作日志，这里用 WorkBuddy 托管的云服务。
 * endpoint / publishableKey 来自激活云服务时返回的 publicConfig，
 * 不是手写的地址 —— 应用重新发布后 endpoint 会变，写死会被服务端按 Origin 拒绝。
 *
 * ⚠️ 小程序没有 location.origin，必须显式传 endpoint。
 */

const { createMiniProgramWorkBuddyCloud } = require('@tencent-ai/workbuddy-cloud-sdk/miniprogram');
const { createDiagnosticWx } = require('./workbuddy-cloud-diagnostics');

/** 激活云服务时返回的公开配置（可随前端代码分发，不含任何长期密钥） */
const PUBLIC_CONFIG = {
  endpoint: 'https://mp-api.app.workbuddy.host',
  publishableKey: 'wbpk_93hyPlB2joGMv06hOshrBj_9pKqXWSV3U1TW9xadcuX9vVBAFGAgWvZ',
  workBuddyOAuthClientId: 'cb_jq6QyEPkOkJXPcpz0JxS_wbapp_93hyPlB2joGMv06hOshrBj'
};

let cloud = null;

try {
  cloud = createMiniProgramWorkBuddyCloud({
    endpoint: PUBLIC_CONFIG.endpoint,
    publishableKey: PUBLIC_CONFIG.publishableKey,
    workBuddyOAuthClientId: PUBLIC_CONFIG.workBuddyOAuthClientId,
    wx: createDiagnosticWx(wx)
  });
} catch (e) {
  // 预览工具（node 里的假 wx）与极端环境没有完整运行时：
  // 留空，让调用方走「云服务不可用」的分支，而不是直接抛错把页面打崩。
  console.warn('[cloud] 初始化失败，联机功能不可用', e && e.message);
}

/** 当前会话；未登录时 data 为 null */
async function getSession() {
  if (!cloud) return { data: null, error: new Error('云服务不可用') };
  return cloud.auth.getSession();
}

/**
 * 微信登录：wx.login 拿 code → 云服务换会话。
 * appid 取运行时真实值（试用版与正式版是两个小程序），不写死。
 */
function signInWithWechat() {
  return new Promise((resolve) => {
    if (!cloud) {
      resolve({ data: null, error: new Error('云服务不可用') });
      return;
    }
    wx.login({
      async success({ code }) {
        try {
          const appid = wx.getAccountInfoSync().miniProgram.appId;
          const res = await cloud.auth.signInWithWechat(code, appid);
          resolve(res);
        } catch (e) {
          console.error('[cloud] 登录失败', JSON.stringify({
            stage: 'wechat-login-handler',
            message: e && e.message ? e.message : '微信登录失败，请重试'
          }));
          resolve({ data: null, error: e });
        }
      },
      fail(err) {
        console.error('[cloud] 登录失败', JSON.stringify({
          stage: 'wx.login',
          message: err && err.errMsg
        }));
        resolve({ data: null, error: err });
      }
    });
  });
}

module.exports = { cloud, getSession, signInWithWechat, PUBLIC_CONFIG };
