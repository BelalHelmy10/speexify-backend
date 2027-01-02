// Learner profiles (/admin/learners): one page per learner with their sessions,
// learning, packages and payments, and what the team knows about them.
//
// Almost everything here is worked out from records that already exist. Only
// LearnerProfile (the "About" card and tags) and LearnerNote are typed in.
// This is the admin's version; trainers and learners get less of it, see
// learnerViews.js.
//
// How a session counts for a learner (sessionOutcome):
//   attended     marked present, or the session was completed and nobody
//                marked them absent (trainers only mark absences)
//   missed       marked no-show
//   excused      marked absent with a reason; not held against the rate
//   cancelled    the session, or only their seat in it, was cancelled
//   upcoming     booked and not over yet
//   unconfirmed  its time has passed but the session isn't completed yet
// Attendance rate = attended ÷ (attended + missed).
import { internationalPhone } from "../lib/phone.js";
import { minutesPerCredit, remainingCreditMinutes, formatCreditAmount } from "./packageCredits.js";
import { hydrateCourses, summarizeCourse } from "./packageBillingService.js";
import { bandNumber, toReportView } from "./placementReportService.js";
import { feedbackHasContent } from "./feedbackContent.js";

const DAY_MS = 86400000;
const QUIET_DAYS = 14;
const EXPIRING_DAYS = 14;
const LOW_RATING_DAYS = 60;
const FEEDBACK_DAYS = 30;
const SESSION_LIMIT = 1000;

export const NOTE_KINDS = ["note", "call", "concern", "win"];
export const ABOUT_FIELDS = ["job", "goal", "focus", "interests", "goodToKnow", "livesIn", "foundUs"];

export class LearnerProfileError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const time = (value) => new Date(value).getTime();
const personName = (user) => (user ? user.name || user.email || null : null);
const endOf = (session) => (session.endAt ? time(session.endAt) : time(session.startAt) + 3600000);

// ─── Sessions ─────────────────────────────────────────────────────────────

/** What became of a session for one learner. `seat` is their participant row, if any. */
export function sessionOutcome(session, seat, now = new Date()) {
  if (session.status === "canceled" || seat?.status === "canceled") return "cancelled";
  if (seat?.status === "no_show") return "missed";
  if (seat?.status === "excused") return "excused";
  if (seat?.status === "attended" || session.status === "completed") return "attended";
  return endOf(session) > time(now) ? "upcoming" : "unconfirmed";
}

/**
 * Was this learner really on the session? A one-on-one has one learner, its
 * owner; a seat for anyone else is left over from changing the learner.
 */
export function belongsTo(session, learnerId) {
  if (session.type === "TRAINING") return false;
  if (session.type === "ONE_ON_ONE" && session.userId) return session.userId === learnerId;
  return session.userId === learnerId || (session.participants || []).some((p) => p.userId === learnerId);
}

/** Counts and dates for a learner's sessions, given as { outcome, startAt, endAt, isTrial, … }. */
export function summarizeSessions(rows, now = new Date()) {
  const counts = { attended: 0, missed: 0, excused: 0, cancelled: 0, upcoming: 0, unconfirmed: 0 };
  let minutes = 0;
  for (const row of rows) {
    counts[row.outcome] += 1;
    if (row.outcome === "attended" && row.endAt) minutes += Math.max(0, Math.round((time(row.endAt) - time(row.startAt)) / 60000));
  }
  const newest = [...rows].sort((a, b) => time(b.startAt) - time(a.startAt));
  const attended = newest.filter((r) => r.outcome === "attended");
  const upcoming = newest.filter((r) => r.outcome === "upcoming").reverse();
  // Only sessions they were expected at: a cancelled or excused one neither
  // continues nor ends a run.
  const expected = newest.filter((r) => r.outcome === "attended" || r.outcome === "missed");
  const runOf = (outcome) => {
    const end = expected.findIndex((r) => r.outcome !== outcome);
    return end === -1 ? expected.length : end;
  };
  return {
    ...counts,
    total: rows.length,
    freeSessions: attended.filter((r) => r.isTrial).length,
    attendanceRate: expected.length ? Math.round((counts.attended / expected.length) * 100) : null,
    minutes,
    attendedInARow: runOf("attended"),
    missedInARow: runOf("missed"),
    firstAt: attended.length ? attended[attended.length - 1].startAt : null,
    lastAt: attended.length ? attended[0].startAt : null,
    nextAt: upcoming[0]?.startAt || null,
    daysSinceLast: attended.length ? Math.floor((time(now) - time(attended[0].startAt)) / DAY_MS) : null,
  };
}

