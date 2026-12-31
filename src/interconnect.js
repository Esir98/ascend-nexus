// SVG paths carry endpoint IDs. Live samples only change their two directional overlays.
function createInterconnect({esc,short,uniq,machine}){
  const blue='#59adff',mint='#35eccd',aqua='#52ccff',violet='#bc94ff';
  const loc=(x,y,height)=>`left:${x/10}%;top:${100*y/height}%`;
  const valid=(h,now)=>h?.d&&Number.isFinite(h.at)&&now>=h.at&&now-h.at<5500;
  const direct=(a,b)=>a?.mate===b?.id&&a?.verified&&b?.verified;
  function cable(kind,a,b,d,color,caption,leaf='',dash=false){
    return `<g class="cable ${kind} ${dash?'inferred':''}" data-kind="${kind}" data-a="${a}" data-b="${b}" data-leaf="${esc(leaf)}" role="button" tabindex="0" aria-label="${esc(caption)}，查看链路" style="--ink:${color}">
      <title>${esc(caption)}</title>
      <path class="veil" d="${d}"/><path class="rail" d="${d}"/>
      <path class="out pulse" d="${d}"/><path class="in pulse" d="${d}"/>
      <path class="pick" d="${d}"/></g>`;
  }
  const plane=(height,paths)=>`<svg class="cables" viewBox="0 0 1000 ${height}" preserveAspectRatio="none" fill="none">${paths}</svg>`;
  function overview(hosts,groups,stores){
    if(!hosts.length)return '';
    const plan=roomPlan(hosts,groups,stores,window.nexus.cluster()||{});
    const {rows,height}=plan;
    let storage='',rails='',ub='',racks='',badges='';
    for(const n of plan.nodes){
       const at=loc(n.x*10,n.y,100);
       if(n.h){
         const h=n.h,meta=h.meta||{};
         racks+=`<div class="anchor ${n.source?'source':''}" style="${at};--zone:${meta.color||'#7cbaff'}">${machine(h)}${n.source?'<strong>NFS</strong>':''}${meta.rack?'<small class="room-rack">'+esc(meta.rack)+'</small>':''}</div>`;
       }else if(n.kind==='leaf'){
         const note=n.leaves.map(short).join(' / ');
         badges+=`<button class="switch-node ${n.core?'core-switch':''}" data-ports="${n.focus}" style="${at}" title="${esc(n.leaves.join(' / '))}">${n.core?rackSvg(true):'<i></i>'}<b>${esc(n.label)}</b>${n.core?'<small>'+esc(note)+'</small>':''}</button>`;
       }else{
         badges+=`<div class="map-asset" style="${at}" title="${esc(n.host)}">${icon(n.kind==='nas'?'servers':'network')}<b>${esc(n.label)}</b><small>${n.kind==='nas'?'NAS':'交换机'} · ${n.kind==='nas'&&stores.some(s=>s.server===n.host)?'挂载':'手动'}</small></div>`;
       }
    }
    for(const e of plan.edges){
      const {a,b,kind}=e,x=a.x*10,y=a.y*height/100,tx=b.x*10,ty=b.y*height/100;
      const h=a.h,i=h.id,m=b.h?.id??'hub',dx=tx-x;
      if(kind==='ub'){
        const up=[h,b.h].every(t=>t.cross>0&&t.cross===t.links.reduce((n,l)=>n+l.crossUp,0));
        const hint=(h.verified?'已确认配对':'按配置与邻居推断配对')+(up?' · 跨机端口均 UP':' · 端口未全部核实');
        ub+=cable(kind,i,m,`M${x} ${y}L${tx} ${ty}`,up?blue:'#ffbb63',hint,'',!h.verified||!up);
        badges+=`<button class="ub-label" data-ports="${i}" style="${loc((x+tx)/2,(y+ty)/2,height)};--ink:${up?blue:'#ffbb63'}" title="${hint}">UB</button>`;
      }else if(kind==='nfs'){
        const dir=Math.sign(dx)||1,level=y-(Math.abs(dx)>300?53:23);
        const path=`M${x} ${y}L${x+dir*24} ${level}H${tx-dir*Math.min(118,Math.abs(dx)/2)}C${tx-dir*73} ${level} ${tx-dir*84} ${ty} ${tx} ${ty}`;
        storage+=cable(kind,i,m,path,violet,'NFS · '+a.label+' ↔ '+b.label,e.leaf);
      }else{
        const bend=x+Math.sign(dx)*(b.core?-52:48),end=tx-Math.sign(dx)*(b.core?110:45);
        const path=kind==='eth'&&Math.abs(ty-y)>15?`M${x} ${y}C${bend} ${y} ${bend} ${ty} ${end} ${ty}H${tx}`:`M${x} ${y}C${x+dx*.5} ${y} ${x+dx*.24} ${ty} ${tx} ${ty}`;
        if(kind==='manual')rails+=`<path d="${path}" stroke="#93aace" stroke-width="2" stroke-dasharray="5,6" fill="none"/>`;
        else rails+=cable(kind,i,'hub',path,mint,a.label+' · '+b.leaves.map(short).join(' / '),e.leaf);
      }
    }
    return `<div class="room" style="--rows:${rows}">${plane(height,storage+rails+ub)}${badges}${racks}</div>`;
  }

  function details(hosts,id){
    const focus=hosts.find(h=>h.id===+id)||hosts[0];
    if(!focus)return '';
    const related=hosts.filter(h=>h===focus||h.id===focus.mate||h.leaves.some(m=>focus.leaves.includes(m)));
    const priority=h=>h===focus?0:h.id===focus.mate?1:h.verified&&focus.verified?2:3;
    const shown=related.sort((a,b)=>priority(a)-priority(b)).slice(0,4).sort((a,b)=>a.id-b.id);
    const leafs=uniq([...focus.leaves,...shown.flatMap(h=>h.leaves)]).slice(0,2);
    let paths='',buttons='';
    const pos=i=>500+(i-(shown.length-1)/2)*245;
    leafs.forEach((mac,j)=>{
      const x=leafs.length===1?500:255+490*j,color=j?aqua:mint;
      const leaf=shown.flatMap(h=>h.links).flatMap(l=>l.neighbors).find(n=>n.chassis===mac);
      buttons+=`<div class="leaf-slab" style="${loc(x,43,308)};--ink:${color}">${esc(leaf.name||'Leaf')}　·　${esc(short(mac))}<i></i></div>`;
      shown.forEach((h,i)=>{
        const count=h.links.flatMap(l=>l.neighbors).filter(n=>n.chassis===mac).length;
        if(!count)return;
        const sx=x+(i-(shown.length-1)/2)*55,tx=pos(i)+(leafs.length>1?(j?27:-27):0);
        paths+=cable('eth',h.id,'hub',`M${tx} 172 C${tx} 129 ${sx} 123 ${sx} 67`,color,`${esc(window.nexus.name(h.id))} · ${count} 个 LLDP 邻居端口 · ${mac}`,mac);
      })
    });
    shown.forEach((h,i)=>{
      const x=pos(i),j=shown.findIndex(t=>t.id===h.mate);
      buttons+=`<button data-ports="${h.id}" class="port-server" aria-pressed="${h===focus}" style="${loc(x,210,308)}">
        <b>${esc(window.nexus.name(h.id))}</b><span>${h.cards.map(c=>`<i>${c.id}</i>`).join('')}</span>
        <small>${h.eth?h.up+' / '+h.eth+' ETH UP':'暂无端口数据'}</small></button>`;
      if(j>i){
        paths+=cable('ub',h.id,h.mate,`M${x} 250V264Q${x} 284 ${x+20} 284H${pos(j)-20}Q${pos(j)} 284 ${pos(j)} 264V250`,blue,'跨机 UB','',!direct(h,shown[j]));
        buttons+=`<b class="ub-label" style="${loc((x+pos(j))/2,284,308)};--ink:${blue}">UB</b>`;
      }
    });
    const ports=focus.links.map(l=>`<div><b>NPU ${l.id}</b>${leafs.map(mac=>`<span>${esc(l.neighbors.filter(n=>n.chassis===mac).map(n=>n.port).join(' / ')||'—')}</span>`).join('')}</div>`).join('');
    return `<div class="wiring"><div class="wire-head"><b>上联端口</b><select id="port-choice" aria-label="选择 Server">${hosts.map(h=>`<option value="${h.id}" ${h===focus?'selected':''}>${esc(window.nexus.name(h.id))}</option>`).join('')}</select>
      <button class="link" data-host="${focus.id}">设备详情 ↗</button><button class="link" data-section="fleet">返回全景</button></div>
      <div class="wire-board">${plane(308,paths)}${buttons}${leafs.length?'':'<p>未采集到 LLDP 邻居</p>'}</div>
      <div class="jack-list"><div><b>${esc(window.nexus.name(focus.id))}</b>${leafs.map(mac=>`<span>${esc(short(mac))}</span>`).join('')}</div>${ports}</div>
      <div class="port-rate" data-rate="${focus.id}"></div></div>`;
  }
  // Read only the port that was actually measured. A bond sample belongs to a
  // Leaf only if that same card's LLDP interface identifies its chassis.
  function sample(h,now){
    const bw=h?.d?.bandwidth;
    if(!valid(h,now)||!bw||!(now>=bw.at&&now-bw.at<5500))return;
    const l=h.links.find(l=>l.id===bw.id);
    if(!l)return;
    const eth=[];
    for(const rate of bw.eth||[]){
      const peers=l.neighbors.filter(n=>n.dev&&n.dev===rate.dev);
      if(peers.length===1&&l.ethUp>0)eth.push({...rate,leaf:peers[0].chassis});
    }
    const ub=bw.ub&&l.cross.includes(bw.ub.port)&&l.crossUp===l.cross.length?bw.ub:null;
    return {ub,eth,id:l.id};
  }
  const rateText=r=>`↑${r.tx.toFixed(2)} ↓${r.rx.toFixed(2)}`;
  function rateInfo(h,s,live){
    const parts=[];
    if(s&&(s.ub||s.eth.length)){
      parts.push('卡 '+s.id);
      if(s.ub)parts.push('UB '+s.ub.port+' '+rateText(s.ub));
      for(const r of s.eth)parts.push(short(r.leaf)+' '+rateText(r));
    }
    for(const r of live?h?.d?.nfs||[]:[])if(r.tx||r.rx)parts.push('NFS '+rateText(r));
    return parts.length?parts.join('　')+' MB/s':'等待有效流量样本';
  }
  function refresh(root,hosts,live){
    const now=Date.now(),byId=new Map(hosts.map(h=>[h.id,h]));
    const samples=new Map(hosts.map(h=>[h.id,live?sample(h,now):null]));
    const animate=live&&!document.hidden&&!matchMedia('(prefers-reduced-motion: reduce)').matches;
    const selected=root.querySelector('#port-choice')?.value;
    root.querySelectorAll('.cable').forEach(edge=>{
      const {a,b,leaf}=edge.dataset,h=byId.get(+a),other=byId.get(+b);
      const first=samples.get(+a),second=samples.get(+b);
      const rates=[];
      if(live&&valid(h,now)&&(b==='hub'||valid(other,now))){
        if(edge.classList.contains('eth')){
          for(const r of first?.eth||[])if(leaf.split(',').includes(r.leaf))rates.push(r);
        }else if(edge.classList.contains('ub')&&direct(h,other)&&!edge.classList.contains('inferred')){
          if(first?.ub)rates.push(first.ub);
          if(second?.ub)rates.push({tx:second.ub.rx,rx:second.ub.tx});
        }else if(edge.classList.contains('nfs')){
          for(const r of h.d.nfs||[])if(h.mounts.some(m=>r.source===(m.source||m.server+':'+m.path)&&m.mount===r.mount&&m.server===leaf))rates.push(r);
        }
      }
      const floor=edge.classList.contains('nfs')?0:1;
      for(const [i,key] of ['tx','rx'].entries()){
        const speed=Math.max(0,...rates.map(r=>r[key]));
        const pulse=edge.children[3+i];
        const pace=animate&&speed>floor?speed>1000?'fast':speed>100?'medium':'slow':'';
        if(pulse.dataset.pace!==pace)pulse.dataset.pace=pace;
      }
      const title=edge.firstElementChild;
      if(!edge.dataset.caption)edge.dataset.caption=title.textContent;
      const text=edge.dataset.caption+' · '+(rates.length?rates.map(rateText).join(' / ')+' MB/s':'无有效流量样本');
      if(title.textContent!==text)title.textContent=text;
      edge.classList.toggle('low',!!selected&&a!==selected&&b!==selected);
    });
    root.querySelectorAll('[data-rate]').forEach(el=>{
      const id=+el.dataset.rate;
      const text=rateInfo(byId.get(id),samples.get(id),live&&valid(byId.get(id),now));
      if(el.textContent!==text)el.textContent=text;
    });
  }
  return {overview,details,refresh,sample};
}
