const assert = require('assert');
let page, offline = false, reads = 0;
const members = [{id:1, uid:'a'}, {id:2, uid:'b', name:'水手', ready:false}];
const database = {
  rpc(name) { assert.equal(name, 'waiting_pulse'); return {data:-1}; },
  from() { return this; }, select() { return this; }, eq() { return this; },
  maybeSingle() {
    reads++;
    return offline ? {error:'offline'} : {data:{host_id:'a', status:'waiting', player_count:5}};
  },
  order() { return {data:members.map(m => ({...m}))}; }
};
const profile = {
  displayName: (name, fallback) => name || fallback,
  fetchProfiles: async () => ({map:{b:{avatarData:'remote'}}})
};
require.cache[require.resolve('../manila-independent/utils/cloud')] = {loaded:true, exports:{cloud:{database}}};
require.cache[require.resolve('../manila-independent/utils/profile')] = {exports:profile};
require.cache[require.resolve('../manila-independent/utils/store')] = {exports:{getProfile:() => ({avatar:'local'})}};
global.Page = p => { page = p; };
require('../manila-independent/pages/room/room');
page.setData = patch => Object.assign(page.data, patch);
page.roomId = 7;
page.data.user = {id:'a'};

(async () => {
  await page.refreshRoom();
  const d = page.data;
  assert.equal(d.slots.length, 5);
  assert.equal(d.botsToFill, 3);
  assert.equal(d.slots[0].avatar, 'local');
  assert.equal(d.slots[1].avatar, 'remote');
  assert.equal(d.pendingNames, '2号·水手');
  offline = true;
  await page.refreshRoom();
  assert(d.reconnecting && page.pollTimer);
  assert.equal(d.pendingNames, '2号·水手');
  members[1].ready = true;
  offline = false;
  await Promise.all([page.retrySync(), page.retrySync()]);
  assert.equal(reads, 3);
  assert(!d.retrying && !d.reconnecting && !d.pendingNames);

  let release;
  const fetching = new Promise(started => {
    profile.fetchProfiles = () => new Promise(resolve => { release = resolve; started(); });
  });
  members[1].ready = false;
  const stale = page.refreshRoom();
  await fetching;
  page.onHide();
  release({map:{}});
  await stale;
  assert(!page.pollTimer && !d.pendingNames);
  console.log('房间头像、待准备名单、补位、断线重试与过期请求隔离通过');
})().finally(() => page.onHide());
