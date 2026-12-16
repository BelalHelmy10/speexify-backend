// Learner notices (new homework, coach feedback, booking changes) also go to
// the Speexify app as phone notifications. The in-app copy holds Arabic and
// English together ("AR | EN" titles, "AR\nEN" bodies); phones get the half in
// the learner's notification language: Arabic unless they picked English.

import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { sendAppPush } from "./appPushService.js";
import { COMEBACK_TYPES, getNotificationPreferences, notificationLanguage } from "../lib/notificationPreferences.js";

/** Which app screen each notice opens. Notices not listed here stay in-app only. */
function appPathFor(type, data = {}) {
  const sessionId = Number(data?.sessionId);
  const hasSession = Number.isSafeInteger(sessionId) && sessionId > 0;
  switch (type) {
    case "homework_assigned":
    case "homework_reviewed":
    case "homework_due":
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
    case "session_missed":
    case "book_next":
      return "/sessions";
    // Straight into the lesson: the coach is already there.
    case "coach_waiting":
      return hasSession ? `/session/${sessionId}` : "/sessions";
    // Signed up, free session not booked: the app's booking screen.
    case "free_session_waiting":
      return "/free-session-book";
    // The team books the free one again: Me has "Talk to us".
    case "trial_missed":
    // Tips and offers: Me has the plan, "Book" and "See plans".
    case "trial_followup":
    case "sessions_waiting":
    case "ready_again":
      return "/me";
    case "plan_ending":
    case "plan_used_up":
    case "plan_one_left":
    case "payment_receipt":
      return "/me";
    case "placement_report_published":
      return "/level-report";
    // Plan B: tapping opens the Google Meet link (meetUrl); older app
    // versions open the session instead.
    case "class_backup_meeting":
      return hasSession ? `/session-info/${sessionId}` : "/sessions";
    default:
      return null;
  }
}

/** Android channel: sessions ("reminders"), homework and notes ("learning"),
 * plan and payments ("account"), tips and offers ("tips"). A phone gets a
 * channel only once its app has made it: 1 = "reminders" only, 2 = also
 * "learning" and "account", 3 = also "tips". */
export function channelFor(type, deviceChannels = 1) {
  if (Number(deviceChannels) < 2) return "reminders";
  if (COMEBACK_TYPES.has(type)) return Number(deviceChannels) >= 3 ? "tips" : "reminders";
  if (["homework_assigned", "homework_reviewed", "homework_due", "feedback_received", "session_completed", "placement_report_published"].includes(type)) return "learning";
  if (["plan_ending", "plan_used_up", "plan_one_left", "payment_receipt"].includes(type)) return "account";
  return "reminders";
}

const MEET_URL = /^https:\/\/meet\.google\.com\/[a-z]{3,4}-[a-z]{4}-[a-z]{3,4}$/;

/** The app's switch for this notice, if the learner can turn it off there. */
export function appSwitchFor(type) {
  if (type === "homework_assigned" || type === "homework_reviewed" || type === "homework_due") return "appHomeworkNotices";
  if (type === "feedback_received" || type === "session_completed") return "appFeedbackNotices";
  if (type === "coach_waiting") return "pushSessionReminders";
  if (COMEBACK_TYPES.has(type)) return "tipsAndOffers";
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
    select: { id: true, token: true, channels: true },
  });
  if (!devices.length) return;
  const preferences = await getNotificationPreferences(notification.userId);
  const setting = appSwitchFor(notification.type);
  if (setting && preferences[setting] === false) return;
  const copy = pickLanguage(notification, notificationLanguage(preferences));
  const joinUrl = String(notification.data?.joinUrl || "");
  const backup = notification.type === "class_backup_meeting";
  // Plan B and "coach waiting" are worth nothing once the moment has passed.
  const ttlSeconds = backup ? 3600 : notification.type === "coach_waiting" ? 15 * 60 : 3 * 24 * 3600;
  for (const device of devices) {
    try {
      await sendAppPush(device.token, {
        title: copy.title,
        body: copy.body,
        data: { path, notificationId: notification.id, type: notification.type, ...(backup && MEET_URL.test(joinUrl) ? { meetUrl: joinUrl } : {}) },
        ttlSeconds,
        collapseId: `notice-${notification.id}`,
        channelId: channelFor(notification.type, device.channels),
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
