"""Encrypt a computed cohort result to the research institute (P4).

The compute demo is allowed to calculate, but the result should belong to P4.
When a task is created in encrypted-delivery mode the demo generates a fresh
RSA key pair, returns the private half to P4 exactly once, and keeps only the
public key.  After the PSI run the result is sealed as:

    RSA-OAEP-256(AES key || HMAC key) + AES-256-CTR + HMAC-SHA256

The task store keeps only the envelope.  P4 opens ``/p4/receive`` (or the
offline receiver file) with the private key to decrypt locally.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
import tempfile
from typing import Any

import upload_crypto as _uc

ALG = "RSA-OAEP-256+AES-256-CTR+HMAC-SHA256"
VERSION = 1
KEY_BITS = 2048
MATERIAL = 64  # 32-byte AES key + 32-byte HMAC key


def available() -> bool:
    return bool(_uc._OPENSSL)


def _require() -> None:
    if not _uc._OPENSSL:
        raise ValueError("平台缺少 openssl，无法启用 P4 结果加密投递")


def _oaep_args() -> "list[str]":
    return [
        "-pkeyopt", "rsa_padding_mode:oaep",
        "-pkeyopt", "rsa_oaep_md:sha256",
        "-pkeyopt", "rsa_mgf1_md:sha256",
    ]


def _fingerprint(public_pem: str) -> str:
    with tempfile.TemporaryDirectory(prefix="p4-fp-") as folder:
        path = os.path.join(folder, "p4-public.pem")
        with open(path, "w", encoding="ascii") as handle:
            handle.write(public_pem)
        der = _uc._run([_uc._OPENSSL, "pkey", "-pubin", "-in", path, "-outform", "DER"])
    return hashlib.sha256(der).hexdigest()


def generate_keypair() -> "tuple[str, str, str]":
    """Return ``(private_pem, public_pem, fingerprint)``.

    The caller must hand ``private_pem`` to P4 once and must not persist it.
    """
    _require()
    with tempfile.TemporaryDirectory(prefix="p4-key-") as folder:
        key_path = os.path.join(folder, "p4-result.key")
        public_path = os.path.join(folder, "p4-result.pub")
        _uc._run([
            _uc._OPENSSL, "genpkey", "-algorithm", "RSA",
            "-pkeyopt", "rsa_keygen_bits:%d" % KEY_BITS,
            "-out", key_path,
        ], timeout=120)
        _uc._run([_uc._OPENSSL, "pkey", "-in", key_path, "-pubout", "-out", public_path])
        with open(key_path, "r", encoding="ascii") as handle:
            private_pem = handle.read()
        with open(public_path, "r", encoding="ascii") as handle:
            public_pem = handle.read()
    return private_pem, public_pem, _fingerprint(public_pem)


def seal(public_pem: str, payload: bytes) -> "dict[str, Any]":
    """Seal ``payload`` to ``public_pem`` and return a JSON-safe envelope."""
    _require()
    material = secrets.token_bytes(MATERIAL)
    aes_key, mac_key = material[:32], material[32:]
    iv = secrets.token_bytes(16)
    with tempfile.TemporaryDirectory(prefix="p4-seal-") as folder:
        public_path = os.path.join(folder, "p4-public.pem")
        with open(public_path, "w", encoding="ascii") as handle:
            handle.write(public_pem)
        wrapped = _uc._run(
            [_uc._OPENSSL, "pkeyutl", "-encrypt", "-pubin", "-inkey", public_path] + _oaep_args(),
            data=material,
        )
        fingerprint = _fingerprint(public_pem)
    ciphertext = _uc._run(
        [_uc._OPENSSL, "enc", "-aes-256-ctr", "-nosalt",
         "-K", aes_key.hex(), "-iv", iv.hex(), "-nopad"],
        data=payload,
    )
    mac = hmac.new(mac_key, iv + ciphertext, hashlib.sha256).hexdigest()
    return {
        "v": VERSION,
        "alg": ALG,
        "wrapped_key": base64.b64encode(wrapped).decode("ascii"),
        "iv": base64.b64encode(iv).decode("ascii"),
        "ciphertext": base64.b64encode(ciphertext).decode("ascii"),
        "mac": mac,
        "key_fingerprint": fingerprint,
        "key_size": KEY_BITS,
        "note": "结果已用 P4 公钥封装；平台只保留密文，私钥只在科研机构本机。",
    }


def describe() -> "dict[str, Any]":
    return {
        "available": available(),
        "alg": ALG,
        "version": VERSION,
        "key_size": KEY_BITS,
        "reason": "" if available() else "未找到 openssl",
    }

