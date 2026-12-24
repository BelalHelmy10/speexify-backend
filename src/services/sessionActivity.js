// Join and leave clicks (SessionActivityEvent), and the links that record one.
//
// A lesson on Google Meet is joined outside Speexify, so a click on the way in
// is the only sign that someone came. The website and the app report their own
// buttons. A link in an email or a WhatsApp message goes to Speexify first
// (/go/<token>), which saves the click and passes the person on at once.

import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { LESSON_MEETING, lessonMeetUrl } from "../lib/lessonCall.js";
import { SESSION_SECRET } from "../config/env.js";
import { siteUrl } from "./emailTemplates.js";

/** "shared" is a link someone copied and sent; "whatsapp" the automatic reminder. */
export const JOIN_SOURCES = Object.freeze(["website", "app", "email", "shared", "whatsapp"]);

/** Saves one click; the same event id is saved once. */
export async function saveActivity(db, { eventId, sessionId, userId, action, at, source = null }) {
  await db.$executeRaw`INSERT INTO "SessionActivityEvent" ("eventId", "sessionId", "userId", "action", "occurredAt", "source") VALUES (${eventId}, ${sessionId}, ${userId}, ${action}, ${at}, ${source}) ON CONFLICT ("eventId") DO NOTHING`;
}

// Two taps in a row, or a browser asking twice, are one click.
const ONE_CLICK_MS = 10_000;

/** A person opened a link into their lesson. */
export function saveLinkClick(db, { sessionId, userId, source, now = new Date() }) {
  const eventId = `link-${sessionId}-${userId}-${source}-${Math.floor(now.getTime() / ONE_CLICK_MS)}`;
  return saveActivity(db, { eventId, sessionId, userId, action: "join", at: now, source });
}

// Signed, not stored. It names the lesson and the person, signs nobody in, and
// gives no more than the Google Meet link it stands for.
const PURPOSE = "lesson-join:v1";
const TOKEN = /^(\d{1,10})-(\d{1,10})-([A-Za-z0-9_-]{16})$/;
const MEET_CODE = /^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#]|$)/;
// A lesson can run over, and someone may drop out and come back.
const AFTER_END_MS = 60 * 60_000;
const DEFAULT_LENGTH_MS = 60 * 60_000;

const signature = (sessionId, userId) =>
  createHmac("sha256", SESSION_SECRET).update(`${PURPOSE}:${sessionId}:${userId}`).digest("base64url").slice(0, 16);

export function readLessonLinkToken(token) {
  const match = TOKEN.exec(String(token || ""));
  if (!match) return null;
  const [sessionId, userId] = [Number(match[1]), Number(match[2])];
  return timingSafeEqual(Buffer.from(match[3]), Buffer.from(signature(sessionId, userId))) ? { sessionId, userId } : null;
}

/**
 * One person's own link into a lesson. The Google Meet code goes along, so the
 * website can still pass them on when the server doesn't answer.
 */
export function lessonLink({ sessionId, userId, source, meetUrl = null }) {
  const [session, user] = [Number(sessionId), Number(userId)];
  if (!Number.isSafeInteger(session) || session <= 0 || !Number.isSafeInteger(user) || user <= 0) return null;
  const code = MEET_CODE.exec(meetUrl || "")?.[1];
  return `${siteUrl()}/go/${session}-${user}-${signature(session, user)}?s=${source}${code ? `&m=${code}` : ""}`;
}

/** What a coach or an admin sends to each person on a coming lesson. */
export function lessonLinksFor(session, people) {
  if (session?.status !== "scheduled") return [];
  const meetUrl = session.backupMeetingUrl || lessonMeetUrl(session);
  return people.filter(Boolean).map((person) => ({
    userId: person.id, name: person.name || person.email || "",
    role: person.id === session.teacherId || person.role === "teacher" ? "coach" : "learner",
    url: lessonLink({ sessionId: session.id, userId: person.id, source: "shared", meetUrl }),
  }));
}

/**
 * Where a link leads now, saving the click when a person (not a link preview)
 * opened it. `viewer` is whoever is signed in on that browser, if anyone.
 */
export async function openLessonLink(token, { source, byPerson = false, viewer = null, db = prisma, now = new Date(), onError = () => {} } = {}) {
  const named = readLessonLinkToken(token);
  if (!named) return { error: "invalid" };
  const { sessionId, userId } = named;
  const session = await db.session.findUnique({
    where: { id: sessionId },
    select: {
      id: true, status: true, startAt: true, endAt: true, userId: true, teacherId: true, joinUrl: true, backupMeetingUrl: true,
      meeting: LESSON_MEETING, participants: { select: { userId: true, status: true } },
    },
  });
  const onLesson = session && (session.userId === userId || session.teacherId === userId
    || (session.participants || []).some((p) => p.userId === userId && p.status !== "canceled"));
  if (!onLesson) return { error: "invalid" };

  const end = session.endAt ? new Date(session.endAt).getTime() : new Date(session.startAt).getTime() + DEFAULT_LENGTH_MS;
  // The lesson page says it was cancelled, or shows what came of it.
  if (session.status === "canceled" || now.getTime() > end + AFTER_END_MS) return { url: `/dashboard/sessions/${sessionId}`, joined: false };

  // A coach or an admin trying out someone else's link isn't that person.
  const someoneElse = viewer && viewer.id !== userId && viewer.role !== "learner";
  if (byPerson && !someoneElse) {
    // Never in the way of joining.
    await saveLinkClick(db, { sessionId, userId, source: JOIN_SOURCES.includes(source) ? source : "shared", now }).catch(onError);
  }
  return { url: session.backupMeetingUrl || lessonMeetUrl(session) || session.joinUrl || `/classroom/${sessionId}`, joined: true };
}
