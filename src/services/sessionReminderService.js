import { LESSON_MEETING, lessonMeetUrl } from "../lib/lessonCall.js";
import { prisma } from "../lib/prisma.js";
import { allowsReminder, reminderWindow, sessionReminderPreferences, sessionReminderTimes, sessionRecipientIds, sessionReminderPath, reminderMatchesSession, WHATSAPP_REMINDER_KIND } from "../lib/sessionReminderPolicy.js";
import { bilingualLearnerEmail, emailCopy, formatEmailDate, normalizeEmailLocale, reminderEmail } from "./emailTemplates.js";
import { notificationLanguage } from "../lib/notificationPreferences.js";
import { learnerReminderCopy, learnerReminderText } from "./learnerNotificationCopy.js";
import { pushConfiguration } from "./pushNotificationService.js";
import { buildWhatsAppReminder, toWhatsAppNumber, whatsappConfiguration } from "./whatsappService.js";
import { trialJoinUrl } from "./trialJoinLinks.js";
import { lessonLink } from "./sessionActivity.js";

// Bumped when the learner reminder wording changes, so reminders queued
// with older wording are rewritten before their first send.
// 3: a free session's reminder carries its no-sign-in join link.
// 4: the Google Meet link is the learner's own, so opening it is recorded.
export const LEARNER_REMINDER_COPY = 4;

/** One-language reminder for a phone or browser. Learners get Speexify's
 * reminder wording (no session title or time zone inside the Arabic). */
export function buildAppReminder(session, person, kind, locale) {
  const language = locale === "ar" ? "ar" : "en";
  const data = { sessionId: session.id, path: `/session/${Number(session.id)}` };
  if (person.role === "learner") {
    return { ...learnerReminderText(kind, { startAt: session.startAt, timeZone: person.timezone, trial: Boolean(session.isTrial) }, language), data };
  }
  return {
    title: emailCopy(language, "reminderTitle")[kind],
    body: `${session.title} · ${formatEmailDate(session.startAt, person.timezone, language)}`,
    data,
  };
}

/** The language of a person's phone and browser reminders: a learner's
 * notification language (Arabic unless they picked English); for coaches
 * and admins, the phone's language or their account's. */
export function deviceReminderLanguage(person, deviceLocale = null) {
  if (person.role === "learner") return notificationLanguage(person.notificationPreferences || {});
  return (deviceLocale || normalizeEmailLocale(person.language)) === "ar" ? "ar" : "en";
}

/** One-language browser reminder for a learner, opening the session page in that language. */
export function buildBrowserReminder(session, person, kind, language) {
  const app = buildAppReminder(session, person, kind, language);
  const url = sessionReminderPath(session.id, language);
  return {
    title: app.title, body: app.body, locale: language, url,
    data: { sessionId: session.id, startAt: new Date(session.startAt).toISOString(), endAt: session.endAt ? new Date(session.endAt).toISOString() : null, sessionType: session.type, href: url },
  };
}

export function buildSessionReminder(session, person, kind) {
  const isLearner = person.role === "learner";
  const locale = isLearner ? "ar" : normalizeEmailLocale(person.language);
  const path = sessionReminderPath(session.id, locale);
  const origin = String(process.env.FRONTEND_URL || "https://speexify.com").replace(/\/+$/, "");
  const when = formatEmailDate(session.startAt, person.timezone, locale);
  const lessonMeet = lessonMeetUrl(session);
  const time = {
    en: { "24h": "24 hours", "6h": "6 hours", "1h": "about an hour", "30m": "30 minutes", "15m": "15 minutes", start: "now" },
    ar: { "24h": "24 ساعة", "6h": "6 ساعات", "1h": "ساعة تقريبًا", "30m": "30 دقيقة", "15m": "15 دقيقة", start: "الآن" },
  };
  const render = (language) => reminderEmail({
    role: person.id === session.teacherId ? "teacher" : "learner",
    kind, name: person.name, sessionTitle: session.title,
    teacherName: session.teacher?.name || session.trainingAdmin?.name || (language === "ar" ? "مدرّبك" : "your trainer"),
    learnerNames: (session.participants || []).filter((p) => p.status !== "canceled").map((p) => p.user?.name).filter(Boolean).join(", ") || (locale === "ar" ? "المشاركون" : "your participants"),
    learnerCount: sessionRecipientIds(session).length - 1,
    when: formatEmailDate(session.startAt, person.timezone, language),
    timeUntil: time[language][kind], joinUrl: `${origin}${sessionReminderPath(session.id, language)}`, locale: language,
    // A free session's learner joins with one tap, no sign-in.
    joinLink: isLearner && session.isTrial ? trialJoinUrl(session.id, person.id, language) : null,
    // Only the coach's own email holds their Google Meet link, so they can send
    // it themselves if Speexify can't be opened at all.
    // A lesson planned on Google Meet has a link of its own.
    ...(person.id === session.teacherId ? { backupUrl: session.teacher?.backupMeetingUrl || null } : {}),
    meetUrl: lessonMeet && lessonLink({ sessionId: session.id, userId: person.id, source: "email", meetUrl: lessonMeet }),
  });
  const email = isLearner ? bilingualLearnerEmail(render) : render(locale);
  // The bell's copy: Arabic then English, one line each.
  const notice = isLearner ? learnerReminderCopy(kind, { startAt: session.startAt, timeZone: person.timezone, trial: Boolean(session.isTrial) }) : null;
  return { ...email,
    title: isLearner ? notice.title : emailCopy(locale, "reminderTitle")[kind],
    body: isLearner ? notice.body : `${session.title} · ${when}`,
    data: { sessionId: session.id, startAt: session.startAt.toISOString(), endAt: session.endAt?.toISOString() || null, sessionType: session.type, href: path, ...(isLearner ? { learnerBilingual: true, copy: LEARNER_REMINDER_COPY } : {}) },
    locale, path,
  };
}

