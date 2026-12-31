// The diagram uses a shared, resolution-independent set of rack and fabric parts.
const repeat = (n, fn) => Array.from({length:n}, (_, i) => fn(i)).join('');
function gradients(name, colors, vertical=false) {
  return `<linearGradient id="${name}" x1="0" y1="0" x2="${vertical?0:1}" y2="1">${colors.map((color,i)=>`<stop offset="${i/(colors.length-1)}" stop-color="${color}"/>`).join('')}</linearGradient>`;
}
function equipment() {
  return `<svg width="0" height="0" aria-hidden="true" style="position:absolute;pointer-events:none"><defs>
    ${gradients('steelTop',['#7794c5','#435e8d','#2e4671','#5c7fae'])}
    ${gradients('steelFront',['#405880','#253858','#36517a'])}
    ${gradients('steelSide',['#24395e','#0c192f','#1e3153'])}
    ${gradients('switchFace',['#509dff','#1b54b4','#123686','#377ee2'])}
    ${gradients('switchTop',['#3869c4','#2768ee','#1843aa','#163681'])}
    ${gradients('ice',['#fff','#78efff','#1b9bff'])}
    <radialGradient id="coreGlow"><stop stop-color="#1384ff" stop-opacity=".74"/><stop offset=".55" stop-color="#116aff" stop-opacity=".27"/><stop offset="1" stop-color="#0c59f7" stop-opacity="0"/></radialGradient>
    <g id="rackUnit">
      <g transform="matrix(1 .47 0 1 -46 -27)">
        <rect width="46" height="15" rx="1.2" fill="url(#steelFront)" stroke="#0a152c" stroke-width=".8"/>
        <path d="M1 1h44" stroke="#92b9f8" opacity=".7" stroke-width=".9"/>
        <rect x="3.6" y="3.3" width="39" height="8.8" rx="1.3" fill="#051124" stroke="#151f39"/>
        <path d="M6.5 6h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M6 9.6h8m2 0h3" stroke="#527594" stroke-width="1.1"/>
        ${repeat(6,i=>`<rect x="${23+i*2.4}" y="5.3" width="1.3" height="4.8" rx=".5" fill="#354666"/>`)}
        <circle cx="39" cy="7.4" r="1.5" fill="currentColor"/>
        <path d="M1.5 3v9" stroke="#7595c7" stroke-width=".8"/>
      </g>
      <g transform="matrix(1 -.47 0 1 0 -5.38)">
        <rect width="46" height="15" rx=".9" fill="url(#steelSide)" stroke="#0e1a30" stroke-width=".6"/>
        <path d="M1 1h44" stroke="#5574a6" opacity=".58"/>
        <path d="M3 4h40v7H3z" fill="#0b172a"/>
        ${repeat(12,i=>`<path d="M${5+i*2.4} 5v5" stroke="#294066" stroke-width="1.4"/>`)}
        <path d="M36 6h4m-4 3h4" stroke="currentColor" stroke-width="1.4" opacity=".9"/>
      </g>
    </g>
    <g id="rack">
      <path d="M-58 28 0 0 58 28v5L0 61-58 33Z" fill="#041022" stroke="currentColor" stroke-opacity=".4"/>
      <path d="M-58 28 0 0 58 28 0 56Z" fill="currentColor" fill-opacity=".22" stroke="currentColor" stroke-width="1.6"/>
      <path d="m-50 25 50 23.5L50 25v4L0 53-50 29Z" fill="currentColor"/>
      <path d="M-47-25 0-46 47-25v50L0 47l-47-22Z" fill="#071226"/>
      <use href="#rackUnit" y="32"/><use href="#rackUnit" y="16"/><use href="#rackUnit"/>
      <path d="M-46-27 0-49l46 22L0-5.38Z" fill="url(#steelTop)" stroke="#95b5e5" stroke-width="1"/>
      <path d="M-38-27 0-45l38 18L0-9Z" stroke="#91b0d8" stroke-opacity=".48" stroke-width=".8" fill="#122a51" fill-opacity=".19"/>
      <path d="M-32-27-6-39M6-15l26-12" stroke="#cce3ff" opacity=".38"/>
      <g transform="matrix(1 .47 -1 .47 0 -28)">
        ${repeat(6,i=>`<path d="M-10 ${i*3-8}h19" stroke="#1c3357" stroke-width="1.6"/>`)}
      </g>
      <path d="m-39-24 12 5.6m54 0 12-5.6" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/>
      <path d="M0-5.38v47" stroke="#6785bd" stroke-width="1" opacity=".6"/>
    </g>
    <g id="switchLayer">
      <path d="m-81-7 81 37L81-7V7L0 46-81 7Z" fill="#0b2557" stroke="#488dfa" stroke-width="1.3" stroke-linejoin="round"/>
      <path d="M-81-7 0 30v16L-81 7Z" fill="url(#switchFace)"/>
      <path d="M-81-7 0-45 81-7 0 31Z" fill="url(#switchTop)" stroke="#62adff" stroke-width="1.2"/>
      <path d="M-81 4 0 42 81 4" stroke="#36c6ff" fill="none" stroke-width="2"/>
      <path d="M-81 5 0 43 81 5" stroke="#0863ff" fill="none" stroke-width="5" opacity=".5"/>
      ${repeat(2,j=>`<g transform="scale(${j?-1:1} 1)"><g transform="matrix(1 .47 0 1 -81 -7)">
        ${repeat(12,i=>`<rect x="${6+i*5.4}" y="2" width="3.6" height="5.7" rx=".6" fill="${i%5===0?'#60efff':'#081f52'}"/>`)}
        <path d="M72 2v6m3-6v6" stroke="#81eaff" stroke-width="1.5"/>
      </g></g>`)}
    </g>
    <g id="hub">
      <ellipse rx="189" ry="119" fill="url(#coreGlow)"/>
      <g fill="none">
        <ellipse cy="23" rx="128" ry="61" stroke="#2383ff" opacity=".45"/>
        <ellipse cy="23" rx="121" ry="57" stroke="#2a99ff" stroke-width="3" stroke-dasharray="1.4 6" opacity=".65"/>
        <ellipse cy="23" rx="111" ry="52" stroke="#2499ff" stroke-dasharray="58 72 23 41" stroke-width="2.5" class="orbit"/>
      </g>
      <path d="M-96 20 0-25 96 20 0 66Z" fill="#0d285b" stroke="#478cff" stroke-width="2"/>
      <use href="#switchLayer" y="10"/><use href="#switchLayer" y="-8"/><use href="#switchLayer" y="-26"/>
      <path d="M-72-33 0-67 72-33 0 1Z" stroke="#62baff" fill="#0b39a7" fill-opacity=".5" stroke-width="1.2"/>
      <path d="M-56-33 0-59 56-33 0-7Z" stroke="#388dff" fill="none"/>
      <g fill="url(#ice)" stroke="#bdefff" stroke-width="1.2" stroke-linejoin="round">
        <path d="M-31-28 0-14l31-14v6L0-8l-31-14Z" fill="#42beff"/>
        <path d="M-31-39 0-25l31-14v6L0-19l-31-14Z" fill="#6de8ff"/>
        <path d="M-31-50 0-65l31 15L0-35Z M-15-50 0-43l15-7-15-7Z" fill-rule="evenodd"/>
      </g>
    </g>
  </defs></svg>`;
}
document.body.insertAdjacentHTML('afterbegin',equipment());

