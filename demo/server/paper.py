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


def binary_path() -> str:
    configured = os.environ.get("PAPER_GS_BIN", "").strip()
    if configured:
        return os.path.expanduser(configured)
    for candidate in (
        _DEFAULT,
        os.path.join(ROOT, "bin", "gs20"),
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
    command = loader_command(path)
    try:
        proc = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=120,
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

    payload = {
        "available": True,
        "gs_s": float(match.group(1)),
        "wall_s": round(time.time() - started, 2),
        "n_log": 20,
        "n": 2 ** 20,
        "rounds": 8000,
        "threads": 32,
        "paper_total_s": 7.36,
        "paper_gs_test_s": 7.02,
        "source": "官方 Frankhtu/pTPSI gs.cpp（CCS'23 原型，N=2^20，Round=8000）",
        "scope": "仅 GS 阶段；完整 pTPSI 还需 F-count/SPDZ 与 PSI，论文总时间 7.36s。",
        "binary": path,
        "loader": command[:-1] if len(command) > 1 else [],
    }
    _CACHE["at"] = time.time()
    _CACHE["payload"] = dict(payload)
    return payload
