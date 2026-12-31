'use strict';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const sim = window.NexusSim;
const device = id => sim.devices.find(d => d.id === Number(id));
const job = id => sim.tasks.find(t => t.id === Number(id));
const fmt = n => n.toLocaleString('en-US');
const pad = n => String(n).padStart(2, '0');
const clockText = (t, seconds=true) => [t.getHours(),t.getMinutes(),...(seconds ? [t.getSeconds()] : [])].map(pad).join(':');
const elapsed = s => [Math.floor(s/3600), Math.floor(s%3600/60), Math.floor(s%60)].map(pad).join(':');
const ip = d => '192.0.2.' + d.id;
const statuses = {
  service: {color:'#4b9cff',label:'推理服务'},
  bench:   {color:'#ae83ff',label:'压测中'},
  idle:    {color:'#27d8aa',label:'空闲'},
  offline: {color:'#8190aa',label:'离线'}
};
const statusTag = d => `<span class="status" style="--c:${statuses[d.status].color}"><i class="dot"></i>${statuses[d.status].label}</span>`;
const workload = d => job(d.id)?.virtual && d.status==='bench' ? '虚拟 Decode' : d.role;
const jobColors = ['#539cff','#a582ff','#2edac0'];
const icons = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.4"/><rect x="14" y="3" width="7" height="7" rx="1.4"/><rect x="3" y="14" width="7" height="7" rx="1.4"/><rect x="14" y="14" width="7" height="7" rx="1.4"/>',
  servers: '<rect x="2.5" y="3" width="19" height="7" rx="2"/><rect x="2.5" y="14" width="19" height="7" rx="2"/><path d="M6 6.5h.2M6 17.5h.2M14 6.5h4M14 17.5h4"/>',
  gauge: '<path d="M4.2 18a10 10 0 1 1 15.6 0H4.2ZM12 6v1M5 12h1m12 0h1m-7 2 4-5"/><circle cx="12" cy="14" r="1"/>',
  history: '<path d="M3 5v5h5M3.5 10a9 9 0 1 1 1.1 7M12 7v5l3.5 2"/>',
  expand: '<path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/>',
  shrink: '<path d="M3 9h6V3m6 0v6h6m0 6h-6v6m-6 0v-6H3"/>',
  pause:'<path d="M8 5v14M16 5v14" stroke-width="4"/>',
  play:'<path d="m6 4 13 8-13 8Z" fill="currentColor"/>',
  cpu:'<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 5V2m6 3V2M9 22v-3m6 3v-3M5 9H2m3 6H2m20-6h-3m3 6h-3"/>',
  memory:'<rect x="2" y="5" width="20" height="13" rx="2"/><path d="M6 9v5m4-5v5m4-5v5m4-5v5M6 19v2m4-2v2m4-2v2m4-2v2"/>',
  power:'<path d="m13.5 2-10 12H11l-1 8L21 9h-8.2Z"/>',
  network:'<path d="M12 8v4M5 16v-4h14v4"/><rect x="8" y="2" width="8" height="6" rx="1.3"/><rect x="1.5" y="16" width="7" height="6" rx="1.3"/><rect x="15.5" y="16" width="7" height="6" rx="1.3"/>',
  topology:'<path d="M12 6v5m-7 5 5-3m4 0 5 3"/><circle cx="12" cy="4" r="2.5"/><circle cx="4" cy="18" r="2.5"/><circle cx="20" cy="18" r="2.5"/><circle cx="12" cy="12" r="2.5"/>',
  grid:'<path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z"/>',
  flow:'<path d="M3 7h17l-4-4m5 14H4l4 4"/>',
  minus:'<path d="M5 12h14"/>', plus:'<path d="M5 12h14M12 5v14"/>',
  focus:'<path d="M3 8V5a2 2 0 0 1 2-2h3m8 0h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3m-8 0H5a2 2 0 0 1-2-2v-3"/><circle cx="12" cy="12" r="3"/>',
  activity:'<path d="M2 12h5l3-9 4 18 3-9h5"/>',
  down:'<path d="m6 9 6 6 6-6"/>',chevron:'<path d="m9 5 7 7-7 7"/>',
  radio:'<circle cx="12" cy="12" r="2.4" fill="currentColor"/><path d="M7 7a7 7 0 0 0 0 10M17 7a7 7 0 0 1 0 10M4 4a11 11 0 0 0 0 16M20 4a11 11 0 0 1 0 16"/>',
  upRight:'<path d="M5 19 19 5M6 5h13v13"/>', downRight:'<path d="m5 5 14 14M6 19h13V6"/>',
  close:'<path d="M5 5 19 19M19 5 5 19"/>', search:'<circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>',
  box:'<path d="m12 2 9 5v10l-9 5-9-5V7Zm0 20V12l9-5m-9 5L3 7m5-2.7 9 5"/>',
  warn:'<path d="M10.3 4a2 2 0 0 1 3.4 0l8.1 14a2 2 0 0 1-1.8 3H4a2 2 0 0 1-1.8-3ZM12 10v4m0 3h.1"/>',
  check:'<circle cx="12" cy="12" r="9"/><path d="m7.5 12 3 3 6-6"/>',
  info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.1"/>',
  clock:'<circle cx="12" cy="12" r="9.5"/><path d="M12 6v6l4 2"/>',
  chip:'<path d="M3 3h18v18H3zM7 16v-4m5 4V7m5 9v-6"/>',
  speed:'<path d="M3 19h18M5 15v-4m5 4V6m5 9V9m5 6V3"/>',
  bolt:'<path d="m4 15 5-6 5 4 6-8m-6 0h6v6"/>'
};
function icon(name) {
  return `<svg class="ico" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}
$$('[data-ico]').forEach(el => el.outerHTML = icon(el.dataset.ico));
