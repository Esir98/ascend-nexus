// All descriptions refer to a single collector frame, never simulated data.
function operations({esc,owner,chip,net,clockText}){
 const fmt=(n,d=1)=>Number.isFinite(n)?n.toFixed(d):'—';
 const time=t=>t?clockText(new Date(t)):'—';
 const pair=(k,v)=>`<div class="op-pair"><span>${k}</span><b>${v}</b></div>`;
 const note=t=>`<p class="op-note">${t}</p>`;
 const stage=p=>({kv_producer:'Prefill',kv_consumer:'Decode',kv_both:'P / D',virtual_decode:'虚拟 Decode'}[p.stage]||({bench:'压测',proxy:'Proxy',candidate:'疑似压测',service:'推理服务',other:'NPU 进程'}[p.role]||'未识别'));
 const phases={loading:'加载中',warmup:'预热中',listening:'已监听',ready:'已就绪',running:'推理中',starting:'启动中',unknown:'待确认'};
 const phaseLabel=p=>Object.hasOwn(phases,p?.phase)?phases[p.phase]:'';
 const statuses=jobs=>[...new Set(jobs.map(phaseLabel).filter(Boolean))];
 const modelFile=f=>/\.(safetensors|gguf|pt|pth|ckpt)$/i.test(f.file);
 const files=h=>h?.d?.storage?.files||[];
 function badge(h){
    if(!h.d)return '';
    const ps=h.procs,jobs=ps.filter(p=>p.role==='service'),labels=[...new Set(jobs.map(stage))];
    const work=files(h).some(f=>f.moved&&modelFile(f));
    const label=ps.some(p=>p.role==='bench')?'压测中':work?'权重文件活动':jobs.length?labels.join(' + '):
      ps.some(p=>p.role==='proxy')?'Proxy':ps.some(p=>p.role==='candidate')?'疑似压测':ps.length?'NPU 进程':'';
    if(!label)return '';
    const running=jobs.reduce((n,p)=>n+(p.metrics?.num_requests_running||0),0);
    const tip=[...new Set(ps.map(p=>[stage(p),phaseLabel(p),p.model,owner(p)].filter(Boolean).join(' · ')))].join('\n');
    const states=statuses(jobs),phase=states.length>1?'多状态':states[0];
    const compact=labels.length===1?({Prefill:'P',Decode:'D','P / D':'P/D','虚拟 Decode':'虚拟 D'})[label]:'多角色';
    const text=phase&&label===labels.join(' + ')?[compact,phase].filter(Boolean).join(' · '):label;
    return `<span class="activity" title="${esc(tip||label)}">${esc(text)}${running?' · '+running+' 并发':''}</span>`;
 }
 function appFlow(hosts,notice=''){
    const all=hosts.flatMap(h=>h.procs.filter(p=>p.role!=='other').map(p=>({...p,id:h.id,at:h.d.workAt})));
    const services=all.filter(p=>p.role==='service');
    const pairs=services.filter(p=>p.stage==='kv_producer'&&p.model&&p.connector&&p.connector!=='-')
      .filter(p=>services.some(d=>d.stage==='kv_consumer'&&d.model===p.model&&d.connector===p.connector));
    const decoders=services.filter(p=>p.stage==='kv_consumer');
    const running=services.filter(p=>p.metrics).length;
    const sumKey=(list,k)=>{
      const values=list.map(p=>p.window?.[k]).filter(Number.isFinite);
      return values.length?values.reduce((n,v)=>n+v,0):null;
    };
    const lane=(title,ps,kind)=>{
      const map=new Map();
      for(const p of ps){
        const k=[p.id,p.model,p.container,p.stage,p.role,p.connector].join('|');
        if(!map.has(k))map.set(k,[]);map.get(k).push(p);
      }
      return `<div class="lane ${kind}"><h3>${title}<small>${ps.length}</small></h3>${[...map.values()].map(group=>{
        const p=group[0],ports=group.map(t=>t.port).filter(Boolean);
        const gauges=group.map(t=>t.metrics?.num_requests_running).filter(Number.isFinite);
        const num=gauges.length?gauges.reduce((a,b)=>a+b,0)+' 并发'+(gauges.length<group.length?'（部分）':''):'并发未知';
        const speed=sumKey(group,p.stage==='kv_producer'?'input':'output');
        const states=statuses(group);
        return `<button data-host="${p.id}" class="app-node"><b>${esc(window.nexus.name(p.id))}<em>${esc(stage(p))}</em></b>
          <strong>${esc(p.model||p.tool)}</strong><span>${esc(owner(p))}</span>
          <small>${states.length?states.join(' / ')+' · ':''}${ports.length?esc(ports.join(' · ')):'端口未确认'}</small>
          ${p.role==='service'?`<span>${num}　${fmt(speed)} tok/s</span>`:''}
          ${p.target?'<small>目标 '+esc(p.target)+'</small>':''}</button>`
      }).join('')||'<div class="empty-role">未识别到对应进程</div>'}</div>`;
    };
    const moon=sumKey(decoders,'kv');
    const warnings=hosts.filter(h=>h.d?.tasks?.coverage!=='ok').map(h=>'.'+h.id);
    return `<section class="panel r-body scroll app-view">
      <div class="app-head"><h2>推理业务拓扑</h2><span>${running} / ${services.length} 个推理实例可读指标</span><span>Decode 侧 Mooncake　<b>${fmt(moon)} MB/s</b></span></div>
      ${notice}<div class="lanes">
       ${lane('请求入口',all.filter(p=>['proxy','bench','candidate'].includes(p.role)),'entry')}
       ${lane('Prefill',services.filter(p=>p.stage==='kv_producer'),'prefill')}
       <div class="handoff ${pairs.length?'paired':''}"><b>KV Cache</b><i></i><span>${pairs.length?'角色匹配':'未确认配对'}</span><small>${moon==null?'暂无传输指标':'Decode '+fmt(moon,2)+' MB/s'}</small></div>
       ${lane('Decode',decoders,'decode')}
       ${lane('其他实例',services.filter(p=>!['kv_producer','kv_consumer'].includes(p.stage)),'standalone')}
      </div>
      ${note('P / D 按实际启动参数识别。虚线仅表示同模型、同连接器的配置匹配。Mooncake 速率为服务指标增量，无法据此确定对端或物理路径。')}
      <div class="app-head"><h2>实例指标</h2><span>近两次采样均值 · — 表示数据不足</span></div>
      <div class="scroll metrics-grid"><table class="data r-table"><thead><tr>${['设备 / 端口','业务 / 容器','连接器 / 优先级','并发 / 排队','输入 / 输出 tok/s','TTFT ms','TPOT ms','KV 占用','KV MB/s','失败增量','采集时间'].map(v=>'<th>'+v+'</th>').join('')}</tr></thead>
      <tbody>${services.map(p=>{
        const m=p.metrics||{},w=p.window||{};
        return `<tr><td>${chip(p.id)}　${esc(p.port||'—')}</td><td>${esc(stage(p))}${phaseLabel(p)?' · '+phaseLabel(p):''}<small>${esc(owner(p))}</small></td>
        <td>${esc(p.connector||'—')}<small>${esc(({unset:'未显式设置',unknown:'未读取'})[p.priority]||p.priority||'')}</small></td>
        <td>${fmt(m.num_requests_running,0)} / ${fmt(m.num_requests_waiting,0)}</td><td>${fmt(w.input)} / ${fmt(w.output)}</td>
        <td>${fmt(w.ttft)}</td><td>${fmt(w.tpot)}</td><td>${Number.isFinite(m.kv_cache_usage_perc)?fmt(100*m.kv_cache_usage_perc)+'%':'—'}</td>
        <td>${fmt(w.kv,2)}</td><td>${fmt(w.failures,0)}</td><td>${time(p.at)}</td></tr>`
      }).join('')}</tbody></table></div>
      ${note('指标仅取已核实的本机 vLLM 监听端口。初次采样、无完成请求或计数重置时，耗时与差分指标可能为空。'+(warnings.length?' 进程信息不完整　'+warnings.join('、'):''))}
    </section>`
 }
 function value(row,s){
    const rates=row.rates?.[s.a];
    if(!rates)return null;
    if(s.kind==='nfs')return rates[s.leaf||window.nexus.address(+s.b)];
    if(!Number.isInteger(rates.card)||String(rates.card)!==String(s.card))return null;
    if(s.kind==='ub')return rates.ub;
    const vals=s.leaf.split(',').map(k=>rates[k]).filter(Number.isFinite);
    return vals.length?vals.reduce((a,b)=>a+b,0):null;
 }
 // A completed probe can persist across collector frames. Keep a single point at
 // its first appearance and retain all frame indices for replay navigation.
 function series(rows,s){
    let last;
    return rows.map(row=>{
      const v=value(row,s);
      if(s.kind==='nfs'||!Number.isFinite(v))return v;
      const at=row.rates[s.a].measuredAt;
      if(at&&at===last)return null;
      last=at;
      return v;
    });
 }
 function chart(rows,values,index,s){
    if(rows.length<2&&(!s||s.kind==='nfs'))return note('正在积累历史采样…');
    const max=Math.max(1,...values.filter(Number.isFinite)),last=rows.length-1;
    const x=i=>last?i*1000/last:500,y=n=>56-n/max*50;
    const joins=i=>i>0&&Number.isFinite(values[i])&&Number.isFinite(values[i-1])&&
      (s?.kind!=='ub'||rows[i].rates[s.a].ubPort===rows[i-1].rates[s.a].ubPort);
    let paths='',points='';
    values.forEach((v,i)=>{
      if(!Number.isFinite(v))return;
      const xy=x(i).toFixed(2)+' '+y(v).toFixed(2);
      if(joins(i))paths+='L'+xy;
      else if(joins(i+1))paths+='M'+xy;
      else points+='M'+xy+'h.01';
    });
    return `<svg viewBox="0 0 1000 60" preserveAspectRatio="none" class="op-chart"><path d="M0 6 H1000 M0 31 H1000 M0 56 H1000" stroke="#345170" stroke-dasharray="4 6"/><path stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" fill="none" d="${paths}"/>
    <path class="op-points" stroke="currentColor" stroke-width="4" stroke-linecap="round" vector-effect="non-scaling-stroke" fill="none" d="${points}"/>
    ${rows.map((r,i)=>r.events?.length?'<path stroke="#ffbd68" stroke-width="3" d="M'+x(i)+' 0v14"/>':'').join('')}
    <path stroke="#fff" vector-effect="non-scaling-stroke" stroke-width="2" d="M${x(index)} 0v60"/></svg>`
 }
 const speed=v=>v>0&&v<.01?'&lt;0.01':fmt(v,2);
 const sum=(rates,k)=>rates.length?rates.reduce((a,v)=>a+v[k],0):null;
 function portTable(s,h,stamp,connected,fresh,replay){
    const ub=s.kind==='ub',leaves=(s.leaf||'').split(','),samples=new Map();
    for(const p of [...(h?.d?.portSamples||[]),h?.d?.bandwidth]){
      if(p?.at>0&&p.at<=stamp&&p.at>(samples.get(p.id)?.at||0))samples.set(p.id,p);
    }
    const links=(h?.links||[]).filter(l=>ub?l.cross.length:l.neighbors.some(n=>leaves.includes(n.chassis)));
    const ids=new Set(links.map(l=>l.id));
    if(s.card!=null&&s.card!==''&&Number.isInteger(+s.card))ids.add(+s.card);
    let selected;
    const body=[...ids].sort((a,b)=>a-b).map(id=>{
      const p=samples.get(id),at=p?.at,age=stamp-at;
      // Match a stored probe against the frame's actual topology. Freshness is
      // tracked per card, independently of the latest host-wide refresh.
      const probe=p&&net.sample({...h,at,d:{...h.d,bandwidth:p}},at);
      const rates=ub?(probe?.ub?[probe.ub]:[]):(probe?.eth||[]).filter(r=>leaves.includes(r.leaf));
      const active=String(s.card)===String(id);
      const state=!connected?'离线':!fresh||stamp<h.at||stamp-h.at>=5500?'过期':!p?'待采':
        age>30000?'过期':!rates.length?'未读':age>=5500?'上次':'新';
      const valid=state==='新'||state==='上次';
      const shown=valid?rates:[];
      const hint=ub&&probe?.ub?' · UB '+esc(probe.ub.port):'';
      if(active)selected={id,at,state,rates:shown,probe};
      return `<button type="button" class="op-port-row ${valid?(state==='新'?'recent':'previous'):'missing'}" data-link-card="${id}" aria-pressed="${active}" title="${replay?'查看卡':'优先采样卡'} ${id}${hint} · ${state} · ${time(at)}"${!connected&&!replay?' disabled':''}>
        <b>${id}</b><span>${speed(sum(shown,'rx'))}</span><span>${speed(sum(shown,'tx'))}</span><time>${time(at)}</time><small>${state}</small></button>`;
    }).join('');
    const current=selected?'卡 '+selected.id:'未选卡';
    const waiting=s.focus&&(!selected?.rates.length||selected.at<s.focusAt);
    const mode=replay?'回放 · 选卡看历史':!connected?'端点离线':s.focus?(waiting?'优先采样 · 等待回传':'优先采样'):'轮询 · 点卡聚焦';
    const control=!replay&&s.focus?'<button type="button" data-link-auto>恢复轮询</button>':'';
    const table=`<div class="op-sampling"><b>${current}</b><span>${mode}</span>${control}</div>
      <div class="op-port-list" role="group" aria-label="按卡查看上下行采样">
        <div class="op-port-row"><b>卡</b><span>收 MB/s</span><span>发 MB/s</span><span>采样时间</span><small>状态</small></div>
        ${body||note('暂未发现匹配的卡。')}</div>`;
    return {selected,table,current};
 }
 function inspector(s,hosts,rows,stamp,fresh,replay=false){
    const h=hosts.find(h=>h.id===+s.a),peer=hosts.find(h=>h.id===+s.b),isNfs=s.kind==='nfs',isUb=s.kind==='ub';
    const color=isNfs?'#c39aff':isUb?'#65adff':'#49e8ce';
    const title=isNfs?'NFS 共享读写':isUb?'UB 跨机端口':'交换机上联';
    const key=isNfs?(s.leaf||window.nexus.address(+s.b)):'',connected=h?.d&&(s.b==='hub'||peer?.d);
    const ok=connected&&fresh&&stamp>=h.at&&stamp-h.at<5500;
    const ports=isNfs?null:portTable(s,h,stamp,connected,fresh,replay);
    const sample=ports?.selected;
    let info='',reason='',caption='',rates=[],related=[];
    if(isNfs){
      const mounts=h?.mounts.filter(m=>m.server===key)||[];
      for(const m of mounts){
        const source=m.source||key+':'+m.path;
        if(ok)rates.push(...(h.d.nfs||[]).filter(r=>r.source===source&&r.mount===m.mount));
        info+=pair('共享目录',esc(source))+pair('客户端挂载',esc(m.mount)+' · NFS '+esc(m.version));
        related.push(...files(h).filter(f=>f.source===source));
      }
      related.sort((a,b)=>Number(b.moved===true)-Number(a.moved===true)||Number(modelFile(b))-Number(modelFile(a)));
      info+='<h4>打开的文件 · '+time(h?.d?.workAt)+'</h4>'+related.map(f=>`<div class="op-item"><strong>${esc(f.file)}</strong><span>${esc(owner(f))} · PID ${f.pid}</span><small>${f.moved?'文件位置已变化':f.moved===false?'位置未变化':'首次观察'} · ${modelFile(f)?'权重格式':/\.log$/i.test(f.file)?'日志':'数据文件'}</small></div>`).join('');
      if(!related.length)info+=note('本轮未匹配到可识别的文件句柄。');
      reason='速率来自 NFS 客户端挂载计数。打开文件、位置变化只提供关联线索，无法把总速率分摊给某个文件。';
    }else{
      rates=sample?.rates||[];
      info+=ports.table;
      if(isUb){
        info+=pair('配对',h?.mate===+s.b?(h.verified?'现场确认':'推断配对'):'当前未核实');
        if(sample?.probe?.ub)info+=pair('本端采样',ports.current+' · UB '+esc(sample.probe.ub.port));
        info+=note('UB 多个物理口轮流采样。图中每个点只代表该卡一次单口采样。');
      }else{
        for(const r of rates){
          const n=h.links.find(l=>l.id===sample.id)?.neighbors.find(n=>n.chassis===r.leaf&&n.dev===r.dev);
          info+=pair(esc(r.leaf.slice(-5).toUpperCase())+' · '+esc(n?.port),'↓'+speed(r.rx)+' ↑'+speed(r.tx));
        }
      }
      const pids=h?.procs.filter(p=>p.cards?.includes(sample?.id))||[];
      const tasks=(h?.procs||[]).filter(p=>pids.includes(p)||['service','bench','proxy','candidate'].includes(p.role));
      info+='<h4>同机任务 · '+time(h?.d?.workAt)+'</h4>'+tasks.map(p=>`<div class="op-item"><strong>${esc(stage(p))}${phaseLabel(p)?' · '+phaseLabel(p):''} · ${esc(p.model||p.tool)} ${esc(p.port||'')}</strong><span>${esc(owner(p))} · PID ${p.pid}</span>
        <small>${pids.includes(p)?'本卡进程':'同机进程'}${p.connector?' · '+esc(p.connector):''}${Number.isFinite(p.window?.kv)?' · KV '+fmt(p.window.kv,2)+' MB/s':''}</small></div>`).join('');
      if(!tasks.length)info+=note('当前没有匹配到卡进程或服务。');
      reason='按卡采样，每次约 200 ms。上次读数保留 30 秒。'+(s.focus&&!replay?'多页面同时聚焦可能延长间隔。':'')+'同机任务和 KV 指标只提供关联线索。';
    }
    const rx=sum(rates,'rx'),tx=sum(rates,'tx');
    if(!connected)caption='端点离线或已移除';
    else if(isNfs)caption=!rates.length?'暂无有效样本':rx||tx?
      `${esc(window.nexus.name(+s.a))} ${rx&&tx?'读写':rx?'读取':'写入'} ${peer?esc(window.nexus.name(peer.id)):esc(key)} 的共享盘`:'本轮没有 NFS 读写增量';
    else caption=esc(window.nexus.name(+s.a))+' ↔ '+(isUb?esc(window.nexus.name(+s.b)):'Leaf '+s.leaf.split(',').map(t=>esc(t.slice(-5).toUpperCase())).join(' / '));
    const vals=series(rows,s),peak=Math.max(-1,...vals.filter(Number.isFinite));
    const cursor=rows.findIndex(r=>r.at>=stamp);
    const peakIndex=vals.indexOf(peak),hit=rows[peakIndex]?.rates?.[s.a];
    const peakTip=hit&&!isNfs?time(hit.measuredAt)+(isUb&&hit.ubPort?' · UB '+esc(hit.ubPort):''):'';
    const when=isNfs?time(h?.at):sample?`${ports.current} · ${sample.state} ${time(sample.at)}`:'暂无有效样本';
    const trend=isNfs?'双向合计':ports.current+(isUb?' 单口双向':' 上联双向');
    return `<div class="op-header"><b>${title}</b><small>${when}</small><button aria-label="关闭链路透视" data-op="close">×</button></div>
      <div class="op-content scroll${isNfs?'':' op-port'}" style="--tone:${color}"><h3>${caption}</h3>
      <div class="op-rates">${[[isNfs?'读取':'接收',rx],[isNfs?'写入':'发送',tx]].map(([k,v])=>'<div>'+k+' <small>MB/s</small><strong>'+speed(v)+'</strong></div>').join('')}</div>
      ${rows.length?'<div class="op-trend"><b>'+trend+' · MB/s</b>'+(peak>=0?'<button data-seek="'+peakIndex+'" title="'+peakTip+'">峰值 '+speed(peak)+' ↗</button>':'<span>待采样</span>')+'</div>'+chart(rows,vals,cursor<0?rows.length-1:cursor,s):''}
      ${info}${note(reason)}<div class="op-buttons">${h?chip(h.id):''}${peer?chip(peer.id):''}${isNfs?'<button data-section="storage">共享目录 ↗</button>':'<button data-section="business">业务拓扑 ↗</button>'}</div></div>`
 }
 return {badge,appFlow,phaseLabel,inspector,chart,value,series};
}

