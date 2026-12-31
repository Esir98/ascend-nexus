// Offline only. All addresses are documentation examples.
const fs=require('node:fs'),assert=require('node:assert/strict');
const plan=Function(fs.readFileSync('src/layout.js','utf8')+';return roomPlan')();
const sample=JSON.parse(fs.readFileSync('examples/lab.nexus','utf8'));
const h=(id,leaves=[])=>({id,leaves,meta:{host:'192.0.2.'+id},mounts:[],links:[]});
for(const count of [1,2,3,4,5,8,11,32,64,254]){
 const devices=Array.from({length:count},(_,i)=>h(i+1));
 const groups=devices.map(d=>[d]);
 const r=plan(devices,groups,[],{});
 assert.equal(new Set(r.nodes.map(n=>n.key)).size,count);
 assert.equal(r.edges.length,0);
 assert.ok(r.nodes.every(n=>n.x>=0&&n.x<=100&&n.y>=0&&n.y<=100));
}
const nodes=sample.nodes.map(n=>({...h(n.id,['02:00:00:00:00:01']),clos:8,verified:true,meta:n}));
const groups=[nodes.slice(0,2),nodes.slice(2)];
for(const [a,b] of groups){a.mate=b.id;b.mate=a.id}
const storage=[{server:'203.0.113.20',records:[nodes[1],nodes[2]]},{source:nodes[0],server:nodes[0].meta.host,records:[nodes[1],nodes[3]]}];
const layout=plan(nodes,groups,storage,sample);
const edges=k=>layout.edges.filter(e=>e.kind===k);
assert.equal(edges('nfs').length,4);
assert.equal(edges('eth').length,4);
assert.equal(edges('ub').length,2);
assert.equal(edges('manual').length,8);
assert.equal(layout.nodes.filter(n=>n.kind==='leaf').length,1);
const silent=Function('window',fs.readFileSync('src/diagnostics.js','utf8')+';return createDiagnostics({owner:()=>"",esc:String}).evaluate')({nexus:{limits:()=>sample.limits}});
const group=(stage,priority)=>({stage,priority,role:'service',model:'example',connector:'ExampleConnector'});
const pairing=(p,d,t=100)=>silent([p,d].map((proc,id)=>({id,at:100,d:{workAt:100},cards:[],procs:[proc]})),t);
const p=group('kv_producer','PEER2PEER'),d=group('kv_consumer','CLOS');
assert.equal(pairing(p,d).diff,1);
assert.equal(pairing(p,{...d,priority:'unknown'}).diff,0);
assert.equal(pairing(p,{...d,stage:'virtual_decode'}).diff,0);
assert.equal(pairing(p,d,20000).diff,0);
console.log('PASS layout, cross-subnet pairing, NFS, switches and stale data');

