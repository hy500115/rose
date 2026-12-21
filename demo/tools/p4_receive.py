"""Offline P4 result receiver (OpenSSL fallback for browsers without WebCrypto).

Usage:
    python demo/tools/p4_receive.py envelope.json key.pem [-o result.json]

The script only reads local files; it never contacts the demo server.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

import upload_crypto  # noqa: E402


def _oaep_args() -> "list[str]":
    return [
        "-pkeyopt", "rsa_padding_mode:oaep",
        "-pkeyopt", "rsa_oaep_md:sha256",
        "-pkeyopt", "rsa_mgf1_md:sha256",
    ]


def open_envelope(envelope: dict, private_pem: str) -> dict:
    with tempfile.TemporaryDirectory(prefix="p4-receive-") as folder:
        key_path = os.path.join(folder, "p4.key")
        with open(key_path, "w", encoding="ascii") as handle:
            handle.write(private_pem)
        material = upload_crypto._run([
            upload_crypto._OPENSSL, "pkeyutl", "-decrypt", "-inkey", key_path,
        ] + _oaep_args(), data=base64.b64decode(envelope["wrapped_key"]))
    if len(material) != 64:
        raise SystemExit("封装的密钥材料长度不对；私钥可能不属于这个任务")
    aes_key, mac_key = material[:32], material[32:]
    iv = base64.b64decode(envelope["iv"])
    ciphertext = base64.b64decode(envelope["ciphertext"])
    expected = hmac.new(mac_key, iv + ciphertext, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, str(envelope.get("mac") or "")):
        raise SystemExit("HMAC 校验失败：密文被改动，或私钥不属于这个任务")
    plain = upload_crypto._run([
        upload_crypto._OPENSSL, "enc", "-d", "-aes-256-ctr", "-nosalt",
        "-K", aes_key.hex(), "-iv", iv.hex(), "-nopad",
    ], data=ciphertext)
    return json.loads(plain.decode("utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(description="在科研机构本机解密 P4 结果密文")
    parser.add_argument("envelope", help="P4-result-envelope-*.json")
    parser.add_argument("key", help="P4-result-key-*.pem")
    parser.add_argument("-o", "--output", help="输出明文 JSON；不填则打印到标准输出")
    args = parser.parse_args()
    with open(args.envelope, "r", encoding="utf-8") as handle:
        payload = json.load(handle)
    envelope = payload.get("envelope") if isinstance(payload, dict) else None
    if not envelope:
        envelope = payload
    with open(args.key, "r", encoding="ascii") as handle:
        private_pem = handle.read()
    result = open_envelope(envelope, private_pem)
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as handle:
            handle.write(text + "\n")
        print("已解密并写入 %s（明文只在本机）" % args.output)
    else:
        print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

