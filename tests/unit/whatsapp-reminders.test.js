import test from "node:test";
import assert from "node:assert/strict";
import { allowsReminder } from "../../src/lib/sessionReminderPolicy.js";
import { scheduleSessionReminders, checkReminderDelivery, LEARNER_REMINDER_COPY } from "../../src/services/sessionReminderService.js";
import { buildWhatsAppReminder, sendWhatsAppTemplate, toWhatsAppNumber, whatsappTransport } from "../../src/services/whatsappService.js";

const start = new Date("2026-12-05T18:00:00Z");
const session = (overrides = {}) => ({ id: 10, title: "Conversation practice", status: "scheduled", type: "GROUP", startAt: start, endAt: new Date("2026-12-05T19:00:00Z"), createdAt: new Date("2026-12-01T12:00:00Z"), teacherId: 2, participants: [{ userId: 1, status: "booked", user: { name: "Learner" } }], teacher: { name: "Trainer" }, ...overrides });
const learner = (extra = {}) => ({ id: 1, role: "learner", name: "Mona Ali", email: "1@example.test", phone: "01012345678", timezone: "Africa/Cairo", language: "en", notificationPreferences: {}, pushSubscriptions: [], ...extra });
const teacher = { id: 2, role: "teacher", name: "Trainer", email: "2@example.test", phone: "01111111111", timezone: "Africa/Cairo", language: "en", notificationPreferences: {}, pushSubscriptions: [] };

function withEnv(env, fn) {
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  return Promise.resolve(fn()).finally(() => {
    for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : (process.env[key] = value);
  });
}

function fakeDb(people) {
  const rows = new Map();
  return {
    rows,
    session: { findMany: async ({ where }) => where.id.gt < 10 ? [session()] : [] },
    user: { findMany: async () => people },
    notificationDelivery: { createMany: async ({ data }) => { let count = 0; for (const row of data) if (!rows.has(row.deliveryKey)) { rows.set(row.deliveryKey, row); count++; } return { count }; } },
  };
}

test("phone numbers become E.164, treating bare local numbers as Egyptian", () => {
  assert.equal(toWhatsAppNumber("01111153366"), "+201111153366");
  assert.equal(toWhatsAppNumber("+20 111 115 3366"), "+201111153366");
  assert.equal(toWhatsAppNumber("00201111153366"), "+201111153366");
  assert.equal(toWhatsAppNumber("201111153366"), "+201111153366");
  assert.equal(toWhatsAppNumber("1111153366"), "+201111153366");
  assert.equal(toWhatsAppNumber("+447700900123"), "+447700900123");
  assert.equal(toWhatsAppNumber("12345"), null);
  assert.equal(toWhatsAppNumber(""), null);
});

test("WhatsApp sends one 1-hour reminder, has its own opt-out, and respects a full opt-out", () => {
  assert.equal(allowsReminder({}, "1h", "WHATSAPP"), true);
  assert.equal(allowsReminder({}, "15m", "WHATSAPP"), false);
  assert.equal(allowsReminder({ reminderTimes: ["24h"] }, "1h", "WHATSAPP"), true);
  assert.equal(allowsReminder({ whatsappSessionReminders: false }, "1h", "WHATSAPP"), false);
  assert.equal(allowsReminder({ reminderTimes: [] }, "1h", "WHATSAPP"), false);
});

