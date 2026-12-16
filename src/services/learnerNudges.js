// Timely notices for learners, checked by the periodic sweep (every few
// minutes): book the next session after one ends, homework due tomorrow,
// one session left in the plan, and the tips-and-offers notices for those
// who said yes (free session not booked yet, and coming back). Each goes once (its deliveryKey), never at night.

import { logger } from "../lib/logger.js";
import { serializePackageCredits } from "./packageCredits.js";
import { learnerNotificationCopy } from "./learnerNotificationCopy.js";
import { freeSessionOpen } from "./freeSessionOpen.js";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function localHour(now, timeZone) {
  const hour = (zone) => Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: zone }).format(now));
  try {
    return hour(timeZone || "Africa/Cairo");
  } catch {
    return hour("Africa/Cairo");
  }
}

/** Not at night: 9:00 to 21:59 where the learner is (by default). */
export function awakeHours(now, timeZone, from = 9, to = 22) {
  const hour = localHour(now, timeZone);
  return hour >= from && hour < to;
}

const PACKAGE_SELECT = {
  id: true, userId: true, sessionsTotal: true, sessionsUsed: true,
  minutesPerSession: true, partialMinutesUsed: true, expiresAt: true, updatedAt: true,
};

/** Sessions left across each learner's active plans. */
async function sessionsLeft(db, userIds, now) {
  const left = new Map(userIds.map((id) => [id, 0]));
  if (!userIds.length) return { left, packs: [] };
  const packs = await db.userPackage.findMany({
    where: { userId: { in: userIds }, status: "active", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    select: PACKAGE_SELECT,
  });
  for (const pack of packs) {
    const remaining = Math.max(0, Number(serializePackageCredits(pack).remaining) || 0);
    left.set(pack.userId, (left.get(pack.userId) || 0) + remaining);
  }
  return { left, packs };
}

const learnerWhere = { role: "learner", isDisabled: false };

/** Sends the ones not sent before (the sweep sees the same ones every few minutes). */
async function sendNew(db, notify, notices) {
  if (!notices.length) return 0;
  const sent = await db.notification.findMany({
    where: { deliveryKey: { in: notices.map((n) => n.deliveryKey) } },
    select: { deliveryKey: true },
  });
  const done = new Set(sent.map((row) => row.deliveryKey));
  let count = 0;
  for (const notice of notices) {
    if (done.has(notice.deliveryKey)) continue;
    done.add(notice.deliveryKey);
    await notify(notice);
    count += 1;
  }
  return count;
}

/** 3 to 14 hours after a session the learner attended, if nothing else is
 * booked and their plan still has sessions. */
export async function nudgeBookNext({ db, now, notify }) {
  const sessions = await db.session.findMany({
    where: {
      status: { not: "canceled" }, isTrial: false, type: { not: "TRAINING" },
      endAt: { gte: new Date(now.getTime() - 14 * HOUR_MS), lte: new Date(now.getTime() - 3 * HOUR_MS) },
    },
    select: { id: true, userId: true, participants: { select: { userId: true, status: true } } },
    take: 500,
  });
  const pairs = [];
  for (const session of sessions) {
    const attended = session.participants?.length
      ? session.participants.filter((p) => !["canceled", "no_show", "excused"].includes(p.status)).map((p) => p.userId)
      : session.userId ? [session.userId] : [];
    for (const userId of attended) pairs.push({ sessionId: session.id, userId });
  }
  if (!pairs.length) return 0;
  const userIds = [...new Set(pairs.map((p) => p.userId))];
  const [learners, upcoming, { left }] = await Promise.all([
    db.user.findMany({ where: { id: { in: userIds }, ...learnerWhere }, select: { id: true, timezone: true } }),
    db.session.findMany({
      where: {
        status: "scheduled", startAt: { gt: now },
        OR: [{ userId: { in: userIds } }, { participants: { some: { userId: { in: userIds }, status: { not: "canceled" } } } }],
      },
      select: { userId: true, participants: { select: { userId: true, status: true } } },
    }),
    sessionsLeft(db, userIds, now),
  ]);
  const booked = new Set();
  for (const s of upcoming) {
    if (s.userId) booked.add(s.userId);
    for (const p of s.participants || []) if (p.status !== "canceled") booked.add(p.userId);
  }
  const byId = new Map(learners.map((l) => [l.id, l]));
  const notices = [];
  for (const { sessionId, userId } of pairs) {
    const learner = byId.get(userId);
    const remaining = left.get(userId) || 0;
    if (!learner || booked.has(userId) || remaining < 1 || !awakeHours(now, learner.timezone)) continue;
    notices.push({
      userId, type: "book_next",
      ...learnerNotificationCopy("book_next", { remaining: Math.floor(remaining) }),
      data: { sessionId },
      deliveryKey: `book-next:${sessionId}:${userId}`,
    });
  }
  return sendNew(db, notify, notices);
}

/** Homework due in 14 to 26 hours and not sent yet; never right after it was given. */
export async function nudgeHomeworkDue({ db, now, notify }) {
  const items = await db.homeworkAssignment.findMany({
    where: {
      status: { in: ["ASSIGNED", "IN_PROGRESS"] },
      dueAt: { gt: new Date(now.getTime() + 14 * HOUR_MS), lte: new Date(now.getTime() + 26 * HOUR_MS) },
      createdAt: { lte: new Date(now.getTime() - 6 * HOUR_MS) },
    },
    select: { id: true, learnerId: true, sessionId: true, dueAt: true, learner: { select: { role: true, isDisabled: true, timezone: true } } },
    take: 500,
  });
  const notices = items
    .filter((item) => item.learner?.role === "learner" && !item.learner.isDisabled && awakeHours(now, item.learner.timezone))
    .map((item) => ({
      userId: item.learnerId, type: "homework_due",
      ...learnerNotificationCopy("homework_due"),
      data: { homeworkId: item.id, sessionId: item.sessionId },
      deliveryKey: `homework-due:${item.id}:${new Date(item.dueAt).toISOString()}`,
    }));
  return sendNew(db, notify, notices);
}

/** Exactly one session left across their plans, after a session used this
 * week, and not a plan already ending within the week (that notice covers it). */
export async function nudgeOneSessionLeft({ db, now, notify }) {
  const recent = await db.userPackage.findMany({
    where: { status: "active", updatedAt: { gte: new Date(now.getTime() - 7 * DAY_MS) }, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(now.getTime() + 7 * DAY_MS) } }] },
    select: { userId: true },
    take: 1000,
  });
  const userIds = [...new Set(recent.map((p) => p.userId))];
  if (!userIds.length) return 0;
  const [learners, { left, packs }] = await Promise.all([
    db.user.findMany({ where: { id: { in: userIds }, ...learnerWhere }, select: { id: true, timezone: true } }),
    sessionsLeft(db, userIds, now),
  ]);
  const notices = [];
  for (const learner of learners) {
    if (left.get(learner.id) !== 1 || !awakeHours(now, learner.timezone)) continue;
    const pack = packs.find((p) => p.userId === learner.id && Number(serializePackageCredits(p).remaining) === 1);
    if (!pack) continue;
    notices.push({
      userId: learner.id, type: "plan_one_left",
      ...learnerNotificationCopy("plan_one_left"),
      data: { userPackageId: pack.id },
      deliveryKey: `plan-one-left:${pack.id}`,
    });
  }
  return sendNew(db, notify, notices);
}

