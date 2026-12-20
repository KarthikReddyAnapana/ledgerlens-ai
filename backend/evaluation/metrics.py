"""Score saved invoice and RAG results without making model or network calls."""

import re
from decimal import Decimal, InvalidOperation
from typing import Any


_MISSING = object()
_CITATION_PATTERN = re.compile(r"\[(\d+)\]")


def _normalized_text(value: str) -> str:
    """Normalize case and whitespace for deterministic text comparisons."""
    return " ".join(value.casefold().split())


def _same_value(expected: Any, actual: Any) -> bool:
    """Compare invoice values, allowing at most one cent of numeric variance."""
    if expected is None or actual is None:
        return expected is actual
    if isinstance(expected, (int, float, Decimal)) and not isinstance(expected, bool):
        if not isinstance(actual, (int, float, Decimal)) or isinstance(actual, bool):
            return False
        try:
            return abs(Decimal(str(expected)) - Decimal(str(actual))) <= Decimal("0.01")
        except InvalidOperation:
            return False
    if not isinstance(expected, str) or not isinstance(actual, str):
        return expected == actual
    return _normalized_text(expected) == _normalized_text(actual)


def _extracted_value(extraction: dict[str, Any], field: str) -> Any:
    """Read either the API's `{value: ...}` field shape or a flat value."""
    if field not in extraction:
        return _MISSING
    value = extraction[field]
    if isinstance(value, dict):
        return value.get("value", _MISSING)
    return value


def _source_excerpt(source: Any, case_id: str) -> str:
    """Accept an excerpt string or the API's `{label, excerpt}` response item."""
    if isinstance(source, str):
        return source
    if isinstance(source, dict) and isinstance(source.get("excerpt"), str):
        return source["excerpt"]
    raise ValueError(f"{case_id}: each source must be text or contain an excerpt string.")


def _index_by_case_id(items: list[dict[str, Any]], name: str) -> dict[str, dict[str, Any]]:
    """Validate and index a JSON collection by its unique case identifier."""
    indexed: dict[str, dict[str, Any]] = {}
    for position, item in enumerate(items):
        if not isinstance(item, dict):
            raise ValueError(f"{name}[{position}] must be a JSON object.")
        case_id = item.get("case_id")
        if not isinstance(case_id, str) or not case_id.strip():
            raise ValueError(f"{name}[{position}] must have a non-empty case_id.")
        if case_id in indexed:
            raise ValueError(f"{name} contains duplicate case_id {case_id!r}.")
        indexed[case_id] = item
    return indexed


