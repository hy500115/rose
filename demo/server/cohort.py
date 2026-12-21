"""Cross-hospital cohort deduplication on top of the two-party PSI demo.

The research institute (P4) creates a task, the two hospitals (P1/P2) each
upload a cohort list that is normalised and keyed-hashed on their own node,
and only the counts come back.  Nothing in this module ever stores a name,
a birth date or an insurance number.
"""

from __future__ import annotations

import csv
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import threading
import time
import unicodedata
from datetime import date, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

import p4_delivery

TASK_TTL = 2 * 3600.0
MAX_TASKS = 50
MAX_EVENTS = 200
MAX_ITEMS = 1 << 20
CATALOG_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "data", "icd10-cn-v601.csv",
)
PINYIN_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "data", "icd10-pinyin.tsv",
)
CATALOG_VERSION = "ICD-10 中文临床编码目录 v6.01（内置演示目录）"
CATALOG_SOURCE = "https://github.com/yilane/rag-project-icd10/blob/main/data/ICD_10v601.csv"
POPULAR_CODES = [
    "E11", "I10", "I25", "J45", "N18", "G40", "I63", "I21", "C34", "J44",
    "K29", "M17", "F32", "E78", "N20", "H25", "G20", "I48", "J18", "C50",
]
_ALIASES = {
    "糖尿病": "E11", "二型糖尿病": "E11", "2型糖尿病": "E11",
    "2型": "E11", "二型": "E11", "II型糖尿病": "E11", "II型": "E11",
    "T2DM": "E11", "TYPE2DM": "E11", "2DM": "E11", "EX2": "E11", "EXTNB": "E11",
    "一型糖尿病": "E10", "1型糖尿病": "E10",
    "1型": "E10", "一型": "E10", "I型糖尿病": "E10", "I型": "E10",
    "T1DM": "E10", "TYPE1DM": "E10", "1DM": "E10",
    "高血压": "I10", "高血压病": "I10",
    "冠心病": "I25", "哮喘": "J45", "慢性肾病": "N18", "尿毒症": "N18",
    "癫痫": "G40", "脑梗死": "I63", "心梗": "I21", "心肌梗死": "I21",
    "肺癌": "C34", "慢阻肺": "J44", "胃炎": "K29", "关节炎": "M17",
    "抑郁": "F32", "抑郁症": "F32", "高脂血症": "E78", "血脂异常": "E78",
    "肾结石": "N20", "白内障": "H25", "帕金森": "G20", "帕金森病": "G20",
    "房颤": "I48", "心房颤动": "I48", "肺炎": "J18", "乳腺癌": "C50",
    "TNB": "E11", "GXY": "I10", "GXB": "I25", "XC": "J45", "MXGNB": "N18",
    "NDZ": "N18", "DX": "G40", "NG": "I63", "XM": "I21", "XJG": "I21",
    "FAC": "C34", "MZFE": "J44", "WY": "K29", "GJY": "M17", "YY": "F32",
    "YYZ": "F32", "GZXZ": "E78", "XZZC": "E78", "JS": "N20", "BNZ": "H25",
    "PJS": "G20", "PJSB": "G20", "FC": "I48", "XFFC": "I48", "FY": "J18",
    "RXA": "C50",
}
_KEY_MODES = {"insurance", "disease"}
_MATCH_MODES = {"category", "exact"}

_WS = re.compile(r"\s+")
_BIRTH = re.compile(r"^(\d{4})-?(\d{1,2})(?:-(\d{1,2}))?$")
_ICD = re.compile(
    r"^([A-Z]\d{2})(?:\.?([0-9A-Z]{1,6}))?"
    r"(?:\+[A-Z]\d{2}(?:\.\d{1,6})?\*)?[*+]?$"
)
_SALT = re.compile(r"^[0-9a-fA-F]{32}$")

_LOCK = threading.RLock()
_TASKS: "dict[str, dict[str, Any]]" = {}

RESULT_SCHEMA_VERSION = "p4-result-v3"
RESULT_KIND = "ptpsi_shared_cohort"
K_SEMANTICS = "probabilistic_intersection_threshold"
PERIOD_SEMANTICS = "label_only"


def topology_info() -> "dict[str, Any]":
    """Public role and trust-boundary description for the two-hospital flow."""
    return {
        "platform_owner": "P4",
        "platform_label": "科研机构 P4 自托管任务平台",
        "external_platform": None,
        "data_parties": [
            {"id": "P1", "name": "医院甲", "node_role": "alice"},
            {"id": "P2", "name": "医院乙", "node_role": "bob"},
        ],
        "result_recipient": "P4",
        "protocol": "ccs23-ptpsi-gate + volepsi-oprf-psi (auto fallback: blazingfast-psi)",
        "protocol_boundary": (
            "P1/P2 真实暂存数据先执行 CCS'23 风格 pTPSI：GS 哈希过滤与 MP-SPDZ F-count "
            "共同判断交集是否超过概率门限。未通过时只交付 ⊥；通过后才运行最终两方 PSI。"
            "最终 PSI 在两节点均具备 VolePSI OPRF 实现时优先使用 VolePSI，否则回退 BlazingFastPSI。"
        ),
    }


