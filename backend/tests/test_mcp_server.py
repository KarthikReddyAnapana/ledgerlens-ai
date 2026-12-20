"""Tests for local MCP tools and their stdio protocol; no AI provider is used."""

import sys

import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from pydantic import ValidationError

from backend.app.mcp_server import (
    check_duplicate_status,
    get_invoice_details,
    review_invoice,
    summarize_invoice,
)


def _invoice_payload() -> dict:
    """Return one valid synthetic invoice in the backend API's schema."""
    field = {"value": "Northstar", "confidence": 0.9, "evidence": "Northstar"}
    return {
        "vendor": field,
        "invoiceNumber": {
            "value": "NS-10482",
            "confidence": 0.9,
            "evidence": "NS-10482",
        },
        "invoiceDate": {"value": None, "confidence": 0, "evidence": ""},
        "dueDate": {"value": None, "confidence": 0, "evidence": ""},
        "lineItems": [],
        "subtotal": 100,
        "tax": 20,
        "total": 120,
        "currency": "GBP",
    }


def test_summary_tool_reuses_read_only_assistant():
    """Ensure the MCP summary returns current invoice facts without payment claims."""
    result = summarize_invoice(_invoice_payload())

    assert result["tool_calls"][0]["tool"] == "get_financial_summary"
    assert result["tool_calls"][0]["result"]["totalInvoiceValue"] == 120
    assert result["tool_calls"][0]["result"]["outstandingAmount"] is None
    assert "not necessarily reviewed" in result["answer"]


def test_review_tool_preserves_human_review_boundary():
    """Ensure MCP review reports supplied flags and never approves payment."""
    result = review_invoice(
        _invoice_payload(),
        ["Subtotal plus tax does not match the invoice total."],
    )

    assert result["tool_calls"][0]["tool"] == "review_invoice"
    assert "Subtotal plus tax" in result["answer"]
    assert "human must review" in result["answer"].lower()
    assert "approve payment" in result["answer"].lower()


def test_duplicate_tool_reports_only_caller_supplied_status():
    """Ensure duplicate checks do not imply access to persisted invoice history."""
    result = check_duplicate_status(True, ["Duplicate from supplied session context."])

    assert result["tool_calls"][0]["tool"] == "check_duplicate"
    assert result["tool_calls"][0]["result"]["potentialDuplicate"] is True
    assert "current session" in result["answer"]


def test_details_tool_returns_validated_invoice_payload():
    """Ensure returned details are validated and marked as caller-provided context."""
    result = get_invoice_details(_invoice_payload())

    assert result["tool_calls"][0]["tool"] == "get_invoice"
    assert result["tool_calls"][0]["result"]["invoice"]["total"] == 120
    assert result["tool_calls"][0]["result"]["source"] == "Current browser session"


def test_mcp_rejects_malformed_invoice_payload():
    """Reject invalid invoice data before the assistant can process it."""
    with pytest.raises(ValidationError):
        summarize_invoice({"total": 120})


@pytest.mark.anyio
async def test_stdio_server_advertises_read_only_tools():
    """Verify an MCP client can initialize and discover the local tool set."""
    parameters = StdioServerParameters(
        command=sys.executable,
        args=["-m", "backend.app.mcp_server"],
    )

    async with stdio_client(parameters) as (read_stream, write_stream):
        async with ClientSession(read_stream, write_stream) as session:
            await session.initialize()
            result = await session.list_tools()
            tool_result = await session.call_tool(
                "summarize_invoice",
                {"invoice": _invoice_payload()},
            )

    assert {tool.name for tool in result.tools} == {
        "check_duplicate_status",
        "get_invoice_details",
        "review_invoice",
        "summarize_invoice",
    }
    assert not tool_result.isError
