# Ascend Nexus

[简体中文](README.md) · [Sample cluster](examples/lab.nexus) · [Sample CSV](examples/nodes.csv)

A local Windows x64 dashboard for Ascend NPU servers. A single executable serves the embedded UI at [127.0.0.1:38647](http://127.0.0.1:38647/#fabric), collects read-only measurements via Rust SSH and lives in the system tray. The release needs no Python, Node.js, Rust toolchain, cloud account or separate SSH client.

## Quick start

1. Unzip the Windows release and double-click **Ascend-Nexus.exe**. The interface is in Simplified Chinese. Use **先体验演示** to explore synthetic data without servers.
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

[Apache-2.0](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.txt)

