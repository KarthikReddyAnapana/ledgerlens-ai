"""Command-line entry point for offline evaluation of saved model results."""

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from .metrics import evaluate


def _read_json(path: Path) -> Any:
    """Load JSON and report the input path when the file cannot be read."""
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except OSError as error:
        raise ValueError(f"Could not read {path}: {error}") from error
    except json.JSONDecodeError as error:
        raise ValueError(f"{path} is not valid JSON: {error}") from error


def main() -> int:
    """Score predictions from a local file; never initialize an AI provider."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--cases",
        type=Path,
        default=Path(__file__).with_name("cases.json"),
        help="labeled benchmark JSON (defaults to the bundled synthetic cases)",
    )
    parser.add_argument(
        "--predictions",
        type=Path,
        required=True,
        help="saved model results in the evaluation prediction format",
    )
    parser.add_argument("--output", type=Path, help="optional path to save the JSON report")
    arguments = parser.parse_args()

    try:
        report = evaluate(_read_json(arguments.cases), _read_json(arguments.predictions))
        rendered = json.dumps(report, indent=2, sort_keys=True) + "\n"
        if arguments.output:
            arguments.output.write_text(rendered, encoding="utf-8")
        print(rendered, end="")
    except (OSError, ValueError) as error:
        print(f"Evaluation failed: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
