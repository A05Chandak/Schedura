import crypto from "crypto";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import { query } from "../config/db.js";
import { createSlotsForDate } from "../services/schedulerService.js";
import { executeApprovedProposal } from "../services/aiSchedulingService.js";
import { createHttpError } from "../utils/http.js";

dayjs.extend(utc);
dayjs.extend(timezone);

const allowedOperations = new Set(["create_booking", "cancel_booking", "reschedule_booking"]);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const parseJson = (value) => (typeof value === "string" ? JSON.parse(value) : value);

const redact = (value) => {
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    /token|secret|password|authorization/i.test(key) ? [key, "[REDACTED]"] : [key, item],
  ));
};

const getOwnedWorkflow = async (id, userId) => {
  const [workflow] = await query("SELECT id, conversation_id AS conversationId FROM agent_workflows WHERE id = ? AND user_id = ?", [id, userId]);
  if (!workflow) throw createHttpError(404, "Workflow not found.");
  return workflow;
};

export const getAiContext = async (req, res, next) => {
  try {
    const [user] = await query(
      `SELECT users.id, users.name, users.email, COALESCE(availability_settings.timezone, 'Asia/Kolkata') AS timezone
       FROM users LEFT JOIN availability_settings ON availability_settings.user_id = users.id
       WHERE users.id = ?`,
      [req.auth.userId],
    );
    const eventTypes = await query(
      `SELECT id, name, slug, duration_minutes AS durationMinutes, location
       FROM event_types WHERE user_id = ? AND is_active = TRUE ORDER BY created_at`,
      [req.auth.userId],
    );
    res.json({ user, eventTypes });
  } catch (error) {
    next(error);
  }
};

