# PSI Demo — Windows 离线版与源码协作

本仓库保存 PSI Demo 的 Windows 应用源码、原生后端移植代码、构建脚本和发布流程。
网页实际调用的后端包括 Qin-3、GS、MP-SPDZ F-count、BlazingFastPSI 和 VolePSI。

## 不会配置环境：直接下载运行

不需要安装 Python、Visual Studio、WSL 或虚拟机。

1. 打开本仓库右侧的 **Releases**。
2. 下载最新版 `PSI-Demo-Windows-x64-Offline-*.zip`。
3. 完整解压到有写入权限的文件夹。
4. 双击 `启动PSI演示.cmd` 或 `PSI-Launcher.exe`。
5. 浏览器会自动打开本机页面；关闭启动器窗口即可停止全部服务。

当前离线版包含：

- 便携 Python 运行时；
- Windows 原生 Qin-3 后端；
- GS 完整论文基准（`N=2^20`、8000 轮）；
- MP-SPDZ F-count 官方电路运行器（Windows `emulate.x`）；
- BlazingFastPSI 两方精确 PSI；
- VolePSI 两方 OPRF PSI 与本地两方 TLS 传输；
- 本地 Qwen2.5-3B-Instruct 模型与 CPU 版 llama.cpp；
- 离线 OpenSSL；
- 网页、健康 Agent、P4 页面和模拟演示；
- 启动器、端口分配和进程清理。

所有服务只绑定 `127.0.0.1`。离线模式会禁用远程后端和代码托管平台凭据。

## 只修改网页或 Python 功能

非开发同事最简单的使用方式是：只下载并解压 Release，然后双击启动器。
如果要一起改网页或 Python，不需要配置 Python 环境。

下载并解压 Release 后，`app/` 就是可直接修改的源码：

```text
PSI-Demo-Offline/
├── app/web/      页面、按钮和浏览器逻辑
├── app/server/   Python 接口和业务逻辑
├── runtime/      本地运行时，一般不要修改
└── PSI-Launcher.exe
```

修改后重新双击启动器即可测试，不需要重新编译 C++。

正式参与 GitHub 协作时，克隆仓库并修改：

```text
demo/web/
demo/server/
```

提交 Pull Request 后，维护者会重新生成 Release。

## 源码结构与修改位置

| 要修改的内容 | 位置 |
| --- | --- |
| 页面、交互和浏览器逻辑 | `demo/web/` |
| Python API、业务流程和 Agent | `demo/server/` |
| Qin-3 C++ 协议 | `sources/myPSI-Qin-3/` |
| GS 论文基准 | `demo/thirdparty/ptpsi-ccs23/gs.cpp` |
| F-count 电路与运行器 | `demo/thirdparty/ptpsi-ccs23/`、`sources/backends/mp-spdz/` |
| BlazingFastPSI C++ 与封装 | `sources/backends/blazingfast-psi/`、`demo/thirdparty/blazingfast-psi/` |
| VolePSI C++ | `sources/backends/volepsi/` |
| VolePSI 运行器与 TLS 桥 | `demo/thirdparty/volepsi/` |
| Windows 启动器 | `packaging/windows/launcher/` |
| Windows 下载与构建脚本 | `packaging/windows/` |

## Windows 完整环境构建

日常使用不需要执行本节。下面是维护者重新生成 Windows 发布包的流程。
完整构建需要：

- Windows 10/11 x64；
- Git；
- Visual Studio 2022（C++ 桌面开发工具）；
- MSYS2 UCRT64（构建 MP-SPDZ、BlazingFastPSI）；
- 首次联网下载第三方依赖；
- Qwen 模型下载约 2.1 GB。

维护者按 [打包说明](packaging/windows/README.md) 运行：

```powershell
.\packaging\windows\fetch-assets.ps1
.\packaging\windows\build-ntl.ps1
.\packaging\windows\build-llama.ps1
.\packaging\windows\prepare-openssl.ps1
.\packaging\windows\build-gs.ps1
.\packaging\windows\build-mp-spdz.ps1
.\packaging\windows\build-blazingfast.ps1
.\packaging\windows\build-volepsi.ps1
.\packaging\windows\build-offline.ps1
```

将构建好的 `qin3/gs/mpspdz/psi2p/volepsi` 放在同一目录后，可用
`-BackendsDirectory` 把它们一起打包：

```powershell
.\packaging\windows\build-offline.ps1 `
  -BackendsDirectory <五个后端所在目录>
```

Qin-3 和 VolePSI 需要先按 `packaging/windows/README.md` 提供 libOTe、RELIC、
Boost 等 Win64 依赖参数。

生成后用以下脚本验收：

```powershell
.\packaging\windows\verify-offline-package.ps1 `
  -PackageRoot <解压目录>\PSI-Demo-Offline `
  -RequireFull
```

模型、第三方缓存、`.exe`、`.dll`、`.lib` 和最终 ZIP 不提交到 Git 历史，而是随 GitHub Release 单独发布。

## 当前功能边界

- 模拟模式、真实三方 Qin-3、本地模型、P4、健康 Agent 已可离线运行。
- 论文性能页会真实调用 GS `N=2^20 / 8000 轮` 基准、MP-SPDZ F-count、
  BlazingFastPSI 和 VolePSI，不连接导师服务器或外部网络。
- Windows 上的 F-count 使用 MP-SPDZ 官方变长桶电路的 `emulate` 单进程模式；
  它验证真实电路执行，但不是论文的 2^20 优化管线，也不是网络两方 `semi2k`。
- BlazingFastPSI 与 VolePSI 是两方精确 PSI 参考实现，只返回交集基数；
  它们不替代 Qin-3 三方概率门限协议。阶段耗时不能相加后冒充论文的 7.36s。
- P0/P1/P2 在单机回环地址上运行，不代表三个真实机构的物理隔离。
- 健康 Agent 输出不构成医疗诊断。

## 贡献流程

```powershell
git clone https://github.com/lys-123-qwe/PTPSI.git
cd PTPSI
git switch -c feature/your-change
```

修改并测试后提交 Pull Request。不要提交模型、私钥、真实数据、服务器地址或本机绝对路径。
