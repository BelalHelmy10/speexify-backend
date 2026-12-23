import test from "node:test";
import assert from "node:assert/strict";
import { allowsReminder, reminderTimes, reminderWindow, sessionRecipientIds } from "../../src/lib/sessionReminderPolicy.js";
import { buildSessionReminder, scheduleSessionReminders, checkReminderDelivery, LEARNER_REMINDER_COPY } from "../../src/services/sessionReminderService.js";

const start = new Date("2026-12-05T18:00:00Z");
function session(overrides = {}) {
  return { id: 10, title: "Conversation practice", status: "scheduled", type: "GROUP", startAt: start, endAt: new Date("2026-12-05T19:00:00Z"), createdAt: new Date("2026-12-01T12:00:00Z"), teacherId: 2, participants: [{ userId: 1, status: "booked", user: { name: "Learner" } }, { userId: 3, status: "canceled" }], teacher: { name: "Trainer" }, ...overrides };
}
const person = (id, extra = {}) => ({ id, role: id === 1 ? "learner" : "teacher", name: `Person ${id}`, email: `${id}@example.test`, timezone: "Africa/Cairo", language: "en", notificationPreferences: {}, pushSubscriptions: [{ id: id + 100 }], ...extra });

test("standard reminders honor channel opt-outs and a previous do-not-remind choice", () => {
  assert.deepEqual(reminderTimes(), ["1h", "15m", "start"]);
  assert.deepEqual(reminderTimes({ reminderLeadTime: "none" }), []);
  assert.deepEqual(reminderTimes({ reminderTimes: [] }), []);
  assert.deepEqual(reminderTimes({ reminderTimes: ["30m", "15m", "15m", "invalid"] }), ["30m", "15m"]);
  for (const [channel, setting] of [["EMAIL", "emailSessionReminders"], ["IN_APP", "inAppSessionReminders"], ["PUSH", "pushSessionReminders"]]) {
    assert.equal(allowsReminder({}, "15m", channel), true);
    assert.equal(allowsReminder({ [setting]: false }, "15m", channel), false);
    assert.equal(allowsReminder({ reminderLeadTime: "none" }, "start", channel), false);
  }
});

test("recipients include trainers and training organizers, excluding canceled memberships", () => {
  assert.deepEqual(sessionRecipientIds(session()), [1, 2]);
  assert.deepEqual(sessionRecipientIds(session({ type: "TRAINING", trainingAdminId: 4 })), [1, 2, 4]);
  assert.deepEqual(sessionRecipientIds(session({ type: "TRAINING", trainingAdminId: 2 })), [1, 2]);
  assert.deepEqual(sessionRecipientIds(session({ userId: 3, participants: [{ userId: 3, status: "canceled" }] })), [2]);
  assert.deepEqual(sessionRecipientIds(session({ userId: 1, participants: [] })), [1, 2]);
});

test("reminder times use UTC instants with no early send window", () => {
  assert.equal(reminderWindow(start, "1h").dueAt.toISOString(), "2026-12-05T17:00:00.000Z");
  assert.equal(reminderWindow(start, "15m").dueAt.toISOString(), "2026-12-05T17:45:00.000Z");
  assert.equal(reminderWindow(start, "start").expiresAt.toISOString(), "2026-12-05T18:02:00.000Z");
});

test("reconciliation is restart-safe, supports devices, and gives reschedules new identities", async () => {
  let current = session();
  const rows = new Map();
  const db = {
    session: { findMany: async ({ where }) => where.id.gt < current.id ? [current] : [] },
    user: { findMany: async () => [person(1), person(2, { notificationPreferences: { emailSessionReminders: false }, pushSubscriptions: [{ id: 201 }, { id: 202 }] })] },
    notificationDelivery: { createMany: async ({ data }) => { let count = 0; for (const row of data) if (!rows.has(row.deliveryKey)) { rows.set(row.deliveryKey, row); count++; } return { count }; } },
  };
  const options = { db, now: new Date("2026-12-05T16:00:00Z"), pushEnabled: true };
  // Learner: 1 h and start (24 h has passed; no 15 min by default); coach: 1 h, 15 min, start.
  assert.equal((await scheduleSessionReminders(options)).queued, 15);
  assert.equal((await scheduleSessionReminders(options)).queued, 0);
  assert.equal([...rows.values()].filter((r) => r.userId === 2 && r.channel === "EMAIL").length, 0);
  assert.equal([...rows.values()].filter((r) => r.channel === "PUSH").length, 8);
  current = session({ startAt: new Date(start.getTime() + 30 * 60_000) });
  assert.equal((await scheduleSessionReminders(options)).queued, 15);
  const old = [...rows.values()][0];
  const eligibilityDb = {
    session: { findUnique: async () => current },
    user: { findUnique: async () => person(1) },
  };
  assert.deepEqual(await checkReminderDelivery(old, { db: eligibilityDb, now: new Date("2026-12-05T17:00:01Z") }), { allowed: false, status: "CANCELED" });
});

