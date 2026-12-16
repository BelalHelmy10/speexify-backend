import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../src/lib/prisma.js";
import { appPushTransport, isExpoPushToken, sendAppPush } from "../../src/services/appPushService.js";
import { allowsReminder } from "../../src/lib/sessionReminderPolicy.js";
import { buildAppReminder } from "../../src/services/sessionReminderService.js";

process.env.RESEND_API_KEY = "test-reminder-key";
const { processNotificationDeliveryBatch } = await import("../../src/services/emailService.js");

const TOKEN = "ExponentPushToken[abc123_DEF-456]";

test("only Expo push tokens are accepted", () => {
  assert.equal(isExpoPushToken(TOKEN), true);
  assert.equal(isExpoPushToken("ExpoPushToken[xyz]"), true);
  for (const bad of ["", "abc", "ExponentPushToken[]", "ExponentPushToken[a b]", `ExponentPushToken[${"a".repeat(300)}]`, null]) {
    assert.equal(isExpoPushToken(bad), false, String(bad));
  }
});

test("app reminders follow the device notification switch and reminder times", () => {
  assert.equal(allowsReminder({}, "1h", "APP_PUSH"), true);
  assert.equal(allowsReminder({ pushSessionReminders: false }, "1h", "APP_PUSH"), false);
  assert.equal(allowsReminder({ reminderTimes: ["15m"] }, "1h", "APP_PUSH"), false);
});

test("app reminders are written in the app's language and open the session", () => {
  const session = { id: 42, title: "When things go wrong abroad", startAt: new Date("2026-12-12T17:30:00Z") };
  const learner = { role: "learner", timezone: "Africa/Cairo" };
  const en = buildAppReminder(session, learner, "1h", "en");
  const ar = buildAppReminder(session, learner, "1h", "ar");
  assert.deepEqual(en, { title: "Your session is in 1 hour", body: "At 7:30 PM. Check your connection and headphones.", data: { sessionId: 42, path: "/session/42" } });
  assert.deepEqual(ar, { title: "جلستك كمان ساعة", body: "الساعة ٧:٣٠ م. اتأكد إن الاتصال والسماعة جاهزين.", data: { sessionId: 42, path: "/session/42" } });
  // Coaches keep the session title and time.
  const coach = buildAppReminder(session, { role: "teacher", timezone: "Africa/Cairo" }, "1h", "en");
  assert.equal(coach.title, "Session starting in one hour");
  assert.ok(coach.body.startsWith("When things go wrong abroad · "));
});

test("sendAppPush posts one message to Expo and reports a removed app", async () => {
  const original = appPushTransport.post;
  const calls = [];
  try {
    appPushTransport.post = async (url, body) => { calls.push({ url, body }); return { data: { data: { status: "ok", id: "ticket-1" } } }; };
    const sent = await sendAppPush(TOKEN, { title: "T", body: "B", data: { path: "/" }, ttlSeconds: 90 });
    assert.equal(sent.ticketId, "ticket-1");
    assert.equal(calls[0].url, "https://exp.host/--/api/v2/push/send");
    assert.equal(calls[0].body.to, TOKEN);
    assert.equal(calls[0].body.ttl, 90);
    assert.equal(calls[0].body.channelId, "reminders");

    appPushTransport.post = async () => ({ data: { data: { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } } } });
    await assert.rejects(sendAppPush(TOKEN, { title: "T", body: "B" }), (error) => error.deviceGone === true);
  } finally {
    appPushTransport.post = original;
  }
});

function appRow(overrides = {}) {
  const startAt = new Date(Date.now() + 60 * 60_000);
  return {
    id: 77, userId: 1, sessionId: 10, sessionStartAt: startAt, channel: "APP_PUSH", eventType: "reminder_1h",
    deliveryKey: "session:10:app", status: "PENDING", recipient: "5", subject: "s", bodyHtml: "<p></p>", attempts: 0,
    nextAttemptAt: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() + 110_000),
    payload: { title: "Session starting in one hour", body: "Title · time", data: { sessionId: 10, path: "/session/10" }, appPushTokenId: 5, userId: 1 },
    ...overrides,
  };
}

