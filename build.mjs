// Desktop and Pages share the renderer, but never the device manager or transport.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
const demo=process.argv.includes('--demo');
const read=name=>readFileSync(new URL('./src/'+name,import.meta.url),'utf8').trim();
const css=['base','topology','style','details','real','manage','console','interconnect','operations','diagnostics'];
const scripts=['telemetry','icons','topology','dashboard','details',...(demo?['live-demo']:['manage','local']),
  'layout','interconnect','operations','diagnostics','real','app'];
const js='const initialScan={time:0,hosts:[]};\n'+scripts.map(n=>read(n+'.js')).join('\n');
let html=read('index.html')
  .replace('/* @css */',()=>css.map(n=>read(n+'.css')).join('\n'))
  .replace('/* @js */',()=>js);
const write=(file,data)=>writeFileSync(new URL(file,import.meta.url),data);
mkdirSync(new URL('./target/',import.meta.url),{recursive:true});
if(demo){
  html=html.replace("connect-src 'self'","connect-src 'none'")
    .replace(/<title>.*?<\/title>/,'<title>Ascend Nexus · Live Demo · 模拟机房</title>')
    .replaceAll('SSH 已连接','模拟在线').replaceAll('现场确认','模拟配对').replaceAll('单卡实测','单卡模拟')
    .replace('aria-label="实测导航"','aria-label="模拟机房导航"')
    .replace('aria-label="实测详情"','aria-label="模拟设备详情"')
    .replace(/<button [^>]*id="manage-devices".*?<\/button>/,'<a class="real-btn" style="text-decoration:none" href="https://github.com/Esir98/ascend-nexus" rel="noreferrer">GitHub ↗</a>')
    .replace('id="demo-toggle">进入演示','id="demo-toggle">压测沙盘');
  if(!html.includes("connect-src 'none'")||/\bfetch\s*\(|\/api\/|127\.0\.0\.1|localhost|id="manage-devices"|\b(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)\d+\.\d+/.test(html)){
    throw Error('Public demo must contain only synthetic data and no API transport');
  }
  mkdirSync(new URL('./target/pages/',import.meta.url),{recursive:true});
  write('./target/pages/index.html',html);
  write('./target/pages/.nojekyll','');
}else{
  write('./Ascend-Nexus.html',html);
  write('./target/desktop.html',html);
}
console.log(demo?'target/pages/index.html':'Ascend-Nexus.html',Buffer.byteLength(html),'bytes');