// ─── Packages ─────────────────────────────────────────────────────────────

/** Sessions they can still book, and the first active package about to expire with some left. */
export function summarizeCredits(packs, now = new Date()) {
  let left = 0;
  let expiring = null;
  for (const pack of packs) {
    if (pack.status !== "active" || (pack.expiresAt && time(pack.expiresAt) <= time(now))) continue;
    const remaining = remainingCreditMinutes(pack) / minutesPerCredit(pack);
    left += remaining;
    if (remaining > 0 && pack.expiresAt && time(pack.expiresAt) - time(now) <= EXPIRING_DAYS * DAY_MS) {
      if (!expiring || time(pack.expiresAt) < time(expiring.at)) expiring = { at: pack.expiresAt, left: formatCreditAmount(remaining) };
    }
  }
  return { left: formatCreditAmount(left), expiring, hadPackage: packs.length > 0 };
}

/**
 * Where the learner stands with us, as one word for the badge and the filters:
 * off | learning | quiet | finished | trial_booked | trial_done | signed_up
 */
export function stageOf({ isDisabled, sessions, credits }) {
  if (isDisabled) return "off";
  const paying = credits.hadPackage || sessions.attended > sessions.freeSessions;
  if (!paying) {
    if (sessions.upcoming) return "trial_booked";
    return sessions.attended ? "trial_done" : "signed_up";
  }
  if (sessions.upcoming) return "learning";
  const recent = sessions.daysSinceLast !== null && sessions.daysSinceLast <= QUIET_DAYS;
  if (credits.left > 0) return recent ? "learning" : "quiet";
  return "finished";
}

// ─── What needs someone's attention ───────────────────────────────────────

/** Days until their next birthday (0 is today), by the calendar in Cairo. */
export function daysToBirthday(birthday, now = new Date()) {
  if (!birthday) return null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(now);
  const start = Date.parse(`${today}T00:00:00Z`);
  const day = new Date(birthday);
  const year = Number(today.slice(0, 4));
  // 29 February becomes 1 March in other years.
  const next = [year, year + 1].map((y) => Date.UTC(y, day.getUTCMonth(), day.getUTCDate())).find((at) => at >= start);
  return Math.round((next - start) / DAY_MS);
}

/** Signals both the list and the profile use. */
function commonSignals({ stage, sessions, credits }) {
  if (stage === "off") return [];
  const out = [];
  if (sessions.missedInARow >= 2) out.push({ code: "missed_in_a_row", count: sessions.missedInARow });
  if (stage === "finished") out.push({ code: "sessions_over" });
  else if (stage === "quiet") out.push({ code: "nothing_booked", left: credits.left, lastAt: sessions.lastAt });
  if (credits.hadPackage && credits.left > 0 && credits.left <= 1) out.push({ code: "sessions_low", left: credits.left });
  if (credits.expiring) out.push({ code: "package_expiring", ...credits.expiring });
  return out;
}

// ─── One learner ──────────────────────────────────────────────────────────

const sessionWhere = (id) => ({
  type: { not: "TRAINING" },
  OR: [{ userId: id }, { participants: { some: { userId: id } } }],
});

const textFeedback = (s) => ({
  messageToLearner: s.feedback?.messageToLearner || s.teacherFeedbackMessageToLearner || "",
  commentsOnSession: s.feedback?.commentsOnSession || s.teacherFeedbackComments || "",
  futureSteps: s.feedback?.futureSteps || s.teacherFeedbackFutureSteps || "",
});

/**
 * Who cancelled, when, and whether the session still counted against the
 * package. Cancellations by learners and trainers are only on record since
 * January 2027; before that, the time of the returned credit is all there is.
 */
