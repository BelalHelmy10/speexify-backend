import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { SESSION_SECRET } from "../config/env.js";
import { LESSON_MEETING, lessonMeetUrl } from "../lib/lessonCall.js";
import { siteUrl } from "./emailTemplates.js";

// A free-session learner's own link into their classroom, like a Zoom or Meet
// link: opening it signs them in (no password) and takes them straight in.
// It is signed, not stored. It names the session and the learner, and works
// only while that learner is on that free session: it stops once the session
// is cancelled, marked done, or an hour after it ends.

const PURPOSE = "trial-join:v1";
const TOKEN = /^(\d{1,10})-(\d{1,10})-([A-Za-z0-9_-]{43})$/;
// The classroom opens 15 minutes before the start, as on the session page.
const OPENS_BEFORE_MS = 15 * 60_000;
// For a session saved without an end time.
const DEFAULT_LENGTH_MS = 60 * 60_000;
// A learner running late, or back for the recap, can still use it a little after.
const AFTER_END_MS = 60 * 60_000;

function signature(sessionId, userId) {
  return createHmac("sha256", SESSION_SECRET).update(`${PURPOSE}:${sessionId}:${userId}`).digest("base64url");
}

export function trialJoinToken(sessionId, userId) {
  const session = Number(sessionId);
  const user = Number(userId);
  if (!Number.isSafeInteger(session) || session <= 0 || !Number.isSafeInteger(user) || user <= 0) return null;
  return `${session}-${user}-${signature(session, user)}`;
}

/** The session and learner a join token names, or null if it isn't one of ours. */
export function readTrialJoinToken(token) {
  const match = TOKEN.exec(String(token || ""));
  if (!match) return null;
  const sessionId = Number(match[1]);
  const userId = Number(match[2]);
  const given = Buffer.from(match[3]);
  const expected = Buffer.from(signature(sessionId, userId));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return { sessionId, userId };
}

// The token is in the fragment (#token=…), as in the email confirmation link,
// so it never reaches server logs or another site's referrer. `source` says how
// the learner gets it, for the record of their click; without one, by email.
export function trialJoinUrl(sessionId, userId, locale = "en", source = null) {
  const token = trialJoinToken(sessionId, userId);
  return token ? `${siteUrl()}${locale === "ar" ? "/ar" : ""}/join#token=${token}${source ? `&s=${source}` : ""}` : null;
}

const joinUserSelect = {
  id: true,
  email: true,
  name: true,
  avatarUrl: true,
  role: true,
  timezone: true,
  language: true,
  phone: true,
  marketingPhoneConsentAt: true,
  marketingPhoneOptOutAt: true,
  isDisabled: true,
  deletedAt: true,
};

/**
 * What a join link opens now. `{ session, user, open, meetUrl }` when it works
 * (`open`: the session is open, otherwise the learner sees the session page and
 * when it opens; `meetUrl`: its Google Meet, or null for the classroom), or
 * `{ error }`: "invalid", "cancelled" or "ended".
 */
export async function findTrialJoin(token, { db = prisma, now = new Date() } = {}) {
  const named = readTrialJoinToken(token);
  if (!named) return { error: "invalid" };
  const session = await db.session.findUnique({
    where: { id: named.sessionId },
    select: { id: true, isTrial: true, status: true, startAt: true, endAt: true, userId: true, backupMeetingUrl: true, meeting: LESSON_MEETING, participants: { select: { userId: true, status: true } } },
  });
  const onSession = session && (session.userId === named.userId
    || (session.participants || []).some((p) => p.userId === named.userId && p.status !== "canceled"));
  if (!session?.isTrial || !onSession) return { error: session?.isTrial && session.status === "canceled" ? "cancelled" : "invalid" };
  if (session.status === "canceled") return { error: "cancelled" };
  const start = new Date(session.startAt).getTime();
  const end = session.endAt ? new Date(session.endAt).getTime() : start + DEFAULT_LENGTH_MS;
  if (session.status !== "scheduled" || now.getTime() > end + AFTER_END_MS) return { error: "ended" };
  const user = await db.user.findUnique({ where: { id: named.userId }, select: joinUserSelect });
  if (!user || user.role !== "learner" || user.isDisabled || user.deletedAt) return { error: "invalid" };
  return { session, user, open: now.getTime() >= start - OPENS_BEFORE_MS, meetUrl: session.backupMeetingUrl || lessonMeetUrl(session) };
}
