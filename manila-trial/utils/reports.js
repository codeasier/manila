// 未标版本的存档和战绩都来自旧规则，不能套用当前引擎默认值。
function replayInit(init){
  return {...init,config:{rulesVersion:1,...init.config}};
}

function savedInit(init,game){
  // 首航竞拍结束后 lastHarborMaster 会变，不能用后续港务长覆盖起拍座位。
  const firstBidder=init.firstBidder ?? game.firstBidder ??
    (game.voyage===1 && game.phase==='AUCTION' ? game.lastHarborMaster : 0);
  return {...init,firstBidder,config:{rulesVersion:2,...init.config,...game.config}};
}

module.exports={replayInit,savedInit};
