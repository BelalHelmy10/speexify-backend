// Lessons on Google Meet: each one gets its own link, the link follows the
// lesson, and whenever there is no link in time the lesson is simply in the
// Speexify classroom.
import test from "node:test";
import assert from "node:assert/strict";
import { meetLinksDb } from "../fixtures/meetLinksDb.js";
import { pretendGoogle } from "../fixtures/pretendGoogle.js";

process.env.GOOGLE_MEET_CLIENT_ID = "client-id";
process.env.GOOGLE_MEET_CLIENT_SECRET = "client-secret-for-tests";

const { syncMeetLinks, applyMeetMode, makeTestLink, sealRefreshToken } = await import("../../src/services/meetLinks.js");
const { createGoogleCalendar } = await import("../../src/services/googleCalendarMeet.js");
const { lessonMeetUrl, withLessonCall } = await import("../../src/lib/lessonCall.js");

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const START = new Date("2027-01-10T08:00:00Z");

function world({ mode = "chosen", lessons = [], coaches = [] } = {}) {
  const users = [
    { id: 1, role: "teacher", isDisabled: false, googleMeetEmail: "mona@gmail.test", callsOnMeet: true },
    { id: 2, role: "teacher", isDisabled: false, googleMeetEmail: "sam@gmail.test", callsOnMeet: false },
    { id: 3, role: "teacher", isDisabled: false, googleMeetEmail: null, callsOnMeet: false },
    ...coaches,
  ];
  const db = meetLinksDb({ users, sessions: [], settings: { mode, refreshToken: sealRefreshToken("lasting-secret"), pausedUntil: null, problem: null, problemAt: null } });
  const google = pretendGoogle();
  const calendar = createGoogleCalendar({ refreshToken: "lasting-secret", fetchImpl: google.fetch });
  const alerts = [];
  const state = { now: new Date(START) };
  const book = (id, after, more = {}) => {
    const startAt = new Date(state.now.getTime() + after);
    db.tables.session.push({ id, type: "ONE_ON_ONE", status: "scheduled", teacherId: 1, userId: 90, joinUrl: null, startAt, endAt: new Date(startAt.getTime() + 30 * MIN), ...more });
    return db.tables.session.at(-1);
  };
  lessons.forEach(([id, after, more]) => book(id, after, more));
  const run = (options = {}) => syncMeetLinks({ db, calendar, now: state.now, pause: async () => {}, alert: async (a) => { alerts.push(a); }, ...options });
  const later = (ms) => { state.now = new Date(state.now.getTime() + ms); };
  return { db, google, alerts, state, book, run, later, isOnMeet: (id) => Boolean(db.linkOf(id)?.active) };
}

test("switched off, nothing is made and nothing is asked of Google", async () => {
  const w = world({ mode: "off", lessons: [[10, DAY]] });
  await w.run();
  assert.equal(w.google.requests.length, 0);
  assert.equal(w.db.tables.sessionMeeting.length, 0);
});

test("before an account is connected, nothing happens", async () => {
  const w = world({ lessons: [[10, DAY]] });
  w.db.tables.meetLinkSettings = [];
  assert.deepEqual(await w.run(), { made: 0, updated: 0, removed: 0, failed: 0 });
});

test("each lesson of a chosen coach gets its own link, and the coach is invited", async () => {
  const w = world({ lessons: [[10, DAY], [11, 2 * DAY]] });
  const done = await w.run();
  assert.equal(done.made, 2);
  const [first, second] = [w.db.linkOf(10), w.db.linkOf(11)];
  assert.match(first.url, /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/);
  assert.notEqual(first.url, second.url);
  assert.ok(first.active && second.active);

  const event = w.google.liveEvents()[0];
  assert.deepEqual(event.attendees, [{ email: "mona@gmail.test" }]);
  assert.equal(event.guestsCanSeeOtherGuests, false);
  assert.equal(event.summary, "Speexify lesson");
  assert.match(event.id, /^[a-v0-9]{5,1024}$/);
  const request = w.google.requests.find((r) => r.method === "POST" && r.url.pathname.endsWith("/events"));
  assert.equal(request.url.searchParams.get("conferenceDataVersion"), "1");
  assert.equal(request.url.searchParams.get("sendUpdates"), "none");
});

