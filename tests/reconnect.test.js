const assert=require('assert');
const pending=[], states=[], seen=[];
const db={from(){return this},select(){return this},eq(){return this},gt(){return this},order(){return this},limit(){return new Promise(resolve=>pending.push(resolve))}};
require.cache[require.resolve('../manila-independent/utils/cloud')]={exports:{cloud:{database:db},getSession:async()=>({data:{user:{id:'a'}}})}};
const net=require('../manila-independent/pages/game/online').createOnline({roomId:1,onStatus:s=>states.push(s),onActions:rows=>seen.push(...rows.map(r=>r.seq))});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
  net.start();net.start();await tick();assert.equal(pending.length,1);
  net.stop();net.start();await tick();assert.equal(pending.length,2);
  pending.shift()({data:[{seq:1}]});await tick();assert.deepStrictEqual(seen,[]);
  pending.shift()({data:[{seq:2}]});await tick();assert.equal(states.at(-1),'offline');assert.equal(net.lastSeq,0);
  const retry=net.refresh();await tick();pending.shift()({data:[{seq:1},{seq:2}]});await retry;
  assert.deepStrictEqual(seen,[1,2]);assert.equal(states.at(-1),'synced');assert.equal(net.lastSeq,2);
  net.stop();
  const pulses=[], updates=[], now=Date.now;
  let clock=now();
  db.rpc=()=>new Promise((resolve,reject)=>pulses.push({resolve,reject}));
  const live=require('../manila-independent/pages/game/online').createOnline({roomId:1,turn:()=>1,presence:v=>updates.push(v)});
  try {
    Date.now=()=>clock;
    live.start();
    for(let i=0;i<3;i++){
      if(i) live.refresh();
      await tick();pending.shift()({data:[]});await tick();clock+=6100;
    }
    pulses[2].resolve({data:{seq:0,tag:'latest'}});await tick();
    pulses[1].reject(new Error('late'));pulses[0].resolve({data:{seq:0,tag:'old'}});await tick();
    assert.deepStrictEqual(updates,[{seq:0,tag:'latest'}]);
  } finally {Date.now=now;live.stop();}
  console.log('重连及乱序心跳成功、失败响应保护通过');
})().finally(()=>net.stop()).catch(e=>{console.error(e);process.exitCode=1});
