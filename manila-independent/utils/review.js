const E=require('../engine/engine');
module.exports=function review(log){
  const game=E.createGame(require('./reports').replayInit(log.init)), voyages=[];
  // 单机复盘固定为本人 0 号座，帧说明与航程记录共用同一视角。
  const frames=[],starts=[],goods=require('../engine/rules-data').GOODS;
  function collect(){
    const v=game.vs,part=game.voyage;
    if(starts[part-1]==null) starts[part-1]=frames.length;
    const seats=values=>Object.values(values).map(x=>x==null?'–':x+1).join('/');
    const rows=E.logFor(game,0);
    game.log.length=0;
    frames.push({part,note:rows.map(x=>x.text).join(' · ') || '局面更新',
      lanes:v.ships.map((s,i)=>({id:i+1,name:s?goods[s.goods].name:'待装货',
        pct:s?Math.min(100,100*s.pos/13):0,crew:s?s.crew.map(c=>c.seat+1).join('/'):'',
        label:!s?'—':s.arrived?'进港':s.docked?'进坞':s.pos+'格'})),
      slots:`港 ${seats(v.harborSlots)}  坞 ${seats(v.dockSlots)}  海盗 ${seats(v.pirateSeats)}\n领航 ${seats(v.pilotSeats)}  保险 ${seats([v.insurer])}  竞价 ${v.auction?v.auction.currentBid:'结束'}`,
      cash:game.players.map((p,i)=>`${i+1}号 ${p.cash}`).join(' · ')});
    for(const row of rows){
      const i=Math.max(0,row.voyage-1);
      if(!voyages[i]) voyages[i]=[];
      voyages[i].push(row.text);
    }
  }
  const reports=[],ledger=require('./ledger'),total={};
  let book={};
  let start=E.rankPlayers(game), events=[], moments=[];
  function settle(){
    const end=E.rankPlayers(game);
    const rows=end.map(p=>{
      const old=start.find(x=>x.seat===p.seat);
      return {seat:p.seat,name:p.name,cash:p.cash,wealth:p.wealth,dc:p.cash-old.cash,dw:p.wealth-old.wealth};
    });
    const me=rows.find(p=>p.seat===0);
    reports.push({rows,events,moments,bill:ledger.summary(book,me.dc,me.dw)});
    moments=[];
    for(const key of Object.keys(book)) total[key]=(total[key]||0)+book[key];
    book={};
    start=end;events=[];
  }
  collect();
  for(const act of log.steps){
    if(act && act.type==='ARRIVE_ORDER') continue; // 旧战绩：掷骰时已自动进港
    if(act===null && game.phase===E.PHASE.PRICE_UP){settle();E.nextVoyage(game);}
    else {
      const res=act && E.apply(game,act);
      if(!res || !res.ok) throw Error('动作不兼容');
      ledger.post(book,game,act,res.events);
      const before=events.length;
      for(const e of res.events){
        if(e.type==='ROLL') events.push('掷骰 · '+e.dice.map(x=>x==null?'—':x).join(' / '));
        const label={ARRIVE:'进港',DOCK:'进坞',PLUNDER:'遭劫掠',PIRATE_BOARD:'海盗登船'}[e.type];
        if(label) events.push(`${e.lane+1} 号船 · ${label}`);
      }
      if(events.length>before) moments.push({frame:frames.length,text:events.slice(before).join(' · ')});
    }
    collect();
  }
  settle();
  if(game.phase!==E.PHASE.GAME_OVER) throw Error('记录不完整');
  const sum=k=>reports.reduce((n,r)=>n+r.bill[k],0);
  return {frames,starts,voyages,reports,bill:ledger.summary(total,sum('dc'),sum('dw')),ranking:E.rankPlayers(game)};
};
