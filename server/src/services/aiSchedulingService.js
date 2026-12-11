import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import { getConnection } from "../config/db.js";
import { createSlotsForDate } from "./schedulerService.js";
import { createHttpError } from "../utils/http.js";

dayjs.extend(utc);
dayjs.extend(timezone);

const parseJson = (value) => (typeof value === "string" ? JSON.parse(value) : value);

const loadEvent = async (connection, userId, slug) => {
  const [rows] = await connection.execute(
    `SELECT event_types.id, event_types.name, event_types.slug,
            event_types.duration_minutes AS durationMinutes,
            event_types.location, availability_settings.timezone
     FROM event_types
     INNER JOIN availability_settings ON availability_settings.user_id = event_types.user_id
     WHERE event_types.user_id = ? AND event_types.slug = ? AND event_types.is_active = TRUE
     LIMIT 1`,
    [userId, slug],
  );
  if (!rows[0]) throw createHttpError(404, "Event type not found or inactive.");
  return rows[0];
};

const validateSlot = async ({ connection, userId, event, date, startAt, excludeMeetingId = null }) => {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !startAt) {
    throw createHttpError(400, "A valid date and start time are required.");
  }

  const start = dayjs(startAt);
  if (!start.isValid() || start.tz(event.timezone).format("YYYY-MM-DD") !== date) {
    throw createHttpError(400, "The proposed start time does not match the requested date.");
  }

  const [availabilityRules] = await connection.execute(
    `SELECT day_of_week, is_enabled, start_time, end_time
     FROM availability_rules WHERE user_id = ? ORDER BY day_of_week`,
    [userId],
  );
  const candidateSlots = createSlotsForDate({
    date,
    timezone: event.timezone,
    durationMinutes: event.durationMinutes,
    availabilityRules,
    bookedSlots: [],
    includePast: false
  });
  const selected = candidateSlots.find((slot) => dayjs(slot.startAt).valueOf() === start.valueOf());
  if (!selected) throw createHttpError(409, "The proposed time is outside availability or is now in the past.");

  const utcStart = start.utc().format("YYYY-MM-DD HH:mm:ss");
  const utcEnd = start.add(event.durationMinutes, "minute").utc().format("YYYY-MM-DD HH:mm:ss");
  const [conflicts] = await connection.execute(
    `SELECT id FROM meetings
     WHERE host_user_id = ? AND status = 'scheduled'
       AND start_at < ? AND end_at > ?
       AND (? IS NULL OR id <> ?)
     LIMIT 1`,
    [userId, utcEnd, utcStart, excludeMeetingId, excludeMeetingId],
  );
  if (conflicts.length > 0) throw createHttpError(409, "That time now conflicts with another scheduled meeting.");

  return { utcStart, utcEnd, selected };
};

const bookingResult = (meeting, operation) => ({
  operation,
  meetingId: meeting.id,
  eventName: meeting.eventName,
  slug: meeting.slug,
  startAt: dayjs.utc(meeting.startAt).toISOString(),
  endAt: dayjs.utc(meeting.endAt).toISOString(),
  inviteeName: meeting.inviteeName,
  inviteeEmail: meeting.inviteeEmail,
  location: meeting.location,
  status: meeting.status
});

const loadMeetingResult = async (connection, meetingId, userId) => {
  const [rows] = await connection.execute(
    `SELECT meetings.id, meetings.start_at AS startAt, meetings.end_at AS endAt,
            meetings.invitee_name AS inviteeName, meetings.invitee_email AS inviteeEmail,
            meetings.status, event_types.name AS eventName, event_types.slug, event_types.location
     FROM meetings INNER JOIN event_types ON event_types.id = meetings.event_type_id
     WHERE meetings.id = ? AND meetings.host_user_id = ? LIMIT 1`,
    [meetingId, userId],
  );
  return rows[0];
};