def threshold_plan(k: int) -> "dict[str, Any]":
    import ptpsi

    return ptpsi.gs_plan(
        int(k),
        floor=20,
        ceiling=1200,
        default_rounds=os.environ.get("PSI_MPC_GS_ROUNDS", "200"),
    )


class CohortError(ValueError):
    """Validation or execution error with an HTTP status attached."""

    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


def _now() -> float:
    return time.time()


def _stamp() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _text(value: Any) -> str:
    return unicodedata.normalize("NFKC", str(value if value is not None else "")).strip()


def normalize_name(value: Any) -> str:
    text = _WS.sub("", _text(value))
    if not text:
        raise ValueError("姓名为空")
    return text.lower() if text.isascii() else text


def normalize_birth(value: Any) -> str:
    raw = _text(value)
    numeric = re.fullmatch(r"(\d+)(?:\.0+)?", _WS.sub("", raw))
    if numeric:
        whole = int(numeric.group(1))
        if 100000 <= whole <= 999999:
            year, month = divmod(whole, 100)
            if 1900 <= year <= 2100 and 1 <= month <= 12:
                return "%04d-%02d" % (year, month)
        if 20000 <= whole <= 80000:
            value_date = date(1899, 12, 30) + timedelta(days=whole)
            return "%04d-%02d" % (value_date.year, value_date.month)
    text = raw.replace("年", "-").replace("月", "").replace("/", "-").replace(".", "-")
    text = _WS.sub("", text)
    match = _BIRTH.fullmatch(text)
    if not match:
        raise ValueError("出生年月格式无法识别")
    year = int(match.group(1))
    month = int(match.group(2))
    if not (1900 <= year <= 2100) or not (1 <= month <= 12):
        raise ValueError("出生年月超出范围")
    return "%04d-%02d" % (year, month)


def normalize_disease(value: Any) -> "tuple[str, str]":
    text = _WS.sub("", _text(value)).upper()
    match = _ICD.fullmatch(text)
    if not match:
        raise ValueError("病种编码无法识别")
    base = match.group(1)
    full = base + ("." + match.group(2) if match.group(2) else "")
    return full, base


def _load_pinyin_index() -> "dict[str, tuple[str, str]]":
    by_code: "dict[str, tuple[str, str]]" = {}
    if not os.path.isfile(PINYIN_PATH):
        return by_code
    with open(PINYIN_PATH, "r", encoding="utf-8", newline="") as handle:
        for line in handle:
            if not line or line.startswith("#"):
                continue
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 3 or not parts[0]:
                continue
            by_code[parts[0]] = (parts[1].upper(), parts[2].upper())
    return by_code


_PINYIN_INDEX = _load_pinyin_index()