test("only one-to-one lessons of coaches who are on Google Meet, in the next two weeks", async () => {
  const w = world({ lessons: [
    [10, DAY, { teacherId: 2 }], [11, DAY, { teacherId: 3 }], [12, DAY, { type: "GROUP" }], [13, DAY, { type: "TRAINING" }],
    [14, DAY, { joinUrl: "https://zoom.test/j/1" }], [15, 15 * DAY], [16, DAY, { status: "canceled" }], [17, DAY, { teacherId: null }],
  ] });
  await w.run();
  assert.equal(w.google.liveEvents().length, 0);
  // Everyone means every coach with a Google address, not one without.
  w.db.tables.meetLinkSettings[0].mode = "everyone";
  await w.run();
  assert.equal(w.isOnMeet(10), true);
  assert.equal(w.db.linkOf(11), null);
  // The far lesson gets its link once it is two weeks away.
  w.later(DAY + HOUR);
  await w.run();
  assert.equal(w.isOnMeet(15), true);
});

test("a few links at a time, soonest lesson first", async () => {
  const w = world({ lessons: Array.from({ length: 12 }, (_, i) => [100 + i, (12 - i) * HOUR]) });
  assert.equal((await w.run()).made, 5);
  assert.deepEqual([111, 110, 109, 108, 107].map(w.isOnMeet), [true, true, true, true, true]);
  assert.equal(w.isOnMeet(100), false);
  await w.run();
  await w.run();
  assert.equal(w.google.liveEvents().length, 12);
});

test("lessons scheduled long before it was switched on get their links too, months ahead included", async () => {
  // About what the real calendar holds: 260 lessons over the next five months.
  const lessons = Array.from({ length: 260 }, (_, i) => [1000 + i, HOUR + Math.floor(i ** 1.6) * 8 * MIN * 4]);
  const w = world({ mode: "off", lessons });
  await w.run();
  assert.equal(w.google.requests.length, 0);
  const furthest = lessons.at(-1)[1] / DAY;
  assert.ok(furthest > 120 && furthest < 200, String(furthest));

  w.db.tables.meetLinkSettings[0].mode = "chosen";
  // The first evening: every lesson of the next two weeks, soonest first.
  const near = lessons.filter(([, after]) => after <= 14 * DAY).map(([id]) => id);
  assert.ok(near.length > 40);
  for (let i = 0; i < Math.ceil(near.length / 5); i += 1) await w.run();
  assert.ok(near.every(w.isOnMeet));

  // Then each of the others two weeks before its day, with nobody doing anything.
  for (let day = 1; day <= furthest; day += 1) {
    w.later(DAY);
    for (let i = 0; i < 4; i += 1) await w.run();
    const due = w.db.tables.session.filter((s) => s.startAt > w.state.now && s.startAt - w.state.now <= 13 * DAY);
    assert.ok(due.every((s) => w.isOnMeet(s.id)), `day ${day}`);
  }
  assert.equal(new Set(lessons.map(([id]) => w.db.linkOf(id).url)).size, 260);
});

test("lessons of a coach who left Google Meet don't hold up the others", async () => {
  const w = world({ lessons: Array.from({ length: 8 }, (_, i) => [100 + i, HOUR + i * MIN]) });
  w.google.failNext = Array(5).fill({ status: 500, reason: "backendError" });
  await w.run();
  w.db.tables.user[0].callsOnMeet = false;
  w.db.tables.user[1].callsOnMeet = true;
  w.book(200, DAY, { teacherId: 2 });
  w.later(5 * MIN);
  await w.run();
  assert.equal(w.isOnMeet(200), true);
  assert.equal(w.isOnMeet(100), false);
});

