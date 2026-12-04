import test from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

const enabled = process.env.RUN_E2E === "1";
const db = enabled ? new PrismaClient({ log: [] }) : null;
test.after(async () => { await db?.$disconnect(); });

// Copy the migrated database's real CHECK constraints into a temporary table.
// No real outbox rows are created, no sequence values are consumed, and the
// worker cannot see these transaction-local fixtures or send any messages.
async function withOutbox(work) {
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`CREATE TEMP TABLE "NotificationDelivery"
      (LIKE public."NotificationDelivery" INCLUDING DEFAULTS INCLUDING CONSTRAINTS)
      ON COMMIT DROP`);
    return work(tx);
  }, { timeout: 30_000, maxWait: 10_000 });
}

function insert(tx, channel, status = "PENDING", attempts = 0) {
  return tx.$executeRaw`INSERT INTO pg_temp."NotificationDelivery"
    (id, channel, status, attempts, "eventType", recipient, subject, "bodyHtml", "updatedAt")
    VALUES (-1, ${channel}, ${status}, ${attempts}, 'reminder_15m',
      'test@example.invalid', 'Constraint regression check', '', CURRENT_TIMESTAMP)`;
}

test("migrated outbox accepts every reminder channel and delivery state", { skip: !enabled }, async () => {
  await withOutbox(async (tx) => {
    for (const channel of ["EMAIL", "IN_APP", "PUSH"]) {
      for (const status of ["PENDING", "PROCESSING", "SENT", "FAILED", "BOUNCED", "COMPLAINED", "SUPPRESSED", "CANCELED", "EXPIRED", "EXHAUSTED"]) {
        await insert(tx, channel, status);
      }
    }
    const [result] = await tx.$queryRaw`SELECT COUNT(*)::int AS count FROM pg_temp."NotificationDelivery"`;
    assert.equal(result.count, 30);
  });
});

test("migrated outbox still rejects unsupported channels, states, and negative attempts", { skip: !enabled }, async () => {
  for (const args of [["SMS"], ["EMAIL", "UNKNOWN"], ["EMAIL", "PENDING", -1]]) {
    await assert.rejects(withOutbox((tx) => insert(tx, ...args)), (error) => {
      assert.equal(error.meta?.code, "23514");
      return true;
    });
  }
});