function cancellationOf(session, seat, learnerId, audits, debits) {
  const seatOnly = session.status !== "canceled";
  const record = audits
    .filter((a) => a.entityId === session.id)
    .find(({ action, meta }) => {
      if (seatOnly) {
        return (action === "session_cancel" && meta?.userId === learnerId) ||
          (action === "session_remove_participant" && meta?.removedUserId === learnerId);
      }
      return (action === "session_cancel" && !meta?.userId) || action === "session_delete" ||
        (action === "session_update" && meta?.status === "canceled");
    });
  const own = debits.filter((d) => d.sessionId === session.id);
  const returned = own.map((d) => d.reversedAt).filter(Boolean).sort((a, b) => b - a)[0] || null;
  const at = record?.createdAt || returned;
  return {
    at,
    by: !record ? null : record.actorId === learnerId ? "learner" : record.actor?.role === "teacher" ? "coach" : "team",
    byName: record && record.actorId !== learnerId ? personName(record.actor) : null,
    hoursBefore: at ? Math.round(((time(session.startAt) - time(at)) / 3600000) * 10) / 10 : null,
    // true: it still used one of their sessions; false: they got it back; null: no package was used.
    counted: own.length ? own.some((d) => !d.reversedAt) : null,
  };
}

async function loadSessions(db, id, now) {
  const found = await db.session.findMany({
    where: sessionWhere(id),
    orderBy: { startAt: "desc" },
    take: SESSION_LIMIT,
    select: {
      id: true, title: true, type: true, isTrial: true, status: true, startAt: true, endAt: true, userId: true,
      teacher: { select: { id: true, name: true, email: true } },
      participants: {
        where: { userId: id },
        select: { userId: true, status: true, absenceMarkedAt: true, absenceNote: true, absenceReviewedAt: true },
      },
      feedback: { select: { messageToLearner: true, commentsOnSession: true, futureSteps: true } },
      teacherFeedbackComments: true, teacherFeedbackFutureSteps: true, teacherFeedbackMessageToLearner: true,
      learnerFeedbacks: {
        where: { learnerId: id },
        select: { rating: true, highlights: true, improvements: true, otherFeedback: true, createdAt: true },
      },
      homeworkAssignments: { where: { learnerId: id }, select: { id: true } },
    },
  });
  const mine = found.filter((s) => belongsTo(s, id));
  const cancelledIds = mine.filter((s) => sessionOutcome(s, s.participants[0], now) === "cancelled").map((s) => s.id);
  const [audits, debits] = cancelledIds.length
    ? await Promise.all([
        db.audit.findMany({
          where: {
            entity: "Session", entityId: { in: cancelledIds },
            action: { in: ["session_cancel", "session_delete", "session_update", "session_remove_participant"] },
          },
          orderBy: { createdAt: "desc" },
          select: { action: true, entityId: true, actorId: true, meta: true, createdAt: true, actor: { select: { name: true, email: true, role: true } } },
        }),
        db.creditDebit.findMany({ where: { userId: id, sessionId: { in: cancelledIds } }, select: { sessionId: true, reversedAt: true } }),
      ])
    : [[], []];

  return mine.map((s) => {
    const seat = s.participants[0];
    const outcome = sessionOutcome(s, seat, now);
    const feedback = textFeedback(s);
    const rating = s.learnerFeedbacks[0] || null;
    const absent = outcome === "missed" || outcome === "excused";
    return {
      id: s.id,
      title: s.title,
      type: s.type,
      isTrial: s.isTrial,
      startAt: s.startAt,
      endAt: s.endAt,
      outcome,
      coach: s.teacher ? { id: s.teacher.id, name: personName(s.teacher) } : null,
      cancellation: outcome === "cancelled" ? cancellationOf(s, seat, id, audits, debits) : null,
      absence: absent ? { note: seat.absenceNote || "", markedAt: seat.absenceMarkedAt, toReview: Boolean(seat.absenceMarkedAt && !seat.absenceReviewedAt) } : null,
      feedbackWritten: feedbackHasContent(feedback),
      messageToLearner: feedback.messageToLearner.trim() || null,
      futureSteps: feedback.futureSteps.trim() || null,
      homeworkCount: s.homeworkAssignments.length,
      rating: rating && {
        stars: rating.rating,
        text: [rating.highlights, rating.improvements, rating.otherFeedback].filter(Boolean).join("\n") || null,
        at: rating.createdAt,
      },
    };
  });
}

