// Only typed inventory fields cross the loopback API. Windows prompts for credentials.
(()=>{
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const defaults={busy:90,memory:95,peer:60,kv:90};
 const empty=()=>({format:1,name:'',nodes:[],pairs:[],assets:[],positions:{},limits:{...defaults}});
 let ctx={key:0,rev:-1,rows:[],list:[]},nodes=new Map(),live=[],welcomed=false;
 const ui=window.nexus={
   accept(c){
     this.changed=false;
     if(!c||Array.isArray(c))return false;
     if(c.rev===ctx.rev&&c.key===ctx.key&&ctx.rows.length===c.rows.length&&ctx.rows.every((r,i)=>r.id===c.rows[i].id&&r.group===c.rows[i].group&&r.known===c.rows[i].known&&r.conflict===c.rows[i].conflict))return false;
     ctx=c;nodes=new Map((c.cluster?.nodes||[]).map(n=>[n.id,n]));this.changed=true;return true;
   },
   version:()=>ctx.rev,cluster:()=>ctx.cluster,rows:()=>ctx.rows,node:id=>nodes.get(+id),
   name:id=>nodes.get(+id)?.name||'Server '+id,address:id=>nodes.get(+id)?.host||'—',
   limits:()=>ctx.cluster?.limits||defaults,
   controls:()=>`<button class="real-btn" id="nx-cluster" title="切换或创建集群">${icon('servers')}<span>${esc(ctx.cluster.name)}</span> ⌄</button><button class="real-btn" id="nx-layout">编辑布局</button><button class="real-btn" id="nx-share">局域网共享</button>`,
   bind(main,hosts,groups,stores,busy){
     live=hosts;
     const button=main.querySelector('#nx-cluster'),layout=main.querySelector('#nx-layout');
     if(button)button.onclick=()=>open('devices');
     if(layout)layout.onclick=()=>open('layout');
     if(!welcomed&&!busy&&ctx.rev>=0&&!ctx.key){welcomed=true;open('devices')}
   }
 };
 const msg={busy:'正在处理其他操作，请稍后再试',local:'本机存储或凭据操作失败',legacy:'兼容清单仅支持原网段和 A、B 组。其他设备请新建集群。',invalid_profile:'请检查地址、端口、凭据组、名称、配对和阈值。',inventory:'清单有误或设备已被移除',hostkey:'指纹不匹配或已有主机密钥记录，未更改信任',ssh:'SSH 连接失败',timeout:'设备连接超时',stale:'集群已更新，关闭后请重新打开',cancelled:'已取消凭据录入',limit:'本机最多保存 32 个集群'};
 const button=(id,label,kind='')=>`<button type="button" data-do="${id}" class="${kind}">${label}</button>`;
 const field=(name,label,value,attr='')=>`<label>${label}<input id="nx-${name}" value="${esc(value)}" autocomplete="off" ${attr}></label>`;
 const ip=s=>/^(\d{1,3}\.){3}\d{1,3}$/.test(s)&&s.split('.').every(x=>+x<=255&&String(+x)===x);
 const groupOK=s=>typeof s==='string'&&/^[\p{L}\p{N}_.-]+$/u.test(s);
 function portable(p){
   const {name,nodes,pairs,assets,positions,limits}=p;
   return {format:1,name,nodes:nodes.map(({id,name,host,port,group,rack,color})=>({id,name,host,port,group,rack,color})),pairs,
     assets:assets.map(({name,kind,members,host})=>({name,kind,members,host})),
     positions:Object.fromEntries(Object.entries(positions).filter(([key])=>/^[sa]\d+$/.test(key)||/^n[\d.]+$/.test(key))),
     limits:{busy:limits.busy,peer:limits.peer,kv:limits.kv,memory:limits.memory}};
 }
 function unpack(s){
    const p=JSON.parse(s);
    if(p?.format!==1||typeof p.name!=='string'||!Array.isArray(p.nodes)||p.nodes.length>254)throw Error('格式错误');
    const only=(obj,keys)=>{if(!obj||Object.keys(obj).some(k=>!keys.includes(k)))throw Error('存在未支持字段')};
    only(p,Object.keys(empty()));
    only(p.limits||{},Object.keys(defaults));
    for(const n of p.nodes){
      only(n,['id','name','host','port','group','rack','color']);
      if(typeof n.group!=="string"||!ip(n.host)||!Number.isInteger(n.id)||!Number.isInteger(n.port)||!groupOK(n.group))throw Error('节点无效');
    }
    for(const a of p.assets||[])only(a,['name','kind','host','members']);
    const draft={...empty(),...p,limits:{...defaults,...p.limits}};
    const clean=portable(draft);
    if(clean.pairs.some(x=>!Array.isArray(x)||x.length!==2||!x.every(Number.isInteger))||
      clean.assets.some(a=>!Array.isArray(a.members)||!a.members.every(Number.isInteger))||
      Object.values(clean.positions).some(a=>!Array.isArray(a)||a.length!==2||!a.every(v=>Number.isFinite(v)&&v>=0&&v<=100))||
      clean.nodes.some(n=>n.color&&!/^#[0-9a-f]{6}$/i.test(n.color)))throw Error('布局无效');
    return clean;
 }
 async function open(tab){
   if(document.querySelector('#manage'))return;
   const el=document.createElement('dialog');el.id='manage';el.setAttribute('aria-label','集群中心');document.body.append(el);
   let draft=structuredClone(ctx.cluster||empty()),creating=!ctx.key,version=ctx.rev,key=ctx.key;
   let dirty=false,sending=false,selected=new Set(),pending='',showAdd=creating;
   const find=id=>el.querySelector('#nx-'+id),val=id=>find(id)?.value.trim()||'';
   const legacy=()=>ctx.legacy&&!creating;
   const warn=(s,good=false)=>{const note=find('status');if(note){note.textContent=s;note.className=good?'good':'bad'}};
   const allowDiscard=()=>!dirty||confirm('放弃未保存的修改？');
   const request=async(op,data={})=>{
      const r=await fetch('/api/profile',{method:'POST',headers:{'X-Nexus-Scan':'1','Content-Type':'application/json'},body:JSON.stringify({op,rev:version,key,...data})});
      const c=await r.json();if(!r.ok)throw Error(msg[c.error]||'请求失败');
      version=c.rev;key=c.key;return c;
   };
   function adopt(c){
      ui.accept(c);draft=structuredClone(c.cluster);creating=false;dirty=false;showAdd=false;selected.clear();
      window.inventoryChanged(c);
   }
   function devices(){
     return `<div class="nx-line">${field('name','集群名称',draft.name,'placeholder="例如，推理实验室" maxlength="32"')}${button('add','＋ 批量添加') }${button('import','导入 CSV / .nexus')}<input type="file" id="nx-file" hidden accept=".csv,.nexus,.json"></div>
     ${showAdd?`<div class="nx-import">
      <div class="nx-line">${field('port','默认 SSH 端口','22','type="number" min="1" max="65535" '+(legacy()?'disabled':''))}
        ${field('group','凭据组',legacy()?'A':'default','maxlength="24"')}${button('append','加入清单','primary')}</div>
      <textarea id="nx-input" spellcheck="false" placeholder="${legacy()?'设备尾号或完整 IP，一行一台':'192.0.2.11&#10;198.51.100.11,2222,team,Decode-01,Rack-B'}">${esc(pending)}</textarea>
      <p>${legacy()?'兼容模式 · '+ctx.prefix.join('.')+'.x · A / B 组。跨网段使用「新建集群」。':'每行一个 IPv4，或 CSV 五列　host,port,group,name,rack。不要粘贴账号密码。'}</p>
     </div>`:''}
     <div class="nx-heading"><b>设备清单 · ${draft.nodes.length}</b><small>修改后点击保存</small></div>
     <div class="nx-list"><table><thead><tr><th>编号</th><th>地址</th><th>端口</th><th>凭据组</th><th>名称</th><th>机柜</th><th></th></tr></thead><tbody>
     ${draft.nodes.map((n,i)=>`<tr><td>${esc(n.id)}</td>${['host','port','group','name','rack'].map(k=>`<td><input data-i="${i}" data-field="${k}" aria-label="${k}" value="${esc(n[k])}" ${legacy()&&['host','port'].includes(k)?'readonly':''} placeholder="${k==='name'?'Server '+n.id:'—'}"></td>`).join('')}<td>${button('remove:'+i,'移除','remove')}</td></tr>`).join('')}
     </tbody></table></div>${!draft.nodes.length?'<div class="nx-empty">添加设备后，程序会自动识别卡、业务、交换机邻居与共享盘。</div>':''}`;
   }
   function access(){
     const pending=draft.nodes.filter(n=>!ctx.rows.find(r=>r.id===n.id)?.known);
     return `<div class="nx-heading"><b>1　Windows 凭据</b><small>凭据仅供当前 Windows 用户使用</small></div>
     ${legacy()?'<p>兼容模式沿用原分组凭据。原凭据与清单更新方式保持不变。</p>':
     [...new Set(draft.nodes.map(n=>n.group))].map(g=>`<div class="nx-cred"><b>${esc(g)}</b><span>${draft.nodes.filter(n=>n.group===g).length} 台</span>${button('cred:'+g,'录入或更新凭据')}</div>`).join('')}
     <div class="nx-heading"><b>2　验证 SSH 主机身份</b><small>${draft.nodes.length-pending.length} / ${draft.nodes.length} 已核验</small></div>
     <p>从可信控制台或管理员获取 ED25519 指纹。未核验设备不会尝试登录。已有冲突需管理员核查。</p>
     <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>
     ${pending.length?`<textarea id="nx-batch" placeholder="批量粘贴，每行 IP:端口 SHA256:指纹"></textarea>${button('fill','填入下方待核验设备')}
      <div class="nx-pins">${pending.map(n=>`<div><label>${esc(n.host)}:${n.port}</label><input placeholder="SHA256:…" spellcheck="false" data-pin="${n.id}" id="nx-pin${n.id}"></div>`).join('')}</div>
      ${button('verify','核验已填写的指纹','primary')}`:'<div class="nx-empty">清单内设备已绑定 ED25519 主机公钥。</div>'}`;
   }
   function topology(){
     const options=draft.nodes.map(n=>`<option value="${n.id}">${esc(n.name||'Server '+n.id)} · ${esc(n.host)}</option>`).join('');
     const desc=id=>esc(draft.nodes.find(n=>n.id===id)?.name||'Server '+id);
     return `<div class="nx-line"><b>UB 直连</b><select id="nx-p">${options}</select><select id="nx-q">${options}</select>${button('pair','确认配对')}</div>
      <div class="nx-tags">${draft.pairs.map(([a,b],i)=>button('unpair:'+i,desc(a)+' ↔ '+desc(b)+'　×')).join('')}</div>
      <p>拖动节点，空白处框选 Server，也可逐个点选。已选 <b id="nx-count">0</b> 台。手工连线不产生流量。</p>
      <div id="nx-scene"><div id="nx-canvas"></div></div>
      <div class="nx-line">${field('rack','所选机柜','','placeholder="Rack A"')}${field('tint','颜色','#559eff','type="color"')}${button('rack','应用分组') }${button('reset','自动排列')}</div>
      <div class="nx-line"><label>外部设备<select id="nx-kind"><option value="switch">交换机</option><option value="nas">NAS</option></select></label>${field('asset','显示名称','') }${field('assetip','地址（可选）','','placeholder="IPv4"')}${button('asset','连接所选')}</div>
      <div class="nx-tags">${draft.assets.map((a,i)=>button('drop:'+i,esc(a.name)+' · '+a.members.length+' 台　×')).join('')}</div>`;
   }
   function settings(){
     return `<div class="nx-heading"><b>诊断阈值</b><small>1–100%</small></div><div class="nx-settings">${Object.entries({busy:'计算高负载',memory:'显存占用',peer:'慢卡参照下限',kv:'KV 缓存压力'}).map(([k,v])=>field(k,v+' (%)',draft.limits[k],'type="number" min="1" max="100"')).join('')}</div>
      <p>慢卡风险至少比较 3 张同组卡，观察 20 秒以上。低于参照下限的样本不计作落后。</p>${button('defaults','恢复默认阈值')}
      <div class="nx-heading"><b>分享集群</b></div><p>导出文件包含地址、凭据组名称、端口、分组、手工拓扑、布局及阈值。请只发给获准访问设备清单的同事。凭据、主机信任、实时采样和历史记录不会导出。</p>${button('export','导出 .nexus','primary')} ${button('anonymous','导出脱敏模板')}<p>脱敏模板重编号并替换地址、端口、名称与分组，保留配对关系、节点数量和阈值。</p>`;
   }
   function render(){
      const active=ctx.list||[];
      el.innerHTML=`<header><div><small>ASCEND NEXUS　/　1.0</small><h2>${creating?'创建监控集群':'集群中心'}</h2></div>
         ${active.length?`<select id="nx-select" aria-label="当前集群"><option disabled ${creating?'selected':''}>选择集群</option>${active.map(c=>`<option value="${c.key}" ${!creating&&c.key===key?'selected':''}>${esc(c.name)}</option>`).join('')}</select>`:''}
         ${!creating?button('new','＋ 新建集群'):''}${button('close','×','close')}</header>
       <div class="nx-nav">${Object.entries({devices:'设备清单',access:'连接与核验',layout:'拓扑布局',settings:'阈值与分享'}).map(([k,v])=>button('tab:'+k,v,k===tab?'on':'')).join('')}</div>
       <section>${({devices,access,layout:topology,settings})[tab]()}</section>
       <footer><div id="nx-status" role="status">${creating?'先保存清单，再录入凭据并核验指纹。':'保存后将重新采集当前集群，回放记录会重置。'}</div>
       ${creating?button('demo','先体验演示'):''}${tab==='access'?button('done','进入大屏','primary'):button('save',creating?'保存并配置连接':'保存更改','primary')}</footer>`;
      if(tab==='layout')editor();
   }


   function editor(){
     const hosts=draft.nodes.map(n=>{
       const h=!creating&&live.find(h=>h.id===n.id&&h.meta?.host===n.host);
       return {...(h||{leaves:[],mounts:[]}),meta:n,id:n.id,mate:null,verified:false};
     });
     const units=[],seen=new Set(),stores=[];
     for(const h of hosts){
       if(!seen.has(h)){
          const pair=draft.pairs.find(pair=>pair.includes(h.id));
          const other=hosts.find(k=>k!==h&&k.id===pair?.find(id=>id!==h.id));
          if(other){other.mate=h.id;h.mate=other.id;other.verified=h.verified=true;seen.add(other)}
          units.push(other?[h,other]:[h]);
       }
       for(const m of h.mounts){
          let s=stores.find(s=>s.server===m.server);
          if(!s)stores.push(s={server:m.server,source:hosts.find(w=>w.meta.host===m.server),records:[]});
          s.records.push({id:h.id});
       }
     }
     const plan=roomPlan(hosts,units,stores,draft);
     const stage=find('canvas');
     stage.style.height=Math.max(300,plan.rows*96)+'px';
     const draw=()=>{
       stage.innerHTML=`<svg width="100%" height="100%">${plan.edges.map(({a,b,kind})=>`<line x1="${a.x}%" x2="${b.x}%" y1="${a.y}%" y2="${b.y}%" stroke="${kind==='ub'?'#4aadff':kind==='eth'?'#21cdb0':'#ad84ff'}" stroke-width="2" ${kind==='manual'?'stroke-dasharray="5 6"':''}/>`).join('')}</svg>`+plan.nodes.map((n,i)=>`<div data-node="${i}" class="${selected.has(n.h?.id)?'chosen':''}" style="top:${n.y}%;left:${n.x}%;--tint:${n.h?.meta.color||'#78baff'}">${icon(n.h?'servers':'network')}${esc(n.label)}<small>${esc(n.h?.meta.rack||n.kind)}</small></div>`).join('');
       find('count').textContent=selected.size;
     };
     draw();
     let drag,frame;
     function point(e){const b=stage.getBoundingClientRect();return [(e.clientX-b.left)/b.width*100,(e.clientY-b.top)/b.height*100]}
     stage.onpointerdown=e=>{
       const item=e.target.closest('[data-node]');
       drag={node:item&&plan.nodes[+item.dataset.node],start:point(e)};
       stage.setPointerCapture(e.pointerId);
     };
     stage.onpointermove=e=>{
       if(!drag)return;
       const [x,y]=point(e),[a,b]=drag.start;
       if(Math.abs(x-a)+Math.abs(y-b)<1&&!drag.moved)return;
       drag.moved=true;
       if(drag.node){
          const n=drag.node;n.x=Math.max(7,Math.min(93,x));n.y=Math.max(4,Math.min(96,y));
          draft.positions[n.key]=[+n.x.toFixed(3),+n.y.toFixed(3)];dirty=true;
          if(!frame)frame=requestAnimationFrame(()=>{frame=null;draw()});
       }else{
          let box=stage.querySelector('i.nx-box');
          if(!box){box=document.createElement('i');box.className='nx-box';stage.append(box)}
          box.style.cssText=`left:${Math.min(a,x)}%;top:${Math.min(b,y)}%;width:${Math.abs(x-a)}%;height:${Math.abs(y-b)}%`;
       }
     };
     stage.onpointerup=e=>{
        if(!drag)return;
        if(!drag.node){
          const [x,y]=point(e),[a,b]=drag.start;selected.clear();
          for(const n of plan.nodes)if(n.h&&(n.x-x)*(n.x-a)<=0&&(n.y-y)*(n.y-b)<=0)selected.add(n.h.id);
        }else if(!drag.moved&&drag.node.h){
          const id=drag.node.h.id;if(selected.has(id))selected.delete(id);else selected.add(id);
        }
        drag=null;draw();
     };
     stage.onpointercancel=()=>{drag=null;draw()};
   }
   function append(){
      const lines=val('input').replace(/^\uFEFF/,'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
      if(!lines.length)throw Error('请先填写设备地址');
      const list=draft.nodes.slice(),used=new Set(list.map(n=>n.id));
      for(const [i,line] of lines.entries()){
        if(i===0&&/^host[,，\t]/i.test(line))continue;
        const cols=line.split(/[,，\t]/).map(x=>x.trim());
        let [host,p,g,name='',rack='']=cols;
        const port=+(p||val('port')),group=g||val('group');
        if(legacy()&&/^(npu-?|\.)?\d+$/i.test(host))host=ctx.prefix.join('.')+'.'+host.match(/\d+$/)[0];
        if(!ip(host)||!Number.isInteger(port)||port<1||port>65535||!groupOK(group)||cols.length>5)
          throw Error('第 '+(i+1)+' 行无效，请检查 IPv4、端口和凭据组。');
        let id=+host.split('.').pop();
        if(legacy()&&(host!==ctx.prefix.join('.')+'.'+id||!['A','B'].includes(group)||port!==22||!id||id>254))throw Error(msg.legacy);
        if(list.some(n=>n.host===host&&n.port===port))throw Error('第 '+(i+1)+' 行地址与端口重复');
        if(!id||id>254||used.has(id)){id=1;while(used.has(id))id++}
        if(id>=255)throw Error('每个集群最多 254 台');
        used.add(id);list.push({host,port,group,name,rack,id,color:''});
      }
      draft.nodes=list;pending='';dirty=true;showAdd=false;render();warn('已加入草稿，请确认清单后保存。',true);
   }
   const saved=()=>{if(dirty||creating)throw Error('请先保存集群和设备清单')};
   async function perform(action){
      const [op,arg]=action.split(':');
      if(op==='tab'){
         if(arg==='access')saved();tab=arg;render();return;
      }
      if(op==='close'||op==='demo'){if(allowDiscard()){el.close();if(op==='demo')$('#demo-toggle').click()}return}
      if(op==='new'){
        if(!allowDiscard())return;
        draft=empty();pending='';showAdd=creating=true;dirty=false;selected.clear();tab='devices';render();return;
      }
      if(op==='switch'){
        if(!allowDiscard()){render();return}
        if(+arg!==key)adopt(await request('switch',{key:+arg}));
        else if(+arg===key&&creating){draft=structuredClone(ctx.cluster);creating=showAdd=dirty=false;pending=''}
        tab='devices';render();return;
      }
      if(op==='add'){showAdd=!showAdd;render();find('input')?.focus();return}
      if(op==='append'){append();return}
      if(op==='import'){find('file').click();return}
      if(op==='remove'){
         const [n]=draft.nodes.splice(+arg,1);draft.pairs=draft.pairs.filter(p=>!p.includes(n.id));
         for(const a of draft.assets)a.members=a.members.filter(id=>id!==n.id);
         delete draft.positions['s'+n.id];selected.delete(n.id);
      }
      if(op==='pair'){
        const a=+val('p'),b=+val('q');
        if(!a||!b||a===b||draft.pairs.flat().some(id=>id===a||id===b))throw Error('请选两台不同且尚未确认其他配对的设备。');
        draft.pairs.push([a,b]);
      }
      if(op==='unpair')draft.pairs.splice(+arg,1);
      if(op==='asset'){
         if(!val('asset')||val('assetip')&&!ip(val('assetip')))throw Error('请填写名称，地址需为有效 IPv4');
         draft.assets.push({name:val('asset'),kind:val('kind'),host:val('assetip'),members:[...selected]});
      }
      if(op==='drop'){draft.assets.splice(+arg,1);for(const k in draft.positions)if(/^a\d+$/.test(k))delete draft.positions[k]}
      if(op==='rack'){
        if(!selected.size)throw Error('请先点击或框选设备');
        for(const n of draft.nodes)if(selected.has(n.id)){n.rack=val('rack');n.color=val('tint')}
      }
      if(op==='reset')draft.positions={};
      if(op==='defaults')draft.limits={...defaults};
      if(op==='export'||op==='anonymous'){
         saved();const a=document.createElement('a'),out=portable(draft);
         if(op==='anonymous'){
           out.name='Template';
           const ids=new Map(out.nodes.map((n,i)=>[n.id,i+1])),alias=(map,k)=>map.has(k)?map.get(k):(map.set(k,map.size+1),map.size);
           const groups=new Map(),racks=new Map();
           out.nodes=out.nodes.map((n,i)=>({id:i+1,host:'192.0.2.'+(i+1),port:22,group:'group-'+alias(groups,n.group),name:'Server '+(i+1),rack:n.rack?'Rack '+alias(racks,n.rack):'',color:''}));
           out.assets=out.assets.map((a,i)=>({name:'Asset '+(i+1),kind:a.kind,host:'',members:a.members.map(id=>ids.get(id))}));
           out.pairs=out.pairs.map(p=>p.map(id=>ids.get(id)));
           out.positions=Object.fromEntries(Object.entries(out.positions).filter(([k])=>/^s\d+$/.test(k)&&ids.has(+k.slice(1))||/^a\d+$/.test(k)).map(([k,v])=>[k[0]==='s'?'s'+ids.get(+k.slice(1)):k,v]));
         }
         a.href=URL.createObjectURL(new Blob([JSON.stringify(out,null,2)],{type:'application/json'}));
         a.download=out.name.replace(/[\\/:*?"<>|]/g,'-')+'.nexus';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);return;
      }
      if(op==='save'){
         if(tab==='devices'&&val('input'))append();
         if(!draft.name)throw Error('请填写集群名称');
         if(creating&&!draft.nodes.length)throw Error('请填写设备地址或导入清单');
         if(!creating&&!dirty){el.close();return}
         if(!creating&&ctx.cluster.nodes.some(n=>!draft.nodes.some(m=>n.host===m.host&&n.port===m.port))&&!confirm('保存后将从本机监控清单移除缺少的地址，确认继续？'))return;
         const conn=creating||draft.nodes.some(n=>!ctx.cluster.nodes.some(m=>m.host===n.host&&m.port===n.port&&m.group===n.group));
         adopt(await request(creating?'new':'save',{cluster:draft}));
         if(conn){tab='access';render();warn('清单已保存。请配置凭据并核验主机指纹。',true)}else el.close();
         return;
      }
      if(op==='cred'){
         saved();warn('请完成 Windows 凭据窗口中的输入。',true);
         adopt(await request('credential',{group:arg}));warn('已保存该组的 Windows 凭据。',true);return;
      }
      if(op==='fill'){
         for(const line of val('batch').split(/\r?\n/)){
           const [address,pin]=line.trim().split(/\s+/);
           const matches=draft.nodes.filter(n=>address===n.host||address===n.host+':'+n.port);
           if(matches.length!==1||!pin||!find('pin'+matches[0].id))throw Error('请检查地址、端口以及待核验状态。');
           find('pin'+matches[0].id).value=pin;
         }return;
      }
      if(op==='verify'){
         saved();
         const list=[...el.querySelectorAll('[data-pin]')].filter(x=>x.value.trim());
         if(!list.length)throw Error('请填入可信主机指纹');
         const failed=[];
         for(const input of list){
           const id=+input.dataset.pin;
           const digest=input.value.trim().replace(/^SHA256:/,'').replace(/\+/g,'-').replace(/\//g,'_').replace(/=$/,'');
           warn('正在核验 '+ui.address(id),true);
           try{adopt(await request('trust',{id,digest}))}catch(e){failed.push(ui.address(id)+' '+e.message)}
         }
         render();warn(failed.join(' · ')||'主机身份已核验，正在采集。',!failed.length);return;
      }
      if(op==='done'){el.close();$('#scan')?.click();return}
      dirty=true;render();
   }
   el.oninput=e=>{
     const t=e.target,k=t.id.slice(3);
     if(k==='name'){draft.name=t.value.trim();dirty=true}
     if(k==='input')pending=t.value;
     if(Object.hasOwn(defaults,k)){draft.limits[k]=+t.value;dirty=true}
     if(t.dataset.field){
        const n=draft.nodes[+t.dataset.i],field=t.dataset.field;
        n[field]=field==='port'?+t.value:t.value.trim();dirty=true;
        if(field==='host'||field==='port')draft.pairs=draft.pairs.filter(p=>!p.includes(n.id));
     }
   };
   async function run(op){
     if(sending)return;sending=true;el.setAttribute('aria-busy','true');
     try{await perform(op)}catch(e){warn(e.message)}
     finally{sending=false;el.removeAttribute('aria-busy')}
   }
   el.onchange=async e=>{
      if(e.target===find('select'))return run('switch:'+val('select'));
      if(e.target!==find('file'))return;
      const file=e.target.files[0];if(!file)return;
      if(file.size>196608){warn('文件超过 192 KiB');return}
      const s=await file.text();
      if(/\.csv$/i.test(file.name)){pending=s;showAdd=true;render();warn('请预览 CSV 后加入清单。',true);return}
      if(!allowDiscard())return;
      try{draft=unpack(s);creating=dirty=true;showAdd=false;pending='';selected.clear();render();warn('导入预览 · 将创建独立集群。请核对全部地址和配对再保存。',true)}
      catch{warn('文件格式无效。仅接受 .nexus 配置或 CSV，不接受凭据和采集快照。')}
   };
   el.onclick=e=>{const b=e.target.closest('[data-do]');if(b)run(b.dataset.do)};
   el.oncancel=e=>{if(sending||!allowDiscard())e.preventDefault()};
   el.onclose=()=>el.remove();render();el.showModal();
 }
 window.manageDevices=()=>open('devices');
})();

