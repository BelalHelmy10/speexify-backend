import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../src/lib/prisma.js";
import {
  sendBookingNotifications,
  sendCancellationNotifications,
  sendCompletionNotifications,
  sendFeedbackNotifications,
  sendHomeworkAssignedNotifications,
  sendHomeworkReviewedNotification,
  sendHomeworkSubmittedNotification,
  sendSessionUpdatedNotifications,
  sendTeacherAssignmentNotifications,
} from "../../src/services/notificationsService.js";

const session = {
  id: 42, title: "Speaking practice", type: "GROUP", teacherId: 20,
  startAt: new Date("2026-12-08T16:00:00Z"), endAt: new Date("2026-12-08T17:00:00Z"),
  joinUrl: "https://external.example/meeting-secret",
};
const assignment = {
  id: "hw-7", title: "Speaking task", learnerId: 10, teacherId: 20,
  sessionId: 42, dueAt: new Date("2026-12-09T16:00:00Z"), note: "<img src=x>",
};

function capture(t, language, teacherLanguage = "en") {
  const people = [
    { id: 10, role: "learner", name: "مريم", email: "learner@example.test", language },
    { id: 20, role: "teacher", name: "Coach", email: "teacher@example.test", language: teacherLanguage },
    { id: 21, role: "teacher", name: "Other coach", email: "other@example.test", language: teacherLanguage },
    { id: 30, role: "admin", name: "Organizer", email: "organizer@example.test", language: "en" },
  ].map((person) => ({ ...person, timezone: "Africa/Cairo", notificationPreferences: {} }));
  // Prisma delegates are proxies; restore the assigned methods explicitly.
  const replace = (target, key, implementation) => {
    const original = target[key];
    target[key] = implementation;
    t.after(() => { target[key] = original; });
  };
  const notifications = [];
  const emails = [];
  replace(prisma.user, "findUnique", async ({ where }) => people.find((person) => person.id === where.id));
  replace(prisma.user, "findMany", async ({ where }) => people.filter((person) => where.id.in.includes(person.id)));
  replace(prisma.notification, "create", async ({ data }) => {
    notifications.push(data);
    return { id: notifications.length, ...data };
  });
  replace(prisma.emailSuppression, "findMany", async () => []);
  replace(prisma.notificationDelivery, "create", async ({ data }) => {
    emails.push(data);
    return { id: emails.length, ...data };
  });
  return { notifications, emails };
}

const sessionArgs = { session, learnerIds: [10], teacherId: 20 };
const cases = [
  ["booking", () => sendBookingNotifications(sessionArgs), "/dashboard/sessions/42"],
  ["rescheduling", () => sendSessionUpdatedNotifications({ ...sessionArgs, previousStartAt: new Date("2026-12-07T16:00:00Z") }), "/dashboard/sessions/42"],
  ["cancellation", () => sendCancellationNotifications({ ...sessionArgs, refunded: true, canceledBy: 30 }), "/dashboard/sessions/42"],
  ["feedback", () => sendFeedbackNotifications({ ...sessionArgs, feedback: { messageToLearner: "<script>alert(1)</script>" } }), "/dashboard/feedback/42"],
  ["homework assignment", () => sendHomeworkAssignedNotifications({ assignments: [assignment], teacherId: 20 }), "/dashboard/homework/hw-7"],
  ["homework review", () => sendHomeworkReviewedNotification({ assignment, overall: "<script>alert(1)</script>" }), "/dashboard/homework/hw-7"],
];

