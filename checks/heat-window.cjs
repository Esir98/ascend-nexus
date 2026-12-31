// Offline fixture. Use the frame clock for replay, never the wall clock.
const assert=require('node:assert/strict'),fs=require('node:fs');
const build=Function('window','icon',fs.readFileSync('src/diagnostics.js','utf8')+';return createDiagnostics');
const create=build({nexus:{limits:()=>({memory:95,busy:90,kv:90,peer:60})}},()=>'');
const diag=create({owner:()=>'',esc:String,chip:id=>'Server '+id,clockText:()=>''});
const card={id:5,util:29,aiCore:0,aiCube:16,used:32,total:64};
const analysis={avg:{5:1.9},peak:{5:29},samples:15,secs:28,slow:[{id:5,avg:1,peers:80,hits:14,samples:15,secs:28}],
 aiCore:{5:{avg:.1,peak:1,samples:9,secs:16}},aiCube:{5:{avg:8,peak:32,samples:5,secs:8}}};
function frame(c=card,a=analysis,at=1000){
  return diag.evaluate([{id:1,cards:[c],procs:[],at:1000,d:{workAt:1000,analysis:a}}],at);
}
const render=(...args)=>diag.view(frame(...args));
const heat=html=>html.split('class="dx-heat">')[1].split('</div>')[0];
const tap=dataset=>assert.equal(diag.handle({closest:()=>({dataset})}),true);
assert.equal(diag.needsExtended(),false);
assert.equal(diag.handle({closest:()=>null}),false);
assert.equal(diag.handle({closest:()=>({dataset:{dxStat:'invalid'}})}),false);
const live=heat(render());
assert.match(live,/class="lag"/);
assert.match(live,/最新 29% · 均值 1.9% · 采样峰值 29% · 15 次采样 · 跨度 28 秒/);
assert.match(live,/<small>5<\/small>29%/);
tap({dxStat:'avg'});
assert.match(heat(render()),/<small>5<\/small>1\.9%/);
assert.match(heat(render(card,{...analysis,spans:{5:{samples:3,secs:4}}})),/3 次采样 · 跨度 4 秒/);
tap({dxMetric:'aiCore'});
assert.equal(diag.needsExtended(),true);
const core=heat(render());
assert.match(core,/均值 0\.1% · 采样峰值 1% · 9 次采样 · 跨度 16 秒/);
assert.match(core,/<small>5<\/small>0\.1%/);
assert.doesNotMatch(core,/class="(lag|hot)"/);
assert.equal(frame().slow,1);
tap({dxStat:'latest'});
assert.match(heat(render()),/<small>5<\/small>0%/);
const missing=render({id:5,util:80},{avg:{5:80}});
assert.match(missing,/尚未采集或驱动未提供/);
assert.match(heat(missing),/<small>5<\/small>—/);
assert.doesNotMatch(heat(missing),/NaN|undefined|—%/);
tap({dxMetric:'aiCube'});
tap({dxStat:'peak'});
assert.match(heat(render()),/<small>5<\/small>32%/);
assert.equal(heat(render(card,analysis,7000)),'—');
assert.equal(heat(render(card,analysis,0)),'—');
assert.equal(heat(diag.view(diag.evaluate([{id:1,cards:[],procs:[],d:null}],1000))),'—');
tap({dxMetric:'util'});
assert.equal(diag.needsExtended(),false);
assert.match(heat(render()),/<small>5<\/small>29%/);
assert.match(heat(render(card,{avg:{5:1.9}})),/<small>5<\/small>—/);
console.log('PASS heatmap metrics, windows, precision, missing data and replay');
