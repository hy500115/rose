#!/usr/bin/env python3
"""Generate deterministic synthetic two-hospital P4 demo cohorts."""

from __future__ import annotations

import csv
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = ROOT / "web" / "samples"

SHARED = [
    ("刘晨", "1978-03", "DEMO-P0001"),
    ("周宁", "1982-11", "DEMO-P0002"),
    ("陈雨", "1969-07", "DEMO-P0003"),
    ("林浩", "1975-01", "DEMO-P0004"),
    ("许静", "1986-09", "DEMO-P0005"),
    ("马超", "1963-12", "DEMO-P0006"),
    ("王蕾", "1990-06", "DEMO-P0007"),
    ("赵敏", "1971-04", "DEMO-P0008"),
    ("孙杰", "1988-08", "DEMO-P0009"),
    ("吴婷", "1959-10", "DEMO-P0010"),
    ("郑凯", "1973-02", "DEMO-P0011"),
    ("冯雪", "1994-05", "DEMO-P0012"),
    ("何平", "1966-12", "DEMO-P0013"),
    ("高欣", "1981-07", "DEMO-P0014"),
    ("徐明", "1977-10", "DEMO-P0015"),
    ("朱琳", "1992-03", "DEMO-P0016"),
    ("胡伟", "1965-06", "DEMO-P0017"),
    ("郭芳", "1984-02", "DEMO-P0018"),
    ("蔡宇", "1970-08", "DEMO-P0019"),
    ("邓洁", "1989-11", "DEMO-P0020"),
    ("宋涛", "1958-09", "DEMO-P0021"),
    ("谢娜", "1976-05", "DEMO-P0022"),
    ("韩磊", "1983-04", "DEMO-P0023"),
    ("唐悦", "1996-01", "DEMO-P0024"),
]

UNIQUE_A = [
    ("罗兰", "1974-03", "DEMO-A1001"),
    ("梁波", "1968-07", "DEMO-A1002"),
    ("曹颖", "1987-02", "DEMO-A1003"),
    ("彭博", "1991-12", "DEMO-A1004"),
    ("董丽", "1960-05", "DEMO-A1005"),
    ("袁峰", "1979-08", "DEMO-A1006"),
    ("潘然", "1985-10", "DEMO-A1007"),
    ("于洋", "1972-01", "DEMO-A1008"),
    ("蒋芸", "1993-09", "DEMO-A1009"),
    ("汪凯", "1980-11", "DEMO-A1010"),
]

UNIQUE_B = [
    ("薛琴", "1971-09", "DEMO-B2001"),
    ("雷霆", "1966-03", "DEMO-B2002"),
    ("侯芳", "1982-07", "DEMO-B2003"),
    ("龚宇", "1975-12", "DEMO-B2004"),
    ("万琳", "1990-02", "DEMO-B2005"),
    ("段涛", "1964-08", "DEMO-B2006"),
    ("黎洁", "1988-04", "DEMO-B2007"),
    ("易明", "1973-06", "DEMO-B2008"),
    ("常悦", "1985-01", "DEMO-B2009"),
    ("武宁", "1959-11", "DEMO-B2010"),
    ("乔雪", "1992-10", "DEMO-B2011"),
    ("邱峰", "1978-05", "DEMO-B2012"),
]

MAPPING_A = [
    ("H-DM-2", "E11.9"),
    ("NDM", "E11.9"),
    ("H-DM1", "E10.9"),
    ("H-HTN", "I10"),
]
MAPPING_B = [
    ("LOCAL-DM-ADULT", "E11.9"),
    ("DM-2", "E11.9"),
    ("LOCAL-DM1", "E10.9"),
    ("LOCAL-HTN", "I10"),
]


def fullwidth(text: str) -> str:
    return text.translate(str.maketrans("0123456789", "０１２３４５６７８９"))


