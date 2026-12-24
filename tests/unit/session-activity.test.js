import test from "node:test";
import assert from "node:assert/strict";
import { lessonLink, lessonLinksFor, openLessonLink, readLessonLinkToken } from "../../src/services/sessionActivity.js";
import { readTrialJoinToken } from "../../src/services/trialJoinLinks.js";

const MEET = "https://meet.google.com/abc-defg-hij";
const START = new Date("2026-12-24T15:30:00Z");
const NOW = new Date("2026-12-24T15:29:00Z");
const lesson = (more = {}) => ({
  id: 559, status: "scheduled", startAt: START, endAt: new Date("2026-12-24T16:00:00Z"), userId: 333, teacherId: 138,
  joinUrl: null, backupMeetingUrl: null, meeting: { url: MEET, active: true }, participants: [], ...more,
});
function world(session = lesson()) {
  const saved = new Map();
  return {
    saved,
    rows: () => [...saved.values()].map(([, sessionId, userId, action, , source]) => ({ sessionId, userId, action, source })),
    session: { findUnique: async ({ where }) => (session?.id === where.id ? session : null) },
    $executeRaw: async (_sql, ...values) => { if (!saved.has(values[0])) saved.set(values[0], values); return 1; },
  };
}
const link = (userId = 333, more = {}) => new URL(lessonLink({ sessionId: 559, userId, source: "email", meetUrl: MEET, ...more }));
const token = (userId) => link(userId).pathname.split("/").at(-1);
const open = (db, userId, more = {}) => openLessonLink(token(userId), { source: "email", byPerson: true, db, now: NOW, ...more });

test("a link names one person's lesson, says how it was sent, and can't be made up", () => {
  const url = link();
  assert.match(url.pathname, /^\/go\/559-333-[A-Za-z0-9_-]{16}$/);
  assert.equal(url.search, "?s=email&m=abc-defg-hij");
  assert.equal(link(333, { meetUrl: null }).search, "?s=email");
  assert.deepEqual(readLessonLinkToken(token(333)), { sessionId: 559, userId: 333 });
  // Someone else's number, another lesson, a cut-off link, nothing.
  for (const bad of [token(333).replace("-333-", "-138-"), token(333).replace("559-", "560-"), token(333).slice(0, -1), "", null, "559-333"]) assert.equal(readLessonLinkToken(bad), null);
  assert.equal(readTrialJoinToken(token(333)), null, "it never signs anyone in");
  assert.equal(lessonLink({ sessionId: 0, userId: 1, source: "email" }), null);
});

test("opening it goes to the lesson's Google Meet and saves who, when and from where", async () => {
  const db = world();
  assert.deepEqual(await open(db, 333), { url: MEET, joined: true });
  assert.deepEqual(await open(db, 138, { source: "shared" }), { url: MEET, joined: true });
  assert.deepEqual(db.rows(), [
    { sessionId: 559, userId: 333, action: "join", source: "email" },
    { sessionId: 559, userId: 138, action: "join", source: "shared" },
  ]);
  assert.deepEqual([...db.saved.values()][0][4], NOW);
  // Two taps are one click; coming back later is another.
  await open(db, 333, { now: new Date(NOW.getTime() + 900) });
  assert.equal(db.saved.size, 2);
  await open(db, 333, { now: new Date(NOW.getTime() + 5 * 60_000) });
  assert.equal(db.saved.size, 3);
  // A source we don't know is still a click.
  await open(db, 333, { source: "x'; drop", now: new Date(NOW.getTime() + 9 * 60_000) });
  assert.equal(db.rows().at(-1).source, "shared");
});

