// Compute positions only on a topology change, never on animation frames.
// Coordinates are percentages of a size-independent floor plan.
function roomPlan(hosts,groups,stores,profile){
 const positions=profile.positions||{}, assets=profile.assets||[], nodes=[],edges=[];
 const add=(key,label,kind,x,y,extra={})=>{
   const [px,py]=positions[key]||[x,y];
   const item={key,label,kind,x:px,y:py,auto:[x,y],...extra};
   nodes.push(item);return item;
 };
 const order=(a,b)=>(a[0].meta?.rack||'').localeCompare(b[0].meta?.rack||'')||a[0].id-b[0].id;
 const sources=new Set(stores.map(s=>s.source?.id).filter(Boolean));
 const center=stores.find(s=>s.source&&!s.source.mate)?.source;
 const units=groups.filter(g=>g[0]!==center).sort(order);
 const connected=units.filter(g=>g.length===2&&g[0].verified);
 const left=[],right=[];
 if(connected.length>=2&&units.length>2){
    const anchor=connected[0];
    const linked=connected.find(g=>g!==anchor&&g.some(h=>h.leaves.some(m=>anchor.some(t=>t.leaves.includes(m)))))||connected[1];
    right.push(anchor,linked);
 }
 const remaining=units.filter(g=>!right.includes(g));
 const packed=[];
 for(const u of remaining){
    const last=packed.at(-1);
    if(u.length===1&&last?.length===1&&last[0].meta?.rack===u[0].meta?.rack)last.push(...u);
    else packed.push(u.slice());
 }
 const classic=right.length===2&&packed.length<=3;
 if(classic)left.push(...packed);
 else for(const g of packed)(left.length<=right.length?left:right).push(g);
 const external=[...new Set(stores.filter(s=>!s.source).map(s=>s.server))];
 const targets=new Map(), switches=new Map(), known=new Map();
 for(const h of hosts)for(const leaf of h.leaves){
   if(!switches.has(leaf))switches.set(leaf,[]);
   switches.get(leaf).push(h);
 }
 // Collapse only identical sets of observed neighbors. Keep every chassis ID.
 for(const [mac,list] of switches){
   // A shared switch may carry both CLOS and plain Ethernet. Split the
   // visual fan-out by plane, while keeping the same physical chassis IDs.
   const planes=[list.filter(h=>h.clos),list.filter(h=>!h.clos)];
   for(const members of planes.some(g=>g.length>=4&&g[0]?.clos)?planes:[list]){
      if(!members.length)continue;
      const key=members.map(h=>h.id).join(',');
      if(!known.has(key))known.set(key,{list:members,leaves:[]});
      known.get(key).leaves.push(mac);
   }
 }
 const middle=Number(!!center)+external.length+assets.filter(a=>a.kind!=='nas'||!external.includes(a.host)).length;
 const rows=Math.max(3,left.length,right.length,middle,Math.ceil(known.size/2));
 const height=rows*180, servers=new Map(),occupied=[];
 function put(h,x,y){
   const n=add('s'+h.id,h.meta?.name||'Server '+h.id,'server',x,y,{h,source:sources.has(h.id)});
   servers.set(h.id,n);
   if(h.meta?.host)targets.set(h.meta.host,n);
 }
 const lane=(list,rightSide)=>{
   list.forEach((g,i)=>{
     const y=classic&&rightSide?(i?79:20):100*(i+.45)/list.length;
     g.forEach((h,k)=>put(h,(rightSide?58:0)+(g.length===2?9+24*k:21),y));
     if(g.length===2&&g[0].mate===g[1].id){
       const [a,b]=g.map(h=>servers.get(h.id));
       edges.push({a,b,kind:'ub'});
     }
   });
 };
 if(!right.length&&!middle&&left.length===1){
    left[0].forEach((h,k)=>put(h,left[0].length===1?50:30+40*k,45));
    if(left[0].length===2&&left[0][0].mate===left[0][1].id)edges.push({a:servers.get(left[0][0].id),b:servers.get(left[0][1].id),kind:'ub'});
 }else{lane(left,false);lane(right,true)}
 let slot=0;
 const central=()=>100*((slot++)+.47)/Math.max(1,middle);
 if(center)put(center,50,central());
 for(const host of external){
   const asset=assets.find(a=>a.kind==='nas'&&a.host===host);
   targets.set(host,add('n'+host,asset?.name||host,'nas',50,central(),{host}));
 }
 for(const store of stores){
   const b=store.source?servers.get(store.source.id):targets.get(store.server);
   if(!b)continue;
   for(const m of store.records){
     const a=servers.get(m.id);
     if(!a||a===b||edges.some(e=>e.kind==='nfs'&&e.a===a&&e.b===b))continue;
     edges.push({a,b,kind:'nfs',leaf:store.server});
   }
 }
 for(const {list,leaves} of [...known.values()].sort((a,b)=>b.list.length-a.list.length)){
   leaves.sort();
   const members=list.map(h=>servers.get(h.id));
   const xs=members.map(n=>n.x),ys=members.map(n=>n.y);
   const onRight=Math.min(...xs)>50,across=Math.min(...xs)<50&&Math.max(...xs)>50;
   const core=list.length>=4&&list.every(h=>h.clos)&&(onRight||across&&!middle);
   const x=across&&!middle?50:onRight?79:21;
   let y=(Math.min(...ys)+Math.max(...ys))/2;
   if(!across&&Math.min(...ys)===Math.max(...ys))y+=(y>68?-1:1)*60/height*100;
   const spots=Array.from({length:rows*3},(_,i)=>(i+.5)*100/(rows*3)).sort((a,b)=>Math.abs(a-y)-Math.abs(b-y));
   const safe=ty=>ty>=6&&ty<=94&&!occupied.some(n=>n.x===x&&Math.abs(n.y-ty)*height/100<43)&&
     ![...servers.values()].some(s=>Math.abs(s.x-x)<7&&Math.abs(s.y-ty)*height/100<76)&&
     !edges.some(e=>e.kind==='ub'&&e.a.x<x&&e.b.x>x&&Math.abs(e.a.y-ty)*height/100<33);
   if(!safe(y))y=spots.find(safe)??spots[0];
   const title=core?'UBoE':list.length>=2&&list.every(h=>h.clos)?'UBoE · '+leaves.length+' Leaf':leaves.length>1?leaves.length+' × Leaf':'Leaf · '+leaves[0].slice(-5).toUpperCase();
   const b=add('l'+leaves[0]+(list.every(h=>h.clos)?'-c':'-e'),title,'leaf',x,y,{core,leaves,focus:list[0].id});
   occupied.push(b);
   for(const a of members)edges.push({a,b,kind:'eth',leaf:leaves.join(',')});
 }
 assets.forEach((asset,i)=>{
    const b=(asset.kind==='nas'&&external.includes(asset.host)&&targets.get(asset.host))||
      add('a'+i,asset.name,asset.kind,50,central(),{host:asset.host});
    for(const id of asset.members){
      const a=servers.get(id);
      if(a&&!edges.some(e=>e.a===a&&e.b===b))edges.push({a,b,kind:'manual'});
    }
 });
 return {rows,nodes,edges,height};
}
