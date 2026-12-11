from datetime import datetime
from time import perf_counter
from typing import Any
from zoneinfo import ZoneInfo

from langgraph.graph import END, START, StateGraph

from app.agents.supervisor import Supervisor
from app.tools.backend import ScheduraBackend
from app.workflows.state import WorkflowState


MUTATIONS = {"create_booking", "cancel_booking", "reschedule_booking"}


def _event(agent: str, label: str, started: float, tool: str | None = None) -> dict[str, Any]:
    return {
        "agentName": agent,
        "label": label,
        "status": "completed",
        "toolName": tool,
        "durationMs": round((perf_counter() - started) * 1000),
    }


def _format_booking(booking: dict, timezone: str) -> str:
    start = datetime.fromisoformat(str(booking["startAt"]).replace("Z", "+00:00")).astimezone(ZoneInfo(timezone))
    return f"#{booking['id']} {booking['eventName']} with {booking['inviteeName']} on {start.strftime('%a, %d %b at %I:%M %p')}"


def _find_slot(slots: list[dict], requested_time: str, timezone: str) -> dict | None:
    for slot in slots:
        start = datetime.fromisoformat(slot["startAt"].replace("Z", "+00:00")).astimezone(ZoneInfo(timezone))
        if start.strftime("%H:%M") == requested_time:
            return slot
    return None


def _missing_question(intent: str, entities: dict, context: dict) -> str | None:
    if intent in {"create_booking", "check_availability", "detect_conflict", "recommend_alternatives"} and not entities.get("event_type_slug"):
        choices = ", ".join(item["name"] for item in context.get("eventTypes", []))
        return f"Which event type should I use? Available choices: {choices}."
    if intent in {"create_booking", "check_availability", "detect_conflict", "reschedule_booking", "recommend_alternatives"} and not entities.get("date"):
        return "What date should I check?"
    if intent in {"create_booking", "detect_conflict", "reschedule_booking"} and not entities.get("start_time"):
        return "What start time should I use?"
    if intent == "create_booking" and not entities.get("invitee_name"):
        return "What is the invitee's name?"
    if intent == "create_booking" and not entities.get("invitee_email"):
        return "What is the invitee's email address?"
    if intent in {"cancel_booking", "reschedule_booking"} and not entities.get("booking_id"):
        return "Which booking should I change? Please include its booking ID from the Meetings page."
    return None


