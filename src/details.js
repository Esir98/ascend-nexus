;(() => {
  const drawer = $('#drawer');
  // Preserve each simulated job's original parallelism after it releases its cards.
  const jobTp = new Map(sim.tasks.map(t => [t.id, device(t.id).tp]));
  let current, bindings = [], lastEvents = '';

  // Hold on to the displayed nodes while the simulated readings change.
  function bind(read, bar = false) {
    const index = bindings.push({read, bar}) - 1;
    return bar ? `<i data-meter="${index}"></i>` : `<span data-meter="${index}"></span>`;
  }

  function track(read) {
    return `<span class="dr-track" aria-hidden="true">${bind(read, true)}</span>`;
  }

  function heading(symbol, label, extra = '') {
    return `<div class="dr-heading"><h3>${icon(symbol)}${label}</h3>${extra}</div>`;
  }

  function link(action, label) {
    return `<button class="dr-link" data-dr="${action}">${label}${icon('chevron')}</button>`;
  }

  function summary(label, value, unit = '') {
    return `<div><span>${label}</span><strong>${value}<small>${unit}</small></strong></div>`;
  }

  function cards(d) {
    const rows = d.cards.map(c => `
      <tr>
        <th scope="row"><i class="dot" style="color:${c.id < d.tp ? statuses[d.status].color : statuses.idle.color}"></i>${pad(c.id)}</th>
        <td><div class="dr-gauge">${track(() => c.util)}${bind(() => c.util + '%')}</div></td>
        <td><div class="dr-gauge dr-hbm">${track(() => c.mem / 64 * 100)}${bind(() => c.mem.toFixed(1))}</div></td>
        <td>${bind(() => c.temp + '°C')}</td>
        <td>${bind(() => c.power + ' W')}</td>
      </tr>`).join('');
    return `<section>
      ${heading('cpu', '单卡监控', '<span>8 卡 · 每卡 64 GB</span>')}
      <div class="dr-table"><table aria-label="单卡监控">
        <thead><tr><th>卡号</th><th>利用率</th><th>显存 / GB</th><th>温度</th><th>功率</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </section>`;
  }

  function service(d) {
    const pd = pdHosts.includes(d.id);
    const t = job(d.id);
    const action = pd ? link('pd', '查看 PD 链路') : t ? link('job', t.progress === 100 ? '压测结果' : '压测详情') : '';
    if (!d.tp) return `<section>${heading('activity', '推理服务', action)}
      <p class="dr-note">${icon('check')}当前没有推理服务，卡 0–7 均可用。</p></section>`;
    return `<section>
      ${heading('activity', '推理服务', action)}
      <div class="dr-surface">
        <div class="dr-row"><strong>${d.model}</strong><span class="dr-chip">${workload(d)}</span><span class="dr-end">TP ${d.tp}</span></div>
        <div class="dr-sub">vLLM-Ascend · ${ip(d)}:${d.port} · 卡 0–${d.tp-1}</div>
        <div class="dr-sub">服务容器 · ${d.containers[0].name}</div>
        <div class="dr-summary dr-mini">
          ${summary('吞吐量',bind(() => fmt(d.throughput)),'tok/s')}
          ${summary('KV Cache',bind(() => d.kv),'%')}
          ${summary('排队请求',bind(() => d.queue))}
        </div>
        ${pd ? `<div class="dr-ub" title='ASCEND_GLOBAL_RESOURCE_CONFIG={"comm_resource_config.link_priority":"PEER2PEER"}'>
          ${icon('flow')}<span>Mooncake · Hixl · UB</span><code>PEER2PEER</code></div>` : ''}
        ${t ? `<button class="dr-action" data-dr="job">${icon('gauge')}${t.tool}
          ${track(() => t.progress)}${bind(() => t.progress.toFixed(1) + '%')}${icon('chevron')}</button>` : ''}
      </div>
    </section>`;
  }

  function containers(d) {
    return `<section>
      ${heading('box', '容器', `<span>${d.containers.filter(c => c.state === 'running').length} / ${d.containers.length} 运行中</span>`)}
      <div class="dr-surface dr-list">${d.containers.map(c => `
        <div class="dr-row"><div><strong>${c.name}</strong><div class="dr-sub">${c.image}</div></div>
        <div class="dr-end">${c.state === 'running' ? `<span class="dr-ok">运行中</span><div class="dr-sub">${bind(() => c.age)}</div>` : '已停止'}</div></div>`).join('')}
      </div>
    </section>`;
  }

  function deviceBody(d) {
    if (d.status === 'offline') return `
      <div class="dr-offline">${icon('warn')}<strong>设备连接中断</strong>
      <p>暂时无法读取 8 张卡的状态、容器和推理服务。<br>该设备的卡未计入空闲资源。</p></div>`;
    return `<div class="dr-surface dr-summary">
      ${summary('平均利用率', bind(() => d.util), '%')}
      ${summary('显存使用率', bind(() => d.memPct), '%')}
      ${summary('总功耗', bind(() => (d.cards.reduce((p,c) => p + c.power,0)/1000).toFixed(2)), 'kW')}
      ${summary('空闲卡', d.free, '/ 8')}
    </div>${cards(d)}${service(d)}${containers(d)}`;
  }

  function taskBody(d, t) {
    const done = t.progress === 100;
    const color = jobColors[sim.tasks.indexOf(t)];
    return `
      <div class="dr-surface dr-progress" style="--task:${color}">
        <div class="dr-row"><strong>${t.model}</strong><b class="dr-end">${bind(() => t.progress.toFixed(1) + '%')}</b></div>
        ${track(() => t.progress)}
        <div class="dr-row">已用 ${bind(() => elapsed(t.elapsed))}
          <span class="dr-end">${done ? '已完成' : '预计剩余 ' + bind(() => elapsed(t.total - t.elapsed))}</span>
        </div>
      </div>
      <section>${heading('activity', '性能指标', `<span>${done ? '最后一次采样' : '实时采样'}</span>`)}
        <div class="dr-surface dr-summary">
          ${summary('吞吐量',bind(() => fmt(t.throughput)),'tok/s')}
          ${summary('TTFT',t.virtual ? '—' : bind(() => t.ttft),t.virtual ? '' : 'ms')}
          ${summary('TPOT',bind(() => t.tpot.toFixed(1)),'ms')}
        </div>
      </section>
      <section>${heading('gauge', '压测参数')}
        <dl class="dr-params dr-surface">
          <div><dt>压测工具</dt><dd>${t.tool}</dd></div>
          <div><dt>模式</dt><dd>${t.virtual ? '虚拟 Decode' : '混合压测'}</dd></div>
          <div><dt>服务容器</dt><dd>${d.containers[0].name}</dd></div>
          <div><dt>压测容器</dt><dd>${d.containers[1].name}</dd></div>
          <div><dt>输入长度</dt><dd>${fmt(t.input)} tokens</dd></div>
          <div><dt>输出长度</dt><dd>${fmt(t.output)} tokens</dd></div>
          <div><dt>实际 Batch</dt><dd>${t.batch}</dd></div>
          <div><dt>并行策略</dt><dd>TP ${jobTp.get(t.id)}</dd></div>
        </dl>
        ${t.virtual ? `<p class="dr-note">${icon('info')}<span>MooncakeConnectorV2 使用本地虚拟 Prefill，跳过 P→D 传输。仅测 Decode 性能，不统计 TTFT。</span></p>` : ''}
      </section>
      <section>${heading('servers', '执行设备', link('device', '设备详情'))}
        <button class="dr-host dr-surface" data-dr="device">
          <span><strong>NPU-${d.id}</strong><span class="dr-sub">${ip(d)}</span></span>
          <span class="dr-end">${statusTag(d)}</span>${icon('chevron')}
        </button>
      </section>${done ? '' : cards(d)}`;
  }

  function events(id) {
    const entries = logs.filter(log => log.id === id).slice(0, 5);
    const key = entries.map(log => [log.time.getTime(), log.kind, log.text].join('|')).join('\n');
    if (key === lastEvents) return;
    lastEvents = key;
    const area = drawer.querySelector('.dr-events');
    area.replaceChildren();
    if (!entries.length) area.textContent = '暂无相关事件';
    for (const log of entries) {
      const line = document.createElement('div');
      line.innerHTML = `<time>${clockText(log.time)}</time><i class="dr-${log.kind}">${icon(log.kind)}</i><span></span>`;
      line.lastElementChild.textContent = log.text;
      area.append(line);
    }
  }

  function show(d, t, preserve = false) {
    if (!d) return;
    const scroll = preserve ? drawer.querySelector('.dr-scroll').scrollTop : 0;
    const action = preserve ? document.activeElement.dataset.dr : 'close';
    current = {d, t, status:d.status};
    lastEvents = null;
    bindings = [];
    const title = t ? '压测详情' : 'NPU-' + d.id;
    const sub = t ? `${t.tool} · NPU-${d.id}` : ip(d) + (d.status === 'offline' ? '' : ' · 已运行 ' + bind(() => d.uptime));
    const badge = t?.progress === 100 ? '<span class="dr-ok">已完成</span>' : statusTag(d);
    drawer.setAttribute('aria-label', title);
    drawer.innerHTML = `
      <div class="dr-top" style="--accent:${statuses[d.status].color}">
        <span class="dr-glyph">${icon(t ? 'gauge' : 'servers')}</span>
        <div><h2>${title}${badge}</h2><div class="dr-sub">${sub}</div></div>
        <span class="dr-sim">模拟数据</span>
        <button class="dr-close" data-dr="close" aria-label="关闭详情" title="关闭 (Esc)" autofocus>${icon('close')}</button>
      </div>
      <div class="dr-scroll">
        ${t ? taskBody(d, t) : deviceBody(d)}
        <section>${heading('history', '关联事件')}<div class="dr-events"></div></section>
      </div>`;
    drawer.querySelectorAll('[data-meter]').forEach(el => bindings[el.dataset.meter].el = el);
    if (!drawer.open) drawer.showModal();
    update();
    (drawer.querySelector(`[data-dr="${action}"]`) || drawer.querySelector('.dr-close')).focus({preventScroll:true});
    drawer.querySelector('.dr-scroll').scrollTop = scroll;
  }

  function update() {
    if (!drawer.open || !current) return;
    const {d,t,status} = current;
    if (d.status !== status) return show(d,t,true);
    for (const b of bindings) {
      const value = b.read();
      if (value === b.last) continue;
      b.last = value;
      if (b.bar) b.el.style.transform = `scaleX(${value/100})`;
      else b.el.textContent = value;
    }
    events(d.id);
  }

  drawer.addEventListener('click', e => {
    if (e.target === drawer && e.clientX < drawer.getBoundingClientRect().left) return drawer.close();
    const action = e.target.closest('[data-dr]')?.dataset.dr;
    if (action === 'close') drawer.close();
    if (action === 'device') show(current.d);
    if (action === 'job') show(current.d,job(current.d.id));
    if (action === 'pd') {
      drawer.close();
      go('overview');
      setMode('pd');
    }
  });
  drawer.addEventListener('close', () => {
    if (drawer.open) return;
    current = null;
    bindings = [];
    drawer.replaceChildren();
  });
  window.openDevice = id => show(device(id));
  window.openJob = id => { if (job(id)) show(device(id),job(id)); };
  window.updateDrawer = update;
})();
