<h1 align="center"><img src="docs/images/nexus.svg" width="34" height="34" alt=""> Ascend Nexus</h1>

<p align="center"><strong>See Ascend NPU load, network traffic and the containers behind each workload on one map.</strong></p>

<p align="center">
  <a href="https://esir98.github.io/ascend-nexus/"><strong>▶ Live Demo</strong></a> ·
  <a href="https://github.com/Esir98/ascend-nexus/releases/latest"><strong>Download (x64)</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="README.md">简体中文</a>
</p>

<a href="https://esir98.github.io/ascend-nexus/">
<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/ub.webp">
  <img src="docs/images/topology.gif" width="100%" alt="Simulated UB, UBoE and NFS traffic. Selecting the UB link between Server 11 and Server 12 opens port rates, a history chart and the Prefill container.">
</picture>
</a>

<p align="center">Demo · UB traffic and tasks · <a href="docs/images/ub.webp">View still image</a></p>

All previews use synthetic data. On a connected cluster, pulses appear only when the collector measures traffic. Blue lines show UB, teal lines show UBoE / Ethernet and purple lines show NFS.

## Try the demo

[**Open Live Demo**](https://esir98.github.io/ascend-nexus/) to explore 9 simulated servers and 72 NPUs directly in your browser. Select the blue link between Server 11 and Server 12, then try **时间回溯** to replay traffic. The page generates every sample locally and never connects to your devices.

Download the [Windows bundle](https://github.com/Esir98/ascend-nexus/releases/download/v1.0/Ascend-Nexus-v1.0.0-windows-x64.zip), extract it and run **Ascend-Nexus.exe**. Choose **先体验演示** to explore the map, per-card readings and benchmark progress without connecting a server. The interface is in Simplified Chinese.

![Built-in demo showing the cluster map, NPU utilization, throughput and three benchmark jobs](docs/images/demo.webp)

## Investigate a workload

### Which card is falling behind?

On Server 13, card 5 averaged **16%** utilization over 30 seconds against **69%** for its peers. The heatmap highlights the gap, and the panel lists the sample count and container. Check work distribution and synchronization waits before drawing conclusions about hardware health.

![Synthetic diagnostics showing a slow-card warning on Server 13, a persistent queue on Server 12 and mismatched P/D settings](docs/images/diagnostics.webp)

### Which container has a queue?

The Decode container `decode_blue` on Server 12 has **48 running requests, 7 waiting** and **94% KV cache usage**. Compare connector settings, link priorities and throughput on both sides. Confirm the actual Prefill and Decode pairing and network route separately.

![Synthetic inference view mapping the request entry point, Prefill and Decode containers to concurrency, throughput and KV measurements](docs/images/services.webp)

### Who is reading from shared storage?

Select the purple line to see Server 15 reading at **735 MB/s** from Server 19. The panel shows the export, mount point and processes with open files. Rates are measured per mount and cannot be attributed to individual files.

![Simulated NFS read activity between Server 15 and Server 19, with a model file open in the inference_lab container](docs/images/nfs.webp)

## Quick start

[Sample CSV](examples/nodes.csv) · [Sample cluster](examples/lab.nexus)

A single Windows x64 executable serves the embedded UI at [127.0.0.1:38647](http://127.0.0.1:38647/#fabric), collects read-only measurements over SSH using Rust and lives in the system tray. The release needs no Python, Node.js, Rust toolchain, cloud account or separate SSH client.

1. Run **Ascend-Nexus.exe**. If the demo is open, select **退出模拟演示** and open **管理设备**.
2. Enter a cluster name and paste one IPv4 address per line. You can also import a UTF-8 CSV with columns `host,port,group,name,rack` or review a colleague's `.nexus` file. Use simple fields without quoted delimiters. Replace the documentation addresses in examples before use. Click **保存并配置连接** to save the list.
3. Select **录入或更新凭据** for each group. Enter the SSH username and password only in the Windows prompt. Credentials are local to this Windows user and cluster.
4. Obtain ED25519 host fingerprints from an administrator or a trusted console using `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. Paste a fingerprint per host or use one `IPv4:port SHA256:…` pair per line. Verify the entries before continuing. Existing exact endpoint keys in `known_hosts` are respected. Never accept an unverified replacement key.
5. Click **进入大屏**. Click the tray icon to reopen the UI, or right-click to quit. Closing a browser tab leaves monitoring running.

## Data and sharing

Use **管理设备** to switch clusters, edit inventory and manage preferences. One cluster is monitored at a time. Up to 32 clusters and 254 endpoints per cluster are supported by the schema. Scale depends on host response time. The setup supports custom SSH ports and repeated IPv4 suffixes across subnets.

Under **编辑布局**, drag nodes, select servers by click or marquee, assign racks, confirm UB pairs or add switches and NAS nodes. Manual links never produce synthetic traffic. Observed neighbors, mounts and service metrics depend on available commands and permissions.

**导出 .nexus** exports real endpoint addresses, names, grouping, manual relationships, layout and thresholds. Share only with authorized recipients. **导出脱敏模板** substitutes documentation endpoints and generated names. Topology structure remains visible. Neither exports credentials, host trust or samples. Never distribute your local application data, credential store or production screenshots.

Local application data lives in `%USERPROFILE%\AppData\Local\AscendNexus`. The loopback UI is intended for a trusted single-user desktop. Do not expose or forward its port. The in-memory history is limited to 30 minutes or 16 MiB of compressed frames and index. Reconfiguring or restarting clears playback.

## Host requirements and limitations

Linux with Bash, SSH password authentication, ED25519 host keys and read access to the required tools. NPU readings rely on compatible npu-smi output. Optional Docker, hccn_tool, jq, ss and curl support additional views. Missing readings are not evidence of idle resources or failed links. The diagnostics are heuristics. A shared switch, a matching model and connector, or an open file cannot identify the physical route or content of an individual transfer. Support for older card and firmware variants needs local validation.

## Build

On Windows use stable Rust with MSVC and rc or GNU and windres, plus Node.js 20+. Run from the project directory.

~~~powershell
node build.mjs
node checks/portable.cjs
cargo test --release --locked
cargo build --release --locked
~~~

The default output is `target\release\ascend-nexus.exe`. Regenerate the frontend after UI changes. Live inventory tests are opt-in.

Build the standalone demo with `node build.mjs --demo` and run `node checks/demo.cjs` to verify it. The generated site in `target/pages/` contains the simulation only.

[Apache-2.0](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)