for (const language of ["en", "ar", null]) {
  for (const [event, send, path] of cases) {
    test(`${event}: one bilingual learner email and linked notice with account language ${language}`, async (t) => {
      const { notifications, emails } = capture(t, language);
      await send();
      const learnerEmails = emails.filter((email) => email.userId === 10);
      assert.equal(learnerEmails.length, 1);
      const email = learnerEmails[0];
      assert.match(email.subject, /[\u0600-\u06ff]/);
      assert.match(email.subject, /[A-Za-z]/);
      assert.deepEqual([...email.bodyHtml.matchAll(/lang="(ar|en)" dir="(rtl|ltr)"/g)].map((match) => match.slice(1)), [["ar", "rtl"], ["en", "ltr"]]);
      assert.ok(email.bodyHtml.includes(`/ar${path}"`), "Arabic action opens the exact Arabic page");
      assert.ok(email.bodyHtml.includes(`${path}"`), "English action opens the exact English page");
      assert.doesNotMatch(email.bodyHtml, /meeting-secret|<script>|<img/);
      const notices = notifications.filter((notice) => notice.userId === 10);
      assert.equal(notices.length, 1);
      assert.match(notices[0].title, /^[\u0600-\u06ff]/);
      assert.match(notices[0].body, /\n[A-Za-z]/);
      assert.equal(notices[0].data.sessionId, 42);
      for (const teacherEmail of emails.filter((email) => email.userId === 20)) {
        assert.match(teacherEmail.bodyHtml, /lang="en" dir="ltr"/);
        assert.doesNotMatch(teacherEmail.bodyHtml, /lang="ar"/);
      }
      for (const notice of notifications.filter((notice) => notice.userId === 20)) {
        assert.doesNotMatch(notice.title, /[\u0600-\u06ff]/);
      }
    });
  }
}

test("completed sessions and teacher changes give learners bilingual website notices", async (t) => {
  const { notifications, emails } = capture(t, "en");
  await sendCompletionNotifications(sessionArgs);
  await sendTeacherAssignmentNotifications({ ...sessionArgs, previousTeacherId: 21, changedBy: 30 });
  const learnerNotices = notifications.filter((notice) => notice.userId === 10);
  assert.equal(learnerNotices.length, 2);
  assert.ok(learnerNotices.every((notice) => /[\u0600-\u06ff]/.test(notice.title) && notice.data.sessionId === 42));
  assert.equal(emails.filter((email) => email.userId === 10).length, 0, "these events retain their existing website-only delivery");
});

test("mixed training audiences change only learner messages", async (t) => {
  const { notifications, emails } = capture(t, "en");
  const args = { session: { ...session, type: "TRAINING", trainingAdminId: 30 }, learnerIds: [10, 21], teacherId: 20, bookedBy: 30 };
  await sendBookingNotifications(args);
  await sendSessionUpdatedNotifications({ ...args, previousStartAt: new Date("2026-12-07T16:00:00Z") });
  await sendCancellationNotifications({ ...args, canceledBy: 99 });
  await sendCompletionNotifications(args);
  await sendFeedbackNotifications({ ...args, feedback: { messageToLearner: "Good work" } });
  await sendTeacherAssignmentNotifications({ ...args, previousTeacherId: 20, teacherId: 30 });
  const learnerEmails = emails.filter((email) => email.userId === 10);
  assert.equal(learnerEmails.length, 4);
  for (const email of learnerEmails) {
    assert.match(email.bodyHtml, /lang="ar" dir="rtl"/);
    assert.match(email.bodyHtml, /lang="en" dir="ltr"/);
    assert.match(email.bodyHtml, /\/ar\/dashboard\/(sessions|feedback)\/42/);
  }
  for (const email of emails.filter((email) => email.userId !== 10)) {
    assert.doesNotMatch(email.bodyHtml, /lang="ar"/);
  }
  assert.ok(notifications.filter((notice) => notice.userId === 10).every((notice) => /[\u0600-\u06ff]/.test(notice.title)));
  assert.ok(notifications.filter((notice) => notice.userId !== 10).every((notice) => !/[\u0600-\u06ff]/.test(notice.title)));
});

test("Arabic-speaking teachers still receive only their selected language", async (t) => {
  const { emails } = capture(t, "en", "ar");
  await sendBookingNotifications(sessionArgs);
  await sendHomeworkSubmittedNotification({ assignment });
  const teacherEmails = emails.filter((email) => email.userId === 20);
  assert.equal(teacherEmails.length, 2);
  for (const email of teacherEmails) {
    assert.match(email.bodyHtml, /lang="ar" dir="rtl"/);
    assert.doesNotMatch(email.bodyHtml, /lang="en"/);
  }
});

