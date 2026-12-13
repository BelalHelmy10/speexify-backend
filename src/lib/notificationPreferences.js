// src/lib/notificationPreferences.js
import { prisma } from "./prisma.js";
import { allowsReminder, REMINDER_TYPES } from "./sessionReminderPolicy.js";

export const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze({
  emailSessionReminders: true,
  emailSessionChanges: true,
  inAppSessionReminders: true,
  pushSessionReminders: true,
  // Phone notifications in the Speexify app for new or reviewed homework, and
  // for session notes and completed sessions. The in-app notices still come.
  appHomeworkNotices: true,
  appFeedbackNotices: true,
  whatsappSessionReminders: true,
  weeklyProgressDigest: true,
  productUpdates: false,
  adminInAppOperationalAlerts: true,
  adminEmailCriticalAlerts: true,
  adminDailyDigest: true,
});

const SESSION_CHANGE_TYPES = new Set([
  "booking_confirmed",
  "new_booking",
  "session_updated",
  "session_canceled",
]);
const PROGRESS_TYPES = new Set(["session_completed", "feedback_received"]);

export async function getNotificationPreferences(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { notificationPreferences: true },
  });

  return {
    ...DEFAULT_NOTIFICATION_PREFERENCES,
    ...(user?.notificationPreferences || {}),
  };
}

/**
 * Whether an in-app notification should be created for this user + type.
 */
export async function shouldDeliverInAppNotification(userId, type) {
  const prefs = await getNotificationPreferences(userId);
  const normalized = String(type || "");

  if (REMINDER_TYPES.has(normalized)) {
    return allowsReminder(prefs, normalized.slice("reminder_".length), "IN_APP");
  }

  if (SESSION_CHANGE_TYPES.has(normalized)) {
    return prefs.emailSessionChanges !== false;
  }

  if (PROGRESS_TYPES.has(normalized)) {
    return prefs.weeklyProgressDigest !== false;
  }

  if (normalized === "payment_receipt") return true;
  if (normalized === "test") return true;
  if (normalized.startsWith("product_")) return prefs.productUpdates === true;

  return true;
}
