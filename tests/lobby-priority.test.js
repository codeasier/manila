const assert = require('assert');
const storage = {
  roomWeChatUid: 'a', 'recentRoom:a': '0ABC12',
  'practice.replay.v1': JSON.stringify({init:{playerCount:5}, steps:[], voyage:4})
};
const urls = [];
global.wx = {
  getStorageSync: key => storage[key],
  navigateTo: ({url}) => urls.push(url),
  getMenuButtonBoundingClientRect: () => ({left:225, top:24, height:32})
};
let page;
global.Page = p => { page = p; };
require('../manila-independent/pages/lobby/lobby');
page.setData = (data, done) => { Object.assign(page.data, data); if (done) done(); };
page.onResize({size:{windowWidth:320}});
assert.equal(page.data.capsuleInset, 107);
page.onShow();
assert.match(page.data.practiceSave.summary, /5人.*第4航程/);
page.resumeRoom();
page.resumePractice();
page.onCardTap({currentTarget:{dataset:{key:'ai'}}});
assert.deepStrictEqual(urls, ['/pages/room/room?code=0ABC12&resume=1',
  '/pages/game/game?resume=1', '/pages/setup/setup']);
storage.roomWeChatUid = 'b';
page.onShow();
assert.equal(page.data.recentRoom, '');
assert(page.data.practiceSave);
storage['recentRoom:b'] = 'invalid';
delete storage['practice.replay.v1'];
page.onShow();
assert.strictEqual(page.data.practiceSave, null);
page.resumeRoom();
page.resumePractice();
assert.equal(urls.length, 3);
console.log('大厅双续局、新局分流、账号切换和胶囊避让通过');