test("every learner notice and reminder follows the Arabic house rules", async () => {
  const { learnerNotificationCopy, learnerReminderCopy } = await import("../../src/services/learnerNotificationCopy.js");
  const at = { startAt: new Date("2026-12-22T17:00:00Z"), timeZone: "Africa/Cairo" };
  const notices = [
    ["booking_confirmed", at], ["training_booked", at], ["session_updated", at],
    ["teacher_updated", at], ["teacher_updated", { ...at, assigned: false }],
    ["session_canceled", { ...at, refunded: true }], ["session_canceled", { ...at, scope: "participant" }],
    ["session_completed"], ["feedback_received"],
    ["homework_assigned", { dueAt: at.startAt, timeZone: at.timeZone }], ["homework_assigned"],
    ["homework_reviewed", { scored: true }], ["homework_reviewed"],
    ...[1, 2, 3, 11, 1.5].map((remaining) => ["plan_ending", { remaining }]), ["plan_used_up"],
    ["payment_receipt", { sessions: 8 }], ["payment_receipt"],
    ["placement_report_published", { band: "B1" }], ["backup_meeting"],
    ["trial_booked", at], ["session_missed"], ["trial_missed"], ["trial_missed", { free: false }],
    ["book_next", { remaining: 3 }], ["book_next"], ["homework_due"], ["plan_one_left"],
    ["coach_waiting"],
    ["trial_followup"], ["sessions_waiting", { remaining: 3 }], ["sessions_waiting"], ["ready_again"],
    ["free_session_waiting"], ["free_session_waiting", { again: true, minutes: 45 }],
  ].map(([type, params]) => [type, learnerNotificationCopy(type, params)]);
  const reminders = ["24h", "6h", "1h", "30m", "15m", "start"].map((kind) => [kind, learnerReminderCopy(kind, at)]);
  reminders.push(["24h free session", learnerReminderCopy("24h", { ...at, trial: true })]);
  for (const [name, { title, body }] of [...notices, ...reminders]) {
    const [arTitle, enTitle, ...moreTitles] = title.split(" | ");
    const [arBody, enBody, ...moreBodies] = body.split("\n");
    assert.deepEqual([moreTitles, moreBodies], [[], []], `${name}: one Arabic and one English half`);
    for (const line of [arTitle, arBody]) {
      assert.doesNotMatch(line, /[A-Za-z]/, `${name}: no Latin letters in "${line}"`);
      assert.doesNotMatch(line, /حصة|حصص|درس|فصل|سيشن/, `${name}: «جلسة», never «${line}»`);
      assert.doesNotMatch(line, /[0-9]/, `${name}: Arabic digits in "${line}"`);
    }
    for (const line of [enTitle, enBody]) assert.doesNotMatch(line, /[؀-ۿ]/, `${name}: no Arabic in "${line}"`);
  }
  // Session titles, coach names and plan names never appear: the senders don't pass them in.
  assert.match(learnerNotificationCopy("placement_report_published", { band: "B1" }).body, /\nYour level is B1\./);
});

test("a free session gets its own booking notice", async (t) => {
  const { notifications } = capture(t, "en");
  await sendBookingNotifications({ ...sessionArgs, session: { ...session, isTrial: true } });
  const notice = notifications.find((n) => n.userId === 10);
  assert.equal(notice.title, "جلستك المجانية اتحجزت | Your free session is booked");
  assert.match(notice.body, /^يوم الثلاثاء ٠?٨ ديسمبر الساعة ٦:٠٠ م\. فكّر في موقف/);
});

test("a missed session tells the learner once; a missed free session offers a free one only the first time", async (t) => {
  const { sendMissedSessionNotifications } = await import("../../src/services/notificationsService.js");
  const { notifications } = capture(t, "en");
  let missedBefore = 0;
  const db = {
    user: { findMany: async ({ where }) => where.id.in.map((id) => ({ id })) },
    sessionParticipant: { count: async () => missedBefore },
  };
  await sendMissedSessionNotifications({ session: { id: 42 }, learnerIds: [10], db });
  await sendMissedSessionNotifications({ session: { id: 43, isTrial: true }, learnerIds: [10], db });
  missedBefore = 1;
  await sendMissedSessionNotifications({ session: { id: 44, isTrial: true }, learnerIds: [10], db });
  assert.deepEqual(notifications.map((n) => [n.type, n.deliveryKey]), [
    ["session_missed", "missed:42:10"], ["trial_missed", "missed:43:10"], ["trial_missed", "missed:44:10"],
  ]);
  assert.match(notifications[1].body, /مجانًا/);
  assert.doesNotMatch(notifications[2].body, /مجانًا|free time/);
});
