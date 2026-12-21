#!/usr/bin/env python3
"""Generate a deterministic three-party medical Agent cohort (A/B/C).

The synthetic cohort models 400 patients in a multi-specialty fatigue clinic
who appear at all three parties:

* A (P0): patient self-report / wearable measures;
* B (P1): hospital diagnosis, laboratory results and medication;
* C (P2): AI risk rule, urgency, recommended test and follow-up interval.

Each file also contains 100 party-local records with unique tags.  Thus each
partition has 500 rows, the three-party intersection is exactly 400, and the
node-local profiles can be computed with ``cohort=shared``.

The generator uses a fixed seed and no external dependency.  The output is
synthetic and must not be treated as real patient data.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import os
import random
from collections import Counter
from typing import Any

SHARED = 400
LOCAL = 100
SEED = 20261216

GROUPS = {
    "G47.00": {
        "count": 112,
        "name": "失眠障碍",
        "age": (40, 12, 22, 72),
        "female": 0.60,
        "sleep": (5.45, 0.45, 4.5, 6.6),
        "steps": (3500, 800, 1700, 5900),
        "heart": (78.5, 4.5, 66, 91),
        "wake": (3.1, 0.8, 2, 5),
        "hb": (136, 9, 118, 158),
        "tsh": (2.0, 0.8, 0.7, 4.6),
        "meds": [("褪黑素按需", 55), ("未用药", 30), ("失眠认知行为治疗", 15)],
    },
    "G47.33": {
        "count": 64,
        "name": "阻塞性睡眠呼吸暂停",
        "age": (52, 10, 34, 78),
        "female": 0.38,
        "sleep": (5.75, 0.55, 4.7, 7.0),
        "steps": (3700, 850, 1800, 6200),
        "heart": (82.0, 5.0, 68, 94),
        "wake": (4.1, 1.0, 2, 6),
        "hb": (134, 12, 112, 158),
        "tsh": (1.9, 0.8, 0.6, 4.4),
        "meds": [("CPAP", 80), ("未用药", 20)],
    },
    "D50.9": {
        "count": 72,
        "name": "缺铁性贫血",
        "age": (39, 13, 19, 74),
        "female": 0.66,
        "sleep": (6.55, 0.55, 5.2, 7.9),
        "steps": (4500, 1000, 2400, 7200),
        "heart": (75.0, 4.5, 64, 87),
        "wake": (1.8, 0.8, 0, 3),
        "hb": (106, 7, 84, 118),
        "tsh": (2.1, 1.0, 0.7, 5.2),
        "meds": [("硫酸亚铁", 65), ("多糖铁复合物", 35)],
    },
    "E03.9": {
        "count": 56,
        "name": "甲状腺功能减退",
        "age": (48, 13, 25, 76),
        "female": 0.72,
        "sleep": (6.85, 0.55, 5.6, 8.2),
        "steps": (5100, 1100, 2800, 8500),
        "heart": (68.5, 4.2, 58, 79),
        "wake": (1.0, 0.7, 0, 2),
        "hb": (132, 10, 110, 155),
        "tsh": (6.2, 1.3, 4.5, 10.5),
        "meds": [("左甲状腺素", 94), ("未用药", 6)],
    },
    "R53.83": {
        "count": 56,
        "name": "疲劳待查",
        "age": (39, 12, 20, 70),
        "female": 0.55,
        "sleep": (6.15, 0.65, 5.0, 7.6),
        "steps": (4100, 1100, 2100, 7000),
        "heart": (72.5, 4.5, 62, 84),
        "wake": (1.8, 0.8, 0, 3),
        "hb": (135, 10, 114, 158),
        "tsh": (2.1, 0.9, 0.6, 4.8),
        "meds": [("未用药", 80), ("复合维生素", 20)],
    },
    "E11.9": {
        "count": 40,
        "name": "2 型糖尿病",
        "age": (56, 11, 35, 79),
        "female": 0.46,
        "sleep": (6.4, 0.65, 5.1, 8.0),
        "steps": (4200, 1200, 2100, 7500),
        "heart": (73.5, 5.0, 62, 86),
        "wake": (1.9, 0.8, 0, 3),
        "hb": (134, 11, 113, 160),
        "tsh": (2.1, 0.9, 0.6, 4.7),
        "meds": [("二甲双胍", 70), ("二甲双胍+阿托伐他汀", 30)],
    },
}


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def bounded_normal(randomizer: random.Random, spec: tuple, digits: int = 1) -> float:
    mean, std, low, high = spec
    value = clamp(randomizer.gauss(mean, std), low, high)
    return round(value, digits) if digits else int(round(value))


def weighted_choice(randomizer: random.Random, choices: list[tuple[str, int]]) -> str:
    total = sum(weight for _, weight in choices)
    point = randomizer.uniform(0, total)
    cursor = 0.0
    for value, weight in choices:
        cursor += weight
        if point <= cursor:
            return value
    return choices[-1][0]


def opaque_tag(prefix: str, patient_id: str) -> str:
    digest = hashlib.sha256(("health-agent-med-v2|" + patient_id).encode("utf-8")).hexdigest()
    return prefix + digest[:20]


def risk_rule(group: str, row: dict) -> tuple[str, str, str, int]:
    sleep = row["sleep_hours"]
    steps = row["steps"]
    heart = row["resting_hr"]
    wakeups = row["night_wakeups"]
    hb = row["hemoglobin"]
    tsh = row["tsh"]
    if group == "G47.33":
        return "SLEEP_APNEA_REVIEW", "high", "sleep_study", 10
    if group == "D50.9" or hb < 112:
        return "ANEMIA_PANEL", "high", "iron_panel", 28
    if tsh > 4.2 and group == "E03.9":
        return "THYROID_RECHECK", "medium", "tsh_recheck", 35
    if group == "E11.9":
        return "DIABETES_FOLLOWUP", "medium", "glucose_recheck", 30
    if (group == "G47.00" and (sleep < 6.2 or heart > 76 or wakeups >= 3)) or (
        group == "R53.83" and sleep < 6.1 and (heart > 75 or steps < 3800)
    ):
        return "FATIGUE_SLEEP_HR", "high", "sleep_study", 14
    if group in {"G47.00", "R53.83"}:
        return "FATIGUE_LIFESTYLE", "medium", "lifestyle", 21
    if tsh > 4.2:
        return "THYROID_RECHECK", "medium", "tsh_recheck", 35
    return "ROUTINE_REVIEW", "low", "routine_review", 90


def build_shared(randomizer: random.Random) -> tuple[list[dict], list[dict], list[dict]]:
    diagnosis_order = []
    for code, spec in GROUPS.items():
        diagnosis_order.extend([code] * int(spec["count"]))
    randomizer.shuffle(diagnosis_order)

    a_rows: list[dict] = []
    b_rows: list[dict] = []
    c_rows: list[dict] = []
    for index, group in enumerate(diagnosis_order, 1):
        spec = GROUPS[group]
        patient_id = "P%08d" % index
        tag = opaque_tag("med_", patient_id)
        sex = "F" if randomizer.random() < spec["female"] else "M"
        age = bounded_normal(randomizer, spec["age"], digits=0)
        sleep = bounded_normal(randomizer, spec["sleep"], digits=1)
        steps = bounded_normal(randomizer, spec["steps"], digits=0)
        steps = int(round(steps / 10.0) * 10)
        heart = bounded_normal(randomizer, spec["heart"], digits=0)
        heart += int(round((6.8 - sleep) * 1.0))
        heart = int(clamp(heart, 54, 98))
        wakeups = bounded_normal(randomizer, spec["wake"], digits=0)
        if sleep < 5.8 and randomizer.random() < 0.35:
            wakeups += 1
        wakeups = int(clamp(wakeups, 0, 6))
        hemoglobin = bounded_normal(randomizer, spec["hb"], digits=1)
        tsh = bounded_normal(randomizer, spec["tsh"], digits=2)
        medication = weighted_choice(randomizer, spec["meds"])

        values = {
            "sleep_hours": sleep,
            "steps": steps,
            "resting_hr": heart,
            "night_wakeups": wakeups,
            "hemoglobin": hemoglobin,
            "tsh": tsh,
        }
        rule, level, test, followup = risk_rule(group, values)
        if rule == "SLEEP_APNEA_REVIEW":
            followup = randomizer.randint(7, 14)
        elif rule == "ANEMIA_PANEL":
            followup = randomizer.randint(21, 35)
        elif rule == "THYROID_RECHECK":
            followup = randomizer.randint(28, 42)
        elif rule == "FATIGUE_SLEEP_HR":
            followup = randomizer.randint(14, 21)
        elif rule in {"FATIGUE_LIFESTYLE", "DIABETES_FOLLOWUP"}:
            followup = randomizer.randint(21, 35)

        a_rows.append({
            "tag": tag,
            "patient_id": patient_id,
            "age": age,
            "sex": sex,
            "sleep_hours": sleep,
            "steps": steps,
            "resting_hr": heart,
            "night_wakeups": wakeups,
            "cohort": "shared",
        })
        b_rows.append({
            "tag": tag,
            "patient_id": patient_id,
            "diagnosis_code": group,
            "diagnosis_name": spec["name"],
            "hemoglobin": hemoglobin,
            "tsh": tsh,
            "medication": medication,
            "cohort": "shared",
        })
        c_rows.append({
            "tag": tag,
            "patient_id": patient_id,
            "risk_rule": rule,
            "risk_level": level,
            "recommended_test": test,
            "followup_days": followup,
            "cohort": "shared",
        })
    return a_rows, b_rows, c_rows


def build_local(randomizer: random.Random) -> tuple[list[dict], list[dict], list[dict]]:
    local_groups = ["I10"] * 40 + ["E11.9"] * 35 + ["Z00.0"] * 25
    randomizer.shuffle(local_groups)
    a_rows: list[dict] = []
    b_rows: list[dict] = []
    c_rows: list[dict] = []
    for index, group in enumerate(local_groups, 1):
        a_id = "WA%06d" % index
        b_id = "HB%06d" % index
        c_id = "RC%06d" % index
        if group == "I10":
            name, medication = "原发性高血压", weighted_choice(randomizer, [("氨氯地平", 55), ("缬沙坦", 45)])
            p0 = dict(sleep=bounded_normal(randomizer, (6.7, 0.65, 5.5, 8.2), 1),
                      steps=int(round(bounded_normal(randomizer, (5200, 1400, 2600, 9000), 0) / 10) * 10),
                      heart=bounded_normal(randomizer, (71, 5, 60, 84), 0),
                      wake=bounded_normal(randomizer, (1.5, 0.8, 0, 3), 0))
            hb = bounded_normal(randomizer, (136, 10, 116, 160), 1)
            tsh = bounded_normal(randomizer, (2.1, 0.9, 0.6, 4.8), 2)
            rule, level, test, followup = "HTN_FOLLOWUP", "medium", "bp_monitor", 30
        elif group == "E11.9":
            name, medication = "2 型糖尿病", weighted_choice(randomizer, [("二甲双胍", 65), ("二甲双胍+阿托伐他汀", 35)])
            p0 = dict(sleep=bounded_normal(randomizer, (6.5, 0.7, 5.3, 8.1), 1),
                      steps=int(round(bounded_normal(randomizer, (4700, 1300, 2400, 8200), 0) / 10) * 10),
                      heart=bounded_normal(randomizer, (73, 5, 62, 85), 0),
                      wake=bounded_normal(randomizer, (1.8, 0.8, 0, 3), 0))
            hb = bounded_normal(randomizer, (134, 11, 114, 158), 1)
            tsh = bounded_normal(randomizer, (2.1, 0.9, 0.6, 4.7), 2)
            rule, level, test, followup = "DIABETES_FOLLOWUP", "medium", "glucose_recheck", 30
        else:
            name, medication = "健康体检", "未用药"
            p0 = dict(sleep=bounded_normal(randomizer, (7.3, 0.5, 6.1, 8.6), 1),
                      steps=int(round(bounded_normal(randomizer, (7200, 1500, 3800, 11500), 0) / 10) * 10),
                      heart=bounded_normal(randomizer, (65, 4, 56, 76), 0),
                      wake=bounded_normal(randomizer, (0.7, 0.6, 0, 2), 0))
            hb = bounded_normal(randomizer, (141, 9, 124, 165), 1)
            tsh = bounded_normal(randomizer, (1.9, 0.7, 0.7, 3.8), 2)
            rule, level, test, followup = "ROUTINE_REVIEW", "low", "routine_review", 90
        age = randomizer.randint(24, 76)
        sex = "F" if randomizer.random() < 0.5 else "M"
        a_rows.append({
            "tag": opaque_tag("local_a_", a_id),
            "patient_id": a_id,
            "age": age,
            "sex": sex,
            "sleep_hours": p0["sleep"],
            "steps": p0["steps"],
            "resting_hr": p0["heart"],
            "night_wakeups": p0["wake"],
            "cohort": "local",
        })
        b_rows.append({
            "tag": opaque_tag("local_b_", b_id),
            "patient_id": b_id,
            "diagnosis_code": group,
            "diagnosis_name": name,
            "hemoglobin": hb,
            "tsh": tsh,
            "medication": medication,
            "cohort": "local",
        })
        c_rows.append({
            "tag": opaque_tag("local_c_", c_id),
            "patient_id": c_id,
            "risk_rule": rule,
            "risk_level": level,
            "recommended_test": test,
            "followup_days": followup,
            "cohort": "local",
        })
    return a_rows, b_rows, c_rows


def mean(values: list[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def pct(count: int, total: int) -> float:
    return round(100.0 * count / total, 2) if total else 0.0


def correlation(rows: list[dict], left: str, right: str) -> float:
    xs = [float(row[left]) for row in rows]
    ys = [float(row[right]) for row in rows]
    mx, my = mean(xs), mean(ys)
    numerator = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    denominator = math.sqrt(sum((x - mx) ** 2 for x in xs) * sum((y - my) ** 2 for y in ys))
    return round(numerator / denominator, 3) if denominator else 0.0


def summarize(a_rows: list[dict], b_rows: list[dict], c_rows: list[dict]) -> dict:
    shared_a = [row for row in a_rows if row["cohort"] == "shared"]
    shared_b = [row for row in b_rows if row["cohort"] == "shared"]
    shared_c = [row for row in c_rows if row["cohort"] == "shared"]
    n = len(shared_a)
    levels = Counter(row["risk_level"] for row in shared_c)
    return {
        "cohort": "shared",
        "n": n,
        "p0_wearable": {
            "sleep_mean": round(mean([row["sleep_hours"] for row in shared_a]), 2),
            "sleep_lt_6_pct": pct(sum(row["sleep_hours"] < 6 for row in shared_a), n),
            "steps_mean": round(mean([row["steps"] for row in shared_a]), 1),
            "steps_lt_4000_pct": pct(sum(row["steps"] < 4000 for row in shared_a), n),
            "resting_hr_mean": round(mean([row["resting_hr"] for row in shared_a]), 2),
            "resting_hr_gt_75_pct": pct(sum(row["resting_hr"] > 75 for row in shared_a), n),
            "night_wakeups_mean": round(mean([row["night_wakeups"] for row in shared_a]), 2),
            "corr_sleep_steps": correlation(shared_a, "sleep_hours", "steps"),
            "corr_sleep_hr": correlation(shared_a, "sleep_hours", "resting_hr"),
            "corr_steps_hr": correlation(shared_a, "steps", "resting_hr"),
        },
        "p1_emr": {
            "hemoglobin_mean": round(mean([row["hemoglobin"] for row in shared_b]), 2),
            "hemoglobin_lt_120_pct": pct(sum(row["hemoglobin"] < 120 for row in shared_b), n),
            "tsh_mean": round(mean([row["tsh"] for row in shared_b]), 2),
            "tsh_gt_4_2_pct": pct(sum(row["tsh"] > 4.2 for row in shared_b), n),
            "diagnoses": dict(Counter(row["diagnosis_code"] for row in shared_b)),
        },
        "p2_rules": {
            "high_risk_pct": pct(levels["high"], n),
            "levels": dict(levels),
            "rules": dict(Counter(row["risk_rule"] for row in shared_c)),
            "followup_days_mean": round(mean([row["followup_days"] for row in shared_c]), 1),
        },
    }


def write_csv(path: str, fields: list[str], rows: list[dict]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields, lineterminator="\n")
        writer.writeheader()
        writer.writerows({key: row[key] for key in fields} for row in rows)


def validate(a_rows: list[dict], b_rows: list[dict], c_rows: list[dict]) -> None:
    for label, rows in (("A", a_rows), ("B", b_rows), ("C", c_rows)):
        if len(rows) != SHARED + LOCAL:
            raise ValueError(f"{label} must have {SHARED + LOCAL} rows")
        if len({row["tag"] for row in rows}) != SHARED + LOCAL:
            raise ValueError(f"{label} contains duplicate tags")
        if sum(row["cohort"] == "shared" for row in rows) != SHARED:
            raise ValueError(f"{label} shared count is incorrect")
    shared_tags = [
        {row["tag"] for row in rows if row["cohort"] == "shared"}
        for rows in (a_rows, b_rows, c_rows)
    ]
    if not (shared_tags[0] == shared_tags[1] == shared_tags[2]):
        raise ValueError("shared tags must be identical across A/B/C")
    if len({tuple(row.values()) for row in a_rows if row["cohort"] == "shared"}) < 220:
        raise ValueError("P0 shared rows are too repetitive")


def build(out: str) -> dict:
    randomizer = random.Random(SEED)
    shared = build_shared(randomizer)
    local = build_local(randomizer)
    a_rows = shared[0] + local[0]
    b_rows = shared[1] + local[1]
    c_rows = shared[2] + local[2]
    validate(a_rows, b_rows, c_rows)
    write_csv(
        os.path.join(out, "med_A.csv"),
        ["tag", "patient_id", "age", "sex", "sleep_hours", "steps", "resting_hr", "night_wakeups", "cohort"],
        a_rows,
    )
    write_csv(
        os.path.join(out, "med_B.csv"),
        ["tag", "patient_id", "diagnosis_code", "diagnosis_name", "hemoglobin", "tsh", "medication", "cohort"],
        b_rows,
    )
    write_csv(
        os.path.join(out, "med_C.csv"),
        ["tag", "patient_id", "risk_rule", "risk_level", "recommended_test", "followup_days", "cohort"],
        c_rows,
    )
    for letter, rows in (("A", a_rows), ("B", b_rows), ("C", c_rows)):
        with open(os.path.join(out, "med_%s.txt" % letter), "w", encoding="utf-8", newline="\n") as handle:
            handle.write("\n".join(row["tag"] for row in rows) + "\n")
    summary = summarize(a_rows, b_rows, c_rows)
    manifest = {
        "dataset": "medical-agent-three-party-v2",
        "synthetic": True,
        "seed": SEED,
        "parties": {
            "A": "患者 / 可穿戴",
            "B": "医院 / 电子病历",
            "C": "AI 风险规则",
        },
        "rows_per_party": SHARED + LOCAL,
        "shared_rows": SHARED,
        "local_rows_per_party": LOCAL,
        "expected_intersection": SHARED,
        "scenario": "多学科疲劳/睡眠/贫血/甲状腺/代谢评估队列（400 人共同队列 + 每方 100 人独有记录）",
        "expected_shared_profile": summary,
    }
    with open(os.path.join(out, "sample_manifest.json"), "w", encoding="utf-8", newline="\n") as handle:
        json.dump(manifest, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    with open(os.path.join(out, "README.md"), "w", encoding="utf-8", newline="\n") as handle:
        handle.write(
            "# 医疗 Agent 三方结构化样例（合成数据）\n\n"
            "这套数据对应 A/B/C 三方 PSI 医疗 Agent，不是单人健康记录：\n\n"
            "| 文件 | 角色 | 行数 | 分析列 |\n"
            "|---|---|---:|---|\n"
            "| `med_A.csv` | A · 患者 / 可穿戴 | 500 | `age/sex/sleep_hours/steps/resting_hr/night_wakeups` |\n"
            "| `med_B.csv` | B · 医院 / 电子病历 | 500 | `diagnosis_code/hemoglobin/tsh` |\n"
            "| `med_C.csv` | C · AI 风险规则 | 500 | `risk_rule/risk_level/recommended_test/followup_days` |\n\n"
            "同目录的 `med_A.txt / med_B.txt / med_C.txt` 是上述 A/B/C 三份 CSV 的纯 `tag` 列投影，"
            "供旧版 CLI 和“仅门限 PSI”流程使用；三份文件仍为 500 条并保留同一组 400 个共同标签。\n\n"
            "每份 500 行 = 400 行三方共同的 `cohort=shared` + 100 行本方独有的 `cohort=local`：\n\n"
            "- A/B/C 的 400 个共同 `tag` 完全一致，三方 PSI 交集应为 400；\n"
            "- 每方独有的 100 个 `tag` 不会与其他方相交；\n"
            "- 元素列选择 `tag`，分析字段选择医疗模板，勾选 `cohort=shared`。\n\n"
            "合成队列模拟疲劳/睡眠/贫血/甲状腺/代谢多学科评估人群，包含失眠、睡眠呼吸暂停、"
            "缺铁性贫血、甲减、疲劳待查和 2 型糖尿病；风险规则由实际睡眠、心率、Hb、TSH 和诊断共同决定，"
            "不是按行号固定分段。\n\n"
            "本轮 400 人共同队列的节点聚合预期：\n\n"
            f"- A：睡眠均值 `{summary['p0_wearable']['sleep_mean']} h`，睡眠 `<6h` 占 "
            f"`{summary['p0_wearable']['sleep_lt_6_pct']}%`；日均步数 `{summary['p0_wearable']['steps_mean']}`，"
            f"`<4000` 占 `{summary['p0_wearable']['steps_lt_4000_pct']}%`；静息心率均值 "
            f"`{summary['p0_wearable']['resting_hr_mean']} bpm`；\n"
            f"- B：Hb 均值 `{summary['p1_emr']['hemoglobin_mean']} g/L`，`<120` 占 "
            f"`{summary['p1_emr']['hemoglobin_lt_120_pct']}%`；TSH 均值 `{summary['p1_emr']['tsh_mean']} mIU/L`，"
            f"`>4.2` 占 `{summary['p1_emr']['tsh_gt_4_2_pct']}%`；\n"
            f"- C：高风险规则占 `{summary['p2_rules']['high_risk_pct']}%`，随访平均 "
            f"`{summary['p2_rules']['followup_days_mean']} 天`。\n\n"
            "重新生成（固定随机种子，不含真实患者数据）：\n\n"
            "```bash\n"
            "python3 demo/scripts/generate_agent_samples.py\n"
            "```\n"
        )
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate A/B/C three-party medical Agent samples")
    parser.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "web", "samples", "agent"))
    args = parser.parse_args()
    out = os.path.abspath(args.out)
    manifest = build(out)
    print(json.dumps({
        "out": out,
        "rows_per_party": manifest["rows_per_party"],
        "shared_rows": manifest["shared_rows"],
        "expected_intersection": manifest["expected_intersection"],
        "profile": manifest["expected_shared_profile"],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