function summarizeCoaches(sessions) {
  const coaches = new Map();
  for (const s of sessions) {
    if (!s.coach || s.outcome !== "attended") continue;
    const known = coaches.get(s.coach.id) || { ...s.coach, sessions: 0, lastAt: s.startAt };
    known.sessions += 1;
    if (time(s.startAt) > time(known.lastAt)) known.lastAt = s.startAt;
    coaches.set(s.coach.id, known);
  }
  return [...coaches.values()].sort((a, b) => time(b.lastAt) - time(a.lastAt));
}

const isDone = (h) => h.status === "SUBMITTED" || h.status === "REVIEWED";

function summarizeHomework(rows, now) {
  const items = rows.map((h) => ({
    id: h.id,
    teacherId: h.teacherId,
    title: h.title,
    level: h.level,
    status: h.status,
    late: !isDone(h) && Boolean(h.dueAt) && time(h.dueAt) < time(now),
    dueAt: h.dueAt,
    givenAt: h.createdAt,
    submittedAt: h.submittedAt,
    completedTasks: h.completedTasks,
    taskCount: h.taskCount,
    score: isDone(h) && h.autoScore?.total ? Math.round((h.autoScore.correct / h.autoScore.total) * 100) : null,
  }));
  const scores = items.map((h) => h.score).filter((s) => s !== null);
  return {
    items,
    given: items.length,
    done: items.filter(isDone).length,
    late: items.filter((h) => h.late).length,
    toReview: items.filter((h) => h.status === "SUBMITTED").length,
    averageScore: scores.length ? Math.round(scores.reduce((sum, s) => sum + s, 0) / scores.length) : null,
  };
}

/** What they have paid, by currency: packages (online and recorded by hand) and any other paid order. */
function paidByCurrency(courses, orders) {
  const totals = new Map();
  const add = (currency, cents) => cents && totals.set(currency, (totals.get(currency) || 0) + cents);
  for (const c of courses) add(c.currency, c.money.paidCents);
  const counted = new Set(courses.map((c) => c.online?.id).filter(Boolean));
  for (const o of orders) if (o.status === "paid" && !counted.has(o.id)) add(o.currency, o.amountCents);
  return [...totals].map(([currency, cents]) => ({ currency, cents }));
}

const publicNote = (n) => ({
  id: n.id, kind: n.kind, body: n.body, pinned: n.pinned, createdAt: n.createdAt,
  edited: time(n.updatedAt) - time(n.createdAt) > 2000,
  author: personName(n.author),
});
const WITH_AUTHOR = { author: { select: { name: true, email: true } } };
const NOTE_ORDER = [{ pinned: "desc" }, { createdAt: "desc" }, { id: "desc" }];

export function publicAbout(row) {
  return {
    ...Object.fromEntries(ABOUT_FIELDS.map((key) => [key, row?.[key] || ""])),
    birthday: row?.birthday ? row.birthday.toISOString().slice(0, 10) : null,
    tags: row?.tags || [],
  };
}

async function requireLearner(db, id, select = { id: true, role: true }) {
  const user = await db.user.findUnique({ where: { id }, select: { ...select, id: true, role: true } });
  if (!user) throw new LearnerProfileError(404, "LEARNER_NOT_FOUND", "We couldn’t find this learner");
  if (user.role !== "learner") throw new LearnerProfileError(409, "NOT_A_LEARNER", "This account isn’t a learner");
  return user;
}

