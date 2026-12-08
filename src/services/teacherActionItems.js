// src/services/teacherActionItems.js
// What a trainer still has to do after class, for the dashboard:
//   • after-class cards: one per finished session (last 30 days) that still
//     needs written feedback or homework, and one per trial they gave that
//     still needs a level report. A card leaves the list once every step is done.
//   • homework a learner handed in that is waiting for review

import { taughtLearnerIds, trialGiven } from "./placementReportAccess.js";

const DAY_MS = 24 * 60 * 60 * 1000;
export const FEEDBACK_WINDOW_DAYS = 30;
const LIST_LIMIT = 8;
const CARD_LIMIT = 12;

/** Prisma filter: a session the trainer has not written feedback for. */
export const noTeacherFeedback = {
  feedback: { is: null },
  teacherFeedbackComments: null,
  teacherFeedbackFutureSteps: null,
  teacherFeedbackMessageToLearner: null,
};

/** The same rule as noTeacherFeedback, for a session already loaded. */
export function hasTeacherFeedback(session) {
  return Boolean(
    session.feedback ||
      session.teacherFeedbackComments != null ||
      session.teacherFeedbackFutureSteps != null ||
      session.teacherFeedbackMessageToLearner != null
  );
}

/**
 * Homework is done when the trainer chose "no homework this time", or every
 * learner who attended has homework from this session.
 */
export function homeworkDone(session) {
  if (session.homeworkSkippedAt) return true;
  const given = new Set((session.homeworkAssignments || []).map((a) => a.learnerId));
  return taughtLearnerIds(session).every((id) => given.has(id));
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
  const [sessions, trials] = await Promise.all([
    db.session.findMany({
      where: {
        teacherId,
        status: "completed",
        type: { not: "TRAINING" },
        startAt: { gte: since, lte: now },
      },
      orderBy: { startAt: "desc" },
      select: {
        id: true,
        title: true,
        type: true,
        startAt: true,
        userId: true,
        user: person,
        participants: { select: { userId: true, status: true, user: person } },
        feedback: { select: { id: true } },
        teacherFeedbackComments: true,
        teacherFeedbackFutureSteps: true,
        teacherFeedbackMessageToLearner: true,
        homeworkSkippedAt: true,
        homeworkAssignments: { select: { learnerId: true } },
      },
    }),
    db.trialBooking
      .findMany({
        where: { trainerId: teacherId, ...trialGiven(now), slot: { startAt: { gte: since, lte: now } } },
        select: { id: true, name: true, learnerId: true, learner: person, slot: { select: { startAt: true } } },
      })
      .catch(() => []),
  ]);

  const linked = [...new Set(trials.map((t) => t.learnerId).filter(Boolean))];
  const reports = linked.length
    ? await db.placementReport
        .findMany({
          where: { learnerId: { in: linked }, authorId: teacherId, publishedAt: { not: null } },
          select: { learnerId: true, publishedAt: true },
        })
        .catch(() => [])
    : [];

  const cards = [];
  for (const s of sessions) {
    const steps = { feedback: hasTeacherFeedback(s), homework: homeworkDone(s) };
    if (steps.feedback && steps.homework) continue;
    cards.push({
      kind: "session",
      id: s.id,
      title: s.title,
      type: s.type,
      startAt: s.startAt,
      learners: learnersOf(s),
      steps,
      homeworkSkipped: Boolean(s.homeworkSkippedAt),
    });
  }
  for (const t of trials) {
    const start = new Date(t.slot.startAt);
    const report = Boolean(
      t.learnerId && reports.some((r) => r.learnerId === t.learnerId && new Date(r.publishedAt) >= start)
    );
    if (report) continue;
    cards.push({
      kind: "trial",
      id: t.id,
      title: t.learner?.name || t.name,
      startAt: t.slot.startAt,
      learnerId: t.learnerId,
      // The trainer can only write the report once an admin links the trial
      // to the learner's account.
      waitingForLink: !t.learnerId,
      steps: { report },
    });
  }
  cards.sort((a, b) => new Date(b.startAt) - new Date(a.startAt));

  return {
    windowDays: FEEDBACK_WINDOW_DAYS,
    // Cards the trainer can act on now; waiting-for-link trials aren't theirs to finish.
    count: cards.filter((c) => !c.waitingForLink).length,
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
