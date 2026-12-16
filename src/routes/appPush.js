import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { requireAuth } from "../middleware/auth-helpers.js";
import { isExpoPushToken, sendAppPush } from "../services/appPushService.js";
import { APP_MIN_BUILDS, APP_STORE_URLS } from "../config/appVersions.js";
import { getNotificationPreferences, notificationLanguage } from "../lib/notificationPreferences.js";

// Phones running the Speexify learner app register here for notifications.
const tokenSchema = z.string().max(200).refine(isExpoPushToken);
const registerBody = z.object({
  token: tokenSchema,
  platform: z.enum(["ios", "android"]),
  locale: z.enum(["en", "ar"]).default("en"),
  // Android channels the app has made: 2 = sessions, learning and account.
  channels: z.number().int().min(1).max(9).default(1),
}).strict();
const tokenBody = z.object({ token: tokenSchema }).strict();

const router = Router();

// Checked by the learner app when it opens, before sign-in.
router.get("/app/config", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=300");
  res.json({
    android: { minBuild: APP_MIN_BUILDS.android, storeUrl: APP_STORE_URLS.android },
    ios: { minBuild: APP_MIN_BUILDS.ios, storeUrl: APP_STORE_URLS.ios },
  });
});
router.use("/notifications/app", requireAuth, (req, res, next) => {
  if (req.session.asUserId) return res.status(403).json({ error: "Switch back to your own account to manage this device" });
  res.setHeader("Cache-Control", "no-store");
  next();
});

router.post("/notifications/app/tokens", async (req, res) => {
  const parsed = registerBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid app token" });
  try {
    const { token, platform, locale, channels } = parsed.data;
    // A phone belongs to whoever signed in on it last.
    await prisma.appPushToken.upsert({
      where: { token },
      create: { userId: req.user.id, token, platform, locale, channels },
      update: { userId: req.user.id, platform, locale, channels },
    });
    return res.json({ registered: true });
  } catch (error) {
    logger.error({ err: error }, "POST /notifications/app/tokens failed");
    return res.status(500).json({ error: "Could not save this phone" });
  }
});

// POST rather than DELETE so phones never need a request body on DELETE.
router.post("/notifications/app/tokens/remove", async (req, res) => {
  const parsed = tokenBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid app token" });
  try {
    await prisma.appPushToken.deleteMany({ where: { token: parsed.data.token, userId: req.user.id } });
    return res.json({ registered: false });
  } catch (error) {
    logger.error({ err: error }, "POST /notifications/app/tokens/remove failed");
    return res.status(500).json({ error: "Could not remove this phone" });
  }
});

const testLimiter = rateLimit({ windowMs: 60_000, limit: 5, keyGenerator: (req) => String(req.user.id), standardHeaders: "draft-7", legacyHeaders: false });
router.post("/notifications/app/test", testLimiter, async (req, res) => {
  const parsed = tokenBody.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid app token" });
  try {
    const row = await prisma.appPushToken.findFirst({ where: { token: parsed.data.token, userId: req.user.id } });
    if (!row) return res.status(404).json({ error: "Turn on notifications on this phone first" });
    // In the learner's notification language, like every other phone notification.
    const ar = notificationLanguage(await getNotificationPreferences(req.user.id)) === "ar";
    await sendAppPush(row.token, {
      title: "Speexify",
      body: ar ? "إشعارات الجلسات شغّالة على الهاتف ده." : "Session notifications are working on this phone.",
      data: { path: "/" },
      ttlSeconds: 300,
    });
    return res.json({ sent: true });
  } catch (error) {
    if (error.deviceGone) {
      await prisma.appPushToken.deleteMany({ where: { token: parsed.data.token, userId: req.user.id } });
      return res.status(410).json({ error: "This phone's notification token expired. Turn notifications on again." });
    }
    logger.error({ err: error }, "POST /notifications/app/test failed");
    return res.status(502).json({ error: "Could not deliver the test notification. Please try again." });
  }
});

export default router;