/** Reconcile all booking paths into a durable per-recipient/channel outbox.
 * Scanning the source of truth recovers work after restarts without browser
 * timers. Unique keys include the scheduled start, so moved sessions get new jobs.
 */
export async function scheduleSessionReminders({ db = prisma, now = new Date(), kinds = null, pushEnabled = pushConfiguration().enabled, whatsappEnabled = whatsappConfiguration().enabled } = {}) {
  let cursor = 0;
  let queued = 0;
  for (;;) {
    const sessions = await db.session.findMany({
      where: { id: { gt: cursor }, status: "scheduled", startAt: { gte: new Date(now.getTime() - 2 * 60_000), lte: new Date(now.getTime() + 24 * 60 * 60_000) } },
      include: { participants: { include: { user: { select: { name: true } } } }, teacher: { select: { name: true, backupMeetingUrl: true } }, meeting: LESSON_MEETING, trainingAdmin: { select: { name: true } } },
      orderBy: { id: "asc" }, take: 200,
    });
    if (!sessions.length) break;
    cursor = sessions.at(-1).id;
    for (const session of sessions) {
      const people = await db.user.findMany({
        where: { id: { in: sessionRecipientIds(session) }, isDisabled: false },
        select: { id: true, role: true, name: true, email: true, phone: true, language: true, timezone: true, notificationPreferences: true, pushSubscriptions: pushEnabled, appPushTokens: { select: { id: true, locale: true } } },
      });
      const rows = [];
      for (const person of people) {
        // WhatsApp reminders are for learners only, from the company number.
        const whatsappTo = whatsappEnabled && person.role === "learner" ? toWhatsAppNumber(person.phone) : null;
        const personKinds = sessionReminderTimes(person.notificationPreferences || {}, person.role, session);
        const preferences = sessionReminderPreferences(person.notificationPreferences || {}, person.role, session);
        if (whatsappTo && !personKinds.includes(WHATSAPP_REMINDER_KIND)) personKinds.push(WHATSAPP_REMINDER_KIND);
        for (const kind of personKinds) {
          if (kinds && !kinds.includes(kind)) continue;
          const { dueAt, expiresAt } = reminderWindow(session.startAt, kind);
          if (expiresAt <= now || (session.createdAt && dueAt < new Date(session.createdAt))) continue;
          const content = buildSessionReminder(session, person, kind);
          const base = {
            userId: person.id, sessionId: session.id, sessionStartAt: session.startAt,
            eventType: `reminder_${kind}`, subject: content.subject, bodyHtml: content.html,
            nextAttemptAt: dueAt, expiresAt,
            payload: { title: content.title, body: content.body, data: content.data, locale: content.locale, url: content.path, expiresAt: expiresAt.toISOString(), userId: person.id },
          };
          // Phones running the learner app get their own reminder in the app's language.
          if (allowsReminder(preferences, kind, "APP_PUSH")) {
            for (const device of person.appPushTokens || []) {
              const app = buildAppReminder(session, person, kind, deviceReminderLanguage(person, device.locale));
              rows.push({ ...base, channel: "APP_PUSH", recipient: String(device.id), pushSubscriptionId: null,
                payload: { title: app.title, body: app.body, data: app.data, appPushTokenId: device.id, expiresAt: expiresAt.toISOString(), userId: person.id },
                deliveryKey: `session:${session.id}:${new Date(session.startAt).toISOString()}:${person.id}:${kind}:APP_PUSH:${device.id}`,
              });
            }
          }
          for (const channel of ["IN_APP", "EMAIL", "PUSH", "WHATSAPP"]) {
            if (channel === "PUSH" && !pushEnabled) continue;
            if (channel === "WHATSAPP" && !whatsappTo) continue;
            if (!allowsReminder(preferences, kind, channel)) continue;
            if (channel === "EMAIL" && !person.email) continue;
            const targets = channel === "PUSH" ? person.pushSubscriptions || [] : [null];
            // A learner's browser notification is in one language, like the app's.
            const browser = channel === "PUSH" && person.role === "learner"
              ? buildBrowserReminder(session, person, kind, deviceReminderLanguage(person)) : null;
            for (const subscription of targets) {
              rows.push({ ...base, channel,
                ...(channel === "WHATSAPP" ? { payload: { ...base.payload, whatsapp: buildWhatsAppReminder(session, person) } } : {}),
                ...(browser ? { payload: { ...base.payload, ...browser } } : {}),
                recipient: channel === "EMAIL" ? person.email : channel === "WHATSAPP" ? whatsappTo : String(person.id),
                pushSubscriptionId: subscription?.id || null,
                deliveryKey: `session:${session.id}:${new Date(session.startAt).toISOString()}:${person.id}:${kind}:${channel}:${subscription?.id || 0}`,
              });
            }
          }
        }
      }
      for (let i = 0; i < rows.length; i += 100) {
        const result = await db.notificationDelivery.createMany({ data: rows.slice(i, i + 100), skipDuplicates: true });
        queued += result.count;
      }
    }
  }
  return { queued };
}