test("a lesson about to start stays in the classroom, and so does one whose link came late", async () => {
  const w = world({ lessons: [[10, 9 * MIN], [11, 14 * MIN]] });
  w.google.slowLink = true;
  await w.run();
  assert.equal(w.db.linkOf(10), null);
  w.google.slowLink = false;
  w.later(5 * MIN);
  await w.run();
  assert.equal(w.isOnMeet(11), false);
});

test("a moved lesson keeps its link and Google learns the new time", async () => {
  const w = world({ lessons: [[10, DAY]] });
  await w.run();
  const { url } = w.db.linkOf(10);
  const session = w.db.tables.session[0];
  session.startAt = new Date(session.startAt.getTime() + 3 * HOUR);
  session.endAt = new Date(session.endAt.getTime() + 3 * HOUR);
  assert.equal((await w.run()).updated, 1);
  assert.equal(w.db.linkOf(10).url, url);
  assert.equal(w.google.liveEvents()[0].start.dateTime, session.startAt.toISOString());
  assert.equal((await w.run()).updated, 0);
});

test("a new coach is invited and the old one is taken off, before the link is used again", async () => {
  const w = world({ mode: "everyone", lessons: [[10, DAY]] });
  await w.run();
  w.db.tables.session[0].teacherId = 2;
  // While Google can't be told, the new coach would have to ask to come in.
  w.google.failNext = [{ status: 500, reason: "backendError" }];
  await w.run();
  assert.equal(w.isOnMeet(10), false);
  w.later(5 * MIN);
  await w.run();
  assert.equal(w.isOnMeet(10), true);
  assert.deepEqual(w.google.liveEvents()[0].attendees, [{ email: "sam@gmail.test" }]);
});

test("a coach with no Google address takes the lesson back to the classroom", async () => {
  const w = world({ mode: "everyone", lessons: [[10, DAY]] });
  await w.run();
  w.db.tables.session[0].teacherId = 3;
  await w.run();
  assert.equal(w.isOnMeet(10), false);
});

test("cancelled and deleted lessons lose their Google event", async () => {
  const w = world({ lessons: [[10, DAY], [11, DAY]] });
  await w.run();
  w.db.tables.session[0].status = "canceled";
  w.db.removeSession(11);
  assert.equal((await w.run()).removed, 2);
  assert.equal(w.google.liveEvents().length, 0);
  assert.equal(w.db.tables.sessionMeeting.length, 0);
});

test("an answer lost on the way never makes a second link", async () => {
  const w = world({ lessons: [[10, DAY]] });
  w.google.failNext = [{ cutOff: true }];
  assert.equal((await w.run()).failed, 1);
  assert.equal(w.isOnMeet(10), false);
  w.db.tables.session[0].startAt = new Date(w.db.tables.session[0].startAt.getTime() + HOUR);
  w.later(5 * MIN);
  await w.run();
  assert.equal(w.isOnMeet(10), true);
  assert.equal(w.google.liveEvents().length, 1);
  assert.equal(w.google.liveEvents()[0].start.dateTime, w.db.tables.session[0].startAt.toISOString());
});

test("an event deleted by hand in Google Calendar is replaced", async () => {
  const w = world({ lessons: [[10, DAY]] });
  await w.run();
  const before = w.db.linkOf(10).url;
  w.google.liveEvents()[0].status = "cancelled";
  w.db.tables.session[0].startAt = new Date(w.db.tables.session[0].startAt.getTime() + HOUR);
  await w.run();
  assert.equal(w.isOnMeet(10), false);
  await w.run();
  assert.equal(w.isOnMeet(10), true);
  assert.notEqual(w.db.linkOf(10).url, before);
});

test("the team hears once about a lesson with no link, and Speexify keeps trying", async () => {
  const w = world({ lessons: [[10, DAY]] });
  w.google.failNext = Array(6).fill({ status: 500, reason: "backendError" });
  for (let i = 0; i < 6; i += 1) { await w.run(); w.later(61 * MIN); }
  assert.equal(w.alerts.length, 1);
  assert.equal(w.alerts[0].data.sessionId, 10);
  await w.run();
  assert.equal(w.isOnMeet(10), true);
});

