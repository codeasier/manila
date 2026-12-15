const a=require('assert'),audio=require('../manila-independent/utils/port-audio');
const players=[];
global.wx={createInnerAudioContext(){const p={onError(){},play(){this.active=true},stop(){this.active=false},pause(){this.active=false},destroy(){this.dead=true}};players.push(p);return p}};
const c=audio.create();c.show({music:false,sound:false});c.cue('ROLL');a.equal(players.length,0);
c.show({music:true,sound:false});c.cue('ROLL');a.equal(players.length,1);a(players[0].loop);
c.hide();a(!players[0].active);c.show({music:false,sound:true});
for(const key of Object.keys(audio.cues)){c.cue(key);a(require('fs').existsSync(__dirname+'/../manila-independent'+players[1].src));}
a.equal(players.length,2);c.hide();c.cue('ROLL');a(!players[1].active);c.destroy();a(players.every(p=>p.dead));console.log('声音开关、素材、后台暂停、资源释放通过');
