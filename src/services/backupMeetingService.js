// Plan B for a lesson: when the Speexify classroom fails (no microphone, the
// learner can't get in, slow internet), the teacher moves the lesson to their
// own permanent Google Meet link. Learners hear about it everywhere at once:
// the classroom banner, an in-app notice, a device notification, one email in
// Arabic and English, and WhatsApp when a template for it is configured.

import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { createNotification } from "./notificationsService.js";
import { enqueueEmail } from "./emailService.js";
import { backupMeetingEmail, normalizeEmailLocale } from "./emailTemplates.js";
import { pushConfiguration } from "./pushNotificationService.js";
import { pickLanguage } from "./appPushNotices.js";
import { learnerNotificationCopy } from "./learnerNotificationCopy.js";
import { notificationLanguage } from "../lib/notificationPreferences.js";
import { toWhatsAppNumber, whatsappConfiguration } from "./whatsappService.js";

export const BACKUP_MEETING_REASONS = Object.freeze(["microphone", "cant_join", "slow_internet", "other"]);
export const BACKUP_MEETING_EVENT = "class_backup_meeting";
// Two notices for the coach: a one-to-one learner who couldn't connect is
// already waiting on Google Meet, or a learner is stuck and asks to move.
export const LEARNER_ON_BACKUP_EVENT = "learner_on_backup";
export const BACKUP_REQUESTED_EVENT = "backup_requested";
// A stuck learner may tap again and again; the coach hears about it once per
// learner in this time.
const REQUEST_REPEAT_MS = 3 * 60_000;

const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
// The switch is for a lesson about to start or running: from 30 minutes
// before it starts until it ends (or 3 hours after the start if no end is set).
const OPEN_BEFORE_MS = 30 * 60_000;
const OPEN_AFTER_START_MS = 3 * 60 * 60_000;

/**
 * Only Google Meet meeting links are accepted, written the way Meet shows
 * them: meet.google.com/abc-defg-hij. Anything else (a lookup link, another
 * site) returns null, so a typo or a pasted phishing link never reaches a
 * learner. Returns the canonical https link.
 */
export function normalizeMeetUrl(value) {
  let raw = String(value || "").trim();
  if (!raw) return null;
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.hostname.toLowerCase() !== "meet.google.com") return null;
  const code = url.pathname.replace(/^\/+|\/+$/g, "").toLowerCase();
  if (!MEET_CODE.test(code)) return null;
  return `https://meet.google.com/${code}`;
}

export function meetCode(url) {
  const normalized = normalizeMeetUrl(url);
  return normalized ? normalized.slice("https://meet.google.com/".length) : null;
}

export function isBackupWindowOpen(session, now = new Date()) {
  const start = new Date(session.startAt).getTime();
  const end = session.endAt ? new Date(session.endAt).getTime() : start + OPEN_AFTER_START_MS;
  const t = now.getTime();
  return t >= start - OPEN_BEFORE_MS && t <= end;
}

/** Everyone booked into the lesson, except people who canceled their seat. */
export function activeLearnerIds(session) {
  const ids = new Set();
  if (session.userId) ids.add(session.userId);
  for (const participant of session.participants || []) {
    if (participant.status !== "canceled") ids.add(participant.userId);
  }
  if (session.teacherId) ids.delete(session.teacherId);
  return [...ids];
}

function firstName(name) {
  return String(name || "").trim().split(/\s+/)[0] || "";
}

/**
 * The text a teacher can paste into any chat. One language per line, Arabic
 * first, like every learner message. The Arabic line holds no Latin text, so
 * no teacher name or "Google Meet" in it.
 */
export function backupMeetingMessage({ url, teacherName, planned = false }) {
  const teacher = String(teacherName || "").trim();
  // Nothing moved: the lesson was always going to be there.
  if (planned) {
    return ["رابط جلستك هنا:", url, teacher ? `Your lesson with ${teacher} is on Google Meet. Join here:` : "Your lesson is on Google Meet. Join here:", url].join("\n");
  }
  return [
    "جلستك اتنقلت لرابط بديل. ادخل من هنا:",
    url,
    teacher ? `Your lesson with ${teacher} has moved to Google Meet. Join here:` : "Your lesson has moved to Google Meet. Join here:",
    url,
  ].join("\n");
}

/** In-app and device notice: Arabic first, then English, as for reminders. */
export function backupMeetingNotice({ url, sessionId }) {
  return {
    ...learnerNotificationCopy("backup_meeting"),
    data: { sessionId, joinUrl: url, backupMeeting: true, learnerBilingual: true },
  };
}

