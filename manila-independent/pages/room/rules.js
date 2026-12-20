const RC = require('../../utils/room-config');

function newRoomConfig(options) {
  return Object.assign(RC.normalize(options).config, {
    rulesVersion: 2,
    pirateBoardingVariant: options.pirateBoardingVariant !== false
  });
}

// 等待页与联机重建共用；老房不能随客户端升级而改变回放规则。
function readRoomConfig(raw) {
  const config = Object.assign({}, raw, RC.normalize(raw).config);
  config.rulesVersion = config.rulesVersion === 2 ? 2 : 1;
  config.pirateBoardingVariant = config.pirateBoardingVariant !== false;
  return config;
}

module.exports = { newRoomConfig, readRoomConfig };
