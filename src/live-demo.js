// Browser-only synthetic room. All IP addresses belong to TEST-NET-1.
(() => {
  const ids=[11,12,13,14,15,16,17,18,19];
  const loads=[82,94,68,76,88,61,40,0,12];
  const stages=['kv_producer','kv_consumer','kv_producer','kv_consumer','kv_both','','','', ''];
  const containers=['prefill_blue','decode_blue','prefill_jade','decode_jade','inference_lab','bench_worker','train_demo','','router_lab'];
  const models=['Nova-70B','Nova-70B','Atlas-32B','Atlas-32B','Orion-14B','Nova-70B','','',''];
  const roles=['service','service','service','service','service','bench','other','','proxy'];
  const host=i=>'192.0.2.'+i, source=host(19)+':/exports/models', mount='/mnt/models';
  const arr=(n,fn)=>Array.from({length:n},(_,i)=>fn(i));
  const nodes=ids.map((id,i)=>({id,host:host(id),name:'Server '+id,port:22,known:true,rack:'',color:'#58d9ff'}));
  const cluster={name:'NEXUS · 模拟集群',format:1,nodes,assets:[],pairs:[[11,12],[13,14],[15,16],[17,18]],positions:{},limits:{busy:90,memory:95,kv:90,peer:60}};
  const avg=(i,j)=>loads[i]===0?0:i===2&&j===5?16:Math.min(100,loads[i]+(i*3+j*5)%13-(i===1?3:6));
  function util(i,j,at){
   if(!loads[i])return 0;
   if(i===2&&j===5)return 16;
   return Math.min(100,Math.max(0,avg(i,j)+Math.round(Math.sin(at/3100+i+j)*5)));
  }
  const chassis=(i,k)=>'02:00:00:00:0'+(i<4?1:2)+':0'+(k+1);
  const readRate=(i,at)=>Math.round(([103,0,0,0,735,42,17,0,0][i])*factor(at,i));
  function bandwidth(i,at){
   const card=Math.floor(at/period)%8;
   const ub=[1512,612,314,0,0][Math.floor(i/2)],low=[77,25,0,0,0][Math.floor(i/2)];
   const pair=n=>Math.round(n*factor(at,Math.floor(i/2))*(1-card*.04));
   const link=[902,64,220,0,0][Math.floor(i/2)];
   const eth=arr(i<4?2:1,k=>{
     const n=pair(link*(i<4?(k===0 ? .6 : .4):1));
     return {dev:'eth'+k,tx:i%2?0:n,rx:i%2?n:0};
   });
   return {id:card,at,ub:{port:'0/2',tx:pair(i%2?low:ub),rx:pair(i%2?ub:low)},eth};
  }
  function counters(i,cards,at){
   const readings={avg:[],peak:[],samples:15,secs:28,aiCore:[],aiCube:[]};
   for(const card of cards){
     const j=card.id;
     const values=arr(15,k=>util(i,j,at-k*period));
     const average=xs=>Math.round(xs.reduce((a,v)=>a+v,0)*10/xs.length)/10;
     readings.avg[j]=average(values);
     readings.peak[j]=Math.max(...values);
     for(const [metric,scale] of [['aiCore',.93],['aiCube',.67]]){
       const samples=values.map(v=>Math.round(v*scale));
       card[metric]=samples[0];
       readings[metric][j]={avg:average(samples),peak:Math.max(...samples),samples:15,secs:28};
     }
   }
   return readings;
  }
  function device(id,i,at){
   const idx=i%2;
   const cards=arr(8,j=>({id:j,util:util(i,j,at),name:'Ascend NPU',health:'OK',temp:Math.round(37+.35*avg(i,j))+j%3,watts:Math.round(61+3.7*avg(i,j)),total:65536,used:Math.round(65536*([.82,.96,.66,.71,.83,.61,.44,.01,.12][i]+j*.003))}));
   const isPd=i<4, service=i<5;
   const pid=2400+i*10,role=roles[i],container=containers[i];
   const proc={pid,scope:'docker',container,role,port:service?8100+i:i===8?8000:0,stage:stages[i],model:models[i],tool:service?'vLLM':i===5?'AISBench':i===8?'Proxy':'Worker',cards:arr(8,j=>j),connector:isPd?'MooncakeConnectorV2':'',priority:isPd?(i===1?'CLOS':'PEER2PEER'):'',target:i===5?'192.0.2.19:8000':'',
   metrics:{num_requests_running:[24,48,16,32,8][i]||0,num_requests_waiting:i===1?7:0,kv_cache_usage_perc:[.67,.94,.56,.68,.32][i]||0},
   window:{input:[8370,0,5430,0,2810][i],output:[0,3250,0,1892,1170][i],kv:[916.3,904.8,493.2,487.5][i],ttft:idx?null:98.5+i*12,tpot:idx?16.3+i*1.36:i===4?21.3:null,failures:0,secs:10}};
   const server=host(19);
   const mounted=[0,1,2,3,4,5,6].includes(i);
   const storage={mounts:mounted?[{server,path:'/exports/models',source,mount,mode:'ro',version:'4.2'}]:[],files:i===4?[{file:'orion-00003.safetensors',source,scope:'docker',container,pid,moved:true}]:[]};
   const links=i===8?[]:arr(8,j=>({id:j,local:idx*8+j,eth:2,ethUp:2,ub:8,ubUp:8,clos:isPd?['CLOS']:[],cross:['0/2','0/3'],crossUp:2,neighbors:arr(isPd?2:1,k=>({chassis:chassis(i,k),dev:'eth'+k,name:'Leaf 0'+(k+1),port:'GE0/'+(i*8+j+1)}))}));
   const data={workAt:at-at%10000,cards,storage,fabric:{links,pod:Math.floor(i/2),index:idx,size:16},
     tasks:{containers:container?[container]:[],processes:role?[proc]:[],coverage:'ok'},
     nfs:mounted?[{source,mount,tx:0,rx:readRate(i,at)}]:[],
     bandwidth:bandwidth(i,at),
     analysis:{avg:cards.map(c=>avg(i,c.id)),busy:cards.filter(c=>c.util>=90).map(c=>c.id),compared:i<7?8:0,secs:30,slow:i===2?[{id:5,secs:30,samples:15,hits:14,avg:16,peers:69}]:[],queues:i===1?[{pid,secs:20,n:3}]:[]}};
   if(service)proc.phase='running';
   Object.assign(data.analysis,counters(i,cards,at));
   data.portSamples=arr(8,k=>bandwidth(i,at-k*period));
   if(id===17){
     cards[2].health=cards[5].health='Alarm';
     data.faults={at,cards:{
       2:[{code:'DEMO-01',severity:2,info:'模拟告警 · 散热风扇转速低于预期'}],
       5:[{code:'DEMO-02',severity:1,info:'模拟告警 · 显存纠错计数超过阈值'}]
     }};
   }
   if(id===18)Object.assign(links[3],{ethUp:1,down:['ETH 0/6']});
   return {id,status:'ok',at,data};
  }
  // Recreate any frame from the same two-second clock. Replaying does not
  // retain copies of the fleet or advance the live view in the background.
  const period=2000, depth=90;
  const instant=()=>Math.floor(Date.now()/period)*period;
  const factor=(at,offset)=>1+Math.sin(at/8700+offset)*.19+Math.cos(at/3800+offset)*.1;
  function frame(at){
    return {time:at,hosts:ids.map((id,i)=>device(id,i,at))};
  }
  function index(at){
    const rates={};
    let total=0;
    for(const [i,id] of ids.entries()){
      const bw=bandwidth(i,at);
      const r=rates[id]={card:bw.id,measuredAt:at,ubPort:bw.ub.port,ub:bw.ub.tx+bw.ub.rx,[host(19)]:readRate(i,at)};
      bw.eth.forEach((p,k)=>r[chassis(i,k)]=p.tx+p.rx);
      for(let j=0;j<8;j++)total+=util(i,j,at);
    }
    const n=Math.floor(at/period)%80;
    const events=n===12?['Server 13 · 慢卡风险']:n===48?['Server 12 · 持续排队']:[];
    return {at,events,rates,util:Math.round(total/(8*ids.length))};
  }
  const node=id=>nodes.find(n=>n.id===+id);
  window.nexus={
    accept(){return false},version:()=>1,cluster:()=>cluster,rows:()=>nodes,node,
    name:id=>node(id)?.name||'Server '+id,address:id=>node(id)?.host||'—',
    limits:()=>cluster.limits,controls:()=>'',bind(){}
  };
  window.nexusFeed={
    active:true,simulated:true,interval:period,
    label:'模拟机房',hint:'每 2 秒更新 · 点击角标查看告警，点击连线查看流量',error:'模拟数据暂不可用',
    state(){
      const at=instant();
      return {snapshot:frame(at),fresh:true,saved:true,revision:at,interval:2};
    },
    recent(after){
      const last=instant(),first=last-period*(depth-1);
      const reset=after<first||after>last;
      const start=reset?first:after+period;
      return {first,reset,rows:arr(1+Math.floor((last-start)/period),k=>index(start+k*period))};
    },
    history(at){return at?frame(at):this.recent(0).rows}
  };
})();
