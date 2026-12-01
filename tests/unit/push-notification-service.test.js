import test from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { generateRequestDetails, generateVAPIDKeys } from "web-push";
import { pushTransport, sendDeviceNotification } from "../../src/services/pushNotificationService.js";

test("device delivery builds a real encrypted Web Push request with bounded expiry", async () => {
  const original = pushTransport.sendNotification;
  const before = { public: process.env.VAPID_PUBLIC_KEY, private: process.env.VAPID_PRIVATE_KEY, subject: process.env.VAPID_SUBJECT };
  const vapid = generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
  process.env.VAPID_SUBJECT = "mailto:support@speexify.com";
  const receiver = createECDH("prime256v1");
  receiver.generateKeys();
  const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/test-only", p256dh: receiver.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
  // Exercise the installed provider's cryptography and request validation
  // without making an external request or contacting a real device.
  pushTransport.sendNotification = async (...args) => generateRequestDetails(...args);
  try {
    const details = await sendDeviceNotification(subscription, { title: "Session starts now", userId: 1 }, { ttl: 900, topic: "test-reminder" });
    assert.equal(details.method, "POST");
    assert.equal(details.endpoint, subscription.endpoint);
    assert.equal(Number(details.headers.TTL), 120);
    assert.equal(details.headers["Content-Encoding"], "aes128gcm");
    assert.match(details.headers.Authorization, /^vapid /);
    assert.ok(Buffer.isBuffer(details.body));
    assert.ok(!details.body.toString().includes("Session starts now"));
  } finally {
    pushTransport.sendNotification = original;
    for (const [key, value] of [["VAPID_PUBLIC_KEY", before.public], ["VAPID_PRIVATE_KEY", before.private], ["VAPID_SUBJECT", before.subject]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