def build_graph(backend: ScheduraBackend, supervisor: Supervisor, policy_agent=None):
    async def supervisor_node(state: WorkflowState) -> WorkflowState:
        started = perf_counter()
        extraction_result = await supervisor.extract_with_metadata(
            state["user_request"], state["context"], state["timezone"]
        )
        extraction = extraction_result.extraction
        entities = extraction.model_dump()
        question = _missing_question(extraction.intent, entities, state["context"])
        response = question or ""
        status = "needs_clarification" if question else "running"
        extraction_label = (
            f"Extracted intent with {extraction_result.model}"
            if extraction_result.mode == "gemini"
            else "Extracted intent with deterministic fallback"
        )
        events = [*state.get("events", []), _event("supervisor", extraction_label, started, "extract_intent")]
        return {
            **state,
            "intent": extraction.intent,
            "entities": entities,
            "current_agent": "supervisor",
            "response": response,
            "status": status,
            "events": events,
            "step_count": state.get("step_count", 0) + 1,
            "llm_metadata": extraction_result.metadata(),
        }

    async def scheduling_node(state: WorkflowState) -> WorkflowState:
        started = perf_counter()
        intent = state["intent"]
        entities = state["entities"]
        events = list(state.get("events", []))
        result: dict[str, Any] = {**state, "current_agent": "scheduling", "step_count": state.get("step_count", 0) + 1}

        if intent in {"show_bookings", "summarize_schedule"}:
            bookings = await backend.get_user_bookings("upcoming")
            result["bookings"] = bookings
            if not bookings:
                result["response"] = "You have no upcoming bookings."
            else:
                lines = [_format_booking(item, state["timezone"]) for item in bookings[:10]]
                result["response"] = "Your upcoming bookings:\n" + "\n".join(lines)
            result["status"] = "completed"
            events.append(_event("scheduling", "Retrieved real bookings", started, "get_user_bookings"))
        elif intent in {"check_availability", "detect_conflict", "create_booking", "reschedule_booking", "recommend_alternatives"}:
            exclude_id = entities.get("booking_id") if intent == "reschedule_booking" else None
            slug = entities.get("event_type_slug")
            if intent == "reschedule_booking":
                booking = await backend.get_booking_details(entities["booking_id"])
                result["selected_booking"] = booking
                slug = booking["slug"]
            slots_result = await backend.get_available_slots(slug, entities["date"], exclude_id)
            slots = slots_result["slots"]
            result["available_slots"] = slots
            if intent in {"check_availability", "recommend_alternatives"}:
                if slots:
                    labels = ", ".join(slot["label"] for slot in slots[:8])
                    prefix = "Alternative" if intent == "recommend_alternatives" else "Available"
                    result["response"] = f"{prefix} {slug} times on {entities['date']}: {labels}."
                else:
                    result["response"] = f"There are no available {slug} slots on {entities['date']}."
                result["status"] = "completed"
            else:
                selected = _find_slot(slots, entities["start_time"], state["timezone"])
                result["selected_slot"] = selected
            events.append(_event("scheduling", "Checked calendar availability", started, "get_available_slots"))
        elif intent == "cancel_booking":
            result["selected_booking"] = await backend.get_booking_details(entities["booking_id"])
            events.append(_event("scheduling", "Retrieved booking details", started, "get_booking_details"))
        elif intent == "retrieve_policy":
            result["response"] = "Policy retrieval is not configured yet, so I do not have sufficient policy evidence to answer that safely."
            result["status"] = "completed"
            events.append(_event("policy", "Reported missing policy evidence", started))
        else:
            result["response"] = "I can check availability, show bookings, or prepare create, cancel, and reschedule proposals."
            result["status"] = "completed"
            events.append(_event("supervisor", "Returned supported capabilities", started))
        result["events"] = events
        return result

    async def validation_node(state: WorkflowState) -> WorkflowState:
        started = perf_counter()
        intent = state["intent"]
        entities = state["entities"]
        validation: list[dict[str, Any]] = []
        payload: dict[str, Any]

        if intent in {"create_booking", "reschedule_booking", "detect_conflict"}:
            selected = state.get("selected_slot")
            if not selected:
                alternatives = state.get("available_slots", [])[:5]
                labels = ", ".join(slot["label"] for slot in alternatives) or "none on this date"
                return {
                    **state,
                    "validation_results": [{"valid": False, "reason": "Requested slot is unavailable"}],
                    "response": f"That time is not available. Closest available options: {labels}.",
                    "status": "completed",
                    "events": [*state.get("events", []), _event("validation", "Detected unavailable time", started, "validate_booking")],
                    "step_count": state.get("step_count", 0) + 1,
                }
            validation.append({"valid": True, "reason": "Slot is currently available and inside configured hours"})
            if intent == "detect_conflict":
                return {
                    **state,
                    "validation_results": validation,
                    "response": "That time is currently available and does not conflict with an existing booking.",
                    "status": "completed",
                    "events": [*state.get("events", []), _event("validation", "Validated conflict-free slot", started, "validate_booking")],
                    "step_count": state.get("step_count", 0) + 1,
                }

        if intent == "create_booking":
            payload = {
                "slug": entities["event_type_slug"],
                "date": entities["date"],
                "startAt": state["selected_slot"]["startAt"],
                "inviteeName": entities["invitee_name"],
                "inviteeEmail": entities["invitee_email"],
                "inviteeNotes": entities.get("notes") or "",
            }
        elif intent == "cancel_booking":
            payload = {"bookingId": entities["booking_id"]}
            validation.append({"valid": True, "reason": "Booking exists and belongs to the current workspace"})
        else:
            payload = {
                "bookingId": entities["booking_id"],
                "date": entities["date"],
                "startAt": state["selected_slot"]["startAt"],
            }

        proposal = await backend.create_proposal(state["workflow_id"], intent, payload)
        booking = state.get("selected_booking", {})
        if intent == "create_booking":
            operation_copy = f"Create a booking for {payload['inviteeName']} on {payload['date']} at {entities['start_time']}."
        elif intent == "cancel_booking":
            operation_copy = f"Cancel booking #{payload['bookingId']} ({booking.get('eventName', 'meeting')})."
        else:
            operation_copy = f"Move booking #{payload['bookingId']} to {payload['date']} at {entities['start_time']}."
        return {
            **state,
            "validation_results": validation,
            "proposed_action": payload,
            "proposal": proposal,
            "response": operation_copy + " Review and approve the proposal to update the schedule.",
            "status": "waiting_approval",
            "events": [*state.get("events", []), _event("validation", "Validated proposal", started, "validate_booking")],
            "step_count": state.get("step_count", 0) + 1,
        }

    async def policy_node(state: WorkflowState) -> WorkflowState:
        started = perf_counter()
        if policy_agent is None:
            policy_result = {
                "answer": "Insufficient policy information was found for that question.",
                "citations": [],
                "mode": "insufficient_evidence",
            }
        else:
            policy_result = await policy_agent.answer(state["user_request"])
        return {
            **state,
            "current_agent": "policy",
            "response": policy_result["answer"],
            "policy_documents": policy_result["citations"],
            "status": "completed",
            "events": [
                *state.get("events", []),
                _event("policy", "Retrieved grounded policy evidence", started, "search_policy"),
            ],
            "step_count": state.get("step_count", 0) + 1,
        }

    def after_supervisor(state: WorkflowState) -> str:
        if state.get("status") == "needs_clarification":
            return "end"
        if state.get("intent") == "retrieve_policy":
            return "policy"
        return "scheduling"

    def after_scheduling(state: WorkflowState) -> str:
        return "validation" if state.get("intent") in MUTATIONS or state.get("intent") == "detect_conflict" else "end"

    graph = StateGraph(WorkflowState)
    graph.add_node("supervisor", supervisor_node)
    graph.add_node("scheduling", scheduling_node)
    graph.add_node("validation", validation_node)
    graph.add_node("policy", policy_node)
    graph.add_edge(START, "supervisor")
    graph.add_conditional_edges(
        "supervisor", after_supervisor,
        {"scheduling": "scheduling", "policy": "policy", "end": END}
    )
    graph.add_conditional_edges("scheduling", after_scheduling, {"validation": "validation", "end": END})
    graph.add_edge("validation", END)
    graph.add_edge("policy", END)
    return graph.compile()
