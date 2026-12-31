// Embed the frontend in one offline document, ready for Rust's include_str!().
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
const read = name => readFileSync(new URL('./src/' + name, import.meta.url), 'utf8').trim();
const initial={time:0,hosts:[]};
const render = initial => read('index.html')
  .replace('/* @css */', () => ['base.css','topology.css','style.css','details.css','real.css','manage.css','console.css','interconnect.css','operations.css','diagnostics.css'].map(read).join('\n'))
  .replace('/* @js */', () => 'const initialScan='+JSON.stringify(initial).replaceAll('<','\\u003c')+';\n'+
    ['telemetry.js','icons.js','topology.js','dashboard.js','details.js','manage.js','layout.js','interconnect.js','operations.js','diagnostics.js','real.js','app.js'].map(read).join('\n'));
const html = render(initial);
writeFileSync(new URL('./Ascend-Nexus.html', import.meta.url), html);
mkdirSync(new URL('./target/', import.meta.url),{recursive:true});
writeFileSync(new URL('./target/desktop.html', import.meta.url), render({time:0,hosts:[]}));
console.log('Ascend-Nexus.html', Buffer.byteLength(html), 'bytes');