def write_csv(path: Path, rows: list[tuple[str, str, str, str]]) -> None:
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["name", "birth", "disease", "insurance"])
        writer.writerows(rows)


def write_mapping(path: Path, rows: list[tuple[str, str]]) -> None:
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["local", "canonical"])
        writer.writerows(rows)


def build() -> None:
    rows_a: list[tuple[str, str, str, str]] = []
    rows_b: list[tuple[str, str, str, str]] = []

    for index, (name, birth, insurance) in enumerate(SHARED):
        if index < 8:
            disease_a, disease_b = "H-DM-2", "LOCAL-DM-ADULT"
        elif index < 14:
            disease_a, disease_b = "NDM", "DM-2"
        else:
            disease_a = ("E11.0", "E11.4", "E11.9")[index % 3]
            disease_b = ("E11.9", "E11.0", "E11.4")[(index + 1) % 3]
        rows_a.append((name, birth, disease_a, insurance))
        rows_b.append((name, birth, disease_b, insurance))

    # Two hospitals use different local code families for the same shared patients.
    rows_b[0] = ("刘晨 ", "１９７８年３月", "LOCAL-DM-ADULT", "DEMO-P0001")
    rows_b[2] = (" 陈雨", fullwidth("196907"), "LOCAL-DM-ADULT", "DEMO-P0003")

    rows_a.extend((name, birth, ("E11.9", "E11.0")[i % 2], insurance)
                  for i, (name, birth, insurance) in enumerate(UNIQUE_A))
    rows_b.extend((name, birth, ("E11.4", "E11.9")[i % 2], insurance)
                  for i, (name, birth, insurance) in enumerate(UNIQUE_B))

    # Same name and birth but different insurance numbers: strict mode keeps
    # them separate, while the fallback disease key would merge them.
    rows_a.append(("林峰", "1988-03", "E11.9", "DEMO-A1801"))
    rows_b.append(("林峰", "1988-03", "E11.9", "DEMO-B1802"))

    # Non-target diagnoses should be filtered locally.
    rows_a.extend([
        ("钱静", "1962-04", "H-HTN", "DEMO-A9001"),
        ("白露", "1986-12", "J45", "DEMO-A9002"),
        ("石磊", "1970-06", "C34", "DEMO-A9003"),
    ])
    rows_b.extend([
        ("钱静", "1962-04", "LOCAL-HTN", "DEMO-B9001"),
        ("白露", "1986-12", "J45", "DEMO-B9002"),
        ("贺敏", "1974-02", "N18", "DEMO-B9003"),
    ])

    # Data-quality examples: one unmapped local code and one missing key.
    rows_a.append(("柳青", "1983-12", "UNKNOWN-DM", "DEMO-A9101"))
    rows_a.append(("乔安", "1977-03", "E11.9", ""))
    rows_b.append(("宋婉", "1987-05", "LEGACY-DM", "DEMO-B9101"))

    # Within-hospital repeats, including normalized variants.
    rows_a.append(rows_a[2])
    rows_a.append(rows_a[11])
    rows_b.append(("林浩", "1975-01", "LOCAL-DM-ADULT", "DEMO-P0004"))
    rows_b.append(("徐明", "1977-10", "DM-2", "DEMO-P0015"))
    rows_b.append((" 易明 ", fullwidth("197306"), "E11.9", "DEMO-B2008"))

    rng = random.Random(20261215)
    rng.shuffle(rows_a)
    rng.shuffle(rows_b)
    write_csv(SAMPLES / "cohort_A.csv", rows_a)
    write_csv(SAMPLES / "cohort_B.csv", rows_b)
    write_mapping(SAMPLES / "mapping_cohort_A.csv", MAPPING_A)
    write_mapping(SAMPLES / "mapping_cohort_B.csv", MAPPING_B)
    print("cohort_A.csv", len(rows_a), "rows")
    print("cohort_B.csv", len(rows_b), "rows")


if __name__ == "__main__":
    build()
