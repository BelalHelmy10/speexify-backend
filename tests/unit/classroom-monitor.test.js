import test from "node:test";
import assert from "node:assert/strict";
import { describeParticipant, recordClassroomSignal } from "../../src/services/classroomMonitorService.js";

const now = Date.parse("2026-11-30T12:00:00Z");
const signal = (state, ageSeconds, extra = {}) => ({ clientId: "device-one", state, issue: null, updatedAt: new Date(now - ageSeconds * 1000), ...extra });

test("presence expires and never claims that an undetected participant is absent", () => {
  assert.equal(describeParticipant([], null, now).status, "not_detected");
  assert.equal(describeParticipant([signal("joined", 30)], null, now).status, "joined");
  assert.equal(describeParticipant([signal("joined", 80)], null, now).status, "not_current");
  assert.equal(describeParticipant([signal("connecting", 5)], null, now).status, "connecting");
});

test("active second device wins over a disconnected device and retains its own reported issue", () => {
  const other = signal("failed", 2, { clientId: "device-two", issue: "network_offline", issueAt: new Date(now - 2000) });
  const active = signal("joined", 10, { issue: "camera_error", issueAt: new Date(now - 10000) });
  const result = describeParticipant([other, active], null, now);
  assert.equal(result.status, "joined");
  assert.equal(result.issue, "camera_error");
});

test("waiting room is a request, and newer connection activity takes precedence", () => {
  const lobby = { status: "WAITING", updatedAt: new Date(now - 5000) };
  assert.equal(describeParticipant([], lobby, now).status, "waiting_requested");
  assert.equal(describeParticipant([signal("joined", 2)], lobby, now).status, "joined");
  assert.equal(describeParticipant([signal("left", 2)], lobby, now).status, "not_current");
});

test("a new connection attempt does not inherit an earlier attempt's error", () => {
  const old = signal("failed", 30, { issue: "network_offline", issueAt: new Date(now - 30000) });
  const retry = signal("connecting", 2, { clientId: "device-two" });
  const result = describeParticipant([old, retry], null, now);
  assert.equal(result.status, "connecting");
  assert.equal(result.issue, null);
});

test("rejected and unknown telemetry cannot create signals", async () => {
  let writes = 0;
  const prisma = { $executeRaw: async () => { writes++; } };
  await recordClassroomSignal(prisma, { sessionId: 1, userId: 2, clientId: "bad", sequence: 1, event: "conference_joined" });
  await recordClassroomSignal(prisma, { sessionId: 1, userId: 2, clientId: "valid-client-id", sequence: 0, event: "conference_joined" });
  await recordClassroomSignal(prisma, { sessionId: 1, userId: 2, clientId: "valid-client-id", sequence: 1, event: "invented" });
  assert.equal(writes, 0);
});
