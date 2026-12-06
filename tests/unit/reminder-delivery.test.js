import test from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { pushTransport } from "../../src/services/pushNotificationService.js";
import { prisma } from "../../src/lib/prisma.js";

process.env.RESEND_API_KEY = "test-reminder-key";
process.env.VAPID_PUBLIC_KEY = "test-public";
process.env.VAPID_PRIVATE_KEY = "test-private";
const { processNotificationDeliveryBatch } = await import("../../src/services/emailService.js");

function emailRow(overrides = {}) {
  const startAt = new Date(Date.now() + 60 * 60_000);
  return { id: 44, userId: 1, sessionId: 10, sessionStartAt: startAt, channel: "EMAIL", eventType: "reminder_1h", deliveryKey: "session:unique:email", status: "PENDING", recipient: "learner@example.test", subject: "Your session", bodyHtml: "<p>Reminder</p>", attempts: 0, nextAttemptAt: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() + 110_000), ...overrides };
}

async function withDelivery(row, work) {
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  const sent = [];
  const deleted = [];
  let currentSession = { id: 10, status: "scheduled", startAt: row.sessionStartAt, userId: 1, participants: [] };
  let currentUser = { email: "learner@example.test", notificationPreferences: {} };
  replace(prisma.notificationDelivery, "findMany", async () => [structuredClone(row)]);
  replace(prisma.notificationDelivery, "updateMany", async ({ where, data }) => {
    if (!where.id) return { count: 0 };
    if (row.status !== where.status) return { count: 0 };
    row.status = data.status; row.attempts++;
    return { count: 1 };
  });
  replace(prisma.notificationDelivery, "update", async ({ data }) => { Object.assign(row, data); return row; });
  replace(prisma.session, "findUnique", async () => currentSession);
  replace(prisma.user, "findUnique", async () => currentUser);
  replace(prisma.emailSuppression, "findMany", async () => []);
  replace(prisma.pushSubscription, "findFirst", async () => ({ id: 3, userId: 1, endpoint: "https://fcm.googleapis.com/test", p256dh: "key", auth: "key" }));
  replace(prisma.pushSubscription, "deleteMany", async (args) => { deleted.push(args); return { count: 1 }; });
  replace(axios, "post", async (...args) => { sent.push(args); return { data: { id: "provider-id" } }; });
  try {
    await work({ row, sent, deleted, replace, setSession: (value) => { currentSession = value; }, setUser: (value) => { currentUser = value; } });
  } finally { for (const [object, key, value] of originals.reverse()) object[key] = value; }
}

test("queued reminders stop after cancellation or a recipient opt-out", async () => {
  for (const canceled of [true, false]) {
    await withDelivery(emailRow(), async ({ row, sent, setSession, setUser }) => {
      if (canceled) setSession({ status: "canceled" });
      else setUser({ email: row.recipient, notificationPreferences: { emailSessionReminders: false } });
      await processNotificationDeliveryBatch();
      assert.equal(sent.length, 0);
      assert.equal(row.status, "CANCELED");
    });
  }
});

test("email retries reuse the provider idempotency key after an ambiguous timeout", async () => {
  await withDelivery(emailRow(), async ({ row, sent, replace }) => {
    let first = true;
    replace(axios, "post", async (...args) => {
      sent.push(args);
      if (first) { first = false; throw new Error("Response lost after provider accepted email"); }
      return { data: { id: "same-provider-id" } };
    });
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "FAILED");
    row.nextAttemptAt = new Date(Date.now() - 1000);
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "SENT");
    assert.equal(sent.length, 2);
    assert.equal(sent[0][2].headers["Idempotency-Key"], sent[1][2].headers["Idempotency-Key"]);
    assert.equal(row.attempts, 2);
  });
});

test("two delivery workers cannot claim the same pending email", async () => {
  await withDelivery(emailRow(), async ({ row, sent }) => {
    await Promise.all([processNotificationDeliveryBatch({ workerId: "one" }), processNotificationDeliveryBatch({ workerId: "two" })]);
    assert.equal(sent.length, 1);
    assert.equal(row.status, "SENT");
  });
});

test("expired reminders are discarded and device subscriptions returning 410 are removed", async () => {
  await withDelivery(emailRow({ expiresAt: new Date(Date.now() - 1) }), async ({ row, sent }) => {
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "EXPIRED"); assert.equal(sent.length, 0);
  });
  await withDelivery(emailRow({ channel: "PUSH", pushSubscriptionId: 3, payload: { userId: 1 } }), async ({ row, deleted, replace }) => {
    replace(pushTransport, "sendNotification", async () => { throw Object.assign(new Error("Gone"), { statusCode: 410 }); });
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "CANCELED");
    assert.equal(deleted.length, 1);
    assert.deepEqual(deleted[0].where, { id: 3, userId: 1 });
  });
});

test("website delivery is idempotent even if a process restarts after creating the notification", async () => {
  await withDelivery(emailRow({ channel: "IN_APP", payload: { title: "Starts soon", body: "Details", data: { sessionId: 10 } } }), async ({ row, replace }) => {
    let count = 0;
    const notification = { id: 88, type: row.eventType, userId: 1 };
    replace(prisma.notification, "create", async () => {
      count++;
      throw Object.assign(new Error("Already created before restart"), { code: "P2002" });
    });
    replace(prisma.notification, "findUnique", async ({ where }) => {
      assert.equal(where.deliveryKey, row.deliveryKey); return notification;
    });
    await processNotificationDeliveryBatch();
    assert.equal(count, 1);
    assert.equal(row.status, "SENT");
    assert.equal(row.notificationId, 88);
  });
});

test("a manually retried future reminder is returned to its due time without sending early", async () => {
  const startAt = new Date(Date.now() + 61 * 60_000);
  await withDelivery(emailRow({ sessionStartAt: startAt, expiresAt: new Date(startAt.getTime() - 58 * 60_000) }), async ({ row, sent }) => {
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "PENDING");
    assert.equal(row.nextAttemptAt.getTime(), startAt.getTime() - 60 * 60_000);
    assert.equal(sent.length, 0);
  });
});

test("ordinary queued emails still send without session reminder metadata", async () => {
  await withDelivery(emailRow({ eventType: "booking_confirmed", sessionId: null, sessionStartAt: null, expiresAt: null }), async ({ row, sent }) => {
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "SENT"); assert.equal(sent.length, 1);
  });
});

test("unattempted learner reminders already in the queue switch to bilingual content before sending", async () => {
  await withDelivery(emailRow(), async ({ row, sent, setUser }) => {
    setUser({ id: 1, role: "learner", name: "Learner", language: "en", email: row.recipient, notificationPreferences: {} });
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "SENT");
    assert.equal(sent.length, 1);
    assert.match(sent[0][1].html, /lang="ar" dir="rtl"/);
    assert.match(sent[0][1].html, /lang="en" dir="ltr"/);
    assert.equal(row.payload.data.learnerBilingual, true);
    assert.equal(sent[0][2].headers["Idempotency-Key"], "delivery/44");
  });
});

test("previously attempted reminder content remains stable on retry", async () => {
  await withDelivery(emailRow({ attempts: 1, status: "FAILED" }), async ({ row, sent, setUser }) => {
    setUser({ id: 1, role: "learner", language: "en", email: row.recipient, notificationPreferences: {} });
    await processNotificationDeliveryBatch();
    assert.equal(row.status, "SENT");
    assert.equal(sent[0][1].html, "<p>Reminder</p>");
    assert.equal(sent[0][2].headers["Idempotency-Key"], "delivery/44");
  });
});
