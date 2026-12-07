// src/services/teacherActionItems.js
// What a trainer still has to do after their sessions, for the dashboard's
// "Needs your action" panel:
//   • completed sessions (last 30 days) with no written feedback yet
//   • homework a learner handed in that is waiting for review

const DAY_MS = 24 * 60 * 60 * 1000;
export const FEEDBACK_WINDOW_DAYS = 30;
const LIST_LIMIT = 8;

/** Prisma filter: a session the trainer has not written feedback for. */
export const noTeacherFeedback = {
  feedback: { is: null },
  teacherFeedbackComments: null,
  teacherFeedbackFutureSteps: null,
  teacherFeedbackMessageToLearner: null,
};

function learnersOf(session) {
  const people = [session.user, ...(session.participants || []).map((p) => p.user)].filter(Boolean);
  const seen = new Set();
  return people
    .filter((p) => (seen.has(p.id) ? false : seen.add(p.id)))
    .map((p) => ({ id: p.id, name: p.name || p.email }));
}

export async function teacherActionItems(db, teacherId, now = new Date()) {
  const feedbackWhere = {
    teacherId,
    status: "completed",
    type: { not: "TRAINING" },
    startAt: { gte: new Date(now.getTime() - FEEDBACK_WINDOW_DAYS * DAY_MS), lte: now },
    ...noTeacherFeedback,
  };
  const reviewWhere = { teacherId, status: "SUBMITTED" };

  const [feedbackCount, feedbackSessions, reviewCount, reviewItems] = await Promise.all([
    db.session.count({ where: feedbackWhere }),
    db.session.findMany({
      where: feedbackWhere,
      orderBy: { startAt: "desc" },
      take: LIST_LIMIT,
      select: {
        id: true,
        title: true,
        type: true,
        startAt: true,
        user: { select: { id: true, name: true, email: true } },
        participants: {
          where: { status: { not: "canceled" } },
          select: { user: { select: { id: true, name: true, email: true } } },
        },
      },
    }),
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
        learner: { select: { id: true, name: true, email: true } },
      },
    }),
  ]);

  return {
    feedbackWindowDays: FEEDBACK_WINDOW_DAYS,
    feedbackDue: {
      count: feedbackCount,
      items: feedbackSessions.map((s) => ({
        id: s.id,
        title: s.title,
        type: s.type,
        startAt: s.startAt,
        learners: learnersOf(s),
      })),
    },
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
