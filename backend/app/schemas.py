"""Pydantic contracts shared by the FastAPI routes and their service layer."""

from typing import Literal

from pydantic import BaseModel, Field, field_validator


class ExtractedField(BaseModel):
    """Represent one extracted value alongside its confidence and source evidence."""

    value: str | None = None
    confidence: float = Field(ge=0, le=1)
    evidence: str = ""


class LineItem(BaseModel):
    """Represent an invoice row; amounts may be absent until human review."""

    description: str
    quantity: float | None = None
    unitPrice: float | None = None
    amount: float | None = None


class InvoiceExtraction(BaseModel):
    """Normalized invoice payload returned by extraction and consumed by the UI."""

    vendor: ExtractedField
    invoiceNumber: ExtractedField
    invoiceDate: ExtractedField
    dueDate: ExtractedField
    lineItems: list[LineItem] = Field(default_factory=list)
    subtotal: float | None = None
    tax: float | None = None
    total: float | None = None
    currency: str | None = None


class AssistantContext(BaseModel):
    """Limit investigation tools to invoice facts supplied for this browser session."""

    invoice: InvoiceExtraction | None = None
    flags: list[str] = Field(default_factory=list)
    duplicate: bool | None = None


class AssistantChatRequest(BaseModel):
    """Validate a question and its bounded, session-local conversation history."""

    message: str = Field(min_length=1, max_length=2000)
    context: AssistantContext
    history: list[str] = Field(default_factory=list, max_length=20)


class AssistantToolCall(BaseModel):
    """Record a read-only tool's selected name, input and evidence result."""

    tool: str
    arguments: dict[str, str | int | float | bool]
    result: dict[str, object]


class AssistantChatResponse(BaseModel):
    """Return a user-facing answer with traceable tool citations."""

    answer: str
    citations: list[str]
    tool_calls: list[AssistantToolCall]


class DocumentQuestion(BaseModel):
    """Carry one document-search question and the current document's extracted text."""

    question: str = Field(min_length=1, max_length=2000)
    text: str = Field(min_length=20, max_length=30_000)
    filename: str = Field(min_length=1, max_length=255)
    provider: Literal["local", "gemini"] = "local"

    @field_validator("question", "text", "filename")
    @classmethod
    def reject_blank(cls, value: str) -> str:
        """Reject whitespace-only strings that pass minimum-length validation."""
        if not value.strip():
            raise ValueError("Must not be blank.")
        return value


class DocumentSource(BaseModel):
    """Identify a retrieved excerpt so the user can inspect the answer's evidence."""

    label: str
    excerpt: str


class DocumentAnswer(BaseModel):
    """Return the generated answer together with retrieval evidence and workflow trace."""

    answer: str
    sources: list[DocumentSource]
    trace: list[str] = Field(default_factory=list)
