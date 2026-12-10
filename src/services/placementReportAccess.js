// Who may work on a learner's placement reports.
//
// Admins: every learner and every report.
// Coaches: learners they have taught. That comes from records staff control,
// never from details people type in themselves:
//   1. a session they teach that has started, wasn't cancelled, isn't staff
//      training, and that the learner didn't miss; or
//   2. a free trial they gave, once an admin has linked the booking to the
//      learner's account. A trial booking only holds a typed name and phone
//      number, so a matching number alone must never open someone's report.
//
// Coaches change only the reports they wrote. They can read other staff's
// published reports for the same learner, but not their drafts.
/** Participant statuses that mean the learner wasn't in the lesson. */
export const ABSENT_STATUSES = ["canceled", "no_show", "excused"];
const ABSENT = new Set(ABSENT_STATUSES);

export const isStaff = (user) => user?.role === "admin" || user?.role === "teacher";

/**
 * Learners who were in this session (its owner and participants, minus anyone absent).
 * A one-on-one has one learner, its owner: a participant row for anyone else
 * is left over from changing the learner, and doesn't count. (Pass `type` in
 * the session to apply this.)
 */
export function taughtLearnerIds(session) {
  const all = session.participants || [];
  const participants =
    session.type === "ONE_ON_ONE" && session.userId ? all.filter((p) => p.userId === session.userId) : all;
  const absent = new Set(participants.filter((p) => ABSENT.has(p.status)).map((p) => p.userId));
  const ids = participants.map((p) => p.userId);
  if (session.userId) ids.push(session.userId);
  return [...new Set(ids)].filter((id) => !absent.has(id));
}

/** A trial that took place: completed, or confirmed and already started. */
export const trialGiven = (now) => ({
  OR: [{ status: "COMPLETED" }, { status: "CONFIRMED", slot: { startAt: { lte: now } } }],
});

export const TRIAL_LINK_WINDOW_DAYS = 30;

/**
 * Trials given in the last 30 days that aren't linked to a learner account yet.
 * Until an admin links one, its trainer can't write the level report.
 */
export const trialsToLink = (now) => ({
  AND: [
    { learnerId: null },
    trialGiven(now),
    { slot: { startAt: { gte: new Date(now.getTime() - TRIAL_LINK_WINDOW_DAYS * 86400000), lte: now } } },
  ],
});

/**
 * The learners a coach has taught: Map(learnerId → { kind, lastAt }).
 * Pass learnerId to check one learner. The list and every permission check
 * use this function, so they can't disagree.
 */
export async function coachRelationships(db, coachId, { learnerId, now = new Date() } = {}) {
  const [sessions, trials] = await Promise.all([
    db.session.findMany({
      where: {
        teacherId: coachId,
        type: { not: "TRAINING" },
        status: { not: "canceled" },
        startAt: { lte: now },
        ...(learnerId ? { OR: [{ userId: learnerId }, { participants: { some: { userId: learnerId } } }] } : {}),
      },
      select: { startAt: true, type: true, userId: true, participants: { select: { userId: true, status: true } } },
    }),
    db.trialBooking.findMany({
      where: { trainerId: coachId, learnerId: learnerId || { not: null }, ...trialGiven(now) },
      select: { learnerId: true, slot: { select: { startAt: true } } },
    }),
  ]);

  const found = new Map();
  const add = (id, kind, at) => {
    if (learnerId && id !== learnerId) return;
    const known = found.get(id);
    if (!known || new Date(at) > new Date(known.lastAt)) found.set(id, { kind, lastAt: at });
  };
  for (const session of sessions) for (const id of taughtLearnerIds(session)) add(id, "session", session.startAt);
  for (const trial of trials) add(trial.learnerId, "trial", trial.slot.startAt);
  return found;
}

/** Trials this coach gave that an admin hasn't linked to an account yet. */
export function unlinkedTrials(db, coachId, { now = new Date(), days = 90 } = {}) {
  return db.trialBooking.findMany({
    where: {
      trainerId: coachId,
      learnerId: null,
      slot: { startAt: { gte: new Date(now.getTime() - days * 86400000), lte: now } },
      status: { in: ["COMPLETED", "CONFIRMED"] },
    },
    orderBy: { slot: { startAt: "desc" } },
    take: 50,
    select: { id: true, name: true, slot: { select: { startAt: true } } },
  });
}

/** May this person work on this learner's reports at all? */
export async function canAccessLearner(db, actor, learnerId) {
  if (actor?.role === "admin") return true;
  if (actor?.role !== "teacher") return false;
  return (await coachRelationships(db, actor.id, { learnerId })).has(learnerId);
}

/**
 * What this person may do with one report. Only call it after
 * canAccessLearner() has allowed the learner.
 */
export function reportPermissions(actor, report) {
  const admin = actor?.role === "admin";
  const own = report.authorId != null && report.authorId === actor?.id;
  const manage = admin || (actor?.role === "teacher" && own);
  const published = report.status === "published";
  return {
    view: manage || (actor?.role === "teacher" && published),
    edit: manage,
    publish: manage && !published,
    hide: manage && published,
    // A report the learner has already seen is part of their record, so only
    // an admin can delete it.
    delete: manage && !published && (admin || !report.publishedAt),
  };
}