export const listAiBookings = async (req, res, next) => {
  try {
    const scope = req.query.scope === "all" ? "all" : "upcoming";
    const clauses = ["meetings.host_user_id = ?"];
    if (scope === "upcoming") clauses.push("meetings.status = 'scheduled'", "meetings.start_at >= UTC_TIMESTAMP()");
    const rows = await query(
      `SELECT meetings.id, meetings.invitee_name AS inviteeName, meetings.invitee_email AS inviteeEmail,
              meetings.start_at AS startAt, meetings.end_at AS endAt, meetings.status,
              event_types.name AS eventName, event_types.slug, event_types.duration_minutes AS durationMinutes,
              event_types.location, availability_settings.timezone
       FROM meetings
       INNER JOIN event_types ON event_types.id = meetings.event_type_id
       INNER JOIN availability_settings ON availability_settings.user_id = meetings.host_user_id
       WHERE ${clauses.join(" AND ")} ORDER BY meetings.start_at ASC LIMIT 100`,
      [req.auth.userId],
    );
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

export const getAiBooking = async (req, res, next) => {
  try {
    const [meeting] = await query(
      `SELECT meetings.id, meetings.invitee_name AS inviteeName, meetings.invitee_email AS inviteeEmail,
              meetings.start_at AS startAt, meetings.end_at AS endAt, meetings.status,
              event_types.name AS eventName, event_types.slug, event_types.duration_minutes AS durationMinutes,
              event_types.location, availability_settings.timezone
       FROM meetings INNER JOIN event_types ON event_types.id = meetings.event_type_id
       INNER JOIN availability_settings ON availability_settings.user_id = meetings.host_user_id
       WHERE meetings.id = ? AND meetings.host_user_id = ?`,
      [req.params.id, req.auth.userId],
    );
    if (!meeting) throw createHttpError(404, "Booking not found.");
    res.json(meeting);
  } catch (error) {
    next(error);
  }
};

export const getAiSlots = async (req, res, next) => {
  try {
    const { slug, date } = req.query;
    if (!slug || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw createHttpError(400, "slug and date (YYYY-MM-DD) are required.");
    }
    const [event] = await query(
      `SELECT event_types.id, event_types.duration_minutes AS durationMinutes, availability_settings.timezone
       FROM event_types INNER JOIN availability_settings ON availability_settings.user_id = event_types.user_id
       WHERE event_types.slug = ? AND event_types.user_id = ? AND event_types.is_active = TRUE`,
      [slug, req.auth.userId],
    );
    if (!event) throw createHttpError(404, "Event type not found.");
    const rules = await query(
      "SELECT day_of_week, is_enabled, start_time, end_time FROM availability_rules WHERE user_id = ?",
      [req.auth.userId],
    );
    const meetings = await query(
      `SELECT id, start_at AS startAt, end_at AS endAt FROM meetings
       WHERE host_user_id = ? AND status = 'scheduled' AND DATE(start_at) BETWEEN DATE_SUB(?, INTERVAL 1 DAY) AND DATE_ADD(?, INTERVAL 1 DAY)`,
      [req.auth.userId, date, date],
    );
    const excludeId = req.query.excludeMeetingId ? Number(req.query.excludeMeetingId) : null;
    const slots = createSlotsForDate({
      date,
      timezone: event.timezone,
      durationMinutes: event.durationMinutes,
      availabilityRules: rules,
      bookedSlots: []
    }).filter((slot) => {
      const start = dayjs(slot.startAt);
      const end = dayjs(slot.endAt);
      return !meetings.some((meeting) => meeting.id !== excludeId && start.isBefore(dayjs.utc(meeting.endAt)) && end.isAfter(dayjs.utc(meeting.startAt)));
    });
    res.json({ date, slug, timezone: event.timezone, durationMinutes: event.durationMinutes, slots });
  } catch (error) {
    next(error);
  }
};

export const createAiWorkflow = async (req, res, next) => {
  try {
    const userRequest = req.body.userRequest?.trim();
    if (!userRequest || userRequest.length > 4000) throw createHttpError(400, "A request of up to 4000 characters is required.");
    let conversationId = req.body.conversationId;
    if (conversationId) {
      const [existing] = await query("SELECT id FROM ai_conversations WHERE id = ? AND user_id = ?", [conversationId, req.auth.userId]);
      if (!existing) throw createHttpError(404, "Conversation not found.");
    } else {
      conversationId = crypto.randomUUID();
      await query(
        "INSERT INTO ai_conversations (id, user_id, title) VALUES (?, ?, ?)",
        [conversationId, req.auth.userId, userRequest.slice(0, 180)],
      );
    }
    const workflowId = crypto.randomUUID();
    await query(
      "INSERT INTO agent_workflows (id, conversation_id, user_id, user_request) VALUES (?, ?, ?, ?)",
      [workflowId, conversationId, req.auth.userId, userRequest],
    );
    await query(
      "INSERT INTO ai_messages (conversation_id, role, content) VALUES (?, 'user', ?)",
      [conversationId, userRequest],
    );
    res.status(201).json({ workflowId, conversationId, status: "running" });
  } catch (error) {
    next(error);
  }
};

export const updateAiWorkflow = async (req, res, next) => {
  try {
    const workflow = await getOwnedWorkflow(req.params.id, req.auth.userId);
    const { intent, currentAgent, status, approvalStatus, proposedAction, finalResponse, events = [] } = req.body;
    await query(
      `UPDATE agent_workflows SET intent = COALESCE(?, intent), current_agent = COALESCE(?, current_agent),
       status = COALESCE(?, status), approval_status = COALESCE(?, approval_status),
       proposed_action = COALESCE(?, proposed_action), final_response = COALESCE(?, final_response),
       completed_at = IF(? IN ('completed', 'failed', 'rejected', 'expired'), UTC_TIMESTAMP(), completed_at)
       WHERE id = ? AND user_id = ?`,
      [intent || null, currentAgent || null, status || null, approvalStatus || null,
        proposedAction ? JSON.stringify(proposedAction) : null, finalResponse || null, status || null,
        req.params.id, req.auth.userId],
    );
    for (const event of events.slice(0, 25)) {
      await query(
        `INSERT INTO agent_execution_logs
         (workflow_id, agent_name, event_type, status, tool_name, sanitized_input, result, duration_ms, error_message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [req.params.id, event.agentName || "unknown", event.eventType || "status", event.status || "completed",
          event.toolName || null, event.input ? JSON.stringify(redact(event.input)) : null,
          event.result ? JSON.stringify(redact(event.result)) : null, event.durationMs || null,
          event.errorMessage?.slice(0, 2000) || null],
      );
    }
    if (finalResponse) {
      await query(
        "INSERT INTO ai_messages (conversation_id, role, content, metadata) VALUES (?, 'assistant', ?, ?)",
        [workflow.conversationId, finalResponse, JSON.stringify({ workflowId: req.params.id, status })],
      );
    }
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
};

const validateProposalPayload = async (operation, payload, userId) => {
  if (!payload || typeof payload !== "object") throw createHttpError(400, "Proposal payload is required.");
  if (operation === "create_booking") {
    if (!payload.slug || !payload.date || !payload.startAt || !payload.inviteeName?.trim() || !emailPattern.test(payload.inviteeEmail || "")) {
      throw createHttpError(400, "Create proposals require event, date, time, invitee name, and valid email.");
    }
  } else {
    const bookingId = Number(payload.bookingId);
    if (!Number.isInteger(bookingId) || bookingId < 1) throw createHttpError(400, "A valid booking ID is required.");
    const [meeting] = await query("SELECT id FROM meetings WHERE id = ? AND host_user_id = ? AND status = 'scheduled'", [bookingId, userId]);
    if (!meeting) throw createHttpError(404, "Booking not found or not owned by this workspace.");
    if (operation === "reschedule_booking" && (!payload.date || !payload.startAt)) {
      throw createHttpError(400, "Reschedule proposals require a date and start time.");
    }
  }
};

export const createAiProposal = async (req, res, next) => {
  try {
    const workflow = await getOwnedWorkflow(req.body.workflowId, req.auth.userId);
    const { operation, payload } = req.body;
    if (!allowedOperations.has(operation)) throw createHttpError(400, "Unsupported proposal operation.");
    await validateProposalPayload(operation, payload, req.auth.userId);
    const proposalId = crypto.randomUUID();
    const idempotencyKey = `${workflow.id}:${operation}`;
    const expiresAt = dayjs().add(15, "minute").utc();
    try {
      await query(
        `INSERT INTO action_proposals (id, workflow_id, user_id, operation, payload, idempotency_key, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [proposalId, workflow.id, req.auth.userId, operation, JSON.stringify(payload), idempotencyKey, expiresAt.format("YYYY-MM-DD HH:mm:ss")],
      );
    } catch (error) {
      if (error.code !== "ER_DUP_ENTRY") throw error;
      const [existing] = await query(
        `SELECT id, operation, payload, status, expires_at AS expiresAt
         FROM action_proposals WHERE idempotency_key = ?`,
        [idempotencyKey],
      );
      return res.json({ ...existing, payload: parseJson(existing.payload) });
    }
    const expiresAtIso = expiresAt.toISOString();
    await query(
      `UPDATE agent_workflows SET status = 'waiting_approval', approval_status = 'pending', proposed_action = ? WHERE id = ?`,
      [JSON.stringify({ proposalId, operation, payload, expiresAt: expiresAtIso }), workflow.id],
    );
    res.status(201).json({ id: proposalId, operation, payload, status: "pending", expiresAt: expiresAtIso });
  } catch (error) {
    next(error);
  }
};

export const approveAiProposal = async (req, res, next) => {
  try {
    const result = await executeApprovedProposal({ proposalId: req.params.id, userId: req.auth.userId });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const rejectAiProposal = async (req, res, next) => {
  try {
    const result = await query(
      `UPDATE action_proposals SET status = 'rejected'
       WHERE id = ? AND user_id = ? AND status = 'pending'`,
      [req.params.id, req.auth.userId],
    );
    if (result.affectedRows === 0) throw createHttpError(409, "Proposal was not pending or was not found.");
    const [proposal] = await query("SELECT workflow_id AS workflowId FROM action_proposals WHERE id = ?", [req.params.id]);
    await query(
      `UPDATE agent_workflows SET status = 'rejected', approval_status = 'rejected',
       final_response = 'Proposal rejected. No booking data was changed.', completed_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [proposal.workflowId],
    );
    res.json({ proposalId: req.params.id, status: "rejected", message: "Proposal rejected. No booking data was changed." });
  } catch (error) {
    next(error);
  }
};

export const listAiActivity = async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const rows = await query(
      `SELECT agent_workflows.id AS workflowId,
              agent_workflows.user_request AS userRequest,
              agent_workflows.intent,
              agent_workflows.current_agent AS currentAgent,
              agent_workflows.status,
              agent_workflows.approval_status AS approvalStatus,
              agent_workflows.retry_count AS retryCount,
              agent_workflows.final_response AS finalOutcome,
              agent_workflows.created_at AS createdAt,
              agent_workflows.updated_at AS updatedAt,
              agent_workflows.completed_at AS completedAt,
              COUNT(agent_execution_logs.id) AS eventCount,
              COALESCE(SUM(agent_execution_logs.duration_ms), 0) AS executionDurationMs,
              SUM(CASE WHEN agent_execution_logs.status = 'failed' THEN 1 ELSE 0 END) AS errorCount
       FROM agent_workflows
       LEFT JOIN agent_execution_logs ON agent_execution_logs.workflow_id = agent_workflows.id
       WHERE agent_workflows.user_id = ?
       GROUP BY agent_workflows.id
       ORDER BY agent_workflows.created_at DESC
       LIMIT ${limit}`,
      [req.auth.userId],
    );
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

export const getAiActivity = async (req, res, next) => {
  try {
    const [workflow] = await query(
      `SELECT id AS workflowId, user_request AS userRequest, intent,
              current_agent AS currentAgent, status, approval_status AS approvalStatus,
              retry_count AS retryCount, proposed_action AS proposedAction,
              final_response AS finalOutcome, created_at AS createdAt,
              updated_at AS updatedAt, completed_at AS completedAt
       FROM agent_workflows WHERE id = ? AND user_id = ?`,
      [req.params.id, req.auth.userId],
    );
    if (!workflow) throw createHttpError(404, "Workflow not found.");
    const logs = await query(
      `SELECT id, agent_name AS agentName, event_type AS eventType, status,
              tool_name AS toolName, sanitized_input AS sanitizedInput,
              result, duration_ms AS durationMs, error_message AS errorMessage,
              created_at AS createdAt
       FROM agent_execution_logs WHERE workflow_id = ? ORDER BY created_at, id`,
      [workflow.workflowId],
    );
    const [proposal] = await query(
      `SELECT id, operation, status, expires_at AS expiresAt, executed_at AS executedAt,
              result FROM action_proposals WHERE workflow_id = ? ORDER BY created_at DESC LIMIT 1`,
      [workflow.workflowId],
    );
    res.json({ workflow, logs, proposal: proposal || null });
  } catch (error) {
    next(error);
  }
};
