const {LOAN}=require('../engine/rules-data');
function post(book,game,act,events){
  function add(label,n){if(n) book[label]=(book[label]||0)+n;}
  const reduced=events.find(e=>e.type==='BLIND_PASSENGER' && e.seat===0);
  for(const e of events){
    if(e.type==='CARGO_PAYOUT') add('船上分红',game.vs.ships[e.lane].crew.filter(p=>p.seat===0).length*e.each);
    if(e.type==='PLUNDER') add('海盗分赃',e.pirates.filter(s=>s===0).length*e.each);
    if(e.seat!==0) continue;
    switch(e.type){
      case 'PLACE': add(({cargo:'船上',dock:'船坞',harbor:'港口',pilot:'领航',pirate:'海盗'})[act.spot.kind]+'投入',-(reduced?reduced.paid:e.cost));break;
      case 'AUCTION_WON':add('竞标付款',-e.price);break;
      case 'BUY_SHARE':add('购股付款',-e.price);break;
      case 'HARBOR_PAYOUT':add('港口收入',e.amount);break;
      case 'DOCK_PAYOUT':add('船坞收入',e.amount);break;
      case 'INSURANCE_TAKE':add('保险预收',e.amount);break;
      case 'INSURANCE_PAY':add('保险实赔',-e.paid);break;
      case 'MORTGAGE':add('抵押借入',e.amount);break;
      case 'REDEEM':add('赎回付款',-LOAN.redeem);break;
    }
  }
}
function summary(book,dc,dw){
  const rows=Object.keys(book).map(name=>({name,value:book[name]}));
  const rest=dc-rows.reduce((n,r)=>n+r.value,0);
  if(rest) rows.push({name:'其他现金调整',value:rest});
  const main=rows.filter(r=>r.value>0 && r.name!=='抵押借入' && r.name!=='其他现金调整').sort((a,b)=>b.value-a.value)[0];
  return {rows,dc,dw,assets:dw-dc,main:main?main.name+' +'+main.value:''};
}
module.exports={post,summary};