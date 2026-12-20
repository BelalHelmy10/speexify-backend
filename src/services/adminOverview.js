// src/services/adminOverview.js
// The admin home's "Needs attention" counts. Each count uses the same rule as
// the list it links to, so the number matches what the admin sees on click.

import { feedbackStillDue } from "./teacherActionItems.js";
import { trialsToLink } from "./placementReportAccess.js";
import { absenceToReview } from "../routes/adminAbsences.js";
import { programPaymentAttention } from "./programEnrollmentService.js";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const ASSESSMENT_REVIEW_STATUSES = ["submitted", "auto_scored", "awaiting_review"];

export async function adminOverview(db, now = new Date()) {
  const [
    needsTeacher,
    needsTeacherSoon,
    missingFeedback,
    assessmentsToReview,
    ticketsActive,
    ticketsOverdue,
    ticketsUnassigned,
    freeRequestsNew,
    paymentsStuck,
    sessionsToday,
    trialsUnlinked,
    absencesToReview,
    programPayments,
  ] = await Promise.all([
    // Upcoming sessions nobody is teaching yet (/admin sessions, "needs teacher").
    db.session.count({
      where: { status: "scheduled", type: { not: "TRAINING" }, teacherId: null, startAt: { gt: now } },
    }),
    db.session.count({
      where: {
        status: "scheduled",
        type: { not: "TRAINING" },
        teacherId: null,
        startAt: { gt: now, lte: new Date(now.getTime() + DAY_MS) },
      },
    }),
    // Completed sessions the trainer hasn't written feedback for (/admin sessions, "needs feedback").
    // Sessions where every learner was absent need none.
    db.session.count({ where: { status: "completed", type: { not: "TRAINING" }, ...feedbackStillDue } }),
    // Placement tests waiting for a review (/admin/intake, "needs review").
    db.assessmentSubmission.count({ where: { status: { in: ASSESSMENT_REVIEW_STATUSES } } }),
    // Support (/admin/support queues).
    db.supportTicket.count({ where: { status: { not: "RESOLVED" } } }),
    db.supportTicket.count({ where: { status: { not: "RESOLVED" }, slaDueAt: { lt: now } } }),
    db.supportTicket.count({ where: { status: { not: "RESOLVED" }, assignedToId: null } }),
    // Free-session requests nobody has contacted yet (/admin/free-sessions, "New").
    db.freeSessionRequest.count({ where: { status: "NEW" } }),
    // Checkouts left pending for more than 15 minutes this week (same rule as the payment alert).
    db.order.count({
      where: {
        status: "pending",
        updatedAt: { gte: new Date(now.getTime() - 7 * DAY_MS), lte: new Date(now.getTime() - 15 * MINUTE_MS) },
      },
    }),
    // Context, not a to-do: sessions still to run in the next 24 hours.
    db.session.count({
      where: { status: "scheduled", startAt: { gt: now, lte: new Date(now.getTime() + DAY_MS) } },
    }),
    // Trials given in the last 30 days not yet linked to an account; their
    // trainers can't write the level report until then (/admin/free-sessions bookings, "to link").
    db.trialBooking.count({ where: trialsToLink(now) }),
    // Learners a trainer marked absent that no admin has looked at yet (/admin/absences, "To review").
    db.sessionParticipant.count({ where: absenceToReview }),
    // Programs with an installment overdue or due within a week (/admin/programs, "Overdue").
    programPaymentAttention(db, now),
  ]);

  return {
    generatedAt: now,
    sessions: { needsTeacher, needsTeacherSoon, missingFeedback, next24h: sessionsToday },
    assessments: { toReview: assessmentsToReview },
    support: { active: ticketsActive, overdue: ticketsOverdue, unassigned: ticketsUnassigned },
    freeSessions: { new: freeRequestsNew },
    trials: { toLink: trialsUnlinked },
    absences: { toReview: absencesToReview },
    payments: { stuck: paymentsStuck },
    programs: programPayments,
  };
}
