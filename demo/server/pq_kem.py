"""Post-quantum envelope prototype (contribution C3).

Replaces the RSA-OAEP key wrap of the upload envelope with an ML-KEM KEM.
The AES-256-CTR + HMAC-SHA256 body format is unchanged, so the two envelopes
are interchangeable at the payload level.  Only the standard library and the
local OpenSSL 3.5+ CLI are used.

Scope note (must stay in the thesis): this is *transport-layer* post-quantum
migration.  The PSI protocol itself is unchanged and is not claimed to be
quantum-safe.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import re
import shutil
import subprocess
import tempfile
import time
from typing import Any

VERSION = 1
ALG_DEFAULT = "ML-KEM-768"
SUPPORTED = ("ML-KEM-512", "ML-KEM-768", "ML-KEM-1024")
_KDF_SALT = b"psi-pq-kdf-v1"
_KDF_INFO = b"psi-envelope-v1"
_AAD_PREFIX = b"psi-pq-v1|"

_OPENSSL = (
    os.environ.get("PSI_OPENSSL", "").strip()
    or shutil.which("openssl")
    or r"C:\Program Files\Git\usr\bin\openssl.exe"
)
_CACHE: dict[str, list[str]] = {}


def _run(args: list[str], timeout: float = 60.0) -> bytes:
    proc = subprocess.run([_OPENSSL] + args, capture_output=True, timeout=timeout)
    if proc.returncode != 0:
        detail = (proc.stderr or b"").decode("utf-8", "replace")[:300]
        raise RuntimeError(f"openssl 失败：{' '.join(args[:3])} -> {detail}")
    return proc.stdout


def _kem_algorithms() -> list[str]:
    if "list" in _CACHE:
        return _CACHE["list"]
    try:
        out = _run(["list", "-kem-algorithms"]).decode("utf-8", "replace")
    except Exception:
        out = ""
    found = []
    for line in out.splitlines():
        match = re.search(r"ML-KEM-\d+", line.upper())
        if not match:
            match = re.search(r"MLKEM\d+", line.upper())
        if match:
            found.append(match.group(0).replace("MLKEM", "ML-KEM-"))
    found = sorted(set(found))
    _CACHE["list"] = found
    return found


def available() -> dict[str, Any]:
    algs = _kem_algorithms()
    try:
        version = _run(["version"]).decode("utf-8", "replace").strip()
    except Exception:
        version = ""
    return {
        "ok": bool(algs),
        "openssl": version,
        "algorithms": algs,
        "supported": [name for name in SUPPORTED if name in algs],
        "note": "需要 OpenSSL 3.5+；浏览器端 ML-KEM 仍需 JS 实现，本原型覆盖节点侧封装。",
    }


def keypair(alg: str = ALG_DEFAULT) -> dict[str, Any]:
    directory = tempfile.mkdtemp(prefix="pq-kem-")
    priv = os.path.join(directory, "priv.pem")
    pub = os.path.join(directory, "pub.pem")
    started = time.perf_counter()
    _run(["genpkey", "-algorithm", alg, "-out", priv])
    _run(["pkey", "-in", priv, "-pubout", "-out", pub])
    elapsed = time.perf_counter() - started
    return {
        "alg": alg,
        "public_pem": open(pub, "r", encoding="ascii").read(),
        "private_pem": open(priv, "r", encoding="ascii").read(),
        "public_key_bytes": os.path.getsize(pub),
        "private_key_bytes": os.path.getsize(priv),
        "keygen_s": round(elapsed, 6),
        "dir": directory,
    }


def encapsulate(public_pem: str, alg: str = ALG_DEFAULT) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="pq-encap-") as tmp:
        pub = os.path.join(tmp, "pub.pem")
        ct = os.path.join(tmp, "ct.bin")
        secret = os.path.join(tmp, "secret.bin")
        with open(pub, "w", encoding="ascii") as handle:
            handle.write(public_pem)
        started = time.perf_counter()
        _run(["pkeyutl", "-encap", "-inkey", pub, "-pubin", "-out", ct, "-secret", secret])
        elapsed = time.perf_counter() - started
        return {
            "ciphertext": open(ct, "rb").read(),
            "secret": open(secret, "rb").read(),
            "ciphertext_bytes": os.path.getsize(ct),
            "encap_s": round(elapsed, 6),
        }


def decapsulate(private_pem: str, ciphertext: bytes, alg: str = ALG_DEFAULT) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="pq-decap-") as tmp:
        priv = os.path.join(tmp, "priv.pem")
        ct = os.path.join(tmp, "ct.bin")
        secret = os.path.join(tmp, "secret.bin")
        with open(priv, "w", encoding="ascii") as handle:
            handle.write(private_pem)
        with open(ct, "wb") as handle:
            handle.write(ciphertext)
        started = time.perf_counter()
        _run(["pkeyutl", "-decap", "-inkey", priv, "-in", ct, "-secret", secret])
        elapsed = time.perf_counter() - started
        return {
            "secret": open(secret, "rb").read(),
            "decap_s": round(elapsed, 6),
        }


def _hkdf(secret: bytes, length: int = 64) -> bytes:
    prk = hmac.new(_KDF_SALT, secret, hashlib.sha256).digest()
    out = b""
    block = b""
    counter = 1
    while len(out) < length:
        block = hmac.new(prk, block + _KDF_INFO + bytes([counter]), hashlib.sha256).digest()
        out += block
        counter += 1
    return out[:length]


def _aes_ctr(key: bytes, iv: bytes, data: bytes, decrypt: bool = False) -> bytes:
    with tempfile.TemporaryDirectory(prefix="pq-aes-") as tmp:
        src = os.path.join(tmp, "in.bin")
        dst = os.path.join(tmp, "out.bin")
        with open(src, "wb") as handle:
            handle.write(data)
        args = ["enc", "-aes-256-ctr", "-K", key.hex(), "-iv", iv.hex(), "-in", src, "-out", dst]
        if decrypt:
            args.insert(1, "-d")
        _run(args)
        return open(dst, "rb").read()


def seal(public_pem: str, text: str, alg: str = ALG_DEFAULT) -> dict[str, Any]:
    if alg not in SUPPORTED:
        raise ValueError(f"不支持的 KEM 算法：{alg}")
    box = encapsulate(public_pem, alg)
    material = _hkdf(box["secret"])
    aes_key, mac_key = material[:32], material[32:]
    iv = os.urandom(16)
    ciphertext = _aes_ctr(aes_key, iv, str(text).encode("utf-8"))
    aad = _AAD_PREFIX + alg.encode("ascii") + b"|" + box["ciphertext"]
    mac = hmac.new(mac_key, aad + iv + ciphertext, hashlib.sha256).digest()
    return {
        "v": VERSION,
        "alg": alg,
        "kdf": "hkdf-sha256",
        "kem_ct": base64.b64encode(box["ciphertext"]).decode("ascii"),
        "iv": base64.b64encode(iv).decode("ascii"),
        "ciphertext": base64.b64encode(ciphertext).decode("ascii"),
        "mac": base64.b64encode(mac).decode("ascii"),
        "kem_ct_bytes": box["ciphertext_bytes"],
        "encap_s": box["encap_s"],
    }


def open_envelope(envelope: dict[str, Any], private_pem: str) -> str:
    if not isinstance(envelope, dict) or envelope.get("v") != VERSION:
        raise ValueError("不是 v1 抗量子信封")
    alg = str(envelope.get("alg") or "")
    if alg not in SUPPORTED:
        raise ValueError(f"不支持的 KEM 算法：{alg}")
    kem_ct = base64.b64decode(envelope["kem_ct"])
    iv = base64.b64decode(envelope["iv"])
    ciphertext = base64.b64decode(envelope["ciphertext"])
    mac = base64.b64decode(envelope["mac"])
    secret = decapsulate(private_pem, kem_ct, alg)["secret"]
    material = _hkdf(secret)
    aes_key, mac_key = material[:32], material[32:]
    aad = _AAD_PREFIX + alg.encode("ascii") + b"|" + kem_ct
    expected = hmac.new(mac_key, aad + iv + ciphertext, hashlib.sha256).digest()
    if not hmac.compare_digest(expected, mac):
        raise ValueError("信封完整性校验失败")
    return _aes_ctr(aes_key, iv, ciphertext, decrypt=True).decode("utf-8")


if __name__ == "__main__":
    import json
    import time

    info = available()
    print(json.dumps({"openssl": _OPENSSL, "supported": info.get("supported")}, ensure_ascii=False))
    for name in SUPPORTED:
        started = time.time()
        pair = keypair(name)
        box = seal(pair["public_pem"], "tag_0001\ntag_0002", name)
        plain = open_envelope(box, pair["private_pem"])
        print(json.dumps({
            "alg": name,
            "public_pem_bytes": len(pair["public_pem"].encode()),
            "kem_ct_bytes": box["kem_ct_bytes"],
            "envelope_json_bytes": len(json.dumps(box)),
            "encap_s": round(box["encap_s"], 4),
            "roundtrip_s": round(time.time() - started, 4),
            "roundtrip_ok": plain == "tag_0001\ntag_0002",
        }, ensure_ascii=False))
