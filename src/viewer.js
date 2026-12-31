// No device management, credentials, or sampling commands in this build.
(() => {
  let context, nodes=new Map(), ended=false, failures=0;
  const key=location.hash.slice(1);
  function closeView(){
    if(ended)return;
    ended=true;
    for(const modal of document.querySelectorAll('dialog[open]'))modal.close();
    for(const el of document.body.children)el.style.setProperty('display','none','important');
    $('#actual')?.replaceChildren();
    $('#real-drawer')?.replaceChildren();
    const note=document.createElement('section');
    note.setAttribute('role','status');
    note.style.cssText='max-width:32rem;margin:20vh auto;padding:2rem;line-height:1.8;text-align:center';
    note.innerHTML='<h2>Ascend Nexus · 只读共享</h2><p>链接不完整或共享已结束。请向发起人获取新的完整链接。</p>';
    document.body.append(note);
  }
  async function read(kind,value){
    if(ended||!/^([0-9a-f]{48})$/.test(key)){
      closeView();throw Error('closed');
    }
    let res;
    try{
      res=await fetch('/view/'+kind+'/'+value,{headers:{Authorization:'Bearer '+key},
      cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(5000)});
      failures=0;
    }catch(error){if(++failures>=2)closeView();throw error}
    if(res.status===403){closeView();throw Error('closed')}
    if(!res.ok)throw Error('offline');
    return res.json();
  }
  // Polling is paused in playback. Keep revocation effective there as well.
  setInterval(()=>{
    if(!ended&&!document.hidden&&document.body.classList.contains('reviewing')){
      read('alive',0).catch(()=>{});
    }
  },4000);
  const node=id=>nodes.get(+id);
  window.nexus={
    accept(c){
      this.changed=!context;
      context=c;
      nodes=new Map(c.cluster.nodes.map(n=>[n.id,{...n,known:true}]));
      return this.changed;
    },
    version:()=>context?.rev??-1,cluster:()=>context?.cluster,rows:()=>Array.from(nodes.values()),node,
    name:id=>node(id)?.name||'Server '+id,address:id=>node(id)?.host||'—',
    limits:()=>context?.cluster.limits||{busy:90,memory:95,peer:60,kv:90},
    controls:()=>'',bind(){}
  };
  window.nexusFeed={
    active:true,viewer:true,label:'共享采集',interval:1400,
    hint:'只读 · 回放从共享开始时计算',error:'共享连接中断 · 已停止实时更新',
    state:id=>read('state',id),recent:id=>read('recent',id),history:id=>read('frame',id),
    get ended(){return ended}
  };
})();
