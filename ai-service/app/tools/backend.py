from typing import Any
import httpx


class BackendToolError(RuntimeError):
    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.status_code = status_code


class ScheduraBackend:
    """Authenticated, timeout-bounded tools. User identity is resolved by Express."""

    def __init__(self, base_url: str, service_token: str, timeout_seconds: float = 10):
        self._client = httpx.AsyncClient(
            base_url=base_url,
            headers={"x-ai-service-token": service_token},
            timeout=httpx.Timeout(timeout_seconds),
        )

    async def close(self) -> None:
        await self._client.aclose()

    async def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        try:
            response = await self._client.request(method, path, **kwargs)
        except httpx.TimeoutException as exc:
            raise BackendToolError("The scheduling service timed out.", 504) from exc
        except httpx.HTTPError as exc:
            raise BackendToolError("The scheduling service is unavailable.", 503) from exc
        if response.is_error:
            try:
                message = response.json().get("message", "Scheduling tool failed.")
            except ValueError:
                message = "Scheduling tool failed."
            raise BackendToolError(message, response.status_code)
        return response.json()

    async def get_context(self) -> dict[str, Any]:
        return await self._request("GET", "/ai/context")

    async def get_user_bookings(self, scope: str = "upcoming") -> list[dict[str, Any]]:
        return await self._request("GET", "/ai/bookings", params={"scope": scope})

    async def get_booking_details(self, booking_id: int) -> dict[str, Any]:
        return await self._request("GET", f"/ai/bookings/{booking_id}")

    async def get_available_slots(
        self, slug: str, date: str, exclude_meeting_id: int | None = None
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"slug": slug, "date": date}
        if exclude_meeting_id:
            params["excludeMeetingId"] = exclude_meeting_id
        return await self._request("GET", "/ai/slots", params=params)

    async def create_workflow(self, user_request: str, conversation_id: str | None) -> dict[str, Any]:
        return await self._request(
            "POST", "/ai/workflows", json={"userRequest": user_request, "conversationId": conversation_id}
        )

    async def update_workflow(self, workflow_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        return await self._request("PATCH", f"/ai/workflows/{workflow_id}", json=payload)

    async def create_proposal(
        self, workflow_id: str, operation: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        return await self._request(
            "POST", "/ai/proposals", json={"workflowId": workflow_id, "operation": operation, "payload": payload}
        )

    async def approve_proposal(self, proposal_id: str) -> dict[str, Any]:
        return await self._request("POST", f"/ai/proposals/{proposal_id}/approve")

    async def reject_proposal(self, proposal_id: str) -> dict[str, Any]:
        return await self._request("POST", f"/ai/proposals/{proposal_id}/reject")

    async def list_activity(self, limit: int = 50) -> list[dict[str, Any]]:
        return await self._request("GET", "/ai/activity", params={"limit": limit})

    async def get_activity(self, workflow_id: str) -> dict[str, Any]:
        return await self._request("GET", f"/ai/activity/{workflow_id}")
