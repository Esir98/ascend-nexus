// Evaluate one frame at a time. Playback always uses the frame's clock.
function createDiagnostics({esc,owner,chip,clockText}){
 const fmt=(x,d=0)=>Number.isFinite(x)?x.toFixed(d):'—';
 const roles={kv_producer:'P',kv_consumer:'D'};
 const priority=p=>['PEER2PEER','CLOS','unset'].includes(p.priority)?p.priority:'unknown';
 const label=k=>({unset:'未显式设置',unknown:'未读取'})[k]||k;
 const time=t=>clockText(new Date(t));
 const counters={util:'NPU Util',aiCore:'AI Core',aiCube:'AI Cube'};
 const periods={latest:'最新',avg:'30 秒均值',peak:'30 秒峰值'};
 let counter='util',period='latest';
 const needsExtended=()=>counter!=='util';
 function handle(target){
   const button=target?.closest?.('button[data-dx-metric],button[data-dx-stat]');
   if(!button)return false;
   const {dxMetric,dxStat}=button.dataset;
   if(Object.hasOwn(counters,dxMetric))counter=dxMetric;
   else if(Object.hasOwn(periods,dxStat))period=dxStat;
   else return false;
   return true;
 }
 function compare(ps){
   const groups=new Map();
   for(const p of ps){
     if(!Object.hasOwn(roles,p.stage)||!p.model||!p.connector||p.connector==='-')continue;
     const key=p.model+' · '+p.connector;
     if(!groups.has(key))groups.set(key,{key,P:[],D:[]});
     groups.get(key)[roles[p.stage]].push(p);
   }
   return [...groups.values()].map(g=>{
     const both=g.P.length&&g.D.length;
     const keys=new Set([...g.P,...g.D].map(priority));
     const cross=(a,b)=>g.P.some(p=>priority(p)===a)&&g.D.some(p=>priority(p)===b);
     const explicit=cross('PEER2PEER','CLOS')||cross('CLOS','PEER2PEER');
     const partial=['CLOS','PEER2PEER'].some(v=>cross('unset',v)||cross(v,'unset'));
     const warn=explicit||partial;
     const status=!both?'缺少一侧':explicit?'P/D 通信配置不一致':partial?'显式设置有差异':keys.has('unknown')?'配置未读全':keys.has('unset')?'默认值待核实':'显式设置一致';
     const hint=!both?'等待同模型、同连接器的另一侧服务。':
       explicit?'同时发现 CLOS 和 PEER2PEER。先确认实际配对，再核对两端服务环境。':
       partial?'部分进程没有显式优先级，无法确定默认路径是否相同。':
       keys.has('unknown')?'部分进程的链路优先级无法读取或解析。':
       keys.has('unset')?'两端均未显式设置，镜像默认行为可能不同。':'启动配置相同，实际链路仍需通过通信观测确认。';
     return {...g,status,warn,hint};
   }).sort((a,b)=>Number(b.warn)-Number(a.warn));
 }
 function evaluate(hosts,at){
   const fresh=(t,ttl)=>at>0&&t>0&&at>=t&&at-t<=ttl;
   const rows=[],ps=[],findings=[];
   let compared=0,slow=0,queued=0,busy=0,high=0,live=0;
   for(const h of hosts){
     const ok=h.d&&fresh(h.at,5500), work=ok&&fresh(h.d.workAt,22000);
     const a=ok?h.d.analysis:null;
     const services=work?h.procs.filter(p=>p.role==='service').map(p=>({...p,id:h.id,at:h.d.workAt})):[];
     ps.push(...services);
     const limits=window.nexus.limits();
     const full=ok?h.cards.filter(c=>c.total>0&&c.used/c.total>=limits.memory/100).map(c=>c.id):[];
     const hot=a?.busy||[];
     const risks=work?a?.slow||[]:[];
     if(ok)live++;
     high+=full.length;busy+=hot.length;
     if(work)compared+=a?.compared||0;
     slow+=risks.length;
     const add=(type,title,proof,tip)=>findings.push({id:h.id,type,title,proof,tip});
     for(const s of risks){
       const task=h.procs.find(p=>p.cards?.includes(s.id));
       add('slow','NPU '+s.id+' 存在慢卡风险',s.secs+' 秒内平均利用率 '+s.avg+'%，同组参照 '+s.peers+'%。'+s.hits+' / '+s.samples+' 次明显落后'+(task?' · '+owner(task):''),
         '先检查分片负载和同步等待，再对照单卡健康和温度。利用率差异不能单独证明硬件故障。');
     }
     for(const p of services){
       const m=p.metrics||{}, w=p.window||{}, q=a?.queues?.find(q=>q.pid===p.pid);
       const name=owner(p)+' · '+(p.model||'服务')+' · '+(p.port||'PID '+p.pid);
       if(w.failures>0)add('kv','KV 传输失败',name+'，'+fmt(w.secs,1)+' 秒内新增 '+w.failures+' 次失败。','核对 P/D 服务日志、连接器与两端链路优先级。');
       if(!q)continue;
       queued++;
       const kv=m.kv_cache_usage_perc>=limits.kv/100;
       const util=hot.length&&hot.length===h.cards.length;
       const head=kv?'KV 缓存压力':util?'整机计算高负载':full.length?'显存余量偏低':'调度或下游等待';
       const detail=['等待 '+m.num_requests_waiting,'运行 '+fmt(m.num_requests_running),'KV '+(Number.isFinite(m.kv_cache_usage_perc)?fmt(m.kv_cache_usage_perc*100)+'%':'—'),'TTFT '+fmt(w.ttft)+' ms','TPOT '+fmt(w.tpot,1)+' ms'];
       add('queue','连续排队 · '+head,name+'，'+q.secs+' 秒内 '+q.n+' 次采样均有排队。'+detail.join(' · '),
         kv?'检查长上下文占比和并发数，确认 KV 块是否不足。':util?'对照同机任务和吞吐变化，确认算力是否饱和。':full.length?'核对当前实例占卡与预留显存，高占用也可能来自静态分配。':'对照输入长度、调度限制及下游 Decode 吞吐。');
     }
     rows.push({h,a,ok,risks,hot,full,services});
   }
   const pd=compare(ps),diff=pd.filter(g=>g.warn).length;
   return {at,rows,ps,pd,diff,findings,live,busy,high,slow,queued,compared,count:findings.length+diff};
 }
 function notice(r){
   return r.diff?`<button class="dx-jump" data-section="diagnostics">${icon('warn')} ${r.diff} 组 P/D 链路优先级设置有差异　查看诊断 ↗</button>`:'';
 }
 function side(k,items){
    const lines=new Map();
    for(const p of items){
       const key=[p.id,owner(p),priority(p)].join('|');
       if(!lines.has(key))lines.set(key,{p,ports:[]});
       lines.get(key).ports.push(p.port||'PID '+p.pid);
    }
    return `<div class="dx-side"><b>${k==='P'?'Prefill':'Decode'}</b>${[...lines.values()].map(({p,ports})=>
      `<div>${chip(p.id)} <em>${label(priority(p))}</em><small>${esc(owner(p))} · ${time(p.at)}<br>${esc(ports.join(' / '))}</small></div>`).join('')||'<small>暂无匹配实例</small>'}</div>`;
 }
 function tabs(label,attr,choices,selected){
    return `<div class="dx-tabs" role="group" aria-label="${label}">${Object.entries(choices).map(([key,text])=>
      `<button type="button" data-dx-${attr}="${key}" aria-pressed="${key===selected}">${text}</button>`).join('')}</div>`;
 }
 const valid=v=>Number.isFinite(v)&&v>=0&&v<=100;
 const percent=v=>valid(v)?(v>0?Math.max(.1,Math.round(v*10)/10):0)+'%':'—';
 function heatmap(rows){
    const extra=needsExtended(),name=counters[counter];
    let readable=0,missing=0;
    const table=rows.map(({h,a,ok,risks,hot,full})=>{
       let count=0;
       const heat=(ok?h.cards:[]).map(c=>{
         const latest=c[counter];
         const stats=extra?a?.[counter]?.[c.id]:a?.spans?.[c.id]||a;
         const avg=extra?stats?.avg:a?.avg?.[c.id],peak=extra?stats?.peak:a?.peak?.[c.id];
         const v=period==='latest'?latest:period==='avg'?avg:peak;
         if(valid(v))count++;else missing++;
         const level=extra||!valid(v)?'':risks.some(s=>s.id===c.id)?'lag':hot.includes(c.id)?'hot':'';
         const bg=valid(v)?'rgba(41,157,253,'+(.07+v*.006)+')':'transparent';
         const span=stats?.samples>0&&Number.isFinite(stats.secs)?stats.samples+' 次采样 · 跨度 '+stats.secs+' 秒':'无窗口记录';
         const tip=['NPU '+c.id,name,'最新 '+percent(latest),'均值 '+percent(avg),'采样峰值 '+percent(peak),span,
            '显存 '+percent(c.used*100/c.total)].join(' · ');
         return `<span class="${level}" style="--heat:${bg}" title="${tip}"><small>${c.id}</small>${percent(v)}</span>`;
       }).join('');
       if(count)readable++;
       const notes=!ok||!h.cards.length?'无有效样本':!count?'暂无读数':extra||count<h.cards.length?count+' / '+h.cards.length+' 卡':
         !a?'等待采样':risks.length?'关注卡 '+risks.map(s=>s.id).join('、'):
         hot.length?'高负载 '+hot.length+' 卡':full.length?'高显存 '+full.length+' 卡':a.secs<20?'积累样本':a.compared?'已比对 '+a.compared+' 卡':'无可比组';
       return `<div class="dx-row">${chip(h.id)}<div class="dx-heat">${heat||'—'}</div><span class="${!extra&&risks.length?'dx-flag':''}">${notes}</span></div>`;
    }).join('');
    const notice=missing?(extra?name+' 尚未采集或驱动未提供，缺失读数显示 —。':'本帧缺少'+periods[period]+'记录，缺失读数显示 —。'):'';
    return `<header><h2>${icon('activity')}卡利用率热图</h2><small>${readable} / ${rows.length} 台可读</small></header>
      <div class="dx-controls">${tabs('利用率指标','metric',counters,counter)}${tabs('采样窗口','stat',periods,period)}</div>
      <div class="dx-legend"><span>小号数字为卡号</span>${extra?'慢卡与高负载仅按 NPU Util 判断':'<i></i>持续高负载 <i></i>慢卡风险'}</div>
      ${notice?'<div class="dx-missing">'+notice+'</div>':''}
      ${table}`;
 }
 function view(r){
    const limits=window.nexus.limits();
    const tile=(title,value,sub,highlight)=>`<div class="dx-tile ${highlight?'dx-warn':''}"><b>${title}</b><strong>${value}</strong><small>${sub}</small></div>`;
    const matches=r.pd.map(g=>`<article class="dx-pair ${g.warn?'dx-warn':''}"><header><strong>${esc(g.key)}</strong><b>${g.status}</b></header>
      <div class="dx-sides">${side('P',g.P)}${side('D',g.D)}</div><p>${g.hint}</p></article>`).join('');
    const info=r.findings.map(f=>`<article class="dx-issue dx-warn"><header>${chip(f.id)}<b>${esc(f.title)}</b></header><p>${esc(f.proof)}</p><small>${esc(f.tip)}</small></article>`).join('');
    const measured=r.ps.filter(p=>Number.isFinite(p.metrics?.num_requests_waiting)).length;
    const missing=r.ps.filter(p=>Object.hasOwn(roles,p.stage)&&(!p.model||!p.connector||p.connector==='-')).length;
    const readable=r.live>0;
    return `<section class="r-body scroll dx-page">
      <div class="dx-tiles">
       ${tile('慢卡风险',r.compared?r.slow:'—',r.compared+' 张卡满足同组比对条件',r.slow)}
       ${tile('连续排队',measured?r.queued:'—',measured+' / '+r.ps.length+' 个实例可读队列',r.queued)}
       ${tile('算力 / 显存',readable?r.busy+' / '+r.high:'—','高负载卡 / 高显存卡',false)}
       ${tile('P/D 配置差异',r.pd.some(g=>g.P.length&&g.D.length)?r.diff:'—',r.pd.length+' 组模型与连接器',r.diff)}
      </div>
      <div class="dx-grid">
       <div class="panel dx-block">
        ${heatmap(r.rows)}
        <p>最新值取自当前帧。均值和峰值取近 30 秒内的连续有效样本，短时峰值可能漏采。悬停查看样本数和时长。</p>
        <p>慢卡按 NPU Util 判断。至少 3 张独占卡由同父进程、同容器和同类进程使用才比较。连续 ≥20 秒且 ≥10 次采样中，至少 80% 的样本满足同组其余卡中位数 ≥${limits.peer}%、该卡 ≤中位数一半，才提示风险。</p>
       </div>
       <div class="dx-column">
        <div class="panel dx-block">
          <header><h2>${icon('gauge')}性能瓶颈分析</h2><small>采样线索</small></header>
          ${info||`<div class="dx-none">${!readable?'暂无有效采样':!measured?'暂无可读排队指标':'已读样本未发现持续排队或慢卡风险'}</div>`}
          <p>连续 3 次服务采样且跨度 ≥18 秒才提示排队。结合 KV 占用 ≥${limits.kv}%、整机计算负载和显存余量分析。单独出现高负载或高显存仅作提示。</p>
          <p>高负载为 ≥20 秒、≥10 次采样均值 ≥${limits.busy}%。高显存为当前使用率 ≥${limits.memory}%。KV 失败按服务计数增量判断。</p>
        </div>
        <div class="panel dx-block">
          <header><h2>${icon('network')}P/D 通信配置</h2><button class="link" data-section="business">业务拓扑 ↗</button></header>
          ${matches||'<div class="dx-none">暂无可比对的 P/D 配置</div>'}
          <p>${missing?missing+' 个实例缺少模型或连接器。':''}按模型名和连接器分组，未确认实际配对。读取服务进程的 ASCEND_GLOBAL_RESOURCE_CONFIG。计划走 UB 时核对 P、D 两端是否都设置了 PEER2PEER。</p>
        </div>
       </div>
      </div>
    </section>`;
 }
 return {evaluate,view,notice,handle,needsExtended};
}
