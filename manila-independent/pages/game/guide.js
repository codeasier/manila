const {PHASE:P}=require('../../engine/engine');
const {PRICE_TRACK,LOAN,INSURANCE}=require('../../engine/rules-data');
const top=PRICE_TRACK[PRICE_TRACK.length-1];
const rules={
  [P.AUCTION]:'选择高于当前报价的金额再出价，或放弃本次竞标。胜者支付竞标款，担任港务长。',
  [P.HM_BUY_SHARE]:`购股限 1 张，也可跳过。任一股价达 ${top}₱ 游戏结束，股票按终局行情计值。`,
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
function lessons(game){
  return {
    goal:`胜利条件：任一货价到${top}即终局，现金＋股票市值－未赎回张数×${LOAN.redeem}，最高者胜。`,
    auction:'竞拍赢了才付款。港务长可买一股、选货、摆船，还能先放帮众。',
    shares:'持股看涨价：货物到港，股价升一档。持两股就赚双份差价，不直接发现金。',
    pass:game.config && game.config.passLocksWholeVoyage===false ? '放弃只跳过这次放置。' : '放弃放置后，本航程不能再放帮众。',
    cargo:'货舱分摊：船到港且未被劫，利润按帮众数均分，占两席分两份。',
    berth:'港口和船坞各按 A、B、C 顺序停船。只有选中的泊位停了船才有收入。',
    insurance:`保险先收${INSURANCE.advance}，结算要付进坞船的修理费，可能倒贴。`,
    thirteen:'越过13格才直接进港。正好停在13格，第2轮海盗可登船，第3轮可劫掠；末轮无海盗则进港。',
    loan:`现金不足会自动抵押，每股借${LOAN.borrow}，赎回要${LOAN.redeem}；未赎回照算股价再扣${LOAN.redeem}。`,
    price:`股价已到${PRICE_TRACK[PRICE_TRACK.length-2]}，再涨一档到${top}就结束，结算后比总财富。`
  };
}

function teach(page,manual){
  if (!page.game || page.dead || page.busy || page.playingEvents || page.guideOpen) return;
  const {game,data,seenGuide}=page;
  const phase=game.phase, guided=page.guided && !data.online;
  const tips=lessons(game);
  if (manual){
    const history=guided ? Object.keys(seenGuide).map(k=>tips[k] || rules[k]).filter(Boolean) : [];
    page.guideOpen=true;
    wx.showModal({title:data.stageTitle || '阶段规则',showCancel:guided,cancelText:'结束教学',confirmText:'知道了',
      content:[rules[phase],...history.filter(t=>t!==rules[phase])].join('\n\n'),
      success:r=>{
        if (!guided || !r.cancel || page.dead) return;
        page.guided=false;
        if (page.practiceLog) page.practiceLog.guided=false;
        page.setData({guideText:''},()=>page.fitBoard());
      },complete:()=>{page.guideOpen=false;}});
    return;
  }
  if (!guided) return;
  const keys=['goal'];
  if (data.isMyTurn){
    if (phase===P.AUCTION) keys.push('auction');
    else if (phase===P.PLACE){
      keys.push('shares','pass');
      const kind=data.placement && data.placement.spot.kind;
      if (kind==='cargo' || kind==='insurance') keys.push(kind);
      if (kind==='harbor' || kind==='dock') keys.push('berth');
      if (kind==='pirate') keys.push('thirteen');
    } else if (phase===P.HM_BUY_SHARE) keys.push('shares');
    else if (phase===P.MOVE) keys.push('thirteen');
    else if (rules[phase]) keys.push(phase);
    if (data.payment && data.payment.count) keys.push('loan');
  }
  if ((game.vs && game.vs.ships || []).some(s=>s && s.pos===13)) keys.push('thirteen');
  if (page.guideLoan) keys.push('loan');
  page.guideLoan=false;
  const prices=Object.values(game.prices || {});
  if (prices.includes(PRICE_TRACK[PRICE_TRACK.length-2])) keys.push('price');
  const fresh=[];
  for (const key of keys){
    if (seenGuide[key]) continue;
    seenGuide[key]=true;
    fresh.push(tips[key] || rules[key]);
  }
  const step=`${game.voyage}:${phase}`;
  if (fresh.length || page.guideStep!==step){
    page.guideStep=step;
    page.setData({guideText:fresh.length ? fresh.join(' ') + ' · 回看' : '回看教学'});
  }
}
module.exports={teach,rules};