test("previews and people trying someone else's link are passed on but not saved", async () => {
  const db = world();
  assert.equal((await open(db, 333, { byPerson: false })).url, MEET);
  assert.equal((await open(db, 333, { viewer: { id: 1, role: "admin" } })).url, MEET);
  assert.equal((await open(db, 333, { viewer: { id: 138, role: "teacher" } })).url, MEET);
  assert.equal(db.saved.size, 0);
  await open(db, 138, { viewer: { id: 138, role: "teacher" } });
  await open(db, 333, { viewer: { id: 333, role: "learner" } });
  assert.equal(db.saved.size, 2);
});

test("it follows the lesson: moved, outside link, classroom, cancelled, over", async () => {
  const backup = "https://meet.google.com/zzz-zzzz-zzz";
  const where = async (more, now = NOW) => { const db = world(lesson(more)); const { url } = await open(db, 333, { now }); return [url, db.saved.size]; };
  assert.deepEqual(await where({ backupMeetingUrl: backup }), [backup, 1]);
  assert.deepEqual(await where({ meeting: { url: MEET, active: false } }), ["/classroom/559", 1]);
  assert.deepEqual(await where({ meeting: null, joinUrl: "https://zoom.test/j/1" }), ["https://zoom.test/j/1", 1]);
  assert.deepEqual(await where({ status: "canceled" }), ["/dashboard/sessions/559", 0]);
  // Marked done early, someone who dropped out can still get back in.
  assert.deepEqual(await where({ status: "completed" }), [MEET, 1]);
  assert.deepEqual(await where({}, new Date("2026-12-24T16:59:00Z")), [MEET, 1]);
  assert.deepEqual(await where({}, new Date("2026-12-24T17:01:00Z")), ["/dashboard/sessions/559", 0]);
});

test("only people on the lesson, and a failed save never stops them joining", async () => {
  assert.deepEqual(await open(world(lesson({ userId: 7 })), 333), { error: "invalid" });
  assert.deepEqual(await open(world(lesson({ userId: null, participants: [{ userId: 333, status: "canceled" }] })), 333), { error: "invalid" });
  assert.deepEqual(await open(world(null), 333), { error: "invalid" });
  assert.equal((await open(world(lesson({ userId: null, participants: [{ userId: 333, status: "booked" }] })), 333)).url, MEET);
  const errors = [];
  const down = { ...world(), $executeRaw: async () => { throw new Error("database away"); } };
  assert.equal((await open(down, 333, { onError: (err) => errors.push(err.message) })).url, MEET);
  assert.deepEqual(errors, ["database away"]);
});

test("links to send by hand: one for each person, only while the lesson is coming", () => {
  const people = [{ id: 138, name: "Ahmed" }, null, { id: 333, name: "", email: "r@example.test" }];
  const links = lessonLinksFor(lesson(), people);
  assert.deepEqual(links.map(({ userId, name, role }) => [userId, name, role]), [[138, "Ahmed", "coach"], [333, "r@example.test", "learner"]]);
  assert.match(links[1].url, /\/go\/559-333-[\w-]{16}\?s=shared&m=abc-defg-hij$/);
  assert.deepEqual(lessonLinksFor(lesson({ status: "canceled" }), people), []);
});

test("booking and reminder emails carry each person's own link, never Google's", async () => {
  const { buildSessionReminder } = await import("../../src/services/sessionReminderService.js");
  const session = { ...lesson(), title: "A1", type: "ONE_ON_ONE", isTrial: false, teacher: { name: "Ahmed" } };
  for (const [id, role] of [[333, "learner"], [138, "teacher"]]) {
    const { html } = buildSessionReminder(session, { id, role, name: "N", timezone: "Africa/Cairo", language: "ar" }, "1h");
    assert.match(html, new RegExp(`/go/559-${id}-[\\w-]{16}\\?s=email&amp;m=abc-defg-hij"`));
    assert.doesNotMatch(html, /meet\.google\.com/);
  }
  const { html } = buildSessionReminder({ ...session, meeting: null }, { id: 333, role: "learner", name: "N", timezone: "Africa/Cairo" }, "1h");
  assert.doesNotMatch(html, /\/go\//);
});
