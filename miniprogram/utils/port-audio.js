const cues={BID:'wood',PLACE:'wood',ROLL:'dice',ARRIVE:'bell',DOCK:'storm',PLUNDER:'raid',PIRATE_BOARD:'raid',CARGO_PAYOUT:'coin',HARBOR_PAYOUT:'coin',DOCK_PAYOUT:'coin',PRICE_UP:'bell'};
function create(){
  let music,fx,visible=false,sound=false;
  function safely(fn){try{return fn();}catch(e){return null;}}
  function player(loop){
    const p=wx.createInnerAudioContext();
    p.loop=loop; p.volume=loop ? 0.19 : 0.55;
    p.onError(()=>{});
    return p;
  }
  return {
    show(settings){
      visible=true; sound=settings.sound!==false;
      safely(()=>{
        if(settings.music===false){if(music) music.pause();return;}
        if(!music){music=player(true);music.src='/assets/audio/harbor.m4a';}
        music.play();
      });
    },
    cue(type){
      if(!visible || !sound || !cues[type])return;
      safely(()=>{
        if(!fx)fx=player(false);else fx.stop();
        fx.src='/assets/audio/'+cues[type]+'.m4a';fx.play();
      });
    },
    hide(){visible=false;if(music)safely(()=>music.pause());if(fx)safely(()=>fx.stop());},
    destroy(){visible=false;[music,fx].forEach(p=>{if(p)safely(()=>p.destroy());});music=fx=null;}
  };
}
module.exports={create,cues};
