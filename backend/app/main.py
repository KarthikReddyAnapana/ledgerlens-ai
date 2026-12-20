"""FastAPI entry point for invoice extraction and read-only assistant endpoints."""

import os
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .services.extraction import extract_invoice
from .schemas import InvoiceExtraction
from .schemas import AssistantChatRequest, AssistantChatResponse, DocumentAnswer, DocumentQuestion
from .services.assistant import investigate


app = FastAPI(
    title="LedgerLens AI API",
    version="0.1.0",
    description="Production-oriented financial document processing API.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "http://localhost:5173").split(","),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["*"],
)



class ExtractRequest(BaseModel):
    """Validate extracted invoice text size before calling the AI provider."""

    text: str = Field(min_length=20, max_length=30_000)


@app.get("/health")
async def health():
    """Expose a lightweight endpoint for local and hosting health checks."""
    return {"status": "ok", "service": "ledgerlens-ai"}


# Keep the short route as a compatibility alias; the current UI calls the versioned route.
@app.post("/api/extract", response_model=InvoiceExtraction)
@app.post("/api/v1/extract", response_model=InvoiceExtraction)
async def extract(request: ExtractRequest):
    """Extract invoice fields and translate service errors into HTTP statuses."""
    try:
        return await extract_invoice(request.text)
    except ValueError as error:
        message = str(error).lower()
        if "not configured" in message:
            status = 503
        elif "limit" in message or "quota" in message:
            status = 429
        else:
            status = 502
        raise HTTPException(status_code=status, detail=str(error)) from error


@app.post("/api/v1/assistant/chat", response_model=AssistantChatResponse)
async def assistant_chat(request: AssistantChatRequest):
    """Route a workspace question to the deterministic, read-only assistant."""
    return investigate(request)


@app.post("/api/v1/assistant/document", response_model=DocumentAnswer)
def ask_document(request: DocumentQuestion):
    """Run document RAG and return provider/model errors as an API response."""
    from .services.rag import LocalModelUnavailable, answer_document

    try:
        return answer_document(request)
    except LocalModelUnavailable as error:
        raise HTTPException(status_code=503, detail=str(error)) from error

