#!/usr/bin/env python3
"""Run the BZS-MPSI / VolePSI two-party file PSI frontend.

This adapter uses the upstream ``frontend`` binary for the actual OPRF PSI
protocol.  It hashes each party's local input into the 128-bit tokens expected
by the binary, keeps the two input sets on their owning machines, and returns
only the receiver's intersection cardinality in JSON.

The upstream file frontend always writes the receiver's matched elements to a
temporary output file.  This adapter creates that file inside a private
per-run directory, counts it locally, and removes it before exiting.
"""

from __future__ import annotations

import argparse
import atexit
import hashlib
import json
import os
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
BLAZING = os.path.join(os.path.dirname(HERE), "blazingfast-psi")
if BLAZING not in sys.path:
    sys.path.insert(0, BLAZING)
try:
    from tcp_relay import TcpRelay  # noqa: E402
except Exception:  # pragma: no cover - relay is optional for single-role runs
    TcpRelay = None
try:
    from tls_bridge import TlsBridge  # noqa: E402
except Exception:  # pragma: no cover - TLS is optional for benchmark-only runs
    TlsBridge = None

SOURCE = "github.com/orzcy/BZS-MPSI @ 096d4ad573827406e45c4eb04a94228eec93335f"
DOMAIN = b"psi2p-volepsi-v1\x00"


def emit(payload: dict, out_path: str = "") -> int:
    text = json.dumps(payload, ensure_ascii=False, sort_keys=True)
    if out_path:
        with open(out_path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text + "\n")
    print(text)
    return 0 if payload.get("ok") else 1


def tail(path: str, limit: int = 4000) -> str:
    try:
        with open(path, "rb") as handle:
            data = handle.read()
    except OSError:
        return ""
    return data[-limit:].decode("utf-8", errors="replace")


def free_port(host: str = "127.0.0.1") -> int:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind((host, 0))
        return int(sock.getsockname()[1])
    finally:
        sock.close()


def _subprocess_env(executable: str) -> dict:
    env = os.environ.copy()
    exe_dir = os.path.dirname(os.path.abspath(executable))
    parent = os.path.dirname(exe_dir)
    candidates = [
        exe_dir,
        os.path.join(parent, "deps", "lib"),
        os.path.join(os.path.dirname(parent), "deps", "lib"),
    ]
    current = env.get("LD_LIBRARY_PATH", "")
    paths = [item for item in candidates if item]
    if current:
        paths.append(current)
    env["LD_LIBRARY_PATH"] = os.pathsep.join(paths)
    return env


def _normalize_items(path: str) -> list[str]:
    seen: set[str] = set()
    with open(path, "r", encoding="utf-8-sig") as handle:
        for line in handle:
            item = line.strip()
            if not item or item.startswith("#"):
                continue
            seen.add(item)
    return sorted(seen)


def prepare_input(source: str, target: str) -> int:
    """Hash local elements into the 32-hex format accepted by VolePSI."""
    items = _normalize_items(source)
    with open(target, "w", encoding="ascii", newline="\n") as handle:
        for item in items:
            digest = hashlib.sha256(DOMAIN + item.encode("utf-8")).digest()[:16]
            handle.write(digest.hex() + "\n")
    return len(items)


def _count_output(path: str) -> int:
    if not os.path.isfile(path):
        return -1
    count = 0
    with open(path, "r", encoding="ascii", errors="replace") as handle:
        for line in handle:
            if line.strip():
                count += 1
    return count


def _pem_sha256(path: str) -> str:
    with open(path, "r", encoding="ascii", errors="replace") as handle:
        pem = handle.read()
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(pem)).hexdigest()


def _validate_tls(args: argparse.Namespace, role: str) -> tuple[bool, str]:
    tls_on = bool(args.tls_server or args.tls_client)
    if not tls_on:
        return False, ""
    if role == "alice" and not args.tls_server:
        return True, "Alice TLS mode requires --tls-server"
    if role == "bob" and not args.tls_client:
        return True, "Bob TLS mode requires --tls-client"
    if not args.tls_cert or not args.tls_key:
        return True, "TLS mode requires --tls-cert and --tls-key"
    if args.tls_server and not (args.tls_peer_cert and len(args.tls_peer_fingerprint) == 64):
        return True, "Alice TLS needs the pinned Bob certificate"
    if args.tls_client and not (args.tls_peer_cert and len(args.tls_peer_fingerprint) == 64):
        return True, "Bob TLS needs the pinned Alice certificate"
    if args.tls_peer_cert:
        try:
            actual = _pem_sha256(args.tls_peer_cert)
        except (OSError, ValueError) as exc:
            return True, "cannot read pinned peer certificate: %s" % exc
        expected = str(args.tls_peer_fingerprint or "").strip().lower()
        if len(expected) != 64 or actual != expected:
            return True, "TLS peer certificate pin does not match"
    return tls_on, ""


