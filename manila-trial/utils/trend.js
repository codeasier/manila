module.exports=function trend(reports){
  const points=reports.map(r=>r.rows.slice().sort((a,b)=>a.seat-b.seat).map(p=>p.wealth));
  points.unshift(reports[0].rows.slice().sort((a,b)=>a.seat-b.seat).map(p=>p.wealth-p.dw));
  const values=[].concat(...points),low=Math.min(...values),high=Math.max(...values);
  const y=v=>high===low?90:180*(high-v)/(high-low);
  const rank=row=>1+row.filter(v=>v>row[0]).length;
  const colors=['#ffd378','#62ded0','#ffa5bb','#bcaaff','#96caff'];
  const series=reports[0].rows.map(({seat,name})=>{
    const lines=[],dx=480/reports.length;
    for(let i=1;i<points.length;i++){
      const top=y(points[i-1][seat]),dy=y(points[i][seat])-top;
      lines.push({i,style:`left:${dx*(i-1)}rpx;top:${top}rpx;width:${Math.sqrt(dx*dx+dy*dy)}rpx;transform:rotate(${Math.atan2(dy,dx)}rad);background:${colors[seat]};`});
    }
    return {seat,name:seat===0?'我':name,color:colors[seat],lines};
  }).sort((a,b)=>b.seat-a.seat);
  const changes=reports.map((r,i)=>({part:i+1,gain:points[i+1][0]-points[i][0],from:rank(points[i]),to:rank(points[i+1])}));
  const best=changes.reduce((a,b)=>b.gain>a.gain?b:a);
  const worst=changes.reduce((a,b)=>b.gain<a.gain?b:a);
  const links=[];
  if(best.gain>0) links.push({part:best.part,text:`最佳 · 第${best.part}程 +${best.gain}`});
  if(worst.gain<0) links.push({part:worst.part,text:`最大损失 · 第${worst.part}程 ${worst.gain}`});
  for(const c of changes) if(c.from!==c.to) links.push({part:c.part,text:`第${c.part}程 · 第${c.from} → 第${c.to}名`});
  return {series,links,low,high,net:points[points.length-1][0]-points[0][0],positive:best.gain>0};
};