/** Everything on a learner's profile page. */
export async function loadLearnerProfile(db, id, now = new Date()) {
  const user = await requireLearner(db, id, {
    email: true, name: true, avatarUrl: true, phone: true, timezone: true, language: true,
    isDisabled: true, deletedAt: true, createdAt: true, emailVerifiedAt: true, guardianConsentAt: true,
    marketingPhoneConsentAt: true, marketingPhoneOptOutAt: true,
    learnerProfile: true,
    chatPresence: { select: { seenAt: true } },
    appPushTokens: { select: { platform: true } },
    freeSessionRequest: { select: { goal: true, notes: true, createdAt: true } },
  });
  const [sessions, packs, orders, reports, homework, forms, assessments, tickets, lessons, notes, followUps, trials] = await Promise.all([
    loadSessions(db, id, now),
    db.userPackage.findMany({ where: { userId: id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] }),
    db.order.findMany({
      where: { userId: id }, orderBy: { createdAt: "desc" }, take: 100,
      select: { id: true, amountCents: true, currency: true, status: true, createdAt: true, package: { select: { title: true } } },
    }),
    db.placementReport.findMany({
      where: { learnerId: id }, orderBy: [{ publishedAt: { sort: "desc", nulls: "first" } }, { id: "desc" }],
      include: { author: { select: { name: true, email: true } } },
    }),
    db.homeworkAssignment.findMany({
      where: { learnerId: id }, orderBy: { createdAt: "desc" }, take: 300,
      select: { id: true, teacherId: true, title: true, level: true, status: true, dueAt: true, createdAt: true, submittedAt: true, completedTasks: true, taskCount: true, autoScore: true },
    }),
    db.onboardingForm.findMany({ where: { userId: id }, orderBy: { createdAt: "desc" }, take: 10, select: { id: true, answers: true, createdAt: true } }),
    db.assessmentSubmission.findMany({
      where: { userId: id }, orderBy: { createdAt: "desc" }, take: 10,
      select: { id: true, text: true, wordCount: true, status: true, score: true, cefr: true, feedback: true, reviewedAt: true, createdAt: true },
    }),
    db.supportTicket.findMany({
      where: { userId: id }, orderBy: { updatedAt: "desc" }, take: 20,
      select: { id: true, subject: true, category: true, status: true, createdAt: true, updatedAt: true },
    }),
    db.lessonUse.findMany({
      where: { learnerId: id }, orderBy: { usedAt: "desc" }, take: 100,
      select: { id: true, usedAt: true, sessionId: true, lesson: { select: { title: true, level: true, deletedAt: true } } },
    }),
    db.learnerNote.findMany({ where: { learnerId: id }, orderBy: NOTE_ORDER, include: WITH_AUTHOR, take: 500 }),
    db.followUp.findMany({ where: { learnerId: id, state: { not: "skipped" } }, orderBy: { id: "desc" }, take: 1, select: { id: true, state: true, goal: true, note: true, source: true, createdAt: true } }),
    db.trialBooking.findMany({ where: { learnerId: id }, orderBy: { createdAt: "desc" }, take: 5, select: { id: true, notes: true } }),
  ]);
  const courses = (await hydrateCourses(db, packs, now)).map((row) => summarizeCourse(row, now));

  const summary = summarizeSessions(sessions, now);
  const credits = summarizeCredits(packs, now);
  const stage = stageOf({ isDisabled: user.isDisabled, sessions: summary, credits });
  const homeworkSummary = summarizeHomework(homework, now);
  const published = reports.filter((r) => r.status === "published");
  const level = published[0] ? { band: published[0].band, number: bandNumber(published[0].band), at: published[0].publishedAt } : null;
  const phone = internationalPhone(user.phone);
  const birthdayIn = daysToBirthday(user.learnerProfile?.birthday, now);

  const attention = commonSignals({ stage, sessions: summary, credits });
  const flag = (code, extra = {}) => attention.push({ code, ...extra });
  for (const course of courses) {
    if (!course.hidden && course.overdue) flag("payment_overdue", { amountCents: course.money.overdueCents, currency: course.currency });
  }
  const low = sessions.find((s) => s.rating && s.rating.stars <= 3 && time(now) - time(s.rating.at) <= LOW_RATING_DAYS * DAY_MS);
  if (low) flag("low_rating", { stars: low.rating.stars, sessionId: low.id, at: low.startAt });
  const unread = sessions.filter((s) => s.absence?.toReview).length;
  if (unread) flag("absence_to_review", { count: unread });
  if (homeworkSummary.toReview) flag("homework_to_review", { count: homeworkSummary.toReview });
  if (homeworkSummary.late) flag("homework_late", { count: homeworkSummary.late });
  const noFeedback = sessions.filter((s) => s.outcome === "attended" && !s.feedbackWritten && time(now) - time(s.startAt) <= FEEDBACK_DAYS * DAY_MS).length;
  if (noFeedback) flag("feedback_missing", { count: noFeedback });
  if (!level && summary.attended) flag("no_report");
  const openTickets = tickets.filter((t) => t.status !== "RESOLVED").length;
  if (openTickets) flag("support_open", { count: openTickets });
  if (!user.phone && stage !== "off") flag("no_phone");
  if (birthdayIn !== null && birthdayIn <= 7 && stage !== "off") flag("birthday", { inDays: birthdayIn });

  const ratings = sessions.filter((s) => s.rating).map((s) => s.rating.stars);
  return {
    generatedAt: now,
    learner: {
      id: user.id, name: user.name, email: user.email, avatarUrl: user.avatarUrl,
      phone: user.phone, whatsapp: phone, timezone: user.timezone, language: user.language,
      isDisabled: user.isDisabled, createdAt: user.createdAt,
      emailConfirmed: Boolean(user.emailVerifiedAt), guardianConsentAt: user.guardianConsentAt,
      marketing: Boolean(user.marketingPhoneConsentAt && !user.marketingPhoneOptOutAt),
      lastSeenAt: user.chatPresence?.seenAt || null,
      // Phones running the app with notifications on: ["ios"], ["android"] or both.
      app: [...new Set(user.appPushTokens.map((t) => t.platform))],
    },
    stage,
    level,
    attention,
    about: publicAbout(user.learnerProfile),
    summary: { ...summary, sessionsLeft: credits.left, hadPackage: credits.hadPackage, rating: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null, ratings: ratings.length },
    sessions,
    coaches: summarizeCoaches(sessions),
    homework: homeworkSummary,
    reports: reports.map((r) => {
      const view = toReportView(r);
      return { id: r.id, number: view.number, status: r.status, band: r.band, skills: r.content?.skills || {}, publishedAt: r.publishedAt, updatedAt: r.updatedAt, author: personName(r.author) || r.content?.coachName || null };
    }),
    lessons: lessons.filter((l) => !l.lesson.deletedAt).map((l) => ({ id: l.id, title: l.lesson.title, level: l.lesson.level, usedAt: l.usedAt, sessionId: l.sessionId })),
    courses,
    paid: paidByCurrency(courses, orders),
    orders: orders.map((o) => ({ id: o.id, amountCents: o.amountCents, currency: o.currency, status: o.status, createdAt: o.createdAt, title: o.package?.title || null })),
    told: {
      freeSession: user.freeSessionRequest,
      forms,
      followUp: followUps[0] || null,
      trialNotes: trials.map((t) => t.notes.trim()).filter(Boolean),
    },
    assessments,
    tickets,
    notes: notes.map(publicNote),
  };
}

