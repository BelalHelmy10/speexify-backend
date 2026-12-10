// src/services/payHold.js
// A trainer's pay for a session is held until they have written feedback and
// given homework (or marked the session as no homework, with a reason).
//
// • Only sessions completed on or after PAY_HOLD_FROM are held; sessions done
//   before the rule started are paid as before.
// • The earning row is still created when the session is completed, at that
//   day's rate. The hold only stops it going into a payout.
// • The hold lifts by itself once both steps are done. An admin can also
//   release it by hand (for example, the learner stopped coming).
// • When every learner was absent (marked from the after-class card or the
//   session page), there is nothing to give feedback or homework on: the
//   trainer is paid for the session and nothing is held. A trial the learner
//   didn't come to is paid at half the trainer's rate (see trialNoShow).
// • A trial session (Session.isTrial, set up by an admin) also needs a level
//   report: a published placement report for the learner, written by the
//   session's trainer or by an admin, published or last edited on or after
//   the session's start (see reportCoversSession). Call markLevelReports()
//   before holdMissing() for trial sessions; without it a trial counts as
//   still missing the report.

import { taughtLearnerIds } from "./placementReportAccess.js";

/** Midnight 9 December 2026, Cairo time. */
export const PAY_HOLD_FROM = new Date("2026-12-09T00:00:00+02:00");

/** Session fields the hold rule needs. */
export const holdSessionSelect = {
  completedAt: true,
  startAt: true,
  type: true,
  teacherId: true,
  isTrial: true,
  userId: true,
  participants: { select: { userId: true, status: true } },
  feedback: { select: { id: true } },
  teacherFeedbackComments: true,
  teacherFeedbackFutureSteps: true,
  teacherFeedbackMessageToLearner: true,
  homeworkSkippedAt: true,
  homeworkAssignments: { select: { learnerId: true } },
};

/** The trainer wrote feedback (new form or any legacy field). */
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

/** Every learner missed the session, so no feedback or homework is due. */
export function everyoneAbsent(session) {
  return taughtLearnerIds(session).length === 0;
}

/**
 * A trial session the learner didn't come to (every booked learner marked
 * absent). The trainer is paid half for it, and nothing is held.
 */
export function trialNoShow(session) {
  const booked = Boolean(session?.userId) || (session?.participants || []).length > 0;
  return Boolean(session?.isTrial) && booked && everyoneAbsent(session);
}

/** Half of a full session pay, in piastres. */
export function trialNoShowAmount(fullMinor) {
  return Math.round(Number(fullMinor || 0) / 2);
}

/** Prisma filter: published level reports that can count for these trainers' sessions. */
export function levelReportWhere(learnerIds, teacherIds) {
  return {
    learnerId: { in: learnerIds },
    status: "published",
    OR: [{ authorId: { in: teacherIds } }, { author: { role: "admin" } }],
  };
}

/** Fields reportCoversSession needs. */
export const levelReportSelect = {
  learnerId: true,
  authorId: true,
  publishedAt: true,
  updatedAt: true,
  author: { select: { role: true } },
};

/**
 * Does this report count as the level report for a session or trial the
 * trainer gave on `startAt`? It must be published, written by that trainer or
 * by an admin, and published or last edited on or after the start (editing an
 * older report counts: its publish date stays the first one).
 */
export function reportCoversSession(report, { learnerId, teacherId, startAt }) {
  if (!report || report.learnerId !== learnerId) return false;
  if (report.status && report.status !== "published") return false;
  if (report.authorId !== teacherId && report.author?.role !== "admin") return false;
  const start = new Date(startAt).getTime();
  return [report.publishedAt, report.updatedAt].some((at) => at && new Date(at).getTime() >= start);
}

/**
 * For trial sessions: sets `levelReportDone` when every learner who came has
 * a level report that counts (see reportCoversSession), and `reportMissingFor`
 * to the learners still without one. Other sessions are left as they are.
 * Returns the sessions.
 */
export async function markLevelReports(db, sessions) {
  const trials = (sessions || []).filter((s) => s?.isTrial);
  if (!trials.length) return sessions;
  const learnerIds = [...new Set(trials.flatMap((s) => taughtLearnerIds(s)))];
  const teacherIds = [...new Set(trials.map((s) => s.teacherId).filter(Boolean))];
  const reports =
    learnerIds.length && teacherIds.length
      ? await db.placementReport.findMany({ where: levelReportWhere(learnerIds, teacherIds), select: levelReportSelect })
      : [];
  for (const s of trials) {
    s.reportMissingFor = s.teacherId
      ? taughtLearnerIds(s).filter((id) =>
          !reports.some((r) => reportCoversSession(r, { learnerId: id, teacherId: s.teacherId, startAt: s.startAt }))
        )
      : taughtLearnerIds(s);
    s.levelReportDone = Boolean(s.teacherId) && s.reportMissingFor.length === 0;
  }
  return sessions;
}

/** Does the hold rule apply to this session at all? */
export function holdApplies(session) {
  return Boolean(session?.completedAt) && new Date(session.completedAt) >= PAY_HOLD_FROM;
}

/**
 * What still holds pay for this session: any of "feedback", "homework" and,
 * for a trial, "report" (see markLevelReports).
 * Pass the earning row when there is one, so a paid or released earning is never held.
 */
export function holdMissing(session, earning = null) {
  if (!holdApplies(session)) return [];
  if (earning && (earning.status !== "PENDING" || earning.holdReleasedAt)) return [];
  if (everyoneAbsent(session)) return [];
  const missing = [];
  if (!hasTeacherFeedback(session)) missing.push("feedback");
  if (!homeworkDone(session)) missing.push("homework");
  if (session.isTrial && !session.levelReportDone) missing.push("report");
  return missing;
}

/**
 * Held earnings matching a TeacherEarning filter: Map(earningId → { amountMinor, missing }).
 * Only unpaid, unreleased earnings for sessions under the rule are looked at.
 */
export async function heldEarnings(db, where = {}) {
  const rows = await db.teacherEarning.findMany({
    where: {
      ...where,
      status: "PENDING",
      holdReleasedAt: null,
      session: { completedAt: { gte: PAY_HOLD_FROM } },
    },
    select: {
      id: true,
      amountMinor: true,
      status: true,
      holdReleasedAt: true,
      session: { select: holdSessionSelect },
    },
  });
  await markLevelReports(db, rows.map((row) => row.session));
  const held = new Map();
  for (const row of rows) {
    const missing = holdMissing(row.session, row);
    if (missing.length) held.set(row.id, { amountMinor: row.amountMinor, missing });
  }
  return held;
}

/** Totals for a held map. */
export function heldTotals(held) {
  let heldMinor = 0;
  for (const { amountMinor } of held.values()) heldMinor += amountMinor;
  return { heldMinor, heldCount: held.size };
}
