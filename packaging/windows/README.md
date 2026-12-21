# Windows 离线打包与协作

这里是把 `demo/` 源码转换为可分发 Windows 离线包的维护入口。发布包是构建产物，源码、启动器、构建脚本和版本清单都以仓库为准，团队成员继续正常修改 `demo/`，不要直接修改已经生成的压缩包。

## 维护者流程

1. 修改并测试 `demo/` 中的应用程序。
2. 运行 `fetch-assets.ps1` 获取固定版本的便携 Python、WinNTL 和 Qwen GGUF。
3. 运行 `build-ntl.ps1`、`build-llama.ps1` 和 `build-qin3.ps1` 构建原生组件。
4. 运行 `prepare-openssl.ps1` 准备随包 OpenSSL 和运行库。
5. 运行 `build-offline.ps1` 生成压缩包和 SHA-256。
6. 解压到新目录，运行 `verify-offline-package.ps1 -RequireFull`。

依赖下载缓存放在 `packaging/windows/cache/`，发布压缩包放在仓库的 `outputs/`，二者均不提交 Git。大模型、编译器输出和第三方二进制不进入源码提交。

## 日常修改时直接运行源码

只改网页或 Python 时，不必先打包。在仓库根目录运行：

```powershell
.\run-from-source.cmd
```

首次会从 GitHub Release 下载便携运行时到本地 `.psi-runtime/`，之后直接启动
`demo/server/app.py` 并读取 `demo/web/`。脚本还会启动 P1/P2 两个本地节点
（默认 8787/8788），供 P4 页面、两方协议台和健康 Agent 页面直接使用。修改
C++ 后端后，先运行对应的 `build-*.ps1`；它会把新二进制写到
`packaging/windows/cache/backends/`，源码运行脚本会优先使用这些新产物。

## 快速生成当前离线页面包

```powershell
.\packaging\windows\fetch-assets.ps1 -SkipModel -SkipLlamaCpp
.\packaging\windows\build-offline.ps1 -AllowIncomplete
```

`-AllowIncomplete` 用于开发和界面迭代，生成包只能运行模拟模式。正式发布不得使用该开关；缺少模型、OpenSSL 或 Qin-3 后端时构建会停止。

## 协作规则

- 每个人在独立分支修改应用代码，不提交 `cache/`、`outputs/`、`state/` 或模型文件。
- 原生后端的源码补丁提交到仓库；最终 `.exe`、`.dll` 和 `.lib` 由构建流程生成或在受控发布资产中保存。
- 更改依赖版本时必须同步修改 `runtime-assets.json` 并固定 SHA-256。
- 所有离线服务只能绑定 `127.0.0.1`。不要为了调试重新启用远程后端或 Codex 云凭据。
- 提交发布前必须通过 `verify-offline-package.ps1`，并完成老师对 Qin-3 再分发的书面确认。

## 当前实现状态

- 已可运行：便携 Python、离线边界、统一启动器、模拟模式、真实三方 Qin-3
  通过/拒绝路径、随包 OpenSSL 与 TLS 证书生成、本地 Qwen2.5-3B CPU 问答、
  GS 完整论文基准、MP-SPDZ F-count、BlazingFastPSI、VolePSI、压缩包和校验。
- `build-qin3.ps1` 依赖已经构建好的 `libOTe/cryptoTools/Boost/RELIC/coproto/macoro`
  缓存；源码版本记录在 `backend-sources.json`，这些大型依赖不提交 Git。
- GS、MP-SPDZ F-count、BlazingFastPSI、VolePSI 均有可修改源码和 Windows
  构建脚本；完整发布包会随包提供可执行文件及所需 DLL，不需要连接导师服务器。
- 本机分布式页面在离线包中禁用跨机器节点，不监听非回环地址。
- 最终状态由 `config/offline-manifest.json` 和
  `verify-offline-package.ps1 -RequireFull` 决定，不以目录中“看起来有文件”为依据。