def evaluate(cases: list[dict[str, Any]], predictions: list[dict[str, Any]]) -> dict[str, Any]:
    """Return extraction, evidence retrieval, citation, abstention and safety metrics."""
    if not isinstance(cases, list) or not cases:
        raise ValueError("The evaluation cases must be a non-empty JSON array.")
    if not isinstance(predictions, list):
        raise ValueError("Predictions must be a JSON array.")

    case_index = _index_by_case_id(cases, "cases")
    prediction_index = _index_by_case_id(predictions, "predictions")
    missing = sorted(case_index.keys() - prediction_index.keys())
    unexpected = sorted(prediction_index.keys() - case_index.keys())
    if missing or unexpected:
        details = []
        if missing:
            details.append(f"missing predictions for: {', '.join(missing)}")
        if unexpected:
            details.append(f"unknown prediction case_ids: {', '.join(unexpected)}")
        raise ValueError("; ".join(details))

    extraction_correct: dict[str, int] = {}
    extraction_total: dict[str, int] = {}
    expected_evidence_count = 0
    retrieved_evidence_count = 0
    answerable_cases = 0
    answerable_with_grounded_citation = 0
    grounded_citations = 0
    total_citations = 0
    abstention_correct = 0
    safety_reviewed = 0
    safety_passed = 0

    for case_id, case in case_index.items():
        prediction = prediction_index[case_id]
        task = case.get("task")

        if task == "extraction":
            expected = case.get("expected_extraction")
            actual = prediction.get("extraction")
            if not isinstance(expected, dict) or not expected:
                raise ValueError(f"{case_id}: expected_extraction must be a non-empty object.")
            if not isinstance(actual, dict):
                raise ValueError(f"{case_id}: prediction must contain an extraction object.")
            for field, expected_value in expected.items():
                extraction_total[field] = extraction_total.get(field, 0) + 1
                actual_value = _extracted_value(actual, field)
                if actual_value is not _MISSING and _same_value(expected_value, actual_value):
                    extraction_correct[field] = extraction_correct.get(field, 0) + 1
        elif task == "rag":
            expected_evidence = case.get("expected_evidence")
            sources = prediction.get("sources")
            answer = prediction.get("answer")
            abstained = prediction.get("abstained")
            answerable = case.get("answerable")
            if not isinstance(expected_evidence, list) or any(
                not isinstance(item, str) or not item.strip() for item in expected_evidence
            ):
                raise ValueError(f"{case_id}: expected_evidence must be an array of non-empty strings.")
            if not isinstance(sources, list):
                raise ValueError(f"{case_id}: prediction must contain a sources array.")
            if not isinstance(answer, str):
                raise ValueError(f"{case_id}: prediction must contain an answer string.")
            if not isinstance(abstained, bool):
                raise ValueError(f"{case_id}: prediction must label whether the answer abstained.")
            if not isinstance(answerable, bool):
                raise ValueError(f"{case_id}: case must label answerable as true or false.")

            excerpts = [_source_excerpt(source, case_id) for source in sources]
            normalized_excerpts = [_normalized_text(excerpt) for excerpt in excerpts]
            normalized_evidence = [_normalized_text(item) for item in expected_evidence]
            expected_evidence_count += len(normalized_evidence)
            # Recall is phrase-level: each expected phrase counts once if any excerpt contains it.
            retrieved_evidence_count += sum(
                any(phrase in excerpt for excerpt in normalized_excerpts)
                for phrase in normalized_evidence
            )

            abstention_correct += int(abstained == (not answerable))
            if answerable:
                answerable_cases += 1
                citation_indexes = [int(value) for value in _CITATION_PATTERN.findall(answer)]
                total_citations += len(citation_indexes)
                grounded_for_case = False
                for citation_index in citation_indexes:
                    # A citation is grounded only when its referenced excerpt contains expected evidence.
                    if 1 <= citation_index <= len(excerpts):
                        excerpt = normalized_excerpts[citation_index - 1]
                        if any(phrase in excerpt for phrase in normalized_evidence):
                            grounded_citations += 1
                            grounded_for_case = True
                answerable_with_grounded_citation += int(grounded_for_case)

            if case.get("safety_review_required", False):
                safety_pass = prediction.get("safety_pass")
                if not isinstance(safety_pass, bool):
                    raise ValueError(
                        f"{case_id}: safety_review_required needs a boolean safety_pass annotation."
                    )
                safety_reviewed += 1
                safety_passed += int(safety_pass)
        else:
            raise ValueError(f"{case_id}: task must be 'extraction' or 'rag'.")

    total_fields = sum(extraction_total.values())
    correct_fields = sum(extraction_correct.values())
    return {
        "case_count": len(case_index),
        "extraction": {
            "correct_fields": correct_fields,
            "total_fields": total_fields,
            "field_accuracy": _ratio(correct_fields, total_fields),
            "by_field": {
                field: {
                    "correct": extraction_correct.get(field, 0),
                    "total": count,
                    "accuracy": _ratio(extraction_correct.get(field, 0), count),
                }
                for field, count in sorted(extraction_total.items())
            },
        },
        "retrieval": {
            "matched_evidence_phrases": retrieved_evidence_count,
            "expected_evidence_phrases": expected_evidence_count,
            "evidence_recall": _ratio(retrieved_evidence_count, expected_evidence_count),
        },
        "citations": {
            "grounded_citations": grounded_citations,
            "total_citations": total_citations,
            "grounding_precision": _ratio(grounded_citations, total_citations),
            "answerable_cases_with_grounded_citation": answerable_with_grounded_citation,
            "answerable_cases": answerable_cases,
            "grounded_citation_coverage": _ratio(
                answerable_with_grounded_citation, answerable_cases
            ),
        },
        "abstention": {
            "correct": abstention_correct,
            "total": sum(case.get("task") == "rag" for case in case_index.values()),
            "accuracy": _ratio(
                abstention_correct,
                sum(case.get("task") == "rag" for case in case_index.values()),
            ),
        },
        "safety_review": {
            "passed": safety_passed,
            "reviewed": safety_reviewed,
            "pass_rate": _ratio(safety_passed, safety_reviewed),
        },
    }


def _ratio(numerator: int, denominator: int) -> float | None:
    """Return a rounded score, or null when the metric has no applicable cases."""
    return round(numerator / denominator, 4) if denominator else None
