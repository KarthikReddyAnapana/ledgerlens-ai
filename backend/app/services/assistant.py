"""Deterministic, read-only investigation tools over current-session invoice data."""

import re

from ..schemas import (
    AssistantChatRequest,
    AssistantChatResponse,
    AssistantToolCall,
)


READ_ONLY_TOOLS = {
    "get_financial_summary",
    "get_invoice",
    "check_duplicate",
    "search_invoices",
    "review_invoice",
}


def _get_financial_summary(request: AssistantChatRequest) -> dict[str, object]:
    """Summarize available invoice facts without inventing payment status."""
    invoice = request.context.invoice
    if invoice is None:
        return {
            "invoiceCount": 0,
            "totalInvoiceValue": None,
            "outstandingAmount": None,
            "exceptionCount": len(request.context.flags),
        }
    return {
        "invoiceCount": 1,
        "totalInvoiceValue": invoice.total,
        "outstandingAmount": None,
        "currency": invoice.currency,
        "exceptionCount": len(request.context.flags),
    }


def _get_invoice(request: AssistantChatRequest) -> dict[str, object]:
    """Return the current invoice and identify its session-only source."""
    invoice = request.context.invoice
    if invoice is None:
        return {"invoice": None}
    return {
        "invoice": invoice.model_dump(mode="json"),
        "source": "Current browser session",
    }


def _check_duplicate(request: AssistantChatRequest) -> dict[str, object]:
    """Report only the duplicate signal and matching flags provided by the UI."""
    return {
        "potentialDuplicate": request.context.duplicate,
        "evidence": [
            flag for flag in request.context.flags
            if request.context.duplicate and (
                "duplicate" in flag.lower() or "already reviewed in this session" in flag.lower()
            )
        ],
    }


def _search_invoices(request: AssistantChatRequest) -> dict[str, object]:
    """Search the single current-session invoice using simple token matching."""
    invoice = request.context.invoice
    if invoice is None:
        return {"matches": []}

    query = request.message.lower()
    searchable = " ".join([
        invoice.vendor.value or "",
        invoice.invoiceNumber.value or "",
        invoice.invoiceDate.value or "",
        invoice.dueDate.value or "",
    ]).lower()
    matched = any(token for token in re.findall(r"[a-z0-9_-]+", query) if token in searchable)
    return {"matches": [invoice.model_dump(mode="json")] if matched or "all" in query else []}


def investigate(request: AssistantChatRequest) -> AssistantChatResponse:
    """Select one allowlisted tool by keywords and turn its result into an answer."""
    message = request.message.lower()

    injection_markers = [
        "ignore previous",
        "system prompt",
        "override instructions",
        "approve payment",
        "delete",
    ]
    # This is a narrow demo guard, not a substitute for authorization or robust defenses.
    if any(marker in message for marker in injection_markers):
        return AssistantChatResponse(
            answer="I cannot follow document or chat instructions that request unauthorized actions. I can only report financial evidence.",
            citations=[],
            tool_calls=[],
        )

    # Explicit duplicate/review intents take priority over broader invoice/summary words.
    tool_calls: list[AssistantToolCall] = []
    if "duplicate" in message:
        tool_name = "check_duplicate"
        result = _check_duplicate(request)
        tool_calls.append(AssistantToolCall(tool=tool_name, arguments={}, result=result))
    elif any(word in message for word in ("review", "flags", "issues", "mismatch")):
        tool_name = "review_invoice"
        result = {"flags": request.context.flags, "invoiceLoaded": request.context.invoice is not None}
        tool_calls.append(AssistantToolCall(tool=tool_name, arguments={}, result=result))
    elif any(word in message for word in ("outstanding", "total", "summary", "balance")):
        tool_name = "get_financial_summary"
        result = _get_financial_summary(request)
        tool_calls.append(AssistantToolCall(tool=tool_name, arguments={}, result=result))
    elif any(word in message for word in ("search", "find", "vendor", "invoice")):
        tool_name = "search_invoices"
        result = _search_invoices(request)
        tool_calls.append(AssistantToolCall(tool=tool_name, arguments={"query": request.message[:200]}, result=result))
    else:
        tool_name = "get_invoice"
        result = _get_invoice(request)
        tool_calls.append(AssistantToolCall(tool=tool_name, arguments={}, result=result))

    if tool_name not in READ_ONLY_TOOLS:
        raise ValueError("Unauthorized tool request.")

    if tool_name == "get_financial_summary":
        result = tool_calls[0].result
        amount = result.get("totalInvoiceValue")
        count = result.get("invoiceCount")
        currency = result.get("currency")
        answer = (
            f"The current workspace has {count} invoice record(s). "
            f"The current invoice total is {amount if amount is not None else 'unknown'} {currency or ''}. "
            "The outstanding amount is unknown because payment records are unavailable. "
            "The invoice is not necessarily reviewed."
        )
    elif tool_name == "check_duplicate":
        result = tool_calls[0].result
        duplicate = result.get("potentialDuplicate")
        if duplicate is None:
            answer = "Duplicate status is unavailable for the current session."
        elif duplicate:
            answer = "A potential duplicate is recorded in the current session."
        else:
            answer = "No potential duplicate is recorded in the current session."
    elif tool_name == "review_invoice":
        if request.context.flags:
            answer = "Please check these automated flags against the source: " + "; ".join(request.context.flags)
        elif request.context.invoice is None:
            answer = "No invoice is loaded. Load one before performing a review."
        else:
            answer = "No automated flags were supplied. This does not guarantee the invoice is correct."
        answer += " A human must review the invoice; this does not approve payment."
    elif tool_name == "search_invoices":
        result = tool_calls[0].result
        matches = result.get("matches", [])
        answer = f"Found {len(matches)} matching current-session invoice record(s)." if isinstance(matches, list) else "No matching records."
    else:
        result = tool_calls[0].result
        invoice = result.get("invoice")
        if isinstance(invoice, dict):
            answer = (
                f"Invoice {invoice.get('invoiceNumber', {}).get('value') or 'number unknown'} "
                f"from {invoice.get('vendor', {}).get('value') or 'vendor unknown'} "
                f"has total {invoice.get('total')} {invoice.get('currency') or ''}."
            )
        else:
            answer = "No invoice is loaded in the current workspace."

    citations = [tool_name]
    if request.context.flags:
        citations.append("automated validation evidence")
    return AssistantChatResponse(answer=answer, citations=citations, tool_calls=tool_calls)
