export const DEFAULT_REMINDER_TIMES = Object.freeze(["1h", "15m", "start"]);
export const REMINDER_MINUTES = Object.freeze({ "24h": 1440, "6h": 360, "1h": 60, "30m": 30, "15m": 15, start: 0 });
export const REMINDER_TYPES = new Set(Object.keys(REMINDER_MINUTES).map((kind) => `reminder_${kind}`));

export function reminderTimes(preferences = {}) {
  if (Array.isArray(preferences.reminderTimes)) {
    return [...new Set(preferences.reminderTimes.filter((kind) => Object.hasOwn(REMINDER_MINUTES, kind)))];
  }
  // Preserve explicit opt-outs; enabled accounts receive the new standard.
  return preferences.reminderLeadTime === "none" ? [] : [...DEFAULT_REMINDER_TIMES];
}

// WhatsApp sends one reminder per session, at this time, whatever times the
// learner picked for email and push: several messages would feel like spam.
export const WHATSAPP_REMINDER_KIND = "1h";

export function allowsReminder(preferences, kind, channel) {
  if (channel === "WHATSAPP") {
    // Clearing every reminder time is an opt-out of all reminders.
    return preferences?.whatsappSessionReminders !== false && kind === WHATSAPP_REMINDER_KIND
      && reminderTimes(preferences).length > 0;
  }
  // The learner app follows the same switch as browser notifications.
  const setting = { EMAIL: "emailSessionReminders", IN_APP: "inAppSessionReminders", PUSH: "pushSessionReminders", APP_PUSH: "pushSessionReminders" }[channel];
  return Boolean(setting) && preferences?.[setting] !== false && reminderTimes(preferences).includes(kind);
}

export function sessionRecipientIds(session) {
  const members = session.participants?.length
    ? session.participants.filter((p) => p.status !== "canceled").map((p) => p.userId)
    : session.userId ? [session.userId] : [];
  return [...new Set([...members, session.teacherId, session.type === "TRAINING" ? session.trainingAdminId : null].filter(Boolean))];
}

export function reminderWindow(startAt, kind) {
  const dueAt = new Date(new Date(startAt).getTime() - REMINDER_MINUTES[kind] * 60_000);
  const graceMs = REMINDER_MINUTES[kind] >= 360 ? 10 * 60_000 : 2 * 60_000;
  return { dueAt, expiresAt: new Date(dueAt.getTime() + graceMs) };
}

export function reminderMatchesSession(delivery, session, now = new Date()) {
  return Boolean(session && session.status === "scheduled"
    && new Date(session.startAt).getTime() === new Date(delivery.sessionStartAt).getTime()
    && (!session.endAt || new Date(session.endAt) > now)
    && sessionRecipientIds(session).includes(delivery.userId));
}

export function sessionReminderPath(sessionId, language = "en") {
  return `${language === "ar" ? "/ar" : ""}/dashboard/sessions/${Number(sessionId)}`;
}
