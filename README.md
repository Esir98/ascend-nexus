<h1 align="center"><img src="docs/images/nexus.svg" width="34" height="34" alt=""> Ascend Nexus</h1>

<p align="center"><strong>在一张拓扑图上看清昇腾 NPU 负载、跨机流量和运行中的容器。</strong></p>

<p align="center">
  <a href="https://esir98.github.io/ascend-nexus/"><strong>▶ Live Demo · 在线体验</strong></a> ·
  <a href="https://github.com/Esir98/ascend-nexus/releases/latest"><strong>下载 Windows x64</strong></a> ·
  <a href="#第一次使用">接入设备</a> ·
  <a href="README.en.md">English</a>
</p>

<a href="https://esir98.github.io/ascend-nexus/">
<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/ub.webp">
  <img src="docs/images/topology.gif" width="100%" alt="模拟机房中的 UB、UBoE 和 NFS 流量。单击 Server 11 与 Server 12 之间的 UB 连线，右侧展开收发速率、历史曲线和 Prefill 容器。">
</picture>
</a>

<p align="center">模拟演示 · 查看 UB 流量与任务 · <a href="docs/images/ub.webp">高清静态图</a></p>

蓝线表示 **UB**，青线表示 **UBoE / ETH**，紫线表示 **NFS**。以下截图均为模拟数据。接入设备后，只有采到流量的链路才会出现流光。

## 先体验大屏

