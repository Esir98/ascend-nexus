# Ascend Nexus

[English](README.en.md) · [集群模板](examples/lab.nexus) · [CSV 样例](examples/nodes.csv) · [采集边界](docs/monitoring.md)

在 Windows 上查看昇腾机房的卡负载、容器、推理服务、UB、UBoE 和 NFS。单文件 EXE 内含 Rust SSH 客户端和网页大屏。设备端使用已有的 Linux 工具，无需安装驻留程序。

## 第一次使用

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

[Apache-2.0](LICENSE) · [第三方组件](THIRD-PARTY-NOTICES.txt) · [版本变化](CHANGELOG.md)

