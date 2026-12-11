from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from app.agents.supervisor import Supervisor
from app.config import settings
from app.models import ApprovalResponse, ChatRequest, ChatResponse
from app.agents.policy import PolicyAgent
from app.rag.ingestion import ingest_directory
from app.rag.store import PersistentPolicyStore
from app.tools.backend import BackendToolError, ScheduraBackend
from app.workflows.graph import build_graph


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.backend = ScheduraBackend(
        settings.schedura_api_url, settings.service_token, settings.tool_timeout_seconds
    )
    app.state.supervisor = Supervisor(
        settings.gemini_api_key, settings.gemini_model, settings.gemini_timeout_seconds
    )
    app.state.policy_store = PersistentPolicyStore(settings.policy_db_path)
    app.state.policy_ingestion = ingest_directory(
        app.state.policy_store, settings.policy_documents_dir
    )
    app.state.policy_agent = PolicyAgent(
        app.state.policy_store,
        settings.gemini_api_key,
        settings.gemini_model,
        settings.policy_top_k,
    )
    yield
    await app.state.backend.close()


app = FastAPI(title="Schedura AI", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.client_url],
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
)


@app.get("/health")
async def health() -> dict[str, Any]:
    backend_error: dict[str, Any] | None = None
    try:
        await app.state.backend.get_context()
        backend = "connected"
    except BackendToolError as exc:
        backend = "disconnected"
        backend_error = {
            "type": "backend_tool_error",
            "statusCode": exc.status_code,
            "message": str(exc),
        }
    except Exception as exc:
        backend = "disconnected"
        backend_error = {"type": type(exc).__name__}
    return {
        "status": "ok" if backend == "connected" else "degraded",
        "backend": backend,
        "backendError": backend_error,
        "serviceAuthConfigured": bool(settings.service_token),
        "geminiConfigured": bool(settings.gemini_api_key),
        "geminiModel": settings.gemini_model,
        "llmMode": "gemini" if settings.gemini_api_key else "deterministic_fallback",
        "policyDocuments": len(app.state.policy_ingestion),
    }


@app.get("/api/copilot/llm/status")
async def llm_status() -> dict[str, Any]:
    return {
        "configured": bool(settings.gemini_api_key),
        "model": settings.gemini_model,
        "mode": "gemini" if settings.gemini_api_key else "deterministic_fallback",
        "credentialSource": "server_environment" if settings.gemini_api_key else None,
    }


@app.post("/api/copilot/llm/verify")
async def verify_llm() -> dict[str, Any]:
    result = await app.state.supervisor.extract_with_metadata(
        "Show my upcoming bookings", {"eventTypes": []}, "Asia/Kolkata"
    )
    return {
        "verified": result.mode == "gemini",
        "intent": result.extraction.intent,
        **result.metadata(),
    }


@app.post("/api/copilot/chat", response_model=ChatResponse)
async def chat(request: ChatRequest) -> ChatResponse:
    backend: ScheduraBackend = app.state.backend
    try:
        context = await backend.get_context()
        record = await backend.create_workflow(request.message, request.conversation_id)
        graph = build_graph(backend, app.state.supervisor, app.state.policy_agent)
        state = await graph.ainvoke(
            {
                "workflow_id": record["workflowId"],
                "conversation_id": record["conversationId"],
                "user_request": request.message,
                "timezone": request.timezone,
                "context": context,
                "events": [],
                "errors": [],
                "step_count": 0,
                "status": "running",
            },
            config={"recursion_limit": settings.max_workflow_steps},
        )
        events_for_log = [
            {
                "agentName": event["agentName"],
                "eventType": "agent_completed",
                "status": event["status"],
                "toolName": event.get("toolName"),
                "durationMs": event.get("durationMs"),
            }
            for event in state.get("events", [])
        ]
        await backend.update_workflow(
            record["workflowId"],
            {
                "intent": state.get("intent"),
                "currentAgent": state.get("current_agent"),
                "status": state.get("status"),
                "approvalStatus": "pending" if state.get("status") == "waiting_approval" else "not_required",
                "proposedAction": state.get("proposed_action"),
                "finalResponse": state.get("response"),
                "events": events_for_log,
            },
        )
        response_data = {
            "bookings": state.get("bookings", []),
            "availableSlots": state.get("available_slots", [])[:8],
            "validationResults": state.get("validation_results", []),
            "policyCitations": state.get("policy_documents", []),
        }
        return ChatResponse(
            workflow_id=record["workflowId"],
            conversation_id=record["conversationId"],
            status=state.get("status", "completed"),
            intent=state.get("intent", "unknown"),
            message=state.get("response", "I could not complete that request."),
            events=state.get("events", []),
            proposal=state.get("proposal"),
            data=response_data,
            llm=state.get("llm_metadata", {}),
        )
    except BackendToolError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    except Exception as exc:
        workflow_id = locals().get("record", {}).get("workflowId")
        if workflow_id:
            try:
                await backend.update_workflow(
                    workflow_id,
                    {"status": "failed", "currentAgent": "error_handler", "finalResponse": "The workflow failed safely without changing booking data."},
                )
            except Exception:
                pass
        raise HTTPException(status_code=500, detail="The AI workflow failed safely. No booking data was changed.") from exc


@app.post("/api/copilot/proposals/{proposal_id}/approve", response_model=ApprovalResponse)
async def approve(proposal_id: str) -> ApprovalResponse:
    try:
        response = await app.state.backend.approve_proposal(proposal_id)
        result = response.get("result")
        return ApprovalResponse(
            proposal_id=proposal_id,
            status=response["status"],
            message="The approved scheduling change was completed successfully.",
            result=result,
        )
    except BackendToolError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@app.post("/api/copilot/proposals/{proposal_id}/reject", response_model=ApprovalResponse)
async def reject(proposal_id: str) -> ApprovalResponse:
    try:
        response = await app.state.backend.reject_proposal(proposal_id)
        return ApprovalResponse(
            proposal_id=proposal_id,
            status=response["status"],
            message=response["message"],
        )
    except BackendToolError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@app.get("/api/activity")
async def activity(limit: int = 50) -> list[dict[str, Any]]:
    try:
        return await app.state.backend.list_activity(min(max(limit, 1), 100))
    except BackendToolError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc


@app.get("/api/activity/{workflow_id}")
async def activity_detail(workflow_id: str) -> dict[str, Any]:
    try:
        return await app.state.backend.get_activity(workflow_id)
    except BackendToolError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
