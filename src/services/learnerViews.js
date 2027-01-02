// The learner profile for people other than admins (see learnerProfile.js):
//
//   trainerView  the learner's page for a trainer who teaches them
//   learnerView  the learner's own page ("My Speexify", /dashboard/progress)
//
// Both list exactly what is sent, field by field. Nothing is passed through
// whole, so a field added to the admin's profile stays with admins until it is
// added here on purpose. Never add to either: payments (a learner sees only
// how many sessions their package has), the team's notes and tags, other
// people's contact details.
import { trialGiven } from "./placementReportAccess.js";
import { belongsTo, listLearners, loadLearnerProfile } from "./learnerProfile.js";

/** A trainer keeps a learner's page this long after their last session together. */
export const TRAINER_ACCESS_DAYS = 90;

/** What a learner may read and change about themselves. */
export const OWN_ABOUT_FIELDS = ["goal", "job", "interests"];
const TRAINER_ABOUT_FIELDS = ["goal", "focus", "job", "interests", "goodToKnow", "livesIn"];
// What the learner wrote in our own sign-up form that helps teach them.
const TOLD_TRAINERS = ["goals", "context", "motivations", "motivationOther", "examDetails", "skillPriority", "challenges", "learningStyles", "confidence"];

const pick = (from, keys) => Object.fromEntries(keys.map((key) => [key, from?.[key] ?? null]));
// Accounts without a name fall back to their email in the admin's profile.
const nameOnly = (name) => (name && !name.includes("@") ? name : null);
const person = (who) => (who ? { id: who.id, name: nameOnly(who.name) } : null);

// ─── Which learners a trainer may open ────────────────────────────────────

/**
 * The learners this trainer teaches now: a session together that is booked or
 * was in the last 90 days, or a free session they gave that an admin linked to
 * the account. Cancelled sessions and seats don't count. The list and the page
 * both ask here, so they can't disagree.
 */
export async function trainerLearnerIds(db, trainerId, { learnerId, now = new Date() } = {}) {
  const since = new Date(now.getTime() - TRAINER_ACCESS_DAYS * 86400000);
  const [sessions, trials] = await Promise.all([
    db.session.findMany({
      where: {
        teacherId: trainerId, type: { not: "TRAINING" }, status: { not: "canceled" }, startAt: { gte: since },
        ...(learnerId ? { OR: [{ userId: learnerId }, { participants: { some: { userId: learnerId } } }] } : {}),
      },
      select: { type: true, userId: true, participants: { select: { userId: true, status: true } } },
    }),
    db.trialBooking.findMany({
      where: { AND: [{ trainerId, learnerId: learnerId || { not: null } }, trialGiven(now), { slot: { startAt: { gte: since } } }] },
      select: { learnerId: true },
    }),
  ]);
  const ids = new Set(trials.map((t) => t.learnerId));
  for (const session of sessions) {
    const gone = new Set(session.participants.filter((p) => p.status === "canceled").map((p) => p.userId));
    for (const id of [session.userId, ...session.participants.map((p) => p.userId)]) {
      if (id && !gone.has(id) && belongsTo(session, id)) ids.add(id);
    }
  }
  return learnerId ? new Set(ids.has(learnerId) ? [learnerId] : []) : ids;
}

// ─── A trainer's version ──────────────────────────────────────────────────

const SESSION_COUNTS = ["attended", "missed", "excused", "cancelled", "upcoming", "unconfirmed"];
const TRAINER_SIGNALS = new Set(["missed_in_a_row", "homework_late", "no_report", "birthday"]);

