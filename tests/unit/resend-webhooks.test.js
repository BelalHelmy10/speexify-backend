import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { prisma } from "../../src/lib/prisma.js";
import { recordResendWebhookEvent } from "../../src/services/emailService.js";
import { verifyResendWebhookSignature } from "../../src/routes/resendWebhooks.js";

function buildSignature({ secret, body, id, timestamp }) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return crypto
    .createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
}

test("accepts a current valid Resend webhook signature", () => {
  const secret = `whsec_${Buffer.from("test-secret").toString("base64")}`;
  const body = JSON.stringify({ type: "email.delivered", data: { email_id: "msg_1" } });
  const id = "evt_1";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = buildSignature({ secret, body, id, timestamp });

  assert.equal(
    verifyResendWebhookSignature({
      rawBody: Buffer.from(body),
      svixId: id,
      svixTimestamp: timestamp,
      svixSignature: `v1,${signature}`,
      secret,
    }),
    true
  );
});

test("rejects stale, malformed, and tampered webhook signatures", () => {
  const secret = `whsec_${Buffer.from("test-secret").toString("base64")}`;
  const body = "{}";
  const id = "evt_2";
  const staleTimestamp = String(Math.floor(Date.now() / 1000) - 601);
  const signature = buildSignature({ secret, body, id, timestamp: staleTimestamp });

  assert.equal(
    verifyResendWebhookSignature({
      rawBody: Buffer.from(body),
      svixId: id,
      svixTimestamp: staleTimestamp,
      svixSignature: `v1,${signature}`,
      secret,
    }),
    false
  );
  assert.equal(
    verifyResendWebhookSignature({
      rawBody: Buffer.from(body),
      svixId: id,
      svixTimestamp: String(Math.floor(Date.now() / 1000)),
      svixSignature: "v1,not-valid",
      secret,
    }),
    false
  );
});

// A minimal in-memory version of the two tables the events touch.
function emailRecords(delivery) {
  const original = { delivery: prisma.notificationDelivery, suppression: prisma.emailSuppression };
  const suppressions = new Map();
  const state = { delivery, suppressions, suppressionFails: false, upserts: 0 };
  const matches = (row, where) => Object.entries(where).every(([key, value]) => row?.[key] === value);
  const replace = (name, value) => Object.defineProperty(prisma, name, { value, configurable: true, writable: true });
  replace("notificationDelivery", {
    findFirst: async ({ where }) => (matches(state.delivery, where) ? state.delivery : null),
    update: async ({ data }) => Object.assign(state.delivery, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined))),
  });
  replace("emailSuppression", {
    findFirst: async ({ where }) => [...suppressions.values()].find((row) => matches(row, where)) || null,
    upsert: async ({ where, create }) => {
      state.upserts += 1;
      if (state.suppressionFails) throw new Error("database unavailable");
      suppressions.set(where.email, { id: 1, ...create });
    },
  });
  state.restore = () => {
    replace("notificationDelivery", original.delivery);
    replace("emailSuppression", original.suppression);
  };
  return state;
}

// The documented payload: `type`, `created_at` and `data`, with no id.
const resendEvent = (type, createdAt) => ({
  type,
  created_at: createdAt,
  data: { email_id: "msg_1", to: ["learner@example.test"] },
});

test("a late or repeated update never hides a bounce", async () => {
  const db = emailRecords({ id: 5, providerMessageId: "msg_1", status: "SENT" });
  try {
    await recordResendWebhookEvent(resendEvent("email.bounced", "2026-12-01T10:00:05Z"), { eventId: "evt_bounce" });
    assert.equal(db.delivery.status, "BOUNCED");
    assert.equal(db.delivery.providerEventId, "evt_bounce");
    for (const [type, id] of [["email.sent", "evt_a"], ["email.delivered", "evt_b"]]) {
      await recordResendWebhookEvent(resendEvent(type, "2026-12-01T10:00:09Z"), { eventId: id });
      assert.equal(db.delivery.status, "BOUNCED");
    }
    const repeat = await recordResendWebhookEvent(resendEvent("email.bounced", "2026-12-01T10:00:05Z"), { eventId: "evt_bounce" });
    assert.equal(repeat.duplicate, true);
  } finally {
    db.restore();
  }
});

test("if a bounce was only half saved, sending it again finishes the job", async () => {
  const db = emailRecords({ id: 5, providerMessageId: "msg_1", status: "SENT" });
  const bounce = resendEvent("email.bounced", "2026-12-01T10:00:05Z");
  try {
    db.suppressionFails = true;
    await assert.rejects(recordResendWebhookEvent(bounce, { eventId: "evt_1" }));
    assert.equal(db.delivery.status, "BOUNCED");
    assert.equal(db.suppressions.size, 0);
    db.suppressionFails = false;
    const retried = await recordResendWebhookEvent(bounce, { eventId: "evt_1" });
    assert.equal(db.suppressions.size, 1);
    assert.notEqual(retried.duplicate, true, "the first full save still raises its alert");
  } finally {
    db.restore();
  }
});

test("a repeated delivery update is recognised by its svix-id", async () => {
  const db = emailRecords({ id: 5, providerMessageId: "msg_1", status: "PENDING" });
  const delivered = resendEvent("email.delivered", "2026-12-01T10:00:05Z");
  try {
    assert.equal((await recordResendWebhookEvent(delivered, { eventId: "evt_9" })).status, "SENT");
    assert.equal((await recordResendWebhookEvent(delivered, { eventId: "evt_9" })).duplicate, true);
  } finally {
    db.restore();
  }
});
