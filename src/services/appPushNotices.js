// Learner notices (new homework, coach feedback, booking changes) also go to
// the Speexify app as phone notifications. The in-app copy holds Arabic and
// English together ("AR | EN" titles, "AR\nEN" bodies); phones get the half in
// the learner's notification language: Arabic unless they picked English.

import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { sendAppPush } from "./appPushService.js";
import { getNotificationPreferences, notificationLanguage } from "../lib/notificationPreferences.js";

/** Which app screen each notice opens. Notices not listed here stay in-app only. */
function appPathFor(type, data = {}) {
  const sessionId = Number(data?.sessionId);
  const hasSession = Number.isSafeInteger(sessionId) && sessionId > 0;
  switch (type) {
    case "homework_assigned":
    case "homework_reviewed":
      return data?.homeworkId ? `/homework/${encodeURIComponent(String(data.homeworkId))}` : "/homework";
    case "feedback_received":
    case "session_completed":
      return hasSession ? `/recap/${sessionId}` : "/sessions";
    case "booking_confirmed":
    case "new_booking":
    case "session_updated":
    case "teacher_updated":
      return hasSession ? `/session-info/${sessionId}` : "/sessions";
    case "session_canceled":
      return "/sessions";
    case "plan_ending":
    case "plan_used_up":
      return "/me";
    default:
      return null;
  }
}

/** The app's switch for this notice, if the learner can turn it off there. */
export function appSwitchFor(type) {
  if (type === "homework_assigned" || type === "homework_reviewed") return "appHomeworkNotices";
  if (type === "feedback_received" || type === "session_completed") return "appFeedbackNotices";
  return null;
}

/** Picks one language from the bilingual in-app copy. */
export function pickLanguage({ title, body }, locale) {
  const titles = String(title || "").split(" | ");
  const bodies = String(body || "").split("\n");
  if (titles.length !== 2) return { title: String(title || ""), body: String(body || "") };
  const i = locale === "ar" ? 0 : 1;
  return { title: titles[i].trim(), body: (bodies.length === 2 ? bodies[i] : bodies.join(" ")).trim() };
}

export async function pushNoticeToApp(notification) {
  const path = appPathFor(notification.type, notification.data || {});
  if (!path) return;
  const devices = await prisma.appPushToken.findMany({
    where: { userId: notification.userId },
    select: { id: true, token: true },
  });
  if (!devices.length) return;
  const preferences = await getNotificationPreferences(notification.userId);
  const setting = appSwitchFor(notification.type);
  if (setting && preferences[setting] === false) return;
  const copy = pickLanguage(notification, notificationLanguage(preferences));
  for (const device of devices) {
    try {
      await sendAppPush(device.token, {
        title: copy.title,
        body: copy.body,
        data: { path, notificationId: notification.id, type: notification.type },
        ttlSeconds: 3 * 24 * 3600,
        collapseId: `notice-${notification.id}`,
      });
    } catch (error) {
      if (error?.deviceGone) {
        await prisma.appPushToken.deleteMany({ where: { id: device.id } }).catch(() => {});
      } else {
        logger.warn({ err: error, userId: notification.userId, type: notification.type }, "[app push] notice failed");
      }
    }
  }
}