export function trainerView(profile, trainerId) {
  const mine = (session) => session.coach?.id === trainerId;
  const homework = profile.homework.items.map((h) => ({
    ...pick(h, ["id", "title", "level", "status", "late", "dueAt", "givenAt", "submittedAt", "completedTasks", "taskCount", "score"]),
    // Only the trainer who gave it can open it.
    mine: h.teacherId === trainerId,
  }));
  const attention = profile.attention.filter((a) => TRAINER_SIGNALS.has(a.code)).map((a) => ({ code: a.code, ...(a.count ? { count: a.count } : {}), ...(a.code === "birthday" ? { inDays: a.inDays } : {}) }));
  const toReview = homework.filter((h) => h.mine && h.status === "SUBMITTED").length;
  if (toReview) attention.unshift({ code: "homework_to_review", count: toReview });
  const form = profile.told.forms[0]?.answers || {};
  return {
    generatedAt: profile.generatedAt,
    learner: { ...pick(profile.learner, ["id", "avatarUrl", "timezone", "createdAt"]), name: nameOnly(profile.learner.name) },
    level: profile.level && pick(profile.level, ["band", "at"]),
    attention,
    about: pick(profile.about, TRAINER_ABOUT_FIELDS),
    told: { goal: profile.told.freeSession?.goal || null, answers: Object.fromEntries(TOLD_TRAINERS.filter((key) => form[key]).map((key) => [key, form[key]])) },
    summary: pick(profile.summary, [...SESSION_COUNTS, "total", "attendanceRate", "minutes", "attendedInARow", "lastAt", "nextAt"]),
    sessions: profile.sessions.map((s) => ({
      ...pick(s, ["id", "title", "type", "isTrial", "startAt", "endAt", "outcome", "feedbackWritten", "messageToLearner", "futureSteps", "homeworkCount"]),
      coach: person(s.coach),
      mine: mine(s),
      absenceNote: s.absence?.note || null,
      cancelledBy: s.cancellation?.by || null,
      // What the learner thought of another trainer's session stays with admins.
      rating: mine(s) && s.rating ? pick(s.rating, ["stars", "text"]) : null,
    })),
    coaches: profile.coaches.map((c) => ({ ...person(c), ...pick(c, ["sessions", "lastAt"]) })),
    homework: { items: homework, ...pick(profile.homework, ["given", "done", "late", "averageScore"]) },
    reports: profile.reports.filter((r) => r.status === "published").map((r) => ({ ...pick(r, ["id", "band", "skills", "publishedAt"]), author: nameOnly(r.author) })),
    lessons: profile.lessons.map((l) => pick(l, ["id", "title", "level", "usedAt"])),
  };
}

// ─── The learner's own version ────────────────────────────────────────────

export function learnerView(profile) {
  const published = profile.reports.filter((r) => r.status === "published");
  return {
    generatedAt: profile.generatedAt,
    learner: { ...pick(profile.learner, ["avatarUrl", "createdAt"]), name: nameOnly(profile.learner.name) },
    level: profile.level && pick(profile.level, ["band", "at"]),
    about: pick(profile.about, OWN_ABOUT_FIELDS),
    // No rate, no count of missed sessions: they can see each session below.
    summary: pick(profile.summary, ["attended", "upcoming", "minutes", "attendedInARow", "nextAt", "sessionsLeft", "hadPackage"]),
    sessions: profile.sessions.map((s) => ({
      ...pick(s, ["id", "title", "type", "isTrial", "startAt", "endAt", "outcome", "feedbackWritten", "messageToLearner", "futureSteps"]),
      coach: person(s.coach),
      rating: s.rating?.stars ?? null,
    })),
    coaches: profile.coaches.map((c) => ({ ...person(c), sessions: c.sessions })),
    homework: {
      given: profile.homework.given,
      done: profile.homework.done,
      waiting: profile.homework.items.filter((h) => h.status === "ASSIGNED" || h.status === "IN_PROGRESS").length,
    },
    reports: published.map((r) => pick(r, ["id", "band", "skills", "publishedAt"])),
    packages: profile.courses.map((c) => ({ ...pick(c, ["id", "title", "state", "assignedAt", "expiresAt"]), sessions: pick(c.sessions, ["total", "done", "upcoming", "left"]) })),
  };
}

// ─── Loading ──────────────────────────────────────────────────────────────

/** The learner's page for this trainer, or null when they don't teach them. */
export async function loadForTrainer(db, trainerId, learnerId, now = new Date()) {
  if (!(await trainerLearnerIds(db, trainerId, { learnerId, now })).has(learnerId)) return null;
  return trainerView(await loadLearnerProfile(db, learnerId, now), trainerId);
}

export async function listForTrainer(db, trainerId, now = new Date()) {
  const ids = [...(await trainerLearnerIds(db, trainerId, { now }))];
  if (!ids.length) return [];
  return (await listLearners(db, now, { ids })).filter((l) => l.stage !== "off").map((l) => ({
    ...pick(l, ["id", "avatarUrl", "level", "attended", "missed", "cancelled", "upcoming", "lastAt", "nextAt"]),
    name: nameOnly(l.name),
    missedInARow: l.attention.find((a) => a.code === "missed_in_a_row")?.count || 0,
  }));
}
