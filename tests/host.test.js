const assert = require('assert');
let host='a', calls=0;
const db={
  rpc(k){assert.equal(k,'waiting_pulse'); calls++; return {data:host==='a'?30:-1};},
  from(){return this}, select(){return this}, eq(){return this},
  maybeSingle(){return {data:{id:1,host_id:host,status:'waiting',player_count:3}}},
  order(){return {data:[{id:1,uid:'a',ready:false},{id:2,uid:'b',ready:true}]}}
};
global.wx={getStorageSync(){}};
global.Page=x=>global.p=x;
require.cache[require.resolve('../manila-independent/utils/cloud')]={exports:{cloud:{database:db},getSession(){},signInWithWechat(){}}};
require('../manila-independent/pages/room/room');
p.roomId=1;p.data.user={id:'b'};p.setData=o=>Object.assign(p.data,o);
(async()=>{
  await p.refreshRoom();await p.refreshRoom();assert.equal(calls,1);assert.equal(p.data.hostWait,30);
  host='b';p.pulseAt=0;await p.refreshRoom();assert(p.data.isHost);assert.equal(p.data.pendingCount,1);assert.equal(p.data.hostWait,-1);
  const toggle=value=>p.toggleFullRoom({detail:{value}});
  let starts=0;
  const rpc=db.rpc;
  db.rpc=k=>k==='room_start'?(starts++,{error:{message:'模拟拒绝'}}):rpc(k);
  assert.strictEqual(p.data.waitForHumans,false);
  toggle(true);await p.refreshRoom();assert(p.data.waitForHumans);
  p.data.pendingCount=0;await p.onStart();assert.equal(starts,0);
  p.data.botsToFill=0;p.data.pendingCount=1;await p.onStart();assert.equal(starts,0);
  p.data.pendingCount=0;await p.onStart();assert.equal(starts,1);
  toggle(false);p.data.botsToFill=1;await p.onStart();assert.equal(starts,2);
  toggle(true);host='a';await p.refreshRoom();toggle(true);assert.strictEqual(p.data.waitForHumans,false);
  p.onHide();await p.refreshRoom();assert.equal(calls,2);console.log('满员限制、准备、默认补位、房主交接及后台暂停通过');
})().finally(()=>p.onHide());