def _load_catalog() -> "tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]":
    """Load the bundled Chinese ICD-10 directory once at process start."""
    items: "list[dict[str, Any]]" = []
    by_code: "dict[str, dict[str, Any]]" = {}
    if not os.path.isfile(CATALOG_PATH):
        return items, by_code
    with open(CATALOG_PATH, "r", encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            raw_code = _text((row or {}).get("code"))
            name = _text((row or {}).get("disease"))
            if not raw_code or not name:
                continue
            try:
                full, base = normalize_disease(raw_code)
            except ValueError:
                continue
            if full in by_code:
                continue
            pinyin, pinyin_read = _PINYIN_INDEX.get(full, ("", ""))
            item = {
                "code": full,
                "base": base,
                "name": name,
                "source": "catalog",
                "pinyin": pinyin,
                "pinyin_read": pinyin_read,
            }
            by_code[full] = item
            items.append(item)
    return items, by_code


_CATALOG, _CATALOG_BY_CODE = _load_catalog()


def catalog_info() -> "dict[str, Any]":
    return {
        "version": CATALOG_VERSION,
        "source": CATALOG_SOURCE,
        "count": len(_CATALOG),
        "terminologies": [
            {"id": "icd10", "label": "ICD-10 中文目录", "enabled": True},
            {"id": "orpha", "label": "ORPHA 罕见病", "enabled": False, "note": "后续扩展"},
            {"id": "omim", "label": "OMIM", "enabled": False, "note": "后续扩展"},
            {"id": "hpo", "label": "HPO 表型", "enabled": False, "note": "后续扩展"},
        ],
    }


def diseases() -> "list[dict[str, Any]]":
    """Popular quick picks; full search uses search_diseases()."""
    out: "list[dict[str, Any]]" = []
    for code in POPULAR_CODES:
        item = _CATALOG_BY_CODE.get(code)
        if item:
            out.append(dict(item))
    if not out:
        out = [dict(item) for item in _CATALOG[:20]]
    return out


def _catalog_match(query: str, limit: int = 30) -> "tuple[list[dict[str, Any]], int]":
    text = _text(query)
    if not text:
        picks = diseases()
        return picks[:limit], len(picks)
    upper = text.upper()
    tokens = [token for token in re.split(r"[\s,，;；、]+", upper) if token]
    compact = "".join(tokens)
    if not tokens:
        picks = diseases()
        return picks[:limit], len(picks)
    alias_bases = {
        code for alias, code in _ALIASES.items()
        if all(token in alias.upper() for token in tokens)
    }
    scored: "list[tuple[tuple[int, int, str], dict[str, Any]]]" = []
    total = 0
    for item in _CATALOG:
        code = item["code"]
        name = item["name"]
        pinyin = item.get("pinyin", "")
        pinyin_read = item.get("pinyin_read", "")
        direct = all(token in (code + " " + name).upper() for token in tokens)
        alias_hit = item["base"] in alias_bases
        pinyin_hit = bool(pinyin) and all(
            token in (pinyin + " " + pinyin_read) for token in tokens
        )
        if not direct and not alias_hit and not pinyin_hit:
            continue
        total += 1
        if code == compact:
            rank = 0
        elif compact and code.startswith(compact):
            rank = 1
        elif alias_hit:
            rank = 1
        elif compact and (pinyin == compact or pinyin_read == compact):
            rank = 2
        elif name.upper().startswith(tokens[0]):
            rank = 3
        elif compact and (pinyin.startswith(compact) or pinyin_read.startswith(compact)):
            rank = 3
        else:
            rank = 4
        matched = dict(item)
        if not direct and alias_hit:
            matched["match"] = "alias"
        elif not direct and pinyin_hit:
            matched["match"] = "pinyin"
        elif compact and compact in code:
            matched["match"] = "code"
        else:
            matched["match"] = "name"
        scored.append(((rank, len(code), code), matched))
    scored.sort(key=lambda pair: pair[0])
    return [dict(item) for _, item in scored[:limit]], total


def search_diseases(query: str = "", limit: int = 30) -> "dict[str, Any]":
    try:
        count = max(1, min(80, int(limit)))
    except (TypeError, ValueError):
        count = 30
    items, total = _catalog_match(query, count)
    return {
        "ok": True,
        "query": _text(query),
        "total": total,
        "returned": len(items),
        "items": items,
        "catalog": catalog_info(),
    }


def resolve_disease(payload: "dict[str, Any]") -> "dict[str, Any]":
    raw = payload.get("disease", payload.get("disease_code", ""))
    try:
        full, base = normalize_disease(raw)
    except ValueError:
        text = _text(raw)
        alias = _ALIASES.get(text) or _ALIASES.get(text.upper())
        if alias:
            full, base = alias, alias
        else:
            exact = [item for item in _CATALOG if item["name"] == text]
            if not exact:
                raise CohortError(
                    "病种无法识别；请输入 ICD-10 编码（如 E11 / E11.9）或从目录建议中选择"
                ) from None
            chosen = min(exact, key=lambda item: (len(item["code"]), item["code"]))
            full, base = chosen["code"], chosen["base"]
    item = _CATALOG_BY_CODE.get(full)
    if item is None and "." not in full:
        item = _CATALOG_BY_CODE.get(base)
    name = _text(payload.get("disease_name"))
    if not name and item:
        name = item["name"]
    if not name:
        name = "自定义编码 %s" % full
    match_mode = str(payload.get("match_mode") or ("exact" if "." in full else "category")).lower()
    if match_mode not in _MATCH_MODES:
        raise CohortError("match_mode 只能是 category 或 exact")
    if match_mode == "category":
        scope_label = "%s.* 全部亚型" % base
    else:
        scope_label = "%s 精确匹配" % full
    return {
        "disease": full,
        "disease_base": base,
        "disease_name": name[:120],
        "disease_source": "catalog" if item else "custom",
        "disease_catalog_version": CATALOG_VERSION if item else "自定义编码（不在内置目录）",
        "match_mode": match_mode,
        "scope_label": scope_label,
    }


def normalize_insurance(value: Any) -> str:
    return re.sub(r"[\s\-_]", "", _text(value)).upper()


def mapping_key(value: Any) -> str:
    return _WS.sub("", _text(value)).upper()


def _clean_delimited_text(text: Any) -> str:
    """Normalize CSV text and turn binary/NUL input into a clear 4xx error."""
    value = str(text or "")
    if value.startswith("\ufffe") or value.startswith("\ufeff"):
        value = value[1:]
    if "\x00" not in value:
        return value
    # A UTF-16LE file decoded as UTF-8 has NUL bytes between ASCII characters.
    # Recover the ASCII skeleton first when the padding is dense; the browser
    # normally decodes UTF-16 correctly, so this is a server-side fallback.
    if value.count("\x00") >= max(1, len(value) // 8):
        value = value.replace("\x00", "")
        value = value.lstrip("\ufffd\ufffd\ufffd")
    if "\x00" in value:
        raise CohortError(
            "CSV 文件中包含 NUL 字节，可能是 UTF-16 或二进制文件；"
            "请另存为 UTF-8 CSV 后重新上传"
        )
    return value


def parse_mapping(text: str) -> "tuple[dict[str, tuple[str, str]], dict[str, int]]":
    """Parse hospital-local code/name to canonical ICD-10 mappings.

    Accepted columns are ``local,canonical`` (or 原值,统一编码).  Invalid
    target codes are skipped and counted so the upload can report a visible
    data-quality number without exposing any patient row.
    """
    mapping: "dict[str, tuple[str, str]]" = {}
    stats = {"rows": 0, "invalid": 0, "duplicates": 0}
    if not text or not str(text).strip():
        return mapping, stats
    text = _clean_delimited_text(text)
    try:
        for cells in csv.reader(io.StringIO(str(text)), skipinitialspace=True):
            cells = [str(cell or "").strip() for cell in cells]
            if not any(cells):
                continue
            if len(cells) == 1:
                cells = [cell.strip() for cell in re.split(r"[|\t]", cells[0])]
            if len(cells) < 2:
                stats["invalid"] += 1
                continue
            if cells[0].lower() in {"local", "source", "原值", "院内编码", "院内码"}:
                continue
            key = mapping_key(cells[0])
            try:
                full, base = normalize_disease(cells[1])
            except ValueError:
                stats["invalid"] += 1
                continue
            stats["rows"] += 1
            if key in mapping:
                stats["duplicates"] += 1
            mapping[key] = (full, base)
    except csv.Error:
        stats["invalid"] += 1
    return mapping, stats


def canonical_disease(raw: Any, mapping: "dict[str, tuple[str, str]]") -> "tuple[str, str, bool]":
    key = mapping_key(raw)
    if key in mapping:
        full, base = mapping[key]
        return full, base, True
    full, base = normalize_disease(raw)
    return full, base, False


def validate_salt(value: Any) -> str:
    text = str(value or "").strip()
    if not _SALT.fullmatch(text):
        raise CohortError("任务盐必须是 32 位十六进制")
    return text.lower()


def token_of(key: str, salt: str) -> int:
    digest = hmac.new(bytes.fromhex(salt), key.encode("utf-8"), hashlib.sha256).digest()
    return int.from_bytes(digest[:4], "big")


def key_of(row: "dict[str, str]", key_mode: str) -> str:
    if key_mode == "insurance":
        parts = [row["name"], row["birth"], row["insurance"]]
    else:
        parts = [row["name"], row["birth"], row["disease_base"]]
    return "\x1f".join(parts)


def _csv_rows(text: str) -> "list[list[str]]":
    if not isinstance(text, str):
        raise CohortError("输入必须是文本")
    text = _clean_delimited_text(text)
    rows: "list[list[str]]" = []
    header_seen = False
    try:
        for raw in csv.reader(io.StringIO(text), skipinitialspace=True):
            cells = [str(cell or "").strip() for cell in raw]
            if not any(cells):
                continue
            if len(cells) == 1:
                cells = [cell.strip() for cell in re.split(r"[|\t]", cells[0])]
            if not header_seen:
                header_seen = True
                if cells and cells[0].lower() in {"name", "姓名"}:
                    continue
            rows.append(cells)
    except csv.Error as exc:
        raise CohortError(
            "CSV 格式无法解析（%s）；请检查引号或另存为 UTF-8 CSV 后重试" % exc
        ) from None
    return rows


def tokenize_csv(text: str, salt: str, disease: str, key_mode: str = "disease",
                 match_mode: str = "category", mapping_text: str = "") -> "tuple[list[int], dict[str, Any]]":
    """Normalise a hospital CSV and return (tokens, stats).

    Only rows whose ICD base code matches the task disease reach the token
    stage, so unrelated patients are never uploaded.
    """
    salt = validate_salt(salt)
    try:
        target_full, target_base = normalize_disease(disease)
    except ValueError:
        raise CohortError("任务病种编码格式不合法：%s" % disease) from None
    match_mode = str(match_mode or "category").lower()
    if match_mode not in _MATCH_MODES:
        raise CohortError("match_mode 只能是 category 或 exact")
    scope_label = ("%s.* 全部亚型" % target_base) if match_mode == "category" else (
        "%s 精确匹配" % target_full)
    mode = str(key_mode or "disease").lower()
    if mode not in _KEY_MODES:
        raise CohortError("key_mode 只能是 insurance 或 disease")
    mapping, mapping_stats = parse_mapping(mapping_text)

    stats: "dict[str, Any]" = {
        "rows": 0,
        "valid": 0,
        "filtered": 0,
        "invalid": 0,
        "missing_key": 0,
        "duplicates": 0,
        "unmapped": 0,
        "matched": 0,
        "mapped_rows": 0,
        "mapping_rows": mapping_stats["rows"],
        "mapping_invalid": mapping_stats["invalid"],
        "mapping_duplicates": mapping_stats["duplicates"],
        "unique": 0,
        "key_mode": mode,
        "match_mode": match_mode,
    }
    values: "list[int]" = []
    seen: "set[int]" = set()
    for cells in _csv_rows(text):
        stats["rows"] += 1
        if len(cells) < 3:
            stats["invalid"] += 1
            continue
        try:
            row = {
                "name": normalize_name(cells[0]),
                "birth": normalize_birth(cells[1]),
                "insurance": normalize_insurance(cells[3]) if len(cells) > 3 else "",
            }
        except ValueError:
            stats["invalid"] += 1
            continue
        try:
            full, base, mapped = canonical_disease(cells[2], mapping)
            row["disease"] = full
            row["disease_base"] = base
        except ValueError:
            stats["unmapped"] += 1
            continue
        if mapped:
            stats["mapped_rows"] += 1
        matched = (base == target_base) if match_mode == "category" else (full == target_full)
        if not matched:
            stats["filtered"] += 1
            continue
        stats["matched"] += 1
        if mode == "insurance" and not row["insurance"]:
            stats["missing_key"] += 1
            continue
        stats["valid"] += 1
        token = token_of(key_of(row, mode), salt)
        if token in seen:
            stats["duplicates"] += 1
            continue
        seen.add(token)
        values.append(token)
        if len(values) > MAX_ITEMS:
            raise CohortError("单方最多 %s 条，请先抽样" % format(MAX_ITEMS, ","))
    stats["unique"] = len(values)
    if not values:
        if stats["unmapped"]:
            raise CohortError(
                "有 %s 行病种无法映射到 ICD-10；请上传映射表（原值,统一编码）或改用标准编码"
                % format(stats["unmapped"], ",")
            )
        if stats["missing_key"]:
            raise CohortError("匹配键选了医保号，但文件里没有有效医保号；请改用姓名+出生年月+病种")
        raise CohortError("没有符合病种范围 %s 的有效记录" % scope_label)
    return values, stats


def _prune() -> None:
    now = _now()
    expired = [key for key, task in _TASKS.items() if task["expires_at"] <= now]
    for key in expired:
        _TASKS.pop(key, None)


def _event(task: "dict[str, Any]", actor: str, action: str, detail: str = "") -> None:
    events = task.setdefault("events", [])
    events.append({"ts": _stamp(), "actor": actor, "action": action, "detail": detail})
    if len(events) > MAX_EVENTS:
        del events[: len(events) - MAX_EVENTS]


def _public(task: "dict[str, Any]") -> "dict[str, Any]":
    stages = task.get("stages", {})
    if task.get("delivery") == "encrypted":
        stages = {
            role: {key: record.get(key) for key in ("stage_id", "node", "at") if key in record}
            for role, record in stages.items()
        }
    return {
        "task_id": task["task_id"],
        "disease": task["disease"],
        "disease_base": task.get("disease_base") or task["disease"][:3],
        "disease_name": task.get("disease_name") or task["disease"],
        "disease_source": task.get("disease_source") or "custom",
        "disease_catalog_version": task.get("disease_catalog_version") or "",
        "match_mode": task.get("match_mode") or "category",
        "scope_label": task.get("scope_label") or (task["disease"] + ".* 全部亚型"),
        "k": task["k"],
        "period": task["period"],
        "key_mode": task["key_mode"],
        "salt": task["salt"],
        "created_at": task["created_at"],
        "expires_at": task["expires_at"],
        "state": task["state"],
        "stages": stages,
        "delivery": task.get("delivery") or "inline",
        "p4_key_fingerprint": task.get("p4_key_fingerprint") or "",
        "has_result": bool(task.get("result") or task.get("result_envelope")),
        "k_semantics": K_SEMANTICS,
        "period_semantics": PERIOD_SEMANTICS,
        "result_kind": RESULT_KIND,
        "protocol": "ccs23-ptpsi",
        "threshold_plan": task.get("threshold_plan") or threshold_plan(task["k"]),
        "topology": topology_info(),
    }


def create_task(payload: "dict[str, Any]") -> "dict[str, Any]":
    disease = resolve_disease(payload)
    try:
        k = int(payload.get("k"))
    except (TypeError, ValueError):
        raise CohortError("两院交集门限 K 必须是整数") from None
    if not (1 <= k <= 100000000):
        raise CohortError("两院交集门限 K 必须在 1 到 1 亿之间")
    key_mode = str(payload.get("key_mode") or "insurance").lower()
    if key_mode not in _KEY_MODES:
        raise CohortError("key_mode 只能是 insurance 或 disease")
    period = str(payload.get("period") or datetime.now().year).strip()[:20]
    if not period:
        period = str(datetime.now().year)
    delivery = str(payload.get("delivery") or "inline").strip().lower()
    if delivery not in {"inline", "encrypted"}:
        raise CohortError("delivery 只能是 inline 或 encrypted")
    private_key = ""
    public_key = ""
    key_fingerprint = ""
    if delivery == "encrypted":
        try:
            private_key, public_key, key_fingerprint = p4_delivery.generate_keypair()
        except Exception as exc:  # noqa: BLE001
            raise CohortError("平台无法生成 P4 结果密钥：%s" % exc, 500) from None

    now = _now()
    task = {
        "task_id": "T-" + secrets.token_hex(6),
        **disease,
        "k": k,
        "threshold_plan": threshold_plan(k),
        "period": period,
        "key_mode": key_mode,
        "salt": secrets.token_hex(16),
        "p4_token": secrets.token_hex(16),
        "delivery": delivery,
        "p4_public_pem": public_key,
        "p4_key_fingerprint": key_fingerprint,
        "created_at": now,
        "expires_at": now + TASK_TTL,
        "state": "open",
        "stages": {},
        "result": None,
        "result_envelope": None,
        "events": [],
    }
    with _LOCK:
        _prune()
        if len(_TASKS) >= MAX_TASKS:
            oldest = min(_TASKS.values(), key=lambda item: item["created_at"])
            _TASKS.pop(oldest["task_id"], None)
        _TASKS[task["task_id"]] = task
    _event(
        task, "P4", "创建任务",
        "病种 %s（%s）· %s · 目录 %s · 两院交集概率门限 K=%s · "
        "任务年度 %s（仅标识） · 匹配键 %s · 结果投递 %s" % (
            task["disease"], task["disease_name"], task["scope_label"],
            task["disease_catalog_version"], format(k, ","),
            period, "医保号" if key_mode == "insurance" else "病种",
            "P4 公钥加密" if delivery == "encrypted" else "页面内联",
        ),
    )
    public = _public(task)
    public["p4_token"] = task["p4_token"]
    public["invite"] = invite_links(task)
    public["diseases"] = diseases()
    public["catalog"] = catalog_info()
    if delivery == "encrypted":
        # Handed to P4 exactly once.  It is never written to _TASKS.
        public["result_key"] = private_key
        public["result_key_note"] = "结果私钥只返回这一次，平台不保存；请保存到科研机构本机。"
    return public


def invite_links(task: "dict[str, Any]") -> "dict[str, str]":
    import psi2p

    config = psi2p.config()
    links: "dict[str, str]" = {}
    for role in ("alice", "bob"):
        base = str(config[role].get("url") or "").rstrip("/")
        query = urlencode({
            "role": role,
            "task": task["task_id"],
            "disease": task["disease"],
            "name": task.get("disease_name") or task["disease"],
            "match": task.get("match_mode") or "category",
            "scope": task.get("scope_label") or "",
            "ver": task.get("disease_catalog_version") or "",
            "salt": task["salt"],
            "key": task["key_mode"],
        })
        links[role] = "%s/psi2p/node?%s" % (base, query)
    return links


def get_task(task_id: str) -> "dict[str, Any]":
    with _LOCK:
        _prune()
        task = _TASKS.get(str(task_id or ""))
    if task is None:
        raise CohortError("任务不存在或已过期", 404)
    return task


def verify_token(task_id: str, token: str) -> "dict[str, Any]":
    task = get_task(task_id)
    if not hmac.compare_digest(str(token or ""), str(task["p4_token"])):
        raise CohortError("科研机构令牌无效", 401)
    return task


def public_task(task_id: str, token: str) -> "dict[str, Any]":
    task = verify_token(task_id, token)
    payload = _public(task)
    payload["invite"] = invite_links(task)
    return payload


def authorize(task_id: str, token: str, role: str, stage_id: str) -> "dict[str, Any]":
    import psi2p

    task = verify_token(task_id, token)
    role = str(role or "").lower()
    if role not in {"alice", "bob"}:
        raise CohortError("role 只能是 alice 或 bob")
    stage = str(stage_id or "").strip()
    if not stage:
        raise CohortError("缺少 stage_id")
    try:
        info = psi2p.staged_remote(role, stage)
    except psi2p.Psi2PError as exc:
        raise CohortError(str(exc), 409) from None
    if str(info.get("role")) != role:
        raise CohortError("这个 stage_id 属于另一个角色", 409)
    if str(info.get("label") or "") != task["task_id"]:
        raise CohortError("这个 stage_id 不属于当前任务；请让医院从本次任务的邀请链接上传", 409)
    count = int(info.get("count") or 0)
    if count <= 0:
        raise CohortError("该 stage_id 没有有效记录", 409)
    record = {
        "stage_id": stage,
        "count": count,
        "node": info.get("node") or "",
        "stats": info.get("stats") or {},
        "at": _stamp(),
    }
    with _LOCK:
        task["stages"][role] = record
    actor = "P1" if role == "alice" else "P2"
    stats = info.get("stats") or {}
    if task.get("delivery") == "encrypted":
        detail = "stage %s… · 上传完成（计数只留在计算节点）" % stage[:8]
    else:
        detail = "stage %s… · 院内去重后 %s 例" % (stage[:8], format(count, ","))
        if int(stats.get("unmapped") or 0):
            detail += " · 无法映射 %s 行" % format(int(stats.get("unmapped") or 0), ",")
        if int(stats.get("mapped_rows") or 0):
            detail += " · 映射命中 %s 行" % format(int(stats.get("mapped_rows") or 0), ",")
    _event(task, actor, "授权上传", detail)
    visible = record
    if task.get("delivery") == "encrypted":
        visible = {key: record.get(key) for key in ("stage_id", "node", "at") if key in record}
    return {"ok": True, "role": role, "stage": visible}


def _delivery_payload(task: "dict[str, Any]") -> "dict[str, Any]":
    """What the demo returns for encrypted delivery: ciphertext and metadata only."""
    return {
        "ok": True,
        "task_id": task["task_id"],
        "state": task["state"],
        "delivery": "encrypted",
        "envelope": task.get("result_envelope"),
        "meta": {
            "task_id": task["task_id"],
            "disease": task["disease"],
            "disease_name": task.get("disease_name") or task["disease"],
            "scope_label": task.get("scope_label") or "",
            "period": task["period"],
            "period_semantics": PERIOD_SEMANTICS,
            "k": int(task["k"]),
            "k_semantics": K_SEMANTICS,
            "result_kind": RESULT_KIND,
            "protocol": "ccs23-ptpsi",
            "threshold_plan": task.get("threshold_plan") or threshold_plan(task["k"]),
            "topology": topology_info(),
            "key_mode": task["key_mode"],
            "p4_key_fingerprint": task.get("p4_key_fingerprint") or "",
            "elapsed_s": task.get("result_elapsed_s"),
        },
        "note": (
            "pTPSI 结果已用 P4 公钥封装；通过时包含共同队列数量，拒绝时只包含 ⊥ 与任务元数据。"
            "当前 P4 会话可直接在本页本机解密；换设备时可用 /p4/receive 导入私钥。"
        ),
    }


def run(task_id: str, token: str, alice_stage: str, bob_stage: str) -> "dict[str, Any]":
    import psi2p

    task = verify_token(task_id, token)
    if task["state"] == "done":
        return _delivery_payload(task) if task.get("delivery") == "encrypted" else task["result"]
    alice_stage = str(alice_stage or "").strip()
    bob_stage = str(bob_stage or "").strip()
    if not alice_stage or not bob_stage:
        raise CohortError("需要 P1 和 P2 的 stage_id")
    for role, stage in (("alice", alice_stage), ("bob", bob_stage)):
        current = task["stages"].get(role)
        if not current or current.get("stage_id") != stage:
            raise CohortError("请先让 %s 完成授权（当前 stage_id 未登记）" % (
                "P1" if role == "alice" else "P2",
            ), 409)
    with _LOCK:
        if task["state"] == "running":
            raise CohortError("任务正在计算，请等这次结束", 409)
        task["state"] = "running"
    config = psi2p.config()
    _event(
        task, "P4", "发起计算",
        "CCS'23 pTPSI · GS + MP-SPDZ F-count 概率门限；通过后才运行最终 PSI",
    )
    payload = {
        "alice_url": config["alice"]["url"],
        "bob_url": config["bob"]["url"],
        "alice_stage": alice_stage,
        "bob_stage": bob_stage,
        "transport": "p2p",
        "threshold": int(task["k"]),
        "gs_gate": True,
        "gs_engine": "mpc",
        "gs_protocol": os.environ.get("P4_GS_PROTOCOL", "semi2k"),
        "gs_rounds": int((task.get("threshold_plan") or {}).get("rounds") or 200),
        "gs_max_set": int(os.environ.get("P4_GS_MAX_SET", "64")),
        "psi_engine": os.environ.get("P4_PSI_ENGINE", "auto"),
        "psi_malicious": os.environ.get("P4_PSI_MALICIOUS", "").lower() in {"1", "true", "on", "yes"},
        "threads": int(config.get("threads") or 8),
        "timeout_s": float(config.get("timeout_s") or 300),
    }
    try:
        raw = psi2p.run_distributed(payload)
    except psi2p.Psi2PError as exc:
        with _LOCK:
            task["state"] = "open"
        _event(task, "系统", "计算失败", str(exc))
        raise CohortError("两方计算失败：%s" % exc, 502) from None
    if not raw.get("ok"):
        message = str(raw.get("error") or "节点未全部完成")
        with _LOCK:
            task["state"] = "open"
        _event(task, "系统", "计算失败", message)
        raise CohortError("两方计算失败：%s" % message, 502)
    decision = str(raw.get("decision") or "").lower()
    threshold_reached = decision == "accept" and raw.get("intersection") is not None
    bottom = not threshold_reached
    intersection = int(raw["intersection"]) if threshold_reached else None
    gs = raw.get("gs") if isinstance(raw.get("gs"), dict) else {}
    cleanup = raw.get("cleanup") if isinstance(raw.get("cleanup"), dict) else {}
    if bottom:
        cleared = {}
        for role, stage_id in (("alice", alice_stage), ("bob", bob_stage)):
            try:
                data = psi2p.discard_remote(role, stage_id)
                cleared[role] = bool(data.get("removed") or data.get("ok"))
            except Exception:
                cleared[role] = False
        cleanup = {
            "alice_staged_cleared": cleared.get("alice", False),
            "bob_staged_cleared": cleared.get("bob", False),
            "policy": "destroy_immediately_after_threshold_reject",
        }
    result = {
        "schema_version": RESULT_SCHEMA_VERSION,
        "ok": True,
        "task_id": task["task_id"],
        "disease": task["disease"],
        "disease_base": task.get("disease_base") or task["disease"][:3],
        "disease_name": task.get("disease_name") or task["disease"],
        "disease_source": task.get("disease_source") or "custom",
        "disease_catalog_version": task.get("disease_catalog_version") or "",
        "match_mode": task.get("match_mode") or "category",
        "scope_label": task.get("scope_label") or "",
        "period": task["period"],
        "period_semantics": PERIOD_SEMANTICS,
        "key_mode": task["key_mode"],
        "k": int(task["k"]),
        "k_semantics": K_SEMANTICS,
        "result_kind": RESULT_KIND,
        "threshold_plan": task.get("threshold_plan") or threshold_plan(task["k"]),
        "threshold_reached": threshold_reached,
        "bottom": bottom,
        "decision": "accept" if threshold_reached else "reject",
        "shared_cohort_size": intersection if threshold_reached else None,
        "result_visible": threshold_reached,
        "elapsed_s": raw.get("elapsed_s"),
        "protocol": raw.get("protocol") or "CCS'23 pTPSI",
        "psi_engine": raw.get("psi_engine") or "",
        "psi_protocol": raw.get("psi_protocol") or "",
        "security": raw.get("security") or "",
        "cleanup": cleanup,
        "gs": {
            "decision": gs.get("decision") or ("accept" if threshold_reached else "reject"),
            "rounds": gs.get("rounds"),
            "tau": gs.get("tau"),
            "ell": gs.get("ell"),
            "mode": gs.get("protocol") or raw.get("gs_engine") or "MP-SPDZ semi2k",
        } if gs else None,
        "topology": topology_info(),
        "privacy": {
            "accepted": (
                "达到概率门限后，P4 只收到两院共同病例数与任务元数据；"
                "不包含 P1/P2 各自人数或医院上传统计。"
            ),
            "rejected": (
                "未通过概率门限时，P4 只收到 ⊥ 与任务元数据；"
                "不返回交集人数或任何计数。"
            ),
            "protocol_boundary": (
                "门限阶段采用 GS 哈希过滤与 MP-SPDZ F-count（%s）；"
                "通过后才运行 %s。pTPSI 为概率门限，"
                "K/2 与 K 之间属于论文允许的模糊区。"
            ) % (
                gs.get("protocol") or "emulate/semi2k",
                "VolePSI OPRF PSI" if raw.get("psi_engine") == "volepsi"
                else "BlazingFastPSI"
            ),
        },
    }
    if task.get("delivery") == "encrypted":
        try:
            envelope = p4_delivery.seal(
                task["p4_public_pem"],
                json.dumps(result, ensure_ascii=False).encode("utf-8"),
            )
        except Exception as exc:  # noqa: BLE001
            with _LOCK:
                task["state"] = "open"
            _event(task, "系统", "结果封装失败", str(exc))
            raise CohortError("结果封装失败：%s" % exc, 500) from None
        with _LOCK:
            task["result"] = None
            task["result_envelope"] = envelope
            task["result_elapsed_s"] = result.get("elapsed_s")
            task["state"] = "done"
        _event(
            task, "系统", "计算完成",
            "pTPSI 门限通过，结果已用 P4 公钥封装" if threshold_reached
            else "pTPSI 门限拒绝，⊥ 已用 P4 公钥封装",
        )
        _event(
            task, "系统", "结果可见性",
            "P4 收件端可按私钥解密；审计日志不记录门限以下人数",
        )
        if bottom:
            _event(
                task, "系统", "暂存清理",
                "门限拒绝后两院暂存已立即销毁"
                if cleanup.get("alice_staged_cleared") and cleanup.get("bob_staged_cleared")
                else "门限拒绝后暂存清理未全部确认，请检查医院节点",
            )
        return _delivery_payload(task)
    with _LOCK:
        task["result"] = result
        task["state"] = "done"
    _event(
        task, "系统", "计算完成",
        "pTPSI 门限通过" if threshold_reached else "pTPSI 门限拒绝，返回 ⊥",
    )
    _event(task, "系统", "结果可见性", "未在审计日志记录门限以下人数")
    return result


def result(task_id: str, token: str) -> "dict[str, Any]":
    task = verify_token(task_id, token)
    if task.get("delivery") == "encrypted":
        if not task.get("result_envelope"):
            raise CohortError("任务还没有完成计算", 404)
        return _delivery_payload(task)
    if not task.get("result"):
        raise CohortError("任务还没有完成计算", 404)
    return task["result"]


def events(task_id: str, token: str) -> "dict[str, Any]":
    task = verify_token(task_id, token)
    return {"ok": True, "task_id": task["task_id"], "events": list(task.get("events") or [])}
