from typing import Any, TypedDict


class WorkflowState(TypedDict, total=False):
    workflow_id: str
    conversation_id: str
    user_request: str
    timezone: str
    context: dict[str, Any]
    intent: str
    entities: dict[str, Any]
    current_agent: str
    bookings: list[dict[str, Any]]
    available_slots: list[dict[str, Any]]
    selected_slot: dict[str, Any] | None
    selected_booking: dict[str, Any]
    validation_results: list[dict[str, Any]]
    proposed_action: dict[str, Any]
    proposal: dict[str, Any]
    response: str
    status: str
    events: list[dict[str, Any]]
    errors: list[str]
    step_count: int
    llm_metadata: dict[str, Any]
    policy_documents: list[dict[str, Any]]