test("last-minute bookings receive remaining stages without a burst of old reminders", async () => {
  const rows = [];
  const current = session({ createdAt: new Date("2026-12-05T17:40:00Z") });
  const db = {
    session: { findMany: async ({ where }) => where.id.gt < 10 ? [current] : [] },
    user: { findMany: async () => [person(1, { notificationPreferences: { reminderLeadTime: "none" } }), person(2)] },
    notificationDelivery: { createMany: async ({ data }) => { rows.push(...data); return { count: data.length }; } },
  };
  await scheduleSessionReminders({ db, now: new Date("2026-12-05T17:40:01Z"), pushEnabled: false });
  assert.equal(rows.length, 4);
  assert.deepEqual([...new Set(rows.map((r) => r.eventType))], ["reminder_15m", "reminder_start"]);
  assert.ok(rows.every((r) => r.userId === 2 && r.nextAttemptAt > new Date("2026-12-05T17:40:01Z")));
});

test("sending rechecks cancellation, membership, account state, expiry, and preferences", async () => {
  const delivery = { userId: 1, sessionId: 10, sessionStartAt: start, channel: "EMAIL", eventType: "reminder_1h", recipient: "1@example.test", expiresAt: new Date("2026-12-05T17:02:00Z") };
  let current = session();
  let currentPerson = person(1);
  const db = { session: { findUnique: async () => current }, user: { findUnique: async () => currentPerson } };
  const options = { db, now: new Date("2026-12-05T17:00:01Z") };
  assert.equal((await checkReminderDelivery(delivery, options)).allowed, true);
  for (const patch of [{ status: "canceled" }, { status: "completed" }, { participants: [{ userId: 1, status: "canceled" }] }]) {
    current = session(patch);
    assert.equal((await checkReminderDelivery(delivery, options)).status, "CANCELED");
  }
  current = session();
  for (const patch of [{ isDisabled: true }, { notificationPreferences: { emailSessionReminders: false } }, { email: "changed@example.test" }]) {
    currentPerson = person(1, patch);
    assert.equal((await checkReminderDelivery(delivery, options)).status, "CANCELED");
  }
  currentPerson = person(1);
  assert.equal((await checkReminderDelivery(delivery, { db, now: new Date("2026-12-05T17:02:00Z") })).status, "EXPIRED");
});

test("English and Arabic emails link to the protected session page and escape titles", () => {
  for (const language of ["en", "ar"]) {
    const content = buildSessionReminder(session({ title: '<script>alert("x")</script>', joinUrl: "https://external.example/secret" }), person(1, { language }), "start");
    assert.ok(content.html.includes(`${language === "ar" ? "/ar" : ""}/dashboard/sessions/10`));
    assert.ok(!content.html.includes("external.example"));
    assert.ok(!content.html.includes("<script>"));
    assert.ok(content.html.includes("&lt;script&gt;"));
    assert.ok(content.subject.includes(language === "ar" ? "الآن" : "now"));
  }
});

test("every learner reminder is Arabic first and English second across all channels", () => {
  for (const language of ["en", "ar", null]) {
    for (const kind of ["24h", "6h", "1h", "30m", "15m", "start"]) {
      const content = buildSessionReminder(session(), person(1, { language }), kind);
      assert.ok(content.html.indexOf('lang="ar" dir="rtl"') < content.html.indexOf('lang="en" dir="ltr"'));
      assert.match(content.html, /href="[^"]*\/ar\/dashboard\/sessions\/10"/);
      assert.match(content.html, /href="[^"]*[^r]\/dashboard\/sessions\/10"/);
      assert.match(content.title, /[\u0600-\u06ff]/);
      assert.match(content.title, /session/i);
      assert.equal(content.locale, "ar");
      assert.equal(content.path, "/ar/dashboard/sessions/10");
      assert.equal(content.data.learnerBilingual, true);
      // Arabic on the first line, English on the second; no time zone or session title.
      const [arLine, enLine, extra] = content.body.split("\n");
      assert.equal(extra, undefined);
      assert.doesNotMatch(arLine, /[A-Za-z]/);
      assert.doesNotMatch(enLine, /[\u0600-\u06ff]/);
      assert.doesNotMatch(content.body, /Conversation practice|Africa\/Cairo/);
      assert.equal(content.data.copy, LEARNER_REMINDER_COPY);
    }
  }
});

