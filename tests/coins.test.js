const assert=require('node:assert/strict');
const E=require('../manila-trial/engine/engine'),R=require('../manila-trial/engine/rules-data');
let p;global.Page=x=>p=x;
const storage={};
global.wx={getStorageSync:k=>storage[k],setStorageSync:(k,v)=>{storage[k]=v},removeStorageSync:k=>{delete storage[k]},showToast(){},redirectTo(){}};
let suggested=0;
global.getApp=()=>({getSystem:()=>({statusBarHeight:44,safeBottom:34})});
global.getCurrentPages=()=>[{}];
require('../manila-trial/utils/store');
require('../manila-trial/pages/game/game');

// 造一个已结束的对局：mine 座位财富可控
function setup({wealth, cash, online=true, roomId=7, seat=0}){
  p.data={online, roomCode:'ABC123', onlineState:'synced'};
  p.dead=false; p.recorded=false; p.me=seat; p.roomId=roomId;
  p.playerCount=3; p.levels=['normal']; p.practiceLog=null; p.data.rankingHidden=true;
  p.setData=o=>Object.assign(p.data,o);
  p.game={phase:E.PHASE.GAME_OVER, voyage:3, players:[{seat:0},{seat:1},{seat:2}], prices:{}};
  const rk=[
    {seat:0,name:'A',wealth,cash,shares:[],rank:1},
    {seat:1,name:'B',wealth:20,cash:20,shares:[],rank:2},
    {seat:2,name:'C',wealth:10,cash:10,shares:[],rank:3}
  ];
  // 用自己的排名替换引擎排名，精确控制「我的财富」
  E.rankPlayers=()=>rk;
  return rk;
}

(async()=>{
  const store=require('../manila-trial/utils/store');
  store.resetAll();
  store.saveProfile({coins:0});

  // 1) 赢：财富 58 − 起始 30 = +28
  setup({wealth:58,cash:58});
  p.onGameOver();
  assert.equal(store.getCoins(),28,'赢局应累计 +28');
  assert.equal(p.data.coinDelta,28);
  assert.match(p.data.coinHint,/\+28/);

  // 2) 输：财富 12 − 30 = −18，累计 28−18=10
  setup({wealth:12,cash:12,roomId:8});
  p.onGameOver();
  assert.equal(store.getCoins(),10,'输局应扣减到 10');
  assert.equal(p.data.coinDelta,-18);
  assert.match(p.data.coinHint,/-18/,'负值要显示减号');

  // 3) 扣成负数：再输一局 5−30=−25，累计 10−25=−15
  setup({wealth:5,cash:5,roomId:9});
  p.onGameOver();
  assert.equal(store.getCoins(),-15,'金币允许为负');
  assert.equal(p.data.coinHint,'本局 -25 金币');

  // 4) 同一局重复结算不再加钱（matchKey 去重）
  const before=store.getCoins();
  setup({wealth:58,cash:58,roomId:9});
  p.onGameOver();
  assert.equal(store.getCoins(),before,'同一房间同一座位不得重复计账');

  // 5) 人机练习不计金币
  const practiceBefore=store.getCoins();
  setup({wealth:99,cash:99,online:false,roomId:0});
  p.onGameOver();
  assert.equal(store.getCoins(),practiceBefore,'练习局不计金币');

  // 6) 恢复默认设置保留金币
  const keep=store.getCoins();
  store.resetAll();
  assert.equal(store.getCoins(),keep,'恢复默认设置不能清空金币账本');

  // 7) 起始资金口径与引擎一致
  assert.equal(R.START.cash,30,'起始资金应为 30，结算口径以此为准');

  console.log('金币结算：赢/输/负值/去重/练习不计/重置保留 全部通过');
})().catch(e=>{console.error(e);process.exit(1)});
