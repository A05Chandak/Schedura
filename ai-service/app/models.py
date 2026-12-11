from typing import Any, Literal
from pydantic import BaseModel, Field, field_validator


Intent = Literal[
    "create_booking",
    "cancel_booking",
    "reschedule_booking",
    "check_availability",
    "detect_conflict",
    "recommend_alternatives",
    "show_bookings",
    "summarize_schedule",
    "retrieve_policy",
    "unknown",
]


class IntentExtraction(BaseModel):
    intent: Intent = "unknown"
    date: str | None = None
    start_time: str | None = None
    duration_minutes: int | None = Field(default=None, ge=15, le=480)
    timezone: str = "Asia/Kolkata"
    booking_id: int | None = Field(default=None, ge=1)
    event_type_slug: str | None = None
    invitee_name: str | None = None
    invitee_email: str | None = None
    notes: str | None = None
    needs_clarification: bool = False
    clarification_question: str | None = None


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)
    conversation_id: str | None = None
    timezone: str = Field(default="Asia/Kolkata", max_length=80)

    @field_validator("message")
    @classmethod
    def trim_message(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("message cannot be blank")
        return value


class WorkflowEvent(BaseModel):
    agent_name: str = Field(alias="agentName")
    label: str
    status: Literal["running", "completed", "failed", "pending"]
    tool_name: str | None = Field(default=None, alias="toolName")
    duration_ms: int | None = Field(default=None, alias="durationMs")

    model_config = {"populate_by_name": True}


class Proposal(BaseModel):
    id: str
    operation: Literal["create_booking", "cancel_booking", "reschedule_booking"]
    payload: dict[str, Any]
    status: str
    expires_at: str = Field(alias="expiresAt")

    model_config = {"populate_by_name": True}


class ChatResponse(BaseModel):
    workflow_id: str
    conversation_id: str
    status: str
    intent: Intent
    message: str
    events: list[WorkflowEvent]
    proposal: Proposal | None = None
    data: dict[str, Any] = Field(default_factory=dict)
    llm: dict[str, Any] = Field(default_factory=dict)


class ApprovalResponse(BaseModel):
    proposal_id: str
    status: str
    message: str
    result: dict[str, Any] | None = None
