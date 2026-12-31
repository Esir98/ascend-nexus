// This dialog is only bundled into the local operator page.
(() => {
  const feed=window.nexusFeed;
  if(!feed.active)return;
  const dialog=document.createElement('dialog');
  dialog.id='nx-lan';
  dialog.setAttribute('aria-labelledby','lan-title');
  document.body.append(dialog);
  let until=0, serial=0, pending=false, vaultError=false, shown='';
  const errors={vault:'无法保存或删除永久共享凭据。请检查 Windows 凭据管理器后重试。',active:'已有共享，请先关闭原链接。',date:'日期计算失败，请检查本机时钟。',adapters:'当前网卡不可用。请检查内网连接后重试。',bind:'端口 38648 不可用，请检查是否已被占用。',busy:'请等待首轮采集完成。',empty:'当前集群还没有设备。',stale:'集群已变化，请关闭后重新打开。',invalid:'请核对网卡、时间和确认项。'};
  const mode=()=>vaultError?'error':pending?'pending':until===null?'permanent':until>Date.now()?'active':'off';
  feed.refreshBadge=()=>{
    const button=$('#nx-share');if(!button)return;
    const state=mode(),stamp=state+until;
    if(button.dataset.expiry===stamp)return;
    button.dataset.expiry=stamp;
    const end=new Date(until);
    const [label,title]={
      off:['局域网共享','局域网共享'],
      active:['共享中 · '+(end.getMonth()+1)+'/'+end.getDate()+' '+clockText(end,false),end.toLocaleString('zh-CN')+' 到期'],
      permanent:['共享中 · 永久','点击管理永久链接'],
      pending:['共享待恢复','原网络恢复后自动重试，点击可撤销链接'],
      error:['共享凭据异常','请检查 Windows 凭据管理器']
    }[state];
    button.textContent=label;button.title=title;
    button.classList.toggle('nx-on',state==='permanent'||state==='active');
    button.classList.toggle('nx-wait',pending||vaultError);
  };
  feed.shareStatus=(at=0,waiting=false,error=false)=>{
    if(at!==until||pending!==waiting||vaultError!==error){
      until=at;pending=waiting;vaultError=error;feed.refreshBadge();
    }
  };
  async function command(params){
    const r=await fetch('/api/share',{method:'POST',cache:'no-store',headers:{'X-Nexus-Scan':'1','Content-Type':'application/json'},
      body:JSON.stringify(params),signal:AbortSignal.timeout(6000)});
    const data=await r.json();
    if(!r.ok)throw Error(data.error);
    return data;
  }
  const subnet=cidr=>{
    const [ip,prefix]=cidr.split('/');
    const addr=ip.split('.').reduce((v,n)=>(v<<8)|+n,0);
    const net=addr&(-1<<(32-prefix));
    return [24,16,8,0].map(k=>(net>>>k)&255).join('.')+'/'+prefix;
  };
  const render=data=>{
    feed.shareStatus(data.active?data.until:0,data.pending,data.vaultError);
    shown=mode();
    const main=$('#lan-body');
    if(data.pending||data.vaultError){
      main.innerHTML=`<div class="lan-state">${data.pending?'永久共享 · 等待恢复':'共享凭据异常'}</div>
        <p id="lan-scope"></p>
        <p>当前未对外提供查看服务。关闭共享会撤销已保存的链接。</p>
        <div class="lan-actions"><button id="lan-stop" class="real-btn">关闭共享</button></div>`;
      $('#lan-scope').textContent=data.pending?'正在等待原网卡 '+data.network+' 和端口 38648 可用。恢复后仍可使用原链接。':'无法读取已保存的共享凭据。请检查 Windows 凭据管理器。';
      $('#lan-stop').onclick=()=>run({op:'stop'});
      return;
    }
    main.innerHTML=data.active?`
      <div class="lan-state">${icon('check')} 只读共享中</div>
      <p id="lan-scope"></p>
      <label>查看链接<input id="lan-link" readonly spellcheck="false"></label>
      <p>只发给授权同事。持有完整链接的同网段用户可以查看真实 IP、服务、容器名、NFS 路径和共享期间的回放。HTTP 明文传输。</p>
      <p>如果同事无法访问，请核对双方网段、网络隔离和本机防火墙策略。管理端口 38647 始终仅供本机使用。</p>
      <div class="lan-actions"><button id="lan-stop" class="real-btn">关闭共享</button><button id="lan-copy" class="r-primary">复制链接</button></div>`:`
      <p>同一网段的同事可通过链接只读查看大屏。关闭共享、到期或切换集群后，链接失效。</p>
      <label>本机地址<select id="lan-network"></select></label>
      <small id="lan-scope"></small>
      <label>有效期<select id="lan-ttl"><option value="day" selected>1 天</option><option value="week">1 周</option><option value="month">1 个月</option><option value="permanent">永久</option></select></label>
      <small id="lan-period-note"></small>
      <div class="lan-caution">可见真实 IP、模型、容器名和 NFS 路径。仅分享当前集群和开始共享后的回放。同事无法修改设备或触发采集。</div>
      <label class="lan-ack"><input id="lan-agree" type="checkbox">我确认所选内网可信，了解 HTTP 明文传输的风险。</label>
      <div class="lan-actions"><button class="real-btn" data-lan-close>取消</button><button id="lan-start" class="r-primary" disabled>开启只读共享</button></div>`;
    if(data.active){
      $('#lan-link').value=data.link;
      $('#lan-scope').textContent='允许网段 '+subnet(data.network)+' · '+(data.until===null?'永久有效 · 原网卡及地址下重启后恢复':new Date(data.until).toLocaleString('zh-CN')+' 到期');
      $('#lan-link').onclick=e=>e.target.select();
      $('#lan-copy').onclick=async()=>{
        try{await navigator.clipboard.writeText(data.link);$('#lan-feedback').textContent='已复制完整查看链接'}
        catch{$('#lan-link')?.select();if($('#lan-feedback'))$('#lan-feedback').textContent='请按 Ctrl+C 复制链接'}
      };
      $('#lan-stop').onclick=()=>run({op:'stop'});
    }else{
      const select=$('#lan-network'),ack=$('#lan-agree'),start=$('#lan-start');
      const options=data.networks||[];
      if(options.length!==1)select.add(new Option(options.length?'选择用于共享的内网地址':'未检测到可用的内网 IPv4 地址',''));
      options.forEach(ip=>select.add(new Option(ip,ip)));
      const update=()=>{
        start.disabled=!select.value||!ack.checked;
        $('#lan-scope').textContent=select.value?'仅允许 '+subnet(select.value)+' · 端口 38648':'请选择同事所在的有线或 Wi-Fi 网段。';
      };
      const period=$('#lan-ttl');
      const explain=()=>{
        $('#lan-period-note').textContent={
          day:'自开启起 24 小时有效，退出程序后失效。',week:'自开启起 7 天有效，退出程序后失效。',
          month:'下月同日到期，无对应日期取月末。退出程序后失效。',
          permanent:'分享凭据保存在本机 Windows 凭据管理器。退出程序后暂停，同一集群、网卡和地址下重启后自动恢复。'
        }[period.value];
        ack.checked=false;update();
      };
      period.onchange=explain;
      select.onchange=()=>{ack.checked=false;update()};
      ack.onchange=update;explain();
      const rev=window.nexus.version();
      start.onclick=()=>run({op:'start',rev,network:select.value,period:$('#lan-ttl').value,ack:ack.checked});
    }
  };
  async function run(params){
    const seq=++serial;
    dialog.querySelectorAll('#lan-body button').forEach(b=>b.disabled=true);
    $('#lan-feedback').textContent='';
    try{
      let data=await command(params);
      if(seq!==serial||!dialog.open)return;
      if(params.op==='stop'){
        shown='';
        feed.shareStatus(0);
        $('#lan-feedback').textContent='已关闭共享，旧链接已失效。';
        $('#lan-body').replaceChildren();
        data=await command({op:'status'});
      }
      if(seq===serial&&dialog.open)render(data);
    }catch(e){
      if(seq!==serial||!dialog.open)return;
      $('#lan-feedback').textContent=errors[e.message]||'无法更新共享状态，请重新打开确认。';
      dialog.querySelectorAll('#lan-body button').forEach(b=>b.disabled=false);
      const select=$('#lan-network');if(select)select.dispatchEvent(new Event('change'));
    }
  }
  function open(){
    dialog.innerHTML=`<div class="lan-heading"><h2 id="lan-title">${icon('network')} 局域网共享</h2><button class="icon-button" data-lan-close aria-label="关闭窗口">${icon('close')}</button></div>
      <div id="lan-body"><p>正在读取本机网络…</p></div><div id="lan-feedback" role="status"></div>`;
    dialog.showModal();run({op:'status'});
  }
  dialog.onclose=()=>{serial++;shown='';dialog.replaceChildren()};
  dialog.onclick=e=>{if(e.target.closest('[data-lan-close]'))dialog.close()};
  document.addEventListener('click',e=>{if(e.target.closest('#nx-share'))open()});
  setInterval(()=>{
    if(!dialog.open||document.hidden||!shown||shown===mode())return;
    shown='';$('#lan-body').replaceChildren();run({op:'status'});
  },1500);
})();
