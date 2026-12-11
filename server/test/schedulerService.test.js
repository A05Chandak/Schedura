import test from "node:test";
import assert from "node:assert/strict";
import { createSlotsForDate } from "../src/services/schedulerService.js";

const mondayRule = [{
  day_of_week: 1,
  is_enabled: true,
  start_time: "09:00:00",
  end_time: "11:00:00"
}];

test("creates deterministic slots inside configured hours", () => {
  const slots = createSlotsForDate({
    date: "2030-01-07",
    timezone: "Asia/Kolkata",
    durationMinutes: 30,
    availabilityRules: mondayRule,
    bookedSlots: [],
    includePast: true
  });
  assert.equal(slots.length, 4);
  assert.deepEqual(slots.map((slot) => slot.label), ["9:00 AM", "9:30 AM", "10:00 AM", "10:30 AM"]);
});

test("excludes an already booked exact slot", () => {
  const initial = createSlotsForDate({
    date: "2030-01-07",
    timezone: "Asia/Kolkata",
    durationMinutes: 30,
    availabilityRules: mondayRule,
    bookedSlots: [],
    includePast: true
  });
  const slots = createSlotsForDate({
    date: "2030-01-07",
    timezone: "Asia/Kolkata",
    durationMinutes: 30,
    availabilityRules: mondayRule,
    bookedSlots: [initial[1].utcStartAt],
    includePast: true
  });
  assert.equal(slots.length, 3);
  assert.equal(slots.some((slot) => slot.utcStartAt === initial[1].utcStartAt), false);
});
