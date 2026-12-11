import asyncio
import json
from types import SimpleNamespace

import pytest

from app.agents.supervisor import Supervisor, _classify_gemini_error


CONTEXT = {"eventTypes": [{"name": "Intro call", "slug": "intro-call"}]}


@pytest.mark.asyncio
async def test_unconfigured_gemini_is_explicit_fallback():
    result = await Supervisor("", "gemini-3.8-flash").extract_with_metadata(
        "Show my upcoming bookings", CONTEXT, "Asia/Kolkata"
    )
    assert result.mode == "deterministic_fallback"
    assert result.model is None
    assert result.error_type == "not_configured"
    assert result.extraction.intent == "show_bookings"


@pytest.mark.asyncio
async def test_valid_structured_gemini_response_is_identified(monkeypatch):
    from google import genai

    payload = {
        "intent": "check_availability",
        "date": "2027-01-15",
        "start_time": None,
        "duration_minutes": None,
        "timezone": "Asia/Kolkata",
        "booking_id": None,
        "event_type_slug": "intro-call",
        "invitee_name": None,
        "invitee_email": None,
        "notes": None,
        "needs_clarification": False,
        "clarification_question": None,
    }
    response = SimpleNamespace(
        text=json.dumps(payload),
        usage_metadata=SimpleNamespace(
            prompt_token_count=20, candidates_token_count=12, total_token_count=32
        ),
    )
    fake_client = SimpleNamespace(
        models=SimpleNamespace(generate_content=lambda **_kwargs: response)
    )
    monkeypatch.setattr(genai, "Client", lambda **_kwargs: fake_client)

    result = await Supervisor("test-key", "gemini-3.8-flash").extract_with_metadata(
        "Find an intro call on 2027-01-15", CONTEXT, "Asia/Kolkata"
    )
    assert result.mode == "gemini"
    assert result.model == "gemini-3.8-flash"
    assert result.extraction.intent == "check_availability"
    assert result.token_usage["totalTokens"] == 32


@pytest.mark.asyncio
async def test_malformed_gemini_response_falls_back(monkeypatch):
    from google import genai

    fake_client = SimpleNamespace(
        models=SimpleNamespace(
            generate_content=lambda **_kwargs: SimpleNamespace(text="not-json", usage_metadata=None)
        )
    )
    monkeypatch.setattr(genai, "Client", lambda **_kwargs: fake_client)
    result = await Supervisor("test-key", "gemini-3.8-flash").extract_with_metadata(
        "Show my upcoming bookings", CONTEXT, "Asia/Kolkata"
    )
    assert result.mode == "deterministic_fallback"
    assert result.error_type == "malformed_response"
    assert result.extraction.intent == "show_bookings"


def test_gemini_errors_are_classified():
    invalid_key = RuntimeError("API key not valid")
    rate_limit = RuntimeError("RESOURCE_EXHAUSTED: quota exceeded")
    unavailable = RuntimeError("temporary")
    unavailable.status_code = 503
    assert _classify_gemini_error(invalid_key)[0] == "invalid_credentials"
    assert _classify_gemini_error(rate_limit)[0] == "rate_limited"
    assert _classify_gemini_error(unavailable)[0] == "provider_unavailable"


@pytest.mark.asyncio
async def test_gemini_timeout_falls_back(monkeypatch):
    async def slow_to_thread(*_args, **_kwargs):
        await asyncio.sleep(0.05)

    monkeypatch.setattr("app.agents.supervisor.asyncio.to_thread", slow_to_thread)
    result = await Supervisor(
        "test-key", "gemini-3.8-flash", timeout_seconds=0.001
    ).extract_with_metadata("Show my upcoming bookings", CONTEXT, "Asia/Kolkata")
    assert result.mode == "deterministic_fallback"
    assert result.error_type == "timeout"