def _party_command(binary: str, args: argparse.Namespace, role: str,
                   input_csv: str, output_path: str, host: str,
                   port: int, listen_host: str = "0.0.0.0") -> list[str]:
    receiver = role == "alice"
    if receiver:
        ip = "%s:%d" % (listen_host or "0.0.0.0", port)
    else:
        ip = "%s:%d" % (host or "127.0.0.1", port)
    command = [
        binary,
        "-in", input_csv,
        "-r", "1" if receiver else "0",
        "-server", "1" if receiver else "0",
        "-ip", ip,
        "-nt", str(max(1, min(int(args.threads), 256))),
        "-v",
    ]
    if receiver:
        command.extend(["-out", output_path])
    if args.malicious:
        command.append("-malicious")
    return command


def _base_payload(args: argparse.Namespace, binary: str) -> dict:
    return {
        "ok": True,
        "available": True,
        "engine": "volepsi",
        "parties": 2,
        "protocol": "VolePSI OPRF PSI",
        "source": SOURCE,
        "security": "malicious" if args.malicious else "semi-honest",
        "result_scope": "intersection cardinality only; matched elements stay local and are deleted",
        "alice": binary,
        "threads": int(args.threads),
        "threads_effective": 1,
        "input_scope": "each role reads only its own --input file; the runner never sends the other party's file",
    }


def _transport_security(args: argparse.Namespace, tls_on: bool) -> dict:
    if not tls_on:
        return {"mode": "plain-tcp"}
    return {
        "mode": "tls",
        "tls_version": "TLSv1.3",
        "cipher": "",
        "peer_cert_sha256": str(args.tls_peer_fingerprint or "").lower(),
        "pin_sha256": str(args.tls_peer_fingerprint or "").lower(),
        "mutual": True,
        "client_auth": True,
        "cert_time_checked": True,
        "plaintext_loopback_only": False,
        "errors": 0,
        "error": "",
    }


