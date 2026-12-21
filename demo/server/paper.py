"""Run the official CCS'23 pTPSI GS-phase benchmark.

The full pTPSI protocol is GS set-size test + F-count (SPDZ) + PSI.  The
official repository only ships the GS-phase prototype, so this module reports
that phase separately and never pretends it is the full 7.36 s protocol.
"""

from __future__ import annotations

import os
import re
import subprocess
import time
from typing import Any

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
_DEFAULT = os.path.expanduser("~/psi-demo/paper-gs/gs20")
_CACHE: dict[str, Any] = {"at": 0.0, "payload": None}
_TTL = 30.0


def _package_root() -> str:
    configured = os.environ.get("PSI_PACKAGE_ROOT", "").strip()
    if configured:
        return os.path.expanduser(configured)
    return os.path.dirname(ROOT)


def binary_path() -> str:
    configured = os.environ.get("PAPER_GS_BIN", "").strip()
    if configured:
        return os.path.expanduser(configured)
    for candidate in (
        _DEFAULT,
        os.path.join(ROOT, "bin", "gs20.exe"),
        os.path.join(ROOT, "bin", "gs20"),
        os.path.join(_package_root(), "runtime", "backends", "gs", "gs20.exe"),
        os.path.expanduser("~/psi-demo/demo/bin/gs20"),
    ):
        if os.path.isfile(candidate):
            return candidate
    return _DEFAULT


def loader_command(path: str) -> "list[str]":
    """Return a loader command for binaries built against a newer glibc.

    The lab VM may have a Ubuntu 22.04 compatibility runtime beside the demo.
    Explicit environment overrides remain authoritative.
    """
    loader = os.environ.get("PAPER_GS_LOADER", "").strip()
    library_path = os.environ.get("PAPER_GS_LIB_PATH", "").strip()
    if not loader and not library_path:
        for runtime in (
            os.path.expanduser("~/psi-demo/runtime-2204"),
            os.path.join(ROOT, "runtime-2204"),
        ):
            candidate = os.path.join(runtime, "ld-linux-x86-64.so.2")
            if os.path.isfile(candidate):
                loader = candidate
                library_path = runtime
                break
    if loader:
        command = [os.path.expanduser(loader)]
        if library_path:
            command.extend(["--library-path", os.path.expanduser(library_path)])
        command.append(path)
        return command
    return [path]


def run_paper_gs(force: bool = False) -> dict[str, Any]:
    now = time.time()
    if not force and _CACHE["payload"] and now - float(_CACHE["at"] or 0.0) < _TTL:
        return dict(_CACHE["payload"])

    path = binary_path()
    if not os.path.isfile(path):
        return {
            "available": False,
            "error": "未找到官方 GS 基准二进制",
            "binary": path,
            "hint": "在 Linux 上编译 demo/thirdparty/ptpsi-ccs23/gs.cpp（N=2^20）并设置 PAPER_GS_BIN。",
        }

    started = time.time()
    base_command = loader_command(path)
    loader_prefix = list(base_command[:-1])
    try:
        n_log = max(4, min(int(os.environ.get("PAPER_GS_N_LOG", "20")), 22))
    except ValueError:
        n_log = 20
    try:
        rounds = max(1, int(os.environ.get("PAPER_GS_ROUNDS", "8000")))
    except ValueError:
        rounds = 8000
    try:
        threads = max(1, min(int(os.environ.get("PAPER_GS_THREADS", "32")), 256))
    except ValueError:
        threads = 32
    command = list(base_command) + [
        "--n-log", str(n_log),
        "--rounds", str(rounds),
        "--threads", str(threads),
    ]
    if os.environ.get("PAPER_GS_QUIET", "1").strip().lower() not in {"0", "false", "no", "off"}:
        command.append("--quiet")
    try:
        timeout = max(10.0, float(os.environ.get("PAPER_GS_TIMEOUT", "180")))
    except ValueError:
        timeout = 180.0
    try:
        proc = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"available": False, "error": str(exc), "binary": path}

    output = (proc.stdout or "") + (proc.stderr or "")
    match = re.search(r"Total time===\s*([0-9.]+)", output)
    if proc.returncode != 0 or not match:
        return {
            "available": False,
            "error": f"GS 基准退出码 {proc.returncode}，未解析到 Total time",
            "binary": path,
            "output_tail": output[-1200:],
        }

    config_match = re.search(
        r"GS_CONFIG\s+n_log=(\d+)\s+n=(\d+)\s+rounds=(\d+)\s+threads=(\d+)",
        output,
    )
    if config_match:
        reported_n_log = int(config_match.group(1))
        reported_n = int(config_match.group(2))
        reported_rounds = int(config_match.group(3))
        reported_threads = int(config_match.group(4))
    else:
        reported_n_log = n_log
        reported_n = 2 ** n_log
        reported_rounds = rounds
        reported_threads = threads

    payload = {
        "available": True,
        "gs_s": float(match.group(1)),
        "wall_s": round(time.time() - started, 2),
        "n_log": reported_n_log,
        "n": reported_n,
        "rounds": reported_rounds,
        "threads": reported_threads,
        "paper_total_s": 7.36,
        "paper_gs_test_s": 7.02,
        "source": "官方 Frankhtu/pTPSI gs.cpp（Windows 参数化构建，默认 N=2^20、Round=8000）",
        "scope": "仅 GS 阶段；完整 pTPSI 还需 F-count/SPDZ 与 PSI，论文总时间 7.36s。",
        "binary": path,
        "loader": loader_prefix,
    }
    _CACHE["at"] = time.time()
    _CACHE["payload"] = dict(payload)
    return payload
