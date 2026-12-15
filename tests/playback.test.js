const assert=require('node:assert/strict');
let p,timer;
global.Page=o=>p=o;global.wx={};
require('../manila-independent/pages/history/history');
global.setTimeout=(fn,ms)=>timer={fn,ms};global.clearTimeout=()=>timer=null;
p.setData=x=>Object.assign(p.data,x);
p.frames=[{part:1},{part:1},{part:2}];p.starts=[0,2];p.reports=['a','b'];p.voyages=[[],[]];
p.setData({cursor:0,part:1,last:2,rate:1});p.playReplay();assert.equal(timer.ms,1500);p.speedReplay();assert.equal(timer.ms,750);timer.fn();assert.equal(p.data.cursor,1);p.speedReplay();assert.equal(timer.ms,375);timer.fn();assert.equal(p.data.analysis,'b');assert.equal(p.data.playing,false);p.playReplay();assert.equal(p.data.cursor,0);p.onHide();assert.equal(timer,null);p.jumpReplay({detail:{value:1}});assert.equal(p.data.cursor,2);p.stepReplay({detail:{},currentTarget:{dataset:{delta:-1}}});assert.equal(p.data.part,1);p.stepReplay({detail:{value:0}});assert.equal(p.data.cursor,0);p.playReplay();p.jumpMoment({currentTarget:{dataset:{frame:1}}});assert.equal(p.data.cursor,1);assert.equal(timer,null);p.jumpMoment({currentTarget:{dataset:{frame:2}}});assert.equal(p.data.cursor,1);p.playReplay();p.onUnload();assert.equal(timer,null);console.log('播放、调速、跨程、跳转、拖动及生命周期通过');
