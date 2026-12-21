# Windows 原生后端源码

这个目录保存论文性能页实际调用的 Windows 后端源码。发布包中的 `.exe`、`.dll`
和 `.x` 是这些源码按 `packaging/windows/` 脚本编译出的运行产物，不提交到 Git 历史。

| 后端 | 上游或来源 | 仓库内位置 | 构建脚本 |
| --- | --- | --- | --- |
| MP-SPDZ F-count | `TPSST/MP-SPDZ` 快照，含 Windows 兼容补丁 | `sources/backends/mp-spdz/` | `packaging/windows/build-mp-spdz.ps1` |
| BlazingFastPSI | `BlazingFastPSI/BlazingFastPSI` commit `e5eef38457c8df06cadb1988123a2b5976fd5af6` | `sources/backends/blazingfast-psi/` | `packaging/windows/build-blazingfast.ps1` |
| VolePSI | `orzcy/BZS-MPSI` commit `096d4ad573827406e45c4eb04a94228eec93335f` | `sources/backends/volepsi/` | `packaging/windows/build-volepsi.ps1` |
| GS 论文基准 | CCS '23 2-party pTPSI 基准源码 | `demo/thirdparty/ptpsi-ccs23/gs.cpp` | `packaging/windows/build-gs.ps1` |

## 主要 Windows 适配

- **MP-SPDZ**：修复 Windows 上 32 位 `long` 与 GMP 位宽、bytecode 二进制读取、
  `BITDECINT` 和 integer register 截断问题；可编译并运行官方 `F-count-SPDZ.mpc`
  变长桶电路的 `emulate.x`。
- **BlazingFastPSI**：将 EMP NetIO 改为 WinSock，适配 OpenMP/运行时 DLL、
  `PackedArray` 对齐内存和本地回环运行。
- **VolePSI**：适配 MSVC CMake 导出与 Windows 运行库；Python 运行器通过本地
  TLS 1.3 双向证书固定桥接两方通信。
- **GS**：支持 `--n-log`、`--rounds`、`--threads`、`--quiet` 参数，移除 Boost
  依赖，默认可直接运行论文规模 `N=2^20`、8000 轮。

## 修改与重建

修改源码后，在仓库根目录运行对应构建脚本，再把生成的后端目录交给
`packaging/windows/build-offline.ps1 -BackendsDirectory <目录>` 重新打包。
依赖准备步骤见 [Windows 打包说明](../../packaging/windows/README.md)。

MP-SPDZ、BlazingFastPSI 和 VolePSI 的 C++ 修改属于维护者构建流程；仅修改网页、
Python API 或运行器时不需要重新编译 C++。
