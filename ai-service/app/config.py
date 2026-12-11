from dataclasses import dataclass
import os
from dotenv import load_dotenv


load_dotenv()


def schedura_api_url() -> str:
    explicit_url = os.getenv("SCHEDURA_API_URL")
    if explicit_url:
        return explicit_url.rstrip("/")
    private_host = os.getenv("SCHEDURA_API_HOST")
    if private_host:
        private_port = os.getenv("SCHEDURA_API_PORT", "10000")
        return f"http://{private_host}:{private_port}/api"
    return "http://localhost:4000/api"


@dataclass(frozen=True)
class Settings:
    client_url: str = os.getenv("CLIENT_URL", "http://localhost:5173")
    schedura_api_url: str = schedura_api_url()
    service_token: str = os.getenv("AI_SERVICE_TOKEN", "")
    gemini_api_key: str = os.getenv("GEMINI_API_KEY", "")
    gemini_model: str = os.getenv("GEMINI_MODEL", "gemini-3.8-flash")
    gemini_timeout_seconds: float = float(os.getenv("GEMINI_TIMEOUT_SECONDS", "20"))
    tool_timeout_seconds: float = float(os.getenv("TOOL_TIMEOUT_SECONDS", "10"))
    max_workflow_steps: int = int(os.getenv("MAX_WORKFLOW_STEPS", "8"))
    policy_db_path: str = os.getenv("POLICY_DB_PATH", "data/policy_vectors.db")
    policy_documents_dir: str = os.getenv("POLICY_DOCUMENTS_DIR", "policy_docs")
    policy_top_k: int = int(os.getenv("POLICY_TOP_K", "4"))


settings = Settings()
