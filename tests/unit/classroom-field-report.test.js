import test from "node:test";
import assert from "node:assert/strict";
import { parseClassroomEvent, summarizeClassroomEvents } from "../../src/observability/classroomFieldReport.js";

const START = Date.UTC(2026, 11, 1, 10);
const line = (seconds, sessionId, userId, event, details = {}, extra = {}) => `2026-12-01T10:00:00Z [backend] ${JSON.stringify({
  time: START + seconds * 1000, msg: "Classroom client connection event", sessionId, userId, viewUserId: userId, report: { event, details }, ...extra,
})}`;
const summarize = (lines) => summarizeClassroomEvents(lines.map(parseClassroomEvent).filter(Boolean));

test("only real people's classroom events are read", () => {
  assert.equal(parseClassroomEvent("plain text"), null);
  assert.equal(parseClassroomEvent("{broken"), null);
  assert.equal(parseClassroomEvent(JSON.stringify({ msg: "Something else", sessionId: 1, userId: 2 })), null);
  assert.equal(parseClassroomEvent(line(0, 1, 2, "conference_joined", {}, { viewUserId: 9 })), null, "an admin viewing as someone");
  assert.equal(parseClassroomEvent(line(0, 1, 2, "conference_joined")).event, "conference_joined");
});

test("a join counts once, and rebuilding a working call is not a new join", () => {
  const summary = summarize([
    line(0, 1, 7, "jitsi_initializing"),
    line(5, 1, 7, "conference_joined", { elapsedMs: 5000 }),
    line(60, 1, 7, "call_rejoining"),
    line(62, 1, 7, "jitsi_initializing"),
    line(66, 1, 7, "conference_joined", { elapsedMs: 4000 }),
    // Someone else, who never got in, even after a second try.
    line(0, 1, 8, "jitsi_initializing"),
    line(40, 1, 8, "connection_failed", { reason: "video_access_denied" }),
    line(50, 1, 8, "jitsi_initializing"),
    // The first person comes back much later.
    line(3600, 1, 7, "jitsi_initializing"),
    line(3609, 1, 7, "conference_joined", { elapsedMs: 9000 }),
  ]);
  assert.equal(summary.joins.tried, 3);
  assert.equal(summary.joins.successPercent, 66.7);
  assert.equal(summary.joins.medianMs, 5000);
  assert.equal(summary.joins.within8sPercent, 50);
  assert.equal(summary.automaticRejoins, 1);
  assert.equal(summary.lessonsWithAutomaticRejoinPercent, 100);
  assert.deepEqual(summary.failures, { video_access_denied: 1 });
  assert.equal(summary.joins.enoughData, false);
});

test("interruptions that never ended are not hidden by the ones that did", () => {
  const summary = summarize([
    line(0, 1, 7, "media_interrupted"),
    line(9, 1, 7, "media_restored", { elapsedMs: 9000 }),
    line(20, 1, 7, "media_interrupted"),
    line(0, 2, 8, "media_restored", { elapsedMs: 1 }),
  ]);
  assert.deepEqual(
    [summary.interruptions.started, summary.interruptions.restored, summary.interruptions.p95Ms],
    [2, 1, 9000]
  );
  assert.equal(summary.lessons, 2);
});

test("the report contains no names or ids, and an empty one says so", () => {
  const text = JSON.stringify(summarize([
    line(0, 987654, 123456, "camera_error", { name: "Sara" }),
    line(1, 987654, 123456, "connection_failed", { reason: "Sara 123456" }),
  ]));
  for (const secret of ["987654", "123456", "Sara"]) assert.ok(!text.includes(secret));
  const empty = summarizeClassroomEvents([]);
  assert.equal(empty.joins.successPercent, null);
  assert.equal(empty.joins.p95Ms, null);
});
