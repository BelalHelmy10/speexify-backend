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
//   trainer is paid for the session and nothing is held.

import { taughtLearnerIds } from "./placementReportAccess.js";

/** Midnight 9 December 2026, Cairo time. */
export const PAY_HOLD_FROM = new Date("2026-12-09T00:00:00+02:00");

/** Session fields the hold rule needs. */
export const holdSessionSelect = {
  completedAt: true,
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

/** Does the hold rule apply to this session at all? */
export function holdApplies(session) {
  return Boolean(session?.completedAt) && new Date(session.completedAt) >= PAY_HOLD_FROM;
}

/**
 * What still holds pay for this session: [], ["feedback"], ["homework"] or both.
 * Pass the earning row when there is one, so a paid or released earning is never held.
 */
export function holdMissing(session, earning = null) {
  if (!holdApplies(session)) return [];
  if (earning && (earning.status !== "PENDING" || earning.holdReleasedAt)) return [];
  if (everyoneAbsent(session)) return [];
  const missing = [];
  if (!hasTeacherFeedback(session)) missing.push("feedback");
  if (!homeworkDone(session)) missing.push("homework");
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