async function withAppDelivery(row, work) {
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  const sent = [];
  const deleted = [];
  replace(prisma.notificationDelivery, "findMany", async () => [structuredClone(row)]);
  replace(prisma.notificationDelivery, "updateMany", async ({ where, data }) => {
    if (row.status !== where.status) return { count: 0 };
    row.status = data.status; row.attempts++;
    return { count: 1 };
  });
  replace(prisma.notificationDelivery, "update", async ({ data }) => { Object.assign(row, data); return row; });
  replace(prisma.session, "findUnique", async () => ({ id: 10, status: "scheduled", startAt: row.sessionStartAt, userId: 1, participants: [] }));
  replace(prisma.user, "findUnique", async () => ({ id: 1, role: "learner", notificationPreferences: {} }));
  replace(prisma.appPushToken, "findFirst", async () => ({ id: 5, userId: 1, token: TOKEN, platform: "ios", locale: "en" }));
  replace(prisma.appPushToken, "deleteMany", async (args) => { deleted.push(args); return { count: 1 }; });
  replace(appPushTransport, "post", async (url, body) => { sent.push(body); return { data: { data: { status: "ok", id: "ticket-9" } } }; });
  try {
    await work({ row, sent, deleted, replace });
  } finally { for (const [object, key, value] of originals.reverse()) object[key] = value; }
}

test("a due app reminder is sent once, in its own language, without the bilingual rewrite", async () => {
  await withAppDelivery(appRow(), async ({ row, sent, replace }) => {
    replace(prisma.user, "findUnique", async () => ({ id: 1, role: "learner", timezone: "Africa/Cairo", notificationPreferences: { notificationLanguage: "en" } }));
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "SENT");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].title, "Your session is in 1 hour");
    assert.match(sent[0].body, /^At \d{1,2}:\d{2} [AP]M\. Check your connection and headphones\.$/);
    assert.equal(sent[0].data.path, "/session/10");
    assert.equal(row.providerMessageId, "ticket-9");
  });
});

test("a queued app reminder goes out in the learner's notification language as it is now", async () => {
  // Queued in English; the learner hasn't picked English, so it leaves in Arabic.
  await withAppDelivery(appRow(), async ({ row, sent }) => {
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "SENT");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].title, "جلستك كمان ساعة");
    assert.doesNotMatch(sent[0].body, /[A-Za-z]/, "nothing in Latin letters inside the Arabic");
    assert.equal(sent[0].data.path, "/session/10");
    assert.equal(row.payload.appPushTokenId, 5, "the phone it goes to is kept");
  });
});

test("an app that was removed from the phone loses its token", async () => {
  await withAppDelivery(appRow(), async ({ row, deleted, replace }) => {
    replace(appPushTransport, "post", async () => ({ data: { data: { status: "error", details: { error: "DeviceNotRegistered" } } } }));
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "CANCELED");
    assert.equal(deleted.length, 1);
  });
});

test("booking reminders queue one app reminder per phone, in the learner's notification language", async () => {
  const { scheduleSessionReminders } = await import("../../src/services/sessionReminderService.js");
  const now = new Date();
  const startAt = new Date(now.getTime() + 61 * 60_000);
  const session = { id: 10, title: "Small talk", status: "scheduled", startAt, endAt: null, createdAt: new Date(now.getTime() - 86_400_000), userId: 1, teacherId: 2, participants: [], teacher: { name: "Sara" } };
  const rows = [];
  let served = false;
  const db = {
    session: { findMany: async () => (served ? [] : ((served = true), [session])) },
    user: { findMany: async () => [{ id: 1, role: "learner", name: "Mariam", email: null, phone: null, language: "en", timezone: "Africa/Cairo", notificationPreferences: { reminderTimes: ["1h"] }, appPushTokens: [{ id: 5, locale: "ar" }, { id: 6, locale: "en" }] }] },
    notificationDelivery: { createMany: async ({ data }) => { rows.push(...data); return { count: data.length }; } },
  };
  await scheduleSessionReminders({ db, now, pushEnabled: false, whatsappEnabled: false });
  const app = rows.filter((row) => row.channel === "APP_PUSH");
  assert.equal(app.length, 2);
  assert.deepEqual(app.map((row) => row.payload.appPushTokenId).sort(), [5, 6]);
  // Arabic on both phones, even the one set to English: the learner never picked English.
  assert.deepEqual(app.map((row) => row.payload.title), ["جلستك كمان ساعة", "جلستك كمان ساعة"]);
  assert.equal(new Set(app.map((row) => row.deliveryKey)).size, 2);

  // Once they pick English, every phone gets English.
  rows.length = 0;
  served = false;
  const learner = (await db.user.findMany())[0];
  db.user.findMany = async () => [{ ...learner, notificationPreferences: { reminderTimes: ["1h"], notificationLanguage: "en" } }];
  await scheduleSessionReminders({ db, now, pushEnabled: false, whatsappEnabled: false });
  assert.deepEqual(rows.filter((row) => row.channel === "APP_PUSH").map((row) => row.payload.title), ["Your session is in 1 hour", "Your session is in 1 hour"]);
});