// ─── The list ─────────────────────────────────────────────────────────────

/** Every learner, or only those in `ids`. */
export async function listLearners(db, now = new Date(), { ids } = {}) {
  const some = ids ? { in: ids } : undefined;
  const [users, sessions, packs, reports] = await Promise.all([
    db.user.findMany({
      where: { ...(some ? { id: some } : {}), role: "learner", deletedAt: null, NOT: { email: { endsWith: "@deleted.speexify.local" } } },
      orderBy: { id: "desc" },
      select: {
        id: true, name: true, email: true, phone: true, avatarUrl: true, isDisabled: true, createdAt: true,
        learnerProfile: { select: { tags: true } },
      },
    }),
    db.session.findMany({
      where: { type: { not: "TRAINING" }, ...(some ? { OR: [{ userId: some }, { participants: { some: { userId: some } } }] } : {}) },
      select: {
        id: true, type: true, isTrial: true, status: true, startAt: true, endAt: true, userId: true,
        teacher: { select: { id: true, name: true, email: true } },
        participants: { select: { userId: true, status: true } },
      },
    }),
    db.userPackage.findMany({ where: some ? { userId: some } : {}, select: { userId: true, status: true, expiresAt: true, minutesPerSession: true, sessionsTotal: true, sessionsUsed: true, partialMinutesUsed: true } }),
    db.placementReport.findMany({ where: { status: "published", ...(some ? { learnerId: some } : {}) }, orderBy: [{ publishedAt: "asc" }, { id: "asc" }], select: { learnerId: true, band: true } }),
  ]);

  const sessionsOf = new Map();
  for (const s of sessions) {
    const ids = new Set([s.userId, ...s.participants.map((p) => p.userId)].filter(Boolean));
    for (const id of ids) {
      if (!belongsTo(s, id)) continue;
      if (!sessionsOf.has(id)) sessionsOf.set(id, []);
      sessionsOf.get(id).push({ ...s, outcome: sessionOutcome(s, s.participants.find((p) => p.userId === id), now) });
    }
  }
  const packsOf = new Map();
  for (const p of packs) packsOf.set(p.userId, [...(packsOf.get(p.userId) || []), p]);
  const bandOf = new Map(reports.map((r) => [r.learnerId, r.band]));

  return users.map((u) => {
    const rows = sessionsOf.get(u.id) || [];
    const summary = summarizeSessions(rows, now);
    const credits = summarizeCredits(packsOf.get(u.id) || [], now);
    const stage = stageOf({ isDisabled: u.isDisabled, sessions: summary, credits });
    const coached = rows.filter((r) => r.teacher && r.outcome !== "cancelled").sort((a, b) => time(b.startAt) - time(a.startAt))[0];
    return {
      id: u.id, name: u.name, email: u.email, phone: u.phone, avatarUrl: u.avatarUrl, createdAt: u.createdAt,
      tags: u.learnerProfile?.tags || [],
      level: bandOf.get(u.id) || null,
      stage,
      coach: coached ? { id: coached.teacher.id, name: personName(coached.teacher) } : null,
      attended: summary.attended, missed: summary.missed, excused: summary.excused, cancelled: summary.cancelled, upcoming: summary.upcoming,
      attendanceRate: summary.attendanceRate,
      sessionsLeft: credits.left, hadPackage: credits.hadPackage,
      lastAt: summary.lastAt, nextAt: summary.nextAt,
      attention: commonSignals({ stage, sessions: summary, credits }),
    };
  });
}

