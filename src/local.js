// Only the desktop build has a transport and the device manager.
(() => {
  const base='http://127.0.0.1:38647';
  const headers={'X-Nexus-Scan':'1'};
  async function read(path, ms){
    const r=await fetch(path,{headers,cache:'no-store',signal:AbortSignal.timeout(ms)});
    if(!r.ok)throw Error('monitor');
    return r.json();
  }
  window.nexusFeed={
    base,active:location.origin===base,
    state:revision=>read('/api/state/'+revision,5000),
    history:id=>read('/api/history/'+id,4000),
    async detect(count){
      const r=await fetch('/api/detect',{method:'POST',headers,signal:AbortSignal.timeout(20000+Math.max(3,Math.ceil(count/4))*39000)});
      await r.arrayBuffer();
    }
  };
})();