test("teacher participants and organizers retain their reminder language", () => {
  const training = session({ type: "TRAINING", trainingAdminId: 4 });
  for (const [id, role] of [[2, "teacher"], [3, "teacher"], [4, "admin"]]) {
    for (const language of ["en", "ar"]) {
      const content = buildSessionReminder(training, person(id, { role, language }), "15m");
      assert.equal([...content.html.matchAll(/lang="(ar|en)"/g)].length, 1);
      assert.match(content.html, new RegExp(`lang="${language}"`));
      assert.equal(content.locale, language);
      assert.equal(content.data.learnerBilingual, undefined);
    }
  }
});

test("a learner's browser reminders are in one language: Arabic unless they picked English", async () => {
  const rows = [];
  let learnerPreferences = {};
  const db = {
    session: { findMany: async ({ where }) => where.id.gt < 10 ? [session()] : [] },
    user: { findMany: async () => [person(1, { notificationPreferences: learnerPreferences }), person(2)] },
    notificationDelivery: { createMany: async ({ data }) => { rows.push(...data); return { count: data.length }; } },
  };
  const now = new Date("2026-12-05T16:00:00Z");
  await scheduleSessionReminders({ db, now, pushEnabled: true, whatsappEnabled: false, kinds: ["1h"] });
  const learnerPush = rows.find((r) => r.userId === 1 && r.channel === "PUSH");
  assert.equal(learnerPush.payload.title, "جلستك كمان ساعة");
  assert.doesNotMatch(learnerPush.payload.title, /\|/);
  assert.equal(learnerPush.payload.locale, "ar");
  assert.equal(learnerPush.payload.url, "/ar/dashboard/sessions/10");
  assert.equal(learnerPush.payload.userId, 1);
  // The bell keeps both halves: each screen shows the one in its own language.
  assert.match(rows.find((r) => r.userId === 1 && r.channel === "IN_APP").payload.title, / \| /);
  // A coach's browser reminder stays in their account language.
  assert.equal(rows.find((r) => r.userId === 2 && r.channel === "PUSH").payload.title, "Session starting in one hour");
  assert.equal(learnerPush.payload.body, "الساعة ٨:٠٠ م. اتأكد إن الاتصال والسماعة جاهزين.");

  rows.length = 0;
  learnerPreferences = { notificationLanguage: "en" };
  await scheduleSessionReminders({ db, now, pushEnabled: true, whatsappEnabled: false, kinds: ["1h"] });
  const english = rows.find((r) => r.userId === 1 && r.channel === "PUSH");
  assert.equal(english.payload.title, "Your session is in 1 hour");
  assert.equal(english.payload.url, "/dashboard/sessions/10");
});

test("a queued browser reminder follows a language change made after it was queued", async () => {
  const delivery = { userId: 1, sessionId: 10, sessionStartAt: start, channel: "PUSH", eventType: "reminder_1h", recipient: "1", attempts: 0, expiresAt: new Date("2026-12-05T17:02:00Z"),
    payload: { title: "Your session is in 1 hour", body: "old", locale: "en", url: "/dashboard/sessions/10", userId: 1, expiresAt: "2026-12-05T17:02:00.000Z" } };
  const db = { session: { findUnique: async () => session() }, user: { findUnique: async () => person(1) } };
  const result = await checkReminderDelivery(delivery, { db, now: new Date("2026-12-05T17:00:01Z") });
  assert.equal(result.allowed, true);
  assert.equal(result.refresh.payload.title, "جلستك كمان ساعة");
  assert.equal(result.refresh.payload.url, "/ar/dashboard/sessions/10");
  assert.equal(result.refresh.payload.userId, 1);
  // Nothing to change once it already matches; and never after a first attempt.
  assert.deepEqual(await checkReminderDelivery({ ...delivery, payload: { ...delivery.payload, ...result.refresh.payload } }, { db, now: new Date("2026-12-05T17:00:01Z") }), { allowed: true });
  assert.deepEqual(await checkReminderDelivery({ ...delivery, attempts: 1 }, { db, now: new Date("2026-12-05T17:00:01Z") }), { allowed: true });
});