export async function checkReminderDelivery(delivery, { db = prisma, now = new Date() } = {}) {
  if (!delivery.eventType?.startsWith("reminder_")) return { allowed: true };
  if (!delivery.sessionId || !delivery.sessionStartAt || !delivery.expiresAt || new Date(delivery.expiresAt) <= now) return { allowed: false, status: "EXPIRED" };
  const kind = delivery.eventType.slice("reminder_".length);
  const { dueAt } = reminderWindow(delivery.sessionStartAt, kind);
  if (!Number.isFinite(dueAt.getTime())) return { allowed: false, status: "CANCELED" };
  if (dueAt > now) return { allowed: false, status: "PENDING", nextAttemptAt: dueAt };
  const [session, person] = await Promise.all([
    db.session.findUnique({ where: { id: delivery.sessionId }, include: { participants: { include: { user: { select: { name: true } } } }, teacher: { select: { name: true, backupMeetingUrl: true } }, meeting: LESSON_MEETING, trainingAdmin: { select: { name: true } } } }),
    db.user.findUnique({ where: { id: delivery.userId }, select: { id: true, role: true, name: true, language: true, timezone: true, isDisabled: true, email: true, phone: true, notificationPreferences: true } }),
  ]);
  if (!person || person.isDisabled || !reminderMatchesSession(delivery, session, now)
    || !allowsReminder(sessionReminderPreferences(person.notificationPreferences || {}, person.role, session), kind, delivery.channel)
    || (delivery.channel === "EMAIL" && person.email?.toLowerCase() !== delivery.recipient.toLowerCase())
    || (delivery.channel === "WHATSAPP" && (!whatsappConfiguration().enabled || toWhatsAppNumber(person.phone) !== delivery.recipient))) {
    return { allowed: false, status: "CANCELED" };
  }
  // A learner's phone and browser reminders go out in their notification
  // language as it is now, even if they changed it after the reminder was queued.
  if (person.role === "learner" && ["APP_PUSH", "PUSH"].includes(delivery.channel) && Number(delivery.attempts || 0) === 0) {
    const language = deviceReminderLanguage(person);
    const fresh = delivery.channel === "APP_PUSH"
      ? buildAppReminder(session, person, kind, language)
      : buildBrowserReminder(session, person, kind, language);
    if (fresh.title === delivery.payload?.title && fresh.body === delivery.payload?.body) return { allowed: true };
    return { allowed: true, refresh: { payload: { ...delivery.payload, ...fresh } } };
  }
  // A coach may save or change their Google Meet link after the reminder was
  // queued (up to a day before), so their email is written again as it leaves.
  if (session.teacherId && person.id === session.teacherId && delivery.channel === "EMAIL" && Number(delivery.attempts || 0) === 0) {
    const content = buildSessionReminder(session, person, kind);
    return content.html === delivery.bodyHtml && content.subject === delivery.subject
      ? { allowed: true }
      : { allowed: true, refresh: { subject: content.subject, bodyHtml: content.html, payload: delivery.payload } };
  }
  // Upgrade reminders queued before bilingual delivery, or with older wording. Freeze
  // content after the first attempt so provider idempotency remains valid.
  if (person.role === "learner" && delivery.channel !== "APP_PUSH" && Number(delivery.attempts || 0) === 0
    && (!delivery.payload?.data?.learnerBilingual || delivery.payload?.data?.copy !== LEARNER_REMINDER_COPY)) {
    const content = buildSessionReminder(session, person, kind);
    return { allowed: true, refresh: {
      subject: content.subject, bodyHtml: content.html,
      payload: { ...delivery.payload, title: content.title, body: content.body, data: content.data, locale: content.locale, url: content.path, expiresAt: new Date(delivery.expiresAt).toISOString(), userId: delivery.userId },
    } };
  }
  return { allowed: true };
}