test("learner notices reach the app in the learner's notification language and open the right screen", async () => {
  const { pickLanguage, pushNoticeToApp } = await import("../../src/services/appPushNotices.js");
  const { learnerNotificationCopy } = await import("../../src/services/learnerNotificationCopy.js");
  const copy = learnerNotificationCopy("homework_assigned", { teacherName: "Sara", title: "My Story So Far" });
  const ar = pickLanguage(copy, "ar");
  const en = pickLanguage(copy, "en");
  assert.equal(en.title, "New homework");
  assert.equal(en.body, "Your coach sent you homework. Finish it before your next session.");
  assert.equal(ar.title, "عندك واجب جديد");
  assert.equal(ar.body, "مدرّبك بعتلك واجب. خلّصه قبل جلستك الجاية.");

  const sent = [];
  const originalFind = prisma.appPushToken.findMany;
  const originalUser = prisma.user.findUnique;
  const originalPost = appPushTransport.post;
  // The phone is in English, but the learner never picked English: Arabic.
  prisma.appPushToken.findMany = async () => [{ id: 1, token: TOKEN, locale: "en" }];
  let preferences = {};
  prisma.user.findUnique = async () => ({ notificationPreferences: preferences });
  appPushTransport.post = async (_url, body) => {
    sent.push(body);
    return { data: { data: { status: "ok", id: "t1" } } };
  };
  try {
    await pushNoticeToApp({ id: 7, userId: 5, type: "homework_assigned", ...copy, data: { homeworkId: "hw_1", sessionId: 3 } });
    await pushNoticeToApp({ id: 8, userId: 5, type: "feedback_received", title: "x | y", body: "a\nb", data: { sessionId: 3 } });
    await pushNoticeToApp({ id: 9, userId: 5, type: "payment_received", title: "Paid", body: "", data: {} });
    preferences = { notificationLanguage: "en" };
    await pushNoticeToApp({ id: 10, userId: 5, type: "homework_assigned", ...copy, data: { homeworkId: "hw_1" } });
  } finally {
    prisma.appPushToken.findMany = originalFind;
    prisma.user.findUnique = originalUser;
    appPushTransport.post = originalPost;
  }
  assert.equal(sent.length, 3, "notices without an app screen stay in-app only");
  assert.equal(sent[0].title, "عندك واجب جديد");
  assert.equal(sent[0].data.path, "/homework/hw_1");
  assert.equal(sent[1].data.path, "/recap/3");
  assert.equal(sent[1].title, "x");
  assert.equal(sent[2].title, "New homework", "English once the learner picks it");
});

test("a learner's notification language is Arabic unless they picked English", async () => {
  const { notificationLanguage, DEFAULT_NOTIFICATION_PREFERENCES } = await import("../../src/lib/notificationPreferences.js");
  assert.equal(DEFAULT_NOTIFICATION_PREFERENCES.notificationLanguage, "ar");
  for (const preferences of [undefined, null, {}, { notificationLanguage: "ar" }, { notificationLanguage: "fr" }]) {
    assert.equal(notificationLanguage(preferences), "ar");
  }
  assert.equal(notificationLanguage({ notificationLanguage: "en" }), "en");
});

