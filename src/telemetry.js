(() => {
  'use strict';

  const step = 3;
  let seconds = 0;
  const round1 = n => Math.round(n * 10) / 10;
  const memPercent = (tenthsGB, count) => tenthsGB * 10 / (64 * count);
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const wave = (period, phase = 0) => Math.sin(seconds * 2 * Math.PI / period + phase);
  const age = elapsed => {
    const m = Math.floor(elapsed / 60);
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  };

  // Each row describes one host, including the nominal load per occupied card.
  const hosts = [
    // id, status, role, model, TP, port, minutes up, container, util %, GB, tok/s
    [11, 'service', 'Prefill', 'DeepSeek-R1', 8, 8000, 782, 'vllm_prefill', 87, 53, 8260],
    [12, 'service', 'Decode', 'DeepSeek-R1', 8, 8001, 781, 'vllm_decode', 93, 58, 3840],
    [13, 'bench', '混合压测', 'DeepSeek-V3.1', 8, 8000, 126, 'demo_bench', 91, 50, 2780],
    [14, 'idle', '空闲', '', 0, 0, 1850, 'model_lab', 0, 0, 0],
    [15, 'service', '混合推理', 'Qwen3-235B', 8, 8100, 337, 'vllm_qwen', 69, 41, 3620],
    [16, 'bench', '混合压测', 'Qwen3-235B', 8, 8080, 145, 'vllm_qwen', 83, 44, 4960],
    [17, 'service', '混合推理', 'Qwen3-Next', 8, 8000, 894, 'vllm_next', 76, 36, 5730],
    [18, 'bench', 'Decode', 'Qwen3-32B', 4, 8001, 75, 'mooncake_decode', 95, 34, 3780],
    [19, 'idle', '空闲', '', 0, 0, 543, 'npu_dev', 0, 0, 0],
    [20, 'idle', '空闲', '', 0, 0, 347, 'model_lab', 0, 0, 0],
    [21, 'offline', '离线', '', 0, 0, 0, '', 0, 0, 0]
  ];
  const profiles = new Map();
  const devices = hosts.map(([id, status, role, model, tp, port, minutes, name, busy, gb, rate]) => {
    profiles.set(id, {minutes, busy, gb, rate});
    return {
      id, status, role, model, tp, port,
      cards: Array.from({length: 8}, (_, id) => ({id})),
      containers: name ? [{name, image: 'vllm-ascend:nightly', state: tp ? 'running' : 'stopped'}] : []
    };
  });
  const tasks = [
    {id: 13, tool: 'AISBench', progress: 78, total: 7200, batch: 64, input: 4096, output: 1024, virtual: false},
    {id: 16, tool: 'vLLM Bench', progress: 52, total: 5400, batch: 96, input: 2048, output: 512, virtual: false},
    {id: 18, tool: 'AISBench', progress: 34, total: 4500, batch: 48, input: 8192, output: 1024, virtual: true}
  ];
  for (const task of tasks) {
    const d = devices.find(d => d.id === task.id);
    task.model = d.model;
    task.elapsed = task.total * task.progress / 100;
    const ais = task.tool === 'AISBench';
    d.containers.push({
      name: ais ? 'aisbench_client' : 'vllm_bench', image: ais ? 'aisbench:latest' : 'vllm-ascend:nightly',
      state: 'running', age: age(task.elapsed)
    });
  }

  const stats = {total: devices.length, cards: devices.length * 8};
  function sample() {
    const load = 3.5 * wave(97) + 2.8 * wave(31) + 2 * wave(14);
    let online = 0, services = 0, free = 0, util = 0, memTenths = 0, power = 0, throughput = 0;
    for (const d of devices) {
      const {minutes, busy, gb, rate} = profiles.get(d.id);
      const up = d.status !== 'offline';
      const variation = load + 4 * wave(51, d.id);
      d.uptime = up ? age(minutes * 60 + seconds) : '—';
      if (up) d.containers[0].age = d.uptime;
      d.free = up ? d.cards.length - d.tp : 0;
      d.queue = d.tp ? Math.max(0, Math.round((busy - 68) / 3 + variation)) : 0;
      d.kv = d.tp ? Math.round(0.8 * busy + 6 * wave(73, d.id)) : 0;
      d.throughput = d.tp ? Math.round(rate * (1 + variation / 100)) : 0;
      let deviceUtil = 0, deviceMemTenths = 0;
      for (const c of d.cards) {
        const active = c.id < d.tp;
        const phase = d.id + c.id * 2.4;
        c.util = active ? clamp(Math.round(busy + variation + 6 * wave(17, phase)), 0, 100) : 0;
        c.mem = active ? round1(gb + 1.5 * wave(118) + wave(61, phase)) : 0;
        c.temp = up ? Math.round(34 + 0.43 * c.util + 2 * wave(79, phase)) : 0;
        c.power = up ? Math.round(44 + 3.2 * c.util + 4 * wave(19, phase)) : 0;
        deviceUtil += c.util;
        // Keep card sums exact at the displayed 0.1 GB resolution.
        deviceMemTenths += Math.round(c.mem * 10);
        power += c.power;
      }
      d.util = Math.round(deviceUtil / d.cards.length);
      d.memPct = Math.round(memPercent(deviceMemTenths, d.cards.length));
      if (up) online++;
      if (d.status === 'service') services++;
      util += deviceUtil;
      memTenths += deviceMemTenths;
      free += d.free;
      throughput += d.throughput;
    }
    const count = online * 8;
    Object.assign(stats, {online, services, free, throughput, util: round1(util / count),
      memPct: round1(memPercent(memTenths, count)), power: round1(power / 1000)});
    for (const t of tasks) {
      if (t.elapsed === t.total) continue;
      const d = devices.find(d => d.id === t.id);
      t.throughput = d.throughput;
      t.tpot = round1(t.batch * 1000 / t.throughput);
      t.ttft = t.virtual ? 0 : Math.round(t.input * 0.09 + 34 + 12 * wave(43, t.id));
      d.containers[1].age = age(t.elapsed);
    }
  }
  sample();

  // Each time window keeps only its own 60 samples. Seed a simulated past for first paint.
  const intervals = {'15m': 15, '1h': 60, '24h': 1440};
  const history = {};
  for (const [range, interval] of Object.entries(intervals)) {
    const h = history[range] = {util: [], memPct: [], power: [], throughput: []};
    for (let i = 59; i >= 0; i--) {
      const s = Math.sin, x = i * (1 + Math.log(interval / 15) / 16);
      const demand = 5 * s(x * 0.51) - 4 * s(x * 0.27) - 3.6 * s(x * 1.8) - 0.22 * i;
      const memory = 3 * s(x * 0.3) + 2 * s(x * 0.56) + 1.2 * s(x * 1.87);
      h.util.push(round1(stats.util + demand));
      h.memPct.push(round1(stats.memPct + memory));
      h.power.push(round1(stats.power + 0.13 * demand + 0.96 * s(x*0.77) + .34 * s(x*2.47)));
      const requests = .12 * s(x*.35) - .08 * s(x*.15) + .06 * s(x*.86) - .032 * s(x*2.45);
      h.throughput.push(Math.round(stats.throughput * (1 + requests - .0036*i)));
    }
  }
  function tick() {
    seconds += step;
    for (const t of tasks) {
      if (t.elapsed === t.total) continue;
      t.elapsed = Math.min(t.total, t.elapsed + step);
      t.progress = Math.floor(t.elapsed * 1000 / t.total) / 10;
      if (t.elapsed === t.total) {
        const d = devices.find(d => d.id === t.id);
        d.containers[1].state = 'stopped';
        d.containers[1].age = age(t.elapsed);
        Object.assign(d, {status: 'idle', role: '空闲', model: '', port: 0, tp: 0});
      }
    }
    sample();
    for (const [range, h] of Object.entries(history)) {
      for (const [key, values] of Object.entries(h)) {
        if (seconds % intervals[range] === 0) {
          values.shift();
          values.push(stats[key]);
        } else values[59] = stats[key];
      }
    }
  }
  window.NexusSim = {devices, tasks, stats, series: range => history[range] || history['15m'], tick};
})();
