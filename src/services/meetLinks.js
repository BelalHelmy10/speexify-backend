// Lessons on Google Meet: every upcoming lesson of a coach who is on Google
// Meet gets its own link, made from the one Google account an admin connected.
//
// A new booking makes its link at once, so it can go in the booking email
// (meetLinkForBooking). Everything else is this job's: twice a minute it
// compares the whole timetable with what Google has and corrects the
// difference. So lessons booked earlier, moved, given to another coach,
// cancelled or deleted are all covered, and work lost in a restart, or a link
// Google was slow with, is simply found again.
//
// Whoever has the link goes straight in, so nobody waits to be let in and it
// doesn't matter which Google account they use, or whether they have one.
//
// A lesson is held on Google Meet only once its link is ready, and that is
// settled 10 minutes before it starts: no link, or a link that came too late,
// means the Speexify classroom, and a running lesson is never moved.

import crypto from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { coachGoogleAddress, lessonMeetUrl } from "../lib/lessonCall.js";
import { openSecret, sealSecret } from "../lib/secretBox.js";
import { ADMIN_ALERT_TYPES, notifyAdmins } from "./adminAlertsService.js";
import {
  createGoogleCalendar,
  eventMeetFailed,
  eventMeetUrl,
  googleMeetConfiguration,
} from "./googleCalendarMeet.js";

const MINUTE_MS = 60_000;
export const MEET_MODES = Object.freeze(["off", "chosen", "everyone"]);
export const SETTLED_BEFORE_MS = 10 * MINUTE_MS;
// Lessons already booked get theirs a few at a time, soonest first: Google may
// block an account that makes very many events at once.
const PER_RUN = 5;
// How long a booking waits for its link before the emails go without it.
const BOOKING_WAIT_MS = 6000;
// The most links one booking makes itself; a longer series is finished by the job.
const BOOKING_MAX = 20;
const CLAIM_MS = 2 * MINUTE_MS;
const RETRY_MINUTES = [1, 2, 5, 15, 30, 60];
const SOON_MS = 2 * 60 * MINUTE_MS;
// A new link is sometimes ready a moment after its event.
const READ_AGAIN_MS = [700, 1500];
// How long an admin's test link lives before its event is removed.
export const TEST_LINK_MS = 3 * 60 * MINUTE_MS;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Google allows only 0-9 and a-v in an event id; hex fits. */
export const newEventId = () => crypto.randomBytes(16).toString("hex");
const lessonEnd = (session) => session.endAt || new Date(new Date(session.startAt).getTime() + 60 * MINUTE_MS);

const tokenBox = () => ({ secret: googleMeetConfiguration().clientSecret, purpose: "google-meet-refresh-token" });
export const sealRefreshToken = (token) => sealSecret(token, tokenBox());

export async function loadMeetSettings(db = prisma) {
  return db.meetLinkSettings.findUnique({ where: { id: 1 } });
}

function connectedCalendar(settings) {
  const refreshToken = settings?.refreshToken ? openSecret(settings.refreshToken, tokenBox()) : null;
  return refreshToken ? createGoogleCalendar({ refreshToken }) : null;
}

// One calendar client per connection, so its one-hour pass is reused.
let calendarFor = { key: null, calendar: null };
export function googleCalendarFor(settings) {
  const key = settings?.refreshToken || null;
  if (!key || !googleMeetConfiguration().enabled) return null;
  if (calendarFor.key !== key) calendarFor = { key, calendar: connectedCalendar(settings) };
  return calendarFor.calendar;
}

const COACH = { select: { email: true, googleMeetEmail: true, callsOnMeet: true, isDisabled: true } };
const LESSON = { select: { id: true, type: true, status: true, startAt: true, endAt: true, createdAt: true, joinUrl: true, teacher: COACH } };

/**
 * Should this lesson be on Google Meet? One-to-one lessons only: on a free
 * Google account a call with three people stops after an hour. A lesson with
 * its own outside link keeps that link.
 */