test("the app's homework and feedback switches stop those phone notices only", async () => {
  const { pushNoticeToApp } = await import("../../src/services/appPushNotices.js");
  const sent = [];
  const originalFind = prisma.appPushToken.findMany;
  const originalUser = prisma.user.findUnique;
  const originalPost = appPushTransport.post;
  prisma.appPushToken.findMany = async () => [{ id: 1, token: TOKEN, locale: "en" }];
  prisma.user.findUnique = async () => ({ notificationPreferences: { appHomeworkNotices: false, appFeedbackNotices: false } });
  appPushTransport.post = async (_url, body) => {
    sent.push(body);
    return { data: { data: { status: "ok", id: "t1" } } };
  };
  try {
    await pushNoticeToApp({ id: 1, userId: 5, type: "homework_assigned", title: "a | b", body: "a\nb", data: { homeworkId: "hw_1" } });
    await pushNoticeToApp({ id: 2, userId: 5, type: "feedback_received", title: "a | b", body: "a\nb", data: { sessionId: 3 } });
    await pushNoticeToApp({ id: 3, userId: 5, type: "session_canceled", title: "a | b", body: "a\nb", data: { sessionId: 3 } });
  } finally {
    prisma.appPushToken.findMany = originalFind;
    prisma.user.findUnique = originalUser;
    appPushTransport.post = originalPost;
  }
  assert.equal(sent.length, 1, "booking changes always reach the phone");
  assert.equal(sent[0].data.path, "/sessions");
});

test("the app config names the oldest builds allowed and the store page", async () => {
  const { APP_MIN_BUILDS, APP_STORE_URLS } = await import("../../src/config/appVersions.js");
  assert.equal(typeof APP_MIN_BUILDS.android, "number");
  assert.equal(APP_MIN_BUILDS.android >= 0, true);
  assert.match(APP_STORE_URLS.android, /id=com\.speexify\.app$/);
});

test("payment, level report and Plan B reach the phone, each on its Android channel", async () => {
  const { channelFor, pushNoticeToApp } = await import("../../src/services/appPushNotices.js");
  const { learnerNotificationCopy } = await import("../../src/services/learnerNotificationCopy.js");
  // Phones on older app versions only made "reminders".
  for (const type of ["homework_assigned", "payment_receipt", "booking_confirmed"]) assert.equal(channelFor(type, 1), "reminders");
  assert.equal(channelFor("homework_reviewed", 2), "learning");
  assert.equal(channelFor("placement_report_published", 2), "learning");
  assert.equal(channelFor("plan_ending", 2), "account");
  assert.equal(channelFor("payment_receipt", 2), "account");
  assert.equal(channelFor("session_canceled", 2), "reminders");
  assert.equal(channelFor("class_backup_meeting", 2), "reminders");

  const sent = [];
  const originalFind = prisma.appPushToken.findMany;
  const originalUser = prisma.user.findUnique;
  const originalPost = appPushTransport.post;
  prisma.appPushToken.findMany = async () => [{ id: 1, token: TOKEN, channels: 2 }, { id: 2, token: "ExponentPushToken[old]", channels: 1 }];
  prisma.user.findUnique = async () => ({ notificationPreferences: {} });
  appPushTransport.post = async (_url, body) => {
    sent.push(body);
    return { data: { data: { status: "ok", id: "t1" } } };
  };
  try {
    await pushNoticeToApp({ id: 1, userId: 5, type: "payment_receipt", ...learnerNotificationCopy("payment_receipt", { sessions: 8 }), data: { orderId: "o1" } });
    await pushNoticeToApp({ id: 2, userId: 5, type: "placement_report_published", ...learnerNotificationCopy("placement_report_published", { band: "B1" }), data: { placementReportId: 3 } });
    await pushNoticeToApp({ id: 3, userId: 5, type: "class_backup_meeting", ...learnerNotificationCopy("backup_meeting"), data: { sessionId: 42, joinUrl: "https://meet.google.com/abc-defg-hij" } });
    await pushNoticeToApp({ id: 4, userId: 5, type: "class_backup_meeting", ...learnerNotificationCopy("backup_meeting"), data: { sessionId: 42, joinUrl: "https://evil.example/abc-defg-hij" } });
  } finally {
    prisma.appPushToken.findMany = originalFind;
    prisma.user.findUnique = originalUser;
    appPushTransport.post = originalPost;
  }
  assert.equal(sent.length, 8, "two phones, four notices");
  const [payNew, payOld, reportNew, , meetNew, , badMeet] = sent;
  assert.equal(payNew.title, "الدفع اتأكد");
  assert.equal(payNew.body, "باقتك اتفعّلت وفيها ٨ جلسات. احجز أول جلسة.");
  assert.equal(payNew.data.path, "/me");
  assert.equal(payNew.channelId, "account");
  assert.equal(payOld.channelId, "reminders");
  assert.equal(reportNew.data.path, "/level-report");
  assert.equal(reportNew.channelId, "learning");
  assert.equal(meetNew.title, "جلستك اتنقلت لرابط بديل");
  assert.equal(meetNew.data.path, "/session-info/42");
  assert.equal(meetNew.data.meetUrl, "https://meet.google.com/abc-defg-hij");
  assert.equal(meetNew.ttl, 3600, "Plan B is dropped once the coach stops waiting");
  assert.equal(badMeet.data.meetUrl, undefined, "only Google Meet links open from a notification");
});