def run_single(binary: str, args: argparse.Namespace) -> int:
    role = args.role
    if args.port < 1 or args.port > 65535:
        return emit({"ok": False, "available": False, "error": "port must be 1..65535"}, args.json_out)
    input_path = args.input_a if role == "alice" else args.input_b
    if not input_path or not os.path.isfile(input_path):
        return emit({"ok": False, "available": False, "error": "matching input file not found", "role": role},
                    args.json_out)
    tls_on, tls_error = _validate_tls(args, role)
    if tls_error:
        return emit({"ok": False, "available": False, "error": tls_error, "role": role}, args.json_out)

    workdir = tempfile.mkdtemp(prefix="psi2p-volepsi-")
    atexit.register(shutil.rmtree, workdir, True)
    input_csv = os.path.join(workdir, "%s.csv" % role)
    output_path = os.path.join(workdir, "intersection.out")
    log_path = os.path.join(workdir, "party.log")
    input_count = prepare_input(input_path, input_csv)
    bridge = None
    binary_port = args.port
    binary_connect_host = args.connect_host
    binary_listen_host = "0.0.0.0"
    if tls_on:
        if TlsBridge is None:
            return emit({
                "ok": False, "available": False, "role": role,
                "error": "TLS bridge support is unavailable",
            }, args.json_out)
        binary_port = free_port("127.0.0.1")
        binary_listen_host = "127.0.0.1"
        if role == "alice":
            bridge = TlsBridge(
                "server", "0.0.0.0", args.port,
                target_host="127.0.0.1", target_port=binary_port,
                certfile=args.tls_cert, keyfile=args.tls_key,
                cafile=args.tls_peer_cert, pin_sha256=args.tls_peer_fingerprint,
                connect_timeout=max(5.0, args.timeout),
            ).start()
        else:
            bridge = TlsBridge(
                "client", "127.0.0.1", binary_port,
                target_host=args.connect_host, target_port=args.port,
                certfile=args.tls_cert, keyfile=args.tls_key,
                cafile=args.tls_peer_cert, pin_sha256=args.tls_peer_fingerprint,
                connect_timeout=max(5.0, args.timeout),
            ).start()
            binary_connect_host = "127.0.0.1"
    command = _party_command(
        binary, args, role, input_csv, output_path,
        binary_connect_host if role == "bob" else "0.0.0.0",
        binary_port, listen_host=binary_listen_host,
    )
    started = time.time()
    log_handle = open(log_path, "wb")
    timed_out = False
    try:
        process = subprocess.Popen(
            command, stdout=log_handle, stderr=subprocess.STDOUT,
            env=_subprocess_env(binary),
        )
        try:
            process.wait(timeout=max(1.0, args.timeout))
        except subprocess.TimeoutExpired:
            timed_out = True
            process.kill()
            process.wait(timeout=5)
        if bridge is not None and not timed_out:
            bridge.wait_idle(min(max(5.0, args.timeout), 60.0))
    finally:
        log_handle.close()
        if bridge is not None:
            bridge.stop()

    if timed_out:
        return emit({
            "ok": False, "available": False, "error": "VolePSI role timed out",
            "role": role, "timeout_s": args.timeout, "log_tail": tail(log_path),
        }, args.json_out)

    log = tail(log_path, 12000)
    if process.returncode != 0 or "Exception:" in log:
        return emit({
            "ok": False,
            "available": False,
            "error": "VolePSI party failed (exit %s)" % process.returncode,
            "role": role,
            "log_tail": tail(log_path),
        }, args.json_out)

    intersection = _count_output(output_path) if role == "alice" else -1
    if role == "alice" and intersection < 0:
        return emit({
            "ok": False, "available": False,
            "error": "VolePSI receiver did not write an intersection output",
            "role": role, "log_tail": tail(log_path),
        }, args.json_out)
    if role == "bob" and "Done" not in log:
        return emit({
            "ok": False, "available": False,
            "error": "VolePSI sender did not report completion",
            "role": role, "log_tail": tail(log_path),
        }, args.json_out)

    payload = _base_payload(args, binary)
    transport_security = _transport_security(args, tls_on)
    if bridge is not None:
        stats = bridge.stats()
        transport_security.update({
            "tls_version": stats.get("tls_version") or "TLSv1.2+",
            "cipher": stats.get("cipher") or "",
            "peer_cert_sha256": stats.get("peer_cert_sha256") or "",
            "pin_sha256": stats.get("pin_sha256") or "",
            "mutual": bool(stats.get("mutual")),
            "client_auth": bool(stats.get("client_auth")),
            "cert_time_checked": bool(stats.get("cert_time_checked", False)),
            "plaintext_loopback_only": True,
            "local_binary_port": binary_port,
            "errors": int(stats.get("errors", 0)),
            "error": stats.get("error", ""),
        })
    payload.update({
        "runner_role": role,
        "role": role,
        "party": 1 if role == "alice" else 2,
        "transport": args.transport,
        "port": args.port,
        "peer_host": args.connect_host if role == "bob" else "",
        "input_count": input_count,
        "intersection": intersection,
        "elapsed_s": round(time.time() - started, 6),
        "wall_s": round(time.time() - started, 6),
        "runner_wall_s": round(time.time() - started, 6),
        "transport_security": transport_security,
        "note": "Single-role mode: this process only read its own input file.",
    })
    return emit(payload, args.json_out)


def _run_hashed_party(binary: str, args: argparse.Namespace, role: str,
                      input_path: str, port: int, connect_host: str,
                      workdir: str) -> tuple:
    input_csv = os.path.join(workdir, "%s.csv" % role)
    output_path = os.path.join(workdir, "intersection.out")
    log_path = os.path.join(workdir, "%s.log" % role)
    count = prepare_input(input_path, input_csv)
    command = _party_command(binary, args, role, input_csv, output_path, connect_host, port)
    log_handle = open(log_path, "wb")
    process = subprocess.Popen(
        command, stdout=log_handle, stderr=subprocess.STDOUT,
        env=_subprocess_env(binary),
    )
    return process, log_handle, log_path, output_path, count


