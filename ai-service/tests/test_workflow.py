from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.agents.supervisor import Supervisor
from app.workflows.graph import build_graph


CONTEXT = {
    "user": {"id": 1, "name": "Test Owner", "timezone": "Asia/Kolkata"},
    "eventTypes": [
        {"id": 1, "name": "Intro call", "slug": "intro-call", "durationMinutes": 30}
    ],
}


class FakeBackend:
    def __init__(self, slots=True):
        self.slots = slots
        self.proposals = []

    async def get_user_bookings(self, scope="upcoming"):
        return [{
            "id": 7,
            "eventName": "Intro call",
            "inviteeName": "Sam",
            "startAt": "2027-01-15T04:30:00.000Z",
        }]

    async def get_booking_details(self, booking_id):
        return {
            "id": booking_id,
            "eventName": "Intro call",
            "slug": "intro-call",
            "inviteeName": "Sam",
            "startAt": "2027-01-15T04:30:00.000Z",
        }

    async def get_available_slots(self, slug, date, exclude_meeting_id=None):
        start = datetime.fromisoformat(f"{date}T10:00:00").replace(tzinfo=ZoneInfo("Asia/Kolkata"))
        return {
            "slots": [{
                "label": "10:00 AM",
                "startAt": start.isoformat(),
                "endAt": start.replace(minute=30).isoformat(),
            }] if self.slots else []
        }

    async def create_proposal(self, workflow_id, operation, payload):
        proposal = {
            "id": "proposal-1",
            "operation": operation,
            "payload": payload,
            "status": "pending",
            "expiresAt": "2027-01-15T05:00:00.000Z",
        }
        self.proposals.append(proposal)
        return proposal


async def invoke(message, backend):
    graph = build_graph(backend, Supervisor("", "unused"))
    return await graph.ainvoke({
        "workflow_id": "workflow-1",
        "conversation_id": "conversation-1",
        "user_request": message,
        "timezone": "Asia/Kolkata",
        "context": CONTEXT,
        "events": [],
        "errors": [],
        "step_count": 0,
        "status": "running",
    }, config={"recursion_limit": 8})


@pytest.mark.asyncio
async def test_read_only_request_skips_approval():
    state = await invoke("Show my upcoming bookings", FakeBackend())
    assert state["status"] == "completed"
    assert "proposal" not in state
    assert "#7 Intro call" in state["response"]
    assert len(state["events"]) == 2


@pytest.mark.asyncio
async def test_create_request_produces_persistent_proposal_shape():
    backend = FakeBackend()
    state = await invoke(
        "Schedule an Intro call tomorrow at 10 AM with Jane Doe jane@example.com", backend
    )
    assert state["status"] == "waiting_approval"
    assert state["proposal"]["operation"] == "create_booking"
    assert state["proposal"]["payload"]["inviteeEmail"] == "jane@example.com"
    assert len(backend.proposals) == 1


@pytest.mark.asyncio
async def test_missing_information_stops_for_clarification():
    backend = FakeBackend()
    state = await invoke("Schedule a meeting", backend)
    assert state["status"] == "needs_clarification"
    assert "Which event type" in state["response"]
    assert backend.proposals == []


@pytest.mark.asyncio
async def test_unavailable_slot_does_not_create_proposal():
    backend = FakeBackend(slots=False)
    state = await invoke(
        "Schedule an Intro call tomorrow at 10 AM with Jane Doe jane@example.com", backend
    )
    assert state["status"] == "completed"
    assert "not available" in state["response"]
    assert backend.proposals == []


@pytest.mark.asyncio
async def test_cancel_request_requires_approval():
    backend = FakeBackend()
    state = await invoke("Cancel booking 7", backend)
    assert state["status"] == "waiting_approval"
    assert state["proposal"]["operation"] == "cancel_booking"
    assert state["proposal"]["payload"] == {"bookingId": 7}
