import test from "node:test";
import assert from "node:assert/strict";
import { describeParticipant, recordClassroomSignal, signalFor } from "../../src/services/classroomMonitorService.js";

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

test("the ready check shows as its own status, before the call", () => {
  assert.equal(describeParticipant([signal("checking", 10)], null, now).status, "checking");
  assert.equal(describeParticipant([signal("checking", 90)], null, now).status, "not_current");
  // Joined the call after the ready check: the call's row wins.
  const check = signal("checking", 20);
  const call = signal("joined", 3, { clientId: "device-two" });
  assert.equal(describeParticipant([check, call], null, now).status, "joined");
});

test("camera and microphone problems keep their cause and device", () => {
  assert.deepEqual(signalFor({ event: "camera_error", reason: "blocked", cause: "blocked", device: "Chrome · Android" }), {
    state: "device", issue: "camera_error", issueCause: "blocked", issueDevice: "Chrome · Android",
  });
  assert.deepEqual(signalFor({ event: "ready_check_opened" }), { state: "checking", issue: null, issueCause: null, issueDevice: null });
  // Unknown causes and odd device text are dropped, not stored.
  const odd = signalFor({ event: "microphone_error", cause: "<script>", device: "<b>Chrome</b>" });
  assert.equal(odd.issue, "microphone_error");
  assert.equal(odd.issueCause, null);
  assert.equal(odd.issueDevice, null);
  // Only device problems carry a cause.
  assert.equal(signalFor({ event: "connection_failed", reason: "network_offline", cause: "blocked", device: "Chrome · Mac" }).issueCause, null);

  const row = signal("checking", 5, { issue: "camera_error", issueCause: "system", issueDevice: "Safari · Mac", issueAt: new Date(now - 5000) });
  const result = describeParticipant([row], null, now);
  assert.equal(result.issue, "camera_error");
  assert.equal(result.issueCause, "system");
  assert.equal(result.issueDevice, "Safari · Mac");
});

test("ready check events are stored", async () => {
  let writes = 0;
  // Counts inserts only; the hourly cleanup is another query.
  const prisma = { $executeRaw: async (strings) => { if (strings.join("").includes("INSERT")) writes++; } };
  await recordClassroomSignal(prisma, { sessionId: 1, userId: 2, clientId: "valid-client-id", sequence: 1, event: "ready_check_opened" });
  await recordClassroomSignal(prisma, { sessionId: 1, userId: 2, clientId: "valid-client-id", sequence: 2, event: "camera_error", cause: "in_use", device: "Edge · Windows" });
  assert.equal(writes, 2);
});
