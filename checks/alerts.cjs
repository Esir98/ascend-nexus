// Exercise the same rack gestures on both bundles without a running monitor.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..', 'target');
const origin = 'http://127.0.0.1:38647';

function sample() {
  const nodes = [11, 12].map(id => ({id, name:'Server '+id, host:'192.0.2.'+id, known:true}));
  const rows = {key:1, rev:1, rows:nodes, cluster:{name:'Demo', nodes, pairs:[[11,12]], assets:[], positions:{}}, list:[]};
  const time = Date.now();
  const hosts = nodes.map(({id}) => ({
    id, at:time, status:'ok', data:{
      cards:[0,6,7].map(i=>({id:i, name:'NPU', health:id===11 && i ? 'Alarm':'OK', util:10, temp:45, watts:72, used:1024, total:8192})),
      tasks:{coverage:'ok',containers:[],processes:[]},
      fabric:{links:[{id:6,eth:2,ethUp:id===12?1:2,down:id===12?['ETH 1/9','UB 0/1']:[],neighbors:[],cross:[],clos:[]}]}
    }
  }));
  hosts[0].data.faults={at:time,cards:{6:[{code:'0xA1234567',severity:2,info:'node type=Demo, sensor type=RAS, event state=<input error>'}]}};
  return {rows,snapshot:{time,hosts},fresh:true,busy:false,saved:true,interval:2,revision:1};
}

async function check(browser,viewer) {
  const p=await browser.newPage({viewport:{width:1440,height:900}});
  p.setDefaultTimeout(5000);
  const errors=[],state=sample(),original=structuredClone(state.snapshot);
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>{
    const req=r.request(),url=new URL(req.url());
    if(url.origin!==origin||req.method()!=='GET') {errors.push('Unexpected request');return r.abort()}
    if(url.pathname==='/')return r.fulfill({path:path.join(root,viewer?'viewer.html':'desktop.html'),contentType:'text/html'});
    if(/^\/(api|view)\/state\//.test(url.pathname)){
      const {snapshot,rows,...meta}=state;
      const rev=+url.pathname.split('/').pop();
      return r.fulfill({json:rev===0?state:rev===meta.revision?meta:{...meta,delta:snapshot}});
    }
    if(/\/recent\//.test(url.pathname))return r.fulfill({json:{reset:true,rows:[{at:original.time,util:10,events:[],rates:{}}]}});
    if(/\/(frame|history)\//.test(url.pathname))return r.fulfill({json:original});
    if(url.pathname!=='/favicon.ico'&&!url.pathname.startsWith('/view/alive'))errors.push('Unexpected endpoint');
    return r.fulfill({status:204});
  });
  await p.goto(origin+'/#'+(viewer?'1'.repeat(48):'fabric'));
  const drawer=p.locator('#real-drawer'), alerts=drawer.locator('.rd-alerts');
  const red=p.locator('.room .r-alarm');
  await red.click();
  assert(await drawer.isVisible(),'a single click on the red count must open alert details');
  assert(!await p.locator('.map-tip').isVisible());
  assert.match(await drawer.innerText(),/Server 11/);
  assert.match(await alerts.innerText(),/卡 6[\s\S]*0xA1234567[\s\S]*<input error>[\s\S]*卡 7/);
  assert(!await alerts.locator('input').count());
  assert.match(await alerts.innerText(),/未.*故障码/);
  const h=state.snapshot.hosts[0];
  h.at+=2000;state.revision++;state.snapshot.time=h.at;
  h.data.cards.forEach(c=>c.health='OK');
  await alerts.getByText(/未见.*告警/).waitFor();
  assert(!await red.count());
  assert(!/0xA1234567/.test(await drawer.innerText()));
  await p.keyboard.press('Escape');
  await p.locator('.room .r-port-alert').focus();
  await p.keyboard.press('Enter');
  assert.match(await drawer.innerText(),/Server 12/);
  assert.match(await alerts.innerText(),/卡 6[\s\S]*ETH 1\/9/);
  assert.doesNotMatch(await alerts.innerText(),/UB 0\/1/);
  await drawer.locator('[data-dismiss]').click();
  await p.locator('.room .r-rack[data-host="11"]').click();
  assert(await p.locator('.map-tip').isVisible());
  assert(!await drawer.isVisible());
  await p.locator('#history-open').click();
  await red.click();
  assert.match(await alerts.innerText(),/0xA1234567/);
  assert.match(await drawer.innerText(),/回放/);
  await p.keyboard.press('Escape');
  await p.locator('.room .r-rack[data-host="12"]').dblclick();
  await p.locator('#port-choice').waitFor();
  assert.equal(await p.locator('#port-choice').inputValue(),'12');
  assert.deepEqual(errors,[]);
  await p.close();
}
(async()=>{
  const b=await chromium.launch({channel:'msedge',headless:true});
  try{await check(b,false);await check(b,true)}finally{await b.close()}
  console.log('PASS rack alerts, health refresh, port warning, keyboard, replay and read-only view');
})().catch(e=>{console.error(e);process.exitCode=1});
