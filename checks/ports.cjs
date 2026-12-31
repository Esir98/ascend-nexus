// Offline regression for per-card port polling and service phase labels.
const fs=require('node:fs'),assert=require('node:assert/strict');
const source=name=>fs.readFileSync('src/'+name+'.js','utf8');
const net=Function(source('interconnect')+';return createInterconnect({})')();
const nexus={name:id=>'Server '+id,address:id=>'192.0.2.'+id};
const op=Function('window',source('operations')+';return operations')({nexus})({
  net,esc:String,owner:p=>p.container,chip:n=>'S'+n,clockText:d=>d.toISOString().slice(11,19)
});
const now=90000,leaves=['02:00:00:00:00:01','02:00:00:00:00:02'];
const links=Array.from({length:8},(_,id)=>({
  id,cross:['0/1','0/2'],crossUp:2,ethUp:2,
  neighbors:leaves.map((chassis,i)=>({chassis,dev:'eth'+i,port:'P'+id}))
}));
const probe=(id,at,n)=>({id,at,ub:{port:'0/1',rx:n,tx:1},eth:[
  {dev:'eth0',rx:n,tx:1},{dev:'eth1',rx:n,tx:2},{dev:'other',rx:9000,tx:2}
]});
const proc={role:'service',container:'demo',model:'Example',stage:'kv_producer',cards:[0],pid:1,phase:'warmup'};
const h={id:1,at:now,links,procs:[proc],d:{workAt:now,tasks:{coverage:'ok'},
  portSamples:[probe(1,now-9000,24),probe(0,now-3000,12),probe(2,now-31000,99),probe(4,now+200,999)],
  bandwidth:probe(7,now-1000,840)
}};
const sel={a:'1',b:'hub',leaf:leaves.join(','),kind:'eth',card:'0'};
const row=(card,measuredAt,n,ubPort='0/1')=>({at:measuredAt+100,rates:{1:{
  card,measuredAt,[leaves[0]]:n,[leaves[1]]:3,ubPort,ub:n,'192.0.2.2':2
}}});
const frames=[row(7,21000,2500),row(0,25000,10),row(0,25000,10),row(0,28000,11),row(0,31000,13,'0/2')];
const vals=op.series(frames,sel);
assert.deepEqual(vals,[null,13,null,14,16]);
assert.equal(op.value(frames[0],{...sel,card:'7',leaf:leaves[0]}),2500);
assert.equal(op.value(frames[0],{...sel,kind:'nfs',leaf:'192.0.2.2'}),2);
const ub={...sel,kind:'ub',b:'2',leaf:''};
assert.deepEqual(op.series(frames,ub),[null,10,null,11,13]);
assert.match(op.chart(frames,vals,1,sel),/M250\.00 [0-9.]+h\.01/);
assert.doesNotMatch(op.chart(frames,op.series(frames,ub),1,ub),/L1000\.00 /);
const render=(s,recv=true,replay=false)=>op.inspector(s,[h,{id:2,d:{}}],frames,now,recv,replay);
const html=render(sel);
assert.deepEqual([...html.matchAll(/data-link-card="(\d+)"/g)].map(m=>+m[1]),links.map(l=>l.id));
assert.match(html,/data-link-card="0" aria-pressed="true"/);
assert.match(html,/峰值 16\.00/);
assert.match(html,/24\.00/);
assert.match(html,/上次/);
assert.match(html,/过期/);
assert.match(html,/待采/);
assert.doesNotMatch(html,/198\.00|1998\.00|2503\.00|9000\.00/);
assert.match(render({...sel,focus:true,focusAt:now}),/等待回传/);
assert.match(render({...sel,focus:true}),/data-link-auto/);
assert.doesNotMatch(render({...sel,focus:true},true,true),/data-link-auto|优先采样/);
assert.doesNotMatch(render(sel,false),/1680\.00/);
assert.match(render(ub),/本端采样.*UB 0\/1/);
assert.match(op.inspector(sel,[{id:1,links:[],procs:[]}],frames,now,true),/离线/);
assert.equal(op.phaseLabel({}),'');
assert.equal(op.phaseLabel({phase:'ready'}),'已就绪');
assert.match(op.badge(h),/预热中/);
assert.match(op.appFlow([h]),/预热中/);
console.log('PASS per-card history, sparse probes, stale ports, replay, NFS and service labels');
