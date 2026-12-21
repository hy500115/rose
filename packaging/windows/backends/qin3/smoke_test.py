"""Run the native three-role Qin-3 executable without the web service.

This is the packaging smoke test used to distinguish a real protocol run from
the browser mock mode.  It only prints the protocol output; no fixture result
is synthesized.
"""

from __future__ import annotations

import argparse
import os
import socket
import subprocess
import sys
import time
from pathlib import Path


def port_available(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def choose_port_base(start: int) -> int:
    for base in range(start, 64000, 120):
        if all(port_available(base + offset) for offset in (12, 13, 112, 113)):
            return base
    raise RuntimeError("No free Qin-3 port block was found.")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", required=True)
    parser.add_argument("--n-log", type=int, default=10)
    parser.add_argument("--threshold", type=int, default=32)
    parser.add_argument("--common", type=int, default=48)
    parser.add_argument("--port-base", type=int, default=1200)
    parser.add_argument("--timeout", type=float, default=120)
    args = parser.parse_args()

    binary = Path(args.binary).resolve()
    if not binary.is_file():
        raise FileNotFoundError(binary)
    base = choose_port_base(args.port_base)
    env = os.environ.copy()
    env["MYPSI_PORT_BASE"] = str(base)
    env["MYPSI_PATCHED"] = "1"
    env["PATH"] = str(binary.parent) + os.pathsep + env.get("PATH", "")

    command = [
        str(binary), "", str(args.n_log), str(args.threshold), str(args.common)
    ]
    processes: dict[int, subprocess.Popen[str]] = {}

    def spawn(role: int) -> None:
        role_command = command.copy()
        role_command[1] = str(role)
        processes[role] = subprocess.Popen(
            role_command,
            cwd=str(binary.parent),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
        )

    try:
        spawn(1)
        time.sleep(0.4)
        spawn(2)
        time.sleep(0.4)
        spawn(0)
        outputs: dict[int, str] = {}
        deadline = time.monotonic() + args.timeout
        for role, process in processes.items():
            remaining = max(0.1, deadline - time.monotonic())
            output, _ = process.communicate(timeout=remaining)
            outputs[role] = output

        combined = "\n".join(outputs[role] for role in (0, 1, 2))
        print(combined)
        accepted = "mIntersection's size:" in combined
        rejected = "Not reach threshold value" in combined
        if not (accepted or rejected):
            print("Qin-3 smoke test did not produce a protocol decision.", file=sys.stderr)
            return 3
        expected_accept = args.common >= args.threshold
        if accepted != expected_accept:
            print(
                f"Unexpected decision: accepted={accepted}, expected={expected_accept}",
                file=sys.stderr,
            )
            return 4
        return 0
    finally:
        for process in processes.values():
            if process.poll() is None:
                process.kill()


if __name__ == "__main__":
    raise SystemExit(main())
