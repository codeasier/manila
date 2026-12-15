# 马尼拉桌游（Manila）

微信原生小程序实现的《马尼拉》（Manila）桌游：3–5 人规则引擎、本地 AI 对手、好友房间联机、头像昵称与金币结算。

## 目录结构

| 目录 | 说明 |
|---|---|
| `manila-trial/` | 试用版工程（`appid` 为 `wx8547c88ed9b42e16`，`touristappid` 链路） |
| `manila-independent/` | 正式账号版工程（`appid` 为 `wxea66ae503e6b1a47`） |
| `miniprogram/` | 早期归档工程（保留原貌，不再维护） |
| `engine/` | 规则引擎、AI、规则数据（相对各工程根） |
| `tests/` | 22 组离线测试（`node tests/<name>.test.js`） |
| `tools/` | 预览页生成、WXML 结构校验、切图脚本 |
| `asserts/` | 设计参考素材（沿用原拼写） |
| `cloud/schema.sql` | 好友联机云端结构（相对 `manila-independent/`） |

`manila-trial/` 与 `manila-independent/` 除 `project.config.json` 的 appid 和 `utils/cloud.js` 的凭据外完全一致。

## 快速开始

```sh
# 跑测试（Node ≥ 18）
for t in tests/*.test.js; do node "$t" || exit 1; done

# 生成大厅 / 牌桌静态预览
node tools/preview-lobby.js /tmp/lobby.html
node tools/preview-board.js /tmp/board.html

# WXML 结构与样式校验
node tools/check-wxml.js manila-trial
```

用微信开发者工具打开 `manila-trial/` 即可预览。真实联机需先开通云服务并在 `utils/cloud.js` 填入自己的配置（见该文件注释）。

## 功能

- **规则引擎** `engine/`：3–5 人完整规则，竞拍、股票与抵押贷款、装货摆船、帮众放置、掷骰移船、海盗与领航员、保险、涨价结算、终局财富排名
- **AI** `engine/ai.js`：多档难度，支撑人机练习
- **好友房间** `pages/room`、`pages/game/online.js`：六位房号、加入/准备/转让/续局/再战，回合计时与超时 AI 托管（判定权在服务端）
- **大厅** `pages/lobby`：头像昵称、金币账本（联机对局结算按盈亏累加）
- **辅助页**：规则、战绩、排行、收藏、设置

## 规则依据

规则参数见 `engine/rules-data.js`，说明文档见 `马尼拉规则整理.md`。股票牌池采用「20 张全部参与、发完剩余公开」口径（3/4/5 人局公开堆 14/12/10 张）。

## 说明

`utils/cloud.js` 中的 `publishableKey` / `workBuddyOAuthClientId` 是客户端公开配置（随小程序包分发，非长期密钥），服务端通过 RLS 与 `auth.uid()` 校验权限。要部署自己的环境，请替换为你自己的云服务配置。
