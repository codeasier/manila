const fields = [
  {name:'每步时限', labels:['不限时','30 秒','60 秒','90 秒','120 秒']},
  {name:'超时处理', labels:['仅提醒','代一步','连续托管']},
  {name:'动画节奏', labels:['标准','1.5 倍','跳过']},
  {name:'AI 思考', labels:['默认','快速','从容']}
];
function normalize(raw) {
  const a = fields.map(({labels},i)=>Array.isArray(raw) && Number.isInteger(raw[i]) && labels[raw[i]] ? raw[i] : 0);
  if (!a[0]) a[1]=0;
  return a;
}
function resolve(raw,guided,online) {
  const [time,mode,speed,delay]=normalize(online ? null : raw);
  return {seconds:time*30,mode:guided ? 0 : mode,rate:[1,1.5,0][speed],delay:[0,200,1100][delay]};
}
module.exports={fields,normalize,resolve};