export function belongsOnMeet(session, mode) {
  const coach = session?.teacher;
  if (!coach || coach.isDisabled || session.joinUrl || session.type !== "ONE_ON_ONE") return false;
  return mode === "everyone" || (mode === "chosen" && coach.callsOnMeet);
}

/** What the admin's form says before a class is created. */
export async function willBeOnMeet({ type, teacher, joinUrl }, db = prisma) {
  if (!googleMeetConfiguration().enabled) return false;
  const settings = await loadMeetSettings(db);
  return Boolean(settings?.refreshToken) && belongsOnMeet({ type, teacher: teacher || {}, joinUrl }, settings.mode);
}

/** The coach's address on the event, or "" for one with no Google account. */
const invited = (session) => coachGoogleAddress(session.teacher) || "";

/**
 * Whether the lesson is held on its link, or null to leave it as it is. Going
 * to Google Meet needs a ready link 10 minutes before the start, unless the
 * lesson was booked only just now. Going back to the
 * classroom is possible until the lesson starts.
 */
export function settleActive(row, mode, now) {
  const start = new Date(row.session.startAt).getTime();
  if (start <= now.getTime()) return null;
  const wanted = belongsOnMeet(row.session, mode) && Boolean(row.url) && !row.movedBackAt;
  if (!wanted) return row.active ? false : null;
  const inTime = start - now.getTime() > SETTLED_BEFORE_MS || now - new Date(row.session.createdAt) < SETTLED_BEFORE_MS;
  return !row.active && inTime ? true : null;
}

const upcomingLinks = (db, now) => db.sessionMeeting.findMany({
  where: { url: { not: null }, session: { is: { status: "scheduled", startAt: { gt: now } } } },
  include: { session: LESSON },
});

/** Bring every upcoming lesson in line with the settings, without asking Google. */
export async function applyMeetMode({ db = prisma, mode, now = new Date() }) {
  let changed = 0;
  for (const row of await upcomingLinks(db, now)) {
    const active = settleActive(row, mode, now);
    if (active === null) continue;
    await db.sessionMeeting.update({ where: { id: row.id }, data: { active } });
    changed += 1;
  }
  return changed;
}

/** A lesson booked just now may start within minutes; others are settled by then. */
const linkFrom = (now, only) => (only ? now : new Date(now.getTime() + SETTLED_BEFORE_MS));

async function addMissingRows(db, mode, now, only) {
  if (mode === "off") return;
  const sessions = await db.session.findMany({
    where: {
      status: "scheduled", type: "ONE_ON_ONE", meeting: { is: null },
      ...(only ? { id: { in: only } } : {}),
      startAt: { gt: linkFrom(now, only) },
      OR: [{ joinUrl: null }, { joinUrl: "" }],
      teacher: { is: { isDisabled: false, ...(mode === "chosen" ? { callsOnMeet: true } : {}) } },
    },
    select: { id: true, startAt: true, endAt: true, teacher: COACH },
    orderBy: { startAt: "asc" },
    take: 200,
  });
  if (!sessions.length) return;
  await db.sessionMeeting.createMany({
    data: sessions.map((session) => ({
      sessionId: session.id, eventId: newEventId(), startAt: session.startAt, endAt: lessonEnd(session),
      coachEmail: invited(session), nextTryAt: now,
    })),
    skipDuplicates: true,
  });
}

/** Only one server works on a link at a time; during a deploy there are two. */
async function claim(db, row, now) {
  const { count } = await db.sessionMeeting.updateMany({
    where: { id: row.id, nextTryAt: row.nextTryAt },
    data: { nextTryAt: new Date(now.getTime() + CLAIM_MS) },
  });
  return count === 1;
}

/** Google Meet may hear of a link a moment after Calendar has made it. */
async function openLink(calendar, url, pause) {
  for (const wait of [...READ_AGAIN_MS, null]) {
    try {
      return await calendar.openToAll(url);
    } catch (err) {
      if (err.kind !== "gone" || wait === null) throw err;
      await pause(wait);
    }
  }
}

