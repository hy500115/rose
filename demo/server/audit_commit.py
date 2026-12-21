"""Merkle commitments, sampling proofs and deviation records for threshold PSI.

This is the auditable layer of the demo.  Before a protocol run, every party
commits to its sorted token set *and* to the session parameters.  After the
run, the coordinator asks each party for inclusion proofs at random indices
and verifies them.  A party that swapped its set, tampered with the threshold
or replayed an old session is detected and recorded, and the coordinator still
never learns any element.

The module is pure standard library and independent from the C++ backend so
the audit experiments can be reproduced on any machine.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import threading
import time
from typing import Any, Iterable

VERSION = 1
MAX_LEAVES = 1 << 20
COMMIT_TTL = 6 * 3600.0

_LEAF_PREFIX = b"psi-leaf-v1|"
_NODE_PREFIX = b"\x01"
_PARAM_PREFIX = b"psi-params-v1|"
_BIND_PREFIX = b"psi-commit-v1|"

_LOCK = threading.RLock()
_COMMITMENTS: dict[str, dict[str, Any]] = {}
_DEVIATIONS: list[dict[str, Any]] = []
_MAX_DEVIATIONS = 500


def _sha256(data: bytes) -> bytes:
    return hashlib.sha256(data).digest()


def leaf_hash(element: str) -> bytes:
    return _sha256(_LEAF_PREFIX + element.encode("utf-8"))


def build(elements: Iterable[str]) -> tuple[list[str], list[list[bytes]]]:
    """Return (sorted leaves, merkle levels).  Odd nodes are promoted."""
    leaves = sorted({str(item) for item in elements if str(item)})
    if not leaves:
        raise ValueError("集合为空，无法建立承诺")
    if len(leaves) > MAX_LEAVES:
        raise ValueError(f"集合超过 {MAX_LEAVES:,} 条，无法建立承诺")
    level = [leaf_hash(item) for item in leaves]
    levels = [level]
    while len(level) > 1:
        nxt: list[bytes] = []
        for index in range(0, len(level), 2):
            left = level[index]
            right = level[index + 1] if index + 1 < len(level) else level[index]
            nxt.append(_sha256(_NODE_PREFIX + left + right))
        levels.append(nxt)
        level = nxt
    return leaves, levels


def root_of(levels: list[list[bytes]]) -> str:
    return levels[-1][0].hex()


def proof_of(levels: list[list[bytes]], index: int) -> list[str]:
    if index < 0 or index >= len(levels[0]):
        raise ValueError("索引越界")
    siblings: list[str] = []
    cursor = index
    for level in levels[:-1]:
        sibling = cursor ^ 1
        if sibling >= len(level):
            sibling = cursor
        siblings.append(level[sibling].hex())
        cursor //= 2
    return siblings


def verify_proof(leaf_hex: str, index: int, siblings: list[str], root_hex: str) -> bool:
    if index < 0 or not isinstance(siblings, list):
        return False
    try:
        node = bytes.fromhex(leaf_hex)
    except (TypeError, ValueError):
        return False
    cursor = index
    for sibling_hex in siblings:
        try:
            sibling = bytes.fromhex(sibling_hex)
        except (TypeError, ValueError):
            return False
        if cursor % 2 == 0:
            node = _sha256(_NODE_PREFIX + node + sibling)
        else:
            node = _sha256(_NODE_PREFIX + sibling + node)
        cursor //= 2
    return node.hex() == root_hex


def canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def params_digest(params: dict[str, Any]) -> str:
    return _sha256(_PARAM_PREFIX + canonical(params).encode("utf-8")).hex()


def binding(set_root: str, params: dict[str, Any], nonce: str) -> str:
    body = _BIND_PREFIX + set_root.encode() + b"|" + params_digest(params).encode() + b"|" + nonce.encode()
    return _sha256(body).hex()


def detection_probability(n: int, bad: int, sample: int) -> float:
    """Probability that at least one of `sample` draws hits a bad leaf.

    This is the *proof-only* detection rate: it applies when the verifier can
    only rely on Merkle paths (for example after the staged set was cleared).
    When the verifier can re-read the set, comparing recomputed roots is
    deterministic and detects any change with probability 1.
    """
    if n <= 0 or bad <= 0 or sample <= 0:
        return 0.0
    sample = min(sample, n)
    bad = min(bad, n)
    if n - sample < bad:
        return 1.0
    try:
        return 1.0 - math.comb(n - sample, bad) / math.comb(n, bad)
    except (ValueError, ZeroDivisionError):
        return 0.0


def record(kind: str, detail: str, role: Any = None, staged_id: str = "") -> dict[str, Any]:
    item = {
        "ts": round(time.time(), 3),
        "kind": kind,
        "detail": detail,
        "role": role,
        "staged_id": staged_id,
    }
    with _LOCK:
        _DEVIATIONS.append(item)
        if len(_DEVIATIONS) > _MAX_DEVIATIONS:
            del _DEVIATIONS[: len(_DEVIATIONS) - _MAX_DEVIATIONS]
    return item


def deviations(limit: int = 50) -> list[dict[str, Any]]:
    with _LOCK:
        return list(_DEVIATIONS[-max(1, int(limit)):][::-1])


def clear_deviations() -> None:
    with _LOCK:
        _DEVIATIONS.clear()


def _cleanup() -> None:
    now = time.time()
    with _LOCK:
        stale = [key for key, item in _COMMITMENTS.items() if now - item["created_at"] > COMMIT_TTL]
        for key in stale:
            _COMMITMENTS.pop(key, None)


def commit(staged_id: str, role: int, elements: Iterable[str],
           params: dict[str, Any]) -> dict[str, Any]:
    _cleanup()
    leaves, levels = build(elements)
    root = root_of(levels)
    nonce = os.urandom(16).hex()
    record_item = {
        "staged_id": staged_id,
        "role": int(role),
        "leaves": leaves,
        "levels": levels,
        "set_root": root,
        "params": params,
        "params_digest": params_digest(params),
        "nonce": nonce,
        "binding": binding(root, params, nonce),
        "created_at": time.time(),
        "version": VERSION,
    }
    with _LOCK:
        _COMMITMENTS[staged_id] = record_item
    return {
        "ok": True,
        "version": VERSION,
        "staged_id": staged_id,
        "role": int(role),
        "leaves": len(leaves),
        "set_root": root,
        "params_digest": record_item["params_digest"],
        "nonce": nonce,
        "binding": record_item["binding"],
        "algorithm": "sha256-merkle-v1",
    }


def challenge(staged_id: str, indices: list[int]) -> dict[str, Any]:
    _cleanup()
    with _LOCK:
        item = _COMMITMENTS.get(staged_id)
    if item is None:
        raise ValueError("没有该 staged_id 的承诺；请先调用 /api/node/commit")
    levels = item["levels"]
    leaves = item["leaves"]
    proofs = []
    for raw in indices:
        try:
            index = int(raw)
        except (TypeError, ValueError):
            raise ValueError("indices 必须是整数列表") from None
        if index < 0 or index >= len(leaves):
            raise ValueError(f"索引 {index} 越界（0..{len(leaves) - 1}）")
        proofs.append({
            "index": index,
            "leaf": leaf_hash(leaves[index]).hex(),
            "element_digest": hashlib.sha256(leaves[index].encode("utf-8")).hexdigest()[:16],
            "siblings": proof_of(levels, index),
        })
    return {
        "ok": True,
        "staged_id": staged_id,
        "set_root": item["set_root"],
        "leaves": len(leaves),
        "proofs": proofs,
    }


def verify(staged_id: str, expected_root: str, params: dict[str, Any], nonce: str,
           proofs: list[dict[str, Any]], current_elements: Iterable[str] | None = None) -> dict[str, Any]:
    _cleanup()
    with _LOCK:
        item = _COMMITMENTS.get(staged_id)
    if item is None:
        record("MISSING_COMMIT", "验证时找不到承诺记录，可能被清理或从未提交", staged_id=staged_id)
        return {"ok": False, "checks": {"commit_exists": False}, "deviations": ["MISSING_COMMIT"]}

    problems: list[str] = []
    checks: dict[str, Any] = {}

    current_root = item["set_root"]
    if current_elements is not None:
        try:
            _, levels_now = build(current_elements)
            current_root = root_of(levels_now)
        except ValueError:
            current_root = ""
        checks["set_unchanged"] = current_root == expected_root
        if not checks["set_unchanged"]:
            problems.append("SET_CHANGED")

    checks["root_matches"] = item["set_root"] == expected_root
    if not checks["root_matches"] and "SET_CHANGED" not in problems:
        problems.append("ROOT_MISMATCH")

    expected_binding = binding(expected_root, params, nonce) if expected_root and nonce else ""
    checks["params_bound"] = bool(expected_binding) and expected_binding == item["binding"]
    if not checks["params_bound"]:
        problems.append("PARAM_MISMATCH")

    checked = 0
    for proof in proofs or []:
        try:
            index = int(proof["index"])
            leaf_hex = str(proof["leaf"])
            siblings = proof["siblings"]
        except (KeyError, TypeError, ValueError):
            problems.append("PROOF_MALFORMED")
            break
        if not verify_proof(leaf_hex, index, siblings, expected_root):
            problems.append("PROOF_INVALID")
            break
        checked += 1
    checks["proofs_checked"] = checked
    checks["proofs_valid"] = checked == len(proofs or [])

    for kind in dict.fromkeys(problems):
        record(kind, f"审计校验失败：{kind}", role=item.get("role"), staged_id=staged_id)

    return {
        "ok": not problems,
        "checks": checks,
        "deviations": list(dict.fromkeys(problems)),
        "checked_proofs": checked,
    }


def commitment_info(staged_id: str) -> dict[str, Any] | None:
    with _LOCK:
        item = _COMMITMENTS.get(staged_id)
    if item is None:
        return None
    return {
        "staged_id": staged_id,
        "role": item["role"],
        "leaves": len(item["leaves"]),
        "set_root": item["set_root"],
        "params_digest": item["params_digest"],
        "binding": item["binding"],
        "created_at": item["created_at"],
        "version": item["version"],
    }
