const sections={
  devices:['servers','设备列表','搜索设备、IP 或模型'],
  jobs:['gauge','压测任务','搜索模型、设备或工具'],
  events:['history','事件日志','搜索设备或事件内容']
};
const dateText=t=>[t.getFullYear(),pad(t.getMonth()+1),pad(t.getDate())].join('-');
const dateShort=t=>pad(t.getMonth()+1)+'-'+pad(t.getDate())+' '+clockText(t);
function options(values) {
  return values.map(([key,name])=>`<option value="${key}">${name}</option>`).join('');
}
function openSection(){
  const [ico,title,placeholder]=sections[page];
  $('#page').dataset.section=page;
  const filterValues={
    devices:Object.entries(statuses).map(([key,v])=>[key,v.label]),
    jobs:[['running','压测中'],['done','已完成']],
    events:Object.entries(levels)
  };
  $('#page').innerHTML=`<div class="panel-head sub-head"><h2>${icon(ico)}${title}<span class="count" id="result-count"></span></h2>
    <div class="queries"><label class="search">${icon('search')}<input id="find" aria-label="${placeholder}" placeholder="${placeholder}" type="search"></label>
    <div class="range-picker"><select id="filter" aria-label="筛选${title}"><option value="">${page==='events'?'全部级别':'全部状态'}</option>${options(filterValues[page])}</select>${icon('down')}</div></div></div>
    <div class="scroll" id="results"></div>`;
  $('#find').oninput=drawSection;
  $('#filter').onchange=drawSection;
  drawSection();
}
function resourceCell(v,d,color){
  return d.status==='offline'?'—':`<div class="usage" style="--c:${color}"><span class="track"><i style="width:${v}%"></i></span><span>${v}%</span></div>`;
}
function drawSection(){
  const raw=$('#find').value.trim().toLowerCase(), filter=$('#filter').value;
  // A machine suffix such as "92" would otherwise also match the subnet prefix 192.
  const q=/^\d{2,3}$/.test(raw)&&device(raw)?'npu-'+raw:raw.replace(/^npu\s*(\d+)$/,'npu-$1');
  const match=(f,v)=>(!filter||filter===f)&&v.toLowerCase().includes(q);
  let rows,cols;
  if(page==='devices'){
    cols=['设备名称','IP 地址','状态','服务 / 角色','空闲卡','NPU 利用率','显存使用率','运行容器',''];
    rows=sim.devices.filter(d=>match(d.status,`NPU-${d.id} ${ip(d)} ${d.model} ${workload(d)} ${d.containers.map(c=>c.name).join(' ')}`)).map(d=>`<tr data-device="${d.id}">
      <td><button data-device="${d.id}" class="table-link">${icon('servers')}NPU-${d.id}</button></td><td>${ip(d)}</td>
      <td>${statusTag(d)}</td><td>${d.model?`${d.model}<small>${workload(d)}</small>`:'—'}</td>
      <td>${d.status==='offline'?'—':d.free+' / 8'}</td><td>${resourceCell(d.util,d,'#539cff')}</td><td>${resourceCell(d.memPct,d,'#ae83ff')}</td>
      <td>${d.status==='offline'?'—':d.containers.filter(c=>c.state==='running').length}</td><td>${icon('chevron')}</td></tr>`);
  }else if(page==='events'){
    cols=['时间','级别','相关设备','事件详情',''];
    rows=logs.filter(e=>match(e.kind,`NPU-${e.id} ${ip(e)} ${e.text} ${levels[e.kind]}`)).map(e=>`<tr data-device="${e.id}">
      <td>${dateShort(e.time)}</td><td><span class="severity ${e.kind}">${icon(e.kind)}${levels[e.kind]}</span></td>
      <td><button class="table-link" data-device="${e.id}">NPU-${e.id}</button></td><td>${e.text}</td><td>${icon('chevron')}</td></tr>`);
  }else{
    cols=['模型','执行设备','压测工具','模式','进度','吞吐量','TTFT','TPOT','剩余时间',''];
    rows=sim.tasks.filter(t=>match(t.progress===100?'done':'running',`NPU-${t.id} ${ip(t)} ${t.model} ${t.tool} ${t.virtual?'虚拟 Decode':'混合压测'}`)).map(t=>`<tr data-job="${t.id}">
      <td><button class="table-link" data-job="${t.id}">${t.model}</button></td><td>NPU-${t.id}</td>
      <td>${t.tool}</td><td>${t.virtual?'虚拟 Decode':'混合压测'}</td><td>${t.progress===100?'已完成':resourceCell(t.progress,device(t.id),jobColors[sim.tasks.indexOf(t)])}</td>
      <td>${fmt(t.throughput)} tok/s</td><td>${t.virtual?'—':t.ttft+' ms'}</td><td>${t.tpot} ms</td><td>${elapsed(t.total-t.elapsed)}</td><td>${icon('chevron')}</td></tr>`);
  }
  $('#result-count').textContent=rows.length;
  const target=$('#results');
  target.classList.toggle('full-list',page==='devices'&&rows.length===sim.devices.length);
  const focusIndex=$$('#results button').indexOf(document.activeElement);
  target.innerHTML=`<table class="data"><thead><tr>${cols.map(n=>`<th>${n}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`+
    (rows.length?'':'<div class="empty">没有匹配的记录<button id="clear-search">清除筛选</button></div>');
  if(focusIndex>=0) $$('#results button')[focusIndex]?.focus({preventScroll:true});
}
function go(next){
  page=next;
  hidePop();
  $$('.demo-nav .nav-item').forEach(b=>{
    b.classList.toggle('active',b.dataset.nav===page);
    if(b.dataset.nav===page)b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current');
  });
  $('#page').hidden=page==='overview';
  $('#ticker').hidden=page==='events';
  $('#overview').hidden=page!=='overview';
  if(page==='overview'){
    $('#page').replaceChildren();
    setMode(mode);
    drawOverview();
  }else openSection();
}
function updateClock(){
  const t=new Date();
  const display=$('#clock');
  if(!display.firstChild) display.append(document.createElement('span'),document.createTextNode(''));
  if(display.firstChild.textContent!==dateText(t)) display.firstChild.textContent=dateText(t);
  display.lastChild.data=clockText(t);
}
function update(){
  if(!running||document.hidden||document.body.classList.contains('actual'))return;
  sampleTime=new Date();
  const latest=logs[0];
  const prev=sim.tasks.map(t=>Math.floor(t.progress/5));
  sim.tick();
  sim.tasks.forEach((t,i)=>{
    if(Math.floor(t.progress/5)!==prev[i]){
      if(t.progress===100) newLog(t.id,'check',t.model+' 压测已完成，设备资源已释放');
      else newLog(t.id,'info',t.model+' 压测进度达到 '+Math.floor(t.progress)+'%');
    }
  });
  drawMetrics();
  if(page==='overview')drawOverview();
  else if(page!=='events'||logs[0]!==latest)drawSection();
  updateDrawer();
}
function toggleLive(){
  running=!running;
  const live=$('#live');
  live.classList.toggle('paused',!running);
  live.querySelector('span').textContent=running?'模拟数据':'模拟已暂停';
  live.querySelector('svg').outerHTML=icon(running?'pause':'play');
  live.setAttribute('aria-label',running?'暂停模拟数据':'继续模拟数据');
  live.title=running?'每 3 秒更新一次，点击暂停模拟':'点击继续模拟';
  document.body.classList.toggle('paused',!running);
}
async function fullscreen(){
  try{
    if(document.fullscreenElement)await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  }catch{
    $('#notice').textContent='浏览器未允许全屏，请按 F11 切换。';
    $('#notice').hidden=false;
    setTimeout(()=>$('#notice').hidden=true,3500);
  }
}
document.addEventListener('fullscreenchange',()=>{
  const full=!!document.fullscreenElement;
  $('#full').innerHTML=icon(full?'shrink':'expand');
  $('#full').title=(full?'退出全屏':'全屏显示')+' (F)';
  $('#full').setAttribute('aria-label',full?'退出全屏':'全屏显示');
});
document.addEventListener('keydown',e=>{
  if(e.target.matches('input,select')||$('dialog[open]')||e.ctrlKey||e.altKey||e.metaKey||e.repeat)return;
  if(e.key.toLowerCase()==='f')fullscreen();
  if(e.key==='Escape'&&page==='overview'&&!document.body.classList.contains('actual')){
    selectedStatus='';
    applyFilter();
    zoomMap('reset');
  }
});
$('#range').addEventListener('change',e=>{range=e.target.value;drawTrend();});
document.addEventListener('click',e=>{
  if(e.target.closest('dialog'))return;
  const t=e.target.closest('button,[data-device],[data-job]');
  if(!t)return;
  hidePop();
  const a=t.dataset;
  if(a.nav&&!document.body.classList.contains('actual'))go(a.nav);
  else if(a.device)openDevice(a.device);
  else if(a.job)openJob(a.job);
  else if(a.mode)setMode(a.mode);
  else if(a.zoom)zoomMap(a.zoom);
  else if(a.filter){selectedStatus=selectedStatus===a.filter?'':a.filter;applyFilter();}
  else if(t.id==='full')fullscreen();
  else if(t.id==='live')toggleLive();
  else if(t.id==='clear-search'){$('#find').value='';$('#filter').value='';drawSection();}
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)updateClock()});
window.addEventListener('resize',hidePop);
updateClock();
startReal();
setInterval(()=>{if(!document.hidden)updateClock()},1000);
setInterval(update,3000);