[**打开 Live Demo**](https://esir98.github.io/ascend-nexus/)，浏览器直接进入 9 台模拟服务器、72 张卡的机房。点击 Server 11 和 Server 12 之间的蓝色连线，再点 **时间回溯** 查看流量变化。数据由浏览器生成，无需下载、登录或接入设备。

下载 [Windows 完整包](https://github.com/Esir98/ascend-nexus/releases/download/v1.0/Ascend-Nexus-v1.0.0-windows-x64.zip)，解压并双击 **Ascend-Nexus.exe**。首次启动选择 **先体验演示**，无需连接设备就能切换拓扑、查看单卡指标和压测进度。

![内置演示中的集群拓扑、NPU 利用率、吞吐趋势与三项压测进度](docs/images/demo.webp)

## 排查示例

### 哪张卡的利用率持续偏低？

Server 13 的 5 号卡近 30 秒平均利用率为 **16%**，同组参照为 **69%**。热图用橙色标出这张卡，右侧列出采样次数和所属容器。排查时先核对分片负载和同步等待，单凭利用率差异无法判定硬件故障。

![模拟性能诊断。Server 13 的 5 号卡有慢卡风险，Server 12 的 Decode 服务持续排队，P/D 两端的通信配置有差异。](docs/images/diagnostics.webp)

### 哪个容器在排队？

在业务拓扑里找到 Server 12 的 `decode_blue`。它有 **48 个运行请求、7 个等待请求**，KV 缓存占用 **94%**。对照 Prefill 和 Decode 两端的连接器、链路优先级与吞吐量，再核实实际配对和通信路径。

![模拟业务拓扑。按请求入口、Prefill 和 Decode 查看服务与容器，下方列出并发、排队、吞吐和 KV 指标。](docs/images/services.webp)

### 哪台设备在读共享盘？

点击紫色连线，可以看到 Server 15 正以 **735 MB/s** 读取 Server 19 的共享盘。右侧列出导出目录、挂载点，以及打开文件的容器和进程。速率来自挂载点计数，无法据此确定单个文件的传输量。

![模拟 NFS 读写详情。Server 15 从 Server 19 挂载模型目录，inference_lab 容器打开了权重文件。](docs/images/nfs.webp)

## 第一次使用

单个 EXE 内含网页大屏和 Rust SSH 客户端。程序通过 SSH 只读采集，设备端使用已有的 Linux 工具，无需安装驻留程序。

[CSV 样例](examples/nodes.csv) · [集群模板](examples/lab.nexus) · [采集边界与排查](docs/monitoring.md)

1. 解压 Windows x64 发布包，双击 **Ascend-Nexus.exe**。浏览器自动打开 [本机大屏](http://127.0.0.1:38647/#fabric)。没有设备时可以点击“先体验演示”。
2. 填写集群名，在“设备清单”中逐行粘贴 IPv4，或导入 CSV、同事提供的 `.nexus` 文件。相同登录信息可以使用相同凭据组。检查预览中的地址、端口和 UB 配对，再点“保存并配置连接”。
3. 在“连接与核验”中，按组点击“录入或更新凭据”，在 Windows 原生窗口输入 SSH 用户名和密码。只在自己发起录入时填写。凭据保存在当前用户的 Windows 凭据管理器中。
4. 请管理员通过可信控制台提供设备 ED25519 主机指纹。控制台查询命令为 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`。逐台填写 `SHA256:…`，或每行粘贴 `IPv4:端口 SHA256:…` 后点“填入下方待核验设备”。核对后点击“核验已填写的指纹”。主机密钥冲突时先由管理员核实。
5. 点击“进入大屏”。下次启动将沿用上次的集群。关闭网页后托盘仍采集，单击托盘图标重新打开，右键退出程序。

## 多机房与布局

- “管理设备”可以新建、切换集群或维护设备。每次只轮询一个集群。支持 32 个集群，每个最多 254 个 SSH 端点，支持不同子网下的相同尾号和自定义端口。编号为集群内标识，请按完整地址核对设备。
- CSV 为 UTF-8 纯文本，每行 `host,port,group,name,rack`，可省略表头和尾部字段。名称中不要使用逗号、引号或制表符。端口默认 22。不要粘贴密码。
- 在“编辑布局”中拖动节点，框选或点击 Server 后应用机柜和颜色。选择两台 Server 可确认 UB 配对。还可以给选中设备添加交换机或 NAS。点击“自动排列”清除手动坐标，点击“保存更改”生效。
- 在“阈值与分享”中调整诊断阈值，导出 **.nexus** 供获准访问同一机房的同事使用。此文件保留真实地址、端口、名称、分组、手工关系和布局，不带凭据、SSH 信任、自动探测到的交换机标识或业务历史。导入会新建独立集群，保存后才会连接。
- “导出脱敏模板”替换标识、地址、名称和端口，保留设备数量、分组结构、配对、部分布局和阈值。组织结构本身也可能敏感，公开前请人工检查。示例文件均使用文档地址，使用前替换成自己的设备。

## 运行要求与本地数据

- Windows x64，当前版本的 Edge 或 Chrome，设备网络可达。运行发布版不需要 Rust、Node.js、Python、外部 SSH 客户端或其他桌面助手。
- 远端需支持 SSH 密码认证和 ED25519 主机密钥。使用有相应读取权限的账号。基础采集使用 Bash、coreutils、awk、ps、npu-smi。Docker、hccn_tool、jq、ss、curl 和可访问的服务指标影响部分视图。
- 程序仅监听 IPv4 回环地址 127.0.0.1 的 38647 端口。仅供可信本机使用，无多用户访问控制，请勿对外转发此端口。
- 设备目录和最近采样保存在 `%USERPROFILE%\AppData\Local\AscendNexus`。SSH 主机密钥使用 `%USERPROFILE%\.ssh\known_hosts` 中可直接匹配地址和端口的 ED25519 记录。移除设备不删除主机密钥或凭据。请勿分享个人目录、日志和现场截图。
- 监控仅采集元数据，例如服务型号、端口、容器、文件名和挂载路径。诊断为采样推断，具体含义见[采集边界](docs/monitoring.md)。

## 从源码构建

在 Windows 上安装 Rust stable、相应的链接器和 Windows 资源编译器（MSVC 使用 rc，GNU 使用 windres），以及 Node.js 20 或更高版本。可在开发者 PowerShell 中依次执行以下命令。

~~~powershell
node build.mjs
node checks/portable.cjs
cargo test --release --locked
cargo build --release --locked
~~~

默认生成 `target\release\ascend-nexus.exe`。前端改动后请重新运行 `node build.mjs`。生成的 HTML 仅含演示和空白初始数据。真机测试默认跳过。发布前请检查编译器嵌入的路径、第三方许可文本和压缩包文件清单。

运行 `node build.mjs --demo` 可在 `target/pages/` 生成独立模拟站，再运行 `node checks/demo.cjs` 验证演示数据与构建产物。

[Apache-2.0](LICENSE) · [第三方组件](THIRD-PARTY-NOTICES.txt) · [版本变化](CHANGELOG.md)
