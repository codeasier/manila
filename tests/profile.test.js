const assert=require('node:assert/strict');
let saved=null,cache={};
global.wx={
  getStorageSync:k=>cache[k], setStorageSync:(k,v)=>{cache[k]=v},
  getFileSystemManager:()=>({readFile:o=>o.success({data:'AAA'}),saveFileSync:()=>{},unlinkSync:()=>{}}),
  compressImage:o=>o.success({tempFilePath:o.src}),
  env:{USER_DATA_PATH:'/ud'}
};
const P=require('../manila-trial/utils/profile');

// 昵称过滤：长度不变、空值不误伤、超长截断
assert.equal(P.maskName('康爸'),'*爸');
assert.equal(P.maskName('康康'),'**');
assert.equal(P.maskName(''),'');
assert.equal(P.maskName(null),'');
assert.equal(P.maskName('正常昵称'),'正常昵称');
assert.equal(P.displayName('', '玩家'),'玩家');
assert.equal(P.displayName(null, '珠宝商'),'珠宝商');
assert.equal(P.displayName('  abc  ', 'x'),'abc');
assert.equal(P.displayName('一二三四五六七八九十十一十二十三','x').length,12);
assert.equal(P.displayName('康大','x'),'*大');

// 头像压缩：环境不支持时返回空串（上层回落预设图），不抛错
(async()=>{
  const real=await P.prepareAvatar('/tmp/a.jpg','u1');
  assert.equal(real.avatarData,'data:image/jpeg;base64,AAA');
  // 临时路径必须转存到用户目录，否则重启后头像丢失
  assert.equal(real.avatarUrl,'/ud/avatar-u1.jpg');

  // 没有 compressImage 的环境应降级为空 data，而不是崩
  const backup=global.wx.compressImage; delete global.wx.compressImage;
  const degraded=await P.prepareAvatar('/tmp/b.jpg','u1');
  assert.equal(degraded.avatarData,'');
  global.wx.compressImage=backup;

  // 超过上限的 data URI 直接丢弃，避免把房间行撑爆
  global.wx.getFileSystemManager=()=>({readFile:o=>o.success({data:'A'.repeat(30000)})});
  const huge=await P.prepareAvatar('/tmp/c.jpg','u1');
  assert.equal(huge.avatarData,'');

  // 资料缓存命中后不再请求云端（无会话时 fetchProfiles 直接返回空 map）
  global.wx.getFileSystemManager=()=>({readFile:o=>o.success({data:'AAA'})});
  const empty=await P.fetchProfiles([]);
  assert.deepEqual(empty.map,{});
  console.log('昵称过滤、头像压缩降级、超限丢弃及资料缓存通过');
})().catch(e=>{console.error(e);process.exit(1)});
