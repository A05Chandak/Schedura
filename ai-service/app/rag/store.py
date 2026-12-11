from dataclasses import dataclass
from datetime import datetime, timezone
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3

from app.rag.embeddings import HashEmbedding, cosine_similarity


@dataclass
class RetrievedChunk:
    document_id: str
    title: str
    source: str
    chunk_index: int
    text: str
    score: float

    def citation(self) -> dict:
        return {
            "documentId": self.document_id,
            "title": self.title,
            "source": self.source,
            "chunk": self.chunk_index,
            "score": round(self.score, 4),
        }


def chunk_document(text: str, max_chars: int = 800, overlap_chars: int = 120) -> list[str]:
    paragraphs = [item.strip() for item in text.replace("\r\n", "\n").split("\n\n") if item.strip()]
    chunks: list[str] = []
    current = ""
    for paragraph in paragraphs:
        if current and len(current) + len(paragraph) + 2 > max_chars:
            chunks.append(current)
            overlap = current[-overlap_chars:] if overlap_chars else ""
            current = f"{overlap}\n\n{paragraph}".strip()
        else:
            current = f"{current}\n\n{paragraph}".strip()
    if current:
        chunks.append(current)
    return chunks


class PersistentPolicyStore:
    def __init__(self, database_path: str | Path, embedding: HashEmbedding | None = None):
        self.database_path = Path(database_path)
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        self.embedding = embedding or HashEmbedding()
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database_path)
        connection.row_factory = sqlite3.Row
        return connection

    def _initialize(self) -> None:
        with closing(self._connect()) as connection:
            connection.executescript("""
                CREATE TABLE IF NOT EXISTS policy_documents (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    source TEXT NOT NULL UNIQUE,
                    checksum TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS policy_chunks (
                    id TEXT PRIMARY KEY,
                    document_id TEXT NOT NULL,
                    chunk_index INTEGER NOT NULL,
                    text TEXT NOT NULL,
                    embedding TEXT NOT NULL,
                    FOREIGN KEY (document_id) REFERENCES policy_documents(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_policy_chunks_document ON policy_chunks(document_id);
            """)

    def ingest(self, title: str, source: str, text: str) -> dict:
        checksum = hashlib.sha256(text.encode("utf-8")).hexdigest()
        document_id = hashlib.sha256(source.encode("utf-8")).hexdigest()[:24]
        chunks = chunk_document(text)
        with closing(self._connect()) as connection:
            existing = connection.execute(
                "SELECT checksum FROM policy_documents WHERE source = ?", (source,)
            ).fetchone()
            if existing and existing["checksum"] == checksum:
                count = connection.execute(
                    "SELECT COUNT(*) AS count FROM policy_chunks WHERE document_id = ?", (document_id,)
                ).fetchone()["count"]
                return {"documentId": document_id, "chunks": count, "changed": False}
            connection.execute("PRAGMA foreign_keys = ON")
            connection.execute("DELETE FROM policy_chunks WHERE document_id = ?", (document_id,))
            connection.execute(
                """INSERT INTO policy_documents (id, title, source, checksum, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(source) DO UPDATE SET title=excluded.title, checksum=excluded.checksum,
                updated_at=excluded.updated_at""",
                (document_id, title, source, checksum, datetime.now(timezone.utc).isoformat()),
            )
            for index, chunk in enumerate(chunks):
                chunk_id = f"{document_id}:{index}"
                connection.execute(
                    "INSERT INTO policy_chunks (id, document_id, chunk_index, text, embedding) VALUES (?, ?, ?, ?, ?)",
                    (chunk_id, document_id, index, chunk, json.dumps(self.embedding.embed(chunk))),
                )
            connection.commit()
        return {"documentId": document_id, "chunks": len(chunks), "changed": True}

    def search(self, query: str, top_k: int = 4, minimum_score: float = 0.05) -> list[RetrievedChunk]:
        query_embedding = self.embedding.embed(query)
        with closing(self._connect()) as connection:
            rows = connection.execute("""
                SELECT policy_chunks.document_id, policy_documents.title, policy_documents.source,
                       policy_chunks.chunk_index, policy_chunks.text, policy_chunks.embedding
                FROM policy_chunks
                INNER JOIN policy_documents ON policy_documents.id = policy_chunks.document_id
            """).fetchall()
        ranked = []
        for row in rows:
            score = cosine_similarity(query_embedding, json.loads(row["embedding"]))
            if score >= minimum_score:
                ranked.append(RetrievedChunk(
                    document_id=row["document_id"],
                    title=row["title"],
                    source=row["source"],
                    chunk_index=row["chunk_index"],
                    text=row["text"],
                    score=score,
                ))
        return sorted(ranked, key=lambda item: item.score, reverse=True)[:top_k]
