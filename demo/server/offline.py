"""Offline-build policy and packaged runtime discovery.

The normal development build can use a lab backend, a remote tunnel, or the
Codex/API configuration on the developer's machine.  A distributable offline
build must not do any of those things implicitly.  Setting ``PSI_OFFLINE=1``
therefore turns those integrations into hard runtime boundaries.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

TRUTHY = {"1", "true", "yes", "on"}


def enabled() -> bool:
    return os.environ.get("PSI_OFFLINE", "").strip().lower() in TRUTHY


def manifest_path() -> Path | None:
    raw = os.environ.get("PSI_OFFLINE_MANIFEST", "").strip()
    if raw:
        return Path(raw).expanduser()
    root = Path(os.environ.get("PSI_PACKAGE_ROOT", "")).expanduser() if os.environ.get(
        "PSI_PACKAGE_ROOT", ""
    ).strip() else None
    if root:
        return root / "config" / "offline-manifest.json"
    return None


def _read_manifest() -> dict[str, Any]:
    path = manifest_path()
    if path is None or not path.is_file():
        return {}
    try:
        value = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _is_loopback_url(value: str) -> bool:
    text = value.strip().lower()
    return (
        text.startswith("http://127.0.0.1:")
        or text.startswith("http://localhost:")
        or text.startswith("http://[::1]:")
    )


def local_llm_requested() -> bool:
    if not enabled():
        return False
    base_url = os.environ.get("PSI_AGENT_LLM_BASE_URL", "").strip()
    return _is_loopback_url(base_url) or os.environ.get(
        "PSI_AGENT_LLM_LOCAL", ""
    ).strip().lower() in TRUTHY


def status() -> dict[str, Any]:
    manifest = _read_manifest()
    package_root = os.environ.get("PSI_PACKAGE_ROOT", "").strip()
    return {
        "enabled": enabled(),
        "local_only": enabled(),
        "package_root": package_root,
        "manifest": str(manifest_path()) if manifest_path() is not None else "",
        "manifest_loaded": bool(manifest),
        "release": manifest.get("release", ""),
        "edition": manifest.get("edition", "offline" if enabled() else "development"),
        "local_llm_requested": local_llm_requested(),
    }

