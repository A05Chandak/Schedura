import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import customParseFormat from "dayjs/plugin/customParseFormat.js";

import { query } from "../src/config/db.js";
import { executeApprovedProposal } from "../src/services/aiSchedulingService.js";
import { createAiWorkflow, rejectAiProposal } from "../src/controllers/aiController.js";
import { requireAiService } from "../src/middleware/aiServiceAuth.js";

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(customParseFormat);

const shouldRun = process.env.RUN_DB_INTEGRATION === "1";
const userId = 1;
const runId = crypto.randomUUID().slice(0, 8);
const conversationIds = [];
const testEmailPrefix = `schedura-e2e-${runId}`;

const callController = async (controller, req) => {
  let response;
  let error;
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { response = payload; return this; }
  };
  await controller(req, res, (nextError) => { error = nextError; });
  if (error) throw error;
  return { statusCode: res.statusCode, body: response };
};

const createWorkflow = async (label) => {
  const conversationId = crypto.randomUUID();
  const workflowId = crypto.randomUUID();
  conversationIds.push(conversationId);
  await query(
    "INSERT INTO ai_conversations (id, user_id, title) VALUES (?, ?, ?)",
    [conversationId, userId, `E2E ${label}`],
  );
  await query(
    "INSERT INTO agent_workflows (id, conversation_id, user_id, user_request) VALUES (?, ?, ?, ?)",
    [workflowId, conversationId, userId, `E2E ${label}`],
  );
  return workflowId;
};