const COMEBACK = ["free_session_waiting", "trial_followup", "sessions_waiting", "ready_again"];
const ABSENT = ["canceled", "no_show", "excused"];

/**
 * Tips and offers, only for learners who said yes, 12:00 to 20:59 where they
 * are, at most one every 3 days, and never when a session is booked or was
 * in the last day:
 * - after the free session: 2 to 3 days after attending it, no plan ever bought;
 * - sessions waiting: 10+ days since their last session, sessions left, plan
 *   not ending this week (that notice covers it); once per quiet stretch;
 * - ready again: 30, 60 and 90 days after their last session, no sessions left.
 */
export async function nudgeComeBack({ db, now, notify }) {
  const learners = await db.user.findMany({
    where: { ...learnerWhere, notificationPreferences: { path: ["tipsAndOffers"], equals: true } },
    select: { id: true, timezone: true },
    take: 2000,
  });
  const awake = learners.filter((l) => awakeHours(now, l.timezone, 12, 21));
  if (!awake.length) return 0;
  const ids = awake.map((l) => l.id);
  const mine = { OR: [{ userId: { in: ids } }, { participants: { some: { userId: { in: ids }, status: { not: "canceled" } } } }] };
  const [sessions, plansEver, recent, { left, packs }] = await Promise.all([
    db.session.findMany({
      where: { status: { not: "canceled" }, startAt: { gte: new Date(now.getTime() - 120 * DAY_MS) }, ...mine },
      select: { id: true, userId: true, isTrial: true, startAt: true, endAt: true, status: true, participants: { select: { userId: true, status: true } } },
      orderBy: { startAt: "desc" },
      take: 5000,
    }),
    db.userPackage.findMany({ where: { userId: { in: ids } }, select: { userId: true, createdAt: true } }),
    db.notification.findMany({ where: { userId: { in: ids }, type: { in: COMEBACK }, createdAt: { gte: new Date(now.getTime() - 3 * DAY_MS) } }, select: { userId: true } }),
    sessionsLeft(db, ids, now),
  ]);
  const toldLately = new Set(recent.map((n) => n.userId));
  const notices = [];
  for (const learner of awake) {
    if (toldLately.has(learner.id)) continue;
    const theirs = sessions.filter((s) => s.userId === learner.id || s.participants?.some((p) => p.userId === learner.id && p.status !== "canceled"));
    // Booked, or had one in the last day: nothing to bring them back to.
    if (theirs.some((s) => new Date(s.startAt) > new Date(now.getTime() - DAY_MS))) continue;
    const attended = theirs.filter((s) => {
      const seat = s.participants?.find((p) => p.userId === learner.id);
      return seat ? !ABSENT.includes(seat.status) : s.userId === learner.id;
    });
    const last = attended[0] || null;
    const lastEnd = last ? new Date(last.endAt || last.startAt) : null;
    const sinceLast = lastEnd ? now - lastEnd : Infinity;
    const remaining = left.get(learner.id) || 0;
    const boughtEver = plansEver.some((p) => p.userId === learner.id);

    if (last?.isTrial && !boughtEver && sinceLast >= 2 * DAY_MS && sinceLast < 3 * DAY_MS) {
      notices.push({ userId: learner.id, type: "trial_followup", ...learnerNotificationCopy("trial_followup"),
        data: { sessionId: last.id }, deliveryKey: `comeback-trial:${last.id}:${learner.id}` });
      continue;
    }
    const endingSoon = packs.some((p) => p.userId === learner.id && p.expiresAt && new Date(p.expiresAt) <= new Date(now.getTime() + 7 * DAY_MS));
    const planStart = plansEver.filter((p) => p.userId === learner.id).map((p) => new Date(p.createdAt)).sort((a, b) => b - a)[0];
    const quietSince = lastEnd || planStart;
    if (remaining >= 1 && !endingSoon && quietSince && now - quietSince >= 10 * DAY_MS) {
      notices.push({ userId: learner.id, type: "sessions_waiting", ...learnerNotificationCopy("sessions_waiting", { remaining: Math.floor(remaining) }),
        data: {}, deliveryKey: `comeback-credits:${learner.id}:${last ? last.id : `plan-${quietSince.toISOString()}`}` });
      continue;
    }
    const months = Math.floor(sinceLast / (30 * DAY_MS));
    if (remaining < 1 && last && months >= 1 && months <= 3) {
      notices.push({ userId: learner.id, type: "ready_again", ...learnerNotificationCopy("ready_again"),
        data: {}, deliveryKey: `comeback-lapsed:${learner.id}:${last.id}:${months}` });
    }
  }
  return sendNew(db, notify, notices);
}