test("the payment email is Arabic then English, with no plan name in the Arabic", async () => {
  const { bilingualLearnerEmail, paymentReceiptEmail } = await import("../../src/services/emailTemplates.js");
  const email = bilingualLearnerEmail((locale) => paymentReceiptEmail({ name: "Mariam Adel", packageTitle: "General 8", amountCents: 120000, currency: "EGP", sessions: 8, locale }));
  const [arabic, english] = email.html.split("<hr");
  assert.match(arabic, /lang="ar" dir="rtl"/);
  assert.match(arabic, /الدفع اتأكد/);
  assert.match(arabic, /وفيها ٨ جلسات/);
  assert.match(arabic, /١٬٢٠٠/);
  assert.doesNotMatch(arabic, /General 8/);
  assert.match(english, /lang="en" dir="ltr"/);
  assert.match(english, /<strong>General 8<\/strong> is now active with 8 sessions/);
  assert.match(english, /\/dashboard"/);
  assert.match(email.subject, /الدفع اتأكد \| Payment confirmed/);
});

test("step 4 notices open the right app screen on the right channel", async () => {
  const { appSwitchFor, channelFor } = await import("../../src/services/appPushNotices.js");
  const { pushNoticeToApp } = await import("../../src/services/appPushNotices.js");
  const sent = [];
  const originals = [prisma.appPushToken.findMany, prisma.user.findUnique, appPushTransport.post];
  prisma.appPushToken.findMany = async () => [{ id: 1, token: TOKEN, channels: 2 }];
  prisma.user.findUnique = async () => ({ notificationPreferences: {} });
  appPushTransport.post = async (_url, body) => { sent.push(body); return { data: { data: { status: "ok", id: "t" } } }; };
  try {
    for (const [type, data] of [["homework_due", { homeworkId: "hw9" }], ["book_next", { sessionId: 5 }], ["session_missed", { sessionId: 5 }], ["trial_missed", { sessionId: 5 }], ["plan_one_left", {}]]) {
      await pushNoticeToApp({ id: sent.length + 1, userId: 5, type, title: "ع | E", body: "ع\nE", data });
    }
  } finally {
    [prisma.appPushToken.findMany, prisma.user.findUnique, appPushTransport.post] = originals;
  }
  assert.deepEqual(sent.map((m) => [m.data.path, m.channelId]), [
    ["/homework/hw9", "learning"], ["/sessions", "reminders"], ["/sessions", "reminders"], ["/me", "reminders"], ["/me", "account"],
  ]);
  assert.equal(appSwitchFor("homework_due"), "appHomeworkNotices");
  assert.equal(channelFor("plan_one_left", 1), "reminders");
});

test("free session waiting opens the app's booking screen on the tips channel", async () => {
  const { appSwitchFor, channelFor, pushNoticeToApp } = await import("../../src/services/appPushNotices.js");
  const sent = [];
  const originals = [prisma.appPushToken.findMany, prisma.user.findUnique, appPushTransport.post];
  prisma.appPushToken.findMany = async () => [{ id: 1, token: TOKEN, channels: 3 }];
  prisma.user.findUnique = async () => ({ notificationPreferences: { tipsAndOffers: true } });
  appPushTransport.post = async (_url, body) => { sent.push(body); return { data: { data: { status: "ok", id: "t" } } }; };
  try {
    await pushNoticeToApp({ id: 1, userId: 5, type: "free_session_waiting", title: "جلستك المجانية مستنياك | Your free session is waiting", body: "ع\nE", data: {} });
  } finally {
    [prisma.appPushToken.findMany, prisma.user.findUnique, appPushTransport.post] = originals;
  }
  assert.deepEqual([sent[0].data.path, sent[0].channelId, sent[0].title], ["/free-session-book", "tips", "جلستك المجانية مستنياك"]);
  assert.equal(appSwitchFor("free_session_waiting"), "tipsAndOffers");
  assert.equal(channelFor("free_session_waiting", 2), "reminders");
  const { shouldDeliverInAppNotification } = await import("../../src/lib/notificationPreferences.js");
  const original = prisma.user.findUnique;
  prisma.user.findUnique = async () => ({ notificationPreferences: {} });
  try {
    assert.equal(await shouldDeliverInAppNotification(5, "free_session_waiting"), false, "off until the learner says yes");
  } finally {
    prisma.user.findUnique = original;
  }
});

test("coach waiting opens the lesson, follows the session-reminder switch and expires in 15 minutes", async () => {
  const { appSwitchFor, pushNoticeToApp } = await import("../../src/services/appPushNotices.js");
  const sent = [];
  const originals = [prisma.appPushToken.findMany, prisma.user.findUnique, appPushTransport.post];
  prisma.appPushToken.findMany = async () => [{ id: 1, token: TOKEN, channels: 2 }];
  let preferences = {};
  prisma.user.findUnique = async () => ({ notificationPreferences: preferences });
  appPushTransport.post = async (_url, body) => { sent.push(body); return { data: { data: { status: "ok", id: "t" } } }; };
  try {
    await pushNoticeToApp({ id: 1, userId: 5, type: "coach_waiting", title: "مدرّبك مستنيك | Your coach is waiting", body: "ع\nE", data: { sessionId: 7 } });
    preferences = { pushSessionReminders: false };
    await pushNoticeToApp({ id: 2, userId: 5, type: "coach_waiting", title: "a | b", body: "a\nb", data: { sessionId: 7 } });
  } finally {
    [prisma.appPushToken.findMany, prisma.user.findUnique, appPushTransport.post] = originals;
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, "مدرّبك مستنيك");
  assert.equal(sent[0].data.path, "/session/7");
  assert.equal(sent[0].ttl, 900);
  assert.equal(sent[0].channelId, "reminders");
  assert.equal(appSwitchFor("coach_waiting"), "pushSessionReminders");
});

test("tips and offers reach the phone only when the learner said yes, on the tips channel", async () => {
  const { channelFor, pushNoticeToApp } = await import("../../src/services/appPushNotices.js");
  const { shouldDeliverInAppNotification } = await import("../../src/lib/notificationPreferences.js");
  assert.equal(channelFor("ready_again", 3), "tips");
  assert.equal(channelFor("ready_again", 2), "reminders");
  const sent = [];
  const originals = [prisma.appPushToken.findMany, prisma.user.findUnique, appPushTransport.post];
  let preferences = {};
  prisma.appPushToken.findMany = async () => [{ id: 1, token: TOKEN, channels: 3 }];
  prisma.user.findUnique = async () => ({ notificationPreferences: preferences });
  appPushTransport.post = async (_url, body) => { sent.push(body); return { data: { data: { status: "ok", id: "t" } } }; };
  try {
    assert.equal(await shouldDeliverInAppNotification(5, "ready_again"), false);
    await pushNoticeToApp({ id: 1, userId: 5, type: "ready_again", title: "a | b", body: "a\nb", data: {} });
    preferences = { tipsAndOffers: true };
    assert.equal(await shouldDeliverInAppNotification(5, "ready_again"), true);
    await pushNoticeToApp({ id: 2, userId: 5, type: "ready_again", title: "a | b", body: "a\nb", data: {} });
  } finally {
    [prisma.appPushToken.findMany, prisma.user.findUnique, appPushTransport.post] = originals;
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channelId, "tips");
  assert.equal(sent[0].data.path, "/me");
});
