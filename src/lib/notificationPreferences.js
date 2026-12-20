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
  // Trainer–learner messages: a phone notification in the learner app, and an
  // email when a message has waited unread for a while.
  appChatNotices: true,
  emailChatMessages: true,
  whatsappSessionReminders: true,
  // The language of a learner's phone and browser notifications. Arabic
  // unless the learner picks English (in the app, or in the website's
  // settings), whatever language their phone or the website is in.
  notificationLanguage: "ar",
  // "Tips and offers": notices that bring a learner back (free session not
  // booked yet, after the free session, sessions waiting, ready again). Off until the
  // learner says yes; Apple and Google require that consent. Asked once.
  tipsAndOffers: false,
  tipsAndOffersAsked: false,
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
// Tips and offers: only for learners who said yes.
export const COMEBACK_TYPES = new Set(["free_session_waiting", "trial_followup", "sessions_waiting", "ready_again"]);

/** "en" only when the learner picked English; Arabic otherwise. */
export function notificationLanguage(preferences) {
  return preferences?.notificationLanguage === "en" ? "en" : "ar";
}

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

  if (COMEBACK_TYPES.has(normalized)) return prefs.tipsAndOffers === true;

  if (normalized === "payment_receipt") return true;
  if (normalized === "test") return true;
  if (normalized.startsWith("product_")) return prefs.productUpdates === true;

  return true;
}