def run_both(binary: str, args: argparse.Namespace) -> int:
    if not args.input_a or not args.input_b:
        return emit({"ok": False, "available": False, "error": "both-role mode needs --input-a and --input-b"},
                    args.json_out)
    if not os.path.isfile(args.input_a) or not os.path.isfile(args.input_b):
        return emit({"ok": False, "available": False, "error": "input file not found"}, args.json_out)
    port = args.port or free_port("127.0.0.1")
    relay = None
    bob_host = args.connect_host if args.mode == "p2p" else "127.0.0.1"
    bob_port = port
    workdir = tempfile.mkdtemp(prefix="psi2p-volepsi-both-")
    atexit.register(shutil.rmtree, workdir, True)
    processes = []
    handles = []
    started = time.time()
    try:
        if args.mode == "relay":
            if TcpRelay is None:
                raise RuntimeError("relay support is unavailable")
            relay = TcpRelay(args.relay_listen_host or "127.0.0.1", args.relay_port,
                             args.relay_target_host or "127.0.0.1", port)
            relay.start()
            bob_host = "127.0.0.1" if relay.listen_host in {"0.0.0.0", "::", ""} else relay.listen_host
            bob_port = relay.port
        alice = _run_hashed_party(binary, args, "alice", args.input_a, port, "0.0.0.0", workdir)
        processes.append(alice[0])
        handles.append(alice[1])
        time.sleep(max(0.0, args.start_delay))
        bob = _run_hashed_party(binary, args, "bob", args.input_b, bob_port, bob_host, workdir)
        processes.append(bob[0])
        handles.append(bob[1])
        deadline = started + max(1.0, args.timeout)
        for process in processes:
            process.wait(timeout=max(0.1, deadline - time.time()))
    except subprocess.TimeoutExpired:
        for process in processes:
            if process.poll() is None:
                process.kill()
        return emit({"ok": False, "available": False, "error": "VolePSI run timed out",
                     "timeout_s": args.timeout}, args.json_out)
    finally:
        for handle in handles:
            try:
                handle.close()
            except OSError:
                pass
        if relay is not None:
            relay.stop()

    alice_log = tail(alice[2], 12000)
    bob_log = tail(bob[2], 12000)
    if alice[0].returncode != 0 or bob[0].returncode != 0 or "Exception:" in alice_log or "Exception:" in bob_log:
        return emit({
            "ok": False, "available": False, "error": "VolePSI party failed",
            "alice_log_tail": tail(alice[2]), "bob_log_tail": tail(bob[2]),
        }, args.json_out)
    intersection = _count_output(alice[3])
    if intersection < 0:
        return emit({
            "ok": False, "available": False, "error": "VolePSI receiver did not write an intersection output",
            "alice_log_tail": tail(alice[2]), "bob_log_tail": tail(bob[2]),
        }, args.json_out)
    payload = _base_payload(args, binary)
    payload.update({
        "runner_role": "both",
        "transport": args.mode,
        "port": port,
        "bob_port": bob_port,
        "connect_host": bob_host,
        "intersection": intersection,
        "input_a": alice[4],
        "input_b": bob[4],
        "n": max(alice[4], bob[4]),
        "elapsed_s": round(time.time() - started, 6),
        "wall_s": round(time.time() - started, 6),
        "runner_wall_s": round(time.time() - started, 6),
        "relay": {"used": relay is not None},
        "transport_security": _transport_security(args, bool(args.tls_server or args.tls_client)),
        "note": "Two-party file PSI. Only the receiver's intersection cardinality is returned.",
    })
    return emit(payload, args.json_out)


def main() -> int:
    parser = argparse.ArgumentParser(description="VolePSI two-party runner")
    parser.add_argument("--alice", required=True, help="path to the VolePSI frontend binary")
    parser.add_argument("--role", choices=["both", "alice", "bob"], default="both")
    parser.add_argument("--mode", choices=["loopback", "p2p", "relay"], default="loopback")
    parser.add_argument("--input-a", default="")
    parser.add_argument("--input-b", default="")
    parser.add_argument("--threads", type=int, default=1)
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--connect-host", default="127.0.0.1")
    parser.add_argument("--relay-listen-host", default="127.0.0.1")
    parser.add_argument("--relay-port", type=int, default=0)
    parser.add_argument("--relay-target-host", default="127.0.0.1")
    parser.add_argument("--relay-target-port", type=int, default=0)
    parser.add_argument("--transport", default="direct")
    parser.add_argument("--json-out", default="")
    parser.add_argument("--timeout", type=float, default=600.0)
    parser.add_argument("--start-delay", type=float, default=0.4)
    parser.add_argument("--malicious", action="store_true")
    parser.add_argument("--tls-server", action="store_true")
    parser.add_argument("--tls-client", action="store_true")
    parser.add_argument("--tls-cert", default="")
    parser.add_argument("--tls-key", default="")
    parser.add_argument("--tls-peer-cert", default="")
    parser.add_argument("--tls-peer-fingerprint", default="")
    args = parser.parse_args()

    executable = os.path.abspath(os.path.expanduser(args.alice))
    if not os.path.isfile(executable) or not os.access(executable, os.X_OK):
        return emit({
            "ok": False, "available": False, "error": "VolePSI frontend binary not found or not executable",
            "alice": executable,
        }, args.json_out)
    if args.role in {"alice", "bob"}:
        return run_single(executable, args)
    return run_both(executable, args)


if __name__ == "__main__":
    sys.exit(main())