/**
 * WhatsApp needs a template approved by Meta. Set WHATSAPP_BACKUP_TEMPLATE to
 * its name to turn this channel on. Parameters: body {{1}} first name,
 * {{2}} teacher name, {{3}} first name, {{4}} teacher name (Arabic then
 * English); URL button https://meet.google.com/{{1}} with the meeting code.
 */
export function backupWhatsAppConfiguration() {
  const base = whatsappConfiguration();
  const template = String(process.env.WHATSAPP_BACKUP_TEMPLATE || "").trim();
  return {
    enabled: base.enabled && Boolean(template),
    template,
    language: process.env.WHATSAPP_BACKUP_TEMPLATE_LANGUAGE || base.language,
  };
}

export function buildBackupWhatsApp({ learner, teacherName, url }) {
  const config = backupWhatsAppConfiguration();
  const name = firstName(learner.name);
  const teacher = String(teacherName || "").trim();
  return {
    template: config.template,
    language: config.language,
    body: [name || "صديقنا", teacher || "مدرّبك", name || "there", teacher || "your teacher"],
    button: meetCode(url),
  };
}

/**
 * Queue the push and WhatsApp messages in the durable outbox, so the worker
 * retries them; they expire when the lesson ends. The in-app notice and the
 * email go out through their usual paths.
 */
export async function notifyLearnersOfBackup({ session, url, teacherName, db = prisma, now = new Date() }) {
  const learnerIds = activeLearnerIds(session);
  if (!learnerIds.length) return { learners: 0, whatsapp: 0, push: 0 };
  const pushEnabled = pushConfiguration().enabled;
  const whatsapp = backupWhatsAppConfiguration();
  const learners = await db.user.findMany({
    where: { id: { in: learnerIds }, isDisabled: false },
    select: { id: true, name: true, email: true, phone: true, language: true, notificationPreferences: true, ...(pushEnabled ? { pushSubscriptions: { select: { id: true } } } : {}) },
  });

  const end = session.endAt ? new Date(session.endAt) : new Date(new Date(session.startAt).getTime() + OPEN_AFTER_START_MS);
  const expiresAt = new Date(Math.max(end.getTime(), now.getTime() + 15 * 60_000));
  const notice = backupMeetingNotice({ url, teacherName, sessionId: session.id });
  const switchKey = `${session.id}:${new Date(now).getTime()}`;
  const rows = [];
  let whatsappQueued = 0;
  let pushQueued = 0;

  for (const learner of learners) {
    try {
      await createNotification({
        userId: learner.id, type: BACKUP_MEETING_EVENT, title: notice.title, body: notice.body,
        data: notice.data, skipPreferenceCheck: true, skipDedup: true,
      });
    } catch (err) {
      logger.error({ err, userId: learner.id, sessionId: session.id }, "[backup-meeting] in-app notice failed");
    }

    if (learner.email) {
      try {
        const email = backupMeetingEmail({ name: learner.name, teacherName, url });
        await enqueueEmail(learner.email, email.subject, email.html, { userId: learner.id, eventType: BACKUP_MEETING_EVENT, locale: "ar" });
      } catch (err) {
        logger.error({ err, userId: learner.id, sessionId: session.id }, "[backup-meeting] email failed");
      }
    }

    const base = {
      userId: learner.id, sessionId: session.id, sessionStartAt: session.startAt,
      eventType: BACKUP_MEETING_EVENT, subject: notice.title, bodyHtml: "",
      nextAttemptAt: now, expiresAt,
      // Device notifications may only open Speexify pages, so this one opens
      // the dashboard, where the lesson card shows "Join on Google Meet".
      payload: { title: notice.title, body: notice.body, data: notice.data, url: "/ar/dashboard", expiresAt: expiresAt.toISOString(), userId: learner.id },
    };
    // Browser notifications in one language: Arabic unless the learner picked English.
    const language = notificationLanguage(learner.notificationPreferences || {});
    const browser = { ...pickLanguage(notice, language), locale: language, url: language === "ar" ? "/ar/dashboard" : "/dashboard" };
    for (const subscription of learner.pushSubscriptions || []) {
      rows.push({ ...base, payload: { ...base.payload, ...browser }, channel: "PUSH", recipient: String(learner.id), pushSubscriptionId: subscription.id,
        deliveryKey: `backup:${switchKey}:${learner.id}:PUSH:${subscription.id}` });
      pushQueued += 1;
    }
    const to = whatsapp.enabled ? toWhatsAppNumber(learner.phone) : null;
    if (to && meetCode(url)) {
      rows.push({ ...base, channel: "WHATSAPP", recipient: to,
        payload: { ...base.payload, whatsapp: buildBackupWhatsApp({ learner, teacherName, url }) },
        deliveryKey: `backup:${switchKey}:${learner.id}:WHATSAPP` });
      whatsappQueued += 1;
    }
  }

  if (rows.length) {
    try {
      await db.notificationDelivery.createMany({ data: rows, skipDuplicates: true });
    } catch (err) {
      logger.error({ err, sessionId: session.id }, "[backup-meeting] could not queue push/WhatsApp");
      return { learners: learners.length, whatsapp: 0, push: 0 };
    }
  }
  return { learners: learners.length, whatsapp: whatsappQueued, push: pushQueued };
}