const createProposal = async (operation, payload, { expired = false } = {}) => {
  const workflowId = await createWorkflow(operation);
  const proposalId = crypto.randomUUID();
  const expiresAt = dayjs.utc().add(expired ? -1 : 30, "minute").format("YYYY-MM-DD HH:mm:ss");
  await query(
    `INSERT INTO action_proposals
     (id, workflow_id, user_id, operation, payload, idempotency_key, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [proposalId, workflowId, userId, operation, JSON.stringify(payload), `${workflowId}:${operation}`, expiresAt],
  );
  return { proposalId, workflowId };
};

const nextEnabledDate = (dayOfWeek, offsetWeeks) => {
  let cursor = dayjs().add(2 + offsetWeeks, "year").startOf("year");
  while (cursor.day() !== dayOfWeek) cursor = cursor.add(1, "day");
  return cursor.add(offsetWeeks, "week").format("YYYY-MM-DD");
};

const invokeReject = (proposalId) => callController(rejectAiProposal, {
  params: { id: proposalId },
  auth: { userId }
});

test("AI proposal database integration", { skip: !shouldRun }, async (t) => {
  let createdMeetingId;
  try {
    const [event] = await query(
      `SELECT event_types.slug, event_types.duration_minutes AS durationMinutes,
              availability_settings.timezone
       FROM event_types
       INNER JOIN availability_settings ON availability_settings.user_id = event_types.user_id
       WHERE event_types.user_id = ? AND event_types.is_active = TRUE
       ORDER BY event_types.id LIMIT 1`,
      [userId],
    );
    assert.ok(event, "An active event type is required for database integration tests");
    const [rule] = await query(
      `SELECT day_of_week AS dayOfWeek, DATE_FORMAT(start_time, '%H:%i') AS startTime,
              DATE_FORMAT(end_time, '%H:%i') AS endTime
       FROM availability_rules
       WHERE user_id = ? AND is_enabled = TRUE
       ORDER BY day_of_week LIMIT 1`,
      [userId],
    );
    assert.ok(rule, "An enabled availability day is required");

    const date = nextEnabledDate(rule.dayOfWeek, 0);
    const conflictDate = nextEnabledDate(rule.dayOfWeek, 1);
    const startAt = dayjs.tz(`${date} ${rule.startTime}`, "YYYY-MM-DD HH:mm", event.timezone).toISOString();
    const rescheduleAt = dayjs(startAt).add(event.durationMinutes, "minute").toISOString();
    const conflictAt = dayjs.tz(`${conflictDate} ${rule.startTime}`, "YYYY-MM-DD HH:mm", event.timezone).toISOString();

    await t.test("authenticated workflow ignores arbitrary user IDs", async () => {
      const result = await callController(createAiWorkflow, {
        body: { userRequest: "Show bookings", userId: 999999 },
        auth: { userId }
      });
      conversationIds.push(result.body.conversationId);
      const [workflow] = await query("SELECT user_id AS userId FROM agent_workflows WHERE id = ?", [result.body.workflowId]);
      assert.equal(workflow.userId, userId);
    });

    await t.test("service authentication binds the configured identity", () => {
      const previous = process.env.AI_SERVICE_TOKEN;
      process.env.AI_SERVICE_TOKEN = "integration-secret";
      try {
        const req = { get: () => "integration-secret", body: { userId: 999999 } };
        let nextError;
        requireAiService(req, {}, (error) => { nextError = error; });
        assert.equal(nextError, undefined);
        assert.deepEqual(req.auth, { userId });

        const badReq = { get: () => "wrong-secret" };
        requireAiService(badReq, {}, (error) => { nextError = error; });
        assert.equal(nextError.status, 401);
      } finally {
        process.env.AI_SERVICE_TOKEN = previous;
      }
    });

    await t.test("approved creation mutates the database exactly once", async () => {
      const email = `${testEmailPrefix}-create@example.test`;
      const { proposalId } = await createProposal("create_booking", {
        slug: event.slug,
        date,
        startAt,
        inviteeName: "Schedura E2E",
        inviteeEmail: email,
        inviteeNotes: "integration test"
      });
      const first = await executeApprovedProposal({ proposalId, userId });
      assert.equal(first.status, "executed");
      assert.equal(first.idempotentReplay, false);
      createdMeetingId = first.result.meetingId;
      const [meeting] = await query("SELECT status FROM meetings WHERE id = ? AND invitee_email = ?", [createdMeetingId, email]);
      assert.equal(meeting.status, "scheduled");

      const duplicate = await executeApprovedProposal({ proposalId, userId });
      assert.equal(duplicate.idempotentReplay, true);
      assert.equal(duplicate.result.meetingId, createdMeetingId);
    });

    await t.test("approved rescheduling changes the existing booking", async () => {
      const { proposalId } = await createProposal("reschedule_booking", {
        bookingId: createdMeetingId,
        date,
        startAt: rescheduleAt
      });
      const result = await executeApprovedProposal({ proposalId, userId });
      assert.equal(result.status, "executed");
      const [meeting] = await query(
        "SELECT DATE_FORMAT(start_at, '%Y-%m-%d %H:%i:%s') AS startAt FROM meetings WHERE id = ?",
        [createdMeetingId],
      );
      assert.equal(dayjs.utc(meeting.startAt).toISOString(), dayjs(rescheduleAt).utc().startOf("second").toISOString());
    });

    await t.test("rejected proposal does not create a meeting", async () => {
      const rejectedEmail = `${testEmailPrefix}-rejected@example.test`;
      const { proposalId } = await createProposal("create_booking", {
        slug: event.slug,
        date,
        startAt,
        inviteeName: "Rejected E2E",
        inviteeEmail: rejectedEmail
      });
      const response = await invokeReject(proposalId);
      assert.equal(response.body.status, "rejected");
      const [meeting] = await query("SELECT id FROM meetings WHERE invitee_email = ?", [rejectedEmail]);
      assert.equal(meeting, undefined);
    });

    await t.test("expired proposal is refused and persisted as expired", async () => {
      const { proposalId } = await createProposal("create_booking", {
        slug: event.slug,
        date,
        startAt,
        inviteeName: "Expired E2E",
        inviteeEmail: `${testEmailPrefix}-expired@example.test`
      }, { expired: true });
      await assert.rejects(
        executeApprovedProposal({ proposalId, userId }),
        (error) => error.status === 409 && /expired/i.test(error.message),
      );
      const [proposal] = await query("SELECT status FROM action_proposals WHERE id = ?", [proposalId]);
      assert.equal(proposal.status, "expired");
    });

    await t.test("unauthorized identity cannot execute another user's proposal", async () => {
      const { proposalId } = await createProposal("create_booking", {
        slug: event.slug,
        date,
        startAt,
        inviteeName: "Unauthorized E2E",
        inviteeEmail: `${testEmailPrefix}-unauthorized@example.test`
      });
      await assert.rejects(
        executeApprovedProposal({ proposalId, userId: 999999 }),
        (error) => error.status === 404,
      );
      const [proposal] = await query("SELECT status FROM action_proposals WHERE id = ?", [proposalId]);
      assert.equal(proposal.status, "pending");
    });

    await t.test("concurrent conflicting approvals allow only one booking", async () => {
      const proposals = await Promise.all([0, 1].map((index) => createProposal("create_booking", {
        slug: event.slug,
        date: conflictDate,
        startAt: conflictAt,
        inviteeName: `Conflict E2E ${index}`,
        inviteeEmail: `${testEmailPrefix}-conflict-${index}@example.test`
      })));
      const results = await Promise.allSettled(
        proposals.map(({ proposalId }) => executeApprovedProposal({ proposalId, userId })),
      );
      assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
      assert.equal(results.filter((item) => item.status === "rejected").length, 1);
      const rows = await query(
        "SELECT id FROM meetings WHERE invitee_email LIKE ? AND status = 'scheduled'",
        [`${testEmailPrefix}-conflict-%`],
      );
      assert.equal(rows.length, 1);
    });

    await t.test("approved cancellation updates the created booking", async () => {
      const { proposalId } = await createProposal("cancel_booking", { bookingId: createdMeetingId });
      const result = await executeApprovedProposal({ proposalId, userId });
      assert.equal(result.status, "executed");
      const [meeting] = await query("SELECT status FROM meetings WHERE id = ?", [createdMeetingId]);
      assert.equal(meeting.status, "cancelled");
    });
  } finally {
    if (conversationIds.length > 0) {
      const placeholders = conversationIds.map(() => "?").join(",");
      const workflows = await query(
        `SELECT id FROM agent_workflows WHERE conversation_id IN (${placeholders})`,
        conversationIds,
      );
      if (workflows.length > 0) {
        const workflowIds = workflows.map((item) => item.id);
        const workflowPlaceholders = workflowIds.map(() => "?").join(",");
        await query(`DELETE FROM notifications WHERE workflow_id IN (${workflowPlaceholders})`, workflowIds);
      }
      await query(`DELETE FROM ai_conversations WHERE id IN (${placeholders})`, conversationIds);
    }
    await query("DELETE FROM meetings WHERE invitee_email LIKE ?", [`${testEmailPrefix}-%`]);
  }
});
