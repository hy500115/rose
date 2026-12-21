"""Build the ICD-10 pinyin-initial index used by the cohort search demo.

This is a build-time helper only; the server reads the generated TSV and does
not require pypinyin at runtime.

    pip install --target .build pypinyin
    PYTHONPATH=.build python tools/build_icd10_pinyin.py
"""
from __future__ import annotations

import csv
import os

from pypinyin import Style, lazy_pinyin

DEMO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCE = os.path.join(DEMO, "data", "icd10-cn-v601.csv")
TARGET = os.path.join(DEMO, "data", "icd10-pinyin.tsv")

DIGIT_INITIALS = {"0": "L", "1": "Y", "2": "E", "3": "S", "4": "S",
                  "5": "W", "6": "L", "7": "Q", "8": "B", "9": "J"}


def initials(name: str, read_digits: bool = False) -> str:
    parts = lazy_pinyin(name, style=Style.FIRST_LETTER, errors=lambda value: list(value))
    out = []
    for part in parts:
        if not part or not part.isalnum():
            continue
        if read_digits and part.isdigit():
            out.append(DIGIT_INITIALS.get(part, part))
        else:
            out.append(part.upper())
    return "".join(out)


def main() -> None:
    rows = []
    with open(SOURCE, "r", encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            code = (row.get("code") or "").strip()
            name = (row.get("disease") or "").strip()
            if code and name:
                rows.append((code, initials(name), initials(name, True)))
    with open(TARGET, "w", encoding="utf-8", newline="\n") as handle:
        handle.write("# code\tinitials\tread_initials\n")
        for code, pinyin, read_pinyin in rows:
            handle.write("%s\t%s\t%s\n" % (code, pinyin, read_pinyin))
    print("wrote %s rows to %s" % (len(rows), TARGET))


if __name__ == "__main__":
    main()
