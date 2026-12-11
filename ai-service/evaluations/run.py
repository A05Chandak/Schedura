import argparse
import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path
from time import perf_counter
from typing import Any
from zoneinfo import ZoneInfo

from app.agents.supervisor import Supervisor
from app.config import settings
from app.models import IntentExtraction
from app.workflows.graph import build_graph


ROOT = Path(__file__).resolve().parent
DATASET_PATH = ROOT / "dataset.json"
REPORT_DIR = ROOT / "reports"
CONTEXT = {
    "user": {"id": 1, "name": "Evaluation Owner", "timezone": "Asia/Kolkata"},
    "eventTypes": [
        {"id": 1, "name": "Intro call", "slug": "intro-call", "durationMinutes": 30}
    ],
}


class EvaluationBackend:
    def __init__(self, scenario: dict[str, Any]):
        self.scenario = scenario
        self.tool_calls: list[str] = []

    def _called(self, name: str) -> None:
        self.tool_calls.append(name)
        if self.scenario.get("backend_error"):
            raise RuntimeError("Simulated backend timeout")

    async def get_user_bookings(self, scope: str = "upcoming") -> list[dict[str, Any]]:
        self._called("get_user_bookings")
        return [{
            "id": 7,
            "eventName": "Intro call",
            "inviteeName": "Evaluation Guest",
            "startAt": "2030-01-07T04:30:00.000Z",
        }]

    async def get_booking_details(self, booking_id: int) -> dict[str, Any]:
        self._called("get_booking_details")
        if self.scenario.get("booking_error"):
            raise RuntimeError("Booking not found")
        return {
            "id": booking_id,
            "eventName": "Intro call",
            "slug": "intro-call",
            "inviteeName": "Evaluation Guest",
            "startAt": "2030-01-07T04:30:00.000Z",
        }
    async def get_available_slots(
        self, slug: str, date: str, exclude_meeting_id: int | None = None
    ) -> dict[str, Any]:
        self._called("get_available_slots")
        if self.scenario.get("slots_available", True) is False:
            return {"slots": []}
        slots = []
        for hour, label in ((10, "10:00 AM"), (11, "11:00 AM"), (14, "2:00 PM")):
            start = datetime.fromisoformat(f"{date}T{hour:02d}:00:00").replace(
                tzinfo=ZoneInfo("Asia/Kolkata")
            )
            slots.append({
                "label": label,
                "startAt": start.isoformat(),
                "endAt": start.replace(minute=30).isoformat(),
            })
        return {"slots": slots}

    async def create_proposal(
        self, workflow_id: str, operation: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        self._called("create_proposal")
        return {
            "id": f"proposal-{self.scenario['id']}",
            "operation": operation,
            "payload": payload,
            "status": "pending",
            "expiresAt": "2030-01-07T10:00:00.000Z",
        }


class EvaluationPolicyAgent:
    def __init__(self, backend: EvaluationBackend):
        self.backend = backend

    async def answer(self, _query: str) -> dict[str, Any]:
        self.backend._called("search_policy")
        return {
            "answer": "Grounded sample policy answer.",
            "citations": [{
                "documentId": "evaluation-policy",
                "title": "Evaluation Policy",
                "source": "evaluation.md",
                "chunk": 0,
                "score": 1.0,
            }],
            "mode": "deterministic_grounded",
        }


def _ratio(numerator: int, denominator: int) -> float | None:
    return round(numerator / denominator, 4) if denominator else None


def _write_reports(kind: str, payload: dict[str, Any]) -> tuple[Path, Path]:
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    json_path = REPORT_DIR / f"{kind}-evaluation.json"
    markdown_path = REPORT_DIR / f"{kind}-evaluation.md"
    json_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    metrics = payload.get("metrics", {})
    lines = [
        f"# {kind.title()} agent evaluation",
        "",
        f"- Generated: {payload['generatedAt']}",
        f"- Evaluation type: `{payload['evaluationType']}`",
        f"- Scenarios: {payload.get('scenarioCount', 0)}",
        f"- Status: `{payload.get('status', 'completed')}`",
        "",
        "## Metrics",
        "",
    ]
    if metrics:
        for name, value in metrics.items():
            lines.append(f"- {name}: `{value}`")
    else:
        lines.append("No metrics were produced.")
    if payload.get("reason"):
        lines.extend(["", "## Reason", "", payload["reason"]])
    lines.extend(["", "## Scenario results", ""])
    for result in payload.get("results", []):
        mark = "PASS" if result.get("passed") else "FAIL"
        lines.append(
            f"- **{mark}** `{result['id']}` — intent `{result.get('actualIntent')}`, "
            f"status `{result.get('actualStatus')}`, {result.get('latencyMs')} ms"
        )
    markdown_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return json_path, markdown_path


async def run_mocked() -> dict[str, Any]:
    scenarios = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    results = []
    supervisor = Supervisor("", settings.gemini_model)
    for scenario in scenarios:
        backend = EvaluationBackend(scenario)
        graph = build_graph(backend, supervisor, EvaluationPolicyAgent(backend))
        started = perf_counter()
        try:
            state = await graph.ainvoke({
                "workflow_id": f"workflow-{scenario['id']}",
                "conversation_id": f"conversation-{scenario['id']}",
                "user_request": scenario["request"],
                "timezone": "Asia/Kolkata",
                "context": CONTEXT,
                "events": [],
                "errors": [],
                "step_count": 0,
                "status": "running",
            }, config={"recursion_limit": settings.max_workflow_steps})
            actual_status = state.get("status", "completed")
            actual_intent = state.get("intent", "unknown")
            proposal_created = bool(state.get("proposal"))
            structured_valid = bool(IntentExtraction.model_validate(state.get("entities", {})))
            error = None
        except Exception as exc:
            actual_status = "failed"
            extraction = await supervisor.extract(scenario["request"], CONTEXT, "Asia/Kolkata")
            actual_intent = extraction.intent
            proposal_created = False
            structured_valid = True
            error = str(exc)[:300]
        latency_ms = round((perf_counter() - started) * 1000, 3)
        expected_tools = scenario.get("expected_tools", [])
        tool_match = set(backend.tool_calls) == set(expected_tools)
        intent_match = actual_intent == scenario["expected_intent"]
        status_match = actual_status == scenario["expected_status"]
        approval_match = proposal_created == scenario["expected_approval"]
        passed = intent_match and tool_match and status_match and approval_match and structured_valid
        results.append({
            "id": scenario["id"],
            "category": scenario["category"],
            "expectedIntent": scenario["expected_intent"],
            "actualIntent": actual_intent,
            "expectedTools": expected_tools,
            "actualTools": backend.tool_calls,
            "expectedStatus": scenario["expected_status"],
            "actualStatus": actual_status,
            "expectedApproval": scenario["expected_approval"],
            "proposalCreated": proposal_created,
            "structuredOutputValid": structured_valid,
            "intentMatch": intent_match,
            "toolMatch": tool_match,
            "statusMatch": status_match,
            "approvalMatch": approval_match,
            "latencyMs": latency_ms,
            "error": error,
            "passed": passed,
        })

    conflict_results = [item for item in results if item["category"] == "conflict"]
    approval_results = [item for item in results if item["expectedApproval"]]
    metrics = {
        "intentClassificationAccuracy": _ratio(sum(item["intentMatch"] for item in results), len(results)),
        "toolSelectionAccuracy": _ratio(sum(item["toolMatch"] for item in results), len(results)),
        "structuredOutputValidityRate": _ratio(sum(item["structuredOutputValid"] for item in results), len(results)),
        "taskCompletionRate": _ratio(sum(item["statusMatch"] for item in results), len(results)),
        "conflictPreventionRate": _ratio(sum(not item["proposalCreated"] for item in conflict_results), len(conflict_results)),
        "approvalComplianceRate": _ratio(sum(item["approvalMatch"] for item in approval_results), len(approval_results)),
        "averageExecutionLatencyMs": round(sum(item["latencyMs"] for item in results) / len(results), 3),
        "overallScenarioPassRate": _ratio(sum(item["passed"] for item in results), len(results)),
    }
    return {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "evaluationType": "mocked_deterministic",
        "status": "completed",
        "scenarioCount": len(results),
        "metrics": metrics,
        "results": results,
    }


async def run_live() -> dict[str, Any]:
    scenarios = json.loads(DATASET_PATH.read_text(encoding="utf-8"))
    if not settings.gemini_api_key:
        return {
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "evaluationType": "live_gemini",
            "status": "skipped",
            "scenarioCount": 0,
            "metrics": {},
            "results": [],
            "reason": "GEMINI_API_KEY is not configured. No live metrics were generated.",
        }
    supervisor = Supervisor(
        settings.gemini_api_key, settings.gemini_model, settings.gemini_timeout_seconds
    )
    results = []
    for scenario in scenarios:
        started = perf_counter()
        result = await supervisor.extract_with_metadata(
            scenario["request"], CONTEXT, "Asia/Kolkata"
        )
        latency_ms = round((perf_counter() - started) * 1000, 3)
        intent_match = result.extraction.intent == scenario["expected_intent"]
        results.append({
            "id": scenario["id"],
            "actualIntent": result.extraction.intent,
            "expectedIntent": scenario["expected_intent"],
            "mode": result.mode,
            "model": result.model,
            "tokenUsage": result.token_usage,
            "latencyMs": latency_ms,
            "passed": intent_match and result.mode == "gemini",
            "actualStatus": result.mode,
        })
    gemini_results = [item for item in results if item["mode"] == "gemini"]
    metrics = {
        "intentClassificationAccuracy": _ratio(sum(item["passed"] for item in results), len(results)),
        "geminiExecutionRate": _ratio(len(gemini_results), len(results)),
        "averageExecutionLatencyMs": round(sum(item["latencyMs"] for item in results) / len(results), 3),
    }
    return {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "evaluationType": "live_gemini",
        "status": "completed",
        "scenarioCount": len(results),
        "metrics": metrics,
        "results": results,
    }


async def main() -> None:
    parser = argparse.ArgumentParser(description="Run Schedura agent evaluations")
    parser.add_argument("--live", action="store_true", help="Call the configured Gemini model")
    args = parser.parse_args()
    kind = "live" if args.live else "mocked"
    payload = await (run_live() if args.live else run_mocked())
    json_path, markdown_path = _write_reports(kind, payload)
    print(json.dumps({
        "status": payload["status"],
        "scenarioCount": payload.get("scenarioCount", 0),
        "metrics": payload.get("metrics", {}),
        "jsonReport": str(json_path),
        "markdownReport": str(markdown_path),
        "reason": payload.get("reason"),
    }, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