// ─── What the team types in ───────────────────────────────────────────────

/** Save the About card. Only the fields sent are changed. */
export async function saveAbout(db, id, input) {
  await requireLearner(db, id);
  const { birthday, tags, ...text } = input;
  const data = Object.fromEntries(Object.entries(text).map(([key, value]) => [key, value || null]));
  if (birthday !== undefined) data.birthday = birthday ? new Date(`${birthday}T00:00:00.000Z`) : null;
  if (tags !== undefined) {
    const seen = new Set();
    data.tags = tags.filter((tag) => tag && !seen.has(tag.toLowerCase()) && seen.add(tag.toLowerCase()));
  }
  return publicAbout(await db.learnerProfile.upsert({ where: { userId: id }, create: { userId: id, ...data }, update: data }));
}

export async function addNote(db, id, { kind, body, pinned }, authorId) {
  await requireLearner(db, id);
  return publicNote(await db.learnerNote.create({ data: { learnerId: id, authorId, kind, body, pinned }, include: WITH_AUTHOR }));
}

async function requireNote(db, learnerId, noteId) {
  const note = await db.learnerNote.findFirst({ where: { id: noteId, learnerId }, include: WITH_AUTHOR });
  if (!note) throw new LearnerProfileError(404, "NOTE_NOT_FOUND", "This note was already deleted");
  return note;
}

export async function editNote(db, learnerId, noteId, changes) {
  const note = await requireNote(db, learnerId, noteId);
  const { pinned, ...words } = changes;
  const rewritten = Object.keys(words).some((key) => words[key] !== note[key]);
  const data = { ...changes };
  // Pinning isn't an edit: keep the time that decides the "edited" mark.
  if (!rewritten) data.updatedAt = note.updatedAt;
  return publicNote(await db.learnerNote.update({ where: { id: noteId }, data, include: WITH_AUTHOR }));
}

export async function deleteNote(db, learnerId, noteId) {
  await requireNote(db, learnerId, noteId);
  await db.learnerNote.delete({ where: { id: noteId } });
}
