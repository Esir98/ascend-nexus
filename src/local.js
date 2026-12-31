// Operator-only transport. This module is omitted from the LAN page.
(() => {
  const base='http://127.0.0.1:38647';
  const headers={'X-Nexus-Scan':'1'};
  async function read(path,ms){
    const r=await fetch(path,{headers:{...headers,'X-Nexus-Delta':'1'},cache:'no-store',signal:AbortSignal.timeout(ms)});
    if(!r.ok)throw Error('monitor');
    return r.json();
  }
  window.nexusFeed={
    base,active:location.origin===base,
    state:revision=>read('/api/state/'+revision,5000),
    history:id=>read('/api/history/'+id,4000),
    recent:after=>read('/api/recent/'+after,4000),
    async observe(body){
      const r=await fetch('/api/observe',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body,
        cache:'no-store',keepalive:true,signal:AbortSignal.timeout(3000)});
      if(!r.ok)throw Error('observe');
    },
    async detect(count){
      const r=await fetch('/api/detect',{method:'POST',headers,signal:AbortSignal.timeout(20000+Math.max(3,Math.ceil(count/4))*39000)});
      await r.arrayBuffer();
    }
  };
})();
