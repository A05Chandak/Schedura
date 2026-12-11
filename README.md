# Schedura AI

Schedura AI extends the existing React, Express, and MySQL scheduler with a FastAPI/LangGraph copilot. Express remains the authoritative security and mutation boundary; the model can extract intent and answer grounded policy questions, but it cannot select an identity, execute SQL, or bypass approval.

## Verified features

- Gemini structured intent extraction with explicit `gemini` versus `deterministic_fallback` metadata
- typed handling for invalid credentials, rate limits, timeouts, provider failures, and malformed model output
- LangGraph Supervisor, Scheduling, Validation, and Policy agents
- authenticated Express tools for bookings, availability, proposals, execution, and activity records
- approval-gated create, cancel, and reschedule operations
- proposal expiry, idempotent duplicate approval, transaction revalidation, and per-user MySQL advisory locks
- persistent conversations, workflows, execution logs, proposals, notifications, and policy vectors
- grounded scheduling-policy answers with source citations
- Agent Activity UI backed by `agent_workflows` and `agent_execution_logs`
- 36-scenario deterministic evaluation runner plus a separately gated live-Gemini runner
- Docker/Render-ready FastAPI service with persistent policy storage

Existing event-type CRUD, availability, booking, cancellation, rescheduling, and public API contracts remain in place.

## Screenshots

![Schedura AI Copilot](docs/schedura-ai-copilot.png)

![Agent Activity backed by persisted workflow records](docs/schedura-agent-activity.png)

These screenshots were captured from the local application connected to the local MySQL database on December 11, 2026.

## Architecture

```mermaid
flowchart LR
    U[React Copilot / Activity] --> F[FastAPI]
    F --> S[LangGraph Supervisor]
    S --> A[Scheduling + Validation]
    S --> P[Policy Agent]
    P --> V[(SQLite policy vectors)]
    A -->|shared service token| E[Express authoritative tools]
    F -->|activity reads| E
    E --> M[(MySQL)]
    U -->|approve / reject| F
    F --> E
    E -->|lock + revalidate + transaction| M
```

The LLM is limited to schema-validated intent extraction and grounded response generation. Express/MySQL enforce identity, ownership, availability, conflicts, expiry, idempotency, and mutations. More detail is in [docs/architecture.md](docs/architecture.md).

## Technology

- React 18, Vite, React Router, Axios
- Node.js, Express, MySQL, Day.js
- Python 3.12, FastAPI, Pydantic, LangGraph, Google Gen AI SDK
- persistent SQLite vector index using deterministic 384-dimensional token/bigram embeddings
- Node test runner, Pytest, pytest-asyncio