test("only learners with a phone get a WhatsApp reminder, and only when it is configured", async () => {
  const now = new Date("2026-12-05T16:00:00Z");
  const db = fakeDb([learner({ notificationPreferences: { reminderTimes: ["15m"] } }), teacher]);
  await scheduleSessionReminders({ db, now, pushEnabled: false, whatsappEnabled: true });
  const whatsapp = [...db.rows.values()].filter((row) => row.channel === "WHATSAPP");
  assert.equal(whatsapp.length, 1);
  assert.equal(whatsapp[0].userId, 1);
  assert.equal(whatsapp[0].recipient, "+201012345678");
  assert.equal(whatsapp[0].eventType, "reminder_1h");
  assert.equal(whatsapp[0].nextAttemptAt.toISOString(), "2026-12-05T17:00:00.000Z");
  assert.deepEqual(whatsapp[0].payload.whatsapp.body.filter((_, i) => i % 2 === 0), ["Mona", "Mona"]);
  assert.equal(whatsapp[0].payload.whatsapp.button, "10");
  // Adding WhatsApp's 1h does not add a 1h email for someone who chose 15m only.
  assert.equal([...db.rows.values()].filter((row) => row.userId === 1 && row.channel === "EMAIL" && row.eventType === "reminder_1h").length, 0);

  const off = fakeDb([learner(), teacher]);
  await scheduleSessionReminders({ db: off, now, pushEnabled: false, whatsappEnabled: false });
  assert.equal([...off.rows.values()].filter((row) => row.channel === "WHATSAPP").length, 0);

  const noPhone = fakeDb([learner({ phone: null })]);
  await scheduleSessionReminders({ db: noPhone, now, pushEnabled: false, whatsappEnabled: true });
  assert.equal([...noPhone.rows.values()].filter((row) => row.channel === "WHATSAPP").length, 0);
});

test("a queued WhatsApp reminder is canceled if the phone changed or WhatsApp was switched off", async () => {
  const delivery = { channel: "WHATSAPP", eventType: "reminder_1h", userId: 1, sessionId: 10, sessionStartAt: start, expiresAt: new Date("2026-12-05T17:02:00Z"), recipient: "+201012345678", attempts: 0, payload: { data: { learnerBilingual: true, copy: LEARNER_REMINDER_COPY } } };
  const now = new Date("2026-12-05T17:00:30Z");
  const db = (person) => ({ session: { findUnique: async () => session() }, user: { findUnique: async () => person } });
  await withEnv({ YCLOUD_API_KEY: "test-key", WHATSAPP_FROM: "01111153366" }, async () => {
    assert.deepEqual(await checkReminderDelivery(delivery, { db: db(learner()), now }), { allowed: true });
    assert.equal((await checkReminderDelivery(delivery, { db: db(learner({ phone: "01099999999" })), now })).status, "CANCELED");
    assert.equal((await checkReminderDelivery(delivery, { db: db(learner({ notificationPreferences: { whatsappSessionReminders: false } })), now })).status, "CANCELED");
  });
  await withEnv({ YCLOUD_API_KEY: "" }, async () => {
    assert.equal((await checkReminderDelivery(delivery, { db: db(learner()), now })).status, "CANCELED");
  });
});

test("the YCloud request uses the approved template with the body and button values", async () => {
  const original = whatsappTransport.post;
  const calls = [];
  whatsappTransport.post = async (...args) => { calls.push(args); return { data: { id: "msg_1", status: "accepted" } }; };
  try {
    await withEnv({ YCLOUD_API_KEY: "test-key", WHATSAPP_FROM: "01111153366", WHATSAPP_REMINDER_TEMPLATE: "", WHATSAPP_REMINDER_LANGUAGE: "" }, async () => {
      const message = buildWhatsAppReminder(session(), learner());
      const result = await sendWhatsAppTemplate({ to: "01012345678", ...message, externalId: "delivery-5" });
      assert.deepEqual(result, { providerMessageId: "msg_1", status: "accepted" });
    });
  } finally {
    whatsappTransport.post = original;
  }
  const [url, body, options] = calls[0];
  assert.equal(url, "https://api.ycloud.com/v2/whatsapp/messages");
  assert.equal(options.headers["X-API-Key"], "test-key");
  assert.equal(body.from, "+201111153366");
  assert.equal(body.to, "+201012345678");
  assert.equal(body.template.name, "session_reminder");
  assert.equal(body.template.language.code, "ar");
  assert.equal(body.externalId, "delivery-5");
  assert.equal(body.template.components[0].parameters.length, 4);
  assert.match(body.template.components[0].parameters[3].text, /8:00\sPM/);
  assert.deepEqual(body.template.components[1], { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "10" }] });
});

