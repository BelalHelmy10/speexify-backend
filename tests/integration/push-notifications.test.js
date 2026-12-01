import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { prisma } from "../../src/lib/prisma.js";
import router, { validPushEndpoint } from "../../src/routes/pushNotifications.js";
import { csrfMiddleware, csrfErrorHandler } from "../../src/middleware/csrf.js";

test("push endpoints reject private, non-HTTPS, and lookalike destinations", () => {
  for (const url of ["http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://localhost/x", "https://fcm.googleapis.com.evil.test/x", "https://user:password@fcm.googleapis.com/x", "https://fcm.googleapis.com:444/x"]) assert.equal(validPushEndpoint(url), false, url);
  for (const url of ["https://fcm.googleapis.com/fcm/send/test", "https://updates.push.services.mozilla.com/wpush/v2/test", "https://web.push.apple.com/test", "https://wns2-par02p.notify.windows.com/test"]) assert.equal(validPushEndpoint(url), true, url);
});

test("device management requires authentication and CSRF, and binds only to the signed-in account", async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production"; // Exercise the production CSRF guard.
  const originals = { user: prisma.user.findUnique, upsert: prisma.pushSubscription.upsert, remove: prisma.pushSubscription.deleteMany, first: prisma.pushSubscription.findFirst, public: process.env.VAPID_PUBLIC_KEY, private: process.env.VAPID_PRIVATE_KEY };
  process.env.VAPID_PUBLIC_KEY = "public-test-key"; process.env.VAPID_PRIVATE_KEY = "private-test-key";
  const writes = [];
  prisma.user.findUnique = async () => ({ id: 7, isDisabled: false });
  prisma.pushSubscription.upsert = async (args) => { writes.push(args); return { id: 1 }; };
  prisma.pushSubscription.deleteMany = async (args) => { writes.push(args); return { count: 0 }; };
  prisma.pushSubscription.findFirst = async (args) => { writes.push(args); return null; };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { csrfToken: "test-csrf", ...(req.headers["x-anonymous"] ? {} : { user: { id: 7 } }), ...(req.headers["x-impersonate"] ? { asUserId: 8 } : {}) }; next(); });
  app.use(csrfMiddleware);
  app.use("/api", router);
  app.use(csrfErrorHandler);
  const key = Buffer.alloc(65, 1); key[0] = 4;
  const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/test", expirationTime: null, keys: { p256dh: key.toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") } };
  try {
    assert.equal((await request(app).get("/api/notifications/push/config").set("x-anonymous", "1")).status, 401);
    const config = await request(app).get("/api/notifications/push/config");
    assert.equal(config.status, 200); assert.equal(config.body.privateKey, undefined);
    assert.equal((await request(app).post("/api/notifications/push/subscriptions").send(subscription)).status, 403);
    assert.equal((await request(app).post("/api/notifications/push/subscriptions").set("csrf-token", "test-csrf").send(subscription)).status, 200);
    assert.equal(writes[0].create.userId, 7); assert.equal(writes[0].update.userId, 7);
    assert.equal((await request(app).post("/api/notifications/push/subscriptions").set("csrf-token", "test-csrf").send({ ...subscription, userId: 8 })).status, 400);
    assert.equal((await request(app).delete("/api/notifications/push/subscriptions").set("csrf-token", "test-csrf").send({ endpoint: subscription.endpoint })).status, 200);
    assert.deepEqual(writes.at(-1).where, { endpoint: subscription.endpoint, userId: 7 });
    assert.equal((await request(app).get("/api/notifications/push/config").set("x-impersonate", "1")).status, 403);
  } finally {
    process.env.NODE_ENV = originalNodeEnv;
    prisma.user.findUnique = originals.user; prisma.pushSubscription.upsert = originals.upsert; prisma.pushSubscription.deleteMany = originals.remove; prisma.pushSubscription.findFirst = originals.first;
    for (const [key, value] of [["VAPID_PUBLIC_KEY", originals.public], ["VAPID_PRIVATE_KEY", originals.private]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
