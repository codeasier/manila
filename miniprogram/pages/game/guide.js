const {PHASE:P}=require('../../engine/engine');
const rules={
  [P.AUCTION]:'选择高于当前报价的金额再出价，或放弃本次竞标。胜者支付竞标款，担任港务长。',
  [P.HM_BUY_SHARE]:'选择一种仍有库存的股票并确认购买，或跳过。股票的最终价值取决于终局行情。',
  [P.HM_LOAD_CARGO]:'从四种货物中选出三种，再确认装船。未装船的货物本航程无法随船到港。',
  [P.HM_PLACE_SHIPS]:'调整三艘船的起点，直到合计符合页面要求，再确认。船头所指就是当前格。',
  [P.PLACE]:'点击高亮位置放置一名帮众。货舱按到港结果分账，港口和船坞按实际停靠结算。选择保险还可能承担赔付。',
  [P.MOVE]:'点击掷骰，让在航船按对应点数前进。越过第 13 格才能直接到港，正好停在第 13 格可能触发海盗事件。',
  [P.PIRATE_BOARD]:'选择可以登上的货船，或放弃登船。登船和劫掠是不同事件。',
  [P.PILOT]:'点船选择航线，再点目标格。标记左侧是移动步数，右侧是目标格或港口。再点一次金色标记可撤销，最后点确认领航。',
  [P.PIRATE_PLUNDER]:'选择被劫船只的去向：送往马尼拉港或船坞。确认后将按实际停靠位置结算。',
  [P.PRICE_UP]:'核对收入、赔付和涨价货物。结算净额不含本航程前期放置费用。',
  [P.GAME_OVER]:'最终名次按财富计算。现金不是全部财富，还要计入股票净值。'
};
function teach(page,manual){
  if (!page.game || page.dead || page.guideOpen || page.busy) return;
  const phase=page.game.phase, text=rules[phase];
  if (!text) return;
  if (!manual && (!page.guided || page.data.online || !page.data.isMyTurn || page.seenGuide[phase])) return;
  page.guideOpen=true;
  if (!manual) page.seenGuide[phase]=true;
  wx.showModal({title:page.data.stageTitle || '阶段规则',content:text,showCancel:!manual,cancelText:'结束教学',confirmText:'知道了',
    success:r=>{if(!manual && r.cancel) page.guided=false;},complete:()=>{page.guideOpen=false;}});
}
module.exports={teach,rules};
