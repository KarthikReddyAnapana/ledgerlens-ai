"""RAG service tests with fake embeddings/models so tests never call external AI."""

from langchain_core.messages import AIMessage
import httpx

from backend.app.services import rag
from backend.tests.test_api import client


class FakeEmbeddings:
    """Provide deterministic vectors to test retrieval wiring and source handling."""

    def __init__(self, **kwargs):
        pass

    def embed_documents(self, texts):
        return [[1.0, 0.0] if "Northstar" in text else [0.0, 1.0] for text in texts]

    def embed_query(self, query):
        return [1.0, 0.0]


class FakeModel:
    """Return a stable answer and assert that retrieved evidence reaches generation."""

    def __init__(self, **kwargs):
        pass

    def invoke(self, messages):
        assert "Northstar" in messages[1].content
        return AIMessage(content="The supplier is Northstar [1].")


def test_document_question_uses_local_retrieval_and_returns_excerpts(monkeypatch):
    monkeypatch.setattr(rag, "OllamaEmbeddings", FakeEmbeddings)
    monkeypatch.setattr(rag, "ChatOllama", FakeModel)
    response = client.post("/api/v1/assistant/document", json={
        "question": "Who is the supplier?",
        "text": "Supplier: Northstar\nInvoice number: TEST-1001\nTotal: 42 GBP",
        "filename": "synthetic.pdf",
    })
    assert response.status_code == 200
    assert response.json()["answer"] == "The supplier is Northstar [1]."
    assert "Northstar" in response.json()["sources"][0]["excerpt"]
    assert response.json()["sources"][0]["label"] == "synthetic.pdf - excerpt 1"


def test_document_question_reports_missing_local_model(monkeypatch):
    class UnavailableEmbeddings(FakeEmbeddings):
        def embed_documents(self, texts):
            raise ConnectionError("unavailable")

    monkeypatch.setattr(rag, "OllamaEmbeddings", UnavailableEmbeddings)
    response = client.post("/api/v1/assistant/document", json={
        "question": "Who is the supplier?",
        "text": "Supplier: Northstar\nInvoice number: TEST-1001",
        "filename": "synthetic.pdf",
    })
    assert response.status_code == 503
    assert "Local Ollama" in response.json()["detail"]


def test_document_question_rejects_empty_text():
    response = client.post("/api/v1/assistant/document", json={
        "question": "Who is the supplier?",
        "text": " " * 25,
        "filename": "synthetic.pdf",
    })
    assert response.status_code == 422


def test_hosted_rag_requires_explicit_server_opt_in(monkeypatch):
    monkeypatch.delenv("GEMINI_RAG_ENABLED", raising=False)
    response = client.post("/api/v1/assistant/document", json={
        "question": "Who is the supplier?",
        "text": "Supplier: Northstar. Invoice total: 42 GBP.",
        "filename": "synthetic.txt",
        "provider": "gemini",
    })
    assert response.status_code == 503
    assert "not enabled" in response.json()["detail"].lower()


def test_hosted_rag_uses_retrieved_sources(monkeypatch):
    monkeypatch.setenv("GEMINI_RAG_ENABLED", "true")
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setattr(rag, "GeminiEmbeddings", FakeEmbeddings)
    monkeypatch.setattr(rag, "GeminiChat", FakeModel)
    response = client.post("/api/v1/assistant/document", json={
        "question": "Who is the supplier?",
        "text": "Supplier: Northstar. Invoice total: 42 GBP.",
        "filename": "synthetic.txt",
        "provider": "gemini",
    })
    assert response.status_code == 200
    assert "Northstar" in response.json()["answer"]
    assert "Northstar" in response.json()["sources"][0]["excerpt"]
    assert any("gemini" in step for step in response.json()["trace"])


def test_gemini_adapters_send_expected_requests(monkeypatch):
    requests = []

    def fake_post(url, **kwargs):
        requests.append((url, kwargs))
        request = httpx.Request("POST", url)
        if url.endswith(":batchEmbedContents"):
            count = len(kwargs["json"]["requests"])
            return httpx.Response(200, json={"embeddings": [{"values": [1.0, 0.0]}] * count}, request=request)
        return httpx.Response(200, json={
            "candidates": [{"content": {"parts": [{"text": "Northstar [1]"}]}}],
        }, request=request)

    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setattr(rag, "enforce_provider_limits", lambda: None)
    monkeypatch.setattr(rag.httpx, "post", fake_post)
    embeddings = rag.GeminiEmbeddings()
    assert embeddings.embed_documents(["Supplier: Northstar"]) == [[1.0, 0.0]]
    assert embeddings.embed_query("Who?") == [1.0, 0.0]
    answer = rag.GeminiChat().invoke([
        rag.SystemMessage(content="Use the excerpts."),
        rag.HumanMessage(content="Supplier: Northstar"),
    ])
    assert answer.content == "Northstar [1]"
    assert requests[0][1]["json"]["requests"][0]["taskType"] == "RETRIEVAL_DOCUMENT"
    assert requests[1][1]["json"]["requests"][0]["taskType"] == "RETRIEVAL_QUERY"
    assert requests[2][1]["json"]["contents"][0]["parts"][0]["text"] == "Supplier: Northstar"


def test_gemini_quota_stops_provider_request(monkeypatch):
    monkeypatch.setenv("GEMINI_RAG_ENABLED", "true")
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")

    def reject_request():
        raise ValueError("Daily AI request limit reached.")

    def fail_if_called(*args, **kwargs):
        raise AssertionError("Provider must not be called after the limit is reached.")

    monkeypatch.setattr(rag, "enforce_provider_limits", reject_request)
    monkeypatch.setattr(rag.httpx, "post", fail_if_called)
    response = client.post("/api/v1/assistant/document", json={
        "question": "Who is the supplier?",
        "text": "Supplier: Northstar. Invoice total: 42 GBP.",
        "filename": "synthetic.txt",
        "provider": "gemini",
    })
    assert response.status_code == 503
    assert "limit" in response.json()["detail"].lower()


def test_gemini_model_not_found_identifies_failing_operation(monkeypatch):
    monkeypatch.setenv("GEMINI_RAG_ENABLED", "true")
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setenv("GEMINI_EMBED_MODEL", "missing-model")
    monkeypatch.setattr(rag, "enforce_provider_limits", lambda: None)
    monkeypatch.setattr(
        rag.httpx, "post",
        lambda url, **kwargs: httpx.Response(404, request=httpx.Request("POST", url)),
    )
    response = client.post("/api/v1/assistant/document", json={
        "question": "Who is the supplier?",
        "text": "Supplier: Northstar. Invoice total: 42 GBP.",
        "filename": "synthetic.txt",
        "provider": "gemini",
    })
    assert response.status_code == 503
    assert "missing-model" in response.json()["detail"]
    assert "batchEmbedContents" in response.json()["detail"]
    assert "test-key" not in response.json()["detail"]