The repository is not Next.js. Its existing application still models one implicit workspace owner (`user_id = 1`); see [Limitations](#limitations).

## Local setup

Install JavaScript dependencies and either initialize a new database or migrate an existing one:

```bash
npm install
npm run db:init
# Existing database instead:
npm run db:migrate
```

Generate a long random `AI_SERVICE_TOKEN` and set exactly the same value in `server/.env` and `ai-service/.env`. Copy values from the supplied `.env.example` files. Minimum AI configuration:

```env
CLIENT_URL=http://localhost:5173
SCHEDURA_API_URL=http://localhost:4000/api
AI_SERVICE_TOKEN=replace_with_the_same_long_random_server_secret
GEMINI_API_KEY=your_server_side_key
GEMINI_MODEL=gemini-3.8-flash
GEMINI_TIMEOUT_SECONDS=20
POLICY_DB_PATH=data/policy_vectors.db
POLICY_DOCUMENTS_DIR=policy_docs
POLICY_TOP_K=4
```

`GEMINI_API_KEY` and `AI_SERVICE_TOKEN` are server-only. Never put either in a `VITE_` variable or commit an `.env` file. `gemini-3.8-flash` is the currently configured stable model; verify availability for the target account using Google's [Gemini model documentation](https://ai.google.dev/gemini-api/docs/models).

Create the Python environment:

```powershell
py -3.12 -m venv ai-service/.venv
ai-service\.venv\Scripts\python.exe -m pip install -r ai-service\requirements.txt
Set-Location ai-service
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000
```

From another terminal at the repository root:

```bash
npm run dev
```

Local URLs:

- UI: `http://localhost:5173`
- Node health: `http://localhost:4000/api/health`
- FastAPI health: `http://localhost:8000/health`
- Copilot: `http://localhost:5173/ai-copilot`
- Agent Activity: `http://localhost:5173/agent-activity`

Use `GET /api/copilot/llm/status` for configuration status and `POST /api/copilot/llm/verify` to perform a real credential/model call. The structured-output approach follows Google's [Gemini API guidance](https://ai.google.dev/gemini-api/docs/get-started).

## Tests and evaluation

```powershell
npm test
$env:RUN_DB_INTEGRATION='1'; npm run test:integration
npm run build
Set-Location ai-service
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m evaluations.run
.\.venv\Scripts\python.exe -m evaluations.run --live
```

The MySQL integration suite uses uniquely tagged records and removes its test data. Point it only at an expendable local/test database.

### Latest measured results

Run on December 11, 2026 in the local workspace:

| Check | Actual result |
|---|---:|
| Python unit/workflow/RAG tests | 17 passed |
| Node tests | 2 passed, 1 integration suite skipped by default |
| Opt-in MySQL integration scenarios | 9 passed |
| Vite production build | passed, 109 modules transformed |
| Deterministic evaluation scenarios | 36/36 passed |
| Intent classification accuracy | 100% |
| Tool selection accuracy | 100% |
| Structured-output validity | 100% |
| Task completion rate | 100% |
| Conflict prevention rate | 100% |
| Approval compliance rate | 100% |
| Average deterministic execution latency | 2.886 ms |

These are deterministic local evaluation metrics, not live-model quality claims. Generated reports are committed at:

- [mocked evaluation JSON](ai-service/evaluations/reports/mocked-evaluation.json)
- [mocked evaluation Markdown](ai-service/evaluations/reports/mocked-evaluation.md)
- [live evaluation status JSON](ai-service/evaluations/reports/live-evaluation.json)

The live Gemini evaluation was skipped because `GEMINI_API_KEY` was not configured. Its report contains zero scenarios and no fabricated metrics.

## Policy retrieval

Six sample policy documents cover cancellations, rescheduling, booking rules and duration, operating hours, conflict handling, permissions, and notifications. Startup chunks and indexes these documents in the persistent SQLite store. Retrieved text is treated as untrusted evidence, citations are validated against retrieved chunks, and deterministic Express rules still decide whether a booking mutation is legal.

## Deployment

The existing frontend and Node service can continue on Vercel/Render. Deploy `ai-service/` as a separate Render Docker service. [render-ai.yaml](render-ai.yaml) supplies the service definition, health check, secret prompts, and a `/var/data` persistent disk for `policy_vectors.db`.

Required production values:

```env
CLIENT_URL=https://your-frontend.example
SCHEDURA_API_URL=https://your-node-service.example/api
AI_SERVICE_TOKEN=the_same_secret_configured_on_the_node_service
GEMINI_API_KEY=your_server_side_key
GEMINI_MODEL=gemini-3.8-flash
POLICY_DB_PATH=/var/data/policy_vectors.db
POLICY_DOCUMENTS_DIR=policy_docs
```

Set `VITE_AI_API_URL` on the frontend to the FastAPI public `/api` URL. Render filesystems are otherwise ephemeral, so the vector DB must remain under the mounted path; see Render's [persistent disk documentation](https://render.com/docs/disks). MySQL remains the durable store for workflows, proposals, and logs.

Deployment has been prepared but was not performed or verified from this workspace. Full instructions are in [DEPLOYMENT.md](DEPLOYMENT.md).

## Security decisions

- No frontend or LLM-supplied user ID is trusted; Express binds tools and proposals to its resolved identity.
- Internal tool routes require a timing-safe shared-token check.
- SQL is parameterized and no SQL tool is exposed to the model.
- Mutations require a persisted proposal and explicit approval.
- Approval reloads the proposal with `FOR UPDATE`, obtains a per-user advisory lock, and revalidates current state.
- Logs redact token, secret, password, and authorization fields.
- Rejection and expiry never mutate bookings.

## Limitations

- The legacy app has no login/session layer and assumes one workspace owner. Arbitrary IDs are ignored, but true production multi-user authentication must be added before public multi-tenant use.
- Gemini live inference and live evaluation require a valid key and were not run here.
- The local hash embedding is lightweight and reproducible, but less semantically capable than a hosted embedding model.
- The SQLite policy store constrains a disk-backed Render service to one instance; use a shared vector service before horizontal scaling.
- LangGraph requests are short-lived. Durable approval is implemented at the authoritative persisted-proposal boundary, not with a cross-restart graph checkpointer.
- The AI path has host-wide conflict locking; the legacy public booking path has not been upgraded to use the same advisory lock.
- Deployment access was not available, so no production deployment success is claimed.

## Resume-ready verified bullets

- Built an approval-gated scheduling copilot with FastAPI, LangGraph, Gemini structured output, Express tool boundaries, and transactional MySQL execution.
- Implemented idempotent create/cancel/reschedule proposals with expiry, ownership revalidation, advisory locks, and concurrent-conflict prevention verified by nine database integration scenarios.
- Added persistent policy retrieval with chunking, vector search, grounded answers, and validated source citations while retaining deterministic booking enforcement.
- Created a 36-scenario evaluation harness reporting classification, tool selection, completion, conflict prevention, approval compliance, and latency without fabricating live-model results.
- Delivered a database-backed Agent Activity dashboard and Docker/Render deployment configuration with persistent policy-vector storage.
