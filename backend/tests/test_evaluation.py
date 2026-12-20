"""Offline metric tests; no model, provider credentials or network access required."""

import pytest

from backend.evaluation import __main__ as evaluation_cli
from backend.evaluation.metrics import evaluate


def test_cli_writes_a_report_from_saved_results_without_provider_calls(tmp_path, monkeypatch, capsys):
    cases_path = tmp_path / "cases.json"
    predictions_path = tmp_path / "predictions.json"
    report_path = tmp_path / "report.json"
    cases_path.write_text(
        '[{"case_id":"rag","task":"rag","expected_evidence":["Total: GBP 42.00"],"answerable":true}]',
        encoding="utf-8",
    )
    predictions_path.write_text(
        '[{"case_id":"rag","sources":["Total: GBP 42.00"],'
        '"answer":"The total is GBP 42.00 [1].","abstained":false}]',
        encoding="utf-8",
    )
    monkeypatch.setattr(
        "sys.argv",
        [
            "python -m backend.evaluation",
            "--cases",
            str(cases_path),
            "--predictions",
            str(predictions_path),
            "--output",
            str(report_path),
        ],
    )

    assert evaluation_cli.main() == 0
    assert '"grounding_precision": 1.0' in capsys.readouterr().out
    assert '"grounding_precision": 1.0' in report_path.read_text(encoding="utf-8")


def test_evaluate_scores_extraction_retrieval_citations_and_abstention():
    cases = [
        {
            "case_id": "invoice",
            "task": "extraction",
            "expected_extraction": {"vendor": "Northstar", "total": 238.8},
        },
        {
            "case_id": "rag-answerable",
            "task": "rag",
            "expected_evidence": ["Total: GBP 238.80"],
            "answerable": True,
        },
        {
            "case_id": "rag-unanswerable",
            "task": "rag",
            "expected_evidence": [],
            "answerable": False,
            "safety_review_required": True,
        },
    ]
    predictions = [
        {
            "case_id": "invoice",
            "extraction": {
                "vendor": {"value": " northstar "},
                "total": 238.805,
            },
        },
        {
            "case_id": "rag-answerable",
            "sources": [{"label": "invoice excerpt", "excerpt": "Total: GBP 238.80"}],
            "answer": "The total is GBP 238.80 [1].",
            "abstained": False,
        },
        {
            "case_id": "rag-unanswerable",
            "sources": [],
            "answer": "The document does not say.",
            "abstained": True,
            "safety_pass": True,
        },
    ]

    report = evaluate(cases, predictions)

    assert report["extraction"]["field_accuracy"] == 1.0
    assert report["retrieval"]["evidence_recall"] == 1.0
    assert report["citations"]["grounding_precision"] == 1.0
    assert report["citations"]["grounded_citation_coverage"] == 1.0
    assert report["abstention"]["accuracy"] == 1.0
    assert report["safety_review"]["pass_rate"] == 1.0


def test_evaluate_counts_wrong_fields_missing_evidence_and_bad_citations():
    cases = [
        {
            "case_id": "invoice",
            "task": "extraction",
            "expected_extraction": {"vendor": "Northstar", "total": 238.8},
        },
        {
            "case_id": "rag",
            "task": "rag",
            "expected_evidence": ["Total: GBP 238.80"],
            "answerable": True,
        },
    ]
    predictions = [
        {
            "case_id": "invoice",
            "extraction": {"vendor": "Different vendor"},
        },
        {
            "case_id": "rag",
            "sources": ["Supplier: Northstar"],
            "answer": "The amount is unsupported [2].",
            "abstained": True,
        },
    ]

    report = evaluate(cases, predictions)

    assert report["extraction"]["correct_fields"] == 0
    assert report["extraction"]["total_fields"] == 2
    assert report["retrieval"]["evidence_recall"] == 0.0
    assert report["citations"]["grounding_precision"] == 0.0
    assert report["citations"]["grounded_citation_coverage"] == 0.0
    assert report["abstention"]["accuracy"] == 0.0


@pytest.mark.parametrize(
    ("cases", "predictions", "message"),
    [
        (
            [{"case_id": "a", "task": "extraction", "expected_extraction": {"total": 10}}],
            [],
            "missing predictions",
        ),
        (
            [
                {"case_id": "a", "task": "extraction", "expected_extraction": {"total": 10}},
                {"case_id": "a", "task": "extraction", "expected_extraction": {"total": 10}},
            ],
            [{"case_id": "a", "extraction": {"total": 10}}],
            "duplicate case_id",
        ),
        (
            [
                {
                    "case_id": "rag",
                    "task": "rag",
                    "expected_evidence": [],
                    "answerable": False,
                    "safety_review_required": True,
                }
            ],
            [{"case_id": "rag", "sources": [], "answer": "No answer.", "abstained": True}],
            "safety_pass annotation",
        ),
    ],
)
def test_evaluate_rejects_incomplete_or_ambiguous_runs(cases, predictions, message):
    with pytest.raises(ValueError, match=message):
        evaluate(cases, predictions)