/**
 * Free session waiting (tips and offers, so only learners who said yes): they
 * signed up but haven't booked their free session, and have no session or
 * plan. First from an hour after sign-up, then once more 3 to 7 days after
 * it; 12:00 to 20:59 where they are, and never within 3 days of another
 * tips notice. Booking anything stops it.
 */
export async function nudgeFreeSessionWaiting({ db, now, notify }) {
  const learners = await db.user.findMany({
    where: {
      ...learnerWhere,
      createdAt: { gte: new Date(now.getTime() - 7 * DAY_MS), lte: new Date(now.getTime() - HOUR_MS) },
      notificationPreferences: { path: ["tipsAndOffers"], equals: true },
    },
    select: { id: true, timezone: true, phone: true, createdAt: true },
    take: 2000,
  });
  const awake = learners.filter((l) => awakeHours(now, l.timezone, 12, 21));
  if (!awake.length) return 0;
  const [open, recent, setup] = await Promise.all([
    freeSessionOpen(db, awake),
    db.notification.findMany({ where: { userId: { in: awake.map((l) => l.id) }, type: { in: COMEBACK }, createdAt: { gte: new Date(now.getTime() - 3 * DAY_MS) } }, select: { userId: true } }),
    db.trialBookingSettings.findUnique({ where: { id: 1 }, select: { durationMin: true } }).catch(() => null),
  ]);
  const toldLately = new Set(recent.map((n) => n.userId));
  const minutes = setup?.durationMin || 30;
  const notices = [];
  for (const learner of awake) {
    if (!open.has(learner.id) || toldLately.has(learner.id)) continue;
    const again = now - new Date(learner.createdAt) >= 3 * DAY_MS;
    notices.push({
      userId: learner.id, type: "free_session_waiting",
      ...learnerNotificationCopy("free_session_waiting", { minutes, again }),
      data: {}, deliveryKey: `free-session-waiting:${learner.id}:${again ? 2 : 1}`,
    });
  }
  return sendNew(db, notify, notices);
}

export async function runLearnerNudges({ db, now, notify }) {
  let sent = 0;
  for (const [name, run] of [["bookNext", nudgeBookNext], ["homeworkDue", nudgeHomeworkDue], ["oneSessionLeft", nudgeOneSessionLeft], ["freeSessionWaiting", nudgeFreeSessionWaiting], ["comeBack", nudgeComeBack]]) {
    try {
      sent += await run({ db, now, notify });
    } catch (error) {
      logger.error({ err: error, nudge: name }, "learner nudge failed");
    }
  }
  return sent;
}
