// Measurements never fall back to the simulation. Every row belongs to one dated sample.
function startReal(){
  const feed=window.nexusFeed,local=feed.active;
  const esc=s=>String(s??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const status={ok:'已连接',pending:'待核验指纹',auth:'认证失败',hostkey:'主机指纹不符',timeout:'连接超时',ssh:'SSH 未连接',banner:'SSH 握手失败',probe:'采集失败',local:'本机凭据不可用',new:'待检测',error:'未核实'};
  const offline=h=>['timeout','ssh','banner'].includes(h.status);
  const sum=(a,key)=>a.reduce((s,x)=>s+(Number(x[key])||0),0);
  const mean=a=>a.length?Math.round(sum(a,'util')/a.length)+'%':'—';
  const pct=(a,b)=>b?Math.round(a/b*100)+'%':'—';
  const uniq=a=>[...new Set(a)];
  const short=s=>s.slice(-5).toUpperCase();
  const cfg=window.nexus,addr=id=>cfg.address(id),server=id=>esc(cfg.name(id));
  const human=t=>t?dateText(new Date(t))+' '+clockText(new Date(t)):'尚未检测';
  const main=$('#actual'),dialog=$('#real-drawer');
  let section='fleet',snapshot=initialScan,hosts=[],groups=[],stores=[],tasks=[],unavailable='',busy=local,updated=false;
  let revision=0,interval=2,saved=true,polling=false,manual=false,timer;
  let metric='util';
  const metrics={util:'利用率',memory:'显存',temp:'温度'};
  const owner=t=>t.scope==='docker'?t.container:t.scope==='host'?'宿主机':'归属待确认';
  const role=t=>t.role==='proxy'?'Proxy':t.role==='service'?'推理服务':t.role==='bench'?'性能压测':t.role==='candidate'?'疑似压测':'NPU 进程';
  const chip=id=>`<button class="r-chip" data-host="${id}">${server(id)}</button>`;
  const tag=(s,kind='')=>`<span class="r-tag ${kind}">${esc(s)}</span>`;
  const same=(a,b)=>a.some(x=>b.includes(x));
  const head=(ico,title,link='',text='查看详情')=>`<div class="panel-head"><h2>${icon(ico)}${title}</h2>${link?`<button class="link" data-section="${link}">${text}${icon('chevron')}</button>`:''}</div>`;
  function prepare(){
    hosts=snapshot.hosts.slice().sort((a,b)=>a.id-b.id).map(h=>{
      const d=h.status==='ok'?h.data:null;
      const f=d?.fabric,links=f?.links||[],nics=links.flatMap(l=>l.neighbors),leaves=uniq(nics.map(n=>n.chassis)).sort();
      const cross=links.reduce((s,l)=>s+l.cross.length,0);
      return {id:h.id,meta:cfg.node(h.id),at:h.at,status:h.status,d,f,links,leaves,cross,cards:d?.cards||[],mounts:d?.storage?.mounts||[],
        eth:sum(links,'eth'),up:sum(links,'ethUp'),local:links.map(l=>l.local),
        procs:d?.tasks?.processes||[],clos:links.filter(l=>l.clos.length).length};
    });
    // LLDP chassis IDs disambiguate duplicated pod numbers. This is a candidate pair,
    // never proof of a working P2P path or of the application's active transport.
    const confirmed=new Map((cfg.cluster()?.pairs||[]).flatMap(([a,b])=>[[a,b],[b,a]]));
    const candidates=h=>confirmed.has(h.id)?hosts.filter(t=>t.id===confirmed.get(h.id)):hosts.filter(t=>!confirmed.has(t.id)&&h!==t&&h.cross>0&&t.cross>0&&h.f.pod!==''&&h.f.pod===t.f.pod&&
      h.f.size===t.f.size&&h.f.index!==''&&t.f.index!==''&&h.f.index!==t.f.index&&
      h.local.length+t.local.length===Number(h.f.size)&&uniq(h.local.concat(t.local)).length===Number(h.f.size)&&
      !same(h.local,t.local)&&!h.local.includes(null)&&!t.local.includes(null)&&same(h.leaves,t.leaves));
    const seen=new Set();
    groups=[];stores=[];tasks=[];
    for(const h of hosts){
      if(!seen.has(h.id)){
        const found=candidates(h);
        const mate=found.length===1&&candidates(found[0]).length===1?found[0]:null;
        if(mate){h.mate=mate.id;mate.mate=h.id;h.verified=mate.verified=confirmed.has(h.id);seen.add(mate.id)}
        groups.push(mate?[h,mate]:[h]);
      }
      for(const m of h.mounts){
        let store=stores.find(s=>s.server===m.server&&s.path===m.path);
        if(!store){
          const candidates=hosts.filter(x=>addr(x.id)===m.server);const source=candidates.length===1?candidates[0]:null;
          store={server:m.server,path:m.path,source,records:[]};
          stores.push(store);
        }
        store.records.push({...m,id:h.id});
      }
      for(const t of h.procs){
        let task=tasks.find(r=>r.id===h.id&&r.role===t.role&&r.tool===t.tool&&owner(t)===owner(r)&&r.model===t.model&&r.port===t.port&&r.priority===t.priority);
        if(!task){task={...t,id:h.id,pids:[],npus:[]};tasks.push(task)}
        task.pids.push(t.pid);task.npus=uniq(task.npus.concat(t.cards||[])).sort((a,b)=>a-b);
      }
    }
    tasks.sort((a,b)=>['service','bench','candidate','other'].indexOf(a.role)-['service','bench','candidate','other'].indexOf(b.role));
    groups.sort((a,b)=>a[0].id-b[0].id);
    stores.sort((a,b)=>b.records.length-a.records.length);
  }
  function counters(){
    const good=hosts.filter(h=>h.d),cards=hosts.flatMap(h=>h.cards);
    const down=hosts.filter(offline).length,other=hosts.length-good.length-down;
    return [
      ['servers','SSH 已连接',good.length,'/ '+hosts.length,'#44dafa',[down&&down+' 台离线',other&&other+' 台未核实'].filter(Boolean).join(' · ')||(hosts.length?(local&&updated?'全部在线':'采集时在线'):'暂无设备')],
      ['cpu','NPU 总数',cards.length||'—','张','#27d8aa',cards.length?cards.filter(c=>c.health==='OK').length+' 张健康':'无卡数据'],
      ['gauge','平均利用率',cards.length?(sum(cards,'util')/cards.length).toFixed(1):'—','%','#659bff',cards.length?cards.filter(c=>c.util>0).length+' 张有负载':'尚未采样'],
      ['memory','显存使用率',sum(cards,'total')?(100*sum(cards,'used')/sum(cards,'total')).toFixed(1):'—','%','#bb95ff',cards.length?(sum(cards,'used')/1024).toFixed(0)+' GB 已用':'尚未采样'],
      ['power','NPU 功耗',cards.length?(sum(cards,'watts')/1000).toFixed(1):'—','kW','#ffb457',cards.length?'最高 '+Math.max(...cards.map(c=>c.temp))+' °C':'尚未采样']
    ];
  }
  function reading(h){
    if(!h.d)return offline(h)?'离线':status[h.status]||'未核实';
    if(!h.cards.length)return '无卡数据';
    const value=metric==='memory'?pct(sum(h.cards,'used'),sum(h.cards,'total')):metric==='temp'?Math.max(...h.cards.map(c=>c.temp))+'°C':mean(h.cards);
    return value+' · '+h.cards.length+' 卡';
  }
  function cardLevel(c){
    return Math.max(0,Math.min(100,metric==='memory'?(c.total?c.used/c.total*100:0):metric==='temp'?c.temp:c.util));
  }
  function cellText(c){
    return '卡 '+c.id+' · '+metrics[metric]+' '+Math.round(cardLevel(c))+(metric==='temp'?'°C':'%')+' · '+c.health;
  }
  function cells(h){
    return h.cards.map(c=>`<em class="${c.health==='OK'?'':'alarm'}" title="${esc(cellText(c))}" style="--load:${Math.round(cardLevel(c))}%"></em>`).join('');
  }
  function updateCells(h,rack){
    const row=rack.querySelector('.cells');
    if(row.childElementCount!==h.cards.length){row.innerHTML=cells(h);return}
    h.cards.forEach((c,i)=>{
      const el=row.children[i],level=Math.round(cardLevel(c))+'%',label=cellText(c);
      if(el.style.getPropertyValue('--load')!==level)el.style.setProperty('--load',level);
      if(el.title!==label)el.title=label;
    });
  }
  function portList(list){
    const a=uniq(list).map(Number).sort((a,b)=>a-b);
    return a.length>2&&a.at(-1)-a[0]===a.length-1?a[0]+'–'+a.at(-1):a.join(' / ');
  }
  function gauge(idx){
    if(idx<2){
      const cards=hosts.flatMap(h=>h.cards),all=idx?cards.length:hosts.length;
      const ok=idx?cards.filter(c=>c.health==='OK').length:hosts.filter(h=>h.d).length;
      const p=all?ok/all*100:0;
      return `<div class="dial" title="${idx?'健康卡数':'连接成功'} · ${ok} / ${all}">
        <svg viewBox="0 0 72 72" fill="none" aria-hidden="true">
          <circle cx="36" cy="36" r="33" stroke="currentColor" stroke-opacity=".56" stroke-width="2" stroke-dasharray="1 4.18"/>
          <circle cx="36" cy="36" r="26" stroke="currentColor" stroke-opacity=".17" stroke-width="5"/>
          <circle cx="36" cy="36" r="26" stroke="currentColor" stroke-width="4" stroke-linecap="round" pathLength="100" stroke-dasharray="${p} 100" transform="rotate(-90 36 36)"/>
        </svg>${icon(idx?'cpu':'servers')}</div>`;
    }
    return `<div class="histogram">${hosts.map(h=>`<button data-host="${h.id}"><i></i></button>`).join('')}</div>`;
  }
  function syncGauge(el,idx){
    if(idx<2)return;
    const values=hosts.map(h=>idx===2?(h.cards.length?sum(h.cards,'util')/h.cards.length:0):
      idx===3?100*sum(h.cards,'used')/(sum(h.cards,'total')||1):sum(h.cards,'watts')/1000);
    const peak=idx===3?100:Math.max(1,...values);
    const label=['','','利用率','显存','功耗'][idx];
    const bars=el.querySelector('.histogram').children;
    hosts.forEach((h,i)=>{
      const bar=bars[i],v=values[i];
      const title=cfg.name(h.id)+' · '+label+' '+(h.cards.length?v.toFixed(1)+(idx===4?' kW':'%'):'暂无数据');
      if(bar.title!==title){
        bar.title=title;
        bar.setAttribute('aria-label',title);
      }
      const height=h.cards.length?Math.round(100*v/peak)+'%':'0%';
      if(bar.firstChild.style.height!==height)bar.firstChild.style.height=height;
    });
  }

  function top(){
    return `<div class="kpis">${counters().map(([i,label,val,unit,c,note],idx)=>`<div class="kpi" style="--c:${c}"><div class="kpi-name">${icon(i)}${label}</div><div class="kpi-value"><strong>${val}</strong><span>${unit}</span></div><small>${note}</small><div class="meter">${gauge(idx)}</div></div>`).join('')}</div>`;
  }
  function alertButton(h){
    const cards=h.cards.filter(c=>c.health!=='OK');
    const ports=h.eth>0&&h.up!==h.eth;
    if(!cards.length&&!ports)return '';
    const label=[cards.length?'NPU 卡 '+cards.map(c=>c.id).join('、')+' 健康告警':'',ports?'ETH 端口 '+h.up+'/'+h.eth+' UP':''].filter(Boolean).join(' · ');
    const title=server(h.id)+' · '+label+'，查看告警详情';
    return `<button class="r-alert ${cards.length?'r-alarm':'r-port-alert'}" data-alert="${cards.length?'npu':'eth'}" data-host="${h.id}" aria-haspopup="dialog" aria-label="${title}" title="${title}">${icon('warn')}${cards.length||''}</button>`;
  }
  function machine(h){
    const service=h.procs.some(t=>t.role==='service'||t.role==='bench');
    const color=offline(h)?'#ff898e':!h.d||!h.d.tasks?'#677588':service?'#b184ff':h.procs.length?'#569eff':'#36d5b7';
    return `<button data-host="${h.id}" class="r-rack ${offline(h)?'down':''}" style="--c:${color}">
      ${rackSvg()}<b title="${server(h.id)} · ${addr(h.id)}">${server(h.id)}</b><span>${reading(h)}</span><div class="cells" style="grid-template-columns:repeat(${Math.max(1,h.cards.length)},1fr)">${cells(h)}</div>${op.badge(h)}
      </button>${alertButton(h)}`;
  }
  const net=createInterconnect({esc,short,uniq,machine});
  let locked='',portId='',zoom=1;
  const op=operations({esc,owner,chip,net,clockText});
  const diagnosis=createDiagnostics({esc,owner,chip,clockText});
  let lastDiagnostic=0;
  function report(){
    const at=replay?snapshot.time:local&&updated&&!unavailable?Date.now():0;
    const result=diagnosis.evaluate(hosts,at);
    const badge=$('#risk-count');
    badge.hidden=!result.count;
    badge.textContent=result.count||'';
    lastDiagnostic=Date.now();
    return result;
  }
  const bar=$('#replaybar');
  let selected=null,historyRows=[],replay=false,cursor=-1,loadSeq=0,refreshSeq=0,playing,seekTimer,sideKey='';
  const briefTime=t=>clockText(new Date(t));
  // Only a visible real-data view requests extra probes. A lost tab expires
  // without touching the saved inventory or keeping a remote session alive.
  const tabId=globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
  let leaseKey='', lastLease=0, leaseTimer;
  function observeView(stop=false){
    if(!feed.observe||!local||cfg.version()<0)return;
    const live=!stop&&!document.hidden&&document.body.classList.contains('actual')&&!replay&&updated&&!unavailable;
    const extended=live&&section==='diagnostics'&&diagnosis.needsExtended();
    const target=live&&section==='fleet'&&selected?.focus?[+selected.a,+selected.card]:null;
    const body=JSON.stringify({tab:tabId,rev:cfg.version(),extended,target});
    const next=extended||target?body:'';
    if(leaseKey===next&&(!next||performance.now()-lastLease<4000))return;
    lastLease=performance.now();leaseKey=next;
    clearTimeout(leaseTimer);
    if(next)leaseTimer=setTimeout(observeView,4400);
    feed.observe(body)
      .catch(()=>{if(next&&leaseKey===next)lastLease=-5000});
  }
  function chooseCard(id,focus){
    if(!selected||selected.kind==='nfs')return;
    selected.card=String(id);
    selected.focus=!!(feed.observe&&focus&&!replay);
    selected.focusAt=selected.focus?Date.now():0;
    sideKey='';
    updateSide();
    if(replay)updateBar();
    observeView();
  }
  function inspectLink(edge){
    const {kind,a,b,leaf}=edge.dataset;
    const host=hosts.find(h=>h.id===+a);
    const eligible=(host?.links||[]).filter(l=>kind==='ub'?l.cross.length:l.neighbors.some(n=>leaf.split(',').includes(n.chassis)));
    const probed=host?.d?.bandwidth?.id;
    const first=eligible.find(l=>l.id===probed)||eligible[0];
    selected={kind,a,b,leaf,card:first?String(first.id):'',focus:false,focusAt:0};
    locked='';sideKey='';
    if(section!=='fleet')section='fleet';
    draw();
    if(!replay)loadIndex(false);
    if(innerWidth<931)main.querySelector('.op-side')?.scrollIntoView({block:'nearest'});
  }
  function updateSide(){
    const side=main.querySelector('.op-side');
    if(!selected||!side||section!=='fleet')return;
    const s=selected, a=hosts.find(h=>h.id===+s.a),b=hosts.find(h=>h.id===+s.b);
    const stamp=replay||!local?snapshot.time:Date.now();
    const fresh=!local||replay||updated&&!busy&&!unavailable;
    const key=[s.a,s.b,s.kind,s.leaf,s.card,s.focus,replay,a?.at,b?.at,a?.status,b?.status,historyRows.at(-1)?.at,fresh,stamp-a?.at>5500,stamp-a?.d?.bandwidth?.at>5500].join('|');
    if(key===sideKey&&side.firstChild)return;
    const pos=side.querySelector('.op-content')?.scrollTop||0;
    const html=op.inspector(s,hosts,historyRows,stamp,fresh,replay);
    if(side.firstElementChild&&sideKey){
      patchTemplate.innerHTML=html;
      const current=[...side.children],next=[...patchTemplate.content.children];
      if(current.length===next.length)current.forEach((el,i)=>patchNode(el,next[i]));
      else side.innerHTML=html;
      patchTemplate.content.replaceChildren();
    }else side.innerHTML=html;
    side.querySelector('.op-content').scrollTop=pos;
    sideKey=key;
    for(const e of main.querySelectorAll('.room .cable')){
      const hit=e.dataset.a===s.a&&e.dataset.b===s.b&&e.dataset.kind===s.kind&&e.dataset.leaf===s.leaf;
      e.classList.toggle('selected',hit);e.classList.toggle('dimmed',!hit);
    }
    for(const node of main.querySelectorAll('.anchor .r-rack'))node.parentElement.classList.toggle('muted',![s.a,s.b].includes(node.dataset.host));
  }
  async function historyFetch(id){
    return feed.history(id);
  }
  function toast(msg){
    const el=$('#history-open');if(!el)return;
    el.textContent=msg;setTimeout(()=>{el.textContent='时间回溯'},3000);
  }
  async function loadIndex(open){
    if(feed.ended||!local||replay)return;
    const seq=++refreshSeq;
    try{
      const after=historyRows.at(-1)?.at||0;
      const delta=await feed.recent(after);
      if(seq!==refreshSeq||replay)return;
      const rows=delta.reset?delta.rows:historyRows.filter(r=>r.at>=delta.first).concat(delta.rows);
      historyRows=rows;
      if(!rows.length){if(open)toast('等待首帧');return}
      if(open)enterReplay(rows.length-1);
      else updateSide();
    }catch{if(open)toast('历史暂不可用')}
  }
  function stop(){
    clearInterval(playing);playing=null;
    if($('#run-replay'))$('#run-replay').textContent='▶';
  }
  function enterReplay(index){
    if(!historyRows[index])return;
    const rows=historyRows;
    replay=true;if(selected){selected.focus=false;selected.focusAt=0}observeView();refreshSeq++;bar.hidden=false;document.body.classList.add('reviewing');
    if($('#demo-toggle'))$('#demo-toggle').disabled=true;
    const opts=rows.map((r,i)=>r.events.map(v=>`<option value="${i}">${briefTime(r.at)}　${esc(v)}</option>`).join('')).join('');
    bar.innerHTML=`<b>历史回放</b><button id="run-replay" title="播放 / 暂停">▶</button>
       <span>${briefTime(rows[0].at)}</span><div class="seek"><div id="history-chart"></div><input aria-label="回放时间" type="range" min="0" max="${rows.length-1}" step="1" value="${index}"></div>
       <time></time><select id="jump" aria-label="回看事件"><option value="">${opts?'事件定位':'暂未记录事件'}</option>${opts}</select>
       <button id="seek-low">低谷</button><button id="seek-high">峰值</button><button id="resume-live">返回实时</button>`;
    const slider=bar.querySelector('input');
    slider.oninput=()=>{stop();clearTimeout(seekTimer);const n=+slider.value;seekTimer=setTimeout(()=>seek(n),75)};
    $('#jump').onchange=e=>{if(e.target.value!==''){stop();seek(+e.target.value);e.target.value=''}};
    $('#run-replay').onclick=()=>{
      if(playing){stop();return}
      if(cursor===rows.length-1)seek(0);
      $('#run-replay').textContent='Ⅱ';
      playing=setInterval(()=>{if(cursor>=rows.length-1)stop();else seek(cursor+1)},850);
    };
    $('#resume-live').onclick=resume;
    $('#seek-low').onclick=()=>extreme(false);
    $('#seek-high').onclick=()=>extreme(true);
    seek(index);
  }
  const values=()=>selected?op.series(historyRows,selected):historyRows.map(r=>r.util);
  function extreme(max){
    const v=values(),ns=v.filter(Number.isFinite);
    if(!ns.length)return;
    stop();seek(v.indexOf(max?Math.max(...ns):Math.min(...ns)));
  }
  function updateBar(){
    if(!replay||!historyRows[cursor])return;
    const row=historyRows[cursor],vs=values(),v=vs[cursor];
    bar.querySelector('time').textContent=briefTime(row.at)+' · '+(Number.isFinite(v)?v.toFixed(1)+(selected?' MB/s':'%'):'—');
    bar.querySelector('time').title=selected?'选中链路本端双向采样合计':'平均 NPU 利用率';
    $('#history-chart').innerHTML=op.chart(historyRows,vs,cursor,selected);
    bar.querySelector('input').value=cursor;
    $('#seek-low').disabled=$('#seek-high').disabled=!vs.some(Number.isFinite);
  }
  async function seek(i){
    if(!replay||!historyRows[i])return;
    const seq=++loadSeq;
    try{
      const data=await historyFetch(historyRows[i].at);
      if(seq!==loadSeq||!replay)return;
      cursor=i;snapshot=data;prepare();draw();updateBar();
      if(dialog.open&&dialog.dataset.host)showHost(dialog.dataset.host);
    }catch{if(seq===loadSeq&&replay){stop();bar.querySelector('time').textContent='记录已过期，请返回实时'}}
  }
  function resume(){
    stop();clearTimeout(seekTimer);loadSeq++;refreshSeq++;
    replay=false;cursor=-1;bar.hidden=true;document.body.classList.remove('reviewing');
    if($('#demo-toggle'))$('#demo-toggle').disabled=false;
    revision=0;busy=true;updated=false;
    draw();poll();if(selected)loadIndex(false);
  }
  main.addEventListener('keydown',e=>{
    const edge=e.target.closest('.cable');
    if(edge&&['Enter',' '].includes(e.key)){e.preventDefault();inspectLink(edge)}
  });
  document.addEventListener('keydown',e=>{
    if(dialog.open||$('dialog[open]')||e.target.matches('input,select'))return;
    if(e.key==='Escape'&&selected){selected=null;draw();return}
    if(replay&&['ArrowRight','ArrowLeft'].includes(e.key)){stop();seek(cursor+(e.key==='ArrowRight'?1:-1))}
  });
  if(local)setInterval(()=>{if(selected&&!replay&&!document.hidden)loadIndex(false)},10000);


  function syncFlow(){
    if(section!=='fleet'&&section!=='fabric')return;
    net.refresh(main,hosts,local&&!replay&&updated&&!busy&&!unavailable&&!document.hidden&&document.body.classList.contains('actual'));
    if(selected)updateSide();
  }
  function fleet(){
    const store=stores[0],members=store?uniq(store.records.map(m=>m.id)):[];
    const partial=hosts.filter(h=>h.eth&&h.eth!==h.up);
    const featured=tasks.filter(t=>t.role!=='other');
    const runs=[];
    for(const t of featured){
      const last=runs.at(-1);
      if(last&&last.id===t.id&&last.tool===t.tool&&last.model===t.model&&last.role===t.role&&owner(last)===owner(t)){
        if(t.port)last.ports.push(t.port);
      }else runs.push({...t,ports:t.port?[t.port]:[]});
    }
    return `<div class="r-workspace">
      <section class="panel r-map"><div class="panel-head"><h2>${icon('network')}机房拓扑</h2><div class="metric-pick" role="group" aria-label="切换单卡指标">${Object.entries(metrics).map(([key,name])=>`<button data-metric="${key}" aria-pressed="${key===metric}">${name}</button>`).join('')}</div><div class="scale"><button data-scale="-1" title="缩小">−</button><button data-scale="0" title="还原全景">⊙</button><button data-scale="1" title="放大">+</button></div><button class="link" data-section="fabric">端口详情${icon('chevron')}</button></div>
        <div class="room-scroll scroll" style="--zoom:${zoom}">${net.overview(hosts,groups,stores)||(busy?'<p class="r-note">正在读取设备清单…</p>':'<p class="r-note">请先添加设备。</p>')}</div>
        <div class="r-key"><span style="--c:#36d5b7"><i class="dot"></i>未见 NPU 进程</span><span style="--c:#569eff"><i class="dot"></i>NPU 进程</span>
          <span style="--c:#b184ff"><i class="dot"></i>服务 / 压测</span><span class="r-ub-key">UB</span><span class="r-uboe-key">UBoE / ETH</span><span class="key-nfs">NFS</span></div><div class="map-tip" hidden></div>
      </section>
      ${selected?'<aside class="panel op-side"></aside>':''}
      <div class="r-side" ${selected?'hidden':''}>
        <section class="panel">${head('servers','NFS 共享','storage')}
        <div class="r-summary scroll">${store?`<strong class="r-path">${esc(store.server)}:${esc(store.path)} <em>→ ${uniq(store.records.map(m=>esc(m.mount))).join("、")}</em></strong><p>挂载客户端 · ${members.length} 台${stores.length>1?' / '+stores.length+' 个共享目录':''}</p>
          <div class="r-members">${members.map(chip).join('')}</div>`:'<p>当前样本未发现挂载关系</p>'}</div></section>
        <section class="panel">${head('box','服务与压测','tasks','查看全部')}
          <div class="r-summary scroll">${runs.length?runs.map(t=>`<button class="r-job" data-host="${t.id}">
            <b>${server(t.id)} · ${op.phaseLabel(t)?op.phaseLabel(t)+' · ':''}${esc(t.tool)} ${t.role==='candidate'?' · 疑似压测':esc(t.model)}</b>
            <span>${icon('box')}${esc(owner(t))}${t.ports.length?' · '+portList(t.ports):''}</span></button>`).join(''):'<p>本次未识别到服务或压测入口进程</p>'}
            <p>推理服务 ${featured.filter(t=>t.role==='service').reduce((n,t)=>n+t.pids.length,0)}　·　压测 ${featured.filter(t=>t.role==='bench').reduce((n,t)=>n+t.pids.length,0)}</p>
          </div></section>
        <section class="panel r-hints">${head('flow','UBoE 上联','fabric')}
          <div class="r-summary scroll"><p>${sum(hosts,'up')} / ${sum(hosts,'eth')||'—'} 个 ETH 端口 UP　·　${uniq(hosts.flatMap(h=>h.leaves)).length} 个 LLDP 邻居</p>
          <div class="port-track" aria-label="各设备 ETH 端口">${hosts.map(h=>`<button data-host="${h.id}" title="${server(h.id)} · ${h.eth?h.up+'/'+h.eth+' UP':'未采集'}" style="--p:${h.eth?h.up/h.eth*100:0}%;--base:${h.eth?'#ff905c':'#304561'}"></button>`).join('')}</div>${partial.length?`<div class="r-members">${partial.map(h=>`<button class="r-chip amber" data-host="${h.id}">.${h.id}　${h.up}/${h.eth}</button>`).join('')}</div>`:''}</div></section>
      </div></div>`;
  }
  const table=(cols,rows)=>`<table class="data r-table"><thead><tr>${cols.map(c=>`<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
  function storage(){
    const unknown=hosts.filter(h=>!h.d?.storage),none=hosts.filter(h=>h.d?.storage&&!h.mounts.length&&!stores.some(s=>s.source===h));
    return `<div class="panel r-body scroll r-path-list">${head('servers','NFS 共享目录')}
    <p class="r-note">按服务器地址和导出路径分组，同一台设备重复挂载只算一个客户端。读取宿主机挂载表，未向共享盘写入文件。</p>
    ${stores.map(s=>`<div class="r-source">
      ${s.source?chip(s.source.id):''}<strong>${esc(s.server)}:${esc(s.path)}</strong>
      ${tag(s.source?.d?.storage?.exports?.includes(s.path)?'已查到服务端导出':'客户端挂载记录','green')}
      <span>${uniq(s.records.map(r=>r.id)).length} 台客户端</span></div>
      ${table(['挂载设备','NFS 导出路径','客户端挂载路径','协议','权限'],s.records.map(m=>`<tr data-host="${m.id}"><td>${chip(m.id)}</td><td>${esc(s.server)}:${esc(s.path)}</td><td>${addr(m.id)}:${esc(m.mount)}</td><td>NFS ${esc(m.version)}</td><td>${m.mode==='ro'?'只读':'读写'}</td></tr>`))}`).join('')||'<div class="r-note">本次未发现 NFS 客户端记录。</div>'}
    ${none.length?`<div class="r-note">未挂载 NFS　${none.map(h=>chip(h.id)).join(' ')}</div>`:''}${unknown.length?`<div class="r-note">未核实　${unknown.map(h=>chip(h.id)).join(' ')}</div>`:''}</div>`;
  }
  function links(){
    return `<section class="panel r-body scroll">${head('flow','UB 与 UBoE 链路')}
      ${net.details(hosts,portId)}<div class="r-network">${uniq(hosts.flatMap(h=>h.leaves)).map(mac=>{
        const members=hosts.filter(h=>h.leaves.includes(mac));
        const leaf=members[0].links.flatMap(l=>l.neighbors).find(n=>n.chassis===mac);
        return `<div><b>${icon('network')}${esc(leaf.name||'交换机')} <small>${esc(mac)}</small></b><div class="r-members r-ports">${members.map(h=>chip(h.id)).join('')}</div></div>`;
      }).join('')}</div>
      <p class="r-note">机内互联取自拓扑矩阵。UB 实线表示已确认且端口就绪的配对，其余按 Super Pod、编号、跨机端口和 LLDP 邻居推断。上联图最多展示 4 台关联设备、2 台交换机。流光依据 200 ms 轮询样本，UB 仅显示已确认配对，ETH 按 LLDP 匹配上联端口。超过 1 MB/s 才亮起，含其他业务流量。静止不代表空闲。</p>
      ${table(['设备','Super Pod / Server 索引','机内互联','跨机 UB 对端','跨机端口 UP','ETH 端口 UP','RoCE UP / 已读','UBoE 配置卡数','LLDP 邻居'],hosts.map(h=>`<tr data-host="${h.id}"><td>${chip(h.id)}</td>
      <td>${h.f?esc(h.f.pod||'—')+' / '+esc(h.f.index||'—'):'—'}</td><td>${h.f?.paths?.HCCS?'HCCS '+h.f.paths.HCCS+' 对':h.f?.pairs!=null?'UB '+h.f.pairs+' 对':'—'}</td>
      <td>${h.mate?chip(h.mate):'未核实'}</td>
      <td>${h.cross?sum(h.links,'crossUp')+' / '+h.cross:'—'}</td>
      <td>${h.eth?tag(h.up+' / '+h.eth,h.up===h.eth?'green':'amber'):'—'}</td>
      <td>${h.links.some(l=>l.roce)?h.links.filter(l=>l.roce==='UP').length+' / '+h.links.filter(l=>l.roce).length:'—'}</td><td>${h.local.some(i=>i!==null)?h.clos+' / '+h.links.length:'—'}</td>
      <td>${h.leaves.map(m=>esc(short(m))).join(' · ')||'—'}</td></tr>`))}</section>`;
  }
  function taskRows(list,detail=false){
    return table([...(detail?[]:['设备']),'用途','进程 / 模型','所在容器','卡号','端口','宿主机 PID'],list.map(t=>`<tr ${detail?'':'data-host="'+t.id+'"'}>
      ${detail?'':'<td>'+chip(t.id)+'</td>'}<td>${tag(role(t),t.role==='other'?'':'blue')}${op.phaseLabel(t)?'<small>'+op.phaseLabel(t)+'</small>':''}</td>
      <td>${esc(t.tool)}${t.model?'<small>'+esc(t.model)+'</small>':''}${t.role==='service'?'<small>链路优先级 '+esc(({unset:'未显式设置',unknown:'未读取'})[t.priority]||t.priority)+'</small>':''}</td>
      <td>${esc(owner(t))}</td><td>${t.npus.join(', ')||'—'}</td><td>${esc(t.port||'—')}</td>
      <td class="r-pids">${t.pids.join(', ')}</td></tr>`));
  }
  function taskPage(){
    const unknown=hosts.filter(h=>h.d?.tasks?.coverage!=='ok');
    return `<section class="panel r-body scroll">${head('box','服务、压测与卡上进程')}
      <p class="r-note">按宿主机 PID 和容器控制组匹配。只把识别出的 vLLM、AISBench 等入口归类为服务或压测，其他占卡程序按进程展示。点击设备可查看全部运行容器。</p>
      ${tasks.length?taskRows(tasks):'<p class="r-note">当前没有识别到运行中的任务。</p>'}
      ${unknown.length?`<p class="r-note">进程或容器采集不完整　${unknown.map(h=>chip(h.id)).join(' ')}</p>`:''}</section>`;
  }
  function alertDetails(h,source){
    const cards=h.cards.filter(c=>c.health!=='OK');
    const ports=h.links.filter(l=>l.eth&&l.ethUp!==l.eth);
    const detail=h.d?.faults;
    const sections=[];
    if(cards.length){
      const stamp=detail?.at?'明细采集 '+briefTime(detail.at):'npu-smi';
      sections.push(`<section class="rd-health">
        <h3>${icon('warn')}NPU 健康告警 · ${cards.length} 张卡<small>${stamp}</small></h3>
        ${cards.map(c=>{
          const errors=detail?.cards?.[c.id]||[];
          const body=errors.map(f=>`<div class="rd-event">
            <strong>${esc(f.code)}</strong>${f.severity!=null?`<span>严重度 ${esc(f.severity)}</span>`:''}
            ${f.info?`<p>${esc(f.info)}</p>`:''}</div>`).join('');
          return `<article><b>卡 ${c.id}<small>${esc(c.health||'未知')}</small></b>
            <div>${body||'暂未取得故障码'}</div></article>`;
        }).join('')}</section>`);
    }
    if(ports.length){
      sections.push(`<section class="rd-eth">
        <h3>${icon('warn')}ETH 端口告警 · ${h.eth-h.up} 个 DOWN<small>${h.up} / ${h.eth} UP</small></h3>
        ${ports.map(l=>{
          const names=(l.down||[]).filter(x=>x.startsWith('ETH '));
          return `<article><b>卡 ${l.id}</b><div>${names.length?esc(names.join('、'))+' DOWN':l.ethUp+' / '+l.eth+' UP，未取得端口号'}</div></article>`;
        }).join('')}</section>`);
    }
    if(!sections.length&&source){
      const known=source==='npu'?h.cards.length:h.eth;
      sections.push(`<p>${known?'本次采样未见告警':'当前缺少采样，告警状态待确认'}</p>`);
    }
    return sections.length?`<div class="rd-alerts">${sections.join('')}</div>`:'';
  }
  function showHost(id,source=''){
    const h=hosts.find(x=>x.id===Number(id));
    if(!h){if(dialog.open)dialog.close();return}
    const sameHost=dialog.open&&dialog.dataset.host===String(id);
    const sample=replay?'历史回放':unavailable||busy||!updated?'上次采样':'';
    const stamp=[h.at,h.status,sample].join('|');
    if(sameHost&&dialog.dataset.stamp===stamp)return;
    if(!sameHost)dialog.dataset.alert=source;
    dialog.dataset.host=id;
    dialog.dataset.stamp=stamp;
    const work=tasks.filter(t=>t.id===h.id);
    const mounts=h.mounts.map(m=>esc(m.server+':'+m.path+' → '+addr(h.id)+':'+m.mount)+' ('+esc(m.mode)+')');
    const exports=stores.filter(s=>s.source===h).map(s=>'导出 '+esc(s.server+':'+s.path)+' → '+uniq(s.records.map(r=>esc(r.mount))).join('、')+' · '+uniq(s.records.map(r=>r.id)).length+' 台已挂载');
    const containers=h.d?.tasks?.containers||[];
    const line=(title,c)=>`<div class="rd-head">${title}</div><div class="rd-content">${c}</div>`;
    const html=`<div class="rd-top"><div><h2>${icon('servers')}${server(h.id)} ${tag((offline(h)?'离线 · ':'')+(status[h.status]||'未核实'),h.d?'green':'amber')}</h2><p>${addr(h.id)}　${sample?sample+' · ':''}${human(h.at||snapshot.time)}</p></div>
      <button data-dismiss class="icon-button" aria-label="关闭详情">${icon('close')}</button></div>
      <div class="rd-scroll scroll">${alertDetails(h,dialog.dataset.alert)}${warning(h.id)}${h.d?`
        ${!h.cards.length?'<p class="r-note">未读到卡指标，请核对 npu-smi、权限和输出格式。</p>':''}
        ${!h.links.length?'<p class="r-note">设备链路信息不可用，其余采样仍会更新。</p>':''}
        ${line('单卡实测　'+esc(h.cards[0]?.name||''),h.cards.length?table(['卡号','利用率','显存 (GB)','温度','功率','健康'],h.cards.map(c=>`<tr>
        <td>${c.id}</td><td>${resourceCell(c.util,{},'#4ea1ff')}</td><td>${(c.used/1024).toFixed(1)} / ${(c.total/1024).toFixed(0)}</td><td>${c.temp} °C</td><td>${c.watts} W</td><td>${c.health==='OK'?'OK':tag(c.health,'amber')}</td></tr>`)):'无法读取卡指标')}
        ${line('服务与压测 · NPU 进程',work.length?taskRows(work,true):h.d.tasks?.coverage==='ok'?'未发现匹配的进程':'进程采集不完整')}
        ${line('运行容器 · '+containers.length,containers.map(n=>tag(n)).join(' ')||(h.d.tasks?.coverage==='ok'?'没有运行中的容器':'容器状态未核实'))}
        ${line('NFS 共享',mounts.concat(exports).join('<br>')||(h.d.storage?'无 NFS 挂载记录':'未核实'))}
        ${line('UB 与 UBoE　'+(h.mate?'UB 对端 '+server(h.mate):'对端未核实'),h.links.length?table(['卡号','UB UP','ETH UP','RoCE','设备 IP','UBoE 配置','交换机 / 端口'],h.links.map(l=>`<tr><td>${l.id}</td><td>${l.ub?l.ubUp+'/'+l.ub:'—'}</td><td>${l.eth?l.ethUp+'/'+l.eth:'—'}</td>
        <td>${esc(l.roce||'—')}</td><td>${esc(l.ip||'—')}</td><td>${l.clos?.length?esc(l.clos.join(' ')):'—'}</td><td>${l.neighbors.map(n=>esc((n.name||'Leaf')+' · '+short(n.chassis)+' / '+n.port)).concat((l.down||[]).map(x=>tag(x+' DOWN','amber'))).join('<br>')||'—'}</td></tr>`)):'未采集到端口信息')}`:
        '<p class="r-note">'+(h.status==='auth'?'自动刷新已暂停此设备的登录。请核对凭据组和服务端密码登录设置，再点击“检测设备”手动重试。':'本轮没有可用的卡、挂载、任务和链路数据。请检查网络和设备状态。')+'</p>'}</div>`;
    if(sameHost){
      patchTemplate.innerHTML=html;
      patchNode(dialog.firstElementChild,patchTemplate.content.firstElementChild);
      patchNode(dialog.lastElementChild,patchTemplate.content.lastElementChild);
      patchTemplate.content.replaceChildren();
    }else dialog.innerHTML=html;
    if(!dialog.open)dialog.showModal();
    dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  }
  function warning(id){
    return (snapshot.followups||[]).filter(e=>(!id||e.id===id)&&hosts.some(h=>h.id===e.id&&h.d))
      .map(e=>tag(esc(e.at)+' 复测 · Server '+e.id+' '+(status[e.status]||'未核实'),'amber')).join('');
  }
  function draw(){
    const details=report();
    $$('.real-nav button').forEach(b=>b.classList.toggle('active',b.dataset.section===section));
    const sampled=snapshot.time>0,completed=hosts.filter(h=>h.d).length;
    const message=unavailable||(!local?'离线预览 · 点击进入演示或启动 EXE':
      busy?(sampled?'正在检测 · 以下为上次结果':'正在检测设备'):updated?(feed.label||'最近采集'):'正在连接检测端');
    const scroll=Array.from(main.querySelectorAll('.scroll'),node=>[node.scrollTop,node.scrollLeft]);
    const paused=local&&hosts.filter(h=>h.status==='auth').map(h=>'.'+h.id);
    const note=paused.length?'认证失败，已暂停自动登录 '+paused.join('、')+' · 核对凭据后点击“检测设备”重试':
      !sampled&&busy?'首次检测中，请稍候。':!completed?hosts.some(h=>h.status==='pending'||h.status==='local')?'请在管理设备中录入本机凭据并核验 SSH 主机指纹。':'暂无有效采样，请检查设备、工具或网络连接。':'单击聚焦，双击查看端口。虚线为推断或待核实。流光仅显示采样流量。';
    main.classList.toggle('connected',local&&!replay&&updated&&!unavailable&&!!completed);
    main.innerHTML=`<div class="r-top"><div class="r-clock">${icon('clock')}<b>${message}</b><time>${human(snapshot.time)}</time>${warning()}
      ${local?'<span id="cadence"></span>':''}${saved?'':tag('保存失败 · 仅内存可用','amber')}</div>
      <div class="r-actions">${local&&cfg.cluster()?cfg.controls():""}${local?`<button id="history-open" class="real-btn">${icon('clock')}时间回溯</button>${feed.detect?`<button id="scan" class="r-primary" ${busy?'disabled':''}>${icon('radio')}${busy?'检测中…':'检测设备'}</button>`:''}`:
      '<button class="real-btn" id="open-service">如何重新检测</button>'}</div></div>
      ${section==='fleet'?top()+fleet():section==='business'?op.appFlow(hosts,diagnosis.notice(details)):section==='diagnostics'?diagnosis.view(details):section==='storage'?storage():section==='fabric'?links():taskPage()}
      <div class="r-foot"><span>${icon('info')}${replay?'历史帧 · '+human(snapshot.time)+'　'+esc(historyRows[cursor]?.events.join(' · ')||''):(section==='fleet'&&!unavailable&&completed&&!paused.length?'点角标看告警，点连线看传输。单击机柜聚焦，双击看端口。虚线表示推断或待核实。':note)}</span>
      <span>${esc(cfg.cluster()?.name||"Ascend Nexus")}　·　${hosts.length} 台设备</span></div>`;
    main.querySelectorAll('.meter').forEach(syncGauge);
    if(!hosts.some(h=>String(h.id)===locked)||section!=='fleet')locked='';
    main.dataset.focus='';
    if(locked)selectRack(locked);
    if(replay)updateBar();
    syncFlow();
    if(local)tick();
    main.querySelectorAll('.scroll').forEach((node,i)=>{
      if(scroll[i]) [node.scrollTop,node.scrollLeft]=scroll[i];
    });
    observeView();
    if($('#manage-devices'))$('#manage-devices').disabled=busy||replay;
    if(local&&!replay)cfg.bind(main,hosts,groups,stores,busy);
    if($('#history-open'))$('#history-open').onclick=()=>loadIndex(true);
    if($('#scan'))$('#scan').onclick=scan;
    if($('#open-service'))$('#open-service').onclick=how;
  }
  function how(){
    dialog.innerHTML=`<div class="rd-top"><h2>连接本机检测端</h2><button data-dismiss class="icon-button" aria-label="关闭">${icon('close')}</button></div>
    <div class="rd-help"><p>本地 HTML 仅提供模拟演示。连接设备所在网络后，双击同目录下的 <b>Ascend-Nexus.exe</b>，启动后自动检测，卡指标每 2 秒采集一次。</p>
    <p>如果检测端已经运行，可直接打开 <a href="${feed.base}/#fabric">本机大屏</a>。</p></div>`;
    dialog.showModal();dialog.querySelector('[data-dismiss]').onclick=()=>dialog.close();
  }
  dialog.onclick=e=>{if(e.target===dialog&&e.clientX<dialog.getBoundingClientRect().left)dialog.close()};
  function tick(){
    const el=$('#cadence');
    if(!el)return;
    feed.refreshBadge?.();
    const msg=unavailable?'等待恢复':busy?'正在连接':feed.hint||'卡指标 '+interval+'s · 服务 / NFS 10s · 链路 60s';
    if(el.textContent!==msg)el.textContent=msg;
  }
  const textOnly=(node,val)=>{if(node&&node.textContent!==String(val))node.textContent=val};
  // Patch the diagnosis in place, keeping scroll, keyboard focus and the
  // surrounding toolbar. Updated readings must not rebuild the whole screen.
  function patchNode(current,next){
    if(current.nodeType!==next.nodeType||current.nodeName!==next.nodeName){current.replaceWith(next);return}
    if(current.nodeType===3){if(current.data!==next.data)current.data=next.data;return}
    if(current.isEqualNode(next))return;
    for(const {name} of [...current.attributes])if(!next.hasAttribute(name))current.removeAttribute(name);
    for(const {name,value} of next.attributes)if(current.getAttribute(name)!==value)current.setAttribute(name,value);
    const children=[...next.childNodes];
    children.forEach((n,i)=>{
      const el=current.childNodes[i];if(el)patchNode(el,n);else current.append(n);
    });
    while(current.childNodes.length>children.length)current.lastChild.remove();
  }
  const patchTemplate=document.createElement('template');
  function paintDiagnostics(){
    const panel=main.querySelector('.dx-page');
    if(!panel){draw();return}
    patchTemplate.innerHTML=diagnosis.view(report());
    patchNode(panel,patchTemplate.content.firstElementChild);
    patchTemplate.content.replaceChildren();
  }
  function paintMetrics(changed=null){
    textOnly(main.querySelector('.r-clock time'),human(snapshot.time));
    if(Date.now()-lastDiagnostic>=1500){
      if(section==='diagnostics'){paintDiagnostics();return}
      report();
    }
    if(section!=='fleet')return;
    const values=counters();
    main.querySelectorAll('.kpi').forEach((node,i)=>{
      textOnly(node.querySelector('strong'),values[i][2]);
      textOnly(node.querySelector('small'),values[i][5]);
      syncGauge(node.querySelector('.meter'),i);
    });
    for(const h of hosts){
      if(changed&&!changed.has(h.id))continue;
      const rack=main.querySelector('.r-rack[data-host="'+h.id+'"]');
      if(!rack)continue;
      textOnly(rack.querySelector(':scope>span'),reading(h));
      updateCells(h,rack);
    }
  }
  // Keep the racks, tool buttons and scroll positions intact between structural changes.
  function structure(changed){
    return JSON.stringify(hosts.filter(h=>!changed||changed.has(h.id)).map(h=>[h.id,h.status,h.cards.length,h.cards.filter(c=>c.health!=='OK').map(c=>c.id),h.f,h.d?.storage?.mounts,h.d?.storage?.exports,h.procs.map(t=>[t.pid,t.container,t.role,t.stage,t.port,t.model,t.tool,t.phase]),section==='business'?h.d?.workAt:op.badge(h)]));
  }
  function applyRows(context){
    const changed=cfg.accept(context); const rows=cfg.rows();
    if(changed){refreshSeq++;historyRows=[];selected=null;locked=portId="";zoom=1;if(dialog.open)dialog.close();}
    const previous=snapshot.hosts;
    snapshot={...snapshot,hosts:rows.map(r=>(r.known&&previous.find(h=>h.id===r.id&&h.status!=='pending'))||{id:r.id,status:r.known?'new':'pending'})};
    prepare();
    if(dialog.open&&dialog.dataset.host)showHost(dialog.dataset.host);
  }
  window.inventoryChanged=rows=>{snapshot={time:0,hosts:[]};selected=null;locked=portId="";zoom=1;revision=0;updated=false;historyRows=[];applyRows(rows);draw()};
  async function poll(){
    if(feed.ended||polling||replay)return;
    if(document.hidden&&!manual){clearTimeout(timer);timer=setTimeout(poll,4000);return}
    polling=true;
    clearTimeout(timer);
    try{
      const requested=revision;
      const state=await feed.state(requested);
      if(replay||state.rows?.rev<cfg.version())return;
      feed.shareStatus?.(state.shareUntil,state.sharePending,state.shareVaultError);
      const error=state.failed?'采集进程异常 · 仅显示历史记录':'';
      const active=manual||state.busy;
      let redraw=updated!==state.fresh||busy!==active||unavailable!==error||saved!==state.saved;
      busy=active;updated=state.fresh;saved=state.saved;unavailable=error;

      interval=state.interval;
      let changed=null;
      if(state.delta){
        if(!snapshot.hosts.length||revision!==requested){
          revision=0;return;
        }
        const byId=new Map(state.delta.hosts.map(h=>[h.id,h]));
        const merged=snapshot.hosts.map(prev=>byId.get(prev.id)||prev);
        if(!state.delta.hosts.every(h=>merged.includes(h))){revision=0;return}
        state.snapshot={time:state.delta.time,hosts:merged};
        changed=new Set(byId.keys());
      }
      if(state.snapshot){
        const full=!changed;
        const old=redraw||section==='diagnostics'?null:structure(changed);
        snapshot=state.snapshot;
        if(full)applyRows(state.rows);
        else{
          prepare();
          if(dialog.open&&dialog.dataset.host&&changed.has(+dialog.dataset.host))showHost(dialog.dataset.host);
        }
        revision=state.revision;
        if(full&&cfg.changed||old!==null&&old!==structure(changed))redraw=true;
        if(!redraw)paintMetrics(changed);
      }
      if(!state.snapshot&&Date.now()-lastDiagnostic>=2000){
        if(section==='diagnostics')paintDiagnostics();
        else if(section==='business'&&main.querySelector('.dx-jump'))redraw=true;
        else report();
      }
      if(redraw)draw();else {tick();if(state.snapshot)syncFlow()}
      if(state.snapshot&&main.classList.contains('connected')&&!document.hidden&&document.body.classList.contains('actual')
        && !matchMedia('(prefers-reduced-motion: reduce)').matches){
        const dot=main.querySelector('.r-clock>.ico');
        if(dot&&!dot.getAnimations().length)dot.animate([{opacity:.45},{opacity:1}],{duration:320});
      }
    }catch{
      if(replay||feed.ended)return;
      const message=feed.error||'检测端离线 · 仅显示历史记录，请启动 EXE';
      if(unavailable!==message){busy=false;unavailable=message;draw()}
    }finally{
      polling=false;
      if(!feed.ended)timer=setTimeout(poll,unavailable?2500:document.hidden?4000:feed.interval||600);
    }
  }
  async function scan(){
    if(busy||manual||!local||!feed.detect)return;
    manual=busy=true;draw();
    try{
      await feed.detect(hosts.length);
    }catch{
      // The status endpoint distinguishes a lost connection from an active scan.
    }finally{manual=false;poll()}
  }
  function switchView(next){
    const real=next==='real';
    document.body.classList.toggle('actual',real);
    $('#demo-toggle').textContent=feed.simulated?(real?'压测沙盘':'返回模拟机房'):(real?'进入演示':'退出模拟演示');
    hidePop();
    if(real){draw();return}
    observeView();syncFlow();drawMetrics();drawTicker();go('overview');
  }
  document.addEventListener('click',e=>{
    if(e.target.closest('dialog'))return;
    if(diagnosis.handle(e.target)){paintDiagnostics();observeView();return}
    const card=e.target.closest('[data-link-card]');
    if(card){chooseCard(card.dataset.linkCard,true);return}
    if(selected&&e.target.closest('[data-link-auto]')){chooseCard(selected.card,false);return}
    const edge=e.target.closest('.cable');
    if(edge){inspectLink(edge);return}
    const jump=e.target.closest('[data-seek]');
    if(jump){if(replay){stop();seek(+jump.dataset.seek)}else enterReplay(+jump.dataset.seek);return}
    if(e.target.closest('[data-op=close]')){selected=null;draw();return}
    const ports=e.target.closest('[data-ports]');
    if(ports){openPorts(ports.dataset.ports);return}
    const alert=e.target.closest('.room [data-alert]');
    if(alert){showHost(alert.dataset.host,alert.dataset.alert);return}
    const rack=e.target.closest('.room .r-rack');
    if(rack){
      const id=rack.dataset.host;
      if(selected){selected=null;draw()}
      if(e.detail===2)openPorts(id);
      else selectRack(id===locked?'':id);
      return;
    }
    if(e.target.closest('[data-release],.room')){if(selected){selected=null;draw()}else selectRack('');return}
    const scale=e.target.closest('[data-scale]');
    if(scale){
      const dir=Number(scale.dataset.scale);
      const box=main.querySelector('.room-scroll');
      const x=(box.scrollLeft+box.clientWidth/2)/zoom,y=(box.scrollTop+box.clientHeight/2)/zoom;
      zoom=dir?Math.max(1,Math.min(2.5,zoom+dir*.25)):1;
      box.style.setProperty('--zoom',zoom);
      box.scrollLeft=dir?x*zoom-box.clientWidth/2:0;box.scrollTop=dir?y*zoom-box.clientHeight/2:0;
      return;
    }
    const pick=e.target.closest('[data-metric]');
    if(pick){
      metric=pick.dataset.metric;
      main.querySelectorAll('[data-metric]').forEach(b=>b.setAttribute('aria-pressed',b===pick));
      paintMetrics();
      return;
    }
    const button=e.target.closest('[data-section],[data-host],.brand');
    if(!button||!document.body.classList.contains('actual'))return;
    if(button.dataset.host)showHost(button.dataset.host);
    else {section=button.dataset.section||'fleet';if(!replay||section==='diagnostics')selected=null;draw()}
  });
  function openPorts(id){
    portId=id;section='fabric';if(!replay)selected=null;draw();
  }
  main.addEventListener('change',e=>{if(e.target.id==='port-choice')openPorts(e.target.value)});
  function selectRack(id){
    locked=id;
    const tip=main.querySelector('.map-tip');
    if(!tip)return;tip.hidden=!id;
    tip.innerHTML=id?`<b>${server(id)}</b><span data-rate="${id}"></span><button data-host="${id}">设备详情</button><button data-ports="${id}">端口</button><button data-release aria-label="取消聚焦">×</button>`:'';
    highlight(null);
    syncFlow();
  }
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&locked&&!dialog.open)selectRack('')});
  let drag;
  main.addEventListener('pointerdown',e=>{
    const box=e.target.closest('.room-scroll');
    if(!box||e.target.closest('button,.cable')||e.button!==0||e.pointerType==='touch')return;
    drag={box,x:e.clientX+box.scrollLeft,y:e.clientY+box.scrollTop};
    box.setPointerCapture(e.pointerId);box.classList.add('dragging');
  });
  main.addEventListener('pointermove',e=>{
    if(drag){drag.box.scrollLeft=drag.x-e.clientX;drag.box.scrollTop=drag.y-e.clientY}
  });
  main.addEventListener('lostpointercapture',()=>{drag?.box.classList.remove('dragging');drag=null});
  function highlight(node){
    if(selected&&section==='fleet')return;
    const id=locked||node?.closest?.('[data-host]')?.dataset.host;
    if(main.dataset.focus===(id||''))return;
    main.dataset.focus=id||'';
    for(const el of main.querySelectorAll('.linked'))el.classList.remove('linked');
    const near=new Set([id]);
    for(const edge of main.querySelectorAll('.room .cable')){
      const {a,b}=edge.dataset,hit=a===id||b===id;
      if(hit){near.add(a);near.add(b)}
      edge.classList.toggle('muted',!!id&&!hit);
      edge.classList.toggle('hot',hit);
    }
    for(const rack of main.querySelectorAll('.anchor .r-rack'))rack.parentElement.classList.toggle('muted',!!id&&!near.has(rack.dataset.host));
    if(id&&section==='fleet')for(const el of main.querySelectorAll('[data-host="'+id+'"]'))el.classList.add('linked');
  }
  main.addEventListener('pointerover',e=>highlight(e.target));
  main.addEventListener('pointerleave',()=>highlight(null));
  main.addEventListener('focusin',e=>highlight(e.target));
  main.addEventListener('focusout',()=>highlight(null));
  if($('#manage-devices'))$('#manage-devices').onclick=local?()=>window.manageDevices():how;
  if($('#demo-toggle'))$('#demo-toggle').onclick=()=>switchView(document.body.classList.contains('actual')?'demo':'real');
  prepare();
  draw();
  if(local){
    poll();

    document.addEventListener('visibilitychange',()=>{observeView();syncFlow();if(!document.hidden)poll()});
    window.addEventListener('pagehide',()=>observeView(true));
    // Expire motion even if no new revision arrives.
    setInterval(()=>{if(!replay&&!document.hidden&&(selected||main.querySelector('[data-rate],.pulse[data-pace]:not([data-pace=""])')))syncFlow()},1000);
  }
}