let mode='map', selectedStatus='', zoom=1, pan={x:0,y:0}, drag;
const stage=$('#stage'), world=$('#world');
const pdHosts=[11,12];
const rackSvg = (hub=false) => `<svg class="hardware" viewBox="${hub?'-140 -95 280 190':'-64 -62 128 128'}" fill="none" aria-hidden="true"><use href="#${hub?'hub':'rack'}"/></svg>`;
function loadText(d) {
  if (d.status==='offline') return '已离线';
  if (d.status==='idle') return '8 卡空闲';
  const role=pdHosts.includes(d.id)?(innerWidth<490?d.role[0]:d.role)+' · ':'';
  return role+d.util+'%';
}
function drawMap() {
  if (mode!=='map'||!stage.clientWidth) return;
  const w=stage.clientWidth,h=stage.clientHeight;
  // Allow space for both lines of text even on a short or ultrawide screen.
  const label=innerWidth<=740?32:Math.ceil((Math.max(14,Math.min(innerWidth*.0104,23))+
    Math.max(12,Math.min(innerWidth*.009,19)))*1.32+2);
  const room=h*.5-label-6;
  const size=Math.min(w*.116,room/1.67);
  const topCount=Math.ceil(sim.devices.length/2);
  const nodes=sim.devices.map((d,i)=>{
    const bottom=i>=topCount;
    const count=bottom?sim.devices.length-topCount:topCount;
    const col=i%topCount-(count-1)/2, edge=Math.abs(col);
    const offset=(room-size*.54)*[1,.82,.55][Math.floor(edge)];
    const x=w*(.5+col/count), y=h*.5+(bottom?offset:-offset);
    return {d,x,y,bottom,edge};
  });
  const center=w/2, mid=h/2+size*.18;
  const connections=nodes.map(({x,y,d,bottom,edge},i)=>{
    const fromY=y+size*.21, dir=Math.sign(center-x);
    const dy=(mid-fromY)*(edge>=2?.79:.57);
    const bend=Math.min(Math.abs(dy)*2.1,Math.abs(center-x)*.69);
    const x1=x+dir*bend, x2=center-dir*Math.min(size*.65,Math.abs(x1-center)), y1=fromY+dy;
    const path=edge ? `M${x} ${fromY} L${x1} ${y1} H${x2} L${center} ${mid}` : `M${x} ${fromY} V${mid}`;
    const offline=d.status==='offline';
    return `<g data-status="${d.status}" data-wire="${d.id}" style="color:${statuses[d.status].color}" class="wire ${offline?'disconnected':''}">
      <path d="${path}" stroke-width="9" opacity=".08"/>
      <path d="${path}" stroke-width="4.5" opacity=".18"/>
      <path id="cable${i}" d="${path}" stroke-width="1.55" opacity=".94"/>
      ${offline?'':`<path d="${path}" pathLength="100" stroke-dasharray="6 94" class="signal" stroke-width="2.5" style="animation-delay:-${i*.43}s;animation-duration:${1.6+edge*.86}s"/>
        <circle r="3.5" cx="${edge?x1:x}" cy="${edge?y1:fromY+(mid-fromY)*.48}" fill="#0c1a35" stroke-width="1.6"/>`}
    </g>`;
  }).join('');
  world.style.setProperty('--rack',size+'px');
  world.innerHTML=`<svg class="wires" viewBox="0 0 ${w} ${h}" fill="none" aria-hidden="true">${connections}</svg>
    <button class="hub" data-mode="pd" aria-label="核心交换机，查看 PD 链路" title="查看 PD 链路">${rackSvg(true)}</button>
    ${nodes.map(({d,x,y,bottom})=>`<button data-device="${d.id}" data-status="${d.status}" class="node ${bottom?'lower':'upper'}" style="left:${x}px;top:${y}px;--c:${statuses[d.status].color}" aria-label="查看 NPU-${d.id}，${statuses[d.status].label}">
      ${rackSvg()}<span class="node-label"><strong><i class="dot"></i>NPU-${d.id}</strong><span class="node-value" id="load${d.id}">${loadText(d)}</span></span>
    </button>`).join('')}`;
  applyFilter();
  transformMap();
}
function matrixTile(d) {
  const up=d.status!=='offline';
  return `<button class="tile" data-device="${d.id}" data-status="${d.status}" style="--c:${statuses[d.status].color}">
    <span class="between"><strong>NPU-${d.id}</strong>${statusTag(d)}</span>
    <span class="tile-model">${d.model|| (up?'全部卡可用':'设备未连接')}</span>
    <span class="tile-bars">${d.cards.map(c=>`<span title="卡 ${c.id} · ${up?c.util+'%':'—'}"><i style="height:${c.util}%"></i><b>${c.id}</b></span>`).join('')}</span>
    <span class="between metrics"><span>利用率 <b>${up?d.util+'%':'—'}</b></span><span>HBM <b>${up?d.memPct+'%':'—'}</b></span></span>
  </button>`;
}
function drawPair() {
  const machine=d=>`<button class="endpoint" data-device="${d.id}">
    ${rackSvg()}<strong>NPU-${d.id} · ${d.role}</strong><span>${d.model} · TP ${d.tp}</span>
    <div>利用率 <b id="pdU${d.id}">${d.util}%</b></div>
    <div>KV Cache <b id="pdK${d.id}">${d.kv}%</b></div>
    <div>吞吐量 <b id="pdT${d.id}">${fmt(d.throughput)} tok/s</b></div>
  </button>`;
  $('#pair').innerHTML=`<div class="endpoints">${machine(device(pdHosts[0]))}
    <div class="transfer"><span>KV Cache</span><div class="arrow"></div><strong>UB · PEER2PEER</strong><span>MooncakeConnectorV2</span></div>
    ${machine(device(pdHosts[1]))}</div>`;
}
function drawLegend() {
  $('#legend').innerHTML=mode==='pd'?`<span class="pd-info">${icon('flow')} ${pdHosts.join(' → ')} <span>·</span> P/D 分离推理</span>`:
  Object.entries(statuses).map(([key,s])=>`<button class="filter" aria-pressed="${key===selectedStatus}" data-filter="${key}" style="--c:${s.color}" title="突出显示${s.label}设备，再次点击恢复全部"><i class="dot"></i>${s.label}<b>${sim.devices.filter(d=>d.status===key).length}</b></button>`).join('');
}
function applyFilter(){
  $$('#stage [data-status]').forEach(n=>n.classList.toggle('dim',!!selectedStatus&&n.dataset.status!==selectedStatus));
  $$('.filter').forEach(n=>n.setAttribute('aria-pressed',n.dataset.filter===selectedStatus));
}
function setMode(next) {
  mode=next;
  hidePop();
  $('#matrix').hidden=mode!=='grid';
  $('#pair').hidden=mode!=='pd';
  world.hidden=mode!=='map';
  $('.zoom').hidden=mode!=='map';
  stage.dataset.mode=mode;
  $$('#view-mode button').forEach(b=>{
    b.classList.toggle('active',b.dataset.mode===mode);
    b.setAttribute('aria-pressed',b.dataset.mode===mode);
  });
  if(mode==='pd') drawPair();
  if(mode==='grid') $('#matrix').innerHTML=sim.devices.map(matrixTile).join('');
  if(mode==='map') drawMap();
  drawLegend();
  applyFilter();
}
function updateMap() {
  if(mode==='pd'){
    for(const d of pdHosts.map(device)) {
      $('#pdU'+d.id).textContent=d.util+'%';
      $('#pdK'+d.id).textContent=d.kv+'%';
      $('#pdT'+d.id).textContent=fmt(d.throughput)+' tok/s';
    }
    return;
  }
  if(sim.devices.some(d=>$(`${mode==='map'?'.node':'.tile'}[data-device="${d.id}"]`)?.dataset.status!==d.status)) {
    setMode(mode);
    return;
  }
  if(mode==='grid'){
    $$('.tile').forEach((tile,i)=>{
      const d=sim.devices[i];
      if(d.status==='offline')return;
      tile.querySelectorAll('.tile-bars i').forEach((bar,k)=>{
        bar.style.height=d.cards[k].util+'%';
        bar.parentElement.title='卡 '+k+' · '+d.cards[k].util+'%';
      });
      const labels=tile.querySelectorAll('.metrics b');
      labels[0].textContent=d.util+'%';
      labels[1].textContent=d.memPct+'%';
    });
  }else{
    sim.devices.forEach(d=>{const n=$('#load'+d.id); if(n) n.textContent=loadText(d);});
  }
}
function transformMap() {
  for(const [k,len] of [['x',stage.clientWidth],['y',stage.clientHeight]]){
    const lim=len*Math.max(0,zoom-1)*.5;
    pan[k]=Math.max(-lim,Math.min(lim,pan[k]));
  }
  world.style.transform=`translate(${pan.x}px,${pan.y}px) scale(${zoom})`;
  $('#scale').textContent=Math.round(zoom*100)+'%';
  $('[data-zoom="out"]').disabled=zoom<=.8;
  $('[data-zoom="in"]').disabled=zoom>=2;
  stage.classList.toggle('movable',zoom>1);
}
function zoomMap(action, pointer) {
  const old=zoom;
  zoom=['fit','reset'].includes(action)?1:Math.max(.8,Math.min(2,Math.round((old+(action==='in'?.2:-.2))*10)/10));
  const rect=stage.getBoundingClientRect();
  pan.x+=((pointer?pointer.clientX-rect.left-rect.width/2:0)-pan.x)*(1-zoom/old);
  pan.y+=((pointer?pointer.clientY-rect.top-rect.height/2:0)-pan.y)*(1-zoom/old);
  hidePop();
  transformMap();
}
stage.addEventListener('wheel',e=>{
  if(mode!=='map'||e.ctrlKey||window.innerWidth<950)return;
  e.preventDefault();
  zoomMap(e.deltaY>0?'out':'in',e);
},{passive:false});
stage.addEventListener('pointerdown',e=>{
  if(mode!=='map'||zoom<=1||e.button!==0)return;
  drag={x:e.clientX,y:e.clientY,origin:{...pan},moving:false};
});
stage.addEventListener('pointermove',e=>{
  if(!drag||!e.buttons)return;
  if(!drag.moving&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5)return;
  if(!drag.moving){
    stage.setPointerCapture(e.pointerId);
    drag.moving=true;
    stage.classList.add('moving');
    hidePop();
  }
  pan={x:drag.origin.x+e.clientX-drag.x,y:drag.origin.y+e.clientY-drag.y};
  transformMap();
});
for(const evt of ['pointerup','pointercancel','lostpointercapture'])window.addEventListener(evt,()=>{
  drag=null;
  stage.classList.remove('moving');
});
new ResizeObserver(drawMap).observe(stage);
