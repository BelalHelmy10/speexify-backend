import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/auth-helpers.js";
import { pushConfiguration, sendDeviceNotification } from "../services/pushNotificationService.js";
import { getNotificationPreferences, notificationLanguage } from "../lib/notificationPreferences.js";

export function validPushEndpoint(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.username && !url.password && !url.hash
      && (!url.port || url.port === "443")
      && (host === "fcm.googleapis.com" || host === "android.googleapis.com"
        || host.endsWith(".push.services.mozilla.com")
        || host.endsWith(".notify.windows.com") || host.endsWith(".push.apple.com"));
  } catch { return false; }
}

const endpointSchema = z.string().max(2048).refine(validPushEndpoint);
const endpointBody = z.object({ endpoint: endpointSchema }).strict();
const subscriptionBody = z.object({
  endpoint: endpointSchema,
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    p256dh: z.string().max(100).regex(/^[A-Za-z0-9_-]+={0,2}$/).refine((key) => { const bytes = Buffer.from(key, "base64url"); return bytes.length === 65 && bytes[0] === 4; }),
    auth: z.string().max(32).regex(/^[A-Za-z0-9_-]+={0,2}$/).refine((key) => Buffer.from(key, "base64url").length === 16),
  }).strict(),
}).strict();

const router = Router();
router.use("/notifications/push", requireAuth, (req, res, next) => {
  if (req.session.asUserId) return res.status(403).json({ error: "Switch back to your own account to manage this device" });
  res.setHeader("Cache-Control", "no-store");
  next();
});

router.get("/notifications/push/config", (_req, res) => {
  const { enabled, publicKey } = pushConfiguration();
  res.json({ enabled, publicKey: enabled ? publicKey : null });
});

router.post("/notifications/push/subscriptions", async (req, res) => {
  const parsed = subscriptionBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid device subscription" });
  if (!pushConfiguration().enabled) return res.status(503).json({ error: "Device notifications are not configured yet" });
  try {
    const { endpoint, keys } = parsed.data;
    await prisma.pushSubscription.upsert({
      where: { endpoint },
      create: { userId: req.user.id, endpoint, p256dh: keys.p256dh, auth: keys.auth },
      update: { userId: req.user.id, p256dh: keys.p256dh, auth: keys.auth },
    });
    return res.json({ subscribed: true });
  } catch { return res.status(500).json({ error: "Could not save this device" }); }
});

router.post("/notifications/push/status", async (req, res) => {
  const parsed = endpointBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid device subscription" });
  try {
    const subscription = await prisma.pushSubscription.findFirst({ where: { endpoint: parsed.data.endpoint, userId: req.user.id }, select: { id: true } });
    return res.json({ subscribed: Boolean(subscription) });
  } catch { return res.status(500).json({ error: "Could not check this device" }); }
});

router.delete("/notifications/push/subscriptions", async (req, res) => {
  const parsed = endpointBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid device subscription" });
  try {
    await prisma.pushSubscription.deleteMany({ where: { endpoint: parsed.data.endpoint, userId: req.user.id } });
    return res.json({ subscribed: false });
  } catch { return res.status(500).json({ error: "Could not remove this device" }); }
});

const testLimiter = rateLimit({ windowMs: 60_000, limit: 5, keyGenerator: (req) => String(req.user.id), standardHeaders: "draft-7", legacyHeaders: false });
router.post("/notifications/push/test", testLimiter, async (req, res) => {
  const parsed = endpointBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid device subscription" });
  try {
    const subscription = await prisma.pushSubscription.findFirst({ where: { endpoint: parsed.data.endpoint, userId: req.user.id } });
    if (!subscription) return res.status(404).json({ error: "Enable notifications on this device first" });
    if (!pushConfiguration().enabled) return res.status(503).json({ error: "Device notifications are not configured yet" });
    const ar = req.user.role === "learner"
      ? notificationLanguage(await getNotificationPreferences(req.user.id)) === "ar"
      : req.user.language === "ar";
    await sendDeviceNotification(subscription, {
      title: "Speexify", body: ar ? "إشعارات الجلسات شغّالة على الجهاز ده." : "Session notifications are working on this device.",
      url: `${ar ? "/ar" : ""}/settings#notifications`, userId: req.user.id,
      tag: "speexify-device-test", expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }, { ttl: 60 });
    return res.json({ sent: true });
  } catch (error) {
    if ([404, 410].includes(error.statusCode)) {
      await prisma.pushSubscription.deleteMany({ where: { endpoint: parsed.data.endpoint, userId: req.user.id } });
      return res.status(410).json({ error: "This device subscription expired. Please enable notifications again." });
    }
    return res.status(502).json({ error: "Could not deliver the test notification. Please try again." });
  }
});

export default router;
