#!/usr/bin/env python3
"""Generate deterministic synthetic data for the personal Health AgentOS.

This is not real patient data and is not sampled from a real person.  The
scenario models a 38-year-old office worker building a low-impact exercise
routine over 90 days:

* weeks 1-3: sedentary baseline and mild sleep restriction;
* weeks 4-10: gradual improvement in sleep and activity;
* the last 10 days: a work deadline causes a modest sleep/activity regression.

Daily values combine a piecewise trend, weekday/weekend behavior, seasonal-like
sinusoidal variation and a few explicit short-sleep nights.  No random numbers
are used, so regenerating with the same end date produces byte-identical CSV.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import statistics
from datetime import date, timedelta
from pathlib import Path

DAYS = 90
DEFAULT_OUT = Path(__file__).resolve().parent.parent / "web" / "samples" / "health-agent"


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def interpolate(index: int, points: list[tuple[int, float]]) -> float:
    if index <= points[0][0]:
        return points[0][1]
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        if x0 <= index <= x1:
            fraction = (index - x0) / (x1 - x0)
            return y0 + (y1 - y0) * fraction
    return points[-1][1]


def generate_health(end_date: date) -> list[dict]:
    rows: list[dict] = []
    for index in range(DAYS):
        current = end_date - timedelta(days=DAYS - 1 - index)
        weekday = current.weekday()  # Monday=0, Sunday=6

        sleep = interpolate(
            index,
            [(0, 6.25), (18, 6.5), (32, 6.95), (52, 7.15), (68, 7.25), (78, 6.95), (89, 6.45)],
        )
        if weekday in (4, 5):  # Friday/Saturday later wake-up
            sleep += 0.22
        elif weekday == 0:
            sleep -= 0.12
        sleep += 0.16 * math.sin(index * 0.47 + 0.4)
        sleep += 0.07 * math.sin(index * 1.63)
        sleep += 0.22 * math.sin(index * 1.27 + 2.2)
        sleep += 0.08 * math.sin(index * 2.71 + 0.6)
        if index == 57:
            sleep += 0.15
        if index in (85, 88):  # two short nights during the deadline week
            sleep -= 1.0
        sleep = clamp(sleep, 5.3, 8.3)

        steps = interpolate(
            index,
            [(0, 4700), (22, 5200), (40, 7000), (58, 8500), (70, 8200), (79, 7300), (89, 5900)],
        )
        if weekday >= 5:
            steps += 2100 if weekday == 5 else 1500
        elif weekday == 0:
            steps += 180
        elif weekday in (2, 4):
            steps -= 350
        steps += 480 * math.sin(index * 0.73 + 0.2)
        steps += 220 * math.sin(index * 1.9)
        steps += 620 * math.sin(index * 1.33 + 0.4)
        steps += 260 * math.sin(index * 2.2 + 1.5)
        if index % 13 == 5 and weekday < 5:
            steps -= 700
        if index >= 80 and weekday < 5:
            steps -= 500
        steps = clamp(steps, 2600, 12500)
        steps = int(math.floor(steps / 10.0 + 0.5) * 10)

        heart = interpolate(
            index,
            [(0, 67.5), (28, 66.0), (54, 63.0), (69, 62.6), (79, 65.5), (89, 67.0)],
        )
        heart += 1.6 * math.sin(index * 0.55 + 1.1)
        heart += 0.6 * math.sin(index * 1.8)
        heart += 1.25 * math.sin(index * 1.43 + 2.6)
        heart += 0.45 * math.cos(index * 2.3)
        heart += (7.2 - sleep) * 0.9
        heart += (7000 - steps) / 3500.0 * 0.35
        if weekday >= 5:
            heart -= 1.0
        heart = int(max(56, min(82, round(heart))))

        rows.append({
            "date": current.isoformat(),
            "sleep_hours": round(sleep, 1),
            "steps": steps,
            "resting_hr": heart,
        })
    return rows


def generate_schedule(start_date: date) -> list[dict]:
    """Busy blocks for the next seven days; the worker computes free windows."""
    blocks = [
        (0, "09:00", "17:40", "work"),
        (0, "19:00", "21:00", "evening class"),
        (1, "09:00", "17:45", "work"),
        (1, "18:30", "20:00", "family dinner"),
        (2, "08:00", "08:45", "early meeting"),
        (2, "09:00", "18:00", "work"),
        (2, "19:00", "21:00", "evening class"),
        (3, "09:00", "17:30", "work"),
        (3, "18:00", "19:20", "rehab appointment"),
        (4, "09:00", "17:45", "work"),
        (4, "18:30", "20:30", "family dinner"),
        (5, "10:00", "11:30", "weekend workshop"),
        (5, "15:00", "17:00", "family visit"),
        (6, "08:00", "08:40", "early errand"),
        (6, "11:00", "12:30", "weekend workshop"),
        (6, "18:40", "20:30", "family dinner"),
    ]
    return [
        {
            "date": (start_date + timedelta(days=offset)).isoformat(),
            "start": start,
            "end": end,
            "_label": label,
        }
        for offset, start, end, label in blocks
    ]


def js_round(value: float, digits: int = 0) -> float:
    factor = 10 ** digits
    return math.floor(value * factor + 0.5) / factor


def health_analysis(rows: list[dict]) -> dict:
    recent = rows[-7:]
    previous = rows[-14:-7]
    sleep = js_round(statistics.mean(item["sleep_hours"] for item in recent), 1)
    steps = int(js_round(statistics.mean(item["steps"] for item in recent), 0))
    heart = int(js_round(statistics.mean(item["resting_hr"] for item in recent), 0))
    low_sleep_days = sum(item["sleep_hours"] < 6 for item in recent)
    previous_sleep = js_round(statistics.mean(item["sleep_hours"] for item in previous), 1)
    previous_steps = int(js_round(statistics.mean(item["steps"] for item in previous), 0))
    recovery_needed = sleep < 6 or heart >= 100 or low_sleep_days >= 4
    return {
        "records": len(rows),
        "recent_days": 7,
        "sleep_avg": sleep,
        "steps_avg": steps,
        "resting_hr_avg": heart,
        "low_sleep_days": low_sleep_days,
        "sleep_change": js_round(sleep - previous_sleep, 1),
        "steps_change": int(js_round(steps - previous_steps, 0)),
        "max_session_minutes": 20 if recovery_needed else 30,
        "target_sessions": 2 if recovery_needed else 3,
        "intensity": "轻度" if recovery_needed else "循序渐进的中等强度",
        "caution": (
            "近期睡眠或静息心率提示先降低运动负荷；若不适持续，请咨询医生。"
            if recovery_needed else
            "按自我感受逐步增加活动量，出现不适时停止。"
        ),
    }


def correlation(rows: list[dict], left: str, right: str) -> float:
    xs = [float(item[left]) for item in rows]
    ys = [float(item[right]) for item in rows]
    mx = statistics.mean(xs)
    my = statistics.mean(ys)
    numerator = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    denominator = math.sqrt(
        sum((x - mx) ** 2 for x in xs) * sum((y - my) ** 2 for y in ys)
    )
    return round(numerator / denominator, 3) if denominator else 0.0


def write_csv(path: Path, fieldnames: list[str], rows: list[dict]) -> None:
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames, lineterminator="\n")
        writer.writeheader()
        for row in rows:
            writer.writerow({name: row[name] for name in fieldnames})


def validate(rows: list[dict], schedule: list[dict]) -> None:
    dates = [date.fromisoformat(item["date"]) for item in rows]
    if len(rows) != DAYS:
        raise ValueError("health dataset must contain 90 records")
    if any((right - left).days != 1 for left, right in zip(dates, dates[1:])):
        raise ValueError("health dates must be continuous")
    if len({tuple(item.values()) for item in rows}) < 70:
        raise ValueError("health rows are too repetitive")
    for item in rows:
        if not (5.3 <= item["sleep_hours"] <= 8.3):
            raise ValueError("sleep value outside scenario bounds")
        if not (2600 <= item["steps"] <= 12500):
            raise ValueError("steps value outside scenario bounds")
        if not (56 <= item["resting_hr"] <= 82):
            raise ValueError("resting heart rate outside scenario bounds")
    if len({item["date"] for item in schedule}) != 7:
        raise ValueError("schedule must cover seven dates")


def build(out: Path, end_date: date) -> dict:
    rows = generate_health(end_date)
    schedule = generate_schedule(end_date)
    validate(rows, schedule)
    analysis = health_analysis(rows)
    preferences = (
        "偏好步行和居家训练；工作日晚上优先，周末早晨也可以。"
        "左膝有膝盖不适史，避免连续两天高冲击运动。"
    )
    out.mkdir(parents=True, exist_ok=True)
    write_csv(
        out / "health_90d.csv",
        ["date", "sleep_hours", "steps", "resting_hr"],
        rows,
    )
    write_csv(
        out / "schedule_7d.csv",
        ["date", "start", "end"],
        schedule,
    )
    (out / "preferences.txt").write_text(preferences + "\n", encoding="utf-8")
    manifest = {
        "dataset": "health-agent-personal-90d-v1",
        "synthetic": True,
        "persona": {
            "name": "周宁（合成人物）",
            "profile": "38 岁办公室工作者，无正式诊断，正在建立低冲击运动习惯",
            "notes": preferences,
        },
        "generated_end_date": end_date.isoformat(),
        "health_days": DAYS,
        "schedule_days": 7,
        "schema": {
            "health": ["date", "sleep_hours", "steps", "resting_hr"],
            "schedule": ["date", "start", "end"],
        },
        "expected_health_analysis": analysis,
        "full_period_ranges": {
            "sleep_hours": [
                min(item["sleep_hours"] for item in rows),
                max(item["sleep_hours"] for item in rows),
            ],
            "steps": [
                min(item["steps"] for item in rows),
                max(item["steps"] for item in rows),
            ],
            "resting_hr": [
                min(item["resting_hr"] for item in rows),
                max(item["resting_hr"] for item in rows),
            ],
        },
        "correlations": {
            "sleep_steps": correlation(rows, "sleep_hours", "steps"),
            "sleep_resting_hr": correlation(rows, "sleep_hours", "resting_hr"),
            "steps_resting_hr": correlation(rows, "steps", "resting_hr"),
        },
    }
    (out / "sample_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    (out / "README.md").write_text(
        "# 健康 AgentOS 90 天合成样例\n\n"
        "> 全部为合成数据，不代表任何真实个人。\n\n"
        "人物设定：38 岁办公室工作者，无正式诊断，计划用低冲击运动改善作息与活动量。\n\n"
        "文件：\n\n"
        "- `health_90d.csv`：连续 90 天，字段 `date,sleep_hours,steps,resting_hr`；\n"
        "- `schedule_7d.csv`：未来 7 天占用时段，Worker 只据此计算 07:00–09:00、18:00–21:00 的空闲窗口；\n"
        "- `preferences.txt`：步行/居家训练偏好与膝盖不适注意事项；\n"
        "- `sample_manifest.json`：场景说明、范围、相关性和按 Worker 口径预计算的 7 天摘要。\n\n"
        "生成方式：\n\n"
        "```bash\n"
        "python3 demo/scripts/generate_health_agent_samples.py "
        f"--end-date {end_date.isoformat()}\n"
        "```\n\n"
        "生成器不含随机数；同一结束日期会得到完全相同的数据。90 天走势包含久坐基线、"
        "逐步改善和最后 10 天截止期回落的完整过程，不是按天重复几个固定值。\n\n"
        "当前结束日期生成的最近 7 天摘要：\n\n"
        f"- 平均睡眠：{analysis['sleep_avg']} 小时；较前 7 天 {analysis['sleep_change']:+.1f} 小时；\n"
        f"- 日均步数：{analysis['steps_avg']:,} 步；较前 7 天 {analysis['steps_change']:+,} 步；\n"
        f"- 平均静息心率：{analysis['resting_hr_avg']} 次/分；\n"
        f"- 睡眠低于 6 小时：{analysis['low_sleep_days']} 天；\n"
        f"- 建议：每周 {analysis['target_sessions']} 次、每次最多 "
        f"{analysis['max_session_minutes']} 分钟，强度为{analysis['intensity']}。\n",
        encoding="utf-8",
    )
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate Health AgentOS demo data")
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument(
        "--end-date",
        default=date.today().isoformat(),
        help="last date of the 90-day health series (YYYY-MM-DD)",
    )
    args = parser.parse_args()
    end_date = date.fromisoformat(args.end_date)
    manifest = build(Path(args.out).resolve(), end_date)
    print(json.dumps({
        "out": str(Path(args.out).resolve()),
        "end_date": end_date.isoformat(),
        "health_rows": manifest["health_days"],
        "schedule_rows": 16,
        "analysis": manifest["expected_health_analysis"],
        "correlations": manifest["correlations"],
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
