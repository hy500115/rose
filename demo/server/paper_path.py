"""Status and staged runner for the CCS'23 2-party pTPSI paper path.

The official repository ships the GS benchmark and an F-count MPC prototype,
but not the glue code or the final PSI stage.  This module exposes the three
stages explicitly so the demo can show what is measured, what is wired, and
what is still missing instead of presenting an aggregate that does not exist.
"""

from __future__ import annotations

import os
from typing import Any

import paper_fcount
import paper_psi
from paper import binary_path as gs_binary, run_paper_gs

PAPER_TOTAL_S = 7.36
PAPER_PSIZE_TEST_S = 7.02
PAPER_GS_S = 3.52
PAPER_FCOUNT_S = 1.62
PAPER_PSI_S = round(PAPER_TOTAL_S - PAPER_PSIZE_TEST_S, 2)
PAPER_THREADS = 32
PAPER_FCOUNT_N = 6540
PAPER_FCOUNT_ROUNDS = 3881
PAPER_FCOUNT_TARGET = 2500
PAPER_FCOUNT_MAX_SET = 16

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def _psi_bin() -> str:
    return os.environ.get("PAPER_PSI_BIN", paper_psi.alice_path())


def local_ready() -> bool:
    """True only when all three paper stages can run on this host."""
    return paper_psi.available() and paper_fcount.available() and os.path.isfile(gs_binary())


def _stage(stage_id: str, name: str, status: str, scope: str, paper_s: float | None,
           engine: str = "", hint: str = "", local_s: float | None = None,
           **extra: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "id": stage_id,
        "name": name,
        "status": status,
        "scope": scope,
        "paper_s": paper_s,
        "engine": engine,
        "hint": hint,
    }
    if local_s is not None:
        payload["local_s"] = round(float(local_s), 3)
    payload.update(extra)
    return payload


