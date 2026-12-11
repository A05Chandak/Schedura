from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from app.agents.supervisor import deterministic_extract


CONTEXT = {
    "eventTypes": [
        {"id": 1, "name": "Intro call", "slug": "intro-call", "durationMinutes": 30}
    ]
}


def test_extracts_complete_create_request():
    result = deterministic_extract(
        "Schedule an Intro call tomorrow at 10 AM with Jane Doe jane@example.com",
        CONTEXT,
        "Asia/Kolkata",
    )
    expected_date = (datetime.now(ZoneInfo("Asia/Kolkata")) + timedelta(days=1)).date().isoformat()
    assert result.intent == "create_booking"
    assert result.date == expected_date
    assert result.start_time == "10:00"
    assert result.event_type_slug == "intro-call"
    assert result.invitee_name == "Jane Doe"
    assert result.invitee_email == "jane@example.com"


def test_extracts_reschedule_booking_id_and_time():
    result = deterministic_extract(
        "Reschedule booking 42 to Friday at 2:30 PM", CONTEXT, "Asia/Kolkata"
    )
    assert result.intent == "reschedule_booking"
    assert result.booking_id == 42
    assert result.start_time == "14:30"
    assert result.date is not None


def test_does_not_invent_missing_entities():
    result = deterministic_extract("Book a meeting", CONTEXT, "Asia/Kolkata")
    assert result.intent == "create_booking"
    assert result.date is None
    assert result.start_time is None
    assert result.invitee_email is None