/** The coach who gives the lesson (an admin, for some training sessions). */
export function lessonCoachId(session) {
  return session.teacherId || session.trainingAdminId || null;
}

/** One learner booked, so their own tap may move the lesson straight away. */
export function isOneToOne(session) {
  return session.type === "ONE_ON_ONE" && activeLearnerIds(session).length === 1;
}

/**
 * What the coach reads, in the language of their account. The Arabic holds no
 * learner name, which is often in Latin letters; the alert on the page shows
 * the name on a line of its own.
 */
export function coachBackupCopy({ waiting, hasLink, learnerName, language }) {
  const name = firstName(learnerName);
  if (language === "ar") {
    if (waiting) return { title: "المتعلّم ينتظرك على الرابط البديل", body: "لم يتمكّن من الاتصال داخل الجلسة. انضم إليه الآن." };
    return {
      title: "متعلّم لا يستطيع الاتصال بالجلسة",
      body: hasLink ? "يمكنك نقل الجلسة للجميع إلى الرابط البديل بضغطة واحدة." : "أضف رابطك البديل لنقل الجلسة إليه.",
    };
  }
  if (waiting) return { title: `${name || "Your learner"} is waiting on Google Meet`, body: "They couldn't connect in the classroom. Join them now." };
  return {
    title: `${name || "A learner"} can't connect to the lesson`,
    body: hasLink ? "You can move everyone to Google Meet with one tap." : "Add your Google Meet link to move the lesson there.",
  };
}

/**
 * Tell the coach that a learner is waiting on Google Meet (url set) or is
 * stuck and can't move the lesson alone (url null): the bell, which also shows
 * the alert on any open Speexify page, and a browser notification.
 */
export async function notifyCoachOfBackup({ session, learnerId, url = null, hasLink = Boolean(url), db = prisma, now = new Date() }) {
  const coachId = lessonCoachId(session);
  if (!coachId) return { told: false };
  const pushEnabled = pushConfiguration().enabled;
  const people = await db.user.findMany({
    where: { id: { in: [coachId, learnerId] }, isDisabled: false },
    select: { id: true, name: true, language: true, ...(pushEnabled ? { pushSubscriptions: { select: { id: true } } } : {}) },
  });
  const coach = people.find((person) => person.id === coachId);
  if (!coach) return { told: false };
  const learnerName = people.find((person) => person.id === learnerId)?.name || null;
  const language = normalizeEmailLocale(coach.language);
  const type = url ? LEARNER_ON_BACKUP_EVENT : BACKUP_REQUESTED_EVENT;
  const copy = coachBackupCopy({ waiting: Boolean(url), hasLink, learnerName, language });
  const at = new Date(now).getTime();
  const key = `${type}:${session.id}:${learnerId}:${url ? at : Math.floor(at / REQUEST_REPEAT_MS)}`;
  const data = { sessionId: session.id, learnerId, learnerName, hasLink, ...(url ? { joinUrl: url } : {}) };

  let told = false;
  try {
    await createNotification({ userId: coachId, type, ...copy, data, skipPreferenceCheck: true, skipDedup: true, deliveryKey: key });
    told = true;
  } catch (err) {
    logger.error({ err, userId: coachId, sessionId: session.id }, "[backup-meeting] coach notice failed");
  }

  const expiresAt = new Date(at + 15 * 60_000);
  // Device notifications may only open Speexify pages: the lesson page has
  // the Google Meet button.
  const page = `${language === "ar" ? "/ar" : ""}/dashboard/sessions/${session.id}`;
  const rows = (coach.pushSubscriptions || []).map((subscription) => ({
    userId: coachId, sessionId: session.id, sessionStartAt: session.startAt,
    eventType: type, subject: copy.title, bodyHtml: "", nextAttemptAt: now, expiresAt,
    channel: "PUSH", recipient: String(coachId), pushSubscriptionId: subscription.id,
    payload: { ...copy, data, url: page, locale: language, expiresAt: expiresAt.toISOString(), userId: coachId },
    deliveryKey: `${key}:PUSH:${subscription.id}`,
  }));
  if (rows.length) {
    try {
      await db.notificationDelivery.createMany({ data: rows, skipDuplicates: true });
      told = true;
    } catch (err) {
      logger.error({ err, sessionId: session.id }, "[backup-meeting] could not queue the coach's push");
    }
  }
  return { told };
}
