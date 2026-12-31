// All descriptions refer to a single collector frame, never simulated data.
function operations({esc,owner,chip,net,clockText}){
 const fmt=(n,d=1)=>Number.isFinite(n)?n.toFixed(d):'—';
 const time=t=>t?clockText(new Date(t)):'—';
 const pair=(k,v)=>`<div class="op-pair"><span>${k}</span><b>${v}</b></div>`;
 const note=t=>`<p class="op-note">${t}</p>`;
 const stage=p=>({kv_producer:'Prefill',kv_consumer:'Decode',kv_both:'P / D',virtual_decode:'虚拟 Decode'}[p.stage]||({bench:'压测',proxy:'Proxy',candidate:'疑似压测',service:'推理服务',other:'NPU 进程'}[p.role]||'未识别'));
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
    const tip=[...new Set(ps.map(p=>[stage(p),p.model,owner(p)].filter(Boolean).join(' · ')))].join('\n');
    return `<span class="activity" title="${esc(tip||label)}">${esc(label)}${running?' · '+running+' 并发':''}</span>`;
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
        return `<button data-host="${p.id}" class="app-node"><b>${esc(window.nexus.name(p.id))}<em>${esc(stage(p))}</em></b>
          <strong>${esc(p.model||p.tool)}</strong><span>${esc(owner(p))}</span>
          <small>${ports.length?esc(ports.join(' · ')):'端口未确认'}</small>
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
        return `<tr><td>${chip(p.id)}　${esc(p.port||'—')}</td><td>${esc(stage(p))}<small>${esc(owner(p))}</small></td>
        <td>${esc(p.connector||'—')}<small>${esc(({unset:'未显式设置',unknown:'未读取'})[p.priority]||p.priority||'')}</small></td>
        <td>${fmt(m.num_requests_running,0)} / ${fmt(m.num_requests_waiting,0)}</td><td>${fmt(w.input)} / ${fmt(w.output)}</td>
        <td>${fmt(w.ttft)}</td><td>${fmt(w.tpot)}</td><td>${Number.isFinite(m.kv_cache_usage_perc)?fmt(100*m.kv_cache_usage_perc)+'%':'—'}</td>
        <td>${fmt(w.kv,2)}</td><td>${fmt(w.failures,0)}</td><td>${time(p.at)}</td></tr>`
      }).join('')}</tbody></table></div>
      ${note('指标仅取已核实的本机 vLLM 监听端口。初次采样、无完成请求或计数重置时，耗时与差分指标可能为空。'+(warnings.length?' 进程信息不完整　'+warnings.join('、'):''))}
    </section>`
 }
 function value(row,s){
    const rates=row.rates[s.a];
    if(!rates)return null;
    if(s.kind==='ub')return rates.ub;
    if(s.kind==='nfs')return rates[s.leaf||window.nexus.address(+s.b)];
    const vals=s.leaf.split(',').map(k=>rates[k]).filter(Number.isFinite);
    return vals.length?vals.reduce((a,b)=>a+b,0):null;
 }
 function chart(rows,values,index){
    if(rows.length<2)return note('正在积累历史采样…');
    const max=Math.max(1,...values.filter(Number.isFinite)),last=rows.length-1;
    const x=i=>i*1000/last,y=n=>56-n/max*50;
    const paths=values.map((v,i)=>Number.isFinite(v)?((i&&Number.isFinite(values[i-1])?'L':'M')+x(i).toFixed(2)+' '+y(v).toFixed(2)):'').join('');
    return `<svg viewBox="0 0 1000 60" preserveAspectRatio="none" class="op-chart"><path d="M0 6 H1000 M0 31 H1000 M0 56 H1000" stroke="#345170" stroke-dasharray="4 6"/><path stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" fill="none" d="${paths}"/>
    ${rows.map((r,i)=>r.events.length?'<path stroke="#ffbd68" stroke-width="3" d="M'+x(i)+' 0v14"/>':'').join('')}
    <path stroke="#fff" vector-effect="non-scaling-stroke" stroke-width="2" d="M${x(index)} 0v60"/></svg>`
 }
 function inspector(s,hosts,rows,stamp,fresh){
    const h=hosts.find(h=>h.id===+s.a),peer=hosts.find(h=>h.id===+s.b),isNfs=s.kind==='nfs',isUb=s.kind==='ub';
    const color=isNfs?'#c39aff':isUb?'#65adff':'#49e8ce';
    const title=isNfs?'NFS 共享读写':isUb?'UB 跨机端口':'交换机上联';
    const key=isNfs?(s.leaf||window.nexus.address(+s.b)):'',connected=h?.d&&(s.b==='hub'||peer?.d);
    const ok=connected&&fresh&&stamp>=h.at&&stamp-h.at<5500;
    const bw=ok?net.sample(h,stamp):null;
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
      if(isUb){
        if(bw?.ub)rates=[bw.ub];
        info+=pair('配对',h?.mate===+s.b?(h.verified?'现场确认':'推断配对'):'当前未核实');
        if(bw?.ub)info+=pair('本端采样','卡 '+bw.id+' · UB '+bw.ub.port);
        const opposite=ok?net.sample(peer,stamp):null;
        if(opposite?.ub)info+=pair('对端卡 '+opposite.id+' · '+opposite.ub.port,'↑'+fmt(opposite.ub.tx,2)+' ↓'+fmt(opposite.ub.rx,2));
      }else{
        rates=(bw?.eth||[]).filter(r=>s.leaf.split(',').includes(r.leaf));
        for(const r of rates){
          const n=h.links.find(l=>l.id===bw.id)?.neighbors.find(n=>n.chassis===r.leaf&&n.dev===r.dev);
          info+=pair('卡 '+bw.id+' · '+esc(n?.port),esc(r.leaf.slice(-5).toUpperCase())+' · ↑'+fmt(r.tx,2)+' ↓'+fmt(r.rx,2));
        }
      }
      const pids=h?.procs.filter(p=>p.cards.includes(bw?.id))||[];
      const tasks=(h?.procs||[]).filter(p=>pids.includes(p)||['service','bench','proxy','candidate'].includes(p.role));
      info+='<h4>同机任务 · '+time(h?.d?.workAt)+'</h4>'+tasks.map(p=>`<div class="op-item"><strong>${esc(stage(p))} · ${esc(p.model||p.tool)} ${esc(p.port||'')}</strong><span>${esc(owner(p))} · PID ${p.pid}</span>
        <small>${pids.includes(p)?'本卡进程':'同机进程'}${p.connector?' · '+esc(p.connector):''}${Number.isFinite(p.window?.kv)?' · KV '+fmt(p.window.kv,2)+' MB/s':''}</small></div>`).join('');
      if(!tasks.length)info+=note('当前没有匹配到卡进程或服务。');
      reason='仅显示本端轮询端口 200 ms 的读数。同机任务与服务的 KV 指标不能证明该端口正在传输 KV，也无法区分 AllReduce 和 AllToAll。';
    }
    const sum=k=>rates.length?rates.reduce((a,v)=>a+v[k],0):null,rx=sum('rx'),tx=sum('tx');
    caption=!connected?'端点离线或已移除':!rates.length?'暂无有效样本':isNfs?
      (rx||tx?`${esc(window.nexus.name(+s.a))} ${rx&&tx?'读写':rx?'读取':'写入'} ${peer?esc(window.nexus.name(peer.id)):esc(key)} 的共享盘`:'本轮没有 NFS 读写增量'):
      esc(window.nexus.name(+s.a))+' ↔ '+(isUb?esc(window.nexus.name(+s.b)):'Leaf '+s.leaf.split(',').map(t=>esc(t.slice(-5).toUpperCase())).join(' / '));
    const vals=rows.map(r=>value(r,s)),peak=Math.max(-1,...vals.filter(Number.isFinite));
    const cursor=rows.findIndex(r=>r.at>=stamp);
    return `<div class="op-header"><b>${title}</b><small>${time(isNfs?h?.at:h?.d?.bandwidth?.at)}</small><button aria-label="关闭链路透视" data-op="close">×</button></div>
      <div class="op-content scroll" style="--tone:${color}"><h3>${caption}</h3>
      <div class="op-rates">${[[isNfs?'读取':'接收',rx],[isNfs?'写入':'发送',tx]].map(([k,v])=>'<div>'+k+'<strong>'+(v>0&&v<.01?'&lt;0.01':fmt(v,2))+' <small>MB/s</small></strong></div>').join('')}</div>
      ${rows.length?'<div class="op-trend"><b>双向合计 · MB/s</b>'+(peak>=0?'<button data-seek="'+vals.indexOf(peak)+'">峰值 '+fmt(peak,2)+' ↗</button>':'')+'</div>'+chart(rows,vals,cursor<0?rows.length-1:cursor):''}
      ${info}${note(reason)}<div class="op-buttons">${h?chip(h.id):''}${peer?chip(peer.id):''}${isNfs?'<button data-section="storage">共享目录 ↗</button>':'<button data-section="business">业务拓扑 ↗</button>'}</div></div>`
 }
 return {badge,appFlow,inspector,chart,value};
}