export const executeApprovedProposal = async ({ proposalId, userId }) => {
  const connection = await getConnection();
  const lockName = `schedura:booking:user:${userId}`;
  let lockAcquired = false;
  let transactionStarted = false;

  try {
    const [lockRows] = await connection.execute("SELECT GET_LOCK(?, 5) AS acquired", [lockName]);
    lockAcquired = Number(lockRows[0]?.acquired) === 1;
    if (!lockAcquired) throw createHttpError(503, "Scheduling is busy. Please try approving again.");

    await connection.beginTransaction();
    transactionStarted = true;
    const [proposalRows] = await connection.execute(
      `SELECT id, workflow_id AS workflowId, operation, payload, status, expires_at AS expiresAt,
              (expires_at < UTC_TIMESTAMP()) AS isExpired, result
       FROM action_proposals WHERE id = ? AND user_id = ? FOR UPDATE`,
      [proposalId, userId],
    );
    const proposal = proposalRows[0];
    if (!proposal) throw createHttpError(404, "Proposal not found.");
    if (proposal.status === "executed") {
      await connection.commit();
      transactionStarted = false;
      return { proposalId, status: "executed", result: parseJson(proposal.result), idempotentReplay: true };
    }
    if (proposal.status !== "pending") throw createHttpError(409, `Proposal is ${proposal.status}.`);
    if (proposal.isExpired) {
      await connection.execute("UPDATE action_proposals SET status = 'expired' WHERE id = ?", [proposalId]);
      await connection.execute(
        "UPDATE agent_workflows SET status = 'expired', approval_status = 'expired', completed_at = UTC_TIMESTAMP() WHERE id = ?",
        [proposal.workflowId],
      );
      await connection.commit();
      transactionStarted = false;
      throw createHttpError(409, "This proposal expired. Ask the copilot to create a fresh proposal.");
    }

    const payload = parseJson(proposal.payload);
    let result;

    if (proposal.operation === "create_booking") {
      const event = await loadEvent(connection, userId, payload.slug);
      const slot = await validateSlot({ connection, userId, event, date: payload.date, startAt: payload.startAt });
      const [insertResult] = await connection.execute(
        `INSERT INTO meetings (event_type_id, host_user_id, invitee_name, invitee_email, invitee_notes, start_at, end_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled')`,
        [event.id, userId, payload.inviteeName.trim(), payload.inviteeEmail.trim(), payload.inviteeNotes || null, slot.utcStart, slot.utcEnd],
      );
      result = bookingResult({
        id: insertResult.insertId,
        eventName: event.name,
        slug: event.slug,
        startAt: slot.utcStart,
        endAt: slot.utcEnd,
        inviteeName: payload.inviteeName.trim(),
        inviteeEmail: payload.inviteeEmail.trim(),
        location: event.location,
        status: "scheduled"
      }, proposal.operation);
    } else if (proposal.operation === "cancel_booking") {
      const [meetingRows] = await connection.execute(
        "SELECT id FROM meetings WHERE id = ? AND host_user_id = ? AND status = 'scheduled' FOR UPDATE",
        [payload.bookingId, userId],
      );
      if (!meetingRows[0]) throw createHttpError(404, "Meeting not found or already cancelled.");
      await connection.execute(
        "UPDATE meetings SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP() WHERE id = ? AND host_user_id = ?",
        [payload.bookingId, userId],
      );
      const meeting = await loadMeetingResult(connection, payload.bookingId, userId);
      result = bookingResult(meeting, proposal.operation);
    } else if (proposal.operation === "reschedule_booking") {
      const [meetingRows] = await connection.execute(
        `SELECT meetings.id, event_types.slug
         FROM meetings INNER JOIN event_types ON event_types.id = meetings.event_type_id
         WHERE meetings.id = ? AND meetings.host_user_id = ? AND meetings.status = 'scheduled' FOR UPDATE`,
        [payload.bookingId, userId],
      );
      const currentMeeting = meetingRows[0];
      if (!currentMeeting) throw createHttpError(404, "Meeting not found or already cancelled.");
      const event = await loadEvent(connection, userId, currentMeeting.slug);
      const slot = await validateSlot({
        connection,
        userId,
        event,
        date: payload.date,
        startAt: payload.startAt,
        excludeMeetingId: payload.bookingId
      });
      await connection.execute(
        `UPDATE meetings SET start_at = ?, end_at = ?, cancelled_at = NULL
         WHERE id = ? AND host_user_id = ?`,
        [slot.utcStart, slot.utcEnd, payload.bookingId, userId],
      );
      const meeting = await loadMeetingResult(connection, payload.bookingId, userId);
      result = bookingResult(meeting, proposal.operation);
    } else {
      throw createHttpError(400, "Unsupported proposal operation.");
    }

    const notificationCopy = {
      create_booking: ["Booking created", `${result.eventName} was scheduled successfully.`],
      cancel_booking: ["Booking cancelled", `${result.eventName} was cancelled successfully.`],
      reschedule_booking: ["Booking rescheduled", `${result.eventName} was moved successfully.`]
    }[proposal.operation];
    await connection.execute(
      `INSERT INTO notifications (user_id, workflow_id, type, title, message)
       VALUES (?, ?, ?, ?, ?)`,
      [userId, proposal.workflowId, proposal.operation, notificationCopy[0], notificationCopy[1]],
    );
    await connection.execute(
      `UPDATE action_proposals SET status = 'executed', executed_at = UTC_TIMESTAMP(), result = ? WHERE id = ?`,
      [JSON.stringify(result), proposalId],
    );
    await connection.execute(
      `UPDATE agent_workflows
       SET status = 'completed', current_agent = 'notification', approval_status = 'approved',
           final_response = ?, completed_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [notificationCopy[1], proposal.workflowId],
    );
    await connection.execute(
      `INSERT INTO agent_execution_logs
       (workflow_id, agent_name, event_type, status, tool_name, sanitized_input, result)
       VALUES (?, 'backend_execution', 'tool_completed', 'completed', ?, ?, ?)`,
      [proposal.workflowId, `execute_approved_${proposal.operation}`, JSON.stringify({ proposalId }), JSON.stringify(result)],
    );
    await connection.commit();
    transactionStarted = false;
    return { proposalId, status: "executed", result, idempotentReplay: false };
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    if (error.code === "ER_DUP_ENTRY") throw createHttpError(409, "That slot was booked while the proposal was awaiting approval.");
    throw error;
  } finally {
    if (lockAcquired) await connection.execute("SELECT RELEASE_LOCK(?)", [lockName]);
    connection.release();
  }
};