test("a rejected template is not retried, but a rate limit is", async () => {
  const original = whatsappTransport.post;
  try {
    await withEnv({ YCLOUD_API_KEY: "test-key", WHATSAPP_FROM: "01111153366" }, async () => {
      whatsappTransport.post = async () => { throw Object.assign(new Error("bad"), { response: { status: 422, data: { error: { code: "TEMPLATE_NOT_APPROVED", message: "Template is not approved" } } } }); };
      await assert.rejects(sendWhatsAppTemplate({ to: "01012345678", body: ["a", "b", "c", "d"] }), (error) => error.statusCode === 400 && /TEMPLATE_NOT_APPROVED/.test(error.message));
      whatsappTransport.post = async () => { throw Object.assign(new Error("slow down"), { response: { status: 429, data: {} } }); };
      await assert.rejects(sendWhatsAppTemplate({ to: "01012345678", body: ["a", "b", "c", "d"] }), (error) => error.statusCode === 429);
    });
  } finally {
    whatsappTransport.post = original;
  }
});

test("the delivery worker sends a due WhatsApp reminder and records YCloud's message id", async () => {
  const { prisma } = await import("../../src/lib/prisma.js");
  const { processNotificationDeliveryBatch } = await import("../../src/services/emailService.js");
  const startAt = new Date(Date.now() + 60 * 60_000);
  const row = { id: 77, userId: 1, sessionId: 10, sessionStartAt: startAt, channel: "WHATSAPP", eventType: "reminder_1h", deliveryKey: "session:wa", status: "PENDING", recipient: "+201012345678", subject: "s", bodyHtml: "", attempts: 0, nextAttemptAt: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() + 110_000), payload: { data: { learnerBilingual: true }, whatsapp: { body: ["Mona", "٨:٠٠ م", "Mona", "8:00 PM"], button: "10" } } };
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  const calls = [];
  replace(prisma.notificationDelivery, "findMany", async () => [structuredClone(row)]);
  replace(prisma.notificationDelivery, "updateMany", async ({ where, data }) => {
    if (!where.id || row.status !== where.status) return { count: 0 };
    row.status = data.status; row.attempts++; return { count: 1 };
  });
  replace(prisma.notificationDelivery, "update", async ({ data }) => Object.assign(row, data));
  replace(prisma.session, "findUnique", async () => ({ id: 10, status: "scheduled", startAt, userId: 1, participants: [] }));
  replace(prisma.user, "findUnique", async () => learner());
  replace(whatsappTransport, "post", async (...args) => { calls.push(args); return { data: { id: "yc_123", status: "accepted" } }; });
  try {
    await withEnv({ YCLOUD_API_KEY: "test-key", WHATSAPP_FROM: "01111153366" }, () => processNotificationDeliveryBatch({ workerId: "test" }));
  } finally { for (const [object, key, value] of originals.reverse()) object[key] = value; }
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].to, "+201012345678");
  assert.equal(calls[0][1].externalId, "delivery-77");
  assert.equal(row.status, "SENT");
  assert.equal(row.providerMessageId, "yc_123");
});

test("a free session's learner gets the trial template, its button opening their join link", async () => {
  const { readTrialJoinToken } = await import("../../src/services/trialJoinLinks.js");
  await withEnv({ WHATSAPP_TRIAL_REMINDER_TEMPLATE: "trial_session_reminder", WHATSAPP_TRIAL_REMINDER_LANGUAGE: "" }, () => {
    const message = buildWhatsAppReminder(session({ isTrial: true }), learner());
    assert.equal(message.template, "trial_session_reminder");
    assert.equal(message.language, "ar");
    assert.deepEqual(readTrialJoinToken(message.button), { sessionId: 10, userId: 1 });
    assert.equal(message.body.length, 4);
    // A regular session keeps the usual reminder and its session-id button.
    assert.deepEqual(buildWhatsAppReminder(session(), learner()), { body: message.body, button: "10" });
  });
  // Until the trial template is approved and set, free sessions use the usual one.
  await withEnv({ WHATSAPP_TRIAL_REMINDER_TEMPLATE: "" }, () => {
    const message = buildWhatsAppReminder(session({ isTrial: true }), learner());
    assert.equal(message.template, undefined);
    assert.equal(message.button, "10");
  });
});
