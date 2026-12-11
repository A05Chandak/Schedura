from pathlib import Path
import uuid

from app.agents.policy import PolicyAgent
from app.rag.store import PersistentPolicyStore, chunk_document


def test_policy_documents_are_chunked():
    text = "First policy paragraph. " * 20 + "\n\n" + "Second policy paragraph. " * 20
    chunks = chunk_document(text, max_chars=300, overlap_chars=40)
    assert len(chunks) >= 2
    assert all(chunk.strip() for chunk in chunks)


def _database_path() -> Path:
    return Path(__file__).parent / f"policy-{uuid.uuid4().hex}.db"


def test_persistent_vector_retrieval_returns_source_citation():
    database = _database_path()
    try:
        store = PersistentPolicyStore(database)
        store.ingest(
            "Cancellation policy",
            "cancellation.md",
            "Bookings may be cancelled at least 24 hours before the scheduled start time.",
        )
        results = store.search("How many hours before a booking can I cancel?")
        assert results
        assert results[0].source == "cancellation.md"
        assert results[0].score > 0
    finally:
        database.unlink(missing_ok=True)


async def test_policy_agent_returns_grounded_deterministic_answer():
    database = _database_path()
    try:
        store = PersistentPolicyStore(database)
        store.ingest(
            "Permissions policy",
            "permissions.md",
            "Only the authenticated workspace owner may modify a booking.",
        )
        result = await PolicyAgent(store, "", "gemini-3.8-flash").answer(
            "Who may modify a booking?"
        )
        assert result["mode"] == "deterministic_grounded"
        assert "authenticated workspace owner" in result["answer"]
        assert result["citations"][0]["source"] == "permissions.md"
    finally:
        database.unlink(missing_ok=True)


async def test_policy_agent_reports_insufficient_evidence():
    database = _database_path()
    try:
        store = PersistentPolicyStore(database)
        result = await PolicyAgent(store, "", "gemini-3.8-flash").answer(
            "What is the dress code?"
        )
        assert result["mode"] == "insufficient_evidence"
        assert result["citations"] == []
    finally:
        database.unlink(missing_ok=True)