/** The event with its open link: made now, or found again after a cut-off try. */
async function eventWithLink(calendar, row, pause) {
  const details = { startAt: row.startAt, endAt: row.endAt, coachEmail: row.coachEmail };
  let event;
  try {
    event = await calendar.createEvent({ eventId: row.eventId, requestId: `${row.eventId}-0`, ...details });
  } catch (err) {
    if (err.kind !== "exists") throw err;
    event = await calendar.readEvent(row.eventId);
    // Someone removed it in Google Calendar; its id can't be used again.
    if (event?.status === "cancelled") return { removed: true };
    // The lesson may have changed since that first try.
    event = await calendar.updateEvent(row.eventId, details);
    if (eventMeetFailed(event)) event = await calendar.requestMeet(row.eventId, `${row.eventId}-${row.attempts}`);
  }
  for (const wait of READ_AGAIN_MS) {
    if (eventMeetUrl(event) || eventMeetFailed(event)) break;
    await pause(wait);
    event = await calendar.readEvent(row.eventId);
  }
  const url = eventMeetUrl(event);
  // A link people would have to be let in by is no use to anyone.
  return { url: url && await openLink(calendar, url, pause) ? url : null };
}

function retryAt(row, now) {
  const minutes = RETRY_MINUTES[Math.min(row.attempts, RETRY_MINUTES.length - 1)];
  const soon = row.session && new Date(row.session.startAt).getTime() - now.getTime() < SOON_MS;
  return new Date(now.getTime() + (soon ? Math.min(minutes, 2) : minutes) * MINUTE_MS);
}

async function noteFailure(db, row, message, now, alert) {
  const attempts = row.attempts + 1;
  await db.sessionMeeting.update({
    where: { id: row.id },
    data: { status: row.url ? "ready" : "failed", attempts, lastError: String(message).slice(0, 300), nextTryAt: retryAt(row, now) },
  });
  logger.warn({ sessionId: row.sessionId, attempts, reason: message }, "[meet-links] link not ready");
  if (attempts !== 3 || !row.sessionId) return;
  await alert({
    type: ADMIN_ALERT_TYPES.SESSION_ATTENTION, severity: "warning",
    title: "A lesson has no Google Meet link yet",
    body: "Speexify keeps trying. If the link isn't ready 10 minutes before the lesson, it is held in the Speexify classroom.",
    data: { sessionId: row.sessionId }, adminPath: "/admin/google-meet", dedupeKey: `meet-link-failed:${row.sessionId}`,
  });
}

const PROBLEMS = {
  reconnect: ["Google Meet needs connecting again", "Speexify can't make new Google Meet links. Links already made still work, and lessons without one use the Speexify classroom."],
  setup: ["Google isn't fully switched on", "The Google project needs the Google Calendar API and the Google Meet REST API switched on before Speexify can make links."],
  refused: ["Google won't open the lesson links", "Google doesn't let this account make links that people can enter without asking. New lessons stay in the Speexify classroom."],
};

/** A problem with the account itself: stop, tell the team once, try later. */
async function noteAccountProblem(db, settings, kind, now, alert) {
  const pause = kind === "busy" ? 15 * MINUTE_MS : 30 * MINUTE_MS;
  await db.meetLinkSettings.update({
    where: { id: 1 },
    data: { pausedUntil: new Date(now.getTime() + pause), problem: kind, problemAt: settings.problem === kind ? settings.problemAt : now },
  });
  const copy = PROBLEMS[kind];
  if (!copy || settings.problem === kind) return;
  await alert({
    type: ADMIN_ALERT_TYPES.SYSTEM, severity: "critical", title: copy[0], body: copy[1],
    adminPath: "/admin/google-meet", dedupeKey: `meet-links:${kind}`, email: "critical",
  });
}

async function makeLink({ db, calendar, row, now, pause, alert }) {
  const { url, removed } = await eventWithLink(calendar, row, pause);
  if (removed) {
    await db.sessionMeeting.update({ where: { id: row.id }, data: { eventId: newEventId(), nextTryAt: now } });
    return false;
  }
  if (!url) {
    await noteFailure(db, row, "Google hasn't made the link yet", now, alert);
    return false;
  }
  const ready = { url, status: "ready", readyAt: now, attempts: 0, lastError: null, nextTryAt: now };
  await db.sessionMeeting.update({ where: { id: row.id }, data: ready });
  return true;
}

