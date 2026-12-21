# Third-party notices

The offline Windows release combines independently licensed components. Before
publishing a release, the release maintainer must verify that every bundled
binary and model is covered by a redistribution-compatible license and include
the complete license text supplied by that component.

| Component | Planned version/source | License/source |
| --- | --- | --- |
| Python embeddable runtime | 3.12.10 | Python Software Foundation License |
| llama.cpp | Windows CPU build | MIT License |
| Qwen2.5-3B-Instruct-GGUF | Q4_K_M | Model card and upstream license |
| OpenSSL | bundled version selected by builder | Apache License 2.0 |
| MP-SPDZ | upstream plus local Windows adapters | Upstream license and notices |
| libOTe / cryptoTools | repository source | Upstream license and notices |
| RELIC | dependency of Qin-3 backend | Upstream license and notices |
| Boost, GMP, NTL | dependency binaries and notices | Respective upstream licenses |
| MSYS2 user-mode runtime | DLLs needed by native PE binaries | Respective upstream licenses |
| Qin-3 / PSI Demo | laboratory source and adaptations | Written authorization required before redistribution |

Do not upload the offline release publicly until the laboratory has approved
redistribution of the Qin-3 code and binary and the license audit is complete.
