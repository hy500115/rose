# VolePSI two-party OPRF PSI adapter

This directory contains `run_psi.py`, which wraps the file-based two-party PSI
frontend from BZS-MPSI (VolePSI). The protocol is implemented by the upstream
C++ frontend; the Python runner only performs:

- local normalization and SHA-256/128-bit tokenization;
- per-role process launch and TLS certificate pinning;
- receiver-side intersection cardinality reporting;
- cleanup of the receiver's temporary matched-element file.

The control plane and the peer never receive an input file or matched elements.

## Exact dependency versions

The source snapshot supplied in the project bundle did not include its build
dependencies. The following versions were resolved from VolePSI's own fetch
scripts and built successfully:

| Dependency | Commit / version |
| --- | --- |
| libOTe | `d55867114c78272be7142bd67ebdcb346fec8621` |
| coproto | `adcfcc47e86190fd26be49d37caefcff9020f6b9` |
| macoro | `6869ffa31f9e94211815f9fc3921d2a924ab8646` |
| function2 | `02ca99831de59c7c3a4b834789260253cace0ced` |
| osu-crypto/libsodium | `778c9cf491fdeeef362512fb964db0943732f275` |

Boost 1.86, Relic, bitpolymul, libdivide and sparsehash were also provided in
the build prefix. Although VolePSI's CMake exposes a Relic option, the bundled
file frontend contains unconditional `osuCrypto::Sodium::Monty25519` uses, so
the matching Montgomery libsodium is required for this source snapshot.

## Build outline

On an Ubuntu 22.04 / g++ 11.4 build host:

1. Build and install function2, macoro, coproto and Montgomery libsodium.
2. Patch coproto to link `macoro::macoro` and libOTe's `cryptoTools` target to
   link `coproto::coproto` when consuming installed packages.
3. Build libOTe with `ENABLE_SODIUM=ON`, `SODIUM_MONTGOMERY=ON`,
   `ENABLE_SILENTOT=ON`, `ENABLE_SILENT_VOLE=ON`, `ENABLE_CIRCUITS=ON`,
   `ENABLE_BITPOLYMUL=ON`, `ENABLE_BOOST=ON` and `ENABLE_OPENSSL=ON`.
4. Configure VolePSI with `FETCH_AUTO=OFF`, the same Sodium/Boost options, and
   `CMAKE_PREFIX_PATH` containing every installed dependency plus sparsehash.
5. Build target `frontend`. The resulting binary is `frontend/frontend` under
   the VolePSI build directory.

The build command used on `new1` produced a 7,713,336-byte release binary. The
frontend accepts:

```bash
frontend -in party.csv -r 0 -server 0 -ip <peer>:<port> -nt 1 -v
frontend -in party.csv -r 1 -server 1 -ip 0.0.0.0:<port> -nt 1 -out matches.out -v
```

`run_psi.py` assigns Alice as receiver/server (`-r 1 -server 1`) so Alice owns
the intersection cardinality; Bob is sender/client (`-r 0 -server 0`).

## TLS

The frontend has native OpenSSL TLS support. Pass `-tls` together with `-CA`,
`-pk` and `-sk`; the runner additionally verifies that the supplied peer PEM
matches the 64-character SHA-256 certificate fingerprint before launch.

## Deployment on Ubuntu 18.04

The frontend was built on Ubuntu 22.04 and requires GLIBC 2.34. On an older
node, launch it through the existing Ubuntu 22.04 runtime loader rather than
the system loader:

```bash
exec /home/ubuntu/psi-demo/runtime-2204/ld-linux-x86-64.so.2 \
  --library-path "$DIR/lib:$RUNTIME" "$DIR/frontend.bin" "$@"
```

Place `libssl.so.3` and `libcrypto.so.3` in `$DIR/lib`. Keep the executable
wrapper at `~/psi-demo/volepsi/frontend` so `run_psi.py` can discover it.

## Engine selection

`server/psi2p.py` supports `blazingfast`, `volepsi` and `auto`. P4 requests
`auto` by default (`P4_PSI_ENGINE` can override it). `auto` probes both nodes
and uses VolePSI only when both binaries and runners are available; otherwise
it falls back to BlazingFastPSI without changing the pTPSI gate semantics.