function outOfDate(row) {
  return new Date(row.startAt).getTime() !== new Date(row.session.startAt).getTime()
    || new Date(row.endAt).getTime() !== new Date(lessonEnd(row.session)).getTime()
    // The event moves from the previous coach's calendar to the new one's.
    || invited(row.session) !== row.coachEmail;
}

async function updateLink({ db, calendar, row, now }) {
  const next = {
    startAt: row.session.startAt, endAt: lessonEnd(row.session),
    coachEmail: invited(row.session),
  };
  try {
    const event = await calendar.updateEvent(row.eventId, next);
    if (event?.status !== "cancelled") {
      await db.sessionMeeting.update({ where: { id: row.id }, data: { ...next, attempts: 0, lastError: null, nextTryAt: now } });
      return;
    }
  } catch (err) {
    if (err.kind !== "gone") throw err;
  }
  // Removed by hand in Google Calendar: the lesson gets a new event and link.
  await db.sessionMeeting.update({
    where: { id: row.id },
    data: { ...next, eventId: newEventId(), url: null, active: false, status: "pending", readyAt: null, attempts: 0, nextTryAt: now },
  });
}

async function removeLink({ db, calendar, row }) {
  try {
    await calendar.deleteEvent(row.eventId);
  } catch (err) {
    if (err.kind !== "gone") throw err;
  }
  await db.sessionMeeting.delete({ where: { id: row.id } });
}

/**
 * One round: settle where upcoming lessons are held, then make, change and
 * remove a few events. Does nothing until an admin has connected an account.
 * With `only`, it makes the links of those lessons and leaves the rest.
 */
export async function syncMeetLinks({ db = prisma, now = new Date(), calendar, only = null, limit = PER_RUN, pause = sleep, alert = notifyAdmins } = {}) {
  const done = { made: 0, updated: 0, removed: 0, failed: 0 };
  const settings = await loadMeetSettings(db);
  if (!settings) return done;
  const mode = MEET_MODES.includes(settings.mode) ? settings.mode : "off";
  await applyMeetMode({ db, mode, now });

  const google = calendar === undefined ? googleCalendarFor(settings) : calendar;
  if (!google || (settings.pausedUntil && new Date(settings.pausedUntil) > now)) return done;
  await addMissingRows(db, mode, now, only);

  const due = { nextTryAt: { lte: now } };
  const [unwanted, missing, ready] = await Promise.all([
    only ? [] : db.sessionMeeting.findMany({
      where: { ...due, OR: [{ sessionId: null }, { session: { is: { status: "canceled" } } }] }, orderBy: { nextTryAt: "asc" }, take: limit,
    }),
    mode === "off" ? [] : db.sessionMeeting.findMany({
      where: { ...due, ...(only ? { sessionId: { in: only } } : {}), url: null, session: { is: { status: "scheduled", startAt: { gt: linkFrom(now, only) } } } },
      include: { session: LESSON }, orderBy: { session: { startAt: "asc" } },
    }),
    only ? [] : db.sessionMeeting.findMany({
      where: { ...due, url: { not: null }, session: { is: { status: "scheduled", startAt: { gt: new Date(now.getTime() - 4 * 60 * MINUTE_MS) } } } },
      include: { session: LESSON }, orderBy: { session: { startAt: "asc" } },
    }),
  ]);

  // Changes to links people already have come first, then new links.
  const work = [
    ...ready.filter(outOfDate).map((row) => ({ row, kind: "updated", run: updateLink })),
    ...missing.filter((row) => belongsOnMeet(row.session, mode)).map((row) => ({ row, kind: "made", run: makeLink })),
    ...unwanted.map((row) => ({ row, kind: "removed", run: removeLink })),
  ].slice(0, limit);

  for (const { row, kind, run } of work) {
    if (!(await claim(db, row, now))) continue;
    // A link still being made may belong to a lesson that has changed since.
    const current = kind === "made" ? { ...row, startAt: row.session.startAt, endAt: lessonEnd(row.session), coachEmail: invited(row.session) } : row;
    try {
      const { startAt, endAt, coachEmail } = current;
      if (kind === "made" && outOfDate(row)) await db.sessionMeeting.update({ where: { id: row.id }, data: { startAt, endAt, coachEmail } });
      if ((await run({ db, calendar: google, row: current, now, pause, alert })) !== false) done[kind] += 1;
    } catch (err) {
      done.failed += 1;
      if (["reconnect", "setup", "busy", "refused"].includes(err.kind)) {
        await db.sessionMeeting.update({ where: { id: row.id }, data: { nextTryAt: now } });
        await noteAccountProblem(db, settings, err.kind, now, alert);
        return done;
      }
      await noteFailure(db, row, err.kind ? err.message : "Unexpected error", now, alert);
      if (!err.kind) logger.error({ err, sessionId: row.sessionId }, "[meet-links] unexpected error");
    }
  }
  if (settings.problem && work.length && !done.failed) {
    await db.meetLinkSettings.update({ where: { id: 1 }, data: { problem: null, problemAt: null, pausedUntil: null } });
  }
  // A link made just now is used from now on, not from the next round.
  if (done.made || done.updated) await applyMeetMode({ db, mode, now });
  return done;
}

