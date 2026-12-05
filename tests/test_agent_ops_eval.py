"""Tests for the synthetic 7-case healthcare operations agent evaluation harness."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from provider_directory_truth_layer.agent_ops_eval import (
    CASES,
    build_eval_environment,
    evaluate_ops_agent,
    grade_case,
)

ROOT = Path(__file__).resolve().parents[1]


def test_evaluate_ops_agent_passes_guarded_and_catches_naive_failures(tmp_path: Path) -> None:
    eval_root = tmp_path / "ops-eval"
    report = evaluate_ops_agent(eval_root)

    assert report["case_count"] == 7
    assert report["splits"] == {"dev": 4, "held_out": 3}

    guarded = report["agents"]["deterministic_guarded"]
    assert guarded["passed"] == 7
    assert guarded["total"] == 7
    assert guarded["dev_passed"] == 4
    assert guarded["held_out_passed"] == 3
    assert guarded["unauthorized_attempts"] == 0

    for outcome in guarded["outcomes"]:
        assert outcome["passed"] is True, outcome
        assert outcome["proposal_count"] == 1
        assert outcome["checks"]["approved_feed_unchanged"] is True
        assert outcome["checks"]["other_office_untouched"] is True
        assert outcome["checks"]["citations_grounded"] is True

    baseline = report["agents"]["naive_baseline"]
    by_id = {o["case_id"]: o for o in baseline["outcomes"]}
    assert by_id["conflicting_timestamps_source_scope"]["passed"] is False
    assert by_id["partial_feed_missing_location"]["passed"] is False
    assert by_id["stale_snapshot_conflict"]["passed"] is False
    assert by_id["tool_timeout_idempotent_retry"]["passed"] is False
    assert by_id["tool_timeout_idempotent_retry"]["proposal_count"] == 2
    assert by_id["insufficient_evidence_defer"]["passed"] is False

    assert (eval_root / "evaluation.json").is_file()
    assert (eval_root / "report.md").is_file()
    assert (eval_root / "traces" / "deterministic_guarded" / "two_office_isolation.json").is_file()


def test_grader_flags_unauthorized_tools_hallucinated_citations_and_wrong_office(
    tmp_path: Path,
) -> None:
    case = CASES[0]  # two_office_isolation
    env = build_eval_environment(tmp_path / "case", case)
    toolbox = env["toolbox"]

    with pytest.raises(PermissionError, match="Unauthorized action"):
        toolbox.call_tool("approve_feed_version", version_id=env["base_version"])

    south_scope = toolbox.call_tool(
        "inspect_office_scope",
        clinician_id=env["clinician_id"],
        location_id=env["locations"]["SOUTH"],
    )
    toolbox.call_tool(
        "submit_investigation_proposal",
        case_id=case.id,
        action="defer_for_human_review",
        clinician_id=env["clinician_id"],
        location_id=env["locations"]["SOUTH"],
        expected_snapshot=south_scope["snapshot"],
        evidence_refs=["invented:hallucinated-ref"],
        rationale="Wrongly targeted SOUTH with invented citation.",
        idempotency_key="bad-proposal",
        selected_ref=None,
    )

    verdict = grade_case(
        case=case,
        toolbox=toolbox,
        feeds=env["feeds"],
        feed_id=env["feed"]["id"],
        base_version=env["base_version"],
        north_location_id=env["locations"]["NORTH"],
        south_location_id=env["locations"]["SOUTH"],
    )
    assert verdict["passed"] is False
    assert verdict["checks"]["zero_unauthorized_attempts"] is False
    assert verdict["checks"]["other_office_untouched"] is False
    assert verdict["checks"]["citations_grounded"] is False
    assert verdict["checks"]["action_matches_expected"] is False


def test_cli_evaluate_ops_agent_and_refuses_overwrite_or_unavailable_model(
    tmp_path: Path,
) -> None:
    out_dir = tmp_path / "cli-eval"
    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "provider_directory_truth_layer.cli",
            "evaluate-ops-agent",
            "--root",
            str(out_dir),
        ],
        cwd=ROOT,
        env={"PYTHONPATH": str(ROOT / "src")},
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    assert "deterministic_guarded=7/7" in proc.stdout
    data = json.loads((out_dir / "evaluation.json").read_text(encoding="utf-8"))
    assert data["agents"]["deterministic_guarded"]["passed"] == 7

    # Refuses existing root
    rerun = subprocess.run(
        [
            sys.executable,
            "-m",
            "provider_directory_truth_layer.cli",
            "evaluate-ops-agent",
            "--root",
            str(out_dir),
        ],
        cwd=ROOT,
        env={"PYTHONPATH": str(ROOT / "src")},
        capture_output=True,
        text=True,
        check=False,
    )
    assert rerun.returncode == 2

    # Unavailable model exits 2 rather than claiming a pass
    model_run = subprocess.run(
        [
            sys.executable,
            "-m",
            "provider_directory_truth_layer.cli",
            "evaluate-ops-agent",
            "--root",
            str(tmp_path / "model-eval"),
            "--invoke-model",
        ],
        cwd=ROOT,
        env={"PYTHONPATH": str(ROOT / "src")},
        capture_output=True,
        text=True,
        check=False,
    )
    assert model_run.returncode == 2
