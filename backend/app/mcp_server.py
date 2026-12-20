"""Local stdio MCP server exposing LedgerLens' read-only invoice tools."""

import json
from typing import Any

from mcp.server.fastmcp import FastMCP

from .schemas import AssistantChatRequest, AssistantContext, InvoiceExtraction
from .services.assistant import investigate


mcp = FastMCP("LedgerLens Invoice Review")


def _investigate(
    message: str,
    invoice_data: dict[str, Any] | None,
    flags: list[str] | None,
    duplicate: bool | None = None,
) -> dict[str, Any]:
    """Validate caller-supplied invoice context and reuse the existing read-only assistant."""
    invoice = None
    if invoice_data is not None:
        serialized = json.dumps(invoice_data)
        if len(serialized) > 30_000:
            raise ValueError("Invoice context must be no larger than 30,000 characters.")
        invoice = InvoiceExtraction.model_validate(invoice_data)

    supplied_flags = flags or []
    if len(supplied_flags) > 50 or any(len(flag) > 500 for flag in supplied_flags):
        raise ValueError("Provide at most 50 review flags, each no longer than 500 characters.")

    request = AssistantChatRequest(
        message=message,
        context=AssistantContext(invoice=invoice, flags=supplied_flags, duplicate=duplicate),
    )
    return investigate(request).model_dump(mode="json")


@mcp.tool()
def summarize_invoice(invoice: dict[str, Any], flags: list[str] | None = None) -> dict[str, Any]:
    """Summarize a supplied invoice; payment status remains unknown and unapproved."""
    return _investigate("Invoice summary", invoice, flags)


@mcp.tool()
def review_invoice(invoice: dict[str, Any] | None = None, flags: list[str] | None = None) -> dict[str, Any]:
    """Return existing automated review flags and remind the caller that a human must review."""
    return _investigate("Review this invoice", invoice, flags)


@mcp.tool()
def check_duplicate_status(
    duplicate: bool | None,
    flags: list[str] | None = None,
) -> dict[str, Any]:
    """Report a duplicate signal explicitly supplied by the MCP client."""
    return _investigate("Check duplicate status", None, flags, duplicate)


@mcp.tool()
def get_invoice_details(invoice: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return the supplied invoice fields without accessing files or persistent storage."""
    return _investigate("Show the current record", invoice, None)


def main() -> None:
    """Run the local MCP server over stdio without opening a network listener."""
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