test("when Google ends the connection, links already made still work and the team hears once", async () => {
  const w = world({ lessons: [[10, DAY]] });
  await w.run();
  w.book(11, DAY);
  w.google.signedOut = true;
  const calendar = createGoogleCalendar({ refreshToken: "lasting-secret", fetchImpl: w.google.fetch });
  await w.run({ calendar });
  w.later(31 * MIN);
  await w.run({ calendar });
  assert.equal(w.alerts.length, 1);
  assert.equal(w.db.tables.meetLinkSettings[0].problem, "reconnect");
  assert.deepEqual([w.isOnMeet(10), w.isOnMeet(11)], [true, false]);
  w.google.signedOut = false;
  w.later(31 * MIN);
  await w.run({ calendar });
  assert.equal(w.isOnMeet(11), true);
  assert.equal(w.db.tables.meetLinkSettings[0].problem, null);
});

test("when Google asks to slow down, the job waits", async () => {
  const w = world({ lessons: [[10, DAY], [11, DAY]] });
  w.google.failNext = [{ status: 403, reason: "quotaExceeded" }];
  await w.run();
  const asked = w.google.requests.length;
  w.later(MIN);
  await w.run();
  assert.equal(w.google.requests.length, asked);
  assert.equal(w.alerts.length, 0);
  w.later(15 * MIN);
  assert.equal((await w.run()).made, 2);
});

test("turning it off moves lessons that haven't started, never a running one", async () => {
  const w = world({ lessons: [[10, 20 * MIN], [11, 25 * MIN], [12, DAY]] });
  await w.run();
  w.later(21 * MIN);
  await applyMeetMode({ db: w.db, mode: "off", now: w.state.now });
  assert.deepEqual([10, 11, 12].map(w.isOnMeet), [true, false, false]);
});

test("a lesson the coach brought back to the classroom stays there", async () => {
  const w = world({ lessons: [[10, 20 * MIN]] });
  await w.run();
  Object.assign(w.db.linkOf(10), { active: false, movedBackAt: w.state.now });
  await w.run();
  assert.equal(w.isOnMeet(10), false);
});

test("a test link belongs to no lesson and is cleaned up after a few hours", async () => {
  const w = world();
  const calendar = createGoogleCalendar({ refreshToken: "lasting-secret", fetchImpl: w.google.fetch });
  const url = await makeTestLink({ db: w.db, coachEmail: "mona@gmail.test", now: w.state.now, calendar, pause: async () => {} });
  assert.match(url, /^https:\/\/meet\.google\.com\//);
  await w.run();
  assert.equal(w.google.liveEvents().length, 1);
  w.later(4 * HOUR);
  await w.run();
  assert.equal(w.google.liveEvents().length, 0);
});

test("what learners and coaches read about the lesson", () => {
  const url = "https://meet.google.com/abc-defg-hij";
  const lesson = { id: 1, backupMeetingUrl: null, meeting: { url, active: true, coachEmail: "mona@gmail.test" } };
  assert.equal(lessonMeetUrl(lesson), url);
  assert.deepEqual(withLessonCall(lesson), { id: 1, backupMeetingUrl: url, onMeet: true });
  assert.equal(withLessonCall(lesson, { forCoach: true }).meetAccount, "mona@gmail.test");
  // Not in use: nobody sees the link.
  assert.deepEqual(withLessonCall({ ...lesson, meeting: { ...lesson.meeting, active: false } }, { forCoach: true }), { id: 1, backupMeetingUrl: null, onMeet: false });
  // Moved to the coach's own link after a problem: that one is used.
  const moved = withLessonCall({ ...lesson, backupMeetingUrl: "https://meet.google.com/zzz-zzzz-zzz" }, { forCoach: true });
  assert.deepEqual(moved, { id: 1, backupMeetingUrl: "https://meet.google.com/zzz-zzzz-zzz", onMeet: false });
  assert.equal(withLessonCall(null), null);
});
