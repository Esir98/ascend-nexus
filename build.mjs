// Only the local operator page gets the device manager and write operations.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
const demo=process.argv.includes('--demo');
const read=name=>readFileSync(new URL('./src/'+name,import.meta.url),'utf8').trim();
function render(mode){
  const css=['base','topology','style','details','real','manage','console','interconnect','operations','diagnostics'];
  if(mode!=='demo')css.push('share');
  const transport={demo:['live-demo'],viewer:['viewer'],operator:['manage','local','share']};
  const scripts=['telemetry','icons','topology','dashboard','details',...transport[mode],
    'layout','interconnect','operations','diagnostics','real','app'];
  const js='const initialScan={time:0,hosts:[]};\n'+scripts.map(n=>read(n+'.js')).join('\n');
  let html=read('index.html')
    .replace('/* @css */',()=>css.map(n=>read(n+'.css')).join('\n'))
    .replace('/* @js */',()=>js);
  if(mode!=='operator'){
    html=html.replaceAll('优先采样卡','查看卡').replaceAll('轮询 · 点卡聚焦','轮询 · 点卡查看');
  }
  if(mode==='viewer'){
    html=html.replace(/<title>.*?<\/title>/,'<title>Ascend Nexus · 只读大屏</title>')
      .replace(/<button [^>]*id="manage-devices".*?<\/button>/,'<span class="nx-viewonly">局域网 · 只读</span>')
      .replace(/<button [^>]*id="demo-toggle".*?<\/button>/,'')
      .replace('尚未采集或驱动未提供','仅在主机按需采集时可用，当前缺少样本')
      .replace('请在管理设备中录入本机凭据并核验 SSH 主机指纹。','请联系共享发起人核实设备状态。');
    if(html.includes('/api/')||html.includes('127.0.0.1')||html.includes('id="manage-devices"'))throw Error('operator code in viewer');
  }
  return html;
}
const write=(file,data)=>writeFileSync(new URL(file,import.meta.url),data);
mkdirSync(new URL('./target/',import.meta.url),{recursive:true});
if(demo){
  const html=render('demo').replace("connect-src 'self'","connect-src 'none'")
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
  console.log('target/pages/index.html',Buffer.byteLength(html),'bytes');
}else{
  const html=render('operator');
  write('./Ascend-Nexus.html',html);
  write('./target/desktop.html',html);
  write('./target/viewer.html',render('viewer'));
  console.log('Ascend-Nexus.html',Buffer.byteLength(html),'bytes');
}
