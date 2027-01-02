// Follow-ups (/admin/follow-ups): people who want the course but haven't
// started, when to contact each of them next, and what happened so far.
//
// The page also suggests people who had a free session and never got a
// package. A suggestion the team skips is kept as a "skipped" row, so it
// isn't suggested again.
import { internationalPhone } from "../lib/phone.js";
import { ABSENT_STATUSES, trialGiven } from "./placementReportAccess.js";

export const REASONS = ["price", "time", "later", "ask", "compare", "unsure", "silent", "other"];
export const UPDATE_KINDS = ["talked", "message", "no_reply", "started", "not_interested"];
const SUGGESTION_DAYS = 60;
const SUGGESTIONS_SHOWN = 50;

export class FollowUpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const notFound = () => new FollowUpError(404, "FOLLOW_UP_NOT_FOUND", "This person is no longer in the list");
const WITH_ENTRIES = { entries: { orderBy: [{ at: "desc" }, { id: "desc" }] } };

const toDay = (value) => (value ? new Date(`${value}T00:00:00.000Z`) : null);

export function publicFollowUp(row) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    reason: row.reason,
    note: row.note,
    interest: row.interest,
    nextContactOn: row.nextContactOn ? row.nextContactOn.toISOString().slice(0, 10) : null,
    state: row.state,
    wants: row.wants,
    goal: row.goal,
    country: row.country,
    language: row.language,
    source: row.source,
    planDiscussed: row.planDiscussed,
    learnerId: row.learnerId,
    createdAt: row.createdAt,
    entries: row.entries.map(({ id, kind, note, at }) => ({ id, kind, note, at })),
  };
}

/** The details of a person as sent by the form → what is saved. */
function detailsToSave(input) {
  const { phone, nextContactOn, ...rest } = input;
  const data = { ...rest };
  if (phone !== undefined) {
    data.phone = phone ? internationalPhone(phone) : null;
    if (phone && !data.phone) {
      throw new FollowUpError(400, "PHONE_COUNTRY_CODE", "Start the number with the country code, like +966 or +20");
    }
  }
  if (nextContactOn !== undefined) data.nextContactOn = toDay(nextContactOn);
  return data;
}

export async function listFollowUps(db) {
  const rows = await db.followUp.findMany({
    where: { state: { not: "skipped" } },
    include: WITH_ENTRIES,
    orderBy: { id: "desc" },
    take: 3000,
  });
  return rows.map(publicFollowUp);
}

/**
 * People who had a free session in the last 60 days, have never had a package
 * and aren't in the list (or skipped) yet. Newest first, one row per person.
 */
export async function findSuggestions(db, now = new Date()) {
  const since = new Date(now.getTime() - SUGGESTION_DAYS * 86400000);
  const learner = { select: { id: true, name: true, phone: true, language: true, role: true, isDisabled: true, deletedAt: true } };
  const participants = { select: { userId: true, status: true } };
  const [trials, sessions] = await Promise.all([
    db.trialBooking.findMany({
      where: { AND: [trialGiven(now), { slot: { startAt: { gte: since } } }] },
      select: {
        id: true, name: true, phone: true, locale: true, learner,
        slot: { select: { startAt: true, endAt: true } },
        session: { select: { startAt: true, endAt: true, status: true, participants } },
      },
    }),
    // Free sessions an admin put on the timetable without a booking.
    db.session.findMany({
      where: { isTrial: true, trialBooking: null, status: { not: "canceled" }, startAt: { gte: since, lte: now } },
      select: { id: true, startAt: true, endAt: true, status: true, user: learner, participants },
    }),
  ]);

  const given = [
    ...trials.map((t) => ({ key: `trial:${t.id}`, name: t.learner?.name || t.name, rawPhone: t.phone, language: t.locale, learner: t.learner, time: t.session || t.slot, session: t.session })),
    ...sessions.filter((s) => s.user).map((s) => ({ key: `session:${s.id}`, name: s.user.name, rawPhone: s.user.phone, language: s.user.language, learner: s.user, time: s, session: s })),
  ].filter(({ time, session, learner: who }) => {
    if ((time.endAt || time.startAt) > now) return false;
    if (session?.status === "canceled") return false;
    if (who && (who.role !== "learner" || who.isDisabled || who.deletedAt)) return false;
    return !(who && session?.participants.some((p) => p.userId === who.id && ABSENT_STATUSES.includes(p.status)));
  });
  if (!given.length) return [];

  const people = given
    .map((g) => ({
      key: g.key,
      name: g.name || "No name",
      phone: internationalPhone(g.rawPhone) || g.rawPhone || null,
      language: g.language === "en" ? "en" : "ar",
      learnerId: g.learner?.id ?? null,
      at: g.time.startAt,
    }))
    .sort((a, b) => b.at - a.at);

  // Accounts under the same number count too: the free session may have been
  // booked without signing in, or before the account was made.
  const phones = [...new Set(people.map((p) => p.phone).filter(Boolean))];
  const written = phones.flatMap((p) => [p, p.replace(/^\+/, ""), p.replace(/^\+/, "00"), p.replace(/^\+20/, "0")]);
  const accounts = await db.user.findMany({ where: { phone: { in: [...new Set(written)] } }, select: { id: true, phone: true } });
  const accountsByPhone = new Map();
  for (const a of accounts) {
    const key = internationalPhone(a.phone) || a.phone;
    accountsByPhone.set(key, [...(accountsByPhone.get(key) || []), a.id]);
  }
  const accountIds = (p) => [...(p.learnerId ? [p.learnerId] : []), ...(accountsByPhone.get(p.phone) || [])];

  const [packages, known] = await Promise.all([
    db.userPackage.findMany({ where: { userId: { in: [...new Set(people.flatMap(accountIds))] } }, select: { userId: true } }),
    db.followUp.findMany({
      where: { OR: [{ sourceKey: { in: people.map((p) => p.key) } }, { phone: { in: phones } }, { learnerId: { in: people.map((p) => p.learnerId).filter(Boolean) } }] },
      select: { sourceKey: true, phone: true, learnerId: true },
    }),
  ]);
  const bought = new Set(packages.map((p) => p.userId));
  const seen = new Set(known.flatMap((k) => [k.sourceKey, k.phone, k.learnerId]).filter(Boolean));

  const found = [];
  for (const person of people) {
    const ids = [person.key, person.phone, person.learnerId].filter(Boolean);
    if (ids.some((id) => seen.has(id)) || accountIds(person).some((id) => bought.has(id))) continue;
    ids.forEach((id) => seen.add(id));
    found.push(person);
  }
  return found.slice(0, SUGGESTIONS_SHOWN);
}