test("learners get the day before, an hour before and the start; free sessions always the day before", async () => {
  const { LEARNER_DEFAULT_REMINDER_TIMES, sessionReminderTimes } = await import("../../src/lib/sessionReminderPolicy.js");
  assert.deepEqual(reminderTimes({}, "learner"), ["24h", "1h", "start"]);
  assert.deepEqual([...LEARNER_DEFAULT_REMINDER_TIMES], ["24h", "1h", "start"]);
  assert.deepEqual(reminderTimes({}, "teacher"), ["1h", "15m", "start"], "coaches keep theirs");
  assert.deepEqual(reminderTimes({ reminderTimes: ["15m"] }, "learner"), ["15m"], "a learner's own choice stays");
  assert.deepEqual(sessionReminderTimes({ reminderTimes: ["15m"] }, "learner", { isTrial: true }), ["15m", "24h"]);
  assert.deepEqual(sessionReminderTimes({ reminderTimes: [] }, "learner", { isTrial: true }), [], "reminders off stays off");
  assert.deepEqual(sessionReminderTimes({ reminderTimes: ["15m"] }, "teacher", { isTrial: true }), ["15m"]);

  // A free session a day away: the learner's day-before reminder is the free-session one.
  const rows = [];
  const trial = session({ isTrial: true, participants: [{ userId: 1, status: "booked", user: { name: "Learner" } }] });
  const db = {
    session: { findMany: async ({ where }) => where.id.gt < 10 ? [trial] : [] },
    user: { findMany: async () => [person(1, { notificationPreferences: { reminderTimes: ["1h"] } })] },
    notificationDelivery: { createMany: async ({ data }) => { rows.push(...data); return { count: data.length }; } },
  };
  await scheduleSessionReminders({ db, now: new Date("2026-12-04T17:55:00Z"), pushEnabled: false, whatsappEnabled: false });
  const dayBefore = rows.find((r) => r.eventType === "reminder_24h" && r.channel === "IN_APP");
  assert.equal(dayBefore.payload.title, "جلستك المجانية بكرة | Your free session is tomorrow");
  assert.equal(dayBefore.payload.body, "بكرة الساعة ٨:٠٠ م. اتأكد إن الاتصال والسماعة جاهزين.\nTomorrow at 8:00 PM. Check your connection and headphones.");
  // And sending checks it again with the same rule.
  const check = await checkReminderDelivery({ ...dayBefore, attempts: 0 }, { db: { session: { findUnique: async () => trial }, user: { findUnique: async () => person(1, { notificationPreferences: { reminderTimes: ["1h"] } }) } }, now: new Date("2026-12-04T18:00:30Z") });
  assert.equal(check.allowed, true);
});

test("the coach's reminder email holds their Google Meet link; the learner's never does", () => {
  const url = "https://meet.google.com/abc-defg-hij";
  const lesson = session({ teacher: { name: "Trainer", backupMeetingUrl: url } });
  const coach = buildSessionReminder(lesson, person(2), "1h");
  assert.match(coach.html, /Your backup link/);
  assert.ok(coach.html.includes(`href="${url}"`));
  assert.match(buildSessionReminder(lesson, person(2, { language: "ar" }), "1h").html, /رابطك البديل/);
  assert.ok(!buildSessionReminder(lesson, person(1), "1h").html.includes("meet.google.com"));
  const missing = buildSessionReminder(session(), person(2), "1h").html;
  assert.match(missing, /You have no backup link yet/);
  assert.match(missing, /\/settings#backup/);
});

test("a link saved after the coach's reminder was queued still reaches the email", async () => {
  const now = new Date("2026-12-05T17:00:01Z");
  const before = buildSessionReminder(session(), person(2), "1h");
  const row = { userId: 2, sessionId: 10, sessionStartAt: start, expiresAt: reminderWindow(start, "1h").expiresAt, eventType: "reminder_1h", channel: "EMAIL", recipient: "2@example.test", attempts: 0, subject: before.subject, bodyHtml: before.html, payload: {} };
  const check = (teacher, extra = {}) => checkReminderDelivery({ ...row, ...extra }, { now, db: {
    session: { findUnique: async () => session({ teacher }) },
    user: { findUnique: async () => person(2) },
  } });
  assert.deepEqual(await check({ name: "Trainer" }), { allowed: true }, "nothing changed");
  const refreshed = await check({ name: "Trainer", backupMeetingUrl: "https://meet.google.com/abc-defg-hij" });
  assert.match(refreshed.refresh.bodyHtml, /meet\.google\.com\/abc-defg-hij/);
  assert.deepEqual(await check({ name: "Trainer", backupMeetingUrl: "https://meet.google.com/abc-defg-hij" }, { attempts: 1 }), { allowed: true }, "a retry keeps the same email");
});
