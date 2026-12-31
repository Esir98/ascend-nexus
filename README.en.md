<h1 align="center"><img src="docs/images/nexus.svg" width="34" height="34" alt=""> Ascend Nexus</h1>

<p align="center"><strong>See Ascend NPU load, network traffic and the containers behind each workload on one map.</strong></p>

<p align="center">
  <a href="https://esir98.github.io/ascend-nexus/"><strong>▶ Live Demo</strong></a> ·
  <a href="https://github.com/Esir98/ascend-nexus/releases/tag/v1.1.0"><strong>Download v1.1.0 · Windows x64</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#read-only-lan-sharing">LAN sharing</a> ·
  <a href="README.md">简体中文</a>
</p>

<a href="https://esir98.github.io/ascend-nexus/">
<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/ub.webp">
  <img src="docs/images/topology.gif" width="100%" alt="Simulated UB, UBoE and NFS traffic. Selecting the UB link between Server 11 and Server 12 shows per-card rates, timestamps and a history chart.">
</picture>
</a>

<p align="center">Demo · UB traffic by card · <a href="docs/images/ub.webp">View still image</a></p>

All previews use synthetic data. On a connected cluster, pulses appear only when the collector measures traffic. Blue lines show UB, teal lines show UBoE / Ethernet and purple lines show NFS.

## Try the demo

