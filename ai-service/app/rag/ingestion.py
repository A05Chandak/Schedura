from pathlib import Path

from app.rag.store import PersistentPolicyStore


def ingest_directory(store: PersistentPolicyStore, directory: str | Path) -> list[dict]:
    directory_path = Path(directory)
    if not directory_path.exists():
        return []
    results = []
    for path in sorted(directory_path.iterdir()):
        if path.suffix.lower() not in {".md", ".txt"}:
            continue
        text = path.read_text(encoding="utf-8")
        title = path.stem.replace("-", " ").replace("_", " ").title()
        results.append(store.ingest(title=title, source=path.name, text=text))
    return results
