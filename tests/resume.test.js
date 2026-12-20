const assert=require('node:assert/strict'),R=require('../manila-independent/utils/resume'),E=require('../manila-independent/engine/engine'),AI=require('../manila-independent/engine/ai');
let cache;
global.wx={getStorageSync:()=>cache,setStorageSync:(k,v)=>cache=v,removeStorageSync:()=>cache=null};
for(const [playerCount,legacy] of [[3,true],[3,false],[4,false],[5,false]]){
 const log={init:{playerCount,seed:31},steps:[],draws:0},rng=R.random(log);
 const game=E.createGame({...log.init,firstBidder:2,config:{pirateBoardingVariant:false,rulesVersion:legacy?1:2}});
 if(legacy){
   log.init.firstBidder=2;
   log.init.config={pirateBoardingVariant:false};
   for(const seat of [2,0]){
     const act={type:'PASS_AUCTION',seat};
     assert(E.apply(game,act).ok);log.steps.push(act);
   }
   assert(game.phase!==E.PHASE.AUCTION);
   assert.deepEqual(R.restore(log),game);
 }
 assert(R.save(log,game));
 assert.equal(R.read().init.config.rulesVersion,legacy?1:2);
 assert.equal(R.read().init.firstBidder,2);
 assert.equal(R.read().init.config.pirateBoardingVariant,false);
 for(let i=0;i<1500 && game.phase!==E.PHASE.GAME_OVER;i++){
  if(game.phase===E.PHASE.PRICE_UP){E.nextVoyage(game);log.steps.push(null)}
  else {const act=AI.decide(game,E.currentSeat(game),'normal',rng);assert(E.apply(game,act).ok);log.steps.push(act)}
  assert(R.save(log,game));
  if(game.phase!==E.PHASE.GAME_OVER && i%10===0){const saved=R.read();assert.deepEqual(R.restore(saved),game);assert.equal(R.random(saved)(),R.random({...log})())}
 }
 assert.equal(game.phase,E.PHASE.GAME_OVER);assert.equal(R.read(),null);
 const record=JSON.parse(JSON.stringify(log));
 assert.equal(record.init.firstBidder,2);
 assert.equal(record.init.config.rulesVersion,legacy?1:2);
 assert.equal(record.init.config.pirateBoardingVariant,false);
 if(legacy) delete record.init.config.rulesVersion;
 const result=require('../manila-independent/utils/review')(record);
 assert.equal(result.frames.length,log.steps.length+1);
 assert.equal(result.starts.length,game.voyage);
 result.starts.forEach((i,n)=>assert.equal(result.frames[i].part,n+1));
 assert(result.frames.every(f=>f.lanes.length===3 && !/NaN|undefined/.test(JSON.stringify(f))));
 assert.equal(result.frames.at(-1).cash,game.players.map((p,i)=>`${i+1}号 ${p.cash}`).join(' · '));
 assert.deepEqual(result.ranking,E.rankPlayers(game));assert.equal(result.voyages.length,game.voyage);
 assert.equal(result.reports.length,game.voyage);
 let prev=E.rankPlayers(E.createGame(log.init));
 for(const report of result.reports){
   assert(report.events.some(x=>x.startsWith('掷骰')));
   assert.equal(report.moments.map(m=>m.text).join(' · '),report.events.join(' · '));
   for(const m of report.moments) assert.equal(result.frames[m.frame].part,result.reports.indexOf(report)+1);
   assert.equal(report.bill.rows.filter(r=>r.name!=='其他现金调整').reduce((n,r)=>n+r.value,0),report.rows.find(p=>p.seat===0).dc);
   for(const p of report.rows){const old=prev.find(q=>q.seat===p.seat);assert.equal(old.cash+p.dc,p.cash);assert.equal(old.wealth+p.dw,p.wealth);}
   prev=report.rows;
 }
 for(const p of result.ranking){const q=prev.find(x=>x.seat===p.seat);assert.equal(q.wealth,p.wealth);assert.equal(q.cash,p.cash);}
}
const trend=require('../manila-independent/utils/trend');
const sample=(w,v)=>({rows:[{seat:1,name:'B',wealth:v,dw:v-10},{seat:0,name:'A',wealth:w,dw:w-10}]});
const flat=trend([sample(10,10)]);assert(!flat.positive);assert.equal(flat.links.length,0);assert(!JSON.stringify(flat).includes('NaN'));
const loss=trend([sample(8,10),sample(5,10)]);assert.equal(loss.net,-5);assert(!loss.positive);assert.equal(loss.links[0].part,2);
const tie=trend([sample(8,10),sample(10,10)]);assert(tie.links.some(x=>x.text.includes('第2 → 第1名')));
const old={init:{playerCount:4},level:'hard',steps:[null,null]};
cache=JSON.stringify(old);const prev=R.preview();assert.equal(prev.summary,'4人 · 困难 · 第3航程');assert.match(prev.time,/未知/);
R.save(old,{voyage:3});assert(!R.discard(prev.raw));assert(!R.preview().time.includes('未知'));
let page;global.Page=p=>page=p;require('../manila-independent/pages/lobby/lobby');page.setData=o=>Object.assign(page.data,o);
wx.showActionSheet=o=>o.success({tapIndex:2});wx.showToast=()=>{};wx.showModal=o=>o.success({confirm:false});page.managePractice();assert(R.read());
wx.showModal=o=>o.success({confirm:true});page.managePractice();assert.equal(R.read(),null);
console.log('3/4/5 人重放、终局清档、旧档详情、变化保护、取消和确认通过');
