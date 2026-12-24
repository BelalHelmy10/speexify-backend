// Lessons on Google Meet: each one gets its own link, the link follows the
// lesson, and whenever there is no link in time the lesson is simply in the
// Speexify classroom.
import test from "node:test";
import assert from "node:assert/strict";
import { meetLinksDb } from "../fixtures/meetLinksDb.js";
import { pretendGoogle } from "../fixtures/pretendGoogle.js";

process.env.GOOGLE_MEET_CLIENT_ID = "client-id";
process.env.GOOGLE_MEET_CLIENT_SECRET = "client-secret-for-tests";

const { syncMeetLinks, applyMeetMode, linkNewLessons, makeTestLink, meetLinkForBooking, sealRefreshToken, willBeOnMeet } = await import("../../src/services/meetLinks.js");
const { createGoogleCalendar } = await import("../../src/services/googleCalendarMeet.js");
const { lessonMeetUrl, withLessonCall } = await import("../../src/lib/lessonCall.js");

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const START = new Date("2027-01-10T08:00:00Z");

function world({ mode = "chosen", lessons = [], coaches = [] } = {}) {
  const users = [
    { id: 1, role: "teacher", email: "mona@speexify.test", isDisabled: false, googleMeetEmail: "mona@gmail.test", callsOnMeet: true },
    { id: 2, role: "teacher", email: "sam@speexify.test", isDisabled: false, googleMeetEmail: "sam@gmail.test", callsOnMeet: false },
    { id: 3, role: "teacher", email: "lina@speexify.test", isDisabled: false, googleMeetEmail: null, callsOnMeet: false },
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
  // What a booking passes on, pointed at this small world.
  const now = () => ({ db, calendar, now: state.now, pause: async () => {}, alert: async (a) => { alerts.push(a); } });
  return { db, google, alerts, state, book, run, later, now, isOnMeet: (id) => Boolean(db.linkOf(id)?.active) };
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

test("a link is used only once everyone who has it can walk straight in", async () => {
  const w = world({ lessons: [[10, DAY]] });
  await w.run();
  assert.equal(w.isOnMeet(10), true);
  assert.equal(w.google.isOpen(w.db.linkOf(10).url), true);
  // Google Meet hears of the link a moment after Calendar made it.
  w.book(11, DAY);
  w.google.failMeet = [{ status: 404, reason: "NOT_FOUND" }];
  await w.run();
  assert.equal(w.google.isOpen(w.db.linkOf(11).url), true);

  // Google can't open it now: nobody gets the link, and it is tried again.
  const lesson = w.book(12, DAY);
  w.google.failMeet = [{ status: 503, reason: "UNAVAILABLE" }];
  assert.equal(await meetLinkForBooking(lesson, w.now()), null);
  assert.deepEqual([w.isOnMeet(12), w.db.linkOf(12).url], [false, null]);
  w.later(5 * MIN);
  await w.run();
  assert.equal(w.google.isOpen(w.db.linkOf(12).url), true);
  assert.equal(w.google.liveEvents().length, 3);
});

test("if Google won't open links for this account, lessons stay in the classroom and the team hears once", async () => {
  const w = world({ lessons: [[10, DAY], [11, DAY]] });
  w.google.failMeet = Array(4).fill({ status: 403, reason: "PERMISSION_DENIED" });
  for (let i = 0; i < 4; i += 1) { await w.run(); w.later(31 * MIN); }
  assert.deepEqual([w.isOnMeet(10), w.isOnMeet(11)], [false, false]);
  assert.equal(w.db.tables.meetLinkSettings[0].problem, "refused");
  assert.equal(w.alerts.length, 1);
  assert.match(w.alerts[0].title, /won't open/);
  await w.run();
  assert.deepEqual([w.isOnMeet(10), w.isOnMeet(11)], [true, true]);
});

test("a connection from before Speexify asked for the Meet permission says to connect again", async () => {
  const w = world({ lessons: [[10, DAY]] });
  w.google.failMeet = [{ status: 403, reason: "PERMISSION_DENIED", detail: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }];
  await w.run();
  assert.equal(w.db.tables.meetLinkSettings[0].problem, "reconnect");
  w.db.tables.meetLinkSettings[0].pausedUntil = null;
  w.google.failMeet = [{ status: 403, reason: "PERMISSION_DENIED", detail: "SERVICE_DISABLED" }];
  await w.run();
  assert.equal(w.db.tables.meetLinkSettings[0].problem, "setup");
});

test("each lesson of a chosen coach gets its own link, and is in the coach's calendar", async () => {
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

test("only one-to-one lessons of coaches who are on Google Meet", async () => {
  const w = world({ lessons: [
    [10, DAY, { teacherId: 2 }], [11, DAY, { teacherId: 3 }], [12, DAY, { type: "GROUP" }], [13, DAY, { type: "TRAINING" }],
    [14, DAY, { joinUrl: "https://zoom.test/j/1" }], [16, DAY, { status: "canceled" }], [17, DAY, { teacherId: null }],
  ] });
  await w.run();
  assert.equal(w.google.liveEvents().length, 0);
  // Everyone means every coach, one with no Google address included.
  w.db.tables.meetLinkSettings[0].mode = "everyone";
  await w.run();
  assert.equal(w.isOnMeet(10), true);
  assert.equal(w.isOnMeet(11), true);
  assert.deepEqual(w.google.events.get(w.db.linkOf(11).eventId).attendees, []);
  assert.deepEqual([12, 13, 14, 16, 17].map(w.db.linkOf), [null, null, null, null, null]);
});

test("the form that creates a class says where its call will be", async () => {
  const w = world({ mode: "everyone" });
  const [mona, sam] = w.db.tables.user;
  const says = (session) => willBeOnMeet({ type: "ONE_ON_ONE", teacher: sam, joinUrl: null, ...session }, w.db);
  assert.equal(await says({}), true);
  assert.equal(await says({ teacher: null }), true); // no coach chosen yet
  assert.equal(await says({ type: "GROUP" }), false);
  assert.equal(await says({ joinUrl: "https://zoom.test/j/1" }), false);
  w.db.tables.meetLinkSettings[0].mode = "chosen";
  assert.deepEqual([await says({ teacher: mona }), await says({})], [true, false]);
  w.db.tables.meetLinkSettings[0].mode = "off";
  assert.equal(await says({}), false);
  Object.assign(w.db.tables.meetLinkSettings[0], { mode: "everyone", refreshToken: null });
  assert.equal(await says({}), false);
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

test("lessons booked before it was switched on all get their links too, months ahead included", async () => {
  // About what the real calendar holds: 262 lessons over the next five months.
  const lessons = Array.from({ length: 262 }, (_, i) => [1000 + i, HOUR + i * 15 * HOUR]);
  const w = world({ mode: "off", lessons });
  await w.run();
  assert.equal(w.google.requests.length, 0);
  assert.ok(lessons.at(-1)[1] > 160 * DAY);

  w.db.tables.meetLinkSettings[0].mode = "everyone";
  // Five at a time, twice a minute: under half an hour, soonest first.
  for (let i = 0; i < 53; i += 1) { await w.run(); w.later(30_000); }
  assert.ok(lessons.every(([id]) => w.isOnMeet(id)));
  assert.equal(new Set(lessons.map(([id]) => w.db.linkOf(id).url)).size, 262);
});

test("a booking makes its own link at once, ahead of lessons still waiting", async () => {
  const w = world({ mode: "everyone", lessons: Array.from({ length: 30 }, (_, i) => [100 + i, (i + 1) * HOUR]) });
  const lesson = w.book(900, 100 * DAY, { teacherId: 2 });
  const url = await meetLinkForBooking(lesson, w.now());
  assert.match(url, /^https:\/\/meet\.google\.com\//);
  assert.equal(url, w.db.linkOf(900).url);
  assert.equal(w.google.liveEvents().length, 1);
  assert.deepEqual(w.google.liveEvents()[0].attendees, [{ email: "sam@gmail.test" }]);
  // Asked again for the emails of a series: read, not made twice.
  assert.equal(await meetLinkForBooking(lesson, { ...w.now(), make: false }), url);
  assert.equal(w.google.liveEvents().length, 1);
});

test("a lesson booked to start in a few minutes is on Google Meet as well", async () => {
  const w = world({ mode: "everyone" });
  const lesson = w.book(900, 5 * MIN, { createdAt: START });
  assert.ok(await meetLinkForBooking(lesson, w.now()));
  assert.equal(w.isOnMeet(900), true);
});

test("a series gets all its links", async () => {
  const w = world({ mode: "everyone", lessons: Array.from({ length: 12 }, (_, i) => [100 + i, (i + 1) * 7 * DAY]) });
  await linkNewLessons(w.db.tables.session.map((s) => s.id), w.now());
  assert.ok(w.db.tables.session.every((s) => w.isOnMeet(s.id)));
});

test("a booking never fails or hangs because of Google", async () => {
  const w = world({ mode: "everyone" });
  const lesson = w.book(900, DAY);
  w.google.failNext = [{ status: 500, reason: "backendError" }];
  assert.equal(await meetLinkForBooking(lesson, w.now()), null);

  const slow = { ...w.now(), waitMs: 20, calendar: { createEvent: () => new Promise((resolve) => { setTimeout(() => resolve({}), 300).unref(); }), readEvent: async () => ({}) } };
  const other = w.book(901, 2 * DAY);
  const began = Date.now();
  assert.equal(await meetLinkForBooking(other, slow), null);
  assert.ok(Date.now() - began < 200);

  // Switched off: no link, nothing asked of Google.
  const off = world({ mode: "off" });
  assert.equal(await meetLinkForBooking(off.book(902, DAY), off.now()), null);
  assert.equal(off.google.requests.length, 0);
});

test("a coach who signs in to Speexify with Gmail finds the lesson in their calendar with nothing typed in", async () => {
  const w = world({ mode: "everyone", coaches: [{ id: 4, role: "teacher", email: "Nour@Gmail.com", isDisabled: false, googleMeetEmail: null, callsOnMeet: false }] });
  w.book(900, DAY, { teacherId: 4 });
  await w.run();
  assert.equal(w.db.linkOf(900).coachEmail, "nour@gmail.com");
  assert.equal(w.isOnMeet(900), true);
  // An address saved for them wins, and Google is told.
  w.db.tables.user.find((u) => u.id === 4).googleMeetEmail = "nour.lessons@gmail.test";
  w.later(MIN); await w.run();
  assert.deepEqual(w.google.liveEvents()[0].attendees, [{ email: "nour.lessons@gmail.test" }]);
  assert.equal(w.isOnMeet(900), true);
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

test("a new coach takes the lesson over with the same link, and Google learns who it is", async () => {
  const w = world({ mode: "everyone", lessons: [[10, DAY]] });
  await w.run();
  const { url } = w.db.linkOf(10);
  w.db.tables.session[0].teacherId = 2;
  // The link in everyone's emails goes on working while Google can't be told.
  w.google.failNext = [{ status: 500, reason: "backendError" }];
  await w.run();
  assert.equal(w.isOnMeet(10), true);
  w.later(5 * MIN);
  await w.run();
  assert.deepEqual([w.isOnMeet(10), w.db.linkOf(10).url], [true, url]);
  assert.deepEqual(w.google.liveEvents()[0].attendees, [{ email: "sam@gmail.test" }]);
  // Then a coach with no Google address: the lesson leaves Sam's calendar.
  w.db.tables.session[0].teacherId = 3;
  await w.run();
  assert.deepEqual([w.isOnMeet(10), w.db.linkOf(10).url], [true, url]);
  assert.deepEqual(w.google.liveEvents()[0].attendees, []);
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
  assert.equal(w.google.isOpen(url), true);
  await w.run();
  assert.equal(w.google.liveEvents().length, 1);
  w.later(4 * HOUR);
  await w.run();
  assert.equal(w.google.liveEvents().length, 0);
});

test("the booking and reminder emails carry the link, for the learner and for the coach", async () => {
  const { bookingLearnerEmail, bookingTeacherEmail, reminderEmail } = await import("../../src/services/emailTemplates.js");
  const meetUrl = "https://meet.google.com/abc-defg-hij";
  const about = { name: "A", sessionTitle: "Lesson", teacherName: "Mona", learnerNames: "Omar", learnerCount: 1, when: "Sunday", sessionId: 5, kind: "1h", timeUntil: "1 hour" };
  for (const locale of ["en", "ar"]) {
    for (const email of [bookingLearnerEmail, bookingTeacherEmail, (x) => reminderEmail({ ...x, role: "learner" }), (x) => reminderEmail({ ...x, role: "teacher" })]) {
      assert.match(email({ ...about, locale, meetUrl }).html, /href="https:\/\/meet\.google\.com\/abc-defg-hij"/);
      assert.doesNotMatch(email({ ...about, locale, meetUrl: null }).html, /meet\.google\.com/);
    }
  }
});

test("what learners and coaches read about the lesson", () => {
  const url = "https://meet.google.com/abc-defg-hij";
  const lesson = { id: 1, backupMeetingUrl: null, meeting: { url, active: true } };
  assert.equal(lessonMeetUrl(lesson), url);
  assert.deepEqual(withLessonCall(lesson), { id: 1, backupMeetingUrl: url, onMeet: true });
  // Not in use: nobody sees the link.
  assert.deepEqual(withLessonCall({ ...lesson, meeting: { ...lesson.meeting, active: false } }), { id: 1, backupMeetingUrl: null, onMeet: false });
  // Moved to the coach's own link after a problem: that one is used.
  const moved = withLessonCall({ ...lesson, backupMeetingUrl: "https://meet.google.com/zzz-zzzz-zzz" });
  assert.deepEqual(moved, { id: 1, backupMeetingUrl: "https://meet.google.com/zzz-zzzz-zzz", onMeet: false });
  assert.equal(withLessonCall(null), null);
});
