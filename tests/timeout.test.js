const assert=require('assert');
const E=require('../manila-independent/engine/engine');
let page;
global.Page=p=>{page=p};
require('../manila-independent/pages/game/game');
function client(){return {seed:71,me:0,humanCount:3,replayed:0,data:{},game:E.createGame({playerCount:3,seed:71,names:['A','B','C']}),setData(){},resetDisp(){},render(){},driveOnlineAI(){},onGameOver(){}}}
const a=client(),b=client(),log=[];
for(let seq=1;seq<=1000 && a.game.phase!==E.PHASE.GAME_OVER;seq++){
 const seat=E.currentSeat(a.game),before=JSON.stringify(a.game);
 const row={seq,seat,action:{type:a.game.phase===E.PHASE.PRICE_UP?'NEXT_VOYAGE':'TIMEOUT'}};
 page.applyRemote.call(a,[row],true);log.push(row);
 assert.notEqual(JSON.stringify(a.game),before,'托管未推进 '+a.game.phase);
}
assert.equal(a.game.phase,E.PHASE.GAME_OVER);
page.applyRemote.call(b,log,true);
assert.equal(JSON.stringify(a.game),JSON.stringify(b.game));
console.log('全局托管与重连重放一致',log.length);
