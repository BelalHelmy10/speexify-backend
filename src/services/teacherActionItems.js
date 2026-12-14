// src/services/teacherActionItems.js
// What a trainer still has to do after class, for the dashboard:
//   • after-class cards: one per finished session (last 30 days) that still
//     needs written feedback or homework, and one per trial they gave (linked
//     to the learner's account) that still needs a level report. A card leaves
//     the list once every step is done. Unlinked trials go to the admin instead.
//     A session where every learner was marked absent leaves the list too.
//     A trial session (set up as a trial by an admin) also needs a level report.
//   • homework a learner handed in that is waiting for review

import { ABSENT_STATUSES, taughtLearnerIds, trialGiven } from "./placementReportAccess.js";
import {
  PAY_HOLD_FROM,
  everyoneAbsent,
  hasTeacherFeedback,
  holdMissing,
  homeworkDone,
  levelReportSelect,
  levelReportWhere,
  markLevelReports,
  reportCoversSession,
} from "./payHold.js";

export { hasTeacherFeedback, homeworkDone };

const DAY_MS = 24 * 60 * 60 * 1000;
export const FEEDBACK_WINDOW_DAYS = 30;
// The dashboard shows every item (15 at a time, then the list scrolls); these
// caps only guard against an unusually long backlog.
const LIST_LIMIT = 200;
const CARD_LIMIT = 200;
// Sessions whose pay is held stay on the stack past the 30 days, up to this long.
const HELD_LOOKBACK_DAYS = 180;

/** Prisma filter: a session the trainer has not written feedback for. */
export const noTeacherFeedback = {
  feedback: { is: null },
  teacherFeedbackComments: null,
  teacherFeedbackFutureSteps: null,
  teacherFeedbackMessageToLearner: null,
};

/**
 * Prisma filter: at least one learner was in the session, so feedback is due.
 * (A session with no participant rows at all is the old one-to-one shape and
 * counts as attended.)
 */
export const someoneAttended = {
  NOT: { participants: { some: {}, every: { status: { in: ABSENT_STATUSES } } } },
};

/** Prisma filter: completed session still waiting for the trainer's feedback. */
export const feedbackStillDue = { ...noTeacherFeedback, ...someoneAttended };

/** Learners marked absent (not those who cancelled their booking). */
function absentOf(session) {
  return (session.participants || [])
    .filter((p) => p.status === "no_show" || p.status === "excused")
    .map((p) => ({ id: p.userId, name: p.user?.name || p.user?.email || "" }));
}

function learnersOf(session) {
  const attended = new Set(taughtLearnerIds(session));
  const people = [session.user, ...(session.participants || []).map((p) => p.user)].filter(Boolean);
  const seen = new Set();
  return people
    .filter((p) => attended.has(p.id))
    .filter((p) => (seen.has(p.id) ? false : seen.add(p.id)))
    .map((p) => ({ id: p.id, name: p.name || p.email }));
}

const person = { select: { id: true, name: true, email: true } };

async function afterClassCards(db, teacherId, now) {
  const since = new Date(now.getTime() - FEEDBACK_WINDOW_DAYS * DAY_MS);
  const heldSince = new Date(Math.max(PAY_HOLD_FROM.getTime(), now.getTime() - HELD_LOOKBACK_DAYS * DAY_MS));
  const [sessions, trials] = await Promise.all([
    db.session.findMany({
      where: {
        teacherId,
        status: "completed",
        type: { not: "TRAINING" },
        startAt: { lte: now },
        OR: [{ startAt: { gte: since } }, { completedAt: { gte: heldSince } }],
      },
      orderBy: { startAt: "desc" },
      select: {
        id: true,
        title: true,
        type: true,
        isTrial: true,
        startAt: true,
        completedAt: true,
        teacherId: true,
        userId: true,
        user: person,
        participants: { select: { userId: true, status: true, user: person } },
        feedback: { select: { id: true } },
        teacherFeedbackComments: true,
        teacherFeedbackFutureSteps: true,
        teacherFeedbackMessageToLearner: true,
        homeworkSkippedAt: true,
        homeworkAssignments: { select: { learnerId: true } },
        teacherEarning: { select: { status: true, holdReleasedAt: true } },
      },
    }),
    db.trialBooking
      .findMany({
        // A trial with its own classroom session gets that session's card instead.
        where: { trainerId: teacherId, learnerId: { not: null }, sessionId: null, ...trialGiven(now), slot: { startAt: { gte: since, lte: now } } },
        select: { id: true, name: true, learnerId: true, learner: person, slot: { select: { startAt: true } } },
      })
      .catch(() => []),
  ]);

  await markLevelReports(db, sessions);
  const linked = [...new Set(trials.map((t) => t.learnerId).filter(Boolean))];
  const reports = linked.length
    ? await db.placementReport
        .findMany({ where: levelReportWhere(linked, [teacherId]), select: levelReportSelect })
        .catch(() => [])
    : [];

  const cards = [];
  for (const s of sessions) {
    // Nobody came: nothing to give feedback or homework on.
    if (everyoneAbsent(s)) continue;
    const steps = { feedback: hasTeacherFeedback(s), homework: homeworkDone(s) };
    if (s.isTrial) steps.report = Boolean(s.levelReportDone);
    if (Object.values(steps).every(Boolean)) continue;
    cards.push({
      kind: "session",
      id: s.id,
      title: s.title,
      type: s.type,
      isTrial: Boolean(s.isTrial),
      startAt: s.startAt,
      learners: learnersOf(s),
      absent: absentOf(s),
      steps,
      // The learner the "level report" step should open: the first still without one.
      ...(s.isTrial ? { reportLearnerId: s.reportMissingFor?.[0] ?? learnersOf(s)[0]?.id ?? null } : {}),
      homeworkSkipped: Boolean(s.homeworkSkippedAt),
      // Pay for this session is on hold until every step is done.
      payHeld: holdMissing(s, s.teacherEarning).length > 0,
    });
  }
  for (const t of trials) {
    const report = reports.some((r) =>
      reportCoversSession(r, { learnerId: t.learnerId, teacherId, startAt: t.slot.startAt })
    );
    if (report) continue;
    cards.push({
      kind: "trial",
      id: t.id,
      title: t.learner?.name || t.name,
      startAt: t.slot.startAt,
      learnerId: t.learnerId,
      steps: { report },
    });
  }
  cards.sort((a, b) => new Date(b.startAt) - new Date(a.startAt));

  return {
    windowDays: FEEDBACK_WINDOW_DAYS,
    count: cards.length,
    total: cards.length,
    items: cards.slice(0, CARD_LIMIT),
  };
}

export async function teacherActionItems(db, teacherId, now = new Date()) {
  const reviewWhere = { teacherId, status: "SUBMITTED" };

  const [afterClass, reviewCount, reviewItems] = await Promise.all([
    afterClassCards(db, teacherId, now),
    db.homeworkAssignment.count({ where: reviewWhere }),
    db.homeworkAssignment.findMany({
      where: reviewWhere,
      orderBy: { submittedAt: "asc" },
      take: LIST_LIMIT,
      select: {
        id: true,
        title: true,
        level: true,
        submittedAt: true,
        learner: person,
      },
    }),
  ]);

  return {
    feedbackWindowDays: FEEDBACK_WINDOW_DAYS,
    afterClass,
    homeworkToReview: {
      count: reviewCount,
      items: reviewItems.map((a) => ({
        id: a.id,
        title: a.title,
        level: a.level,
        submittedAt: a.submittedAt,
        learner: a.learner ? { id: a.learner.id, name: a.learner.name || a.learner.email } : null,
      })),
    },
  };
}