def status(run_gs: bool = False, run_psi: bool = False,
           psi_n: int | None = None,
           psi_threads: int | None = None,
           run_fcount: bool = False,
           fcount_n: int | None = None,
           fcount_rounds: int | None = None,
           fcount_target: int | None = None,
           fcount_max_set: int | None = None,
           fcount_samples: list[str] | None = None,
           paper_scale: bool = False) -> dict[str, Any]:
    """Return the paper-path stage table without pretending stages are wired."""
    fcount_explicit = any(value is not None for value in (
        fcount_n, fcount_rounds, fcount_target, fcount_max_set, fcount_samples,
    ))
    fcount_demo = (
        str(os.environ.get("PAPER_FCOUNT_DEMO", "")).strip().lower()
        in {"1", "true", "yes", "on"}
    )
    fcount_paper_scale = bool(paper_scale and not fcount_demo)
    gs_path = gs_binary()
    gs_ok = os.path.isfile(gs_path)
    fcount_info = paper_fcount.info()
    fcount_ok = bool(fcount_info.get("available"))
    psi_path = _psi_bin()
    psi_ok = paper_psi.available()
    psi_info = paper_psi.info()

    gs_stage = _stage(
        "gs",
        "GS 集合大小测试",
        "unavailable" if not gs_ok else "available",
        "仅 GS 阶段（N=2^20、8000 轮）",
        PAPER_GS_S,
        engine=gs_path,
        hint="" if gs_ok else "设置 PAPER_GS_BIN，或先编译官方 gs.cpp（N=2^20）。",
    )
    if run_gs and gs_ok:
        try:
            measured = run_paper_gs(force=True)
        except Exception as exc:  # noqa: BLE001 - surface the exact failure to the UI
            gs_stage.update(status="failed", error=str(exc))
        else:
            if measured.get("available"):
                gs_stage.update(
                    status="measured",
                    local_s=measured.get("gs_s"),
                    wall_s=measured.get("wall_s"),
                    n=measured.get("n"),
                    rounds=measured.get("rounds"),
                    threads=measured.get("threads"),
                )
            else:
                gs_stage.update(
                    status="failed",
                    error=measured.get("error") or "GS 基准未返回结果",
                )

    fcount_stage = _stage(
        "fcount",
        "F∩-count（MP-SPDZ）",
        "available" if fcount_ok else "unavailable",
        fcount_info.get("scope") or "MP-SPDZ 两方 F-count",
        PAPER_FCOUNT_S,
        engine="%s / %s" % (fcount_info.get("runner"), fcount_info.get("mp_spdz")),
        hint=(
            "" if fcount_ok else
            (fcount_info.get("hint") or
             "准备 MP-SPDZ 的 compile.py / emulate.x，"
             "并设置 PAPER_MP_SPDZ_DIR。")
        ),
        mpc_path=fcount_info.get("mpc"),
        runtime_ready=fcount_info.get("runtime_ready"),
        runner=fcount_info.get("runner"),
        mode=fcount_info.get("mode"),
    )
    if run_fcount and fcount_ok:
        if fcount_paper_scale:
            if fcount_n is None:
                fcount_n = PAPER_FCOUNT_N
            if fcount_rounds is None:
                fcount_rounds = PAPER_FCOUNT_ROUNDS
            if fcount_target is None:
                fcount_target = PAPER_FCOUNT_TARGET
            if fcount_max_set is None:
                fcount_max_set = PAPER_FCOUNT_MAX_SET
        elif fcount_demo and not fcount_explicit:
            # The offline demo button must finish interactively.  It runs the
            # real MP-SPDZ circuit at a small, clearly labelled scale instead
            # of triggering the multi-minute paper-scale compilation.
            fcount_n = 64
            fcount_rounds = 11
            fcount_target = 10
            fcount_max_set = 8
        try:
            measured = paper_fcount.run(
                n=fcount_n,
                rounds=fcount_rounds,
                target=fcount_target,
                max_set=fcount_max_set,
                samples=fcount_samples,
            )
        except Exception as exc:  # noqa: BLE001 - surface the exact failure to the UI
            fcount_stage.update(status="failed", error=str(exc))
        else:
            if measured.get("ok"):
                fcount_stage.update(
                    status="measured",
                    local_s=measured.get("online_s", measured.get("elapsed_s")),
                    wall_s=measured.get("wall_s"),
                    compile_s=measured.get("compile_s"),
                    total_elapsed_s=measured.get("elapsed_s"),
                    compiled_now=measured.get("compiled_now"),
                    count=measured.get("count"),
                    count_revealed=measured.get("count_revealed"),
                    target=measured.get("target"),
                    compare=measured.get("compare"),
                    rounds=measured.get("rounds"),
                    n=measured.get("n"),
                    input_a=measured.get("input_a"),
                    input_b=measured.get("input_b"),
                    expected_count=measured.get("expected_count"),
                    matches_expected=measured.get("matches_expected"),
                    max_set=measured.get("max_set"),
                    mode=measured.get("mode") or fcount_stage.get("mode"),
                    scope=measured.get("scope") or fcount_stage.get("scope"),
                    note=measured.get("note"),
                )
            else:
                fcount_stage.update(
                    status="failed",
                    error=measured.get("error") or "F-count 未返回结果",
                    hint=measured.get("hint") or fcount_stage.get("hint", ""),
                )

    psi_stage = _stage(
        "psi",
        "最终 PSI（两方精确 PSI）",
        "available" if psi_ok else "unavailable",
        "BlazingFastPSI 在线阶段；只返回交集基数，不返回元素",
        PAPER_PSI_S,
        engine="%s / %s" % (psi_info.get("runner"), psi_path),
        hint=(
            ""
            if psi_ok else
            (psi_info.get("hint") or
             "运行 packaging/windows/build-blazingfast.ps1，"
             "或设置 PAPER_PSI_ALICE_BIN / PAPER_PSI_RUNNER。")
        ),
        protocol=psi_info.get("protocol"),
        security=psi_info.get("security"),
        result_scope=psi_info.get("result_scope"),
        commit=psi_info.get("commit"),
    )
    if run_psi and psi_ok:
        if paper_scale:
            if psi_n is None:
                psi_n = 2 ** 20
            if psi_threads is None:
                psi_threads = PAPER_THREADS
        fcount_accept = (
            fcount_stage.get("status") == "measured"
            and bool(fcount_stage.get("compare"))
        )
        if run_fcount and fcount_stage.get("status") == "measured" and not fcount_accept:
            psi_stage.update(
                status="skipped",
                hint="F-count 门限判断为拒绝；按 pTPSI 流程不启动最终 PSI。",
            )
            run_psi = False
    if run_psi and psi_ok:
        try:
            measured = paper_psi.run(
                n=psi_n,
                threads=psi_threads,
            )
        except Exception as exc:  # noqa: BLE001 - surface the exact failure to the UI
            psi_stage.update(status="failed", error=str(exc))
        else:
            if measured.get("ok"):
                psi_stage.update(
                    status="measured",
                    local_s=measured.get("elapsed_s"),
                    wall_s=measured.get("wall_s"),
                    runner_wall_s=measured.get("runner_wall_s"),
                    n=measured.get("n"),
                    input_a=measured.get("input_a"),
                    input_b=measured.get("input_b"),
                    intersection=measured.get("intersection"),
                    expected_intersection=measured.get("expected_intersection"),
                    matches_expected=measured.get("matches_expected"),
                    communication_mb=measured.get("communication_mb"),
                    threads=measured.get("threads"),
                    generated_inputs=measured.get("generated_inputs"),
                    note=measured.get("note"),
                )
            else:
                psi_stage.update(
                    status="failed",
                    error=measured.get("error") or "两方 PSI 未返回结果",
                    hint=measured.get("hint") or psi_stage.get("hint", ""),
                )

    stages = [gs_stage, fcount_stage, psi_stage]
    measured = [item for item in stages if item["status"] == "measured"]
    measured_ids = [item["id"] for item in measured]
    complete = all(item["status"] == "measured" for item in stages)
    local_total = round(sum(float(item.get("local_s") or 0.0) for item in stages), 2) if complete else None
    wall_total = round(sum(float(item.get("wall_s") or item.get("local_s") or 0.0) for item in stages), 2) if complete else None
    settings_match = bool(
        complete
        and fcount_paper_scale
        and str(gs_stage.get("n") or 2 ** 20) == str(2 ** 20)
        and fcount_stage.get("rounds") == PAPER_FCOUNT_ROUNDS
        and fcount_stage.get("target") == PAPER_FCOUNT_TARGET
        and str(fcount_stage.get("mode") or "").lower() in {"semi2k", "external"}
        and psi_stage.get("n") == 2 ** 20
    )
    if complete:
        scale_note = (
            "F-count 使用论文规模参数。"
            if fcount_paper_scale else
            "F-count 为 MP-SPDZ 真实小规模演示，不等同于论文 2^20 优化管线。"
        )
        verdict = (
            "GS、F-count、PSI 三个阶段均已真实实测；本机在线合计 %.2fs，论文完整口径 %.2fs。%s"
            "首次电路编译时间单列；F-count 使用 MP-SPDZ 官方结构参考电路，"
            "PSI 使用 BlazingFastPSI，属于分阶段对照而非逐字复现论文实现。"
            % (local_total, PAPER_TOTAL_S, scale_note)
        )
    elif "skipped" == str(psi_stage.get("status")):
        verdict = "F-count 门限判断为拒绝，按 pTPSI 流程跳过最终 PSI。"
    elif measured_ids == ["psi"]:
        verdict = "两方 PSI 阶段已实测；GS / F-count 尚未全部实测，完整 7.36s 仍未打通。"
    elif "fcount" in measured_ids and "psi" in measured_ids:
        verdict = "F-count 与两方 PSI 已实测；GS 尚未实测，完整 7.36s 仍未打通。"
    elif "fcount" in measured_ids:
        verdict = "F-count 阶段已实测（MP-SPDZ 小规模/外部管线）；GS / PSI 尚未全部实测，完整 7.36s 仍未打通。"
    elif "gs" in measured_ids:
        verdict = "GS 阶段已实测；F-count / PSI 尚未实测，完整 7.36s 仍未打通。"
    else:
        verdict = "当前未复现完整 2^20 pTPSI；GS / F-count / PSI 分开标注，不能把阶段耗时相加冒充 7.36s。"
    return {
        "mode": "paper-2party",
        "n_log": 20,
        "n": 2 ** 20,
        "k": 8000,
        "threads": PAPER_THREADS,
        "paper_total_s": PAPER_TOTAL_S,
        "paper_psize_test_s": PAPER_PSIZE_TEST_S,
        "local_total_s": local_total,
        "local_wall_total_s": wall_total,
        "comparable": False,
        "paper_scale": fcount_paper_scale,
        "demo_scale": fcount_demo,
        "settings_match": settings_match,
        "comparison_note": (
            "参数规模和线程设置已对齐，但 F-count 不是论文 2^20 优化管线，"
            "PSI 使用 BlazingFastPSI 而非论文原始 PSI 实现，因此只作分阶段对照。"
        ),
        "measured_stages": [item["id"] for item in measured],
        "stages": stages,
        "verdict": verdict,
        "doc": os.path.join(ROOT, "PAPER_PATH.md"),
    }
