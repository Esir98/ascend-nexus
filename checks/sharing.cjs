// Offline contract between the operator and viewer bundles. Use only synthetic IPs.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const viewer=fs.readFileSync('target/viewer.html','utf8');
assert(!/127\.0\.0\.1|\/api\/|id="(?:manage-devices|nx-share|demo-toggle)"|method:\s*['"]POST/.test(viewer));
assert(viewer.includes("connect-src 'self'")&&viewer.includes('局域网 · 只读'));
const operator=fs.readFileSync('target/desktop.html','utf8');
assert(operator.includes('/api/share')&&operator.includes('id="nx-share"'));
const choices=operator.match(/<select id="lan-ttl">(.*?)<\/select>/)[1];
assert.deepEqual([...choices.matchAll(/<option value="(\w+)"( selected)?>(.*?)<\/option>/g)].map(m=>[m[1],!!m[2],m[3]]),[
  ['day',true,'1 天'],['week',false,'1 周'],['month',false,'1 个月'],['permanent',false,'永久']
]);
const badge={dataset:{},classList:{toggle(){}},textContent:''};
const feed={active:true};
vm.runInNewContext(fs.readFileSync('src/share.js','utf8'),{
  window:{nexusFeed:feed},setInterval(){},clockText:()=> '15:00',
  $:id=>id==='#nx-share'?badge:null,
  document:{createElement:()=>({setAttribute(){}}),body:{append(){}},addEventListener(){}}
});
feed.shareStatus(null);assert.equal(badge.textContent,'共享中 · 永久');
feed.shareStatus(0,true);assert.equal(badge.textContent,'共享待恢复');
feed.shareStatus(Date.now()+86400000);assert.match(badge.textContent,/共享中 · \d+\/\d+ 15:00/);
feed.shareStatus();assert.equal(badge.textContent,'局域网共享');
const run=key=>{
  const calls=[];
  let blocked=false,revoked=false;
  const env={
    location:{hash:'#'+key},window:{},AbortSignal,setInterval(){},$:()=>null,
    document:{
      querySelectorAll:()=>[],createElement:()=>({setAttribute(){},style:{}}),
      body:{children:[],append(){revoked=true}}
    },
    async fetch(url,options){
      calls.push(url);
      assert(!url.includes(key));
      assert.equal(options.credentials,'omit');
      assert.equal(options.referrerPolicy,'no-referrer');
      assert.equal(options.redirect,'error');
      assert.equal(options.method||'GET','GET');
      assert.equal(options.headers.Authorization,'Bearer '+key);
      if(blocked)throw Error('disconnected');
      return {ok:true,status:200,json:()=>({})};
    }
  };
  vm.runInNewContext(fs.readFileSync('src/viewer.js','utf8'),env);
  return {feed:env.window.nexusFeed,cfg:env.window.nexus,calls,close(){blocked=true},ended:()=>revoked};
};
(async()=>{
  const a=run('1'.repeat(48));
  for(const name of ['detect','observe','shareStatus'])assert.equal(a.feed[name],undefined);
  assert.equal(a.cfg.controls(),'');
  a.cfg.accept({rev:1,cluster:{nodes:[{id:3,name:'Server 3',host:'192.0.2.3'}]}});
  assert.equal(a.cfg.address(3),'192.0.2.3');
  await a.feed.state(0);await a.feed.recent(10);await a.feed.history(12);
  assert.deepEqual(a.calls,['/view/state/0','/view/recent/10','/view/frame/12']);
  a.close();
  await assert.rejects(a.feed.state(1));assert(!a.ended());
  await assert.rejects(a.feed.state(1));assert(a.ended());
  const empty=run('');
  await assert.rejects(empty.feed.state(0));
  assert.deepEqual(empty.calls,[]);assert(empty.ended());
  console.log('PASS operator / viewer separation, read-only requests, revocation and missing link');
})().catch(e=>{console.error(e);process.exitCode=1});