export const publicSuggestion = ({ key, name, phone, language, at }) => ({ key, name, phone, language, at });

async function suggestionFor(db, key) {
  const person = (await findSuggestions(db)).find((p) => p.key === key);
  if (!person) throw new FollowUpError(409, "SUGGESTION_GONE", "This person is already in the list or has started");
  return person;
}

// Two admins can pick the same suggestion at once: only one row is kept.
async function createOnce(db, args) {
  try {
    return await db.followUp.create(args);
  } catch (err) {
    if (err?.code === "P2002") throw new FollowUpError(409, "SUGGESTION_GONE", "This person is already in the list");
    throw err;
  }
}

export async function createFollowUp(db, { suggestionKey, ...input }, actorId) {
  const data = detailsToSave(input);
  const from = suggestionKey ? await suggestionFor(db, suggestionKey) : null;
  const row = await createOnce(db, {
    data: {
      ...data,
      ...(from ? { sourceKey: from.key, learnerId: from.learnerId } : {}),
      entries: {
        create: [
          ...(from ? [{ kind: "free_session", at: from.at }] : []),
          { kind: "added", actorId },
        ],
      },
    },
    include: WITH_ENTRIES,
  });
  return publicFollowUp(row);
}

export async function skipSuggestion(db, key) {
  const from = await suggestionFor(db, key);
  await createOnce(db, {
    data: { name: from.name, phone: from.phone, state: "skipped", sourceKey: from.key, learnerId: from.learnerId },
  });
}

/** Saves a change to someone in the list. `where` narrows which states allow it. */
async function change(db, id, data, where = {}) {
  try {
    return publicFollowUp(await db.followUp.update({ where: { id, state: { not: "skipped" }, ...where }, data, include: WITH_ENTRIES }));
  } catch (err) {
    if (err?.code === "P2025") throw notFound();
    throw err;
  }
}

export const editFollowUp = (db, id, input) => change(db, id, detailsToSave(input));

/** Records what happened, and when to contact them next. */
export function recordUpdate(db, id, { kind, note, nextContactOn }, actorId) {
  const state = kind === "started" ? "started" : kind === "not_interested" ? "closed" : "open";
  return change(db, id, {
    state,
    nextContactOn: state === "open" ? toDay(nextContactOn) : null,
    entries: { create: { kind, note, actorId } },
  });
}

export const reopenFollowUp = (db, id, actorId) =>
  change(db, id, { state: "open", nextContactOn: null, entries: { create: { kind: "reopened", actorId } } }, { state: { in: ["started", "closed"] } });

export async function deleteFollowUp(db, id) {
  // Someone taken from a free session leaves an empty "skipped" row behind
  // (no name, number or notes), so they aren't suggested again.
  const row = await db.followUp.findFirst({ where: { id, state: { not: "skipped" } }, select: { sourceKey: true, learnerId: true } });
  if (!row) throw notFound();
  await db.$transaction([
    db.followUp.delete({ where: { id } }),
    ...(row.sourceKey ? [db.followUp.create({ data: { ...row, name: "Deleted", state: "skipped" } })] : []),
  ]);
}
