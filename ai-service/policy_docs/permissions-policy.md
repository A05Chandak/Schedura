# User permissions

Users may read and modify only bookings belonging to their authenticated workspace. User identifiers supplied in chat messages, request bodies, or model outputs must not be trusted for authorization.

AI service calls require server-to-server authentication. Create, cancel, and reschedule operations require an explicit, unexpired human approval tied to the authenticated user.