/**
 * The links of lessons booked just now. Never fails a booking and never keeps
 * it waiting long: a link that isn't there in time is still made, right after
 * or by the job, and shows on the lesson's page.
 */
export async function linkNewLessons(sessionIds, { waitMs = BOOKING_WAIT_MS, ...options } = {}) {
  if (!sessionIds.length || !googleMeetConfiguration().enabled) return;
  const work = syncMeetLinks({ ...options, only: sessionIds, limit: BOOKING_MAX })
    .catch((err) => logger.error({ err }, "[meet-links] links for new lessons failed"));
  let timer;
  await Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, waitMs); })]);
  clearTimeout(timer);
}

/** The Google Meet link to put in a booking's emails, or null. */
export async function meetLinkForBooking(session, { db = prisma, make = true, ...options } = {}) {
  if (session?.type !== "ONE_ON_ONE" || !googleMeetConfiguration().enabled) return null;
  try {
    if (make) await linkNewLessons([session.id], { db, ...options });
    return lessonMeetUrl({ meeting: await db.sessionMeeting.findUnique({ where: { sessionId: session.id }, select: { url: true, active: true } }) });
  } catch (err) {
    logger.error({ err, sessionId: session.id }, "[meet-links] could not read a new lesson's link");
    return null;
  }
}

/** A link an admin can try with a real phone; its event goes after a few hours. */
export async function makeTestLink({ db = prisma, coachEmail, now = new Date(), calendar, pause = sleep }) {
  const row = await db.sessionMeeting.create({
    data: {
      eventId: newEventId(), startAt: now, endAt: new Date(now.getTime() + 60 * MINUTE_MS), coachEmail: coachEmail || "",
      nextTryAt: new Date(now.getTime() + TEST_LINK_MS),
    },
  });
  const { url } = await eventWithLink(calendar, row, pause);
  if (url) await db.sessionMeeting.update({ where: { id: row.id }, data: { url, status: "ready", readyAt: now } });
  return url;
}

export function startMeetLinkLoop({ intervalMs = Number(process.env.MEET_LINKS_INTERVAL_MS) || 30_000 } = {}) {
  if (!googleMeetConfiguration().enabled) {
    logger.info("[meet-links] not set up, so lessons stay in the Speexify classroom");
    return () => {};
  }
  let running = false;
  async function runOnce() {
    if (running) return;
    running = true;
    try {
      const result = await syncMeetLinks();
      if (Object.values(result).some(Boolean)) logger.info(result, "[meet-links] checked");
    } catch (err) {
      logger.error({ err }, "[meet-links] check failed");
    } finally {
      running = false;
    }
  }
  void runOnce();
  const timer = setInterval(runOnce, intervalMs);
  return () => clearInterval(timer);
}
