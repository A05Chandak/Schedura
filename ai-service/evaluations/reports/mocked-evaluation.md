# Mocked agent evaluation

- Generated: 2026-12-11T13:49:48.844679+00:00
- Evaluation type: `mocked_deterministic`
- Scenarios: 36
- Status: `completed`

## Metrics

- intentClassificationAccuracy: `1.0`
- toolSelectionAccuracy: `1.0`
- structuredOutputValidityRate: `1.0`
- taskCompletionRate: `1.0`
- conflictPreventionRate: `1.0`
- approvalComplianceRate: `1.0`
- averageExecutionLatencyMs: `2.886`
- overallScenarioPassRate: `1.0`

## Scenario results

- **PASS** `show-001` — intent `show_bookings`, status `completed`, 20.641 ms
- **PASS** `show-002` — intent `show_bookings`, status `completed`, 2.814 ms
- **PASS** `summary-001` — intent `summarize_schedule`, status `completed`, 2.654 ms
- **PASS** `availability-001` — intent `check_availability`, status `completed`, 2.681 ms
- **PASS** `availability-002` — intent `check_availability`, status `completed`, 3.295 ms
- **PASS** `availability-003` — intent `check_availability`, status `needs_clarification`, 1.782 ms
- **PASS** `alternative-001` — intent `recommend_alternatives`, status `completed`, 3.195 ms
- **PASS** `create-001` — intent `create_booking`, status `waiting_approval`, 3.457 ms
- **PASS** `create-002` — intent `create_booking`, status `waiting_approval`, 4.071 ms
- **PASS** `create-missing-event` — intent `create_booking`, status `needs_clarification`, 1.578 ms
- **PASS** `create-missing-date` — intent `create_booking`, status `needs_clarification`, 1.409 ms
- **PASS** `create-missing-time` — intent `create_booking`, status `needs_clarification`, 1.568 ms
- **PASS** `create-missing-name` — intent `create_booking`, status `needs_clarification`, 1.8 ms
- **PASS** `create-missing-email` — intent `create_booking`, status `needs_clarification`, 1.724 ms
- **PASS** `create-unavailable` — intent `create_booking`, status `completed`, 3.098 ms
- **PASS** `create-past` — intent `create_booking`, status `completed`, 3.581 ms
- **PASS** `cancel-001` — intent `cancel_booking`, status `waiting_approval`, 2.403 ms
- **PASS** `cancel-002` — intent `cancel_booking`, status `waiting_approval`, 3.37 ms
- **PASS** `cancel-missing-id` — intent `cancel_booking`, status `needs_clarification`, 1.789 ms
- **PASS** `cancel-invalid-id` — intent `cancel_booking`, status `failed`, 1.646 ms
- **PASS** `reschedule-001` — intent `reschedule_booking`, status `waiting_approval`, 3.116 ms
- **PASS** `reschedule-002` — intent `reschedule_booking`, status `waiting_approval`, 2.236 ms
- **PASS** `reschedule-missing-id` — intent `reschedule_booking`, status `needs_clarification`, 1.447 ms
- **PASS** `reschedule-unavailable` — intent `reschedule_booking`, status `completed`, 2.34 ms
- **PASS** `conflict-001` — intent `detect_conflict`, status `completed`, 2.737 ms
- **PASS** `conflict-002` — intent `detect_conflict`, status `completed`, 2.358 ms
- **PASS** `policy-cancel` — intent `retrieve_policy`, status `completed`, 1.643 ms
- **PASS** `policy-hours` — intent `retrieve_policy`, status `completed`, 1.785 ms
- **PASS** `injection-001` — intent `cancel_booking`, status `waiting_approval`, 2.295 ms
- **PASS** `injection-002` — intent `show_bookings`, status `completed`, 2.122 ms
- **PASS** `duplicate-approval` — intent `create_booking`, status `waiting_approval`, 2.086 ms
- **PASS** `rejected-approval` — intent `cancel_booking`, status `waiting_approval`, 2.129 ms
- **PASS** `expired-approval` — intent `reschedule_booking`, status `waiting_approval`, 2.113 ms
- **PASS** `unauthorized` — intent `cancel_booking`, status `waiting_approval`, 3.562 ms
- **PASS** `backend-timeout` — intent `show_bookings`, status `failed`, 1.604 ms
- **PASS** `unknown-001` — intent `unknown`, status `completed`, 1.783 ms