[**Open Live Demo**](https://esir98.github.io/ascend-nexus/) to explore nine simulated servers and 72 NPUs. All samples are generated in your browser. The demo never connects to your devices.

| Try this in the demo | What you can see |
| --- | --- |
| Click the red **⚠ 2** on Server 17 | Two affected cards, simulated fault codes, severity and details |
| Click the yellow triangle on Server 18 | The offline Ethernet port and its card |
| Select the blue line between Server 11 and Server 12, then pick a card | Bidirectional rates, sample time and a replayable history for this card |
| Open **性能诊断** | Switch between NPU Util, AI Core and AI Cube and compare the latest value, 30-second average and sampled peak |

![Simulated alerts DEMO-01 and DEMO-02 for cards 2 and 5 on Server 17](docs/images/alerts.webp)

## Download and upgrade

[Windows x64 bundle](https://github.com/Esir98/ascend-nexus/releases/download/v1.1.0/Ascend-Nexus-v1.1.0-windows-x64.zip) · [Standalone EXE](https://github.com/Esir98/ascend-nexus/releases/download/v1.1.0/Ascend-Nexus.exe) · [SHA-256 checksums](https://github.com/Esir98/ascend-nexus/releases/download/v1.1.0/SHA256SUMS.txt) · [Changelog](CHANGELOG.md)

Run **Ascend-Nexus.exe**. Select **先体验演示** for a tour or [connect your devices](#quick-start). The interface is in Simplified Chinese. To upgrade from v1.0, quit from the system tray, replace the executable and restart. Your clusters, layouts and Windows credentials are preserved. In-memory playback starts over.

![Built-in demo showing the cluster map, NPU utilization, throughput and three benchmark jobs](docs/images/demo.webp)

## Investigate a workload

### Which card is falling behind?

Select the 30-second average. Card 5 on Server 13 shows **16%** utilization against **69%** for its peers. The heatmap highlights the gap, and the panel lists the sample count and container. Check work distribution and synchronization waits before drawing conclusions about hardware health.

![Synthetic diagnostics showing a slow-card warning on Server 13, a persistent queue on Server 12 and mismatched P/D settings](docs/images/diagnostics.webp)

### Which container has a queue?

The Decode container `decode_blue` on Server 12 has **48 running requests, 7 waiting** and **94% KV cache usage**. Compare connector settings, link priorities and throughput on both sides. Confirm the actual Prefill and Decode pairing and network route separately.

![Synthetic inference view mapping the request entry point, Prefill and Decode containers to concurrency, throughput and KV measurements](docs/images/services.webp)

### Who is reading from shared storage?

Select the purple line. In this sample, Server 15 reads at **533 MB/s** from Server 19. The panel shows the export, mount point and processes with open files. Rates are measured per mount and cannot be attributed to individual files.

![Simulated NFS read activity between Server 15 and Server 19, with a model file open in the inference_lab container](docs/images/nfs.webp)

## Quick start

[Sample CSV](examples/nodes.csv) · [Sample cluster](examples/lab.nexus)

A single Windows x64 executable serves the embedded UI at [127.0.0.1:38647](http://127.0.0.1:38647/#fabric), collects read-only measurements over SSH using Rust and lives in the system tray. The release needs no Python, Node.js, Rust toolchain, cloud account or separate SSH client.

1. Run **Ascend-Nexus.exe**. If the demo is open, select **退出模拟演示** and open **管理设备**.
2. Enter a cluster name and paste one IPv4 address per line. You can also import a UTF-8 CSV with columns `host,port,group,name,rack` or review a colleague's `.nexus` file. Use simple fields without quoted delimiters. Replace the documentation addresses in examples before use. Click **保存并配置连接** to save the list.
3. Select **录入或更新凭据** for each group. Enter the SSH username and password only in the Windows prompt. Credentials are local to this Windows user and cluster.
4. Obtain ED25519 host fingerprints from an administrator or a trusted console using `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. Paste a fingerprint per host or use one `IPv4:port SHA256:…` pair per line. Verify the entries before continuing. Existing exact endpoint keys in `known_hosts` are respected. Never accept an unverified replacement key.
5. Click **进入大屏**. Click the tray icon to reopen the UI, or right-click to quit. Closing a browser tab leaves monitoring running.

## Read-only LAN sharing

One PC runs the collector. Colleagues on the same subnet only need a browser. Sharing is off by default.

1. On the host, select **局域网共享**, check the interface and allowed subnet, and choose one day (default), one week, one calendar month or permanent.
2. Confirm the network is trusted. Click **开启只读共享** and **复制链接**. Privately send the entire link, including the part after `#`, to authorized viewers.
3. Select **共享中** or **共享待恢复** and click **关闭共享** to revoke access. Switching or reconfiguring the cluster also revokes the link.

> [!IMPORTANT]
> Viewers see real IP addresses, models, containers, NFS paths, alerts and playback from the start of sharing. They cannot manage devices, change layouts or trigger a scan. Anyone on the allowed subnet with the full link can view the dashboard over unencrypted HTTP. Use a trusted network and never publish or forward the link or port.

AI Core and AI Cube readings appear when the host collects them. The operator UI stays on loopback port 38647. The viewer uses TCP 38648 on the selected IPv4 address. The app does not change firewall rules. Closing a tab keeps sharing active. Timed links expire at the deadline or when you quit. A calendar month ends on the corresponding day next month or its last day. Permanent links are saved in Windows Credential Manager for the current user. The host must be running. The same link resumes when the cluster, network interface and address match again.

## Data and sharing

Use **管理设备** to switch clusters, edit inventory and manage preferences. One cluster is monitored at a time. Up to 32 clusters and 254 endpoints per cluster are supported by the schema. Scale depends on host response time. The setup supports custom SSH ports and repeated IPv4 suffixes across subnets.

Under **编辑布局**, drag nodes, select servers by click or marquee, assign racks, confirm UB pairs or add switches and NAS nodes. Manual links never produce synthetic traffic. Observed neighbors, mounts and service metrics depend on available commands and permissions.

**导出 .nexus** exports real endpoint addresses, names, grouping, manual relationships, layout and thresholds. Share only with authorized recipients. **导出脱敏模板** substitutes documentation endpoints and generated names. Topology structure remains visible. Neither exports credentials, host trust or samples. Never distribute your local application data, credential store or production screenshots.

Local application data lives in `%USERPROFILE%\AppData\Local\AscendNexus`. The loopback UI is intended for a trusted single-user desktop. Do not expose or forward its port. The in-memory history is limited to 30 minutes or 16 MiB of compressed frames and index. Reconfiguring or restarting clears playback.

## Host requirements and limitations

Linux with Bash, SSH password authentication, ED25519 host keys and read access to the required tools. NPU readings rely on compatible npu-smi output. Optional Docker, hccn_tool, jq, ss and curl support additional views. When a service is starting, an optional on-host check reads the end of eligible logs and reports only a phase label. Fault details depend on the driver. Missing readings are not evidence of idle resources or failed links. The diagnostics are heuristics. A shared switch, a matching model and connector, or an open file cannot identify the physical route or content of an individual transfer. Support for older card and firmware variants needs local validation.

## Build

On Windows use stable Rust with MSVC and rc or GNU and windres, plus Node.js 20+. Run from the project directory.

~~~powershell
node build.mjs
node checks/portable.cjs
node checks/sharing.cjs
node checks/ports.cjs
node checks/heat-window.cjs
cargo test --release --locked
cargo build --release --locked
~~~

With Playwright and Edge installed, run `node checks/alerts.cjs` to exercise alerts, refresh, playback and read-only viewing with synthetic data.

The default output is `target\release\ascend-nexus.exe`. Regenerate the frontend after UI changes. Live inventory tests are opt-in.

Build the standalone demo with `node build.mjs --demo` and run `node checks/demo.cjs` to verify it. The generated site in `target/pages/` contains the simulation only.

[Apache-2.0](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
