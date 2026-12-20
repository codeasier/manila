const E=require('../engine/engine');
const {replayInit,savedInit}=require('./reports');
const key='practice.replay.v1';
function read(){try{return JSON.parse(wx.getStorageSync(key)||'null');}catch(e){return null;}}
function save(log,game){
  try{
    // 终局战绩也会直接保存这份内存中的记录。
    log.init=savedInit(log.init,game);
    if(game.phase===E.PHASE.GAME_OVER) wx.removeStorageSync(key);
    else wx.setStorageSync(key,JSON.stringify({...log,voyage:game.voyage,savedAt:Date.now()}));
    return true;
  }catch(e){return false;}
}
function restore(log){
  if(!log || !Array.isArray(log.steps)||![3,4,5].includes(log.init.playerCount)||!Number.isInteger(log.draws)||log.draws<0||log.draws>10000000) throw Error('存档异常');
  const game=E.createGame(replayInit(log.init));
  for(const act of log.steps){
    if(act && act.type==='ARRIVE_ORDER') continue; // 旧存档：掷骰时已自动进港
    if(act===null && game.phase===E.PHASE.PRICE_UP) E.nextVoyage(game);
    else if(!act||!E.apply(game,act).ok) throw Error('动作异常');
  }
  if(game.phase===E.PHASE.GAME_OVER) throw Error('已结束');
  return game;
}
function random(log){
  const rng=E.createRng(log.init.seed);
  for(let i=0;i<log.draws;i++)rng();
  return ()=>{log.draws++;return rng();};
}
function preview(){
  const log=read();
  if (!log || !log.init || ![3,4,5].includes(log.init.playerCount) || !Array.isArray(log.steps)) return null;
  const level=({easy:'新手',normal:'普通',hard:'困难'})[log.level] || '普通';
  const voyage=log.voyage || 1+log.steps.filter(a=>a===null).length;
  const date=new Date(log.savedAt);
  const pad=n=>('0'+n).slice(-2);
  const time=log.savedAt && Number.isFinite(date.getTime()) ? `${date.getFullYear()}/${pad(date.getMonth()+1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}` : '旧存档，时间未知';
  return {summary:`${log.init.playerCount}人 · ${level} · 第${voyage}航程`,time,raw:JSON.stringify(log)};
}
function discard(raw){
  try {
    if(!raw || wx.getStorageSync(key)!==raw) return false;
    wx.removeStorageSync(key);
    return true;
  } catch(e){return false;}
}
module.exports={read,save,restore,random,preview,discard};
