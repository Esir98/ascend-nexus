let running=true, page='overview', range='15m', sampleTime=new Date();
const periods={'15m':15,'1h':60,'24h':1440};
const levels={check:'正常',info:'信息',warn:'告警'};
const logs=[
  [12, 13,'info','DeepSeek-V3.1 压测进度达到 78%'],
  [108, 21,'warn','设备连接超时，已标记为离线'],
  [327, 12,'check','Decode 实例健康检查通过'],
  [645, 11,'check','与 NPU-12 的 UB 链路检查通过'],
  [875, 14,'info','资源已释放，8 张 NPU 卡可用'],
  [1530, 18,'info','Qwen3-32B 虚拟 Decode 压测启动'],
  [2180, 15,'check','Qwen3-235B 推理服务检查通过'],
  [2808, 16,'info','Qwen3-235B 压测启动'],
  [3912, 19,'info','资源已释放，8 张 NPU 卡可用'],
  [4740, 20,'info','资源已释放，8 张 NPU 卡可用'],
  [5400, 17,'check','Qwen3-Next 服务健康检查通过'],
  [5616, 13,'info','DeepSeek-V3.1 压测启动'],
  [46860, 12,'check','DeepSeek-R1 Decode 服务已就绪'],
  [46920, 11,'check','DeepSeek-R1 Prefill 服务已就绪']
].map(([age,id,kind,text])=>({time:new Date(sampleTime-age*1000),id,kind,text}));
function newLog(id,kind,text) {
  logs.unshift({time:new Date(sampleTime),id,kind,text});
  if(logs.length>80)logs.pop();
  drawTicker();
}
function drawTicker() {
  $('#news').innerHTML=logs.slice(0,3).map(e=>`<button data-device="${e.id}" class="news-item ${e.kind}"><time>${clockText(e.time)}</time>${icon(e.kind)}<span><b>NPU-${e.id}</b>　${e.text}</span></button>`).join('');
}
function chartPath(values,w,h,lo,hi) {
  const points=values.map((v,i)=>[w*i/(values.length-1),h*(1-(v-lo)/(hi-lo||1))]);
  const f=n=>n.toFixed(1);
  let path='M0 '+f(points[0][1]);
  for(let i=1;i<points.length;i++){
    const [x0,y0]=points[i-1], [x,y]=points[i];
    const sy=(y-(points[i-2]||points[i-1])[1])/6,ey=((points[i+1]||points[i])[1]-y0)/6;
    path+=`C${f(x0+(x-x0)/3)} ${f(y0+sy)} ${f(x-(x-x0)/3)} ${f(y-ey)} ${f(x)} ${f(y)}`;
  }
  return {path,y:points.at(-1)[1]};
}
function area(name,values,w,h,color,lo,hi,small=false) {
  const {path,y}=chartPath(values,w,h,lo,hi);
  return `<defs><linearGradient id="${name}" x1="0" x2="0" y1="0" y2="1">
    <stop stop-color="${color}" stop-opacity=".38"/><stop offset="1" stop-color="${color}" stop-opacity=".01"/></linearGradient></defs>
    <path d="${path} L${w} ${h} H0Z" fill="url(#${name})"/>
    <path d="${path}" fill="none" stroke="${color}" stroke-width="${small?1.85:2.4}" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    ${small?'':`<circle cx="${w}" cy="${y}" r="7" fill="${color}" opacity=".25"/><circle cx="${w}" cy="${y}" r="3.8" fill="${color}" stroke="white" stroke-width="1.5"/>`}`;
}
const metrics=[
  ['online','servers','在线设备','#5096ff','在线设备数 / 已登记设备数'],
  ['free','cpu','空闲 NPU','#2bd6ad','空闲卡数 / 在线卡数，离线卡不计入可用资源'],
  ['util','gauge','NPU 利用率','#529aff','在线卡的平均利用率'],
  ['memPct','memory','显存使用率','#ab87ff','在线卡已用显存占总显存的比例'],
  ['power','power','集群功耗','#ffb457','在线 NPU 功耗之和']
];
function drawMetrics() {
  const s=sim.stats,history=sim.series('15m');
  const existing=$('#kpis');
  if(existing.childElementCount){
    metrics.forEach(([key],i)=>{
      const el=existing.children[i],value=el.querySelector('strong');
      const next=i<2?String(s[key]):s[key].toFixed(1);
      if(i===1&&value.textContent!==next){
        el.querySelectorAll('.dots i').forEach((cell,index)=>cell.classList.toggle('on',index<s.free));
      }
      if(value.textContent!==next)value.textContent=next;
      if(i<2)return;
      const vals=history[key].slice(-26);
      const {path}=chartPath(vals,102,48,Math.min(...vals)*.9,Math.max(...vals)*1.03);
      const [fill,line]=el.querySelectorAll('.mini path');
      fill.setAttribute('d',path+' L102 48 H0Z');
      line.setAttribute('d',path);
    });
    return;
  }
  $('#kpis').innerHTML=metrics.map(([key,ico,title,color,desc],i)=>{
    let chart;
    if(i===0)chart=`<div class="mini columns">${repeat(s.total,()=>'<i></i>')}</div>`;
    else if(i===1)chart=`<div class="mini dots" style="grid-template:repeat(${Math.ceil(s.online/2)},1fr)/repeat(16,1fr)">${repeat(s.online*8,i=>`<i class="${i<s.free?'on':''}"></i>`)}</div>`;
    else {
      const vals=history[key].slice(-26);
      chart=`<svg viewBox="0 0 102 48" preserveAspectRatio="none" class="mini" aria-hidden="true">${area(key+'Fill',vals,102,48,color,Math.min(...vals)*.9,Math.max(...vals)*1.03,true)}</svg>`;
    }
    return `<div class="kpi" style="--c:${color}" title="${desc}">
      <div class="kpi-name">${icon(ico)}${title}</div>
      <div class="kpi-value"><strong>${i<2?s[key]:s[key].toFixed(1)}</strong>
      ${i<2?`<span class="divider">/</span><span>${i===0?s.total:s.online*8}</span>`:`<span>${i===4?'kW':'%'}</span>`}</div>${chart}</div>`;
  }).join('');
}
const plot=$('#plot');
let chartFocus=null;
function pointTime(fraction){
  return new Date(sampleTime.getTime()-(1-fraction)*periods[range]*60000);
}
function drawTrend(){
  if(!plot.clientWidth)return;
  const vals=sim.series(range).throughput;
  const tps=vals.at(-1), change=(tps/vals[0]-1)*100;
  $('#tps').textContent=fmt(tps);
  const delta=$('#delta');
  delta.innerHTML=icon(change>=0?'upRight':'downRight')+Math.abs(change).toFixed(1)+'%';
  delta.classList.toggle('negative',change<0);
  delta.title='与'+clockText(pointTime(0))+' 相比';
  const px=Math.min(14,Math.max(11,plot.clientWidth/30)),left=px*2.55,top=px*.9;
  const w=plot.clientWidth-left-9,h=Math.max(plot.clientHeight-top-2*px-3,35);
  const step=Math.max(1000,Math.ceil((Math.max(...vals)-Math.min(...vals))/3000)*1000);
  const lo=Math.max(0,Math.floor(Math.min(...vals)/step)*step), hi=lo+step*4;
  plot.innerHTML=`<svg width="100%" height="100%" font-size="${px}" fill="#7e93b2">
    <g transform="translate(${left} ${top})">
    ${repeat(5,i=>`<g transform="translate(0 ${h*i/4})"><path d="M0 0H${w}" stroke="#2b3c55" stroke-dasharray="${i<4?'3 4':'none'}"/><text text-anchor="end" x="-9" dy=".35em">${(hi-step*i)/1000}k</text></g>`)}
    ${area('trendFill',vals,w,h,'#4798ff',lo,hi)}
    ${repeat(6,i=>`<text x="${w*i/5}" y="${h+px*1.8}" text-anchor="${i===5?'end':i===0?'start':'middle'}">${clockText(pointTime(i/5),false)}</text>`)}
    <g id="cross" visibility="hidden"><line y1="0" y2="${h}" stroke="#719bd3" stroke-dasharray="4 4"/><circle r="4" fill="#559bff" stroke="#e2f1ff" stroke-width="1.6"/></g>
    </g></svg>`;
  plot.onpointermove=e=>{
    const rect=plot.getBoundingClientRect();
    chartFocus=e.clientX;
    const i=Math.max(0,Math.min(vals.length-1,Math.round((e.clientX-rect.left-left)*(vals.length-1)/w)));
    const x=w*i/(vals.length-1), y=h*(1-(vals[i]-lo)/(hi-lo));
    $('#cross').setAttribute('visibility','visible');
    $('#cross').setAttribute('transform',`translate(${x} 0)`);
    $('#cross circle').setAttribute('cy',y);
    pop(`<small>${clockText(pointTime(i/(vals.length-1)))}</small><strong>${fmt(vals[i])} tok/s</strong>`,rect.left+left+x,rect.top+y);
  };
  if(chartFocus!==null)plot.onpointermove({clientX:chartFocus});
}
new ResizeObserver(drawTrend).observe(plot);
function progressMarkup(t,i){
  return `<button class="progress-row" data-job="${t.id}" style="--c:${jobColors[i]}">
    <span class="job-line"><strong>${t.model}</strong><span class="job-id">NPU-${t.id}</span><b></b></span>
    <span class="track"><i></i></span>
  </button>`;
}
function drawProgress(){
  $('#job-count').textContent=sim.tasks.filter(t=>t.progress<100).length;
  if(!$('#progress-list').children.length)$('#progress-list').innerHTML=sim.tasks.map(progressMarkup).join('');
  $$('.progress-row').forEach((row,i)=>{
    const t=sim.tasks[i];
    row.querySelector('b').textContent=t.progress===100?'已完成':Math.floor(t.progress)+'%';
    row.querySelector('.track i').style.width=t.progress+'%';
    row.classList.toggle('done',t.progress===100);
  });
}
function drawOverview() {
  drawProgress();
  drawTrend();
  updateMap();
  const hovered=$('.node:hover');
  if(hovered&&!$('#popover').hidden&&chartFocus===null)nodeTip(hovered);
}
function hidePop() {
  $('#popover').hidden=true;
  chartFocus=null;
}
function pop(html,x,y) {
  const el=$('#popover');
  el.innerHTML=html;
  el.hidden=false;
  el.style.left=Math.max(8,Math.min(innerWidth-el.offsetWidth-10,x-el.offsetWidth/2))+'px';
  el.style.top=(y<el.offsetHeight+18?y+30:y-el.offsetHeight-12)+'px';
}
plot.addEventListener('pointerleave',()=>{
  hidePop();
  $('#cross')?.setAttribute('visibility','hidden');
});
function nodeTip(node) {
  const d=device(node.dataset.device),r=node.getBoundingClientRect();
  const body=d.status==='offline'?'无法获取设备指标':d.status==='idle'?'卡 0–7 均可用':
  `${d.model} · TP ${d.tp}<div>服务容器　${d.containers[0].name}</div><div>利用率 ${d.util}%　显存 ${d.memPct}%</div>`;
  const y=Math.min(r.top,node.querySelector('.node-label').getBoundingClientRect().top);
  pop(`<div class="between"><strong>${ip(d)}</strong>${statusTag(d)}</div><div>${body}</div>`,r.left+r.width/2,y);
}
world.addEventListener('pointerover',e=>{
  const n=e.target.closest('.node');
  if(n&&!n.contains(e.relatedTarget)&&e.pointerType!=='touch'&&!drag) {
    nodeTip(n);
    $('[data-wire="'+n.dataset.device+'"]').classList.add('hot');
  }
});
world.addEventListener('pointerout',e=>{
  const n=e.target.closest('.node');
  if(n&&!n.contains(e.relatedTarget)){
    hidePop();
    $('.wire.hot')?.classList.remove('hot');
  }
});
